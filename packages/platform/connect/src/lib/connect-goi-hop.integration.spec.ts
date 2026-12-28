import { randomUUID } from 'node:crypto';
import { CONNECT_MEETING_SYSTEM_EVENT, connectMeetingCardOf } from '@enterprise-platform/contracts-connect';
import type { ConnectCallEndedPayload } from '@enterprise-platform/contracts-realtime';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import { ConnectCallHistory } from './connect-call-history.js';
import { recordConnectCallMessage } from './connect-call-message.js';
import { ConnectCallService } from './connect-call.service.js';
import { customerViewer } from './connect-customer.service.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { ConnectGoiHopService } from './connect-goi-hop.service.js';
import { recordConnectMeetingSession, sweepConnectMeetingReminders } from './connect-meeting-worker.js';
import { ConnectMeetings } from './connect-meetings.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function status(promise: Promise<unknown>): Promise<number | null> {
  return promise.then(
    () => null,
    (e: { getStatus?: () => number }) => e?.getStatus?.() ?? -1,
  );
}

/**
 * Gọi nhóm, lịch sử gọi, họp online với khách (W6), phần api + worker trên PostgreSQL tạm với migration thật (gồm core 0078): cài đặt công ty, "Thêm người" (phạm vi,
 * người của chính hội thoại), lịch sử gọi theo phạm vi, cuộc họp gắn hội thoại (thẻ mời, khách thấy/không thấy, vào phòng, huỷ), biên bản phiên họp, nhắc giờ họp.
 */
integration('ERP Connect: gọi nhóm và họp online với khách (PostgreSQL tạm)', () => {
  let h: Harness;
  let calls: ConnectCallService;
  let meetings: ConnectMeetings;
  let history: ConnectCallHistory;
  let settings: ConnectGoiHopService;
  let ipSeq = 0;
  const freshIp = () => `198.51.103.${(++ipSeq % 250) + 1}`;

  beforeAll(async () => {
    h = await buildHarness();
    calls = new ConnectCallService(h.databases, h.limits, h.chat, h.staff, h.platform);
    meetings = new ConnectMeetings(h.databases, h.limits, h.chat, h.staff, h.platform, h.rates, 'https://connect.svndts.com', 'https://erp.svndts.com');
    history = new ConnectCallHistory(h.databases, h.chat, h.staff);
    settings = new ConnectGoiHopService(h.databases, h.limits, h.staff);
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    for (const t of [h.tenants.a, h.tenants.b]) {
      h.limits.features.set(`${t.id}:feature.connect`, true);
      h.limits.features.set(`${t.id}:feature.meeting_link`, true);
      await t.pool.query('DELETE FROM integration_schema.outbox_events');
      await t.pool.query(`UPDATE connect_schema.call_settings SET group_calls_enabled = true, customer_add_people = true, customer_meetings_enabled = true, meeting_reminder_minutes = 15`);
    }
  });

  const A = () => h.tenants.a;
  const sales = (t: TestTenant, label: string) => t.newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage']);

  async function customerOf(t: TestTenant, owner: StaffPrincipal, name: string) {
    const created = await h.staff.createCustomer(owner, { displayName: name }, t.slug);
    const issued = await h.auth.startGuest({ tenantCode: t.slug, invitationCode: created.code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: t.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    const conversationId = (await h.customers.list(principal)).items[0].id;
    return { principal, conversationId, customerId: principal.accountId };
  }

  const outbox = async (t: TestTenant, type: string) =>
    (await t.pool.query<{ payload: { payload: Record<string, unknown> } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`, [type])).rows.map((r: { payload: { payload: Record<string, unknown> } }) => r.payload.payload);

  describe('cài đặt công ty và thiết bị mặc định của khách', () => {
    it('mặc định theo migration; chỉ người quản lý hộp thư ghi được, số bị kẹp, có nhật ký', async () => {
      expect(await settings.settings(A().staff.manager)).toMatchObject({ groupCallsEnabled: true, groupCallMax: 8, meetingReminderMinutes: 15 });
      const seller = await sales(A(), 'Sale Cài đặt');
      expect(await status(settings.updateSettings(seller, { groupCallMax: 4 }))).toBe(403);
      const next = await settings.updateSettings(A().staff.manager, { groupCallMax: 99, customerAddPeople: false });
      expect(next).toMatchObject({ groupCallMax: 50, customerAddPeople: false });
      const audit = await A().pool.query(`SELECT 1 FROM connect_schema.audit_logs WHERE action = 'call_settings.update'`);
      expect(audit.rowCount).toBeGreaterThan(0);
      await settings.updateSettings(A().staff.manager, { groupCallMax: 8, customerAddPeople: true });
    });

    it('khách lưu micro/camera mặc định của riêng mình', async () => {
      const owner = await sales(A(), 'Sale Thiết bị');
      const { principal } = await customerOf(A(), owner, 'Chị Thiết Bị');
      expect(await settings.prefs(principal)).toMatchObject({ micOn: true, cameraOn: false });
      expect(await settings.updatePrefs(principal, { cameraOn: true })).toMatchObject({ micOn: true, cameraOn: true });
      expect(await settings.prefs(principal)).toMatchObject({ cameraOn: true });
    });
  });

  describe('"👥 Thêm người" vào cuộc gọi', () => {
    it('nhân viên: khách của hội thoại + đồng nghiệp đang hoạt động; ngoài phạm vi 404; công ty tắt gọi nhóm thì từ chối', async () => {
      const owner = await sales(A(), 'Sale Thêm');
      const colleague = await A().newStaff('Đồng nghiệp Thêm', [], ['connect.inbox.view']);
      const { conversationId, customerId } = await customerOf(A(), owner, 'Chị Lan');
      const check = await calls.staffAddCheck(owner, conversationId, [colleague.userId], [customerId, randomUUID()]);
      expect(check).toMatchObject({ ok: true, staff: [{ id: colleague.userId }], customers: [{ id: customerId, name: 'Chị Lan' }], maxParticipants: 8 });
      const outsider = await A().newStaff('Ngoài phạm vi', [], ['connect.inbox.view']);
      expect(await status(calls.staffAddCheck(outsider, conversationId, [colleague.userId], []))).toBe(404);
      await A().pool.query(`UPDATE connect_schema.call_settings SET group_calls_enabled = false`);
      expect(await calls.staffAddCheck(owner, conversationId, [colleague.userId], [])).toMatchObject({ ok: false, reason: 'not_supported' });
    });

    it('khách: chỉ người của chính hội thoại (nhân viên đã thấy, khách khác của nhóm), không chức danh; khách ngoài hội thoại 404', async () => {
      const owner = await sales(A(), 'Sale Nhóm');
      const silent = await A().newStaff('Người lạ', [], ['connect.inbox.view']);
      const lan = await customerOf(A(), owner, 'Chị Lan Nhóm');
      const binh = await customerOf(A(), owner, 'Anh Bình Nhóm');
      const group = await h.staff.createGroup(A().staff.manager, { title: 'Dự án kho', customerIds: [lan.customerId, binh.customerId], staffUserIds: [owner.userId] });
      const candidates = await calls.customerCandidates(A().id, lan.customerId, group.id);
      expect(candidates.customers.map((c) => c.id)).toEqual([binh.customerId]);
      expect(candidates.staff.map((s) => s.id)).toContain(owner.userId);
      expect(candidates.staff.map((s) => s.id)).not.toContain(silent.userId);
      expect(candidates.staff.every((s) => s.subtitle === null)).toBe(true);
      const check = await calls.customerAddCheck(A().id, lan.customerId, group.id, [owner.userId, silent.userId], [binh.customerId]);
      expect(check).toMatchObject({ ok: true, staff: [{ id: owner.userId }], customers: [{ id: binh.customerId }] });
      const stranger = await customerOf(A(), owner, 'Khách Ngoài');
      expect(await status(calls.customerCandidates(A().id, stranger.customerId, group.id))).toBe(404);
      // Gọi cả nhóm: mọi khách + nhân viên thành viên.
      const target = await calls.staffTarget({ ...A().staff.manager, tenantSlug: A().slug }, group.id);
      expect(target).toMatchObject({ ok: true, group: true });
      expect(target.ok && target.customers?.map((c) => c.id).sort()).toEqual([lan.customerId, binh.customerId].sort());
    });
  });

  describe('lịch sử gọi vào hồ sơ khách', () => {
    it('worker ghi MỘT dòng mỗi cuộc gọi (cả cuộc nhóm), nhân viên trong phạm vi đọc được; ngoài phạm vi 404; yêu cầu CRM chỉ khi khách gắn CRM', async () => {
      const owner = await sales(A(), 'Sale Lịch sử');
      const { conversationId, customerId } = await customerOf(A(), owner, 'Chị Sử');
      const crmCustomer = randomUUID();
      await A().pool.query(`UPDATE connect_schema.customer_accounts SET crm_customer_id = $2 WHERE id = $1`, [customerId, crmCustomer]);
      const call: ConnectCallEndedPayload = {
        callId: randomUUID(), conversationId, customerId, callerType: 'staff', initiatorId: owner.userId, staffId: owner.userId, staffName: 'Sale Lịch sử', customerName: 'Chị Sử',
        media: 'audio', startedAt: '2026-12-24T03:00:00.000Z', answeredAt: '2026-12-24T03:00:05.000Z', endedAt: '2026-12-24T03:02:05.000Z', endReason: 'hangup',
        participants: [{ type: 'staff', id: owner.userId, status: 'left' }, { type: 'customer', id: customerId, status: 'left' }], missedStaffIds: [],
      };
      expect(await recordConnectCallMessage(A().pool, A().id, call)).toBe('created');
      expect(await recordConnectCallMessage(A().pool, A().id, call)).toBe('duplicate');
      const page = await history.forCustomer(owner, customerId, {});
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({ direction: 'outbound', outcome: 'answered', durationSeconds: 120, customers: [{ id: customerId, name: 'Chị Sử' }] });
      expect(page.summary).toEqual({ total: 1, answered: 1, missed: 0, totalSeconds: 120 });
      expect((await history.forConversation(owner, conversationId, {})).items).toHaveLength(1);
      const outsider = await A().newStaff('Ngoài phạm vi LS', [], ['connect.inbox.view']);
      expect(await status(history.forCustomer(outsider, customerId, {}))).toBe(404);
      const crm = await outbox(A(), 'connect.crm.activity_requested');
      expect(crm).toEqual([expect.objectContaining({ kind: 'call', sourceId: call.callId, crmCustomerIds: [crmCustomer], assigneeUserId: owner.userId })]);
    });
  });

  describe('họp online với khách (mẫu màn 14)', () => {
    it('nhân viên mời họp: thẻ mời trong hội thoại, khách thấy cuộc họp với link cổng khách (không lộ mã họp), nhân viên được mời có thông báo', async () => {
      const owner = await sales(A(), 'Sale Họp');
      const { principal, conversationId, customerId } = await customerOf(A(), owner, 'Chị Họp');
      const scheduledAt = new Date(Date.now() + 2 * 3_600_000).toISOString();
      const created = await meetings.staffCreate({ ...owner, tenantSlug: A().slug }, conversationId, { title: 'Review tiến độ dự án kho', scheduledAt, durationMinutes: 60 });
      expect(created).toMatchObject({ title: 'Review tiến độ dự án kho', status: 'scheduled', canCancel: true });
      expect(created.joinPath).toMatch(/^\/meet\/[0-9a-z]{12}$/);
      const code = created.joinPath.slice('/meet/'.length);

      const mine = await meetings.customerList(principal);
      expect(mine.items.map((m) => m.id)).toEqual([created.id]);
      const view = mine.items[0]!;
      expect(view.joinPath).toBe(`/${A().slug}/hop/${created.id}`);
      expect(view.copyLink).toBe(`https://connect.svndts.com/${A().slug}/hop/${created.id}`);
      expect(JSON.stringify(view)).not.toContain(code);
      expect(view.canCancel).toBe(false);
      expect(view.participants.map((p) => p.id)).toEqual(expect.arrayContaining([owner.userId, customerId]));

      const page = await h.chat.page(A().id, customerViewer(principal), conversationId, {});
      const card = page.messages.find((m) => (m.systemEvent as { type?: string } | null)?.type === CONNECT_MEETING_SYSTEM_EVENT);
      expect(connectMeetingCardOf(card?.systemEvent)).toMatchObject({ card: 'invited', meetingId: created.id, title: 'Review tiến độ dự án kho' });
      expect(await outbox(A(), 'connect.notice')).toEqual([expect.objectContaining({ customerRecipientIds: [customerId] })]);

      // realtime-api: khách thuộc hội thoại vào được đúng phòng; khách khác 404.
      const access = await meetings.customerAccess(A().id, customerId, created.id);
      expect(access).toMatchObject({ ok: true, meeting: { code }, conversationId, customerName: 'Chị Họp' });
      const other = await customerOf(A(), owner, 'Khách Khác Họp');
      expect(await status(meetings.customerAccess(A().id, other.customerId, created.id))).toBe(404);
      expect(await status(meetings.customerGet(other.principal, created.id))).toBe(404);

      // Huỷ: link họp bị thu hồi, khách không vào được nữa, có thẻ huỷ.
      const cancelled = await meetings.staffCancel({ ...owner, tenantSlug: A().slug }, created.id);
      expect(cancelled.status).toBe('cancelled');
      expect(await status(meetings.customerAccess(A().id, customerId, created.id))).toBe(404);
      const revoked = await A().pool.query(`SELECT revoked_at FROM chat_schema.meetings WHERE code = $1`, [code]);
      expect(revoked.rows[0]?.revoked_at).not.toBeNull();
    });

    it('khách tạo "Họp ngay" khi công ty cho phép; tắt thì 403; giờ đã qua 400; người tổ chức là nhân viên phụ trách', async () => {
      const owner = await sales(A(), 'Sale Khách Họp');
      const { principal, conversationId } = await customerOf(A(), owner, 'Anh Họp Ngay');
      const now = await meetings.customerCreate(principal, { conversationId });
      expect(now).toMatchObject({ status: 'live', createdBy: { type: 'customer' }, canCancel: true });
      const room = await A().pool.query<{ created_by: string }>(`SELECT cm.created_by::text AS created_by FROM connect_schema.meetings m JOIN chat_schema.meetings cm ON cm.id = m.room_meeting_id WHERE m.id = $1`, [now.id]);
      expect(room.rows[0]?.created_by).toBe(owner.userId);
      expect(await outbox(A(), 'core.chat.meeting.invited')).toEqual([expect.objectContaining({ recipientUserIds: [owner.userId] })]);
      expect(await status(meetings.customerCreate(principal, { conversationId, scheduledAt: new Date(Date.now() - 3_600_000).toISOString() }))).toBe(400);
      await A().pool.query(`UPDATE connect_schema.call_settings SET customer_meetings_enabled = false`);
      expect(await status(meetings.customerCreate(principal, { conversationId }))).toBe(403);
      expect((await meetings.customerConfig(principal)).customerCanCreate).toBe(false);
    });

    it('phòng họp đóng: biên bản (người tham gia, thời gian) vào hội thoại MỘT lần; nhân viên bổ sung link ghi hình https; nhắc giờ họp một lần', async () => {
      const owner = await sales(A(), 'Sale Biên bản');
      const { principal, conversationId, customerId } = await customerOf(A(), owner, 'Chị Biên Bản');
      const meeting = await meetings.staffCreate({ ...owner, tenantSlug: A().slug }, conversationId, {});
      const roomId = (await A().pool.query<{ room_meeting_id: string }>(`SELECT room_meeting_id FROM connect_schema.meetings WHERE id = $1`, [meeting.id])).rows[0]!.room_meeting_id;
      const session = {
        meetingId: roomId, callId: randomUUID(), title: meeting.title, startedAt: new Date(Date.now() - 30 * 60_000).toISOString(), endedAt: new Date().toISOString(),
        participants: [{ type: 'staff' as const, id: owner.userId }, { type: 'customer' as const, id: customerId, name: 'Chị Biên Bản' }],
      };
      expect(await recordConnectMeetingSession(A().pool, A().id, session)).toBe('created');
      expect(await recordConnectMeetingSession(A().pool, A().id, session)).toBe('duplicate');
      const page = await h.chat.page(A().id, customerViewer(principal), conversationId, {});
      const summary = page.messages.map((m) => connectMeetingCardOf(m.systemEvent)).find((m) => m?.card === 'summary');
      expect(summary?.session).toMatchObject({ durationMinutes: 30, attendees: [{ id: owner.userId }, { id: customerId, name: 'Chị Biên Bản' }] });
      expect(await status(meetings.staffUpdateSession({ ...owner, tenantSlug: A().slug }, meeting.id, { recordingUrl: 'http://khong-an-toan' }))).toBe(400);
      const updated = await meetings.staffUpdateSession({ ...owner, tenantSlug: A().slug }, meeting.id, { recordingUrl: 'https://drive.example.com/ghi-hinh', minutes: 'Chốt giao hàng 30/12.' });
      expect(updated.lastSession).toMatchObject({ recordingUrl: 'https://drive.example.com/ghi-hinh', minutes: 'Chốt giao hàng 30/12.' });
      // Cuộc họp không gắn Connect: bỏ qua.
      expect(await recordConnectMeetingSession(A().pool, A().id, { ...session, meetingId: randomUUID(), callId: randomUUID() })).toBe('skipped');

      const later = await meetings.staffCreate({ ...owner, tenantSlug: A().slug }, conversationId, { title: 'Họp nhắc giờ', scheduledAt: new Date(Date.now() + 10 * 60_000).toISOString() });
      expect((await sweepConnectMeetingReminders(A().pool, A().id)).reminders).toBe(1);
      expect((await sweepConnectMeetingReminders(A().pool, A().id)).reminders).toBe(0);
      const reminded = await A().pool.query(`SELECT reminded_at FROM connect_schema.meetings WHERE id = $1`, [later.id]);
      expect(reminded.rows[0]?.reminded_at).not.toBeNull();
    });
  });
});
