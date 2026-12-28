import { randomUUID } from 'node:crypto';
import { isEmailAddress, type SmtpMailer } from '@enterprise-platform/adapter-mail';
import type { createPostgresPool, PostgresClient } from '@enterprise-platform/adapter-database';
import {
  EMAIL_CODE_RESEND_SECONDS,
  EMAIL_CODE_TTL_SECONDS,
  isEmailCode,
  maskEmail,
  type RecoveryEmailCodeSent,
  type RecoveryEmailState,
  type RecoveryEmailVerified,
  type TenantUserPrincipal,
} from '@enterprise-platform/contracts-identity';
import { BadRequestException, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { AuthRateLimiter } from './auth-rate-limiter.js';
import {
  assertWithin,
  codeInvalid,
  defaultSendLimiter,
  defaultVerifyLimiter,
  generateEmailCode,
  hashEmailCode,
  mailFailure,
  mailNotConfigured,
  missingTable,
  recoveryCodeMail,
  sameHash,
  UUID,
  waitBeforeResend,
} from './email-codes.js';
import type { TenantCoreAccess } from './tenant-core-access.js';

type PlatformPool = Pick<ReturnType<typeof createPostgresPool>, 'query'>;

export interface RecoveryEmailDeps {
  /** DB tenant (bảng `core_schema.user_recovery_emails`, `core_schema.user_recovery_email_codes`). */
  readonly databases: Pick<TenantCoreAccess, 'pool' | 'transaction'>;
  /** DB nền tảng: nhật ký và huỷ yêu cầu quên mật khẩu đang chờ khi đổi/xoá email. */
  readonly platform: PlatformPool;
  readonly mailer: Pick<SmtpMailer, 'isConfigured' | 'send'>;
  readonly sendLimiter?: AuthRateLimiter;
  readonly verifyLimiter?: AuthRateLimiter;
}

interface StateRow {
  email: string | null;
  verified_at: Date | null;
  pending_email: string | null;
}

interface PendingRow {
  id: string;
  expires_in: number;
  resend_in: number;
}

interface CodeRow {
  id: string;
  email: string;
  code_hash: string;
  attempts: number;
  max_attempts: number;
  live: boolean;
}

const notReady = () =>
  new ServiceUnavailableException({ code: 'NOT_READY', message: 'Cơ sở dữ liệu của doanh nghiệp chưa cập nhật cho email cá nhân.' });

const EMPTY: RecoveryEmailState = {
  email: null,
  verified: false,
  verifiedAt: null,
  pendingEmail: null,
  pendingRequestId: null,
  expiresInSeconds: null,
  resendAfterSeconds: null,
};

/** Số giây còn lại tính bằng đồng hồ DB (không lệch giữa các replica). */
const SECONDS = (column: string) => `GREATEST(0, ceil(extract(epoch FROM ${column} - now())))::int`;

/**
 * EMAIL CÁ NHÂN của nhân viên (khác email đăng nhập công ty): tự nhập, xác nhận bằng mã 6 số gửi tới chính email đó. Mã băm, hạn 10 phút,
 * tối đa 5 lần nhập sai, dùng một lần, gửi lại sau 60 giây; giới hạn theo người dùng, theo email nhận và theo IP.
 */
export class RecoveryEmailService {
  private readonly logger = new Logger('RecoveryEmail');
  private readonly sendLimiter: AuthRateLimiter;
  private readonly verifyLimiter: AuthRateLimiter;

  constructor(private readonly deps: RecoveryEmailDeps) {
    this.sendLimiter = deps.sendLimiter ?? defaultSendLimiter();
    this.verifyLimiter = deps.verifyLimiter ?? defaultVerifyLimiter();
  }

  async get(principal: TenantUserPrincipal): Promise<RecoveryEmailState> {
    const pool = await this.deps.databases.pool(principal.tenantId);
    try {
      const state = (
        await pool.query<StateRow>(
          `SELECT email, verified_at, pending_email FROM core_schema.user_recovery_emails WHERE user_id = $1`,
          [principal.userId],
        )
      ).rows[0];
      if (!state) return EMPTY;
      const pending = state.pending_email
        ? (
            await pool.query<PendingRow>(
              `SELECT id, ${SECONDS('expires_at')} AS expires_in, ${SECONDS('resend_after')} AS resend_in
                 FROM core_schema.user_recovery_email_codes
                WHERE user_id = $1 AND email = $2 AND consumed_at IS NULL AND expires_at > now() AND attempts < max_attempts
                ORDER BY created_at DESC LIMIT 1`,
              [principal.userId, state.pending_email],
            )
          ).rows[0]
        : undefined;
      return {
        email: state.email,
        verified: state.email !== null,
        verifiedAt: state.verified_at ? state.verified_at.toISOString() : null,
        pendingEmail: state.pending_email,
        pendingRequestId: pending?.id ?? null,
        expiresInSeconds: pending ? pending.expires_in : null,
        resendAfterSeconds: pending ? pending.resend_in : null,
      };
    } catch (error) {
      if (missingTable(error)) return EMPTY;
      throw error;
    }
  }

  /** Đặt (hoặc đổi) email cá nhân: gửi mã tới email mới; email đã xác nhận trước đó vẫn dùng cho tới khi email mới được xác nhận. */
  async request(principal: TenantUserPrincipal, input: unknown, ip: string): Promise<RecoveryEmailCodeSent> {
    const raw = (input as { email?: unknown } | null)?.email;
    const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!isEmailAddress(email)) throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Email không hợp lệ.' });
    if (email === principal.email.trim().toLowerCase())
      throw new BadRequestException({ code: 'SAME_AS_LOGIN', message: 'Email cá nhân phải khác email đăng nhập.' });
    return this.issue(principal, email, ip, true);
  }

  async resend(principal: TenantUserPrincipal, input: unknown, ip: string): Promise<RecoveryEmailCodeSent> {
    const requestId = (input as { requestId?: unknown } | null)?.requestId;
    if (typeof requestId !== 'string' || !UUID.test(requestId)) throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Yêu cầu không hợp lệ.' });
    const pool = await this.deps.databases.pool(principal.tenantId);
    let email: string | undefined;
    try {
      email = (
        await pool.query<{ email: string }>(
          `SELECT c.email FROM core_schema.user_recovery_email_codes c
             JOIN core_schema.user_recovery_emails r ON r.user_id = c.user_id AND r.pending_email = c.email
            WHERE c.id = $1 AND c.user_id = $2`,
          [requestId, principal.userId],
        )
      ).rows[0]?.email;
    } catch (error) {
      if (missingTable(error)) throw notReady();
      throw error;
    }
    if (!email) throw new BadRequestException({ code: 'REQUEST_NOT_FOUND', message: 'Yêu cầu đã hết hạn. Vui lòng nhập lại email.' });
    return this.issue(principal, email, ip, false);
  }

  async verify(principal: TenantUserPrincipal, input: unknown, ip: string): Promise<RecoveryEmailVerified> {
    const body = (input ?? {}) as { requestId?: unknown; code?: unknown };
    const userKey = `${principal.tenantId}:${principal.userId}`;
    assertWithin(this.verifyLimiter, 'recovery-verify', ip, userKey, 'Nhập sai quá nhiều lần. Vui lòng thử lại sau ít phút.');
    const code = typeof body.code === 'string' ? body.code.trim() : body.code;
    if (typeof body.requestId !== 'string' || !UUID.test(body.requestId) || !isEmailCode(code)) {
      this.verifyLimiter.recordFailure('recovery-verify', ip, userKey);
      throw codeInvalid();
    }
    const requestId = body.requestId;
    let outcome: { kind: 'invalid' } | { kind: 'ok'; email: string; verifiedAt: Date };
    try {
      outcome = await this.deps.databases.transaction(principal.tenantId, async (client) => {
        const row = (
          await client.query<CodeRow>(
            `SELECT id, email, code_hash, attempts, max_attempts, (consumed_at IS NULL AND expires_at > now()) AS live
               FROM core_schema.user_recovery_email_codes WHERE id = $1 AND user_id = $2 FOR UPDATE`,
            [requestId, principal.userId],
          )
        ).rows[0];
        if (!row || !row.live || row.attempts >= row.max_attempts) return { kind: 'invalid' as const };
        if (!sameHash(row.code_hash, hashEmailCode(row.id, code))) {
          await client.query(`UPDATE core_schema.user_recovery_email_codes SET attempts = attempts + 1 WHERE id = $1`, [row.id]);
          return { kind: 'invalid' as const };
        }
        await client.query(`UPDATE core_schema.user_recovery_email_codes SET consumed_at = now() WHERE user_id = $1 AND consumed_at IS NULL`, [principal.userId]);
        const saved = await client.query<{ verified_at: Date }>(
          `INSERT INTO core_schema.user_recovery_emails (user_id, email, verified_at, pending_email, updated_at)
           VALUES ($1, $2, now(), NULL, now())
           ON CONFLICT (user_id) DO UPDATE SET email = EXCLUDED.email, verified_at = EXCLUDED.verified_at,
             pending_email = CASE WHEN user_recovery_emails.pending_email = EXCLUDED.email THEN NULL ELSE user_recovery_emails.pending_email END,
             updated_at = now()
           RETURNING verified_at`,
          [principal.userId, row.email],
        );
        return { kind: 'ok' as const, email: row.email, verifiedAt: saved.rows[0]?.verified_at ?? new Date() };
      });
    } catch (error) {
      if (missingTable(error)) throw notReady();
      throw error;
    }
    if (outcome.kind === 'invalid') {
      this.verifyLimiter.recordFailure('recovery-verify', ip, userKey);
      throw codeInvalid();
    }
    this.verifyLimiter.recordSuccess('recovery-verify', userKey);
    await this.afterChange(principal, 'identity.recovery_email.verified', { maskedEmail: maskEmail(outcome.email) });
    return { email: outcome.email, verified: true, verifiedAt: outcome.verifiedAt.toISOString() };
  }

  async remove(principal: TenantUserPrincipal): Promise<void> {
    try {
      await this.deps.databases.transaction(principal.tenantId, async (client) => {
        await client.query(`DELETE FROM core_schema.user_recovery_emails WHERE user_id = $1`, [principal.userId]);
        await client.query(`UPDATE core_schema.user_recovery_email_codes SET consumed_at = now() WHERE user_id = $1 AND consumed_at IS NULL`, [principal.userId]);
      });
    } catch (error) {
      if (missingTable(error)) return;
      throw error;
    }
    await this.afterChange(principal, 'identity.recovery_email.removed', {});
  }

  /** Email đã xác nhận đổi hoặc bị xoá: huỷ mọi yêu cầu quên mật khẩu đang chờ của người này và ghi nhật ký (không có mã, không có email đầy đủ). */
  private async afterChange(principal: TenantUserPrincipal, action: string, metadata: Record<string, unknown>): Promise<void> {
    try {
      await this.deps.platform.query(
        `UPDATE identity_schema.tenant_password_forgot_requests SET consumed_at = now()
          WHERE tenant_id = $1 AND core_user_id = $2 AND consumed_at IS NULL`,
        [principal.tenantId, principal.userId],
      );
    } catch (error) {
      if (!missingTable(error)) throw error;
    }
    await this.deps.platform.query(
      `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata) VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [randomUUID(), principal.userId, principal.tenantId, action, JSON.stringify(metadata)],
    );
  }

  private async issue(principal: TenantUserPrincipal, email: string, ip: string, fresh: boolean): Promise<RecoveryEmailCodeSent> {
    const userKey = `${principal.tenantId}:${principal.userId}`;
    assertWithin(this.sendLimiter, 'recovery-send', ip, userKey);
    assertWithin(this.sendLimiter, 'recovery-send-to', ip, email);
    if (!(await this.deps.mailer.isConfigured())) throw mailNotConfigured();
    const requestId = randomUUID();
    const code = generateEmailCode();
    try {
      await this.deps.databases.transaction(principal.tenantId, async (client: PostgresClient) => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('recovery-email:' || $1::text))`, [principal.userId]);
        const current = (
          await client.query<{ email: string | null }>(`SELECT email FROM core_schema.user_recovery_emails WHERE user_id = $1`, [principal.userId])
        ).rows[0];
        if (fresh && current?.email === email)
          throw new BadRequestException({ code: 'ALREADY_VERIFIED', message: 'Email này đã được xác nhận.' });
        const last = (
          await client.query<{ resend_in: number }>(
            `SELECT ${SECONDS('resend_after')} AS resend_in FROM core_schema.user_recovery_email_codes
              WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
            [principal.userId],
          )
        ).rows[0];
        if (last && last.resend_in > 0) throw waitBeforeResend(last.resend_in);
        await client.query(
          `INSERT INTO core_schema.user_recovery_emails (user_id, pending_email, updated_at) VALUES ($1, $2, now())
           ON CONFLICT (user_id) DO UPDATE SET pending_email = EXCLUDED.pending_email, updated_at = now()`,
          [principal.userId, email],
        );
        await client.query(`UPDATE core_schema.user_recovery_email_codes SET consumed_at = now() WHERE user_id = $1 AND consumed_at IS NULL`, [principal.userId]);
        await client.query(
          `INSERT INTO core_schema.user_recovery_email_codes (id, user_id, email, code_hash, expires_at, resend_after)
           VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5), now() + make_interval(secs => $6))`,
          [requestId, principal.userId, email, hashEmailCode(requestId, code), EMAIL_CODE_TTL_SECONDS, EMAIL_CODE_RESEND_SECONDS],
        );
      });
    } catch (error) {
      if (missingTable(error)) throw notReady();
      throw error;
    }
    this.sendLimiter.recordFailure('recovery-send', ip, userKey);
    this.sendLimiter.recordFailure('recovery-send-to', ip, email);
    try {
      await this.deps.mailer.send({ to: email, ...recoveryCodeMail(code) });
    } catch (error) {
      // Thư không đi: bỏ mã vừa tạo để người dùng gửi lại ngay, không phải đợi 60 giây.
      await this.deps.databases
        .transaction(principal.tenantId, (client) => client.query(`DELETE FROM core_schema.user_recovery_email_codes WHERE id = $1`, [requestId]))
        .catch(() => undefined);
      throw mailFailure(error, this.logger, 'Email cá nhân');
    }
    return { requestId, maskedEmail: maskEmail(email), expiresInSeconds: EMAIL_CODE_TTL_SECONDS, resendAfterSeconds: EMAIL_CODE_RESEND_SECONDS };
  }
}
