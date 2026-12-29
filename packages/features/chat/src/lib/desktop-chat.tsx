'use client';

import type { MyProfile } from '@enterprise-platform/contracts-chat';
import {
  DESKTOP_CHAT_PATH,
  NotificationProvider,
  SessionKeepAlive,
  chatSearch,
  getDesktopHost,
  parseChatLocation,
  parseHostMessage,
  postToHost,
  useAssistantIdentity,
  useDesktopLinkGuard,
  useDesktopSessionExpired,
  type DesktopChatLocation,
  type DesktopChatTab,
  type DesktopChatTarget,
  type DesktopHost,
} from '@enterprise-platform/shared-ui';
import { Loader2, MessageCircle, RefreshCw } from 'lucide-react';
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAssistantAvailable } from './assistant-pane';
import { ChatApiError, chatApi } from './chat-api';
import { CallProvider } from './call/call-context';
import { CallLayer } from './call/call-layer';
import { ChatProvider, useChat, type ChatProviderOptions, type ChatTab } from './chat-context';
import { ChatContextMenuBridge } from './chat-context-menu-bridge';
import { requestListSegment } from './chat-list-segment';
import { ChatPanel } from './chat-panel';
import { ReloadOnNewBuild } from './reload-on-new-build';
import styles from './desktop-chat.module.scss';

const toChatTab = (tab: DesktopChatTab): ChatTab => (tab === 'work' ? 'work' : tab === 'assistant' ? 'assistant' : 'messages');
const toDesktopTab = (tab: ChatTab): DesktopChatTab => (tab === 'work' ? 'work' : tab === 'assistant' ? 'assistant' : 'internal');

type Phase =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly me: MyProfile }
  | { readonly kind: 'expired' }
  | { readonly kind: 'error'; readonly message: string };

/**
 * Trang chat riêng `/desktop/chat`: cửa sổ chat của trợ lý máy tính (WebView2), cũng mở được bằng trình duyệt để thử. Dùng lại
 * nguyên khung chat của web (`ChatProvider` + `ChatPanel` biến thể trang), chỉ thêm cầu nối với app (hợp đồng 5a):
 *
 * - gửi `ready`, `unread {internal, work}` (cùng nguồn số với huy hiệu của web), `active {tab, conversation?, work?, visible}`,
 *   `open-external {url}` cho mọi liên kết ra ngoài chat, `session-expired`;
 * - nhận `open {tab, conversation?, work?}` và `visibility {visible}`.
 *
 * Trong trợ lý: không xin quyền thông báo, không Web Push/service worker, không toast (app tự báo), handshake realtime mang nhãn
 * `desktop-chat` để máy chủ không coi là "đang mở web".
 */
export function DesktopChat({ search, renderUnread }: { readonly search: string; readonly renderUnread?: ChatProviderOptions['renderUnread'] }) {
  const [location] = useState<DesktopChatLocation>(() => parseChatLocation(search));
  // Biết có app hay không TRƯỚC khi dựng realtime (nhãn handshake) và chat (chế độ im lặng): chỉ đọc được ở trình duyệt.
  const [host, setHost] = useState<DesktopHost | null | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const expiredSent = useRef(false);

  const expire = useCallback((currentHost: DesktopHost | null | undefined) => {
    setPhase({ kind: 'expired' });
    if (expiredSent.current) return;
    expiredSent.current = true;
    postToHost(currentHost ?? undefined, { type: 'session-expired' });
  }, []);

  const loadProfile = useCallback(
    async (currentHost: DesktopHost | null) => {
      setPhase({ kind: 'loading' });
      try {
        const me = await chatApi.profile();
        if (!me?.userId) throw new ChatApiError('Tài khoản này không dùng được chat nội bộ.', 403);
        setPhase({ kind: 'ready', me });
      } catch (cause) {
        if (cause instanceof ChatApiError && cause.status === 401) expire(currentHost);
        else setPhase({ kind: 'error', message: cause instanceof Error ? cause.message : 'Không tải được chat.' });
      }
    },
    [expire],
  );

  useEffect(() => {
    const found = getDesktopHost() ?? null;
    setHost(found);
    if (location.expired) {
      expire(found);
      return;
    }
    void loadProfile(found);
  }, [expire, loadProfile, location.expired]);

  // API trả 401 mà làm mới phiên bị máy chủ từ chối: báo app xin phiên mới (app tải lại trang).
  useDesktopSessionExpired(host, () => expire(host));

  if (host === undefined || phase.kind === 'loading') {
    return (
      <div className={styles.state} role="status">
        <Loader2 className={styles.spin} aria-hidden="true" />
        Đang tải chat...
      </div>
    );
  }
  if (phase.kind === 'expired') {
    return (
      <div className={styles.state} role="alert">
        <MessageCircle aria-hidden="true" />
        <strong>Phiên đăng nhập đã hết hạn</strong>
        {host ? (
          'Đang đăng nhập lại…'
        ) : (
          <a className={styles.action} href={`/login?next=${encodeURIComponent(`${DESKTOP_CHAT_PATH}${chatSearch(location.target, location.embed)}`)}`}>
            Đăng nhập lại
          </a>
        )}
      </div>
    );
  }
  if (phase.kind === 'error') {
    return (
      <div className={styles.state} role="alert">
        <MessageCircle aria-hidden="true" />
        <strong>Không mở được chat</strong>
        {phase.message}
        <button type="button" className={styles.action} onClick={() => void loadProfile(host)}>
          <RefreshCw aria-hidden="true" />
          Thử lại
        </button>
      </div>
    );
  }
  return <DesktopChatReady me={phase.me} host={host} location={location} onExpired={() => expire(host)} renderUnread={renderUnread} />;
}

function DesktopChatReady({
  me,
  host,
  location,
  onExpired,
  renderUnread,
}: {
  readonly me: MyProfile;
  readonly host: DesktopHost | null;
  readonly location: DesktopChatLocation;
  readonly onExpired: () => void;
  /** Trợ lý tóm tắt tin chưa đọc (trang web truyền khi công ty bật Trợ lý), như khung chat của web. */
  readonly renderUnread?: ChatProviderOptions['renderUnread'];
}) {
  // Có app: "đang mở" theo app báo (`visibility`), mặc định ẨN vì app tạo sẵn cửa sổ và giấu đi lúc khởi động (đoán bằng focus không
  // tin được: trang trong cửa sổ ẩn vẫn có thể giữ focus). Dự phòng: người dùng bấm hay gõ trong trang thì chắc chắn cửa sổ đang hiện;
  // WebView báo trang bị ẩn thì coi là ẩn. Trình duyệt thường: luôn mở (khung chat tự kiểm tab có đang hiện không).
  const [visible, setVisible] = useState(() => !host);

  useEffect(() => {
    if (!host) return undefined;
    const onInteract = () => setVisible(true);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') setVisible(false);
    };
    window.addEventListener('pointerdown', onInteract, true);
    window.addEventListener('keydown', onInteract, true);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pointerdown', onInteract, true);
      window.removeEventListener('keydown', onInteract, true);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [host]);
  const [pending, setPending] = useState<DesktopChatTarget | null>(location.target);
  // Những công việc đang có CỬA SỔ RIÊNG của app (app báo bằng `work-windows`); biểu tượng ở dòng cuộc chat công việc sáng theo tập này. Chỉ có
  // trong trợ lý; mở bằng trình duyệt thì không có cửa sổ nên không có nút.
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set());
  const workDetail = useMemo(
    () => (host ? { openIds, open: (workItemId: string) => postToHost(host, { type: 'work-detail', workItemId }) } : undefined),
    [host, openIds],
  );

  useEffect(() => {
    if (!host) return undefined;
    const onMessage = (event: { data: unknown }) => {
      const message = parseHostMessage(event.data);
      if (!message) return;
      if (message.type === 'visibility') setVisible(message.visible);
      else if (message.type === 'work-windows') setOpenIds(new Set(message.workItemIds));
      // `doc-drag` do tầng kéo thả của shared-ui tự nghe (document-drag.ts); trang chat không cần xử lý thêm.
      else if (message.type === 'open') setPending({ tab: message.tab, ...(message.conversation ? { conversation: message.conversation } : {}), ...(message.work ? { work: message.work } : {}) });
    };
    host.addEventListener('message', onMessage);
    return () => host.removeEventListener('message', onMessage);
  }, [host]);

  return (
    <ChatErrorBoundary>
      <NotificationProvider
        toasts={false}
        // Trang này có CallProvider: báo máy chủ để cuộc gọi đến chỉ đổ chuông ở trợ lý, không ở các tab web (docs/internal-calls.md).
        realtimeClient={host && !location.pane ? 'desktop-chat-calls' : undefined}
        onSessionRevoked={host ? onExpired : undefined}
      >
        <SessionKeepAlive />
        <ChatProvider me={me} surface="page" visible={visible} quiet={Boolean(host)} workDetail={workDetail} renderUnread={renderUnread}>
          <ChatContextMenuBridge />
          <DesktopChatSync
            host={host}
            embed={location.embed}
            visible={visible}
            pending={pending}
            onApplied={() => setPending(null)}
            customers={location.customers}
          />
          <CallProvider me={me.userId}>
            <ChatPanel variant="page" tabs={!location.embed} />
            <CallLayer />
            <ReloadOnNewBuild />
          </CallProvider>
        </ChatProvider>
      </NotificationProvider>
    </ChatErrorBoundary>
  );
}

/**
 * Đồng bộ khung chat với app và thanh địa chỉ: áp đích cần mở (từ URL hay từ app), ghi tham số trang khi đổi tab/đoạn (không tải
 * lại), gửi số chưa đọc và đoạn đang mở cho app, và trong trợ lý thì giữ cửa sổ chat chỉ để chat (liên kết khác đưa ra trình duyệt).
 */
function DesktopChatSync({
  host,
  embed,
  visible,
  pending,
  onApplied,
  customers,
}: {
  readonly host: DesktopHost | null;
  readonly embed: boolean;
  readonly visible: boolean;
  readonly pending: DesktopChatTarget | null;
  readonly onApplied: () => void;
  /** `?segment=customers[&conversation=]`: mở tab con Khách hàng, đúng hội thoại khách (một lần, khi nguồn khách đã gắn). */
  readonly customers?: { readonly conversation?: string };
}) {
  const { tab, setTab, activeId, setActiveId, activeWorkId, setActiveWorkId, unreadMessages, unreadWork, loaded, external } = useChat();
  // Tab con Khách hàng từ tham số trang: chọn tab con ngay; hội thoại khách mở khi nguồn khách đã đăng ký (nguồn nạp sau trang).
  const customersEntry = useRef(customers);
  useEffect(() => {
    if (customersEntry.current) requestListSegment('customers');
  }, []);
  useEffect(() => {
    const entry = customersEntry.current;
    if (!entry || !external.source) return;
    customersEntry.current = undefined;
    if (entry.conversation) external.open(entry.conversation);
  }, [external]);
  const apply = useRef({ setTab, setActiveId, setActiveWorkId });
  apply.current = { setTab, setActiveId, setActiveWorkId };

  const openTarget = useCallback((target: DesktopChatTarget) => {
    const { setTab: changeTab, setActiveId: changeConversation, setActiveWorkId: changeWork } = apply.current;
    changeTab(toChatTab(target.tab));
    if (target.tab === 'internal' && target.conversation) changeConversation(target.conversation);
    if (target.tab === 'work') changeWork(target.work ?? null);
  }, []);

  // Đích cần mở: lần đầu từ tham số trang, sau đó từ tin `open` của app.
  useEffect(() => {
    if (!pending) return;
    openTarget(pending);
    onApplied();
  }, [onApplied, openTarget, pending]);

  const desktopTab = toDesktopTab(tab);
  // Hội thoại khách (nguồn ngoài, ERP Connect) đang mở cũng là "đoạn đang mở": app không báo trùng tin của đúng khách đang xem, tải lại cửa sổ vẫn về đúng khách
  // (mã mở qua `?conversation=` được ChatProvider tự chuyển sang mục ngoài).
  const conversation = desktopTab === 'internal' ? (activeId ?? external.activeId ?? undefined) : undefined;
  const work = desktopTab === 'work' ? (activeWorkId ?? undefined) : undefined;

  // Thanh địa chỉ phản ánh đúng đoạn đang mở (tải lại cửa sổ vẫn về đúng chỗ); thay tại chỗ, không thêm lịch sử, không tải lại.
  useEffect(() => {
    if (pending) return;
    const customerOpen = desktopTab === 'internal' && !activeId && Boolean(external.activeId);
    const next = `${DESKTOP_CHAT_PATH}${chatSearch({ tab: desktopTab, ...(conversation ? { conversation } : {}), ...(work ? { work } : {}) }, embed, customerOpen)}`;
    if (`${window.location.pathname}${window.location.search}` !== next) window.history.replaceState(window.history.state, '', next);
  }, [activeId, conversation, desktopTab, embed, external.activeId, pending, work]);

  // `ready` một lần khi danh sách đã tải; `unread` ngay sau đó và mỗi khi số đổi.
  const readySent = useRef(false);
  const lastUnread = useRef<string | null>(null);
  useEffect(() => {
    if (!host || !loaded) return;
    if (!readySent.current) {
      readySent.current = true;
      postToHost(host, { type: 'ready' });
    }
    const key = `${unreadMessages}:${unreadWork}`;
    if (key === lastUnread.current) return;
    lastUnread.current = key;
    postToHost(host, { type: 'unread', internal: unreadMessages, work: unreadWork });
  }, [host, loaded, unreadMessages, unreadWork]);

  // Tab Trợ lý AI: báo app tenant có phân hệ Trợ lý hay không (sau `ready`, mỗi khi đổi) để app hiện/ẩn tab của nó.
  // Kèm tên Trợ lý AI do công ty đặt để app hiện đúng tên ở thanh điều hướng (app cũ bỏ qua trường lạ).
  const assistantAvailable = useAssistantAvailable();
  const assistantName = useAssistantIdentity().name;
  const lastAssistant = useRef<string | null>(null);
  useEffect(() => {
    const key = `${assistantAvailable}:${assistantName}`;
    if (!host || !loaded || lastAssistant.current === key) return;
    lastAssistant.current = key;
    postToHost(host, { type: 'assistant', available: assistantAvailable, name: assistantName });
  }, [assistantAvailable, assistantName, host, loaded]);

  // `active` chỉ gửi sau `ready` (app biết trang đã sẵn sàng rồi mới nhận trạng thái đoạn đang mở).
  const lastActive = useRef<string | null>(null);
  useEffect(() => {
    if (!host || !loaded) return;
    const message = {
      type: 'active' as const,
      tab: desktopTab,
      ...(conversation ? { conversation } : {}),
      ...(work ? { work } : {}),
      visible,
    };
    const key = JSON.stringify(message);
    if (key === lastActive.current) return;
    lastActive.current = key;
    postToHost(host, message);
  }, [conversation, desktopTab, host, loaded, visible, work]);

  // Trong trợ lý: liên kết người dùng bấm (hoặc `window.open`) không được kéo cửa sổ chat sang trang khác; liên kết tới đoạn chat
  // mở ngay tại chỗ.
  useDesktopLinkGuard(host, openTarget);

  // Ô tìm thống nhất với trợ lý máy tính: Ctrl+K / Ctrl+F đưa con trỏ vào ô tìm của danh sách đang hiện (Esc trong ô thì xoá).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !['k', 'f'].includes(event.key.toLowerCase())) return;
      const input = focusChatSearch(document);
      if (input) event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return null;
}

/** Đưa con trỏ vào ô tìm của danh sách chat đang hiện (nội bộ hoặc công việc); không có thì `null`. */
export function focusChatSearch(root: ParentNode): HTMLInputElement | null {
  const inputs = Array.from(root.querySelectorAll<HTMLInputElement>('[data-chat-search] input'));
  const input = inputs.find((candidate) => !candidate.closest('[hidden]')) ?? null;
  if (input) {
    input.focus();
    input.select();
  }
  return input;
}

/** Chat gặp lỗi bất ngờ: hiện lời báo và nút tải lại thay vì trang trắng. */
class ChatErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean; reason: string }> {
  override state = { failed: false, reason: '' };

  static getDerivedStateFromError(error: unknown): { failed: boolean; reason: string } {
    return { failed: true, reason: (error instanceof Error ? error.message : String(error)).slice(0, 200) };
  }

  override componentDidCatch(error: unknown): void {
    console.error('Trang chat gặp lỗi:', error);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className={styles.state} role="alert">
        <MessageCircle aria-hidden="true" />
        <strong>Chat gặp lỗi</strong>
        {this.state.reason ? <small style={{ color: '#64748b', wordBreak: 'break-word', maxWidth: 320 }}>{this.state.reason}</small> : null}
        <button type="button" className={styles.action} onClick={() => window.location.reload()}>
          <RefreshCw aria-hidden="true" />
          Tải lại
        </button>
      </div>
    );
  }
}
