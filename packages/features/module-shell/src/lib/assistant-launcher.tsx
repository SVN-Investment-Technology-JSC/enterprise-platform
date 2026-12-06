'use client';

import { ASSISTANT_MESSAGE, isAssistantFrameMessage, type AssistantAsk } from '@enterprise-platform/contracts-assistant';
import { AppIcon, authFetch, useRealtimeEvent } from '@enterprise-platform/shared-ui';
import { useGlobalContextMenu } from '@enterprise-platform/shared-ui/context-menu';
import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './assistant-launcher.module.scss';
import { ASSISTANT_MODULE_KEY } from './launcher-only-modules';
import { AssistantFallback } from './shell-icons';

/** Giao diện chat (savina-agent) mà gateway chuyển về; `embed=1` là bản gọn cho ngăn bên phải. */
const ASSISTANT_URL = '/modules/assistant/';
const OPEN_EVENT = 'savina-assistant:open';

/** Mở ngăn Trợ lý của khung chung (ví dụ từ nút "Truy cập" ở trang Ứng dụng phân hệ), kèm câu hỏi thì gửi luôn. */
export function openAssistant(ask?: AssistantAsk): void {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: ask }));
}

const createTask = (text: string) => openAssistant({ text, page: '/modules/workspace' });

/** Mục "Tạo việc" của tin nhắn trong chat nội bộ; vắng khi công ty chưa bật Trợ lý hoặc Công việc. */
export function useCreateTask(): typeof createTask | undefined {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => void loadActiveModules().then((keys) => setEnabled(keys.has(ASSISTANT_MODULE_KEY) && keys.has('workspace'))), []);
  return enabled ? createTask : undefined;
}

interface CatalogEntry {
  readonly key: string;
  readonly entitlementStatus: string;
}

/** Danh mục chỉ tải một lần cho cả trang: khung render lại không gọi lại API. */
let activeModules: Promise<ReadonlySet<string>> | undefined;

function loadActiveModules(): Promise<ReadonlySet<string>> {
  activeModules ??= authFetch('/api/platform/v1/modules/catalog', { cache: 'no-store' })
    .then(async (response) => {
      const payload = response.ok ? ((await response.json()) as { modules?: CatalogEntry[] }) : {};
      return new Set((payload.modules ?? []).filter((m) => m.entitlementStatus === 'active').map((m) => m.key));
    })
    .catch(() => {
      // Lỗi mạng: lần sau mở trang thì thử lại, không ghi nhớ "không có".
      activeModules = undefined;
      return new Set<string>();
    });
  return activeModules;
}

export function loadAssistantEnabled(): Promise<boolean> {
  return loadActiveModules().then((keys) => keys.has(ASSISTANT_MODULE_KEY));
}

function currentPage(): string {
  return window.location.pathname + window.location.search + window.location.hash;
}

export interface AssistantLauncherProps {
  /** Class của nút, để cùng cỡ với chuông Thông báo của từng kiểu khung. */
  readonly className?: string;
}

/**
 * Nút Trợ lý cạnh chuông Thông báo và ngăn chat bên phải.
 *
 * Chỉ hiện khi tenant đã bật phân hệ Trợ lý. Ngăn chat là trang của savina-agent nhúng cùng
 * tên miền (`/modules/assistant/?embed=1`), nên dùng luôn phiên đăng nhập ERP. Trang đang mở
 * được gửi kèm để Trợ lý trả lời đúng ngữ cảnh "trang này". Ngăn chỉ tạo khi mở lần đầu và
 * giữ lại khi đóng, để không mất cuộc trò chuyện. Form Trợ lý mở nằm trong card của khung chat
 * (trang form nhúng của phân hệ), nên khung này không chuyển trang hay mở popup thay Trợ lý.
 */
export function AssistantLauncher({ className }: AssistantLauncherProps) {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ready = useRef(false);
  const pendingAsk = useRef<AssistantAsk>(undefined);

  /** Khung chat chưa tải xong thì giữ câu hỏi lại, tới khi nó báo sẵn sàng. */
  const postAsk = useCallback(() => {
    if (!ready.current || !pendingAsk.current) return;
    frameRef.current?.contentWindow?.postMessage(
      { type: ASSISTANT_MESSAGE.ask, ...pendingAsk.current },
      window.location.origin,
    );
    pendingAsk.current = undefined;
  }, []);

  // Quản trị đổi vai trò hay quyền trong công ty: báo khung chat lấy lại hàng phím (gộp các lần đổi liền nhau).
  useRealtimeEvent('authorization.changed', () => {
    if (!mounted) return;
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(
      () =>
        frameRef.current?.contentWindow?.postMessage(
          { type: ASSISTANT_MESSAGE.refresh },
          window.location.origin,
        ),
      2000,
    );
  });
  useEffect(() => () => clearTimeout(refreshTimer.current), []);

  // Menu chuột phải ở mọi trang: mở Trợ lý (chỉ khi tenant bật phân hệ Trợ lý).
  useGlobalContextMenu(() => (enabled ? [{ id: 'assistant-open', label: 'Hỏi Trợ lý', shortcut: 'Ctrl+/', onSelect: openAssistant }] : null));

  useEffect(() => {
    let active = true;
    void loadAssistantEnabled().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);

  const toggle = useCallback(() => {
    setMounted(true);
    setOpen((value) => !value);
  }, []);

  // Ctrl+/ mở hoặc đóng ngăn chat; openAssistant() thì chỉ mở.
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === '/') {
        event.preventDefault();
        toggle();
      }
    };
    const onOpen = (event: Event) => {
      setMounted(true);
      setOpen(true);
      pendingAsk.current = (event as CustomEvent<AssistantAsk | undefined>).detail ?? undefined;
      postAsk();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, [enabled, toggle, postAsk]);

  // Tin từ khung chat: đã sẵn sàng, xin đóng ngăn. Chỉ nhận tin từ chính khung chat cùng tên miền, và chỉ khi đúng hình dạng.
  useEffect(() => {
    if (!mounted) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frameRef.current?.contentWindow) return;
      const message: unknown = event.data;
      if (!isAssistantFrameMessage(message)) return;
      if (message.type === ASSISTANT_MESSAGE.close) setOpen(false);
      if (message.type === ASSISTANT_MESSAGE.ready) {
        ready.current = true;
        postAsk();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [mounted, postAsk]);

  // Module chuyển màn bằng hash hoặc ?view=: báo Trợ lý trang hiện tại mỗi lần mở ngăn và khi đổi trang.
  useEffect(() => {
    if (!mounted) return;
    const post = () =>
      frameRef.current?.contentWindow?.postMessage(
        { type: 'savina-assistant:page', page: currentPage() },
        window.location.origin,
      );
    post();
    window.addEventListener('hashchange', post);
    window.addEventListener('popstate', post);
    return () => {
      window.removeEventListener('hashchange', post);
      window.removeEventListener('popstate', post);
    };
  }, [mounted, open]);

  if (!enabled) return null;

  return (
    <>
      <button
        type="button"
        className={[styles.button, className, open ? styles.buttonActive : ''].filter(Boolean).join(' ')}
        aria-label="Trợ lý Savina (Ctrl+/)"
        title="Trợ lý Savina (Ctrl+/)"
        aria-expanded={open}
        aria-controls="savina-assistant-panel"
        onClick={toggle}
      >
        <AppIcon slot="header.assistant" fallback={AssistantFallback} className={styles.icon} />
      </button>
      {mounted ? (
        <aside
          id="savina-assistant-panel"
          className={styles.panel}
          aria-label="Trợ lý Savina"
          hidden={!open}
        >
          <iframe
            ref={frameRef}
            className={styles.frame}
            title="Trợ lý Savina"
            src={`${ASSISTANT_URL}?embed=1&page=${encodeURIComponent(currentPage())}`}
          />
        </aside>
      ) : null}
    </>
  );
}
