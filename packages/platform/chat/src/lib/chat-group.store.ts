import {
  type ChatGroupMemberView,
  type ChatGroupSettings,
  type ChatJoinRequestView,
  type ChatMemberRole,
  type ChatNoteView,
  type ChatPollView,
} from '@enterprise-platform/contracts-chat';
import { mergeGroupSettings, type ChatDb } from './chat.store.js';
import { MESSAGE_FIELDS, messageCipher, type MessageCipher } from '../message-crypto.js';

/**
 * Kho của quản lý nhóm kiểu Zalo (migration core 0056): thiết lập nhóm, liên kết mời, yêu cầu vào nhóm, ghi chú, bình chọn.
 * Mọi hàm ĐỌC chịu được tenant chưa chạy migration (trả mặc định/rỗng); hàm GHI ném lỗi Postgres 42703/42P01/23514 để nơi gọi đổi
 * thành 503 (xem `isMissingGroupSchema`).
 */

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

/** Lỗi do thiếu cột/bảng/ràng buộc của migration 0056 (tenant chưa cập nhật). */
export function isMissingGroupSchema(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === '42703' || code === '42P01' || code === '23514';
}

export async function hasGroupTables(db: ChatDb): Promise<boolean> {
  const result = await db.query<{ ready: boolean }>(
    `SELECT (to_regclass('chat_schema.polls') IS NOT NULL AND to_regclass('chat_schema.group_notes') IS NOT NULL
             AND to_regclass('chat_schema.join_requests') IS NOT NULL) AS ready`,
  );
  return result.rows[0]?.ready === true;
}

/* ------------------------------- Thiết lập nhóm ------------------------------- */

export async function readGroupSettings(db: ChatDb, conversationId: string): Promise<ChatGroupSettings> {
  const result = await db.query<{ settings: unknown }>(
    `SELECT to_jsonb(c)->'group_settings' AS settings FROM chat_schema.conversations c WHERE c.id = $1`,
    [conversationId],
  );
  return mergeGroupSettings(result.rows[0]?.settings);
}

export async function writeGroupSettings(db: ChatDb, conversationId: string, settings: ChatGroupSettings): Promise<void> {
  await db.query(`UPDATE chat_schema.conversations SET group_settings = $2::jsonb, updated_at = now() WHERE id = $1`, [
    conversationId,
    JSON.stringify(settings),
  ]);
}

/** Liên kết mời: `null` là chưa bật. */
export async function readInviteToken(db: ChatDb, conversationId: string): Promise<string | null> {
  const result = await db.query<{ token: string | null }>(
    `SELECT to_jsonb(c)->>'invite_token' AS token FROM chat_schema.conversations c WHERE c.id = $1`,
    [conversationId],
  );
  return result.rows[0]?.token ?? null;
}

export async function writeInviteToken(db: ChatDb, conversationId: string, token: string | null): Promise<void> {
  await db.query(`UPDATE chat_schema.conversations SET invite_token = $2 WHERE id = $1`, [conversationId, token]);
}

export interface InviteTarget {
  readonly id: string;
  readonly title: string;
  readonly avatarVersion: number | null;
  readonly hasAvatar: boolean;
  readonly settings: ChatGroupSettings;
  readonly memberCount: number;
}

/** Nhóm của một liên kết mời (cột chưa có thì không tìm thấy). */
export async function findByInviteToken(db: ChatDb, token: string): Promise<InviteTarget | null> {
  let result;
  try {
    result = await db.query<{
      id: string;
      title: string | null;
      avatar_version: number | null;
      avatar_attachment_id: string | null;
      settings: unknown;
      member_count: string;
    }>(
      `SELECT c.id, c.title, c.avatar_version, c.avatar_attachment_id, to_jsonb(c)->'group_settings' AS settings,
              (SELECT count(*) FROM chat_schema.members m WHERE m.conversation_id = c.id AND m.left_at IS NULL) AS member_count
         FROM chat_schema.conversations c
        WHERE c.kind = 'group' AND c.invite_token = $1`,
      [token],
    );
  } catch (error) {
    if (isMissingGroupSchema(error)) return null;
    throw error;
  }
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    title: row.title ?? '',
    avatarVersion: row.avatar_attachment_id ? (row.avatar_version ?? null) : null,
    hasAvatar: Boolean(row.avatar_attachment_id),
    settings: mergeGroupSettings(row.settings),
    memberCount: Number(row.member_count),
  };
}

export async function groupMembers(db: ChatDb, conversationId: string): Promise<ChatGroupMemberView[]> {
  const result = await db.query<{ user_id: string; role: ChatMemberRole; joined_at: Date }>(
    `SELECT user_id, role, joined_at FROM chat_schema.members WHERE conversation_id = $1 AND left_at IS NULL ORDER BY joined_at, user_id`,
    [conversationId],
  );
  return result.rows.map((row) => ({ userId: row.user_id, role: row.role, joinedAt: iso(row.joined_at) }));
}

/** Giao quyền trưởng nhóm: người cũ thành thành viên, người mới thành trưởng nhóm. */
export async function transferOwner(db: ChatDb, conversationId: string, from: string, to: string): Promise<void> {
  await db.query(`UPDATE chat_schema.members SET role = 'member' WHERE conversation_id = $1 AND user_id = $2`, [conversationId, from]);
  await db.query(`UPDATE chat_schema.members SET role = 'owner' WHERE conversation_id = $1 AND user_id = $2`, [conversationId, to]);
}

/** Giải tán nhóm: mọi thành viên rời nhóm (tin nhắn giữ nguyên nhưng không ai mở lại được). */
export async function dissolve(db: ChatDb, conversationId: string): Promise<void> {
  await db.query(
    `UPDATE chat_schema.members SET left_at = now(), role = 'member' WHERE conversation_id = $1 AND left_at IS NULL`,
    [conversationId],
  );
}

/* ----------------------------- Yêu cầu vào nhóm ----------------------------- */

export async function listJoinRequests(db: ChatDb, conversationId: string): Promise<ChatJoinRequestView[]> {
  try {
    const result = await db.query<{ user_id: string; requested_by: string; requested_at: Date }>(
      `SELECT r.user_id, r.requested_by, r.requested_at
         FROM chat_schema.join_requests r
         JOIN core_schema.users u ON u.id = r.user_id AND u.status = 'active' AND u.is_active
        WHERE r.conversation_id = $1 ORDER BY r.requested_at, r.user_id`,
      [conversationId],
    );
    return result.rows.map((row) => ({ userId: row.user_id, requestedBy: row.requested_by, requestedAt: iso(row.requested_at) }));
  } catch (error) {
    if (isMissingGroupSchema(error)) return [];
    throw error;
  }
}

export async function addJoinRequests(db: ChatDb, conversationId: string, userIds: readonly string[], requestedBy: string): Promise<void> {
  if (userIds.length === 0) return;
  await db.query(
    `INSERT INTO chat_schema.join_requests (conversation_id, user_id, requested_by)
     SELECT $1, unnest($2::uuid[]), $3 ON CONFLICT (conversation_id, user_id) DO NOTHING`,
    [conversationId, userIds, requestedBy],
  );
}

export async function hasJoinRequest(db: ChatDb, conversationId: string, userId: string): Promise<boolean> {
  try {
    const result = await db.query(`SELECT 1 FROM chat_schema.join_requests WHERE conversation_id = $1 AND user_id = $2`, [conversationId, userId]);
    return (result.rowCount ?? 0) > 0;
  } catch (error) {
    if (isMissingGroupSchema(error)) return false;
    throw error;
  }
}

export async function removeJoinRequest(db: ChatDb, conversationId: string, userId: string): Promise<boolean> {
  const result = await db.query(`DELETE FROM chat_schema.join_requests WHERE conversation_id = $1 AND user_id = $2`, [conversationId, userId]);
  return (result.rowCount ?? 0) > 0;
}

/* --------------------------------- Ghi chú --------------------------------- */

interface NoteRow {
  id: string;
  title: string;
  body: string;
  pinned_at: Date | null;
  created_by: string;
  created_at: Date;
  updated_by: string;
  updated_at: Date;
}

const NOTE_COLUMNS = 'id, title, body, pinned_at, created_by, created_at, updated_by, updated_at';

function noteView(cipher: MessageCipher, row: NoteRow): ChatNoteView {
  return {
    id: row.id,
    title: cipher.open(MESSAGE_FIELDS.chatNoteTitle, row.title),
    body: cipher.open(MESSAGE_FIELDS.chatNoteBody, row.body),
    pinned: row.pinned_at !== null,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    updatedBy: row.updated_by,
    updatedAt: iso(row.updated_at),
  };
}

/** Ghi chú ghim trước (ghim sau trên), rồi mới sửa trước. */
export async function listNotes(db: ChatDb, conversationId: string): Promise<ChatNoteView[]> {
  try {
    const result = await db.query<NoteRow>(
      `SELECT ${NOTE_COLUMNS} FROM chat_schema.group_notes WHERE conversation_id = $1
        ORDER BY (pinned_at IS NULL), pinned_at DESC, updated_at DESC, id`,
      [conversationId],
    );
    const cipher = await messageCipher(db);
    return result.rows.map((row) => noteView(cipher, row));
  } catch (error) {
    if (isMissingGroupSchema(error)) return [];
    throw error;
  }
}

export async function findNote(db: ChatDb, conversationId: string, noteId: string, lock = false): Promise<ChatNoteView | null> {
  const result = await db.query<NoteRow>(
    `SELECT ${NOTE_COLUMNS} FROM chat_schema.group_notes WHERE conversation_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`,
    [conversationId, noteId],
  );
  return result.rows[0] ? noteView(await messageCipher(db), result.rows[0]) : null;
}

export async function countPinnedNotes(db: ChatDb, conversationId: string): Promise<number> {
  const result = await db.query<{ n: string }>(
    `SELECT count(*) AS n FROM chat_schema.group_notes WHERE conversation_id = $1 AND pinned_at IS NOT NULL`,
    [conversationId],
  );
  return Number(result.rows[0]?.n ?? 0);
}

export async function insertNote(
  db: ChatDb,
  conversationId: string,
  input: { readonly title: string; readonly body: string; readonly pinned: boolean; readonly userId: string },
): Promise<ChatNoteView> {
  const cipher = await messageCipher(db);
  const result = await db.query<NoteRow>(
    `INSERT INTO chat_schema.group_notes (conversation_id, title, body, pinned_at, created_by, updated_by)
     VALUES ($1, $2, $3, CASE WHEN $4 THEN clock_timestamp() END, $5, $5) RETURNING ${NOTE_COLUMNS}`,
    [conversationId, cipher.seal(MESSAGE_FIELDS.chatNoteTitle, input.title), cipher.seal(MESSAGE_FIELDS.chatNoteBody, input.body), input.pinned, input.userId],
  );
  return noteView(cipher, result.rows[0]);
}

export async function updateNote(
  db: ChatDb,
  noteId: string,
  input: { readonly title?: string; readonly body?: string; readonly pinned?: boolean; readonly userId: string },
): Promise<ChatNoteView> {
  const cipher = await messageCipher(db);
  const result = await db.query<NoteRow>(
    `UPDATE chat_schema.group_notes
        SET title = COALESCE($2, title),
            body = COALESCE($3, body),
            pinned_at = CASE WHEN $4::boolean IS NULL THEN pinned_at WHEN $4 THEN COALESCE(pinned_at, clock_timestamp()) ELSE NULL END,
            updated_by = $5, updated_at = now()
      WHERE id = $1 RETURNING ${NOTE_COLUMNS}`,
    [
      noteId,
      cipher.sealNullable(MESSAGE_FIELDS.chatNoteTitle, input.title),
      cipher.sealNullable(MESSAGE_FIELDS.chatNoteBody, input.body),
      input.pinned ?? null,
      input.userId,
    ],
  );
  return noteView(cipher, result.rows[0]);
}

export async function deleteNote(db: ChatDb, noteId: string): Promise<void> {
  await db.query(`DELETE FROM chat_schema.group_notes WHERE id = $1`, [noteId]);
}

/* -------------------------------- Bình chọn -------------------------------- */

interface PollRow {
  id: string;
  question: string;
  multiple: boolean;
  allow_add_options: boolean;
  anonymous: boolean;
  ends_at: Date | null;
  closed_at: Date | null;
  created_by: string;
  created_at: Date;
}

export interface PollRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly multiple: boolean;
  readonly allowAddOptions: boolean;
  readonly createdBy: string;
  readonly closed: boolean;
  readonly optionCount: number;
}

const POLL_COLUMNS = 'id, question, multiple, allow_add_options, anonymous, ends_at, closed_at, created_by, created_at';

/** Các bình chọn của nhóm (mới trước), mỗi bình chọn kèm lựa chọn và phiếu. Bình chọn ẩn danh không trả danh sách người chọn. */
export async function listPolls(db: ChatDb, conversationId: string, viewerId: string, now: Date, onlyId?: string): Promise<ChatPollView[]> {
  try {
    const polls = await db.query<PollRow>(
      `SELECT ${POLL_COLUMNS} FROM chat_schema.polls WHERE conversation_id = $1 AND ($2::uuid IS NULL OR id = $2::uuid)
        ORDER BY created_at DESC, id LIMIT 50`,
      [conversationId, onlyId ?? null],
    );
    if (polls.rows.length === 0) return [];
    const ids = polls.rows.map((row) => row.id);
    const options = await db.query<{ id: string; poll_id: string; label: string }>(
      `SELECT id, poll_id, label FROM chat_schema.poll_options WHERE poll_id = ANY($1::uuid[]) ORDER BY position, created_at, id`,
      [ids],
    );
    const votes = await db.query<{ option_id: string; poll_id: string; user_id: string }>(
      `SELECT option_id, poll_id, user_id FROM chat_schema.poll_votes WHERE poll_id = ANY($1::uuid[]) ORDER BY voted_at`,
      [ids],
    );
    const me = viewerId.toLowerCase();
    const cipher = await messageCipher(db);
    return polls.rows.map((poll): ChatPollView => {
      const pollVotes = votes.rows.filter((vote) => vote.poll_id === poll.id);
      const ended = poll.closed_at !== null || (poll.ends_at !== null && poll.ends_at.getTime() <= now.getTime());
      return {
        id: poll.id,
        question: cipher.open(MESSAGE_FIELDS.chatPollQuestion, poll.question),
        multiple: poll.multiple,
        allowAddOptions: poll.allow_add_options,
        anonymous: poll.anonymous,
        endsAt: poll.ends_at ? iso(poll.ends_at) : null,
        closed: ended,
        createdBy: poll.created_by,
        createdAt: iso(poll.created_at),
        voterCount: new Set(pollVotes.map((vote) => vote.user_id)).size,
        options: options.rows
          .filter((option) => option.poll_id === poll.id)
          .map((option) => {
            const optionVotes = pollVotes.filter((vote) => vote.option_id === option.id);
            return {
              id: option.id,
              label: cipher.open(MESSAGE_FIELDS.chatPollOption, option.label),
              voteCount: optionVotes.length,
              voterIds: poll.anonymous ? [] : optionVotes.map((vote) => vote.user_id),
              voted: optionVotes.some((vote) => vote.user_id.toLowerCase() === me),
            };
          }),
      };
    });
  } catch (error) {
    if (isMissingGroupSchema(error)) return [];
    throw error;
  }
}

export async function lockPoll(db: ChatDb, conversationId: string, pollId: string, now: Date): Promise<PollRecord | null> {
  const result = await db.query<PollRow & { option_count: string }>(
    `SELECT ${POLL_COLUMNS}, (SELECT count(*) FROM chat_schema.poll_options o WHERE o.poll_id = p.id) AS option_count
       FROM chat_schema.polls p WHERE p.conversation_id = $1 AND p.id = $2 FOR UPDATE`,
    [conversationId, pollId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    conversationId,
    multiple: row.multiple,
    allowAddOptions: row.allow_add_options,
    createdBy: row.created_by,
    closed: row.closed_at !== null || (row.ends_at !== null && row.ends_at.getTime() <= now.getTime()),
    optionCount: Number(row.option_count),
  };
}

export async function insertPoll(
  db: ChatDb,
  conversationId: string,
  input: {
    readonly question: string;
    readonly options: readonly string[];
    readonly multiple: boolean;
    readonly allowAddOptions: boolean;
    readonly anonymous: boolean;
    readonly endsAt: string | null;
    readonly userId: string;
  },
): Promise<string> {
  const cipher = await messageCipher(db);
  const created = await db.query<{ id: string }>(
    `INSERT INTO chat_schema.polls (conversation_id, question, multiple, allow_add_options, anonymous, ends_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7) RETURNING id`,
    [conversationId, cipher.seal(MESSAGE_FIELDS.chatPollQuestion, input.question), input.multiple, input.allowAddOptions, input.anonymous, input.endsAt, input.userId],
  );
  const pollId = created.rows[0].id;
  await db.query(
    `INSERT INTO chat_schema.poll_options (poll_id, label, position, created_by)
     SELECT $1, label, ordinality, $3 FROM unnest($2::text[]) WITH ORDINALITY AS t(label, ordinality)`,
    [pollId, input.options.map((label) => cipher.seal(MESSAGE_FIELDS.chatPollOption, label)), input.userId],
  );
  return pollId;
}

export async function pollOptionIds(db: ChatDb, pollId: string): Promise<string[]> {
  const result = await db.query<{ id: string }>(`SELECT id FROM chat_schema.poll_options WHERE poll_id = $1`, [pollId]);
  return result.rows.map((row) => row.id);
}

/** Thay toàn bộ phiếu của một người trong một bình chọn. */
export async function replaceVotes(db: ChatDb, pollId: string, userId: string, optionIds: readonly string[]): Promise<void> {
  await db.query(`DELETE FROM chat_schema.poll_votes WHERE poll_id = $1 AND user_id = $2`, [pollId, userId]);
  if (optionIds.length === 0) return;
  await db.query(
    `INSERT INTO chat_schema.poll_votes (option_id, poll_id, user_id) SELECT unnest($1::uuid[]), $2, $3`,
    [optionIds, pollId, userId],
  );
}

export async function addPollOption(db: ChatDb, pollId: string, label: string, userId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO chat_schema.poll_options (poll_id, label, position, created_by)
     VALUES ($1, $2, COALESCE((SELECT max(position) + 1 FROM chat_schema.poll_options WHERE poll_id = $1), 1), $3) RETURNING id`,
    [pollId, (await messageCipher(db)).seal(MESSAGE_FIELDS.chatPollOption, label), userId],
  );
  return result.rows[0].id;
}

export async function closePoll(db: ChatDb, pollId: string, userId: string): Promise<void> {
  await db.query(`UPDATE chat_schema.polls SET closed_at = COALESCE(closed_at, now()), closed_by = $2 WHERE id = $1`, [pollId, userId]);
}

export async function deletePoll(db: ChatDb, pollId: string): Promise<void> {
  await db.query(`DELETE FROM chat_schema.polls WHERE id = $1`, [pollId]);
}
