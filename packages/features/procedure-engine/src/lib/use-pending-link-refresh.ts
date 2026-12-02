import { useEffect, useRef } from 'react';

/** Chờ trước lần làm mới thứ n (n từ 0): 3s, 6s, 12s, 24s rồi 30s. */
export function pendingLinkDelayMs(attempt: number): number {
  return Math.min(3_000 * 2 ** attempt, 30_000);
}

/** Số lần làm mới tối đa: 3 + 6 + 12 + 24 + 30 + 30 + 30 giây, khoảng 2 phút rồi dừng. */
export const PENDING_LINK_MAX_ATTEMPTS = 7;

export interface PendingLinkRefreshOptions {
  /** Có hồ sơ đang chờ Workspace xử lý liên kết (`workspaceLink.status === 'pending'`). */
  readonly pending: boolean;
  /** Làm mới nhẹ danh sách hồ sơ (chỉ `/workspace`). */
  readonly refresh: () => unknown;
}

/**
 * Hồ sơ gắn dự án chờ Workspace tạo công việc qua sự kiện (thường vài giây): làm mới nhẹ danh sách để tên hồ sơ có mã
 * công việc mà không cần F5.
 *
 * Chỉ chạy khi có hồ sơ `pending` (hồ sơ không gắn công việc thì không có gì để chờ), giãn dần rồi dừng sau
 * `PENDING_LINK_MAX_ATTEMPTS` lần. Hồ sơ kẹt `pending` (sự kiện phía server bị lỗi) không được làm mọi tab đang mở
 * tải lại mãi: sau đó `useProcedureLive` vẫn làm mới định kỳ. Tab ở nền thì không tải và không tính lượt. Chu kỳ chỉ
 * phụ thuộc vào việc còn `pending` hay không, không phụ thuộc vào dữ liệu vừa tải, nên tải xong không tự bật lại vòng mới.
 */
export function usePendingLinkRefresh({ pending, refresh }: PendingLinkRefreshOptions): void {
  const latest = useRef(refresh);
  latest.current = refresh;

  useEffect(() => {
    if (!pending) return undefined;
    let stopped = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      if (stopped || attempt >= PENDING_LINK_MAX_ATTEMPTS) return;
      timer = setTimeout(() => {
        if (stopped) return;
        if (document.visibilityState === 'hidden') {
          schedule();
          return;
        }
        attempt += 1;
        void Promise.resolve()
          .then(() => latest.current())
          .catch(() => undefined)
          .finally(schedule);
      }, pendingLinkDelayMs(attempt));
    };
    schedule();

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [pending]);
}
