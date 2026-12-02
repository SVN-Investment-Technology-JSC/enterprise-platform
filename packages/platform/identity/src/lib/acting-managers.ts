import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';

/**
 * Quản lý trực tiếp TẠM THỜI (QLTT) theo khoảng ngày (`core_schema.acting_managers`, migration core 0028).
 *
 * Trong [from_date, to_date] (ngày theo giờ Việt Nam) quản lý trực tiếp của một người là QLTT, thay cho quản lý suy từ
 * "Báo cáo cho" của chức danh; ngoài khoảng tự quay về, không cần tác vụ nền. Cây tổ chức không đổi. Core là nơi duy nhất
 * ghi bảng; HRM gọi qua API nội bộ khi lệnh điều động có hiệu lực, đổi ngày hoặc bị huỷ.
 * Tenant chưa chạy 0028: đọc trả rỗng (mọi nơi giữ hành vi cũ), ghi báo 503.
 */
/** Một khoảng quản lý trực tiếp tạm thời (cùng hình dạng `OrganizationActingManager` của contracts-organization). */
export interface OrganizationActingManager {
  readonly id: string;
  readonly userId: string;
  readonly userName?: string;
  readonly managerUserId: string;
  readonly managerName?: string;
  readonly fromDate: string;
  readonly toDate: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly status: 'active' | 'cancelled';
  readonly note?: string;
}

export type Queryable = { query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }> };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Hôm nay theo giờ Việt Nam, dạng YYYY-MM-DD. */
export function vietnamToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
}

export async function actingManagersReady(db: Queryable): Promise<boolean> {
  const result = await db.query<{ ready: boolean }>(
    `SELECT to_regclass('core_schema.acting_managers') IS NOT NULL AS ready`,
  );
  return result.rows[0]?.ready === true;
}

function validDate(value: unknown, label: string): string {
  if (typeof value !== 'string' || !DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))
    throw new BadRequestException(`${label} không hợp lệ (định dạng YYYY-MM-DD).`);
  return value;
}

function validUuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new BadRequestException(`${label} không hợp lệ.`);
  return value.toLowerCase();
}

export interface ActingManagerCommand {
  readonly sourceType: string;
  readonly sourceId: string;
  readonly userId: string;
  readonly managerUserId: string;
  readonly fromDate: string;
  readonly toDate: string;
  /** `cancelled`: gỡ QLTT (lệnh bị huỷ / mở lại hồ sơ duyệt). */
  readonly status: 'active' | 'cancelled';
  readonly note?: string | null;
  readonly actorUserId?: string | null;
}

/** Kiểm và chuẩn hoá lệnh ghi QLTT; ném 400 tiếng Việt khi sai. */
export function parseActingManagerCommand(input: Record<string, unknown> | null | undefined): ActingManagerCommand {
  const body = input ?? {};
  const sourceType = typeof body['sourceType'] === 'string' ? body['sourceType'].trim() : '';
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(sourceType)) throw new BadRequestException('Loại chứng từ nguồn không hợp lệ.');
  const status = body['status'] === 'cancelled' ? 'cancelled' : body['status'] === 'active' || body['status'] === undefined ? 'active' : null;
  if (!status) throw new BadRequestException('Trạng thái quản lý tạm thời không hợp lệ.');
  const userId = validUuid(body['userId'], 'Nhân viên');
  const managerUserId = validUuid(body['managerUserId'], 'Quản lý tạm thời');
  if (userId === managerUserId) throw new BadRequestException('Quản lý tạm thời không thể là chính nhân viên.');
  const fromDate = validDate(body['fromDate'], 'Từ ngày');
  const toDate = validDate(body['toDate'], 'Đến ngày');
  if (toDate < fromDate) throw new BadRequestException('"Đến ngày" phải từ "Từ ngày" trở đi.');
  const note = typeof body['note'] === 'string' ? body['note'].trim().slice(0, 500) || null : null;
  const actor = body['actorUserId'];
  return {
    sourceType,
    sourceId: validUuid(body['sourceId'], 'Chứng từ nguồn'),
    userId,
    managerUserId,
    fromDate,
    toDate,
    status,
    note,
    actorUserId: typeof actor === 'string' && UUID.test(actor) ? actor : null,
  };
}

interface Row {
  id: string;
  user_id: string;
  manager_user_id: string;
  manager_name: string | null;
  user_name: string | null;
  from_date: string;
  to_date: string;
  source_type: string;
  source_id: string;
  status: 'active' | 'cancelled';
  note: string | null;
}

function mapRow(row: Row): OrganizationActingManager {
  return {
    id: row.id,
    userId: row.user_id,
    userName: row.user_name ?? undefined,
    managerUserId: row.manager_user_id,
    managerName: row.manager_name ?? undefined,
    fromDate: row.from_date,
    toDate: row.to_date,
    sourceType: row.source_type,
    sourceId: row.source_id,
    status: row.status,
    note: row.note ?? undefined,
  };
}

const SELECT = `SELECT a.id, a.user_id, a.manager_user_id, m.full_name AS manager_name, u.full_name AS user_name,
                       to_char(a.from_date, 'YYYY-MM-DD') AS from_date, to_char(a.to_date, 'YYYY-MM-DD') AS to_date,
                       a.source_type, a.source_id, a.status, a.note
                  FROM core_schema.acting_managers a
                  LEFT JOIN core_schema.users m ON m.id = a.manager_user_id
                  LEFT JOIN core_schema.users u ON u.id = a.user_id`;

/**
 * Ghi (thêm hoặc cập nhật theo chứng từ nguồn) một khoảng QLTT. Idempotent theo (sourceType, sourceId): gọi lại cùng nội
 * dung không đổi gì. Bản ghi đang hiệu lực không được chồng ngày với bản ghi đang hiệu lực khác của cùng nhân viên.
 */
export async function upsertActingManager(db: Queryable, command: ActingManagerCommand): Promise<OrganizationActingManager> {
  if (!(await actingManagersReady(db)))
    throw new ServiceUnavailableException({
      code: 'ACTING_MANAGERS_NOT_READY',
      message: 'Hệ thống chưa cập nhật dữ liệu cho quản lý tạm thời (thiếu migration core 0028). Liên hệ quản trị.',
    });
  if (command.status === 'active') {
    const users = await db.query<{ id: string; active: boolean }>(
      `SELECT id, (status = 'active' AND is_active) AS active FROM core_schema.users WHERE id = ANY($1::uuid[])`,
      [[command.userId, command.managerUserId]],
    );
    const byId = new Map(users.rows.map((row) => [row.id, row.active]));
    if (!byId.has(command.userId)) throw new BadRequestException('Không tìm thấy tài khoản của nhân viên.');
    if (byId.get(command.managerUserId) !== true)
      throw new BadRequestException('Quản lý tạm thời phải là tài khoản đang hoạt động.');
    const overlap = await db.query<{ id: string }>(
      `SELECT id FROM core_schema.acting_managers
        WHERE user_id = $1 AND status = 'active' AND NOT (source_type = $2 AND source_id = $3)
          AND from_date <= $5::date AND to_date >= $4::date
        LIMIT 1`,
      [command.userId, command.sourceType, command.sourceId, command.fromDate, command.toDate],
    );
    if (overlap.rows.length)
      throw new ConflictException({
        code: 'ACTING_MANAGER_OVERLAP',
        message: 'Nhân viên đã có quản lý tạm thời khác trong khoảng ngày này. Kết thúc hoặc huỷ lệnh kia trước.',
      });
  }
  await db.query(
    `INSERT INTO core_schema.acting_managers
       (user_id, manager_user_id, from_date, to_date, source_type, source_id, status, note, created_by)
     VALUES ($1, $2, $3::date, $4::date, $5, $6, $7, $8, $9)
     ON CONFLICT (source_type, source_id) DO UPDATE
        SET user_id = EXCLUDED.user_id, manager_user_id = EXCLUDED.manager_user_id,
            from_date = EXCLUDED.from_date, to_date = EXCLUDED.to_date, status = EXCLUDED.status,
            note = EXCLUDED.note, updated_at = now()`,
    [
      command.userId,
      command.managerUserId,
      command.fromDate,
      command.toDate,
      command.sourceType,
      command.sourceId,
      command.status,
      command.note ?? null,
      command.actorUserId ?? null,
    ],
  );
  const saved = await db.query<Row>(`${SELECT} WHERE a.source_type = $1 AND a.source_id = $2`, [
    command.sourceType,
    command.sourceId,
  ]);
  return mapRow(saved.rows[0] as Row);
}

/**
 * Các khoảng QLTT đang hiệu lực. `onDate` (YYYY-MM-DD): chỉ khoảng chứa ngày đó; `fromDate`: chỉ khoảng chưa kết thúc trước
 * ngày đó (dùng để hiện nhãn hiện tại và sắp tới trên sơ đồ tổ chức). Bảng chưa có thì rỗng.
 */
export async function listActingManagers(
  db: Queryable,
  filter: { readonly userId?: string; readonly onDate?: string; readonly fromDate?: string } = {},
): Promise<OrganizationActingManager[]> {
  if (!(await actingManagersReady(db))) return [];
  const conditions = [`a.status = 'active'`];
  const values: unknown[] = [];
  if (filter.userId) {
    values.push(validUuid(filter.userId, 'Người dùng'));
    conditions.push(`a.user_id = $${values.length}`);
  }
  if (filter.onDate) {
    values.push(validDate(filter.onDate, 'Ngày'));
    conditions.push(`a.from_date <= $${values.length}::date AND a.to_date >= $${values.length}::date`);
  }
  if (filter.fromDate) {
    values.push(validDate(filter.fromDate, 'Ngày'));
    conditions.push(`a.to_date >= $${values.length}::date`);
  }
  const result = await db.query<Row>(
    `${SELECT} WHERE ${conditions.join(' AND ')} ORDER BY a.from_date, a.created_at LIMIT 2000`,
    values,
  );
  return result.rows.map(mapRow);
}

/** QLTT của một người vào ngày `onDate` (mặc định hôm nay giờ VN); null khi không có hoặc bảng chưa có. */
export async function actingManagerOn(
  db: Queryable,
  userId: string,
  onDate: string = vietnamToday(),
): Promise<OrganizationActingManager | null> {
  return (await listActingManagers(db, { userId, onDate }))[0] ?? null;
}
