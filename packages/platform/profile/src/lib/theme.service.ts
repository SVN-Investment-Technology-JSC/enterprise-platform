import {
  isTenantAdmin,
  sanitizeUiThemeOverrides,
  type TenantUserPrincipal,
  withUiThemeCss,
  type UiThemeResponse,
} from '@enterprise-platform/contracts-identity';
import type { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { loadTheme, saveTheme } from './theme.store.js';

/** Giao diện dùng chung của công ty: ai đăng nhập cũng đọc được, chỉ quản trị tenant mới đổi. */
export class ThemeService {
  constructor(private readonly access: Pick<TenantCoreAccess, 'pool' | 'transaction'>) {}

  async get(principal: TenantUserPrincipal): Promise<UiThemeResponse> {
    return withUiThemeCss(await loadTheme(await this.access.pool(principal.tenantId)));
  }

  /** Thay toàn bộ cấu hình; `{}` là đặt lại mặc định. Giá trị sai thì từ chối cả lượt (không ghi một phần). */
  async save(principal: TenantUserPrincipal, input: unknown): Promise<UiThemeResponse> {
    if (!isTenantAdmin(principal.roles) && !principal.permissions.includes('tenant.manage')) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Chỉ quản trị viên được đổi giao diện của công ty.' });
    }
    const body = input && typeof input === 'object' ? (input as { overrides?: unknown }).overrides : undefined;
    const { value, errors } = sanitizeUiThemeOverrides(body ?? {});
    if (errors.length > 0) throw new BadRequestException({ code: 'INVALID_THEME', message: errors[0], errors });
    return withUiThemeCss(await this.access.transaction(principal.tenantId, (db) => saveTheme(db, value, principal.userId)));
  }
}
