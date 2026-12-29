import type { ChatReminderAudience, ChatReminderRepeat } from '@enterprise-platform/contracts-chat';
import type { ChatDb } from './chat.store.js';
import { MESSAGE_FIELDS, messageCipher, type MessageCipher } from '../message-crypto.js';

/** Bảng nhắc hẹn (migration core 0025) chưa có: lỗi `undefined_table` của Postgres. */
export function isMissingReminderTable(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '42P01';
}

export interface ReminderRow {
  readonly id: string;
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly title: string;
  readonly remindAt: Date;
  readonly anchorAt: Date;
  readonly repeat: ChatReminderRepeat;
  readonly audience: ChatReminderAudience;
  readonly createdBy: string;
  readonly createdByName: string;
  readonly firedAt: Date | null;
  readonly doneAt: Date | null;
}

interface Raw {
  id: string;
  conversation_id: string;
  message_id: string | null;
  title: string;
  remind_at: Date;
  anchor_at: Date;
  repeat: ChatReminderRepeat;
  audience: ChatReminderAudience;
  created_by: string;
  created_by_name: string | null;
  fired_at: Date | null;
  done_at: Date | null;
}

const COLUMNS = `r.id, r.conversation_id, r.message_id, r.title, r.remind_at, r.anchor_at, r.repeat, r.audience, r.created_by,
  COALESCE(NULLIF(btrim(cu.full_name), ''), cu.email, 'Người dùng') AS created_by_name, r.fired_at, r.done_at`;
const FROM = `chat_schema.reminders r LEFT JOIN core_schema.users cu ON cu.id = r.created_by`;

const TITLE = MESSAGE_FIELDS.chatReminderTitle;

function row(cipher: MessageCipher, raw: Raw): ReminderRow {
  return {
    id: raw.id,
    conversationId: raw.conversation_id,
    messageId: raw.message_id,
    title: cipher.open(TITLE, raw.title),
    remindAt: raw.remind_at,
    anchorAt: raw.anchor_at,
    repeat: raw.repeat,
    audience: raw.audience,
    createdBy: raw.created_by,
    createdByName: raw.created_by_name ?? 'Người dùng',
    firedAt: raw.fired_at,
    doneAt: raw.done_at,
  };
}

/**
 * Nhắc hẹn người này được thấy trong hội thoại: của chính mình và các nhắc gửi cho mọi người. Nhắc "chỉ mình tôi" của
 * người khác không bao giờ lộ ra. Chưa hoàn thành trước (theo giờ hẹn), hoàn thành sau.
 */
export async function listReminders(db: ChatDb, conversationId: string, viewerId: string): Promise<ReminderRow[]> {
  const result = await db.query<Raw>(
    `SELECT ${COLUMNS} FROM ${FROM}
      WHERE r.conversation_id = $1 AND (r.audience = 'ALL' OR r.created_by = $2)
      ORDER BY (r.done_at IS NOT NULL), r.remind_at, r.created_at
      LIMIT 300`,
    [conversationId, viewerId],
  );
  const cipher = await messageCipher(db);
  return result.rows.map((raw) => row(cipher, raw));
}

export async function findReminder(db: ChatDb, reminderId: string, lock = false): Promise<ReminderRow | null> {
  const result = await db.query<Raw>(`SELECT ${COLUMNS} FROM ${FROM} WHERE r.id = $1${lock ? ' FOR UPDATE OF r' : ''}`, [reminderId]);
  return result.rows[0] ? row(await messageCipher(db), result.rows[0]) : null;
}

export async function countOpenReminders(db: ChatDb, conversationId: string): Promise<number> {
  const result = await db.query<{ n: string }>(
    `SELECT count(*) AS n FROM chat_schema.reminders WHERE conversation_id = $1 AND done_at IS NULL`,
    [conversationId],
  );
  return Number(result.rows[0]?.n ?? 0);
}

export async function insertReminder(
  db: ChatDb,
  input: {
    readonly id: string;
    readonly conversationId: string;
    readonly messageId: string | null;
    readonly title: string;
    readonly anchorAt: Date;
    readonly remindAt: Date;
    readonly repeat: ChatReminderRepeat;
    readonly audience: ChatReminderAudience;
    readonly createdBy: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO chat_schema.reminders (id, conversation_id, message_id, title, anchor_at, remind_at, repeat, audience, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [input.id, input.conversationId, input.messageId, (await messageCipher(db)).seal(TITLE, input.title), input.anchorAt, input.remindAt, input.repeat, input.audience, input.createdBy],
  );
}

/** Sửa nhắc. Đổi giờ hoặc kiểu lặp đặt lại trạng thái (chưa đến giờ, chưa hoàn thành). */
export async function updateReminder(
  db: ChatDb,
  reminderId: string,
  patch: {
    readonly title?: string;
    readonly timing?: { readonly anchorAt: Date; readonly remindAt: Date; readonly repeat: ChatReminderRepeat };
    readonly audience?: ChatReminderAudience;
    readonly done?: boolean;
  },
): Promise<void> {
  const sets: string[] = ['updated_at = now()'];
  const values: unknown[] = [reminderId];
  const add = (sql: string, value: unknown) => {
    values.push(value);
    sets.push(sql.replace('?', `$${values.length}`));
  };
  if (patch.title !== undefined) add('title = ?', (await messageCipher(db)).seal(TITLE, patch.title));
  if (patch.audience !== undefined) add('audience = ?', patch.audience);
  if (patch.timing) {
    add('anchor_at = ?', patch.timing.anchorAt);
    add('remind_at = ?', patch.timing.remindAt);
    add('repeat = ?', patch.timing.repeat);
    sets.push('fired_at = NULL', 'done_at = NULL');
  }
  if (patch.done !== undefined) sets.push(patch.done ? 'done_at = now()' : 'done_at = NULL');
  await db.query(`UPDATE chat_schema.reminders SET ${sets.join(', ')} WHERE id = $1`, values);
}

export async function removeReminder(db: ChatDb, reminderId: string): Promise<void> {
  await db.query(`DELETE FROM chat_schema.reminders WHERE id = $1`, [reminderId]);
}
