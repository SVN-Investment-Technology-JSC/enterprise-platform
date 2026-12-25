import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool, inTransaction, type PostgresClient } from '@enterprise-platform/adapter-database';
import { MailDeliveryError, SmtpMailer, type MailMessage, type MailTransport, type SmtpConfig } from '@enterprise-platform/adapter-mail';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { AuthRateLimiter } from './auth-rate-limiter';
import { hashPassword, verifyPassword } from './password-hash';
import { PasswordForgotService } from './password-forgot.service';
import { RecoveryEmailService, type RecoveryEmailDeps } from './recovery-email.service';
import { SystemMailSecrets, SystemMailSettingsService } from './system-mail-settings';

// Opt-in: chỉ chạy khi có RECOVERY_TEST_ADMIN_URL trỏ tới PostgreSQL cục bộ dùng một lần; tạo và xoá CHỈ các database ngẫu nhiên recovery_test_*.
const integration = process.env.RECOVERY_TEST_ADMIN_URL ? describe : describe.skip;
type Pool = ReturnType<typeof createPostgresPool>;

const KEY = 'khoa-goc-mail-cho-test-'.padEnd(48, 'x');

/** Mailer giả: ghi lại thư, bật/tắt cấu hình, làm hỏng lần gửi tiếp theo. */
class FakeMailer {
  configured = true;
  failNext = false;
  readonly sent: MailMessage[] = [];
  async isConfigured() {
    return this.configured;
  }
  async send(message: MailMessage) {
    if (this.failNext) {
      this.failNext = false;
      throw new MailDeliveryError('Máy chủ thư từ chối đăng nhập.', 'EAUTH');
    }
    this.sent.push(message);
    return { messageId: `<m${this.sent.length}@test>` };
  }
  last() {
    return this.sent[this.sent.length - 1] as MailMessage;
  }
  code() {
    const match = /(\d{6})/.exec(this.last().text);
    if (!match) throw new Error('Thư không có mã');
    return match[1] as string;
  }
}

const limiter = (max = 50) => new AuthRateLimiter({ enabled: true, emailRule: { max, windowMs: 3_600_000 }, ipRule: { max: 500, windowMs: 3_600_000 }, maxKeys: 1000 });

integration('Email cá nhân + quên mật khẩu + thư hệ thống trên PostgreSQL thật (platform 0038, tenant core 0082)', () => {
  const suffix = randomUUID().replace(/-/g, '');
  const names = { platform: `recovery_test_p_${suffix}`, tenant: `recovery_test_t_${suffix}` };
  const root = resolve(process.cwd(), '../../..');
  const tenantId = randomUUID();
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const ip = '203.0.113.7';
  let admin: Pool;
  let platform: Pool;
  let tenant: Pool;
  let mailer: FakeMailer;
  let recovery: RecoveryEmailService;
  let forgot: PasswordForgotService;
  const url = (database: string) => {
    const base = new URL(process.env.RECOVERY_TEST_ADMIN_URL as string);
    base.pathname = `/${database}`;
    return base.toString();
  };
  const principal = (id = userId, email = 'an@savina.com'): TenantUserPrincipal => ({
    kind: 'tenant-user',
    userId: id,
    sessionId: randomUUID(),
    email,
    displayName: 'Nguyễn Văn An',
    roles: [],
    permissions: [],
    tenantId,
    tenantSlug: 'savina',
    membershipId: id,
  });
  const databases = {
    pool: async () => tenant,
    transaction: <T,>(_tenant: string, work: (client: PostgresClient) => Promise<T>) => inTransaction(tenant, work),
  } as unknown as RecoveryEmailDeps['databases'];
  /** Cho phép gửi lại ngay (thay vì đợi 60 giây thật). */
  const skipCooldown = async () => {
    await tenant.query(`UPDATE core_schema.user_recovery_email_codes SET resend_after = now() - interval '1 second'`);
    await platform.query(`UPDATE identity_schema.tenant_password_forgot_requests SET resend_after = now() - interval '1 second'`);
  };

  beforeAll(async () => {
    const base = new URL(process.env.RECOVERY_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(base.hostname)) throw new Error('Test tích hợp chỉ chạy trên PostgreSQL cục bộ dùng một lần.');
    admin = createPostgresPool(base.toString());
    for (const name of Object.values(names)) await admin.query(`CREATE DATABASE "${name}"`);
    platform = createPostgresPool(url(names.platform));
    tenant = createPostgresPool(url(names.tenant));
    const directory = resolve(root, 'migrations/platform');
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await platform.query(`BEGIN; ${await readFile(resolve(directory, file), 'utf8')}; COMMIT;`);
    }
    await platform.query(`INSERT INTO tenancy_schema.tenants (id, slug, name) VALUES ($1, 'savina', 'Savina')`, [tenantId]);
    await platform.query(
      `INSERT INTO tenancy_schema.tenant_db_configs (id, tenant_id, database_name, host, port, secret_ref) VALUES ($1, $2, 'db', 'localhost', 5432, 'ref')`,
      [randomUUID(), tenantId],
    );
    await tenant.query(await readFile(resolve(root, 'migrations/tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) await tenant.query(await readFile(resolve(root, 'migrations', migration.path), 'utf8'));
    await tenant.query(
      `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES
         ($1, 'an@savina.com', 'Nguyễn Văn An', 'an@savina.com', $3, 'active', true),
         ($2, 'binh@savina.com', 'Trần Bình', 'binh@savina.com', $3, 'active', true)`,
      [userId, otherUserId, await hashPassword('mat-khau-cu')],
    );
  }, 180_000);

  afterAll(async () => {
    await platform?.end();
    await tenant?.end();
    for (const name of Object.values(names)) await admin?.query(`DROP DATABASE IF EXISTS "${name}"`);
    await admin?.end();
  });

  beforeEach(() => {
    mailer = new FakeMailer();
    recovery = new RecoveryEmailService({ databases, platform, mailer, sendLimiter: limiter(), verifyLimiter: limiter() });
    forgot = new PasswordForgotService({ databases, platform, mailer, sendLimiter: limiter(), verifyLimiter: limiter(), loginLimiter: limiter() });
  });

  describe('email cá nhân', () => {
    it('kiểm đầu vào: sai định dạng, trùng email đăng nhập; chưa cấu hình email → 409 "Hệ thống chưa cấu hình email."', async () => {
      await expect(recovery.get(principal())).resolves.toMatchObject({ email: null, verified: false, pendingEmail: null, pendingRequestId: null });
      await expect(recovery.request(principal(), { email: 'khong-phai-email' }, ip)).rejects.toMatchObject({ status: 400 });
      await expect(recovery.request(principal(), { email: ' AN@savina.com ' }, ip)).rejects.toMatchObject({
        status: 400,
        response: { message: 'Email cá nhân phải khác email đăng nhập.' },
      });
      mailer.configured = false;
      await expect(recovery.request(principal(), { email: 'an.nguyen@gmail.com' }, ip)).rejects.toMatchObject({
        status: 409,
        response: { code: 'MAIL_NOT_CONFIGURED', message: 'Hệ thống chưa cấu hình email.' },
      });
      expect(mailer.sent).toHaveLength(0);
    });

    it('gửi mã tới email đó (mã chỉ lưu băm), gửi lại trước 60 giây bị chặn, nhập sai 5 lần thì mã chết, mã mới đúng thì xác nhận', async () => {
      const sent = await recovery.request(principal(), { email: ' An.Nguyen@Gmail.com ' }, ip);
      expect(sent).toMatchObject({ maskedEmail: 'an***@gmail.com', expiresInSeconds: 600, resendAfterSeconds: 60 });
      expect(mailer.last().to).toBe('an.nguyen@gmail.com');
      const code = mailer.code();
      const stored = await tenant.query(`SELECT * FROM core_schema.user_recovery_email_codes WHERE id = $1`, [sent.requestId]);
      expect(JSON.stringify(stored.rows)).not.toContain(code);
      await expect(recovery.resend(principal(), { requestId: sent.requestId }, ip)).rejects.toMatchObject({ status: 429 });
      await expect(recovery.get(principal())).resolves.toMatchObject({
        email: null,
        verified: false,
        pendingEmail: 'an.nguyen@gmail.com',
        pendingRequestId: sent.requestId,
        resendAfterSeconds: expect.any(Number),
      });
      const wrong = code === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i += 1) {
        await expect(recovery.verify(principal(), { requestId: sent.requestId, code: wrong }, ip)).rejects.toMatchObject({
          status: 400,
          response: { code: 'CODE_INVALID', message: 'Mã không đúng hoặc đã hết hạn.' },
        });
      }
      await expect(recovery.verify(principal(), { requestId: sent.requestId, code }, ip)).rejects.toMatchObject({ status: 400 });
      // Người khác không dùng được mã của mình.
      await skipCooldown();
      const again = await recovery.resend(principal(), { requestId: sent.requestId }, ip);
      expect(again.requestId).not.toBe(sent.requestId);
      const fresh = mailer.code();
      await expect(recovery.verify(principal(otherUserId, 'binh@savina.com'), { requestId: again.requestId, code: fresh }, ip)).rejects.toMatchObject({ status: 400 });
      await expect(recovery.verify(principal(), { requestId: again.requestId, code: fresh }, ip)).resolves.toMatchObject({ email: 'an.nguyen@gmail.com', verified: true });
      await expect(recovery.verify(principal(), { requestId: again.requestId, code: fresh }, ip)).rejects.toMatchObject({ status: 400 });
      await expect(recovery.get(principal())).resolves.toMatchObject({ email: 'an.nguyen@gmail.com', verified: true, pendingEmail: null, pendingRequestId: null });
      const audit = await platform.query(`SELECT action, metadata FROM audit_schema.audit_logs WHERE action = 'identity.recovery_email.verified'`);
      expect(audit.rows).toHaveLength(1);
      expect(JSON.stringify(audit.rows)).not.toContain(fresh);
      await expect(recovery.request(principal(), { email: 'an.nguyen@gmail.com' }, ip)).rejects.toMatchObject({ response: { message: 'Email này đã được xác nhận.' } });
    });

    it('đổi email: email cũ vẫn là email đã xác nhận cho tới khi email mới xác nhận; gửi thư lỗi thì bỏ mã để gửi lại ngay', async () => {
      await skipCooldown();
      mailer.failNext = true;
      await expect(recovery.request(principal(), { email: 'moi@gmail.com' }, ip)).rejects.toMatchObject({ status: 502 });
      const sent = await recovery.request(principal(), { email: 'moi@gmail.com' }, ip);
      await expect(recovery.get(principal())).resolves.toMatchObject({ email: 'an.nguyen@gmail.com', verified: true, pendingEmail: 'moi@gmail.com' });
      await recovery.verify(principal(), { requestId: sent.requestId, code: mailer.code() }, ip);
      await expect(recovery.get(principal())).resolves.toMatchObject({ email: 'moi@gmail.com', verified: true, pendingEmail: null });
    });
  });

  describe('quên mật khẩu', () => {
    it('chống dò: email đúng định dạng nhưng không có tài khoản / chưa có email cá nhân → 200 giả, không gửi gì; sai định dạng → 400', async () => {
      for (const email of ['khong-co@savina.com', 'ai@khong-co-cong-ty.com', 'binh@savina.com']) {
        const result = await forgot.forgot({ email }, ip);
        expect(result).toEqual({ requestId: expect.stringMatching(/^[0-9a-f-]{36}$/), maskedEmail: null, expiresInSeconds: 600, resendAfterSeconds: 60 });
        await expect(forgot.verify({ requestId: result.requestId, code: '123456' }, ip)).rejects.toMatchObject({ status: 400 });
        await expect(forgot.resend({ requestId: result.requestId }, ip)).resolves.toMatchObject({ maskedEmail: null });
      }
      expect(mailer.sent).toHaveLength(0);
      await expect(forgot.forgot({ email: '0901234567' }, ip)).rejects.toMatchObject({ status: 400 });
      await expect(forgot.forgot({}, ip)).rejects.toMatchObject({ status: 400 });
      mailer.configured = false;
      await expect(forgot.forgot({ email: 'an@savina.com' }, ip)).rejects.toMatchObject({ status: 409, response: { message: 'Hệ thống chưa cấu hình email.' } });
    });

    it('gửi mã tới email cá nhân đã xác nhận; bấm lại trong 60 giây trả đúng yêu cầu cũ; nhập đúng mã thì đặt mật khẩu mới, gửi về email, thu hồi mọi phiên', async () => {
      const sessions = [randomUUID(), randomUUID()];
      for (const id of sessions) {
        await platform.query(
          `INSERT INTO identity_schema.tenant_auth_sessions (id, tenant_id, core_user_id, refresh_token_hash, csrf_token_hash, expires_at)
           VALUES ($1, $2, $3, $4, $4, now() + interval '1 day')`,
          [id, tenantId, userId, id.replace(/-/g, '').padEnd(64, '0')],
        );
      }
      const first = await forgot.forgot({ email: ' AN@savina.com ' }, ip);
      expect(first.maskedEmail).toBe('mo***@gmail.com');
      expect(mailer.last().to).toBe('moi@gmail.com');
      const code = mailer.code();
      const again = await forgot.forgot({ email: 'an@savina.com' }, ip);
      expect(again.requestId).toBe(first.requestId);
      expect(mailer.sent).toHaveLength(1);
      await expect(forgot.resend({ requestId: first.requestId }, ip)).rejects.toMatchObject({ status: 429 });
      const wrong = code === '000000' ? '111111' : '000000';
      await expect(forgot.verify({ requestId: first.requestId, code: wrong }, ip)).rejects.toMatchObject({ status: 400, response: { code: 'CODE_INVALID' } });
      // Gửi mật khẩu mới lỗi: mật khẩu cũ vẫn dùng được, mã chưa bị tiêu.
      mailer.failNext = true;
      await expect(forgot.verify({ requestId: first.requestId, code }, ip)).rejects.toMatchObject({ status: 502 });
      const before = await tenant.query<{ password_hash: string }>(`SELECT password_hash FROM core_schema.users WHERE id = $1`, [userId]);
      expect(await verifyPassword(before.rows[0]?.password_hash ?? '', 'mat-khau-cu')).toBe(true);

      await expect(forgot.verify({ requestId: first.requestId, code }, ip)).resolves.toEqual({ sent: true });
      const mail = mailer.last();
      expect(mail.to).toBe('moi@gmail.com');
      const password = /Mật khẩu mới: (\S+)/.exec(mail.text)?.[1] as string;
      expect(password).toHaveLength(14);
      const after = await tenant.query<{ password_hash: string }>(`SELECT password_hash FROM core_schema.users WHERE id = $1`, [userId]);
      expect(await verifyPassword(after.rows[0]?.password_hash ?? '', password)).toBe(true);
      expect(await verifyPassword(after.rows[0]?.password_hash ?? '', 'mat-khau-cu')).toBe(false);
      const live = await platform.query(`SELECT id FROM identity_schema.tenant_auth_sessions WHERE core_user_id = $1 AND revoked_at IS NULL`, [userId]);
      expect(live.rows).toHaveLength(0);
      const events = await platform.query(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'identity.session.revoked'`);
      expect(events.rows.length).toBeGreaterThanOrEqual(2);
      const audit = await platform.query(`SELECT metadata FROM audit_schema.audit_logs WHERE action = 'identity.password.reset_by_email'`);
      expect(audit.rows).toHaveLength(1);
      expect(JSON.stringify(audit.rows)).not.toContain(password);
      expect(JSON.stringify(audit.rows)).not.toContain(code);
      // Mã dùng một lần.
      await expect(forgot.verify({ requestId: first.requestId, code }, ip)).rejects.toMatchObject({ status: 400 });
    });

    it('5 lần nhập sai thì mã chết; đổi/xoá email cá nhân thì yêu cầu đang chờ hết hiệu lực', async () => {
      await skipCooldown();
      const sent = await forgot.forgot({ email: 'an@savina.com' }, ip);
      const code = mailer.code();
      const wrong = code === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i += 1) await expect(forgot.verify({ requestId: sent.requestId, code: wrong }, ip)).rejects.toMatchObject({ status: 400 });
      await expect(forgot.verify({ requestId: sent.requestId, code }, ip)).rejects.toMatchObject({ status: 400 });

      await skipCooldown();
      const next = await forgot.forgot({ email: 'an@savina.com' }, ip);
      const nextCode = mailer.code();
      await recovery.remove(principal());
      await expect(forgot.verify({ requestId: next.requestId, code: nextCode }, ip)).rejects.toMatchObject({ status: 400 });
      await expect(forgot.forgot({ email: 'an@savina.com' }, ip)).resolves.toMatchObject({ maskedEmail: null });
    });

    it('giới hạn gửi theo email đăng nhập tính cả tài khoản không có (không lộ), quá ngưỡng → 429', async () => {
      const tight = new PasswordForgotService({ databases, platform, mailer, sendLimiter: limiter(3), verifyLimiter: limiter(), loginLimiter: limiter() });
      for (let i = 0; i < 3; i += 1) await tight.forgot({ email: 'khong-co@savina.com' }, ip);
      await expect(tight.forgot({ email: 'khong-co@savina.com' }, ip)).rejects.toMatchObject({ status: 429 });
    });
  });

  describe('cấu hình thư hệ thống', () => {
    it('chưa có gì → none; có SMTP_* → env; lưu ở Super admin → database, mật khẩu mã hoá, có hiệu lực ngay cho mailer', async () => {
      const secrets = SystemMailSecrets.fromSecret(KEY);
      const none = new SystemMailSettingsService(platform, secrets, {});
      await expect(none.settings()).resolves.toMatchObject({ source: 'none', configured: false, encryptionReady: true });
      const env = { SMTP_HOST: 'smtp.env.vn', SMTP_FROM: 'ERP <a@env.vn>', SMTP_USER: 'u', SMTP_PASS: 'p' };
      const service = new SystemMailSettingsService(platform, secrets, env);
      await expect(service.settings()).resolves.toMatchObject({ source: 'env', host: 'smtp.env.vn', from: 'a@env.vn', fromName: 'ERP', hasPassword: true });

      const transports: SmtpConfig[] = [];
      const fake: MailTransport = { sendMail: async () => ({ messageId: 'x' }) };
      const smtp = new SmtpMailer(() => service.resolveConfig(), (config) => {
        transports.push(config);
        return fake;
      });
      await smtp.send({ to: 'a@b.vn', subject: 's', text: 't' });
      expect(transports.at(-1)).toMatchObject({ host: 'smtp.env.vn' });

      const actor = randomUUID();
      await expect(service.save({ host: 'http://x', port: 587, secure: false, from: 'a@b.vn' }, actor)).rejects.toMatchObject({ status: 400 });
      await expect(service.save({ host: 'smtp.gmail.com', port: 70000, secure: false, from: 'a@b.vn' }, actor)).rejects.toMatchObject({ status: 400 });
      await expect(service.save({ host: 'smtp.gmail.com', port: 587, secure: false, from: 'sai' }, actor)).rejects.toMatchObject({ status: 400 });
      const saved = await service.save(
        { host: 'smtp.gmail.com', port: 465, secure: true, user: 'no-reply@svn.vn', password: 'mat-khau-ung-dung', from: 'no-reply@svn.vn', fromName: 'SVN "ERP"' },
        actor,
      );
      expect(saved).toMatchObject({ source: 'database', configured: true, host: 'smtp.gmail.com', port: 465, secure: true, hasPassword: true, fromName: 'SVN ERP' });
      expect(JSON.stringify(saved)).not.toContain('mat-khau-ung-dung');
      const row = await platform.query<{ password_enc: string }>(`SELECT password_enc FROM subscription_schema.platform_system_mail`);
      expect(row.rows[0]?.password_enc).not.toContain('mat-khau');
      const audit = await platform.query(`SELECT metadata FROM audit_schema.audit_logs WHERE action = 'platform.system-mail.set'`);
      expect(JSON.stringify(audit.rows)).not.toContain('mat-khau-ung-dung');
      // Lưu xong là mailer dùng ngay cấu hình mới (không đợi hết cache).
      await smtp.send({ to: 'a@b.vn', subject: 's', text: 't' });
      expect(transports.at(-1)).toMatchObject({ host: 'smtp.gmail.com', port: 465, secure: true, user: 'no-reply@svn.vn', pass: 'mat-khau-ung-dung', from: '"SVN ERP" <no-reply@svn.vn>' });

      // Để trống mật khẩu = giữ; bỏ tài khoản = bỏ mật khẩu.
      await service.save({ host: 'smtp.gmail.com', port: 587, secure: false, user: 'no-reply@svn.vn', from: 'no-reply@svn.vn' }, actor);
      await expect(service.resolveConfig()).resolves.toMatchObject({ port: 587, pass: 'mat-khau-ung-dung', requireTls: true });
      await service.save({ host: 'smtp.gmail.com', port: 587, secure: false, user: '', from: 'no-reply@svn.vn' }, actor);
      await expect(service.settings()).resolves.toMatchObject({ user: null, hasPassword: false });
      await service.save({ host: 'smtp.gmail.com', port: 587, secure: false, user: 'no-reply@svn.vn', password: 'moi', from: 'no-reply@svn.vn' }, actor);

      // Không có khoá: không lưu được mật khẩu; khoá đổi: báo lỗi giải mã, coi như chưa cấu hình.
      const keyless = new SystemMailSettingsService(platform, undefined, {});
      await expect(keyless.save({ host: 'smtp.gmail.com', port: 587, secure: false, user: 'u', password: 'x', from: 'a@b.vn' }, actor)).rejects.toMatchObject({
        status: 409,
        response: { code: 'SECRET_KEY_MISSING' },
      });
      const otherKey = new SystemMailSettingsService(platform, SystemMailSecrets.fromSecret('y'.repeat(48)), {});
      await expect(otherKey.settings()).resolves.toMatchObject({ source: 'database', configured: false, problem: expect.stringContaining('MAIL_SECRET_KEY') });
      await expect(otherKey.resolveConfig()).resolves.toBeNull();
    });
  });
});
