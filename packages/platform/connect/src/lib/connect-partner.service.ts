import {
  CONNECT_ALIAS_MAX_LENGTH,
  CONNECT_FEATURE_KEY,
  CONNECT_PARTNER_ERRORS,
  CONNECT_PARTNER_MAX_TENANTS,
  isPersonalSpaceCode,
  normalizeInviteVia,
  type PartnerConversation,
  type PartnerConversationsResponse,
  type PartnerInvitePreview,
  type PartnerJoinBody,
  type PartnerJoinResponse,
  type PartnerRoom,
  type PartnerTenant,
} from '@enterprise-platform/contracts-connect';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { BadRequestException, ForbiddenException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import type { ConnectAccountService } from './connect-account.service.js';
import type { ConnectAccountStore } from './connect-account-store.js';
import { ConnectAuthService } from './connect-auth.service.js';
import type { ConnectCustomerService } from './connect-customer.service.js';
import type { ConnectDatabases, ConnectLimits, CustomerPrincipal } from './connect-deps.js';
import type { ConnectErpLinks } from './connect-erp-links.js';
import { asInviteShortCode } from './connect-invite-codes.js';
import { directOf } from './connect-invite-trace.js';
import { clientIp, type ConnectOtpService, type OtpRequestContext } from './connect-otp.service.js';
import type { ConnectPlatformStore, TenantRef } from './connect-platform-store.js';
import * as store from './connect-store.js';
import { randomToken, sha256 } from './connect-store.js';

/** Người dùng ERP đang gọi cầu nối (công ty A). */
export interface PartnerStaff {
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly userId: string;
  readonly displayName: string;
}

/** Phiên khách do cầu nối tạo ở DB của doanh nghiệp B: không có thẻ nào được cấp ra ngoài (refresh là chuỗi ngẫu nhiên bỏ đi), không hết hạn theo thời gian thực tế. */
const BRIDGE_SESSION_DAYS = 3650;
/** Tên mặc định khi ERP không có họ tên: không dùng để ghi đè tên khách. */
const ERP_FALLBACK_NAME = 'Người dùng ERP';
export const bridgeUserAgent = (tenantSlug: string): string => `SVN ERP (${tenantSlug})`.slice(0, 300);

const partnerError = (status: HttpStatus, code: string, message: string) => new HttpException({ statusCode: status, code, message }, status);
const notMember = () => new NotFoundException('Bạn chưa là khách của doanh nghiệp này.');

/**
 * CẦU NỐI "nhân viên ERP của công ty A là khách của công ty B" bằng chính tài khoản ERP (docs/connect-tai-khoan-erp.md).
 *  - Danh tính khách của người dùng ERP: `connect_identity_erp_links` (DB nền tảng) → `connect_identities` (không số, không mật khẩu, tên ERP).
 *  - Vào B bằng lời mời: dùng ĐÚNG luồng vào doanh nghiệp của tài khoản chung (`ConnectAccountService.joinCompany`: link cá nhân/chung/nhóm/đồng nghiệp, duyệt, vết người mời).
 *  - Mỗi request: dựng `CustomerPrincipal` của B ở MÁY CHỦ từ thẻ nhân viên + liên kết, gắn với một phiên khách THẬT trong DB của B (cùng kiểm phiên, khoá, quyền cổng như
 *    mọi khách). Tenant B lấy theo mã doanh nghiệp trên đường dẫn và chỉ được dùng khi chính người dùng ERP này là khách ở đó; client không bao giờ cầm thẻ của B.
 *  - Công ty của chính mình bị loại (không làm khách của chính mình); doanh nghiệp tắt Connect thì 404 như cổng khách.
 */
export class ConnectPartnerBridge {
  constructor(
    private readonly access: { authorizedPrincipal(request: Request): Promise<TenantUserPrincipal>; requireCsrf(request: Request): void },
    private readonly staffLimits: ConnectLimits,
    private readonly links: ConnectErpLinks,
    private readonly platform: ConnectPlatformStore,
    private readonly auth: ConnectAuthService,
    private readonly accounts: Pick<ConnectAccountService, 'joinCompany' | 'limitShortCode' | 'resolveInviteCode'>,
    private readonly accountStore: Pick<ConnectAccountStore, 'byId'> & Partial<Pick<ConnectAccountStore, 'updateProfile'>>,
    private readonly databases: ConnectDatabases,
    private readonly otp: Pick<ConnectOtpService, 'tenantOrThrow' | 'throttle' | 'hashIp'>,
    private readonly customers: Pick<ConnectCustomerService, 'list'>,
  ) {}

  /** Nhân viên của request (JWT RS256 của ERP; thẻ khách không bao giờ qua được). Công ty của nhân viên phải bật Khách hàng như mọi route Connect của nhân viên. */
  async staff(request: Request): Promise<PartnerStaff> {
    const principal = await this.access.authorizedPrincipal(request);
    try {
      await this.staffLimits.assertFeature(principal.tenantId, CONNECT_FEATURE_KEY);
    } catch {
      throw new ForbiddenException('Công ty chưa được bật tính năng Khách hàng (ERP Connect).');
    }
    if (!(await this.links.isReady())) throw partnerError(HttpStatus.SERVICE_UNAVAILABLE, CONNECT_PARTNER_ERRORS.notReady, 'Máy chủ chưa cập nhật CSDL cho tính năng này (platform 0043). Vui lòng thử lại sau.');
    return { tenantId: principal.tenantId, tenantSlug: principal.tenantSlug, userId: principal.userId, displayName: (principal.displayName || '').trim() || ERP_FALLBACK_NAME };
  }

  requireCsrf(request: Request): void {
    this.access.requireCsrf(request);
  }

  /** Doanh nghiệp B theo mã: phải bật Connect, không phải vùng Cá nhân, không phải công ty của chính người gọi (404 chung). */
  private async hostTenant(staff: PartnerStaff, tenantCode: unknown): Promise<TenantRef> {
    if (typeof tenantCode === 'string' && isPersonalSpaceCode(tenantCode)) throw new NotFoundException('Không tìm thấy doanh nghiệp.');
    const tenant = await this.otp.tenantOrThrow(tenantCode);
    if (tenant.id === staff.tenantId) throw new NotFoundException('Không tìm thấy doanh nghiệp.');
    return tenant;
  }

  /** `CustomerPrincipal` của B cho người dùng ERP này (dùng cho mọi route chat của cầu nối). Không có liên kết / chưa là khách của B: 404; bị B khoá: 403 `company_blocked`. */
  async principalFor(staff: PartnerStaff, tenantCode: unknown, context: OtpRequestContext): Promise<CustomerPrincipal> {
    const tenant = await this.hostTenant(staff, tenantCode);
    const link = await this.links.activeByUser(staff.tenantId, staff.userId);
    if (!link) throw notMember();
    const member = await this.platform.membership(link.identity_id, tenant.id);
    if (!member) throw notMember();
    return this.openSession(tenant, link.identity_id, member.customer_account_id, staff, context);
  }

  /**
   * Phiên khách THẬT của cầu nối ở DB của B (một phiên đang sống cho mỗi tài khoản khách, nhận ra bằng thiết bị `SVN ERP (<mã công ty A>)`): có thì dùng lại, không có
   * (lần đầu, hoặc B đã thu hồi phiên) thì tạo mới. Tài khoản bị B khoá: 403; rời/xoá: 404. Ghi nhật ký truy cập (NĐ 147) khi tạo phiên.
   */
  private async openSession(tenant: TenantRef, identityId: string, accountId: string, staff: PartnerStaff, context: OtpRequestContext): Promise<CustomerPrincipal> {
    const db = await this.databases.pool(tenant.id);
    const userAgent = bridgeUserAgent(staff.tenantSlug);
    const account = (await db.query<{ display_name: string; status: string; identity_id: string | null; created_by_user_id: string | null }>(
      `SELECT display_name, status, identity_id, created_by_user_id FROM connect_schema.customer_accounts WHERE id = $1`,
      [accountId],
    )).rows[0];
    if (!account || account.identity_id !== identityId) throw notMember();
    if (account.status === 'blocked') throw ConnectAuthService.accountLocked();
    if (account.status !== 'active') throw notMember();
    const displayName = await this.syncErpName(tenant.id, db, identityId, accountId, account, staff, clientIp(context.ip));
    const live = async (q: store.Db) => (await q.query<{ id: string }>(
      `SELECT id FROM connect_schema.customer_sessions WHERE account_id = $1 AND user_agent = $2 AND identity_session_id IS NULL AND revoked_at IS NULL AND expires_at > now()
        ORDER BY created_at DESC LIMIT 1`,
      [accountId, userAgent],
    )).rows[0]?.id ?? null;
    let sessionId = await live(db);
    if (sessionId) {
      void db.query(`UPDATE connect_schema.customer_sessions SET last_used_at = now(), last_ip = coalesce($2, last_ip) WHERE id = $1 AND last_used_at < now() - interval '1 minute'`, [sessionId, clientIp(context.ip)]).catch(() => undefined);
    } else {
      const created = await this.databases.transaction(tenant.id, async (tx) => {
        await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`connect-erp-session:${accountId}`]);
        const again = await live(tx);
        if (again) return { id: again, created: false };
        const withSource = await store.hasColumn(tx, 'customer_sessions', 'source');
        const id = await store.insertSession(tx, {
          accountId, tenantId: tenant.id, refreshHash: sha256(`erp-bridge.${randomToken(32)}`), userAgent, ipHash: this.otp.hashIp(context.ip), ip: clientIp(context.ip), platform: 'web',
          ttlDays: BRIDGE_SESSION_DAYS, identitySessionId: null, ...(withSource ? { source: 'erp' as store.SessionSource } : {}),
        });
        await store.audit(tx, { actorType: 'customer', actorId: accountId, action: 'customer.session', targetType: 'session', targetId: id, detail: { erp: true }, ip: clientIp(context.ip) });
        return { id, created: true };
      });
      sessionId = created.id;
      if (created.created) {
        await this.platform.accessLog?.record({ scope: 'company', event: 'login', identityId, tenantId: tenant.id, accountId, sessionId, platform: 'web', userAgent, ip: clientIp(context.ip), reason: 'erp' }).catch(() => undefined);
      }
    }
    void store.touchAccount(db, accountId).catch(() => undefined);
    return { kind: 'customer', tenantId: tenant.id, accountId, sessionId, displayName };
  }

  /**
   * Khách là người dùng ERP: tên mọi người ở doanh nghiệp B thấy là HỌ TÊN THẬT trên ERP của họ (cập nhật mỗi lần qua cầu nối nếu khác, kể cả khi họ đổi tên ở ERP).
   * Tên nhân viên B gõ lúc tạo sẵn khách (vd "Trinh D6", "Chị Ngọc (POSO)") không mất: thành TÊN GỢI NHỚ RIÊNG của chính nhân viên đó (như Zalo, chỉ người đó thấy),
   * trừ khi người đó đã tự đặt tên gợi nhớ khác. Danh tính khách (dùng chung mọi doanh nghiệp) cũng lấy tên ERP. Trả tên hiện tại của tài khoản.
   */
  private async syncErpName(
    tenantId: string,
    db: store.Db,
    identityId: string,
    accountId: string,
    account: { readonly display_name: string; readonly created_by_user_id: string | null },
    staff: PartnerStaff,
    ip: string | null,
  ): Promise<string> {
    const name = staff.displayName.replace(/\s+/g, ' ').trim().slice(0, 80);
    const old = (account.display_name ?? '').trim();
    if (!name || name === ERP_FALLBACK_NAME || name === old) return account.display_name;
    await this.databases.transaction(tenantId, async (tx) => {
      if (account.created_by_user_id && old && (await store.hasColumn(tx, 'conversation_prefs', 'alias'))) {
        const direct = await directOf(tx, accountId);
        if (direct) {
          await tx.query(`INSERT INTO connect_schema.conversation_prefs (conversation_id, participant_type, participant_id) VALUES ($1, 'staff', $2) ON CONFLICT DO NOTHING`, [direct.id, account.created_by_user_id]);
          await tx.query(
            `UPDATE connect_schema.conversation_prefs SET alias = $3, updated_at = now()
              WHERE conversation_id = $1 AND participant_type = 'staff' AND participant_id = $2 AND (alias IS NULL OR btrim(alias) = '')`,
            [direct.id, account.created_by_user_id, old.slice(0, CONNECT_ALIAS_MAX_LENGTH)],
          );
        }
      }
      await tx.query(`UPDATE connect_schema.customer_accounts SET display_name = $2, updated_at = now() WHERE id = $1 AND display_name IS DISTINCT FROM $2`, [accountId, name]);
      await store.audit(tx, { actorType: 'system', actorId: null, action: 'customer.erp-name', targetType: 'customer', targetId: accountId, detail: { from: old, to: name, aliasFor: account.created_by_user_id }, ip });
    });
    await this.accountStore.updateProfile?.(identityId, { displayName: name }).catch(() => undefined);
    return name;
  }

  /** Doanh nghiệp + lời mời cho hộp "Tham gia <doanh nghiệp>?" (trước khi bấm). Giới hạn theo người dùng. */
  async preview(staff: PartnerStaff, tenantCode: unknown, invitationCode: unknown, context: OtpRequestContext): Promise<PartnerInvitePreview> {
    await this.otp.throttle(`partner:preview:${staff.tenantId}:${staff.userId}`, 60, 600);
    const tenant = await this.joinTenant(staff, tenantCode);
    const info = await this.auth.portal(tenant.slug, invitationCode, context);
    const link = await this.links.activeByUser(staff.tenantId, staff.userId);
    const member = link ? Boolean(await this.platform.membership(link.identity_id, tenant.id)) : false;
    const invitation = info.invitation
      ? { kind: info.invitation.kind, label: info.invitation.label, inviterName: info.invitation.inviterName ?? null, requireApproval: info.invitation.requireApproval === true }
      : null;
    return { tenantCode: tenant.slug, tenantName: tenant.name, invitation, member, displayName: staff.displayName };
  }

  /** Doanh nghiệp của một lời mời khi NHẬN lời mời: công ty của chính mình → 409 `own_company` (giao diện báo rõ), vùng Cá nhân → 409 `personal_invite`. */
  private async joinTenant(staff: PartnerStaff, tenantCode: unknown): Promise<TenantRef> {
    if (typeof tenantCode === 'string' && isPersonalSpaceCode(tenantCode)) throw partnerError(HttpStatus.CONFLICT, CONNECT_PARTNER_ERRORS.personalInvite, 'Lời mời cá nhân không dùng được bằng tài khoản ERP.');
    const tenant = await this.otp.tenantOrThrow(tenantCode);
    if (tenant.id === staff.tenantId) throw partnerError(HttpStatus.CONFLICT, CONNECT_PARTNER_ERRORS.ownCompany, 'Đây là lời mời của chính công ty bạn.');
    return tenant;
  }

  /**
   * Nhận lời mời của doanh nghiệp B bằng tài khoản ERP: tạo/lấy liên kết + danh tính (lần đầu), vào B theo đúng loại lời mời (link cá nhân nhận đúng khách nhân viên
   * tạo sẵn; link chung/QR công ty tạo khách mới; link nhóm vào nhóm hoặc chờ duyệt; link đồng nghiệp áp quyền/CRM và chờ duyệt nếu bật). Đã là khách của B mà lời mời hết
   * hạn: vẫn mở lại hội thoại (không tạo gì mới).
   */
  async join(staff: PartnerStaff, body: PartnerJoinBody, context: OtpRequestContext): Promise<PartnerJoinResponse> {
    const code = typeof body?.invitationCode === 'string' ? body.invitationCode.trim() : '';
    if (!code || code.length > 128) throw new BadRequestException('Thiếu mã mời.');
    await this.otp.throttle(`partner:join:${staff.tenantId}:${staff.userId}`, 30, 900);
    let tenantCode: unknown = body?.tenantCode;
    if (typeof tenantCode !== 'string' || !tenantCode.trim()) {
      // Chỉ có mã gõ tay: tra doanh nghiệp theo chỉ mục mã ngắn (404 chung khi sai/hết hạn).
      if (!asInviteShortCode(code)) throw new BadRequestException('Thiếu mã doanh nghiệp.');
      const resolved = await this.accounts.resolveInviteCode(code, context);
      if (resolved.kind === 'personal_group' || resolved.kind === 'friend') throw partnerError(HttpStatus.CONFLICT, CONNECT_PARTNER_ERRORS.personalInvite, 'Lời mời cá nhân không dùng được bằng tài khoản ERP.');
      tenantCode = resolved.tenantCode;
    }
    const tenant = await this.joinTenant(staff, tenantCode);
    await this.accounts.limitShortCode(code, context, tenant.id);
    const hash = sha256(asInviteShortCode(code) ?? code);
    const db = await this.databases.pool(tenant.id);
    const invitation = await store.usableInvitation(db, hash);
    const existing = await this.links.activeByUser(staff.tenantId, staff.userId);
    const member = existing ? await this.platform.membership(existing.identity_id, tenant.id) : null;
    if (!invitation && !member) throw new NotFoundException('Lời mời không còn hiệu lực.');
    if (!invitation && member && existing) {
      const principal = await this.openSession(tenant, existing.identity_id, member.customer_account_id, staff, context);
      const direct = await directOf(db, principal.accountId);
      return { tenantCode: tenant.slug, tenantName: tenant.name, conversationId: direct?.id ?? null, directConversationId: direct?.id ?? null, pending: !direct, pendingKind: direct ? null : 'colleague', customerId: principal.accountId, created: false };
    }
    const { link, created: linkCreated } = await this.links.ensure(staff.tenantId, staff.userId, staff.displayName);
    if (linkCreated) await this.platform.audit(link.identity_id, 'identity.erp-link', { tenantId: staff.tenantId, userId: staff.userId }, clientIp(context.ip)).catch(() => undefined);
    const row = await this.accountStore.byId(link.identity_id);
    if (!row || row.status !== 'active') throw new NotFoundException('Không tìm thấy tài khoản.');
    const groupInvite = invitation?.kind === 'group';
    const joined = await this.accounts.joinCompany(row, tenant, hash, staff.displayName, normalizeInviteVia(body?.via), context);
    // Tài khoản ERP đã được ERP xác thực: không mang nhãn "khách vãng lai/chưa xác minh" (không có số điện thoại nên không có Zalo).
    await db.query(`UPDATE connect_schema.customer_accounts SET verification = 'verified', updated_at = now() WHERE id = $1 AND identity_id = $2 AND verification <> 'verified'`, [joined.accountId, link.identity_id]);
    await this.platform.audit(link.identity_id, 'account.link', { tenantId: tenant.id, via: normalizeInviteVia(body?.via), erp: true }, clientIp(context.ip)).catch(() => undefined);
    const direct = await directOf(db, joined.accountId);
    const pendingKind: PartnerJoinResponse['pendingKind'] = joined.joinedConversationId ? null : direct && groupInvite ? 'group' : 'colleague';
    // Phiên của cầu nối mở ngay (nhật ký truy cập, realtime) nếu không phải chờ duyệt đồng nghiệp.
    if (pendingKind !== 'colleague') await this.openSession(tenant, link.identity_id, joined.accountId, staff, context).catch(() => undefined);
    return {
      tenantCode: tenant.slug, tenantName: tenant.name, conversationId: joined.joinedConversationId, directConversationId: direct?.id ?? null, pending: pendingKind !== null, pendingKind,
      customerId: joined.accountId, created: joined.created,
    };
  }

  /** Doanh nghiệp mình đang là khách (đang hoạt động hai phía, Connect bật), trừ công ty của chính mình; kèm số tin chưa đọc chỉ của mình. */
  async tenants(staff: PartnerStaff): Promise<PartnerTenant[]> {
    const link = await this.links.activeByUser(staff.tenantId, staff.userId);
    if (!link) return [];
    const memberships = (await this.platform.memberships(link.identity_id)).filter((m) => m.tenant_id !== staff.tenantId).slice(0, CONNECT_PARTNER_MAX_TENANTS);
    const rows = await Promise.all(
      memberships.map(async (m): Promise<PartnerTenant | null> => {
        try {
          await this.auth.assertFeatureOn(m.tenant_id);
          const db = await this.databases.pool(m.tenant_id);
          const account = await db.query<{ status: string }>(`SELECT status FROM connect_schema.customer_accounts WHERE id = $1 AND identity_id = $2`, [m.customer_account_id, link.identity_id]);
          if (account.rows[0]?.status !== 'active') return null;
          return { tenantCode: m.slug, tenantName: m.name, logoUrl: null, unread: await store.customerUnread(db, m.customer_account_id), customerId: m.customer_account_id };
        } catch {
          return null;
        }
      }),
    );
    return rows.filter((row): row is PartnerTenant => row !== null);
  }

  /** Mọi hội thoại của mình (phía khách) ở các doanh nghiệp khác, mới nhất trước. Một doanh nghiệp lỗi thì bỏ qua doanh nghiệp đó. */
  async conversations(staff: PartnerStaff, context: OtpRequestContext): Promise<PartnerConversationsResponse> {
    const tenants = await this.tenants(staff);
    const lists = await Promise.all(
      tenants.map(async (t) => {
        try {
          const principal = await this.principalFor(staff, t.tenantCode, context);
          const { items } = await this.customers.list(principal);
          return items.map((c): PartnerConversation => ({ ...c, tenantCode: t.tenantCode, tenantName: t.tenantName, customerId: principal.accountId }));
        } catch {
          return [];
        }
      }),
    );
    const at = (c: PartnerConversation) => Date.parse(c.lastMessageAt ?? c.createdAt) || 0;
    const items = lists.flat().sort((a, b) => at(b) - at(a));
    return { items, unreadTotal: items.filter((c) => !c.muted).reduce((n, c) => n + c.unreadCount, 0), tenants };
  }

  /** Phòng realtime khách của các doanh nghiệp mình đang là khách (đường nội bộ cho realtime-api). Không tạo phiên. */
  async rooms(tenantId: string, userId: string): Promise<PartnerRoom[]> {
    if (!(await this.links.isReady())) return [];
    const link = await this.links.activeByUser(tenantId, userId);
    if (!link) return [];
    try {
      await this.staffLimits.assertFeature(tenantId, CONNECT_FEATURE_KEY);
    } catch {
      return [];
    }
    const memberships = (await this.platform.memberships(link.identity_id)).filter((m) => m.tenant_id !== tenantId).slice(0, CONNECT_PARTNER_MAX_TENANTS);
    const rows = await Promise.all(
      memberships.map(async (m): Promise<PartnerRoom | null> => {
        try {
          await this.auth.assertFeatureOn(m.tenant_id);
          const account = (await (await this.databases.pool(m.tenant_id)).query<{ status: string }>(`SELECT status FROM connect_schema.customer_accounts WHERE id = $1 AND identity_id = $2`, [m.customer_account_id, link.identity_id])).rows[0];
          return account?.status === 'active' ? { tenantId: m.tenant_id, tenantCode: m.slug, customerId: m.customer_account_id } : null;
        } catch {
          return null;
        }
      }),
    );
    return rows.filter((row): row is PartnerRoom => row !== null);
  }

  /**
   * Thu hồi liên kết của một người dùng ERP (chính sách công ty / quản trị; quyết định 29/12: nghỉ việc KHÔNG tự thu hồi, B tự khoá khách). Phiên cầu nối ở mọi doanh
   * nghiệp bị thu hồi ngay (thiết bị nhận đẩy của phiên đó tắt theo). Trả số phiên đã thu hồi.
   */
  async revokeLink(tenantId: string, userId: string, tenantSlug: string): Promise<number> {
    const identityId = await this.links.revoke(tenantId, userId);
    if (!identityId) return 0;
    let revoked = 0;
    for (const m of await this.platform.memberships(identityId)) {
      try {
        await this.databases.transaction(m.tenant_id, async (db) => {
          const sessions = await db.query<{ id: string }>(
            `SELECT id FROM connect_schema.customer_sessions WHERE account_id = $1 AND user_agent = $2 AND identity_session_id IS NULL AND revoked_at IS NULL`,
            [m.customer_account_id, bridgeUserAgent(tenantSlug)],
          );
          for (const s of sessions.rows) await store.revokeSession(db, s.id, m.customer_account_id);
          revoked += sessions.rows.length;
        });
      } catch {
        /* doanh nghiệp lỗi DB: phiên vẫn vô hiệu vì liên kết đã thu hồi (mọi request kiểm liên kết trước) */
      }
    }
    await this.platform.audit(identityId, 'identity.erp-unlink', { tenantId, userId }).catch(() => undefined);
    return revoked;
  }
}
