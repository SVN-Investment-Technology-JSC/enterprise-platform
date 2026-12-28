import type { ConnectPortalTheme } from '@enterprise-platform/contracts-connect';
import { sanitizeUiThemeOverrides, uiThemeCss } from '@enterprise-platform/contracts-identity';

/**
 * Giao diện của doanh nghiệp cho phía KHÁCH (cổng web, app khách): đọc đúng cấu hình "Giao diện" của công ty trong ERP (`core_schema.ui_theme` ở DB tenant, cùng
 * nguồn với màn nhân viên `GET /api/platform/v1/theme`) rồi dựng CSS bằng `uiThemeCss()` (chỉ biến công ty đã đổi; vắng = mặc định ERP).
 * Đọc lỗi (DB tenant chưa có bảng, dữ liệu hỏng…) thì trả giao diện rỗng: cổng khách vẫn chạy với mặc định ERP.
 */
export const EMPTY_PORTAL_THEME: ConnectPortalTheme = { vars: {}, fonts: [], flags: [] };

export type ThemeQuery = { query<R extends object = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[] }> };

export async function loadPortalTheme(db: ThemeQuery): Promise<ConnectPortalTheme> {
  try {
    const row = (await db.query<{ overrides: unknown }>(`SELECT overrides FROM core_schema.ui_theme WHERE id`)).rows[0];
    if (!row) return EMPTY_PORTAL_THEME;
    const css = uiThemeCss(sanitizeUiThemeOverrides(row.overrides).value);
    return { vars: css.vars, fonts: css.fonts, flags: css.flags };
  } catch {
    return EMPTY_PORTAL_THEME;
  }
}

/** Màu nhấn của công ty (`--ept-accent`) để tô ô logo ở danh sách doanh nghiệp; null = mặc định ERP. */
export function themeAccent(theme: ConnectPortalTheme): string | null {
  const value = theme.vars['--ept-accent'];
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}

/**
 * Bộ nhớ đệm theo doanh nghiệp (mặc định 60 giây): trang mời, `account/me` (danh sách doanh nghiệp) gọi nhiều lần mà giao diện công ty hiếm khi đổi.
 * Hai lời gọi cùng lúc dùng chung một lần đọc. Công ty đổi giao diện trong ERP thì phía khách thấy sau tối đa một chu kỳ.
 */
export class PortalThemeCache {
  private readonly entries = new Map<string, { readonly until: number; readonly value: Promise<ConnectPortalTheme> }>();

  constructor(
    private readonly ttlMs = 60_000,
    private readonly now: () => number = Date.now,
    private readonly maxEntries = 500,
  ) {}

  get(tenantId: string, db: () => Promise<ThemeQuery>): Promise<ConnectPortalTheme> {
    const at = this.now();
    const hit = this.entries.get(tenantId);
    if (hit && hit.until > at) return hit.value;
    const value = db().then(loadPortalTheme, () => EMPTY_PORTAL_THEME);
    if (this.entries.size >= this.maxEntries) this.entries.clear();
    this.entries.set(tenantId, { until: at + this.ttlMs, value });
    return value;
  }
}
