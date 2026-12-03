import type {
  CalendarAttendeeGroup,
  CalendarAttendeeRole,
  CalendarEventType,
  CalendarFeedSetting,
  CalendarFeedSource,
  CalendarMode,
  CalendarRecurrence,
  CalendarResponse,
  CalendarRoom,
  CalendarTool,
} from '@enterprise-platform/contracts-calendar';
import type { PoolClient } from 'pg';
import type { OrgAssignment, OrgNode, OrgSnapshot } from './calendar-scope.js';

/** Phần của `pg` mà kho cần: chạy được cả trên pool lẫn client trong giao dịch. */
export type CalendarDb = Pick<PoolClient, 'query'>;

const asDate = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));

/* --------------------------------- Người dùng --------------------------------- */

export interface CalendarUser {
  readonly id: string;
  readonly name: string;
}

const ACTIVE_USER = `u.status = 'active' AND u.is_active`;
const USER_NAME = `COALESCE(NULLIF(btrim(u.full_name), ''), u.email)`;

export async function activeUsers(db: CalendarDb, userIds?: readonly string[]): Promise<CalendarUser[]> {
  if (userIds && userIds.length === 0) return [];
  const result = userIds
    ? await db.query<{ id: string; name: string }>(
        `SELECT u.id, ${USER_NAME} AS name FROM core_schema.users u WHERE u.id = ANY($1::uuid[]) AND ${ACTIVE_USER}`,
        [userIds],
      )
    : await db.query<{ id: string; name: string }>(
        `SELECT u.id, ${USER_NAME} AS name FROM core_schema.users u WHERE ${ACTIVE_USER} ORDER BY name`,
      );
  return result.rows.map((row) => ({ id: row.id, name: row.name }));
}

/** Tên của các người dùng bất kể trạng thái (người đã nghỉ vẫn còn tên trên lịch cũ). */
export async function userNames(db: CalendarDb, userIds: readonly string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const result = await db.query<{ id: string; name: string }>(
    `SELECT u.id, ${USER_NAME} AS name FROM core_schema.users u WHERE u.id = ANY($1::uuid[])`,
    [userIds],
  );
  return new Map(result.rows.map((row) => [row.id, row.name]));
}

/* ----------------------------------- Tổ chức ----------------------------------- */

/** Cây đơn vị cho ô chọn người (`GET people-tree`): đơn vị còn hoạt động, chưa xoá. */
export async function organizationUnits(db: CalendarDb) {
  const result = await db.query<{ id: string; name: string; parent_id: string | null; sort_order: number }>(
    `SELECT id, name, parent_id, sort_order
       FROM core_schema.organization_nodes
      WHERE deleted_at IS NULL AND category = 'unit'
      ORDER BY sort_order, name`,
  );
  return result.rows.map((row) => ({ id: row.id, name: row.name, parentId: row.parent_id, sortOrder: row.sort_order }));
}

/** Nodes và phân công còn hiệu lực (theo ngày) của người dùng đang hoạt động. */
export async function organizationSnapshot(db: CalendarDb): Promise<OrgSnapshot> {
  const [nodes, assignments] = await Promise.all([
    db.query<{
      id: string;
      parent_id: string | null;
      category: 'unit' | 'position';
      name: string;
      sort_order: number;
      reports_to_position_id: string | null;
      head_position_id: string | null;
    }>(
      `SELECT id, parent_id, category, name, sort_order, reports_to_position_id, head_position_id
         FROM core_schema.organization_nodes WHERE deleted_at IS NULL`,
    ),
    db.query<{ user_id: string; node_id: string; is_primary: boolean; override_id: string | null }>(
      `SELECT a.user_id, a.node_id, a.is_primary, a.reports_to_position_override_id AS override_id
         FROM core_schema.organization_node_assignments a
         JOIN core_schema.users u ON u.id = a.user_id AND ${ACTIVE_USER}
        WHERE a.deleted_at IS NULL AND a.status = 'active' AND a.user_id IS NOT NULL
          AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE)
          AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
        ORDER BY a.is_primary DESC, a.created_at`,
    ),
  ]);
  const orgNodes: OrgNode[] = nodes.rows.map((row) => ({
    id: row.id,
    parentId: row.parent_id,
    category: row.category === 'position' ? 'position' : 'unit',
    name: row.name,
    sortOrder: row.sort_order,
    reportsToPositionId: row.reports_to_position_id,
    headPositionId: row.head_position_id,
  }));
  const orgAssignments: OrgAssignment[] = assignments.rows.map((row) => ({
    userId: row.user_id,
    nodeId: row.node_id,
    isPrimary: row.is_primary,
    reportsToPositionOverrideId: row.override_id,
  }));
  return { nodes: orgNodes, assignments: orgAssignments };
}

/* ----------------------------------- Cấu hình ----------------------------------- */

interface EventTypeRow {
  id: string;
  name: string;
  color: string;
  builtin: boolean;
  active: boolean;
  sort_order: number;
}

const eventType = (row: EventTypeRow): CalendarEventType => ({
  id: row.id,
  name: row.name,
  color: row.color,
  builtin: row.builtin,
  active: row.active,
  sortOrder: row.sort_order,
});

const EVENT_TYPE_COLUMNS = 'id, name, color, builtin, active, sort_order';

export async function listEventTypes(db: CalendarDb): Promise<CalendarEventType[]> {
  const result = await db.query<EventTypeRow>(
    `SELECT ${EVENT_TYPE_COLUMNS} FROM core_schema.calendar_event_types ORDER BY sort_order, name`,
  );
  return result.rows.map(eventType);
}

export async function getEventType(db: CalendarDb, id: string): Promise<CalendarEventType | null> {
  const result = await db.query<EventTypeRow>(
    `SELECT ${EVENT_TYPE_COLUMNS} FROM core_schema.calendar_event_types WHERE id = $1`,
    [id],
  );
  return result.rows[0] ? eventType(result.rows[0]) : null;
}

export async function nextSortOrder(db: CalendarDb, table: 'calendar_event_types' | 'calendar_rooms' | 'calendar_tools'): Promise<number> {
  const result = await db.query<{ n: number | null }>(`SELECT max(sort_order) AS n FROM core_schema.${table}`);
  return (result.rows[0]?.n ?? 0) + 10;
}

export async function insertEventType(
  db: CalendarDb,
  input: { name: string; color: string; active: boolean; sortOrder: number },
): Promise<CalendarEventType> {
  const result = await db.query<EventTypeRow>(
    `INSERT INTO core_schema.calendar_event_types (name, color, active, sort_order)
     VALUES ($1, $2, $3, $4) RETURNING ${EVENT_TYPE_COLUMNS}`,
    [input.name, input.color, input.active, input.sortOrder],
  );
  return eventType(result.rows[0] as EventTypeRow);
}

export async function updateEventType(
  db: CalendarDb,
  id: string,
  input: { name: string; color: string; active: boolean | null; sortOrder: number | null },
): Promise<CalendarEventType | null> {
  const result = await db.query<EventTypeRow>(
    `UPDATE core_schema.calendar_event_types
        SET name = $2, color = $3, active = COALESCE($4, active), sort_order = COALESCE($5, sort_order), updated_at = now()
      WHERE id = $1 RETURNING ${EVENT_TYPE_COLUMNS}`,
    [id, input.name, input.color, input.active, input.sortOrder],
  );
  return result.rows[0] ? eventType(result.rows[0]) : null;
}

/** Số lịch còn dùng loại này (kể cả đã huỷ: giữ nhãn cho lịch cũ). */
export async function eventTypeUsage(db: CalendarDb, id: string): Promise<number> {
  const result = await db.query<{ n: string }>('SELECT count(*) AS n FROM core_schema.calendar_events WHERE type_id = $1', [id]);
  return Number(result.rows[0]?.n ?? 0);
}

export async function deleteEventType(db: CalendarDb, id: string): Promise<void> {
  await db.query('DELETE FROM core_schema.calendar_event_types WHERE id = $1 AND NOT builtin', [id]);
}

export async function deactivateEventType(db: CalendarDb, id: string): Promise<void> {
  await db.query('UPDATE core_schema.calendar_event_types SET active = false, updated_at = now() WHERE id = $1', [id]);
}

export async function listFeedSettings(db: CalendarDb): Promise<CalendarFeedSetting[]> {
  const result = await db.query<{ source: CalendarFeedSource; enabled: boolean; color: string }>(
    `SELECT source, enabled, color FROM core_schema.calendar_feed_settings
      ORDER BY array_position(ARRAY['LEAVE','TRIP','BIRTHDAY','HOLIDAY','DISPATCH']::varchar[], source)`,
  );
  return result.rows.map((row) => ({ source: row.source, enabled: row.enabled, color: row.color }));
}

export async function saveFeedSetting(db: CalendarDb, setting: CalendarFeedSetting): Promise<void> {
  await db.query(
    `INSERT INTO core_schema.calendar_feed_settings (source, enabled, color) VALUES ($1, $2, $3)
     ON CONFLICT (source) DO UPDATE SET enabled = EXCLUDED.enabled, color = EXCLUDED.color, updated_at = now()`,
    [setting.source, setting.enabled, setting.color],
  );
}

interface RoomRow {
  id: string;
  name: string;
  location: string | null;
  capacity: number | null;
  equipment: string[];
  color: string;
  active: boolean;
  sort_order: number;
  note: string | null;
}

const room = (row: RoomRow): CalendarRoom => ({
  id: row.id,
  name: row.name,
  location: row.location,
  capacity: row.capacity,
  equipment: row.equipment ?? [],
  color: row.color,
  active: row.active,
  sortOrder: row.sort_order,
  note: row.note,
});

const ROOM_COLUMNS = 'id, name, location, capacity, equipment, color, active, sort_order, note';

export async function listRooms(db: CalendarDb): Promise<CalendarRoom[]> {
  const result = await db.query<RoomRow>(`SELECT ${ROOM_COLUMNS} FROM core_schema.calendar_rooms ORDER BY sort_order, name`);
  return result.rows.map(room);
}

export async function getRoom(db: CalendarDb, id: string): Promise<CalendarRoom | null> {
  const result = await db.query<RoomRow>(`SELECT ${ROOM_COLUMNS} FROM core_schema.calendar_rooms WHERE id = $1`, [id]);
  return result.rows[0] ? room(result.rows[0]) : null;
}

export interface RoomInput {
  readonly name: string;
  readonly location: string | null;
  readonly capacity: number | null;
  readonly equipment: readonly string[];
  readonly color: string;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly note: string | null;
}

export async function insertRoom(db: CalendarDb, input: RoomInput): Promise<CalendarRoom> {
  const result = await db.query<RoomRow>(
    `INSERT INTO core_schema.calendar_rooms (name, location, capacity, equipment, color, active, sort_order, note)
     VALUES ($1, $2, $3, $4::text[], $5, $6, $7, $8) RETURNING ${ROOM_COLUMNS}`,
    [input.name, input.location, input.capacity, input.equipment, input.color, input.active, input.sortOrder, input.note],
  );
  return room(result.rows[0] as RoomRow);
}

export async function updateRoom(db: CalendarDb, id: string, input: RoomInput): Promise<CalendarRoom | null> {
  const result = await db.query<RoomRow>(
    `UPDATE core_schema.calendar_rooms
        SET name = $2, location = $3, capacity = $4, equipment = $5::text[], color = $6, active = $7, sort_order = $8,
            note = $9, updated_at = now()
      WHERE id = $1 RETURNING ${ROOM_COLUMNS}`,
    [id, input.name, input.location, input.capacity, input.equipment, input.color, input.active, input.sortOrder, input.note],
  );
  return result.rows[0] ? room(result.rows[0]) : null;
}

export async function roomUsage(db: CalendarDb, id: string): Promise<number> {
  const result = await db.query<{ n: string }>('SELECT count(*) AS n FROM core_schema.calendar_events WHERE room_id = $1', [id]);
  return Number(result.rows[0]?.n ?? 0);
}

export async function deleteRoom(db: CalendarDb, id: string): Promise<void> {
  await db.query('DELETE FROM core_schema.calendar_rooms WHERE id = $1', [id]);
}

export async function deactivateRoom(db: CalendarDb, id: string): Promise<void> {
  await db.query('UPDATE core_schema.calendar_rooms SET active = false, updated_at = now() WHERE id = $1', [id]);
}

interface ToolRow {
  id: string;
  name: string;
  active: boolean;
  sort_order: number;
}

const tool = (row: ToolRow): CalendarTool => ({ id: row.id, name: row.name, active: row.active, sortOrder: row.sort_order });

export async function listTools(db: CalendarDb): Promise<CalendarTool[]> {
  const result = await db.query<ToolRow>('SELECT id, name, active, sort_order FROM core_schema.calendar_tools ORDER BY sort_order, name');
  return result.rows.map(tool);
}

export async function activeToolIds(db: CalendarDb, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const result = await db.query<{ id: string }>(
    'SELECT id FROM core_schema.calendar_tools WHERE id = ANY($1::uuid[]) AND active',
    [ids],
  );
  return result.rows.map((row) => row.id);
}

export async function insertTool(db: CalendarDb, input: { name: string; active: boolean; sortOrder: number }): Promise<CalendarTool> {
  const result = await db.query<ToolRow>(
    `INSERT INTO core_schema.calendar_tools (name, active, sort_order) VALUES ($1, $2, $3)
     RETURNING id, name, active, sort_order`,
    [input.name, input.active, input.sortOrder],
  );
  return tool(result.rows[0] as ToolRow);
}

export async function updateTool(
  db: CalendarDb,
  id: string,
  input: { name: string; active: boolean | null; sortOrder: number | null },
): Promise<CalendarTool | null> {
  const result = await db.query<ToolRow>(
    `UPDATE core_schema.calendar_tools
        SET name = $2, active = COALESCE($3, active), sort_order = COALESCE($4, sort_order), updated_at = now()
      WHERE id = $1 RETURNING id, name, active, sort_order`,
    [id, input.name, input.active, input.sortOrder],
  );
  return result.rows[0] ? tool(result.rows[0]) : null;
}

export async function deleteTool(db: CalendarDb, id: string): Promise<boolean> {
  const result = await db.query('DELETE FROM core_schema.calendar_tools WHERE id = $1', [id]);
  return (result.rowCount ?? 0) > 0;
}

export interface GeneralSettings {
  readonly defaultReminderMinutes: number[];
  readonly everyoneCanBookRooms: boolean;
  readonly dayStart: string;
  readonly dayEnd: string;
}

export async function generalSettings(db: CalendarDb): Promise<GeneralSettings> {
  const result = await db.query<{
    default_reminder_minutes: number[];
    everyone_can_book_rooms: boolean;
    day_start: string;
    day_end: string;
  }>('SELECT default_reminder_minutes, everyone_can_book_rooms, day_start, day_end FROM core_schema.calendar_settings WHERE id = 1');
  const row = result.rows[0];
  return {
    defaultReminderMinutes: row?.default_reminder_minutes ?? [15],
    everyoneCanBookRooms: row?.everyone_can_book_rooms ?? true,
    dayStart: row?.day_start ?? '07:00',
    dayEnd: row?.day_end ?? '19:00',
  };
}

export async function saveGeneralSettings(db: CalendarDb, input: GeneralSettings): Promise<void> {
  await db.query(
    `INSERT INTO core_schema.calendar_settings (id, default_reminder_minutes, everyone_can_book_rooms, day_start, day_end)
     VALUES (1, $1::integer[], $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET default_reminder_minutes = EXCLUDED.default_reminder_minutes,
       everyone_can_book_rooms = EXCLUDED.everyone_can_book_rooms, day_start = EXCLUDED.day_start,
       day_end = EXCLUDED.day_end, updated_at = now()`,
    [input.defaultReminderMinutes, input.everyoneCanBookRooms, input.dayStart, input.dayEnd],
  );
}

/* ------------------------------------ Lịch ------------------------------------ */

export interface AttendeeRecord {
  readonly userId: string;
  readonly name: string;
  readonly role: CalendarAttendeeRole;
  readonly response: CalendarResponse;
}

export interface EventRecord {
  readonly id: string;
  readonly title: string;
  readonly typeId: string | null;
  readonly typeName: string | null;
  readonly color: string;
  readonly allDay: boolean;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly mode: CalendarMode;
  readonly onlineUrl: string | null;
  readonly location: string | null;
  readonly description: string | null;
  readonly isPrivate: boolean;
  readonly isAnonymous: boolean;
  readonly roomId: string | null;
  readonly roomName: string | null;
  readonly expectedAttendees: number | null;
  readonly recurrence: CalendarRecurrence;
  readonly seriesEndAt: Date;
  readonly exdates: Date[];
  readonly reminderMinutes: number[];
  readonly createdBy: string;
  readonly createdByName: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly cancelledAt: Date | null;
  readonly attendees: AttendeeRecord[];
  readonly toolIds: string[];
}

interface EventRow {
  id: string;
  title: string;
  type_id: string | null;
  type_name: string | null;
  type_color: string | null;
  all_day: boolean;
  start_at: Date;
  end_at: Date;
  mode: CalendarMode;
  online_url: string | null;
  location: string | null;
  description: string | null;
  is_private: boolean;
  is_anonymous: boolean;
  room_id: string | null;
  room_name: string | null;
  expected_attendees: number | null;
  recurrence: CalendarRecurrence | null;
  series_end_at: Date;
  exdates: Date[] | null;
  reminder_minutes: number[] | null;
  created_by: string;
  created_by_name: string | null;
  created_at: Date;
  updated_at: Date;
  cancelled_at: Date | null;
}

/** Màu mặc định khi lịch chưa có loại (hoặc loại đã bị xoá). */
export const DEFAULT_EVENT_COLOR = '#2563eb';

const EVENT_SELECT = `
  SELECT e.id, e.title, e.type_id, t.name AS type_name, t.color AS type_color, e.all_day, e.start_at, e.end_at, e.mode,
         e.online_url, e.location, e.description, e.is_private, e.is_anonymous, e.room_id, r.name AS room_name,
         e.expected_attendees, e.recurrence, e.series_end_at, e.exdates, e.reminder_minutes, e.created_by,
         COALESCE(NULLIF(btrim(cu.full_name), ''), cu.email) AS created_by_name, e.created_at, e.updated_at, e.cancelled_at
    FROM core_schema.calendar_events e
    LEFT JOIN core_schema.calendar_event_types t ON t.id = e.type_id
    LEFT JOIN core_schema.calendar_rooms r ON r.id = e.room_id
    LEFT JOIN core_schema.users cu ON cu.id = e.created_by`;

function eventRecord(row: EventRow, attendees: AttendeeRecord[], toolIds: string[]): EventRecord {
  return {
    id: row.id,
    title: row.title,
    typeId: row.type_id,
    typeName: row.type_name,
    color: row.type_color ?? DEFAULT_EVENT_COLOR,
    allDay: row.all_day,
    startAt: asDate(row.start_at),
    endAt: asDate(row.end_at),
    mode: row.mode,
    onlineUrl: row.online_url,
    location: row.location,
    description: row.description,
    isPrivate: row.is_private,
    isAnonymous: row.is_anonymous,
    roomId: row.room_id,
    roomName: row.room_name,
    expectedAttendees: row.expected_attendees,
    recurrence: row.recurrence ?? { frequency: 'NONE', interval: 1 },
    seriesEndAt: asDate(row.series_end_at),
    exdates: (row.exdates ?? []).map(asDate),
    reminderMinutes: row.reminder_minutes ?? [],
    createdBy: row.created_by,
    createdByName: row.created_by_name ?? 'Người dùng',
    createdAt: asDate(row.created_at),
    updatedAt: asDate(row.updated_at),
    cancelledAt: row.cancelled_at ? asDate(row.cancelled_at) : null,
    attendees,
    toolIds,
  };
}

async function hydrate(db: CalendarDb, rows: EventRow[]): Promise<EventRecord[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  // Tuần tự: hàm này chạy được trên client đang trong giao dịch, không chạy hai truy vấn chồng nhau trên một client.
  const attendees = await db.query<{ event_id: string; user_id: string; name: string | null; role: CalendarAttendeeRole; response: CalendarResponse }>(
    `SELECT a.event_id, a.user_id, ${USER_NAME} AS name, a.role, a.response
       FROM core_schema.calendar_event_attendees a
       JOIN core_schema.users u ON u.id = a.user_id
      WHERE a.event_id = ANY($1::uuid[])
      ORDER BY array_position(ARRAY['HOST','SUPPORT','ATTENDEE']::varchar[], a.role), name`,
    [ids],
  );
  const tools = await db.query<{ event_id: string; tool_id: string }>(
    'SELECT event_id, tool_id FROM core_schema.calendar_event_tools WHERE event_id = ANY($1::uuid[])',
    [ids],
  );
  const attendeesByEvent = new Map<string, AttendeeRecord[]>();
  for (const row of attendees.rows) {
    const list = attendeesByEvent.get(row.event_id) ?? [];
    list.push({ userId: row.user_id, name: row.name ?? 'Người dùng', role: row.role, response: row.response });
    attendeesByEvent.set(row.event_id, list);
  }
  const toolsByEvent = new Map<string, string[]>();
  for (const row of tools.rows) toolsByEvent.set(row.event_id, [...(toolsByEvent.get(row.event_id) ?? []), row.tool_id]);
  return rows.map((row) => eventRecord(row, attendeesByEvent.get(row.id) ?? [], toolsByEvent.get(row.id) ?? []));
}

/** Một lịch theo id. `lock` khoá dòng để sửa/xoá an toàn trong giao dịch. */
export async function getEvent(db: CalendarDb, id: string, lock = false): Promise<EventRecord | null> {
  if (lock) {
    // FOR UPDATE không đi cùng LEFT JOIN phía null; khoá riêng dòng lịch rồi đọc đầy đủ.
    const locked = await db.query('SELECT id FROM core_schema.calendar_events WHERE id = $1 FOR UPDATE', [id]);
    if (locked.rows.length === 0) return null;
  }
  const result = await db.query<EventRow>(`${EVENT_SELECT} WHERE e.id = $1`, [id]);
  return (await hydrate(db, result.rows))[0] ?? null;
}

/**
 * Lịch (chưa huỷ) mà một trong `userIds` có tên trong danh sách tham gia và có lần diễn ra giao với `[from, to)`.
 * Chỉ lọc thô theo `start_at`/`series_end_at`; mở rộng lịch lặp làm ở tầng trên.
 */
export async function eventsForUsers(db: CalendarDb, userIds: readonly string[], from: Date, to: Date): Promise<EventRecord[]> {
  if (userIds.length === 0) return [];
  const result = await db.query<EventRow>(
    `${EVENT_SELECT}
      WHERE e.cancelled_at IS NULL AND e.start_at < $3 AND e.series_end_at > $2
        AND EXISTS (SELECT 1 FROM core_schema.calendar_event_attendees a WHERE a.event_id = e.id AND a.user_id = ANY($1::uuid[]))
      ORDER BY e.start_at, e.id`,
    [userIds, from, to],
  );
  return hydrate(db, result.rows);
}

/** Lịch có đặt phòng, trong khoảng `[from, to)` (thô), tuỳ chọn lọc theo phòng. */
export async function roomEvents(
  db: CalendarDb,
  roomIds: readonly string[] | null,
  from: Date,
  to: Date,
  options: { readonly exclude?: string } = {},
): Promise<EventRecord[]> {
  const result = await db.query<EventRow>(
    `${EVENT_SELECT}
      WHERE e.cancelled_at IS NULL AND e.room_id IS NOT NULL AND e.start_at < $2 AND e.series_end_at > $1
        AND ($3::uuid[] IS NULL OR e.room_id = ANY($3::uuid[]))
        AND ($4::uuid IS NULL OR e.id <> $4::uuid)
      ORDER BY e.start_at, e.id`,
    [from, to, roomIds, options.exclude ?? null],
  );
  return hydrate(db, result.rows);
}

/** Khoá giao dịch theo phòng để hai lần đặt cùng lúc không cùng lọt qua kiểm tra trùng. */
export async function lockRoom(db: CalendarDb, roomId: string): Promise<void> {
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('calendar-room:' || $1::text, 0))`, [roomId]);
}

export interface EventWrite {
  readonly title: string;
  readonly typeId: string | null;
  readonly allDay: boolean;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly mode: CalendarMode;
  readonly onlineUrl: string | null;
  readonly location: string | null;
  readonly description: string | null;
  readonly isPrivate: boolean;
  readonly isAnonymous: boolean;
  readonly roomId: string | null;
  readonly expectedAttendees: number | null;
  readonly recurrence: CalendarRecurrence;
  readonly seriesEndAt: Date;
  readonly exdates: readonly Date[];
  readonly reminderMinutes: readonly number[];
}

const iso8601 = (dates: readonly Date[]) => dates.map((d) => d.toISOString());

export async function insertEvent(db: CalendarDb, id: string, createdBy: string, input: EventWrite): Promise<void> {
  await db.query(
    `INSERT INTO core_schema.calendar_events
       (id, title, type_id, all_day, start_at, end_at, mode, online_url, location, description, is_private, is_anonymous,
        room_id, expected_attendees, recurrence, series_end_at, exdates, reminder_minutes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16, $17::timestamptz[], $18::integer[], $19)`,
    [
      id, input.title, input.typeId, input.allDay, input.startAt, input.endAt, input.mode, input.onlineUrl, input.location,
      input.description, input.isPrivate, input.isAnonymous, input.roomId, input.expectedAttendees,
      JSON.stringify(input.recurrence), input.seriesEndAt, iso8601(input.exdates), input.reminderMinutes, createdBy,
    ],
  );
}

export async function updateEvent(db: CalendarDb, id: string, input: EventWrite): Promise<void> {
  await db.query(
    `UPDATE core_schema.calendar_events
        SET title = $2, type_id = $3, all_day = $4, start_at = $5, end_at = $6, mode = $7, online_url = $8,
            location = $9, description = $10, is_private = $11, is_anonymous = $12, room_id = $13,
            expected_attendees = $14, recurrence = $15::jsonb, series_end_at = $16, exdates = $17::timestamptz[],
            reminder_minutes = $18::integer[], updated_at = now()
      WHERE id = $1`,
    [
      id, input.title, input.typeId, input.allDay, input.startAt, input.endAt, input.mode, input.onlineUrl, input.location,
      input.description, input.isPrivate, input.isAnonymous, input.roomId, input.expectedAttendees,
      JSON.stringify(input.recurrence), input.seriesEndAt, iso8601(input.exdates), input.reminderMinutes,
    ],
  );
}

export async function addExdate(db: CalendarDb, id: string, occurrenceStart: Date): Promise<void> {
  await db.query(
    `UPDATE core_schema.calendar_events
        SET exdates = array_append(exdates, $2::timestamptz), updated_at = now()
      WHERE id = $1 AND NOT ($2::timestamptz = ANY(exdates))`,
    [id, occurrenceStart],
  );
}

export async function cancelEvent(db: CalendarDb, id: string, actorUserId: string): Promise<void> {
  await db.query(
    `UPDATE core_schema.calendar_events SET cancelled_at = now(), cancelled_by = $2, updated_at = now() WHERE id = $1`,
    [id, actorUserId],
  );
}

export interface AttendeeWrite {
  readonly userId: string;
  readonly role: CalendarAttendeeRole;
  /** Phản hồi khi thêm mới; người đã có thì giữ phản hồi cũ (trừ khi `resetResponses`). */
  readonly response: CalendarResponse;
}

/**
 * Đặt lại danh sách tham gia: thêm người mới, đổi vai người cũ (giữ phản hồi), bỏ người không còn.
 * `resetResponses` đưa phản hồi của mọi người (trừ những người có `response` khác PENDING trong `attendees`) về chờ.
 */
export async function replaceAttendees(
  db: CalendarDb,
  eventId: string,
  attendees: readonly AttendeeWrite[],
  options: { readonly resetResponses?: boolean } = {},
): Promise<void> {
  const ids = attendees.map((a) => a.userId);
  await db.query('DELETE FROM core_schema.calendar_event_attendees WHERE event_id = $1 AND NOT (user_id = ANY($2::uuid[]))', [
    eventId,
    ids,
  ]);
  for (const attendee of attendees) {
    await db.query(
      `INSERT INTO core_schema.calendar_event_attendees (event_id, user_id, role, response, responded_at)
       VALUES ($1, $2, $3, $4::text, CASE WHEN $4::text = 'PENDING' THEN NULL ELSE now() END)
       ON CONFLICT (event_id, user_id) DO UPDATE SET role = EXCLUDED.role,
         response = CASE WHEN $5::boolean THEN EXCLUDED.response ELSE core_schema.calendar_event_attendees.response END,
         responded_at = CASE WHEN $5::boolean THEN EXCLUDED.responded_at ELSE core_schema.calendar_event_attendees.responded_at END`,
      [eventId, attendee.userId, attendee.role, attendee.response, options.resetResponses === true],
    );
  }
}

export async function replaceTools(db: CalendarDb, eventId: string, toolIds: readonly string[]): Promise<void> {
  await db.query('DELETE FROM core_schema.calendar_event_tools WHERE event_id = $1', [eventId]);
  if (toolIds.length === 0) return;
  await db.query(
    `INSERT INTO core_schema.calendar_event_tools (event_id, tool_id)
     SELECT $1, t FROM unnest($2::uuid[]) AS t ON CONFLICT DO NOTHING`,
    [eventId, toolIds],
  );
}

export async function setResponse(db: CalendarDb, eventId: string, userId: string, response: CalendarResponse): Promise<boolean> {
  const result = await db.query(
    `UPDATE core_schema.calendar_event_attendees SET response = $3, responded_at = now() WHERE event_id = $1 AND user_id = $2`,
    [eventId, userId, response],
  );
  return (result.rowCount ?? 0) > 0;
}

/* ------------------------------ Nhóm người tham gia ------------------------------ */

interface GroupRow {
  id: string;
  name: string;
  user_ids: string[];
}

const group = (row: GroupRow): CalendarAttendeeGroup => ({ id: row.id, name: row.name, userIds: row.user_ids ?? [] });

export async function listGroups(db: CalendarDb, ownerUserId: string): Promise<CalendarAttendeeGroup[]> {
  const result = await db.query<GroupRow>(
    `SELECT id, name, user_ids FROM core_schema.calendar_attendee_groups WHERE owner_user_id = $1 ORDER BY lower(name), id`,
    [ownerUserId],
  );
  return result.rows.map(group);
}

export async function insertGroup(db: CalendarDb, ownerUserId: string, name: string, userIds: readonly string[]): Promise<CalendarAttendeeGroup> {
  const result = await db.query<GroupRow>(
    `INSERT INTO core_schema.calendar_attendee_groups (owner_user_id, name, user_ids)
     VALUES ($1, $2, $3::uuid[]) RETURNING id, name, user_ids`,
    [ownerUserId, name, userIds],
  );
  return group(result.rows[0] as GroupRow);
}

export async function updateGroup(
  db: CalendarDb,
  ownerUserId: string,
  id: string,
  name: string,
  userIds: readonly string[],
): Promise<CalendarAttendeeGroup | null> {
  const result = await db.query<GroupRow>(
    `UPDATE core_schema.calendar_attendee_groups SET name = $3, user_ids = $4::uuid[], updated_at = now()
      WHERE id = $2 AND owner_user_id = $1 RETURNING id, name, user_ids`,
    [ownerUserId, id, name, userIds],
  );
  return result.rows[0] ? group(result.rows[0]) : null;
}

export async function deleteGroup(db: CalendarDb, ownerUserId: string, id: string): Promise<boolean> {
  const result = await db.query('DELETE FROM core_schema.calendar_attendee_groups WHERE id = $2 AND owner_user_id = $1', [
    ownerUserId,
    id,
  ]);
  return (result.rowCount ?? 0) > 0;
}

export async function countGroups(db: CalendarDb, ownerUserId: string): Promise<number> {
  const result = await db.query<{ n: string }>(
    'SELECT count(*) AS n FROM core_schema.calendar_attendee_groups WHERE owner_user_id = $1',
    [ownerUserId],
  );
  return Number(result.rows[0]?.n ?? 0);
}

