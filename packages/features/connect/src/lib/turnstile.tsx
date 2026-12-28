'use client';

import { useEffect, useRef } from 'react';

interface TurnstileApi {
  render(element: HTMLElement, options: { sitekey: string; action?: string; callback: (token: string) => void; 'expired-callback'?: () => void; 'error-callback'?: () => void; theme?: 'auto' }): string;
  remove(widgetId: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<void> | undefined;

function loadScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = undefined;
      reject(new Error('Không tải được kiểm tra bảo mật.'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * Ô kiểm tra Cloudflare Turnstile cho nút "Bắt đầu": chỉ hiện khi Super admin đã cấu hình khoá site (`captchaSiteKey`). Token mới (hoặc `null` khi hết hạn/lỗi)
 * báo qua `onToken`; máy chủ kiểm lại token, không tin gì từ trình duyệt.
 */
export function TurnstileWidget({ siteKey, onToken, action }: { siteKey: string; onToken: (token: string | null) => void; /** Tên thao tác máy chủ đối chiếu (đăng nhập/đăng ký tài khoản: `login`; vào nhanh: `connect-guest`). */ action?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const callback = useRef(onToken);
  callback.current = onToken;
  useEffect(() => {
    let widget: string | undefined;
    let live = true;
    loadScript()
      .then(() => {
        if (!live || !host.current || !window.turnstile) return;
        widget = window.turnstile.render(host.current, { sitekey: siteKey, theme: 'auto', ...(action ? { action } : {}), callback: (token) => callback.current(token), 'expired-callback': () => callback.current(null), 'error-callback': () => callback.current(null) });
      })
      .catch(() => callback.current(null));
    return () => {
      live = false;
      if (widget) window.turnstile?.remove(widget);
    };
  }, [siteKey, action]);
  return <div ref={host} data-testid="turnstile" style={{ justifySelf: 'center' }} />;
}
