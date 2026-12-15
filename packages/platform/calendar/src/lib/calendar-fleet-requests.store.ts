import type {
  CalendarDispatchProject,
  CalendarFleetPerson,
  CalendarFleetRequest,
  FleetRequestPriority,
  FleetRequestStatus,
} from '@enterprise-platform/contracts-calendar';
import type { FleetDb } from './calendar-fleet.store.js';

/**
 * Bảng đăng ký xe (migration core 0053). Cơ sở dữ liệu chưa chạy migration thì bảng chưa có: mọi đọc ở đây (`readSettings`, `listRequests`)
 * chịu được và coi như "chưa có tính năng", để Lịch biểu hiện có không bị vỡ. `isMissingTable` nhận biết lỗi đó.
 */
export function isMissingTable(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === '42P01' || code === '42703';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Đọc cột jsonb là mảng mã người dùng, bỏ phần tử sai dạng và trùng. */
export function idsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value as unknown[]) if (typeof item === 'string' && UUID.test(item) && !out.includes(item.toLowerCase())) out.push(item.toLowerCase());
  return out;
}

function projectsOf(value: unknown): CalendarDispatchProject[] {
  if (!Array.isArray(value)) return [];
  const out: CalendarDispatchProject[] = [];
  for (const item of value as unknown[]) {
    const entry = item as Partial<CalendarDispatchProject> | null;
    if (entry && typeof entry.id === 'string') out.push({ id: entry.id, code: String(entry.code ?? ''), name: String(entry.name ?? '') });
  }
  return out;
}

/* ------------------------------ cấu hình ------------------------------ */

export interface RawFleetSettings {
  readonly enabled: boolean;
  readonly approverUserIds: readonly string[];
  readonly notifyUserIds: readonly string[];
  readonly bossUserIds: readonly string[];
}

/** Cấu hình luồng duyệt; null khi bảng chưa có (chưa chạy migration). Thiếu dòng thì dùng mặc định (bật, không ai được chỉ định). */
export async function readSettings(db: FleetDb): Promise<RawFleetSettings | null> {
  try {
    const result = await db.query<{ requests_enabled: boolean; approver_user_ids: unknown; notify_user_ids: unknown; boss_user_ids: unknown }>(
      'SELECT requests_enabled, approver_user_ids, notify_user_ids, boss_user_ids FROM core_schema.calendar_fleet_settings WHERE id = 1',
    );
    const row = result.rows[0];
    if (!row) return { enabled: true, approverUserIds: [], notifyUserIds: [], bossUserIds: [] };
    return { enabled: row.requests_enabled, approverUserIds: idsOf(row.approver_user_ids), notifyUserIds: idsOf(row.notify_user_ids), bossUserIds: idsOf(row.boss_user_ids) };
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}

/** Luồng đăng ký xe cho `CalendarScope`: có bảng chưa, đang bật không. Lỗi đọc coi như chưa sẵn sàng, không làm hỏng `scope`. */
export async function flowState(db: FleetDb): Promise<{ readonly available: boolean; readonly enabled: boolean }> {
  try {
    const raw = await readSettings(db);
    return { available: raw !== null, enabled: raw?.enabled === true };
  } catch {
    return { available: false, enabled: false };
  }
}

export async function writeSettings(db: FleetDb, next: RawFleetSettings): Promise<void> {
  await db.query(
    `INSERT INTO core_schema.calendar_fleet_settings (id, requests_enabled, approver_user_ids, notify_user_ids, boss_user_ids)
     VALUES (1, $1, $2::jsonb, $3::jsonb, $4::jsonb)
     ON CONFLICT (id) DO UPDATE
        SET requests_enabled = EXCLUDED.requests_enabled, approver_user_ids = EXCLUDED.approver_user_ids,
            notify_user_ids = EXCLUDED.notify_user_ids, boss_user_ids = EXCLUDED.boss_user_ids, updated_at = now()`,
    [next.enabled, JSON.stringify(next.approverUserIds), JSON.stringify(next.notifyUserIds), JSON.stringify(next.bossUserIds)],
  );
}

/** Người dùng đang hoạt động theo mã (tên hiển thị); mã không còn hoạt động bị bỏ. */
export async function peopleByIds(db: FleetDb, ids: readonly string[]): Promise<Map<string, CalendarFleetPerson>> {
  const out = new Map<string, CalendarFleetPerson>();
  if (ids.length === 0) return out;
  const result = await db.query<{ id: string; name: string | null; email: string | null }>(
    `SELECT id, full_name AS name, email FROM core_schema.users WHERE id = ANY($1::uuid[]) AND status = 'active' AND is_active`,
    [[...new Set(ids)]],
  );
  for (const row of result.rows) out.set(row.id.toLowerCase(), { userId: row.id.toLowerCase(), name: row.name?.trim() || row.email || 'Người dùng' });
  return out;
}

/** Trong `userIds`, những ai giữ BẤT KỲ action nào trong `actionKeys` (qua vai trò, quyền gán riêng, hoặc là quản trị tenant). */
export async function holdersAmong(db: FleetDb, userIds: readonly string[], actionKeys: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const result = await db.query<{ id: string }>(
    `SELECT DISTINCT u.id
       FROM core_schema.users u
      WHERE u.id = ANY($1::uuid[]) AND (
        EXISTS (
          SELECT 1
            FROM core_schema.user_roles ur
            JOIN core_schema.roles r ON r.id = ur.role_id
            LEFT JOIN core_schema.role_permissions rp ON rp.role_id = r.id
            LEFT JOIN core_schema.permission_actions pa ON pa.permission_id = rp.permission_id
           WHERE ur.user_id = u.id AND (r.key = 'tenant-admin' OR pa.action_key = ANY($2::text[]))
        )
        OR EXISTS (SELECT 1 FROM core_schema.user_permission_grants g WHERE g.user_id = u.id AND g.action_key = ANY($2::text[]))
      )`,
    [[...new Set(userIds)], [...actionKeys]],
  );
  return new Set(result.rows.map((row) => row.id.toLowerCase()));
}

/* ------------------------------- đăng ký ------------------------------- */

interface RequestRow {
  id: string;
  requester_user_id: string;
  requester_name: string | null;
  start_at: Date;
  end_at: Date;
  origin: string | null;
  destination: string | null;
  purpose: string | null;
  passengers: number | null;
  passenger_user_ids: unknown;
  priority: FleetRequestPriority;
  projects: unknown;
  preferred_vehicle_id: string | null;
  preferred_plate: string | null;
  notify_boss: boolean;
  notify_user_ids: unknown;
  note: string | null;
  status: FleetRequestStatus;
  decision_by: string | null;
  decision_by_name: string | null;
  decision_at: Date | null;
  decision_note: string | null;
  dispatch_id: string | null;
  dispatch_status: 'ACTIVE' | 'CANCELLED' | null;
  dispatch_plate: string | null;
  dispatch_vehicle_name: string | null;
  dispatch_driver_name: string | null;
  created_at: Date;
  updated_at: Date;
}

const REQUEST_SELECT = `
  SELECT r.id, r.requester_user_id, ru.full_name AS requester_name, r.start_at, r.end_at, r.origin, r.destination, r.purpose, r.passengers,
         r.passenger_user_ids, r.priority, r.projects, r.preferred_vehicle_id, pv.plate_no AS preferred_plate, r.notify_boss, r.notify_user_ids,
         r.note, r.status, r.decision_by, dby.full_name AS decision_by_name, r.decision_at, r.decision_note, r.dispatch_id,
         d.status AS dispatch_status, dv.plate_no AS dispatch_plate, dv.name AS dispatch_vehicle_name, dd.name AS dispatch_driver_name,
         r.created_at, r.updated_at
    FROM core_schema.calendar_fleet_requests r
    LEFT JOIN core_schema.users ru ON ru.id = r.requester_user_id
    LEFT JOIN core_schema.users dby ON dby.id = r.decision_by
    LEFT JOIN core_schema.calendar_vehicles pv ON pv.id = r.preferred_vehicle_id
    LEFT JOIN core_schema.calendar_dispatches d ON d.id = r.dispatch_id
    LEFT JOIN core_schema.calendar_vehicles dv ON dv.id = d.vehicle_id
    LEFT JOIN core_schema.calendar_drivers dd ON dd.id = d.driver_id`;

async function toRequests(db: FleetDb, rows: readonly RequestRow[]): Promise<CalendarFleetRequest[]> {
  const wanted = rows.flatMap((row) => [...idsOf(row.passenger_user_ids), ...idsOf(row.notify_user_ids)]);
  const people = await peopleByIds(db, wanted);
  const named = (ids: readonly string[]): CalendarFleetPerson[] => ids.flatMap((id) => (people.has(id) ? [people.get(id) as CalendarFleetPerson] : []));
  return rows.map((row) => ({
    id: row.id,
    requesterUserId: row.requester_user_id,
    requesterName: row.requester_name?.trim() || 'Người dùng',
    startAt: row.start_at.toISOString(),
    endAt: row.end_at.toISOString(),
    origin: row.origin,
    destination: row.destination,
    purpose: row.purpose,
    passengers: row.passengers,
    passengerUsers: named(idsOf(row.passenger_user_ids)),
    priority: row.priority,
    projects: projectsOf(row.projects),
    preferredVehicleId: row.preferred_vehicle_id,
    preferredVehicleName: row.preferred_plate,
    notifyBoss: row.notify_boss,
    notifyUsers: named(idsOf(row.notify_user_ids)),
    note: row.note,
    status: row.status,
    decisionByUserId: row.decision_by,
    decisionByName: row.decision_by_name,
    decisionAt: row.decision_at ? row.decision_at.toISOString() : null,
    decisionNote: row.decision_note,
    dispatch:
      row.dispatch_id && row.dispatch_status
        ? { id: row.dispatch_id, plateNo: row.dispatch_plate ?? '', vehicleName: row.dispatch_vehicle_name ?? '', driverName: row.dispatch_driver_name, status: row.dispatch_status }
        : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }));
}

export interface RequestFilter {
  readonly requesterUserId?: string;
  readonly statuses?: readonly FleetRequestStatus[];
  readonly from?: Date;
  readonly to?: Date;
  /** `queue`: ưu tiên cao trước, rồi giờ đi sớm; `recent`: mới tạo trước. */
  readonly order: 'queue' | 'recent';
  readonly limit: number;
}

export async function listRequests(db: FleetDb, filter: RequestFilter): Promise<CalendarFleetRequest[]> {
  const order =
    filter.order === 'queue'
      ? `array_position(ARRAY['URGENT','HIGH','NORMAL','LOW']::text[], r.priority::text), r.start_at, r.created_at`
      : 'r.created_at DESC, r.id';
  try {
    const result = await db.query<RequestRow>(
      `${REQUEST_SELECT}
        WHERE ($1::uuid IS NULL OR r.requester_user_id = $1)
          AND ($2::text[] IS NULL OR r.status = ANY($2::text[]))
          AND ($3::timestamptz IS NULL OR r.end_at > $3)
          AND ($4::timestamptz IS NULL OR r.start_at < $4)
        ORDER BY ${order}
        LIMIT $5`,
      [filter.requesterUserId ?? null, filter.statuses && filter.statuses.length > 0 ? [...filter.statuses] : null, filter.from ?? null, filter.to ?? null, filter.limit],
    );
    return await toRequests(db, result.rows);
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

export async function getRequest(db: FleetDb, id: string, lock = false): Promise<CalendarFleetRequest | null> {
  const result = await db.query<RequestRow>(`${REQUEST_SELECT} WHERE r.id = $1${lock ? ' FOR UPDATE OF r' : ''}`, [id]);
  const [first] = await toRequests(db, result.rows);
  return first ?? null;
}

export interface RequestInput {
  readonly startAt: Date;
  readonly endAt: Date;
  readonly origin: string | null;
  readonly destination: string;
  readonly purpose: string;
  readonly passengers: number | null;
  readonly passengerUserIds: readonly string[];
  readonly priority: FleetRequestPriority;
  readonly projects: readonly CalendarDispatchProject[];
  readonly preferredVehicleId: string | null;
  readonly notifyBoss: boolean;
  readonly notifyUserIds: readonly string[];
  readonly note: string | null;
}

export async function insertRequest(db: FleetDb, input: RequestInput, requesterUserId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO core_schema.calendar_fleet_requests
       (requester_user_id, start_at, end_at, origin, destination, purpose, passengers, passenger_user_ids, priority, projects,
        preferred_vehicle_id, notify_boss, notify_user_ids, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb, $11, $12, $13::jsonb, $14) RETURNING id`,
    [
      requesterUserId,
      input.startAt,
      input.endAt,
      input.origin,
      input.destination,
      input.purpose,
      input.passengers,
      JSON.stringify(input.passengerUserIds),
      input.priority,
      JSON.stringify(input.projects),
      input.preferredVehicleId,
      input.notifyBoss,
      JSON.stringify(input.notifyUserIds),
      input.note,
    ],
  );
  return (result.rows[0] as { id: string }).id;
}

/** Sửa đăng ký của chính mình; đăng ký được gửi lại ở trạng thái chờ duyệt (xoá quyết định cũ). */
export async function updateRequest(db: FleetDb, id: string, input: RequestInput): Promise<void> {
  await db.query(
    `UPDATE core_schema.calendar_fleet_requests
        SET start_at = $2, end_at = $3, origin = $4, destination = $5, purpose = $6, passengers = $7, passenger_user_ids = $8::jsonb,
            priority = $9, projects = $10::jsonb, preferred_vehicle_id = $11, notify_boss = $12, notify_user_ids = $13::jsonb, note = $14,
            status = 'PENDING', decision_by = NULL, decision_at = NULL, decision_note = NULL, updated_at = now()
      WHERE id = $1`,
    [
      id,
      input.startAt,
      input.endAt,
      input.origin,
      input.destination,
      input.purpose,
      input.passengers,
      JSON.stringify(input.passengerUserIds),
      input.priority,
      JSON.stringify(input.projects),
      input.preferredVehicleId,
      input.notifyBoss,
      JSON.stringify(input.notifyUserIds),
      input.note,
    ],
  );
}

export async function decideRequest(
  db: FleetDb,
  id: string,
  decision: { readonly status: Exclude<FleetRequestStatus, 'PENDING'>; readonly by: string | null; readonly note: string | null; readonly dispatchId?: string | null },
): Promise<void> {
  await db.query(
    `UPDATE core_schema.calendar_fleet_requests
        SET status = $2, decision_by = $3, decision_at = now(), decision_note = $4, dispatch_id = $5, updated_at = now()
      WHERE id = $1`,
    [id, decision.status, decision.by, decision.note, decision.dispatchId ?? null],
  );
}
