import { randomUUID } from 'node:crypto';
import type { SmtpMailer } from '@enterprise-platform/adapter-mail';
import type { createPostgresPool } from '@enterprise-platform/adapter-database';
import {
  EMAIL_CODE_RESEND_SECONDS,
  EMAIL_CODE_TTL_SECONDS,
  isEmailCode,
  maskEmail,
  parseTenantEmail,
  type PasswordForgotResponse,
  type PasswordForgotVerifyResponse,
} from '@enterprise-platform/contracts-identity';
import { BadRequestException, Logger } from '@nestjs/common';
import { defaultAuthRateLimiter, type AuthRateLimiter } from './auth-rate-limiter.js';
import {
  assertWithin,
  codeInvalid,
  defaultSendLimiter,
  defaultVerifyLimiter,
  forgotCodeMail,
  generateEmailCode,
  generatePassword,
  hashEmail,
  hashEmailCode,
  mailFailure,
  mailNotConfigured,
  missingTable,
  newPasswordMail,
  sameHash,
  UUID,
  waitBeforeResend,
} from './email-codes.js';
import { revokeTenantUserSessions } from './identity-session-revocation.js';
import { hashPassword } from './password-hash.js';
import type { TenantCoreAccess } from './tenant-core-access.js';

type PlatformPool = ReturnType<typeof createPostgresPool>;

export interface PasswordForgotDeps {
  /** DB nền tảng: tra tenant theo slug, yêu cầu quên mật khẩu, phiên, nhật ký. */
  readonly platform: PlatformPool;
  /** DB tenant: người dùng và email cá nhân đã xác nhận. */
  readonly databases: Pick<TenantCoreAccess, 'pool'>;
  readonly mailer: Pick<SmtpMailer, 'isConfigured' | 'send'>;
  readonly sendLimiter?: AuthRateLimiter;
  readonly verifyLimiter?: AuthRateLimiter;
  /** Bộ đếm đăng nhập sai: đặt lại xong thì xoá để người dùng đăng nhập được ngay bằng mật khẩu mới. */
  readonly loginLimiter?: AuthRateLimiter;
  readonly newPassword?: () => string;
}

interface Account {
  readonly tenantId: string;
  readonly userId: string;
  readonly loginEmail: string;
  readonly recoveryEmail: string;
}

interface RequestRow {
  id: string;
  tenant_id: string;
  core_user_id: string;
  email_hash: string;
  code_hash: string;
  attempts: number;
  max_attempts: number;
  live: boolean;
  resend_in: number;
  expires_in: number;
}

const SECONDS = (column: string) => `GREATEST(0, ceil(extract(epoch FROM ${column} - now())))::int`;
const SELECT_REQUEST = `SELECT id, tenant_id, core_user_id, email_hash, code_hash, attempts, max_attempts,
                               (consumed_at IS NULL AND expires_at > now() AND attempts < max_attempts) AS live,
                               ${SECONDS('resend_after')} AS resend_in, ${SECONDS('expires_at')} AS expires_in
                          FROM identity_schema.tenant_password_forgot_requests`;

const fake = (): PasswordForgotResponse => ({
  requestId: randomUUID(),
  maskedEmail: null,
  expiresInSeconds: EMAIL_CODE_TTL_SECONDS,
  resendAfterSeconds: EMAIL_CODE_RESEND_SECONDS,
});

/**
 * QUÊN MẬT KHẨU (trang đăng nhập, chưa đăng nhập) của nhân viên doanh nghiệp: gửi mã 6 số tới EMAIL CÁ NHÂN đã xác nhận; nhập đúng mã thì
 * hệ thống tự sinh mật khẩu mới, đặt cho tài khoản, thu hồi mọi phiên và gửi mật khẩu mới tới email đó.
 *
 * Chống dò tài khoản: email đúng định dạng thì luôn trả 200 cùng một hình dạng; tài khoản không có hoặc chưa có email đã xác nhận thì trả mã yêu cầu
 * giả (`maskedEmail = null`) và không gửi gì. Giới hạn gửi theo IP và theo email đăng nhập tính cho MỌI lần gửi (có tài khoản hay không).
 */
export class PasswordForgotService {
  private readonly logger = new Logger('PasswordForgot');
  private readonly sendLimiter: AuthRateLimiter;
  private readonly verifyLimiter: AuthRateLimiter;
  private readonly loginLimiter: AuthRateLimiter;
  private readonly newPassword: () => string;

  constructor(private readonly deps: PasswordForgotDeps) {
    this.sendLimiter = deps.sendLimiter ?? defaultSendLimiter();
    this.verifyLimiter = deps.verifyLimiter ?? defaultVerifyLimiter();
    this.loginLimiter = deps.loginLimiter ?? defaultAuthRateLimiter;
    this.newPassword = deps.newPassword ?? generatePassword;
  }

  async forgot(input: unknown, ip: string): Promise<PasswordForgotResponse> {
    const raw = (input as { email?: unknown } | null)?.email;
    const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!email || email.length > 254 || !parseTenantEmail(email))
      throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Email đăng nhập không hợp lệ.' });
    assertWithin(this.sendLimiter, 'forgot-send', ip, email);
    if (!(await this.deps.mailer.isConfigured())) throw mailNotConfigured();
    this.sendLimiter.recordFailure('forgot-send', ip, email);
    const account = await this.findAccount(email);
    if (!account) return fake();
    const waiting = (
      await this.deps.platform.query<RequestRow>(
        `${SELECT_REQUEST} WHERE tenant_id = $1 AND core_user_id = $2 AND email_hash = $3 ORDER BY created_at DESC LIMIT 1`,
        [account.tenantId, account.userId, hashEmail(account.recoveryEmail)],
      )
    ).rows[0];
    // Bấm lại trong 60 giây: trả đúng yêu cầu đang chờ, không gửi thư mới.
    if (waiting?.live && waiting.resend_in > 0) {
      return { requestId: waiting.id, maskedEmail: maskEmail(account.recoveryEmail), expiresInSeconds: waiting.expires_in, resendAfterSeconds: waiting.resend_in };
    }
    return this.issue(account);
  }

  async resend(input: unknown, ip: string): Promise<PasswordForgotResponse> {
    const requestId = (input as { requestId?: unknown } | null)?.requestId;
    if (typeof requestId !== 'string' || !UUID.test(requestId)) throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Yêu cầu không hợp lệ.' });
    assertWithin(this.sendLimiter, 'forgot-send', ip);
    if (!(await this.deps.mailer.isConfigured())) throw mailNotConfigured();
    let row: RequestRow | undefined;
    try {
      row = (await this.deps.platform.query<RequestRow>(`${SELECT_REQUEST} WHERE id = $1`, [requestId])).rows[0];
    } catch (error) {
      if (!missingTable(error)) throw error;
    }
    if (!row) {
      this.sendLimiter.recordFailure('forgot-send', ip);
      return fake();
    }
    if (row.resend_in > 0) throw waitBeforeResend(row.resend_in);
    const account = await this.accountById(row.tenant_id, row.core_user_id);
    if (!account || hashEmail(account.recoveryEmail) !== row.email_hash.trim()) {
      this.sendLimiter.recordFailure('forgot-send', ip);
      return fake();
    }
    assertWithin(this.sendLimiter, 'forgot-send', ip, account.loginEmail.toLowerCase());
    this.sendLimiter.recordFailure('forgot-send', ip, account.loginEmail.toLowerCase());
    return this.issue(account);
  }

  async verify(input: unknown, ip: string): Promise<PasswordForgotVerifyResponse> {
    const body = (input ?? {}) as { requestId?: unknown; code?: unknown };
    assertWithin(this.verifyLimiter, 'forgot-verify', ip, undefined, 'Nhập sai quá nhiều lần. Vui lòng thử lại sau ít phút.');
    const code = typeof body.code === 'string' ? body.code.trim() : body.code;
    if (typeof body.requestId !== 'string' || !UUID.test(body.requestId) || !isEmailCode(code)) {
      this.verifyLimiter.recordFailure('forgot-verify', ip);
      throw codeInvalid();
    }
    const requestId = body.requestId;
    const client = await this.deps.platform.connect();
    let open = false;
    let loginEmail = '';
    const end = async (statement: 'COMMIT' | 'ROLLBACK') => {
      open = false;
      await client.query(statement);
    };
    try {
      await client.query('BEGIN');
      open = true;
      let row: RequestRow | undefined;
      try {
        row = (await client.query<RequestRow>(`${SELECT_REQUEST} WHERE id = $1 FOR UPDATE`, [requestId])).rows[0];
      } catch (error) {
        if (!missingTable(error)) throw error;
      }
      if (!row || !row.live) {
        await end('ROLLBACK');
        this.verifyLimiter.recordFailure('forgot-verify', ip);
        throw codeInvalid();
      }
      if (!sameHash(row.code_hash, hashEmailCode(row.id, code))) {
        await client.query(`UPDATE identity_schema.tenant_password_forgot_requests SET attempts = attempts + 1 WHERE id = $1`, [row.id]);
        await end('COMMIT');
        this.verifyLimiter.recordFailure('forgot-verify', ip);
        throw codeInvalid();
      }
      const account = await this.accountById(row.tenant_id, row.core_user_id);
      if (!account || hashEmail(account.recoveryEmail) !== row.email_hash.trim()) {
        // Tài khoản bị khoá hoặc email cá nhân đã đổi/xoá sau khi gửi mã: mã hết hiệu lực.
        await client.query(`UPDATE identity_schema.tenant_password_forgot_requests SET consumed_at = now() WHERE id = $1`, [row.id]);
        await end('COMMIT');
        throw codeInvalid();
      }
      loginEmail = account.loginEmail;
      const password = this.newPassword();
      const passwordHash = await hashPassword(password);
      // Gửi mật khẩu mới TRƯỚC khi đổi: thư không đi thì mật khẩu cũ vẫn dùng được, mã chưa bị tiêu (người dùng nhập lại sau).
      // Dòng yêu cầu đang bị khoá (FOR UPDATE) nên hai lần xác nhận cùng lúc không gửi hai mật khẩu khác nhau.
      try {
        await this.deps.mailer.send({ to: account.recoveryEmail, ...newPasswordMail(account.loginEmail, password) });
      } catch (error) {
        throw mailFailure(error, this.logger, 'Quên mật khẩu');
      }
      const tenantPool = await this.deps.databases.pool(account.tenantId);
      const updated = await tenantPool.query(
        `UPDATE core_schema.users SET password_hash = $2, updated_at = now() WHERE id = $1 AND status = 'active' AND is_active = true`,
        [account.userId, passwordHash],
      );
      if (updated.rowCount !== 1) throw codeInvalid();
      await client.query(
        `UPDATE identity_schema.tenant_password_forgot_requests SET consumed_at = now()
          WHERE tenant_id = $1 AND core_user_id = $2 AND consumed_at IS NULL`,
        [account.tenantId, account.userId],
      );
      const revokedSessions = await revokeTenantUserSessions(client, { tenantId: account.tenantId, userId: account.userId, reason: 'password-reset' });
      await client.query(
        `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata)
         VALUES ($1, $2, $3, 'identity.password.reset_by_email', $4::jsonb)`,
        [randomUUID(), account.userId, account.tenantId, JSON.stringify({ coreUserId: account.userId, revokedSessions, maskedEmail: maskEmail(account.recoveryEmail) })],
      );
      await end('COMMIT');
    } catch (error) {
      if (open) await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    this.loginLimiter.recordSuccess('login', loginEmail);
    this.loginLimiter.recordSuccess('password-change', loginEmail);
    return { sent: true };
  }

  private async issue(account: Account): Promise<PasswordForgotResponse> {
    const requestId = randomUUID();
    const code = generateEmailCode();
    await this.deps.platform.query(
      `UPDATE identity_schema.tenant_password_forgot_requests SET consumed_at = now()
        WHERE tenant_id = $1 AND core_user_id = $2 AND consumed_at IS NULL`,
      [account.tenantId, account.userId],
    );
    await this.deps.platform.query(
      `INSERT INTO identity_schema.tenant_password_forgot_requests
         (id, tenant_id, core_user_id, email_hash, code_hash, expires_at, resend_after)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6), now() + make_interval(secs => $7))`,
      [requestId, account.tenantId, account.userId, hashEmail(account.recoveryEmail), hashEmailCode(requestId, code), EMAIL_CODE_TTL_SECONDS, EMAIL_CODE_RESEND_SECONDS],
    );
    try {
      await this.deps.mailer.send({ to: account.recoveryEmail, ...forgotCodeMail(code) });
    } catch (error) {
      await this.deps.platform.query(`DELETE FROM identity_schema.tenant_password_forgot_requests WHERE id = $1`, [requestId]).catch(() => undefined);
      throw mailFailure(error, this.logger, 'Quên mật khẩu');
    }
    return { requestId, maskedEmail: maskEmail(account.recoveryEmail), expiresInSeconds: EMAIL_CODE_TTL_SECONDS, resendAfterSeconds: EMAIL_CODE_RESEND_SECONDS };
  }

  /** Tài khoản đang hoạt động có email đăng nhập này VÀ đã có email cá nhân xác nhận; còn lại `undefined` (kể cả tenant không có hay DB lỗi kết nối). */
  private async findAccount(loginEmail: string): Promise<Account | undefined> {
    const slug = parseTenantEmail(loginEmail)?.slug;
    if (!slug) return undefined;
    const tenant = (
      await this.deps.platform.query<{ id: string }>(
        `SELECT t.id FROM tenancy_schema.tenants t
           JOIN tenancy_schema.tenant_db_configs db ON db.tenant_id = t.id AND db.status = 'active'
          WHERE t.slug = $1 AND t.status = 'active'`,
        [slug],
      )
    ).rows[0];
    if (!tenant) return undefined;
    return this.lookup(tenant.id, `lower(u.email) = lower($1)`, loginEmail);
  }

  private async accountById(tenantId: string, userId: string): Promise<Account | undefined> {
    return this.lookup(tenantId, `u.id = $1`, userId);
  }

  private async lookup(tenantId: string, where: string, value: string): Promise<Account | undefined> {
    let pool: Awaited<ReturnType<PasswordForgotDeps['databases']['pool']>>;
    try {
      pool = await this.deps.databases.pool(tenantId);
    } catch {
      return undefined;
    }
    try {
      const row = (
        await pool.query<{ id: string; email: string; recovery: string }>(
          `SELECT u.id, u.email, r.email AS recovery
             FROM core_schema.users u
             JOIN core_schema.user_recovery_emails r ON r.user_id = u.id AND r.email IS NOT NULL AND r.verified_at IS NOT NULL
            WHERE ${where} AND u.status = 'active' AND u.is_active = true
            LIMIT 1`,
          [value],
        )
      ).rows[0];
      return row ? { tenantId, userId: row.id, loginEmail: row.email, recoveryEmail: row.recovery } : undefined;
    } catch (error) {
      if (missingTable(error)) return undefined;
      throw error;
    }
  }
}
