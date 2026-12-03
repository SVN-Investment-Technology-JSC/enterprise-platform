import { sanitizeUiThemeOverrides, type UiThemeConfig, type UiThemeOverrides } from '@enterprise-platform/contracts-identity';
import type { PoolClient } from 'pg';

export type ThemeDb = Pick<PoolClient, 'query'>;

/** Cấu hình giao diện của công ty. Dữ liệu cũ có khoá lạ hoặc giá trị sai (token đã gỡ) thì lặng lẽ bỏ phần đó. */
export async function loadTheme(db: ThemeDb): Promise<UiThemeConfig> {
  const result = await db.query<{ overrides: unknown; updated_at: Date }>(`SELECT overrides, updated_at FROM core_schema.ui_theme WHERE id`);
  const row = result.rows[0];
  if (!row) return { overrides: {}, updatedAt: null };
  return { overrides: sanitizeUiThemeOverrides(row.overrides).value, updatedAt: row.updated_at.toISOString() };
}

/** Ghi thay toàn bộ cấu hình (một dòng duy nhất). */
export async function saveTheme(db: ThemeDb, overrides: UiThemeOverrides, userId: string): Promise<UiThemeConfig> {
  const result = await db.query<{ overrides: unknown; updated_at: Date }>(
    `INSERT INTO core_schema.ui_theme (id, overrides, updated_by, updated_at)
          VALUES (TRUE, $1::jsonb, $2, now())
     ON CONFLICT (id) DO UPDATE SET overrides = EXCLUDED.overrides, updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING overrides, updated_at`,
    [JSON.stringify(overrides), userId],
  );
  const row = result.rows[0];
  return { overrides: sanitizeUiThemeOverrides(row.overrides).value, updatedAt: row.updated_at.toISOString() };
}
