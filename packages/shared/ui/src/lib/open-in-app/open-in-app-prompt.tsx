'use client';

import { useEffect, useState } from 'react';
import {
  appOpenUrl,
  appPromptSkipped,
  appTargetFor,
  isInsideSavinaApp,
  isMobileDevice,
  rememberAppTarget,
  skipAppPrompt,
} from './open-in-app';
import styles from './open-in-app-prompt.module.css';

/** Thời gian chờ trước khi kết luận iOS chưa cài app (trang vẫn còn hiện sau khi gọi custom scheme). */
const NOT_INSTALLED_AFTER_MS = 1_500;

function sessionStore(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/**
 * Popup "Xem trên ứng dụng Savina?" khi mở web trên điện thoại (kể cả trình duyệt trong Zalo, Messenger). "ĐỒNG Ý" mở đúng trang
 * trong ứng dụng; "BỎ QUA" ẩn tới hết phiên. Gắn một lần ở khung trang và trang đăng nhập.
 */
export function OpenInAppPrompt({ enabled = true, userAgent }: { readonly enabled?: boolean; readonly userAgent?: string }) {
  const [visible, setVisible] = useState(false);
  const [notInstalled, setNotInstalled] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const storage = sessionStore();
    // Ghi lại trang đang mở trước khi có thể bị đẩy sang /login.
    rememberAppTarget(window.location, storage);
    const agent = userAgent ?? window.navigator.userAgent;
    // Biết ra là trang không được hỏi (ví dụ phiên quản trị nền tảng nạp xong sau) thì đóng lại.
    if (!enabled) setVisible(false);
    if (!enabled || !isMobileDevice(agent) || isInsideSavinaApp(agent, window as { ReactNativeWebView?: unknown })) return;
    if (window.self !== window.top) return;
    if (appPromptSkipped(storage)) return;
    setVisible(true);
  }, [enabled, userAgent]);

  if (!visible) return null;

  const skip = () => {
    skipAppPrompt(sessionStore());
    setVisible(false);
  };

  const open = () => {
    const agent = userAgent ?? window.navigator.userAgent;
    const target = appTargetFor(window.location, sessionStore());
    window.location.href = appOpenUrl(target, agent, window.location.href);
    // iOS chưa cài app: trang vẫn còn đó sau một lúc.
    window.setTimeout(() => {
      if (!document.hidden) setNotInstalled(true);
    }, NOT_INSTALLED_AFTER_MS);
  };

  return (
    <div className={styles.backdrop} role="presentation">
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="open-in-app-title">
        <p id="open-in-app-title" className={styles.title}>
          Xem trên ứng dụng Savina?
        </p>
        {notInstalled ? <p className={styles.note}>Chưa mở được ứng dụng. Máy chưa cài ứng dụng Savina?</p> : null}
        <div className={styles.actions}>
          <button type="button" className={styles.secondary} onClick={skip}>
            BỎ QUA
          </button>
          <button type="button" className={styles.primary} onClick={open}>
            ĐỒNG Ý
          </button>
        </div>
      </div>
    </div>
  );
}
