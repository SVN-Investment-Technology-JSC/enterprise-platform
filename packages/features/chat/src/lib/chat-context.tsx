'use client';

import { userAvatarUrl, type ChatConversationView, type MyProfile } from '@enterprise-platform/contracts-chat';
import type { CoreChatSignal } from '@enterprise-platform/contracts-realtime';
import { toast, useRealtimeEvent, useRealtimeStatus } from '@enterprise-platform/shared-ui';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { chatApi } from './chat-api';
import { previewText } from './chat-model';
import { isLookingAtPage, notifyChat, refreshDesktopPermission, retractChatNotice, useChatSettings } from './desktop-notify';
import { disablePushSubscription, syncPushSubscription, type PushState } from './push-client';
import { ensurePeople, usePeople } from './people-directory';
import { useWorkInbox, type WorkInboxState } from './work-inbox';

/** Mở khung chat từ nơi khác (ví dụ nút "Nhắn tin" ở trang người dùng): kèm cuộc trò chuyện hoặc người cần nhắn. */
export const OPEN_CHAT_EVENT = 'ep-chat:open';

export interface OpenChatDetail {
  readonly conversationId?: string;
  readonly userId?: string;
  /** Mở thẳng luồng trao đổi của một công việc ở tab "Công việc". */
  readonly workItemId?: string;
}

export function openChat(detail: OpenChatDetail = {}): void {
  window.dispatchEvent(new CustomEvent<OpenChatDetail>(OPEN_CHAT_EVENT, { detail }));
}

const HASH = /^#chat\/([0-9a-f-]{36})$/i;
/** `#chat/work/<id công việc>`: mở khung chat ở tab Công việc đúng luồng đó. */
const WORK_HASH = /^#chat\/work\/([0-9a-f-]{36})$/i;
const REFRESH_DEBOUNCE_MS = 300;
const FALLBACK_POLL_MS = 30_000;

export interface ChatContextValue {
  readonly me: MyProfile;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly activeId: string | null;
  readonly setActiveId: (id: string | null) => void;
  readonly conversations: readonly ChatConversationView[];
  readonly unreadTotal: number;
  readonly loaded: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
  /** Đặt (hoặc thay) một cuộc trong danh sách sau khi tạo, đổi tên, đọc... không chờ tải lại cả danh sách. */
  readonly upsert: (conversation: ChatConversationView) => void;
  readonly remove: (conversationId: string) => void;
  /** Mở chat 1-1 với một người (tạo nếu chưa có). */
  readonly openDirect: (userId: string) => Promise<void>;
  /** Trình duyệt này có nhận thông báo đẩy (báo cả khi đóng tab) hay không. */
  readonly push: PushState;
  /** Tab đang chọn của khung chat: tin nhắn trò chuyện hoặc trao đổi công việc. */
  readonly tab: ChatTab;
  readonly setTab: (tab: ChatTab) => void;
  /** Công việc đang mở ở tab Công việc. */
  readonly activeWorkId: string | null;
  readonly setActiveWorkId: (workItemId: string | null) => void;
  /** Hộp thư trao đổi công việc có liên quan tới mình (tab "Công việc"). */
  readonly work: WorkInboxState;
}

export type ChatTab = 'messages' | 'work';

const ChatContext = createContext<ChatContextValue | null>(null);

export function useChat(): ChatContextValue {
  const value = useContext(ChatContext);
  if (!value) throw new Error('useChat phải nằm trong ChatProvider.');
  return value;
}

/**
 * Trạng thái chung của chat cho cả trang: danh sách cuộc trò chuyện, số tin chưa đọc, cuộc đang mở. Nghe tín hiệu
 * `core.chat.changed` để làm mới (gộp các tín hiệu liền nhau), báo tin mới bằng thông báo Windows khi người dùng
 * không đang xem đúng cuộc đó. Mất kết nối realtime thì hỏi lại định kỳ.
 */
export function ChatProvider({ me, children }: { me: MyProfile; children: ReactNode }) {
  const [open, setOpenState] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTabState] = useState<ChatTab>('messages');
  const [activeWorkId, setActiveWorkId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<readonly ChatConversationView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connected = useRealtimeStatus();
  const { byId } = usePeople();
  const { settings, permission } = useChatSettings();
  const [push, setPush] = useState<PushState>('off');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingNotices = useRef(new Set<string>());
  const state = useRef({ open, activeId, byId, conversations, tab, activeWorkId });
  state.current = { open, activeId, byId, conversations, tab, activeWorkId };

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    if (next) refreshDesktopPermission();
  }, []);
  const setTab = useCallback((next: ChatTab) => setTabState(next), []);
  const openWork = useCallback(
    (workItemId: string) => {
      setTabState('work');
      setActiveWorkId(workItemId);
      setOpen(true);
    },
    [setOpen],
  );
  const nameOfUser = useCallback(
    (userId: string) => state.current.byId.get(userId.toLowerCase())?.fullName ?? 'Đồng nghiệp',
    [],
  );
  const isWatchingWork = useCallback(
    (workItemId: string) => {
      const current = state.current;
      return current.open && current.tab === 'work' && current.activeWorkId === workItemId;
    },
    [],
  );
  const work = useWorkInbox({ meId: me.userId, nameOf: nameOfUser, isWatching: isWatchingWork, onOpenWork: openWork });

  const notifyNew = useCallback((items: readonly ChatConversationView[]) => {
    for (const messageId of [...pendingNotices.current]) {
      const conversation = items.find((item) => item.lastMessage?.id === messageId);
      if (!conversation?.lastMessage) continue;
      pendingNotices.current.delete(messageId);
      const current = state.current;
      // Đang nhìn đúng cuộc này (khung mở, tab đang xem, cửa sổ đang chọn) thì tin hiện ngay trước mắt, không cần báo.
      const watching = current.open && current.tab === 'messages' && current.activeId === conversation.id && isLookingAtPage();
      if (conversation.muted || watching || conversation.lastMessage.senderId.toLowerCase() === me.userId.toLowerCase()) continue;
      const nameOf = (userId: string) => current.byId.get(userId.toLowerCase())?.fullName ?? 'Đồng nghiệp';
      const sender = conversation.lastMessage.senderId;
      const senderPerson = current.byId.get(sender.toLowerCase());
      const title =
        conversation.kind === 'direct' ? nameOf(sender) : `${nameOf(sender)} · ${conversation.title ?? 'Nhóm'}`;
      const body = previewText(conversation.lastMessage, { me: me.userId, kind: 'direct', nameOf });
      const heading = conversation.unreadMentionCount > 0 ? `${title} nhắc đến bạn` : title;
      const openConversation = () => {
        setTabState('messages');
        setActiveId(conversation.id);
        setOpen(true);
      };
      void notifyChat({
        id: messageId,
        title: heading,
        body,
        icon: senderPerson?.avatarVersion != null ? userAvatarUrl(sender, senderPerson.avatarVersion) : undefined,
        onClick: openConversation,
        // Báo ngay trong trang, không cần quyền thông báo của trình duyệt; mỗi cuộc giữ một toast (tin sau thay tin trước).
        inApp: () =>
          toast(
            { title: heading, description: body },
            { id: `ep-chat:${conversation.id}`, duration: 6_000, action: { label: 'Xem', onClick: openConversation } },
          ),
      });
    }
    // Tin không còn là tin mới nhất (đã có tin khác đè) thì thôi báo, tránh dồn thông báo cũ.
    if (pendingNotices.current.size > 20) pendingNotices.current.clear();
  }, [me.userId, setOpen]);

  const refresh = useCallback(async () => {
    try {
      const list = await chatApi.conversations();
      if (!Array.isArray(list?.items)) throw new Error('Không tải được danh sách trò chuyện.');
      setConversations(list.items);
      setError(null);
      setLoaded(true);
      notifyNew(list.items);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được danh sách trò chuyện.');
      setLoaded(true);
    }
  }, [notifyNew]);

  const scheduleRefresh = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void refresh(), REFRESH_DEBOUNCE_MS);
  }, [refresh]);

  useEffect(() => {
    void ensurePeople();
    void refresh();
    return () => clearTimeout(timer.current);
  }, [refresh]);

  useRealtimeEvent(
    'core.chat.changed',
    (event) => {
      const signal = event.data as CoreChatSignal;
      if (signal.change === 'message.created' && signal.messageId && signal.actorUserId.toLowerCase() !== me.userId.toLowerCase()) {
        pendingNotices.current.add(signal.messageId);
      }
      // Tin bị thu hồi: bỏ khỏi hàng chờ báo và đóng thông báo Windows của tin đó (nội dung đã rút lại không còn treo lại).
      if (signal.change === 'message.deleted' && signal.messageId) {
        pendingNotices.current.delete(signal.messageId);
        retractChatNotice(signal.messageId);
        // Toast đang hiện của cuộc này có thể đang mang nội dung tin vừa rút lại: tắt luôn (toast mỗi cuộc chỉ giữ một).
        if (signal.conversationId) toast.dismiss(`ep-chat:${signal.conversationId}`);
      }
      if (signal.change === 'members.changed') void ensurePeople();
      scheduleRefresh();
    },
    (isConnected) => {
      if (isConnected) scheduleRefresh();
    },
  );

  // Không có kết nối realtime (mất mạng, máy chủ realtime tắt): hỏi lại định kỳ để số tin chưa đọc vẫn đúng.
  useEffect(() => {
    if (connected) return;
    const poll = setInterval(() => void refresh(), FALLBACK_POLL_MS);
    return () => clearInterval(poll);
  }, [connected, refresh]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshDesktopPermission();
        scheduleRefresh();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [scheduleRefresh]);

  const upsert = useCallback((conversation: ChatConversationView) => {
    setConversations((current) => {
      const rest = current.filter((item) => item.id !== conversation.id);
      return [conversation, ...rest].sort(compareConversations);
    });
  }, []);

  const remove = useCallback((conversationId: string) => {
    setConversations((current) => current.filter((item) => item.id !== conversationId));
    setActiveId((current) => (current === conversationId ? null : current));
  }, []);

  const openDirect = useCallback(
    async (userId: string) => {
      const conversation = await chatApi.direct(userId);
      upsert(conversation);
      setTabState('messages');
      setActiveId(conversation.id);
      setOpen(true);
    },
    [setOpen, upsert],
  );

  // Liên kết `#chat/<id>` (từ thông báo "được nhắc tên") và sự kiện mở chat từ màn hình khác.
  useEffect(() => {
    const fromHash = () => {
      const workMatch = WORK_HASH.exec(window.location.hash);
      if (workMatch) {
        openWork(workMatch[1].toLowerCase());
        window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
        return;
      }
      const match = HASH.exec(window.location.hash);
      if (!match) return;
      setTabState('messages');
      setActiveId(match[1].toLowerCase());
      setOpen(true);
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    };
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<OpenChatDetail>).detail ?? {};
      if (detail.workItemId) openWork(detail.workItemId);
      else if (detail.userId) void openDirect(detail.userId).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
      else {
        setTabState('messages');
        if (detail.conversationId) setActiveId(detail.conversationId);
        setOpen(true);
      }
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    window.addEventListener(OPEN_CHAT_EVENT, onOpen);
    return () => {
      window.removeEventListener('hashchange', fromHash);
      window.removeEventListener(OPEN_CHAT_EVENT, onOpen);
    };
  }, [openDirect, openWork, setOpen]);

  // Thông báo đẩy theo cài đặt "Thông báo Windows": bật và được phép thì đăng ký (làm mới mỗi lần mở trang), tắt thì huỷ.
  useEffect(() => {
    let active = true;
    if (settings.desktop && permission === 'granted') {
      void syncPushSubscription(me.userId).then((state) => active && setPush(state));
    } else {
      setPush(permission === 'granted' || permission === 'default' ? 'off' : 'no-permission');
      if (!settings.desktop) void disablePushSubscription();
    }
    return () => {
      active = false;
    };
  }, [me.userId, permission, settings.desktop]);

  // Bấm vào thông báo đẩy khi tab này đang mở: service worker nhờ tab mở đúng cuộc trò chuyện.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; conversationId?: unknown } | null;
      if (data?.type !== 'ep-chat:open' || typeof data.conversationId !== 'string' || !data.conversationId) return;
      setTabState('messages');
      setActiveId(data.conversationId);
      setOpen(true);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [setOpen]);

  // Chấm đỏ của biểu tượng chat gộp tin chưa đọc của trò chuyện và của trao đổi công việc có liên quan.
  const unreadTotal = useMemo(
    () => conversations.filter((item) => !item.muted).reduce((sum, item) => sum + item.unreadCount, 0) + (work.available ? work.unread.total : 0),
    [conversations, work.available, work.unread.total],
  );

  const value = useMemo<ChatContextValue>(
    () => ({ me, open, setOpen, activeId, setActiveId, conversations, unreadTotal, loaded, error, refresh, upsert, remove, openDirect, push, tab, setTab, activeWorkId, setActiveWorkId, work }),
    [me, open, setOpen, activeId, conversations, unreadTotal, loaded, error, refresh, upsert, remove, openDirect, push, tab, setTab, activeWorkId, work],
  );
  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function compareConversations(a: ChatConversationView, b: ChatConversationView): number {
  if (a.kind === 'company' && b.kind !== 'company') return -1;
  if (b.kind === 'company' && a.kind !== 'company') return 1;
  return (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt);
}
