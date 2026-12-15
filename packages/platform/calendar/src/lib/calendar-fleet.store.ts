import type {
  CalendarDispatch,
  CalendarDispatchProject,
  CalendarDriver,
  CalendarFleetConflict,
  CalendarVehicle,
} from '@enterprise-platform/contracts-calendar';
import type { PoolClient } from 'pg';

export type FleetDb = Pick<PoolClient, 'query'>;

/* ------------------------------- xe ------------------------------- */

interface VehicleRow {
  id: string;
  plate_no: string;
  name: string;
  seats: number;
  color: string;
  active: boolean;
  sort_order: number;
  note: string | null;
}

const vehicle = (row: VehicleRow): CalendarVehicle => ({
  id: row.id,
  plateNo: row.plate_no,
  name: row.name,
  seats: row.seats,
  color: row.color,
  active: row.active,
  sortOrder: row.sort_order,
  note: row.note,
});

const VEHICLE_COLUMNS = 'id, plate_no, name, seats, color, active, sort_order, note';

export async function listVehicles(db: FleetDb): Promise<CalendarVehicle[]> {
  const result = await db.query<VehicleRow>(`SELECT ${VEHICLE_COLUMNS} FROM core_schema.calendar_vehicles ORDER BY sort_order, name, plate_no`);
  return result.rows.map(vehicle);
}

export async function getVehicle(db: FleetDb, id: string): Promise<CalendarVehicle | null> {
  const result = await db.query<VehicleRow>(`SELECT ${VEHICLE_COLUMNS} FROM core_schema.calendar_vehicles WHERE id = $1`, [id]);
  return result.rows[0] ? vehicle(result.rows[0]) : null;
}

export interface VehicleInput {
  readonly plateNo: string;
  readonly name: string;
  readonly seats: number;
  readonly color: string;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly note: string | null;
}

export async function plateTaken(db: FleetDb, plateNo: string, exceptId: string | null): Promise<boolean> {
  const result = await db.query(`SELECT 1 FROM core_schema.calendar_vehicles WHERE upper(plate_no) = upper($1) AND ($2::uuid IS NULL OR id <> $2) LIMIT 1`, [plateNo, exceptId]);
  return (result.rowCount ?? 0) > 0;
}

export async function insertVehicle(db: FleetDb, input: VehicleInput): Promise<CalendarVehicle> {
  const result = await db.query<VehicleRow>(
    `INSERT INTO core_schema.calendar_vehicles (plate_no, name, seats, color, active, sort_order, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${VEHICLE_COLUMNS}`,
    [input.plateNo, input.name, input.seats, input.color, input.active, input.sortOrder, input.note],
  );
  return vehicle(result.rows[0] as VehicleRow);
}

export async function updateVehicle(db: FleetDb, id: string, input: VehicleInput): Promise<CalendarVehicle | null> {
  const result = await db.query<VehicleRow>(
    `UPDATE core_schema.calendar_vehicles
        SET plate_no = $2, name = $3, seats = $4, color = $5, active = $6, sort_order = $7, note = $8, updated_at = now()
      WHERE id = $1 RETURNING ${VEHICLE_COLUMNS}`,
    [id, input.plateNo, input.name, input.seats, input.color, input.active, input.sortOrder, input.note],
  );
  return result.rows[0] ? vehicle(result.rows[0]) : null;
}

export async function vehicleUsage(db: FleetDb, id: string): Promise<number> {
  const result = await db.query<{ n: string }>('SELECT count(*) AS n FROM core_schema.calendar_dispatches WHERE vehicle_id = $1', [id]);
  return Number(result.rows[0]?.n ?? 0);
}

export async function deleteVehicle(db: FleetDb, id: string): Promise<void> {
  await db.query('DELETE FROM core_schema.calendar_vehicles WHERE id = $1', [id]);
}

export async function deactivateVehicle(db: FleetDb, id: string): Promise<void> {
  await db.query('UPDATE core_schema.calendar_vehicles SET active = false, updated_at = now() WHERE id = $1', [id]);
}

/** Khoá dòng xe để hai người điều cùng lúc không xếp trùng (kiểm chồng lấn nằm sau khoá này). */
export async function lockVehicle(db: FleetDb, id: string): Promise<void> {
  await db.query('SELECT 1 FROM core_schema.calendar_vehicles WHERE id = $1 FOR UPDATE', [id]);
}

/* ------------------------------ tài xế ------------------------------ */

interface DriverRow {
  id: string;
  user_id: string | null;
  name: string;
  phone: string | null;
  license_no: string | null;
  active: boolean;
  sort_order: number;
  note: string | null;
}

const driver = (row: DriverRow): CalendarDriver => ({
  id: row.id,
  userId: row.user_id,
  name: row.name,
  phone: row.phone,
  licenseNo: row.license_no,
  active: row.active,
  sortOrder: row.sort_order,
  note: row.note,
});

const DRIVER_COLUMNS = 'id, user_id, name, phone, license_no, active, sort_order, note';

export async function listDrivers(db: FleetDb): Promise<CalendarDriver[]> {
  const result = await db.query<DriverRow>(`SELECT ${DRIVER_COLUMNS} FROM core_schema.calendar_drivers ORDER BY sort_order, name`);
  return result.rows.map(driver);
}

export async function getDriver(db: FleetDb, id: string): Promise<CalendarDriver | null> {
  const result = await db.query<DriverRow>(`SELECT ${DRIVER_COLUMNS} FROM core_schema.calendar_drivers WHERE id = $1`, [id]);
  return result.rows[0] ? driver(result.rows[0]) : null;
}

export interface DriverInput {
  readonly userId: string | null;
  readonly name: string;
  readonly phone: string | null;
  readonly licenseNo: string | null;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly note: string | null;
}

export async function driverUserTaken(db: FleetDb, userId: string, exceptId: string | null): Promise<boolean> {
  const result = await db.query(`SELECT 1 FROM core_schema.calendar_drivers WHERE user_id = $1 AND ($2::uuid IS NULL OR id <> $2) LIMIT 1`, [userId, exceptId]);
  return (result.rowCount ?? 0) > 0;
}

export async function insertDriver(db: FleetDb, input: DriverInput): Promise<CalendarDriver> {
  const result = await db.query<DriverRow>(
    `INSERT INTO core_schema.calendar_drivers (user_id, name, phone, license_no, active, sort_order, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${DRIVER_COLUMNS}`,
    [input.userId, input.name, input.phone, input.licenseNo, input.active, input.sortOrder, input.note],
  );
  return driver(result.rows[0] as DriverRow);
}

export async function updateDriver(db: FleetDb, id: string, input: DriverInput): Promise<CalendarDriver | null> {
  const result = await db.query<DriverRow>(
    `UPDATE core_schema.calendar_drivers
        SET user_id = $2, name = $3, phone = $4, license_no = $5, active = $6, sort_order = $7, note = $8, updated_at = now()
      WHERE id = $1 RETURNING ${DRIVER_COLUMNS}`,
    [id, input.userId, input.name, input.phone, input.licenseNo, input.active, input.sortOrder, input.note],
  );
  return result.rows[0] ? driver(result.rows[0]) : null;
}

export async function driverUsage(db: FleetDb, id: string): Promise<number> {
  const result = await db.query<{ n: string }>('SELECT count(*) AS n FROM core_schema.calendar_dispatches WHERE driver_id = $1', [id]);
  return Number(result.rows[0]?.n ?? 0);
}

export async function deleteDriver(db: FleetDb, id: string): Promise<void> {
  await db.query('DELETE FROM core_schema.calendar_drivers WHERE id = $1', [id]);
}

export async function deactivateDriver(db: FleetDb, id: string): Promise<void> {
  await db.query('UPDATE core_schema.calendar_drivers SET active = false, updated_at = now() WHERE id = $1', [id]);
}

export async function lockDriver(db: FleetDb, id: string): Promise<void> {
  await db.query('SELECT 1 FROM core_schema.calendar_drivers WHERE id = $1 FOR UPDATE', [id]);
}

export async function activeUserName(db: FleetDb, userId: string): Promise<string | null> {
  const result = await db.query<{ name: string | null; email: string | null }>(
    `SELECT full_name AS name, email FROM core_schema.users WHERE id = $1 AND status = 'active' AND is_active`,
    [userId],
  );
  const row = result.rows[0];
  return row ? row.name?.trim() || row.email || 'Người dùng' : null;
}

/* ------------------------------ lịch điều xe ------------------------------ */

interface DispatchRow {
  id: string;
  vehicle_id: string;
  plate_no: string;
  vehicle_name: string;
  vehicle_color: string;
  driver_id: string | null;
  driver_name: string | null;
  start_at: Date;
  end_at: Date;
  destination: string | null;
  purpose: string | null;
  passengers: number | null;
  requester_user_id: string | null;
  requester_name: string | null;
  projects: unknown;
  note: string | null;
  status: 'ACTIVE' | 'CANCELLED';
  created_by: string;
  created_by_name: string | null;
}

/** Đọc cột `projects` (jsonb) an toàn: bỏ phần tử sai dạng. */
function projectsOf(value: unknown): CalendarDispatchProject[] {
  if (!Array.isArray(value)) return [];
  const out: CalendarDispatchProject[] = [];
  for (const item of value as unknown[]) {
    const entry = item as Partial<CalendarDispatchProject> | null;
    if (entry && typeof entry.id === 'string') out.push({ id: entry.id, code: String(entry.code ?? ''), name: String(entry.name ?? '') });
  }
  return out;
}

const dispatch = (row: DispatchRow): CalendarDispatch => ({
  id: row.id,
  vehicleId: row.vehicle_id,
  plateNo: row.plate_no,
  vehicleName: row.vehicle_name,
  vehicleColor: row.vehicle_color,
  driverId: row.driver_id,
  driverName: row.driver_name,
  startAt: row.start_at.toISOString(),
  endAt: row.end_at.toISOString(),
  destination: row.destination,
  purpose: row.purpose,
  passengers: row.passengers,
  requesterUserId: row.requester_user_id,
  requesterName: row.requester_name,
  projects: projectsOf(row.projects),
  note: row.note,
  status: row.status,
  createdBy: row.created_by,
  createdByName: row.created_by_name ?? '',
});

const DISPATCH_SELECT = `
  SELECT d.id, d.vehicle_id, v.plate_no, v.name AS vehicle_name, v.color AS vehicle_color,
         d.driver_id, dr.name AS driver_name, d.start_at, d.end_at, d.destination, d.purpose, d.passengers,
         d.requester_user_id, rq.full_name AS requester_name, d.projects, d.note, d.status, d.created_by, cb.full_name AS created_by_name
    FROM core_schema.calendar_dispatches d
    JOIN core_schema.calendar_vehicles v ON v.id = d.vehicle_id
    LEFT JOIN core_schema.calendar_drivers dr ON dr.id = d.driver_id
    LEFT JOIN core_schema.users rq ON rq.id = d.requester_user_id
    LEFT JOIN core_schema.users cb ON cb.id = d.created_by`;

/** Lịch điều xe còn hiệu lực giao với khoảng [from, to). `vehicleIds` null là mọi xe. */
export async function listDispatches(db: FleetDb, from: Date, to: Date, vehicleIds: readonly string[] | null): Promise<CalendarDispatch[]> {
  const result = await db.query<DispatchRow>(
    `${DISPATCH_SELECT}
      WHERE d.status = 'ACTIVE' AND d.start_at < $2 AND d.end_at > $1 AND ($3::uuid[] IS NULL OR d.vehicle_id = ANY($3::uuid[]))
      ORDER BY d.start_at, d.id`,
    [from, to, vehicleIds && vehicleIds.length > 0 ? vehicleIds : null],
  );
  return result.rows.map(dispatch);
}

export async function getDispatch(db: FleetDb, id: string): Promise<CalendarDispatch | null> {
  const result = await db.query<DispatchRow>(`${DISPATCH_SELECT} WHERE d.id = $1`, [id]);
  return result.rows[0] ? dispatch(result.rows[0]) : null;
}

export interface DispatchInput {
  readonly vehicleId: string;
  readonly driverId: string | null;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly destination: string | null;
  readonly purpose: string | null;
  readonly passengers: number | null;
  readonly requesterUserId: string | null;
  readonly projects: readonly CalendarDispatchProject[];
  readonly note: string | null;
}

export async function insertDispatch(db: FleetDb, input: DispatchInput, createdBy: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO core_schema.calendar_dispatches
       (vehicle_id, driver_id, start_at, end_at, destination, purpose, passengers, requester_user_id, projects, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11) RETURNING id`,
    [input.vehicleId, input.driverId, input.startAt, input.endAt, input.destination, input.purpose, input.passengers, input.requesterUserId, JSON.stringify(input.projects), input.note, createdBy],
  );
  return (result.rows[0] as { id: string }).id;
}

export async function updateDispatch(db: FleetDb, id: string, input: DispatchInput): Promise<void> {
  await db.query(
    `UPDATE core_schema.calendar_dispatches
        SET vehicle_id = $2, driver_id = $3, start_at = $4, end_at = $5, destination = $6, purpose = $7, passengers = $8,
            requester_user_id = $9, projects = $10::jsonb, note = $11, updated_at = now()
      WHERE id = $1 AND status = 'ACTIVE'`,
    [id, input.vehicleId, input.driverId, input.startAt, input.endAt, input.destination, input.purpose, input.passengers, input.requesterUserId, JSON.stringify(input.projects), input.note],
  );
}

export async function cancelDispatch(db: FleetDb, id: string): Promise<void> {
  await db.query(`UPDATE core_schema.calendar_dispatches SET status = 'CANCELLED', updated_at = now() WHERE id = $1`, [id]);
}

/** Lịch điều xe còn hiệu lực của một xe hoặc tài xế chồng lên [startAt, endAt), trừ lịch `exclude` (khi sửa). */
export async function overlapping(
  db: FleetDb,
  by: { readonly vehicleId: string } | { readonly driverId: string },
  startAt: Date,
  endAt: Date,
  exclude: string | null,
): Promise<NonNullable<CalendarFleetConflict['conflicts']>[number][]> {
  const column = 'vehicleId' in by ? 'vehicle_id' : 'driver_id';
  const value = 'vehicleId' in by ? by.vehicleId : by.driverId;
  const result = await db.query<{ id: string; start_at: Date; end_at: Date; destination: string | null }>(
    `SELECT id, start_at, end_at, destination FROM core_schema.calendar_dispatches
      WHERE ${column} = $1 AND status = 'ACTIVE' AND start_at < $3 AND end_at > $2 AND ($4::uuid IS NULL OR id <> $4)
      ORDER BY start_at`,
    [value, startAt, endAt, exclude],
  );
  return result.rows.map((row) => ({ dispatchId: row.id, startAt: row.start_at.toISOString(), endAt: row.end_at.toISOString(), destination: row.destination }));
}

/* ------------------------- lịch sử điều chỉnh chuyến ------------------------- */

/** Đã có bảng lịch sử chưa (migration core 0054). Kiểm bằng `to_regclass` để không làm hỏng giao dịch đang mở khi chưa có bảng. */
export async function historyAvailable(db: FleetDb): Promise<boolean> {
  const result = await db.query<{ ok: boolean }>(`SELECT to_regclass('core_schema.calendar_fleet_dispatch_history') IS NOT NULL AS ok`);
  return result.rows[0]?.ok === true;
}

/** Đăng ký xe đã tạo ra chuyến này (nếu có; bảng đăng ký có thể chưa tồn tại). */
export async function requestOfDispatch(db: FleetDb, dispatchId: string): Promise<string | null> {
  const present = await db.query<{ ok: boolean }>(`SELECT to_regclass('core_schema.calendar_fleet_requests') IS NOT NULL AS ok`);
  if (present.rows[0]?.ok !== true) return null;
  const result = await db.query<{ id: string }>('SELECT id FROM core_schema.calendar_fleet_requests WHERE dispatch_id = $1 ORDER BY updated_at DESC LIMIT 1', [dispatchId]);
  return result.rows[0]?.id ?? null;
}

export interface HistoryInsert {
  readonly dispatchId: string;
  readonly requestId: string | null;
  readonly action: 'CREATED' | 'APPROVED' | 'UPDATED' | 'CANCELLED' | 'RESTORED';
  readonly actorUserId: string;
  readonly actorName: string;
  readonly reason: string | null;
  readonly changes: readonly unknown[];
}

export async function insertHistory(db: FleetDb, entry: HistoryInsert): Promise<void> {
  await db.query(
    `INSERT INTO core_schema.calendar_fleet_dispatch_history (dispatch_id, request_id, action, actor_user_id, actor_name, reason, changes, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, clock_timestamp())`,
    [entry.dispatchId, entry.requestId, entry.action, entry.actorUserId, entry.actorName.slice(0, 255), entry.reason, JSON.stringify(entry.changes)],
  );
}

export async function listHistoryRows(db: FleetDb, dispatchId: string): Promise<import('./calendar-fleet-history.js').HistoryRow[]> {
  const result = await db.query<import('./calendar-fleet-history.js').HistoryRow>(
    `SELECT id, action, created_at, actor_name, reason, request_id, changes
       FROM core_schema.calendar_fleet_dispatch_history WHERE dispatch_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200`,
    [dispatchId],
  );
  return result.rows;
}

/** Chuyến được khôi phục: còn chiếm xe và tài xế lại. */
export async function restoreDispatch(db: FleetDb, id: string): Promise<void> {
  await db.query(`UPDATE core_schema.calendar_dispatches SET status = 'ACTIVE', updated_at = now() WHERE id = $1 AND status = 'CANCELLED'`, [id]);
}
