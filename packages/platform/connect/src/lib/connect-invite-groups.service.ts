import {
  CONNECT_GROUP_ARCHIVED_SYSTEM_EVENT,
  CONNECT_INVITE_EXPIRY_OPTIONS,
  CONNECT_PERMISSIONS,
  cleanDisplayName,
  cleanMessageText,
  normalizeInviteGroupSettings,
  normalizePortalPermissions,
  type ColleagueInviteOptions,
  type ColleagueInviteView,
  type ColleagueRequestView,
  type ConnectColleague,
  type ConnectColleaguesResponse,
  type ConnectConversationView,
  type ConnectGroupInvitePreview,
  type ConnectGroupMeta,
  type ConnectInviteGroupSettings,
  type ConnectInviteVia,
  type ConnectInviterRef,
  type ConnectMemberReportView,
  type ConnectMemberTree,
  type CreateColleagueInviteBody,
  type CreateColleagueInviteResponse,
  type CreateCustomerGroupBody,
  type CreateGroupInviteLinkBody,
  type CreateGroupInviteLinkResponse,
  type ConnectDirectoryOptions,
  type ConnectDirectoryPerson,
  type CustomerGroupOptions,
  type GroupInviteLinkView,
  type MyColleagueRequestStatus,
  type RemoveGroupMemberBody,
  type RemoveGroupMemberResponse,
  type ReportGroupMemberBody,
  type ReportGroupMemberResponse,
  type StaffColleagueRequestView,
  type StaffCustomerInviteTrace,
  type UpdateConnectGroupMetaBody,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import type { ConnectChat, Viewer } from './connect-chat.service.js';
import type { ConnectDatabases } from './connect-deps.js';
import { writeChanged, writeCustomerRegistered, writeNotice } from './connect-events.js';
import {
  accountExtras,
  afterMembersAdded,
  branchOf,
  buildMemberTree,
  directOf,
  grantColleagueAccess,
  groupExtraSettings,
  inviterChain,
  inviterNames,
  inviterOfInvitation,
  memberKey,
  permissionSubset,
  schemaReady,
  writeStaffNotice,
  type TraceMember,
} from './connect-invite-trace.js';
import { requireUuid } from './connect-messaging.js';
import { customerDirectoryUserIds, directoryOptions, directoryPeople } from './connect-customer-directory.js';
import { currentInviteShortCodeIssuer } from './connect-invite-codes.js';
import type { RateStore } from './connect-rate-limiter.js';
import { sendWelcome } from './connect-welcome.js';
import * as store from './connect-store.js';
import { randomToken, sha256 } from './connect-store.js';

/** Giới hạn tốc độ thao tác của KHÁCH ở phần này (theo tenant + tài khoản), dùng chung Valkey với các giới hạn khác. */
export const INVITE_GROUP_LIMITS = {
  'colleague-invite': { limit: 20, windowSeconds: 3600 },
  'group-create': { limit: 10, windowSeconds: 3600 },
  'group-link': { limit: 30, windowSeconds: 3600 },
  'member-remove': { limit: 60, windowSeconds: 3600 },
  report: { limit: 10, windowSeconds: 3600 },
  event: { limit: 30, windowSeconds: 3600 },
  rsvp: { limit: 120, windowSeconds: 60 },
  decide: { limit: 120, windowSeconds: 3600 },
} as const;
export type InviteGroupAction = keyof typeof INVITE_GROUP_LIMITS;

const DEFAULT_COLLEAGUE_USES = 10;
const MAX_REPORT_REASON = 500;

const iso = (value: unknown): string | null => (value ? new Date(value as string).toISOString() : null);
const inviterKind = (value: unknown): ConnectInviterRef['kind'] | null => (value === 'staff' || value === 'customer' || value === 'company_link' ? value : null);
const invitationState = (row: { revoked_at: unknown; expires_at: unknown; max_uses: number | null; used_count: number }): 'active' | 'expired' | 'revoked' | 'used_up' =>
  row.revoked_at ? 'revoked' : new Date(row.expires_at as string).getTime() <= Date.now() ? 'expired' : row.max_uses !== null && row.used_count >= row.max_uses ? 'used_up' : 'active';

/**
 * Mã ngắn gõ tay của lời mời (phần W0 gán khi tạo lời mời qua `insertInvitation`). Không lưu mã rõ: DB giữ `short_code_hash` (0072) và mã được dựng lại từ băm mã dài
 * (`currentInviteShortCodeIssuer().recover`). Đọc qua `to_jsonb` nên DB chưa có cột (hoặc chưa đăng ký nơi cấp) thì không có mã.
 */
async function shortCodes(db: store.Db, ids: readonly string[]): Promise<Map<string, string>> {
  const issuer = currentInviteShortCodeIssuer();
  if (ids.length === 0 || !issuer) return new Map();
  const rows = (await db.query<{ id: string; code_hash: string; short_code_hash: string | null }>(
    `SELECT i.id, i.code_hash, to_jsonb(i)->>'short_code_hash' AS short_code_hash FROM connect_schema.customer_invitations i WHERE i.id = ANY($1::uuid[])`,
    [ids],
  )).rows;
  const found = new Map<string, string>();
  for (const row of rows) {
    const code = row.short_code_hash ? issuer.recover(row.code_hash, row.short_code_hash) : null;
    if (code) found.set(row.id, code);
  }
  return found;
}

interface InvitationJson {
  readonly id: string;
  readonly kind: string;
  readonly code_hint: string;
  readonly created_by: string;
  readonly created_by_type?: string;
  readonly requires_approval?: boolean;
  readonly portal_permissions?: string[] | null;
  readonly expires_at: string;
  readonly max_uses: number | null;
  readonly used_count: number;
  readonly revoked_at: string | null;
  readonly created_at: string;
  readonly group_conversation_id: string | null;
  readonly assigned_user_id: string | null;
  readonly shared: boolean;
}

/** Người xem có phải là người tạo lời mời không. */
const createdByViewer = (row: InvitationJson, viewer: Pick<Viewer, 'type' | 'id'>): boolean => (row.created_by_type ?? 'staff') === viewer.type && row.created_by === viewer.id;

/** Ai có quyền duyệt một yêu cầu đồng nghiệp (bên gọi tính sẵn với nhân viên theo phạm vi). */
export type ColleagueDecider =
  | { readonly type: 'customer'; readonly id: string; readonly name: string }
  | { readonly type: 'staff'; readonly id: string; readonly name: string; readonly mayDecide: (request: { inviterType: 'staff' | 'customer'; inviterId: string; ownerUserId: string | null }) => Promise<boolean> };

/**
 * Phần W3 của đợt theo mẫu: KHÁCH mời đồng nghiệp (màn 5), khách tạo nhóm (màn 6), link nhóm có truy vết (màn 20), xem trước lời mời (màn 21),
 * cây người mời / gỡ cả nhánh / báo cáo spam (màn 24), cấu hình theo công ty. Sự kiện nhóm ở `ConnectGroupEvents`.
 * Quyền vào hội thoại luôn qua `ConnectChat.access` (khách: chỉ hội thoại mình là thành viên, 404 nếu không; nhân viên: thành viên hoặc người quản lý nhóm).
 */
export class ConnectInviteGroups {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly chat: ConnectChat,
    private readonly rates: RateStore | null = null,
    private readonly limits: Readonly<Record<InviteGroupAction, { limit: number; windowSeconds: number }>> = INVITE_GROUP_LIMITS,
  ) {}

  /** Giới hạn tốc độ (chỉ áp cho khách; nhân viên đã có giới hạn chung của API). */
  async limit(action: InviteGroupAction, tenantId: string, viewer: Pick<Viewer, 'type' | 'id'>): Promise<void> {
    if (!this.rates || viewer.type !== 'customer') return;
    const rule = this.limits[action];
    const { count, ttlSeconds } = await this.rates.hit(`connect:w3:${action}:${tenantId}:${viewer.id}`, rule.windowSeconds);
    if (count > rule.limit) throw new HttpException({ statusCode: HttpStatus.TOO_MANY_REQUESTS, message: `Bạn thao tác quá nhanh. Vui lòng thử lại sau ${Math.max(ttlSeconds, 1)} giây.` }, HttpStatus.TOO_MANY_REQUESTS);
  }

  /* ------------------------------------------ Cấu hình ------------------------------------------ */

  async settings(tenantId: string, db?: store.Db): Promise<ConnectInviteGroupSettings> {
    const pool = db ?? (await this.databases.pool(tenantId));
    const row = (await pool.query<{ v: unknown }>(`SELECT to_jsonb(s)->'invite_group_settings' AS v FROM connect_schema.settings s WHERE id = 1`)).rows[0];
    return normalizeInviteGroupSettings(row?.v ?? {});
  }

  async updateSettings(tenantId: string, actorUserId: string, patch: Partial<ConnectInviteGroupSettings>): Promise<ConnectInviteGroupSettings> {
    return this.databases.transaction(tenantId, async (db) => {
      if (!(await schemaReady(db, 'settings', 'invite_group_settings'))) throw new ConflictException('Máy chủ chưa cập nhật CSDL cho phần mời/nhóm (migration 0075). Vui lòng thử lại sau.');
      const next = normalizeInviteGroupSettings(patch, await this.settings(tenantId, db));
      await db.query(
        `INSERT INTO connect_schema.settings (id, invite_group_settings, updated_by, updated_at) VALUES (1, $1::jsonb, $2, now())
         ON CONFLICT (id) DO UPDATE SET invite_group_settings = EXCLUDED.invite_group_settings, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [JSON.stringify(next), actorUserId],
      );
      await store.audit(db, { actorType: 'staff', actorId: actorUserId, action: 'settings.invite-groups', targetType: 'settings', detail: { ...next } });
      return next;
    });
  }

  /* ------------------------------------ Khách: công ty của mình ------------------------------------ */

  /** Tên công ty của khách theo CRM của doanh nghiệp (vd. "Minh Phát"); chưa gắn CRM / chưa bật CRM thì null. */
  private async companyName(db: store.Db, crmCustomerId: string | null): Promise<string | null> {
    if (!crmCustomerId) return null;
    if (!(await db.query<{ r: string | null }>(`SELECT to_regclass('crm_schema.customers')::text AS r`)).rows[0]?.r) return null;
    return (await db.query<{ name: string }>(`SELECT name FROM crm_schema.customers WHERE id = $1`, [crmCustomerId])).rows[0]?.name ?? null;
  }

  /** Khách đang hoạt động và KHÔNG chờ duyệt vào doanh nghiệp. */
  private async activeCustomer(db: store.Db, accountId: string) {
    const account = await accountExtras(db, accountId);
    if (!account || account.status !== 'active') throw new NotFoundException('Không tìm thấy tài khoản.');
    if ((await schemaReady(db, 'colleague_requests')) && (await db.query(`SELECT 1 FROM connect_schema.colleague_requests WHERE account_id = $1 AND status = 'pending'`, [accountId])).rowCount) {
      throw new ForbiddenException('Bạn đang chờ duyệt vào kênh. Khi được duyệt sẽ dùng được tính năng này.');
    }
    return account;
  }

  /**
   * Đồng nghiệp của khách: cùng khách hàng CRM (công ty), người mình đã mời vào, người đã mời mình. Không gồm người đang chờ duyệt, đã rời/bị chặn, chưa vào lần nào.
   * Chỉ trả id, tên, quan hệ (không số điện thoại).
   */
  async colleagueList(db: store.Db, accountId: string, crmCustomerId: string | null): Promise<ConnectColleague[]> {
    const out = new Map<string, ConnectColleague>();
    const hasRequests = await schemaReady(db, 'colleague_requests');
    const notPending = hasRequests ? `AND NOT EXISTS (SELECT 1 FROM connect_schema.colleague_requests x WHERE x.account_id = a.id AND x.status = 'pending')` : '';
    if (crmCustomerId && (await schemaReady(db, 'customer_accounts', 'crm_customer_id'))) {
      const rows = (await db.query<{ id: string; display_name: string; joined_at: Date | null }>(
        `SELECT a.id, a.display_name, a.joined_at FROM connect_schema.customer_accounts a
          WHERE a.crm_customer_id = $1 AND a.id <> $2 AND a.status = 'active' AND a.joined_at IS NOT NULL ${notPending} ORDER BY lower(a.display_name) LIMIT 500`,
        [crmCustomerId, accountId],
      )).rows;
      for (const r of rows) out.set(r.id, { id: r.id, displayName: r.display_name, relation: 'same_company', joinedAt: iso(r.joined_at) });
    }
    if (hasRequests) {
      const mine = (await db.query<{ id: string; display_name: string; joined_at: Date | null; relation: 'invited_by_me' | 'invited_me' }>(
        `SELECT a.id, a.display_name, a.joined_at, 'invited_by_me' AS relation FROM connect_schema.colleague_requests r JOIN connect_schema.customer_accounts a ON a.id = r.account_id
          WHERE r.inviter_type = 'customer' AND r.inviter_id = $1 AND r.status = 'approved' AND a.status = 'active'
         UNION
         SELECT a.id, a.display_name, a.joined_at, 'invited_me' AS relation FROM connect_schema.colleague_requests r JOIN connect_schema.customer_accounts a ON a.id = r.inviter_id
          WHERE r.account_id = $1 AND r.inviter_type = 'customer' AND r.status = 'approved' AND a.status = 'active'
         LIMIT 500`,
        [accountId],
      )).rows;
      for (const r of mine) if (!out.has(r.id) && r.id !== accountId) out.set(r.id, { id: r.id, displayName: r.display_name, relation: r.relation, joinedAt: iso(r.joined_at) });
    }
    return [...out.values()];
  }

  /** Danh bạ › "Đồng nghiệp" (người cùng công ty của tôi ở doanh nghiệp này). */
  async colleagues(tenantId: string, accountId: string): Promise<ConnectColleaguesResponse> {
    const db = await this.databases.pool(tenantId);
    const account = await accountExtras(db, accountId);
    if (!account) throw new NotFoundException('Không tìm thấy tài khoản.');
    const settings = await this.settings(tenantId, db);
    return { companyName: await this.companyName(db, account.crmCustomerId), items: await this.colleagueList(db, accountId, account.crmCustomerId), canInvite: settings.customerColleagueInvite };
  }

  /* ------------------------------------ Màn 5: mời đồng nghiệp ------------------------------------ */

  async colleagueInviteOptions(tenantId: string, accountId: string): Promise<ColleagueInviteOptions> {
    const db = await this.databases.pool(tenantId);
    const settings = await this.settings(tenantId, db);
    const account = await accountExtras(db, accountId);
    const pending = account ? (await schemaReady(db, 'colleague_requests')) && Boolean((await db.query(`SELECT 1 FROM connect_schema.colleague_requests WHERE account_id = $1 AND status = 'pending'`, [accountId])).rowCount) : true;
    const reason = !settings.customerColleagueInvite ? 'Doanh nghiệp chưa bật mời đồng nghiệp.' : !account || account.status !== 'active' ? 'Tài khoản không còn hoạt động.' : pending ? 'Bạn đang chờ duyệt vào kênh.' : null;
    return {
      allowed: reason === null,
      reason,
      companyName: account ? await this.companyName(db, account.crmCustomerId) : null,
      tenantName: await this.chat.tenantDisplayName(tenantId),
      myPermissions: account?.portalPermissions ?? ['chat'],
      expiryOptions: CONNECT_INVITE_EXPIRY_OPTIONS.filter((o) => o.hours <= settings.colleagueInviteMaxHours),
      defaultHours: settings.colleagueInviteDefaultHours,
      approvalDefault: settings.colleagueApprovalRequired || settings.colleagueApprovalDefault,
      approvalRequired: settings.colleagueApprovalRequired,
      maxUses: settings.colleagueInviteMaxUses,
    };
  }

  private colleagueView(row: InvitationJson, short: Map<string, string>): ColleagueInviteView {
    return {
      id: row.id, codeHint: row.code_hint, shortCode: short.get(row.id) ?? null, permissions: normalizePortalPermissions(row.portal_permissions ?? ['chat']), requireApproval: row.requires_approval === true,
      expiresAt: iso(row.expires_at) as string, maxUses: row.max_uses, usedCount: row.used_count, state: invitationState(row), createdAt: iso(row.created_at) as string,
    };
  }

  /** "Mời người của <công ty> vào kênh": link/QR dùng nhiều lần (theo số lượt), quyền ⊆ quyền của người mời, hạn và duyệt theo cấu hình công ty. Mã gốc trả một lần. */
  async createColleagueInvite(tenantId: string, tenantCode: string, accountId: string, body: CreateColleagueInviteBody): Promise<CreateColleagueInviteResponse> {
    const settings = await this.settings(tenantId);
    if (!settings.customerColleagueInvite) throw new ForbiddenException('Doanh nghiệp chưa bật mời đồng nghiệp.');
    await this.limit('colleague-invite', tenantId, { type: 'customer', id: accountId });
    const code = randomToken(24);
    const tenantName = await this.chat.tenantDisplayName(tenantId);
    const result = await this.databases.transaction(tenantId, async (db) => {
      if (!(await schemaReady(db, 'customer_invitations', 'created_by_type'))) throw new ConflictException('Máy chủ chưa cập nhật CSDL cho mời đồng nghiệp (migration 0075). Vui lòng thử lại sau.');
      const account = await this.activeCustomer(db, accountId);
      const subset = permissionSubset(body?.permissions ?? ['chat'], account.portalPermissions);
      if (!subset.ok) throw new ForbiddenException('Bạn chỉ cấp được những quyền mình đang có.');
      const hours = Math.min(Math.max(Math.floor(Number(body?.expiresInHours ?? settings.colleagueInviteDefaultHours)) || settings.colleagueInviteDefaultHours, 1), settings.colleagueInviteMaxHours);
      const maxUses = Math.min(Math.max(Math.floor(Number(body?.maxUses ?? DEFAULT_COLLEAGUE_USES)) || DEFAULT_COLLEAGUE_USES, 1), settings.colleagueInviteMaxUses);
      const requireApproval = settings.colleagueApprovalRequired || (typeof body?.requireApproval === 'boolean' ? body.requireApproval : settings.colleagueApprovalDefault);
      // Người được mời về cùng người phụ trách với người mời (cả công ty khách do một nhân viên chăm sóc); chưa ai phụ trách thì vào Chờ nhận.
      const owner = (await directOf(db, accountId))?.assigned_user_id ?? null;
      const inserted = await store.insertInvitation(db, {
        tenantId, kind: 'colleague', codeHash: sha256(code), codeHint: code.slice(-4), label: `Đồng nghiệp của ${account.displayName}`.slice(0, 120), assignedUserId: owner, groupConversationId: null,
        expiresAt: new Date(Date.now() + hours * 3_600_000), maxUses, createdBy: accountId,
        extra: { createdByType: 'customer', requiresApproval: requireApproval, portalPermissions: subset.granted, crmCustomerId: account.crmCustomerId },
      });
      await store.audit(db, { actorType: 'customer', actorId: accountId, action: 'colleague-invite.create', targetType: 'invitation', targetId: inserted.id, detail: { hours, maxUses, requireApproval, permissions: subset.granted } });
      const row = (await db.query<{ row: InvitationJson }>(`SELECT to_jsonb(i) AS row FROM connect_schema.customer_invitations i WHERE i.id = $1`, [inserted.id])).rows[0].row;
      return { view: this.colleagueView(row, await shortCodes(db, [inserted.id])), company: await this.companyName(db, account.crmCustomerId), name: account.displayName };
    });
    return {
      invite: result.view, code, path: `/${tenantCode}/moi/${code}`,
      shareText: `${result.name} mời bạn vào kênh làm việc${result.company ? ` của ${result.company}` : ''} với ${tenantName} trên ERP Connect.`,
    };
  }

  async colleagueInvites(tenantId: string, accountId: string): Promise<ColleagueInviteView[]> {
    const db = await this.databases.pool(tenantId);
    if (!(await schemaReady(db, 'customer_invitations', 'created_by_type'))) return [];
    const rows = (await db.query<{ row: InvitationJson }>(
      `SELECT to_jsonb(i) AS row FROM connect_schema.customer_invitations i WHERE i.kind = 'colleague' AND i.created_by_type = 'customer' AND i.created_by = $1 ORDER BY i.created_at DESC LIMIT 50`,
      [accountId],
    )).rows.map((r) => r.row);
    const short = await shortCodes(db, rows.map((r) => r.id));
    return rows.map((r) => this.colleagueView(r, short));
  }

  async revokeColleagueInvite(tenantId: string, accountId: string, id: unknown): Promise<void> {
    const invitationId = requireUuid(id, 'Mã lời mời');
    await this.databases.transaction(tenantId, async (db) => {
      const updated = await db.query(
        `UPDATE connect_schema.customer_invitations SET revoked_at = now() WHERE id = $1 AND kind = 'colleague' AND created_by = $2 AND to_jsonb(customer_invitations)->>'created_by_type' = 'customer' AND revoked_at IS NULL`,
        [invitationId, accountId],
      );
      if (!updated.rowCount) throw new NotFoundException('Không tìm thấy lời mời còn hiệu lực.');
      await store.audit(db, { actorType: 'customer', actorId: accountId, action: 'colleague-invite.revoke', targetType: 'invitation', targetId: invitationId });
    });
  }

  /* ------------------------------------ Duyệt đồng nghiệp ------------------------------------ */

  private async requestViews(db: store.Db, rows: Array<Record<string, unknown>>): Promise<StaffColleagueRequestView[]> {
    const names = await inviterNames(db, rows.map((r) => ({ kind: r.inviter_type as 'staff' | 'customer', id: r.inviter_id as string })));
    const owners = new Map<string, string | null>();
    for (const r of rows) if (r.inviter_type === 'customer' && !owners.has(r.inviter_id as string)) owners.set(r.inviter_id as string, (await directOf(db, r.inviter_id as string))?.assigned_user_id ?? null);
    const ownerNames = await store.staffNames(db, [...owners.values()].filter((x): x is string => Boolean(x)));
    return rows.map((r) => {
      const kind = r.inviter_type === 'customer' ? 'customer' : 'staff';
      const owner = kind === 'customer' ? (owners.get(r.inviter_id as string) ?? null) : (r.inviter_id as string);
      return {
        id: String(r.id), accountId: String(r.account_id), displayName: String(r.display_name ?? 'Khách'), invitedBy: { kind, id: r.inviter_id as string, name: names(kind, r.inviter_id as string) },
        via: r.via === 'qr' || r.via === 'code' ? r.via : 'link', permissions: normalizePortalPermissions(r.permissions ?? ['chat']), status: r.status as ColleagueRequestView['status'],
        createdAt: iso(r.created_at) as string, decidedAt: iso(r.decided_at),
        inviterCustomerId: kind === 'customer' ? (r.inviter_id as string) : null, ownerUserId: owner, ownerName: owner ? (ownerNames.get(owner) ?? null) : null,
      };
    });
  }

  /** Khách xem yêu cầu vào bằng link mời của mình (chờ duyệt trước, rồi đã xử lý gần đây). DTO phía khách bỏ thông tin người phụ trách. */
  async colleagueRequestsOf(tenantId: string, accountId: string): Promise<ColleagueRequestView[]> {
    const db = await this.databases.pool(tenantId);
    if (!(await schemaReady(db, 'colleague_requests'))) return [];
    const rows = (await db.query<Record<string, unknown>>(
      `SELECT r.*, a.display_name FROM connect_schema.colleague_requests r JOIN connect_schema.customer_accounts a ON a.id = r.account_id
        WHERE r.inviter_type = 'customer' AND r.inviter_id = $1 ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 100`,
      [accountId],
    )).rows;
    return (await this.requestViews(db, rows)).map(customerRequestView);
  }

  async myColleagueStatus(tenantId: string, accountId: string): Promise<MyColleagueRequestStatus> {
    const db = await this.databases.pool(tenantId);
    if (!(await schemaReady(db, 'colleague_requests'))) return { pending: false, inviterName: null, requestedAt: null };
    const row = (await db.query<{ inviter_type: 'staff' | 'customer'; inviter_id: string; created_at: Date }>(`SELECT inviter_type, inviter_id, created_at FROM connect_schema.colleague_requests WHERE account_id = $1 AND status = 'pending'`, [accountId])).rows[0];
    if (!row) return { pending: false, inviterName: null, requestedAt: null };
    const names = await inviterNames(db, [{ kind: row.inviter_type, id: row.inviter_id }]);
    return { pending: true, inviterName: names(row.inviter_type, row.inviter_id), requestedAt: iso(row.created_at) };
  }

  /** Nhân viên: yêu cầu đồng nghiệp đang chờ (lọc theo một khách mời, hoặc mọi yêu cầu mình duyệt được). */
  async staffColleagueRequests(tenantId: string, filter: { customerId?: string | null; mayDecide: ColleagueDecider & { type: 'staff' } }): Promise<StaffColleagueRequestView[]> {
    const db = await this.databases.pool(tenantId);
    if (!(await schemaReady(db, 'colleague_requests'))) return [];
    const rows = (await db.query<Record<string, unknown>>(
      `SELECT r.*, a.display_name FROM connect_schema.colleague_requests r JOIN connect_schema.customer_accounts a ON a.id = r.account_id
        WHERE ($1::uuid IS NULL AND r.status = 'pending') OR (r.inviter_type = 'customer' AND r.inviter_id = $1::uuid)
        ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 200`,
      [filter.customerId ?? null],
    )).rows;
    const views = await this.requestViews(db, rows);
    const out: StaffColleagueRequestView[] = [];
    for (const v of views) if (await filter.mayDecide.mayDecide({ inviterType: v.invitedBy.kind === 'customer' ? 'customer' : 'staff', inviterId: v.invitedBy.id as string, ownerUserId: v.ownerUserId })) out.push(v);
    return out;
  }

  /**
   * Duyệt / từ chối người vào bằng link mời đồng nghiệp. Người duyệt: chính khách đã mời, hoặc nhân viên (phụ trách người mời / quản lý hộp thư / xem tất cả).
   * Duyệt: cấp quyền + liên kết CRM, tạo hội thoại 1-1 với người phụ trách, báo nhân viên "khách mới", báo người được mời, gửi tin chào. Từ chối: tài khoản chuyển `left`, thu hồi phiên.
   */
  async decideColleague(tenantId: string, decider: ColleagueDecider, requestId: unknown, approve: boolean): Promise<StaffColleagueRequestView> {
    const id = requireUuid(requestId, 'Mã yêu cầu');
    await this.limit('decide', tenantId, decider);
    const outcome = await this.databases.transaction(tenantId, async (db) => {
      if (!(await schemaReady(db, 'colleague_requests'))) throw new NotFoundException('Không tìm thấy yêu cầu.');
      const row = (await db.query<Record<string, unknown>>(`SELECT r.*, a.display_name FROM connect_schema.colleague_requests r JOIN connect_schema.customer_accounts a ON a.id = r.account_id WHERE r.id = $1 FOR UPDATE OF r`, [id])).rows[0];
      if (!row) throw new NotFoundException('Không tìm thấy yêu cầu.');
      const inviterType = row.inviter_type === 'customer' ? 'customer' : 'staff';
      const inviterId = String(row.inviter_id);
      const ownerUserId = inviterType === 'customer' ? ((await directOf(db, inviterId))?.assigned_user_id ?? null) : inviterId;
      const allowed = decider.type === 'customer' ? inviterType === 'customer' && inviterId === decider.id : await decider.mayDecide({ inviterType, inviterId, ownerUserId });
      if (!allowed) throw new NotFoundException('Không tìm thấy yêu cầu.');
      if (row.status !== 'pending') throw new ConflictException(row.status === 'approved' ? 'Yêu cầu này đã được duyệt.' : 'Yêu cầu này đã bị từ chối.');
      const accountId = String(row.account_id);
      await db.query(`UPDATE connect_schema.colleague_requests SET status = $2, decided_by_type = $3, decided_by_id = $4, decided_at = now() WHERE id = $1`, [id, approve ? 'approved' : 'rejected', decider.type, decider.id]);
      await store.audit(db, { actorType: decider.type, actorId: decider.id, action: approve ? 'colleague.approve' : 'colleague.reject', targetType: 'customer', targetId: accountId, detail: { requestId: id, inviterType, inviterId } });
      let directId: string | null = null;
      if (approve) {
        await grantColleagueAccess(db, accountId, { permissions: normalizePortalPermissions(row.permissions ?? ['chat']), crmCustomerId: (row.crm_customer_id as string | null) ?? null });
        const invitation = await store.invitationById(db, String(row.invitation_id));
        const owner = invitation ? store.invitationOwner(invitation) : ownerUserId;
        const direct = await store.ensureDirectConversation(db, accountId, owner);
        directId = direct.id;
        const name = String(row.display_name ?? 'Khách');
        await writeCustomerRegistered(db, tenantId, { customerId: accountId, displayName: name, conversationId: direct.id, assigneeUserId: owner, deepLink: `/connect/${direct.id}`, recipientPermissions: owner ? [] : [CONNECT_PERMISSIONS.inboxShared] });
        const tenantName = await this.chat.tenantDisplayName(tenantId);
        await writeNotice(db, tenantId, { conversationId: direct.id, kind: 'invite', actorName: decider.name, groupTitle: null, text: `Bạn đã được duyệt vào kênh của ${tenantName}.`.slice(0, 200), customerRecipientIds: [accountId] });
        await writeChanged(db, tenantId, { conversationId: direct.id, change: 'members', actorType: decider.type, actorId: decider.id, customerRecipientIds: [accountId] });
      } else {
        await db.query(`UPDATE connect_schema.customer_accounts SET status = 'left', updated_at = now() WHERE id = $1 AND status = 'active'`, [accountId]);
        await store.revokeAccountSessions(db, accountId);
      }
      const view = (await this.requestViews(db, [{ ...row, status: approve ? 'approved' : 'rejected', decided_at: new Date() }]))[0];
      return { view, directId, accountId };
    });
    if (outcome.directId) await sendWelcome(this.databases, { id: tenantId, name: await this.chat.tenantDisplayName(tenantId) }, outcome.accountId, outcome.directId);
    return outcome.view;
  }

  /** Nhân viên: lưu vết vào doanh nghiệp của một khách (ai mời, qua đâu) và những người khách này đã mời. Bên gọi đã kiểm phạm vi xem khách. */
  async customerInviteTrace(tenantId: string, customerId: string, mayDecide: ColleagueDecider & { type: 'staff' }): Promise<StaffCustomerInviteTrace> {
    const db = await this.databases.pool(tenantId);
    const account = await accountExtras(db, customerId);
    if (!account) throw new NotFoundException('Không tìm thấy khách.');
    let invitedBy: ConnectInviterRef | null = null;
    let via: ConnectInviteVia | null = null;
    let invitedAt: string | null = null;
    if (account.createdViaInvitationId) {
      const invitation = await store.invitationById(db, account.createdViaInvitationId);
      const redemption = (await db.query<{ redeemed_at: Date; via: string | null }>(
        `SELECT r.redeemed_at, to_jsonb(r)->>'via' AS via FROM connect_schema.invitation_redemptions r WHERE r.invitation_id = $1 AND r.account_id = $2`,
        [account.createdViaInvitationId, customerId],
      )).rows[0];
      if (invitation) {
        const by = inviterOfInvitation(invitation);
        const names = await inviterNames(db, [by]);
        invitedBy = { ...by, name: names(by.kind, by.id) };
        via = redemption?.via === 'qr' || redemption?.via === 'code' || redemption?.via === 'link' ? redemption.via : redemption ? 'link' : null;
        invitedAt = iso(redemption?.redeemed_at ?? null);
      }
    }
    const invited = (await schemaReady(db, 'customer_invitations', 'created_by_type'))
      ? (await db.query<{ id: string; display_name: string; via: string | null; joined_at: Date | null; pending: boolean }>(
          `SELECT a.id, a.display_name, to_jsonb(r)->>'via' AS via, a.joined_at,
                  EXISTS (SELECT 1 FROM connect_schema.colleague_requests x WHERE x.account_id = a.id AND x.status = 'pending') AS pending
             FROM connect_schema.customer_invitations i
             JOIN connect_schema.invitation_redemptions r ON r.invitation_id = i.id
             JOIN connect_schema.customer_accounts a ON a.id = r.account_id AND a.created_via_invitation_id = i.id
            WHERE i.created_by = $1 AND i.created_by_type = 'customer' ORDER BY r.redeemed_at DESC LIMIT 200`,
          [customerId],
        )).rows
      : [];
    return {
      invitedBy, via, invitedAt,
      invited: invited.map((r) => ({ customerId: r.id, displayName: r.display_name, via: r.via === 'qr' || r.via === 'code' ? r.via : 'link', joinedAt: iso(r.joined_at), pending: r.pending })),
      pendingRequests: (await this.staffColleagueRequests(tenantId, { customerId, mayDecide })).filter((r) => r.status === 'pending'),
    };
  }

  /* ------------------------------------ Màn 6: nhóm do khách tạo ------------------------------------ */

  /** Nhân viên khách "đang trao đổi cùng": đã nhắn trong hội thoại có khách, hoặc là thành viên nhóm có khách (nhân viên phụ trách im lặng không hiện, như luật chung). */
  private async knownStaff(db: store.Db, accountId: string): Promise<Array<{ id: string; displayName: string }>> {
    const rows = (await db.query<{ id: string }>(
      `SELECT DISTINCT s.id FROM (
         SELECT m.sender_id AS id FROM connect_schema.messages m
           JOIN connect_schema.participants p ON p.conversation_id = m.conversation_id AND p.participant_type = 'customer' AND p.participant_id = $1 AND p.left_at IS NULL
          WHERE m.sender_type = 'staff' AND m.sender_id IS NOT NULL AND m.deleted_at IS NULL
         UNION
         SELECT o.participant_id AS id FROM connect_schema.participants p
           JOIN connect_schema.conversations c ON c.id = p.conversation_id AND c.kind = 'group'
           JOIN connect_schema.participants o ON o.conversation_id = p.conversation_id AND o.participant_type = 'staff' AND o.left_at IS NULL
          WHERE p.participant_type = 'customer' AND p.participant_id = $1 AND p.left_at IS NULL
       ) s JOIN core_schema.users u ON u.id = s.id AND u.status = 'active' AND u.is_active = true LIMIT 200`,
      [accountId],
    )).rows;
    const names = await store.staffNames(db, rows.map((r) => r.id));
    return rows.map((r) => ({ id: r.id, displayName: names.get(r.id) ?? 'Nhân viên' })).sort((a, b) => a.displayName.localeCompare(b.displayName, 'vi'));
  }

  /**
   * Nhân viên khách thấy được khi tạo nhóm (đợt 3): người đang trao đổi cùng (như cũ), NGƯỜI PHỤ TRÁCH của khách (công ty bật `customerSeesOwner`, mặc định bật) và
   * DANH BẠ HIỂN THỊ CHO KHÁCH (phòng ban/người công ty chọn). Nhân viên ngoài ba nhóm này vẫn ẩn. Trả kèm tập mã được phép để máy chủ kiểm khi tạo nhóm.
   */
  private async staffChoices(db: store.Db, settings: ConnectInviteGroupSettings, accountId: string): Promise<{ staff: Array<{ id: string; displayName: string }>; owner: ConnectDirectoryPerson | null; directory: ConnectDirectoryPerson[]; allowed: Set<string> }> {
    const staff = await this.knownStaff(db, accountId);
    const ownerId = settings.customerSeesOwner ? ((await directOf(db, accountId))?.assigned_user_id ?? null) : null;
    const directoryIds = await customerDirectoryUserIds(db, settings.customerDirectory);
    const people = await directoryPeople(db, [ownerId, ...directoryIds]);
    const owner = ownerId ? (people.find((p) => p.id === ownerId) ?? null) : null;
    const known = new Set(staff.map((s) => s.id));
    const listed = new Set(directoryIds);
    const directory = people.filter((p) => listed.has(p.id) && p.id !== owner?.id && !known.has(p.id));
    return { staff, owner, directory, allowed: new Set([...known, ...(owner ? [owner.id] : []), ...directory.map((p) => p.id)]) };
  }

  async customerGroupOptions(tenantId: string, accountId: string): Promise<CustomerGroupOptions> {
    const db = await this.databases.pool(tenantId);
    const settings = await this.settings(tenantId, db);
    const account = await accountExtras(db, accountId);
    const pending = (await schemaReady(db, 'colleague_requests')) && Boolean((await db.query(`SELECT 1 FROM connect_schema.colleague_requests WHERE account_id = $1 AND status = 'pending'`, [accountId])).rowCount);
    const reason = !settings.customerCreateGroups ? 'Doanh nghiệp chưa bật cho khách tạo nhóm.' : !account || account.status !== 'active' ? 'Tài khoản không còn hoạt động.' : pending ? 'Bạn đang chờ duyệt vào kênh.' : null;
    const choices = reason === null ? await this.staffChoices(db, settings, accountId) : null;
    return {
      allowed: reason === null, reason, tenantName: await this.chat.tenantDisplayName(tenantId), companyName: account ? await this.companyName(db, account.crmCustomerId) : null,
      staff: choices?.staff ?? [], colleagues: reason === null && account ? await this.colleagueList(db, accountId, account.crmCustomerId) : [],
      maxMembers: settings.customerGroupMaxMembers, canInvite: settings.customerColleagueInvite,
      // "Thêm người" luôn có khi được tạo nhóm: có người phụ trách (khách thấy) thì nhờ người đó, không thì nhờ Hộp thư chung.
      owner: choices?.owner ?? null, directory: choices?.directory ?? [], canAskOwner: reason === null, askVia: choices?.owner ? 'owner' : 'inbox',
    };
  }

  /** Phòng ban và nhân viên cho ô chọn "Danh bạ hiển thị cho khách" (chỉ quản trị, kiểm ở controller). */
  async directoryOptions(tenantId: string): Promise<ConnectDirectoryOptions> {
    return directoryOptions(await this.databases.pool(tenantId));
  }

  /** Đơn hàng CRM của chính công ty khách (để gắn nhóm). Không đúng công ty / CRM chưa bật → null. */
  private async customerOrder(db: store.Db, orderId: string, crmCustomerId: string | null): Promise<{ id: string; code: string } | null> {
    if (!crmCustomerId) return null;
    if (!(await db.query<{ r: string | null }>(`SELECT to_regclass('crm_schema.sales_orders')::text AS r`)).rows[0]?.r) return null;
    return (await db.query<{ id: string; code: string }>(`SELECT id, code FROM crm_schema.sales_orders WHERE id = $1 AND customer_id = $2`, [orderId, crmCustomerId])).rows[0] ?? null;
  }

  /**
   * "Nhóm mới" của KHÁCH: khách là trưởng nhóm; thành viên chỉ chọn được trong nhân viên khách đang trao đổi cùng và đồng nghiệp của khách (máy chủ kiểm lại).
   * Tuỳ chọn gắn đơn (của chính công ty khách), ẩn lịch sử cũ với người mới, lưu trữ khi đóng đơn. Nhân viên được thêm nhận chuông; khách được thêm nhận thông báo.
   */
  async createCustomerGroup(tenantId: string, viewer: Viewer, body: CreateCustomerGroupBody): Promise<ConnectConversationView> {
    if (viewer.type !== 'customer') throw new ForbiddenException('Chỉ dành cho khách.');
    const settings = await this.settings(tenantId);
    if (!settings.customerCreateGroups) throw new ForbiddenException('Doanh nghiệp chưa bật cho khách tạo nhóm.');
    const title = cleanDisplayName(body?.title, 120);
    if (!title) throw new BadRequestException('Tên nhóm không được trống.');
    const staffIds = [...new Set((Array.isArray(body?.staffIds) ? body.staffIds : []).map((x) => requireUuid(x, 'Mã nhân viên')))];
    const colleagueIds = [...new Set((Array.isArray(body?.colleagueIds) ? body.colleagueIds : []).map((x) => requireUuid(x, 'Mã đồng nghiệp')))].filter((x) => x !== viewer.id);
    if (1 + staffIds.length + colleagueIds.length > settings.customerGroupMaxMembers) throw new BadRequestException(`Nhóm tối đa ${settings.customerGroupMaxMembers} thành viên.`);
    const orderId = body?.crmOrderId ? requireUuid(body.crmOrderId, 'Mã đơn hàng') : null;
    await this.limit('group-create', tenantId, viewer);
    // Người được chọn phải nằm trong "Phía <DN>" của khách (đang trao đổi, người phụ trách, danh bạ hiển thị cho khách); tính trước giao dịch.
    const choices = await this.staffChoices(await this.databases.pool(tenantId), settings, viewer.id);
    // "Thêm người": có người phụ trách (khách thấy) thì người đó vào nhóm và nhận yêu cầu; không có (hoặc công ty ẩn người phụ trách) thì Hộp thư chung nhận,
    // người đầu tiên bấm "Nhận" vào nhóm (giữ sẵn một chỗ cho người đó).
    const askOwner = body?.askOwner === true;
    if (askOwner && choices.owner && !staffIds.includes(choices.owner.id)) staffIds.push(choices.owner.id);
    const askInbox = askOwner && !choices.owner;
    if (1 + staffIds.length + colleagueIds.length + (askInbox ? 1 : 0) > settings.customerGroupMaxMembers) throw new BadRequestException(`Nhóm tối đa ${settings.customerGroupMaxMembers} thành viên.`);
    const id = await this.databases.transaction(tenantId, async (db) => {
      const account = await this.activeCustomer(db, viewer.id);
      if (staffIds.some((sid) => !choices.allowed.has(sid))) throw new BadRequestException('Chỉ thêm được nhân viên trong danh sách của doanh nghiệp.');
      const colleagues = new Set((await this.colleagueList(db, viewer.id, account.crmCustomerId)).map((c) => c.id));
      if (colleagueIds.some((cid) => !colleagues.has(cid))) throw new BadRequestException('Chỉ thêm được đồng nghiệp trong công ty của bạn.');
      let order: { id: string; code: string } | null = null;
      if (orderId) {
        if (!(await schemaReady(db, 'conversations', 'crm_order_id'))) throw new ConflictException('Máy chủ chưa cập nhật CSDL cho nhóm gắn đơn. Vui lòng thử lại sau.');
        order = await this.customerOrder(db, orderId, account.crmCustomerId);
        if (!order) throw new BadRequestException('Đơn hàng không thuộc công ty của bạn.');
      }
      const groupSettings = {
        hideHistoryForNew: body?.hideHistoryForNew === true, archiveOnOrderClose: Boolean(order) && body?.archiveOnOrderClose === true,
        ...(askInbox ? { addPeopleRequest: { customerId: viewer.id, at: new Date().toISOString() } } : {}),
      };
      const created = await db.query<{ id: string }>(
        `INSERT INTO connect_schema.conversations (kind, title, created_by_type, created_by, group_settings${order ? ', crm_order_id' : ''})
         VALUES ('group', $1, 'customer', $2, $3::jsonb${order ? ', $4' : ''}) RETURNING id`,
        [title, viewer.id, JSON.stringify(groupSettings), ...(order ? [order.id] : [])],
      );
      const groupId = created.rows[0].id;
      await store.addParticipant(db, groupId, 'customer', viewer.id, 'owner');
      for (const sid of staffIds) await store.addParticipant(db, groupId, 'staff', sid);
      for (const cid of colleagueIds) await store.addParticipant(db, groupId, 'customer', cid);
      const conversation = { id: groupId, group_settings: groupSettings };
      await afterMembersAdded(db, conversation, [...staffIds.map((sid) => ({ type: 'staff' as const, id: sid })), ...colleagueIds.map((cid) => ({ type: 'customer' as const, id: cid }))], { kind: 'customer', id: viewer.id }, { applyHideHistory: false });
      const { row } = await store.insertMessage(db, { conversationId: groupId, senderType: 'customer', senderId: viewer.id, senderName: viewer.name, body: `${viewer.name} đã tạo nhóm “${title}”`.slice(0, 200), clientMsgId: null, kind: 'system', systemEvent: { type: 'group.created', title } });
      await store.touchConversationLast(db, groupId, `${viewer.name} đã tạo nhóm`, row.created_at);
      await store.audit(db, { actorType: 'customer', actorId: viewer.id, action: 'group.create', targetType: 'conversation', targetId: groupId, detail: { staff: staffIds.length, customers: colleagueIds.length, order: order?.id ?? null } });
      await writeChanged(db, tenantId, { conversationId: groupId, change: 'members', actorType: 'customer', actorId: viewer.id, customerRecipientIds: [viewer.id, ...colleagueIds] });
      if (colleagueIds.length > 0) await writeNotice(db, tenantId, { conversationId: groupId, kind: 'added', actorName: viewer.name, groupTitle: title, text: `${viewer.name} đã thêm bạn vào nhóm "${title}"`.slice(0, 200), customerRecipientIds: colleagueIds });
      const ownerAsked = askOwner && choices.owner ? choices.owner.id : null;
      await writeStaffNotice(db, tenantId, {
        conversationId: groupId, kind: 'group_created', title: 'Khách tạo nhóm có bạn', body: `${viewer.name} đã tạo nhóm "${title}"${order ? ` (đơn ${order.code})` : ''} và thêm bạn.`.slice(0, 200),
        actorName: viewer.name, actorUserId: null, recipientUserIds: staffIds.filter((sid) => sid !== ownerAsked), recipientPermissions: [], deepLink: `/connect/${groupId}`, sourceKey: `group:${groupId}`,
      });
      if (ownerAsked) {
        await writeStaffNotice(db, tenantId, {
          conversationId: groupId, kind: 'add_people_request', title: 'Khách nhờ thêm người', body: `${viewer.name} nhờ bạn thêm người vào nhóm "${title}".`.slice(0, 200),
          actorName: viewer.name, actorUserId: null, recipientUserIds: [ownerAsked], recipientPermissions: [], deepLink: `/connect/${groupId}`, sourceKey: `group-ask:${groupId}`,
        });
        await store.audit(db, { actorType: 'customer', actorId: viewer.id, action: 'group.ask-owner', targetType: 'conversation', targetId: groupId, detail: { ownerUserId: ownerAsked } });
      }
      if (askInbox) {
        // Như thông báo "khách mới vào" khi chưa có người phụ trách: mọi người giữ quyền Hộp thư chung.
        await writeStaffNotice(db, tenantId, {
          conversationId: groupId, kind: 'add_people_request', title: 'Khách nhờ thêm người', body: `${viewer.name} nhờ thêm người vào nhóm "${title}".`.slice(0, 200),
          actorName: viewer.name, actorUserId: null, recipientUserIds: [], recipientPermissions: [CONNECT_PERMISSIONS.inboxShared], deepLink: `/connect/${groupId}`, sourceKey: `group-ask:${groupId}`,
        });
        await store.audit(db, { actorType: 'customer', actorId: viewer.id, action: 'group.ask-inbox', targetType: 'conversation', targetId: groupId, detail: {} });
      }
      return groupId;
    });
    return (await this.chat.conversationViews(tenantId, viewer, [id]))[0];
  }

  /* ------------------------------------ Nhóm: quyền vào ------------------------------------ */

  private async group(tenantId: string, viewer: Viewer, id: unknown) {
    const access = await this.chat.access(tenantId, viewer, id);
    if (access.conversation.kind !== 'group') throw new ConflictException('Chỉ áp dụng cho nhóm.');
    const db = await this.databases.pool(tenantId);
    const raw = (await db.query<{ row: Record<string, unknown> }>(`SELECT to_jsonb(c) AS row FROM connect_schema.conversations c WHERE c.id = $1`, [access.conversation.id])).rows[0]?.row ?? {};
    return { access, db, raw, extras: groupExtraSettings(access.conversation.group_settings) };
  }

  /* ------------------------------------ Thông tin thêm của nhóm ------------------------------------ */

  async groupMeta(tenantId: string, viewer: Viewer, id: unknown): Promise<ConnectGroupMeta> {
    const { access, db, raw, extras } = await this.group(tenantId, viewer, id);
    const orderId = typeof raw.crm_order_id === 'string' ? raw.crm_order_id : null;
    let linkedOrder: ConnectGroupMeta['linkedOrder'] = null;
    if (orderId) {
      const hasOrders = Boolean((await db.query<{ r: string | null }>(`SELECT to_regclass('crm_schema.sales_orders')::text AS r`)).rows[0]?.r);
      linkedOrder = { id: orderId, code: hasOrders ? ((await db.query<{ code: string }>(`SELECT code FROM crm_schema.sales_orders WHERE id = $1`, [orderId])).rows[0]?.code ?? null) : null };
    }
    const founderKind = raw.created_by_type === 'customer' ? 'customer' : raw.created_by_type === 'staff' ? 'staff' : null;
    const founderId = typeof raw.created_by === 'string' ? raw.created_by : null;
    const names = founderKind && founderId ? await inviterNames(db, [{ kind: founderKind, id: founderId }]) : null;
    return {
      hideHistoryForNew: extras.hideHistoryForNew, archiveOnOrderClose: extras.archiveOnOrderClose, archivedAt: iso(raw.archived_at), linkedOrder,
      founder: founderKind && founderId && names ? { kind: founderKind, id: founderId, name: names(founderKind, founderId) } : null,
      membersInvite: extras.membersInvite, canInvite: !access.conversation.dissolved_at && (access.admin || (access.member && extras.membersInvite)), canManage: access.admin,
    };
  }

  async updateGroupMeta(tenantId: string, viewer: Viewer, id: unknown, body: UpdateConnectGroupMetaBody): Promise<ConnectGroupMeta> {
    const { access } = await this.group(tenantId, viewer, id);
    this.chat.assertActive(access);
    if (!access.admin) throw new ForbiddenException('Chỉ trưởng nhóm hoặc phó nhóm được đổi thiết lập.');
    const patch: Record<string, boolean> = {};
    for (const key of ['hideHistoryForNew', 'archiveOnOrderClose', 'membersInvite'] as const) if (typeof body?.[key] === 'boolean') patch[key] = body[key] as boolean;
    await this.databases.transaction(tenantId, async (tx) => {
      await tx.query(`UPDATE connect_schema.conversations SET group_settings = group_settings || $2::jsonb, updated_at = now() WHERE id = $1`, [access.conversation.id, JSON.stringify(patch)]);
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.meta', targetType: 'conversation', targetId: access.conversation.id, detail: patch });
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'conversation');
    });
    return this.groupMeta(tenantId, viewer, id);
  }

  private async changed(db: store.Db, tenantId: string, conversationId: string, actor: { readonly type: 'staff' | 'customer' | 'system'; readonly id: string | null }, change: 'members' | 'conversation', extra: readonly string[] = []): Promise<void> {
    const customers = (await store.activeParticipants(db, conversationId)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
    await writeChanged(db, tenantId, { conversationId, change, actorType: actor.type, actorId: actor.id, customerRecipientIds: [...new Set([...customers, ...extra])] });
  }

  /* ------------------------------------ Màn 20: link mời nhóm ------------------------------------ */

  private async linkViews(db: store.Db, rows: readonly InvitationJson[]): Promise<GroupInviteLinkView[]> {
    const names = await inviterNames(db, rows.map((r) => ({ kind: (r.created_by_type === 'customer' ? 'customer' : 'staff') as 'staff' | 'customer', id: r.created_by })));
    const short = await shortCodes(db, rows.map((r) => r.id));
    return rows.map((r) => {
      const kind = r.created_by_type === 'customer' ? 'customer' : 'staff';
      return {
        id: r.id, codeHint: r.code_hint, shortCode: short.get(r.id) ?? null, createdBy: { kind, id: r.created_by, name: names(kind, r.created_by) }, expiresAt: iso(r.expires_at) as string,
        maxUses: r.max_uses, usedCount: r.used_count, requireApproval: r.requires_approval === true, state: invitationState(r), createdAt: iso(r.created_at) as string,
      };
    });
  }

  /** Link mời của nhóm: trưởng/phó thấy mọi link; thành viên thấy link mình tạo. */
  async inviteLinks(tenantId: string, viewer: Viewer, id: unknown): Promise<GroupInviteLinkView[]> {
    const { access, db } = await this.group(tenantId, viewer, id);
    const rows = (await db.query<{ row: InvitationJson }>(
      `SELECT to_jsonb(i) AS row FROM connect_schema.customer_invitations i WHERE i.kind = 'group' AND i.group_conversation_id = $1 ORDER BY i.created_at DESC LIMIT 100`,
      [access.conversation.id],
    )).rows.map((r) => r.row).filter((r) => access.admin || createdByViewer(r, viewer));
    return this.linkViews(db, rows);
  }

  /**
   * Tạo link/QR mời vào nhóm có TRUY VẾT ("Mã này do X tạo"): trưởng/phó nhóm (và nhân viên quản lý nhóm) luôn được; thành viên thường khi nhóm bật `membersInvite`,
   * và link của thành viên thường luôn phải duyệt. Hạn và số lượt theo cấu hình công ty. Mã gốc trả đúng một lần.
   */
  async createInviteLink(tenantId: string, tenantCode: string, viewer: Viewer, id: unknown, body: CreateGroupInviteLinkBody): Promise<CreateGroupInviteLinkResponse> {
    const { access, extras } = await this.group(tenantId, viewer, id);
    this.chat.assertActive(access);
    if (!access.admin && !(access.member && extras.membersInvite)) throw new ForbiddenException('Chỉ trưởng nhóm hoặc phó nhóm được tạo link mời.');
    await this.limit('group-link', tenantId, viewer);
    const settings = await this.settings(tenantId);
    const hours = Math.min(Math.max(Math.floor(Number(body?.expiresInHours ?? settings.groupLinkDefaultHours)) || settings.groupLinkDefaultHours, 1), 24 * 365);
    const maxUses = Math.min(Math.max(Math.floor(Number(body?.maxUses ?? settings.groupLinkDefaultUses)) || settings.groupLinkDefaultUses, 1), settings.groupLinkMaxUses);
    const requireApproval = !access.admin || body?.requireApproval !== false;
    const code = randomToken(24);
    const tenantName = await this.chat.tenantDisplayName(tenantId);
    const link = await this.databases.transaction(tenantId, async (db) => {
      if (!(await schemaReady(db, 'customer_invitations', 'created_by_type'))) throw new ConflictException('Máy chủ chưa cập nhật CSDL cho link nhóm có truy vết (migration 0075). Vui lòng thử lại sau.');
      if (viewer.type === 'customer') await this.activeCustomer(db, viewer.id);
      if (body?.replaceMine === true) {
        await db.query(
          `UPDATE connect_schema.customer_invitations SET revoked_at = now() WHERE kind = 'group' AND group_conversation_id = $1 AND created_by = $2 AND created_by_type = $3 AND revoked_at IS NULL`,
          [access.conversation.id, viewer.id, viewer.type],
        );
      }
      // Người mới vào bằng link của KHÁCH thuộc người phụ trách của khách đó; link của nhân viên giữ luật cũ (người tạo link).
      const owner = viewer.type === 'customer' ? ((await directOf(db, viewer.id))?.assigned_user_id ?? null) : null;
      const inserted = await store.insertInvitation(db, {
        tenantId, kind: 'group', codeHash: sha256(code), codeHint: code.slice(-4), label: (access.conversation.title ?? 'Nhóm').slice(0, 120), assignedUserId: owner, groupConversationId: access.conversation.id,
        expiresAt: new Date(Date.now() + hours * 3_600_000), maxUses, createdBy: viewer.id, extra: { createdByType: viewer.type, requiresApproval: requireApproval },
      });
      await store.audit(db, { actorType: viewer.type, actorId: viewer.id, action: 'group.link-create', targetType: 'invitation', targetId: inserted.id, detail: { conversationId: access.conversation.id, hours, maxUses, requireApproval } });
      const row = (await db.query<{ row: InvitationJson }>(`SELECT to_jsonb(i) AS row FROM connect_schema.customer_invitations i WHERE i.id = $1`, [inserted.id])).rows[0].row;
      return (await this.linkViews(db, [row]))[0];
    });
    return { link, code, path: `/${tenantCode}/nhom/${code}`, shareText: `${viewer.name} mời bạn vào nhóm “${access.conversation.title ?? 'trao đổi'}” của ${tenantName} trên ERP Connect.` };
  }

  async revokeInviteLink(tenantId: string, viewer: Viewer, id: unknown, linkId: unknown): Promise<void> {
    const { access } = await this.group(tenantId, viewer, id);
    const lid = requireUuid(linkId, 'Mã link');
    await this.databases.transaction(tenantId, async (db) => {
      const row = (await db.query<{ row: InvitationJson }>(`SELECT to_jsonb(i) AS row FROM connect_schema.customer_invitations i WHERE i.id = $1 AND i.kind = 'group' AND i.group_conversation_id = $2`, [lid, access.conversation.id])).rows[0]?.row;
      if (!row || (!access.admin && !createdByViewer(row, viewer))) throw new NotFoundException('Không tìm thấy link.');
      await db.query(`UPDATE connect_schema.customer_invitations SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1`, [lid]);
      await store.audit(db, { actorType: viewer.type, actorId: viewer.id, action: 'group.link-revoke', targetType: 'invitation', targetId: lid });
    });
  }

  /* ------------------------------------ Màn 24: cây người mời ------------------------------------ */

  private async traceMembers(db: store.Db, conversationId: string): Promise<TraceMember[]> {
    const rows = (await db.query<{ participant_type: 'staff' | 'customer'; participant_id: string; role: string; joined_at: Date | null; display_name: string | null; t: Record<string, unknown> }>(
      `SELECT p.participant_type, p.participant_id, p.role, p.joined_at, a.display_name, to_jsonb(p) AS t
         FROM connect_schema.participants p LEFT JOIN connect_schema.customer_accounts a ON p.participant_type = 'customer' AND a.id = p.participant_id
        WHERE p.conversation_id = $1 AND p.left_at IS NULL ORDER BY p.joined_at`,
      [conversationId],
    )).rows;
    const staffNames = await store.staffNames(db, rows.filter((r) => r.participant_type === 'staff').map((r) => r.participant_id));
    return rows.map((r) => {
      const kind = inviterKind(r.t.invited_by_type);
      const invitedBy = kind ? { kind, id: typeof r.t.invited_by_id === 'string' ? r.t.invited_by_id : null } : null;
      const via = r.t.invited_via;
      return {
        type: r.participant_type, id: r.participant_id, displayName: r.participant_type === 'staff' ? (staffNames.get(r.participant_id) ?? 'Nhân viên') : (r.display_name ?? 'Khách'),
        role: r.role === 'owner' || r.role === 'deputy' ? r.role : 'member', joinedAt: iso(r.joined_at), invitedBy,
        via: via === 'qr' || via === 'link' || via === 'code' || via === 'staff_added' || via === 'added' ? via : null,
      };
    });
  }

  async memberTree(tenantId: string, viewer: Viewer, id: unknown): Promise<ConnectMemberTree> {
    const { access, db, raw } = await this.group(tenantId, viewer, id);
    const members = await this.traceMembers(db, access.conversation.id);
    const founderKind: 'staff' | 'customer' | null = raw.created_by_type === 'customer' ? 'customer' : raw.created_by_type === 'staff' ? 'staff' : null;
    const founder = founderKind && typeof raw.created_by === 'string' ? { type: founderKind, id: raw.created_by } : null;
    const pendingRows = access.admin
      ? (await db.query<{ customer_id: string; display_name: string; requested_at: Date; t: Record<string, unknown> }>(
          `SELECT r.customer_id, a.display_name, r.requested_at, to_jsonb(r) AS t FROM connect_schema.group_join_requests r JOIN connect_schema.customer_accounts a ON a.id = r.customer_id
            WHERE r.conversation_id = $1 ORDER BY r.requested_at`,
          [access.conversation.id],
        )).rows
      : [];
    const pending = pendingRows.map((r) => {
      const kind = inviterKind(r.t.invited_by_type);
      return {
        customerId: r.customer_id, displayName: r.display_name, requestedAt: iso(r.requested_at) as string,
        invitedBy: kind ? { kind, id: typeof r.t.invited_by_id === 'string' ? r.t.invited_by_id : null } : null,
        via: (r.t.invited_via === 'qr' || r.t.invited_via === 'code' || r.t.invited_via === 'link' ? r.t.invited_via : null) as ConnectInviteVia | null,
      };
    });
    const names = await inviterNames(db, [...members.map((m) => m.invitedBy).filter((x): x is NonNullable<typeof x> => Boolean(x)), ...pending.map((p) => p.invitedBy).filter((x): x is NonNullable<typeof x> => Boolean(x))]);
    const known = new Map(members.map((m) => [memberKey(m.type, m.id), m.displayName]));
    return buildMemberTree({ members, founder, pending, canManage: access.admin, names: (kind, mid) => (mid && (kind === 'staff' || kind === 'customer') ? (known.get(memberKey(kind, mid)) ?? names(kind, mid)) : names(kind, mid)) });
  }

  /**
   * Gỡ thành viên (trưởng/phó nhóm, nhân viên quản lý nhóm). `includeBranch`: gỡ luôn mọi người do người đó mời (đệ quy theo vết). Không gỡ trưởng nhóm, không tự gỡ mình;
   * khách quản trị chỉ gỡ được khách. Link mời và yêu cầu chờ duyệt do những người bị gỡ tạo ra trong nhóm này bị thu hồi.
   */
  async removeMember(tenantId: string, viewer: Viewer, id: unknown, body: RemoveGroupMemberBody): Promise<RemoveGroupMemberResponse> {
    const { access, db } = await this.group(tenantId, viewer, id);
    this.chat.assertActive(access);
    if (!access.admin) throw new ForbiddenException('Chỉ trưởng nhóm hoặc phó nhóm được gỡ thành viên.');
    if (body?.memberType !== 'staff' && body?.memberType !== 'customer') throw new BadRequestException('Loại thành viên không hợp lệ.');
    const targetId = requireUuid(body.memberId, 'Mã thành viên');
    await this.limit('member-remove', tenantId, viewer);
    const members = await this.traceMembers(db, access.conversation.id);
    const target = members.find((m) => m.type === body.memberType && m.id === targetId);
    if (!target) throw new NotFoundException('Không tìm thấy thành viên.');
    if (target.role === 'owner') throw new ConflictException('Không gỡ được trưởng nhóm.');
    if (target.type === viewer.type && target.id === viewer.id) throw new ConflictException('Muốn ra khỏi nhóm thì dùng "Rời nhóm".');
    if (viewer.type === 'customer' && target.type === 'staff') throw new ForbiddenException('Khách chỉ gỡ được khách.');
    const keys = new Set([memberKey(target.type, target.id), ...(body.includeBranch === true ? branchOf(memberKey(target.type, target.id), members) : [])]);
    const removable = members.filter((m) => keys.has(memberKey(m.type, m.id)) && m.role !== 'owner' && !(m.type === viewer.type && m.id === viewer.id) && !(viewer.type === 'customer' && m.type === 'staff'));
    await this.databases.transaction(tenantId, async (tx) => {
      for (const m of removable) await store.removeParticipant(tx, access.conversation.id, m.type, m.id);
      const ids = removable.map((m) => m.id);
      if (ids.length > 0) {
        await tx.query(`UPDATE connect_schema.customer_invitations SET revoked_at = now() WHERE kind = 'group' AND group_conversation_id = $1 AND created_by = ANY($2::uuid[]) AND revoked_at IS NULL`, [access.conversation.id, ids]);
        if (await schemaReady(tx, 'group_join_requests', 'invited_by_id')) await tx.query(`DELETE FROM connect_schema.group_join_requests WHERE conversation_id = $1 AND invited_by_id = ANY($2::uuid[])`, [access.conversation.id, ids]);
      }
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: body.includeBranch ? 'group.remove-branch' : 'group.remove', targetType: 'conversation', targetId: access.conversation.id, detail: { removed: removable.map((m) => `${m.type}:${m.id}`) } });
      await this.changed(tx, tenantId, access.conversation.id, viewer, 'members', removable.filter((m) => m.type === 'customer').map((m) => m.id));
    });
    return { removed: removable.map((m) => ({ type: m.type, id: m.id })) };
  }

  /** "Báo cáo spam": lưu báo cáo kèm chuỗi người mời truy ngược; báo nhân viên quản trị nhóm (không có thì người quản lý nhóm khách). Một người báo một thành viên một lần (đang mở). */
  async reportMember(tenantId: string, viewer: Viewer, id: unknown, memberId: unknown, body: ReportGroupMemberBody): Promise<ReportGroupMemberResponse> {
    const { access, db } = await this.group(tenantId, viewer, id);
    if (!access.member) throw new ForbiddenException('Chỉ thành viên nhóm báo cáo được.');
    const targetId = requireUuid(memberId, 'Mã thành viên');
    await this.limit('report', tenantId, viewer);
    const members = await this.traceMembers(db, access.conversation.id);
    const target = members.find((m) => m.id === targetId && (!body?.memberType || m.type === body.memberType));
    if (!target) throw new NotFoundException('Không tìm thấy thành viên.');
    if (target.type === viewer.type && target.id === viewer.id) throw new BadRequestException('Không tự báo cáo mình được.');
    const reason = cleanMessageText(body?.reason ?? '', MAX_REPORT_REASON);
    const names = await inviterNames(db, members.map((m) => m.invitedBy).filter((x): x is NonNullable<typeof x> => Boolean(x)));
    const chain = inviterChain(memberKey(target.type, target.id), members, names);
    if (!(await schemaReady(db, 'member_reports'))) throw new ConflictException('Máy chủ chưa cập nhật CSDL cho báo cáo (migration 0075). Vui lòng thử lại sau.');
    const reportId = await this.databases.transaction(tenantId, async (tx) => {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO connect_schema.member_reports (conversation_id, reported_type, reported_id, reporter_type, reporter_id, reason, inviter_chain) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (conversation_id, reported_id, reporter_id) WHERE resolved_at IS NULL DO NOTHING RETURNING id`,
        [access.conversation.id, target.type, target.id, viewer.type, viewer.id, reason, JSON.stringify(chain)],
      );
      if (!inserted.rows[0]) {
        return (await tx.query<{ id: string }>(`SELECT id FROM connect_schema.member_reports WHERE conversation_id = $1 AND reported_id = $2 AND reporter_id = $3 AND resolved_at IS NULL`, [access.conversation.id, target.id, viewer.id])).rows[0].id;
      }
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'group.report', targetType: 'conversation', targetId: access.conversation.id, detail: { reported: `${target.type}:${target.id}`, chain: chain.map((c) => `${c.kind}:${c.id ?? ''}`) } });
      const staffAdmins = members.filter((m) => m.type === 'staff' && (m.role === 'owner' || m.role === 'deputy') && m.id !== viewer.id).map((m) => m.id);
      const chainText = chain.length > 0 ? ` Người mời: ${chain.map((c) => c.name).join(' ← ')}.` : '';
      await writeStaffNotice(tx, tenantId, {
        conversationId: access.conversation.id, kind: 'member_report', title: 'Báo cáo spam trong nhóm khách', body: `${viewer.name} báo cáo ${target.displayName} trong nhóm "${access.conversation.title ?? 'nhóm'}".${chainText}`.slice(0, 300),
        actorName: viewer.name, actorUserId: viewer.type === 'staff' ? viewer.id : null, recipientUserIds: staffAdmins.length > 0 ? staffAdmins : members.filter((m) => m.type === 'staff' && m.id !== viewer.id).map((m) => m.id), recipientPermissions: [],
        deepLink: `/connect/${access.conversation.id}`, sourceKey: `report:${inserted.rows[0].id}`,
      });
      return inserted.rows[0].id;
    });
    return { reportId, inviterChain: chain };
  }

  /** Báo cáo của một nhóm (NHÂN VIÊN quản trị nhóm hoặc quản lý nhóm khách). */
  async memberReports(tenantId: string, viewer: Viewer, id: unknown): Promise<ConnectMemberReportView[]> {
    if (viewer.type !== 'staff') throw new NotFoundException('Không tìm thấy.');
    const { access, db } = await this.group(tenantId, viewer, id);
    if (!access.admin) throw new ForbiddenException('Chỉ trưởng nhóm, phó nhóm hoặc người quản lý nhóm khách xem được báo cáo.');
    if (!(await schemaReady(db, 'member_reports'))) return [];
    const rows = (await db.query<{ id: string; reported_type: 'staff' | 'customer'; reported_id: string; reporter_type: 'staff' | 'customer'; reporter_id: string; reason: string; inviter_chain: ConnectInviterRef[]; created_at: Date }>(
      `SELECT id, reported_type, reported_id, reporter_type, reporter_id, reason, inviter_chain, created_at FROM connect_schema.member_reports WHERE conversation_id = $1 AND resolved_at IS NULL ORDER BY created_at DESC LIMIT 100`,
      [access.conversation.id],
    )).rows;
    const names = await inviterNames(db, rows.flatMap((r) => [{ kind: r.reported_type, id: r.reported_id }, { kind: r.reporter_type, id: r.reporter_id }]));
    return rows.map((r) => ({
      id: r.id, reported: { kind: r.reported_type, id: r.reported_id, name: names(r.reported_type, r.reported_id) }, reporter: { kind: r.reporter_type, id: r.reporter_id, name: names(r.reporter_type, r.reporter_id) },
      reason: r.reason, inviterChain: Array.isArray(r.inviter_chain) ? r.inviter_chain : [], createdAt: iso(r.created_at) as string,
    }));
  }

  /* ------------------------------------ Màn 21: xem trước lời mời nhóm ------------------------------------ */

  /** Công khai (bên gọi đã giới hạn theo IP): tên nhóm, số thành viên, người mời và vai trò, mã. Lời mời hết hạn/không phải link nhóm → 404 chung. */
  async invitePreview(tenant: { id: string; slug: string; name: string }, invitationCode: unknown): Promise<ConnectGroupInvitePreview> {
    const code = typeof invitationCode === 'string' ? invitationCode.trim() : '';
    if (!code || code.length > 200) throw new NotFoundException('Lời mời không còn hiệu lực.');
    const db = await this.databases.pool(tenant.id);
    const invitation = await store.usableInvitation(db, sha256(code));
    if (!invitation || invitation.kind !== 'group' || !invitation.group_conversation_id) throw new NotFoundException('Lời mời không còn hiệu lực.');
    const group = await store.conversationById(db, invitation.group_conversation_id);
    if (!group || group.kind !== 'group' || group.dissolved_at) throw new NotFoundException('Lời mời không còn hiệu lực.');
    const members = await store.activeParticipants(db, group.id);
    const by = inviterOfInvitation(invitation);
    const names = await inviterNames(db, [by]);
    const inviterRole = by.id ? members.find((m) => m.participant_type === by.kind && m.participant_id === by.id) : undefined;
    const role = (inviterRole?.role as string | undefined) ?? null;
    const short = (await shortCodes(db, [invitation.id])).get(invitation.id) ?? null;
    return {
      tenantCode: tenant.slug, tenantName: tenant.name, groupTitle: group.title ?? 'Nhóm', memberCount: members.length, hasAvatar: group.avatar_version !== null,
      inviterName: by.kind === 'company_link' ? null : names(by.kind, by.id), inviterRoleLabel: role === 'owner' || role === 'deputy' ? 'Quản trị viên nhóm' : null,
      code: short ?? `…${invitation.code_hint}`, requireApproval: invitation.requires_approval || (group.group_settings as { joinApproval?: boolean }).joinApproval === true,
    };
  }

  /* ------------------------------------ Lưu trữ nhóm khi đơn đóng (phần W4 gọi) ------------------------------------ */

  /**
   * Đơn hàng CRM đã đóng (hoàn tất/huỷ): LƯU TRỮ mọi nhóm gắn đơn đó có bật "lưu trữ khi đóng đơn". Nhóm lưu trữ chỉ còn xem lại (như nhóm đã giải tán: không gửi tin,
   * link mời bị thu hồi, yêu cầu chờ duyệt bị bỏ) và có tin hệ thống `group.archived`. Gọi lại nhiều lần an toàn. Trả số nhóm vừa lưu trữ.
   * Dùng `db` của giao dịch bên gọi nếu có (để cùng giao dịch với việc đóng đơn), không thì tự mở giao dịch.
   */
  async archiveGroupsForOrder(tenantId: string, orderId: string, options: { readonly db?: store.Db; readonly orderCode?: string | null } = {}): Promise<number> {
    const id = requireUuid(orderId, 'Mã đơn hàng');
    const work = async (db: store.Db): Promise<number> => {
      if (!(await schemaReady(db, 'conversations', 'archived_at')) || !(await schemaReady(db, 'conversations', 'crm_order_id'))) return 0;
      const groups = (await db.query<{ id: string }>(
        `UPDATE connect_schema.conversations SET archived_at = now(), dissolved_at = coalesce(dissolved_at, now()), updated_at = now()
          WHERE kind = 'group' AND crm_order_id = $1 AND archived_at IS NULL AND dissolved_at IS NULL AND coalesce((group_settings->>'archiveOnOrderClose')::boolean, false)
          RETURNING id`,
        [id],
      )).rows;
      for (const g of groups) {
        await db.query(`UPDATE connect_schema.customer_invitations SET revoked_at = now() WHERE group_conversation_id = $1 AND revoked_at IS NULL`, [g.id]);
        await db.query(`DELETE FROM connect_schema.group_join_requests WHERE conversation_id = $1`, [g.id]);
        const body = `Nhóm đã được lưu trữ vì đơn hàng${options.orderCode ? ` ${options.orderCode}` : ''} đã đóng`.slice(0, 200);
        const { row } = await store.insertMessage(db, { conversationId: g.id, senderType: 'system', senderId: null, senderName: 'Hệ thống', body, clientMsgId: null, kind: 'system', systemEvent: { type: CONNECT_GROUP_ARCHIVED_SYSTEM_EVENT, orderId: id } });
        await store.touchConversationLast(db, g.id, body, row.created_at);
        await store.audit(db, { actorType: 'system', actorId: null, action: 'group.archive', targetType: 'conversation', targetId: g.id, detail: { orderId: id } });
        await this.changed(db, tenantId, g.id, { type: 'system', id: null }, 'conversation');
      }
      return groups.length;
    };
    return options.db ? work(options.db) : this.databases.transaction(tenantId, work);
  }

  /** Đơn mở lại: bỏ lưu trữ các nhóm đã lưu trữ VÌ đơn đó (không đụng nhóm do trưởng nhóm tự giải tán). */
  async restoreGroupsForOrder(tenantId: string, orderId: string, options: { readonly db?: store.Db } = {}): Promise<number> {
    const id = requireUuid(orderId, 'Mã đơn hàng');
    const work = async (db: store.Db): Promise<number> => {
      if (!(await schemaReady(db, 'conversations', 'archived_at'))) return 0;
      const groups = (await db.query<{ id: string }>(`UPDATE connect_schema.conversations SET archived_at = NULL, dissolved_at = NULL, updated_at = now() WHERE kind = 'group' AND crm_order_id = $1 AND archived_at IS NOT NULL RETURNING id`, [id])).rows;
      for (const g of groups) {
        await store.audit(db, { actorType: 'system', actorId: null, action: 'group.unarchive', targetType: 'conversation', targetId: g.id, detail: { orderId: id } });
        await this.changed(db, tenantId, g.id, { type: 'system', id: null }, 'conversation');
      }
      return groups.length;
    };
    return options.db ? work(options.db) : this.databases.transaction(tenantId, work);
  }
}

/** DTO phía KHÁCH của yêu cầu đồng nghiệp: bỏ người phụ trách và mã khách mời (thông tin nội bộ của doanh nghiệp). */
export function customerRequestView(view: StaffColleagueRequestView): ColleagueRequestView {
  return { id: view.id, accountId: view.accountId, displayName: view.displayName, invitedBy: view.invitedBy, via: view.via, permissions: view.permissions, status: view.status, createdAt: view.createdAt, decidedAt: view.decidedAt };
}
