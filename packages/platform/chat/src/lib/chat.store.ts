import {
  buildChatReplyPreview,
  CHAT_COMPANY_TITLE,
  isChatReaction,
  type ChatAttachmentView,
  type ChatCallMeta,
  type ChatConversationKind,
  type ChatConversationView,
  type ChatGlobalFileHit,
  type ChatMemberRole,
  type ChatMemberView,
  type ChatGroupSettings,
  DEFAULT_CHAT_GROUP_SETTINGS,
  type ChatMessagePreview,
  type ChatMessageView,
  type ChatPinnedMessageView,
  type ChatReaction,
  type ChatReactionSummary,
  type ChatSharedItem,
  type ChatSystemEvent,
} from '@enterprise-platform/contracts-chat';
import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { callPreviewExcerpt } from './call-message.js';
import { locationView, type StoredLocation } from './chat-location.js';
import {
  CHAT_SYSTEM_EVENT_SEALED_KEYS,
  CHAT_SYSTEM_EVENT_SEALED_TYPES,
  MESSAGE_FIELDS,
  blindSearchCondition,
  collectSearchMatches,
  containsFolded,
  containsFoldedWords,
  foldSearchText,
  messageCipher,
  openJsonKeys,
  openLocationMeta,
  plainLength,
  sealJsonKeys,
  sealLocationMeta,
  type MessageCipher,
} from '../message-crypto.js';

/** Vị trí của tin (đã giải mã); tin thu hồi hoặc không đọc được thì null. */
function locationOf(cipher: MessageCipher, row: { readonly location_meta: unknown; readonly is_deleted: boolean }): StoredLocation | null {
  return row.location_meta && !row.is_deleted ? openLocationMeta<StoredLocation>(cipher, MESSAGE_FIELDS.chatLocationMeta, row.location_meta) : null;
}

const BODY = MESSAGE_FIELDS.chatMessageBody;
const FILE_NAME = MESSAGE_FIELDS.chatAttachmentName;
/** Trần bản rõ của thân tin (trước đây là CHECK `char_length(body) <= 5000` trong DB; bản mã dài hơn nên kiểm ở đây). */
const BODY_MAX = 5000;

function assertBodyLength(body: string): void {
  if (plainLength(body) > BODY_MAX) throw new BadRequestException(`Tin nhắn tối đa ${BODY_MAX} ký tự.`);
}

/** Tin hệ thống "đã tạo ghi chú/bình chọn" mang bản sao nội dung (tiêu đề ghi chú, câu hỏi): mã hoá các chuỗi đó khi ghi. */
export function sealSystemEvent(cipher: MessageCipher, event: ChatSystemEvent | null): ChatSystemEvent | null {
  if (!event || !(CHAT_SYSTEM_EVENT_SEALED_TYPES as readonly string[]).includes(event.type)) return event;
  return sealJsonKeys(cipher, MESSAGE_FIELDS.chatSystemEventText, event as unknown as Record<string, unknown>, CHAT_SYSTEM_EVENT_SEALED_KEYS, 'string') as unknown as ChatSystemEvent;
}

export function openSystemEvent(cipher: MessageCipher, event: ChatSystemEvent | null): ChatSystemEvent | null {
  if (!event || !(CHAT_SYSTEM_EVENT_SEALED_TYPES as readonly string[]).includes(event.type)) return event;
  return openJsonKeys(cipher, MESSAGE_FIELDS.chatSystemEventText, event as unknown as Record<string, unknown>, CHAT_SYSTEM_EVENT_SEALED_KEYS, 'string') as unknown as ChatSystemEvent;
}

/** Phần của `pg` mà kho cần: chạy được cả trên pool lẫn client trong giao dịch. */
export type ChatDb = Pick<PoolClient, 'query'>;

/** Tin chưa đọc đếm tối đa tới đây (giao diện hiện "99+"), để danh sách không phải đếm hết lịch sử. */
const UNREAD_COUNT_CAP = 100;
const EXCERPT_LENGTH = 160;

const ACTIVE_USER = `u.status = 'active' AND u.is_active`;

/**
 * Tin tính vào "chưa đọc" của người dùng tham số `userParam` (đã loại tin của chính họ ở nơi gọi): tin chữ, và thẻ cuộc gọi mà người này
 * KHÔNG nghe máy (nhỡ). Thẻ cuộc gọi đã nhận, đã từ chối hay do chính mình gọi không làm tăng số chưa đọc.
 */
const unreadKind = (alias: string, userParam: string) =>
  `(${alias}.kind = 'text' OR (${alias}.kind = 'call' AND ${alias}.call_meta -> 'participants' @> ` +
  `jsonb_build_array(jsonb_build_object('userId', ${userParam}::uuid::text, 'status', 'missed'))))`;

/**
 * Tin chỉ dành cho một số người: `system_event.audience` (mảng id viết thường) — hiện dùng cho "Rời nhóm trong im lặng", chỉ
 * trưởng/phó nhóm lúc đó thấy. Tin không có `audience` thì ai trong cuộc cũng thấy (mọi tin cũ).
 */
const visibleTo = (alias: string, userParam: string) =>
  `(${alias}.system_event IS NULL OR NOT (${alias}.system_event ? 'audience') OR ${alias}.system_event -> 'audience' ? lower(${userParam}::text))`;

/**
 * Tin chưa bị người dùng tham số `userParam` "Xoá chỉ ở phía tôi" (bảng `message_hides`, migration 0095). Chỉ ghép vào câu SQL khi bảng
 * đã có (`ChatService` kiểm, xem `MessageViewer.actions`): tham chiếu bảng chưa có làm hỏng cả câu lệnh.
 */
const notHiddenFor = (alias: string, userParam: string) =>
  `NOT EXISTS (SELECT 1 FROM chat_schema.message_hides h WHERE h.message_id = ${alias}.id AND h.user_id = ${userParam}::uuid)`;

/**
 * Người đang xem một danh sách tin: lọc tin họ đã "Xoá chỉ ở phía tôi" và đánh dấu tin họ đã lưu (`saved`). `actions` = tenant đã có hai bảng
 * của migration 0095 (`ChatService.actionsReady`); chưa có thì đọc như chưa ẩn/lưu gì.
 */
export interface MessageViewer {
  readonly userId: string;
  readonly actions: boolean;
}

/** Doanh nghiệp đã có hai bảng thao tác tin theo người (migration 0095)? Kiểm bằng catalog nên không làm hỏng giao dịch đang chạy. */
export async function hasMessageActionTables(db: ChatDb): Promise<boolean> {
  const result = await db.query<{ ready: boolean }>(
    `SELECT (to_regclass('chat_schema.saved_messages') IS NOT NULL AND to_regclass('chat_schema.message_hides') IS NOT NULL) AS ready`,
  );
  return Boolean(result.rows[0]?.ready);
}

/** Bỏ danh sách người được xem (`audience`) trước khi trả tin ra ngoài: chỉ máy chủ cần nó. */
function publicSystemEvent(event: ChatSystemEvent | null | undefined): ChatSystemEvent | null {
  if (!event) return null;
  if (!('audience' in event)) return event;
  const rest: Record<string, unknown> = { ...event };
  delete rest['audience'];
  return rest as unknown as ChatSystemEvent;
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function isoOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : iso(value);
}

export function excerptOf(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > EXCERPT_LENGTH ? `${flat.slice(0, EXCERPT_LENGTH - 1)}…` : flat;
}

/* ------------------------------- Người dùng ------------------------------- */

export interface ChatUser {
  readonly id: string;
  readonly fullName: string;
}

/** Người dùng đang hoạt động trong số id cho trước (id lạ hoặc đã nghỉ bị bỏ). */
export async function activeUsers(db: ChatDb, userIds: readonly string[]): Promise<ChatUser[]> {
  if (userIds.length === 0) return [];
  const result = await db.query<{ id: string; full_name: string | null; email: string | null }>(
    `SELECT u.id, u.full_name, u.email FROM core_schema.users u WHERE u.id = ANY($1::uuid[]) AND ${ACTIVE_USER}`,
    [userIds],
  );
  return result.rows.map((row) => ({ id: row.id, fullName: row.full_name?.trim() || row.email || 'Người dùng' }));
}

export async function activeUserCount(db: ChatDb): Promise<number> {
  const result = await db.query<{ n: string }>(`SELECT count(*) AS n FROM core_schema.users u WHERE ${ACTIVE_USER}`);
  return Number(result.rows[0]?.n ?? 0);
}

/* ----------------------------- Cuộc trò chuyện ----------------------------- */

export interface ConversationRecord {
  readonly id: string;
  readonly kind: ChatConversationKind;
  readonly title: string | null;
  readonly createdAt: string;
  readonly lastMessageAt: string | null;
  /** Nhóm: tệp đính kèm đang làm ảnh đại diện (null là chưa có hoặc đã gỡ). */
  readonly avatarAttachmentId: string | null;
  /** Bộ đếm phiên bản ảnh đại diện; vẫn giữ sau khi gỡ để lần đặt sau ra số mới. */
  readonly avatarVersion: number | null;
  /** Nhóm chung toàn công ty (migration 0080); tenant chưa chạy migration thì luôn false. */
  readonly companyWide: boolean;
}

export interface MembershipRecord {
  readonly userId: string;
  readonly role: ChatMemberRole;
  readonly joinedAt: string;
  readonly leftAt: string | null;
  readonly lastReadAt: string | null;
  readonly lastDeliveredAt: string | null;
  readonly muted: boolean;
  /** Mốc "Xoá lịch sử trò chuyện" của người này: chỉ thấy tin tạo sau mốc. Null là chưa xoá lần nào. */
  readonly clearedAt: string | null;
}

interface ConversationRow {
  id: string;
  kind: ChatConversationKind;
  title: string | null;
  created_at: Date;
  last_message_at: Date | null;
  avatar_attachment_id: string | null;
  avatar_version: number | null;
  company_wide: boolean | null;
}

/** `company_wide` đọc qua `to_jsonb` để tenant chưa chạy migration 0080 (chưa có cột) vẫn chạy được: vắng là false. */
const COMPANY_WIDE = (alias: string) => `COALESCE((to_jsonb(${alias})->>'company_wide')::boolean, false)`;
const CONVERSATION_COLUMNS = `id, kind, title, created_at, last_message_at, avatar_attachment_id, avatar_version, ${COMPANY_WIDE('conversations')} AS company_wide`;

/** Tên cuộc chung: tên quản trị đã đặt, trống thì mặc định (`CHAT_COMPANY_TITLE`). */
function companyTitle(title: string | null | undefined): string {
  const custom = typeof title === 'string' ? title.trim() : '';
  return custom || CHAT_COMPANY_TITLE;
}

function conversation(row: ConversationRow): ConversationRecord {
  return {
    id: row.id,
    kind: row.kind,
    title: row.kind === 'company' ? companyTitle(row.title) : row.title,
    createdAt: iso(row.created_at),
    lastMessageAt: isoOrNull(row.last_message_at),
    avatarAttachmentId: row.kind === 'group' || row.kind === 'company' ? (row.avatar_attachment_id ?? null) : null,
    avatarVersion: row.avatar_version ?? null,
    companyWide: row.kind === 'group' && row.company_wide === true,
  };
}

interface MemberRow {
  user_id: string;
  role: ChatMemberRole;
  joined_at: Date;
  left_at: Date | null;
  last_read_at: Date | null;
  last_delivered_at: Date | null;
  muted: boolean;
  cleared_at: Date | null;
}

const MEMBER_COLUMNS = 'user_id, role, joined_at, left_at, last_read_at, last_delivered_at, muted, cleared_at';

/*
 * Tuỳ chọn cuộc trò chuyện theo từng người (migration 0022: pinned_at, muted_until, marked_unread, hidden_at). Phần ĐỌC
 * lấy cột qua `to_jsonb(m)` để doanh nghiệp chưa chạy migration vẫn đọc được (cột vắng thì ra NULL); phần GHI chỉ
 * gọi khi `ChatService` đã kiểm cột có thật. Bí danh bảng thành viên trong các truy vấn dưới đây luôn là `m`.
 */
const M_MUTED_UNTIL = `(to_jsonb(m)->>'muted_until')::timestamptz`;
const M_PINNED_AT = `(to_jsonb(m)->>'pinned_at')::timestamptz`;
const M_HIDDEN_AT = `(to_jsonb(m)->>'hidden_at')::timestamptz`;
const M_MARKED_UNREAD = `COALESCE((to_jsonb(m)->>'marked_unread')::boolean, false)`;
/** Đang tắt thông báo thật sự: bật `muted` và chưa hết hạn (không hạn thì mãi mãi). Hết hạn là tự bật lại. */
const M_MUTED_NOW = `(COALESCE(m.muted, false) AND COALESCE(${M_MUTED_UNTIL} > now(), true))`;

function membership(row: MemberRow): MembershipRecord {
  return {
    userId: row.user_id,
    role: row.role,
    joinedAt: iso(row.joined_at),
    leftAt: isoOrNull(row.left_at),
    lastReadAt: isoOrNull(row.last_read_at),
    lastDeliveredAt: isoOrNull(row.last_delivered_at),
    muted: row.muted,
    clearedAt: isoOrNull(row.cleared_at),
  };
}

export async function findConversation(db: ChatDb, id: string, lock = false): Promise<ConversationRecord | null> {
  const result = await db.query<ConversationRow>(
    `SELECT ${CONVERSATION_COLUMNS} FROM chat_schema.conversations WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
    [id],
  );
  return result.rows[0] ? conversation(result.rows[0]) : null;
}

/**
 * Cuộc chung toàn công ty của một người, KHÔNG tạo mới (máy chủ không còn tự tạo cuộc chung): nhóm `company_wide` mà người này đang là
 * thành viên (tạo sớm nhất trước), không có thì cuộc 'company' cũ của tenant chưa chạy migration 0080 (ai cũng vào được). Null khi không có.
 */
export async function findCompanyConversation(db: ChatDb, userId: string): Promise<ConversationRecord | null> {
  const result = await db.query<ConversationRow>(
    `SELECT ${CONVERSATION_COLUMNS}
       FROM chat_schema.conversations
      WHERE (kind = 'group' AND ${COMPANY_WIDE('conversations')}
             AND EXISTS (SELECT 1 FROM chat_schema.members m
                          WHERE m.conversation_id = conversations.id AND m.user_id = $1 AND m.left_at IS NULL))
         OR kind = 'company'
      ORDER BY (kind = 'company'), created_at, id
      LIMIT 1`,
    [userId],
  );
  return result.rows[0] ? conversation(result.rows[0]) : null;
}

/** Chat 1-1 của một cặp; tạo nếu chưa có. Cả hai người là thành viên (không rời được). */
export async function ensureDirectConversation(
  db: ChatDb,
  directKey: string,
  actorId: string,
  peerId: string,
): Promise<ConversationRecord> {
  await db.query(
    `INSERT INTO chat_schema.conversations (kind, direct_key, created_by) VALUES ('direct', $1, $2)
     ON CONFLICT (direct_key) WHERE direct_key IS NOT NULL DO NOTHING`,
    [directKey, actorId],
  );
  const result = await db.query<ConversationRow>(
    `SELECT ${CONVERSATION_COLUMNS} FROM chat_schema.conversations WHERE direct_key = $1`,
    [directKey],
  );
  const record = conversation(result.rows[0]);
  await db.query(
    `INSERT INTO chat_schema.members (conversation_id, user_id, role)
     SELECT $1, unnest($2::uuid[]), 'member'
     ON CONFLICT (conversation_id, user_id) DO UPDATE SET left_at = NULL`,
    [record.id, [actorId, peerId]],
  );
  return record;
}

export async function createGroupConversation(
  db: ChatDb,
  title: string,
  ownerId: string,
  memberIds: readonly string[],
): Promise<ConversationRecord> {
  const result = await db.query<ConversationRow>(
    `INSERT INTO chat_schema.conversations (kind, title, created_by) VALUES ('group', $1, $2)
     RETURNING ${CONVERSATION_COLUMNS}`,
    [title, ownerId],
  );
  const record = conversation(result.rows[0]);
  await db.query(
    `INSERT INTO chat_schema.members (conversation_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [record.id, ownerId],
  );
  await addMembers(db, record.id, memberIds);
  return record;
}

/** Thêm (hoặc thêm lại người đã rời) vào nhóm; trả những người thật sự mới vào. */
export async function addMembers(db: ChatDb, conversationId: string, userIds: readonly string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const result = await db.query<{ user_id: string }>(
    `INSERT INTO chat_schema.members (conversation_id, user_id, role)
     SELECT $1, unnest($2::uuid[]), 'member'
     ON CONFLICT (conversation_id, user_id) DO UPDATE
       SET left_at = NULL, joined_at = now(), role = 'member'
       WHERE chat_schema.members.left_at IS NOT NULL
     RETURNING user_id`,
    [conversationId, userIds],
  );
  return result.rows.map((row) => row.user_id);
}

export async function membershipOf(db: ChatDb, conversationId: string, userId: string): Promise<MembershipRecord | null> {
  const result = await db.query<MemberRow>(
    `SELECT ${MEMBER_COLUMNS} FROM chat_schema.members WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, userId],
  );
  return result.rows[0] ? membership(result.rows[0]) : null;
}

/** Thành viên đang ở trong cuộc trò chuyện (cuộc chung toàn công ty: những ai đã từng mở). */
export async function activeMembers(db: ChatDb, conversationId: string): Promise<MembershipRecord[]> {
  const result = await db.query<MemberRow>(
    `SELECT ${MEMBER_COLUMNS} FROM chat_schema.members WHERE conversation_id = $1 AND left_at IS NULL
      ORDER BY joined_at, user_id`,
    [conversationId],
  );
  return result.rows.map(membership);
}

export async function setMemberLeft(db: ChatDb, conversationId: string, userId: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE chat_schema.members SET left_at = now(), role = 'member'
      WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
    [conversationId, userId],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function setMemberRole(db: ChatDb, conversationId: string, userId: string, role: ChatMemberRole): Promise<void> {
  await db.query(`UPDATE chat_schema.members SET role = $3 WHERE conversation_id = $1 AND user_id = $2`, [conversationId, userId, role]);
}

/** Cuộc chung toàn công ty không có sẵn dòng thành viên: tạo khi người đó lần đầu đọc, tắt thông báo... */
export async function ensureMemberRow(db: ChatDb, conversationId: string, userId: string): Promise<void> {
  await db.query(
    `INSERT INTO chat_schema.members (conversation_id, user_id, role) VALUES ($1, $2, 'member')
     ON CONFLICT (conversation_id, user_id) DO NOTHING`,
    [conversationId, userId],
  );
}

/**
 * Người nhận thông báo đẩy của một tin: thành viên đang trong cuộc (cuộc chung: mọi người đang hoạt động), trừ người
 * gửi và người đã tắt thông báo cuộc này; người được nhắc tên (`@tên` hoặc `@all`, đều nằm trong `mentioned`) vẫn nhận dù đã tắt (như Zalo).
 * `includeMuted = true` bỏ qua việc tắt thông báo (dùng để tính người được `@all`: mọi thành viên).
 */
export async function pushRecipients(
  db: ChatDb,
  conversation: { readonly id: string; readonly kind: ChatConversationKind },
  senderId: string,
  mentioned: readonly string[],
  includeMuted = false,
): Promise<string[]> {
  const result = await db.query<{ id: string }>(
    conversation.kind === 'company'
      ? `SELECT u.id FROM core_schema.users u
           LEFT JOIN chat_schema.members m ON m.conversation_id = $1 AND m.user_id = u.id
          WHERE ${ACTIVE_USER} AND u.id <> $2 AND ($4::boolean OR NOT ${M_MUTED_NOW} OR u.id = ANY($3::uuid[]))`
      : `SELECT m.user_id AS id FROM chat_schema.members m
           JOIN core_schema.users u ON u.id = m.user_id AND ${ACTIVE_USER}
          WHERE m.conversation_id = $1 AND m.left_at IS NULL AND m.user_id <> $2
            AND ($4::boolean OR NOT ${M_MUTED_NOW} OR m.user_id = ANY($3::uuid[]))`,
    [conversation.id, senderId, mentioned, includeMuted],
  );
  return result.rows.map((row) => row.id);
}

/**
 * Thành viên đang TẮT thông báo cuộc này và không được @nhắc (phần bù của {@link pushRecipients}): không được báo tin, chỉ nhận gói im lặng đổi số trên biểu
 * tượng app. Tối đa {@link BADGE_USERS_CAP} người.
 */
export async function mutedRecipients(
  db: ChatDb,
  conversation: { readonly id: string; readonly kind: ChatConversationKind },
  senderId: string,
  mentioned: readonly string[],
): Promise<string[]> {
  const result = await db.query<{ id: string }>(
    conversation.kind === 'company'
      ? `SELECT u.id FROM core_schema.users u
           JOIN chat_schema.members m ON m.conversation_id = $1 AND m.user_id = u.id
          WHERE ${ACTIVE_USER} AND u.id <> $2 AND ${M_MUTED_NOW} AND NOT (u.id = ANY($3::uuid[])) LIMIT ${BADGE_USERS_CAP}`
      : `SELECT m.user_id AS id FROM chat_schema.members m
           JOIN core_schema.users u ON u.id = m.user_id AND ${ACTIVE_USER}
          WHERE m.conversation_id = $1 AND m.left_at IS NULL AND m.user_id <> $2 AND ${M_MUTED_NOW} AND NOT (m.user_id = ANY($3::uuid[])) LIMIT ${BADGE_USERS_CAP}`,
    [conversation.id, senderId, mentioned],
  );
  return result.rows.map((row) => String(row.id).toLowerCase());
}

/**
 * Người đã được chọn nhận thông báo đẩy của một tin lúc gửi: cùng quy tắc với {@link pushRecipients} nhưng tính tại
 * thời điểm gửi `sentAt` (thành viên lúc đó, kể cả người đã rời nhóm sau; người dùng tạo sau thì không). Dùng khi thu
 * hồi tin để chỉ thay thông báo trên máy của những người có thể đã nhận tin gốc. Trạng thái tắt thông báo lấy theo hiện
 * tại (không lưu lịch sử), nên có thể lệch nếu người nhận vừa đổi.
 */
export async function pushRecipientsAt(
  db: ChatDb,
  conversation: { readonly id: string; readonly kind: ChatConversationKind },
  senderId: string,
  mentioned: readonly string[],
  sentAt: string,
): Promise<string[]> {
  const result = await db.query<{ id: string }>(
    conversation.kind === 'company'
      ? `SELECT u.id FROM core_schema.users u
           LEFT JOIN chat_schema.members m ON m.conversation_id = $1 AND m.user_id = u.id
          WHERE ${ACTIVE_USER} AND u.id <> $2 AND u.created_at <= $4::timestamptz
            AND (NOT ${M_MUTED_NOW} OR u.id = ANY($3::uuid[]) OR $3::uuid[] @> ARRAY['00000000-0000-0000-0000-000000000000']::uuid[])`
      : `SELECT m.user_id AS id FROM chat_schema.members m
           JOIN core_schema.users u ON u.id = m.user_id AND ${ACTIVE_USER}
          WHERE m.conversation_id = $1 AND m.user_id <> $2
            AND m.joined_at <= $4::timestamptz AND (m.left_at IS NULL OR m.left_at > $4::timestamptz)
            AND (NOT ${M_MUTED_NOW} OR m.user_id = ANY($3::uuid[]) OR $3::uuid[] @> ARRAY['00000000-0000-0000-0000-000000000000']::uuid[])`,
    [conversation.id, senderId, mentioned, sentAt],
  );
  return result.rows.map((row) => row.id);
}

/**
 * Tắt/bật thông báo của một người. `mutedUntil` (ISO) là hạn tự bật lại, null là vô thời hạn; bật thông báo thì xoá cả
 * hạn. `withUntil = false` (doanh nghiệp chưa có cột `muted_until`) chỉ ghi cờ `muted`.
 */
export async function setMuted(
  db: ChatDb,
  conversationId: string,
  userId: string,
  muted: boolean,
  mutedUntil: string | null = null,
  withUntil = true,
): Promise<void> {
  if (!withUntil) {
    await db.query(`UPDATE chat_schema.members SET muted = $3 WHERE conversation_id = $1 AND user_id = $2`, [conversationId, userId, muted]);
    return;
  }
  await db.query(
    `UPDATE chat_schema.members SET muted = $3, muted_until = $4::timestamptz WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, userId, muted, muted ? mutedUntil : null],
  );
}

/** Doanh nghiệp đã chạy migration 0022 chưa (có đủ cột tuỳ chọn cuộc trò chuyện). */
export async function hasPrefsColumns(db: ChatDb): Promise<boolean> {
  const result = await db.query<{ n: string }>(
    `SELECT count(*) AS n FROM information_schema.columns
      WHERE table_schema = 'chat_schema' AND table_name = 'members'
        AND column_name IN ('pinned_at', 'muted_until', 'marked_unread', 'hidden_at')`,
  );
  return Number(result.rows[0]?.n ?? 0) === 4;
}

/** Ghim (`pinned_at` = lúc bấm, ghim sau xếp trước) hoặc bỏ ghim. */
export async function setPinned(db: ChatDb, conversationId: string, userId: string, pinned: boolean): Promise<void> {
  await db.query(
    `UPDATE chat_schema.members SET pinned_at = CASE WHEN $3 THEN clock_timestamp() ELSE NULL END
      WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, userId, pinned],
  );
}

export async function setMarkedUnread(db: ChatDb, conversationId: string, userId: string, markedUnread: boolean): Promise<void> {
  await db.query(`UPDATE chat_schema.members SET marked_unread = $3 WHERE conversation_id = $1 AND user_id = $2`, [conversationId, userId, markedUnread]);
}

/**
 * Ẩn cuộc khỏi danh sách của người này (`hidden_at` = lúc bấm, bằng `clock_timestamp()` như giờ của tin) hoặc hiện lại.
 * Ẩn thì bỏ luôn dấu "chưa đọc" đánh tay.
 */
export async function setHidden(db: ChatDb, conversationId: string, userId: string, hidden: boolean): Promise<void> {
  await db.query(
    `UPDATE chat_schema.members
        SET hidden_at = CASE WHEN $3 THEN clock_timestamp() ELSE NULL END,
            marked_unread = CASE WHEN $3 THEN false ELSE marked_unread END
      WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, userId, hidden],
  );
}

/**
 * "Xoá hội thoại" phía mình: cùng một mốc vừa là mốc xoá lịch sử (`cleared_at`) vừa là mốc ẩn (`hidden_at`), bỏ ghim và
 * dấu chưa đọc. Không rời nhóm, người khác không bị ảnh hưởng.
 */
export async function deleteForMe(db: ChatDb, conversationId: string, userId: string): Promise<void> {
  await db.query(
    `UPDATE chat_schema.members m
        SET cleared_at = t.ts, hidden_at = t.ts, pinned_at = NULL, marked_unread = false
       FROM (SELECT clock_timestamp() AS ts) t
      WHERE m.conversation_id = $1 AND m.user_id = $2`,
    [conversationId, userId],
  );
}

/** Người này mở/đọc/gửi tin vào cuộc: bỏ dấu "chưa đọc" đánh tay và hiện lại nếu đang ẩn. */
export async function resetOpenState(db: ChatDb, conversationId: string, userId: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE chat_schema.members SET marked_unread = false, hidden_at = NULL
      WHERE conversation_id = $1 AND user_id = $2 AND (marked_unread OR hidden_at IS NOT NULL)`,
    [conversationId, userId],
  );
  return (result.rowCount ?? 0) > 0;
}

/** `null` chỉ dùng cho cuộc chung (quay về tên mặc định); nhóm luôn có tên (ràng buộc cột). */
export async function setTitle(db: ChatDb, conversationId: string, title: string | null): Promise<void> {
  await db.query(`UPDATE chat_schema.conversations SET title = $2, updated_at = now() WHERE id = $1`, [conversationId, title]);
}

/**
 * "Xoá lịch sử trò chuyện" phía một người: chỉ đặt mốc, không xoá tin. Dùng `clock_timestamp()` (không phải `now()`
 * của đầu giao dịch) vì tin cũng ghi giờ bằng `clock_timestamp()`: tin nào đã ghi xong trước lúc bấm đều bị ẩn.
 */
export async function clearHistory(db: ChatDb, conversationId: string, userId: string): Promise<string | null> {
  const result = await db.query<{ cleared_at: Date }>(
    `UPDATE chat_schema.members SET cleared_at = clock_timestamp()
      WHERE conversation_id = $1 AND user_id = $2
      RETURNING cleared_at`,
    [conversationId, userId],
  );
  return result.rows[0] ? iso(result.rows[0].cleared_at) : null;
}

/**
 * Đặt (`attachmentId`) hoặc gỡ (`null`) ảnh đại diện nhóm. Phiên bản luôn tăng, kể cả khi gỡ, để URL `?v=` không bao
 * giờ trùng với ảnh cũ trình duyệt đã cache.
 */
export async function setGroupAvatar(db: ChatDb, conversationId: string, attachmentId: string | null): Promise<number> {
  const result = await db.query<{ avatar_version: number }>(
    `UPDATE chat_schema.conversations
        SET avatar_attachment_id = $2, avatar_version = COALESCE(avatar_version, 0) + 1, updated_at = now()
      WHERE id = $1 AND kind IN ('group', 'company')
      RETURNING avatar_version`,
    [conversationId, attachmentId],
  );
  return Number(result.rows[0]?.avatar_version ?? 0);
}

/**
 * Sau khi đổi/gỡ ảnh nhóm: ảnh cũ nếu là ảnh tải thẳng để làm ảnh nhóm (không gắn tin) và không còn nhóm nào dùng
 * thì xoá dòng ngay, trả khoá để xoá khỏi kho sau giao dịch. Ảnh cũ lấy từ tin đã gửi thì giữ nguyên (vẫn là tệp của tin).
 */
export async function dropDetachedAvatar(db: ChatDb, attachmentId: string): Promise<string[]> {
  const result = await db.query<{ storage_key: string }>(
    `DELETE FROM chat_schema.attachments
      WHERE id = $1 AND message_id IS NULL AND NOT ${IS_GROUP_AVATAR}
      RETURNING storage_key`,
    [attachmentId],
  );
  return releasableKeys(db, result.rows.map((row) => row.storage_key));
}

export interface GroupAvatarRecord {
  readonly version: number;
  readonly storageKey: string;
  readonly contentType: string;
}

/** Ảnh đại diện hiện tại của nhóm (khoá trong kho); null khi chưa có, đã gỡ hoặc tin chứa ảnh đã bị thu hồi. */
export async function groupAvatar(db: ChatDb, conversationId: string): Promise<GroupAvatarRecord | null> {
  const result = await db.query<{ avatar_version: number; storage_key: string; content_type: string }>(
    `SELECT c.avatar_version, a.storage_key, a.content_type
       FROM chat_schema.conversations c
       JOIN chat_schema.attachments a ON a.id = c.avatar_attachment_id
      WHERE c.id = $1 AND c.kind IN ('group', 'company') AND c.avatar_version IS NOT NULL
        AND a.completed_at IS NOT NULL AND a.is_image`,
    [conversationId],
  );
  const row = result.rows[0];
  return row ? { version: Number(row.avatar_version), storageKey: row.storage_key, contentType: row.content_type } : null;
}

/**
 * Dời mốc đã đọc (và đã nhận) tới thời điểm của tin `messageId`; chỉ tiến, không lùi. Trả `true` khi mốc thật sự
 * đổi, để chỉ phát tín hiệu "đã xem" khi cần.
 */
export async function markRead(db: ChatDb, conversationId: string, userId: string, messageId: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE chat_schema.members m
        SET last_read_at = msg.created_at,
            last_delivered_at = GREATEST(COALESCE(m.last_delivered_at, msg.created_at), msg.created_at)
       FROM chat_schema.messages msg
      WHERE msg.id = $3 AND msg.conversation_id = $1
        AND m.conversation_id = $1 AND m.user_id = $2
        AND (m.last_read_at IS NULL OR m.last_read_at < msg.created_at)`,
    [conversationId, userId, messageId],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Một cuộc vừa được "Đánh dấu đã đọc tất cả". */
export interface ReadAllItem {
  readonly conversationId: string;
  readonly kind: ChatConversationKind;
  /** Cuộc đang hiện trong danh sách của người này (không bị ẩn): chỉ những cuộc này tính vào số đếm cho người dùng. */
  readonly visible: boolean;
}

/**
 * "Đánh dấu đã đọc tất cả": dời mốc đã đọc (và đã nhận) của người này tới `created_at` của tin mới nhất ở MỌI cuộc (không dùng `conversations.last_message_at`: nó bị làm tròn mili giây nên có thể nhỏ hơn giờ thật của tin vài micro giây và để sót tin) còn tin chưa đọc hoặc đang bị "đánh dấu
 * chưa đọc" đánh tay, bằng hai câu lệnh theo lô (cuộc 1-1/nhóm, và cuộc chung), không lặp từng cuộc. Cuộc chung chưa có dòng thành viên thì
 * tạo dòng như `ensureMemberRow`. Mốc chỉ tiến, không lùi; `withPrefs` = doanh nghiệp đã có cột tuỳ chọn (migration 0022) thì gỡ luôn dấu
 * "chưa đọc" đánh tay. Cuộc ẩn vẫn được đánh dấu đọc (khi hiện lại vì có tin mới thì không dính tin cũ) nhưng `visible = false`.
 * Mốc chưa đọc tính như `listConversations`: sau mốc đọc (hoặc lúc vào nhóm / lúc tạo tài khoản với cuộc chung) và sau mốc xoá lịch sử.
 */
export async function markAllRead(db: ChatDb, userId: string, withPrefs: boolean): Promise<ReadAllItem[]> {
  const direct = await db.query<{ conversation_id: string; kind: ChatConversationKind; visible: boolean }>(
    `UPDATE chat_schema.members m
        SET last_read_at = GREATEST(COALESCE(m.last_read_at, nm.created_at), nm.created_at),
            last_delivered_at = GREATEST(COALESCE(m.last_delivered_at, nm.created_at), nm.created_at)
            ${withPrefs ? ', marked_unread = false' : ''}
       FROM chat_schema.conversations c
       CROSS JOIN LATERAL (
              SELECT x.created_at FROM chat_schema.messages x
               WHERE x.conversation_id = c.id ORDER BY x.created_at DESC, x.id DESC LIMIT 1) nm
      WHERE m.conversation_id = c.id AND m.user_id = $1 AND m.left_at IS NULL
        AND c.kind <> 'company' AND c.last_message_at IS NOT NULL
        AND (${withPrefs ? 'm.marked_unread OR ' : ''}EXISTS (
               SELECT 1 FROM chat_schema.messages x
                WHERE x.conversation_id = c.id
                  AND x.created_at > GREATEST(COALESCE(m.last_read_at, m.joined_at), m.cleared_at)
                  AND x.sender_id <> $1 AND ${unreadKind('x', '$1')} AND NOT x.is_deleted))
      RETURNING c.id AS conversation_id, c.kind,
                ${withPrefs ? '(m.hidden_at IS NULL OR c.last_message_at > m.hidden_at)' : 'true'} AS visible`,
    [userId],
  );
  const company = await db.query<{ conversation_id: string; kind: ChatConversationKind; visible: boolean }>(
    `INSERT INTO chat_schema.members (conversation_id, user_id, role, last_read_at, last_delivered_at)
     SELECT c.id, $1, 'member', nm.created_at, nm.created_at
       FROM chat_schema.conversations c
       CROSS JOIN LATERAL (
              SELECT x.created_at FROM chat_schema.messages x
               WHERE x.conversation_id = c.id ORDER BY x.created_at DESC, x.id DESC LIMIT 1) nm
       LEFT JOIN chat_schema.members m ON m.conversation_id = c.id AND m.user_id = $1
      WHERE c.kind = 'company' AND c.last_message_at IS NOT NULL
        AND (${withPrefs ? 'COALESCE(m.marked_unread, false) OR ' : ''}EXISTS (
               SELECT 1 FROM chat_schema.messages x
                WHERE x.conversation_id = c.id
                  AND x.created_at > GREATEST(
                        COALESCE(m.last_read_at, (SELECT u.created_at FROM core_schema.users u WHERE u.id = $1), c.created_at),
                        m.cleared_at)
                  AND x.sender_id <> $1 AND ${unreadKind('x', '$1')} AND NOT x.is_deleted))
     ON CONFLICT (conversation_id, user_id) DO UPDATE
        SET last_read_at = GREATEST(COALESCE(chat_schema.members.last_read_at, EXCLUDED.last_read_at), EXCLUDED.last_read_at),
            last_delivered_at = GREATEST(COALESCE(chat_schema.members.last_delivered_at, EXCLUDED.last_delivered_at), EXCLUDED.last_delivered_at)
            ${withPrefs ? ', marked_unread = false' : ''}
     RETURNING conversation_id, 'company'::varchar AS kind,
               ${withPrefs ? '(hidden_at IS NULL OR hidden_at < (SELECT last_message_at FROM chat_schema.conversations WHERE id = conversation_id))' : 'true'} AS visible`,
    [userId],
  );
  return [...direct.rows, ...company.rows].map((row) => ({
    conversationId: row.conversation_id,
    kind: row.kind,
    visible: row.visible !== false,
  }));
}

/** Id tin mới nhất của từng cuộc trong một truy vấn (để báo "đã xem" cho người gửi sau khi đánh dấu đọc hàng loạt). */
export async function latestMessageIds(db: ChatDb, conversationIds: readonly string[]): Promise<Map<string, string>> {
  if (conversationIds.length === 0) return new Map();
  const result = await db.query<{ conversation_id: string; id: string }>(
    `SELECT DISTINCT ON (conversation_id) conversation_id, id
       FROM chat_schema.messages
      WHERE conversation_id = ANY($1::uuid[])
      ORDER BY conversation_id, created_at DESC, id DESC`,
    [conversationIds],
  );
  return new Map(result.rows.map((row) => [row.conversation_id, row.id]));
}

/** Cửa sổ tối đa tìm người gửi tin chưa được báo "đã nhận" (cuộc lâu không mở không cần quét cả lịch sử). */
const DELIVERY_SENDER_WINDOW = `interval '14 days'`;

/**
 * "Đã nhận": dời mốc đã nhận của người này tới tin mới nhất của mỗi cuộc (hoặc chỉ cuộc `conversationId`), bỏ qua cuộc chung, rồi
 * trả cho mỗi cuộc vừa dời NHỮNG NGƯỜI ĐÃ GỬI tin trong khoảng người này vừa nhận (từ mốc nhận cũ trở đi; không chặn trên vì giờ tin được ghi bằng `clock_timestamp()` có thể muộn hơn `last_message_at` vài phần nghìn giây). Chỉ người gửi mới cần biết "đã nhận" (dấu ✓✓ nằm trên tin của họ), nên tín hiệu chỉ gửi cho họ thay vì cả nhóm:
 * nhóm 50 người, mỗi tin tới sinh 49 người nhận × 49 tín hiệu, tức hàng nghìn lần phát chỉ để báo cho 1-2 người.
 */
export async function markDeliveredWithSenders(
  db: ChatDb,
  userId: string,
  conversationId: string | null = null,
): Promise<{ readonly conversationId: string; readonly senderIds: readonly string[] }[]> {
  const result = await db.query<{ conversation_id: string; senders: string[] | null }>(
    `WITH target AS (
       SELECT m.conversation_id, m.last_delivered_at AS since, c.last_message_at AS upto
         FROM chat_schema.members m
         JOIN chat_schema.conversations c ON c.id = m.conversation_id
        WHERE m.user_id = $1 AND m.left_at IS NULL
          AND ($2::uuid IS NULL OR m.conversation_id = $2::uuid)
          AND c.kind <> 'company' AND c.last_message_at IS NOT NULL
          AND (m.last_delivered_at IS NULL OR m.last_delivered_at < c.last_message_at)
        FOR UPDATE OF m
     ), moved AS (
       UPDATE chat_schema.members m SET last_delivered_at = t.upto
         FROM target t
        WHERE m.conversation_id = t.conversation_id AND m.user_id = $1
       RETURNING m.conversation_id
     )
     SELECT t.conversation_id,
            (SELECT array_agg(DISTINCT msg.sender_id)
               FROM chat_schema.messages msg
              WHERE msg.conversation_id = t.conversation_id
                -- Hai điều kiện: dòng đầu dùng được chỉ mục (conversation_id, created_at); dòng sau so ở độ chính xác mili giây vì
                -- last_message_at được ghi từ Date của Node (mili giây) còn created_at có micro giây: không so thế thì tin cuối của
                -- lần nhận trước bị tính lại ở lần sau.
                AND msg.created_at >= GREATEST(COALESCE(t.since, '-infinity'::timestamptz), now() - ${DELIVERY_SENDER_WINDOW})
                AND date_trunc('milliseconds', msg.created_at) > COALESCE(t.since, '-infinity'::timestamptz)
                AND msg.sender_id <> $1) AS senders
       FROM target t
       JOIN moved mv ON mv.conversation_id = t.conversation_id`,
    [userId, conversationId],
  );
  return result.rows.map((row) => ({ conversationId: row.conversation_id, senderIds: row.senders ?? [] }));
}

/** Thành viên đang trong cuộc của NHIỀU cuộc trong một truy vấn (tránh N+1 khi báo "đã nhận" cho nhiều cuộc cùng lúc). */
export async function activeMemberIdsOf(db: ChatDb, conversationIds: readonly string[]): Promise<Map<string, string[]>> {
  if (conversationIds.length === 0) return new Map();
  const result = await db.query<{ conversation_id: string; ids: string[] }>(
    `SELECT conversation_id, array_agg(user_id ORDER BY joined_at, user_id) AS ids
       FROM chat_schema.members
      WHERE conversation_id = ANY($1::uuid[]) AND left_at IS NULL
      GROUP BY conversation_id`,
    [conversationIds],
  );
  return new Map(result.rows.map((row) => [row.conversation_id, row.ids]));
}

interface ListRow extends ConversationRow {
  role: ChatMemberRole | null;
  muted: boolean | null;
  group_settings: Partial<ChatGroupSettings> | null;
  muted_until: Date | null;
  pinned_at: Date | null;
  marked_unread: boolean | null;
  member_ids: string[] | null;
  member_count: string;
  unread_count: string;
  unread_mentions: string;
  m_id: string | null;
  m_sender_id: string | null;
  m_kind: 'text' | 'system' | 'call' | null;
  m_call_meta: ChatCallMeta | null;
  m_body: string | null;
  m_is_deleted: boolean | null;
  m_system_event: ChatSystemEvent | null;
  m_created_at: Date | null;
  m_attachments: string | null;
  m_has_image: boolean | null;
  m_mentions_me: boolean | null;
}

/**
 * Mọi cuộc trò chuyện của một người: cuộc chung toàn công ty cộng các cuộc 1-1 và nhóm đang tham gia, kèm tin mới
 * nhất, số tin chưa đọc (đếm tới `UNREAD_COUNT_CAP`) và số tin chưa đọc có nhắc tên mình.
 * Mốc tính chưa đọc khi chưa từng đọc: lúc vào nhóm, hoặc lúc tài khoản được tạo (cuộc chung).
 * Người đã "Xoá lịch sử trò chuyện" (`cleared_at`): tin cuối, chưa đọc và nhắc tên chỉ tính tin sau mốc; cuộc vẫn
 * nằm trong danh sách (trống thì `lastMessage` null), xếp theo mốc xoá cho tới khi có tin mới.
 * Tuỳ chọn của người xem: cuộc ghim xếp trước (ghim sau trước); `muted` là đang tắt thông báo thật sự (hết hạn thì
 * false); cuộc đã ẩn (`hidden_at`) chỉ hiện khi có tin mới hơn mốc ẩn. Tải riêng một cuộc (`conversationId`) thì không
 * lọc theo ẩn, để trả lại kết quả của chính thao tác ẩn/xoá.
 * `hides` (tenant đã có bảng `message_hides`, migration 0095): tin người xem đã "Xoá chỉ ở phía tôi" không làm tin cuối (lùi về tin gần nhất
 * chưa ẩn, tính ngay trong truy vấn theo từng người xem) và không tính vào chưa đọc / nhắc tên. `last_message_at` (thứ tự danh sách) vẫn là
 * của cả cuộc.
 */
export async function listConversations(
  db: ChatDb,
  userId: string,
  conversationId?: string,
  options: { readonly hides?: boolean; readonly includeHidden?: boolean } = {},
): Promise<ChatConversationView[]> {
  const notHidden = options.hides ? `AND ${notHiddenFor('x', '$1')}` : '';
  // "Nhóm của tôi" cần cả cuộc đã "Ẩn trò chuyện"; danh sách chat thì chỉ hiện cuộc ẩn khi có tin mới hơn mốc ẩn.
  const hiddenFilter = options.includeHidden ? '' : `AND ($2::uuid IS NOT NULL OR mine.hidden_at IS NULL OR last.created_at > mine.hidden_at)`;
  const result = await db.query<ListRow>(
    `WITH me AS (SELECT created_at FROM core_schema.users WHERE id = $1),
     mine AS (
       SELECT c.id, c.kind, c.title, c.created_at, c.last_message_at, c.avatar_attachment_id, c.avatar_version,
              ${COMPANY_WIDE('c')} AS company_wide,
              to_jsonb(c)->'group_settings' AS group_settings,
              m.role, ${M_MUTED_NOW} AS muted, CASE WHEN ${M_MUTED_NOW} THEN ${M_MUTED_UNTIL} END AS muted_until,
              ${M_PINNED_AT} AS pinned_at, ${M_MARKED_UNREAD} AS marked_unread, ${M_HIDDEN_AT} AS hidden_at, m.cleared_at,
              GREATEST(COALESCE(m.last_read_at, m.joined_at), m.cleared_at) AS read_mark
         FROM chat_schema.conversations c
         JOIN chat_schema.members m ON m.conversation_id = c.id AND m.user_id = $1 AND m.left_at IS NULL
        WHERE c.kind <> 'company'
       UNION ALL
       SELECT c.id, c.kind, c.title, c.created_at, c.last_message_at, c.avatar_attachment_id, c.avatar_version,
              false,
              NULL::jsonb,
              NULL::varchar, ${M_MUTED_NOW}, CASE WHEN ${M_MUTED_NOW} THEN ${M_MUTED_UNTIL} END,
              ${M_PINNED_AT}, ${M_MARKED_UNREAD}, ${M_HIDDEN_AT}, m.cleared_at,
              GREATEST(COALESCE(m.last_read_at, (SELECT created_at FROM me), c.created_at), m.cleared_at)
         FROM chat_schema.conversations c
         LEFT JOIN chat_schema.members m ON m.conversation_id = c.id AND m.user_id = $1
        WHERE c.kind = 'company'
     )
     SELECT mine.id, mine.kind, mine.title, mine.created_at,
            CASE WHEN mine.cleared_at IS NOT NULL AND mine.last_message_at <= mine.cleared_at THEN NULL
                 ELSE mine.last_message_at END AS last_message_at,
            mine.avatar_attachment_id, mine.avatar_version, mine.company_wide, mine.group_settings, mine.role, mine.muted, mine.muted_until, mine.pinned_at, mine.marked_unread,
            members.ids AS member_ids,
            CASE WHEN mine.kind = 'company'
                 THEN (SELECT count(*) FROM core_schema.users u WHERE ${ACTIVE_USER})
                 ELSE COALESCE(array_length(members.ids, 1), 0) END AS member_count,
            (SELECT count(*) FROM (
               SELECT 1 FROM chat_schema.messages x
                WHERE x.conversation_id = mine.id AND x.created_at > mine.read_mark AND x.sender_id <> $1
                  AND ${unreadKind('x', '$1')} AND NOT x.is_deleted ${notHidden}
                LIMIT ${UNREAD_COUNT_CAP}) unread) AS unread_count,
            (SELECT count(*) FROM (
               SELECT 1 FROM chat_schema.messages x
                WHERE x.conversation_id = mine.id AND x.created_at > mine.read_mark AND x.sender_id <> $1
                  AND x.kind = 'text' AND NOT x.is_deleted
                  AND (x.mentions @> ARRAY[$1]::uuid[]
                       OR x.mentions @> ARRAY['00000000-0000-0000-0000-000000000000']::uuid[]) ${notHidden}
                LIMIT ${UNREAD_COUNT_CAP}) mentioned) AS unread_mentions,
            last.id AS m_id, last.sender_id AS m_sender_id, last.kind AS m_kind, last.body AS m_body,
            last.is_deleted AS m_is_deleted, last.system_event AS m_system_event, last.call_meta AS m_call_meta, last.created_at AS m_created_at,
            (SELECT count(*) FROM chat_schema.attachments a WHERE a.message_id = last.id) AS m_attachments,
            (SELECT bool_or(a.is_image) FROM chat_schema.attachments a WHERE a.message_id = last.id) AS m_has_image,
            (last.mentions @> ARRAY[$1]::uuid[] OR last.mentions @> ARRAY['00000000-0000-0000-0000-000000000000']::uuid[]) AS m_mentions_me
       FROM mine
       LEFT JOIN LATERAL (
         SELECT array_agg(mm.user_id ORDER BY mm.joined_at) AS ids
           FROM chat_schema.members mm
          WHERE mm.conversation_id = mine.id AND mm.left_at IS NULL AND mine.kind <> 'company'
       ) members ON true
       LEFT JOIN LATERAL (
         SELECT x.id, x.sender_id, x.kind, x.body, x.is_deleted, x.system_event, x.call_meta, x.created_at, x.mentions
           FROM chat_schema.messages x
          WHERE x.conversation_id = mine.id AND (mine.cleared_at IS NULL OR x.created_at > mine.cleared_at)
            AND ${visibleTo('x', '$1')} ${notHidden}
          ORDER BY x.created_at DESC, x.id DESC
          LIMIT 1
       ) last ON true
      WHERE ($2::uuid IS NULL OR mine.id = $2::uuid)
        ${hiddenFilter}
      ORDER BY (mine.pinned_at IS NOT NULL) DESC, (mine.kind = 'company' OR mine.company_wide) DESC, mine.pinned_at DESC NULLS LAST,
               GREATEST(COALESCE(mine.last_message_at, mine.created_at), mine.cleared_at) DESC, mine.id`,
    [userId, conversationId ?? null],
  );
  const cipher = await messageCipher(db);
  return result.rows.map((row) =>
    conversationView({ ...row, m_body: cipher.openNullable(BODY, row.m_body), m_system_event: openSystemEvent(cipher, row.m_system_event) }, userId),
  );
}

function conversationView(row: ListRow, userId: string): ChatConversationView {
  const memberIds = row.kind === 'company' ? [] : (row.member_ids ?? []);
  const lastMessage: ChatMessagePreview | null = row.m_id
    ? {
        id: row.m_id,
        senderId: row.m_sender_id as string,
        kind: row.m_kind ?? 'text',
        excerpt: row.m_is_deleted ? '' : row.m_kind === 'call' && row.m_call_meta ? callPreviewExcerpt(row.m_call_meta, userId) : excerptOf(row.m_body ?? ''),
        attachmentCount: row.m_is_deleted ? 0 : Number(row.m_attachments ?? 0),
        hasImage: !row.m_is_deleted && Boolean(row.m_has_image),
        isDeleted: Boolean(row.m_is_deleted),
        systemEvent: publicSystemEvent(row.m_system_event),
        ...(row.m_call_meta ? { call: row.m_call_meta } : {}),
        createdAt: iso(row.m_created_at),
        mentionsMe: !row.m_is_deleted && Boolean(row.m_mentions_me),
      }
    : null;
  return {
    id: row.id,
    kind: row.kind,
    title: row.kind === 'company' ? companyTitle(row.title) : row.kind === 'group' ? row.title : null,
    peerUserId: row.kind === 'direct' ? (memberIds.find((id) => id.toLowerCase() !== userId.toLowerCase()) ?? null) : null,
    memberIds,
    memberCount: Number(row.member_count ?? 0),
    myRole: row.kind === 'company' ? null : (row.role ?? 'member'),
    muted: Boolean(row.muted),
    mutedUntil: row.muted && row.muted_until ? iso(row.muted_until) : null,
    pinnedAt: isoOrNull(row.pinned_at),
    markedUnread: Boolean(row.marked_unread),
    unreadCount: Number(row.unread_count ?? 0),
    unreadMentionCount: Number(row.unread_mentions ?? 0),
    lastMessage,
    lastMessageAt: isoOrNull(row.last_message_at),
    createdAt: iso(row.created_at),
    avatarVersion: (row.kind === 'group' || row.kind === 'company') && row.avatar_attachment_id ? (row.avatar_version ?? null) : null,
    companyWide: row.kind === 'group' && row.company_wide === true,
    ...(row.kind === 'group' ? { groupSettings: mergeGroupSettings(row.group_settings) } : {}),
  };
}

/** Thiết lập quản lý nhóm đã lưu (có thể thiếu khoá hoặc chưa có cột) cộng mặc định. */
export function mergeGroupSettings(stored: unknown): ChatGroupSettings {
  const raw = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  const pick = (key: keyof ChatGroupSettings) => (typeof raw[key] === 'boolean' ? (raw[key] as boolean) : DEFAULT_CHAT_GROUP_SETTINGS[key]);
  return { membersEditInfo: pick('membersEditInfo'), membersPin: pick('membersPin'), membersPost: pick('membersPost'), joinApproval: pick('joinApproval') };
}

/* --------------------------------- Tin nhắn --------------------------------- */

interface MessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  kind: 'text' | 'system' | 'call';
  body: string;
  mentions: string[];
  reply_to_id: string | null;
  client_id: string | null;
  system_event: ChatSystemEvent | null;
  call_meta: ChatCallMeta | null;
  /** Toạ độ + nhãn có thể đã mã hoá (khoá `sealed`); đọc qua `locationOf`. */
  location_meta: Record<string, unknown> | null;
  sticker_id: string | null;
  is_edited: boolean;
  is_deleted: boolean;
  created_at: Date;
  updated_at: Date;
  /** Ảnh/tệp của tin gốc được trả lời (migration 0069); null khi trả lời cả tin hoặc tenant chưa có cột. */
  reply_attachment_id: string | null;
  r_id: string | null;
  r_sender_id: string | null;
  r_body: string | null;
  r_is_deleted: boolean | null;
}

/**
 * `reply_attachment_id` đọc qua `to_jsonb` để tenant CHƯA chạy migration 0069 vẫn tải được tin (ra null: trích dẫn lấy ảnh đầu), như
 * `group_settings`. Tệp của tin gốc (ảnh thu nhỏ trong trích dẫn) lấy chung lượt với tệp của các tin ở `hydrate`.
 */
const MESSAGE_SELECT = `
  SELECT m.id, m.conversation_id, m.sender_id, m.kind, m.body, m.mentions, m.reply_to_id, m.client_id,
         m.system_event, m.call_meta, m.location_meta, m.sticker_id, m.is_edited, m.is_deleted, m.created_at, m.updated_at,
         to_jsonb(m)->>'reply_to_attachment_id' AS reply_attachment_id,
         r.id AS r_id, r.sender_id AS r_sender_id, r.body AS r_body, r.is_deleted AS r_is_deleted
    FROM chat_schema.messages m
    LEFT JOIN chat_schema.messages r ON r.id = m.reply_to_id`;

export interface MessageRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly senderId: string;
  readonly kind: 'text' | 'system' | 'call';
  readonly body: string;
  readonly mentions: readonly string[];
  readonly isDeleted: boolean;
  readonly createdAt: string;
}

/** Tin này là tin nhãn dán (không sửa được). */
export async function isStickerMessage(db: ChatDb, id: string): Promise<boolean> {
  const result = await db.query<{ sticker_id: string | null }>(`SELECT sticker_id FROM chat_schema.messages WHERE id = $1`, [id]);
  return Boolean(result.rows[0]?.sticker_id);
}

export async function findMessage(db: ChatDb, id: string, lock = false): Promise<MessageRecord | null> {
  const result = await db.query<MessageRow>(
    `SELECT id, conversation_id, sender_id, kind, body, mentions, is_deleted, created_at
       FROM chat_schema.messages WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
    [id],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    kind: row.kind,
    body: (await messageCipher(db)).open(BODY, row.body),
    mentions: row.mentions ?? [],
    isDeleted: row.is_deleted,
    createdAt: iso(row.created_at),
  };
}

/**
 * Một trang tin, mới nhất trước, `before` là id tin làm mốc (lấy các tin cũ hơn nó). Trả cả cờ còn trang cũ hơn.
 * `clearedAt`: mốc "Xoá lịch sử trò chuyện" của người xem, chỉ lấy tin tạo sau mốc.
 * `actions` (tenant đã có bảng của migration 0095, cần `viewerId`): bỏ tin người xem đã "Xoá chỉ ở phía tôi" và đánh dấu tin họ đã lưu.
 */
export async function listMessages(
  db: ChatDb,
  conversationId: string,
  before: string | null,
  limit: number,
  clearedAt: string | null = null,
  viewerId: string | null = null,
  actions = false,
): Promise<{ messages: ChatMessageView[]; hasMore: boolean }> {
  const viewer = viewerId && actions ? { userId: viewerId, actions } : null;
  const result = await db.query<MessageRow>(
    `${MESSAGE_SELECT}
      WHERE m.conversation_id = $1
        AND ($4::timestamptz IS NULL OR m.created_at > $4::timestamptz)
        AND ($2::uuid IS NULL OR (m.created_at, m.id) < (
              SELECT b.created_at, b.id FROM chat_schema.messages b WHERE b.id = $2::uuid AND b.conversation_id = $1))
        AND ($5::uuid IS NULL OR ${visibleTo('m', '$5')})
        ${viewer ? `AND ${notHiddenFor('m', '$5')}` : ''}
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT $3`,
    [conversationId, before, limit + 1, clearedAt, viewerId],
  );
  const rows = result.rows.slice(0, limit).reverse();
  return { messages: await hydrate(db, rows, viewer), hasMore: result.rows.length > limit };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Tìm tin chữ trong một cuộc theo nội dung (không phân biệt hoa thường; `%`, `_`, `\` người dùng gõ là chữ thường), mới → cũ,
 * bỏ tin đã thu hồi và tin hệ thống. `before` là id tin làm mốc trang kế (các tin cũ hơn); `clearedAt` là mốc "Xoá lịch sử".
 * `viewer.actions`: bỏ tin người xem đã "Xoá chỉ ở phía tôi", đánh dấu tin đã lưu.
 */
export async function searchMessages(
  db: ChatDb,
  conversationId: string,
  query: string,
  before: string | null,
  limit: number,
  clearedAt: string | null = null,
  viewer: MessageViewer | null = null,
): Promise<{ messages: ChatMessageView[]; hasMore: boolean }> {
  // Không phân biệt dấu (như Zalo: "thong bao" ra "Thông báo"). Tin đã mã hoá: ứng viên theo chỉ mục tìm kiếm mù (biến thể bỏ dấu) rồi giải mã,
  // lọc lại bằng bản bỏ dấu; tin bản rõ cũ lọc bằng bản bỏ dấu trong SQL.
  const cipher = await messageCipher(db);
  const condition = blindSearchCondition({
    cipher,
    field: BODY,
    query,
    accentSensitive: false,
    tokensColumn: 'm.search_tokens',
    bodyColumn: 'm.body',
    plainPredicate: `${foldSql('m.body')} LIKE $2`,
    nextParam: 7,
  });
  // Tham số người xem đặt sau các tham số của điều kiện tìm mù (số lượng thay đổi theo từ khoá).
  const hidesFor = viewer?.actions ? viewer.userId : null;
  const hideParam = `$${7 + condition.params.length}`;
  const found = await collectSearchMatches<MessageRow>(
    async (after, size) =>
      (
        await db.query<MessageRow>(
          `${MESSAGE_SELECT}
            WHERE m.conversation_id = $1
              AND m.kind = 'text' AND NOT m.is_deleted
              AND ${condition.sql}
              AND ($5::timestamptz IS NULL OR m.created_at > $5::timestamptz)
              AND ($4::uuid IS NULL OR (m.created_at, m.id) < (
                    SELECT b.created_at, b.id FROM chat_schema.messages b WHERE b.id = $4::uuid AND b.conversation_id = $1))
              AND ($6::uuid IS NULL OR (m.created_at, m.id) < (
                    SELECT b.created_at, b.id FROM chat_schema.messages b WHERE b.id = $6::uuid AND b.conversation_id = $1))
              ${hidesFor ? `AND ${notHiddenFor('m', hideParam)}` : ''}
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT $3`,
          [conversationId, `%${escapeLike(foldSearchText(query))}%`, size, before, clearedAt, after?.id ?? null, ...condition.params, ...(hidesFor ? [hidesFor] : [])],
        )
      ).rows,
    (row) => containsFolded(cipher.open(BODY, row.body), query),
    limit,
  );
  return { messages: await hydrate(db, found.rows, viewer), hasMore: found.hasMore };
}

/** Bỏ dấu tiếng Việt trong SQL (tìm "thong bao" ra "thông báo") mà không cần tiện ích `unaccent`: `translate` từng ký tự có dấu sang không dấu. */
const VN_LETTERS: ReadonlyArray<readonly [string, string]> = [
  ['àáạảãâầấậẩẫăằắặẳẵ', 'a'], ['èéẹẻẽêềếệểễ', 'e'], ['ìíịỉĩ', 'i'], ['òóọỏõôồốộổỗơờớợởỡ', 'o'], ['ùúụủũưừứựửữ', 'u'], ['ỳýỵỷỹ', 'y'], ['đ', 'd'],
];
/** Chữ có dấu (thường và HOA: `lower()` của DB dùng LC_CTYPE "C" không hạ chữ HOA có dấu) và chữ không dấu tương ứng, cùng độ dài. */
const VN_ACCENTED = VN_LETTERS.map(([chars]) => chars + chars.toUpperCase()).join('');
const VN_PLAIN = VN_LETTERS.map(([chars, plain]) => plain.repeat(chars.length * 2)).join('');
const foldSql = (expr: string) => `translate(lower(${expr}), '${VN_ACCENTED}', '${VN_PLAIN}')`;

/**
 * Các cuộc người dùng `$1` đang tham gia kèm mốc "Xoá lịch sử" của họ: nhóm/1-1 còn là thành viên, cuộc chung toàn công ty thì ai cũng ở trong
 * (như `listConversations`).
 */
const MY_CONVERSATIONS = `mine AS (
       SELECT c.id, m.cleared_at FROM chat_schema.conversations c
         JOIN chat_schema.members m ON m.conversation_id = c.id AND m.user_id = $1 AND m.left_at IS NULL
        WHERE c.kind <> 'company'
       UNION ALL
       SELECT c.id, m.cleared_at FROM chat_schema.conversations c
         LEFT JOIN chat_schema.members m ON m.conversation_id = c.id AND m.user_id = $1
        WHERE c.kind = 'company'
     )`;

/**
 * Tìm tin chữ trên MỌI cuộc người xem đang tham gia (ô tìm của danh sách chat, như Zalo), mới → cũ, không phân biệt hoa thường và dấu. Bỏ tin đã thu
 * hồi, tin hệ thống, tin trước mốc "Xoá lịch sử" của cuộc đó, tin chỉ dành cho người khác (`audience`) và tin người xem đã "Xoá chỉ ở phía tôi".
 * `before` là id tin cuối trang trước.
 */
export async function searchAllMessages(
  db: ChatDb,
  viewer: MessageViewer,
  query: string,
  before: string | null,
  limit: number,
): Promise<{ hits: { conversationId: string; message: ChatMessageView }[]; hasMore: boolean }> {
  const cipher = await messageCipher(db);
  const condition = blindSearchCondition({
    cipher,
    field: BODY,
    query,
    accentSensitive: false,
    tokensColumn: 'm.search_tokens',
    bodyColumn: 'm.body',
    plainPredicate: `${foldSql('m.body')} LIKE $2`,
    nextParam: 6,
  });
  const found = await collectSearchMatches<MessageRow>(
    async (after, size) =>
      (
        await db.query<MessageRow>(
          `WITH ${MY_CONVERSATIONS}
           ${MESSAGE_SELECT}
            JOIN mine ON mine.id = m.conversation_id
            WHERE m.kind = 'text' AND NOT m.is_deleted
              AND (mine.cleared_at IS NULL OR m.created_at > mine.cleared_at)
              AND ${visibleTo('m', '$1')}
              AND ${condition.sql}
              AND ($4::uuid IS NULL OR (m.created_at, m.id) < (SELECT b.created_at, b.id FROM chat_schema.messages b WHERE b.id = $4::uuid))
              AND ($5::uuid IS NULL OR (m.created_at, m.id) < (SELECT b.created_at, b.id FROM chat_schema.messages b WHERE b.id = $5::uuid))
              ${viewer.actions ? `AND ${notHiddenFor('m', '$1')}` : ''}
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT $3`,
          [viewer.userId, `%${escapeLike(foldSearchText(query))}%`, size, before, after?.id ?? null, ...condition.params],
        )
      ).rows,
    (row) => containsFolded(cipher.open(BODY, row.body), query),
    limit,
  );
  const messages = await hydrate(db, found.rows, viewer);
  return { hits: messages.map((message) => ({ conversationId: message.conversationId, message })), hasMore: found.hasMore };
}

/**
 * Tìm tệp đã gửi theo tên (không phân biệt hoa thường và dấu) trên mọi cuộc người xem đang tham gia, mới → cũ. Tên tệp có thể đã mã hoá và không
 * có chỉ mục tìm kiếm mù, nên đọc `scan` tệp gần nhất rồi giải mã, lọc lại.
 */
export async function searchAllFiles(
  db: ChatDb,
  viewer: MessageViewer,
  query: string,
  limit: number,
  scan: number,
): Promise<{ hits: ChatGlobalFileHit[]; hasMore: boolean }> {
  const cipher = await messageCipher(db);
  const rows = (
    await db.query<{ id: string; message_id: string; conversation_id: string; file_name: string; content_type: string; size_bytes: string; is_image: boolean; sender_id: string; created_at: Date | string }>(
      `WITH ${MY_CONVERSATIONS}
       SELECT a.id, a.message_id, m.conversation_id, a.file_name, a.content_type, a.size_bytes, a.is_image, m.sender_id, m.created_at
         FROM chat_schema.attachments a
         JOIN chat_schema.messages m ON m.id = a.message_id
         JOIN mine ON mine.id = m.conversation_id
        WHERE NOT m.is_deleted
          AND (mine.cleared_at IS NULL OR m.created_at > mine.cleared_at)
          AND ${visibleTo('m', '$1')}
          ${viewer.actions ? `AND ${notHiddenFor('m', '$1')}` : ''}
        ORDER BY m.created_at DESC, a.id
        LIMIT $2`,
      [viewer.userId, scan],
    )
  ).rows;
  const hits: ChatGlobalFileHit[] = [];
  for (const row of rows) {
    const fileName = cipher.open(FILE_NAME, row.file_name);
    // Tên tệp hay nối từ bằng `_`, `-`, `.` ("Thong_Bao_Ford.docx"): so theo từ, như Zalo.
    if (!containsFoldedWords(fileName, query)) continue;
    hits.push({
      conversationId: row.conversation_id,
      messageId: row.message_id,
      senderId: row.sender_id,
      createdAt: new Date(row.created_at).toISOString(),
      attachment: { id: row.id, fileName, contentType: row.content_type, sizeBytes: Number(row.size_bytes), isImage: row.is_image },
    });
    if (hits.length > limit) break;
  }
  return { hits: hits.slice(0, limit), hasMore: hits.length > limit };
}

/** "Nhóm của tôi": mọi nhóm và cuộc chung toàn công ty người dùng đang tham gia, KỂ CẢ cuộc đã "Ẩn trò chuyện", sắp theo tên. */
export async function listMyGroups(
  db: ChatDb,
  userId: string,
  options: { readonly hides?: boolean } = {},
): Promise<{ groups: ChatConversationView[]; hiddenIds: string[] }> {
  const all = await listConversations(db, userId, undefined, { ...options, includeHidden: true });
  const groups = all
    .filter((conversation) => conversation.kind === 'group' || conversation.kind === 'company')
    .sort((a, b) => (a.title ?? CHAT_COMPANY_TITLE).localeCompare(b.title ?? CHAT_COMPANY_TITLE, 'vi'));
  const visible = new Set((await listConversations(db, userId, undefined, options)).map((conversation) => conversation.id));
  return { groups, hiddenIds: groups.filter((group) => !visible.has(group.id)).map((group) => group.id) };
}

/** Doanh nghiệp đã có bảng tin ghim (migration 0023)? Kiểm bằng catalog nên không làm hỏng giao dịch đang chạy. */
export async function hasPinsTable(db: ChatDb): Promise<boolean> {
  const result = await db.query<{ ready: boolean }>(`SELECT to_regclass('chat_schema.pinned_messages') IS NOT NULL AS ready`);
  return Boolean(result.rows[0]?.ready);
}

/**
 * Các tin đang ghim của một cuộc (mới ghim trước); bỏ tin đã thu hồi và tin trước mốc `clearedAt`. Chưa có bảng thì rỗng.
 * Tin ghim là của cả cuộc, nhưng tin người xem đã "Xoá chỉ ở phía tôi" (`viewer.actions`) không hiện với riêng họ.
 */
export async function listPins(
  db: ChatDb,
  conversationId: string,
  clearedAt: string | null = null,
  viewer: MessageViewer | null = null,
): Promise<ChatPinnedMessageView[]> {
  if (!(await hasPinsTable(db))) return [];
  const hidesFor = viewer?.actions ? viewer.userId : null;
  const pins = await db.query<{ message_id: string; pinned_by: string; pinned_at: Date }>(
    `SELECT p.message_id, p.pinned_by, p.pinned_at
       FROM chat_schema.pinned_messages p
       JOIN chat_schema.messages m ON m.id = p.message_id
      WHERE p.conversation_id = $1 AND NOT m.is_deleted
        AND ($2::timestamptz IS NULL OR m.created_at > $2::timestamptz)
        ${hidesFor ? `AND ${notHiddenFor('m', '$3')}` : ''}
      ORDER BY p.pinned_at DESC, p.message_id DESC`,
    hidesFor ? [conversationId, clearedAt, hidesFor] : [conversationId, clearedAt],
  );
  if (pins.rows.length === 0) return [];
  const rows = await db.query<MessageRow>(`${MESSAGE_SELECT} WHERE m.id = ANY($1::uuid[])`, [pins.rows.map((row) => row.message_id)]);
  const views = new Map((await hydrate(db, rows.rows, viewer)).map((view) => [view.id, view]));
  return pins.rows.flatMap((row) => {
    const message = views.get(row.message_id);
    return message ? [{ message, pinnedBy: row.pinned_by, pinnedAt: iso(row.pinned_at) }] : [];
  });
}

/**
 * Ghim một tin vào cuộc; `exists` nếu đã ghim sẵn, `full` nếu đã đủ `max` tin (không tính tin đã thu hồi). Nơi gọi đã khoá
 * dòng cuộc trò chuyện trong giao dịch nên hai người cùng ghim không vượt `max`.
 */
export async function pinMessage(
  db: ChatDb,
  conversationId: string,
  messageId: string,
  userId: string,
  max: number,
): Promise<'pinned' | 'exists' | 'full'> {
  const existing = await db.query(`SELECT 1 FROM chat_schema.pinned_messages WHERE message_id = $1`, [messageId]);
  if ((existing.rowCount ?? 0) > 0) return 'exists';
  const count = await db.query<{ n: string }>(
    `SELECT count(*) AS n FROM chat_schema.pinned_messages p
       JOIN chat_schema.messages m ON m.id = p.message_id
      WHERE p.conversation_id = $1 AND NOT m.is_deleted`,
    [conversationId],
  );
  if (Number(count.rows[0]?.n ?? 0) >= max) return 'full';
  await db.query(`INSERT INTO chat_schema.pinned_messages (message_id, conversation_id, pinned_by) VALUES ($1, $2, $3)`, [
    messageId,
    conversationId,
    userId,
  ]);
  return 'pinned';
}

/** Bỏ ghim; trả `true` nếu tin đang được ghim. */
export async function unpinMessage(db: ChatDb, messageId: string): Promise<boolean> {
  const result = await db.query(`DELETE FROM chat_schema.pinned_messages WHERE message_id = $1`, [messageId]);
  return (result.rowCount ?? 0) > 0;
}

/** Một tin (đã giải mã); `viewer.actions` thì kèm `saved` của người xem (kết quả trả cho chính người vừa thao tác). */
export async function loadMessageView(db: ChatDb, id: string, viewer: MessageViewer | null = null): Promise<ChatMessageView | null> {
  const result = await db.query<MessageRow>(`${MESSAGE_SELECT} WHERE m.id = $1`, [id]);
  const views = await hydrate(db, result.rows, viewer);
  return views[0] ?? null;
}

/** Trong `messageIds`, những tin `userId` đã lưu (bảng của migration 0095; nơi gọi đã kiểm bảng có). */
async function savedMessageIds(db: ChatDb, userId: string, messageIds: readonly string[]): Promise<Set<string>> {
  if (messageIds.length === 0) return new Set();
  const result = await db.query<{ message_id: string }>(
    `SELECT message_id FROM chat_schema.saved_messages WHERE user_id = $1 AND message_id = ANY($2::uuid[])`,
    [userId, messageIds],
  );
  return new Set(result.rows.map((row) => row.message_id));
}

/**
 * Dòng tin → `ChatMessageView` (giải mã nội dung, tên tệp, sự kiện hệ thống; gom tệp, cảm xúc, trích dẫn). Mọi danh sách tin trả ra ngoài đi qua
 * đây. `viewer.actions`: thêm `saved: true` cho tin người xem đã lưu (vắng = chưa lưu, như ERP Connect).
 */
async function hydrate(db: ChatDb, rows: readonly MessageRow[], viewer: MessageViewer | null = null): Promise<ChatMessageView[]> {
  if (rows.length === 0) return [];
  const cipher = await messageCipher(db);
  const ids = rows.map((row) => row.id);
  // Tin gốc của các tin trả lời (chưa thu hồi): lấy tệp cùng lượt để trích dẫn có ảnh thu nhỏ đúng ảnh được trả lời.
  const replied = rows.flatMap((row) => (row.r_id && !row.r_is_deleted ? [row.r_id] : []));
  const owners = [...new Set([...ids, ...replied])];
  const [attachments, reactions, saved] = await Promise.all([
    db.query<{ id: string; message_id: string; file_name: string; content_type: string; size_bytes: string; is_image: boolean }>(
      `SELECT id, message_id, file_name, content_type, size_bytes, is_image
         FROM chat_schema.attachments WHERE message_id = ANY($1::uuid[]) ORDER BY created_at, id`,
      [owners],
    ),
    db.query<{ message_id: string; reaction: string; user_ids: string[] }>(
      `SELECT message_id, reaction, array_agg(user_id ORDER BY created_at) AS user_ids
         FROM chat_schema.reactions WHERE message_id = ANY($1::uuid[])
        GROUP BY message_id, reaction`,
      [ids],
    ),
    viewer?.actions ? savedMessageIds(db, viewer.userId, ids) : Promise.resolve(new Set<string>()),
  ]);
  const filesOf = new Map<string, ChatAttachmentView[]>();
  for (const row of attachments.rows) {
    const list = filesOf.get(row.message_id) ?? [];
    list.push({ id: row.id, fileName: cipher.open(FILE_NAME, row.file_name), contentType: row.content_type, sizeBytes: Number(row.size_bytes), isImage: row.is_image });
    filesOf.set(row.message_id, list);
  }
  const reactionsOf = new Map<string, ChatReactionSummary[]>();
  for (const row of reactions.rows) {
    if (!isChatReaction(row.reaction)) continue;
    const list = reactionsOf.get(row.message_id) ?? [];
    list.push({ reaction: row.reaction, userIds: row.user_ids });
    reactionsOf.set(row.message_id, list);
  }
  return rows.map((row) => ({
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    kind: row.kind,
    body: row.is_deleted ? '' : cipher.open(BODY, row.body),
    mentions: row.is_deleted ? [] : (row.mentions ?? []),
    replyTo: row.r_id
      ? buildChatReplyPreview(
          {
            id: row.r_id,
            senderId: row.r_sender_id as string,
            body: cipher.open(BODY, row.r_body ?? ''),
            isDeleted: Boolean(row.r_is_deleted),
            attachments: filesOf.get(row.r_id) ?? [],
          },
          row.reply_attachment_id,
          excerptOf,
        )
      : null,
    attachments: row.is_deleted ? [] : (filesOf.get(row.id) ?? []),
    reactions: row.is_deleted ? [] : (reactionsOf.get(row.id) ?? []),
    systemEvent: publicSystemEvent(openSystemEvent(cipher, row.system_event ?? null)),
    ...(row.call_meta ? { call: row.call_meta } : {}),
    ...((stored) => (stored ? { location: locationView(stored, new Date()) } : {}))(locationOf(cipher, row)),
    ...(row.sticker_id && !row.is_deleted ? { sticker: row.sticker_id } : {}),
    ...(saved.has(row.id) ? { saved: true } : {}),
    clientId: row.client_id,
    isEdited: row.is_edited,
    isDeleted: row.is_deleted,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  }));
}

/**
 * Tin cũ đã gửi bằng mã trình duyệt `clientId` (cột `client_id`; tin mới của doanh nghiệp đã chạy migration 0029 không ghi cột này mà ghi
 * `message_client_keys`). `recentOnly` chỉ tìm trong cửa sổ khoá (2 ngày gần nhất) để dùng được chỉ mục theo cuộc + thời gian khi chỉ mục
 * duy nhất của `client_id` đã được gỡ (migration 0030).
 */
export async function findByClientId(
  db: ChatDb,
  conversationId: string,
  senderId: string,
  clientId: string,
  recentOnly = false,
): Promise<string | null> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM chat_schema.messages
      WHERE conversation_id = $1 AND sender_id = $2 AND client_id = $3
        ${recentOnly ? `AND created_at > now() - interval '${CLIENT_KEY_WINDOW_DAYS} days'` : ''}`,
    [conversationId, senderId, clientId],
  );
  return result.rows[0]?.id ?? null;
}

/** Số ngày giữ khoá chống gửi trùng (trình duyệt chỉ gửi lại trong vài phút; hai ngày là rất rộng). */
export const CLIENT_KEY_WINDOW_DAYS = 2;

/** Tính năng lưu trữ của migration 0029 mà doanh nghiệp này đã có (kiểm bằng catalog nên không làm hỏng giao dịch đang chạy). */
export interface StorageFeatures {
  /** Bảng `message_client_keys` (khoá chống gửi trùng tạm). */
  readonly clientKeys: boolean;
  /** Cột `messages.has_link` (thay chỉ mục điều kiện theo `body`). */
  readonly hasLink: boolean;
  /** Cột `messages.reply_to_attachment_id` (migration 0069): lưu được ảnh/tệp cụ thể mà tin trả lời trích. */
  readonly replyAttachment: boolean;
  /** Cột `attachments.content_sha256` (migration 0086): khử trùng tệp theo nội dung. */
  readonly contentHash: boolean;
}

export async function storageFeatures(db: ChatDb): Promise<StorageFeatures> {
  const result = await db.query<{ keys: boolean; has_link: boolean; reply_attachment: boolean; content_hash: boolean }>(
    `SELECT to_regclass('chat_schema.message_client_keys') IS NOT NULL AS keys,
            EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'chat_schema' AND table_name = 'messages' AND column_name = 'has_link') AS has_link,
            EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'chat_schema' AND table_name = 'messages' AND column_name = 'reply_to_attachment_id') AS reply_attachment,
            EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'chat_schema' AND table_name = 'attachments' AND column_name = 'content_sha256') AS content_hash`,
  );
  return {
    clientKeys: Boolean(result.rows[0]?.keys),
    hasLink: Boolean(result.rows[0]?.has_link),
    replyAttachment: Boolean(result.rows[0]?.reply_attachment),
    contentHash: Boolean(result.rows[0]?.content_hash),
  };
}

/**
 * Giữ chỗ khoá chống gửi trùng cho tin sắp tạo (`messageId` do ứng dụng sinh sẵn). Trả `null` nếu giữ chỗ được (tin này là tin mới), hoặc
 * id tin ĐÃ gửi trước đó bằng cùng mã (gửi lại khi mạng chập chờn). Hai yêu cầu cùng mã chạy đồng thời: yêu cầu sau chờ giao dịch trước
 * rồi nhận id của tin trước.
 */
export async function reserveClientKey(
  db: ChatDb,
  input: { readonly conversationId: string; readonly senderId: string; readonly clientId: string; readonly messageId: string },
): Promise<string | null> {
  const inserted = await db.query(
    `INSERT INTO chat_schema.message_client_keys (conversation_id, sender_id, client_id, message_id)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [input.conversationId, input.senderId, input.clientId, input.messageId],
  );
  if ((inserted.rowCount ?? 0) > 0) return null;
  const existing = await db.query<{ message_id: string }>(
    `SELECT message_id FROM chat_schema.message_client_keys WHERE conversation_id = $1 AND sender_id = $2 AND client_id = $3`,
    [input.conversationId, input.senderId, input.clientId],
  );
  return existing.rows[0]?.message_id ?? null;
}

/** Dọn khoá quá hạn theo lô nhỏ (không khoá lâu, không cần tác vụ nền riêng). Trả số dòng đã xoá. */
export async function pruneClientKeys(db: ChatDb, limit = 1000): Promise<number> {
  const result = await db.query(
    `DELETE FROM chat_schema.message_client_keys
      WHERE ctid IN (SELECT ctid FROM chat_schema.message_client_keys
                      WHERE created_at < now() - interval '${CLIENT_KEY_WINDOW_DAYS} days' LIMIT $1)`,
    [limit],
  );
  return result.rowCount ?? 0;
}

/** Tin có chứa http(s):// (cùng điều kiện với cột `has_link`). */
export function bodyHasLink(body: string): boolean {
  return /https?:\/\//i.test(body);
}

export async function insertMessage(
  db: ChatDb,
  input: {
    readonly conversationId: string;
    readonly senderId: string;
    readonly kind: 'text' | 'system';
    readonly body: string;
    readonly mentions: readonly string[];
    readonly replyToId: string | null;
    readonly clientId: string | null;
    readonly systemEvent: ChatSystemEvent | null;
    /** Id tin sinh sẵn (khoá chống gửi trùng đã trỏ tới nó); bỏ trống thì CSDL tự sinh. */
    readonly id?: string;
    /** Chỉ truyền khi doanh nghiệp đã có cột `has_link` (migration 0029). */
    readonly hasLink?: boolean;
    /** Tin chia sẻ vị trí (migration 0047); chỉ truyền khi gửi vị trí. */
    readonly locationMeta?: StoredLocation;
    /** Tin nhãn dán (migration 0048); chỉ truyền khi gửi nhãn dán. */
    readonly stickerId?: string;
    /** Ảnh/tệp cụ thể của tin `replyToId` được trả lời (migration 0069); chỉ truyền khi tenant đã có cột và người gửi chọn một ảnh. */
    readonly replyToAttachmentId?: string;
    /**
     * `false`: không dời `last_message_at` của cuộc (cuộc không nhảy lên đầu danh sách). Dùng cho tin chỉ vài người thấy
     * (rời nhóm trong im lặng), để người khác không thấy nhóm bỗng lên đầu mà không có tin nào.
     */
    readonly touchConversation?: boolean;
  },
): Promise<{ id: string; createdAt: string }> {
  // Mã hoá khi lưu: `has_link`, `mentions` đã tính từ bản rõ ở tầng gọi; độ dài bản rõ cũng đã kiểm ở tầng gọi (CHAT_MAX_BODY_LENGTH).
  assertBodyLength(input.body);
  const cipher = await messageCipher(db);
  const systemEvent = sealSystemEvent(cipher, input.systemEvent);
  const columns = ['conversation_id', 'sender_id', 'kind', 'body', 'mentions', 'reply_to_id', 'client_id', 'system_event'];
  const values: unknown[] = [
    input.conversationId,
    input.senderId,
    input.kind,
    cipher.seal(BODY, input.body),
    input.mentions,
    input.replyToId,
    input.clientId,
    systemEvent ? JSON.stringify(systemEvent) : null,
  ];
  const placeholders = ['$1', '$2', '$3', '$4', '$5::uuid[]', '$6', '$7', '$8::jsonb'];
  const tokens = input.body ? cipher.searchTokens(BODY, input.body) : null;
  if (tokens) {
    values.push(tokens);
    columns.push('search_tokens');
    placeholders.push(`$${values.length}::bigint[]`);
  }
  if (input.id) {
    values.push(input.id);
    columns.push('id');
    placeholders.push(`$${values.length}::uuid`);
  }
  if (input.hasLink !== undefined) {
    values.push(input.hasLink);
    columns.push('has_link');
    placeholders.push(`$${values.length}::boolean`);
  }
  if (input.locationMeta) {
    values.push(JSON.stringify(sealLocationMeta(cipher, MESSAGE_FIELDS.chatLocationMeta, input.locationMeta)));
    columns.push('location_meta');
    placeholders.push(`$${values.length}::jsonb`);
  }
  if (input.stickerId) {
    values.push(input.stickerId);
    columns.push('sticker_id');
    placeholders.push(`$${values.length}::text`);
  }
  if (input.replyToAttachmentId) {
    values.push(input.replyToAttachmentId);
    columns.push('reply_to_attachment_id');
    placeholders.push(`$${values.length}::uuid`);
  }
  const result = await db.query<{ id: string; created_at: Date }>(
    `INSERT INTO chat_schema.messages (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING id, created_at`,
    values,
  );
  const row = result.rows[0];
  if (input.touchConversation !== false) {
    await db.query(
      `UPDATE chat_schema.conversations SET last_message_at = GREATEST(COALESCE(last_message_at, $2), $2), updated_at = now() WHERE id = $1`,
      [input.conversationId, row.created_at],
    );
  }
  return { id: row.id, createdAt: iso(row.created_at) };
}

/** Người gửi coi như đã đọc và đã nhận tin của chính mình. */
export async function markOwnMessage(db: ChatDb, conversationId: string, userId: string, createdAt: string): Promise<void> {
  await db.query(
    `UPDATE chat_schema.members
        SET last_read_at = GREATEST(COALESCE(last_read_at, $3::timestamptz), $3::timestamptz),
            last_delivered_at = GREATEST(COALESCE(last_delivered_at, $3::timestamptz), $3::timestamptz)
      WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, userId, createdAt],
  );
}

export async function updateMessageBody(
  db: ChatDb,
  id: string,
  body: string,
  mentions: readonly string[],
  /** Chỉ truyền khi doanh nghiệp đã có cột `has_link` (migration 0029): tính lại theo nội dung mới. */
  hasLink?: boolean,
): Promise<void> {
  assertBodyLength(body);
  const cipher = await messageCipher(db);
  const stored = cipher.seal(BODY, body);
  // Cột `search_tokens` chỉ có khi đã chạy migration 0090 (khi đó mới có khoá để mã hoá); không mã hoá thì xoá HMAC cũ (tìm bằng bản rõ).
  const tokens = cipher.encrypting ? `, search_tokens = $5::bigint[]` : '';
  const tokenValues = cipher.encrypting ? [body ? cipher.searchTokens(BODY, body) : null] : [];
  if (hasLink === undefined) {
    await db.query(
      `UPDATE chat_schema.messages SET body = $2, mentions = $3::uuid[], is_edited = true, updated_at = now()${tokens.replace('$5', '$4')} WHERE id = $1`,
      [id, stored, mentions, ...tokenValues],
    );
    return;
  }
  await db.query(
    `UPDATE chat_schema.messages SET body = $2, mentions = $3::uuid[], is_edited = true, has_link = $4, updated_at = now()${tokens} WHERE id = $1`,
    [id, stored, mentions, hasLink, ...tokenValues],
  );
}

/**
 * Thu hồi: xoá hẳn nội dung, nhắc tên, cảm xúc, ghim và tệp đính kèm (chỉ còn cái vỏ để giữ thứ tự và trích dẫn); trả khoá tệp để xoá
 * khỏi kho sau giao dịch. `withHasLink`: doanh nghiệp đã có cột `has_link` (migration 0029).
 */
export async function recallMessage(db: ChatDb, id: string, withHasLink = false): Promise<string[]> {
  const clearTokens = (await messageCipher(db)).encrypting ? ', search_tokens = NULL' : '';
  await db.query(
    `UPDATE chat_schema.messages SET body = '', mentions = '{}', sticker_id = NULL, is_deleted = true${withHasLink ? ', has_link = false' : ''}${clearTokens}, updated_at = now() WHERE id = $1`,
    [id],
  );
  await db.query(`DELETE FROM chat_schema.reactions WHERE message_id = $1`, [id]);
  if (await hasPinsTable(db)) await db.query(`DELETE FROM chat_schema.pinned_messages WHERE message_id = $1`, [id]);
  const removed = await db.query<{ storage_key: string }>(
    `DELETE FROM chat_schema.attachments WHERE message_id = $1 RETURNING storage_key`,
    [id],
  );
  return releasableKeys(db, removed.rows.map((row) => row.storage_key));
}

export async function setReaction(db: ChatDb, messageId: string, userId: string, reaction: ChatReaction | null): Promise<void> {
  if (reaction === null) {
    await db.query(`DELETE FROM chat_schema.reactions WHERE message_id = $1 AND user_id = $2`, [messageId, userId]);
    return;
  }
  await db.query(
    `INSERT INTO chat_schema.reactions (message_id, user_id, reaction) VALUES ($1, $2, $3)
     ON CONFLICT (message_id, user_id) DO UPDATE SET reaction = EXCLUDED.reaction, created_at = now()`,
    [messageId, userId, reaction],
  );
}

/**
 * Mốc đã đọc/đã nhận để hiện "đã nhận", "đã xem". Cuộc chung: những người đã đọc gần nhất (tối đa 200).
 * `viewerId` là người đang xem: thành viên KHÁC đã bật "Ẩn trạng thái đã xem" (migration 0049, `hideReceipts` = bảng đã có) bị bỏ mốc đọc
 * (`lastReadAt` = null) ngay trong truy vấn, nên mốc đọc thật không bao giờ rời máy chủ; mốc đã nhận giữ nguyên nên bên gửi thấy "Đã nhận".
 * (Không thể thay mốc đọc bằng mốc đã nhận: giao diện coi "mốc đọc >= giờ tin" là "đã xem".) Cuộc chung: người đã ẩn không có trong danh sách người đã đọc.
 * Chính người đó vẫn thấy mốc của mình.
 */
export async function memberWatermarks(
  db: ChatDb,
  conversationId: string,
  kind: ChatConversationKind,
  options: { readonly viewerId: string; readonly hideReceipts: boolean },
): Promise<ChatMemberView[]> {
  const hidden = options.hideReceipts ? `(s.hide_read_receipts IS TRUE AND m.user_id <> $2::uuid)` : 'false';
  const join = options.hideReceipts ? 'LEFT JOIN chat_schema.user_settings s ON s.user_id = m.user_id' : '';
  const result = await db.query<MemberRow>(
    `SELECT m.user_id, m.role, m.joined_at, m.left_at,
            CASE WHEN ${hidden} THEN NULL ELSE m.last_read_at END AS last_read_at,
            m.last_delivered_at, m.muted, m.cleared_at
       FROM chat_schema.members m ${join}
      WHERE m.conversation_id = $1 AND ${kind === 'company' ? `m.last_read_at IS NOT NULL AND NOT ${hidden}` : 'm.left_at IS NULL'}
      ORDER BY ${kind === 'company' ? 'last_read_at DESC NULLS LAST, m.user_id LIMIT 200' : 'm.joined_at, m.user_id'}`,
    options.hideReceipts ? [conversationId, options.viewerId] : [conversationId],
  );
  return result.rows.map((row) => ({
    userId: row.user_id,
    role: row.role,
    lastReadAt: isoOrNull(row.last_read_at),
    lastDeliveredAt: isoOrNull(row.last_delivered_at),
  }));
}

/* ------------------------------- Tệp đính kèm ------------------------------- */

export interface AttachmentRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly uploadedBy: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly storageKey: string;
  readonly isImage: boolean;
  readonly completed: boolean;
  readonly messageDeleted: boolean;
}

export async function insertAttachment(
  db: ChatDb,
  input: {
    readonly id: string;
    readonly conversationId: string;
    readonly uploadedBy: string;
    readonly fileName: string;
    readonly contentType: string;
    readonly sizeBytes: number;
    readonly storageKey: string;
    readonly isImage: boolean;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO chat_schema.attachments (id, conversation_id, uploaded_by, file_name, content_type, size_bytes, storage_key, is_image)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [input.id, input.conversationId, input.uploadedBy, (await messageCipher(db)).seal(FILE_NAME, input.fileName), input.contentType, input.sizeBytes, input.storageKey, input.isImage],
  );
}

export async function findAttachment(db: ChatDb, id: string): Promise<AttachmentRecord | null> {
  const result = await db.query<{
    id: string;
    conversation_id: string;
    message_id: string | null;
    uploaded_by: string;
    file_name: string;
    content_type: string;
    size_bytes: string;
    storage_key: string;
    is_image: boolean;
    completed_at: Date | null;
    message_deleted: boolean | null;
  }>(
    `SELECT a.id, a.conversation_id, a.message_id, a.uploaded_by, a.file_name, a.content_type, a.size_bytes,
            a.storage_key, a.is_image, a.completed_at, m.is_deleted AS message_deleted
       FROM chat_schema.attachments a
       LEFT JOIN chat_schema.messages m ON m.id = a.message_id
      WHERE a.id = $1`,
    [id],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    uploadedBy: row.uploaded_by,
    fileName: (await messageCipher(db)).open(FILE_NAME, row.file_name),
    contentType: row.content_type,
    sizeBytes: Number(row.size_bytes),
    storageKey: row.storage_key,
    isImage: row.is_image,
    completed: Boolean(row.completed_at),
    messageDeleted: Boolean(row.message_deleted),
  };
}

export async function completeAttachment(db: ChatDb, id: string): Promise<void> {
  await db.query(`UPDATE chat_schema.attachments SET completed_at = now() WHERE id = $1 AND completed_at IS NULL`, [id]);
}

/**
 * Tệp đang làm ảnh đại diện của một nhóm. Ảnh tải thẳng từ máy để làm ảnh nhóm không gắn tin nào (`message_id` null):
 * phải loại khỏi việc gắn vào tin và khỏi việc dọn tệp tải lên bỏ dở. Dò qua `idx_chat_conversations_avatar`.
 */
const IS_GROUP_AVATAR = `EXISTS (SELECT 1 FROM chat_schema.conversations gc WHERE gc.avatar_attachment_id = chat_schema.attachments.id)`;

/**
 * Gắn các tệp đã tải lên (của chính người gửi, cùng cuộc, chưa gắn tin nào) vào tin; trả số tệp gắn được. Tệp đang
 * là ảnh đại diện nhóm thì không gắn được (thu hồi tin sẽ xoá mất ảnh nhóm).
 */
export async function attachToMessage(
  db: ChatDb,
  input: { readonly messageId: string; readonly conversationId: string; readonly uploadedBy: string; readonly attachmentIds: readonly string[] },
): Promise<number> {
  if (input.attachmentIds.length === 0) return 0;
  const result = await db.query(
    `UPDATE chat_schema.attachments SET message_id = $1
      WHERE id = ANY($4::uuid[]) AND conversation_id = $2 AND uploaded_by = $3
        AND message_id IS NULL AND completed_at IS NOT NULL AND NOT ${IS_GROUP_AVATAR}`,
    [input.messageId, input.conversationId, input.uploadedBy, input.attachmentIds],
  );
  return result.rowCount ?? 0;
}

/**
 * Tệp tải lên mà không gửi kèm tin nào sau một ngày: xoá dòng, trả khoá để xoá khỏi kho. Bỏ qua tệp đang làm ảnh
 * đại diện nhóm (tải từ máy, không gắn tin).
 */
export async function takeStaleUploads(db: ChatDb, uploadedBy: string, olderThanHours = 24): Promise<string[]> {
  const result = await db.query<{ storage_key: string }>(
    `DELETE FROM chat_schema.attachments
      WHERE uploaded_by = $1 AND message_id IS NULL AND created_at < now() - make_interval(hours => $2)
        AND NOT ${IS_GROUP_AVATAR}
      RETURNING storage_key`,
    [uploadedBy, olderThanHours],
  );
  return releasableKeys(db, result.rows.map((row) => row.storage_key));
}

/* ------------------------- Khử trùng tệp theo nội dung ------------------------- */

/**
 * Trong các khoá vừa bị gỡ khỏi bản ghi, những khoá KHÔNG còn bản ghi nào trỏ tới (được xoá khỏi kho). Một object có thể dùng chung
 * cho nhiều bản ghi (khử trùng, chuyển tiếp), nên mọi chỗ xoá object của chat phải lọc qua đây. Gọi trong cùng giao dịch ngay sau lệnh
 * xoá/đổi khoá: khi đã không còn bản ghi nào trỏ tới thì không bản ghi nào trỏ lại được nữa (muốn dùng chung phải khoá được một bản ghi
 * đang trỏ tới khoá đó), nên kết quả không bị lỗi thời.
 */
export async function releasableKeys(db: ChatDb, keys: readonly string[]): Promise<string[]> {
  const unique = [...new Set(keys)];
  if (unique.length === 0) return [];
  const result = await db.query<{ key: string }>(
    `SELECT k AS key FROM unnest($1::text[]) AS k
      WHERE NOT EXISTS (SELECT 1 FROM chat_schema.attachments a WHERE a.storage_key = k)`,
    [unique],
  );
  return result.rows.map((row) => row.key);
}

/** Object đã có trong tenant cùng nội dung (hash + dung lượng) với tệp vừa tải, khoá dòng (FOR SHARE) để không bị xoá giữa chừng. */
export async function findDuplicateObject(
  db: ChatDb,
  input: { readonly sha256: string; readonly sizeBytes: number; readonly excludeKey: string },
): Promise<string | null> {
  const result = await db.query<{ storage_key: string }>(
    `SELECT storage_key FROM chat_schema.attachments
      WHERE content_sha256 = $1 AND size_bytes = $2 AND storage_key <> $3 AND completed_at IS NOT NULL
      ORDER BY created_at, id
      LIMIT 1
      FOR SHARE`,
    [input.sha256, input.sizeBytes, input.excludeKey],
  );
  return result.rows[0]?.storage_key ?? null;
}

/**
 * Trỏ mọi bản ghi đang dùng `fromKey` (bản tải lên và các bản chuyển tiếp của nó) sang object trùng `toKey`; trả `fromKey` nếu không
 * còn bản ghi nào trỏ tới (xoá khỏi kho sau giao dịch), không thì mảng rỗng.
 */
export async function repointObject(
  db: ChatDb,
  input: { readonly fromKey: string; readonly toKey: string; readonly sha256: string },
): Promise<string[]> {
  await db.query(`UPDATE chat_schema.attachments SET storage_key = $2, content_sha256 = $3 WHERE storage_key = $1`, [
    input.fromKey,
    input.toKey,
    input.sha256,
  ]);
  return releasableKeys(db, [input.fromKey]);
}

/** Ghi hash cho mọi bản ghi dùng object này (không có bản trùng: lưu để lần sau so). */
export async function setContentHash(db: ChatDb, storageKey: string, sha256: string): Promise<void> {
  await db.query(`UPDATE chat_schema.attachments SET content_sha256 = $2 WHERE storage_key = $1 AND content_sha256 IS NULL`, [storageKey, sha256]);
}

/**
 * Chuyển tiếp: bản ghi mới (cuộc đích, người chuyển) dùng chung object của tệp gốc, không sao chép trong kho (cần migration 0086: `storage_key`
 * hết UNIQUE). Khoá dòng gốc (FOR SHARE) để thu hồi tin gốc cùng lúc phải đợi và thấy bản ghi mới khi đếm tham chiếu. Trả `false` khi tệp gốc
 * không còn.
 */
export async function shareAttachment(
  db: ChatDb,
  input: { readonly sourceId: string; readonly id: string; readonly conversationId: string; readonly uploadedBy: string },
): Promise<boolean> {
  const source = await db.query<{ id: string }>(
    `SELECT id FROM chat_schema.attachments WHERE id = $1 AND completed_at IS NOT NULL FOR SHARE`,
    [input.sourceId],
  );
  if (!source.rows[0]) return false;
  await db.query(
    `INSERT INTO chat_schema.attachments (id, conversation_id, uploaded_by, file_name, content_type, size_bytes, storage_key, is_image, completed_at, content_sha256)
     SELECT $2, $3, $4, file_name, content_type, size_bytes, storage_key, is_image, now(), content_sha256
       FROM chat_schema.attachments WHERE id = $1`,
    [input.sourceId, input.id, input.conversationId, input.uploadedBy],
  );
  return true;
}

/* ------------------------------- Mục chia sẻ ------------------------------- */

/** Mốc phân trang của mục chia sẻ: tin nhắn và chỉ số mục trong tin (`<messageId>:<index>`). */
export interface SharedCursor {
  readonly messageId: string;
  readonly index: number;
}

/**
 * Ảnh/video (`media: true`) hoặc tệp (`media: false`) đã gửi trong cuộc, mới đến cũ (có `after` thì cũ đến mới, bắt đầu ngay sau mốc);
 * trong cùng một tin luôn giữ thứ tự gửi.
 * Chỉ số của tệp là vị trí trong mọi tệp của tin (như `hydrate`), nên khoá không đổi dù lọc theo loại.
 * Bỏ tin đã thu hồi (tệp đã bị xoá cùng lúc) và tin trước mốc xoá lịch sử của người xem.
 */
export async function listSharedAttachments(
  db: ChatDb,
  input: {
    readonly conversationId: string;
    readonly media: boolean;
    readonly clearedAt: string | null;
    readonly before: SharedCursor | null;
    /** Lấy các mục MỚI HƠN mốc (cũ đến mới); loại trừ với `before`. */
    readonly after?: SharedCursor | null;
    readonly limit: number;
    /** Người xem, khi tenant đã có bảng `message_hides` (migration 0095): bỏ tệp của tin họ đã "Xoá chỉ ở phía tôi". */
    readonly hiddenFor?: string | null;
  },
): Promise<{ items: ChatSharedItem[]; hasMore: boolean }> {
  const forward = Boolean(input.after);
  const hiddenFor = input.hiddenFor ?? null;
  const cursorOf = input.after ?? input.before;
  // Hai vế chỉ khác chiều so sánh và chiều sắp xếp; chuỗi cố định (không lấy từ người dùng).
  const reach = forward ? '>=' : '<=';
  const beyond = forward ? '>' : '<';
  const order = forward ? 'ASC' : 'DESC';
  const result = await db.query<{
    id: string;
    message_id: string;
    file_name: string;
    content_type: string;
    size_bytes: string;
    is_image: boolean;
    sender_id: string;
    m_created_at: Date;
    idx: number;
  }>(
    `WITH cursor AS (
       SELECT b.created_at, b.id FROM chat_schema.messages b WHERE b.id = $4::uuid AND b.conversation_id = $1
     ),
     files AS (
       SELECT a.id, a.message_id, a.file_name, a.content_type, a.size_bytes, a.is_image,
              m.sender_id, m.created_at AS m_created_at,
              (row_number() OVER (PARTITION BY a.message_id ORDER BY a.created_at, a.id) - 1)::int AS idx
         FROM chat_schema.attachments a
         JOIN chat_schema.messages m ON m.id = a.message_id
        WHERE a.conversation_id = $1 AND a.message_id IS NOT NULL AND a.completed_at IS NOT NULL
          AND m.conversation_id = $1 AND m.kind = 'text' AND NOT m.is_deleted
          AND ($2::timestamptz IS NULL OR m.created_at > $2::timestamptz)
          AND ($4::uuid IS NULL OR (m.created_at, m.id) ${reach} (SELECT created_at, id FROM cursor))
          ${hiddenFor ? `AND ${notHiddenFor('m', '$7')}` : ''}
     )
     SELECT f.* FROM files f
      WHERE (f.is_image OR lower(f.content_type) LIKE 'video/%') = $3
        AND ($4::uuid IS NULL
             OR (f.m_created_at, f.message_id) ${beyond} (SELECT created_at, id FROM cursor)
             OR (f.message_id = $4::uuid AND f.idx > $5::int))
      ORDER BY f.m_created_at ${order}, f.message_id ${order}, f.idx
      LIMIT $6`,
    [
      input.conversationId,
      input.clearedAt,
      input.media,
      cursorOf?.messageId ?? null,
      cursorOf?.index ?? 0,
      input.limit + 1,
      ...(hiddenFor ? [hiddenFor] : []),
    ],
  );
  const cipher = await messageCipher(db);
  const items = result.rows.slice(0, input.limit).map(
    (row): ChatSharedItem => ({
      kind: input.media ? 'media' : 'file',
      key: `${row.message_id}:${row.idx}`,
      messageId: row.message_id,
      senderId: row.sender_id,
      createdAt: iso(row.m_created_at),
      attachment: {
        id: row.id,
        fileName: cipher.open(FILE_NAME, row.file_name),
        contentType: row.content_type,
        sizeBytes: Number(row.size_bytes),
        isImage: row.is_image,
      },
      url: null,
      isVideo: input.media && row.content_type.toLowerCase().startsWith('video/'),
    }),
  );
  return { items, hasMore: result.rows.length > input.limit };
}

/**
 * Điều kiện "tin chữ còn hiệu lực có liên kết". Phải viết giống hệt điều kiện của chỉ mục `idx_chat_messages_links`
 * (migration core 0018) thì planner mới dùng chỉ mục đó.
 */
const LINK_MESSAGE_FILTER = `x.kind = 'text' AND NOT x.is_deleted AND x.body ~* 'https?://'`;
/** Doanh nghiệp đã có cột `has_link` (migration 0029): cùng điều kiện của chỉ mục `idx_chat_messages_has_link`. */
const LINK_MESSAGE_FILTER_HAS_LINK = `x.has_link`;

export interface LinkMessageRecord {
  readonly id: string;
  readonly senderId: string;
  readonly body: string;
  readonly createdAt: string;
}

/**
 * Một lô tin có thể chứa liên kết, mới đến cũ, cũ hơn tin `before` (hoặc tính cả tin đó khi `inclusive`). Lọc thô
 * bằng `~*` trong SQL; tách và kiểm liên kết thật ở `extractLinks`.
 */
export async function listLinkMessages(
  db: ChatDb,
  input: {
    readonly conversationId: string;
    readonly clearedAt: string | null;
    readonly before: string | null;
    readonly inclusive: boolean;
    readonly limit: number;
    /** Doanh nghiệp đã có cột `has_link` (migration 0029): lọc bằng cột này thay vì regex trên `body`. */
    readonly hasLink?: boolean;
    /** Người xem, khi tenant đã có bảng `message_hides` (migration 0095): bỏ tin họ đã "Xoá chỉ ở phía tôi". */
    readonly hiddenFor?: string | null;
  },
): Promise<LinkMessageRecord[]> {
  const hiddenFor = input.hiddenFor ?? null;
  const result = await db.query<{ id: string; sender_id: string; body: string; created_at: Date }>(
    `SELECT x.id, x.sender_id, x.body, x.created_at
       FROM chat_schema.messages x
      WHERE x.conversation_id = $1 AND ${input.hasLink ? LINK_MESSAGE_FILTER_HAS_LINK : LINK_MESSAGE_FILTER}
        AND ($2::timestamptz IS NULL OR x.created_at > $2::timestamptz)
        AND ($3::uuid IS NULL OR (x.created_at, x.id) ${input.inclusive ? '<=' : '<'} (
              SELECT b.created_at, b.id FROM chat_schema.messages b WHERE b.id = $3::uuid AND b.conversation_id = $1))
        ${hiddenFor ? `AND ${notHiddenFor('x', '$5')}` : ''}
      ORDER BY x.created_at DESC, x.id DESC
      LIMIT $4`,
    [input.conversationId, input.clearedAt, input.before, input.limit, ...(hiddenFor ? [hiddenFor] : [])],
  );
  const cipher = await messageCipher(db);
  return result.rows.map((row) => ({ id: row.id, senderId: row.sender_id, body: cipher.open(BODY, row.body), createdAt: iso(row.created_at) }));
}

/* ----------------- Thao tác tin theo từng người: lưu, xoá ở phía tôi, chưa đọc từ tin (migration 0095) ----------------- */

/**
 * Người xem đang THẤY tin `messageId` trong cuộc (nơi gọi đã kiểm quyền vào cuộc): đúng `audience` (tin hệ thống chỉ cho vài người), sau mốc
 * "Xoá lịch sử" `clearedAt` và, khi `viewer.actions`, chưa bị chính họ "Xoá chỉ ở phía tôi".
 */
export async function isMessageVisible(db: ChatDb, messageId: string, viewer: MessageViewer, clearedAt: string | null): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM chat_schema.messages m
      WHERE m.id = $1 AND ${visibleTo('m', '$2')}
        AND ($3::timestamptz IS NULL OR m.created_at > $3::timestamptz)
        ${viewer.actions ? `AND ${notHiddenFor('m', '$2')}` : ''}`,
    [messageId, viewer.userId, clearedAt],
  );
  return (result.rowCount ?? 0) > 0;
}

/** "Xoá chỉ ở phía tôi": ẩn tin với `userId` (gọi lại không đổi gì) và bỏ lưu tin đó. Trả `true` khi vừa ẩn thật. */
export async function hideMessage(db: ChatDb, input: { readonly userId: string; readonly messageId: string; readonly conversationId: string }): Promise<boolean> {
  const inserted = await db.query(
    `INSERT INTO chat_schema.message_hides (user_id, message_id, conversation_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [input.userId, input.messageId, input.conversationId],
  );
  const unsaved = await db.query(`DELETE FROM chat_schema.saved_messages WHERE user_id = $1 AND message_id = $2`, [input.userId, input.messageId]);
  return (inserted.rowCount ?? 0) > 0 || (unsaved.rowCount ?? 0) > 0;
}

/** Thời điểm `userId` đã lưu tin này (ISO); null = chưa lưu. */
export async function savedAtOf(db: ChatDb, userId: string, messageId: string): Promise<string | null> {
  const result = await db.query<{ saved_at: Date }>(`SELECT saved_at FROM chat_schema.saved_messages WHERE user_id = $1 AND message_id = $2`, [userId, messageId]);
  return result.rows[0] ? iso(result.rows[0].saved_at) : null;
}

/** Số tin đã lưu của một người tính vào hạn mức (tin đã thu hồi không còn hiện nên không tính). */
export async function countSavedMessages(db: ChatDb, userId: string): Promise<number> {
  const result = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM chat_schema.saved_messages s JOIN chat_schema.messages m ON m.id = s.message_id
      WHERE s.user_id = $1 AND NOT m.is_deleted`,
    [userId],
  );
  return Number(result.rows[0]?.n ?? 0);
}

/**
 * Lưu tin cho `userId`; đã lưu thì giữ thời điểm cũ. Thời điểm lưu làm tròn tới mili giây để mốc phân trang (chuỗi ISO) so sánh đúng tuyệt đối.
 */
export async function saveMessage(db: ChatDb, input: { readonly userId: string; readonly messageId: string; readonly conversationId: string }): Promise<string> {
  const result = await db.query<{ saved_at: Date }>(
    `INSERT INTO chat_schema.saved_messages (user_id, message_id, conversation_id, saved_at)
     VALUES ($1, $2, $3, date_trunc('milliseconds', clock_timestamp()))
     ON CONFLICT (user_id, message_id) DO UPDATE SET saved_at = chat_schema.saved_messages.saved_at
     RETURNING saved_at`,
    [input.userId, input.messageId, input.conversationId],
  );
  return iso(result.rows[0]?.saved_at);
}

/** Bỏ lưu; trả `true` khi tin đang được lưu. */
export async function unsaveMessage(db: ChatDb, userId: string, messageId: string): Promise<boolean> {
  const result = await db.query(`DELETE FROM chat_schema.saved_messages WHERE user_id = $1 AND message_id = $2`, [userId, messageId]);
  return (result.rowCount ?? 0) > 0;
}

/** Mốc phân trang "Tin nhắn đã lưu": thời điểm lưu (mili giây) + id tin của mục cuối trang trước. */
export interface SavedCursor {
  readonly savedAt: string;
  readonly messageId: string;
}

/**
 * Một trang tin đã lưu của `userId`, MỚI LƯU TRƯỚC (đã giải mã, `saved: true`). Chỉ tin còn mở được trong cuộc: chưa thu hồi, chưa "Xoá chỉ ở
 * phía tôi", sau mốc "Xoá lịch sử" của người này, ở cuộc chung hoặc cuộc người này vẫn là thành viên (cùng luật với `ChatService.requireAccess`).
 */
export async function listSavedMessages(
  db: ChatDb,
  userId: string,
  input: { readonly conversationId: string | null; readonly before: SavedCursor | null; readonly limit: number },
): Promise<{
  items: { readonly message: ChatMessageView; readonly conversationId: string; readonly savedAt: string }[];
  hasMore: boolean;
  /** Mốc của dòng cuối trang (để lấy trang kế); null khi trang rỗng. */
  last: SavedCursor | null;
}> {
  const result = await db.query<{ message_id: string; conversation_id: string; saved_at: Date }>(
    `SELECT s.message_id, s.conversation_id, s.saved_at
       FROM chat_schema.saved_messages s
       JOIN chat_schema.messages m ON m.id = s.message_id
       JOIN chat_schema.conversations c ON c.id = s.conversation_id
       LEFT JOIN chat_schema.members mb ON mb.conversation_id = s.conversation_id AND mb.user_id = s.user_id
      WHERE s.user_id = $1 AND NOT m.is_deleted
        AND (c.kind = 'company' OR (mb.user_id IS NOT NULL AND mb.left_at IS NULL))
        AND (mb.cleared_at IS NULL OR m.created_at > mb.cleared_at)
        AND ${notHiddenFor('m', '$1')}
        AND ($2::uuid IS NULL OR s.conversation_id = $2::uuid)
        AND ($3::timestamptz IS NULL OR (s.saved_at, s.message_id) < ($3::timestamptz, $4::uuid))
      ORDER BY s.saved_at DESC, s.message_id DESC
      LIMIT $5`,
    [userId, input.conversationId, input.before?.savedAt ?? null, input.before?.messageId ?? null, input.limit + 1],
  );
  const page = result.rows.slice(0, input.limit);
  const tail = page[page.length - 1];
  if (!tail) return { items: [], hasMore: false, last: null };
  const rows = await db.query<MessageRow>(`${MESSAGE_SELECT} WHERE m.id = ANY($1::uuid[])`, [page.map((row) => row.message_id)]);
  const views = new Map((await hydrate(db, rows.rows, { userId, actions: true })).map((view) => [view.id, view]));
  return {
    items: page.flatMap((row) => {
      const message = views.get(row.message_id);
      return message ? [{ message, conversationId: row.conversation_id, savedAt: iso(row.saved_at) }] : [];
    }),
    hasMore: result.rows.length > input.limit,
    last: { savedAt: iso(tail.saved_at), messageId: tail.message_id },
  };
}

/** Tên cuộc như ở danh sách cuộc của `userId` (`ChatConversationView.title`/`peerUserId`), theo lô. */
export async function conversationRefs(
  db: ChatDb,
  conversationIds: readonly string[],
  userId: string,
): Promise<Map<string, { readonly kind: ChatConversationKind; readonly title: string | null; readonly peerUserId: string | null }>> {
  if (conversationIds.length === 0) return new Map();
  const result = await db.query<{ id: string; kind: ChatConversationKind; title: string | null; peer_user_id: string | null }>(
    `SELECT c.id, c.kind, c.title,
            CASE WHEN c.kind = 'direct' THEN (
              SELECT mm.user_id FROM chat_schema.members mm
               WHERE mm.conversation_id = c.id AND mm.user_id <> $2::uuid AND mm.left_at IS NULL
               ORDER BY mm.joined_at LIMIT 1) END AS peer_user_id
       FROM chat_schema.conversations c
      WHERE c.id = ANY($1::uuid[])`,
    [[...new Set(conversationIds)], userId],
  );
  return new Map(
    result.rows.map((row) => [
      row.id,
      {
        kind: row.kind,
        title: row.kind === 'company' ? companyTitle(row.title) : row.kind === 'group' ? row.title : null,
        peerUserId: row.kind === 'direct' ? (row.peer_user_id ?? null) : null,
      },
    ]),
  );
}

/**
 * "Đánh dấu chưa đọc từ tin này": mốc đã đọc của `userId` lùi về ngay trước tin `messageId` (1 micro giây; chỉ lùi, không tiến — mốc hiện tại
 * tính như `listConversations`: chưa từng đọc thì lúc vào nhóm, cuộc chung thì lúc tạo tài khoản) và bật `marked_unread`. Nơi gọi đã kiểm cột
 * tuỳ chọn (migration 0022) và đã tạo dòng thành viên của cuộc chung. Không đổi mốc đã nhận.
 */
export async function markUnreadFrom(db: ChatDb, conversationId: string, userId: string, messageId: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE chat_schema.members m
        SET last_read_at = LEAST(
              COALESCE(m.last_read_at,
                       CASE WHEN c.kind = 'company'
                            THEN COALESCE((SELECT u.created_at FROM core_schema.users u WHERE u.id = $2), c.created_at)
                            ELSE m.joined_at END),
              msg.created_at - interval '1 microsecond'),
            marked_unread = true
       FROM chat_schema.messages msg
       JOIN chat_schema.conversations c ON c.id = msg.conversation_id
      WHERE msg.id = $3 AND msg.conversation_id = $1
        AND m.conversation_id = $1 AND m.user_id = $2`,
    [conversationId, userId, messageId],
  );
  return (result.rowCount ?? 0) > 0;
}

/* ------------------------- Cài đặt chat theo người (migration 0049) ------------------------- */

/** Doanh nghiệp đã có bảng cài đặt chat (migration 0049)? Kiểm bằng catalog nên không làm hỏng giao dịch đang chạy. */
export async function hasUserSettingsTable(db: ChatDb): Promise<boolean> {
  const result = await db.query<{ ready: boolean }>(`SELECT to_regclass('chat_schema.user_settings') IS NOT NULL AS ready`);
  return Boolean(result.rows[0]?.ready);
}

export interface StoredChatSettings {
  readonly hideReadReceipts: boolean;
  readonly hidePresence: boolean;
}

/** Đọc cài đặt (cột `hide_presence` của 0094 chưa có thì coi là `false`: đọc qua `to_jsonb` nên không lỗi). */
export async function readUserSettings(db: ChatDb, userId: string): Promise<StoredChatSettings> {
  const result = await db.query<{ hide_read_receipts: boolean; hide_presence: boolean | null }>(
    `SELECT s.hide_read_receipts, (to_jsonb(s)->>'hide_presence')::boolean AS hide_presence FROM chat_schema.user_settings s WHERE s.user_id = $1`,
    [userId],
  );
  return { hideReadReceipts: Boolean(result.rows[0]?.hide_read_receipts), hidePresence: Boolean(result.rows[0]?.hide_presence) };
}

/** Doanh nghiệp đã có cột `hide_presence` (migration 0094)? */
export async function hasHidePresenceColumn(db: ChatDb): Promise<boolean> {
  const result = await db.query<{ ready: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'chat_schema' AND table_name = 'user_settings' AND column_name = 'hide_presence') AS ready`,
  );
  return Boolean(result.rows[0]?.ready);
}

/** Ghi cài đặt. `withPresence = false` (chưa có cột 0094): chỉ ghi `hide_read_receipts`. */
export async function writeUserSettings(db: ChatDb, userId: string, settings: StoredChatSettings, withPresence = true): Promise<void> {
  if (!withPresence) {
    await db.query(
      `INSERT INTO chat_schema.user_settings (user_id, hide_read_receipts) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET hide_read_receipts = EXCLUDED.hide_read_receipts, updated_at = now()`,
      [userId, settings.hideReadReceipts],
    );
    return;
  }
  await db.query(
    `INSERT INTO chat_schema.user_settings (user_id, hide_read_receipts, hide_presence) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET hide_read_receipts = EXCLUDED.hide_read_receipts, hide_presence = EXCLUDED.hide_presence, updated_at = now()`,
    [userId, settings.hideReadReceipts, settings.hidePresence],
  );
}

/** Người đã bật "Ẩn trạng thái hoạt động" (cho realtime-api; chưa có bảng/cột thì rỗng). */
export async function presenceHiddenUserIds(db: ChatDb): Promise<string[]> {
  if (!(await hasUserSettingsTable(db)) || !(await hasHidePresenceColumn(db))) return [];
  const result = await db.query<{ user_id: string }>(`SELECT user_id::text AS user_id FROM chat_schema.user_settings WHERE hide_presence`);
  return result.rows.map((row) => row.user_id.toLowerCase());
}

/** Trần số người tính số chưa đọc trong MỘT lần đẩy (cuộc chung toàn công ty đông người: người ngoài trần không có số, app giữ số cũ). */
export const BADGE_USERS_CAP = 200;

/**
 * Tổng chưa đọc của chat nội bộ cho từng người (số trên biểu tượng app iPhone/Android), cùng luật với chấm đỏ của web (`unreadWeight`): cuộc đang tắt thông báo
 * chỉ tính tin nhắc tên mình (cả `@all`); không có tin chưa đọc mà đã "Đánh dấu chưa đọc" thì tính 1; mỗi cuộc tối đa {@link UNREAD_COUNT_CAP}. Người không
 * có trong kết quả = 0. Tối đa {@link BADGE_USERS_CAP} người. Tin người đó đã "Xoá chỉ ở phía tôi" (migration 0095) không tính, như `listConversations`.
 */
export async function chatUnreadTotals(db: ChatDb, userIds: readonly string[]): Promise<Map<string, number>> {
  const ids = [...new Set(userIds.map((id) => id.toLowerCase()))].slice(0, BADGE_USERS_CAP);
  const out = new Map<string, number>(ids.map((id) => [id, 0]));
  if (ids.length === 0) return out;
  const notHidden = (await hasMessageActionTables(db)) ? `AND ${notHiddenFor('x', 'mine.user_id')}` : '';
  const result = await db.query<{ user_id: string; total: string | number }>(
    `WITH people AS (SELECT u.id AS user_id, u.created_at FROM core_schema.users u WHERE u.id = ANY($1::uuid[])),
     mine AS (
       SELECT p.user_id, c.id, ${M_MUTED_NOW} AS muted, ${M_MARKED_UNREAD} AS marked_unread,
              GREATEST(COALESCE(m.last_read_at, m.joined_at), m.cleared_at) AS read_mark
         FROM people p
         JOIN chat_schema.members m ON m.user_id = p.user_id AND m.left_at IS NULL
         JOIN chat_schema.conversations c ON c.id = m.conversation_id AND c.kind <> 'company'
       UNION ALL
       SELECT p.user_id, c.id, ${M_MUTED_NOW}, ${M_MARKED_UNREAD},
              GREATEST(COALESCE(m.last_read_at, p.created_at, c.created_at), m.cleared_at)
         FROM people p
         CROSS JOIN chat_schema.conversations c
         LEFT JOIN chat_schema.members m ON m.conversation_id = c.id AND m.user_id = p.user_id
        WHERE c.kind = 'company'
     ),
     counted AS (
       SELECT mine.user_id, mine.muted, mine.marked_unread,
              (SELECT count(*) FROM (
                 SELECT 1 FROM chat_schema.messages x
                  WHERE x.conversation_id = mine.id AND x.created_at > mine.read_mark AND x.sender_id <> mine.user_id
                    AND ${unreadKind('x', 'mine.user_id')} AND NOT x.is_deleted ${notHidden}
                  LIMIT ${UNREAD_COUNT_CAP}) unread) AS unread,
              (SELECT count(*) FROM (
                 SELECT 1 FROM chat_schema.messages x
                  WHERE x.conversation_id = mine.id AND x.created_at > mine.read_mark AND x.sender_id <> mine.user_id
                    AND x.kind = 'text' AND NOT x.is_deleted
                    AND (x.mentions @> ARRAY[mine.user_id]::uuid[] OR x.mentions @> ARRAY['00000000-0000-0000-0000-000000000000']::uuid[]) ${notHidden}
                  LIMIT ${UNREAD_COUNT_CAP}) mentioned) AS mentions
         FROM mine
     )
     SELECT user_id::text AS user_id,
            sum(CASE WHEN muted THEN LEAST(mentions, unread) WHEN unread > 0 THEN unread WHEN marked_unread THEN 1 ELSE 0 END) AS total
       FROM counted GROUP BY user_id`,
    [ids],
  );
  for (const row of result.rows) out.set(row.user_id.toLowerCase(), Number(row.total) || 0);
  return out;
}
