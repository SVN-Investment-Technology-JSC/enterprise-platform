'use client';

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import styles from './login-screen.module.css';

/** Script phải nạp đúng địa chỉ gốc của Cloudflare (không tự lưu bản sao); `render=explicit` để tự vẽ vào ô của form. */
const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string | undefined;
  reset(widgetId?: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptLoading: Promise<TurnstileApi> | undefined;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptLoading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile')));
    script.onerror = () => {
      scriptLoading = undefined;
      script.remove();
      reject(new Error('turnstile'));
    };
    document.head.appendChild(script);
  });
  return scriptLoading;
}

export interface TurnstileHandle {
  /** Mã chỉ dùng được một lần: sau mỗi lần gửi thất bại phải xin mã mới. */
  reset(): void;
}

interface TurnstileWidgetProps {
  readonly siteKey: string;
  readonly action: string;
  /** Có mã mới thì gọi với mã; mã hết hạn, lỗi hay bị làm mới thì gọi với `undefined`. */
  readonly onToken: (token: string | undefined) => void;
}

/**
 * Ô Cloudflare Turnstile. Chế độ `interaction-only`: thường không hiện gì, chỉ hiện ô khi Cloudflare cần người dùng bấm xác minh.
 * Không nạp được script (mạng chặn Cloudflare) thì form vẫn gửi, không kèm mã; API quyết định cho qua hay chặn.
 */
export const TurnstileWidget = forwardRef<TurnstileHandle, TurnstileWidgetProps>(function TurnstileWidget({ siteKey, action, onToken }, ref) {
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | undefined>(undefined);
  const tokenListener = useRef(onToken);
  tokenListener.current = onToken;

  useImperativeHandle(
    ref,
    () => ({
      reset() {
        tokenListener.current(undefined);
        if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
      },
    }),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        if (cancelled || !container.current) return;
        widgetId.current = api.render(container.current, {
          sitekey: siteKey,
          action,
          appearance: 'interaction-only',
          size: 'flexible',
          callback: (token: string) => tokenListener.current(token),
          'expired-callback': () => tokenListener.current(undefined),
          'timeout-callback': () => tokenListener.current(undefined),
          'error-callback': () => tokenListener.current(undefined),
        });
      })
      .catch(() => tokenListener.current(undefined));
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = undefined;
    };
  }, [siteKey, action]);

  return <div ref={container} className={styles['captcha']} />;
});
