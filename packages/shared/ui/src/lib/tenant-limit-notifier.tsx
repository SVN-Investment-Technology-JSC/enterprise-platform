'use client';

import { useEffect } from 'react';
import { toast } from 'sonner';
import {
  canOpenPlanPage,
  TENANT_LIMIT_BLOCKED_EVENT,
  TENANT_LIMIT_HINT,
  TENANT_PLAN_PATH,
  tenantLimitToastId,
  tenantLimitToastTitle,
  type TenantLimitNotice,
} from './tenant-limit-notice';

let planAdminCheck: Promise<boolean> | undefined;

/** Hỏi một lần (khi có lỗi đầu tiên) xem người dùng có phải quản trị tenant không; kết quả giữ lại. */
function isPlanAdmin(): Promise<boolean> {
  planAdminCheck ??= fetch('/api/auth/v1/me', { credentials: 'include', cache: 'no-store' })
    .then((response) => (response.ok ? response.json() : null))
    .then((principal) => canOpenPlanPage(principal))
    .catch(() => false);
  return planAdminCheck;
}

/** Chỉ dùng cho kiểm thử. */
export function resetTenantLimitNotifierCache(): void {
  planAdminCheck = undefined;
}

/**
 * Lắng nghe lỗi 402/403 do `authFetch` phát và hiện đúng `message` của máy chủ, kèm gợi ý nâng gói; quản trị tenant có
 * thêm nút mở trang Gói & hạn mức. Đặt trong `Toaster` nên mọi ứng dụng có Toaster đều hưởng.
 */
export function TenantLimitNotifier() {
  useEffect(() => {
    const onBlocked = (event: Event) => {
      const notice = (event as CustomEvent<TenantLimitNotice>).detail;
      if (!notice) return;
      void isPlanAdmin().then((admin) => {
        toast.error(tenantLimitToastTitle(notice), {
          id: tenantLimitToastId(notice),
          duration: 10_000,
          description: (
            <span>
              {notice.message} {TENANT_LIMIT_HINT}
            </span>
          ),
          ...(admin
            ? {
                action: {
                  label: 'Xem gói & hạn mức',
                  onClick: () => window.location.assign(TENANT_PLAN_PATH),
                },
              }
            : {}),
        });
      });
    };
    window.addEventListener(TENANT_LIMIT_BLOCKED_EVENT, onBlocked);
    return () => window.removeEventListener(TENANT_LIMIT_BLOCKED_EVENT, onBlocked);
  }, []);
  return null;
}
