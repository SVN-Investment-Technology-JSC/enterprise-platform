import { randomBytes, randomUUID } from 'node:crypto';
import {
  CONNECT_FEATURE_KEY,
  CONNECT_LIMIT_CUSTOMERS,
  CUSTOMER_ACCESS_COOKIE,
  CUSTOMER_CSRF_COOKIE,
  CUSTOMER_CSRF_HEADER,
  CONNECT_PERMISSIONS,
  cleanDisplayName,
  maskPhone,
  type ConnectPortalInfo,
  type CustomerProfile,
  type CustomerSessionResponse,
  type VerifyOtpBody,
} from '@enterprise-platform/contracts-connect';
import { ForbiddenException, HttpException, HttpStatus, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { timingSafeEqual } from 'node:crypto';
import type { ConnectPlatformStore } from './connect-platform-store.js';
import type { ConnectDatabases, ConnectLimits, CustomerPrincipal } from './connect-deps.js';
import { writeCustomerRegistered, writeChanged } from './connect-events.js';
import type { ConnectOtpService, OtpRequestContext } from './connect-otp.service.js';
import { genericOtpFailure } from './connect-otp.service.js';
import * as store from './connect-store.js';
import { randomToken, sha256 } from './connect-store.js';
import { CustomerTokens, customerTokenFrom } from './customer-tokens.js';

const REFRESH_PREFIX = 'rt1';
export const SESSION_DAYS = 30;
const FEATURE_TTL_MS = 30_000;

export interface IssuedSession {
  readonly response: CustomerSessionResponse;
  /** Refresh token gốc: chỉ để đặt cookie hoặc trả cho app (Bearer); không bao giờ ghi log. */
  readonly refreshToken: string;
  readonly accessToken: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Đăng nhập, phiên và nhận diện KHÁCH. Thẻ khách là loại principal riêng (`kind: 'customer'`): không dùng chung khoá, audience hay cookie
 * với nhân viên; mọi guard của nhân viên chỉ chấp nhận JWT RS256 của Platform nên thẻ này không bao giờ qua được (có test duyệt).
 * Tenant lấy từ thẻ (đã ký) và từ tên miền doanh nghiệp lúc đăng nhập, không bao giờ từ tham số `tenant_id` do client gửi.
 */
export class ConnectAuthService {
  private readonly featureCache = new Map<string, { readonly enabled: boolean; readonly at: number }>();

  constructor(
    private readonly databases: ConnectDatabases,
    private readonly platform: ConnectPlatformStore,
    private readonly limits: ConnectLimits,
    private readonly otp: ConnectOtpService,
    private readonly tokens: CustomerTokens,
    private readonly siteKey: string | null,
  ) {}

  async portal(tenantCode: unknown, invitationCode?: unknown): Promise<ConnectPortalInfo> {
    const tenant = await this.otp.tenantOrThrow(tenantCode);
    const settings = await this.otp.settingsFor(tenant.id);
    let invitation: ConnectPortalInfo['invitation'] = null;
    if (typeof invitationCode === 'string' && invitationCode.trim()) {
      const row = await store.usableInvitation(await this.databases.pool(tenant.id), sha256(invitationCode.trim()));
      if (row) invitation = { kind: row.kind, label: row.label };
    }
    return {
      tenantCode: tenant.slug,
      tenantName: tenant.name,
      logoUrl: null,
      channels: { zalo: settings.zaloEnabled, email: settings.emailEnabled },
      invitation,
    };
  }

  get captchaSiteKey(): string | null {
    return this.siteKey;
  }

  /* ------------------------------- Đăng nhập ------------------------------- */

  async verify(body: VerifyOtpBody, context: OtpRequestContext): Promise<IssuedSession> {
    const tenant = await this.otp.tenantOrThrow(body?.tenantCode);
    const otp = await this.otp.check(tenant.id, body?.requestId, body?.code, context);
    const displayName = cleanDisplayName(body?.displayName);
    const platformName = typeof body?.platform === 'string' && ['web', 'android', 'ios'].includes(body.platform) ? body.platform : 'web';
    const proofKind = otp.channel === 'email' ? 'email' : 'phone';

    // Tài khoản mới chỉ tạo được khi còn suất khách theo hạn mức của tenant (đã chứng minh sở hữu số điện thoại/email rồi mới báo lỗi này).
    const existing = await store.findAccountByIdentity(await this.databases.pool(tenant.id), 'phone', otp.phone);
    if (!existing) {
      try {
        await this.limits.assertWithin(tenant.id, CONNECT_LIMIT_CUSTOMERS, 1);
      } catch (error) {
        if (error instanceof HttpException && error.getStatus() === 402) throw new ForbiddenException('Doanh nghiệp đã đạt số khách tối đa. Vui lòng liên hệ doanh nghiệp.');
        throw error;
      }
    }

    const refreshSecret = randomToken(32);
    const refreshToken = `${REFRESH_PREFIX}.${tenant.id}.${refreshSecret}`;
    const ipHash = this.otp.hashIp(context.ip);
    const result = await this.databases.transaction(tenant.id, async (db) => {
      let account = await store.findAccountByIdentity(db, 'phone', otp.phone);
      const invitation = otp.invitation_id ? await store.invitationById(db, otp.invitation_id) : null;
      let joinedConversationId: string | null = null;
      let created = false;
      if (account) {
        if (account.status !== 'active') throw genericOtpFailure();
        if (proofKind === 'email') {
          // Mã tới email chỉ chứng minh sở hữu email: chỉ vào được tài khoản có đúng email đã xác minh.
          const verified = await store.accountVerifiedEmail(db, account.id);
          if (!verified || verified !== otp.email) throw genericOtpFailure();
        }
      } else {
        if (!invitation || (invitation.kind !== 'tenant' && invitation.kind !== 'group')) throw genericOtpFailure();
        if (!displayName) throw new HttpException({ statusCode: 422, code: 'DISPLAY_NAME_REQUIRED', message: 'Vui lòng nhập tên hiển thị của bạn.' }, HttpStatus.UNPROCESSABLE_ENTITY);
        created = true;
      }
      if (!(await store.markOtpVerified(db, otp.id))) throw genericOtpFailure();
      if (!account) {
        const inserted = await store.insertAccount(db, { tenantId: tenant.id, displayName, invitationId: invitation?.id ?? null });
        account = { ...inserted, identity_verified: false };
      }
      await store.upsertIdentity(db, { accountId: account.id, tenantId: tenant.id, provider: 'phone', subject: otp.phone, verified: proofKind === 'phone' });
      if (proofKind === 'email' && otp.email) await store.upsertIdentity(db, { accountId: account.id, tenantId: tenant.id, provider: 'email', subject: otp.email, verified: true });
      const direct = await store.ensureDirectConversation(db, account.id, invitation?.assigned_user_id ?? null);
      if (invitation) {
        const redeemed = await store.redeemInvitation(db, invitation.id, account.id);
        if (redeemed === 'unusable' && created) throw genericOtpFailure();
        if (invitation.kind === 'group' && invitation.group_conversation_id && (redeemed !== 'unusable')) {
          const group = await store.conversationById(db, invitation.group_conversation_id);
          if (group?.kind === 'group') {
            await store.addParticipant(db, group.id, 'customer', account.id);
            joinedConversationId = group.id;
            await writeChanged(db, tenant.id, { conversationId: group.id, change: 'members', actorType: 'customer', actorId: account.id, customerRecipientIds: [] });
          }
        } else if (invitation.kind === 'tenant') joinedConversationId = direct.id;
      }
      if (direct.created) {
        await writeCustomerRegistered(db, tenant.id, {
          customerId: account.id, displayName: account.display_name, conversationId: direct.id, assigneeUserId: invitation?.assigned_user_id ?? null,
          deepLink: `/chat?tab=customers&conversation=${direct.id}`, recipientPermissions: invitation?.assigned_user_id ? [] : [CONNECT_PERMISSIONS.inboxView],
        });
      }
      await store.audit(db, { actorType: 'customer', actorId: account.id, action: created ? 'customer.register' : 'customer.login', targetType: 'customer', targetId: account.id, detail: { channel: otp.channel, invitationId: invitation?.id ?? null } });
      const sessionId = await store.insertSession(db, {
        accountId: account.id, tenantId: tenant.id, refreshHash: sha256(refreshToken), userAgent: context.userAgent, ipHash, platform: platformName, ttlDays: SESSION_DAYS,
      });
      return { account, sessionId, joinedConversationId };
    });

    return this.issue(tenant, result.account.id, result.account.display_name, otp.phone, result.sessionId, refreshToken, result.joinedConversationId);
  }

  private issue(
    tenant: { id: string; slug: string; name: string },
    accountId: string,
    displayName: string,
    phone: string,
    sessionId: string,
    refreshToken: string,
    joinedConversationId: string | null,
  ): IssuedSession {
    const { token, claims } = this.tokens.issue({ tenantId: tenant.id, accountId, sessionId });
    const profile: CustomerProfile = {
      id: accountId, displayName, tenantCode: tenant.slug, tenantName: tenant.name, logoUrl: null, phoneMasked: maskPhone(phone),
    };
    return {
      accessToken: token,
      refreshToken,
      response: { profile, csrfToken: randomToken(24), accessExpiresAt: new Date(claims.expiresAt).toISOString(), joinedConversationId },
    };
  }

  /** Đổi refresh token lấy thẻ mới (xoay vòng). Dùng lại refresh token cũ = nghi bị đánh cắp: thu hồi cả phiên. */
  async refresh(refreshToken: unknown, context: OtpRequestContext): Promise<IssuedSession> {
    const parts = typeof refreshToken === 'string' ? refreshToken.split('.') : [];
    if (parts.length !== 3 || parts[0] !== REFRESH_PREFIX || !UUID.test(parts[1])) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    const tenant = await this.platform.tenantById(parts[1].toLowerCase());
    if (!tenant) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    await this.assertFeatureOn(tenant.id);
    const oldHash = sha256(refreshToken as string);
    const next = `${REFRESH_PREFIX}.${tenant.id}.${randomToken(32)}`;
    const outcome = await this.databases.transaction(tenant.id, async (db) => {
      const found = await store.sessionByRefresh(db, oldHash);
      if (!found) return null;
      if (found.reused || !found.live) {
        if (found.reused) {
          await store.revokeSession(db, found.id);
          await store.audit(db, { actorType: 'customer', actorId: found.account_id, action: 'session.refresh-reuse', targetType: 'session', targetId: found.id });
        }
        return null;
      }
      const account = await db.query<{ display_name: string; status: string }>(`SELECT display_name, status FROM connect_schema.customer_accounts WHERE id = $1`, [found.account_id]);
      if (account.rows[0]?.status !== 'active') return null;
      if (!(await store.rotateRefresh(db, found.id, oldHash, sha256(next)))) return null;
      return { accountId: found.account_id, sessionId: found.id, displayName: account.rows[0].display_name, phone: await store.accountPhone(db, found.account_id) };
    });
    if (!outcome) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    void context;
    return this.issue(tenant, outcome.accountId, outcome.displayName, outcome.phone, outcome.sessionId, next, null);
  }

  async logout(principal: CustomerPrincipal): Promise<void> {
    await this.databases.transaction(principal.tenantId, async (db) => {
      await store.revokeSession(db, principal.sessionId, principal.accountId);
      await store.audit(db, { actorType: 'customer', actorId: principal.accountId, action: 'customer.logout', targetType: 'session', targetId: principal.sessionId });
    });
  }

  /* ------------------------------ Nhận diện khách ------------------------------ */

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

  /** Khách đang đăng nhập từ thẻ (Bearer `cx1.` hoặc cookie `ep_connect`). Thẻ nhân viên hay thẻ lạ đều bị từ chối. */
  async principal(request: Request): Promise<CustomerPrincipal> {
    const cookie = request.cookies?.[CUSTOMER_ACCESS_COOKIE] as string | undefined;
    const token = customerTokenFrom(request.headers.authorization, cookie);
    const claims = this.tokens.verify(token);
    if (!claims) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    await this.assertFeatureOn(claims.tenantId);
    const db = await this.databases.pool(claims.tenantId);
    const session = await store.liveSession(db, claims.sessionId, claims.accountId);
    if (!session || session.tenant_id !== claims.tenantId) throw new UnauthorizedException('Phiên đã hết hạn. Vui lòng đăng nhập lại.');
    void store.touchAccount(db, claims.accountId).catch(() => undefined);
    return { kind: 'customer', tenantId: claims.tenantId, accountId: claims.accountId, sessionId: claims.sessionId, displayName: session.display_name };
  }

  /** Request ghi dùng cookie phải kèm `x-connect-csrf` khớp cookie `ep_connect_csrf`; Bearer (app) miễn. */
  requireCsrf(request: Request): void {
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
}
