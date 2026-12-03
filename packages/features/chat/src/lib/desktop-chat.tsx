'use client';

import type { MyProfile } from '@enterprise-platform/contracts-chat';
import { NotificationProvider, SESSION_EXPIRED_EVENT, SessionKeepAlive } from '@enterprise-platform/shared-ui';
import { Loader2, MessageCircle, RefreshCw } from 'lucide-react';
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChatApiError, chatApi } from './chat-api';
import { ChatProvider, useChat, type ChatTab } from './chat-context';
import { ChatPanel } from './chat-panel';
import {
  DESKTOP_CHAT_PATH,
  chatSearch,
  classifyLink,
  classifyWindowOpen,
  getDesktopHost,
  isUserGesture,
  parseChatLocation,
  parseHostMessage,
  postToHost,
  type DesktopChatLocation,
  type DesktopChatTab,
  type DesktopChatTarget,
  type DesktopHost,
} from './desktop-bridge';
import styles from './desktop-chat.module.scss';

const toChatTab = (tab: DesktopChatTab): ChatTab => (tab === 'work' ? 'work' : 'messages');
const toDesktopTab = (tab: ChatTab): DesktopChatTab => (tab === 'work' ? 'work' : 'internal');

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
export function DesktopChat({ search }: { readonly search: string }) {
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
  useEffect(() => {
    if (host === undefined) return undefined;
    const onExpired = () => expire(host);
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [expire, host]);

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
          'Trợ lý đang đăng nhập lại, vui lòng đợi trong giây lát.'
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
  return <DesktopChatReady me={phase.me} host={host} location={location} onExpired={() => expire(host)} />;
}

function DesktopChatReady({
  me,
  host,
  location,
  onExpired,
}: {
  readonly me: MyProfile;
  readonly host: DesktopHost | null;
  readonly location: DesktopChatLocation;
  readonly onExpired: () => void;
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

  useEffect(() => {
    if (!host) return undefined;
    const onMessage = (event: { data: unknown }) => {
      const message = parseHostMessage(event.data);
      if (!message) return;
      if (message.type === 'visibility') setVisible(message.visible);
      else setPending({ tab: message.tab, ...(message.conversation ? { conversation: message.conversation } : {}), ...(message.work ? { work: message.work } : {}) });
    };
    host.addEventListener('message', onMessage);
    return () => host.removeEventListener('message', onMessage);
  }, [host]);

  return (
    <ChatErrorBoundary>
      <NotificationProvider
        toasts={false}
        realtimeClient={host ? 'desktop-chat' : undefined}
        onSessionRevoked={host ? onExpired : undefined}
      >
        <SessionKeepAlive />
        <ChatProvider me={me} surface="page" visible={visible} quiet={Boolean(host)}>
          <DesktopChatSync host={host} embed={location.embed} visible={visible} pending={pending} onApplied={() => setPending(null)} />
          <ChatPanel variant="page" tabs={!location.embed} />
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
}: {
  readonly host: DesktopHost | null;
  readonly embed: boolean;
  readonly visible: boolean;
  readonly pending: DesktopChatTarget | null;
  readonly onApplied: () => void;
}) {
  const { tab, setTab, activeId, setActiveId, activeWorkId, setActiveWorkId, unreadMessages, unreadWork, loaded } = useChat();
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
  const conversation = desktopTab === 'internal' ? (activeId ?? undefined) : undefined;
  const work = desktopTab === 'work' ? (activeWorkId ?? undefined) : undefined;

  // Thanh địa chỉ phản ánh đúng đoạn đang mở (tải lại cửa sổ vẫn về đúng chỗ); thay tại chỗ, không thêm lịch sử, không tải lại.
  useEffect(() => {
    if (pending) return;
    const next = `${DESKTOP_CHAT_PATH}${chatSearch({ tab: desktopTab, ...(conversation ? { conversation } : {}), ...(work ? { work } : {}) }, embed)}`;
    if (`${window.location.pathname}${window.location.search}` !== next) window.history.replaceState(window.history.state, '', next);
  }, [conversation, desktopTab, embed, pending, work]);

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

  // Trong trợ lý: liên kết người dùng bấm (hoặc `window.open`) không được kéo cửa sổ chat sang trang khác.
  useEffect(() => {
    if (!host) return undefined;
    const origin = window.location.origin;
    const onClick = (event: MouseEvent) => {
      // Tải tệp do code tạo thẻ `<a>` rồi bấm (không phải người dùng bấm): để WebView tải về như web.
      if (!isUserGesture(event) || event.defaultPrevented) return;
      const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.hasAttribute('download')) return;
      const action = classifyLink(anchor.getAttribute('href') ?? '', origin);
      if (action.kind === 'ignore') return;
      event.preventDefault();
      if (action.kind === 'chat') openTarget(action.target);
      else postToHost(host, { type: 'open-external', url: action.url });
    };
    const originalOpen = window.open;
    window.open = ((url?: string | URL) => {
      const action = url ? classifyWindowOpen(String(url), origin) : ({ kind: 'ignore' } as const);
      if (action.kind === 'chat') openTarget(action.target);
      else if (action.kind === 'external') postToHost(host, { type: 'open-external', url: action.url });
      return null;
    }) as typeof window.open;
    // Thả tệp ra ngoài ô soạn: WebView sẽ mở tệp thay cho trang chat; chặn lại (ô soạn tự xử lý phần thả vào nó).
    const onDragOver = (event: DragEvent) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    };
    const onDrop = (event: DragEvent) => {
      if (!event.defaultPrevented) event.preventDefault();
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('auxclick', onClick, true);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
      window.open = originalOpen;
    };
  }, [host, openTarget]);

  return null;
}

/** Chat gặp lỗi bất ngờ: hiện lời báo và nút tải lại thay vì trang trắng. */
class ChatErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    console.warn('Trang chat gặp lỗi:', error);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className={styles.state} role="alert">
        <MessageCircle aria-hidden="true" />
        <strong>Chat gặp lỗi</strong>
        <button type="button" className={styles.action} onClick={() => window.location.reload()}>
          <RefreshCw aria-hidden="true" />
          Tải lại
        </button>
      </div>
    );
  }
}
