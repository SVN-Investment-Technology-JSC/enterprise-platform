import { authFetch } from '@enterprise-platform/shared-ui';
import {
  hasLimitDefaultsShape,
  hasLimitsAdminViewShape,
  hasPlanDetailShape,
  hasSupportContactShape,
  hasTenantSupportContactViewShape,
  hasUsageOverviewShape,
  type ClearTenantOverridesResult,
  type CreateTenantLimitAddonRequest,
  type PlanDetail,
  type PlanModuleOption,
  type PlatformLimitDefaults,
  type PlatformSupportContact,
  type SavePlanRequest,
  type SetPlatformLimitDefaultsRequest,
  type SetPlatformSupportContactRequest,
  type SetTenantFeatureOverrideRequest,
  type SetTenantLimitOverrideRequest,
  type SetTenantLimitSettingsRequest,
  type SetTenantSubscriptionRequest,
  type TenantLimitsAdminView,
  type TenantSummary,
  type TenantSupportContactView,
  type UsageOverview,
} from '@enterprise-platform/contracts-tenancy';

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

/** Phản hồi sai hình dạng (thiếu trường bắt buộc) thì báo lỗi rõ ràng thay vì để giao diện sập khi đọc. */
function malformed(what: string): Error {
  return new Error(`Máy chủ trả dữ liệu không đúng định dạng (${what}). Hãy thử lại hoặc báo quản trị hệ thống.`);
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function json(method: 'PUT' | 'POST', body: unknown): RequestInit {
  return { method, body: JSON.stringify(body) };
}

const tenantPath = (tenantId: string) => `/tenants/${encodeURIComponent(tenantId)}`;

/** Kiểm tra các trường giao diện đọc trực tiếp của `TenantLimitsAdminView`. */
export function assertLimitsView(view: unknown): TenantLimitsAdminView {
  if (!hasLimitsAdminViewShape(view)) throw malformed('hạn mức của tenant');
  return view;
}

export async function fetchTenantLimits(tenantId: string): Promise<TenantLimitsAdminView> {
  return assertLimitsView(await request<unknown>(`${tenantPath(tenantId)}/limits`, undefined, 'Không tải được hạn mức của tenant.'));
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

export function putTenantSubscription(tenantId: string, body: SetTenantSubscriptionRequest): Promise<TenantLimitsAdminView> {
  return request(`${tenantPath(tenantId)}/subscription`, json('PUT', body), 'Không lưu được gói dịch vụ.');
}

function assertPlan(plan: unknown): PlanDetail {
  if (!hasPlanDetailShape(plan)) throw malformed('gói dịch vụ');
  return plan;
}

/** `GET /plans` trả `{ plans: PlanDetail[] }`. */
export async function fetchPlans(): Promise<PlanDetail[]> {
  const payload = await request<{ plans?: PlanDetail[] }>('/plans', undefined, 'Không tải được danh sách gói.');
  if (!isObject(payload) || !Array.isArray(payload.plans)) throw malformed('danh sách gói');
  return payload.plans.map(assertPlan);
}

/** `POST /plans` và `PUT /plans/:planId` trả `{ plan: PlanDetail }`; trả về gói đã lưu. */
export async function savePlan(planId: string | null, body: SavePlanRequest): Promise<PlanDetail> {
  const payload = await request<{ plan?: PlanDetail }>(
    planId ? `/plans/${encodeURIComponent(planId)}` : '/plans',
    json(planId ? 'PUT' : 'POST', body),
    'Không lưu được gói dịch vụ.',
  );
  if (!isObject(payload) || !isObject(payload.plan)) throw malformed('gói đã lưu');
  return assertPlan(payload.plan);
}

function assertContact(payload: unknown): PlatformSupportContact {
  if (!hasSupportContactShape(payload)) throw malformed('thông tin liên hệ');
  return payload;
}

export async function fetchSupportContact(): Promise<PlatformSupportContact> {
  return assertContact(await request<unknown>('/platform-settings/support-contact', undefined, 'Không tải được thông tin liên hệ.'));
}

export async function saveSupportContact(body: SetPlatformSupportContactRequest): Promise<PlatformSupportContact> {
  return assertContact(await request<unknown>('/platform-settings/support-contact', json('PUT', body), 'Không lưu được thông tin liên hệ.'));
}

function assertDefaults(payload: unknown): PlatformLimitDefaults {
  if (!hasLimitDefaultsShape(payload)) throw malformed('mặc định hệ thống');
  return payload;
}

export async function fetchSystemDefaults(): Promise<PlatformLimitDefaults> {
  return assertDefaults(await request<unknown>('/limits/defaults', undefined, 'Không tải được mặc định hệ thống.'));
}

export async function saveSystemDefaults(body: SetPlatformLimitDefaultsRequest): Promise<PlatformLimitDefaults> {
  return assertDefaults(await request<unknown>('/limits/defaults', json('PUT', body), 'Không lưu được mặc định hệ thống.'));
}

/** `PUT /tenants/:id/limit-settings` (sửa từng phần) trả lại `TenantLimitsAdminView`. Không có GET riêng: đọc từ `fetchTenantLimits`. */
export async function saveTenantSettings(tenantId: string, body: SetTenantLimitSettingsRequest): Promise<TenantLimitsAdminView> {
  return assertLimitsView(await request<unknown>(`${tenantPath(tenantId)}/limit-settings`, json('PUT', body), 'Không lưu được cài đặt gói.'));
}

function assertTenantContact(payload: unknown): TenantSupportContactView {
  if (!hasTenantSupportContactViewShape(payload)) throw malformed('liên hệ riêng của tenant');
  return payload;
}

export async function saveTenantContact(tenantId: string, body: SetPlatformSupportContactRequest): Promise<TenantSupportContactView> {
  return assertTenantContact(
    await request<unknown>(`${tenantPath(tenantId)}/support-contact`, json('PUT', body), 'Không lưu được liên hệ riêng.'),
  );
}

export async function deleteTenantContact(tenantId: string): Promise<TenantSupportContactView> {
  return assertTenantContact(
    await request<unknown>(`${tenantPath(tenantId)}/support-contact`, { method: 'DELETE' }, 'Không bỏ được liên hệ riêng.'),
  );
}

/** `DELETE /tenants/:id/overrides`: xoá mọi ghi đè hạn mức và tính năng của tenant trong một lần. */
export function clearTenantOverrides(tenantId: string): Promise<ClearTenantOverridesResult> {
  return request(`${tenantPath(tenantId)}/overrides`, { method: 'DELETE' }, 'Không đặt lại được theo gói.');
}

export async function fetchUsageOverview(month: string): Promise<UsageOverview> {
  const payload = await request<unknown>(`/usage-overview?month=${encodeURIComponent(month)}`, undefined, 'Không tải được số liệu tổng hợp.');
  if (!hasUsageOverviewShape(payload)) throw malformed('số liệu tổng hợp');
  return payload;
}

/** Phân hệ đang hoạt động trong registry để chọn cho gói: `GET /plans/modules` trả `{ modules: PlanModuleOption[] }`. */
export type ModuleOption = PlanModuleOption;

export async function fetchModuleRegistry(): Promise<ModuleOption[]> {
  const payload = await request<{ modules?: PlanModuleOption[] }>('/plans/modules', undefined, 'Không tải được danh sách phân hệ.');
  if (!isObject(payload) || !Array.isArray(payload.modules)) throw malformed('danh sách phân hệ');
  return payload.modules;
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
  const payload = await request<{ tenants?: TenantSummary[] }>('/tenants', undefined, 'Không tải được danh sách tenant.');
  if (!isObject(payload) || !Array.isArray(payload.tenants)) throw malformed('danh sách tenant');
  const tenants = payload.tenants;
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
