import { CONNECT_AUTO_DELETED_TEXT } from '@enterprise-platform/contracts-connect';
import { ADMIN_URL, buildHarness, CTX, type Harness } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import { ConnectCustomerSettingsService } from './connect-customer-settings.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

/**
 * Quyền riêng tư của khách áp ở máy chủ (phần W1, mẫu màn 11): đã xem, đang nhập, lưu lịch sử, tự xoá tin, xoá toàn bộ, xuất PDF, dung lượng.
 * Cột `customer_accounts.privacy` thuộc migration 0072 (phần tài khoản): bài này tự thêm cột nếu DB thử chưa có (như sau khi deploy đủ các phần).
 */
integration('SVN Connect: quyền riêng tư của khách (PostgreSQL tạm)', () => {
  let h: Harness;
  let settings: ConnectCustomerSettingsService;
  let ipSeq = 0;
  const freshIp = () => `198.51.104.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;

  beforeAll(async () => {
    h = await buildHarness();
    for (const t of [h.tenants.a, h.tenants.b]) await t.pool.query(`ALTER TABLE connect_schema.customer_accounts ADD COLUMN IF NOT EXISTS privacy jsonb NOT NULL DEFAULT '{}'::jsonb`);
    settings = new ConnectCustomerSettingsService(h.databases, h.chat, h.customers, null);
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  });

  async function pair(name = 'Khách Riêng Tư') {
    const staff = await A().newStaff('NV Riêng Tư', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all']);
    const made = await h.staff.createCustomer(staff, { displayName: name }, A().slug);
    const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: made.code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    const sv = await h.staff.chatFor(staff);
    return { staff, principal, viewer: customerViewer(principal), conv: made.conversationId, sv };
  }

  it('tự xoá: tin khách gửi có hạn; hết hạn thì khách không còn thấy (trang, tìm, danh sách), nhân viên thấy "Tin đã tự xoá", tệp không tải được, dòng vẫn còn trong CSDL', async () => {
    const { principal, viewer, conv, sv } = await pair();
    await settings.updatePrivacy(principal, { autoDelete: '24h' });
    const sent = await h.customers.chat.send(A().id, viewer, conv, { body: 'Mã giảm giá BIMAT-24' });
    expect(Date.parse(sent.message.expiresAt as string) - Date.now()).toBeGreaterThan(23 * 3_600_000);
    await A().pool.query(`UPDATE connect_schema.messages SET expires_at = now() - interval '1 minute' WHERE id = $1`, [sent.message.id]);

    expect((await h.customers.chat.page(A().id, viewer, conv, {})).messages.map((m) => m.id)).not.toContain(sent.message.id);
    expect((await h.customers.chat.search(A().id, viewer, conv, { q: 'BIMAT' })).messages).toHaveLength(0);
    expect((await sv.chat.search(sv.tenantId, sv.viewer, conv, { q: 'BIMAT' })).messages).toHaveLength(0);
    const staffView = (await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).messages.find((m) => m.id === sent.message.id);
    expect(staffView).toMatchObject({ body: CONNECT_AUTO_DELETED_TEXT, autoDeleted: true, attachments: [] });
    await rejects(sv.chat.react(sv.tenantId, sv.viewer, sent.message.id, 'like'), 409);
    const kept = (await A().pool.query(`SELECT body FROM connect_schema.messages WHERE id = $1`, [sent.message.id])).rows[0];
    expect(kept.body).toBe('Mã giảm giá BIMAT-24');
    const preview = (await A().pool.query(`SELECT last_message_preview FROM connect_schema.conversations WHERE id = $1`, [conv])).rows[0];
    expect(preview.last_message_preview).not.toContain('BIMAT');
  });

  it('doanh nghiệp tắt "cho khách tự xoá": khách không bật được, tin mới không có hạn', async () => {
    const { principal, viewer, conv } = await pair('Khách Không Tự Xoá');
    await settings.updatePrivacy(principal, { autoDelete: '7d' });
    await A().pool.query(`UPDATE connect_schema.settings SET customer_auto_delete_allowed = false WHERE id = 1`);
    try {
      const sent = await h.customers.chat.send(A().id, viewer, conv, { body: 'không hạn' });
      expect(sent.message.expiresAt).toBeUndefined();
      await settings.updatePrivacy(principal, { autoDelete: 'off' });
      await rejects(settings.updatePrivacy(principal, { autoDelete: '30d' }), 403);
    } finally {
      await A().pool.query(`UPDATE connect_schema.settings SET customer_auto_delete_allowed = true WHERE id = 1`);
    }
  });

  it('tắt "Đã xem": nhân viên không thấy vị trí đã đọc của khách (vẫn thấy đã nhận); tắt "đang nhập": không ai nhận', async () => {
    const { principal, viewer, conv, sv } = await pair('Khách Ẩn Đã Xem');
    await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'Chào anh' });
    await h.customers.chat.markRead(A().id, viewer, conv);
    const before = (await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).members.find((m) => m.userId === principal.accountId);
    expect(before?.lastReadAt).not.toBeNull();
    await settings.updatePrivacy(principal, { readReceipts: false, typingIndicator: false });
    const after = (await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).members.find((m) => m.userId === principal.accountId);
    expect(after?.lastReadAt).toBeNull();
    expect(after?.lastDeliveredAt).not.toBeNull();
    expect(await h.customers.typingRecipients(A().id, principal.accountId, conv)).toEqual({ customers: [], staffUserIds: [] });
  });

  it('lưu lịch sử 1 tháng: khách không thấy tin cũ hơn mốc (trang, ảnh/tệp, xuất PDF), nhân viên vẫn thấy đủ', async () => {
    const { principal, viewer, conv, sv } = await pair('Khách Lưu Ngắn');
    const old = await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'Tin cũ https://example.com/cu' });
    await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'Tin mới' });
    await A().pool.query(`UPDATE connect_schema.messages SET created_at = now() - interval '60 days' WHERE id = $1`, [old.message.id]);
    await settings.updatePrivacy(principal, { historyRetention: '1m' });
    expect((await h.customers.chat.page(A().id, viewer, conv, {})).messages.map((m) => m.body)).not.toContain('Tin cũ https://example.com/cu');
    expect((await h.customers.chat.shared(A().id, viewer, conv, { kind: 'link' })).items).toHaveLength(0);
    expect((await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).messages.map((m) => m.id)).toContain(old.message.id);
    const exported = await settings.exportPdf(principal, conv);
    expect(exported.pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(exported.fileName).toMatch(/^tro-chuyen-.+\.pdf$/);
  });

  it('xoá toàn bộ cuộc trò chuyện: chỉ phía khách, nhân viên vẫn còn đủ; xuất PDF người ngoài → 404; công ty tắt xuất → 403', async () => {
    const { principal, viewer, conv, sv } = await pair('Khách Xoá Hết');
    await sv.chat.send(sv.tenantId, sv.viewer, conv, { body: 'Báo giá' });
    expect((await settings.clearAll(principal)).count).toBeGreaterThan(0);
    expect((await h.customers.list(principal)).items).toHaveLength(0);
    expect((await h.customers.chat.page(A().id, viewer, conv, {})).messages).toHaveLength(0);
    expect((await sv.chat.page(sv.tenantId, sv.viewer, conv, {})).messages.map((m) => m.body)).toContain('Báo giá');
    const stranger = await pair('Khách Lạ');
    await rejects(settings.exportPdf(stranger.principal, conv), 404);
    await A().pool.query(`UPDATE connect_schema.settings SET customer_export_allowed = false WHERE id = 1`);
    try {
      await rejects(settings.exportPdf(principal, conv), 403);
    } finally {
      await A().pool.query(`UPDATE connect_schema.settings SET customer_export_allowed = true WHERE id = 1`);
    }
  });

  it('dung lượng & lưu trữ: tệp đã gửi/nhận và tổng dung lượng, chỉ hội thoại của chính khách', async () => {
    const { principal, viewer, conv } = await pair('Khách Dung Lượng');
    const init = await h.customers.initiateAttachment(principal, { conversationId: conv, fileName: 'a.pdf', contentType: 'application/pdf', sizeBytes: 1234 });
    const key = (await A().pool.query(`SELECT storage_key FROM connect_schema.attachments WHERE id = $1`, [init.attachment.id])).rows[0].storage_key as string;
    h.storage.objects.set(key, { sizeBytes: 1234, contentType: 'application/pdf' });
    await h.customers.completeAttachment(principal, init.attachment.id);
    await h.customers.chat.send(A().id, viewer, conv, { body: 'tệp', attachmentIds: [init.attachment.id] });
    const summary = await settings.storage(principal, {});
    expect(summary).toMatchObject({ sentBytes: 1234, sentCount: 1, receivedCount: 0 });
    expect(summary.items[0]).toMatchObject({ fileName: 'a.pdf', direction: 'sent', sizeBytes: 1234 });
    expect(JSON.stringify(summary)).not.toContain('storage_key');
    expect((await settings.storage((await pair('Khách Khác')).principal, {})).items).toHaveLength(0);
  });
});
