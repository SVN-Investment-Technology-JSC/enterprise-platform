import { CHAT_PUSH_HIDE_PREVIEW_FEATURE } from '@enterprise-platform/contracts-chat';
import { TenantLimitsService } from '@enterprise-platform/platform-identity';
import type { Pool } from 'pg';

/**
 * "Ẩn nội dung trong thông báo đẩy" theo doanh nghiệp: tính năng `feature.push_hide_preview` trong Hạn mức & tính năng (Super admin bật cho
 * từng doanh nghiệp, theo gói hoặc mặc định hệ thống; mặc định TẮT). Worker hỏi trước khi gửi FCM/APNs/Web Push của chat nội bộ, chat công việc và
 * chat khách; bật thì đặt cờ `hidePreview` vào payload (bản trong bộ nhớ, không ghi DB) để bộ dựng thông báo chỉ ghi "Tin nhắn mới từ <tên>".
 * Giữ kết quả 60 giây mỗi doanh nghiệp. Lỗi đọc DB nền tảng: dùng kết quả cũ nếu có, chưa có thì coi như TẮT (không chặn thông báo).
 */
export interface PushPrivacy {
  hidePreview(tenantId: string): Promise<boolean>;
}

export const PUSH_PRIVACY_CACHE_MS = 60_000;

export function createPushPrivacy(
  platformPool: Pool,
  options: { readonly cacheMs?: number; readonly now?: () => number; readonly limits?: Pick<TenantLimitsService, 'limits'> } = {},
): PushPrivacy {
  const limits = options.limits ?? new TenantLimitsService(platformPool);
  const now = options.now ?? Date.now;
  const ttl = options.cacheMs ?? PUSH_PRIVACY_CACHE_MS;
  const cache = new Map<string, { value: boolean; at: number }>();
  return {
    async hidePreview(tenantId) {
      const cached = cache.get(tenantId);
      if (cached && now() - cached.at < ttl) return cached.value;
      try {
        const resolved = await limits.limits(tenantId);
        const value = resolved?.features.find((feature) => feature.featureKey === CHAT_PUSH_HIDE_PREVIEW_FEATURE)?.enabled === true;
        cache.set(tenantId, { value, at: now() });
        return value;
      } catch {
        return cached?.value ?? false;
      }
    },
  };
}

/**
 * Bản payload để dựng thông báo khi ẩn nội dung: thêm cờ và xoá luôn đoạn trích (phòng bộ dựng nào bỏ sót cờ). `text` của `connect.notice` giữ
 * lại vì bộ đọc cần nó để nhận ra thông báo; bộ dựng thấy cờ thì không đưa vào.
 */
export function withHiddenPreview<T>(payload: T): T {
  if (typeof payload !== 'object' || payload === null) return payload;
  const out: Record<string, unknown> = { ...(payload as Record<string, unknown>), hidePreview: true };
  if (typeof out.excerpt === 'string') out.excerpt = '';
  return out as T;
}
