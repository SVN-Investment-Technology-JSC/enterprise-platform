import type { PoolClient } from 'pg';
import { schemaReady } from '@enterprise-platform/adapter-database';

type Queryable = Pick<PoolClient, 'query'>;

const TODAY_SQL = `(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;
const INACTIVE_EMPLOYMENT = ['RESIGNED', 'TERMINATED'];
const MAX_CHAIN = 50;

/**
 * Bậc dự phòng cuối của "quản lý trực tiếp": nhân viên không có "Báo cáo cho" nào dẫn tới người đang giữ chức danh
 * (Core) thì người giữ chức danh dự phòng cuối duyệt. HRM không gán quản lý nên không còn lớp nào nằm giữa.
 * Chức danh này do tenant cấu hình (`approval_policy_settings.last_resort_position_id`); chưa cấu hình thì không có bậc này.
 */

export interface OrgPosition {
  id: string;
  name: string;
  reportsToId: string | null;
}

/** Một người đang giữ một chức danh (phân công đang hiệu lực, tài khoản đang hoạt động). */
export interface OrgHolder {
  positionId: string;
  isPrimary: boolean;
  overrideId: string | null;
  employeeId: string;
  userId: string;
  name: string;
  email: string | null;
  code: string | null;
  inactive: boolean;
}

export interface OrgEmployee {
  employeeId: string;
  userId: string | null;
  inactive: boolean;
}

/**
 * Quản lý trực tiếp TẠM THỜI (lệnh điều động đã có hiệu lực; Core `acting_managers`, migration core 0028): trong
 * [fromDate, toDate] (giờ VN) quản lý trực tiếp của `userId` là `managerUserId`, thay cho chuỗi "Báo cáo cho".
 */
export interface OrgActingManager {
  userId: string;
  managerUserId: string;
  fromDate: string;
  toDate: string;
}

export interface OrgFacts {
  positions: OrgPosition[];
  /** Đã xếp chức danh chính trước. */
  holders: OrgHolder[];
  employees: OrgEmployee[];
  /** Chức danh dự phòng cuối do tenant chọn; thiếu hoặc null = không dùng bậc dự phòng cuối. */
  lastResortPositionId?: string | null;
  /** Các khoảng quản lý trực tiếp tạm thời đang hiệu lực (rỗng khi tenant chưa có bảng). */
  actingManagers?: OrgActingManager[];
}

/** Hôm nay theo giờ Việt Nam (YYYY-MM-DD). */
export function vietnamToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * QLTT của nhân viên vào ngày `onDate` (mặc định hôm nay giờ VN): user id của QLTT hoặc null. Ngày của đơn từ quyết định
 * (đơn nhiều ngày lấy NGÀY BẮT ĐẦU của đơn, xem `HRM_REQUEST_DATE_SQL`).
 */
export function actingManagerOf(facts: OrgFacts, employeeId: string, onDate: string = vietnamToday()): string | null {
  const acting = facts.actingManagers ?? [];
  if (!acting.length) return null;
  const userId = facts.employees.find((e) => e.employeeId === employeeId)?.userId
    ?? facts.holders.find((h) => h.employeeId === employeeId)?.userId;
  if (!userId) return null;
  const day = onDate.slice(0, 10);
  const hit = acting.find((a) => a.userId === userId && a.fromDate <= day && a.toDate >= day && a.managerUserId !== userId);
  return hit?.managerUserId ?? null;
}

/**
 * Ngày của một đơn từ để chọn người duyệt (lệnh điều động có hiệu lực theo ngày): ngày bắt đầu đơn (`from_date`, `work_date`,
 * `request_date`, `from_at` theo giờ VN), không có thì ngày tạo đơn. Dùng với bí danh bảng `r`.
 */
export const HRM_REQUEST_DATE_SQL = `COALESCE(
  left(to_jsonb(r)->>'from_date', 10),
  left(to_jsonb(r)->>'work_date', 10),
  left(to_jsonb(r)->>'request_date', 10),
  to_char(((to_jsonb(r)->>'from_at')::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD'),
  to_char((r.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD'))`;

export interface ChiefApprover {
  employeeId: string;
  userId: string;
  name: string;
  title: string | null;
  email: string | null;
  code: string | null;
}

/** Những người đang giữ chức danh dự phòng cuối (rỗng khi tenant chưa cấu hình). */
export function findChiefs(facts: OrgFacts): ChiefApprover[] {
  if (!facts.lastResortPositionId) return [];
  const names = new Map(facts.positions.map((p) => [p.id, p.name]));
  const seen = new Set<string>();
  const chiefs: ChiefApprover[] = [];
  for (const holder of facts.holders) {
    const title = names.get(holder.positionId);
    if (!title || holder.inactive || holder.positionId !== facts.lastResortPositionId || seen.has(holder.employeeId))
      continue;
    seen.add(holder.employeeId);
    chiefs.push({
      employeeId: holder.employeeId,
      userId: holder.userId,
      name: holder.name,
      title,
      email: holder.email,
      code: holder.code,
    });
  }
  return chiefs;
}

/** Cùng quy tắc với managerFromCorePositions: leo theo "Báo cáo cho" tới chức danh đầu tiên còn người giữ. */
function hasCoreManager(facts: OrgFacts, employee: OrgEmployee): boolean {
  if (!employee.userId) return false;
  const own = facts.holders.find((h) => h.userId === employee.userId);
  if (!own) return false;
  const reportsTo = new Map(facts.positions.map((p) => [p.id, p.reportsToId]));
  const holdersOf = new Map<string, OrgHolder[]>();
  for (const holder of facts.holders)
    holdersOf.set(holder.positionId, [...(holdersOf.get(holder.positionId) ?? []), holder]);
  const seen = new Set<string>([own.positionId]);
  let cursor = own.overrideId ?? reportsTo.get(own.positionId) ?? null;
  for (let level = 0; cursor && !seen.has(cursor) && level < MAX_CHAIN; level += 1) {
    if (!reportsTo.has(cursor)) return false;
    const eligible = (holdersOf.get(cursor) ?? []).some(
      (h) => h.employeeId !== employee.employeeId && !h.inactive,
    );
    if (eligible) return true;
    seen.add(cursor);
    cursor = reportsTo.get(cursor) ?? null;
  }
  return false;
}

/** Nhân viên đang làm việc không có quản lý theo Core. */
export function employeesWithoutManager(facts: OrgFacts): OrgEmployee[] {
  return facts.employees.filter(
    (employee) =>
      !employee.inactive && !hasCoreManager(facts, employee),
  );
}

/** Người duyệt dự phòng của một nhân viên: Tổng giám đốc đầu tiên không phải chính nhân viên đó. */
export function chiefFor(facts: OrgFacts, employeeId: string): ChiefApprover | null {
  return findChiefs(facts).find((c) => c.employeeId !== employeeId) ?? null;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/**
 * Chức danh dự phòng cuối của tenant (cột có từ migration 0075); chưa migrate hoặc chưa cấu hình = không có dòng nào.
 * Kiểm tra tồn tại bằng truy vấn riêng: tên bảng/cột thiếu trong một câu SELECT là lỗi phân tích cú pháp, làm hỏng cả
 * giao dịch đang mở dù có bọc CASE.
 */
async function loadLastResortRow(db: Queryable, tenantId: string): Promise<{ rows: Record<string, unknown>[] }> {
  const found = await schemaReady(
    db,
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'hrm_schema' AND table_name = 'approval_policy_settings'
        AND column_name = 'last_resort_position_id'`,
  );
  if (!found) return { rows: [] };
  return db.query('SELECT last_resort_position_id::text AS position_id FROM hrm_schema.approval_policy_settings WHERE tenant_id = $1', [tenantId]);
}

/** Khoảng QLTT đang hiệu lực (Core 0028); tenant chưa có bảng thì rỗng. Kiểm bảng bằng truy vấn riêng như cột dự phòng cuối. */
async function loadActingManagerRows(db: Queryable): Promise<{ rows: Record<string, unknown>[] }> {
  if (!(await schemaReady(db, `SELECT to_regclass('core_schema.acting_managers') IS NOT NULL AS ready`))) return { rows: [] };
  return db.query(
    `SELECT a.user_id::text AS user_id, a.manager_user_id::text AS manager_user_id,
            to_char(a.from_date, 'YYYY-MM-DD') AS from_date, to_char(a.to_date, 'YYYY-MM-DD') AS to_date
       FROM core_schema.acting_managers a
       JOIN core_schema.users m ON m.id = a.manager_user_id AND m.status = 'active' AND m.is_active = true
      WHERE a.status = 'active'`,
  );
}

/** Đọc Core và HRM; dòng không đúng hình dạng bị bỏ qua để lỗi dữ liệu không làm hỏng luồng duyệt. */
export async function loadOrgFacts(db: Queryable, tenantId: string): Promise<OrgFacts> {
  // Các kiểm tra schema nhớ trong tiến trình theo DB (schemaReady): luồng duyệt gọi hàm này ở hầu hết request.
  const tableCheck = await schemaReady(
    db,
    `SELECT to_regclass('core_schema.organization_nodes') IS NOT NULL AND to_regclass('core_schema.organization_node_assignments') IS NOT NULL AS ready`,
  );
  if (!tableCheck) return { positions: [], holders: [], employees: [] };

  const hasReportsTo = await schemaReady(
    db,
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'core_schema' AND table_name = 'organization_nodes' AND column_name = 'reports_to_position_id'`,
  );
  const reportsTo = hasReportsTo ? 'n.reports_to_position_id' : 'NULL::uuid';
  const override = hasReportsTo ? 'a.reports_to_position_override_id' : 'NULL::uuid';
  const [positions, holders, employees, lastResort, acting] = await Promise.all([
    db.query(
      `SELECT n.id, n.name, ${reportsTo} AS reports_to_id
         FROM core_schema.organization_nodes n
        WHERE n.deleted_at IS NULL AND n.category = 'position'`,
    ),
    db.query(
      `SELECT a.node_id, a.is_primary, ${override} AS override_id,
              e.id AS employee_id, e.user_id, e.full_name, e.work_email, ep.employee_code, ep.employment_status
         FROM core_schema.organization_node_assignments a
         JOIN core_schema.users u ON u.id = a.user_id AND u.status = 'active' AND u.is_active = true
         JOIN core_schema.employees e ON e.user_id = a.user_id AND e.tenant_id = $1 AND e.deleted_at IS NULL
         LEFT JOIN hrm_schema.employee_profiles ep ON ep.employee_id = e.id AND ep.tenant_id = $1 AND ep.deleted_at IS NULL
        WHERE a.deleted_at IS NULL AND a.status = 'active'
          AND (a.start_date IS NULL OR a.start_date <= ${TODAY_SQL})
          AND (a.end_date IS NULL OR a.end_date >= ${TODAY_SQL})
        ORDER BY a.is_primary DESC, a.created_at`,
      [tenantId],
    ),
    db.query(
      `SELECT e.id AS employee_id, e.user_id, ep.employment_status
         FROM core_schema.employees e
         LEFT JOIN hrm_schema.employee_profiles ep ON ep.employee_id = e.id AND ep.tenant_id = e.tenant_id AND ep.deleted_at IS NULL
        WHERE e.tenant_id = $1 AND e.deleted_at IS NULL`,
      [tenantId],
    ),
    loadLastResortRow(db, tenantId),
    loadActingManagerRows(db),
  ]);
  const inactive = (status: unknown) => typeof status === 'string' && INACTIVE_EMPLOYMENT.includes(status);
  return {
    actingManagers: (acting.rows ?? []).flatMap((row: Record<string, unknown>) =>
      text(row['user_id']) && text(row['manager_user_id']) && text(row['from_date']) && text(row['to_date'])
        ? [
            {
              userId: row['user_id'] as string,
              managerUserId: row['manager_user_id'] as string,
              fromDate: row['from_date'] as string,
              toDate: row['to_date'] as string,
            },
          ]
        : [],
    ),
    lastResortPositionId: text(lastResort.rows?.[0]?.['position_id']),
    positions: (positions.rows ?? []).flatMap((row: Record<string, unknown>) =>
      text(row['id']) && text(row['name'])
        ? [{ id: row['id'] as string, name: row['name'] as string, reportsToId: text(row['reports_to_id']) }]
        : [],
    ),
    holders: (holders.rows ?? []).flatMap((row: Record<string, unknown>) =>
      text(row['node_id']) && text(row['employee_id']) && text(row['user_id'])
        ? [
            {
              positionId: row['node_id'] as string,
              isPrimary: row['is_primary'] === true,
              overrideId: text(row['override_id']),
              employeeId: row['employee_id'] as string,
              userId: row['user_id'] as string,
              name: text(row['full_name']) ?? '',
              email: text(row['work_email']),
              code: text(row['employee_code']),
              inactive: inactive(row['employment_status']),
            },
          ]
        : [],
    ),
    employees: (employees.rows ?? []).flatMap((row: Record<string, unknown>) =>
      text(row['employee_id'])
        ? [
            {
              employeeId: row['employee_id'] as string,
              userId: text(row['user_id']),
              inactive: inactive(row['employment_status']),
            },
          ]
        : [],
    ),
  };
}

/** Người duyệt dự phòng (Tổng giám đốc) của một nhân viên đã biết là không có quản lý theo Core. */
export async function loadChiefFor(
  db: Queryable,
  tenantId: string,
  employeeId: string,
): Promise<ChiefApprover | null> {
  return chiefFor(await loadOrgFacts(db, tenantId), employeeId);
}

/**
 * User id của những người mà `actorUserId` được duyệt thay Tổng giám đốc; rỗng nếu actor không phải Tổng giám đốc.
 * Chỉ bổ sung phạm vi nên lỗi đọc dữ liệu được coi là không có phạm vi thêm (không bao giờ mở rộng quyền).
 */
export async function chiefFallbackUserIds(
  db: Queryable,
  tenantId: string,
  actorUserId: string,
): Promise<ReadonlySet<string>> {
  try {
    const facts = await loadOrgFacts(db, tenantId);
    if (!findChiefs(facts).some((c) => c.userId === actorUserId)) return new Set();
    return new Set(
      employeesWithoutManager(facts).flatMap((e) => (e.userId && e.userId !== actorUserId ? [e.userId] : [])),
    );
  } catch {
    return new Set();
  }
}

/**
 * Quản lý trực tiếp của nhân viên: người đang làm việc giữ chức danh đầu tiên còn người trên chuỗi "Báo cáo cho"
 * (cùng quy tắc với `hasCoreManager`). Không có ai thì Tổng giám đốc (không phải chính nhân viên) duyệt thay.
 */
export function managerUserIdsOf(facts: OrgFacts, employeeId: string, onDate?: string): string[] {
  // Lệnh điều động đang hiệu lực vào ngày xét: chỉ QLTT là quản lý trực tiếp.
  const acting = actingManagerOf(facts, employeeId, onDate);
  if (acting) return [acting];
  const reportsTo = new Map(facts.positions.map((p) => [p.id, p.reportsToId]));
  const holdersOf = new Map<string, OrgHolder[]>();
  for (const holder of facts.holders)
    holdersOf.set(holder.positionId, [...(holdersOf.get(holder.positionId) ?? []), holder]);
  const found = new Set<string>();
  for (const own of facts.holders.filter((h) => h.employeeId === employeeId)) {
    const seen = new Set<string>([own.positionId]);
    let cursor = own.overrideId ?? reportsTo.get(own.positionId) ?? null;
    for (let level = 0; cursor && !seen.has(cursor) && level < MAX_CHAIN; level += 1) {
      const eligible = (holdersOf.get(cursor) ?? []).filter((h) => h.employeeId !== employeeId && !h.inactive);
      if (eligible.length) {
        for (const holder of eligible) found.add(holder.userId);
        break;
      }
      seen.add(cursor);
      cursor = reportsTo.get(cursor) ?? null;
    }
  }
  if (found.size) return [...found];
  return findChiefs(facts)
    .filter((chief) => chief.employeeId !== employeeId)
    .map((chief) => chief.userId);
}

/**
 * Mọi cấp trên của nhân viên trên chuỗi "Báo cáo cho" (không chỉ cấp gần nhất): chính là những người có nhân viên này trong
 * phạm vi cấp dưới (`computeSubordinateUserIds`). Dùng để chọn người nhận thông báo trong số người giữ quyền duyệt.
 */
export function superiorUserIdsOf(facts: OrgFacts, employeeId: string, onDate?: string): string[] {
  // Trong thời gian điều động chỉ QLTT nhận thông báo; chuỗi quản lý cũ vẫn xem được đơn (phạm vi cấp dưới) nhưng không được báo.
  const acting = actingManagerOf(facts, employeeId, onDate);
  if (acting) return [acting];
  const reportsTo = new Map(facts.positions.map((p) => [p.id, p.reportsToId]));
  const found = new Set<string>();
  for (const own of facts.holders.filter((h) => h.employeeId === employeeId)) {
    const seen = new Set<string>([own.positionId]);
    let cursor = own.overrideId ?? reportsTo.get(own.positionId) ?? null;
    for (let level = 0; cursor && !seen.has(cursor) && level < MAX_CHAIN; level += 1) {
      for (const holder of facts.holders)
        if (holder.positionId === cursor && holder.employeeId !== employeeId && !holder.inactive) found.add(holder.userId);
      seen.add(cursor);
      cursor = reportsTo.get(cursor) ?? null;
    }
  }
  return [...found];
}

/** Người đang giữ chức danh duyệt dự phòng (không tính chủ đơn). */
export function fallbackHolderUserIds(facts: OrgFacts, positionId: string | null, employeeId: string): string[] {
  if (!positionId) return [];
  return facts.holders
    .filter((h) => h.positionId === positionId && h.employeeId !== employeeId && !h.inactive)
    .map((h) => h.userId);
}

/** Người đang giữ một chức danh được chỉ định duyệt (không tính chủ đơn). */
export function positionHolderUserIds(facts: OrgFacts, positionId: string | null, employeeId: string): string[] {
  return fallbackHolderUserIds(facts, positionId, employeeId);
}
