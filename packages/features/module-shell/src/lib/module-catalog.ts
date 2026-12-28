'use client';

import { authFetch } from '@enterprise-platform/shared-ui';
import { expandTenantActions, isTenantAdmin } from '@enterprise-platform/contracts-identity';
import { withCoreApps } from './core-apps';
import { isLauncherOnlyModule } from './launcher-only-modules';
import type { LauncherModule } from './module-launcher';

/**
 * Danh mục phân hệ dùng chung cho mọi nút chuyển trên trang và cho Trợ lý thao tác màn hình, nhớ trong phiên (sessionStorage): mở menu là có ngay danh
 * sách cũ, đồng thời tải lại ngầm nếu bản nhớ đã quá `CATALOG_FRESH_MS`. Danh mục ít khi đổi (bật/tắt phân hệ).
 * Giữ cả phân hệ chưa kích hoạt (menu hiện mờ), chỉ bỏ phân hệ chỉ mở từ nút riêng (trợ lý, chat). Ứng dụng lõi
 * (Lịch biểu, Báo cáo) được nối vào cuối rồi lọc theo quyền của người dùng khi hiện.
 */
const CATALOG_KEY = 'module-switcher.catalog.v2';
export const CATALOG_FRESH_MS = 5 * 60_000;
let catalogRequest: Promise<readonly LauncherModule[]> | undefined;

export function readCachedCatalog(): { readonly at: number; readonly modules: readonly LauncherModule[] } | undefined {
  try {
    const raw = window.sessionStorage.getItem(CATALOG_KEY);
    const parsed = raw ? (JSON.parse(raw) as { at?: unknown; modules?: unknown }) : undefined;
    return parsed && typeof parsed.at === 'number' && Array.isArray(parsed.modules)
      ? { at: parsed.at, modules: withCoreApps(parsed.modules as LauncherModule[]) }
      : undefined;
  } catch {
    return undefined;
  }
}

export function loadCatalog(): Promise<readonly LauncherModule[]> {
  catalogRequest ??= authFetch('/api/platform/v1/modules/catalog', { cache: 'no-store' })
    .then(async (response) => {
      if (!response.ok) throw new Error(String(response.status));
      const payload = (await response.json()) as { modules: LauncherModule[] };
      const modules = withCoreApps(payload.modules.filter((m) => !isLauncherOnlyModule(m.key)));
      try {
        window.sessionStorage.setItem(CATALOG_KEY, JSON.stringify({ at: Date.now(), modules }));
      } catch {
        /* bộ nhớ trình duyệt bị chặn: chỉ giữ trong trang này */
      }
      return modules;
    })
    .finally(() => {
      catalogRequest = undefined;
    });
  return catalogRequest;
}

/**
 * Ứng dụng lõi chỉ hiện cho người có quyền xem (cùng luật với thanh bên của Trang chủ: quản trị tenant luôn thấy, còn lại
 * cần `requiredAction`). Quyền lấy từ `/me`, tải một lần mỗi trang; chưa có hoặc lỗi thì ẩn ứng dụng lõi (trang vẫn tự
 * chặn ở server nên ẩn nhầm chỉ làm mất lối tắt, không mở quyền).
 */
export type CoreAppAccess = (requiredAction: string) => boolean;
export const NO_ACCESS: CoreAppAccess = () => false;
let accessRequest: Promise<CoreAppAccess> | undefined;

export function loadCoreAppAccess(): Promise<CoreAppAccess> {
  accessRequest ??= authFetch('/api/auth/v1/me', { cache: 'no-store' })
    .then(async (response) => {
      if (!response.ok) throw new Error(String(response.status));
      const me = (await response.json()) as { kind?: string; roles?: readonly string[]; permissions?: readonly string[] };
      if (me.kind === 'platform-admin') return NO_ACCESS;
      const permissions = me.permissions ?? [];
      const manage = isTenantAdmin(me.roles) || permissions.includes('tenant.manage');
      const held = expandTenantActions(permissions);
      return (requiredAction: string) => manage || held.includes(requiredAction);
    })
    .finally(() => {
      accessRequest = undefined;
    });
  return accessRequest;
}
