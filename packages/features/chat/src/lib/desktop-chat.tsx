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
  useDesktopLinkGuard,
  useDesktopSessionExpired,
  workDetailFor,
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
import { ChatProvider, useChat, type ChatTab } from './chat-context';
import { ChatContextMenuBridge } from './chat-context-menu-bridge';
import { ChatPanel } from './chat-panel';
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
  // Công việc đang hiện chi tiết ở khung bên trái của app (null: đóng). Chỉ có trong trợ lý; mở bằng trình duyệt thì không có khung nên
  // không có nút.
  const [detailId, setDetailId] = useState<string | null>(null);
  /** Giá trị gần nhất app và trang đã thống nhất (trang gửi đi hoặc app báo về): để không gửi lại đúng điều app vừa báo (tránh dội qua lại). */
  const detailAck = useRef<string | null>(null);
  const workDetail = useMemo(
    () => (host ? { openId: detailId, toggle: (workItemId: string) => setDetailId((current) => (current === workItemId ? null : workItemId)) } : undefined),
    [detailId, host],
  );

  useEffect(() => {
    if (!host) return undefined;
    const onMessage = (event: { data: unknown }) => {
      const message = parseHostMessage(event.data);
      if (!message) return;
      if (message.type === 'visibility') setVisible(message.visible);
      else if (message.type === 'work-detail') {
        detailAck.current = message.workItemId;
        setDetailId(message.workItemId);
      }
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
        realtimeClient={host ? 'desktop-chat-calls' : undefined}
        onSessionRevoked={host ? onExpired : undefined}
      >
        <SessionKeepAlive />
        <ChatProvider me={me} surface="page" visible={visible} quiet={Boolean(host)} workDetail={workDetail}>
          <ChatContextMenuBridge />
          <DesktopChatSync
            host={host}
            embed={location.embed}
            visible={visible}
            pending={pending}
            onApplied={() => setPending(null)}
            detailId={detailId}
            setDetailId={setDetailId}
            detailAck={detailAck}
          />
          <CallProvider me={me.userId}>
            <ChatPanel variant="page" tabs={!location.embed} />
            <CallLayer />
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
  detailId,
  setDetailId,
  detailAck,
}: {
  readonly host: DesktopHost | null;
  readonly embed: boolean;
  readonly visible: boolean;
  readonly pending: DesktopChatTarget | null;
  readonly onApplied: () => void;
  readonly detailId: string | null;
  readonly setDetailId: (workItemId: string | null) => void;
  readonly detailAck: { current: string | null };
}) {
  const { tab, setTab, activeId, setActiveId, activeWorkId, setActiveWorkId, unreadMessages, unreadWork, loaded, work: inbox } = useChat();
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

  // Tab Trợ lý AI: báo app tenant có phân hệ Trợ lý hay không (sau `ready`, mỗi khi đổi) để app hiện/ẩn tab của nó.
  const assistantAvailable = useAssistantAvailable();
  const lastAssistant = useRef<boolean | null>(null);
  useEffect(() => {
    if (!host || !loaded || lastAssistant.current === assistantAvailable) return;
    lastAssistant.current = assistantAvailable;
    postToHost(host, { type: 'assistant', available: assistantAvailable });
  }, [assistantAvailable, host, loaded]);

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

  // Khung chi tiết công việc (`work-detail`) KHÔNG tự mở khi chọn cuộc chat: chỉ mở khi người dùng bấm nút "Xem chi tiết công việc" ở dòng
  // chat hoặc "Chi tiết" ở đầu khung chat (hoặc app báo lại). Khi đang mở mà đổi cuộc chat: theo công việc của cuộc mới; sang chat nội bộ
  // hay chat chung của dự án (không có công việc) thì đóng. Cửa sổ chat ẩn đi (đổi sang tab Thông báo hay thu về biểu tượng) cũng đóng.
  const channel = activeWorkId ? inbox.find(activeWorkId) : undefined;
  const followed = workDetailFor({
    tab: desktopTab,
    activeWorkId,
    inboxLoaded: inbox.loaded,
    available: inbox.available,
    channelKind: channel?.kind,
  });
  const activeKey = `${desktopTab}|${activeWorkId ?? ''}`;
  const lastActiveKey = useRef(activeKey);
  const following = useRef(false);
  const detailRef = useRef(detailId);
  detailRef.current = detailId;
  useEffect(() => {
    if (activeKey !== lastActiveKey.current) {
      lastActiveKey.current = activeKey;
      following.current = detailRef.current !== null;
    }
    if (!following.current) return;
    // Hộp thư công việc chưa tải xong thì chưa phân biệt được kênh công việc với kênh dự án: chờ lần chạy sau.
    if (followed === undefined) return;
    following.current = false;
    setDetailId(followed);
  }, [activeKey, followed, setDetailId]);
  useEffect(() => {
    if (!visible && detailRef.current !== null) setDetailId(null);
  }, [setDetailId, visible]);

  // Báo app mỗi khi công việc đang hiện chi tiết đổi (kể cả `null` để đóng). Không gửi `null` đầu tiên (app mặc định chưa có khung).
  useEffect(() => {
    if (!host || !loaded || detailId === detailAck.current) return;
    detailAck.current = detailId;
    postToHost(host, { type: 'work-detail', workItemId: detailId });
  }, [detailAck, detailId, host, loaded]);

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
