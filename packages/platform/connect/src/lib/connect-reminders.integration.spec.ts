import type { Pool } from 'pg';
import { ADMIN_URL, buildHarness, CTX, type Harness } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import { connectRemindersReady, sweepConnectReminders } from './connect-reminders-sweep.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

integration('ERP Connect: nhắc hẹn trong chat với khách (PostgreSQL tạm, migration core 0087)', () => {
  let h: Harness;
  let ipSeq = 0;
  const freshIp = () => `198.51.108.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;
  const inHour = () => new Date(Date.now() + 60 * 60_000).toISOString();

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  });

  const outbox = async (type: string, conversationId: string) =>
    (await A().pool.query<{ payload: { payload: Record<string, unknown> } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`, [type])).rows
      .map((r) => r.payload.payload)
      .filter((p) => p['conversationId'] === conversationId && p['kind'] === 'reminder');
  /** Đưa giờ hẹn về quá khứ (thay cho chờ) để bộ quét nhặt. */
  const due = (id: string) => A().pool.query(`UPDATE connect_schema.reminders SET remind_at = now() - interval '1 minute' WHERE id = $1`, [id]);
  const sweep = () => sweepConnectReminders(A().pool as unknown as Pool, A().id, new Date());

  async function customer(owner: StaffPrincipal, name: string) {
    const made = await h.staff.createCustomer(owner, { displayName: name }, A().slug);
    const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: made.code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    return { id: made.customer.id, viewer: customerViewer(principal), conv: made.conversationId };
  }

  async function pair(name: string) {
    const staff = await A().newStaff(`NV ${name}`, [], ['connect.inbox.view', 'connect.invite.manage', 'connect.group.manage', 'connect.customer.view_all']);
    const c = await customer(staff, name);
    const sv = await h.staff.chatFor(staff);
    return { staff, c, sv };
  }

  it('bảng đã có (0087); khách chỉ "Nhắc tôi"; nhân viên "Cả cuộc"; nhắc riêng của người khác không lộ; chỉ người tạo sửa/xoá', async () => {
    expect(await connectRemindersReady(A().pool)).toBe(true);
    const { c, sv } = await pair('Khách Nhắc 1');
    const mine = await h.customers.chat.reminders.create(A().id, c.viewer, c.conv, { title: '  Gọi lại   cho shop ', remindAt: inHour() });
    expect(mine).toMatchObject({ title: 'Gọi lại cho shop', audience: 'SELF', canManage: true, done: false, fired: false, createdBy: c.id });
    await rejects(h.customers.chat.reminders.create(A().id, c.viewer, c.conv, { title: 'Cả cuộc', remindAt: inHour(), audience: 'ALL' }), 400);
    const staffSelf = await sv.chat.reminders.create(sv.tenantId, sv.viewer, c.conv, { title: 'Riêng nhân viên', remindAt: inHour() });
    const staffAll = await sv.chat.reminders.create(sv.tenantId, sv.viewer, c.conv, { title: 'Hẹn giao hàng', remindAt: inHour(), audience: 'ALL', repeat: 'DAILY' });
    expect(staffAll).toMatchObject({ audience: 'ALL', repeat: 'DAILY', canManage: true });

    const seenByCustomer = (await h.customers.chat.reminders.list(A().id, c.viewer, c.conv)).reminders.map((r) => r.id).sort();
    expect(seenByCustomer).toEqual([mine.id, staffAll.id].sort());
    const seenByStaff = (await sv.chat.reminders.list(sv.tenantId, sv.viewer, c.conv)).reminders.map((r) => r.id).sort();
    expect(seenByStaff).toEqual([staffSelf.id, staffAll.id].sort());
    // Khách thấy nhắc "Cả cuộc" nhưng không sửa/xoá được; nhắc riêng của nhân viên coi như không có.
    expect((await h.customers.chat.reminders.list(A().id, c.viewer, c.conv)).reminders.find((r) => r.id === staffAll.id)?.canManage).toBe(false);
    await rejects(h.customers.chat.reminders.update(A().id, c.viewer, staffAll.id, { done: true }), 403);
    await rejects(h.customers.chat.reminders.remove(A().id, c.viewer, staffSelf.id), 404);
    await rejects(sv.chat.reminders.update(sv.tenantId, sv.viewer, mine.id, { title: 'đổi' }), 404);
    // Người tạo đổi được; đánh dấu xong rồi bỏ.
    expect(await h.customers.chat.reminders.update(A().id, c.viewer, mine.id, { done: true })).toMatchObject({ done: true });
    await h.customers.chat.reminders.remove(A().id, c.viewer, mine.id);
    expect((await h.customers.chat.reminders.list(A().id, c.viewer, c.conv)).reminders.map((r) => r.id)).toEqual([staffAll.id]);
  });

  it('khách khác, nhân viên ngoài phạm vi, tin của hội thoại khác: 404 / 400; giờ đã qua 400', async () => {
    const one = await pair('Khách Nhắc 2');
    const other = await pair('Khách Nhắc 3');
    await rejects(h.customers.chat.reminders.list(A().id, other.c.viewer, one.c.conv), 404);
    await rejects(h.customers.chat.reminders.create(A().id, other.c.viewer, one.c.conv, { title: 'x', remindAt: inHour() }), 404);
    const outsider = await h.staff.chatFor(await A().newStaff('NV ngoài phạm vi', [], ['connect.invite.manage']));
    await rejects(outsider.chat.reminders.list(outsider.tenantId, outsider.viewer, one.c.conv), 404);
    const foreign = await h.customers.chat.send(A().id, other.c.viewer, other.c.conv, { body: 'tin của cuộc khác' });
    await rejects(h.customers.chat.reminders.create(A().id, one.c.viewer, one.c.conv, { title: 'x', remindAt: inHour(), messageId: foreign.message.id }), 400);
    await rejects(h.customers.chat.reminders.create(A().id, one.c.viewer, one.c.conv, { title: 'x', remindAt: new Date(Date.now() - 60_000).toISOString() }), 400);
    const own = await h.customers.chat.send(A().id, one.c.viewer, one.c.conv, { body: 'Nhớ gửi báo giá' });
    expect(await h.customers.chat.reminders.create(A().id, one.c.viewer, one.c.conv, { title: 'Báo giá', remindAt: inHour(), messageId: own.message.id })).toMatchObject({ messageId: own.message.id });
  });

  it('bộ quét: "Nhắc tôi" của khách → connect.notice cho khách; "Cả cuộc" của nhân viên → khách + nhân viên; không gửi trùng; nhắc lặp dời lịch', async () => {
    const { staff, c, sv } = await pair('Khách Nhắc 4');
    const mine = await h.customers.chat.reminders.create(A().id, c.viewer, c.conv, { title: 'Thanh toán', remindAt: inHour() });
    const all = await sv.chat.reminders.create(sv.tenantId, sv.viewer, c.conv, { title: 'Họp nghiệm thu', remindAt: inHour(), audience: 'ALL', repeat: 'WEEKLY' });
    await due(mine.id);
    await due(all.id);
    expect((await sweep()).reminders).toBe(2);
    const notices = await outbox('connect.notice', c.conv);
    expect(notices).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'Nhắc hẹn: Thanh toán', customerRecipientIds: [c.id] }),
      expect.objectContaining({ text: expect.stringContaining('Họp nghiệm thu'), customerRecipientIds: [c.id] }),
    ]));
    const staffNotices = await outbox('connect.staff.notice', c.conv);
    expect(staffNotices).toHaveLength(1);
    expect(staffNotices[0]).toMatchObject({ body: 'Họp nghiệm thu', recipientUserIds: [staff.userId], deepLink: `/connect/${c.conv}`, actorUserId: null });
    // Quét lại: không gửi trùng.
    expect((await sweep()).reminders).toBe(0);
    expect(await outbox('connect.notice', c.conv)).toHaveLength(2);
    // Nhắc không lặp ở lại "đã đến giờ"; nhắc hằng tuần dời sang lần kế.
    const list = (await sv.chat.reminders.list(sv.tenantId, sv.viewer, c.conv)).reminders;
    const weekly = list.find((r) => r.id === all.id);
    expect(Date.parse(weekly?.remindAt as string)).toBeGreaterThan(Date.now());
    expect(weekly?.fired).toBe(false);
    expect((await h.customers.chat.reminders.list(A().id, c.viewer, c.conv)).reminders.find((r) => r.id === mine.id)?.fired).toBe(true);
  });

  it('nhóm: thành viên nhận "Cả cuộc", người đã rời không nhận; nhóm giải tán thì không tạo và không nhắc', async () => {
    const owner = await A().newStaff('Trưởng nhóm nhắc', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.group.manage', 'connect.customer.view_all']);
    const member = await A().newStaff('NV thành viên nhắc', [], ['connect.inbox.view']);
    const c1 = await customer(owner, 'Khách Nhóm 1');
    const c2 = await customer(owner, 'Khách Nhóm 2');
    const group = await h.staff.createGroup(owner, { title: 'Nhóm nhắc hẹn', staffUserIds: [member.userId], customerIds: [c1.id, c2.id] });
    const o = await h.staff.chatFor(owner);
    const reminder = await o.chat.reminders.create(o.tenantId, o.viewer, group.id, { title: 'Chốt đơn', remindAt: inHour(), audience: 'ALL' });
    await h.customers.chat.groups.leave(A().id, c2.viewer, group.id);
    await due(reminder.id);
    expect((await sweep()).reminders).toBe(1);
    expect((await outbox('connect.notice', group.id))[0]).toMatchObject({ customerRecipientIds: [c1.id], groupTitle: 'Nhóm nhắc hẹn' });
    const staffNotice = (await outbox('connect.staff.notice', group.id))[0];
    expect([...(staffNotice['recipientUserIds'] as string[])].sort()).toEqual([owner.userId, member.userId].sort());
    // Thành viên nhân viên không phải người tạo: thấy, không sửa được; trưởng nhóm sửa được nhắc cả cuộc của người khác.
    const m = await h.staff.chatFor(member);
    const memberAll = await m.chat.reminders.create(m.tenantId, m.viewer, group.id, { title: 'Của thành viên', remindAt: inHour(), audience: 'ALL' });
    await rejects(m.chat.reminders.update(m.tenantId, m.viewer, reminder.id, { done: true }), 403);
    expect(await o.chat.reminders.update(o.tenantId, o.viewer, memberAll.id, { done: true })).toMatchObject({ done: true, canManage: true });

    const later = await o.chat.reminders.create(o.tenantId, o.viewer, group.id, { title: 'Sau giải tán', remindAt: inHour(), audience: 'ALL' });
    await o.chat.groups.dissolve(o.tenantId, o.viewer, group.id);
    await rejects(o.chat.reminders.create(o.tenantId, o.viewer, group.id, { title: 'x', remindAt: inHour() }), 403);
    await due(later.id);
    expect((await sweep()).reminders).toBe(0);
    // Vẫn xoá được nhắc của nhóm đã giải tán.
    await o.chat.reminders.remove(o.tenantId, o.viewer, later.id);
  });
});
