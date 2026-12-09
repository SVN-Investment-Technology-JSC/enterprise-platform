'use client';

import { useEffect, useRef, type RefObject } from 'react';

/** Số lần tối đa một bộ ảnh tự nạp lại bài khi ảnh lỗi (tránh lặp vô hạn nếu ảnh hỏng thật). */
export const IMAGE_REFRESH_MAX_TRIES = 2;

type Refresh = (options?: { readonly silent?: boolean }) => void | Promise<void>;

/**
 * URL ảnh trong bài là URL ký sẵn, chỉ sống vài phút (`SOCIAL_PRESIGNED_URL_TTL_SECONDS`). Trang mở lâu (nhất là trong
 * trợ lý máy tính, nơi khu Mạng nội bộ được tạo sẵn ở nền và giữ nguyên khi chuyển khu) thì ảnh nạp muộn (`loading="lazy"`)
 * gặp URL hết hạn và hiện ảnh vỡ. Khi một ảnh trong `containerRef` lỗi thì nạp lại bài một lần để lấy URL mới; ảnh nào
 * còn lỗi sau đó thì thôi (tối đa `IMAGE_REFRESH_MAX_TRIES` lần cho mỗi bộ ảnh). Ảnh tệp tạm trong máy (`blob:`) bị bỏ qua.
 */
export function useImageExpiryRefresh(containerRef: RefObject<HTMLElement | null>, refresh: Refresh | undefined): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const tries = useRef(0);
  const running = useRef(false);
  const enabled = refresh !== undefined;

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) return undefined;
    // `error` của ảnh không nổi bọt nên nghe ở pha bắt (capture) trên khung chứa.
    const onError = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLImageElement)) return;
      if (target.currentSrc.startsWith('blob:') || target.src.startsWith('blob:') || target.src.startsWith('data:')) return;
      if (running.current || tries.current >= IMAGE_REFRESH_MAX_TRIES) return;
      tries.current += 1;
      running.current = true;
      void Promise.resolve(refreshRef.current?.({ silent: true })).finally(() => {
        running.current = false;
      });
    };
    container.addEventListener('error', onError, true);
    return () => container.removeEventListener('error', onError, true);
  }, [containerRef, enabled]);
}
