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
 * - danh sách đã có ít nhất một người thì CHỈ người trong danh sách (không phải ai quản lý cũng duyệt được);
 * - danh sách còn rỗng (công ty chưa cấu hình) thì dự phòng như trước: người giữ khoá `core.calendar.fleet.dispatch` hoặc `core.calendar.settings`,
 *   để không khoá chức năng của công ty đang dùng.
 * `config` null là chưa có bảng cấu hình (chưa chạy migration core 0053): dự phòng hoàn toàn.
 */
export function fleetAccess(principal: TenantUserPrincipal, config: FleetAccessConfig | null): FleetAccess {
  if (isFleetAdmin(principal)) return { approve: true, adjust: true };
  const self = principal.userId.toLowerCase();
  const legacy = held(principal, 'core.calendar.fleet.dispatch') || held(principal, 'core.calendar.settings');
  const approvers = config?.approverUserIds ?? [];
  const adjusters = config?.adjusterUserIds ?? [];
  return {
    approve: approvers.length > 0 ? approvers.includes(self) : legacy,
    adjust: adjusters.length > 0 ? adjusters.includes(self) : legacy,
  };
}

/** Quyền dự phòng nhận thông báo khi chưa chọn người duyệt (hoặc người điều chỉnh): như hành vi cũ. */
export const LEGACY_FLEET_NOTICE_PERMISSIONS: readonly string[] = ['core.calendar.fleet.dispatch', 'core.calendar.settings'];
