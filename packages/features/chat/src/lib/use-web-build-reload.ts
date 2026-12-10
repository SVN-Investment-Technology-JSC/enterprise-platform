'use client';

import { useEffect, useRef } from 'react';
import { reloadPage } from './page-reload';
import {
  BUILD_CHECK_INTERVAL_MS,
  BUILD_RETRY_MS,
  createBuildWatcher,
  fetchWebBuildId,
  hasUnsentText,
  isReloadHeld,
} from './web-build-reload';

function tabStorage() {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Trang chat mở lâu (nhất là cửa sổ chat của trợ lý máy tính, mở cả ngày) tự tải lại khi máy chủ có bản web mới, để khỏi phải thoát ra
 * vào lại sau mỗi lần deploy. Hỏi `/api/web-build` mỗi ~10 phút và khi cửa sổ hiện/lấy lại focus; mã khác mã nhúng trong JS này VÀ
 * người dùng đang rảnh (không có chữ đang soạn, không trong cuộc gọi, không có tệp đang tải/chờ gửi) mới tải lại. Bận thì hoãn, thử
 * lại mỗi phút; tối đa một lần tải lại mỗi 30 phút. Không hiện gì trên giao diện.
 *
 * `isBusy` thêm điều kiện bận của nơi dùng (vd. đang trong cuộc gọi); luôn đọc giá trị mới nhất.
 */
export function useWebBuildReload(isBusy?: () => boolean): void {
  const busy = useRef(isBusy);
  busy.current = isBusy;

  useEffect(() => {
    const watcher = createBuildWatcher({
      currentId: process.env.NEXT_PUBLIC_BUILD_ID,
      fetchServerId: () => fetchWebBuildId(),
      isBusy: () => isReloadHeld() || hasUnsentText() || Boolean(busy.current?.()),
      reload: reloadPage,
      storage: tabStorage(),
    });
    const onWake = () => {
      if (document.visibilityState === 'visible') void watcher.check();
    };
    const poll = setInterval(() => void watcher.check({ force: true }), BUILD_CHECK_INTERVAL_MS);
    const retry = setInterval(() => {
      if (watcher.outdated()) watcher.retry();
    }, BUILD_RETRY_MS);
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      clearInterval(poll);
      clearInterval(retry);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, []);
}
