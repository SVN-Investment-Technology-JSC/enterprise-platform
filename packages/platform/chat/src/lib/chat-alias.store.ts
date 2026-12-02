import type { ChatContactAlias } from '@enterprise-platform/contracts-chat';
import type { ChatDb } from './chat.store.js';

/** Bảng tên gợi nhớ (migration core 0024) chưa có: lỗi `undefined_table` của Postgres. */
export function isMissingAliasTable(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '42P01';
}

/** Mọi tên gợi nhớ của một người. */
export async function listAliases(db: ChatDb, ownerId: string): Promise<ChatContactAlias[]> {
  const result = await db.query<{ target_user_id: string; alias: string }>(
    `SELECT target_user_id, alias FROM chat_schema.contact_aliases WHERE owner_id = $1 ORDER BY updated_at DESC`,
    [ownerId],
  );
  return result.rows.map((row) => ({ userId: row.target_user_id, alias: row.alias }));
}

export async function upsertAlias(db: ChatDb, ownerId: string, targetId: string, alias: string): Promise<void> {
  await db.query(
    `INSERT INTO chat_schema.contact_aliases (owner_id, target_user_id, alias) VALUES ($1, $2, $3)
     ON CONFLICT (owner_id, target_user_id) DO UPDATE SET alias = EXCLUDED.alias, updated_at = now()`,
    [ownerId, targetId, alias],
  );
}

export async function deleteAlias(db: ChatDb, ownerId: string, targetId: string): Promise<void> {
  await db.query(`DELETE FROM chat_schema.contact_aliases WHERE owner_id = $1 AND target_user_id = $2`, [ownerId, targetId]);
}
