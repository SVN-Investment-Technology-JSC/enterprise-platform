import { randomUUID } from 'node:crypto';
import type { ConnectCallEndedPayload } from '@enterprise-platform/contracts-realtime';
import type { ApnsVoipSender, ApnsVoipTarget, FcmCallMessagePayload } from '@enterprise-platform/platform-chat/push';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import { ConnectCallService } from './connect-call.service.js';
import { recordConnectCallMessage } from './connect-call-message.js';
import { ConnectCallPushDispatcher } from './connect-call-push.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function status(promise: Promise<unknown>): Promise<number | null> {
  return promise.then(
    () => null,
    (e: { getStatus?: () => number }) => e?.getStatus?.() ?? -1,
  );
}

/**
 * Gọi thoại/video giữa khách và nhân viên, phần ở api + worker (PostgreSQL tạm, migration thật): ai gọi được ai (phạm vi, IDOR), ai đổ chuông khi khách gọi,
 * thẻ cuộc gọi trong hội thoại (một lần theo callId, báo nhỡ đúng người), thiết bị VoIP của khách và gửi chuông tới đúng thiết bị.
 */
integration('ERP Connect: gọi khách ↔ nhân viên (PostgreSQL tạm)', () => {
  let h: Harness;
  let calls: ConnectCallService;
  let ipSeq = 0;
  const freshIp = () => `198.51.102.${(++ipSeq % 250) + 1}`;

  beforeAll(async () => {
    h = await buildHarness();
    calls = new ConnectCallService(h.databases, h.limits, h.chat, h.staff, h.platform);
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    for (const t of [h.tenants.a, h.tenants.b]) {
      h.limits.features.set(`${t.id}:feature.connect`, true);
      await t.pool.query('DELETE FROM integration_schema.outbox_events');
    }
  });

  const A = () => h.tenants.a;
  const B = () => h.tenants.b;
  const sales = (t: TestTenant, label: string) => t.newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage']);

  /** Nhân viên tạo khách rồi khách mở link: trả hội thoại riêng + phiên khách. */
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

  describe('nhân viên gọi khách: quyền và phạm vi', () => {
    it('người phụ trách gọi được; nhân viên ngoài phạm vi 404; không quyền hộp thư bị từ chối; khách chưa vào thì chưa gọi được', async () => {
      const owner = await sales(A(), 'Sale Gọi');
      const { conversationId, customerId } = await customerOf(A(), owner, 'Anh Tú');
      const target = await calls.staffTarget({ ...owner, tenantSlug: A().slug }, conversationId);
      expect(target).toEqual({ ok: true, customerId, customerName: 'Anh Tú', tenantCode: A().slug, businessName: A().name, staffIds: [] });

      const outsider = await A().newStaff('Ngoài phạm vi', [], ['connect.inbox.view']);
      expect(await status(calls.staffTarget(outsider, conversationId))).toBe(404);
      expect(await calls.staffTarget(A().staff.nobody, conversationId)).toMatchObject({ ok: false, reason: 'forbidden' });
      // Nhân viên của công ty B không chạm được hội thoại của A (mỗi công ty một DB: không có hội thoại đó).
      expect(await status(calls.staffTarget(B().staff.agent, conversationId))).toBe(404);

      const pending = await h.staff.createCustomer(owner, { displayName: 'Chưa vào' }, A().slug);
      const pendingConversation = (await A().pool.query<{ id: string }>(`SELECT id FROM connect_schema.conversations WHERE customer_id = $1`, [pending.customer.id])).rows[0].id;
      expect(await calls.staffTarget(owner, pendingConversation)).toMatchObject({ ok: false, reason: 'not_supported' });

      // Hội thoại nhóm (đợt 23/12, W6): gọi cả nhóm khi công ty bật gọi nhóm (mặc định bật).
      const group = await h.staff.createGroup(A().staff.manager, { title: 'Nhóm', customerIds: [customerId], staffUserIds: [] });
      expect(await calls.staffTarget(A().staff.manager, group.id)).toMatchObject({ ok: true, group: true, customers: [{ id: customerId, name: 'Anh Tú' }] });
      await A().pool.query(`UPDATE connect_schema.call_settings SET group_calls_enabled = false`);
      expect(await calls.staffTarget(A().staff.manager, group.id)).toMatchObject({ ok: false, reason: 'not_supported' });
      await A().pool.query(`UPDATE connect_schema.call_settings SET group_calls_enabled = true`);
    });
  });

  describe('khách gọi doanh nghiệp: ai đổ chuông', () => {
    it('có người phụ trách: phụ trách + đồng nghiệp được mời; khách khác / công ty khác: 404; nhóm: gọi cả nhóm', async () => {
      const owner = await sales(A(), 'Sale Phụ Trách');
      const colleague = await A().newStaff('Đồng nghiệp', [], ['connect.inbox.view']);
      const { conversationId, customerId } = await customerOf(A(), owner, 'Chị Mai');
      await h.staff.inviteColleagues(owner, conversationId, { userIds: [colleague.userId] });
      const target = await calls.customerTarget(A().id, customerId, conversationId);
      expect(target.ok && [...target.staffIds].sort()).toEqual([owner.userId, colleague.userId].sort());
      expect(target.ok && target.staffIds[0]).toBe(owner.userId);

      const other = await customerOf(A(), owner, 'Khách Khác');
      expect(await status(calls.customerTarget(A().id, other.customerId, conversationId))).toBe(404);
      expect(await status(calls.customerTarget(B().id, customerId, conversationId))).toBe(404);

      // Người đã nghỉ (không còn hoạt động) không đổ chuông.
      await A().pool.query(`UPDATE core_schema.users SET is_active = false WHERE id = $1`, [colleague.userId]);
      const again = await calls.customerTarget(A().id, customerId, conversationId);
      expect(again.ok && again.staffIds).toEqual([owner.userId]);

      // Nhóm (W6): khách gọi cả nhóm; chính khách là `customerId` của cuộc.
      const group = await h.staff.createGroup(A().staff.manager, { title: 'Nhóm KH', customerIds: [customerId], staffUserIds: [] });
      expect(await calls.customerTarget(A().id, customerId, group.id)).toMatchObject({ ok: true, group: true, customerId });

      h.limits.features.set(`${A().id}:feature.connect`, false);
      expect(await calls.customerTarget(A().id, customerId, conversationId)).toMatchObject({ ok: false, reason: 'feature_disabled' });
    });

    it('chưa phân công (Hộp thư chung): người giữ quyền connect.inbox.shared đang hoạt động', async () => {
      const shared = await A().newStaff('Trực hộp thư', [], ['connect.inbox.view', 'connect.inbox.shared']);
      await A().pool.query(`INSERT INTO core_schema.user_permission_grants (user_id, action_key) VALUES ($1, 'connect.inbox.shared') ON CONFLICT DO NOTHING`, [shared.userId]);
      const link = await h.staff.createInvitation(await sales(A(), 'Người mời'), { shared: true }, A().slug);
      const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: link.code }, CTX(freshIp()));
      const claims = h.tokens.verify(issued.accessToken);
      const principal: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: 'Khách lạ' };
      const conversationId = (await h.customers.list(principal)).items[0].id;
      const target = await calls.customerTarget(A().id, principal.accountId, conversationId);
      expect(target.ok && target.staffIds).toContain(shared.userId);
      expect(target.ok && target.staffIds.length).toBeLessThanOrEqual(20);
    });
  });

  describe('thẻ cuộc gọi trong hội thoại (worker)', () => {
    const ended = (over: Partial<ConnectCallEndedPayload> & Pick<ConnectCallEndedPayload, 'conversationId' | 'customerId' | 'initiatorId'>): ConnectCallEndedPayload => ({
      callId: randomUUID(),
      callerType: 'staff',
      staffId: over.initiatorId,
      staffName: 'Sale Thẻ',
      customerName: 'Khách Thẻ',
      media: 'audio',
      startedAt: '2026-12-18T01:00:00.000Z',
      endedAt: '2026-12-18T01:05:12.000Z',
      endReason: 'hangup',
      participants: [],
      missedStaffIds: [],
      ...over,
    });

    it('nhân viên gọi, khách nghe: một thẻ (giao lại không thêm), DTO có `call`, không báo nhỡ; không sửa/thu hồi/cảm xúc/trả lời được thẻ', async () => {
      const owner = await sales(A(), 'Sale Thẻ');
      const { conversationId, customerId, principal } = await customerOf(A(), owner, 'Khách Thẻ');
      await A().pool.query('DELETE FROM integration_schema.outbox_events');
      const call = ended({
        conversationId,
        customerId,
        initiatorId: owner.userId,
        answeredAt: '2026-12-18T01:00:05.000Z',
        participants: [
          { type: 'staff', id: owner.userId, status: 'left' },
          { type: 'customer', id: customerId, status: 'left' },
        ],
      });
      expect(await recordConnectCallMessage(A().pool, A().id, call)).toBe('created');
      expect(await recordConnectCallMessage(A().pool, A().id, call)).toBe('duplicate');
      const page = await h.chat.page(A().id, customerViewer(principal), conversationId, {});
      const card = page.messages.filter((m) => m.kind === 'call');
      expect(card).toHaveLength(1);
      expect(card[0]).toMatchObject({ body: 'Cuộc gọi thoại · 05:07', senderType: 'staff', senderId: owner.userId });
      expect(card[0].call).toMatchObject({ callId: call.callId, durationSeconds: 307, callerType: 'staff', staffName: 'Sale Thẻ' });
      expect(await outbox(A(), 'connect.conversation.changed')).toEqual([expect.objectContaining({ conversationId, change: 'message', customerRecipientIds: [customerId] })]);
      expect(await outbox(A(), 'connect.message.sent')).toEqual([]);
      // Thẻ không tính chưa đọc (danh sách của khách).
      expect((await h.customers.list(principal)).items[0].unreadCount).toBe(0);

      const { chat, viewer, tenantId } = await h.staff.chatFor(owner);
      expect(await status(chat.edit(tenantId, viewer, card[0].id, 'sửa', []))).toBe(409);
      expect(await status(chat.recall(tenantId, viewer, card[0].id))).toBe(409);
      expect(await status(chat.react(tenantId, viewer, card[0].id, 'like'))).toBe(409);
      expect(await status(chat.send(tenantId, viewer, conversationId, { body: 'trả lời', replyToId: card[0].id }))).toBe(400);
      expect(await status(chat.pin(tenantId, viewer, card[0].id, true))).toBe(409);
    });

    it('khách nhỡ cuộc nhân viên gọi → đẩy tin "nhỡ" tới khách; nhân viên không bị báo', async () => {
      const owner = await sales(A(), 'Sale Nhỡ');
      const { conversationId, customerId } = await customerOf(A(), owner, 'Khách Nhỡ');
      await A().pool.query('DELETE FROM integration_schema.outbox_events');
      await recordConnectCallMessage(
        A().pool,
        A().id,
        ended({ conversationId, customerId, initiatorId: owner.userId, endReason: 'timeout', participants: [{ type: 'staff', id: owner.userId, status: 'left' }, { type: 'customer', id: customerId, status: 'missed' }] }),
      );
      const sent = await outbox(A(), 'connect.message.sent');
      expect(sent).toEqual([expect.objectContaining({ senderType: 'staff', customerRecipientIds: [customerId], staffRecipientIds: [], excerpt: 'Cuộc gọi thoại nhỡ', messageKind: 'call' })]);
    });

    it('khách gọi không ai nghe → báo "Cuộc gọi nhỡ" đúng những nhân viên đã đổ chuông; thẻ chỉ có khách', async () => {
      const owner = await sales(A(), 'Sale Bị Gọi');
      const { conversationId, customerId, principal } = await customerOf(A(), owner, 'Khách Gọi');
      await A().pool.query('DELETE FROM integration_schema.outbox_events');
      await recordConnectCallMessage(
        A().pool,
        A().id,
        ended({ conversationId, customerId, initiatorId: customerId, callerType: 'customer', staffId: null, staffName: null, media: 'video', endReason: 'timeout', participants: [{ type: 'customer', id: customerId, status: 'left' }], missedStaffIds: [owner.userId] }),
      );
      expect(await outbox(A(), 'connect.message.sent')).toEqual([
        expect.objectContaining({ senderType: 'customer', senderId: customerId, senderName: 'Khách Thẻ', customerRecipientIds: [], staffRecipientIds: [owner.userId], recipientPermissions: [], excerpt: 'Cuộc gọi video nhỡ' }),
      ]);
      const card = (await h.chat.page(A().id, customerViewer(principal), conversationId, {})).messages.find((m) => m.kind === 'call');
      expect(card?.call?.participants).toEqual([{ userId: customerId, status: 'left' }]);
    });

    it('hội thoại không khớp khách (dữ liệu lệch / giả mạo) thì bỏ', async () => {
      const owner = await sales(A(), 'Sale Lệch');
      const first = await customerOf(A(), owner, 'Khách Một');
      const second = await customerOf(A(), owner, 'Khách Hai');
      expect(await recordConnectCallMessage(A().pool, A().id, ended({ conversationId: first.conversationId, customerId: second.customerId, initiatorId: owner.userId }))).toBe('skipped');
    });
  });

  describe('thiết bị và chuông của khách', () => {
    it('đăng ký token VoIP; chuông: iPhone có VoIP chỉ đi VoIP, máy khác FCM, trình duyệt Web Push; khách khác không bị chạm; tắt "ứng dụng" thì không đổ chuông app', async () => {
      const owner = await sales(A(), 'Sale Chuông');
      const one = await customerOf(A(), owner, 'Khách Chuông');
      const two = await customerOf(A(), owner, 'Khách Khác');
      const voipToken = 'ab'.repeat(32);
      await h.customers.registerDevice(one.principal, { kind: 'fcm', platform: 'ios', token: `ios-token-${'x'.repeat(30)}`, voipToken, apnsSandbox: true });
      await h.customers.registerDevice(one.principal, { kind: 'fcm', platform: 'android', token: `android-token-${'y'.repeat(30)}` });
      await h.customers.registerDevice(one.principal, { kind: 'webpush', token: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } });
      await h.customers.registerDevice(two.principal, { kind: 'fcm', platform: 'android', token: `other-token-${'z'.repeat(30)}` });
      const row = (await A().pool.query(`SELECT voip_token, apns_sandbox FROM connect_schema.customer_devices WHERE token LIKE 'ios-token-%'`)).rows[0];
      expect(row).toEqual({ voip_token: voipToken, apns_sandbox: true });

      const fcmSent: { tokens: readonly string[]; message: FcmCallMessagePayload }[] = [];
      const voipSent: string[] = [];
      const webSent: string[] = [];
      const dispatcher = new ConnectCallPushDispatcher(
        { send: async (sub, payload) => void webSent.push(`${sub.endpoint}|${payload}`) },
        {
          sendEachForMulticast: async () => [],
          sendCallEachForMulticast: async (tokens, message) => {
            fcmSent.push({ tokens, message });
            return tokens.map(() => ({ success: true }));
          },
        },
        { sendIncoming: async (targets: readonly ApnsVoipTarget[]) => targets.map((t) => (voipSent.push(t.voipToken), { id: t.id, success: true, sandbox: t.sandbox })) } as unknown as ApnsVoipSender,
        async () => ({ subject: 'mailto:x@y.z', publicKey: 'p', privateKey: 'k' }),
      );
      const callId = randomUUID();
      const incoming = {
        callId,
        conversationId: one.conversationId,
        customerId: one.customerId,
        tenantCode: A().slug,
        businessName: A().name,
        media: 'video' as const,
        fromName: 'Sale Chuông',
        ringTimeoutMs: 45_000,
        expiresAt: new Date(Date.now() + 45_000).toISOString(),
      };
      expect(await dispatcher.handleIncoming(A().pool, incoming)).toEqual({ webpush: 1, fcm: 1, voip: 1 });
      expect(voipSent).toEqual([voipToken]);
      expect(fcmSent[0].tokens).toEqual([`android-token-${'y'.repeat(30)}`]);
      expect(fcmSent[0].message.data).toMatchObject({ type: 'connect.call.incoming', module: 'connect', callId, tenantCode: A().slug, fromName: 'Sale Chuông', media: 'video', deepLink: `/${A().slug}/chat/${one.conversationId}` });
      expect(JSON.parse(webSent[0].split('|').slice(1).join('|'))).toMatchObject({ type: 'connect.call', tag: `connect-call:${callId}`, callId, url: `/${A().slug}/chat/${one.conversationId}?call=${callId}` });

      // Quá hạn chuông: không gửi gì.
      expect(await dispatcher.handleIncoming(A().pool, { ...incoming, expiresAt: new Date(Date.now() - 1000).toISOString() })).toEqual({ webpush: 0, fcm: 0, voip: 0 });

      // Huỷ chuông: KHÔNG đi VoIP; FCM cho mọi máy app (kể cả iPhone), Web Push gói huỷ.
      fcmSent.length = 0;
      voipSent.length = 0;
      expect(await dispatcher.handleCancelled(A().pool, { callId, customerId: one.customerId, tenantCode: A().slug, reason: 'accepted', handledBy: 'self' })).toMatchObject({ fcm: 2, webpush: 1, voip: 0 });
      expect(fcmSent[0].message.data).toMatchObject({ type: 'connect.call.cancelled', reason: 'accepted', handledBy: 'self' });
      expect(fcmSent[0].tokens).not.toContain(`other-token-${'z'.repeat(30)}`);

      // Khách tắt "ứng dụng": chỉ còn trình duyệt.
      await h.customers.setNotifyPrefs(one.principal, { app: false });
      fcmSent.length = 0;
      expect(await dispatcher.handleIncoming(A().pool, { ...incoming, callId: randomUUID() })).toEqual({ webpush: 1, fcm: 0, voip: 0 });
    });

    it('máy đăng ký qua cầu nối tài khoản ERP: tắt dòng cũ cùng token (khách khác chưa đăng xuất), không bao giờ gửi VoIP cho máy đó', async () => {
      const owner = await sales(A(), 'Sale Cầu Nối');
      const old = await customerOf(A(), owner, 'Khách SĐT Cũ');
      const bridged = await customerOf(A(), owner, 'Nhân Viên Là Khách');
      const token = `ios-shared-${'q'.repeat(30)}`;
      const voipToken = 'ef'.repeat(32);
      // Trước kia máy là khách SĐT, chưa đăng xuất: dòng cũ còn token VoIP.
      await h.customers.registerDevice(old.principal, { kind: 'fcm', platform: 'ios', token, voipToken });
      // Nay máy vào bằng phiên nhân viên ERP qua cầu nối.
      await A().pool.query(`UPDATE connect_schema.customer_sessions SET source = 'erp' WHERE id = $1`, [bridged.principal.sessionId]);
      await h.customers.registerDevice(bridged.principal, { kind: 'fcm', platform: 'ios', token, voipToken });
      const rows = (await A().pool.query(`SELECT account_id, disabled_at IS NULL AS live FROM connect_schema.customer_devices WHERE token = $1 OR voip_token = $2`, [token, voipToken])).rows;
      expect(rows).toEqual([{ account_id: bridged.customerId, live: true }]);

      const voipSent: string[] = [];
      const fcmSent: string[] = [];
      const dispatcher = new ConnectCallPushDispatcher(
        null,
        { sendEachForMulticast: async () => [], sendCallEachForMulticast: async (tokens) => (fcmSent.push(...tokens), tokens.map(() => ({ success: true }))) },
        { sendIncoming: async (targets: readonly ApnsVoipTarget[]) => targets.map((t) => (voipSent.push(t.voipToken), { id: t.id, success: true, sandbox: t.sandbox })) } as unknown as ApnsVoipSender,
        async () => ({ subject: 'mailto:x@y.z', publicKey: 'p', privateKey: 'k' }),
      );
      const ring = { callId: randomUUID(), conversationId: bridged.conversationId, tenantCode: A().slug, businessName: A().name, media: 'audio' as const, fromName: 'Sale', ringTimeoutMs: 45_000, expiresAt: new Date(Date.now() + 45_000).toISOString() };
      expect(await dispatcher.handleIncoming(A().pool, { ...ring, customerId: bridged.customerId })).toEqual({ webpush: 0, fcm: 1, voip: 0 });
      expect(await dispatcher.handleIncoming(A().pool, { ...ring, customerId: old.customerId, callId: randomUUID() })).toEqual({ webpush: 0, fcm: 0, voip: 0 });
      expect(voipSent).toEqual([]);
      expect(fcmSent).toEqual([token]);
    });
  });
});
