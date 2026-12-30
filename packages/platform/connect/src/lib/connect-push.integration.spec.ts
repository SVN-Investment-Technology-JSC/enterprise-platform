import { randomUUID } from 'node:crypto';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import { ConnectPushDispatcher, ConnectPushTransientError, ConnectStaffPushDispatcher, connectStaffUnreadTotals, type CustomerZaloNotifier } from '../push.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

const VAPID = { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:a@b.test' };

integration('ERP Connect: chuỗi thông báo cho KHÁCH (PostgreSQL tạm + FCM/WebPush/Zalo giả)', () => {
  let h: Harness;
  let ipSeq = 0;
  let tokenSeq = 0;
  const freshIp = () => `198.51.104.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;
  const tenantRef = (t: TestTenant = A()) => ({ id: t.id, code: t.slug, name: t.name });

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
    await A().pool.query(`UPDATE connect_schema.settings SET customer_push_preview = true, zalo_notice_daily_max = 200`);
  });

  const lastEvent = async (t: TestTenant = A(), type = 'connect.message.sent') => {
    const row = (await t.pool.query<{ id: string; payload: { payload: unknown } }>(`SELECT id, payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at DESC, id DESC LIMIT 1`, [type])).rows[0];
    return { id: row.id, type, payload: row.payload.payload };
  };
  const staff = (label: string) => A().newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage', 'connect.group.manage', 'connect.customer.view_all']);
  const send = async (p: StaffPrincipal, conversationId: string, body: string, extra: Record<string, unknown> = {}) => {
    const { chat, viewer, tenantId } = await h.staff.chatFor(p);
    return chat.send(tenantId, viewer, conversationId, { body, ...extra });
  };

  /** Khách đã vào (qua link cá nhân) và đã đăng ký thiết bị trình duyệt + ứng dụng. */
  async function joined(owner: StaffPrincipal, name: string, devices: { web?: boolean; app?: boolean } = { web: true, app: true }, t: TestTenant = A()) {
    const made = await h.staff.createCustomer(owner, { displayName: name }, t.slug);
    const issued = await h.auth.startGuest({ tenantCode: t.slug, invitationCode: made.code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: t.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    const n = ++tokenSeq;
    const tokens = { web: `https://fcm.googleapis.com/fcm/send/web-${t.slug}-${n}-0000000`, app: `fcm-${t.slug}-${n}-00000000000000` };
    if (devices.web) await h.customers.registerDevice(principal, { kind: 'webpush', token: tokens.web, keys: { p256dh: 'p', auth: 'a' } });
    if (devices.app) await h.customers.registerDevice(principal, { kind: 'fcm', token: tokens.app });
    return { id: made.customer.id, principal, viewer: customerViewer(principal), conv: made.conversationId, tokens, code: made.code };
  }

  const senders = (opts: { webStatus?: number; fcmError?: string; fcmThrows?: boolean } = {}) => {
    const web: Array<{ endpoint: string; payload: Record<string, unknown> }> = [];
    const fcm: Array<{ tokens: readonly string[]; data: Record<string, string>; title: string; body: string; tag?: string }> = [];
    const read: Array<{ tokens: readonly string[]; message: unknown }> = [];
    const zalo: string[] = [];
    const dispatcher = (zaloOn = false) =>
      new ConnectPushDispatcher(
        { send: async (sub, payload) => { if (opts.webStatus) throw Object.assign(new Error('web'), { statusCode: opts.webStatus }); web.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) }); } },
        {
          sendEachForMulticast: async (tokens, m) => {
            if (opts.fcmThrows) throw new Error('fcm down');
            fcm.push({ tokens, data: (m as { data: Record<string, string> }).data, title: m.notification.title, body: m.notification.body, tag: m.tag });
            return tokens.map(() => (opts.fcmError ? { success: false, errorCode: opts.fcmError } : { success: true }));
          },
          sendReadEachForMulticast: async (tokens, message) => { read.push({ tokens, message }); return tokens.map(() => ({ success: true })); },
        },
        zaloOn ? ({ notifyNewMessage: async (i) => { zalo.push(i.phone); return true; } } as CustomerZaloNotifier) : null,
        async () => VAPID,
      );
    return { web, fcm, read, zalo, dispatcher };
  };

  /** Hợp đồng với ứng dụng khách (đối chiếu `ConnectLink.fromPushData` và `toWebLink` ở erp-mobile-connect/lib/features/connect/domain/connect_links.dart; chỉ đọc). */
  const mobileLink = (data: Record<string, string>) => {
    const type = data.type ?? data.eventType ?? '';
    if (!type.startsWith('connect.') || type.startsWith('connect.inbox.')) return null;
    return { tenantCode: (data.tenantCode ?? '').trim().toLowerCase(), conversationId: (data.conversationId ?? '').trim() || null };
  };

  it('NHÂN VIÊN (thay chuông): khách nhắn → đẩy cho người phụ trách bằng FCM + Web Push của chat nội bộ; người tắt thông báo hội thoại thì không; nhân viên nhắn thì không ai', async () => {
    const owner = await staff('Sale Đẩy');
    const c = await joined(owner, 'Khách Đẩy NV');
    const calls: Array<{ channel: string; userIds: readonly string[]; data?: Record<string, string> }> = [];
    const dispatcher = new ConnectStaffPushDispatcher({
      fcm: { sendToUsers: async (_db, userIds, message) => (calls.push({ channel: 'fcm', userIds, data: { ...message.data } }), { sent: userIds.length, removed: 0, failed: 0 }) },
      web: { sendToUsers: async (_db, userIds) => (calls.push({ channel: 'web', userIds }), { sent: userIds.length, removed: 0, failed: 0 }) },
    });
    await h.customers.chat.send(A().id, c.viewer, c.conv, { body: 'Em cần báo giá' });
    expect(await dispatcher.handle(A().pool, (await lastEvent()).payload)).toEqual({ recipients: 1, fcm: 1, webpush: 1 });
    expect(calls.map((x) => [x.channel, x.userIds])).toEqual([['fcm', [owner.userId]], ['web', [owner.userId]]]);
    expect(calls[0].data).toMatchObject({ type: 'connect.inbox.message', conversationId: c.conv, deepLink: `/connect/${c.conv}` });
    // Người phụ trách tắt thông báo hội thoại: không đẩy.
    const { chat, viewer, tenantId } = await h.staff.chatFor(owner);
    await chat.updatePrefs(tenantId, viewer, c.conv, { muted: true });
    await h.customers.chat.send(A().id, c.viewer, c.conv, { body: 'Anh ơi' });
    expect(await dispatcher.handle(A().pool, (await lastEvent()).payload)).toEqual({ recipients: 0, fcm: 0, webpush: 0 });
    await chat.updatePrefs(tenantId, viewer, c.conv, { muted: false });
    // Nhân viên nhắn khách: không đẩy cho nhân viên nào.
    await send(owner, c.conv, 'Dạ em gửi');
    expect(await dispatcher.handle(A().pool, (await lastEvent()).payload)).toEqual({ recipients: 0, fcm: 0, webpush: 0 });
  });

  it('số trên biểu tượng app: nhân viên = tổng chưa đọc tin khách trong "Của tôi" (tắt thông báo chỉ tính tin nhắc tên, đọc thì về 0); khách = tổng chưa đọc của khách', async () => {
    const owner = await staff('Sale Số');
    const other = await staff('Sale Ngoài');
    const c = await joined(owner, 'Khách Số');
    await h.customers.chat.send(A().id, c.viewer, c.conv, { body: 'Một' });
    await h.customers.chat.send(A().id, c.viewer, c.conv, { body: 'Hai' });
    const totals = await connectStaffUnreadTotals(A().pool, [owner.userId, other.userId]);
    expect(totals.get(owner.userId.toLowerCase())).toBe(2);
    expect(totals.get(other.userId.toLowerCase()) ?? 0).toBe(0);
    const { chat, viewer, tenantId } = await h.staff.chatFor(owner);
    await chat.updatePrefs(tenantId, viewer, c.conv, { muted: true });
    expect((await connectStaffUnreadTotals(A().pool, [owner.userId])).get(owner.userId.toLowerCase()) ?? 0).toBe(0);
    await chat.updatePrefs(tenantId, viewer, c.conv, { muted: false });
    await chat.markRead(tenantId, viewer, c.conv);
    expect((await connectStaffUnreadTotals(A().pool, [owner.userId])).get(owner.userId.toLowerCase()) ?? 0).toBe(0);
    // Khách: gói FCM mang tổng chưa đọc của khách.
    await send(owner, c.conv, 'Chào anh');
    await send(owner, c.conv, 'Báo giá đây');
    const badges: Array<number | undefined> = [];
    const dispatcher = new ConnectPushDispatcher(null, { sendEachForMulticast: async (tokens, m) => (badges.push((m as { badge?: number }).badge), tokens.map(() => ({ success: true }))) }, null, async () => VAPID);
    await dispatcher.handle(A().pool, tenantRef(), await lastEvent());
    expect(badges).toEqual([2]);
  });

  it('tin 1-1: tên doanh nghiệp là tiêu đề, tên nhân viên + xem trước, thẻ theo hội thoại, đường mở /<mã-dn>/chat/<id>; mọi thiết bị nhận; người gửi không nhận', async () => {
    const owner = await staff('Sale Một');
    const c = await joined(owner, 'Khách Một');
    await send(owner, c.conv, 'Báo giá đã gửi qua email nhé');
    const s = senders();
    const outcome = await s.dispatcher().handle(A().pool, tenantRef(), await lastEvent());
    expect(outcome).toMatchObject({ webpush: 1, fcm: 1 });
    expect(s.web[0].payload).toMatchObject({ type: 'connect.message', title: 'Công ty A', body: 'Sale Một: Báo giá đã gửi qua email nhé', tag: `connect:cty-a:${c.conv}`, tenantCode: 'cty-a', conversationId: c.conv, url: `/cty-a/chat/${c.conv}` });
    expect(s.fcm[0]).toMatchObject({ title: 'Công ty A', tag: `connect:cty-a:${c.conv}`, data: { type: 'connect.message', module: 'connect', tenantCode: 'cty-a', conversationId: c.conv, deepLink: `/cty-a/chat/${c.conv}` } });
    // Hợp đồng mobile: type bắt đầu connect. (không phải connect.inbox.), tenantCode + conversationId đủ để chuyển đúng doanh nghiệp rồi mở hội thoại; đường web trùng toWebLink.
    expect(mobileLink(s.fcm[0].data)).toEqual({ tenantCode: 'cty-a', conversationId: c.conv });
    expect(s.fcm[0].data.deepLink).toBe(`/${'cty-a'}/chat/${c.conv}`);
    // Gói thông báo không mang mã nhân viên, số điện thoại hay token.
    expect(JSON.stringify([s.web[0].payload, s.fcm[0].data])).not.toContain(owner.userId);
    // Khách tự nhắn: người gửi không nhận, người khác (không có) thì không ai nhận.
    await h.customers.chat.send(A().id, c.viewer, c.conv, { body: 'Cảm ơn' });
    const s2 = senders();
    expect(await s2.dispatcher().handle(A().pool, tenantRef(), await lastEvent())).toMatchObject({ webpush: 0, fcm: 0, zalo: 0 });
  });

  it('gom tin cùng hội thoại: cùng thẻ, thêm số tin chưa đọc; đã đọc thì đếm lại từ đầu', async () => {
    const owner = await staff('Sale Hai');
    const c = await joined(owner, 'Khách Hai');
    const s = senders();
    for (const body of ['một', 'hai', 'ba']) {
      await send(owner, c.conv, body);
      await s.dispatcher().handle(A().pool, tenantRef(), await lastEvent());
    }
    expect(s.web.map((w) => w.payload.tag)).toEqual(Array(3).fill(`connect:cty-a:${c.conv}`));
    expect(s.web[0].payload.body).toBe('Sale Hai: một');
    expect(s.web[2].payload.body).toBe('Sale Hai: ba (3 tin mới)');
    expect(s.fcm[2].data.unread).toBe('3');
    await h.customers.chat.markRead(A().id, c.viewer, c.conv);
    await send(owner, c.conv, 'bốn');
    await s.dispatcher().handle(A().pool, tenantRef(), await lastEvent());
    expect(s.web[3].payload.body).toBe('Sale Hai: bốn');
  });

  it('đang xem hội thoại (nhịp trong 30 giây) thì KHÔNG đẩy; hết nhịp thì đẩy; nhịp chỉ ghi cho hội thoại của mình', async () => {
    const owner = await staff('Sale Ba');
    const c = await joined(owner, 'Khách Ba');
    const other = await joined(owner, 'Khách Ba Khác');
    await rejects(h.customers.viewing(c.principal, other.conv), 404);
    await h.customers.viewing(c.principal, c.conv);
    await send(owner, c.conv, 'đang xem');
    const s = senders();
    expect(await s.dispatcher().handle(A().pool, tenantRef(), await lastEvent())).toMatchObject({ webpush: 0, fcm: 0, skipped: 1 });
    // Nhịp của hội thoại khác không chặn hội thoại này; nhịp cũ quá 30 giây thì hết tác dụng.
    await A().pool.query(`UPDATE connect_schema.customer_accounts SET viewing_at = now() - interval '31 seconds' WHERE id = $1`, [c.principal.accountId]);
    await send(owner, c.conv, 'hết nhịp');
    expect(await s.dispatcher().handle(A().pool, tenantRef(), await lastEvent())).toMatchObject({ webpush: 1, fcm: 1 });
  });

  it('tôn trọng kênh khách tắt, tắt tiếng hội thoại, ẩn xem trước (công ty hoặc khách)', async () => {
    const owner = await staff('Sale Bốn');
    const c = await joined(owner, 'Khách Bốn');
    const run = async (body: string) => {
      await send(owner, c.conv, body);
      const s = senders();
      const outcome = await s.dispatcher().handle(A().pool, tenantRef(), await lastEvent());
      return { s, outcome };
    };
    await h.customers.setNotifyPrefs(c.principal, { browser: false });
    expect((await run('kênh web tắt')).outcome).toMatchObject({ webpush: 0, fcm: 1 });
    await h.customers.setNotifyPrefs(c.principal, { browser: true, app: false });
    expect((await run('kênh app tắt')).outcome).toMatchObject({ webpush: 1, fcm: 0 });
    await h.customers.setNotifyPrefs(c.principal, { app: true, preview: false });
    const hidden = await run('bí mật số một');
    expect(String(hidden.s.web[0].payload.body)).toMatch(/^Bạn có tin nhắn mới từ Sale Bốn/);
    expect(JSON.stringify(hidden.s.fcm[0])).not.toContain('bí mật');
    await h.customers.setNotifyPrefs(c.principal, { preview: true });
    await A().pool.query(`UPDATE connect_schema.settings SET customer_push_preview = false`);
    expect(String((await run('bí mật số hai')).s.web[0].payload.body)).toMatch(/^Bạn có tin nhắn mới từ Sale Bốn/);
    await A().pool.query(`UPDATE connect_schema.settings SET customer_push_preview = true`);
    await h.customers.chat.updatePrefs(A().id, c.viewer, c.conv, { muted: true } as never);
    expect((await run('đã tắt tiếng')).outcome).toMatchObject({ webpush: 0, fcm: 0 });
  });

  it('tắt thông báo CÓ HẠN: còn hạn thì không đẩy, quá hạn thì đẩy lại; được @nhắc tên thì vẫn đẩy dù đang tắt (như phía nhân viên)', async () => {
    const owner = await staff('Sale Hạn');
    const c1 = await joined(owner, 'Khách Hạn 1');
    const c2 = await joined(owner, 'Khách Hạn 2');
    const group = await h.staff.createGroup(owner, { title: 'Nhóm hạn', customerIds: [c1.id, c2.id], staffUserIds: [] });
    const run = async (body: string, extra: Record<string, unknown> = {}) => {
      await send(owner, group.id, body, extra);
      const s = senders();
      await s.dispatcher().handle(A().pool, tenantRef(), await lastEvent());
      return s.fcm.flatMap((x) => x.tokens).sort();
    };
    await h.customers.chat.updatePrefs(A().id, c1.viewer, group.id, { muted: true, mutedUntil: new Date(Date.now() + 3_600_000).toISOString() });
    expect(await run('đang tắt có hạn')).toEqual([c2.tokens.app]);
    // @nhắc tên khách đang tắt: vẫn đẩy, lời có "đã nhắc bạn".
    await send(owner, group.id, 'Anh @Khách Hạn 1 xem giúp', { mentions: [c1.id] });
    const mention = senders();
    await mention.dispatcher().handle(A().pool, tenantRef(), await lastEvent());
    expect(mention.fcm.flatMap((x) => x.tokens).sort()).toEqual([c1.tokens.app, c2.tokens.app].sort());
    expect(String(mention.web.find((w) => w.endpoint === c1.tokens.web)?.payload.body)).toContain('đã nhắc bạn');
    // Hạn đã qua (máy chưa kịp bật lại cờ): coi như đã bật thông báo.
    await A().pool.query(`UPDATE connect_schema.conversation_prefs SET muted_until = now() - interval '1 minute' WHERE conversation_id = $1 AND participant_id = $2`, [group.id, c1.id]);
    expect(await run('hết hạn tắt')).toEqual([c1.tokens.app, c2.tokens.app].sort());
    // Tắt vô thời hạn: không đẩy.
    await h.customers.chat.updatePrefs(A().id, c1.viewer, group.id, { muted: true });
    expect(await run('tắt hẳn')).toEqual([c2.tokens.app]);
  });

  it('nhóm: mọi khách trừ người gửi, bỏ khách tắt tiếng và khách đã rời; @nhắc tên đổi lời; tin của khách báo khách khác', async () => {
    const owner = await staff('Sale Năm');
    const c1 = await joined(owner, 'Khách Nhóm 1');
    const c2 = await joined(owner, 'Khách Nhóm 2');
    const c3 = await joined(owner, 'Khách Nhóm 3');
    const c4 = await joined(owner, 'Khách Nhóm 4');
    const group = await h.staff.createGroup(owner, { title: 'Dự án X', customerIds: [c1.id, c2.id, c3.id, c4.id], staffUserIds: [] });
    await h.customers.chat.updatePrefs(A().id, c3.viewer, group.id, { muted: true } as never);
    await h.customers.leave(c4.principal, group.id);
    await send(owner, group.id, 'Chào cả nhóm');
    const s = senders();
    await s.dispatcher().handle(A().pool, tenantRef(), await lastEvent());
    expect(s.fcm.flatMap((x) => x.tokens).sort()).toEqual([c1.tokens.app, c2.tokens.app].sort());
    expect(s.web[0].payload.body).toBe('Sale Năm (Dự án X): Chào cả nhóm');
    // Nhắc tên c1.
    await send(owner, group.id, `Anh @Khách Nhóm 1 xem giúp`, { mentions: [c1.id] });
    const s2 = senders();
    await s2.dispatcher().handle(A().pool, tenantRef(), await lastEvent());
    const mention = s2.web.find((w) => w.endpoint === c1.tokens.web);
    const plain = s2.web.find((w) => w.endpoint === c2.tokens.web);
    expect(String(mention?.payload.body)).toContain('đã nhắc bạn');
    expect(String(plain?.payload.body)).not.toContain('đã nhắc bạn');
    // Khách 1 nhắn: người gửi không nhận, khách 2 nhận (khách 3 tắt tiếng, khách 4 đã rời).
    await h.customers.chat.send(A().id, c1.viewer, group.id, { body: 'Em đã xem' });
    const s3 = senders();
    await s3.dispatcher().handle(A().pool, tenantRef(), await lastEvent());
    expect(s3.fcm.flatMap((x) => x.tokens)).toEqual([c2.tokens.app]);
  });

  it('thông báo thêm vào nhóm và bình chọn mới (connect.notice) đi đúng người, không báo người tạo', async () => {
    const owner = await staff('Sale Sáu');
    const c1 = await joined(owner, 'Khách Thêm 1');
    const c2 = await joined(owner, 'Khách Thêm 2');
    const group = await h.staff.createGroup(owner, { title: 'Nhóm báo giá', customerIds: [c1.id], staffUserIds: [] });
    const s = senders();
    await s.dispatcher().handle(A().pool, tenantRef(), await lastEvent(A(), 'connect.notice'));
    expect(s.web[0].payload).toMatchObject({ body: 'Sale Sáu đã thêm bạn vào nhóm "Nhóm báo giá"', url: `/cty-a/chat/${group.id}` });
    expect(s.fcm[0].data.type).toBe('connect.notice');
    await h.staff.updateGroup(owner, group.id, { addCustomerIds: [c2.id] });
    const s2 = senders();
    await s2.dispatcher().handle(A().pool, tenantRef(), await lastEvent(A(), 'connect.notice'));
    expect(s2.fcm.flatMap((x) => x.tokens)).toEqual([c2.tokens.app]);
    // Bình chọn do khách 1 tạo: khách 2 nhận, khách 1 không.
    await h.customers.chat.groups.createPoll(A().id, c1.viewer, group.id, { question: 'Họp mấy giờ?', options: ['8h', '9h'] });
    const s3 = senders();
    await s3.dispatcher().handle(A().pool, tenantRef(), await lastEvent(A(), 'connect.notice'));
    expect(s3.web.map((w) => w.endpoint)).toEqual([c2.tokens.web]);
    expect(s3.web[0].payload.body).toBe('Khách Thêm 1 tạo bình chọn: Họp mấy giờ?');
    // Xem trước tắt: chỉ "Bạn có thông báo mới".
    await h.customers.setNotifyPrefs(c2.principal, { preview: false });
    await h.customers.chat.groups.createPoll(A().id, c1.viewer, group.id, { question: 'Câu hỏi riêng tư', options: ['a', 'b'] });
    const s4 = senders();
    await s4.dispatcher().handle(A().pool, tenantRef(), await lastEvent(A(), 'connect.notice'));
    expect(s4.web[0].payload.body).toBe('Bạn có thông báo mới');
  });

  it('không gửi trùng khi worker thử lại: lỗi tạm ở Web Push → kênh ứng dụng vẫn gửi và được ghi; thử lại chỉ gửi kênh còn thiếu', async () => {
    const owner = await staff('Sale Bảy');
    const c = await joined(owner, 'Khách Bảy');
    await send(owner, c.conv, 'thử lại');
    const event = await lastEvent();
    const failing = senders({ webStatus: 503 });
    await expect(failing.dispatcher().handle(A().pool, tenantRef(), event)).rejects.toBeInstanceOf(ConnectPushTransientError);
    expect(failing.fcm).toHaveLength(1);
    expect(failing.web).toHaveLength(0);
    // Lần thử lại: Web Push đã hồi phục; ứng dụng KHÔNG bị gửi lại.
    const retry = senders();
    expect(await retry.dispatcher().handle(A().pool, tenantRef(), event)).toMatchObject({ webpush: 1, fcm: 0 });
    expect(retry.fcm).toHaveLength(0);
    // Chạy lại lần nữa (giao lại hàng đợi): không gửi gì thêm.
    const again = senders();
    expect(await again.dispatcher().handle(A().pool, tenantRef(), event)).toMatchObject({ webpush: 0, fcm: 0 });
    expect((await A().pool.query(`SELECT channel FROM connect_schema.push_deliveries WHERE event_id = $1 ORDER BY channel`, [event.id])).rows.map((r) => r.channel)).toEqual(['fcm', 'webpush']);
    // Lỗi mạng (không có mã) và lỗi FCM tạm cũng là lỗi tạm; lỗi vĩnh viễn (400) thì không thử lại.
    await send(owner, c.conv, 'lỗi FCM');
    await expect(senders({ fcmThrows: true }).dispatcher().handle(A().pool, tenantRef(), await lastEvent())).rejects.toBeInstanceOf(ConnectPushTransientError);
    await send(owner, c.conv, 'lỗi 400');
    await expect(senders({ webStatus: 400 }).dispatcher().handle(A().pool, tenantRef(), await lastEvent())).resolves.toBeDefined();
  });

  it('token chết bị xoá (Web Push 404/410, FCM unregistered), kênh khác vẫn gửi; thiết bị bị vô hiệu không nhận nữa', async () => {
    const owner = await staff('Sale Tám');
    const c = await joined(owner, 'Khách Tám');
    await send(owner, c.conv, 'dọn token');
    const dead = senders({ webStatus: 410, fcmError: 'messaging/registration-token-not-registered' });
    expect(await dead.dispatcher().handle(A().pool, tenantRef(), await lastEvent())).toMatchObject({ webpush: 0, fcm: 0 });
    expect((await A().pool.query(`SELECT count(*)::int AS n FROM connect_schema.customer_devices WHERE account_id = $1 AND disabled_at IS NULL`, [c.principal.accountId])).rows[0].n).toBe(0);
    await send(owner, c.conv, 'sau khi dọn');
    const after = senders();
    expect(await after.dispatcher().handle(A().pool, tenantRef(), await lastEvent())).toMatchObject({ webpush: 0, fcm: 0 });
    expect(after.web).toHaveLength(0);
  });

  it('đăng xuất / ngắt thiết bị huỷ đăng ký; khách đăng ký lại thì nhận lại; địa chỉ lạ bị từ chối', async () => {
    const owner = await staff('Sale Chín');
    const c = await joined(owner, 'Khách Chín');
    await rejects(h.customers.registerDevice(c.principal, { kind: 'webpush', token: 'https://evil.example.com/x', keys: { p256dh: 'p', auth: 'a' } }), 400);
    await rejects(h.customers.registerDevice(c.principal, { kind: 'fcm', token: 'ngắn' }), 400);
    await h.customers.removeDevice(c.principal, 'webpush', c.tokens.web);
    await send(owner, c.conv, 'sau khi huỷ web');
    const s = senders();
    expect(await s.dispatcher().handle(A().pool, tenantRef(), await lastEvent())).toMatchObject({ webpush: 0, fcm: 1 });
    await h.auth.logout(c.principal);
    await send(owner, c.conv, 'sau khi đăng xuất');
    const s2 = senders();
    expect(await s2.dispatcher().handle(A().pool, tenantRef(), await lastEvent())).toMatchObject({ webpush: 0, fcm: 0 });
  });

  it('khách chờ tham gia chưa có thiết bị: không lỗi, không gửi; khách có thiết bị ở tenant khác không bao giờ nhận thông báo của tenant này', async () => {
    const owner = await staff('Sale Mười');
    const pending = await h.staff.createCustomer(owner, { displayName: 'Khách Chờ', firstMessage: 'xin chào' }, A().slug);
    const s = senders();
    expect(await s.dispatcher(true).handle(A().pool, tenantRef(), await lastEvent())).toEqual({ webpush: 0, fcm: 0, zalo: 0, skipped: 0 });
    void pending;
    // Tenant B: khách đăng ký CÙNG token; tin của tenant A không tới đó, tin của B tới đúng B.
    const ownerB = await h.tenants.b.newStaff('Sale B', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all']);
    const bCustomer = await joined(ownerB, 'Khách B', { web: true, app: true }, h.tenants.b);
    const c = await joined(owner, 'Khách A');
    await h.customers.registerDevice(bCustomer.principal, { kind: 'fcm', token: c.tokens.app });
    await send(owner, c.conv, 'chỉ cho tenant A');
    const sA = senders();
    await sA.dispatcher().handle(A().pool, tenantRef(), await lastEvent());
    expect(sA.fcm.flatMap((x) => x.tokens)).toEqual([c.tokens.app]);
    // Đưa sự kiện của A vào DB của B: hội thoại không tồn tại ở B nên không có ai nhận.
    const crossed = senders();
    expect(await crossed.dispatcher().handle(h.tenants.b.pool, tenantRef(h.tenants.b), await lastEvent())).toMatchObject({ webpush: 0, fcm: 0, zalo: 0 });
    expect(crossed.fcm).toHaveLength(0);
  });

  it('Zalo: chỉ khi không kênh đẩy nào, khách đã xác minh số và bật Zalo; hạn mức theo ngày của công ty; tin hệ thống không đẩy', async () => {
    const owner = await staff('Sale Zalo Ba');
    const make = async (name: string, phone: string) => {
      const made = await h.staff.createCustomer(owner, { displayName: name, phone }, A().slug);
      await h.auth.startGuest({ tenantCode: A().slug, invitationCode: made.code }, CTX(freshIp()));
      await A().pool.query(`UPDATE connect_schema.customer_identities SET verified_at = now() WHERE account_id = $1`, [made.customer.id]);
      return made;
    };
    const one = await make('Zalo Một', '0966 111 001');
    const two = await make('Zalo Hai', '0966 111 002');
    await A().pool.query(`UPDATE connect_schema.settings SET zalo_notice_daily_max = 1`);
    await send(owner, one.conversationId, 'một');
    const s = senders();
    expect(await s.dispatcher(true).handle(A().pool, tenantRef(), await lastEvent())).toMatchObject({ zalo: 1 });
    await send(owner, two.conversationId, 'hai');
    expect(await s.dispatcher(true).handle(A().pool, tenantRef(), await lastEvent())).toMatchObject({ zalo: 0, skipped: 1 });
    await A().pool.query(`UPDATE connect_schema.settings SET zalo_notice_daily_max = 0`);
    await A().pool.query(`UPDATE connect_schema.customer_accounts SET zalo_notified_at = NULL`);
    await send(owner, two.conversationId, 'ba');
    expect(await s.dispatcher(true).handle(A().pool, tenantRef(), await lastEvent())).toMatchObject({ zalo: 0 });
    expect(s.zalo).toEqual(['+84966111001']);
    // Tin hệ thống không đẩy.
    const event = await lastEvent();
    expect(await s.dispatcher(true).handle(A().pool, tenantRef(), { ...event, id: randomUUID(), payload: { ...(event.payload as object), senderType: 'system' } })).toEqual({ webpush: 0, fcm: 0, zalo: 0, skipped: 0 });
  });

  it('đánh dấu đã đọc lặp lại không phát thêm sự kiện (chống vòng lặp giao diện <-> realtime)', async () => {
    const owner = await staff('Sale Chống Lặp');
    const c = await joined(owner, 'Khách Đọc Lặp');
    await send(owner, c.conv, 'xin chào');
    const count = async () =>
      Number((await A().pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM integration_schema.outbox_events WHERE event_type = 'connect.conversation.changed' AND payload->'payload'->>'change' = 'read' AND payload->'payload'->>'conversationId' = $1`, [c.conv])).rows[0].n);
    await h.customers.chat.markRead(A().id, c.viewer, c.conv);
    const first = await count();
    expect(first).toBeGreaterThanOrEqual(1);
    await h.customers.chat.markRead(A().id, c.viewer, c.conv);
    await h.customers.chat.markRead(A().id, c.viewer, c.conv);
    expect(await count()).toBe(first);
    // Có tin mới thì đọc lại phải phát sự kiện (vị trí đã đọc tiến).
    await send(owner, c.conv, 'tin mới');
    await h.customers.chat.markRead(A().id, c.viewer, c.conv);
    expect(await count()).toBe(first + 1);
  });

  it('đã đọc ở một thiết bị: gói im lặng gỡ thông báo trên các thiết bị ứng dụng của CHÍNH khách đó, không ai khác', async () => {
    const owner = await staff('Sale Mười Một');
    const c = await joined(owner, 'Khách Đọc');
    const other = await joined(owner, 'Khách Khác');
    await send(owner, c.conv, 'xin chào');
    await h.customers.chat.markRead(A().id, c.viewer, c.conv);
    const change = await lastEvent(A(), 'connect.conversation.changed');
    const s = senders();
    expect(await s.dispatcher().handleRead(A().pool, tenantRef(), change.payload)).toBe(1);
    expect(s.read).toHaveLength(1);
    expect(s.read[0].tokens).toEqual([c.tokens.app]);
    expect(s.read[0].message).toMatchObject({ read: true, conversationId: c.conv, tag: `connect:cty-a:${c.conv}` });
    expect(JSON.stringify(s.read)).not.toContain(other.tokens.app);
    // Chỉ khi chính khách đọc (nhân viên đọc không gỡ thông báo của khách).
    expect(await s.dispatcher().handleRead(A().pool, tenantRef(), { ...(change.payload as object), actorType: 'staff' })).toBe(0);
  });

  it('thông báo cho NHÂN VIÊN về khách: chỉ người phụ trách / được giao / thành viên nhóm; nhân viên ngoài phạm vi không nhận; deep link mở đúng hội thoại', async () => {
    const owner = await staff('Sale Phụ Trách');
    const helper = await A().newStaff('Người được giao', [], ['connect.inbox.view']);
    const outsider = await A().newStaff('Người ngoài phạm vi', [], ['connect.inbox.view']);
    const c = await joined(owner, 'Khách Nhân Viên');
    await h.staff.shareCustomer(owner, c.id, { userIds: [helper.userId] });
    await h.customers.chat.send(A().id, c.viewer, c.conv, { body: 'cần hỗ trợ' });
    const direct = (await lastEvent()).payload as { staffRecipientIds: string[]; deepLink: string; recipientPermissions: string[] };
    expect([...direct.staffRecipientIds].sort()).toEqual([owner.userId, helper.userId].sort());
    expect(direct.staffRecipientIds).not.toContain(outsider.userId);
    expect(direct.deepLink).toBe(`/connect/${c.conv}`);
    expect(direct.recipientPermissions).toEqual([]);
    // Nhóm: chỉ nhân viên là thành viên nhóm (và người phụ trách nếu có) nhận tin của khách.
    const c2 = await joined(owner, 'Khách Nhóm Nhân Viên');
    const group = await h.staff.createGroup(owner, { title: 'Nhóm NV', customerIds: [c.id, c2.id], staffUserIds: [helper.userId] });
    await h.customers.chat.send(A().id, c2.viewer, group.id, { body: 'chào nhóm' });
    const inGroup = (await lastEvent()).payload as { staffRecipientIds: string[] };
    expect([...inGroup.staffRecipientIds].sort()).toEqual([owner.userId, helper.userId].sort());
    expect(inGroup.staffRecipientIds).not.toContain(outsider.userId);
    // Khách chưa phân công (hộp thư chung): báo theo quyền Hộp thư chung, không theo quyền xem hộp thư nói chung.
    const shared = await h.staff.createInvitation(owner, { shared: true }, A().slug);
    const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: shared.code, displayName: 'Khách Chung' }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const sharedPrincipal: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: 'Khách Chung' };
    const sharedConv = (await h.customers.list(sharedPrincipal)).items[0].id;
    await h.customers.chat.send(A().id, customerViewer(sharedPrincipal), sharedConv, { body: 'xin chào' });
    expect(((await lastEvent()).payload as { recipientPermissions: string[]; staffRecipientIds: string[] })).toMatchObject({ recipientPermissions: ['connect.inbox.shared'], staffRecipientIds: [] });
  });
});
