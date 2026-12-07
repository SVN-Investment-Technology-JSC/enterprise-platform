import { hasOwnLimitsShape, type TenantOwnLimitsView } from '@enterprise-platform/contracts-tenancy';
import { authFetch } from '@enterprise-platform/shared-ui';

export const OWN_LIMITS_URL = '/api/platform/v1/tenant/limits';
/** Cache ngắn: dải cảnh báo ở Trang chủ và trang Gói & hạn mức dùng chung một lần tải. */
export const OWN_LIMITS_TTL_MS = 60_000;

let cached: { readonly at: number; readonly promise: Promise<TenantOwnLimitsView | null> } | undefined;

/** Tải hạn mức của công ty; lỗi (kể cả 403 với người không có quyền) trả `null`. `force` bỏ qua cache. */
export function loadOwnLimits(options: { force?: boolean; now?: number } = {}): Promise<TenantOwnLimitsView | null> {
  const now = options.now ?? Date.now();
  if (!options.force && cached && now - cached.at < OWN_LIMITS_TTL_MS) return cached.promise;
  const promise = authFetch(OWN_LIMITS_URL, { cache: 'no-store' })
    .then(async (response) => {
      if (!response.ok) return null;
      const body: unknown = await response.json().catch(() => null);
      // Phản hồi thiếu trường giao diện đọc thì coi như lỗi (hiện nút thử lại) thay vì làm sập trang.
      return hasOwnLimitsShape(body) ? body : null;
    })
    .catch(() => null);
  cached = { at: now, promise };
  // Không giữ kết quả lỗi trong cache để lần sau thử lại.
  void promise.then((value) => {
    if (value === null && cached?.promise === promise) cached = undefined;
  });
  return promise;
}

export function resetOwnLimitsCache(): void {
  cached = undefined;
}
