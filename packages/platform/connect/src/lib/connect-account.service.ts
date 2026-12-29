import { randomBytes, randomUUID } from 'node:crypto';
import {
  canResetAccountPasswordWithoutCurrent,
  CONNECT_ACCOUNT_AVATAR_MAX_BYTES,
  CONNECT_ACCOUNT_ERRORS,
  CONNECT_ACCOUNT_HANDOFF_SECONDS,
  CONNECT_ACCOUNT_LOGIN_LIMITS,
  CONNECT_ACCOUNT_RESET_SESSION_SOURCES,
  CONNECT_PASSWORD_FRESH_SESSION_MINUTES,
  CONNECT_PASSWORD_MAX_LENGTH,
  CONNECT_PASSWORD_MIN_LENGTH,
  CONNECT_PERMISSIONS,
  CONNECT_ACCOUNT_LOCKED_TEXT,
  CONNECT_TERMS_BODY_MAX,
  CONNECT_TERMS_TITLE_MAX,
  cleanDisplayName,
  isAccountDeleteConfirm,
  maskPhone,
  mergeAccountPrivacy,
  normalizePhone,
  normalizePortalPermissions,
  type ChangeConnectAccountPhoneBody,
  type ConnectAccountClaimBody,
  type ConnectAccountCompany,
  type ConnectAccountLinkBody,
  type ConnectAccountLoginBody,
  type ConnectAccountLoginMethods,
  type ConnectAccountMeResponse,
  type ConnectAccountPasswordStatus,
  type ConnectAccountPrivacy,
  type ConnectAccountProfile,
  type ConnectAccountRegisterBody,
  type ConnectAccountSessionResponse,
  type ConnectAccountSessionView,
  type ConnectAccountTerms,
  type ConnectAccountTermsAdmin,
  type ConnectInviteLoginBody,
  type ConnectInvitePhoneBody,
  type ConnectInvitePhoneResponse,
  type ConnectInviteResetPasswordBody,
  type ConnectInviteTrace,
  type DeleteConnectAccountBody,
  type IdentityTenantInfo,
  type ResolveInviteShortCodeResponse,
  type SaveConnectAccountTermsBody,
  type SetConnectAccountBiometricBody,
  type SetConnectAccountPasswordBody,
  type UpdateConnectAccountBody,
} from '@enterprise-platform/contracts-connect';
import { LOGIN_CAPTCHA_ACTION } from '@enterprise-platform/contracts-identity';
import { BadRequestException, HttpException, HttpStatus, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { ConnectAccountStore, AccountRow, CompanyLinkRow } from './connect-account-store.js';
import { isUniqueViolation, privacyOf } from './connect-account-store.js';
import type { ConnectAuthService, IdentityPrincipal, IssuedSession } from './connect-auth.service.js';
import { SESSION_DAYS } from './connect-auth.service.js';
import type { ConnectDatabases, CustomerPrincipal } from './connect-deps.js';
import { writeCustomerRegistered } from './connect-events.js';
import { asInviteShortCode, limitShortCodeUse, resolvedShortCode, SHORT_CODE_LOOKUP_LIMITS, type PlatformInviteShortCodes } from './connect-invite-codes.js';
import { applyColleagueInvitation } from './connect-invite-trace.js';
import { clientIp, genericOtpFailure, skipsCaptchaForApp, type CaptchaGate, type ConnectOtpService, type OtpRequestContext } from './connect-otp.service.js';
import type { ConnectPlatformStore, TenantRef } from './connect-platform-store.js';
import * as store from './connect-store.js';
import { randomToken, sha256 } from './connect-store.js';
import { sendWelcome } from './connect-welcome.js';
import { EMPTY_PORTAL_THEME, themeAccent } from './connect-theme.js';
import type { IdentityTokens } from './customer-tokens.js';

/** Băm/so mật khẩu (hiện thực thật: `hashPassword`/`verifyPassword` của platform-identity, cùng định dạng scrypt với mật khẩu nhân viên). */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(stored: string, password: string): Promise<boolean>;
}

/** Kho ảnh đại diện tài khoản (tập con của S3ObjectStorage). */
export interface AccountAvatarStorage {
  putObject(input: { readonly key: string; readonly contentType: string; readonly body: Uint8Array }): Promise<void>;
  createDownloadUrl(key: string, expiresInSeconds?: number, options?: { readonly inline?: boolean; readonly contentType?: string }): Promise<string>;
  deleteObjects(keys: readonly string[]): Promise<{ readonly failed: readonly string[] }>;
}

/** Thẻ TÀI KHOẢN vừa cấp (cùng hình với `IssuedIdentity` nên dùng chung cách đặt cookie `ep_connect_id`). */
export interface IssuedAccount {
  readonly response: ConnectAccountSessionResponse;
  readonly accessToken: string;
  readonly refreshToken: string;
  /** Phiên doanh nghiệp vừa cấp kèm (đăng ký từ lời mời: vào luôn doanh nghiệp đó). */
  readonly tenantSession: IssuedSession | null;
}

/** Người gọi route tài khoản: phiên TÀI KHOẢN (`cid1`), hoặc (chỉ vài route) phiên DOANH NGHIỆP của tài khoản đã nối. */
export interface AccountActor {
  readonly identityId: string;
  readonly accountSessionId: string | null;
  readonly company: CustomerPrincipal | null;
}

/** Cùng tiền tố refresh với phiên danh tính (`identity/refresh` làm mới được cả phiên tài khoản). */
const ACCOUNT_REFRESH_PREFIX = 'idr1';
const WINDOW_SECONDS = CONNECT_ACCOUNT_LOGIN_LIMITS.windowMinutes * 60;
const LOGIN_FAILURE = 'Số điện thoại hoặc mật khẩu không đúng.';
const HANDOFF_FAILURE = 'Liên kết đăng nhập đã hết hạn hoặc đã được dùng. Vui lòng đăng nhập lại.';
const NOT_READY = 'Tài khoản khách chưa sẵn sàng (máy chủ chưa cập nhật CSDL). Vui lòng thử lại sau.';
const INVITE_GONE = 'Lời mời không còn hiệu lực.';
const SESSION_GONE = 'Phiên đã hết hạn. Vui lòng đăng nhập lại.';
const PHONE_MISMATCH = 'Lời mời này dành cho một số điện thoại khác. Dùng đúng số doanh nghiệp đã ghi, hoặc nhờ doanh nghiệp gửi link mới.';
const RESET_NOT_ALLOWED = 'Link này không đặt lại mật khẩu được. Đăng nhập bằng mật khẩu, duyệt từ máy đang đăng nhập (ghép QR), hoặc nhờ nhân viên phụ trách cấp "link vào lại".';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AVATAR_TYPES: ReadonlyArray<{ readonly type: string; readonly ext: string; readonly test: (b: Uint8Array) => boolean }> = [
  { type: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'image/png', ext: 'png', test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { type: 'image/webp', ext: 'webp', test: (b) => String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP' },
];

/** Lỗi có `code` máy đọc được (`CONNECT_ACCOUNT_ERRORS`). */
export function accountError(status: number, code: string, message: string): HttpException {
  return new HttpException({ statusCode: status, code, message }, status);
}

/** Lỗi chung cho MỌI lý do đăng nhập thất bại (sai số, sai mật khẩu, chưa có mật khẩu, bị khoá, đã xoá): không lộ số nào có tài khoản. */
export const accountLoginFailure = (): UnauthorizedException => new UnauthorizedException(LOGIN_FAILURE);

/** Loại ảnh theo vài byte đầu (không tin `content-type` của trình duyệt). */
export function sniffAvatar(bytes: Uint8Array): { type: string; ext: string } | null {
  if (bytes.length < 12) return null;
  const found = AVATAR_TYPES.find((candidate) => candidate.test(bytes));
  return found ? { type: found.type, ext: found.ext } : null;
}

/** Mật khẩu mới hợp lệ (độ dài theo hợp đồng). */
export function passwordProblem(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < CONNECT_PASSWORD_MIN_LENGTH || value.length > CONNECT_PASSWORD_MAX_LENGTH) {
    return `Mật khẩu cần từ ${CONNECT_PASSWORD_MIN_LENGTH} đến ${CONNECT_PASSWORD_MAX_LENGTH} ký tự.`;
  }
  return null;
}

/** Phiên bản thoả thuận kế tiếp khi Super admin sửa nội dung: theo ngày (giờ VN), sửa nhiều lần trong ngày thì thêm `.2`, `.3`… */
export function nextTermsVersion(current: string, now: Date = new Date()): string {
  const day = new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
  if (!current.startsWith(day)) return day;
  const suffix = Number(current.slice(day.length + 1)) || 1;
  return `${day}.${suffix + 1}`;
}

/**
 * TÀI KHOẢN KHÁCH DÙNG CHUNG (hợp đồng `connect-account.ts`, docs/svn-connect-mau/w0.md): một tài khoản (số điện thoại + mật khẩu, KHÔNG OTP) cho mọi doanh nghiệp.
 * Ở DB nền tảng (`connect_identities` mở rộng); mỗi doanh nghiệp vẫn có `customer_accounts` riêng, nối qua `connect_identity_tenants`.
 *
 * Luật an toàn chính (số điện thoại CHƯA xác minh):
 *  - KHÔNG BAO GIỜ gộp/nối theo số: doanh nghiệp chỉ được nối khi chính khách mở lời mời của doanh nghiệp đó (`register`, `link`) hoặc đang ở phiên của doanh nghiệp đó (`claim`).
 *  - Đặt lại mật khẩu không cần mật khẩu cũ chỉ theo `canResetAccountPasswordWithoutCurrent` (phiên doanh nghiệp vừa cấp bằng link ≤ 30 phút, ≤ 1 doanh nghiệp, chưa bật Cá nhân).
 *  - Đổi mật khẩu/đổi số thu hồi các phiên khác. Đăng nhập: 401 chung, giới hạn theo IP và số, khoá 15 phút sau 10 lần sai.
 */
/**
 * Điểm nối của VÙNG CÁ NHÂN (phần W7, `ConnectPersonal`): lời mời bạn bè / nhóm cá nhân dùng cùng ô đăng ký/đăng nhập của W0 với mã doanh nghiệp là vùng cá nhân;
 * đăng xuất/đổi mật khẩu thu hồi cả phiên cá nhân; xoá tài khoản xoá dữ liệu cá nhân.
 */
export interface PersonalAccountHooks {
  isPersonalCode(code: unknown): boolean;
  assertInvitation(code: unknown): Promise<void>;
  acceptForAccount(row: AccountRow, accountSessionId: string, body: { invitationCode?: unknown; via?: unknown }, context: OtpRequestContext): Promise<IssuedSession>;
  revokeForAccountSessions(identityId: string, accountSessionIds: readonly string[]): Promise<void>;
  purgeAccount(identityId: string): Promise<void>;
}

export class ConnectAccountService {
  private dummy: Promise<string> | null = null;
  private personal: PersonalAccountHooks | null = null;

  constructor(
    private readonly databases: ConnectDatabases,
    private readonly platform: ConnectPlatformStore,
    private readonly accounts: ConnectAccountStore,
    private readonly otp: ConnectOtpService,
    private readonly auth: ConnectAuthService,
    private readonly identityTokens: IdentityTokens,
    private readonly captcha: CaptchaGate,
    private readonly hasher: PasswordHasher,
    private readonly shortCodes: PlatformInviteShortCodes | null,
    private readonly avatars: AccountAvatarStorage | null,
    /** Địa chỉ cổng khách (CONNECT_PORTAL_ORIGIN): đích của mã chuyển đăng nhập từ trang ERP. */
    private readonly portalOrigin: string | null,
  ) {}

  /** Module gắn vùng Cá nhân (không đưa vào hàm dựng để kiểm thử cũ không phải đổi). */
  setPersonalHooks(hooks: PersonalAccountHooks | null): void {
    this.personal = hooks;
  }

  /* =============================== Đăng nhập, đăng ký, nhận tài khoản =============================== */

  private async requireReady(): Promise<void> {
    if (!(await this.accounts.isReady())) throw new ServiceUnavailableException(NOT_READY);
  }

  /** Luôn so ít nhất MỘT bản băm (kể cả số không có tài khoản) để thời gian phản hồi không lộ số nào có tài khoản. */
  private async burn(password: string): Promise<void> {
    this.dummy ??= this.hasher.hash(randomBytes(18).toString('base64url'));
    await this.hasher.verify(await this.dummy, password.slice(0, CONNECT_PASSWORD_MAX_LENGTH) || 'x');
  }

  private async captchaFor(token: unknown, context: OtpRequestContext, platformName: string): Promise<void> {
    const app = context.app === true || platformName !== 'web';
    if (skipsCaptchaForApp({ app, siteKey: this.captcha.siteKey, token })) return;
    await this.captcha.check({ token, ip: context.ip, action: LOGIN_CAPTCHA_ACTION, client: context.userAgent.slice(0, 80) });
  }

  private platformOf(value: unknown): 'web' | 'android' | 'ios' {
    return value === 'android' || value === 'ios' ? value : 'web';
  }

  /**
   * So mật khẩu của tài khoản theo số (đăng nhập, nhận tài khoản bằng tài khoản đã có). Giới hạn theo số; khoá tạm sau nhiều lần sai; MỌI thất bại trả 401 chung.
   * Trả tài khoản khi đúng.
   */
  private async checkPassword(phoneRaw: unknown, passwordRaw: unknown, context: OtpRequestContext): Promise<AccountRow> {
    const password = typeof passwordRaw === 'string' ? passwordRaw : '';
    const phone = normalizePhone(phoneRaw);
    if (!phone || !password || password.length > CONNECT_PASSWORD_MAX_LENGTH) {
      await this.burn(password);
      throw accountLoginFailure();
    }
    await this.otp.throttle(`acct:login:phone:${this.otp.hashPhone(phone)}`, CONNECT_ACCOUNT_LOGIN_LIMITS.perPhone, WINDOW_SECONDS);
    const row = await this.accounts.byPhone(phone);
    const locked = Boolean(row?.locked_until && new Date(row.locked_until).getTime() > Date.now());
    if (!row || row.status !== 'active' || !row.password_hash || locked) {
      await this.burn(password);
      if (row && locked) await this.platform.audit(row.id, 'account.login-locked', {}, clientIp(context.ip)).catch(() => undefined);
      throw accountLoginFailure();
    }
    if (!(await this.hasher.verify(row.password_hash, password))) {
      const nowLocked = await this.accounts.recordFailure(row.id, CONNECT_ACCOUNT_LOGIN_LIMITS.lockAttempts, CONNECT_ACCOUNT_LOGIN_LIMITS.lockMinutes);
      await this.platform.audit(row.id, 'account.login-failed', { locked: nowLocked }, clientIp(context.ip)).catch(() => undefined);
      throw accountLoginFailure();
    }
    await this.accounts.clearFailures(row.id).catch(() => undefined);
    return row;
  }

  /**
   * Người dùng ERP chứng minh là chủ tài khoản SĐT (gộp vào liên kết ERP, `ConnectIdentityMerge`): đúng các kiểm tra của đăng nhập (giới hạn theo IP và số, khoá
   * tạm sau nhiều lần sai, 401 chung) nhưng KHÔNG cấp phiên nào. Trang ERP đã đăng nhập nên không cần Turnstile; người gọi tự giới hạn theo người dùng ERP.
   */
  async verifyOwnership(phone: unknown, password: unknown, context: OtpRequestContext): Promise<AccountRow> {
    await this.requireReady();
    await this.otp.throttle(`acct:login:ip:${this.otp.hashIp(context.ip)}`, CONNECT_ACCOUNT_LOGIN_LIMITS.perIp, WINDOW_SECONDS);
    const row = await this.checkPassword(phone, password, context);
    await this.platform.audit(row.id, 'account.login-erp-merge', {}, clientIp(context.ip)).catch(() => undefined);
    return row;
  }

  /**
   * POST `account/login`: ô đăng nhập CHUNG (trang ERP, cổng khách, app). `handoff` (trang ERP, khác tên miền): KHÔNG cấp phiên ở đây, chỉ cấp mã chuyển một lần
   * (~60 giây) để cổng khách tự vào; còn lại cấp phiên tài khoản (web: cookie; app/`x-connect-client: mobile`: thẻ trong thân).
   */
  async login(body: ConnectAccountLoginBody, context: OtpRequestContext): Promise<IssuedAccount | { readonly handoffUrl: string }> {
    await this.requireReady();
    await this.otp.throttle(`acct:login:ip:${this.otp.hashIp(context.ip)}`, CONNECT_ACCOUNT_LOGIN_LIMITS.perIp, WINDOW_SECONDS);
    const platformName = this.platformOf(body?.platform);
    const handoff = body?.handoff === true;
    if (handoff && !this.portalOrigin) throw new ServiceUnavailableException('Chưa cấu hình địa chỉ cổng khách nên chưa chuyển đăng nhập sang cổng khách được.');
    await this.captchaFor(body?.captchaToken, context, platformName);
    const row = await this.checkPassword(body?.phone, body?.password, context);
    if (handoff) {
      const code = randomBytes(32).toString('base64url');
      await this.accounts.createHandoff({ codeHash: sha256(code), identityId: row.id, platform: 'web', ttlSeconds: CONNECT_ACCOUNT_HANDOFF_SECONDS });
      await this.platform.audit(row.id, 'account.login-handoff', {}, clientIp(context.ip));
      return { handoffUrl: `${this.portalOrigin}/dang-nhap#${code}` };
    }
    await this.platform.audit(row.id, 'account.login', { platform: platformName }, clientIp(context.ip));
    return this.build(row, await this.open(row, context, platformName, 'password'), null);
  }

  /** POST `account/handoff` (cổng khách): mã một lần từ trang ERP → phiên tài khoản (cookie trên tên miền cổng). Sai/hết hạn/đã dùng: 401. */
  async exchangeHandoff(code: unknown, context: OtpRequestContext): Promise<IssuedAccount> {
    await this.requireReady();
    await this.otp.throttle(`acct:handoff:ip:${this.otp.hashIp(context.ip)}`, CONNECT_ACCOUNT_LOGIN_LIMITS.perIp, WINDOW_SECONDS);
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) throw new UnauthorizedException(HANDOFF_FAILURE);
    const used = await this.accounts.consumeHandoff(sha256(code));
    const row = used ? await this.accounts.byId(used.identity_id) : null;
    if (!row || row.status !== 'active') throw new UnauthorizedException(HANDOFF_FAILURE);
    await this.platform.audit(row.id, 'account.handoff', {}, clientIp(context.ip));
    return this.build(row, await this.open(row, context, 'web', 'handoff'), null);
  }

  /** Mã mời khách gõ/dán là mã ngắn: giới hạn riêng theo IP (và theo doanh nghiệp) vì không gian mã nhỏ. */
  async limitShortCode(code: unknown, context: OtpRequestContext, tenantId: string | null): Promise<void> {
    await limitShortCodeUse(this.otp, code, context.ip, tenantId);
  }

  private async usableInvitationOf(tenant: TenantRef, invitationCode: unknown, context: OtpRequestContext): Promise<{ hash: string; invitation: store.InvitationRow }> {
    await this.limitShortCode(invitationCode, context, tenant.id);
    const raw = typeof invitationCode === 'string' ? invitationCode.trim() : '';
    const hash = sha256(asInviteShortCode(raw) ?? raw);
    const invitation = raw ? await store.usableInvitation(await this.databases.pool(tenant.id), hash) : null;
    if (!invitation) throw new NotFoundException(INVITE_GONE);
    return { hash, invitation };
  }

  private async assertTerms(version: unknown): Promise<string> {
    const terms = await this.accounts.terms();
    if (typeof version !== 'string' || version !== terms.version) {
      throw accountError(HttpStatus.CONFLICT, CONNECT_ACCOUNT_ERRORS.termsOutdated, 'Thoả thuận ứng dụng đã được cập nhật. Vui lòng đọc và đồng ý bản mới.');
    }
    return terms.version;
  }

  /** Tạo tài khoản mới (số CHƯA xác minh). Số đã có tài khoản: 409 `phone_taken`. */
  private async createAccount(phone: string, password: string, displayName: string, termsVersion: string): Promise<AccountRow> {
    try {
      return await this.accounts.create({ phone, phoneHash: this.otp.hashPhone(phone), displayName, passwordHash: await this.hasher.hash(password), termsVersion });
    } catch (error) {
      if (isUniqueViolation(error)) throw accountError(HttpStatus.CONFLICT, CONNECT_ACCOUNT_ERRORS.phoneTaken, 'Số điện thoại này đã có tài khoản. Đăng nhập để liên kết.');
      throw error;
    }
  }

  private validPhone(value: unknown): string {
    const phone = normalizePhone(value);
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ.');
    return phone;
  }

  private validNewPassword(value: unknown): string {
    const problem = passwordProblem(value);
    if (problem) throw new BadRequestException(problem);
    return value as string;
  }

  /**
   * POST `account/register`: tạo tài khoản từ một lời mời (link/QR/mã) và vào luôn doanh nghiệp/nhóm của lời mời; lưu vết người mời. Tên điền sẵn từ lời mời.
   * Số đã có tài khoản: 409 `phone_taken` (giao diện mời đăng nhập rồi `account/link`). Thoả thuận phải đúng bản hiện hành (409 `terms_outdated`).
   */
  async register(body: ConnectAccountRegisterBody, context: OtpRequestContext): Promise<IssuedAccount> {
    await this.requireReady();
    await this.otp.throttle(`acct:register:ip:${this.otp.hashIp(context.ip)}`, 10, WINDOW_SECONDS);
    const platformName = this.platformOf(body?.platform);
    await this.captchaFor(body?.captchaToken, context, platformName);
    if (this.personal?.isPersonalCode(body?.tenantCode)) return this.registerPersonal(body, context, platformName);
    const tenant = await this.otp.tenantOrThrow(body?.tenantCode);
    const { hash, invitation } = await this.usableInvitationOf(tenant, body?.invitationCode, context);
    const override = await this.platform.tenantOverrides(tenant.id);
    if (!override.guestEnabled && !invitation.account_id) throw new NotFoundException('Doanh nghiệp không nhận khách vào bằng link chung. Vui lòng xin link mời cá nhân từ doanh nghiệp.');
    const termsVersion = await this.assertTerms(body?.acceptTermsVersion);
    // Lời mời cá nhân gắn sẵn số: dùng đúng số đó (khách chỉ xác nhận); gõ số khác: 409 `invite_phone_mismatch`.
    const phone = this.phoneFor(await store.invitationPhone(await this.databases.pool(tenant.id), invitation), body?.phone);
    const password = this.validNewPassword(body?.password);
    const verifiedByOtp = await this.signupOtp(body, phone, context);
    const displayName = cleanDisplayName(body?.displayName) || invitation.invitee_name || '';
    if (!displayName) throw new BadRequestException('Vui lòng nhập tên của bạn.');
    // Kiểm TRƯỚC khi tạo tài khoản để không để lại tài khoản không vào được đâu: khách mới chiếm một chỗ trong hạn mức; link gắn khách nhân viên tạo sẵn thì khách đó
    // chưa thuộc tài khoản nào khác.
    if (!invitation.account_id) await this.auth.assertCustomerSlot(tenant.id);
    else {
      const bound = (await (await this.databases.pool(tenant.id)).query<{ identity_id: string | null }>(`SELECT identity_id FROM connect_schema.customer_accounts WHERE id = $1`, [invitation.account_id])).rows[0];
      if (bound?.identity_id) throw accountError(HttpStatus.CONFLICT, CONNECT_ACCOUNT_ERRORS.accountAlreadyLinked, 'Lời mời này đã được dùng cho một tài khoản khác. Đăng nhập bằng tài khoản đó.');
    }
    const row = await this.verifiedIf(await this.createAccount(phone, password, displayName, termsVersion), verifiedByOtp);
    await this.platform.audit(row.id, 'account.register', { tenantId: tenant.id, via: body?.via ?? 'link', otp: verifiedByOtp }, clientIp(context.ip));
    const opened = await this.open(row, context, platformName, 'register');
    const joined = await this.joinCompany(row, tenant, hash, displayName, body?.via ?? 'link', context);
    const tenantSession = await this.companySession(row, tenant, joined.accountId, opened.sessionId, context, joined.joinedConversationId);
    return this.build(row, opened, tenantSession);
  }

  /** Đăng ký từ lời mời của VÙNG CÁ NHÂN (kết bạn / nhóm cá nhân): tài khoản mới + phiên cá nhân (không nối doanh nghiệp nào). Lời mời kiểm TRƯỚC khi tạo tài khoản. */
  private async registerPersonal(body: ConnectAccountRegisterBody, context: OtpRequestContext, platformName: 'web' | 'android' | 'ios'): Promise<IssuedAccount> {
    const personal = this.personal as PersonalAccountHooks;
    await this.limitShortCode(body?.invitationCode, context, null);
    await personal.assertInvitation(body?.invitationCode);
    const termsVersion = await this.assertTerms(body?.acceptTermsVersion);
    const phone = this.validPhone(body?.phone);
    const password = this.validNewPassword(body?.password);
    const verifiedByOtp = await this.signupOtp(body, phone, context);
    const displayName = cleanDisplayName(body?.displayName);
    if (!displayName) throw new BadRequestException('Vui lòng nhập tên của bạn.');
    const row = await this.verifiedIf(await this.createAccount(phone, password, displayName, termsVersion), verifiedByOtp);
    await this.platform.audit(row.id, 'account.register', { personal: true, via: body?.via ?? 'link' }, clientIp(context.ip));
    const opened = await this.open(row, context, platformName, 'register');
    const session = await personal.acceptForAccount(row, opened.sessionId, { invitationCode: body?.invitationCode, via: body?.via }, context);
    return this.build(row, opened, session);
  }

  /* ------------------------------ Trang mời: xác nhận số → mật khẩu → vào chat ------------------------------ */

  /** Số dùng cho lời mời: lời mời gắn sẵn số thì CHỈ số đó (khách gõ số khác: 409); còn lại số khách gõ. */
  private phoneFor(fixed: string | null, given: unknown): string {
    const typed = typeof given === 'string' && given.trim() ? normalizePhone(given) : null;
    if (fixed) {
      const bound = normalizePhone(fixed) ?? fixed;
      if (typed && typed !== bound) throw accountError(HttpStatus.CONFLICT, CONNECT_ACCOUNT_ERRORS.invitePhoneMismatch, PHONE_MISMATCH);
      return bound;
    }
    return this.validPhone(given);
  }

  /**
   * Móc OTP khi tạo tài khoản từ lời mời: có `otpRequestId` thì đối chiếu mã (đúng số, mục đích `login`) và đánh dấu đã dùng → số "đã xác minh". Nền tảng bật OTP thật
   * (Zalo OA) mà không kèm mã: 400 `otp_required`. Hiện OA tắt nên mặc định không cần mã.
   */
  private async signupOtp(body: { readonly otpRequestId?: unknown; readonly otpCode?: unknown } | undefined, phone: string, context: OtpRequestContext): Promise<boolean> {
    if (typeof body?.otpRequestId === 'string' && body.otpRequestId) {
      const otp = await this.otp.check(body.otpRequestId, body.otpCode, 'login', context);
      if (normalizePhone(otp.phone) !== phone || !(await this.platform.markOtpVerified(otp.id))) throw genericOtpFailure();
      return true;
    }
    if (await this.otp.signupOtpRequired()) throw accountError(HttpStatus.BAD_REQUEST, CONNECT_ACCOUNT_ERRORS.otpRequired, 'Vui lòng nhập mã xác minh gửi tới số điện thoại của bạn.');
    return false;
  }

  private async verifiedIf(row: AccountRow, verified: boolean): Promise<AccountRow> {
    if (!verified) return row;
    await this.platform.markVerified(row.id);
    return (await this.accounts.byId(row.id)) ?? row;
  }

  /** Tài khoản chung đang gắn với khách mà lời mời cá nhân trỏ tới (null: lời mời không gắn khách, hoặc khách đó chưa có tài khoản). */
  private async boundIdentityOf(tenant: TenantRef, invitation: store.InvitationRow): Promise<string | null> {
    if (!invitation.account_id) return null;
    const row = (await (await this.databases.pool(tenant.id)).query<{ identity_id: string | null }>(
      `SELECT identity_id FROM connect_schema.customer_accounts WHERE id = $1 AND status = 'active'`,
      [invitation.account_id],
    )).rows[0];
    return row?.identity_id ?? null;
  }

  /** Link doanh nghiệp cấp cho ĐÚNG tài khoản này có đặt lại mật khẩu không cần mật khẩu cũ được không (luật `canResetAccountPasswordWithoutCurrent`, link = phiên mới). */
  private async resetAllowed(tenant: TenantRef, invitation: store.InvitationRow, row: AccountRow | null): Promise<boolean> {
    if (!row || row.status !== 'active' || (await this.boundIdentityOf(tenant, invitation)) !== row.id) return false;
    return canResetAccountPasswordWithoutCurrent({ freshCompanySession: true, linkedCompanies: await this.accounts.companyCount(row.id), personalEnabled: row.personal_enabled_at !== null });
  }

  /**
   * POST `account/invite/phone`: bước "Xác nhận số điện thoại" của trang mời. Lời mời phải còn hiệu lực; giới hạn theo IP và theo số (như đăng nhập) vì trả lời
   * "số đã có tài khoản chưa" (cùng thông tin `account/register` vẫn lộ qua 409 `phone_taken`).
   */
  async invitePhone(body: ConnectInvitePhoneBody, context: OtpRequestContext): Promise<ConnectInvitePhoneResponse> {
    await this.requireReady();
    await this.otp.throttle(`acct:invite-phone:ip:${this.otp.hashIp(context.ip)}`, CONNECT_ACCOUNT_LOGIN_LIMITS.perIp, WINDOW_SECONDS);
    let fixed: string | null = null;
    let tenant: TenantRef | null = null;
    let invitation: store.InvitationRow | null = null;
    if (this.personal?.isPersonalCode(body?.tenantCode)) {
      await this.limitShortCode(body?.invitationCode, context, null);
      await this.personal.assertInvitation(body?.invitationCode);
    } else {
      tenant = await this.otp.tenantOrThrow(body?.tenantCode);
      invitation = (await this.usableInvitationOf(tenant, body?.invitationCode, context)).invitation;
      fixed = await store.invitationPhone(await this.databases.pool(tenant.id), invitation);
    }
    const phone = this.phoneFor(fixed, body?.phone);
    await this.otp.throttle(`acct:invite-phone:phone:${this.otp.hashPhone(phone)}`, CONNECT_ACCOUNT_LOGIN_LIMITS.perPhone * 2, WINDOW_SECONDS);
    const row = await this.accounts.byPhone(phone);
    const hasAccount = row !== null;
    return {
      phoneMasked: maskPhone(phone),
      fixed: fixed !== null,
      hasAccount,
      otpRequired: !hasAccount && (await this.otp.signupOtpRequired()),
      canReset: tenant && invitation ? await this.resetAllowed(tenant, invitation, row) : false,
    };
  }

  /**
   * POST `account/invite/login`: số đã có tài khoản → đúng mật khẩu (giới hạn/khoá như `account/login`, sai gì cũng 401 chung) rồi áp lời mời ngay (vào doanh nghiệp/nhóm,
   * lưu vết người mời). Trả phiên tài khoản + phiên doanh nghiệp của lời mời trong `session`.
   */
  async inviteLogin(body: ConnectInviteLoginBody, context: OtpRequestContext): Promise<IssuedAccount> {
    await this.requireReady();
    await this.otp.throttle(`acct:login:ip:${this.otp.hashIp(context.ip)}`, CONNECT_ACCOUNT_LOGIN_LIMITS.perIp, WINDOW_SECONDS);
    const platformName = this.platformOf(body?.platform);
    await this.captchaFor(body?.captchaToken, context, platformName);
    if (this.personal?.isPersonalCode(body?.tenantCode)) {
      const personal = this.personal;
      await this.limitShortCode(body?.invitationCode, context, null);
      await personal.assertInvitation(body?.invitationCode);
      const row = await this.checkPassword(body?.phone, body?.password, context);
      const opened = await this.open(row, context, platformName, 'password');
      const session = await personal.acceptForAccount(row, opened.sessionId, { invitationCode: body?.invitationCode, via: body?.via }, context);
      await this.platform.audit(row.id, 'account.login', { platform: platformName, invite: true, personal: true }, clientIp(context.ip));
      return this.build(row, opened, session);
    }
    const tenant = await this.otp.tenantOrThrow(body?.tenantCode);
    const { hash, invitation } = await this.usableInvitationOf(tenant, body?.invitationCode, context);
    const phone = this.phoneFor(await store.invitationPhone(await this.databases.pool(tenant.id), invitation), body?.phone);
    const row = await this.checkPassword(phone, body?.password, context);
    const opened = await this.open(row, context, platformName, 'password');
    await this.platform.audit(row.id, 'account.login', { platform: platformName, invite: true, tenantId: tenant.id }, clientIp(context.ip));
    const joined = await this.joinCompany(row, tenant, hash, row.display_name, body?.via ?? 'link', context);
    await this.platform.audit(row.id, 'account.link', { tenantId: tenant.id, via: body?.via ?? 'link' }, clientIp(context.ip));
    const session = await this.companySession(row, tenant, joined.accountId, opened.sessionId, context, joined.joinedConversationId);
    return this.build(row, opened, session);
  }

  /**
   * POST `account/invite/reset-password`: "Quên mật khẩu" bằng link doanh nghiệp cấp cho đúng tài khoản (link cá nhân / "Cấp lại link vào") theo luật
   * `canResetAccountPasswordWithoutCurrent` (≤ 1 doanh nghiệp, chưa bật Cá nhân). Đặt mật khẩu mới, đăng xuất MỌI máy khác, vào luôn doanh nghiệp (tiêu thụ lượt link).
   */
  async inviteResetPassword(body: ConnectInviteResetPasswordBody, context: OtpRequestContext): Promise<IssuedAccount> {
    await this.requireReady();
    await this.otp.throttle(`acct:invite-reset:ip:${this.otp.hashIp(context.ip)}`, 10, WINDOW_SECONDS);
    const tenant = await this.otp.tenantOrThrow(body?.tenantCode);
    const { hash, invitation } = await this.usableInvitationOf(tenant, body?.invitationCode, context);
    const identityId = await this.boundIdentityOf(tenant, invitation);
    const row = identityId ? await this.accounts.byId(identityId) : null;
    if (!row || !(await this.resetAllowed(tenant, invitation, row))) throw accountError(HttpStatus.FORBIDDEN, CONNECT_ACCOUNT_ERRORS.resetNotAllowed, RESET_NOT_ALLOWED);
    await this.otp.throttle(`acct:pw:${row.id}`, 10, WINDOW_SECONDS);
    const newPassword = this.validNewPassword(body?.newPassword);
    await this.accounts.setPassword(row.id, await this.hasher.hash(newPassword));
    await this.accounts.clearFailures(row.id).catch(() => undefined);
    const revoked = await this.accounts.revokeOtherSessions(row.id, null);
    await this.revokeTree(row.id, revoked);
    await this.platform.audit(row.id, row.password_hash ? 'account.password-change' : 'account.password-set', { withoutCurrent: true, viaInvite: true, revokedSessions: revoked.length }, clientIp(context.ip));
    const platformName = this.platformOf(body?.platform);
    const fresh = (await this.accounts.byId(row.id)) ?? row;
    const opened = await this.open(fresh, context, platformName, 'reentry');
    const joined = await this.joinCompany(fresh, tenant, hash, fresh.display_name, 'link', context);
    const session = await this.companySession(fresh, tenant, joined.accountId, opened.sessionId, context, joined.joinedConversationId);
    return this.build(fresh, opened, session);
  }

  /**
   * POST `account/claim` (thẻ DOANH NGHIỆP): khách đang ở phiên doanh nghiệp (vào bằng link, chưa có tài khoản) tạo tài khoản — hoặc đăng nhập tài khoản đã có
   * (`existing`) — và nối doanh nghiệp hiện tại vào. Phiên doanh nghiệp đang dùng gắn vào phiên tài khoản mới (đăng xuất tài khoản thì thoát luôn).
   */
  async claim(principal: CustomerPrincipal, body: ConnectAccountClaimBody, context: OtpRequestContext): Promise<IssuedAccount> {
    await this.requireReady();
    await this.otp.throttle(`acct:claim:ip:${this.otp.hashIp(context.ip)}`, CONNECT_ACCOUNT_LOGIN_LIMITS.perIp, WINDOW_SECONDS);
    await this.otp.throttle(`acct:claim:${principal.tenantId}:${principal.accountId}`, 10, WINDOW_SECONDS);
    const tenant = await this.platform.tenantById(principal.tenantId);
    if (!tenant) throw new UnauthorizedException(SESSION_GONE);
    const pool = await this.databases.pool(tenant.id);
    const current = (await pool.query<{ identity_id: string | null; display_name: string; status: string; created_via_invitation_id: string | null }>(
      `SELECT identity_id, display_name, status, created_via_invitation_id FROM connect_schema.customer_accounts WHERE id = $1`,
      [principal.accountId],
    )).rows[0];
    if (!current || current.status !== 'active') throw new UnauthorizedException(SESSION_GONE);
    if (current.identity_id) throw accountError(HttpStatus.CONFLICT, CONNECT_ACCOUNT_ERRORS.accountAlreadyLinked, 'Tài khoản ở doanh nghiệp này đã gắn với một tài khoản đăng nhập.');
    let row: AccountRow;
    let source: string;
    if (body?.existing === true) {
      row = await this.checkPassword(body?.phone, body?.password, context);
      if (await this.accounts.company(row.id, tenant.id)) throw accountError(HttpStatus.CONFLICT, CONNECT_ACCOUNT_ERRORS.companyAlreadyLinked, 'Tài khoản của bạn đã có ở doanh nghiệp này. Đăng nhập bằng tài khoản đó.');
      source = 'password';
    } else {
      const termsVersion = await this.assertTerms(body?.acceptTermsVersion);
      const phone = this.validPhone(body?.phone);
      const password = this.validNewPassword(body?.password);
      const displayName = cleanDisplayName(body?.displayName) || current.display_name;
      row = await this.createAccount(phone, password, displayName, termsVersion);
      source = 'claim';
    }
    const trace = await this.traceOfAccountInvitation(pool, current.created_via_invitation_id, 'link');
    const privacy = privacyOf(row.privacy);
    try {
      await this.databases.transaction(tenant.id, async (tx) => {
        const linked = await tx.query(`UPDATE connect_schema.customer_accounts SET identity_id = $2, updated_at = now() WHERE id = $1 AND identity_id IS NULL AND status = 'active'`, [principal.accountId, row.id]);
        if ((linked.rowCount ?? 0) !== 1) throw accountError(HttpStatus.CONFLICT, CONNECT_ACCOUNT_ERRORS.accountAlreadyLinked, 'Tài khoản ở doanh nghiệp này đã gắn với một tài khoản đăng nhập.');
        if (row.phone_e164) await this.setTenantPhone(tx, tenant.id, principal.accountId, row.phone_e164, row.phone_verified_at !== null);
        await this.writeTenantExtras(tx, principal.accountId, privacy, trace);
        await store.audit(tx, { actorType: 'customer', actorId: principal.accountId, action: 'customer.account-claim', targetType: 'customer', targetId: principal.accountId, detail: { existing: body?.existing === true }, ip: clientIp(context.ip) });
      });
    } catch (error) {
      // Tài khoản đã có tài khoản khách khác ở doanh nghiệp này (chỉ mục duy nhất `identity_id`): không gộp.
      if (isUniqueViolation(error)) throw accountError(HttpStatus.CONFLICT, CONNECT_ACCOUNT_ERRORS.companyAlreadyLinked, 'Tài khoản của bạn đã có ở doanh nghiệp này. Đăng nhập bằng tài khoản đó.');
      throw error;
    }
    await this.accounts.linkCompany(row.id, tenant.id, principal.accountId, trace);
    // Nhận tài khoản: số điện thoại vừa ghi cho doanh nghiệp → tự gắn CRM nếu khớp đúng một.
    await this.auth.crmAutoLink(tenant.id, principal.accountId, 'claim');
    await this.platform.audit(row.id, 'account.claim', { tenantId: tenant.id, existing: body?.existing === true }, clientIp(context.ip));
    const opened = await this.open(row, context, await this.identitySessionPlatformOfCompany(principal), source);
    // Phiên doanh nghiệp đang dùng thành phiên con của phiên tài khoản (đăng xuất tài khoản / đổi mật khẩu thu hồi luôn).
    await pool.query(`UPDATE connect_schema.customer_sessions SET identity_session_id = $2 WHERE id = $1 AND account_id = $3 AND identity_session_id IS NULL`, [principal.sessionId, opened.sessionId, principal.accountId]);
    return this.build(row, opened, null);
  }

  private async identitySessionPlatformOfCompany(principal: CustomerPrincipal): Promise<'web' | 'android' | 'ios'> {
    const row = (await (await this.databases.pool(principal.tenantId)).query<{ platform: string }>(`SELECT platform FROM connect_schema.customer_sessions WHERE id = $1`, [principal.sessionId])).rows[0];
    return this.platformOf(row?.platform);
  }

  /** POST `account/link` (thẻ tài khoản): mở lời mời của doanh nghiệp/nhóm khác khi đang đăng nhập → nối vào (lưu vết người mời) và cấp phiên doanh nghiệp đó. */
  async link(identity: IdentityPrincipal, body: ConnectAccountLinkBody, context: OtpRequestContext): Promise<{ companies: ConnectAccountCompany[]; session: IssuedSession }> {
    await this.requireReady();
    await this.otp.throttle(`acct:link:${identity.identityId}`, 30, WINDOW_SECONDS);
    const row = await this.activeAccount(identity);
    if (this.personal?.isPersonalCode(body?.tenantCode)) {
      // Lời mời của vùng Cá nhân: kết bạn / vào nhóm cá nhân, phiên trả về là phiên cá nhân (không nối doanh nghiệp).
      await this.limitShortCode(body?.invitationCode, context, null);
      const session = await this.personal.acceptForAccount(row, identity.sessionId, { invitationCode: body?.invitationCode, via: body?.via }, context);
      await this.platform.audit(row.id, 'account.link', { personal: true, via: body?.via ?? 'link' }, clientIp(context.ip));
      return { companies: await this.companyViews(row), session };
    }
    const tenant = await this.otp.tenantOrThrow(body?.tenantCode);
    const { hash } = await this.usableInvitationOf(tenant, body?.invitationCode, context);
    const joined = await this.joinCompany(row, tenant, hash, row.display_name, body?.via ?? 'link', context);
    await this.platform.audit(row.id, 'account.link', { tenantId: tenant.id, via: body?.via ?? 'link' }, clientIp(context.ip));
    const session = await this.companySession(row, tenant, joined.accountId, identity.sessionId, context, joined.joinedConversationId);
    return { companies: await this.companyViews(row), session };
  }

  /** Vết người mời của lời mời: link chung/QR công ty → `company_link`; link cá nhân/nhóm → nhân viên phụ trách (tên lấy ở DB doanh nghiệp). */
  private async traceOf(db: store.Db, invitation: store.InvitationRow | null, via: ConnectInviteTrace['via']): Promise<ConnectInviteTrace> {
    if (!invitation) return { invitedByKind: null, invitedById: null, invitedByName: null, via, invitedAt: null };
    // Lời mời do KHÁCH tạo (mời đồng nghiệp, link nhóm của khách — phần W3): người mời là chính khách đó.
    if (!invitation.shared && invitation.created_by_type === 'customer' && invitation.created_by) {
      const name = (await db.query<{ display_name: string }>(`SELECT display_name FROM connect_schema.customer_accounts WHERE id = $1`, [invitation.created_by])).rows[0]?.display_name ?? null;
      return { invitedByKind: 'customer', invitedById: invitation.created_by, invitedByName: name, via, invitedAt: store.iso(invitation.created_at) };
    }
    const owner = store.invitationOwner(invitation);
    if (invitation.shared || !owner) return { invitedByKind: 'company_link', invitedById: null, invitedByName: null, via, invitedAt: store.iso(invitation.created_at) };
    const name = (await store.staffNames(db, [owner])).get(owner) ?? null;
    return { invitedByKind: 'staff', invitedById: owner, invitedByName: name, via, invitedAt: store.iso(invitation.created_at) };
  }

  private async traceOfAccountInvitation(db: store.Db, invitationId: string | null, via: ConnectInviteTrace['via']): Promise<ConnectInviteTrace> {
    return this.traceOf(db, invitationId ? await store.invitationById(db, invitationId) : null, via);
  }

  /** Số đăng nhập của tài khoản → định danh số của tài khoản khách ở doanh nghiệp (CHƯA xác minh). Số đã thuộc khách khác của doanh nghiệp thì để nguyên (không gộp). */
  private async setTenantPhone(db: store.Db, tenantId: string, accountId: string, phone: string, verified: boolean): Promise<void> {
    const owner = (await db.query<{ account_id: string }>(`SELECT account_id FROM connect_schema.customer_identities WHERE provider = 'phone' AND subject = $1`, [phone])).rows[0];
    if (owner && owner.account_id !== accountId) return;
    if (owner) {
      if (verified) await db.query(`UPDATE connect_schema.customer_identities SET verified_at = coalesce(verified_at, now()) WHERE provider = 'phone' AND subject = $1`, [phone]);
      return;
    }
    const updated = await db.query(
      `UPDATE connect_schema.customer_identities SET subject = $2, verified_at = CASE WHEN $3 THEN now() END
        WHERE id = (SELECT id FROM connect_schema.customer_identities WHERE account_id = $1 AND provider = 'phone' ORDER BY created_at LIMIT 1)`,
      [accountId, phone, verified],
    );
    if ((updated.rowCount ?? 0) === 0) await store.upsertIdentity(db, { accountId, tenantId, provider: 'phone', subject: phone, verified });
  }

  /** Bản sao quyền riêng tư + lưu vết người mời ở `customer_accounts` (cột của 0072; DB chưa chạy thì bỏ qua). */
  private async writeTenantExtras(db: store.Db, accountId: string, privacy: ConnectAccountPrivacy, trace: ConnectInviteTrace | null): Promise<void> {
    if (!(await store.hasColumn(db, 'customer_accounts', 'privacy'))) return;
    await db.query(
      `UPDATE connect_schema.customer_accounts SET privacy = $2::jsonb,
              invited_by_kind = coalesce(invited_by_kind, $3), invited_by_id = coalesce(invited_by_id, $4::uuid), invited_by_name = coalesce(invited_by_name, $5),
              invited_via = coalesce(invited_via, $6), invited_at = coalesce(invited_at, $7::timestamptz)
        WHERE id = $1`,
      [accountId, JSON.stringify(privacy), trace?.invitedByKind ?? null, trace?.invitedById ?? null, trace?.invitedByName ?? null, trace?.via ?? null, trace?.invitedAt ?? null],
    );
  }

  /**
   * Vào một doanh nghiệp bằng LỜI MỜI của nó (đăng ký, liên kết): đã có tài khoản khách ở đó thì dùng lại (rời rồi thì mở lại; bị chặn thì 403); lời mời gắn sẵn khách
   * nhân viên tạo (link cá nhân) thì nhận đúng tài khoản đó (cầm link là bằng chứng; KHÔNG so số điện thoại); còn lại tạo tài khoản khách mới (tính hạn mức).
   * Tiêu thụ lượt mời, vào nhóm của lời mời (nhóm bật duyệt thì chỉ tạo yêu cầu), báo nhân viên, ghi vết người mời, chép quyền riêng tư.
   */
  async joinCompany(account: AccountRow, tenant: TenantRef, invitationHash: string, displayName: string, via: ConnectInviteTrace['via'], context: OtpRequestContext): Promise<{ accountId: string; joinedConversationId: string | null; created: boolean }> {
    const ip = clientIp(context.ip);
    const privacy = privacyOf(account.privacy);
    const verified = account.phone_verified_at !== null;
    const result = await this.databases.transaction(tenant.id, async (db) => {
      const invitation = await store.usableInvitation(db, invitationHash);
      if (!invitation) throw new NotFoundException(INVITE_GONE);
      // Lời mời cá nhân gắn sẵn số: chỉ đúng tài khoản của số đó được nhận (kể cả khi đang đăng nhập tài khoản khác: `account/link`).
      const fixedPhone = await store.invitationPhone(db, invitation);
      if (fixedPhone && account.phone_e164 && (normalizePhone(fixedPhone) ?? fixedPhone) !== account.phone_e164) {
        throw accountError(HttpStatus.CONFLICT, CONNECT_ACCOUNT_ERRORS.invitePhoneMismatch, PHONE_MISMATCH);
      }
      const owner = store.invitationOwner(invitation);
      const trace = await this.traceOf(db, invitation, via ?? 'link');
      const existing = (await db.query<{ id: string; status: string }>(`SELECT id, status FROM connect_schema.customer_accounts WHERE identity_id = $1 FOR UPDATE`, [account.id])).rows[0];
      let accountId: string;
      let created = false;
      let firstJoin = false;
      if (existing) {
        if (existing.status === 'blocked' || existing.status === 'deleted') throw accountError(HttpStatus.FORBIDDEN, CONNECT_ACCOUNT_ERRORS.companyBlocked, existing.status === 'blocked' ? CONNECT_ACCOUNT_LOCKED_TEXT : 'Không thể tham gia doanh nghiệp này.');
        if (existing.status === 'left') await db.query(`UPDATE connect_schema.customer_accounts SET status = 'active', updated_at = now() WHERE id = $1`, [existing.id]);
        accountId = existing.id;
      } else if (invitation.account_id) {
        const bound = (await db.query<{ id: string; status: string; identity_id: string | null; joined_at: Date | null }>(
          `SELECT id, status, identity_id, joined_at FROM connect_schema.customer_accounts WHERE id = $1 FOR UPDATE`,
          [invitation.account_id],
        )).rows[0];
        if (!bound || bound.status !== 'active') throw new NotFoundException(INVITE_GONE);
        if (bound.identity_id && bound.identity_id !== account.id) throw accountError(HttpStatus.CONFLICT, CONNECT_ACCOUNT_ERRORS.accountAlreadyLinked, 'Lời mời này đã được dùng cho một tài khoản khác.');
        // Nhân viên mời chỉ bằng SĐT (lời mời không điền tên): tên khách gõ thay cho tên tạm.
        const rename = invitation.invitee_name === null && Boolean(cleanDisplayName(displayName)) && !bound.joined_at;
        await db.query(
          `UPDATE connect_schema.customer_accounts SET identity_id = $2, joined_at = coalesce(joined_at, now()), last_seen_at = now(), updated_at = now(),
                  display_name = CASE WHEN $3 THEN $4 ELSE display_name END, verification = CASE WHEN $5 THEN 'verified' ELSE verification END
            WHERE id = $1`,
          [bound.id, account.id, rename, cleanDisplayName(displayName), verified],
        );
        accountId = bound.id;
        firstJoin = !bound.joined_at;
      } else {
        // Hạn mức số khách: kiểm TRONG giao dịch sau khoá tư vấn (như vào nhanh) để hai yêu cầu đồng thời không cùng vượt.
        await db.query(`SELECT pg_advisory_xact_lock(hashtext('connect-customer-slot'))`);
        await this.auth.assertCustomerSlot(tenant.id);
        const inserted = await store.insertAccount(db, { tenantId: tenant.id, displayName: cleanDisplayName(displayName) || account.display_name || 'Khách', invitationId: invitation.id, identityId: account.id, verification: verified ? 'verified' : 'guest' });
        accountId = inserted.id;
        created = true;
      }
      if (account.phone_e164) await this.setTenantPhone(db, tenant.id, accountId, account.phone_e164, verified);
      const redeemed = await store.redeemInvitation(db, invitation.id, accountId, ip);
      if (redeemed === 'unusable' && (created || firstJoin)) throw new NotFoundException(INVITE_GONE);
      // Lời mời ĐỒNG NGHIỆP (phần W3): ghi vết `via`, cấp quyền/CRM thừa hưởng; bật "Duyệt trước khi vào" thì tài khoản mới CHỜ DUYỆT: chưa có 1-1, không báo, không tin chào.
      const joinVia = via === 'qr' || via === 'code' ? via : 'link';
      const colleague = await applyColleagueInvitation(db, tenant.id, invitation, accountId, { via: joinVia, newAccount: created });
      const direct = colleague.pending ? null : await store.ensureDirectConversation(db, accountId, owner);
      let joinedConversationId: string | null = direct?.id ?? null;
      if (invitation.kind === 'group' && invitation.group_conversation_id && redeemed !== 'unusable') {
        const group = await store.conversationById(db, invitation.group_conversation_id);
        if (group?.kind === 'group' && !group.dissolved_at) joinedConversationId = await this.auth.joinGroup(db, tenant.id, group, accountId, invitation, joinVia);
      }
      if (direct && (direct.created || firstJoin)) {
        const assignee = direct.created ? owner : ((await store.conversationById(db, direct.id))?.assigned_user_id ?? null);
        await writeCustomerRegistered(db, tenant.id, {
          customerId: accountId, displayName: cleanDisplayName(displayName) || account.display_name, conversationId: direct.id, assigneeUserId: assignee, deepLink: `/connect/${direct.id}`,
          recipientPermissions: assignee ? [] : [CONNECT_PERMISSIONS.inboxShared],
        });
      }
      await this.writeTenantExtras(db, accountId, privacy, trace);
      await store.audit(db, { actorType: 'customer', actorId: accountId, action: created ? 'customer.register' : firstJoin ? 'customer.claim' : 'customer.join', targetType: 'customer', targetId: accountId, detail: { invitationId: invitation.id, account: true, via }, ip });
      return { accountId, joinedConversationId, created, directId: direct?.id ?? null, welcome: Boolean(direct && (direct.created || firstJoin)), trace };
    });
    await this.accounts.linkCompany(account.id, tenant.id, result.accountId, result.trace);
    if (result.welcome && result.directId) await sendWelcome(this.databases, tenant, result.accountId, result.directId);
    // Tự gắn khách hàng CRM theo SĐT (chưa gắn, khớp đúng một): đăng ký, đăng nhập bằng lời mời, liên kết đều qua đây.
    await this.auth.crmAutoLink(tenant.id, result.accountId, `join:${via ?? 'link'}`);
    return { accountId: result.accountId, joinedConversationId: result.joinedConversationId, created: result.created };
  }

  /* ====================================== Phiên tài khoản ====================================== */

  /** Mở một phiên tài khoản (refresh xoay vòng như phiên danh tính, app không hết hạn theo thời gian). */
  private async open(row: AccountRow, context: OtpRequestContext, platformName: 'web' | 'android' | 'ios', source: string): Promise<{ sessionId: string; accessToken: string; refreshToken: string; accessExpiresAt: string }> {
    const refreshToken = `${ACCOUNT_REFRESH_PREFIX}.${randomToken(32)}`;
    const sessionId = await this.accounts.insertSession({
      identityId: row.id, refreshHash: sha256(refreshToken), userAgent: context.userAgent, ipHash: this.otp.hashIp(context.ip), ip: clientIp(context.ip), platform: platformName,
      ttlDays: SESSION_DAYS, source, deviceLabel: store.deviceLabel(context.userAgent, platformName),
    });
    await this.platform.accessLog?.record({ scope: 'account', event: 'login', identityId: row.id, sessionId, platform: platformName, userAgent: context.userAgent, device: store.deviceLabel(context.userAgent, platformName), ip: clientIp(context.ip), reason: source });
    const { token, claims } = this.identityTokens.issue({ identityId: row.id, sessionId });
    return { sessionId, accessToken: token, refreshToken, accessExpiresAt: new Date(claims.expiresAt).toISOString() };
  }

  /** Phản hồi phiên tài khoản: hồ sơ + doanh nghiệp (đọc SAU khi đã nối) + phiên doanh nghiệp vừa cấp kèm (nếu có). */
  private async build(row: AccountRow, opened: { accessToken: string; refreshToken: string; accessExpiresAt: string }, tenantSession: IssuedSession | null): Promise<IssuedAccount> {
    const companies = await this.companyViews(row);
    const response: ConnectAccountSessionResponse = {
      identity: { id: row.id, displayName: row.display_name, phoneMasked: row.phone_e164 ? maskPhone(row.phone_e164) : '' },
      csrfToken: randomToken(24),
      accessExpiresAt: opened.accessExpiresAt,
      tenants: companies.filter((c) => c.status === 'active').map((c): IdentityTenantInfo => ({ tenantCode: c.tenantCode, tenantName: c.tenantName, logoUrl: c.logoUrl, unread: c.unread })),
      pendingInvitation: null,
      session: tenantSession?.response ?? null,
      account: await this.profileOf(row),
      companies,
    };
    return { response, accessToken: opened.accessToken, refreshToken: opened.refreshToken, tenantSession };
  }

  /** Phiên doanh nghiệp sinh từ phiên tài khoản (con của nó: đăng xuất tài khoản thì thu hồi theo). */
  private async companySession(row: AccountRow, tenant: TenantRef, accountId: string, accountSessionId: string, context: OtpRequestContext, joinedConversationId: string | null): Promise<IssuedSession> {
    const platformName = this.platformOf(await this.platform.identitySessionPlatform(accountSessionId));
    const issued = await this.auth.issueForAccount(tenant, accountId, context, accountSessionId, { platform: platformName, source: 'account', action: 'customer.session', detail: { account: row.id } });
    return { ...issued, response: { ...issued.response, joinedConversationId } };
  }

  /** POST `account/companies/:tenantCode/token`: thẻ tài khoản → phiên của doanh nghiệp đã nối (không đăng nhập lại). */
  async companyToken(identity: IdentityPrincipal, tenantCode: unknown, context: OtpRequestContext): Promise<IssuedSession> {
    await this.requireReady();
    const row = await this.activeAccount(identity);
    const tenant = await this.otp.tenantOrThrow(tenantCode);
    const link = await this.accounts.company(row.id, tenant.id);
    if (!link) throw new NotFoundException('Bạn chưa là khách của doanh nghiệp này.');
    const status = (await (await this.databases.pool(tenant.id)).query<{ status: string }>(`SELECT status FROM connect_schema.customer_accounts WHERE id = $1 AND identity_id = $2`, [link.customer_account_id, row.id])).rows[0]?.status;
    if (!status) throw new NotFoundException('Bạn chưa là khách của doanh nghiệp này.');
    if (status !== 'active') throw accountError(HttpStatus.FORBIDDEN, CONNECT_ACCOUNT_ERRORS.companyBlocked, status === 'blocked' ? CONNECT_ACCOUNT_LOCKED_TEXT : 'Không thể vào doanh nghiệp này.');
    return this.companySession(row, tenant, link.customer_account_id, identity.sessionId, context, null);
  }

  /** POST `account/companies/:tenantCode/leave`: rời doanh nghiệp (doanh nghiệp giữ hội thoại theo chính sách), thu hồi mọi phiên ở đó. Mời lại thì vào lại được. */
  async leave(identity: IdentityPrincipal, tenantCode: unknown, context: OtpRequestContext): Promise<void> {
    await this.requireReady();
    const row = await this.activeAccount(identity);
    const tenant = await this.otp.tenantOrThrow(tenantCode);
    const link = await this.accounts.company(row.id, tenant.id);
    if (!link) throw new NotFoundException('Bạn chưa là khách của doanh nghiệp này.');
    await this.databases.transaction(tenant.id, async (db) => {
      await store.revokeAccountSessions(db, link.customer_account_id);
      await db.query(`UPDATE connect_schema.customer_accounts SET status = 'left', updated_at = now() WHERE id = $1 AND identity_id = $2 AND status = 'active'`, [link.customer_account_id, row.id]);
      await store.audit(db, { actorType: 'customer', actorId: link.customer_account_id, action: 'customer.left', targetType: 'customer', targetId: link.customer_account_id, ip: clientIp(context.ip) });
    });
    await this.accounts.leaveCompany(row.id, tenant.id);
    await this.platform.audit(row.id, 'account.leave', { tenantId: tenant.id }, clientIp(context.ip));
  }

  /** Tài khoản chung của một phiên doanh nghiệp (đã nối, còn hoạt động hai phía); null khi tài khoản khách đó chưa có tài khoản chung. */
  async identityOfCompany(principal: CustomerPrincipal): Promise<string | null> {
    await this.requireReady();
    const row = (await (await this.databases.pool(principal.tenantId)).query<{ identity_id: string | null }>(
      `SELECT identity_id FROM connect_schema.customer_accounts WHERE id = $1 AND status = 'active'`,
      [principal.accountId],
    )).rows[0];
    if (!row?.identity_id) return null;
    const link = await this.accounts.company(row.identity_id, principal.tenantId);
    const account = await this.accounts.byId(row.identity_id);
    return link?.customer_account_id === principal.accountId && account?.status === 'active' ? row.identity_id : null;
  }

  async activeAccount(identity: IdentityPrincipal): Promise<AccountRow> {
    const row = await this.accounts.byId(identity.identityId);
    if (!row || row.status !== 'active') throw new UnauthorizedException(SESSION_GONE);
    return row;
  }

  /** Thu hồi một phiên tài khoản và MỌI phiên doanh nghiệp sinh ra từ nó. */
  private async revokeTree(identityId: string, sessionIds: readonly string[]): Promise<void> {
    if (sessionIds.length === 0) return;
    for (const id of sessionIds) await this.platform.revokeIdentitySession(id);
    await this.personal?.revokeForAccountSessions(identityId, sessionIds).catch(() => undefined);
    for (const link of await this.accounts.companies(identityId)) {
      await this.databases
        .transaction(link.tenant_id, async (db) => {
          for (const id of sessionIds) await store.revokeSessionsOfIdentitySession(db, id);
        })
        .catch(() => undefined);
    }
  }

  async sessions(identity: IdentityPrincipal): Promise<ConnectAccountSessionView[]> {
    await this.requireReady();
    const rows = await this.accounts.sessions(identity.identityId);
    return rows.map((r) => ({
      id: r.id, platform: r.platform, deviceLabel: r.device_label || store.deviceLabel(r.user_agent, r.platform), createdAt: store.iso(r.created_at) as string, lastUsedAt: store.iso(r.last_used_at) as string,
      current: r.id === identity.sessionId, biometric: r.biometric_enabled_at !== null,
    }));
  }

  async revokeSession(identity: IdentityPrincipal, sessionId: string, context: OtpRequestContext): Promise<void> {
    await this.requireReady();
    if (!UUID.test(sessionId) || !(await this.accounts.ownsSession(identity.identityId, sessionId))) throw new NotFoundException('Không tìm thấy phiên đăng nhập.');
    await this.revokeTree(identity.identityId, [sessionId]);
    await this.platform.audit(identity.identityId, 'account.session-revoke', { sessionId }, clientIp(context.ip));
  }

  async loginMethods(identity: IdentityPrincipal): Promise<ConnectAccountLoginMethods> {
    const row = await this.activeAccount(identity);
    const sessions = await this.sessions(identity);
    return {
      password: Boolean(row.password_hash),
      otpAvailable: await this.otp.verificationAvailable(),
      qrPairing: true,
      biometricDevices: sessions.filter((s) => s.biometric).map((s) => ({ sessionId: s.id, deviceLabel: s.deviceLabel, enabledAt: s.lastUsedAt })),
    };
  }

  /** PUT `account/biometric`: máy của phiên hiện tại bật/tắt mở khoá bằng vân tay/Face ID (app giữ bí mật; máy chủ chỉ ghi nhận). */
  async setBiometric(identity: IdentityPrincipal, body: SetConnectAccountBiometricBody, context: OtpRequestContext): Promise<ConnectAccountLoginMethods> {
    await this.requireReady();
    if (typeof body?.enabled !== 'boolean') throw new BadRequestException('Thiếu trạng thái bật/tắt.');
    const label = cleanDisplayName(body?.deviceLabel, 120) || null;
    if (!(await this.accounts.setBiometric(identity.identityId, identity.sessionId, body.enabled, label))) throw new UnauthorizedException(SESSION_GONE);
    await this.platform.audit(identity.identityId, body.enabled ? 'account.biometric-on' : 'account.biometric-off', { sessionId: identity.sessionId }, clientIp(context.ip));
    return this.loginMethods(identity);
  }

  async logout(identity: IdentityPrincipal, context?: OtpRequestContext): Promise<void> {
    await this.auth.logoutIdentity(identity, context);
    await this.personal?.revokeForAccountSessions(identity.identityId, [identity.sessionId]).catch(() => undefined);
  }

  /* ======================================= Hồ sơ, cài đặt ======================================= */

  async profileOf(row: AccountRow): Promise<ConnectAccountProfile> {
    let avatarUrl: string | null = null;
    if (row.avatar_key && this.avatars) avatarUrl = await this.avatars.createDownloadUrl(row.avatar_key, 3600, { inline: true }).catch(() => null);
    return {
      id: row.id, displayName: row.display_name, avatarUrl, jobTitle: row.job_title ?? null, phone: row.phone_e164 ?? null, phoneVerified: row.phone_verified_at !== null,
      language: row.language === 'en' ? 'en' : 'vi', hasPassword: Boolean(row.password_hash), createdAt: store.iso(row.created_at) as string,
    };
  }

  private async termsOf(row: AccountRow): Promise<ConnectAccountTerms> {
    const terms = await this.accounts.terms();
    return { version: terms.version, title: terms.title, body: terms.body, acceptedVersion: row.terms_version ?? null, acceptedAt: store.iso(row.terms_accepted_at) };
  }

  async me(identity: IdentityPrincipal): Promise<ConnectAccountMeResponse> {
    await this.requireReady();
    const row = await this.activeAccount(identity);
    const companies = await this.companyViews(row);
    return {
      account: await this.profileOf(row), companies, privacy: privacyOf(row.privacy), terms: await this.termsOf(row),
      // Phiên TÀI KHOẢN không phải "phiên doanh nghiệp vừa cấp" nên luôn cần mật khẩu hiện tại (xem `account/password` gọi bằng phiên doanh nghiệp).
      canResetPasswordWithoutCurrent: canResetAccountPasswordWithoutCurrent({ freshCompanySession: false, linkedCompanies: companies.length, personalEnabled: row.personal_enabled_at !== null }),
      personalEnabled: row.personal_enabled_at !== null,
    };
  }

  async updateMe(identity: IdentityPrincipal, body: UpdateConnectAccountBody): Promise<ConnectAccountProfile> {
    await this.requireReady();
    await this.otp.throttle(`acct:me:${identity.identityId}`, 30, WINDOW_SECONDS);
    const patch: { displayName?: string; jobTitle?: string | null; language?: 'vi' | 'en' } = {};
    if (body?.displayName !== undefined) {
      const name = cleanDisplayName(body.displayName);
      if (!name) throw new BadRequestException('Tên không được để trống.');
      patch.displayName = name;
    }
    if (body?.jobTitle !== undefined) patch.jobTitle = body.jobTitle === null ? null : cleanDisplayName(body.jobTitle) || null;
    if (body?.language !== undefined) {
      if (body.language !== 'vi' && body.language !== 'en') throw new BadRequestException('Ngôn ngữ không hợp lệ.');
      patch.language = body.language;
    }
    await this.activeAccount(identity);
    await this.accounts.updateProfile(identity.identityId, patch);
    return this.profileOf((await this.accounts.byId(identity.identityId)) as AccountRow);
  }

  /** POST `account/me/avatar`: JPG/PNG/WebP ≤ 5 MB (nhận diện theo nội dung tệp). Không có thư viện ảnh ở máy chủ: giao diện cắt vuông trước khi gửi. */
  async setAvatar(identity: IdentityPrincipal, bytes: Uint8Array | undefined, context: OtpRequestContext): Promise<ConnectAccountProfile> {
    await this.requireReady();
    await this.otp.throttle(`acct:avatar:${identity.identityId}`, 20, 3600);
    if (!this.avatars) throw new ServiceUnavailableException('Kho ảnh chưa sẵn sàng.');
    if (!bytes || bytes.length === 0) throw new BadRequestException('Chọn một ảnh JPG, PNG hoặc WebP.');
    if (bytes.length > CONNECT_ACCOUNT_AVATAR_MAX_BYTES) throw new BadRequestException('Ảnh tối đa 5 MB.');
    const kind = sniffAvatar(bytes);
    if (!kind) throw new BadRequestException('Chỉ nhận ảnh JPG, PNG hoặc WebP.');
    await this.activeAccount(identity);
    const key = `platform/connect/accounts/${identity.identityId}/avatar-${randomUUID()}.${kind.ext}`;
    await this.avatars.putObject({ key, contentType: kind.type, body: bytes });
    const { previous } = await this.accounts.setAvatar(identity.identityId, key);
    if (previous) await this.avatars.deleteObjects([previous]).catch(() => undefined);
    await this.platform.audit(identity.identityId, 'account.avatar', {}, clientIp(context.ip));
    return this.profileOf((await this.accounts.byId(identity.identityId)) as AccountRow);
  }

  async removeAvatar(identity: IdentityPrincipal, context: OtpRequestContext): Promise<ConnectAccountProfile> {
    await this.requireReady();
    await this.activeAccount(identity);
    const { previous } = await this.accounts.setAvatar(identity.identityId, null);
    if (previous && this.avatars) await this.avatars.deleteObjects([previous]).catch(() => undefined);
    await this.platform.audit(identity.identityId, 'account.avatar-remove', {}, clientIp(context.ip));
    return this.profileOf((await this.accounts.byId(identity.identityId)) as AccountRow);
  }

  /** So mật khẩu hiện tại của tài khoản đang đăng nhập (đổi số, xoá tài khoản, đổi mật khẩu); sai nhiều lần thì khoá như đăng nhập. */
  private async confirmPassword(row: AccountRow, given: unknown, context: OtpRequestContext): Promise<void> {
    await this.otp.throttle(`acct:confirm:${row.id}`, CONNECT_ACCOUNT_LOGIN_LIMITS.perPhone, WINDOW_SECONDS);
    const value = typeof given === 'string' ? given : '';
    if (!value) throw accountError(HttpStatus.BAD_REQUEST, CONNECT_ACCOUNT_ERRORS.currentPasswordRequired, 'Nhập mật khẩu hiện tại.');
    const locked = Boolean(row.locked_until && new Date(row.locked_until).getTime() > Date.now());
    if (!row.password_hash || locked || value.length > CONNECT_PASSWORD_MAX_LENGTH || !(await this.hasher.verify(row.password_hash, value))) {
      if (row.password_hash && !locked) await this.accounts.recordFailure(row.id, CONNECT_ACCOUNT_LOGIN_LIMITS.lockAttempts, CONNECT_ACCOUNT_LOGIN_LIMITS.lockMinutes);
      await this.platform.audit(row.id, 'account.confirm-failed', {}, clientIp(context.ip)).catch(() => undefined);
      throw new BadRequestException('Mật khẩu hiện tại không đúng.');
    }
  }

  /** PUT `account/me/phone`: đổi số đăng nhập (cần mật khẩu; số mới CHƯA xác minh). Số đã thuộc tài khoản khác: 409 `phone_taken`. Thu hồi các phiên khác. */
  async changePhone(identity: IdentityPrincipal, body: ChangeConnectAccountPhoneBody, context: OtpRequestContext): Promise<ConnectAccountProfile> {
    await this.requireReady();
    const row = await this.activeAccount(identity);
    const phone = this.validPhone(body?.phone);
    await this.confirmPassword(row, body?.password, context);
    if (phone !== row.phone_e164) {
      try {
        await this.accounts.changePhone(row.id, phone, this.otp.hashPhone(phone));
      } catch (error) {
        if (isUniqueViolation(error)) throw accountError(HttpStatus.CONFLICT, CONNECT_ACCOUNT_ERRORS.phoneTaken, 'Số điện thoại này đã có tài khoản khác.');
        throw error;
      }
      for (const link of await this.accounts.companies(row.id)) {
        await this.databases
          .transaction(link.tenant_id, async (db) => {
            await db.query(`DELETE FROM connect_schema.customer_identities WHERE account_id = $1 AND provider = 'phone' AND subject = $2`, [link.customer_account_id, row.phone_e164]);
            await this.setTenantPhone(db, link.tenant_id, link.customer_account_id, phone, false);
            await store.audit(db, { actorType: 'customer', actorId: link.customer_account_id, action: 'customer.phone-change', targetType: 'customer', targetId: link.customer_account_id });
          })
          .catch(() => undefined);
      }
      await this.revokeTree(row.id, await this.accounts.revokeOtherSessions(row.id, identity.sessionId));
      await this.platform.audit(row.id, 'account.phone-change', {}, clientIp(context.ip));
    }
    return this.profileOf((await this.accounts.byId(row.id)) as AccountRow);
  }

  /** Phiên doanh nghiệp là con của một phiên tài khoản/danh tính (đăng nhập bằng tài khoản, OTP), không phải phiên vào bằng link. */
  private async companySessionFromAccount(company: CustomerPrincipal | null): Promise<boolean> {
    if (!company) return false;
    const row = (await (await this.databases.pool(company.tenantId)).query<{ parent: string | null }>(
      `SELECT identity_session_id AS parent FROM connect_schema.customer_sessions WHERE id = $1 AND account_id = $2 AND revoked_at IS NULL`,
      [company.sessionId, company.accountId],
    )).rows[0];
    return Boolean(row?.parent);
  }

  /** Phiên doanh nghiệp này có phải "phiên vừa cấp bằng link doanh nghiệp" (≤ 30 phút, nguồn link/link vào lại) không. */
  private async freshCompanySession(company: CustomerPrincipal | null): Promise<boolean> {
    if (!company) return false;
    const origin = await store.sessionOrigin(await this.databases.pool(company.tenantId), company.sessionId, company.accountId, CONNECT_PASSWORD_FRESH_SESSION_MINUTES);
    return Boolean(origin?.recent && origin.source && CONNECT_ACCOUNT_RESET_SESSION_SOURCES.includes(origin.source));
  }

  async passwordStatus(actor: AccountActor): Promise<ConnectAccountPasswordStatus> {
    await this.requireReady();
    const row = await this.accounts.byId(actor.identityId);
    if (!row || row.status !== 'active') throw new UnauthorizedException(SESSION_GONE);
    return {
      hasPassword: Boolean(row.password_hash), phone: row.phone_e164 ?? null, viaCompanySession: actor.company !== null,
      canResetWithoutCurrent: canResetAccountPasswordWithoutCurrent({ freshCompanySession: await this.freshCompanySession(actor.company), linkedCompanies: await this.accounts.companyCount(row.id), personalEnabled: row.personal_enabled_at !== null }),
    };
  }

  /**
   * PUT `account/password`. Không cần mật khẩu hiện tại khi: đúng luật `canResetAccountPasswordWithoutCurrent` (khách quên mật khẩu, nhân viên doanh nghiệp duy nhất của
   * tài khoản cấp link vào lại), hoặc phiên TÀI KHOẢN của danh tính OTP chưa từng có mật khẩu. Còn lại phải đúng mật khẩu hiện tại. Đổi xong: mọi phiên tài khoản KHÁC
   * (và phiên doanh nghiệp con của chúng) bị đăng xuất.
   */
  async setPassword(actor: AccountActor, body: SetConnectAccountPasswordBody, context: OtpRequestContext): Promise<ConnectAccountPasswordStatus> {
    await this.requireReady();
    await this.otp.throttle(`acct:pw:${actor.identityId}`, 10, WINDOW_SECONDS);
    const newPassword = this.validNewPassword(body?.newPassword);
    const before = await this.passwordStatus(actor);
    const row = (await this.accounts.byId(actor.identityId)) as AccountRow;
    // Mật khẩu ĐẦU TIÊN (tài khoản OTP cũ chưa có mật khẩu: máy chủ chặn chat tới khi đặt) không cần mật khẩu cũ khi yêu cầu đến từ chính tài khoản: phiên tài khoản,
    // hoặc phiên doanh nghiệp sinh từ phiên tài khoản/danh tính (KHÔNG phải phiên vào bằng link doanh nghiệp cấp — đường đó theo luật đặt lại ở trên).
    const firstOnAccountSession = !row.password_hash && (actor.accountSessionId !== null || (await this.companySessionFromAccount(actor.company)));
    if (!before.canResetWithoutCurrent && !firstOnAccountSession) await this.confirmPassword(row, body?.currentPassword, context);
    await this.accounts.setPassword(row.id, await this.hasher.hash(newPassword));
    this.auth.notePassword(row.id);
    // Mật khẩu đầu tiên của chính tài khoản: không đăng xuất máy nào (chưa có mật khẩu cũ để "đổi"; phiên đang dùng là con của phiên tài khoản sẽ bị thu hồi theo).
    const revoked = firstOnAccountSession && !before.canResetWithoutCurrent ? [] : await this.accounts.revokeOtherSessions(row.id, actor.accountSessionId);
    await this.revokeTree(row.id, revoked);
    const withoutCurrent = before.canResetWithoutCurrent || firstOnAccountSession;
    await this.platform.audit(row.id, row.password_hash ? 'account.password-change' : 'account.password-set', { withoutCurrent, viaCompanySession: actor.company !== null, revokedSessions: revoked.length }, clientIp(context.ip));
    if (actor.company) {
      const company = actor.company;
      await this.databases
        .transaction(company.tenantId, (db) => store.audit(db, { actorType: 'customer', actorId: company.accountId, action: 'customer.account-password', targetType: 'customer', targetId: company.accountId, detail: { withoutCurrent }, ip: clientIp(context.ip) }))
        .catch(() => undefined);
    }
    return this.passwordStatus(actor);
  }

  async privacy(identity: IdentityPrincipal): Promise<ConnectAccountPrivacy> {
    await this.requireReady();
    return privacyOf((await this.activeAccount(identity)).privacy);
  }

  /** PUT `account/privacy` (gửi một phần được): lưu ở tài khoản và chép xuống `customer_accounts.privacy` của MỌI doanh nghiệp đã nối (chat của doanh nghiệp áp theo bản sao). */
  async setPrivacy(identity: IdentityPrincipal, patch: unknown, context: OtpRequestContext): Promise<ConnectAccountPrivacy> {
    await this.requireReady();
    await this.otp.throttle(`acct:privacy:${identity.identityId}`, 30, WINDOW_SECONDS);
    const row = await this.activeAccount(identity);
    const merged = mergeAccountPrivacy(privacyOf(row.privacy), patch);
    if ('error' in merged) throw new BadRequestException(merged.error);
    await this.accounts.setPrivacy(row.id, merged.value);
    for (const link of await this.accounts.companies(row.id)) {
      await this.databases
        .transaction(link.tenant_id, async (db) => {
          if (!(await store.hasColumn(db, 'customer_accounts', 'privacy'))) return;
          await db.query(`UPDATE connect_schema.customer_accounts SET privacy = $2::jsonb, updated_at = now() WHERE id = $1 AND identity_id = $3`, [link.customer_account_id, JSON.stringify(merged.value), row.id]);
        })
        .catch(() => undefined);
    }
    await this.platform.audit(row.id, 'account.privacy', {}, clientIp(context.ip));
    return merged.value;
  }

  async terms(identity: IdentityPrincipal): Promise<ConnectAccountTerms> {
    await this.requireReady();
    return this.termsOf(await this.activeAccount(identity));
  }

  /** Thoả thuận hiện hành cho người CHƯA đăng nhập (trang mời, ô đồng ý khi đăng ký). */
  async publicTerms(): Promise<ConnectAccountTerms> {
    const terms = await this.accounts.terms();
    return { version: terms.version, title: terms.title, body: terms.body, acceptedVersion: null, acceptedAt: null };
  }

  async acceptTerms(identity: IdentityPrincipal, version: unknown, context: OtpRequestContext): Promise<ConnectAccountTerms> {
    await this.requireReady();
    const row = await this.activeAccount(identity);
    const current = await this.assertTerms(version);
    await this.accounts.acceptTerms(row.id, current);
    await this.platform.audit(row.id, 'account.terms-accept', { version: current }, clientIp(context.ip));
    return this.termsOf((await this.accounts.byId(row.id)) as AccountRow);
  }

  /** POST `account/delete`: rời mọi doanh nghiệp (doanh nghiệp giữ hội thoại theo chính sách), xoá dữ liệu tài khoản, giải phóng số, thu hồi mọi phiên. */
  async deleteAccount(identity: IdentityPrincipal, body: DeleteConnectAccountBody, context: OtpRequestContext): Promise<void> {
    await this.requireReady();
    const row = await this.activeAccount(identity);
    if (!isAccountDeleteConfirm(body?.confirm)) throw new BadRequestException('Gõ đúng chữ "XOÁ" để xác nhận.');
    if (!row.password_hash) throw new BadRequestException('Tài khoản chưa có mật khẩu: đặt mật khẩu trước khi xoá tài khoản.');
    await this.confirmPassword(row, body?.password, context);
    const links = await this.accounts.companies(row.id);
    for (const link of links) {
      await this.databases
        .transaction(link.tenant_id, async (db) => {
          await store.revokeAccountSessions(db, link.customer_account_id);
          await db.query(`UPDATE connect_schema.customer_accounts SET status = 'left', updated_at = now() WHERE id = $1 AND identity_id = $2 AND status = 'active'`, [link.customer_account_id, row.id]);
          await store.audit(db, { actorType: 'customer', actorId: link.customer_account_id, action: 'customer.left', targetType: 'customer', targetId: link.customer_account_id, detail: { accountDeleted: true } });
        })
        .catch(() => undefined);
    }
    // Dữ liệu vùng Cá nhân (bài nhật ký, bạn bè, thành viên nhóm, tệp chuyển tạm): xoá ngay; lỗi thì lượt quét định kỳ của vùng cá nhân làm lại theo `deleted_at`.
    await this.personal?.purgeAccount(row.id).catch(() => undefined);
    const { avatarKey } = await this.accounts.markDeleted(row.id);
    await this.platform.revokeAllIdentitySessions(row.id);
    if (avatarKey && this.avatars) await this.avatars.deleteObjects([avatarKey]).catch(() => undefined);
    await this.platform.audit(row.id, 'account.delete', { companies: links.length }, clientIp(context.ip));
  }

  /* ===================================== Vùng "Công việc" ===================================== */

  async companies(identity: IdentityPrincipal): Promise<ConnectAccountCompany[]> {
    await this.requireReady();
    return this.companyViews(await this.activeAccount(identity));
  }

  /**
   * Danh sách doanh nghiệp đã nối (≤ 50), mỗi doanh nghiệp đọc ở DB của CHÍNH nó (tối đa 6 doanh nghiệp song song): trạng thái, quyền cổng, số chưa đọc, tin cuối,
   * tên công ty của khách theo CRM, vết người mời. Doanh nghiệp tắt Connect hoặc lỗi thì bỏ qua (không làm hỏng cả danh sách). Mới nhắn trước.
   */
  async companyViews(row: AccountRow): Promise<ConnectAccountCompany[]> {
    const links = await this.accounts.companies(row.id);
    const out: Array<ConnectAccountCompany | null> = new Array(links.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < links.length) {
        const index = next++;
        out[index] = await this.companyView(row, links[index]).catch(() => null);
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, links.length) }, worker));
    return out
      .filter((c): c is ConnectAccountCompany => c !== null)
      .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? '') || a.tenantName.localeCompare(b.tenantName, 'vi'));
  }

  private async companyView(row: AccountRow, link: CompanyLinkRow): Promise<ConnectAccountCompany | null> {
    await this.auth.assertFeatureOn(link.tenant_id);
    const db = await this.databases.pool(link.tenant_id);
    const found = (await db.query<{ account: Record<string, unknown>; last: { preview: string | null; at: string | null } | null }>(
      `SELECT to_jsonb(a) AS account,
              (SELECT json_build_object('preview', c.last_message_preview, 'at', c.last_message_at)
                 FROM connect_schema.participants p JOIN connect_schema.conversations c ON c.id = p.conversation_id
                WHERE p.participant_type = 'customer' AND p.participant_id = a.id AND p.left_at IS NULL AND c.last_message_at IS NOT NULL
                ORDER BY c.last_message_at DESC LIMIT 1) AS last
         FROM connect_schema.customer_accounts a WHERE a.id = $1 AND a.identity_id = $2`,
      [link.customer_account_id, row.id],
    )).rows[0];
    if (!found) return null;
    const account = found.account;
    const status = account['status'] === 'active' ? 'active' : account['status'] === 'blocked' ? 'blocked' : 'left';
    if (status === 'left') return null;
    const crmId = typeof account['crm_customer_id'] === 'string' ? account['crm_customer_id'] : null;
    // Màu nhấn của công ty cho ô logo (giao diện nhớ đệm 60 giây/doanh nghiệp ở ConnectAuthService; lỗi → null, client dùng mặc định ERP).
    const accent = themeAccent(await this.auth.tenantTheme(link.tenant_id).catch(() => EMPTY_PORTAL_THEME));
    return {
      tenantCode: link.slug, tenantName: link.name, logoUrl: null,
      unread: status === 'active' ? await store.customerUnread(db, link.customer_account_id) : 0,
      lastMessagePreview: status === 'active' ? (await store.messageCipher(db)).openNullable(store.CONNECT_FIELDS.preview, found.last?.preview ?? null) : null,
      lastMessageAt: status === 'active' && found.last?.at ? (store.iso(found.last.at) as string) : null,
      status,
      portalPermissions: normalizePortalPermissions(account['portal_permissions']),
      myCompanyName: crmId ? await crmCustomerName(db, crmId) : null,
      inviteTrace: link.invited_by_kind || link.invited_via
        ? { invitedByKind: (link.invited_by_kind as ConnectInviteTrace['invitedByKind']) ?? null, invitedById: link.invited_by_id, invitedByName: link.invited_by_name, via: (link.invited_via as ConnectInviteTrace['via']) ?? null, invitedAt: store.iso(link.invited_at) }
        : null,
      accent,
    };
  }

  /* ===================================== Mã mời gõ tay ===================================== */

  /** POST `invite-code/resolve` (công khai): mã ngắn → nơi mở lời mời. Mọi trường hợp không dùng được (sai, hết hạn, thu hồi, doanh nghiệp tắt) trả cùng 404. */
  async resolveInviteCode(code: unknown, context: OtpRequestContext): Promise<ResolveInviteShortCodeResponse> {
    await this.otp.throttle(`invite-code:ip:${this.otp.hashIp(context.ip)}`, SHORT_CODE_LOOKUP_LIMITS.perIp, SHORT_CODE_LOOKUP_LIMITS.ipWindowSeconds);
    const gone = () => new NotFoundException('Mã mời không đúng hoặc đã hết hạn.');
    const normalized = asInviteShortCode(code);
    if (!normalized || !this.shortCodes) throw gone();
    const row = await this.shortCodes.lookup(normalized);
    const tenant = row ? await this.platform.tenantById(row.tenant_id) : null;
    if (!row || !tenant) throw gone();
    await this.otp.throttle(`invite-code:tenant:${tenant.id}`, SHORT_CODE_LOOKUP_LIMITS.perTenant, SHORT_CODE_LOOKUP_LIMITS.tenantWindowSeconds);
    try {
      await this.auth.assertFeatureOn(tenant.id);
    } catch {
      throw gone();
    }
    const invitation = await store.usableInvitation(await this.databases.pool(tenant.id), sha256(normalized));
    if (!invitation || invitation.id !== row.invitation_id) throw gone();
    return resolvedShortCode(tenant.slug, row, normalized);
  }

  /* ===================================== Super admin ===================================== */

  async adminTerms(): Promise<ConnectAccountTermsAdmin> {
    const terms = await this.accounts.terms();
    return { version: terms.version, title: terms.title, body: terms.body, updatedAt: store.iso(terms.updatedAt), isDefault: terms.isDefault };
  }

  /** Super admin sửa thoả thuận: nội dung đổi thì phiên bản tự tăng (khách đăng ký/nhận tài khoản sau đó phải đồng ý bản mới). */
  async saveAdminTerms(body: SaveConnectAccountTermsBody, adminId: string): Promise<ConnectAccountTermsAdmin> {
    const title = cleanDisplayName(body?.title, CONNECT_TERMS_TITLE_MAX);
    const text = typeof body?.body === 'string' ? body.body.replace(/\r\n/g, '\n').trim() : '';
    if (!title) throw new BadRequestException('Nhập tiêu đề thoả thuận.');
    if (!text) throw new BadRequestException('Nhập nội dung thoả thuận.');
    if (text.length > CONNECT_TERMS_BODY_MAX) throw new BadRequestException(`Nội dung tối đa ${CONNECT_TERMS_BODY_MAX} ký tự.`);
    if (!(await this.accounts.isReady())) throw new ServiceUnavailableException(NOT_READY);
    const current = await this.accounts.terms();
    if (current.title === title && current.body === text && !current.isDefault) return this.adminTerms();
    await this.accounts.saveTerms({ version: nextTermsVersion(current.version), title, body: text, adminId });
    return this.adminTerms();
  }
}

async function crmCustomerName(db: store.Db, crmCustomerId: string): Promise<string | null> {
  try {
    return (await db.query<{ name: string | null }>(`SELECT name FROM crm_schema.customers WHERE id = $1::uuid`, [crmCustomerId])).rows[0]?.name ?? null;
  } catch {
    return null;
  }
}
