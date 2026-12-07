import { sanitizeLoginThemeOverrides, type LoginThemeConfig, type LoginThemeOverrides } from '@enterprise-platform/contracts-identity';

/** Chỗ lưu giao diện đăng nhập chung (một dòng ở DB platform). Tách khỏi `BrandStore` để thử không cần DB. */
export interface LoginThemeStore {
  load(): Promise<LoginThemeConfig>;
  save(overrides: LoginThemeOverrides, userId: string): Promise<LoginThemeConfig>;
}

interface Queryable {
  query<T>(text: string, values?: unknown[]): Promise<{ readonly rows: T[] }>;
}

interface Row {
  readonly overrides: unknown;
  readonly updated_at: Date;
}

const toConfig = (row: Row | undefined): LoginThemeConfig =>
  row ? { overrides: sanitizeLoginThemeOverrides(row.overrides).value, updatedAt: row.updated_at.toISOString() } : { overrides: {}, updatedAt: null };

/** Dữ liệu cũ có khoá lạ hoặc giá trị sai thì lặng lẽ bỏ phần đó khi đọc. */
export class PgLoginThemeStore implements LoginThemeStore {
  constructor(private readonly pool: Queryable) {}

  async load(): Promise<LoginThemeConfig> {
    const result = await this.pool.query<Row>('SELECT overrides, updated_at FROM brand_schema.login_theme WHERE id');
    return toConfig(result.rows[0]);
  }

  async save(overrides: LoginThemeOverrides, userId: string): Promise<LoginThemeConfig> {
    const result = await this.pool.query<Row>(
      `INSERT INTO brand_schema.login_theme (id, overrides, updated_by, updated_at)
            VALUES (TRUE, $1::jsonb, $2, now())
       ON CONFLICT (id) DO UPDATE SET overrides = EXCLUDED.overrides, updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING overrides, updated_at`,
      [JSON.stringify(overrides), userId],
    );
    return toConfig(result.rows[0]);
  }
}
