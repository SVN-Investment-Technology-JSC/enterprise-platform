import { randomBytes } from 'node:crypto';
import { MEETING_CODE_ALPHABET, MEETING_CODE_LENGTH, MEETING_EXPIRY_DAYS, MEETING_LIST_LIMIT } from '@enterprise-platform/contracts-chat';
import type { ChatDb } from './chat.store.js';

/** Bảng cuộc họp (migration core 0037) hoặc cột mới (0046 `allow_guests`) chưa có: lỗi `undefined_table` / `undefined_column` của Postgres. */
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
  created_by: string;
  created_by_name: string | null;
  created_at: Date;
  last_used_at: Date;
  allow_guests: boolean | null;
}

const COLUMNS = `m.id, m.code, m.title, m.description, m.scheduled_at, m.created_by, m.created_at, m.last_used_at, m.allow_guests,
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
    readonly createdBy: string;
    readonly allowGuests?: boolean;
  },
): Promise<MeetingRecord> {
  // Không bật khách thì không đụng cột mới: DB công ty chưa chạy migration 0046 vẫn tạo được cuộc họp thường.
  const inserted = input.allowGuests
    ? await db.query<{ id: string }>(
        `INSERT INTO chat_schema.meetings (code, title, description, scheduled_at, created_by, allow_guests)
         VALUES ($1, $2, $3, $4::timestamptz, $5, true) RETURNING id`,
        [input.code, input.title, input.description, input.scheduledAt, input.createdBy],
      )
    : await db.query<{ id: string }>(
        `INSERT INTO chat_schema.meetings (code, title, description, scheduled_at, created_by)
         VALUES ($1, $2, $3, $4::timestamptz, $5) RETURNING id`,
        [input.code, input.title, input.description, input.scheduledAt, input.createdBy],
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

/** Cuộc họp còn hiệu lực do người này tạo: sắp diễn ra (giờ dự kiến chưa qua) trước, rồi mới tạo trước. */
export async function liveMeetingsOf(db: ChatDb, userId: string): Promise<MeetingRecord[]> {
  const result = await db.query<MeetingRow>(
    `SELECT ${COLUMNS} FROM ${FROM}
      WHERE m.created_by = $1 AND ${LIVE}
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
