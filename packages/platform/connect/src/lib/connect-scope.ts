import { CONNECT_DATA_SCOPE_AREA, type ConnectScopeSettings, type ShareLevel, SHARE_LEVELS } from '@enterprise-platform/contracts-connect';
import { membersOfUnits, resolveDataScope } from '@enterprise-platform/platform-data-scope';
import type { ConnectDatabases } from './connect-deps.js';
import type { Db } from './connect-store.js';

/** Quyền của nhân viên đang xem (đã tính từ vai trò/quyền ở tầng gọi). */
export interface ScopeActor {
  readonly userId: string;
  /** Có `connect.customer.view_all` hoặc là quản trị. */
  readonly viewAll: boolean;
  /** Có `connect.inbox.shared`: thấy khách chưa có người phụ trách. */
  readonly inboxShared: boolean;
  /** Có `connect.customer.message`: nhắn riêng với khách ngoài phạm vi. */
  readonly messageAny: boolean;
  /**
   * Chỉ có quyền mời khách (`connect.invite.manage`), KHÔNG có `connect.inbox.view`: phạm vi chỉ gồm khách CỦA MÌNH (mình phụ trách, mình là thành viên hội thoại,
   * được giao đích danh hoặc đơn vị mình được giao). Không thấy khách theo mức chia sẻ "Toàn công ty"/"Phòng ban" và không thấy Chờ nhận.
   */
  readonly personalOnly?: boolean;
  /**
   * Số hiệu quyền (`authorizationRevision`) của lượt kiểm quyền vừa xong. Có thì phạm vi đã tính được giữ theo số hiệu này:
   * đổi vai trò, quyền hay phạm vi xem theo nhánh làm số hiệu đổi nên phạm vi được tính lại ngay.
   */
  readonly revision?: string;
}

export interface ScopeContext extends ScopeActor {
  /** Đơn vị của người xem cùng mọi đơn vị cha (để khớp lượt giao cho cả đơn vị). */
  readonly unitChain: readonly string[];
  /** Nhân viên thuộc đơn vị của người xem (gồm đơn vị con) và nhánh được cấp phạm vi xem: khách ở mức "Phòng ban" của họ hiện cho người xem. */
  readonly branchUserIds: readonly string[];
}

export const DEFAULT_SCOPE_SETTINGS: ConnectScopeSettings = { defaultShareLevel: 'private', ownersMayChangeShare: true, allowGroupDm: true, notifyOwnerOnDm: true, customerPushPreview: true, zaloNoticeDailyMax: 200, welcomeEnabled: false, welcomeMessage: '', customerAutoDeleteAllowed: true, customerExportAllowed: true, inviteExpiryHours: null };

/** "Hạn link mời" đọc từ DB (cột `invite_link_hours`, 0 = không hết hạn): số giờ nguyên 1–8760 (cùng ràng buộc cột của 0083); 0 hoặc giá trị lạ là `null` = không hết hạn. */
export function inviteExpiryHoursOf(value: unknown): number | null {
  const hours = Number(value);
  return Number.isInteger(hours) && hours > 0 && hours <= 8760 ? hours : null;
}

/** Dòng cấu hình đọc bằng `to_jsonb`: DB chưa chạy migration 0066 (thiếu cột tin chào, QR công ty) vẫn đọc được, cột thiếu coi như mặc định. */
export interface SettingsJson {
  readonly default_share_level?: ShareLevel;
  readonly owners_may_change_share?: boolean;
  readonly allow_group_dm?: boolean;
  readonly notify_owner_on_dm?: boolean;
  readonly customer_push_preview?: boolean;
  readonly zalo_notice_daily_max?: number;
  readonly welcome_enabled?: boolean;
  readonly welcome_message?: string;
  readonly customer_auto_delete_allowed?: boolean;
  readonly customer_export_allowed?: boolean;
  /** "Hạn link mời" (giờ, 0 = không hết hạn), migration core 0083. */
  readonly invite_link_hours?: number;
  readonly company_link_code?: string | null;
  readonly company_link_invitation_id?: string | null;
}

export async function settingsRow(db: Pick<Db, 'query'>): Promise<SettingsJson | undefined> {
  return (await db.query<{ row: SettingsJson }>(`SELECT to_jsonb(s) AS row FROM connect_schema.settings s WHERE id = 1`)).rows[0]?.row;
}

const ACTIVE_ASSIGNMENT = `a.deleted_at IS NULL AND a.status = 'active'
  AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE)
  AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)`;

/** Điều kiện "chủ của khách": người phụ trách = người được phân công hội thoại riêng với khách. */
const OWNER_SQL = (alias: string) => `(SELECT dc.assigned_user_id FROM connect_schema.conversations dc WHERE dc.kind = 'direct' AND dc.peer_staff_id IS NULL AND dc.customer_id = ${alias}.id LIMIT 1)`;

/**
 * Phạm vi xem khách của NHÂN VIÊN trong một tenant. Một khách hiện cho nhân viên khi (một trong):
 * có quyền xem tất cả; là người phụ trách; là thành viên hội thoại riêng với khách (được mời / nhắn riêng); được giao đích danh (hoặc đơn vị của mình được giao) còn hạn;
 * khách chưa có người phụ trách và mình có quyền Hộp thư chung; khách để mức "Toàn công ty"; khách để mức "Phòng ban" và người phụ trách cùng nhánh đơn vị với mình
 * (hoặc nằm trong nhánh mình được cấp phạm vi xem).
 * Áp ở MÁY CHỦ cho mọi đường đọc: danh sách, tìm kiếm, mở theo id, chọn khách vào nhóm. Chỉ nội bộ nhân viên; khách không bao giờ thấy phạm vi này.
 */
/** Thời gian giữ phạm vi đã tính của một nhân viên (đơn vị của mình, nhánh dưới, phạm vi được cấp). */
export const SCOPE_CONTEXT_TTL_MS = 15_000;

type ScopeParts = Pick<ScopeContext, 'unitChain' | 'branchUserIds'>;

export class ConnectScope {
  /**
   * Phần tính từ sơ đồ tổ chức và phạm vi được cấp, theo (tenant, người, chỉ-khách-của-mình, số hiệu quyền). Mỗi lần tính tốn
   * 4–6 truy vấn (2 truy vấn đệ quy); danh sách chat, hộp thư, số đếm và khung chat của cùng một người gọi liên tục.
   * Chỉ giữ khi người gọi mang số hiệu quyền (`ScopeActor.revision`, có sẵn trên principal đã giải quyền). Đổi vai trò/quyền/
   * phạm vi cấp: số hiệu quyền đổi nên tính lại ngay. Đổi sơ đồ tổ chức (đơn vị, phân công): có hiệu lực sau tối đa
   * {@link SCOPE_CONTEXT_TTL_MS}. Lỗi không được giữ.
   */
  private readonly parts = new Map<string, { at: number; value: Promise<ScopeParts> }>();

  constructor(
    private readonly databases: ConnectDatabases,
    private readonly ttlMs = SCOPE_CONTEXT_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  async settings(db: Db): Promise<ConnectScopeSettings> {
    const row = await settingsRow(db);
    if (!row) return DEFAULT_SCOPE_SETTINGS;
    const d = DEFAULT_SCOPE_SETTINGS;
    return {
      defaultShareLevel: row.default_share_level && SHARE_LEVELS.includes(row.default_share_level) ? row.default_share_level : 'private',
      ownersMayChangeShare: row.owners_may_change_share ?? d.ownersMayChangeShare, allowGroupDm: row.allow_group_dm ?? d.allowGroupDm, notifyOwnerOnDm: row.notify_owner_on_dm ?? d.notifyOwnerOnDm,
      customerPushPreview: row.customer_push_preview ?? d.customerPushPreview, zaloNoticeDailyMax: row.zalo_notice_daily_max ?? d.zaloNoticeDailyMax,
      welcomeEnabled: row.welcome_enabled ?? false, welcomeMessage: row.welcome_message ?? '',
      customerAutoDeleteAllowed: row.customer_auto_delete_allowed ?? true, customerExportAllowed: row.customer_export_allowed ?? true,
      inviteExpiryHours: inviteExpiryHoursOf(row.invite_link_hours),
    };
  }

  async context(tenantId: string, actor: ScopeActor): Promise<ScopeContext> {
    if (actor.viewAll) return { ...actor, unitChain: [], branchUserIds: [] };
    // Không có số hiệu quyền thì không giữ gì (không chứng minh được phạm vi cấp chưa đổi): tính thẳng như trước.
    if (actor.revision === undefined) return { ...actor, ...(await this.computeParts(tenantId, actor)) };
    const key = `${tenantId}:${actor.userId}:${actor.personalOnly ? 'personal' : 'full'}:${actor.revision}`;
    const cached = this.parts.get(key);
    if (cached && this.now() - cached.at < this.ttlMs) return { ...actor, ...(await cached.value) };
    const value = this.computeParts(tenantId, actor);
    const entry = { at: this.now(), value };
    if (this.parts.size >= 2000 && !this.parts.has(key)) this.parts.delete(this.parts.keys().next().value as string);
    this.parts.set(key, entry);
    value.catch(() => {
      if (this.parts.get(key) === entry) this.parts.delete(key);
    });
    return { ...actor, ...(await value) };
  }

  private async computeParts(tenantId: string, actor: ScopeActor): Promise<ScopeParts> {
    const db = await this.databases.pool(tenantId);
    const direct = await db.query<{ id: string }>(
      `SELECT DISTINCT pos.parent_id AS id
         FROM core_schema.organization_node_assignments a
         JOIN core_schema.organization_nodes pos ON pos.id = a.node_id AND pos.category = 'position' AND pos.deleted_at IS NULL
        WHERE pos.parent_id IS NOT NULL AND (a.user_id = $1::uuid OR a.employee_id IN (SELECT id FROM core_schema.employees WHERE user_id = $1::uuid AND deleted_at IS NULL))
          AND ${ACTIVE_ASSIGNMENT}`,
      [actor.userId],
    );
    const own = direct.rows.map((row) => row.id);
    let unitChain: string[] = [];
    let branchUserIds: string[] = [];
    if (own.length > 0) {
      unitChain = (await db.query<{ id: string }>(
        `WITH RECURSIVE up AS (
           SELECT n.id, n.parent_id FROM core_schema.organization_nodes n WHERE n.id = ANY($1::uuid[]) AND n.category = 'unit' AND n.deleted_at IS NULL
           UNION
           SELECT p.id, p.parent_id FROM core_schema.organization_nodes p JOIN up ON p.id = up.parent_id WHERE p.category = 'unit' AND p.deleted_at IS NULL
         ) SELECT id::text FROM up`,
        [own],
      )).rows.map((row) => row.id);
      // Chỉ có quyền mời: không cần nhánh dưới (khách mức "Phòng ban" không thuộc phạm vi của họ).
      if (actor.personalOnly) return { unitChain, branchUserIds: [] };
      const down = (await db.query<{ id: string }>(
        `WITH RECURSIVE tree AS (
           SELECT n.id FROM core_schema.organization_nodes n WHERE n.id = ANY($1::uuid[]) AND n.category = 'unit' AND n.deleted_at IS NULL
           UNION
           SELECT c.id FROM core_schema.organization_nodes c JOIN tree t ON c.parent_id = t.id WHERE c.category = 'unit' AND c.deleted_at IS NULL
         ) SELECT id::text FROM tree`,
        [own],
      )).rows.map((row) => row.id);
      branchUserIds = (await membersOfUnits(db, down)).userIds;
    }
    if (actor.personalOnly) return { unitChain, branchUserIds };
    const granted = await resolveDataScope(db, actor.userId, CONNECT_DATA_SCOPE_AREA);
    if (granted) branchUserIds = [...new Set([...branchUserIds, ...granted.userIds])];
    return { unitChain, branchUserIds };
  }

  /**
   * Điều kiện SQL "nhân viên thấy khách `alias`" (alias là bảng customer_accounts). Thêm tham số vào `values` và trả mảnh SQL.
   * Người xem tất cả: luôn đúng.
   */
  predicate(ctx: ScopeContext, alias: string, values: unknown[]): string {
    if (ctx.viewAll) return 'true';
    const push = (value: unknown): string => {
      values.push(value);
      return `$${values.length}`;
    };
    const user = push(ctx.userId);
    const owner = OWNER_SQL(alias);
    const parts = [
      `${owner} = ${user}::uuid`,
      `EXISTS (SELECT 1 FROM connect_schema.participants pp JOIN connect_schema.conversations pc ON pc.id = pp.conversation_id AND pc.kind = 'direct' AND pc.peer_staff_id IS NULL AND pc.customer_id = ${alias}.id
                WHERE pp.participant_type = 'staff' AND pp.participant_id = ${user}::uuid AND pp.left_at IS NULL)`,
      `EXISTS (SELECT 1 FROM connect_schema.customer_shares s WHERE s.customer_id = ${alias}.id AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now())
                AND ((s.grantee_type = 'user' AND s.grantee_id = ${user}::uuid) OR (s.grantee_type = 'unit' AND s.grantee_id = ANY(${push(ctx.unitChain)}::uuid[]))))`,
    ];
    // Người chỉ có quyền mời: chỉ khách của mình (ba điều kiện trên). Người dùng Khách hàng đầy đủ: thêm khách theo mức chia sẻ và Hộp thư chung.
    if (!ctx.personalOnly) {
      parts.push(`${alias}.share_level = 'company'`, `(${alias}.share_level = 'unit' AND ${owner} = ANY(${push(ctx.branchUserIds)}::uuid[]))`);
      if (ctx.inboxShared) parts.push(`${owner} IS NULL`);
    }
    return `(${parts.join(' OR ')})`;
  }

  /** Lọc một danh sách khách theo phạm vi (dùng khi chọn khách vào nhóm, mở theo id). */
  async visibleCustomerIds(db: Db, ctx: ScopeContext, ids: readonly string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const values: unknown[] = [unique];
    const result = await db.query<{ id: string }>(`SELECT ca.id FROM connect_schema.customer_accounts ca WHERE ca.id = ANY($1::uuid[]) AND ${this.predicate(ctx, 'ca', values)}`, values);
    return new Set(result.rows.map((row) => row.id));
  }

  async canSee(db: Db, ctx: ScopeContext, customerId: string): Promise<boolean> {
    return (await this.visibleCustomerIds(db, ctx, [customerId])).has(customerId);
  }
}
