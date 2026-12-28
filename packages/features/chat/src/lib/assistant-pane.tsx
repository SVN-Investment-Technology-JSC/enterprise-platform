'use client';

import { ASSISTANT_MESSAGE, isAssistantFrameMessage } from '@enterprise-platform/contracts-assistant';
import { authFetch, useAssistantIdentity, useRealtimeEvent } from '@enterprise-platform/shared-ui';
import { useEffect, useRef, useState } from 'react';
import styles from './chat.module.scss';

/**
 * Tab "Trợ lý AI" trong khung chat (web: nút chat nổi; trợ lý máy tính: trang `/desktop/chat?tab=assistant`). Nhúng đúng giao diện chat
 * của Trợ lý (savina-agent) mà nút Trợ lý ở thanh đầu trang đang dùng (`/modules/assistant/?embed=1&page=…`), cùng giao thức `postMessage`
 * của `@enterprise-platform/contracts-assistant` (không đổi hợp đồng): khung báo `page` khi mở và khi trang đổi, `refresh` khi quyền đổi;
 * nhận `close` (khung nổi thì đóng). Chỉ hiện khi tenant có phân hệ Trợ lý (cùng cách kiểm với `loadAssistantEnabled` của module-shell;
 * máy chủ kiểm lại quyền ở mọi lệnh).
 */
export const ASSISTANT_FRAME_URL = '/modules/assistant/';
/** Mã phân hệ Trợ lý trong danh mục (trùng `ASSISTANT_MODULE_KEY` của module-shell; feature-chat không được phụ thuộc module-shell). */
export const ASSISTANT_MODULE = 'assistant';

interface CatalogEntry {
  readonly key: string;
  readonly entitlementStatus: string;
}

let available: Promise<boolean> | undefined;

/** Tenant có phân hệ Trợ lý đang bật cho người này không (tải một lần cho cả trang; lỗi mạng thì lần sau thử lại). */
export function loadAssistantAvailable(): Promise<boolean> {
  available ??= authFetch('/api/platform/v1/modules/catalog', { cache: 'no-store' })
    .then(async (response) => {
      if (!response.ok) return false;
      const payload = (await response.json()) as { modules?: CatalogEntry[] };
      return (payload.modules ?? []).some((m) => m.key === ASSISTANT_MODULE && m.entitlementStatus === 'active');
    })
    .catch(() => {
      available = undefined;
      return false;
    });
  return available;
}

/** Chỉ dùng trong kiểm thử: quên kết quả đã tải. */
export function resetAssistantAvailableForTest(): void {
  available = undefined;
}

export function useAssistantAvailable(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadAssistantAvailable().then((value) => {
      if (alive) setEnabled(value);
    });
    return () => {
      alive = false;
    };
  }, []);
  return enabled;
}

function currentPage(): string {
  return window.location.pathname + window.location.search + window.location.hash;
}

/** Địa chỉ khung chat Trợ lý cho trang đang mở. */
export function assistantFrameSrc(page: string): string {
  return `${ASSISTANT_FRAME_URL}?embed=1&page=${encodeURIComponent(page)}`;
}

/**
 * Khung chat Trợ lý. Dựng một lần rồi giữ (đổi tab chỉ ẩn) để cuộc trò chuyện với Trợ lý không mất khi qua lại các tab chat.
 * `onClose`: Trợ lý xin đóng ngăn (khung nổi đóng chat; trang riêng bỏ qua).
 */
export function AssistantPane({ hidden, onClose }: { readonly hidden: boolean; readonly onClose?: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const { name } = useAssistantIdentity();
  const [src] = useState(() => assistantFrameSrc(typeof window === 'undefined' ? '/' : currentPage()));
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Quyền trong công ty đổi: Trợ lý lấy lại danh sách thao tác (gom các tín hiệu liền nhau).
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useRealtimeEvent('authorization.changed', () => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => {
      frame.current?.contentWindow?.postMessage({ type: ASSISTANT_MESSAGE.refresh }, window.location.origin);
    }, 2000);
  });
  useEffect(() => () => clearTimeout(refreshTimer.current), []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      if (!isAssistantFrameMessage(event.data)) return;
      if (event.data.type === ASSISTANT_MESSAGE.close) closeRef.current?.();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Báo trang đang mở khi hiện tab và khi trang đổi (Trợ lý gợi ý theo ngữ cảnh).
  useEffect(() => {
    if (hidden) return undefined;
    const post = () => frame.current?.contentWindow?.postMessage({ type: ASSISTANT_MESSAGE.page, page: currentPage() }, window.location.origin);
    post();
    window.addEventListener('hashchange', post);
    window.addEventListener('popstate', post);
    return () => {
      window.removeEventListener('hashchange', post);
      window.removeEventListener('popstate', post);
    };
  }, [hidden]);

  return (
    <section className={styles.assistantPane} hidden={hidden} aria-label={name}>
      <iframe
        ref={frame}
        className={styles.assistantFrame}
        src={src}
        title={name}
        allow="clipboard-write"
        onLoad={() => frame.current?.contentWindow?.postMessage({ type: ASSISTANT_MESSAGE.page, page: currentPage() }, window.location.origin)}
      />
    </section>
  );
}
