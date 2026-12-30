import type { Pool, QueryResultRow } from 'pg';
import { WorkspaceSchemaNotReadyError } from '../domain/workspace.error.js';
import type { StoredUserSetting, WorkspaceUserSettingsStore } from '../application/workspace-user-settings.port.js';

type Row = QueryResultRow & { value: unknown; updated_at: Date | string };

const map = (row: Row): StoredUserSetting => ({
  value: row.value,
  updatedAt: row.updated_at instanceof Date ? row.updated_at : new Date(String(row.updated_at)),
});

/** Bảng chưa có (migration 0054 chưa chạy ở tenant này): báo "đang khởi tạo" thay vì lỗi 500. */
async function guard<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if ((error as { code?: string } | null)?.code === '42P01') throw new WorkspaceSchemaNotReadyError();
    throw error;
  }
}

/** Kho `workspace_schema.user_settings`; tách khỏi `PostgresWorkspaceStore` để không đụng code cũ. */
export class PostgresWorkspaceUserSettingsStore implements WorkspaceUserSettingsStore {
  constructor(private readonly poolFor: (tenantId: string) => Promise<Pool>) {}

  async get(tenantId: string, userId: string, key: string): Promise<StoredUserSetting | undefined> {
    const pool = await this.poolFor(tenantId);
    return guard(async () => {
      const result = await pool.query<Row>(
        `SELECT value, updated_at FROM workspace_schema.user_settings WHERE user_id = $1 AND setting_key = $2`,
        [userId, key],
      );
      return result.rows[0] ? map(result.rows[0]) : undefined;
    });
  }

  async put(tenantId: string, userId: string, key: string, value: unknown): Promise<StoredUserSetting> {
    const pool = await this.poolFor(tenantId);
    return guard(async () => {
      const result = await pool.query<Row>(
        `INSERT INTO workspace_schema.user_settings (user_id, setting_key, value, updated_at)
         VALUES ($1, $2, $3::jsonb, now())
         ON CONFLICT (user_id, setting_key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
         RETURNING value, updated_at`,
        [userId, key, JSON.stringify(value)],
      );
      return map(result.rows[0] as Row);
    });
  }
}
