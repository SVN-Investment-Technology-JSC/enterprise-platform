import { sanitizeHomeHeroOverrides, type HomeHeroOverrides } from '@enterprise-platform/contracts-identity';
import type { PoolClient } from 'pg';

export type HomeHeroDb = Pick<PoolClient, 'query'>;

export interface HomeHeroRows {
  readonly company: HomeHeroOverrides;
  readonly user: HomeHeroOverrides;
  readonly updatedAt: string | null;
}

/** Đọc mặc định công ty và tuỳ chỉnh của người dùng. Dữ liệu cũ có khoá lạ hoặc giá trị sai thì lặng lẽ bỏ phần đó. */
export async function loadHomeHero(db: HomeHeroDb, userId: string): Promise<HomeHeroRows> {
  const result = await db.query<{ scope_key: string; settings: unknown; updated_at: Date }>(
    `SELECT scope_key, settings, updated_at FROM core_schema.home_hero_prefs WHERE scope_key = 'company' OR scope_key = $1`,
    [`user:${userId}`],
  );
  let company: HomeHeroOverrides = {};
  let user: HomeHeroOverrides = {};
  let latest: Date | null = null;
  for (const row of result.rows) {
    const value = sanitizeHomeHeroOverrides(row.settings).value;
    if (row.scope_key === 'company') company = value;
    else user = value;
    if (!latest || row.updated_at > latest) latest = row.updated_at;
  }
  return { company, user, updatedAt: latest ? latest.toISOString() : null };
}

/** Ghi thay toàn bộ tuỳ chỉnh của một phạm vi; `{}` thì xoá dòng (về mặc định). `userId` rỗng là mặc định công ty. */
export async function saveHomeHero(db: HomeHeroDb, scopeUserId: string | null, settings: HomeHeroOverrides, actorId: string): Promise<void> {
  const scopeKey = scopeUserId ? `user:${scopeUserId}` : 'company';
  if (Object.keys(settings).length === 0) {
    await db.query(`DELETE FROM core_schema.home_hero_prefs WHERE scope_key = $1`, [scopeKey]);
    return;
  }
  await db.query(
    `INSERT INTO core_schema.home_hero_prefs (scope_key, user_id, settings, updated_by, updated_at)
          VALUES ($1, $2, $3::jsonb, $4, now())
     ON CONFLICT (scope_key) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [scopeKey, scopeUserId, JSON.stringify(settings), actorId],
  );
}
