/**
 * Kiểm hình dạng (runtime) của các phản hồi hạn mức mà giao diện đọc trực tiếp. Giao diện gọi trước khi dùng để phản hồi
 * thiếu trường hiện thông báo lỗi trong trang thay vì sập; test tích hợp của backend gọi cùng các hàm này trên JSON thật để
 * hai phía không lệch nhau. Chỉ kiểm các trường bắt buộc giao diện đọc, không kiểm sâu từng phần tử.
 */
import type {
  PlanDetail,
  PlatformLimitDefaults,
  PlatformSupportContact,
  TenantLimitsAdminView,
  TenantOwnLimitsView,
  TenantSupportContactView,
  UsageOverview,
} from './tenant-limits-catalog.js';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function hasLimitsAdminViewShape(value: unknown): value is TenantLimitsAdminView {
  return (
    isObject(value) &&
    typeof value.tenantId === 'string' &&
    isObject(value.subscription) &&
    typeof value.warnPercent === 'number' &&
    typeof value.onTrialExpired === 'string' &&
    isObject(value.settingsOverride) &&
    isObject(value.supportContact) &&
    isObject(value.estimate) &&
    Array.isArray(value.resources) &&
    Array.isArray(value.features) &&
    Array.isArray(value.addons)
  );
}

export function hasPlanDetailShape(value: unknown): value is PlanDetail {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.key === 'string' &&
    typeof value.name === 'string' &&
    Array.isArray(value.limits) &&
    Array.isArray(value.features) &&
    Array.isArray(value.modules) &&
    typeof value.tenantCount === 'number'
  );
}

export function hasLimitDefaultsShape(value: unknown): value is PlatformLimitDefaults {
  return isObject(value) && Array.isArray(value.resources) && Array.isArray(value.features) && isObject(value.settings) && typeof value.settings.warnPercent === 'number';
}

export function hasSupportContactShape(value: unknown): value is PlatformSupportContact {
  return isObject(value) && 'phone' in value && 'email' in value;
}

export function hasTenantSupportContactViewShape(value: unknown): value is TenantSupportContactView {
  return isObject(value) && 'override' in value && hasSupportContactShape(value.effective);
}

export function hasUsageOverviewShape(value: unknown): value is UsageOverview {
  return isObject(value) && typeof value.periodKey === 'string' && Array.isArray(value.tenants);
}

export function hasOwnLimitsShape(value: unknown): value is TenantOwnLimitsView {
  return isObject(value) && Array.isArray(value.resources) && Array.isArray(value.features) && isObject(value.contact) && typeof value.warnPercent === 'number';
}
