import { authFetch } from '@enterprise-platform/shared-ui';
import type {
  CreateTenantLimitAddonRequest,
  PlanDetail,
  SavePlanRequest,
  SetTenantFeatureOverrideRequest,
  SetTenantLimitOverrideRequest,
  SetTenantSubscriptionRequest,
  TenantLimitsAdminView,
} from '@enterprise-platform/contracts-tenancy';
import type { PlatformSupportContact, SetPlatformSupportContactRequest } from './support-contact-model';
import type { UsageOverview } from './usage-overview-model';
import type {
  SaveSystemLimitDefaultsRequest,
  SystemLimitDefaults,
  TenantContactView,
  TenantPlanSettings,
  TenantPlanSettingsView,
} from './tenant-settings-model';

/**
 * Gọi API super admin cho hạn mức, tính năng và gói dịch vụ (tiền tố `/api/platform/v1`). `authFetch` tự gắn CSRF
 * (`ep_csrf`) và làm mới phiên khi gặp 401. Lỗi trả về ném `Error` với đúng `message` của máy chủ.
 */
const BASE = '/api/platform/v1';

interface ErrorPayload {
  readonly message?: string | readonly string[];
}

/** Lấy câu thông báo từ thân lỗi (chuỗi hoặc mảng chuỗi của validation), không có thì dùng `fallback`. */
export function errorMessageOf(payload: unknown, fallback: string): string {
  const message = (payload as ErrorPayload | null | undefined)?.message;
  if (Array.isArray(message)) return message.join(' ');
  return typeof message === 'string' && message.trim() !== '' ? message : fallback;
}

async function request<T>(path: string, init: RequestInit | undefined, fallback: string): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(`${BASE}${path}`, {
      ...init,
      cache: 'no-store',
      headers: init?.body ? { 'content-type': 'application/json', ...init.headers } : init?.headers,
    });
  } catch {
    throw new Error('Mất kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(errorMessageOf(payload, fallback));
  return payload as T;
}

function json(method: 'PUT' | 'POST', body: unknown): RequestInit {
  return { method, body: JSON.stringify(body) };
}

const tenantPath = (tenantId: string) => `/tenants/${encodeURIComponent(tenantId)}`;

export function fetchTenantLimits(tenantId: string): Promise<TenantLimitsAdminView> {
  return request(`${tenantPath(tenantId)}/limits`, undefined, 'Không tải được hạn mức của tenant.');
}

export function putTenantLimit(
  tenantId: string,
  resourceKey: string,
  body: SetTenantLimitOverrideRequest,
): Promise<unknown> {
  return request(
    `${tenantPath(tenantId)}/limits/${encodeURIComponent(resourceKey)}`,
    json('PUT', body),
    'Không lưu được hạn mức.',
  );
}

export function deleteTenantLimit(tenantId: string, resourceKey: string): Promise<unknown> {
  return request(
    `${tenantPath(tenantId)}/limits/${encodeURIComponent(resourceKey)}`,
    { method: 'DELETE' },
    'Không bỏ được ghi đè hạn mức.',
  );
}

export function putTenantFeature(
  tenantId: string,
  featureKey: string,
  body: SetTenantFeatureOverrideRequest,
): Promise<unknown> {
  return request(
    `${tenantPath(tenantId)}/features/${encodeURIComponent(featureKey)}`,
    json('PUT', body),
    'Không lưu được tính năng.',
  );
}

export function deleteTenantFeature(tenantId: string, featureKey: string): Promise<unknown> {
  return request(
    `${tenantPath(tenantId)}/features/${encodeURIComponent(featureKey)}`,
    { method: 'DELETE' },
    'Không bỏ được ghi đè tính năng.',
  );
}

export function createTenantAddon(tenantId: string, body: CreateTenantLimitAddonRequest): Promise<unknown> {
  return request(`${tenantPath(tenantId)}/limit-addons`, json('POST', body), 'Không thêm được gói mua thêm.');
}

export function deleteTenantAddon(tenantId: string, addonId: string): Promise<unknown> {
  return request(
    `${tenantPath(tenantId)}/limit-addons/${encodeURIComponent(addonId)}`,
    { method: 'DELETE' },
    'Không gỡ được gói mua thêm.',
  );
}

export function putTenantSubscription(tenantId: string, body: SetTenantSubscriptionRequest): Promise<unknown> {
  return request(`${tenantPath(tenantId)}/subscription`, json('PUT', body), 'Không lưu được gói dịch vụ.');
}

/** `GET /plans` có thể trả mảng trực tiếp hoặc `{ plans: [...] }`; chấp nhận cả hai. */
export async function fetchPlans(): Promise<PlanDetail[]> {
  const payload = await request<PlanDetail[] | { plans?: PlanDetail[] }>('/plans', undefined, 'Không tải được danh sách gói.');
  if (Array.isArray(payload)) return payload;
  return Array.isArray(payload?.plans) ? payload.plans : [];
}

/** `POST/PUT` trả `PlanDetail` (hoặc `{ plan }`); trả về gói đã lưu. */
export async function savePlan(planId: string | null, body: SavePlanRequest): Promise<PlanDetail> {
  const payload = await request<PlanDetail | { plan?: PlanDetail }>(
    planId ? `/plans/${encodeURIComponent(planId)}` : '/plans',
    json(planId ? 'PUT' : 'POST', body),
    'Không lưu được gói dịch vụ.',
  );
  return 'plan' in (payload as object) && (payload as { plan?: PlanDetail }).plan
    ? (payload as { plan: PlanDetail }).plan
    : (payload as PlanDetail);
}

export function fetchSupportContact(): Promise<PlatformSupportContact> {
  return request('/platform-settings/support-contact', undefined, 'Không tải được thông tin liên hệ.');
}

export function saveSupportContact(body: SetPlatformSupportContactRequest): Promise<PlatformSupportContact> {
  return request('/platform-settings/support-contact', json('PUT', body), 'Không lưu được thông tin liên hệ.');
}

/* Giả định đường dẫn theo yêu cầu của chủ sản phẩm; đổi tại đây khi backend chốt. */

export function fetchSystemDefaults(): Promise<SystemLimitDefaults> {
  return request('/limits/defaults', undefined, 'Không tải được mặc định hệ thống.');
}

export function saveSystemDefaults(body: SaveSystemLimitDefaultsRequest): Promise<SystemLimitDefaults> {
  return request('/limits/defaults', json('PUT', body), 'Không lưu được mặc định hệ thống.');
}

export function fetchTenantSettings(tenantId: string): Promise<TenantPlanSettingsView> {
  return request(`${tenantPath(tenantId)}/plan-settings`, undefined, 'Không tải được cài đặt gói của tenant.');
}

export function saveTenantSettings(tenantId: string, body: TenantPlanSettings): Promise<TenantPlanSettingsView> {
  return request(`${tenantPath(tenantId)}/plan-settings`, json('PUT', body), 'Không lưu được cài đặt gói.');
}

export function fetchTenantContact(tenantId: string): Promise<TenantContactView> {
  return request(`${tenantPath(tenantId)}/support-contact`, undefined, 'Không tải được liên hệ riêng của tenant.');
}

export function saveTenantContact(tenantId: string, body: SetPlatformSupportContactRequest): Promise<TenantContactView> {
  return request(`${tenantPath(tenantId)}/support-contact`, json('PUT', body), 'Không lưu được liên hệ riêng.');
}

export function deleteTenantContact(tenantId: string): Promise<unknown> {
  return request(`${tenantPath(tenantId)}/support-contact`, { method: 'DELETE' }, 'Không bỏ được liên hệ riêng.');
}

export function fetchUsageOverview(month: string): Promise<UsageOverview> {
  return request(`/usage-overview?month=${encodeURIComponent(month)}`, undefined, 'Không tải được số liệu tổng hợp.');
}
