'use client';

import { useCallback, useEffect, useState } from 'react';
import { SupportContactDialog } from './support-contact-dialog';
import {
  loadSupportContact,
  SUPPORT_CONTACT_OPEN_EVENT,
  type SupportContactInfo,
  type SupportContactOpenDetail,
} from './support-contact';
import {
  canOpenPlanPage,
  TENANT_LIMIT_BLOCKED_EVENT,
  TENANT_PLAN_PATH,
  type TenantLimitNotice,
} from './tenant-limit-notice';

let planAdminCheck: Promise<boolean> | undefined;

/** Hỏi một lần (khi cần mở hộp thoại) xem người dùng có phải quản trị tenant không; kết quả giữ lại. */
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

interface DialogState {
  readonly context: SupportContactOpenDetail['context'];
  readonly message: string | null;
  /** `undefined`: đang tải. */
  readonly contact: SupportContactInfo | null | undefined;
}

/**
 * Hiện hộp thoại "Liên hệ quản trị" khi: `authFetch` gặp lỗi 402/403 do hạn mức hoặc tính năng bị tắt (hiện đúng `message`
 * của máy chủ), hoặc nơi khác gọi `openSupportContactDialog` (ví dụ hết hạn dùng thử). Chỉ có một hộp thoại: bị chặn liên
 * tiếp thì cập nhật nội dung chứ không mở chồng. Đặt trong `Toaster` nên mọi ứng dụng có Toaster đều hưởng; người không
 * phải quản trị cũng thấy. Thông tin liên hệ tải lười khi cần.
 */
export function TenantLimitNotifier() {
  const [state, setState] = useState<DialogState | null>(null);
  const [admin, setAdmin] = useState(false);

  const show = useCallback((detail: SupportContactOpenDetail) => {
    setState({ context: detail.context, message: detail.message ?? null, contact: detail.contact });
    if (detail.contact === undefined) {
      void loadSupportContact().then((contact) => setState((current) => (current ? { ...current, contact } : current)));
    }
    void isPlanAdmin().then(setAdmin);
  }, []);

  useEffect(() => {
    const onBlocked = (event: Event) => {
      const notice = (event as CustomEvent<TenantLimitNotice>).detail;
      if (notice) show({ context: notice.kind, message: notice.message });
    };
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<SupportContactOpenDetail>).detail;
      if (detail) show(detail);
    };
    window.addEventListener(TENANT_LIMIT_BLOCKED_EVENT, onBlocked);
    window.addEventListener(SUPPORT_CONTACT_OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener(TENANT_LIMIT_BLOCKED_EVENT, onBlocked);
      window.removeEventListener(SUPPORT_CONTACT_OPEN_EVENT, onOpen);
    };
  }, [show]);

  const close = useCallback(() => setState(null), []);
  return (
    <SupportContactDialog
      open={state !== null}
      context={state?.context ?? 'general'}
      message={state?.message}
      contact={state?.contact}
      onClose={close}
      {...(admin
        ? {
            onOpenPlan: () => {
              close();
              window.location.assign(TENANT_PLAN_PATH);
            },
          }
        : {})}
    />
  );
}
