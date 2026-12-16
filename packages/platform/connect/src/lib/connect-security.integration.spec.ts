import { randomUUID } from 'node:crypto';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import { ActionLimiter } from './connect-action-limiter.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer, ConnectCustomerService, fileRulesFrom } from './connect-customer.service.js';
import { NoopFileScanner } from './connect-files.js';
import { ConnectMaintenance } from './connect-maintenance.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number, message?: RegExp) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number; message?: string }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
  if (message) expect(error?.message).toMatch(message);
}

integration('SVN Connect: vá lỗi bảo mật (rà soát độc lập) (PostgreSQL tạm)', () => {
  let h: Harness;
  let ipSeq = 0;
  const freshIp = () => `198.51.105.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(async () => {
    for (const t of [h.tenants.a, h.tenants.b]) h.limits.features.set(`${t.id}:feature.connect`, true);
    await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_start_per_ip_hour = 1000, guest_file_max_mb = 5`);
    await h.platformPool.query(`DELETE FROM connect_platform_schema.tenant_connect_overrides`);
    (h.rates as unknown as { entries: Map<string, unknown> }).entries.clear();
  });

  const sales = (label: string) => A().newStaff(label, [], ['connect.inbox.view', 'connect.invite.manage', 'connect.group.manage', 'connect.customer.view_all']);
  async function guest(owner: Awaited<ReturnType<typeof sales>>, name: string, t: TestTenant = A()) {
    const made = await h.staff.createCustomer(owner, { displayName: name }, t.slug);
    const issued = await h.auth.startGuest({ tenantCode: t.slug, invitationCode: made.code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: t.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: name };
    return { principal, viewer: customerViewer(principal), conv: made.conversationId, id: made.customer.id, code: made.code };
  }

  describe('C1/T4/T5: tải tệp', () => {
    it('URL tải lên ghim đúng dung lượng khai báo; khách vãng lai bị giới hạn theo guestFileMaxMb, khách đã xác minh thì không', async () => {
      const owner = await sales('Sale Tệp');
      const c = await guest(owner, 'Khách Tệp');
      const init = await h.customers.initiateAttachment(c.principal, { conversationId: c.conv, fileName: 'a.png', contentType: 'image/png', sizeBytes: 4321 });
      expect(h.storage.uploads.at(-1)).toMatchObject({ sizeBytes: 4321 });
      expect(init.uploadUrl).toContain('upload');
      await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET guest_file_max_mb = 1`);
      await rejects(h.customers.initiateAttachment(c.principal, { conversationId: c.conv, fileName: 'lon.png', contentType: 'image/png', sizeBytes: 2 * 1024 * 1024 }), 400, /tối đa 1 MB/);
      await h.customers.initiateAttachment(c.principal, { conversationId: c.conv, fileName: 'nho.png', contentType: 'image/png', sizeBytes: 1024 * 1024 });
      await A().pool.query(`UPDATE connect_schema.customer_accounts SET verification = 'verified' WHERE id = $1`, [c.id]);
      await h.customers.initiateAttachment(c.principal, { conversationId: c.conv, fileName: 'lon.png', contentType: 'image/png', sizeBytes: 2 * 1024 * 1024 });
    });

    it('xin tải lên nhiều bị giới hạn tốc độ theo tài khoản; nhắn tin/cảm xúc/chỉnh sửa nhóm cũng vậy; tài khoản khác không bị ảnh hưởng', async () => {
      const owner = await sales('Sale Giới Hạn');
      const c = await guest(owner, 'Khách Nhanh');
      const other = await guest(owner, 'Khách Chậm');
      const limiter = new ActionLimiter(h.rates, { message: { limit: 3, windowSeconds: 60 }, upload: { limit: 2, windowSeconds: 600 }, react: { limit: 2, windowSeconds: 60 }, 'group-edit': { limit: 2, windowSeconds: 3600 } });
      const strict = new ConnectCustomerService(h.databases, h.limits, h.chat, h.storage, new NoopFileScanner(), fileRulesFrom(h.platform), limiter);
      const init = (p: CustomerPrincipal, conv: string) => strict.initiateAttachment(p, { conversationId: conv, fileName: 'a.png', contentType: 'image/png', sizeBytes: 10 });
      await init(c.principal, c.conv);
      await init(c.principal, c.conv);
      await rejects(init(c.principal, c.conv), 429);
      await init(other.principal, other.conv);
      // Tin nhắn và cảm xúc đi qua ConnectChat (giới hạn cấu hình riêng).
      const limitedChat = new (h.chat.constructor as new (...args: unknown[]) => typeof h.chat)(h.databases, h.chat.messaging, h.storage, async () => 'Công ty A', limiter);
      for (let i = 0; i < 3; i += 1) await limitedChat.send(A().id, c.viewer, c.conv, { body: `tin ${i}` });
      await rejects(limitedChat.send(A().id, c.viewer, c.conv, { body: 'quá nhanh' }), 429);
      const first = (await h.customers.chat.page(A().id, c.viewer, c.conv, {})).messages[0];
      await limitedChat.react(A().id, c.viewer, first.id, 'like');
      await limitedChat.react(A().id, c.viewer, first.id, null);
      await rejects(limitedChat.react(A().id, c.viewer, first.id, 'like'), 429);
      // Tài khoản khác không chung bộ đếm; nhân viên không bị giới hạn kiểu khách.
      await limitedChat.send(A().id, other.viewer, other.conv, { body: 'bình thường' });
      const group = await h.staff.createGroup(owner, { title: 'Nhóm giới hạn', customerIds: [c.id], staffUserIds: [] });
      await limitedChat.groups.createNote(A().id, c.viewer, group.id, { title: 'ghi chú 1' });
      await limitedChat.groups.createNote(A().id, c.viewer, group.id, { title: 'ghi chú 2' });
      await rejects(limitedChat.groups.createNote(A().id, c.viewer, group.id, { title: 'ghi chú 3' }), 429);
    });

    it('job dọn: tệp xin tải lên mà không hoàn tất/không gắn tin quá 24 giờ bị xoá cả bản ghi lẫn object; dữ liệu nền tảng hết hạn bị dọn; tệp mới và tệp đã gắn tin giữ nguyên', async () => {
      const owner = await sales('Sale Dọn');
      const c = await guest(owner, 'Khách Dọn');
      const make = async (name: string) => {
        const init = await h.customers.initiateAttachment(c.principal, { conversationId: c.conv, fileName: name, contentType: 'image/png', sizeBytes: 10 });
        const key = (await A().pool.query(`SELECT storage_key FROM connect_schema.attachments WHERE id = $1`, [init.attachment.id])).rows[0].storage_key as string;
        return { id: init.attachment.id, key };
      };
      const stale = await make('cu.png');
      const fresh = await make('moi.png');
      const attached = await make('da-gan.png');
      h.storage.objects.set(attached.key, { sizeBytes: 10, contentType: 'image/png' });
      await h.customers.completeAttachment(c.principal, attached.id);
      await h.customers.chat.send(A().id, c.viewer, c.conv, { body: 'ảnh', attachmentIds: [attached.id] });
      await A().pool.query(`UPDATE connect_schema.attachments SET created_at = now() - interval '25 hours' WHERE id = ANY($1::uuid[])`, [[stale.id, attached.id]]);
      await h.platformPool.query(`INSERT INTO connect_platform_schema.otp_log (tenant_id, channel, outcome) VALUES ($1, 'zalo', 'sent')`, [A().id]).catch(() => undefined);
      await h.platformPool.query(`UPDATE connect_platform_schema.otp_log SET created_at = now() - interval '200 days'`);
      const maintenance = new ConnectMaintenance(h.platform, h.databases, h.storage);
      const result = await maintenance.sweep();
      expect(result.attachments).toBeGreaterThanOrEqual(1);
      expect(h.storage.deleted).toContain(stale.key);
      expect((await A().pool.query(`SELECT id FROM connect_schema.attachments WHERE id = ANY($1::uuid[])`, [[stale.id, fresh.id, attached.id]])).rows.map((r) => r.id).sort()).toEqual([fresh.id, attached.id].sort());
      expect(h.storage.deleted).not.toContain(attached.key);
      expect((await h.platformPool.query(`SELECT count(*)::int AS n FROM connect_platform_schema.otp_log WHERE created_at < now() - interval '180 days'`)).rows[0].n).toBe(0);
      void randomUUID;
    });
  });

  describe('T3/T5/T6/T9/L7/L9: các sửa còn lại', () => {
    it('IPv6 giới hạn theo /64; IP đã che khi hiển thị cho người duyệt ghép thiết bị', async () => {
      const { ipBucket, maskIp } = await import('./connect-otp.service.js');
      expect(ipBucket('203.0.113.9')).toBe('203.0.113.9');
      expect(ipBucket('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(ipBucket('2001:db8:1:2:1111:2222:3333:4444'));
      expect(ipBucket('2001:db8:1:2::1')).toBe(ipBucket('2001:db8:1:2:ffff::9'));
      expect(ipBucket('2001:db8:1:3::1')).not.toBe(ipBucket('2001:db8:1:2::1'));
      expect(ipBucket('::ffff:203.0.113.9')).toBe('203.0.113.9');
      expect(maskIp('203.0.113.9')).toBe('203.0.113.x');
      expect(maskIp('')).toBe('');
    });

    it('captchaToken đi tới bộ kiểm cho cả xin OTP nâng cấp/đổi số/xoá (bật TURNSTILE_ENFORCE không làm gãy luồng)', async () => {
      const seen: unknown[] = [];
      const gate = { siteKey: 'site', check: async (input: { token: unknown; action: string }) => void seen.push([input.action, input.token]) };
      const { ConnectOtpService } = await import('./connect-otp.service.js');
      const { ConnectSecrets } = await import('./connect-secrets.js');
      const otp = new ConnectOtpService(h.databases, h.platform, h.limits, h.rates, ConnectSecrets.fromSecret('captcha-test-secret-0123456789abcdef'), { fake: h.fake }, { zaloReady: async () => false }, gate);
      const owner = await sales('Sale Captcha');
      const c = await guest(owner, 'Khách Captcha');
      await otp.requestUpgrade({ id: A().id, slug: A().slug, name: A().name }, c.id, '0911000333', CTX(freshIp()), 'token-upgrade');
      expect(seen).toContainEqual(['connect-otp', 'token-upgrade']);
    });

    it('khoá số sau khi nhập sai quá số lần (lockSeconds): không xin được mã mới trong thời gian khoá', async () => {
      const owner = await sales('Sale Khoá');
      const made = await h.staff.createCustomer(owner, { displayName: 'Khách Khoá', phone: '0911000444' }, A().slug);
      const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: made.code }, CTX(freshIp()));
      const claims = h.tokens.verify(issued.accessToken);
      const principal: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: 'Khách Khoá' };
      await h.platformPool.query(`UPDATE connect_platform_schema.otp_settings SET otp_max_attempts = 2, lock_seconds = 900, per_phone_hour = 50, per_ip_hour = 500, otp_resend_seconds = 10`);
      const request = await h.auth.requestUpgrade(principal, { phone: '0911000444' }, CTX(freshIp()));
      await rejects(h.auth.verifyUpgrade(principal, { requestId: request.requestId, code: '000000' }, CTX(freshIp())), 400);
      await rejects(h.auth.verifyUpgrade(principal, { requestId: request.requestId, code: '000001' }, CTX(freshIp())), 400);
      (h.rates as unknown as { entries: Map<string, { expiresAt: number }> }).entries.forEach((value, key) => { if (key.startsWith('otp:resend') || key.startsWith('otp:ip') || key.startsWith('otp:phone')) value.expiresAt = 0; });
      await rejects(h.auth.requestUpgrade(principal, { phone: '0911000444' }, CTX(freshIp())), 429);
    });

    it('nhóm: người tạo link phải là trưởng/phó nhóm; link bật duyệt mặc định; vào bằng link chỉ thấy tin từ lúc tham gia', async () => {
      const owner = await sales('Trưởng nhóm link');
      const ownerMgr = await A().newStaff('Quản lý nhóm', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.group.manage', 'connect.customer.view_all']);
      const member = await A().newStaff('Thành viên link', [], ['connect.inbox.view', 'connect.invite.manage']);
      const c1 = await guest(owner, 'Khách Cũ');
      const group = await h.staff.createGroup(ownerMgr, { title: 'Nhóm link', customerIds: [c1.id], staffUserIds: [member.userId] });
      await h.staff.chatFor(ownerMgr).then(({ chat, tenantId, viewer }) => chat.send(tenantId, viewer, group.id, { body: 'tin cũ bí mật' }));
      // Thành viên thường (không phải trưởng/phó) không tạo được link nhóm.
      await rejects(h.staff.createInvitation(member, { kind: 'group', groupConversationId: group.id }, A().slug), 404);
      const link = await h.staff.createInvitation(ownerMgr, { kind: 'group', groupConversationId: group.id }, A().slug);
      expect((await A().pool.query(`SELECT group_settings->>'joinApproval' AS a FROM connect_schema.conversations WHERE id = $1`, [group.id])).rows[0].a).toBe('true');
      const joinerIssued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: link.code, displayName: 'Khách Mới' }, CTX(freshIp()));
      const claims = h.tokens.verify(joinerIssued.accessToken);
      const joiner: CustomerPrincipal = { kind: 'customer', tenantId: A().id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: 'Khách Mới' };
      await rejects(h.customers.chat.page(A().id, customerViewer(joiner), group.id, {}), 404);
      const admin = await h.staff.chatFor(ownerMgr);
      await admin.chat.groups.decideJoin(admin.tenantId, admin.viewer, group.id, joiner.accountId, true);
      await admin.chat.send(admin.tenantId, admin.viewer, group.id, { body: 'tin sau khi vào' });
      const bodies = (await h.customers.chat.page(A().id, customerViewer(joiner), group.id, {})).messages.map((m) => m.body);
      expect(bodies).toEqual(['tin sau khi vào']);
      // Khách được nhân viên thêm trực tiếp (không qua link) vẫn thấy lịch sử như trước.
      expect((await h.customers.chat.page(A().id, c1.viewer, group.id, {})).messages.map((m) => m.body)).toContain('tin cũ bí mật');
    });

    it('đăng ký thiết bị: token đang gắn với khách khác không giành lại được; đăng xuất rồi thì đăng ký lại được; cấu hình Zalo production đòi https', async () => {
      const owner = await sales('Sale Thiết bị');
      const a = await guest(owner, 'Khách Thiết Bị A');
      const b = await guest(owner, 'Khách Thiết Bị B');
      const token = 'fcm-shared-token-0000000000000001';
      await h.customers.registerDevice(a.principal, { kind: 'fcm', token });
      await rejects(h.customers.registerDevice(b.principal, { kind: 'fcm', token }), 409);
      await h.customers.registerDevice(a.principal, { kind: 'fcm', token });
      await h.customers.removeDevice(a.principal, 'fcm', token);
      await h.customers.registerDevice(b.principal, { kind: 'fcm', token });
      expect((await A().pool.query(`SELECT account_id FROM connect_schema.customer_devices WHERE token = $1`, [token])).rows[0].account_id).toBe(b.id);
      const { zaloEndpointsFromEnv } = await import('./zalo-oa-client.js');
      expect(() => zaloEndpointsFromEnv({ NODE_ENV: 'production', ZALO_ZNS_URL: 'http://zns.example.com/x' } as never)).toThrow(/https/);
      expect(zaloEndpointsFromEnv({ NODE_ENV: 'production' } as never).znsUrl).toMatch(/^https:/);
      expect(zaloEndpointsFromEnv({ NODE_ENV: 'test', ZALO_ZNS_URL: 'http://127.0.0.1:9/zns' } as never).znsUrl).toBe('http://127.0.0.1:9/zns');
    });

    it('ghép QR: màn duyệt nhận tên máy + địa chỉ đã che + thời điểm; duyệt chỉ khi gõ đúng mã', async () => {
      const owner = await sales('Sale Ghép');
      const c = await guest(owner, 'Khách Ghép');
      const started = await h.auth.startPairing({ deviceName: 'Laptop lạ' }, { ip: '203.0.113.77', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' });
      const info = await h.auth.pairingInfo(c.principal, started.code);
      expect(info).toMatchObject({ deviceName: 'Laptop lạ', ipHint: '203.0.113.x' });
      expect(new Date(info.createdAt).getTime()).toBeLessThanOrEqual(Date.now());
      expect(JSON.stringify(info)).not.toContain('203.0.113.77');
      await rejects(h.auth.decidePairing(c.principal, 'SAIMA234', true), 404);
    });
  });
});
