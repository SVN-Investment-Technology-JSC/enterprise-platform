/**
 * Nhận diện lỗi "vượt hạn mức" (HTTP 402, `TENANT_LIMIT_EXCEEDED`) và "tính năng bị tắt" (HTTP 403,
 * `TENANT_FEATURE_DISABLED`) do máy chủ trả về, để hiện thông báo chung cho mọi màn hình.
 *
 * Hình dạng thân lỗi khớp `TenantLimitErrorBody` và `TenantFeatureErrorBody` trong `@enterprise-platform/contracts-tenancy`.
 * Mã được khai báo lại ở đây (thay vì import) để thư viện UI dùng chung không phụ thuộc gói hợp đồng.
 */

export const TENANT_LIMIT_BLOCKED_EVENT = 'ep-tenant-limit:blocked';

/** Trang tenant admin xem gói và hạn mức của công ty. */
export const TENANT_PLAN_PATH = '/plan';

export const TENANT_LIMIT_HINT = 'Liên hệ quản trị để nâng gói.';

export interface TenantLimitNotice {
  readonly kind: 'limit' | 'feature';
  readonly status: 402 | 403;
  readonly code: 'TENANT_LIMIT_EXCEEDED' | 'TENANT_FEATURE_DISABLED';
  /** Tiếng Việt, do máy chủ soạn; hiện nguyên văn. */
  readonly message: string;
  readonly resourceKey?: string;
  readonly featureKey?: string;
}

/**
 * Trả về thông tin lỗi nếu (trạng thái, thân) đúng là lỗi hạn mức/tính năng; ngược lại `null`.
 * Lỗi 403 thường (thiếu quyền) không có `code` này nên không bị nhận nhầm.
 */
export function parseTenantLimitError(status: number, body: unknown): TenantLimitNotice | null {
  if (status !== 402 && status !== 403) return null;
  if (typeof body !== 'object' || body === null) return null;
  const record = body as Record<string, unknown>;
  const message = typeof record.message === 'string' ? record.message.trim() : '';
  if (!message) return null;
  if (status === 402 && record.code === 'TENANT_LIMIT_EXCEEDED') {
    return {
      kind: 'limit',
      status: 402,
      code: 'TENANT_LIMIT_EXCEEDED',
      message,
      ...(typeof record.resourceKey === 'string' ? { resourceKey: record.resourceKey } : {}),
    };
  }
  if (status === 403 && record.code === 'TENANT_FEATURE_DISABLED') {
    return {
      kind: 'feature',
      status: 403,
      code: 'TENANT_FEATURE_DISABLED',
      message,
      ...(typeof record.featureKey === 'string' ? { featureKey: record.featureKey } : {}),
    };
  }
  return null;
}

export function tenantLimitToastTitle(notice: TenantLimitNotice): string {
  return notice.kind === 'limit' ? 'Đã hết hạn mức của gói' : 'Tính năng chưa được bật cho công ty';
}

/** Khoá để gộp các thông báo trùng (một form gửi lại nhiều lần chỉ hiện một thông báo). */
export function tenantLimitToastId(notice: TenantLimitNotice): string {
  return `tenant-limit:${notice.code}:${notice.resourceKey ?? notice.featureKey ?? ''}`;
}

/** Quản trị tenant mới được mở trang Gói & hạn mức. */
export function canOpenPlanPage(principal: unknown): boolean {
  if (typeof principal !== 'object' || principal === null) return false;
  const { kind, permissions } = principal as { kind?: unknown; permissions?: unknown };
  return kind === 'tenant-user' && Array.isArray(permissions) && permissions.includes('tenant.manage');
}

/**
 * Đọc thân phản hồi (trên bản sao, không đụng thân gốc mà màn hình còn đọc) và phát sự kiện nếu là lỗi hạn mức/tính năng.
 * Không bao giờ ném lỗi và không chặn luồng gọi.
 */
export async function reportTenantLimitResponse(response: Response): Promise<TenantLimitNotice | null> {
  try {
    if (response.status !== 402 && response.status !== 403) return null;
    if (typeof response.clone !== 'function') return null;
    const contentType = response.headers?.get?.('content-type') ?? '';
    if (contentType && !contentType.includes('json')) return null;
    const body: unknown = await response.clone().json();
    const notice = parseTenantLimitError(response.status, body);
    if (notice && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent<TenantLimitNotice>(TENANT_LIMIT_BLOCKED_EVENT, { detail: notice }));
    }
    return notice;
  } catch {
    return null;
  }
}
