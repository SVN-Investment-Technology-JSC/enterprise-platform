import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  appLinksFromEnv,
  CONNECT_FEATURE_KEY,
  CONNECT_LIMIT_CUSTOMERS,
  CONNECT_PERSONAL_ERRORS,
  CONNECT_ACCOUNT_ERRORS,
  CONNECT_ACCOUNT_LOCKED_TEXT,
  CONNECT_PERMISSIONS,
  CUSTOMER_ACCESS_COOKIE,
  CUSTOMER_CSRF_COOKIE,
  CUSTOMER_CSRF_HEADER,
  IDENTITY_ACCESS_COOKIE,
  cleanDisplayName,
  maskPhone,
  normalizeInviteVia,
  normalizePhone,
  unlinkedSessionRouteAllowed,
  type StartGuestBody,
  type ConnectLoginOptionsInfo,
  type ConnectPortalInfo,
  type ConnectPortalTheme,
  type CustomerProfile,
  type CustomerSessionResponse,
  type IdentityProfile,
  type IdentitySessionResponse,
  type IdentityTenantInfo,
  type JoinTenantBody,
  type PendingInvitation,
  type VerifyOtpBody,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import type { ConnectDatabases, ConnectLimits, CustomerPrincipal } from './connect-deps.js';
import { writeChanged, writeCustomerRegistered } from './connect-events.js';
import { sendWelcome } from './connect-welcome.js';
import { applyColleagueInvitation, inviterOfInvitation, recordJoinRequestTrace, recordMemberTrace, recordRedemptionVia } from './connect-invite-trace.js';
import type { ConnectOtpService, OtpRequestContext, RequestOtpResult } from './connect-otp.service.js';
import { clientIp, genericOtpFailure, maskIp } from './connect-otp.service.js';
import type { ConnectPlatformStore, IdentityRow, TenantRef } from './connect-platform-store.js';
import * as store from './connect-store.js';
import { randomToken, sha256 } from './connect-store.js';
import { asInviteShortCode, currentInviteShortCodeIssuer, limitShortCodeUse } from './connect-invite-codes.js';
import { CustomerTokens, IdentityTokens, customerTokenFrom, identityTokenFrom } from './customer-tokens.js';
import { connectRoutePath, isPersonalTenant, personalRouteAllowed } from './connect-personal-space.js';
import { EMPTY_PORTAL_THEME, PortalThemeCache } from './connect-theme.js';
import { isPartnerUrl, partnerPrincipalOf } from './connect-partner-request.js';

const TENANT_REFRESH_PREFIX = 'rt1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FEATURE_TTL_MS = 30_000;
const PASSWORD_CACHE_MS = 5 * 60_000;
export const PAIRING_TTL_SECONDS = 120;
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const IDENTITY_REFRESH_PREFIX = 'idr1';
export const SESSION_DAYS = 30;

/** Số điện thoại đã che để hiển thị. */
export function maskContact(identity: { phone_e164: string }): string {
  return maskPhone(identity.phone_e164);
}

/** Thẻ theo TENANT vừa cấp: dùng cho mọi API dữ liệu chat của doanh nghiệp đó. */
export interface IssuedSession {
  /** Số ngày nhớ phiên (cookie refresh sống bằng đó): khách vãng lai dài hơn (cấu hình ở Super admin). */
  readonly sessionDays: number;
  readonly response: CustomerSessionResponse;
  readonly refreshToken: string;
  readonly accessToken: string;
}

/** Thẻ DANH TÍNH vừa cấp (+ thẻ theo tenant nếu vừa vào một doanh nghiệp). */
export interface IssuedIdentity {
  readonly response: IdentitySessionResponse;
  readonly refreshToken: string;
  readonly accessToken: string;
  readonly tenantSession: IssuedSession | null;
}

export interface IdentityPrincipal {
  readonly kind: 'customer-identity';
  readonly identityId: string;
  readonly sessionId: string;
  readonly displayName: string;
}

/**
 * Đăng nhập, phiên và nhận diện KHÁCH. Hai loại thẻ, hai khoá nhãn, hai cookie:
 *  - thẻ DANH TÍNH (`cid1`, cookie `ep_connect_id`): một số điện thoại, đăng nhập OTP một lần; chỉ liệt kê doanh nghiệp của mình và đổi lấy thẻ theo tenant;
 *  - thẻ THEO TENANT (`cx1`, cookie `ep_connect`): gắn tenantId + tài khoản khách của doanh nghiệp đó; là thẻ DUY NHẤT dùng được với API dữ liệu chat.
 * Cả hai khác hẳn JWT RS256 của nhân viên nên không guard nhân viên nào chấp nhận (có test duyệt). Tenant lấy từ thẻ đã ký, không từ tham số của client.
 * Tenant A không bao giờ biết khách có tài khoản ở tenant B: chỉ mục xuyên tenant nằm ở DB nền tảng và chỉ đọc được bằng thẻ danh tính của chính người đó.
 */
export class ConnectAuthService {
  private readonly featureCache = new Map<string, { readonly enabled: boolean; readonly at: number }>();
  /** Tenant đã có cột `customer_sessions.source` (migration core 0070) chưa: có thì nhớ mãi, chưa thì hỏi lại sau mỗi phút. */
  private readonly sourceColumn = new Map<string, { readonly ready: boolean; readonly at: number }>();
  /** Số ngày phiên khách vãng lai đang áp dụng (đọc từ cấu hình Super admin mỗi lần cấp). */

  constructor(
    private readonly databases: ConnectDatabases,
    private readonly platform: ConnectPlatformStore,
    private readonly limits: ConnectLimits,
    private readonly otp: ConnectOtpService,
    private readonly tokens: CustomerTokens,
    private readonly identityTokens: IdentityTokens,
    private readonly siteKey: string | null,
    /**
     * CHỈ cho bộ kiểm thử tích hợp cũ (dựng khách bằng `startGuest`): bật lại lối vào nhanh không mật khẩu và cho phiên chưa gắn tài khoản gọi mọi route.
     * Mô-đun thật KHÔNG truyền (mặc định tắt): khách vào bằng link phải có tài khoản số + mật khẩu.
     */
    private readonly options: { readonly legacyGuestEntry?: boolean } = {},
  ) {}

  /** Lỗi 403 `password_required`: tài khoản đã gắn nhưng chưa có mật khẩu — giao diện chuyển sang bước đặt mật khẩu. */
  static passwordRequired(): HttpException {
    return new HttpException({ statusCode: 403, code: CONNECT_ACCOUNT_ERRORS.passwordRequired, message: 'Vui lòng đặt mật khẩu cho tài khoản ERP Connect để tiếp tục trò chuyện.' }, 403);
  }

  /** Giao diện công ty cho phía khách (trang mời, cổng, danh sách doanh nghiệp), nhớ 60 giây theo doanh nghiệp. */
  private readonly themes = new PortalThemeCache();

  /** Giao diện của doanh nghiệp (cấu hình "Giao diện" trong ERP) cho phía khách; lỗi → giao diện rỗng (mặc định ERP). */
  tenantTheme(tenantId: string): Promise<ConnectPortalTheme> {
    return this.themes.get(tenantId, () => this.databases.pool(tenantId));
  }

  /** Tài khoản đã có mật khẩu (nhớ theo tiến trình; chỉ nhớ kết quả "có" vì mật khẩu không bị gỡ khi tài khoản còn hoạt động). */
  private readonly passwordKnown = new Map<string, number>();

  /** Ghi nhận tài khoản vừa có mật khẩu (đặt mật khẩu / tạo tài khoản) để không phải hỏi lại DB. */
  notePassword(identityId: string): void {
    this.passwordKnown.set(identityId, Date.now() + PASSWORD_CACHE_MS);
  }

  /**
   * Tài khoản của phiên đã có mật khẩu chưa (bắt buộc trước khi chat). DB nền tảng chưa có cột mật khẩu (chưa chạy migration tài khoản) thì coi như có: không khoá cả cổng
   * khách vì thiếu migration.
   */
  async identityHasPassword(identityId: string): Promise<boolean> {
    const known = this.passwordKnown.get(identityId);
    if (known && known > Date.now()) return true;
    try {
      const has = (await this.platform.identityHasPassword(identityId)) === true;
      if (has) this.notePassword(identityId);
      return has;
    } catch (error) {
      if ((error as { code?: string }).code === '42703') return true;
      throw error;
    }
  }

  /** Lỗi 403 `account_required`: phiên chưa gắn tài khoản (hoặc lối vào nhanh đã bỏ) — giao diện chuyển sang bước đặt mật khẩu. */
  /** 403 `company_blocked` "Tài khoản đã bị khoá": doanh nghiệp đã khoá tài khoản khách này (kiểm duyệt). */
  static accountLocked(): HttpException {
    return new HttpException({ statusCode: 403, code: CONNECT_ACCOUNT_ERRORS.companyBlocked, message: CONNECT_ACCOUNT_LOCKED_TEXT }, 403);
  }

  static accountRequired(message = 'Vui lòng xác nhận số điện thoại và đặt mật khẩu để tiếp tục trò chuyện.'): HttpException {
    return new HttpException({ statusCode: 403, code: CONNECT_ACCOUNT_ERRORS.accountRequired, message }, 403);
  }

  get captchaSiteKey(): string | null {
    return this.siteKey;
  }

  /** Lối vào của phiên sắp tạo, chỉ khi DB tenant đã có cột `source` (chưa có thì không ghi, phiên coi như không "mới"). */
  private async sessionSource(tenantId: string, db: store.Db, source: store.SessionSource): Promise<store.SessionSource | undefined> {
    const known = this.sourceColumn.get(tenantId);
    let ready = known?.ready ?? false;
    if (!known || (!known.ready && Date.now() - known.at > 60_000)) {
      ready = await store.hasColumn(db, 'customer_sessions', 'source');
      this.sourceColumn.set(tenantId, { ready, at: Date.now() });
    }
    return ready ? source : undefined;
  }

  /** Tuỳ chọn đăng nhập CHUNG (không cần mã doanh nghiệp): app hỏi trước khi khách quét link để biết có hiện "Đăng nhập bằng số điện thoại" không. */
  async loginOptions(): Promise<ConnectLoginOptionsInfo> {
    return { channels: { zalo: await this.otp.verificationAvailable() }, captchaSiteKey: this.captchaSiteKey };
  }

  async portal(tenantCode: unknown, invitationCode?: unknown, context?: OtpRequestContext): Promise<ConnectPortalInfo> {
    const tenant = await this.otp.tenantOrThrow(tenantCode);
    let invitation: ConnectPortalInfo['invitation'] = null;
    if (typeof invitationCode === 'string' && invitationCode.trim()) {
      // Mã gõ tay (ABC-7K2Q) dùng được như mã dài nhưng không gian nhỏ: giới hạn tra riêng theo IP và theo doanh nghiệp.
      if (context) await limitShortCodeUse(this.otp, invitationCode, context.ip, tenant.id);
      const short = asInviteShortCode(invitationCode);
      const codeHash = sha256(short ?? invitationCode.trim());
      const db = await this.databases.pool(tenant.id);
      const row = await store.usableInvitation(db, codeHash);
      if (row) {
        // "<Nhân viên> mời bạn trò chuyện": tên người phụ trách của lời mời cá nhân/nhóm (link chung, QR công ty: không có).
        // Lời mời do KHÁCH tạo (mời đồng nghiệp, link nhóm của khách): tên chính khách đó (phần W3).
        const byCustomer = row.created_by_type === 'customer' && row.created_by;
        const owner = store.invitationOwner(row);
        const inviterName = byCustomer
          ? ((await db.query<{ display_name: string }>(`SELECT display_name FROM connect_schema.customer_accounts WHERE id = $1`, [row.created_by])).rows[0]?.display_name ?? null)
          : owner ? ((await store.staffNames(db, [owner])).get(owner) ?? null) : null;
        const group = row.kind === 'group' && row.group_conversation_id ? await store.conversationById(db, row.group_conversation_id) : null;
        const requireApproval = row.requires_approval || (group?.group_settings as { joinApproval?: boolean } | undefined)?.joinApproval === true;
        // Mẫu màn 1: hạn/lượt thật của lời mời, mã gõ tay (dựng lại từ mã dài, không lưu rõ), khách hàng CRM gắn sẵn ("KH0123 – Cty Minh Phát").
        const extras = await store.invitationExtras(db, row.id);
        const shortCode = short ?? currentInviteShortCodeIssuer()?.recover(codeHash, extras.shortCodeHash) ?? null;
        // Lời mời cá nhân gắn sẵn số (nhân viên nhập khi tạo link): chỉ trả dạng che; bước xác nhận số dùng số này, không cho đổi.
        const fixedPhone = await store.invitationPhone(db, row);
        invitation = {
          kind: store.companyInvitationKind(row.kind), label: row.label, inviteeName: row.invitee_name, inviterName, ...(row.account_id ? { prepared: true } : {}),
          expiresAt: store.iso(row.expires_at) as string, maxUses: row.max_uses, shortCode, crmCustomerLabel: await store.crmCustomerLabel(db, extras.crmCustomerId),
          ...(byCustomer ? { inviterKind: 'customer' as const } : {}), ...(requireApproval ? { requireApproval: true } : {}),
          ...(fixedPhone ? { phoneMasked: maskPhone(fixedPhone) } : {}),
        };
      }
    }
    const theme = await this.tenantTheme(tenant.id).catch(() => EMPTY_PORTAL_THEME);
    return { app: appLinksFromEnv(), tenantCode: tenant.slug, tenantName: tenant.name, logoUrl: null, theme, channels: { zalo: await this.otp.verificationAvailable() }, invitation };
  }

  /* ----------------------------- Đăng nhập (danh tính) ----------------------------- */

  async verify(body: VerifyOtpBody, context: OtpRequestContext): Promise<IssuedIdentity> {
    const otp = await this.otp.check(body?.requestId, body?.code, 'login', context);
    const displayName = cleanDisplayName(body?.displayName);
    const platformName = typeof body?.platform === 'string' && ['web', 'android', 'ios'].includes(body.platform) ? body.platform : 'web';
    const tenant = otp.tenant_id ? await this.platform.tenantById(otp.tenant_id) : null;
    let identity = await this.platform.identityByPhone(otp.phone);
    if (identity && identity.status !== 'active') throw genericOtpFailure();
    const isNew = !identity;
    if (!identity) {
      // Danh tính mới chỉ sinh ra qua lời mời hợp lệ của một doanh nghiệp.
      if (!tenant || !otp.invitation_hash || !(await store.usableInvitation(await this.databases.pool(tenant.id), otp.invitation_hash))) throw genericOtpFailure();
      if (!displayName) throw new HttpException({ statusCode: 422, code: 'DISPLAY_NAME_REQUIRED', message: 'Vui lòng nhập tên hiển thị của bạn.' }, HttpStatus.UNPROCESSABLE_ENTITY);
      // Số đã được nhân viên mời trước (khách "chờ tham gia" đã tính vào hạn mức): không chặn vì hạn mức.
      if (!(await store.pendingAccountByPhone(await this.databases.pool(tenant.id), otp.phone))) await this.assertCustomerSlot(tenant.id);
    }
    if (!(await this.platform.markOtpVerified(otp.id))) throw genericOtpFailure();
    if (!identity) {
      identity = await this.platform.createIdentity({ phone: otp.phone, phoneHash: this.otp.hashPhone(otp.phone), displayName });
    } else {
      await this.platform.markVerified(identity.id);
    }

    const refreshToken = `${IDENTITY_REFRESH_PREFIX}.${randomToken(32)}`;
    const sessionId = await this.platform.insertIdentitySession({ identityId: identity.id, refreshHash: sha256(refreshToken), userAgent: context.userAgent, ipHash: this.otp.hashIp(context.ip), ip: clientIp(context.ip), platform: platformName, ttlDays: SESSION_DAYS });
    await this.platform.audit(identity.id, isNew ? 'identity.register' : 'identity.login', { channel: otp.channel, tenantId: tenant?.id ?? null }, clientIp(context.ip));

    let tenantSession: IssuedSession | null = null;
    let pending: PendingInvitation | null = null;
    if (tenant) {
      const member = await this.platform.membership(identity.id, tenant.id);
      if (otp.invitation_hash && (isNew || member)) {
        const joined = await this.joinTenant(identity, tenant, otp.invitation_hash, displayName || identity.display_name, clientIp(context.ip));
        tenantSession = await this.issueTenantSession(identity, tenant, joined.accountId, sessionId, context, joined.joinedConversationId, 'otp');
      } else if (otp.invitation_hash) {
        const invitation = await store.usableInvitation(await this.databases.pool(tenant.id), otp.invitation_hash);
        if (invitation) pending = { tenantCode: tenant.slug, tenantName: tenant.name, kind: store.companyInvitationKind(invitation.kind), label: invitation.label };
      } else if (member) {
        tenantSession = await this.issueTenantSession(identity, tenant, member.customer_account_id, sessionId, context, null, 'otp');
      }
    }
    return this.identityResponse(identity, sessionId, refreshToken, pending, tenantSession);
  }

  private async identityResponse(identity: IdentityRow, sessionId: string, refreshToken: string, pending: PendingInvitation | null, tenantSession: IssuedSession | null): Promise<IssuedIdentity> {
    const { token, claims } = this.identityTokens.issue({ identityId: identity.id, sessionId });
    const response: IdentitySessionResponse = {
      identity: this.profileOf(identity), csrfToken: randomToken(24), accessExpiresAt: new Date(claims.expiresAt).toISOString(),
      tenants: await this.tenants(identity.id), pendingInvitation: pending, session: tenantSession?.response ?? null,
    };
    return { response, accessToken: token, refreshToken, tenantSession };
  }

  private profileOf(identity: IdentityRow): IdentityProfile {
    return { id: identity.id, displayName: identity.display_name, phoneMasked: maskContact(identity) };
  }

  /** Số khách tối đa theo hạn mức của tenant (báo sau khi người dùng đã chứng minh sở hữu số). */
  async assertCustomerSlot(tenantId: string): Promise<void> {
    try {
      await this.limits.assertWithin(tenantId, CONNECT_LIMIT_CUSTOMERS, 1);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 402) throw new ForbiddenException('Doanh nghiệp đã đạt số khách tối đa. Vui lòng liên hệ doanh nghiệp.');
      throw error;
    }
  }

  /**
   * Vào một doanh nghiệp: tạo (hoặc lấy lại) tài khoản khách RIÊNG ở tenant đó, liên kết với danh tính, xử lý lời mời. KHÔNG sao chép gì từ doanh nghiệp khác.
   * Khách bị doanh nghiệp này chặn thì không vào lại được (chỉ ảnh hưởng doanh nghiệp này).
   */
  async joinTenant(identity: IdentityRow, tenant: TenantRef, invitationHash: string | null, displayName: string, ip: string | null = null, via: 'link' | 'qr' | 'code' = 'link'): Promise<{ accountId: string; joinedConversationId: string | null; created: boolean }> {
    const result = await this.databases.transaction(tenant.id, async (db) => {
      let account = await store.accountByIdentityId(db, identity.id);
      const invitation = invitationHash ? await store.usableInvitation(db, invitationHash) : null;
      let created = false;
      let claimedFirstJoin = false;
      if (account) {
        if (account.status !== 'active') throw new ForbiddenException('Không thể tham gia doanh nghiệp này.');
      } else {
        if (!invitation) throw genericOtpFailure();
        // Khách nhân viên đã mời trước bằng SĐT (khách "chờ tham gia"): nhận LẠI đúng tài khoản đó (cùng hội thoại với người mời), không tạo trùng.
        const prepared = await this.claimPrepared(db, invitation, identity, cleanDisplayName(displayName));
        if (prepared) {
          account = prepared.account;
          claimedFirstJoin = prepared.firstJoin;
        } else {
          // Hạn mức số khách chỉ tính khi tạo tài khoản MỚI (khách mời trước đã tính lúc nhân viên tạo).
          await this.assertCustomerSlot(tenant.id);
          account = await store.insertAccount(db, { tenantId: tenant.id, displayName: cleanDisplayName(displayName) || identity.display_name || 'Khách', invitationId: invitation.id, identityId: identity.id });
          created = true;
          await store.upsertIdentity(db, { accountId: account.id, tenantId: tenant.id, provider: 'phone', subject: identity.phone_e164, verified: identity.phone_verified_at !== null });
        }
      }
      // Lời mời ĐỒNG NGHIỆP bật "Duyệt trước khi vào" (phần W3): tài khoản mới chờ duyệt, CHƯA có hội thoại 1-1 (người mời / nhân viên duyệt rồi mới tạo).
      const colleague = invitation ? await applyColleagueInvitation(db, tenant.id, invitation, account.id, { via, newAccount: created }) : { pending: false };
      const direct = colleague.pending ? null : await store.ensureDirectConversation(db, account.id, invitation ? store.invitationOwner(invitation) : null);
      let joinedConversationId: string | null = direct?.id ?? null;
      if (invitation) {
        const redeemed = await store.redeemInvitation(db, invitation.id, account.id, ip);
        if (redeemed === 'unusable' && created) throw genericOtpFailure();
        if (redeemed !== 'unusable') await recordRedemptionVia(db, invitation.id, account.id, via);
        if (invitation.kind === 'group' && invitation.group_conversation_id && redeemed !== 'unusable') {
          const group = await store.conversationById(db, invitation.group_conversation_id);
          if (group?.kind === 'group' && !group.dissolved_at) {
            joinedConversationId = await this.joinGroup(db, tenant.id, group, account.id, invitation, via);
          }
        }
      }
      if (!direct) {
        /* chờ duyệt: không báo "khách mới", không tin chào */
      } else if (direct.created) {
        await writeCustomerRegistered(db, tenant.id, {
          customerId: account.id, displayName: account.display_name, conversationId: direct.id, assigneeUserId: invitation ? store.invitationOwner(invitation) : null,
          deepLink: `/connect/${direct.id}`, recipientPermissions: invitation && store.invitationOwner(invitation) ? [] : [CONNECT_PERMISSIONS.inboxShared],
        });
      } else if (claimedFirstJoin) {
        // Khách mời trước vừa vào lần đầu: báo người phụ trách (người mời) và làm mới danh sách chat của họ.
        const owner = (await store.conversationById(db, direct.id))?.assigned_user_id ?? null;
        await writeCustomerRegistered(db, tenant.id, {
          customerId: account.id, displayName: account.display_name, conversationId: direct.id, assigneeUserId: owner, deepLink: `/connect/${direct.id}`, recipientPermissions: owner ? [] : [CONNECT_PERMISSIONS.inboxShared],
        });
      }
      await store.audit(db, { actorType: 'customer', actorId: account.id, action: created ? 'customer.register' : claimedFirstJoin ? 'customer.claim' : 'customer.join', targetType: 'customer', targetId: account.id, detail: { invitationId: invitation?.id ?? null }, ip });
      return { accountId: account.id, joinedConversationId, created, directId: direct?.id ?? null, directCreated: Boolean(direct?.created) || claimedFirstJoin };
    });
    await this.platform.link(identity.id, tenant.id, result.accountId);
    if ((result.created || result.directCreated) && result.directId) await sendWelcome(this.databases, tenant, result.accountId, result.directId);
    await this.crmAutoLink(tenant.id, result.accountId, 'join');
    return { accountId: result.accountId, joinedConversationId: result.joinedConversationId, created: result.created };
  }

  /** Tự gắn CRM theo SĐT sau khi khách vào doanh nghiệp (ConnectCrmService.autoLinkByPhone, module gắn; không có thì bỏ qua). Không bao giờ ném lỗi ra luồng vào. */
  private crmAutoLinkHook: ((tenantId: string, accountId: string, reason: string) => Promise<unknown>) | null = null;

  setCrmAutoLink(hook: ((tenantId: string, accountId: string, reason: string) => Promise<unknown>) | null): void {
    this.crmAutoLinkHook = hook;
  }

  async crmAutoLink(tenantId: string, accountId: string, reason: string): Promise<void> {
    await this.crmAutoLinkHook?.(tenantId, accountId, reason).catch(() => undefined);
  }

  /**
   * Tài khoản khách nhân viên đã tạo TRƯỚC mà danh tính này được nhận: (1) lời mời là link cá nhân gắn tài khoản đó và số của tài khoản (nếu có) trùng số đã xác minh;
   * hoặc (2) tài khoản có đúng số điện thoại đã xác minh. CHỈ khi tài khoản còn "chờ tham gia" (chưa ai vào, chưa gắn danh tính): tài khoản đã có người dùng trên thiết bị
   * (vãng lai) không bao giờ bị nhận bằng OTP từ link khác (người đó tự xác minh số trong phiên của mình). Gắn danh tính, chuyển "đã xác minh", đánh dấu đã vào.
   * Không khớp → null (tạo mới như cũ). Lời mời không điền sẵn tên (nhân viên chỉ nhập SĐT) thì dùng tên khách vừa nhập.
   */
  private async claimPrepared(db: store.Db, invitation: store.InvitationRow, identity: IdentityRow, typedName: string): Promise<{ account: store.AccountRow; firstJoin: boolean } | null> {
    const phone = identity.phone_e164;
    let candidate: string | null = null;
    if (invitation.account_id) {
      const bound = invitation.account_id;
      const boundPhone = await store.accountPhone(db, bound);
      if (!boundPhone || boundPhone === phone) candidate = bound;
    }
    candidate ??= await store.pendingAccountByPhone(db, phone);
    if (!candidate) return null;
    const anonymous = invitation.account_id === candidate && invitation.invitee_name === null && Boolean(typedName);
    const locked = await db.query<{ pending: boolean }>(
      `SELECT true AS pending FROM connect_schema.customer_accounts WHERE id = $1 AND identity_id IS NULL AND status = 'active' AND joined_at IS NULL FOR UPDATE`,
      [candidate],
    );
    if (!locked.rows[0]) return null;
    const claimed = await db.query<store.AccountRow>(
      `UPDATE connect_schema.customer_accounts SET identity_id = $2, verification = 'verified', joined_at = coalesce(joined_at, now()), last_seen_at = now(), updated_at = now(),
              display_name = coalesce($3::text, display_name)
        WHERE id = $1 RETURNING id, tenant_id, display_name, status, created_at, last_seen_at`,
      [candidate, identity.id, anonymous ? typedName : null],
    );
    const account = claimed.rows[0];
    await store.upsertIdentity(db, { accountId: account.id, tenantId: account.tenant_id, provider: 'phone', subject: phone, verified: identity.phone_verified_at !== null });
    return { account, firstJoin: locked.rows[0].pending };
  }

  /** Vào nhóm bằng lời mời: nhóm bật duyệt thì chỉ tạo yêu cầu chờ trưởng/phó nhóm duyệt (trả null), ngược lại vào ngay. */
  async joinGroup(db: store.Db, tenantId: string, group: store.ConversationRow, accountId: string, invitation?: store.InvitationRow, via: 'link' | 'qr' | 'code' = 'link'): Promise<string | null> {
    if (await store.isParticipant(db, group.id, 'customer', accountId)) return group.id;
    // Duyệt khi nhóm bật duyệt HOẶC chính link bật "Admin duyệt trước khi vào" (phần W3).
    const approval = (group.group_settings as { joinApproval?: boolean }).joinApproval === true || invitation?.requires_approval === true;
    if (approval) {
      await db.query(`INSERT INTO connect_schema.group_join_requests (conversation_id, customer_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [group.id, accountId]);
      if (invitation) await recordJoinRequestTrace(db, group.id, accountId, invitation, via);
      await writeChanged(db, tenantId, { conversationId: group.id, change: 'members', actorType: 'customer', actorId: accountId, customerRecipientIds: [] });
      return null;
    }
    await store.addParticipant(db, group.id, 'customer', accountId);
    // Vào bằng link: chỉ thấy tin từ lúc tham gia (không đọc lại lịch sử nhóm).
    await store.hideHistoryBeforeNow(db, group.id, accountId);
    // Lưu vết "Mời bởi <người tạo link> · Qua QR/link" cho cây người mời (phần W3).
    if (invitation) await recordMemberTrace(db, group.id, { type: 'customer', id: accountId }, { ...inviterOfInvitation(invitation), via, invitationId: invitation.id });
    await writeChanged(db, tenantId, { conversationId: group.id, change: 'members', actorType: 'customer', actorId: accountId, customerRecipientIds: [] });
    return group.id;
  }

  /* --------------------------- Thẻ theo tenant (đổi doanh nghiệp) --------------------------- */

  private async issueTenantSession(identity: IdentityRow, tenant: TenantRef, accountId: string, identitySessionId: string, context: OtpRequestContext, joinedConversationId: string | null, source: store.SessionSource): Promise<IssuedSession> {
    const refreshToken = `${TENANT_REFRESH_PREFIX}.${tenant.id}.${randomToken(32)}`;
    // Thẻ theo tenant cùng nền tảng với phiên danh tính: phiên của ứng dụng không hết hạn theo thời gian.
    const platform = await this.platform.identitySessionPlatform(identitySessionId);
    const { sessionId, displayName } = await this.databases.transaction(tenant.id, async (db) => {
      const account = await db.query<{ display_name: string; status: string }>(`SELECT display_name, status FROM connect_schema.customer_accounts WHERE id = $1 AND identity_id = $2`, [accountId, identity.id]);
      if (account.rows[0]?.status !== 'active') throw account.rows[0]?.status === 'blocked' ? ConnectAuthService.accountLocked() : new ForbiddenException('Không thể vào doanh nghiệp này.');
      const id = await store.insertSession(db, { accountId, tenantId: tenant.id, refreshHash: sha256(refreshToken), userAgent: context.userAgent, ipHash: this.otp.hashIp(context.ip), ip: clientIp(context.ip), platform, ttlDays: SESSION_DAYS, identitySessionId, source: await this.sessionSource(tenant.id, db, source) });
      await store.audit(db, { actorType: 'customer', actorId: accountId, action: 'customer.session', targetType: 'session', targetId: id, ip: clientIp(context.ip) });
      return { sessionId: id, displayName: account.rows[0].display_name };
    });
    await this.logCompanyLogin(tenant.id, accountId, identity.id, sessionId, context, platform, source);
    return this.issueTenant(tenant, accountId, displayName, maskContact(identity), sessionId, refreshToken, joinedConversationId, 'verified');
  }

  private issueTenant(tenant: { id: string; slug: string; name: string }, accountId: string, displayName: string, contactMasked: string, sessionId: string, refreshToken: string, joinedConversationId: string | null, verification: 'guest' | 'verified', guestDays: number = SESSION_DAYS): IssuedSession {
    const { token, claims } = this.tokens.issue({ tenantId: tenant.id, accountId, sessionId });
    const profile: CustomerProfile = { id: accountId, verification, displayName, tenantCode: tenant.slug, tenantName: tenant.name, logoUrl: null, phoneMasked: contactMasked };
    return { sessionDays: verification === 'guest' ? guestDays : SESSION_DAYS, accessToken: token, refreshToken, response: { profile, csrfToken: randomToken(24), accessExpiresAt: new Date(claims.expiresAt).toISOString(), joinedConversationId } };
  }

  /** Doanh nghiệp của danh tính + số chưa đọc. Mỗi dòng đọc từ DB của chính doanh nghiệp đó, chỉ cho danh tính này. Doanh nghiệp tắt Connect hay đã chặn khách thì ẩn. */
  async tenants(identityId: string): Promise<IdentityTenantInfo[]> {
    const memberships = await this.platform.memberships(identityId);
    const rows = await Promise.all(
      memberships.map(async (m): Promise<IdentityTenantInfo | null> => {
        try {
          await this.assertFeatureOn(m.tenant_id);
          const db = await this.databases.pool(m.tenant_id);
          const account = await db.query<{ status: string }>(`SELECT status FROM connect_schema.customer_accounts WHERE id = $1 AND identity_id = $2`, [m.customer_account_id, identityId]);
          if (account.rows[0]?.status !== 'active') return null;
          return { tenantCode: m.slug, tenantName: m.name, logoUrl: null, unread: await store.customerUnread(db, m.customer_account_id) };
        } catch {
          return null;
        }
      }),
    );
    return rows.filter((row): row is IdentityTenantInfo => row !== null);
  }

  /** Đổi doanh nghiệp: thẻ danh tính → thẻ theo tenant của doanh nghiệp được chọn (không đăng nhập OTP lại). */
  async tenantToken(identity: IdentityPrincipal, tenantCode: unknown, context: OtpRequestContext): Promise<IssuedSession> {
    const tenant = await this.otp.tenantOrThrow(tenantCode);
    const row = await this.platform.identityById(identity.identityId);
    const member = await this.platform.membership(identity.identityId, tenant.id);
    if (!row || row.status !== 'active' || !member) throw new NotFoundException('Bạn chưa là khách của doanh nghiệp này.');
    return this.issueTenantSession(row, tenant, member.customer_account_id, identity.sessionId, context, null, 'identity');
  }

  /** Xác nhận tham gia một doanh nghiệp mới bằng lời mời ("Tham gia <tên doanh nghiệp>?"). */
  async join(identity: IdentityPrincipal, body: JoinTenantBody, context: OtpRequestContext): Promise<{ tenants: IdentityTenantInfo[]; session: IssuedSession }> {
    const tenant = await this.otp.tenantOrThrow(body?.tenantCode);
    const row = await this.platform.identityById(identity.identityId);
    if (!row || row.status !== 'active') throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    await limitShortCodeUse(this.otp, body?.invitationCode, context.ip, tenant.id);
    const hash = sha256(asInviteShortCode(body?.invitationCode) ?? String(body?.invitationCode ?? '').trim());
    if (!(await store.usableInvitation(await this.databases.pool(tenant.id), hash)) && !(await this.platform.membership(row.id, tenant.id))) throw new NotFoundException('Lời mời không còn hiệu lực.');
    const joined = await this.joinTenant(row, tenant, hash, cleanDisplayName(body?.displayName) || row.display_name, clientIp(context.ip), normalizeInviteVia(body?.via));
    await this.platform.audit(row.id, 'identity.join', { tenantId: tenant.id }, clientIp(context.ip));
    const session = await this.issueTenantSession(row, tenant, joined.accountId, identity.sessionId, context, joined.joinedConversationId, 'identity');
    return { tenants: await this.tenants(row.id), session };
  }

  /* ----------------------------------- Phiên, làm mới ----------------------------------- */

  /* -------------------------- Ghép thiết bị bằng QR / mã ngắn -------------------------- */

  /** Thiết bị MỚI (chưa đăng nhập) xin mã: hiện QR/mã ngắn. Mã dùng một lần, hạn {@link PAIRING_TTL_SECONDS} giây. */
  async startPairing(body: { deviceName?: unknown }, context: OtpRequestContext): Promise<{ pairingId: string; code: string; pollSecret: string; expiresInSeconds: number }> {
    await this.otp.throttle(`pair:start:${this.otp.hashIp(context.ip)}`, 20, 600);
    const code = Array.from(randomBytes(8), (b) => PAIRING_ALPHABET[b % PAIRING_ALPHABET.length]).join('');
    const pollSecret = randomToken(24);
    const pairingId = await this.platform.createPairing({
      codeHash: sha256(code), pollHash: sha256(pollSecret), deviceName: cleanDisplayName(body?.deviceName, 120) || 'Thiết bị mới', userAgent: context.userAgent, ipHash: this.otp.hashIp(context.ip), ip: clientIp(context.ip), ipHint: maskIp(context.ip), ttlSeconds: PAIRING_TTL_SECONDS,
    });
    return { pairingId, code, pollSecret, expiresInSeconds: PAIRING_TTL_SECONDS };
  }

  private normalizePairingCode(value: unknown): string {
    const code = typeof value === 'string' ? value.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
    if (code.length !== 8) throw new NotFoundException('Mã ghép thiết bị không đúng hoặc đã hết hạn.');
    return code;
  }

  /** Thiết bị ĐANG đăng nhập xem tên thiết bị mới trước khi duyệt. */
  async pairingInfo(principal: CustomerPrincipal, code: unknown): Promise<{ deviceName: string; userAgent: string; ipHint: string; createdAt: string; expiresAt: string }> {
    await this.otp.throttle(`pair:look:${principal.accountId}`, 20, 600);
    const row = await this.platform.pairingByCode(sha256(this.normalizePairingCode(code)));
    if (!row || row.status !== 'pending') throw new NotFoundException('Mã ghép thiết bị không đúng hoặc đã hết hạn.');
    return { deviceName: row.device_name, userAgent: row.user_agent, ipHint: row.ip_hint, createdAt: store.iso(row.created_at) as string, expiresAt: store.iso(row.expires_at) as string };
  }

  async decidePairing(principal: CustomerPrincipal, code: unknown, approve: boolean): Promise<void> {
    await this.otp.throttle(`pair:decide:${principal.accountId}`, 20, 600);
    const row = await this.platform.pairingByCode(sha256(this.normalizePairingCode(code)));
    if (!row || row.status !== 'pending') throw new NotFoundException('Mã ghép thiết bị không đúng hoặc đã hết hạn.');
    if (!(await this.platform.decidePairing(row.id, approve ? 'approved' : 'denied', principal.tenantId, principal.accountId, principal.sessionId))) throw new NotFoundException('Mã ghép thiết bị không đúng hoặc đã hết hạn.');
    await this.databases.transaction(principal.tenantId, async (db) =>
      store.audit(db, { actorType: 'customer', actorId: principal.accountId, action: approve ? 'device.pair-approved' : 'device.pair-denied', targetType: 'pairing', targetId: row.id, detail: { device: row.device_name } }),
    );
  }

  /** Thiết bị mới hỏi kết quả (poll): chờ, bị từ chối, hết hạn, hoặc nhận thẻ theo tenant của đúng tài khoản đã duyệt (chỉ MỘT lần). */
  async claimPairing(pairingId: unknown, pollSecret: unknown, context: OtpRequestContext): Promise<{ status: 'pending' | 'denied' | 'expired' | 'approved'; session?: IssuedSession }> {
    if (typeof pairingId !== 'string' || !UUID.test(pairingId) || typeof pollSecret !== 'string') throw new NotFoundException('Mã ghép thiết bị không đúng hoặc đã hết hạn.');
    await this.otp.throttle(`pair:poll:${pairingId}`, 120, 300);
    const row = await this.platform.pairingById(pairingId.toLowerCase());
    if (!row || row.poll_hash !== sha256(pollSecret)) throw new NotFoundException('Mã ghép thiết bị không đúng hoặc đã hết hạn.');
    if (row.status === 'denied') return { status: 'denied' };
    if (row.status === 'claimed') return { status: 'expired' };
    if (row.status === 'pending') return new Date(row.expires_at).getTime() > Date.now() ? { status: 'pending' } : { status: 'expired' };
    const claimed = await this.platform.claimPairing(row.id, sha256(pollSecret));
    if (!claimed || !claimed.tenant_id || !claimed.account_id) return { status: 'expired' };
    const tenant = await this.platform.tenantById(claimed.tenant_id);
    if (!tenant) return { status: 'expired' };
    return { status: 'approved', session: await this.issueForAccount(tenant, claimed.account_id, context, null, { platform: 'web', source: 'pairing', action: 'device.pair-claimed', detail: { device: claimed.device_name } }) };
  }

  /**
   * Cấp thẻ theo tenant cho MỘT tài khoản khách đã được xác nhận bằng cách khác (ghép thiết bị đã được duyệt, số + mật khẩu đúng). Khách vãng lai nhớ phiên theo cấu hình
   * riêng; phiên ứng dụng (`android`/`ios`) không hết hạn theo thời gian. Ghi nhật ký `action` của lối vào.
   */
  async issueForAccount(
    tenant: TenantRef,
    accountId: string,
    context: OtpRequestContext,
    identitySessionId: string | null,
    options: { readonly platform: 'web' | 'android' | 'ios'; readonly source: store.SessionSource; readonly action: string; readonly detail?: Record<string, unknown> },
  ): Promise<IssuedSession> {
    const settings = await this.otp.settingsFor(tenant.id);
    const refreshToken = `${TENANT_REFRESH_PREFIX}.${tenant.id}.${randomToken(32)}`;
    const issued = await this.databases.transaction(tenant.id, async (db) => {
      const account = await db.query<{ display_name: string; status: string; verification: 'guest' | 'verified' }>(`SELECT display_name, status, verification FROM connect_schema.customer_accounts WHERE id = $1`, [accountId]);
      if (account.rows[0]?.status !== 'active') throw account.rows[0]?.status === 'blocked' ? ConnectAuthService.accountLocked() : new ForbiddenException('Không thể vào doanh nghiệp này.');
      const days = account.rows[0].verification === 'guest' ? settings.guestSessionDays : SESSION_DAYS;
      const sessionId = await store.insertSession(db, { accountId, tenantId: tenant.id, refreshHash: sha256(refreshToken), userAgent: context.userAgent, ipHash: this.otp.hashIp(context.ip), ip: clientIp(context.ip), platform: options.platform, ttlDays: days, identitySessionId, source: await this.sessionSource(tenant.id, db, options.source) });
      await store.audit(db, { actorType: 'customer', actorId: accountId, action: options.action, targetType: 'session', targetId: sessionId, detail: options.detail ?? {}, ip: clientIp(context.ip) });
      const phone = await store.accountPhone(db, accountId);
      return { sessionId, displayName: account.rows[0].display_name, verification: account.rows[0].verification, days, contact: phone ? maskPhone(phone) : '' };
    });
    await this.logCompanyLogin(tenant.id, accountId, undefined, issued.sessionId, context, options.platform, options.source);
    return this.issueTenant(tenant, accountId, issued.displayName, issued.contact, issued.sessionId, refreshToken, null, issued.verification, issued.days);
  }

  /* ----------------------------------- Khách vãng lai ----------------------------------- */

  /**
   * "Bắt đầu" không OTP: tạo tài khoản `guest` (chưa xác minh) ở đúng doanh nghiệp của lời mời, mỗi lần một tài khoản + hội thoại MỚI (không bao giờ vào hội thoại sẵn có).
   * Không có danh tính nền tảng, không gom nhiều doanh nghiệp. Link cá nhân dùng một lần; link chung có giới hạn tốc độ và captcha.
   */
  async startGuest(body: StartGuestBody, context: OtpRequestContext): Promise<IssuedSession> {
    // Đã bỏ lối vào chat không mật khẩu (24/12): app/trang cũ gọi vào đây nhận 403 `account_required` và phải đi luồng xác nhận số + mật khẩu.
    if (!this.options.legacyGuestEntry) throw ConnectAuthService.accountRequired('ERP Connect cần tài khoản: mở lại link, xác nhận số điện thoại và đặt mật khẩu để vào chat. Nếu đang dùng ứng dụng, vui lòng cập nhật bản mới.');
    const tenant = await this.otp.tenantOrThrow(body?.tenantCode);
    const settings = await this.otp.settingsFor(tenant.id);
    const override = await this.platform.tenantOverrides(tenant.id);
    await this.otp.guestThrottle(body?.captchaToken, context, settings.guestStartPerIpHour);
    await limitShortCodeUse(this.otp, body?.invitationCode, context.ip, tenant.id);
    const hash = sha256(asInviteShortCode(body?.invitationCode) ?? String(body?.invitationCode ?? '').trim());
    const pool = await this.databases.pool(tenant.id);
    const first = await store.usableInvitation(pool, hash);
    if (!first) throw new NotFoundException('Lời mời không còn hiệu lực.');
    // Tắt "vào nhanh" chặn link chung/QR chung; link gắn với khách nhân viên đã tạo trước vẫn dùng được.
    if (!override.guestEnabled && !first.account_id) throw new NotFoundException('Doanh nghiệp không nhận khách vào nhanh. Vui lòng xin link mời cá nhân từ doanh nghiệp.');
    const refreshToken = `${TENANT_REFRESH_PREFIX}.${tenant.id}.${randomToken(32)}`;
    const via = normalizeInviteVia(body?.via);
    // Link gắn với khách nhân viên đã tạo trước: không tạo tài khoản mới, không tính thêm vào hạn mức (đã tính lúc tạo).
    const result = await this.databases.transaction(tenant.id, async (db) => {
      const invitation = await store.usableInvitation(db, hash);
      if (!invitation) throw new NotFoundException('Lời mời không còn hiệu lực.');
      const owner = store.invitationOwner(invitation);
      // Hạn mức số khách: kiểm TRONG giao dịch sau khi khoá tư vấn theo tenant để hai yêu cầu đồng thời không cùng vượt qua ngưỡng (TOCTOU).
      if (!invitation.account_id) {
        await db.query(`SELECT pg_advisory_xact_lock(hashtext('connect-customer-slot'))`);
        await this.assertCustomerSlot(tenant.id);
      }
      let accountId: string;
      let name: string;
      let firstJoin = false;
      /** Vào bằng lời mời đồng nghiệp cần duyệt (phần W3): chưa có hội thoại 1-1, không tin chào. */
      let pendingApproval = false;
      let verification: 'guest' | 'verified' = 'guest';
      const reentry = store.isReentryInvitation(invitation);
      if (invitation.account_id) {
        const existing = await store.accountById(db, invitation.account_id);
        // Link "Cấp lại link vào" (dùng một lần) đưa thiết bị vào lại ĐÚNG tài khoản, kể cả khách đã xác minh số; link gắn tài khoản thường chỉ cho khách vãng lai.
        if (!existing || existing.status !== 'active' || (existing.verification !== 'guest' && !reentry)) throw new NotFoundException('Lời mời không còn hiệu lực.');
        verification = existing.verification;
        // Link cá nhân mở được trên NHIỀU thiết bị cùng lúc (điện thoại + web...) cho tới khi hết hạn hoặc nhân viên thu hồi/cấp link mới (link cũ hết hiệu lực).
        // `first_session_id` chỉ còn để hiện "đã dùng trên thiết bị nào" cho nhân viên. Link "Cấp lại link vào" vẫn dùng một lần (max_uses = 1).
        accountId = existing.id;
        name = existing.display_name;
        if (await store.markJoined(db, accountId)) {
          firstJoin = true;
          // Nhân viên mời chỉ bằng SĐT (lời mời không điền tên): tên khách tự nhập lúc vào lần đầu thay cho tên tạm (số điện thoại).
          const typed = cleanDisplayName(body?.displayName);
          if (invitation.invitee_name === null && typed) {
            await db.query(`UPDATE connect_schema.customer_accounts SET display_name = $2, updated_at = now() WHERE id = $1`, [accountId, typed]);
            name = typed;
          }
          const first = await store.ensureDirectConversation(db, accountId, owner);
          await writeCustomerRegistered(db, tenant.id, {
            customerId: accountId, displayName: name, conversationId: first.id, assigneeUserId: owner, deepLink: `/connect/${first.id}`,
            recipientPermissions: owner ? [] : [CONNECT_PERMISSIONS.inboxShared],
          });
        }
        const redeemed = await store.redeemInvitation(db, invitation.id, accountId, clientIp(context.ip));
        if (redeemed === 'unusable') throw new NotFoundException('Lời mời không còn hiệu lực.');
      } else {
        name = cleanDisplayName(body?.displayName) || invitation.invitee_name || 'Khách';
        const account = await store.insertAccount(db, { tenantId: tenant.id, displayName: name, invitationId: invitation.id, identityId: null, verification: 'guest' });
        accountId = account.id;
        firstJoin = true;
        // Lời mời cá nhân có thể kèm số khách biết trước: chỉ để nhân viên liên hệ, CHƯA xác minh.
        if (invitation.invitee_phone) await store.upsertIdentity(db, { accountId, tenantId: tenant.id, provider: 'phone', subject: invitation.invitee_phone, verified: false }).catch(() => undefined);
        const redeemed = await store.redeemInvitation(db, invitation.id, accountId, clientIp(context.ip));
        if (redeemed === 'unusable') throw new NotFoundException('Lời mời không còn hiệu lực.');
        pendingApproval = (await applyColleagueInvitation(db, tenant.id, invitation, accountId, { via, newAccount: true })).pending;
        if (!pendingApproval) {
          const created = await store.ensureDirectConversation(db, accountId, owner);
          await writeCustomerRegistered(db, tenant.id, {
            customerId: accountId, displayName: name, conversationId: created.id, assigneeUserId: owner, deepLink: `/connect/${created.id}`,
            recipientPermissions: owner ? [] : [CONNECT_PERMISSIONS.inboxShared],
          });
        }
      }
      const direct = pendingApproval ? null : await store.ensureDirectConversation(db, accountId, owner);
      let conversationId: string | null = direct?.id ?? null;
      if (invitation.kind === 'group' && invitation.group_conversation_id) {
        const group = await store.conversationById(db, invitation.group_conversation_id);
        if (group?.kind === 'group' && !group.dissolved_at) conversationId = await this.joinGroup(db, tenant.id, group, accountId, invitation, via);
      }
      await store.audit(db, { actorType: 'customer', actorId: accountId, action: reentry ? 'customer.reentry' : 'customer.guest-start', targetType: 'customer', targetId: accountId, detail: { invitationId: invitation.id, shared: invitation.shared, bound: Boolean(invitation.account_id) }, ip: clientIp(context.ip) });
      const days = verification === 'guest' ? settings.guestSessionDays : SESSION_DAYS;
      const source: store.SessionSource = reentry ? 'reentry' : invitation.account_id ? 'link' : 'guest';
      const sessionId = await store.insertSession(db, { accountId, tenantId: tenant.id, refreshHash: sha256(refreshToken), userAgent: context.userAgent, ipHash: this.otp.hashIp(context.ip), ip: clientIp(context.ip), platform: body?.platform === 'android' || body?.platform === 'ios' ? body.platform : 'web', ttlDays: days, source: await this.sessionSource(tenant.id, db, source) });
      if (invitation.account_id && !invitation.first_session_id) await db.query(`UPDATE connect_schema.customer_invitations SET first_session_id = $2 WHERE id = $1 AND first_session_id IS NULL`, [invitation.id, sessionId]);
      const contact = verification === 'verified' ? await store.accountPhone(db, accountId) : null;
      return { accountId, sessionId, name, conversationId, directId: direct?.id ?? null, firstJoin, verification, days, contact: contact ? maskPhone(contact) : '', source };
    });
    await this.logCompanyLogin(tenant.id, result.accountId, undefined, result.sessionId, context, body?.platform === 'android' || body?.platform === 'ios' ? body.platform : 'web', result.source);
    if (result.firstJoin && result.directId) await sendWelcome(this.databases, tenant, result.accountId, result.directId);
    return this.issueTenant(tenant, result.accountId, result.name, result.contact, result.sessionId, refreshToken, result.conversationId, result.verification, result.days);
  }

  /** Khách vãng lai xin mã để xác minh số điện thoại (TUỲ CHỌN, chỉ khi Zalo OA đã cấu hình). Phản hồi chung như đăng nhập. */
  async requestUpgrade(principal: CustomerPrincipal, body: { phone?: unknown; captchaToken?: unknown }, context: OtpRequestContext): Promise<RequestOtpResult> {
    const tenant = await this.platform.tenantById(principal.tenantId);
    const account = tenant ? await (await this.databases.pool(principal.tenantId)).query<{ verification: string }>(`SELECT verification FROM connect_schema.customer_accounts WHERE id = $1`, [principal.accountId]) : null;
    if (!tenant || account?.rows[0]?.verification !== 'guest') throw new ConflictException('Tài khoản đã được xác minh.');
    const phone = normalizePhone(body?.phone);
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ.');
    return this.otp.requestUpgrade(tenant, principal.accountId, phone, context, body?.captchaToken);
  }

  /**
   * Nâng cấp lên "đã xác minh": GIỮ NGUYÊN tài khoản và lịch sử của doanh nghiệp này, gắn với danh tính nền tảng (tạo mới, hoặc dùng danh tính đã có của liên hệ đó nếu
   * danh tính ấy chưa có tài khoản ở doanh nghiệp này). Không gộp hai tài khoản trong cùng doanh nghiệp.
   */
  async verifyUpgrade(principal: CustomerPrincipal, body: { requestId?: unknown; code?: unknown; platform?: string }, context: OtpRequestContext): Promise<IssuedIdentity> {
    const otp = await this.otp.check(body?.requestId, body?.code, 'upgrade', context);
    if (otp.account_id !== principal.accountId || otp.tenant_id !== principal.tenantId) throw genericOtpFailure();
    const tenant = await this.platform.tenantById(principal.tenantId);
    if (!tenant) throw genericOtpFailure();
    let identity = await this.platform.identityByPhone(otp.phone);
    if (identity && identity.status !== 'active') throw genericOtpFailure();
    if (identity && (await this.platform.membership(identity.id, tenant.id))) throw new ConflictException('Liên hệ này đã có tài khoản ở doanh nghiệp. Hãy đăng nhập bằng liên hệ đó.');
    if (!(await this.platform.markOtpVerified(otp.id))) throw genericOtpFailure();
    const accountName = principal.displayName;
    if (!identity) {
      identity = await this.platform.createIdentity({ phone: otp.phone, phoneHash: this.otp.hashPhone(otp.phone), displayName: accountName });
    } else {
      await this.platform.markVerified(identity.id);
    }
    const linked = identity;
    await this.databases.transaction(tenant.id, async (db) => {
      const updated = await db.query(`UPDATE connect_schema.customer_accounts SET identity_id = $2, verification = 'verified', updated_at = now() WHERE id = $1 AND verification = 'guest' AND identity_id IS NULL`, [principal.accountId, linked.id]);
      if (!updated.rowCount) throw new ConflictException('Tài khoản đã được xác minh.');
      await store.upsertIdentity(db, { accountId: principal.accountId, tenantId: tenant.id, provider: 'phone', subject: otp.phone, verified: true });
      await store.audit(db, { actorType: 'customer', actorId: principal.accountId, action: 'customer.upgrade', targetType: 'customer', targetId: principal.accountId, detail: { proof: 'phone' }, ip: clientIp(context.ip) });
    });
    await this.platform.link(identity.id, tenant.id, principal.accountId);
    const refreshToken = `${IDENTITY_REFRESH_PREFIX}.${randomToken(32)}`;
    const sessionId = await this.platform.insertIdentitySession({ identityId: identity.id, refreshHash: sha256(refreshToken), userAgent: context.userAgent, ipHash: this.otp.hashIp(context.ip), ip: clientIp(context.ip), platform: body?.platform === 'android' || body?.platform === 'ios' ? body.platform : 'web', ttlDays: SESSION_DAYS });
    await this.platform.audit(identity.id, 'identity.upgrade', { tenantId: tenant.id }, clientIp(context.ip));
    const row = (await this.platform.identityById(identity.id)) as IdentityRow;
    const tenantSession = await this.issueTenantSession(row, tenant, principal.accountId, sessionId, context, null, 'otp');
    // Phiên vãng lai cũ không còn cần (thẻ mới đã gắn danh tính).
    await this.databases.transaction(tenant.id, async (db) => store.revokeSession(db, principal.sessionId, principal.accountId));
    return this.identityResponse(row, sessionId, refreshToken, null, tenantSession);
  }

  /** Đổi refresh token danh tính lấy thẻ mới (xoay vòng). Dùng lại refresh cũ = nghi bị đánh cắp: thu hồi cả phiên và các thẻ con. */
  async refreshIdentity(refreshToken: unknown, context?: OtpRequestContext): Promise<IssuedIdentity> {
    const token = typeof refreshToken === 'string' ? refreshToken : '';
    if (!token.startsWith(`${IDENTITY_REFRESH_PREFIX}.`)) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    const oldHash = sha256(token);
    const found = await this.platform.identitySessionByRefresh(oldHash);
    if (!found) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    if (found.reused || !found.live) {
      if (found.reused) await this.revokeIdentitySessionTree(found.identity_id, found.id);
      throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    }
    const identity = await this.platform.identityById(found.identity_id);
    const next = `${IDENTITY_REFRESH_PREFIX}.${randomToken(32)}`;
    if (!identity || identity.status !== 'active' || !(await this.platform.rotateIdentityRefresh(found.id, oldHash, sha256(next), SESSION_DAYS, clientIp(context?.ip)))) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    return this.identityResponse(identity, found.id, next, null, null);
  }

  /** Làm mới thẻ theo tenant (xoay vòng). Dùng lại refresh cũ thì thu hồi phiên của tenant đó. */
  async refresh(refreshToken: unknown, context: OtpRequestContext): Promise<IssuedSession> {
    const parts = typeof refreshToken === 'string' ? refreshToken.split('.') : [];
    if (parts.length !== 3 || parts[0] !== TENANT_REFRESH_PREFIX || !UUID.test(parts[1])) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    const tenant = await this.platform.tenantById(parts[1].toLowerCase());
    if (!tenant) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    await this.assertFeatureOn(tenant.id);
    const oldHash = sha256(refreshToken as string);
    const next = `${TENANT_REFRESH_PREFIX}.${tenant.id}.${randomToken(32)}`;
    // Hạn phiên trượt theo loại khách: vãng lai theo cấu hình "nhớ phiên khách vãng lai", đã xác minh SESSION_DAYS.
    const settings = await this.otp.settingsFor(tenant.id);
    const outcome = await this.databases.transaction(tenant.id, async (db) => {
      const found = await store.sessionByRefresh(db, oldHash);
      if (!found) return null;
      if (found.reused || !found.live) {
        if (found.reused) {
          await store.revokeSession(db, found.id);
          await store.audit(db, { actorType: 'customer', actorId: found.account_id, action: 'session.refresh-reuse', targetType: 'session', targetId: found.id, ip: clientIp(context.ip) });
        }
        return null;
      }
      const account = await db.query<{ display_name: string; status: string; verification: 'guest' | 'verified' }>(`SELECT display_name, status, verification FROM connect_schema.customer_accounts WHERE id = $1`, [found.account_id]);
      if (account.rows[0]?.status !== 'active') return null;
      const days = account.rows[0].verification === 'guest' ? settings.guestSessionDays : SESSION_DAYS;
      if (!(await store.rotateRefresh(db, found.id, oldHash, sha256(next), days, clientIp(context.ip)))) return null;
      const phone = await store.accountPhone(db, found.account_id);
      return { accountId: found.account_id, sessionId: found.id, displayName: account.rows[0].display_name, contact: phone ? maskPhone(phone) : '', verification: account.rows[0].verification, days };
    });
    if (!outcome) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    void context;
    // Cookie refresh (web) sống đúng bằng hạn phiên vừa trượt (khách vãng lai không bị cắt còn 30 ngày).
    return this.issueTenant(tenant, outcome.accountId, outcome.displayName, outcome.contact, outcome.sessionId, next, null, outcome.verification, outcome.days);
  }

  /**
   * Nhật ký truy cập (NĐ 147/2024): đăng nhập vào MỘT doanh nghiệp. Ghi sau giao dịch tạo phiên; lỗi không làm hỏng đăng nhập (nhịp dọn định kỳ bù dòng thiếu).
   * `identityId` vắng thì tra ở DB tenant (khách vào nhanh kiểu cũ: null).
   */
  private async logCompanyLogin(tenantId: string, accountId: string, identityId: string | null | undefined, sessionId: string, context: OtpRequestContext, platform: string, source: string): Promise<void> {
    try {
      const identity =
        identityId !== undefined
          ? identityId
          : ((await (await this.databases.pool(tenantId)).query<{ identity_id: string | null }>(`SELECT identity_id FROM connect_schema.customer_accounts WHERE id = $1`, [accountId])).rows[0]?.identity_id ?? null);
      await this.platform.accessLog?.record({ scope: 'company', event: 'login', identityId: identity, tenantId, accountId, sessionId, platform, userAgent: context.userAgent, ip: clientIp(context.ip), reason: source });
    } catch {
      /* nhật ký bù ở nhịp dọn */
    }
  }

  /** Đăng xuất khỏi MỘT doanh nghiệp (thu hồi thẻ theo tenant). Nhật ký truy cập ghi TRƯỚC khi thu hồi để giữ IP/thiết bị lúc đăng xuất. */
  async logout(principal: CustomerPrincipal, context?: OtpRequestContext): Promise<void> {
    const db0 = await this.databases.pool(principal.tenantId);
    const row = (await db0.query<{ identity_id: string | null; platform: string; user_agent: string }>(
      `SELECT a.identity_id, s.platform, s.user_agent FROM connect_schema.customer_sessions s JOIN connect_schema.customer_accounts a ON a.id = s.account_id WHERE s.id = $1`,
      [principal.sessionId],
    )).rows[0];
    await this.platform.accessLog?.record({
      scope: 'company', event: 'logout', identityId: row?.identity_id ?? null, tenantId: principal.tenantId, accountId: principal.accountId, sessionId: principal.sessionId,
      platform: row?.platform ?? 'web', userAgent: context?.userAgent ?? row?.user_agent ?? '', ip: clientIp(context?.ip), reason: 'user',
    });
    await this.databases.transaction(principal.tenantId, async (db) => {
      await store.revokeSession(db, principal.sessionId, principal.accountId);
      await store.audit(db, { actorType: 'customer', actorId: principal.accountId, action: 'customer.logout', targetType: 'session', targetId: principal.sessionId, ip: clientIp(context?.ip) });
    });
  }

  /** Đăng xuất danh tính: thu hồi phiên danh tính và MỌI thẻ theo tenant sinh ra từ phiên đó (các phiên con được ghi "thu hồi" ở nhịp dọn). */
  async logoutIdentity(identity: IdentityPrincipal, context?: OtpRequestContext): Promise<void> {
    const platform = await this.platform.identitySessionPlatform(identity.sessionId).catch(() => 'web');
    await this.platform.accessLog?.record({ scope: 'account', event: 'logout', identityId: identity.identityId, sessionId: identity.sessionId, platform, userAgent: context?.userAgent ?? '', ip: clientIp(context?.ip), reason: 'user' });
    await this.revokeIdentitySessionTree(identity.identityId, identity.sessionId);
    await this.platform.audit(identity.identityId, 'identity.logout', { sessionId: identity.sessionId }, clientIp(context?.ip));
  }

  private async revokeIdentitySessionTree(identityId: string, sessionId: string): Promise<void> {
    await this.platform.revokeIdentitySession(sessionId);
    for (const m of await this.platform.memberships(identityId)) {
      await this.databases.transaction(m.tenant_id, async (db) => store.revokeSessionsOfIdentitySession(db, sessionId)).catch(() => undefined);
    }
  }

  /* ------------------------------ Đổi số điện thoại, xoá danh tính ------------------------------ */

  /**
   * Đổi số: cần HAI mã, một gửi tới SỐ MỚI (chứng minh sở hữu số mới) và một gửi tới SỐ CŨ (chứng minh chủ danh tính đồng ý), nên kẻ chiếm được phiên không tự đổi số được.
   * Phản hồi mang `requestId` (số mới) và `oldRequestId` (số cũ); cả hai đều phải được nhập ở bước xác nhận.
   */
  async requestPhoneChange(identity: IdentityPrincipal, phone: unknown, context: OtpRequestContext, captchaToken?: unknown): Promise<RequestOtpResult & { oldRequestId?: string }> {
    const row = await this.activeIdentity(identity);
    const fresh = await this.otp.requestForIdentity(row, 'change_phone', phone, context, captchaToken);
    const old = await this.otp.requestForIdentity(row, 'change_phone_old', undefined, context, captchaToken);
    return { ...fresh, oldRequestId: old.requestId };
  }

  async verifyPhoneChange(identity: IdentityPrincipal, body: { requestId?: unknown; code?: unknown; oldRequestId?: unknown; oldCode?: unknown }, context: OtpRequestContext): Promise<IdentityProfile> {
    const row = await this.activeIdentity(identity);
    // Mã gửi tới SỐ CŨ phải đúng trước (và chỉ khi đó mã số mới mới được tính).
    const oldOtp = await this.otp.check(body?.oldRequestId, body?.oldCode, 'change_phone_old', context, row.id);
    const otp = await this.otp.check(body?.requestId, body?.code, 'change_phone', context, row.id);
    if (!(await this.platform.markOtpVerified(oldOtp.id))) throw genericOtpFailure();
    const newPhone = normalizePhone(otp.phone);
    if (!newPhone) throw genericOtpFailure();
    if (!(await this.platform.markOtpVerified(otp.id))) throw genericOtpFailure();
    try {
      await this.platform.updatePhone(row.id, newPhone, this.otp.hashPhone(newPhone));
    } catch {
      throw genericOtpFailure();
    }
    for (const m of await this.platform.memberships(row.id)) {
      await this.databases
        .transaction(m.tenant_id, async (db) => {
          await db.query(`UPDATE connect_schema.customer_identities SET subject = $2, verified_at = now() WHERE account_id = $1 AND provider = 'phone'`, [m.customer_account_id, newPhone]);
          await store.audit(db, { actorType: 'customer', actorId: m.customer_account_id, action: 'customer.phone-change' });
        })
        .catch(() => undefined);
    }
    await this.platform.audit(row.id, 'identity.phone-change', {}, clientIp(context.ip));
    return this.profileOf((await this.platform.identityById(row.id)) as IdentityRow);
  }

  async requestDelete(identity: IdentityPrincipal, context: OtpRequestContext, captchaToken?: unknown): Promise<RequestOtpResult> {
    return this.otp.requestForIdentity(await this.activeIdentity(identity), 'delete', undefined, context, captchaToken);
  }

  /** Xoá danh tính: tài khoản ở các doanh nghiệp chuyển "đã rời" (dữ liệu hội thoại của doanh nghiệp được giữ), mọi phiên bị thu hồi. */
  async verifyDelete(identity: IdentityPrincipal, body: { requestId?: unknown; code?: unknown }, context: OtpRequestContext): Promise<void> {
    const row = await this.activeIdentity(identity);
    const otp = await this.otp.check(body?.requestId, body?.code, 'delete', context, row.id);
    if (!(await this.platform.markOtpVerified(otp.id))) throw genericOtpFailure();
    const memberships = await this.platform.memberships(row.id);
    await this.platform.markIdentityLeft(row.id);
    await this.platform.revokeAllIdentitySessions(row.id);
    for (const m of memberships) {
      await this.databases
        .transaction(m.tenant_id, async (db) => {
          await store.revokeAccountSessions(db, m.customer_account_id);
          await db.query(`UPDATE connect_schema.customer_accounts SET status = 'left', updated_at = now() WHERE id = $1 AND identity_id = $2`, [m.customer_account_id, row.id]);
          await store.audit(db, { actorType: 'customer', actorId: m.customer_account_id, action: 'customer.left' });
        })
        .catch(() => undefined);
    }
    await this.platform.audit(row.id, 'identity.delete', {}, clientIp(context.ip));
  }

  private async activeIdentity(identity: IdentityPrincipal): Promise<IdentityRow> {
    const row = await this.platform.identityById(identity.identityId);
    if (!row || row.status !== 'active') throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    return row;
  }

  /* ------------------------------------ Nhận diện khách ------------------------------------ */

  /** Tính năng Connect bật cho tenant (cache 30 giây). Tắt thì cổng khách không phục vụ ai kể cả khách đã có phiên. */
  async assertFeatureOn(tenantId: string): Promise<void> {
    const cached = this.featureCache.get(tenantId);
    const now = Date.now();
    if (cached && now - cached.at < FEATURE_TTL_MS) {
      if (!cached.enabled) throw new NotFoundException('Không tìm thấy doanh nghiệp.');
      return;
    }
    let enabled = true;
    try {
      await this.limits.assertFeature(tenantId, CONNECT_FEATURE_KEY);
    } catch {
      enabled = false;
    }
    this.featureCache.set(tenantId, { enabled, at: now });
    if (!enabled) throw new NotFoundException('Không tìm thấy doanh nghiệp.');
  }

  /** Phiên khách còn sống (cho socket khách xác thực lại). Không phát lỗi: tính năng tắt hay lỗi DB đều coi là hết. */
  async sessionAlive(tenantId: string, accountId: string, sessionId: string): Promise<boolean> {
    try {
      await this.assertFeatureOn(tenantId);
      const session = await store.liveSession(await this.databases.pool(tenantId), sessionId, accountId);
      // Phiên chưa gắn tài khoản không nhận realtime (cũng không gọi được API chat): phải đặt mật khẩu trước.
      if (!session) return false;
      if (this.options.legacyGuestEntry === true) return true;
      return session.identity_id !== null && (await this.identityHasPassword(session.identity_id));
    } catch {
      return false;
    }
  }

  /** Tài khoản khách của phiên doanh nghiệp đã gắn tài khoản chung (`identity_id`) chưa, và tài khoản đó đã có mật khẩu chưa (chưa gắn: false). */
  async accountState(principal: CustomerPrincipal): Promise<{ hasAccount: boolean; hasPassword: boolean }> {
    const row = (await (await this.databases.pool(principal.tenantId)).query<{ identity_id: string | null }>(`SELECT identity_id FROM connect_schema.customer_accounts WHERE id = $1`, [principal.accountId])).rows[0];
    if (!row?.identity_id) return { hasAccount: false, hasPassword: false };
    return { hasAccount: true, hasPassword: await this.identityHasPassword(row.identity_id) };
  }

  async hasAccount(principal: CustomerPrincipal): Promise<boolean> {
    return (await this.accountState(principal)).hasAccount;
  }

  /** Khách theo TENANT từ thẻ (Bearer `cx1.` hoặc cookie `ep_connect`). Thẻ danh tính, thẻ nhân viên hay thẻ lạ đều bị từ chối. */
  async principal(request: Request): Promise<CustomerPrincipal> {
    // Cầu nối tài khoản ERP (`/api/platform/v1/connect/partner/<mã-dn>/...`): `ConnectPartnerRouter` đã xác thực NHÂN VIÊN và dựng principal của doanh nghiệp đó ở máy chủ
    // (phiên khách thật trong DB của doanh nghiệp). Đường cầu nối KHÔNG BAO GIỜ nhận thẻ khách của client.
    const bridged = partnerPrincipalOf(request);
    if (bridged) return bridged;
    if (isPartnerUrl(request.originalUrl)) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    const cookie = request.cookies?.[CUSTOMER_ACCESS_COOKIE] as string | undefined;
    const claims = this.tokens.verify(customerTokenFrom(request.headers.authorization, cookie));
    if (!claims) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    await this.assertFeatureOn(claims.tenantId);
    // Thẻ của VÙNG CÁ NHÂN (phần W7) chỉ dùng được ở lõi chat và route `personal/*`: mọi route của doanh nghiệp (đồng nghiệp, đơn hàng, CRM...) từ chối.
    if (!personalRouteAllowed(connectRoutePath(request.originalUrl ?? request.url)) && (await isPersonalTenant(claims.tenantId))) {
      throw new HttpException({ statusCode: 403, code: CONNECT_PERSONAL_ERRORS.wrongSpace, message: 'Thẻ của vùng Cá nhân không dùng được cho doanh nghiệp.' }, 403);
    }
    const db = await this.databases.pool(claims.tenantId);
    const session = await store.liveSession(db, claims.sessionId, claims.accountId);
    if (!session || session.tenant_id !== claims.tenantId) {
      // Doanh nghiệp đã khoá tài khoản (kiểm duyệt): báo ngắn "Tài khoản đã bị khoá" thay cho "phiên hết hạn".
      if (await store.accountBlocked(db, claims.accountId).catch(() => false)) throw ConnectAuthService.accountLocked();
      throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    }
    // Khách vào nhanh kiểu cũ (chưa có tài khoản số + mật khẩu): chỉ còn vài route để đặt mật khẩu; chat và mọi dữ liệu khác bị chặn ở máy chủ cho tới khi nhận tài khoản.
    // Tài khoản đã gắn nhưng chưa có mật khẩu (vd. danh tính tạo qua OTP cũ): cũng chặn như trên cho tới khi đặt mật khẩu.
    if (!this.options.legacyGuestEntry && !unlinkedSessionRouteAllowed(connectRoutePath(request.originalUrl ?? request.url))) {
      if (session.identity_id === null) throw ConnectAuthService.accountRequired();
      if (!(await this.identityHasPassword(session.identity_id))) throw ConnectAuthService.passwordRequired();
    }
    void store.touchAccount(db, claims.accountId).catch(() => undefined);
    return { kind: 'customer', tenantId: claims.tenantId, accountId: claims.accountId, sessionId: claims.sessionId, displayName: session.display_name };
  }

  /** Danh tính từ thẻ (Bearer `cid1.` hoặc cookie `ep_connect_id`). Thẻ này KHÔNG đọc được dữ liệu của bất kỳ tenant nào. */
  async identityPrincipal(request: Request): Promise<IdentityPrincipal> {
    if (partnerPrincipalOf(request) || isPartnerUrl(request.originalUrl)) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    const cookie = request.cookies?.[IDENTITY_ACCESS_COOKIE] as string | undefined;
    const claims = this.identityTokens.verify(identityTokenFrom(request.headers.authorization, cookie));
    if (!claims) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    const identity = await this.platform.liveIdentitySession(claims.sessionId, claims.identityId);
    if (!identity) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    return { kind: 'customer-identity', identityId: identity.id, sessionId: claims.sessionId, displayName: identity.display_name };
  }

  /** Request ghi dùng cookie phải kèm `x-connect-csrf` khớp cookie `ep_connect_csrf`; Bearer (app) miễn. */
  requireCsrf(request: Request): void {
    // Cầu nối tài khoản ERP: chống giả mạo của NHÂN VIÊN (`x-csrf-token`) đã kiểm ở `ConnectPartnerRouter` cho mọi request ghi.
    if (partnerPrincipalOf(request)) return;
    const authorization = request.headers.authorization;
    if (authorization?.startsWith('Bearer ') && authorization.slice(7).trim().length > 0) return;
    const header = request.headers[CUSTOMER_CSRF_HEADER];
    const value = Array.isArray(header) ? header[0] : header;
    const cookie = request.cookies?.[CUSTOMER_CSRF_COOKIE] as string | undefined;
    if (!value || !cookie) throw new ForbiddenException('Thiếu mã chống giả mạo yêu cầu.');
    const a = Buffer.from(value);
    const b = Buffer.from(cookie);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ForbiddenException('Mã chống giả mạo yêu cầu không hợp lệ.');
  }

  newCsrf(): string {
    return randomBytes(24).toString('base64url');
  }

  newId(): string {
    return randomUUID();
  }

  /** Đăng ký thiết bị nhận đẩy / liệt kê phiên danh tính (cho trang "Thiết bị đăng nhập"). */
  async identitySessions(identity: IdentityPrincipal) {
    const rows = await this.platform.identitySessions(identity.identityId);
    return rows.map((r) => ({ id: r.id, platform: r.platform, userAgent: r.user_agent, createdAt: store.iso(r.created_at) as string, lastUsedAt: store.iso(r.last_used_at) as string, current: r.id === identity.sessionId }));
  }
}
