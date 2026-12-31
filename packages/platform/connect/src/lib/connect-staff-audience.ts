/**
 * NHÂN VIÊN THẤY ĐƯỢC một hội thoại khách (phần THUẦN, không NestJS): realtime-api dùng để gửi tín hiệu `connect.staff.changed` KÈM mã hội thoại tới đúng những người
 * này (phòng riêng của từng người), thay cho tín hiệu không mã tới mọi nhân viên của công ty.
 *
 * Cùng luật với các đường đọc của nhân viên (`ConnectStaffService.conversationFor`, `ConnectScope.predicate`):
 *  - Nhóm khách: CHỈ thành viên nhân viên đang trong nhóm (luật 29/12: kể cả quản trị, người quản lý nhóm cũng không thấy nhóm mình không tham gia).
 *  - Hội thoại 1-1 riêng (`peer_staff_id`): chỉ đúng nhân viên đó.
 *  - Hội thoại chính của khách: người xem tất cả, người phụ trách, thành viên hội thoại, người/đơn vị được giao (còn hạn), mức chia sẻ "Toàn công ty" / "Phòng ban"
 *    (theo nhánh của người phụ trách và phạm vi được cấp), Hộp thư chung khi chưa ai phụ trách.
 * Không chắc (lỗi DB, thiếu bảng): ném lỗi để bên gọi quay về tín hiệu không mã như cũ.
 */
import { CONNECT_PERMISSIONS } from '@enterprise-platform/contracts-connect';
import { TENANT_ADMIN_ROLE, tenantActionAcceptors, tenantActionHeld } from '@enterprise-platform/contracts-identity';
import type { ConnectDatabases } from './connect-deps.js';
import { ConnectScope, type ScopeActor, type ScopeContext } from './connect-scope.js';

export interface ConnectAudienceDb {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}

/** Trần người nhận một tín hiệu (như trần của các tín hiệu khác tới nhân viên). */
export const CONNECT_AUDIENCE_MAX = 500;

/** Quyền Connect liên quan tới phạm vi xem, và quyền tổng (`tenant.manage`) bao hết như `staffCan`. */
const RELEVANT_ACTIONS = [CONNECT_PERMISSIONS.inboxView, CONNECT_PERMISSIONS.inviteManage, CONNECT_PERMISSIONS.customerViewAll, CONNECT_PERMISSIONS.inboxShared];
const RELEVANT_KEYS = [...new Set(['tenant.manage', ...RELEVANT_ACTIONS.flatMap((action) => tenantActionAcceptors(action))])];

/** Người dùng đang hoạt động, cờ quản trị tenant và các khoá quyền họ giữ trong tập liên quan (qua vai trò hoặc cấp riêng); lọc người không có quyền ở JS. */
const HOLDERS_SQL = `SELECT users.id::text AS id,
       EXISTS (SELECT 1 FROM core_schema.user_roles ur JOIN core_schema.roles r ON r.id = ur.role_id WHERE ur.user_id = users.id AND r.key = $2) AS admin,
       ARRAY(
         SELECT pa.action_key FROM core_schema.user_roles ur
           JOIN core_schema.role_permissions rp ON rp.role_id = ur.role_id
           JOIN core_schema.permission_actions pa ON pa.permission_id = rp.permission_id
          WHERE ur.user_id = users.id AND pa.action_key = ANY($1::text[])
         UNION
         SELECT g.action_key FROM core_schema.user_permission_grants g WHERE g.user_id = users.id AND g.action_key = ANY($1::text[])
       ) AS keys
  FROM core_schema.users users
 WHERE users.status = 'active' AND users.is_active = true`;

/** Cờ phạm vi của một nhân viên từ vai trò/quyền (cùng cách tính với `ConnectStaffService.scopeActor` + `staffHasAccess`); không có quyền vào Connect: null. */
export function audienceActor(userId: string, admin: boolean, keys: readonly string[]): ScopeActor | null {
  const can = (action: string) => admin || keys.includes('tenant.manage') || tenantActionHeld(keys, action);
  if (!can(CONNECT_PERMISSIONS.inboxView) && !can(CONNECT_PERMISSIONS.inviteManage)) return null;
  const personalOnly = !can(CONNECT_PERMISSIONS.inboxView);
  return { userId: userId.toLowerCase(), viewAll: !personalOnly && can(CONNECT_PERMISSIONS.customerViewAll), inboxShared: !personalOnly && can(CONNECT_PERMISSIONS.inboxShared), messageAny: false, personalOnly };
}

/** Nhân viên có quyền vào Connect của tenant (đọc thẳng bảng vai trò/quyền). */
export async function connectAudienceHolders(db: ConnectAudienceDb): Promise<ScopeActor[]> {
  const rows = (await db.query<{ id: string; admin: boolean | null; keys: string[] | null }>(HOLDERS_SQL, [RELEVANT_KEYS, TENANT_ADMIN_ROLE])).rows;
  return rows.map((row) => audienceActor(row.id, Boolean(row.admin), row.keys ?? [])).filter((actor): actor is ScopeActor => actor !== null);
}

/** Dữ kiện của hội thoại cần để tính người thấy. */
export interface AudienceFacts {
  readonly kind: 'direct' | 'group';
  readonly peerStaffId: string | null;
  readonly ownerId: string | null;
  readonly shareLevel: string | null;
  readonly staffMembers: readonly string[];
  readonly userShares: readonly string[];
  readonly unitShares: readonly string[];
}

export async function audienceFacts(db: ConnectAudienceDb, conversationId: string): Promise<AudienceFacts | null> {
  const row = (await db.query<{ kind: 'direct' | 'group'; peer_staff_id: string | null; customer_id: string | null; assigned_user_id: string | null; share_level: string | null }>(
    `SELECT c.kind, c.peer_staff_id::text AS peer_staff_id, c.customer_id::text AS customer_id, c.assigned_user_id::text AS assigned_user_id, ca.share_level
       FROM connect_schema.conversations c LEFT JOIN connect_schema.customer_accounts ca ON ca.id = c.customer_id
      WHERE c.id = $1::uuid`,
    [conversationId],
  )).rows[0];
  if (!row) return null;
  const members = (await db.query<{ id: string }>(
    `SELECT participant_id::text AS id FROM connect_schema.participants WHERE conversation_id = $1::uuid AND participant_type = 'staff' AND left_at IS NULL LIMIT ${CONNECT_AUDIENCE_MAX}`,
    [conversationId],
  )).rows.map((r) => r.id.toLowerCase());
  const main = row.kind === 'direct' && !row.peer_staff_id && row.customer_id;
  const shares = main
    ? (await db.query<{ grantee_type: string; grantee_id: string }>(
        `SELECT grantee_type, grantee_id::text AS grantee_id FROM connect_schema.customer_shares
          WHERE customer_id = $1::uuid AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
        [row.customer_id],
      )).rows
    : [];
  return {
    kind: row.kind,
    peerStaffId: row.peer_staff_id?.toLowerCase() ?? null,
    ownerId: row.assigned_user_id?.toLowerCase() ?? null,
    shareLevel: row.share_level,
    staffMembers: members,
    userShares: shares.filter((s) => s.grantee_type === 'user').map((s) => s.grantee_id.toLowerCase()),
    unitShares: shares.filter((s) => s.grantee_type === 'unit').map((s) => s.grantee_id.toLowerCase()),
  };
}

/**
 * Tập người thấy từ dữ kiện + danh sách người có quyền. `contextOf` chỉ được gọi khi cần nhánh đơn vị (khách để mức "Phòng ban" hoặc giao cho đơn vị) và người đó chưa
 * thấy bằng luật rẻ hơn. Thuần để kiểm thử.
 */
export async function audienceOf(facts: AudienceFacts, holders: readonly ScopeActor[], contextOf: (actor: ScopeActor) => Promise<ScopeContext>): Promise<string[]> {
  if (facts.kind === 'group') return [...new Set(facts.staffMembers)].slice(0, CONNECT_AUDIENCE_MAX);
  if (facts.peerStaffId) return [facts.peerStaffId];
  const out = new Set<string>([...(facts.ownerId ? [facts.ownerId] : []), ...facts.staffMembers, ...facts.userShares]);
  const needsBranch = facts.unitShares.length > 0 || (facts.shareLevel === 'unit' && facts.ownerId !== null);
  for (const actor of holders) {
    if (out.has(actor.userId)) continue;
    if (actor.viewAll) out.add(actor.userId);
    else if (!actor.personalOnly && facts.shareLevel === 'company') out.add(actor.userId);
    else if (!actor.personalOnly && actor.inboxShared && facts.ownerId === null) out.add(actor.userId);
    else if (needsBranch) {
      const ctx = await contextOf(actor);
      const chain = new Set(ctx.unitChain.map((id) => id.toLowerCase()));
      const viaUnit = facts.unitShares.some((unit) => chain.has(unit));
      const viaBranch = !actor.personalOnly && facts.shareLevel === 'unit' && facts.ownerId !== null && ctx.branchUserIds.some((id) => id.toLowerCase() === facts.ownerId);
      if (viaUnit || viaBranch) out.add(actor.userId);
    }
    if (out.size >= CONNECT_AUDIENCE_MAX) break;
  }
  return [...out].slice(0, CONNECT_AUDIENCE_MAX);
}

const HOLDERS_TTL_MS = 60_000;
const CONTEXT_TTL_MS = 5 * 60_000;

/**
 * Bộ tính người thấy có nhớ tạm theo tenant: danh sách người có quyền (60 giây), nhánh đơn vị của từng người (5 phút). Dữ kiện hội thoại luôn đọc mới (thành viên,
 * phụ trách đổi ngay trước sự kiện).
 */
export class ConnectStaffAudience {
  private readonly holders = new Map<string, { readonly at: number; readonly value: Promise<ScopeActor[]> }>();
  private readonly contexts = new Map<string, { readonly at: number; readonly value: Promise<ScopeContext> }>();

  constructor(
    private readonly pool: (tenantId: string) => Promise<ConnectAudienceDb>,
    private readonly now: () => number = Date.now,
  ) {}

  async forConversation(tenantId: string, conversationId: string): Promise<string[] | null> {
    const db = await this.pool(tenantId);
    const facts = await audienceFacts(db, conversationId);
    if (!facts) return null;
    // Nhóm và 1-1 riêng không cần danh sách người có quyền.
    const holders = facts.kind === 'direct' && !facts.peerStaffId ? await this.holdersOf(tenantId, db) : [];
    const scope = new ConnectScope({ pool: async () => db, transaction: () => Promise.reject(new Error('read-only')) } as unknown as ConnectDatabases);
    return audienceOf(facts, holders, (actor) => this.contextOf(tenantId, actor, scope));
  }

  private holdersOf(tenantId: string, db: ConnectAudienceDb): Promise<ScopeActor[]> {
    const cached = this.holders.get(tenantId);
    if (cached && this.now() - cached.at < HOLDERS_TTL_MS) return cached.value;
    const value = connectAudienceHolders(db);
    value.catch(() => this.holders.delete(tenantId));
    this.holders.set(tenantId, { at: this.now(), value });
    return value;
  }

  private contextOf(tenantId: string, actor: ScopeActor, scope: ConnectScope): Promise<ScopeContext> {
    const key = `${tenantId}:${actor.userId}:${actor.personalOnly ? 'p' : 'f'}`;
    const cached = this.contexts.get(key);
    if (cached && this.now() - cached.at < CONTEXT_TTL_MS) return cached.value;
    if (this.contexts.size > 5_000) this.contexts.clear();
    const value = scope.context(tenantId, actor);
    value.catch(() => this.contexts.delete(key));
    this.contexts.set(key, { at: this.now(), value });
    return value;
  }
}
