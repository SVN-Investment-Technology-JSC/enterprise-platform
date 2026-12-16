import { randomBytes } from 'node:crypto';
import { MEETING_CODE_ALPHABET, MEETING_CODE_LENGTH, MEETING_EXPIRY_DAYS, MEETING_LIST_LIMIT } from '@enterprise-platform/contracts-chat';
import type { ChatDb } from './chat.store.js';

/**
 * Bảng cuộc họp (migration core 0037) hoặc cột/bảng mới (0046 `allow_guests`, 0060 `end_at` + `meeting_participants`) chưa có: lỗi
 * `undefined_table` / `undefined_column` của Postgres.
 */
export function isMissingMeetingTable(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null ? (error as { code?: string }).code : undefined;
  return code === '42P01' || code === '42703';
}

/** Vi phạm chỉ mục duy nhất (trùng mã). */
export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
}

/**
 * Mã link ngẫu nhiên từ bộ sinh số an toàn mật mã (CSPRNG): 12 ký tự x 5 bit = 60 bit. Bảng chữ cái đúng 32 ký tự nên lấy 5 bit thấp của mỗi byte
 * là đều (không lệch).
 */
export function generateMeetingCode(random: (size: number) => Uint8Array = randomBytes): string {
  const bytes = random(MEETING_CODE_LENGTH);
  let code = '';
  for (let index = 0; index < MEETING_CODE_LENGTH; index += 1) code += MEETING_CODE_ALPHABET[bytes[index]! & 31];
  return code;
}

export interface MeetingRecord {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly description: string | null;
  readonly scheduledAt: string | null;
  readonly endAt: string | null;
  readonly createdBy: string;
  readonly createdByName: string;
  readonly createdAt: string;
  readonly lastUsedAt: string;
  readonly allowGuests: boolean;
}

interface MeetingRow {
  id: string;
  code: string;
  title: string;
  description: string | null;
  scheduled_at: Date | null;
  end_at: Date | null;
  created_by: string;
  created_by_name: string | null;
  created_at: Date;
  last_used_at: Date;
  allow_guests: boolean | null;
}

const COLUMNS = `m.id, m.code, m.title, m.description, m.scheduled_at, m.end_at, m.created_by, m.created_at, m.last_used_at, m.allow_guests,
  COALESCE(NULLIF(btrim(u.full_name), ''), u.email, 'Người dùng') AS created_by_name`;
const FROM = `chat_schema.meetings m LEFT JOIN core_schema.users u ON u.id = m.created_by`;
/** Còn hiệu lực: chưa thu hồi và dùng lần cuối chưa quá {@link MEETING_EXPIRY_DAYS} ngày. */
const LIVE = `m.revoked_at IS NULL AND m.last_used_at > now() - interval '${MEETING_EXPIRY_DAYS} days'`;

function recordOf(row: MeetingRow): MeetingRecord {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    description: row.description,
    scheduledAt: row.scheduled_at ? row.scheduled_at.toISOString() : null,
    endAt: row.end_at ? row.end_at.toISOString() : null,
    createdBy: row.created_by,
    createdByName: row.created_by_name?.trim() || 'Người dùng',
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at.toISOString(),
    allowGuests: row.allow_guests === true,
  };
}

/** Thêm một cuộc họp; trùng mã thì ném lỗi 23505 để nơi gọi sinh mã khác. */
export async function insertMeeting(
  db: ChatDb,
  input: {
    readonly code: string;
    readonly title: string;
    readonly description: string | null;
    readonly scheduledAt: string | null;
    readonly endAt?: string | null;
    readonly createdBy: string;
    readonly allowGuests?: boolean;
  },
): Promise<MeetingRecord> {
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO chat_schema.meetings (code, title, description, scheduled_at, end_at, created_by, allow_guests)
     VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6, $7) RETURNING id`,
    [input.code, input.title, input.description, input.scheduledAt, input.endAt ?? null, input.createdBy, input.allowGuests === true],
  );
  const result = await db.query<MeetingRow>(`SELECT ${COLUMNS} FROM ${FROM} WHERE m.id = $1`, [inserted.rows[0]!.id]);
  return recordOf(result.rows[0]!);
}

/** Cuộc họp CÒN HIỆU LỰC theo mã (đã chuẩn hoá), không thì `null`. */
export async function liveMeetingByCode(db: ChatDb, code: string): Promise<MeetingRecord | null> {
  const result = await db.query<MeetingRow>(`SELECT ${COLUMNS} FROM ${FROM} WHERE m.code = $1 AND ${LIVE}`, [code]);
  return result.rows[0] ? recordOf(result.rows[0]) : null;
}

/** Cuộc họp CÒN HIỆU LỰC theo mã mà khách được vào (`allow_guests`), không thì `null`. */
export async function liveGuestMeetingByCode(db: ChatDb, code: string): Promise<MeetingRecord | null> {
  const result = await db.query<MeetingRow>(`SELECT ${COLUMNS} FROM ${FROM} WHERE m.code = $1 AND m.allow_guests AND ${LIVE}`, [code]);
  return result.rows[0] ? recordOf(result.rows[0]) : null;
}

/** Bật/tắt cho khách: chỉ người tạo, chỉ khi còn hiệu lực. Trả bản ghi mới, không có quyền / không có thì `null`. */
export async function setMeetingGuests(db: ChatDb, id: string, userId: string, allowGuests: boolean): Promise<MeetingRecord | null> {
  const updated = await db.query<{ id: string }>(
    `UPDATE chat_schema.meetings m SET allow_guests = $3 WHERE m.id = $1 AND m.created_by = $2 AND ${LIVE} RETURNING m.id`,
    [id, userId, allowGuests],
  );
  if (!updated.rows[0]) return null;
  const result = await db.query<MeetingRow>(`SELECT ${COLUMNS} FROM ${FROM} WHERE m.id = $1`, [id]);
  return result.rows[0] ? recordOf(result.rows[0]) : null;
}

/** Ghi "vừa dùng" (gia hạn 30 ngày), tối đa mỗi giờ một lần cho một cuộc họp để mở link liên tục không ghi liên tục. Trả mốc mới nếu vừa ghi. */
export async function touchMeeting(db: ChatDb, id: string): Promise<string | null> {
  const result = await db.query<{ last_used_at: Date }>(
    `UPDATE chat_schema.meetings SET last_used_at = now() WHERE id = $1 AND last_used_at < now() - interval '1 hour' RETURNING last_used_at`,
    [id],
  );
  return result.rows[0] ? result.rows[0].last_used_at.toISOString() : null;
}

/** Cuộc họp còn hiệu lực do người này tạo HOẶC người này được mời: sắp diễn ra (giờ dự kiến chưa qua) trước, rồi mới tạo trước. */
export async function liveMeetingsOf(db: ChatDb, userId: string): Promise<MeetingRecord[]> {
  const result = await db.query<MeetingRow>(
    `SELECT ${COLUMNS} FROM ${FROM}
      WHERE (m.created_by = $1
             OR EXISTS (SELECT 1 FROM chat_schema.meeting_participants p WHERE p.meeting_id = m.id AND p.user_id = $1))
        AND ${LIVE}
      ORDER BY (m.scheduled_at IS NOT NULL AND m.scheduled_at > now()) DESC,
               CASE WHEN m.scheduled_at > now() THEN m.scheduled_at END ASC,
               m.created_at DESC
      LIMIT ${MEETING_LIST_LIMIT}`,
    [userId],
  );
  return result.rows.map(recordOf);
}

/** Thu hồi link: chỉ người tạo, chỉ khi còn hiệu lực. `true` nếu vừa thu hồi. */
export async function revokeMeeting(db: ChatDb, id: string, userId: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE chat_schema.meetings SET revoked_at = now() WHERE id = $1 AND created_by = $2 AND revoked_at IS NULL`,
    [id, userId],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Dọn hàng đã hết hạn lâu (thu hồi > 30 ngày, hoặc không dùng > 90 ngày). Chạy khi có người tạo cuộc họp mới; lỗi bỏ qua. */
export async function sweepMeetings(db: ChatDb): Promise<void> {
  await db.query(
    `DELETE FROM chat_schema.meetings
      WHERE id IN (
        SELECT id FROM chat_schema.meetings
         WHERE revoked_at < now() - interval '30 days' OR last_used_at < now() - interval '90 days'
         LIMIT 200)`,
  );
}

/* ------------------------------ Người tham gia ------------------------------ */

/** Người dùng ĐANG HOẠT ĐỘNG trong danh sách (cùng điều kiện với danh bạ: `status='active' AND is_active`), giữ thứ tự đầu vào. */
export async function activeUserIds(db: ChatDb, userIds: readonly string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const result = await db.query<{ id: string }>(
    `SELECT u.id FROM core_schema.users u WHERE u.id = ANY($1::uuid[]) AND u.status = 'active' AND u.is_active`,
    [userIds],
  );
  const active = new Set(result.rows.map((row) => row.id.toLowerCase()));
  return userIds.filter((id) => active.has(id.toLowerCase()));
}

/** Người tham gia hiện có của một cuộc họp. */
export async function participantIdsOf(db: ChatDb, meetingId: string): Promise<string[]> {
  const result = await db.query<{ user_id: string }>(`SELECT user_id FROM chat_schema.meeting_participants WHERE meeting_id = $1`, [meetingId]);
  return result.rows.map((row) => row.user_id.toLowerCase());
}

/** Thêm người tham gia (bỏ qua người đã có). Trả những người VỪA được thêm (để báo mời). */
export async function addParticipants(db: ChatDb, meetingId: string, userIds: readonly string[], addedBy: string): Promise<string[]> {
  if (userIds.length === 0) return [];
  const result = await db.query<{ user_id: string }>(
    `INSERT INTO chat_schema.meeting_participants (meeting_id, user_id, added_by)
     SELECT $1, u, $3 FROM unnest($2::uuid[]) AS u
     ON CONFLICT (meeting_id, user_id) DO NOTHING
     RETURNING user_id`,
    [meetingId, userIds, addedBy],
  );
  return result.rows.map((row) => row.user_id.toLowerCase());
}

/** Bỏ những người KHÔNG còn trong danh sách. */
export async function removeParticipantsExcept(db: ChatDb, meetingId: string, keep: readonly string[]): Promise<void> {
  await db.query(`DELETE FROM chat_schema.meeting_participants WHERE meeting_id = $1 AND NOT (user_id = ANY($2::uuid[]))`, [meetingId, keep]);
}

/** Người được mời kèm tên (người đã nghỉ vẫn hiện tên để danh sách đúng với lúc mời). */
export interface ParticipantRecord {
  readonly meetingId: string;
  readonly userId: string;
  readonly name: string;
  readonly positionName: string | null;
  readonly unitName: string | null;
}

interface OrgNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly category: string;
  readonly name: string;
}

/**
 * Chức danh và đơn vị (phòng ban) của từng người theo sơ đồ tổ chức hiện tại: phân công còn hiệu lực (ưu tiên phân công chính); chức danh là tên
 * nút "vị trí", đơn vị là nút "đơn vị" gần nhất đi lên. Cùng cách tính với danh bạ chọn người (`people/organization`).
 */
async function placementsOf(db: ChatDb, userIds: readonly string[]): Promise<Map<string, { positionName: string | null; unitName: string | null }>> {
  const placed = new Map<string, { positionName: string | null; unitName: string | null }>();
  if (userIds.length === 0) return placed;
  const assignments = await db.query<{ user_id: string; node_id: string }>(
    `SELECT a.user_id, a.node_id
       FROM core_schema.organization_node_assignments a
      WHERE a.user_id = ANY($1::uuid[]) AND a.deleted_at IS NULL AND a.status = 'active'
        AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE)
        AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
      ORDER BY a.is_primary DESC, a.created_at`,
    [userIds],
  );
  if (assignments.rows.length === 0) return placed;
  const nodes = await db.query<{ id: string; parent_id: string | null; category: string; name: string }>(
    `SELECT id, parent_id, category, name FROM core_schema.organization_nodes WHERE deleted_at IS NULL`,
  );
  const byId = new Map<string, OrgNode>(nodes.rows.map((row) => [row.id, { id: row.id, parentId: row.parent_id, category: row.category, name: row.name }]));
  for (const assignment of assignments.rows) {
    const userId = assignment.user_id.toLowerCase();
    if (placed.has(userId)) continue;
    const node = byId.get(assignment.node_id);
    if (!node) continue;
    let unit: OrgNode | undefined = node;
    const seen = new Set<string>();
    while (unit && unit.category !== 'unit' && unit.parentId && !seen.has(unit.id)) {
      seen.add(unit.id);
      unit = byId.get(unit.parentId);
    }
    placed.set(userId, {
      positionName: node.category === 'position' ? node.name : null,
      unitName: unit && unit.category === 'unit' ? unit.name : null,
    });
  }
  return placed;
}

/** Người được mời của nhiều cuộc họp (một lần truy vấn), theo tên. Sơ đồ tổ chức chưa có (DB cũ) thì bỏ chức danh/đơn vị. */
export async function participantsOf(db: ChatDb, meetingIds: readonly string[]): Promise<Map<string, ParticipantRecord[]>> {
  const byMeeting = new Map<string, ParticipantRecord[]>();
  if (meetingIds.length === 0) return byMeeting;
  const result = await db.query<{ meeting_id: string; user_id: string; name: string | null }>(
    `SELECT p.meeting_id, p.user_id, COALESCE(NULLIF(btrim(u.full_name), ''), u.email, 'Người dùng') AS name
       FROM chat_schema.meeting_participants p
       JOIN core_schema.users u ON u.id = p.user_id
      WHERE p.meeting_id = ANY($1::uuid[])
      ORDER BY lower(COALESCE(u.full_name, u.email, '')), p.user_id`,
    [meetingIds],
  );
  const userIds = [...new Set(result.rows.map((row) => row.user_id.toLowerCase()))];
  const placed = await placementsOf(db, userIds).catch((error: unknown) => {
    if (isMissingMeetingTable(error)) return new Map<string, { positionName: string | null; unitName: string | null }>();
    throw error;
  });
  for (const row of result.rows) {
    const userId = row.user_id.toLowerCase();
    const where = placed.get(userId);
    const list = byMeeting.get(row.meeting_id) ?? [];
    list.push({
      meetingId: row.meeting_id,
      userId,
      name: row.name?.trim() || 'Người dùng',
      positionName: where?.positionName ?? null,
      unitName: where?.unitName ?? null,
    });
    byMeeting.set(row.meeting_id, list);
  }
  return byMeeting;
}

/** Người này có được mời vào cuộc họp không. */
export async function isParticipant(db: ChatDb, meetingId: string, userId: string): Promise<boolean> {
  const result = await db.query(`SELECT 1 FROM chat_schema.meeting_participants WHERE meeting_id = $1 AND user_id = $2`, [meetingId, userId]);
  return (result.rowCount ?? 0) > 0;
}

/** Cuộc họp CÒN HIỆU LỰC theo id do người này tạo (để sửa), không thì `null`. */
export async function liveOwnedMeeting(db: ChatDb, id: string, userId: string): Promise<MeetingRecord | null> {
  const result = await db.query<MeetingRow>(`SELECT ${COLUMNS} FROM ${FROM} WHERE m.id = $1 AND m.created_by = $2 AND ${LIVE}`, [id, userId]);
  return result.rows[0] ? recordOf(result.rows[0]) : null;
}
