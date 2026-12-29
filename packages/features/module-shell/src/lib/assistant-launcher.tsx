'use client';

import {
  ASSISTANT_MESSAGE,
  isAssistantFrameMessage,
  type AssistantAsk,
  type AssistantScreenStatus,
} from '@enterprise-platform/contracts-assistant';
import { AppIcon, AssistantAvatar, authFetch, useAssistantIdentity, useRealtimeEvent } from '@enterprise-platform/shared-ui';
import { useGlobalContextMenu } from '@enterprise-platform/shared-ui/context-menu';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styles from './assistant-launcher.module.scss';
import { ASSISTANT_MODULE_KEY } from './launcher-only-modules';
import {
  DEFAULT_SCREEN_AGENT_CONFIG,
  ErpScreenAgent,
  fetchScreenAgentConfig,
  isRouteBlockedForScreenAgent,
  loadPendingRun,
  ScreenAgentHud,
  type PendingScreenRun,
  type ScreenAgentServerConfig,
  type ScreenHudState,
} from './screen-agent';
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
/** Cấu hình Screen Agent chỉ tải một lần cho cả trang. */
let screenAgentConfigPromise: Promise<ScreenAgentServerConfig> | undefined;

function loadScreenAgentConfig(): Promise<ScreenAgentServerConfig> {
  screenAgentConfigPromise ??= fetchScreenAgentConfig();
  return screenAgentConfigPromise;
}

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

/** Tenant đã bật phân hệ Trợ lý. Đang hỏi hoặc lỗi mạng thì là `false`. */
export function useAssistantEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    void loadAssistantEnabled().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}

function currentPage(): string {
  return window.location.pathname + window.location.search + window.location.hash;
}

export interface AssistantLauncherProps {
  /** Class của nút, để cùng cỡ với chuông Thông báo của từng kiểu khung. */
  readonly className?: string;
  /** Thanh bên thu gọn: ẩn nút nhưng giữ viên thuốc, phím tắt và phiên đang chạy. */
  readonly hideButton?: boolean;
}

const newRunId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;

/**
 * Nút Trợ lý cạnh chuông Thông báo và ngăn chat bên phải.
 *
 * Chỉ hiện khi tenant đã bật phân hệ Trợ lý. Ngăn chat là trang của savina-agent nhúng cùng
 * tên miền (`/modules/assistant/?embed=1`), nên dùng luôn phiên đăng nhập ERP. Trang đang mở
 * được gửi kèm để Trợ lý trả lời đúng ngữ cảnh "trang này". Ngăn chỉ tạo khi mở lần đầu và
 * giữ lại khi đóng, để không mất cuộc trò chuyện. Form Trợ lý mở nằm trong card của khung chat
 * (trang form nhúng của phân hệ), nên khung này không chuyển trang hay mở popup thay Trợ lý.
 *
 * Trợ lý thao tác màn hình nhận yêu cầu từ khung chat, hoặc gõ thẳng vào viên thuốc ở đỉnh trang (`ScreenAgentHud`).
 */
export function AssistantLauncher({ className, hideButton = false }: AssistantLauncherProps) {
  const enabled = useAssistantEnabled();
  const [open, setOpen] = useState(false);
  // Tên + ảnh của Trợ lý AI do công ty đặt (mặc định "ERP AI" + icon chung).
  const assistant = useAssistantIdentity();
  const [mounted, setMounted] = useState(false);
  const [hudState, setHudState] = useState<ScreenHudState | null>(null);
  const [hudOutcome, setHudOutcome] = useState<AssistantScreenStatus | null>(null);
  const [screenEnabled, setScreenEnabled] = useState(false);
  /** Yêu cầu mà Trợ lý đang hỏi lại, kèm câu hỏi. */
  const [asked, setAsked] = useState<{ readonly task: string; readonly question: string } | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ready = useRef(false);
  const pendingAsk = useRef<AssistantAsk>(undefined);
  const screenConfigRef = useRef<ScreenAgentServerConfig>(DEFAULT_SCREEN_AGENT_CONFIG);
  const screenConfigLoadedRef = useRef(false);
  const screenAgentRef = useRef<ErpScreenAgent | null>(null);
  const resumedPendingRunRef = useRef(false);

  /** Khung chat chưa tải xong thì giữ câu hỏi lại, tới khi nó báo sẵn sàng. */
  const postAsk = useCallback(() => {
    if (!ready.current || !pendingAsk.current) return;
    frameRef.current?.contentWindow?.postMessage(
      { type: ASSISTANT_MESSAGE.ask, ...pendingAsk.current },
      window.location.origin,
    );
    pendingAsk.current = undefined;
  }, []);

  const postScreenStatus = useCallback((status: AssistantScreenStatus) => {
    setHudOutcome(status.status === 'running' || status.status === 'confirming' ? null : status);
    frameRef.current?.contentWindow?.postMessage(
      { type: ASSISTANT_MESSAGE.screenStatus, ...status },
      window.location.origin,
    );
  }, []);

  const postScreenCapability = useCallback((config: ScreenAgentServerConfig) => {
    if (!ready.current) return;
    frameRef.current?.contentWindow?.postMessage(
      {
        type: ASSISTANT_MESSAGE.screenCapability,
        enabled: config.enabled,
        maxSteps: config.max_steps,
        confirmMode: config.confirm_mode,
      },
      window.location.origin,
    );
  }, []);

  const getScreenAgent = useCallback(() => {
    if (!screenAgentRef.current) {
      screenAgentRef.current = new ErpScreenAgent({
        config: screenConfigRef.current,
        onHudChange: setHudState,
        onStatus: postScreenStatus,
      });
    }
    return screenAgentRef.current;
  }, [postScreenStatus]);

  const startScreenRun = useCallback(
    async (runId: string, task: string, pending?: PendingScreenRun) => {
      setAsked(null);
      const agent = getScreenAgent();
      agent.setConfig(screenConfigRef.current);
      const result = await (pending ? agent.run(runId, task, pending) : agent.run(runId, task));
      if (result?.asked) setAsked({ task, question: result.message });
    },
    [getScreenAgent],
  );

  const handleAsk = useCallback((request: string) => void startScreenRun(newRunId(), request), [startScreenRun]);

  /**
   * Mỗi phiên chỉ biết yêu cầu của chính nó nên câu trả lời đi kèm yêu cầu gốc và câu hỏi; thiếu câu hỏi thì "Thêm mới" bị
   * hỏi lại, "Điện lực Long An" bị gõ nhầm ô. savina-agent (`screen_jev.py`) đọc dòng "Trả lời:" này.
   */
  const handleReply = useCallback(
    (answer: string) => {
      if (asked) void startScreenRun(newRunId(), `${asked.task}\nTrợ lý hỏi: ${asked.question}\nTrả lời: ${answer}`);
    },
    [asked, startScreenRun],
  );

  const handleStopScreenRun = useCallback(() => {
    screenAgentRef.current?.stop();
  }, []);

  const handleOpenChatFromHud = useCallback(() => {
    setHudOutcome(null);
    setMounted(true);
    setOpen(true);
  }, []);

  const handleConfirmDecision = useCallback((confirmId: string, approved: boolean) => {
    screenAgentRef.current?.resolveConfirm(confirmId, approved);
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

  // Khi phân hệ Trợ lý bật: tải cấu hình Screen Agent và tự động nối tiếp phiên dang dở (nếu có) sau khi chuyển trang.
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void loadScreenAgentConfig().then((config) => {
      if (!active) return;
      screenConfigRef.current = config;
      screenConfigLoadedRef.current = true;
      screenAgentRef.current?.setConfig(config);
      postScreenCapability(config);
      setScreenEnabled(config.enabled && !isRouteBlockedForScreenAgent(window.location.pathname));

      if (config.enabled && !resumedPendingRunRef.current) {
        const pendingRun = loadPendingRun();
        if (pendingRun) {
          resumedPendingRunRef.current = true;
          void startScreenRun(pendingRun.runId, pendingRun.task, pendingRun);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [enabled, startScreenRun, postScreenCapability]);

  useEffect(
    () => () => {
      screenAgentRef.current?.detach();
    },
    [],
  );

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

  // Tin từ khung chat: đã sẵn sàng, xin đóng ngăn, hoặc điều khiển phiên thao tác màn hình.
  // Chỉ nhận tin từ chính khung chat cùng tên miền, và chỉ khi đúng hình dạng.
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
        if (screenConfigLoadedRef.current) {
          postScreenCapability(screenConfigRef.current);
        } else {
          void loadScreenAgentConfig().then((config) => {
            screenConfigRef.current = config;
            screenConfigLoadedRef.current = true;
            postScreenCapability(config);
          });
        }
      }
      if (message.type === ASSISTANT_MESSAGE.screenRun) {
        setOpen(false);
        void startScreenRun(message.runId, message.task);
      }
      if (message.type === ASSISTANT_MESSAGE.screenStop) {
        screenAgentRef.current?.stop();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [mounted, postAsk, postScreenCapability, startScreenRun]);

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

  // Địa chỉ khung chat giữ nguyên từ lúc mở: tính lại theo trang thì mỗi lần đổi mục khung chat tải lại, mất hội thoại và
  // kết quả đang chờ của phiên thao tác màn hình. Trang hiện tại đã báo qua postMessage ở trên.
  const frameSrc = useMemo(
    () => (mounted ? `${ASSISTANT_URL}?embed=1&page=${encodeURIComponent(currentPage())}` : undefined),
    [mounted],
  );

  if (!enabled) return null;

  return (
    <>
      {hideButton ? null : (
        <button
          type="button"
          className={[styles.button, className, open ? styles.buttonActive : ''].filter(Boolean).join(' ')}
          aria-label={`${assistant.name} (Ctrl+/)`}
          title={`${assistant.name} (Ctrl+/)`}
          aria-expanded={open}
          aria-controls="savina-assistant-panel"
          data-page-agent-ignore="true"
          data-browser-use-ignore="true"
          onClick={toggle}
        >
          <AssistantAvatar
            src={assistant.avatarUrl}
            size={20}
            fallback={<AppIcon slot="header.assistant" fallback={AssistantFallback} className={styles.icon} />}
          />
        </button>
      )}
      {mounted ? (
        <aside
          id="savina-assistant-panel"
          className={styles.panel}
          aria-label={assistant.name}
          data-page-agent-ignore="true"
          data-browser-use-ignore="true"
          hidden={!open}
        >
          <iframe
            ref={frameRef}
            className={styles.frame}
            title={assistant.name}
            src={frameSrc}
          />
        </aside>
      ) : null}
      <ScreenAgentHud
        state={hudState}
        outcome={hudOutcome}
        icon={<AssistantAvatar src={assistant.avatarUrl} size={18} fallback={<AppIcon slot="header.assistant" fallback={AssistantFallback} />} />}
        onStop={handleStopScreenRun}
        onOpenChat={handleOpenChatFromHud}
        onConfirmDecision={handleConfirmDecision}
        onAsk={screenEnabled && !open ? handleAsk : undefined}
        onReply={asked ? handleReply : undefined}
      />
    </>
  );
}
