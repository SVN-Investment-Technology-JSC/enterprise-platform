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
});
