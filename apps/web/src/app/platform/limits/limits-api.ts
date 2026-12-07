import { authFetch } from '@enterprise-platform/shared-ui';
import type {
  CreateTenantLimitAddonRequest,
  SetTenantFeatureOverrideRequest,
  SetTenantLimitOverrideRequest,
  TenantLimitsAdminView,
  TenantSummary,
  TenantModuleEntitlement,
  TenantEntitlementOverview,
} from '@enterprise-platform/contracts-tenancy';
import type { PlanWithModules, SavePlanRequestWithModules, SetTenantSubscriptionWithModules } from './limits-model';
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

export function putTenantSubscription(tenantId: string, body: SetTenantSubscriptionWithModules): Promise<unknown> {
  return request(`${tenantPath(tenantId)}/subscription`, json('PUT', body), 'Không lưu được gói dịch vụ.');
}

/** `GET /plans` có thể trả mảng trực tiếp hoặc `{ plans: [...] }`; chấp nhận cả hai. */
export async function fetchPlans(): Promise<PlanWithModules[]> {
  const payload = await request<PlanWithModules[] | { plans?: PlanWithModules[] }>('/plans', undefined, 'Không tải được danh sách gói.');
  if (Array.isArray(payload)) return payload;
  return Array.isArray(payload?.plans) ? payload.plans : [];
}

/** `POST/PUT` trả `PlanDetail` (hoặc `{ plan }`); trả về gói đã lưu. */
export async function savePlan(planId: string | null, body: SavePlanRequestWithModules): Promise<PlanWithModules> {
  const payload = await request<PlanWithModules | { plan?: PlanWithModules }>(
    planId ? `/plans/${encodeURIComponent(planId)}` : '/plans',
    json(planId ? 'PUT' : 'POST', body),
    'Không lưu được gói dịch vụ.',
  );
  return 'plan' in (payload as object) && (payload as { plan?: PlanWithModules }).plan
    ? (payload as { plan: PlanWithModules }).plan
    : (payload as PlanWithModules);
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

/** Phân hệ của hệ thống (tên, mô tả, icon), cùng nguồn với trang quản lý module của tenant. */
export interface ModuleOption {
  readonly key: string;
  readonly name: string;
  readonly description: string;
}

/**
 * Danh sách phân hệ thật của hệ thống. Ưu tiên `GET /modules` (registry, backend chưa có thì 404); không có thì lấy từ
 * trang quản lý module của tenant đầu tiên (`GET /tenants/:id/modules` luôn liệt kê đủ phân hệ của hệ thống).
 */
export async function fetchModuleRegistry(): Promise<ModuleOption[]> {
  const toOption = (module: Pick<TenantModuleEntitlement, 'key' | 'name' | 'description'>): ModuleOption => ({
    key: module.key,
    name: module.name,
    description: module.description ?? '',
  });
  try {
    const payload = await request<{ modules?: TenantModuleEntitlement[] } | TenantModuleEntitlement[]>('/modules', undefined, '');
    const list = Array.isArray(payload) ? payload : payload.modules;
    if (Array.isArray(list) && list.length > 0) return list.map(toOption);
  } catch {
    // Chưa có registry: dùng nguồn dự phòng bên dưới.
  }
  const tenants = await request<{ tenants?: TenantSummary[] }>('/tenants', undefined, 'Không tải được danh sách phân hệ.');
  const first = tenants.tenants?.[0];
  if (!first) return [];
  const overview = await request<TenantEntitlementOverview>(`${tenantPath(first.id)}/modules`, undefined, 'Không tải được danh sách phân hệ.');
  return overview.modules.map(toOption);
}

export interface PlanTenantView {
  readonly id: string;
  readonly name: string;
  readonly view: TenantLimitsAdminView;
}

/**
 * Tenant đang dùng một gói (kèm hạn mức và mức dùng) để tính ảnh hưởng khi sửa gói. Chưa có API riêng nên đọc danh sách
 * tenant rồi xem hạn mức từng tenant (song song, tối đa 4 yêu cầu cùng lúc).
 */
export async function fetchPlanTenants(planKey: string): Promise<PlanTenantView[]> {
  const { tenants = [] } = await request<{ tenants?: TenantSummary[] }>('/tenants', undefined, 'Không tải được danh sách tenant.');
  const result: PlanTenantView[] = [];
  let next = 0;
  const worker = async () => {
    while (next < tenants.length) {
      const tenant = tenants[next++];
      try {
        const view = await fetchTenantLimits(tenant.id);
        if (view.subscription.planKey === planKey) result.push({ id: tenant.id, name: tenant.name, view });
      } catch {
        // Tenant chưa cấp phân hệ hoặc lỗi riêng: bỏ qua, không làm hỏng cả danh sách.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, tenants.length) }, worker));
  return result.sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}
