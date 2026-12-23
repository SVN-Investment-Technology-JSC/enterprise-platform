import { randomBytes } from 'node:crypto';
import {
  CONNECT_PASSWORD_FRESH_SESSION_MINUTES,
  CONNECT_PASSWORD_MAX_LENGTH,
  CONNECT_PASSWORD_MIN_LENGTH,
  normalizePhone,
  normalizeTenantCode,
  type CustomerPasswordLoginBody,
  type CustomerPasswordStatus,
  type CustomerPasswordTenantChoice,
  type SetCustomerPasswordBody,
} from '@enterprise-platform/contracts-connect';
import { LOGIN_CAPTCHA_ACTION } from '@enterprise-platform/contracts-identity';
import { BadRequestException, ConflictException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { ConnectAuthService, IssuedSession } from './connect-auth.service.js';
import type { ConnectDatabases, CustomerPrincipal } from './connect-deps.js';
import { clientIp, skipsCaptchaForApp, type CaptchaGate, type ConnectOtpService, type OtpRequestContext } from './connect-otp.service.js';
import type { ConnectPlatformStore, TenantRef } from './connect-platform-store.js';
import * as store from './connect-store.js';
import { sha256 } from './connect-store.js';

/** Băm/so mật khẩu (hiện thực thật: `hashPassword`/`verifyPassword` của platform-identity, cùng định dạng scrypt với mật khẩu nhân viên). */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(stored: string, password: string): Promise<boolean>;
}

/** Sai chừng này lần liên tiếp thì khoá mật khẩu của tài khoản đó trong {@link CONNECT_PASSWORD_LOCK_MINUTES} phút. */
export const CONNECT_PASSWORD_LOCK_ATTEMPTS = 10;
export const CONNECT_PASSWORD_LOCK_MINUTES = 15;
/** Giới hạn tốc độ đăng nhập bằng mật khẩu (cửa sổ 15 phút): theo số điện thoại (băm) và theo IP. */
export const CONNECT_PASSWORD_PER_PHONE = 10;
export const CONNECT_PASSWORD_PER_IP = 30;
const WINDOW_SECONDS = 15 * 60;
/** Mã chuyển từ trang đăng nhập ERP sang cổng khách sống chừng này giây, dùng một lần. */
export const CONNECT_HANDOFF_TTL_SECONDS = 60;

const LOGIN_FAILURE = 'Số điện thoại hoặc mật khẩu không đúng.';
const HANDOFF_FAILURE = 'Mã chuyển đăng nhập không đúng hoặc đã hết hạn. Vui lòng đăng nhập lại.';
const UNAVAILABLE = 'Tính năng đăng nhập bằng mật khẩu chưa sẵn sàng, vui lòng thử lại sau khi hệ thống được cập nhật.';

/** Lỗi chung cho MỌI lý do đăng nhập thất bại (sai số, sai mật khẩu, số chưa có mật khẩu, tài khoản bị khoá/chặn, doanh nghiệp tắt Connect): không lộ số nào có tài khoản. */
export const passwordLoginFailure = (): UnauthorizedException => new UnauthorizedException(LOGIN_FAILURE);

const isUniqueViolation = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';

export type PasswordLoginResult =
  | { readonly status: 'ok'; readonly tenantCode: string; readonly issued: IssuedSession; readonly platform: 'web' | 'android' | 'ios' }
  | { readonly status: 'handoff'; readonly tenantCode: string; readonly handoffUrl: string }
  | { readonly status: 'choose'; readonly tenants: readonly CustomerPasswordTenantChoice[] };

interface Candidate {
  readonly tenant: TenantRef;
  readonly accountId: string;
}

/**
 * Đăng nhập của KHÁCH bằng số điện thoại + mật khẩu (Zalo OTP chưa dùng được). Mật khẩu là của TỪNG tài khoản khách trong TỪNG doanh nghiệp (bảng
 * `connect_schema.customer_credentials` ở DB doanh nghiệp), KHÔNG phải của danh tính nền tảng: nhân viên doanh nghiệp A "Cấp lại link vào" chỉ giúp khách đặt lại mật khẩu
 * ở A. Tra số → doanh nghiệp qua chỉ mục băm ở DB nền tảng (`customer_login_index`), đối chiếu thật luôn ở DB doanh nghiệp.
 */
export class ConnectPasswordService {
  private dummy: Promise<string> | null = null;

  constructor(
    private readonly databases: ConnectDatabases,
    private readonly platform: ConnectPlatformStore,
    private readonly otp: ConnectOtpService,
    private readonly auth: ConnectAuthService,
    private readonly captcha: CaptchaGate,
    private readonly hasher: PasswordHasher,
    /** Địa chỉ cổng khách (CONNECT_PORTAL_ORIGIN): đích của mã chuyển `handoff`; vắng thì trang ERP không chuyển được (503). */
    private readonly portalOrigin: string | null,
  ) {}

  /* ------------------------------ Khách đã vào: xem, đặt, đổi mật khẩu ------------------------------ */

  /** GET `me/password`. */
  async status(p: CustomerPrincipal): Promise<CustomerPasswordStatus> {
    const db = await this.databases.pool(p.tenantId);
    const credential = await store.credentialOf(db, p.accountId);
    const suggested = (await store.accountPhone(db, p.accountId)) || null;
    return {
      hasPassword: credential !== null,
      loginPhone: credential?.login_phone ?? null,
      suggestedPhone: suggested,
      canResetWithoutCurrent: credential === null || (await this.fresh(db, p)),
    };
  }

  /** Phiên "mới" = tạo ≤ 30 phút trước bằng link/QR/link cấp lại/ghép máy/OTP (không phải bằng mật khẩu): đặt lại mật khẩu không cần mật khẩu cũ. */
  private async fresh(db: store.Db, p: CustomerPrincipal): Promise<boolean> {
    const origin = await store.sessionOrigin(db, p.sessionId, p.accountId, CONNECT_PASSWORD_FRESH_SESSION_MINUTES);
    return Boolean(origin?.recent && origin.source && store.FRESH_SESSION_SOURCES.has(origin.source));
  }

  /**
   * PUT `me/password`: đặt lần đầu (bắt buộc số khi chưa có), đổi mật khẩu (cần mật khẩu hiện tại trừ phiên "mới"), đổi số đăng nhập. Số duy nhất trong doanh nghiệp.
   * Đổi mật khẩu đã có thì thu hồi mọi phiên KHÁC của tài khoản (giữ phiên đang dùng). Ghi nhật ký (không ghi số, không ghi mật khẩu).
   */
  async set(p: CustomerPrincipal, body: SetCustomerPasswordBody, context: OtpRequestContext): Promise<CustomerPasswordStatus> {
    await this.otp.throttle(`pw:set:${p.accountId}`, 10, WINDOW_SECONDS);
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
    if (newPassword.length < CONNECT_PASSWORD_MIN_LENGTH || newPassword.length > CONNECT_PASSWORD_MAX_LENGTH) {
      throw new BadRequestException(`Mật khẩu cần từ ${CONNECT_PASSWORD_MIN_LENGTH} đến ${CONNECT_PASSWORD_MAX_LENGTH} ký tự.`);
    }
    const rawPhone = typeof body?.phone === 'string' ? body.phone.trim() : '';
    const typedPhone = rawPhone ? normalizePhone(rawPhone) : null;
    if (rawPhone && !typedPhone) throw new BadRequestException('Số điện thoại không hợp lệ.');
    const db = await this.databases.pool(p.tenantId);
    const current = await store.credentialOf(db, p.accountId);
    const phone = typedPhone ?? current?.login_phone ?? null;
    if (!phone) throw new BadRequestException('Nhập số điện thoại dùng để đăng nhập.');
    const fresh = await this.fresh(db, p);
    if (current && !fresh) {
      const given = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
      if (!given) throw new BadRequestException('Nhập mật khẩu hiện tại.');
      if (given.length > CONNECT_PASSWORD_MAX_LENGTH || !(await this.hasher.verify(current.password_hash, given))) throw new BadRequestException('Mật khẩu hiện tại không đúng.');
    }
    let taken: boolean;
    try {
      taken = ((await db.query(`SELECT 1 FROM connect_schema.customer_credentials WHERE login_phone = $1 AND account_id <> $2`, [phone, p.accountId])).rowCount ?? 0) > 0;
    } catch (error) {
      if (store.isMissingRelation(error)) throw new ServiceUnavailableException(UNAVAILABLE);
      throw error;
    }
    if (taken) throw new ConflictException('Số này đã dùng để đăng nhập cho tài khoản khác.');
    const passwordHash = await this.hasher.hash(newPassword);
    const phoneHash = this.otp.hashPhone(phone);
    // Chỉ mục trước (DB nền tảng), mật khẩu sau (DB doanh nghiệp): lỗi giữa chừng chỉ để lại dòng chỉ mục thừa, đăng nhập tự bỏ qua.
    try {
      await this.platform.addLoginIndex(phoneHash, p.tenantId, p.accountId);
    } catch (error) {
      if (store.isMissingRelation(error)) throw new ServiceUnavailableException(UNAVAILABLE);
      throw error;
    }
    try {
      await this.databases.transaction(p.tenantId, async (tx) => {
        await tx.query(
          `INSERT INTO connect_schema.customer_credentials (account_id, login_phone, password_hash) VALUES ($1, $2, $3)
           ON CONFLICT (account_id) DO UPDATE SET login_phone = EXCLUDED.login_phone, password_hash = EXCLUDED.password_hash, password_set_at = now(),
             failed_count = 0, locked_until = NULL, updated_at = now()`,
          [p.accountId, phone, passwordHash],
        );
        const revoked = current ? await store.revokeOtherSessions(tx, p.accountId, p.sessionId) : 0;
        await store.audit(tx, {
          actorType: 'customer', actorId: p.accountId, action: current ? 'customer.password-change' : 'customer.password-set', targetType: 'customer', targetId: p.accountId,
          detail: { phoneChanged: current !== null && current.login_phone !== phone, withoutCurrent: current !== null && fresh, revokedSessions: revoked }, ip: clientIp(context.ip),
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('Số này đã dùng để đăng nhập cho tài khoản khác.');
      if (store.isMissingRelation(error)) throw new ServiceUnavailableException(UNAVAILABLE);
      throw error;
    }
    if (current && current.login_phone !== phone) await this.platform.removeLoginIndex(this.otp.hashPhone(current.login_phone), p.tenantId, p.accountId).catch(() => undefined);
    return this.status(p);
  }

  /* ---------------------------------------- Đăng nhập ---------------------------------------- */

  /** Luôn so ít nhất MỘT bản băm (kể cả số không có tài khoản) để thời gian phản hồi không lộ số nào có mật khẩu. */
  private async burn(password: string): Promise<void> {
    this.dummy ??= this.hasher.hash(randomBytes(18).toString('base64url'));
    await this.hasher.verify(await this.dummy, password.slice(0, CONNECT_PASSWORD_MAX_LENGTH) || 'x');
  }

  /**
   * POST `auth/password`. Giới hạn tốc độ theo IP và theo số (băm), captcha như các lối vào khác (app không giải được captcha thì bỏ qua như OTP), MỌI thất bại trả cùng 401.
   * Tìm qua chỉ mục: doanh nghiệp còn hoạt động, bật Connect, tài khoản còn hoạt động có mật khẩu đúng số này → so mật khẩu. Khoá 15 phút sau 10 lần sai (chỉ tính khi cả lượt
   * đăng nhập thất bại, để đăng nhập đúng ở doanh nghiệp A không khoá tài khoản ở doanh nghiệp B). Một doanh nghiệp khớp → cấp phiên; nhiều → `choose` (không cấp gì).
   */
  async login(body: CustomerPasswordLoginBody, context: OtpRequestContext): Promise<PasswordLoginResult> {
    await this.otp.throttle(`pw:login:ip:${this.otp.hashIp(context.ip)}`, CONNECT_PASSWORD_PER_IP, WINDOW_SECONDS);
    const platformName = body?.platform === 'android' || body?.platform === 'ios' ? body.platform : 'web';
    const handoff = body?.handoff === true;
    if (handoff && !this.portalOrigin) throw new ServiceUnavailableException('Chưa cấu hình địa chỉ cổng khách nên chưa chuyển đăng nhập sang cổng khách được.');
    const app = context.app === true || platformName !== 'web';
    if (!skipsCaptchaForApp({ app, siteKey: this.captcha.siteKey, token: body?.captchaToken })) {
      await this.captcha.check({ token: body?.captchaToken, ip: context.ip, action: LOGIN_CAPTCHA_ACTION, client: context.userAgent.slice(0, 80) });
    }
    const password = typeof body?.password === 'string' ? body.password : '';
    const phone = normalizePhone(body?.phone);
    const rawTenant = typeof body?.tenantCode === 'string' ? body.tenantCode.trim() : '';
    const wantedTenant = rawTenant ? normalizeTenantCode(rawTenant) : null;
    if (!phone || !password || password.length > CONNECT_PASSWORD_MAX_LENGTH || (rawTenant && !wantedTenant)) {
      await this.burn(password);
      throw passwordLoginFailure();
    }
    const phoneHash = this.otp.hashPhone(phone);
    await this.otp.throttle(`pw:login:phone:${phoneHash}`, CONNECT_PASSWORD_PER_PHONE, WINDOW_SECONDS);

    let compared = false;
    const matched: Candidate[] = [];
    const failed: Candidate[] = [];
    for (const row of await this.platform.loginIndex(phoneHash)) {
      const tenant = await this.platform.tenantById(row.tenant_id);
      if (!tenant || (wantedTenant && tenant.slug !== wantedTenant)) continue;
      try {
        await this.auth.assertFeatureOn(tenant.id);
      } catch {
        continue;
      }
      let found: { password_hash: string; locked: boolean; status: string } | undefined;
      try {
        found = (await (await this.databases.pool(tenant.id)).query<{ password_hash: string; locked: boolean; status: string }>(
          `SELECT c.password_hash, (c.locked_until IS NOT NULL AND c.locked_until > now()) AS locked, a.status
             FROM connect_schema.customer_credentials c JOIN connect_schema.customer_accounts a ON a.id = c.account_id
            WHERE c.account_id = $1 AND c.login_phone = $2`,
          [row.account_id, phone],
        )).rows[0];
      } catch (error) {
        // DB doanh nghiệp chưa chạy migration 0070 hoặc tạm lỗi: bỏ qua doanh nghiệp này.
        if (store.isMissingRelation(error)) continue;
        throw error;
      }
      // Dòng chỉ mục cũ (đổi số, bỏ mật khẩu, khách bị xoá hay đã rời): dọn đi. Khách bị CHẶN thì giữ dòng (có thể được mở lại) nhưng không cho vào.
      if (!found || found.status === 'deleted' || found.status === 'left') {
        await this.platform.removeLoginIndex(phoneHash, tenant.id, row.account_id).catch(() => undefined);
        continue;
      }
      if (found.status !== 'active' || found.locked) continue;
      compared = true;
      if (await this.hasher.verify(found.password_hash, password)) matched.push({ tenant, accountId: row.account_id });
      else failed.push({ tenant, accountId: row.account_id });
    }
    if (!compared) await this.burn(password);
    if (matched.length === 0) {
      for (const candidate of failed) await this.recordFailure(candidate, context).catch(() => undefined);
      throw passwordLoginFailure();
    }
    for (const candidate of matched) await this.clearFailures(candidate).catch(() => undefined);
    if (matched.length > 1) {
      return { status: 'choose', tenants: matched.map((m) => ({ tenantCode: m.tenant.slug, tenantName: m.tenant.name })).sort((a, b) => a.tenantName.localeCompare(b.tenantName, 'vi')) };
    }
    const [only] = matched;
    if (handoff) {
      const code = randomBytes(32).toString('base64url');
      await this.platform.createLoginHandoff({ codeHash: sha256(code), tenantId: only.tenant.id, accountId: only.accountId, ttlSeconds: CONNECT_HANDOFF_TTL_SECONDS });
      await this.databases.transaction(only.tenant.id, async (tx) =>
        store.audit(tx, { actorType: 'customer', actorId: only.accountId, action: 'customer.password-handoff', targetType: 'customer', targetId: only.accountId, ip: clientIp(context.ip) }),
      );
      return { status: 'handoff', tenantCode: only.tenant.slug, handoffUrl: `${this.portalOrigin}/dang-nhap#${code}` };
    }
    const issued = await this.auth.issueForAccount(only.tenant, only.accountId, context, null, { platform: platformName, source: 'password', action: 'customer.password-login' });
    return { status: 'ok', tenantCode: only.tenant.slug, issued, platform: platformName };
  }

  /** POST `auth/handoff` (cổng khách): mã một lần từ trang đăng nhập ERP → phiên trình duyệt (cookie) ở cổng khách. Mã sai/hết hạn/đã dùng: 401. */
  async exchangeHandoff(code: unknown, context: OtpRequestContext): Promise<IssuedSession> {
    await this.otp.throttle(`pw:handoff:ip:${this.otp.hashIp(context.ip)}`, CONNECT_PASSWORD_PER_IP, WINDOW_SECONDS);
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) throw new UnauthorizedException(HANDOFF_FAILURE);
    const row = await this.platform.consumeLoginHandoff(sha256(code));
    if (!row) throw new UnauthorizedException(HANDOFF_FAILURE);
    const tenant = await this.platform.tenantById(row.tenant_id);
    if (!tenant) throw new UnauthorizedException(HANDOFF_FAILURE);
    try {
      await this.auth.assertFeatureOn(tenant.id);
    } catch {
      throw new UnauthorizedException(HANDOFF_FAILURE);
    }
    if (!(await store.credentialOf(await this.databases.pool(tenant.id), row.account_id))) throw new UnauthorizedException(HANDOFF_FAILURE);
    return this.auth.issueForAccount(tenant, row.account_id, context, null, { platform: 'web', source: 'password', action: 'customer.password-login', detail: { handoff: true } });
  }

  private async recordFailure(candidate: Candidate, context: OtpRequestContext): Promise<void> {
    await this.databases.transaction(candidate.tenant.id, async (tx) => {
      const result = await tx.query<{ locked: boolean }>(
        `UPDATE connect_schema.customer_credentials
            SET locked_until = CASE WHEN failed_count + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE locked_until END,
                failed_count = CASE WHEN failed_count + 1 >= $2 THEN 0 ELSE failed_count + 1 END,
                updated_at = now()
          WHERE account_id = $1
          RETURNING (locked_until IS NOT NULL AND locked_until > now()) AS locked`,
        [candidate.accountId, CONNECT_PASSWORD_LOCK_ATTEMPTS, String(CONNECT_PASSWORD_LOCK_MINUTES)],
      );
      await store.audit(tx, {
        actorType: 'customer', actorId: candidate.accountId, action: 'customer.password-login-failed', targetType: 'customer', targetId: candidate.accountId,
        detail: { locked: Boolean(result.rows[0]?.locked) }, ip: clientIp(context.ip),
      });
    });
  }

  private async clearFailures(candidate: Candidate): Promise<void> {
    await (await this.databases.pool(candidate.tenant.id)).query(
      `UPDATE connect_schema.customer_credentials SET failed_count = 0, locked_until = NULL WHERE account_id = $1 AND (failed_count <> 0 OR locked_until IS NOT NULL)`,
      [candidate.accountId],
    );
  }
}
