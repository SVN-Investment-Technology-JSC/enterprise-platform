import {
  CONNECT_MESSAGE_SETTINGS_BOUNDS,
  DEFAULT_CONNECT_MESSAGE_SETTINGS,
  type ConnectMessageSettings,
} from '@enterprise-platform/contracts-connect';
import type { Db } from './connect-store.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

/**
 * Bảng của phần thao tác tin nhắn (migration core 0074): `saved_messages`, `message_hides`, `quick_replies` và các cột cấu hình ở `settings`.
 * Migration chạy lúc deploy nên api mới có thể gặp DB chưa có bảng: kiểm bằng danh mục (không làm hỏng giao dịch đang chạy), nhớ theo tenant
 * (đã có thì nhớ luôn; chưa có thì hỏi lại sau 60 giây).
 */
export class MessageActionsSchema {
  private readonly known = new Map<string, { ready: boolean; checkedAt: number }>();

  async ready(tenantId: string, db: Db): Promise<boolean> {
    const known = this.known.get(tenantId);
    if (known && (known.ready || Date.now() - known.checkedAt < 60_000)) return known.ready;
    const result = await db.query<{ ready: boolean }>(
      `SELECT (to_regclass('connect_schema.saved_messages') IS NOT NULL AND to_regclass('connect_schema.message_hides') IS NOT NULL AND to_regclass('connect_schema.quick_replies') IS NOT NULL) AS ready`,
    );
    const ready = Boolean(result.rows[0]?.ready);
    this.known.set(tenantId, { ready, checkedAt: Date.now() });
    return ready;
  }
}

/**
 * Điều kiện SQL "tin này KHÔNG bị người xem ẩn (Xoá với tôi)". `ready` = DB đã có bảng `message_hides`; chưa có thì không lọc gì.
 * `typeRef`/`idRef` là tham số (`$2`, `$3`...) hoặc biểu thức SQL đã an toàn, không bao giờ là giá trị từ người dùng.
 */
export function notHiddenSql(ready: boolean, alias: string, typeRef: string, idRef: string): string {
  if (!ready) return '';
  return ` AND NOT EXISTS (SELECT 1 FROM connect_schema.message_hides mh WHERE mh.message_id = ${alias}.id AND mh.participant_type = ${typeRef} AND mh.participant_id = ${idRef})`;
}

/** Những tin (trong danh sách) mà người xem đã lưu; DB chưa có bảng thì rỗng. */
export async function savedMessageIds(db: Db, ready: boolean, viewer: { type: string; id: string }, messageIds: readonly string[]): Promise<Set<string>> {
  if (!ready || messageIds.length === 0) return new Set();
  const result = await db.query<{ message_id: string }>(
    `SELECT message_id FROM connect_schema.saved_messages WHERE participant_type = $1 AND participant_id = $2 AND message_id = ANY($3::uuid[])`,
    [viewer.type, viewer.id, messageIds],
  );
  return new Set(result.rows.map((row) => row.message_id));
}

interface MessageSettingsJson {
  readonly recall_window_minutes?: number;
  readonly quick_reply_personal_max?: number;
  readonly quick_reply_shared_max?: number;
  readonly saved_messages_max?: number;
}

const clampSetting = (key: keyof ConnectMessageSettings, value: unknown): number => {
  const bounds = CONNECT_MESSAGE_SETTINGS_BOUNDS[key];
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return DEFAULT_CONNECT_MESSAGE_SETTINGS[key];
  return Math.min(Math.max(Math.floor(number), bounds.min), bounds.max);
};

/** Cấu hình tin nhắn của công ty (đọc bằng `to_jsonb` nên DB chưa chạy 0074 vẫn đọc được: cột thiếu = mặc định). */
export async function readMessageSettings(db: Db): Promise<ConnectMessageSettings> {
  const row = (await db.query<{ row: MessageSettingsJson }>(`SELECT to_jsonb(s) AS row FROM connect_schema.settings s WHERE id = 1`)).rows[0]?.row ?? {};
  return {
    recallWindowMinutes: row.recall_window_minutes === undefined ? DEFAULT_CONNECT_MESSAGE_SETTINGS.recallWindowMinutes : clampSetting('recallWindowMinutes', row.recall_window_minutes),
    quickReplyPersonalMax: row.quick_reply_personal_max === undefined ? DEFAULT_CONNECT_MESSAGE_SETTINGS.quickReplyPersonalMax : clampSetting('quickReplyPersonalMax', row.quick_reply_personal_max),
    quickReplySharedMax: row.quick_reply_shared_max === undefined ? DEFAULT_CONNECT_MESSAGE_SETTINGS.quickReplySharedMax : clampSetting('quickReplySharedMax', row.quick_reply_shared_max),
    savedMessagesMax: row.saved_messages_max === undefined ? DEFAULT_CONNECT_MESSAGE_SETTINGS.savedMessagesMax : clampSetting('savedMessagesMax', row.saved_messages_max),
  };
}

/** DB đã có các cột cấu hình của 0074 chưa (để báo "chưa cập nhật CSDL" thay vì lỗi 500 khi lưu cấu hình). */
export async function messageSettingsColumnsReady(db: Db): Promise<boolean> {
  return schemaReady(
    db,
    `SELECT count(*) = 4 AS ready FROM information_schema.columns WHERE table_schema = 'connect_schema' AND table_name = 'settings'
        AND column_name IN ('recall_window_minutes', 'quick_reply_personal_max', 'quick_reply_shared_max', 'saved_messages_max')`,
  );
}

export async function writeMessageSettings(db: Db, settings: ConnectMessageSettings, userId: string): Promise<void> {
  await db.query(
    `INSERT INTO connect_schema.settings (id, recall_window_minutes, quick_reply_personal_max, quick_reply_shared_max, saved_messages_max, updated_by, updated_at)
     VALUES (1, $1, $2, $3, $4, $5, now())
     ON CONFLICT (id) DO UPDATE SET recall_window_minutes = EXCLUDED.recall_window_minutes, quick_reply_personal_max = EXCLUDED.quick_reply_personal_max,
       quick_reply_shared_max = EXCLUDED.quick_reply_shared_max, saved_messages_max = EXCLUDED.saved_messages_max, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [settings.recallWindowMinutes, settings.quickReplyPersonalMax, settings.quickReplySharedMax, settings.savedMessagesMax, userId],
  );
}

/** Kiểm và chuẩn hoá phần cấu hình gửi lên: giá trị ngoài khoảng hoặc không phải số là lỗi (trả tên trường lỗi), trường vắng giữ giá trị cũ. */
export function mergeMessageSettings(current: ConnectMessageSettings, patch: Partial<Record<keyof ConnectMessageSettings, unknown>> | null | undefined): { settings: ConnectMessageSettings; invalid: (keyof ConnectMessageSettings)[] } {
  const invalid: (keyof ConnectMessageSettings)[] = [];
  const next: Record<keyof ConnectMessageSettings, number> = { ...current };
  for (const key of Object.keys(CONNECT_MESSAGE_SETTINGS_BOUNDS) as (keyof ConnectMessageSettings)[]) {
    const value = patch?.[key];
    if (value === undefined) continue;
    const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
    const bounds = CONNECT_MESSAGE_SETTINGS_BOUNDS[key];
    if (!Number.isInteger(number) || number < bounds.min || number > bounds.max) invalid.push(key);
    else next[key] = number;
  }
  return { settings: next, invalid };
}

/* ------------------------------------ Mẫu trả lời nhanh ------------------------------------ */

export interface QuickReplyRow {
  readonly id: string;
  readonly scope: 'shared' | 'personal';
  readonly owner_user_id: string | null;
  readonly title: string;
  readonly body: string;
  readonly shortcut: string | null;
  readonly updated_at: Date;
}

const QUICK_REPLY_COLUMNS = `id, scope, owner_user_id, title, body, shortcut, updated_at`;

/** Mẫu người dùng thấy: mẫu dùng chung của công ty + mẫu riêng của chính mình (chưa xoá). */
export async function listQuickReplies(db: Db, userId: string): Promise<QuickReplyRow[]> {
  const result = await db.query<QuickReplyRow>(
    `SELECT ${QUICK_REPLY_COLUMNS} FROM connect_schema.quick_replies
      WHERE deleted_at IS NULL AND (scope = 'shared' OR (scope = 'personal' AND owner_user_id = $1))
      ORDER BY (scope = 'personal') DESC, lower(title), created_at LIMIT 2000`,
    [userId],
  );
  return result.rows;
}

export async function quickReplyById(db: Db, id: string): Promise<QuickReplyRow | null> {
  const result = await db.query<QuickReplyRow>(`SELECT ${QUICK_REPLY_COLUMNS} FROM connect_schema.quick_replies WHERE id = $1 AND deleted_at IS NULL`, [id]);
  return result.rows[0] ?? null;
}

export async function countQuickReplies(db: Db, scope: 'shared' | 'personal', userId: string): Promise<number> {
  const result = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM connect_schema.quick_replies WHERE deleted_at IS NULL AND scope = $1 AND ($1 = 'shared' OR owner_user_id = $2)`,
    [scope, userId],
  );
  return result.rows[0]?.n ?? 0;
}

/** Lỗi trùng chỉ mục duy nhất (23505): trùng từ gõ tắt. */
export const isUniqueViolation = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
