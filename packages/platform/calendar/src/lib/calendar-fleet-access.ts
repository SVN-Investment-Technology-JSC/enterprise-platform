import { isTenantAdmin, tenantActionHeld, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';

/** Người giữ action (kể cả khi được bao hàm bởi action rộng hơn); quản trị tenant (vai trò hoặc `tenant.manage`) có đủ mọi quyền. */
export function held(principal: TenantUserPrincipal, action: string): boolean {
  return isTenantAdmin(principal.roles) || principal.permissions.includes('tenant.manage') || tenantActionHeld(principal.permissions, action);
}

/** Quản trị tenant: luôn duyệt và điều chỉnh được, không cần có tên trong danh sách. */
export function isFleetAdmin(principal: TenantUserPrincipal): boolean {
  return isTenantAdmin(principal.roles) || principal.permissions.includes('tenant.manage');
}

/** Hai danh sách người trong cài đặt luồng xe của Lịch biểu (mã người dùng, chữ thường). */
export interface FleetAccessConfig {
  readonly approverUserIds: readonly string[];
  readonly adjusterUserIds: readonly string[];
}

export interface FleetAccess {
  /** Duyệt, từ chối, trả lại, xem mọi đăng ký xe. */
  readonly approve: boolean;
  /** Điều chỉnh, huỷ, khôi phục chuyến đã duyệt và điều xe trực tiếp. */
  readonly adjust: boolean;
}

/**
 * Quyền duyệt và điều chỉnh của Điều xe, theo CẤU HÌNH của Lịch biểu (không theo vai trò hay quyền chung):
 * - quản trị tenant luôn có cả hai;
 * - người khác CHỈ có khi tên nằm trong danh sách tương ứng (người duyệt, người điều chỉnh);
 * - danh sách còn rỗng thì chỉ quản trị tenant làm được. Không còn dự phòng theo quyền cũ (`core.calendar.fleet.dispatch`,
 *   `core.calendar.settings` đều không tự duyệt hay điều chỉnh).
 * `config` null (chưa có bảng cấu hình, chưa chạy migration core 0053) cũng chỉ còn quản trị tenant.
 */
export function fleetAccess(principal: TenantUserPrincipal, config: FleetAccessConfig | null): FleetAccess {
  if (isFleetAdmin(principal)) return { approve: true, adjust: true };
  const self = principal.userId.toLowerCase();
  return {
    approve: (config?.approverUserIds ?? []).includes(self),
    adjust: (config?.adjusterUserIds ?? []).includes(self),
  };
}

/**
 * Người nhận thông báo (theo quyền) khi Lịch biểu chưa chọn người duyệt hoặc người điều chỉnh: chỉ quản trị tenant.
 * Bộ thông báo luôn tính vai trò quản trị tenant vào người giữ quyền, nên khoá này chỉ trúng họ.
 */
export const FLEET_ADMIN_NOTICE_PERMISSIONS: readonly string[] = ['tenant.manage'];
