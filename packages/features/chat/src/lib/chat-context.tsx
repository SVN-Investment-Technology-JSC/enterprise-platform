'use client';

import { chatConversationNoticeTag, chatExternalNoticeTag, isChatCompanyWide, userAvatarUrl, type ChatConversationView, type MyProfile } from '@enterprise-platform/contracts-chat';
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
import { ChatApiError, chatApi } from './chat-api';
import type { ChatListItem, ChatListAlert, ChatListSource, ChatListViewer } from './chat-list-source';
import { useChatListSource } from './chat-list-source.client';
import { requestListSegment } from './chat-list-segment';
import { coalesceRefresh, planListRefresh, reconnectDelay, refreshDelay, shouldRefreshOnVisible } from './chat-refresh-plan';
import { previewText } from './chat-model';
import { ensureAliases, getAliasSnapshot, resolvePersonName } from './contact-aliases';
import { applyPrefs, comparePinned, isMutedNow, unreadWeight, type PrefsPatch } from './conversation-prefs';
import { isLookingAtPage, notifyChat, refreshDesktopPermission, retractChatNotice, setChatHostQuiet, useChatSettings } from './desktop-notify';
import { disablePushSubscription, syncPushSubscription, type PushState } from './push-client';
import { invalidateServerSettings } from './chat-server-settings';
import { inviteTokenFromHash } from './group-model';
import { JoinGroupDialog } from './join-group-dialog';
import { describeStop, liveLocation } from './location/live-location';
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
/**
 * `#chat/khach` (tab con Khách hàng) hoặc `#chat/khach/<id hội thoại khách>`: mở khung chat ở tab Khách hàng, đúng hội thoại (cả khi không phải khách của mình).
 * Mục của nguồn ngoài có mã riêng `p~<mã-dn>~<id>` (hội thoại mình là khách ở doanh nghiệp khác, ERP Connect) cũng mở được.
 */
const CUSTOMER_HASH = /^#chat\/khach(?:\/((?:p~[a-z0-9]+(?:-[a-z0-9]+)*~)?[0-9a-f-]{36}))?$/i;
/** `#chat/work/<id công việc>`: mở khung chat ở tab Công việc đúng luồng đó. */
const WORK_HASH = /^#chat\/work\/([0-9a-f-]{36})$/i;
const REFRESH_DEBOUNCE_MS = 300;
const FALLBACK_POLL_MS = 30_000;
const SELF_PREFS_ECHO_MS = 3_000;

export interface ChatContextValue {
  readonly me: MyProfile;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly activeId: string | null;
  readonly setActiveId: (id: string | null) => void;
  readonly conversations: readonly ChatConversationView[];
  readonly unreadTotal: number;
  /**
   * Số chưa đọc của tab "Tin nhắn" / "Chat nội bộ": chat nội bộ cộng hội thoại ngoài chen trong danh sách (khách của mình ở ERP Connect, trừ hội thoại đã tắt
   * thông báo); `unreadTotal = unreadMessages + unreadWork`.
   */
  readonly unreadMessages: number;
  /** Số chưa đọc của riêng chat công việc (0 khi tenant không có chat công việc). */
  readonly unreadWork: number;
  /** Khung chat là cả trang (`/desktop/chat`) thay vì khung nổi: không có nút đóng, "đang mở" theo việc cửa sổ có đang hiện. */
  readonly surface: ChatSurface;
  readonly loaded: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
  /** Đặt (hoặc thay) một cuộc trong danh sách sau khi tạo, đổi tên, đọc... không chờ tải lại cả danh sách. */
  readonly upsert: (conversation: ChatConversationView) => void;
  readonly remove: (conversationId: string) => void;
  /** Ghim, tắt thông báo, đánh dấu chưa đọc hoặc ẩn một cuộc (cập nhật ngay; lỗi thì tải lại và báo). */
  readonly setConversationPrefs: (conversationId: string, patch: ConversationPrefsChange) => Promise<void>;
  /** "Đánh dấu đã đọc" từ menu: đặt số chưa đọc về 0 ngay và ghi mốc đọc. */
  readonly markConversationRead: (conversationId: string) => Promise<void>;
  /** "Đánh dấu đã đọc tất cả" các cuộc trò chuyện: đặt về 0 ngay, máy chủ ghi trong một lệnh; trả số cuộc vừa đánh dấu (0 nếu lỗi hoặc bấm lặp). */
  readonly markAllRead: () => Promise<number>;
  /** Xoá hội thoại phía mình; lỗi thì ném ra để hộp xác nhận hiện. */
  readonly deleteConversation: (conversationId: string) => Promise<void>;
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
  /** Cửa sổ chi tiết công việc của trợ lý (nút "Xem chi tiết công việc"); vắng ở chat web thường. */
  readonly workDetail?: WorkDetailControl;
  /** Mở Trợ lý để tạo việc từ một tin nhắn. */
  readonly createTask?: (prompt: string) => void;
  /** Tóm tắt tin chưa đọc của cuộc nhóm (Trợ lý). */
  readonly renderUnread?: (props: ChatUnreadProps) => ReactNode;
  /** Hội thoại ngoài chen vào danh sách Tin nhắn (khách của mình): nguồn đã đăng ký, các mục, mục đang mở. */
  readonly external: ChatExternalState;
}

/**
 * Hội thoại NGOÀI (nguồn đăng ký qua `registerChatListSource`, ví dụ khách của mình ở ERP Connect). Provider tải suốt (không chỉ khi khung mở) để biểu tượng chat
 * đếm cả tin khách chưa đọc và báo tin khách mới như tin chat nội bộ.
 */
export interface ChatExternalState {
  readonly source: ChatListSource | null;
  readonly items: readonly ChatListItem[];
  /** Mục đang XEM ở tab Khách hàng theo bộ lọc của nguồn (mặc định = `items`); chỉ `items` tính chấm đỏ. */
  readonly listItems: readonly ChatListItem[];
  /** Tổng tin chưa đọc của các mục ngoài, trừ mục đã tắt thông báo. */
  readonly unread: number;
  /** Mục ngoài đang mở ở khung bên phải (null = không mở mục ngoài nào). */
  readonly activeId: string | null;
  /** Chọn một mục ngoài (đóng cuộc nội bộ đang mở); không tự mở khung chat. */
  readonly open: (id: string) => void;
  readonly close: () => void;
  /** Xin nguồn tải lại ngay (sau khi mời khách, đọc tin...). */
  readonly reload: () => void;
  /**
   * Sửa tạm một mục trên màn hình trước khi nguồn tải lại (ghim, tắt thông báo, đánh dấu đọc có hiệu lực ngay như chat nội bộ); `null` là bỏ mục khỏi danh
   * sách (ẩn, xoá, rời nhóm). Lần tải kế tiếp của nguồn thay bằng dữ liệu thật.
   */
  readonly update: (id: string, patch: Partial<ChatListItem> | null) => void;
  readonly viewer: ChatListViewer;
}

/** Mục ngoài còn đang tắt thông báo: như cuộc nội bộ, tắt có hạn (`mutedUntil`) hết hạn là tự bật lại. */
function externalMuted(item: Pick<ChatListItem, 'muted' | 'mutedUntil'>): boolean {
  return isMutedNow({ muted: Boolean(item.muted), mutedUntil: item.mutedUntil ?? null });
}

/**
 * Số chưa đọc của các mục ngoài cho chấm đỏ, cùng luật với cuộc chat nội bộ (`unreadWeight`): mục đang tắt thông báo chỉ tính tin nhắc tên mình; không có tin chưa
 * đọc mà đã "Đánh dấu chưa đọc" thì tính 1.
 */
export function externalUnread(items: readonly Pick<ChatListItem, 'unreadCount' | 'muted' | 'mutedUntil' | 'markedUnread' | 'mentionCount'>[]): number {
  return items.reduce(
    (sum, item) => sum + unreadWeight({ unread: Math.max(0, item.unreadCount), markedUnread: item.markedUnread, muted: externalMuted(item), mentions: item.mentionCount }),
    0,
  );
}

/** Mốc số chưa đọc / số @nhắc của một mục ngoài ở lần tải trước (để biết mục nào vừa có tin mới). */
export interface ExternalSeen {
  readonly unread: number;
  readonly mentions: number;
}

export function externalSeenOf(items: readonly ChatListItem[]): Map<string, ExternalSeen> {
  return new Map(items.map((item) => [item.id, { unread: item.unreadCount, mentions: item.mentionCount ?? 0 }]));
}

/**
 * Mục ngoài vừa có tin chưa đọc MỚI so với lần tải trước (số chưa đọc tăng), để báo như tin chat nội bộ. Lần tải đầu (`previous` null) chỉ ghi mốc, không báo
 * (tin cũ đã có trước khi mở trang). Mục đang tắt thông báo chỉ báo khi tin mới nhắc đích danh mình (số @nhắc tăng), như cuộc nội bộ (`notifyNew`).
 */
export function freshExternalItems(previous: ReadonlyMap<string, ExternalSeen> | null, items: readonly ChatListItem[]): ChatListItem[] {
  if (!previous) return [];
  return items.filter((item) => {
    const before = previous.get(item.id);
    if (item.unreadCount <= (before?.unread ?? 0)) return false;
    return !externalMuted(item) || externalMentioned(before, item);
  });
}

/** Số @nhắc mình của mục tăng so với mốc trước. */
function externalMentioned(before: ExternalSeen | undefined, item: ChatListItem): boolean {
  return (item.mentionCount ?? 0) > (before?.mentions ?? 0);
}

/** Tin chữ chưa đọc lúc mở một cuộc nhóm, cũ trước; số tài khoản, giấy tờ đã che. */
export interface ChatUnreadProps {
  /** Tên cuộc trò chuyện. */
  readonly subject: string;
  readonly notes: readonly { readonly at: string; readonly by: string; readonly text: string }[];
  /** Cuộn tới tin ở vị trí `index` trong `notes`. */
  readonly onOpenNote: (index: number) => void;
}

/** `assistant`: tab Trợ lý AI (khung chat của savina-agent), chỉ có khi tenant có phân hệ Trợ lý (xem `assistant-pane.tsx`). */
export type ChatTab = 'messages' | 'work' | 'assistant';

/**
 * Cửa sổ "chi tiết công việc" RIÊNG của trợ lý (chỉ có khi nhúng trong trợ lý; vắng thì chat web thường không có nút nào). Mỗi công việc một
 * cửa sổ của app. `openIds`: các công việc đang có cửa sổ (app báo; biểu tượng ở dòng sáng). `open(id)`: yêu cầu app mở cửa sổ của công
 * việc đó, hoặc đưa lên trước nếu đã mở (không bật/tắt: đóng cửa sổ bằng nút của chính nó).
 */
export interface WorkDetailControl {
  readonly openIds: ReadonlySet<string>;
  readonly open: (workItemId: string) => void;
}

/** `floating`: nút tròn và khung nổi trong mọi trang (mặc định). `page`: trang chat riêng (cửa sổ chat của trợ lý máy tính). */
export type ChatSurface = 'floating' | 'page';

export interface ChatProviderOptions {
  readonly surface?: ChatSurface;
  /**
   * Chỉ cho `surface: 'page'`: cửa sổ chat đang hiện cho người dùng. Đây là "khung đang mở": ẩn thì không đánh dấu đã xem, không
   * tải lại luồng công việc (tải luồng là đã đọc). Mặc định `true`.
   */
  readonly visible?: boolean;
  /**
   * Chạy trong trợ lý máy tính: không báo tin (app báo), không xin quyền thông báo, không đăng ký Web Push hay service worker.
   */
  readonly quiet?: boolean;
  /** Chỉ trong trợ lý: mở cửa sổ chi tiết công việc; có thì mỗi dòng chat công việc có nút chi tiết. */
  readonly workDetail?: WorkDetailControl;
  /** Có thì tin nhắn có mục "Tạo việc"; khung chat tự thu lại để không che ngăn Trợ lý. */
  readonly onCreateTask?: (prompt: string) => void;
  /** Có thì cuộc nhóm mở ra với từ 15 tin chưa đọc hiện bản tóm tắt phần chưa đọc dưới thanh tin ghim. */
  readonly renderUnread?: (props: ChatUnreadProps) => ReactNode;
}

export type ConversationPrefsChange = PrefsPatch & { readonly hidden?: boolean };

const ChatContext = createContext<ChatContextValue | null>(null);

/** Bộ dựng "Trợ lý tóm tắt tin chưa đọc" của khung chat đang bao (vắng: không trong ChatProvider, hoặc công ty chưa bật Trợ lý). Khung chat khách dùng chung. */
export function useChatUnreadRenderer(): ChatContextValue['renderUnread'] {
  return useContext(ChatContext)?.renderUnread;
}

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
export function ChatProvider({ me, children, surface = 'floating', visible = true, quiet = false, workDetail, onCreateTask, renderUnread }: { me: MyProfile; children: ReactNode } & ChatProviderOptions) {
  // Đặt ngay trong lần dựng (trước các effect con) để không có thông báo nào lọt ra trước khi chế độ im lặng có hiệu lực.
  if (quiet) setChatHostQuiet(true);
  useEffect(() => {
    if (!quiet) return undefined;
    setChatHostQuiet(true);
    return () => setChatHostQuiet(false);
  }, [quiet]);
  const [openState, setOpenState] = useState(false);
  // Trang chat riêng luôn "mở" khi cửa sổ đang hiện; khung nổi thì do nút chat quyết.
  const open = surface === 'page' ? visible : openState;
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTabState] = useState<ChatTab>('messages');
  /** Mã mời nhóm từ liên kết `#chat/join/<mã>`: hiện hộp "Tham gia nhóm". */
  const [joinToken, setJoinToken] = useState<string | null>(null);
  const [activeWorkId, setActiveWorkId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<readonly ChatConversationView[]>([]);
  // Hội thoại ngoài (khách của mình): nguồn do nơi khác đăng ký; tải suốt để chấm đỏ của biểu tượng chat có cả tin khách.
  const listSource = useChatListSource();
  const [externalItems, setExternalItems] = useState<readonly ChatListItem[]>([]);
  /** Danh sách theo bộ lọc của nguồn (null = như `externalItems`). */
  const [externalView, setExternalView] = useState<readonly ChatListItem[] | null>(null);
  const [externalVersion, setExternalVersion] = useState(0);
  const [activeExternalId, setActiveExternalId] = useState<string | null>(null);
  const externalSeen = useRef<Map<string, ExternalSeen> | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connected = useRealtimeStatus();
  const { byId } = usePeople();
  const { settings, permission } = useChatSettings();
  const [push, setPush] = useState<PushState>('off');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Lúc tín hiệu đầu tiên của đợt làm mới đang chờ (0 = chưa có đợt nào): để debounce không bị "đói" khi tin tới dồn dập. */
  const firstPendingAt = useRef(0);
  const pendingNotices = useRef(new Set<string>());
  /** Lúc thiết bị này vừa tự đổi tuỳ chọn: tín hiệu `prefs.changed` dội lại ngay sau đó không cần tải lại. */
  const lastSelfPrefsAt = useRef(0);
  const state = useRef({ open, activeId, byId, conversations, tab, activeWorkId, activeExternalId, externalItems, listSource });
  state.current = { open, activeId, byId, conversations, tab, activeWorkId, activeExternalId, externalItems, listSource };

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    if (next && !quiet) refreshDesktopPermission();
  }, [quiet]);
  const createTask = useMemo(
    () =>
      onCreateTask &&
      ((prompt: string) => {
        setOpen(false);
        onCreateTask(prompt);
      }),
    [onCreateTask, setOpen],
  );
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
  const closeWorkIfActive = useCallback((workItemId: string) => setActiveWorkId((current) => (current === workItemId ? null : current)), []);
  const work = useWorkInbox({ meId: me.userId, nameOf: nameOfUser, isWatching: isWatchingWork, onOpenWork: openWork, onRemoved: closeWorkIfActive });

  const notifyNew = useCallback((items: readonly ChatConversationView[]) => {
    for (const messageId of [...pendingNotices.current]) {
      const conversation = items.find((item) => item.lastMessage?.id === messageId);
      if (!conversation?.lastMessage) continue;
      pendingNotices.current.delete(messageId);
      const current = state.current;
      // Đang nhìn đúng cuộc này (khung mở, tab đang xem, cửa sổ đang chọn) thì tin hiện ngay trước mắt, không cần báo.
      const watching = current.open && current.tab === 'messages' && current.activeId === conversation.id && isLookingAtPage();
      // Cuộc đang tắt thông báo chỉ báo khi tin mới nhắc đích danh người dùng (`@tên`, `@all` vượt qua việc tắt).
      const muted = isMutedNow(conversation) && !conversation.lastMessage.mentionsMe;
      if (muted || watching || conversation.lastMessage.senderId.toLowerCase() === me.userId.toLowerCase()) continue;
      const nameOf = (userId: string) => current.byId.get(userId.toLowerCase())?.fullName ?? 'Đồng nghiệp';
      const sender = conversation.lastMessage.senderId;
      const senderPerson = current.byId.get(sender.toLowerCase());
      const title =
        // Chat 1-1 báo bằng tên gợi nhớ (cùng nguồn với danh sách và tiêu đề); trong nhóm vẫn là tên thật của người gửi.
        conversation.kind === 'direct'
          ? resolvePersonName(getAliasSnapshot(), sender, nameOf(sender))
          : `${nameOf(sender)} · ${conversation.title ?? 'Nhóm'}`;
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
        tag: chatConversationNoticeTag(conversation.id),
        userId: me.userId,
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

  const viewer = useMemo<ChatListViewer>(() => ({ userId: me.userId, name: me.fullName }), [me.fullName, me.userId]);
  const reloadExternal = useCallback(() => setExternalVersion((value) => value + 1), []);
  const updateExternal = useCallback((id: string, patch: Partial<ChatListItem> | null) => {
    const apply = (items: readonly ChatListItem[]) => (patch === null ? items.filter((item) => item.id !== id) : items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
    setExternalItems(apply);
    setExternalView((items) => (items ? apply(items) : items));
    if (patch === null) setActiveExternalId((current) => (current === id ? null : current));
  }, []);
  const openExternalItem = useCallback((id: string) => {
    setActiveId(null);
    setActiveExternalId(id);
  }, []);
  const closeExternal = useCallback(() => setActiveExternalId(null), []);
  useEffect(() => {
    if (listSource) return;
    setExternalItems([]);
    setExternalView(null);
    setActiveExternalId(null);
    externalSeen.current = null;
  }, [listSource]);

  /**
   * Báo một tin của mục ngoài như tin chat nội bộ (toast trong trang / thông báo Windows, âm báo, nháy tiêu đề tab), trừ khi đang nhìn đúng hội thoại đó. Thông báo đẩy
   * (điện thoại, Web Push) do máy chủ gửi, cùng thẻ nên không trùng.
   */
  const notifyExternal = useCallback(
    (source: ChatListSource, item: ChatListItem, notice: { readonly id: string; readonly title?: string; readonly body?: string }) => {
      const current = state.current;
      if (current.open && current.tab === 'messages' && current.activeExternalId === item.id && isLookingAtPage()) return;
      const heading = notice.title ?? `${item.title} · ${item.tag}`;
      const body = notice.body ?? item.preview;
      const openItem = () => {
        setTabState('messages');
        setActiveId(null);
        setActiveExternalId(item.id);
        setOpen(true);
      };
      void notifyChat({
        id: notice.id,
        title: heading,
        body,
        tag: chatExternalNoticeTag(source.key, item.id),
        userId: me.userId,
        onClick: openItem,
        inApp: () =>
          toast(
            { title: heading, description: body },
            { id: `ep-chat-x:${item.id}`, duration: 6_000, action: { label: 'Xem', onClick: openItem } },
          ),
      });
    },
    [me.userId, setOpen],
  );

  /**
   * Nguồn ngoài vừa tải lại: tin khách mới (số chưa đọc của một mục tăng) được báo như tin chat nội bộ, trừ khi đang nhìn đúng hội thoại đó hoặc đã tắt thông báo
   * (đang tắt mà tin nhắc tên mình thì vẫn báo, như cuộc nội bộ).
   */
  const onExternalItems = useCallback(
    (items: readonly ChatListItem[]) => {
      setExternalItems(items);
      const previous = externalSeen.current;
      const fresh = freshExternalItems(previous, items);
      externalSeen.current = externalSeenOf(items);
      const source = listSource;
      if (!source) return;
      for (const item of fresh) {
        const mentioned = externalMentioned(previous?.get(item.id), item);
        notifyExternal(source, item, {
          id: `x:${source.key}:${item.id}:${item.lastMessageAt ?? item.unreadCount}`,
          ...(mentioned ? { title: `${item.title} · ${item.tag} nhắc đến bạn` } : {}),
        });
      }
    },
    [listSource, notifyExternal],
  );

  /** Nguồn tự báo một tin KHÔNG làm tăng số của `onItems` (tin ở "Chờ nhận" mình nhận bằng Hộp thư chung, cuộc gọi nhỡ của khách): máy chủ đã lọc đúng người nhận. */
  const onExternalNotice = useCallback(
    (notice: ChatListAlert) => {
      const source = listSource;
      if (!source) return;
      notifyExternal(source, notice.item, { id: `x:${source.key}:${notice.id}`, ...(notice.title ? { title: notice.title } : {}), ...(notice.body !== undefined ? { body: notice.body } : {}) });
    },
    [listSource, notifyExternal],
  );

  // Mở một cuộc theo mã (liên kết `#chat/<id>`, sự kiện mở chat, bấm thông báo) mà mã đó là hội thoại ngoài: mở mục ngoài. Mở một cuộc nội bộ thì đóng mục ngoài.
  useEffect(() => {
    if (!activeId) return;
    if (!conversations.some((item) => item.id === activeId) && (externalItems.some((item) => item.id === activeId) || externalView?.some((item) => item.id === activeId))) {
      setActiveExternalId(activeId);
      setActiveId(null);
      return;
    }
    setActiveExternalId(null);
  }, [activeId, conversations, externalItems, externalView]);

  // Mã không có ở danh sách nội bộ lẫn danh sách của nguồn (vd. trợ lý máy tính mở `?conversation=<id>` của một hội thoại khách ở "Chờ nhận", yêu cầu "Thêm người"):
  // hỏi nguồn có nhận mã đó không (máy chủ kiểm quyền); nhận thì mở như mục ngoài. Cuộc nội bộ chưa kịp tải không bao giờ bị nguồn nhận nhầm (khác bảng, khác mã).
  useEffect(() => {
    const claims = listSource?.claims;
    if (!activeId || !loaded || !claims || conversations.some((item) => item.id === activeId)) return undefined;
    if (externalItems.some((item) => item.id === activeId) || externalView?.some((item) => item.id === activeId)) return undefined;
    let live = true;
    const id = activeId;
    void claims(id)
      .then((owned) => {
        if (!live || !owned) return;
        setActiveId((current) => (current === id ? null : current));
        setActiveExternalId(id);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [activeId, conversations, externalItems, externalView, listSource, loaded]);

  /** Cuộc cần làm mới riêng / cần tải cả danh sách trong nhịp gộp kế tiếp, và lúc bắt đầu lần tải cả danh sách gần nhất. */
  const pendingIds = useRef(new Set<string>());
  const needFull = useRef(false);
  const lastFullAt = useRef(0);

  const refresh = useCallback(async () => {
    lastFullAt.current = Date.now();
    try {
      const list = await chatApi.conversations();
      if (!Array.isArray(list?.items)) throw new Error('Không tải được danh sách trò chuyện.');
      setConversations([...list.items].sort(compareConversations));
      setError(null);
      setLoaded(true);
      notifyNew(list.items);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được danh sách trò chuyện.');
      setLoaded(true);
    }
  }, [notifyNew]);

  /**
   * Làm mới đúng MỘT cuộc (máy chủ trả cả "đã nhận" của cuộc đó). Không còn là thành viên (bị mời ra) thì bỏ khỏi danh sách;
   * lỗi khác thì tải cả danh sách để không bị lệch.
   */
  const refreshConversation = useCallback(
    async (conversationId: string) => {
      try {
        const view = await chatApi.conversation(conversationId);
        if (!view?.id) throw new Error('Không tải được cuộc trò chuyện.');
        setConversations((current) => [view, ...current.filter((item) => item.id !== view.id)].sort(compareConversations));
        notifyNew([view]);
      } catch (cause) {
        if (cause instanceof ChatApiError && (cause.status === 404 || cause.status === 403)) {
          setConversations((current) => current.filter((item) => item.id !== conversationId));
          setActiveId((current) => (current === conversationId ? null : current));
          return;
        }
        void refresh();
      }
    },
    [notifyNew, refresh],
  );

  const flushRefresh = useCallback(() => {
    const plan = coalesceRefresh({ full: needFull.current, conversationIds: pendingIds.current });
    const ids = [...pendingIds.current];
    pendingIds.current = new Set();
    needFull.current = false;
    firstPendingAt.current = 0;
    if (plan.kind === 'full') void refresh();
    else if (plan.kind === 'conversations') for (const id of ids) void refreshConversation(id);
  }, [refresh, refreshConversation]);

  /** Gộp các yêu cầu làm mới liền nhau; `conversationId` vắng nghĩa là cần tải cả danh sách. */
  const scheduleRefresh = useCallback(
    (conversationId?: string, delayMs: number = REFRESH_DEBOUNCE_MS) => {
      if (conversationId) pendingIds.current.add(conversationId);
      else needFull.current = true;
      clearTimeout(timer.current);
      const now = Date.now();
      if (firstPendingAt.current === 0) firstPendingAt.current = now;
      timer.current = setTimeout(flushRefresh, refreshDelay(delayMs, firstPendingAt.current, now));
    },
    [flushRefresh],
  );

  useEffect(() => {
    void ensurePeople();
    void refresh();
    return () => clearTimeout(timer.current);
  }, [refresh]);

  // Chia sẻ vị trí trực tiếp đang dở (trang vừa tải lại, cửa sổ trợ lý mở lại): nối lại các lần còn hạn; báo khi một lần bị dừng không do người dùng bấm.
  useEffect(() => {
    const manager = liveLocation();
    manager.resume();
    return manager.subscribe((event) => {
      if (event.type === 'stopped') {
        const text = describeStop(event);
        if (text) toast.info(text);
      } else if (event.type === 'error') toast.error(event.message);
    });
  }, []);

  // Cuộc gọi kết thúc: danh sách hội thoại làm mới để dòng cuối hiện "Cuộc gọi nhỡ"/"Cuộc gọi video" (thẻ do máy chủ ghi chậm một nhịp).
  const callEndTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(
    () => () => {
      for (const timer of callEndTimers.current) clearTimeout(timer);
    },
    [],
  );
  useRealtimeEvent('call.state', (event) => {
    const state = event.data as { status?: string };
    if (state.status !== 'ended') return;
    for (const timer of callEndTimers.current) clearTimeout(timer);
    callEndTimers.current = [1_500, 4_000].map((delay) => setTimeout(() => void refresh(), delay));
  });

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
      // Tên gợi nhớ cũng đi theo `prefs.changed`: tải lại (vài dòng) để thiết bị khác của mình thấy ngay.
      if (signal.change === 'prefs.changed') {
        void ensureAliases(true);
        invalidateServerSettings();
      }
      // Tuỳ chọn đổi từ thiết bị khác của mình: tải lại danh sách; do chính mình vừa đổi (đã cập nhật ngay) thì bỏ qua.
      if (signal.change === 'prefs.changed' && Date.now() - lastSelfPrefsAt.current < SELF_PREFS_ECHO_MS) return;
      // Chỉ làm mới đúng phần bị ảnh hưởng: "đã đọc", "đã nhận", cảm xúc không đổi dòng nào; tin mới chỉ cần cuộc đó.
      const known = state.current.conversations.some((item) => item.id === signal.conversationId);
      const plan = planListRefresh(signal.change, known, signal.actorUserId.toLowerCase() === me.userId.toLowerCase());
      if (plan === 'none') return;
      if (plan === 'conversation' && signal.conversationId) scheduleRefresh(signal.conversationId);
      else scheduleRefresh();
    },
    (isConnected) => {
      // Có lại kết nối: tải cả danh sách để bù tín hiệu đã lỡ, rải đều thời điểm để hàng trăm máy không cùng gọi một lúc;
      // bỏ qua nếu vừa mới tải (lần tải khi mở trang).
      // Tên gợi nhớ có thể đã đổi ở thiết bị khác lúc mất kết nối: tải lại luôn.
      if (isConnected) void ensureAliases(true);
      if (isConnected && Date.now() - lastFullAt.current > 5_000) scheduleRefresh(undefined, REFRESH_DEBOUNCE_MS + reconnectDelay());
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
        // Tín hiệu vẫn tới khi tab ẩn nên danh sách đã mới; chỉ tải lại khi lần tải gần nhất đã cũ.
        if (shouldRefreshOnVisible(lastFullAt.current, Date.now())) {
          scheduleRefresh();
          void ensureAliases(true);
        }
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

  const setConversationPrefs = useCallback(
    async (conversationId: string, patch: ConversationPrefsChange) => {
      if (!state.current.conversations.some((item) => item.id === conversationId)) return;
      lastSelfPrefsAt.current = Date.now();
      if (patch.hidden) remove(conversationId);
      else setConversations((current) => current.map((item) => (item.id === conversationId ? applyPrefs(item, patch) : item)).sort(compareConversations));
      try {
        const updated = await chatApi.update(conversationId, patch);
        if (!patch.hidden && updated?.id) upsert(updated);
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : 'Không cập nhật được tuỳ chọn cuộc trò chuyện.');
        void refresh();
      }
    },
    [refresh, remove, upsert],
  );

  const markConversationRead = useCallback(
    async (conversationId: string) => {
      const before = state.current.conversations.find((item) => item.id === conversationId);
      if (!before) return;
      lastSelfPrefsAt.current = Date.now();
      setConversations((current) =>
        current.map((item) => (item.id === conversationId ? { ...item, unreadCount: 0, unreadMentionCount: 0, markedUnread: false } : item)),
      );
      try {
        let updated: ChatConversationView | null = null;
        if (before.markedUnread) updated = await chatApi.update(conversationId, { markedUnread: false });
        if (before.unreadCount > 0 && before.lastMessage) updated = await chatApi.markRead(conversationId, before.lastMessage.id);
        if (updated?.id) upsert(updated);
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : 'Không đánh dấu đã đọc được.');
        void refresh();
      }
    },
    [refresh, upsert],
  );

  const markAllRead = useCallback(async (): Promise<number> => {
    lastSelfPrefsAt.current = Date.now();
    setConversations((current) =>
      current.map((item) =>
        item.unreadCount > 0 || item.unreadMentionCount > 0 || item.markedUnread ? { ...item, unreadCount: 0, unreadMentionCount: 0, markedUnread: false } : item,
      ),
    );
    try {
      const result = await chatApi.readAll();
      lastSelfPrefsAt.current = Date.now();
      return result?.count ?? 0;
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Không đánh dấu đã đọc tất cả được.');
      void refresh();
      return 0;
    }
  }, [refresh]);

  const deleteConversation = useCallback(
    async (conversationId: string) => {
      lastSelfPrefsAt.current = Date.now();
      await chatApi.deleteConversation(conversationId);
      remove(conversationId);
    },
    [remove],
  );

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
      const invite = inviteTokenFromHash(window.location.hash);
      if (invite) {
        setJoinToken(invite);
        window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
        return;
      }
      const customer = CUSTOMER_HASH.exec(window.location.hash);
      if (customer) {
        setTabState('messages');
        requestListSegment('customers');
        if (customer[1]) {
          setActiveId(null);
          setActiveExternalId(customer[1].toLowerCase());
        }
        setOpen(true);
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
    // Trợ lý máy tính: không đăng ký Web Push / service worker (app tự báo); cũng không huỷ đăng ký của trình duyệt khác.
    if (quiet) return undefined;
    if (settings.desktop && permission === 'granted') {
      void syncPushSubscription(me.userId).then((state) => active && setPush(state));
    } else {
      setPush(permission === 'granted' || permission === 'default' ? 'off' : 'no-permission');
      if (!settings.desktop) void disablePushSubscription();
    }
    return () => {
      active = false;
    };
  }, [me.userId, permission, quiet, settings.desktop]);

  // Bấm vào thông báo đẩy khi tab này đang mở: service worker nhờ tab mở đúng cuộc trò chuyện.
  useEffect(() => {
    if (quiet || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; conversationId?: unknown; workId?: unknown; external?: unknown; url?: unknown } | null;
      if (data?.type !== 'ep-chat:open') return;
      // Hội thoại khách (ERP Connect): có trong danh sách chat của mình thì mở ngay trong khung chat, không thì sang trang của nó (`url`, ví dụ màn Khách hàng).
      if (data.external === true && typeof data.conversationId === 'string' && data.conversationId) {
        const id = data.conversationId;
        // Có nguồn khách thì mở ngay trong khung chat (kể cả hội thoại chưa có trong danh sách của mình: khung của nguồn tự tải theo mã).
        if (state.current.listSource || state.current.externalItems.some((item) => item.id === id)) {
          setTabState('messages');
          setActiveId(null);
          setActiveExternalId(id);
          setOpen(true);
        } else if (typeof data.url === 'string' && data.url.startsWith('/') && !data.url.startsWith('//')) {
          window.location.assign(data.url);
        }
        return;
      }
      // Tin của chat công việc / trao đổi chung dự án: mở tab "Dự án & Công việc" đúng luồng (cùng cách với liên kết `#chat/work/<id>`).
      if (typeof data.workId === 'string' && /^[0-9a-f-]{36}$/i.test(data.workId)) {
        openWork(data.workId.toLowerCase());
        return;
      }
      if (typeof data.conversationId !== 'string' || !data.conversationId) return;
      setTabState('messages');
      setActiveId(data.conversationId);
      setOpen(true);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [openWork, quiet, setOpen]);

  // Chấm đỏ của biểu tượng chat gộp tin chưa đọc của trò chuyện và của trao đổi công việc có liên quan.
  const { unreadMessages, unreadWork } = useMemo(() => {
    const messages = conversations.reduce(
      (sum, item) =>
        sum + unreadWeight({ unread: item.unreadCount, markedUnread: item.markedUnread, muted: isMutedNow(item), mentions: item.unreadMentionCount }),
      0,
    );
    // Hộp thư công việc đã tải đủ thì cộng tại chỗ (đổi ghim, tắt thông báo, đánh dấu chưa đọc có hiệu lực ngay); còn trang sau thì dùng tổng của máy chủ.
    const tasks = work.hasMore
      ? work.unread.total
      : work.items.reduce(
          (sum, item) => sum + unreadWeight({ unread: item.unread, markedUnread: item.markedUnread, muted: isMutedNow(item), mentions: item.unreadMentions }),
          0,
        );
    // Tin khách chưa đọc (hội thoại ngoài chen trong danh sách Tin nhắn) cũng tính vào tab Tin nhắn và chấm đỏ của biểu tượng chat.
    const external = listSource ? externalUnread(externalItems) : 0;
    return { unreadMessages: messages + external, unreadWork: work.available ? tasks : 0 };
  }, [conversations, externalItems, listSource, work.available, work.hasMore, work.items, work.unread.total]);
  const unreadTotal = unreadMessages + unreadWork;

  // Mở một cuộc đang "đánh dấu chưa đọc" là đã đọc: bỏ dấu (chỉ khi đổi cuộc hoặc mở khung, không phải khi vừa đánh dấu cuộc đang xem).
  useEffect(() => {
    if (!open) return;
    const { conversations: list, activeId: id, tab: current, activeWorkId: workId } = state.current;
    if (current === 'messages' && id && list.some((item) => item.id === id && item.markedUnread)) void setConversationPrefs(id, { markedUnread: false });
    if (current === 'work' && workId && work.items.some((item) => item.workItemId === workId && item.markedUnread)) void work.setPrefs(workId, { markedUnread: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ chạy khi đổi cuộc/tab/mở khung, không chạy khi danh sách đổi.
  }, [open, tab, activeId, activeWorkId]);

  const external = useMemo<ChatExternalState>(
    () => ({
      source: listSource,
      items: listSource ? externalItems : [],
      listItems: listSource ? (externalView ?? externalItems) : [],
      unread: listSource ? externalUnread(externalItems) : 0,
      activeId: listSource ? activeExternalId : null,
      open: openExternalItem,
      close: closeExternal,
      reload: reloadExternal,
      update: updateExternal,
      viewer,
    }),
    [activeExternalId, closeExternal, externalItems, externalView, listSource, openExternalItem, reloadExternal, updateExternal, viewer],
  );

  const value = useMemo<ChatContextValue>(
    () => ({ me, open, setOpen, activeId, setActiveId, conversations, unreadTotal, unreadMessages, unreadWork, surface, loaded, error, refresh, upsert, remove, setConversationPrefs, markConversationRead, markAllRead, deleteConversation, openDirect, push, tab, setTab, activeWorkId, setActiveWorkId, work, workDetail, createTask, renderUnread, external }),
    [me, open, setOpen, activeId, conversations, unreadTotal, unreadMessages, unreadWork, surface, loaded, error, refresh, upsert, remove, setConversationPrefs, markConversationRead, markAllRead, deleteConversation, openDirect, push, tab, setTab, activeWorkId, work, workDetail, createTask, renderUnread, external],
  );
  return (
    <ChatContext.Provider value={value}>
      {/* Nguồn ngoài (khách của mình) tải suốt, kể cả khi khung chat đóng: số chưa đọc của biểu tượng chat và báo tin khách mới cần dữ liệu này. */}
      {listSource ? <listSource.Loader onItems={onExternalItems} onView={setExternalView} onNotice={onExternalNotice} version={externalVersion} me={viewer} /> : null}
      {children}
      {joinToken ? (
        <JoinGroupDialog
          token={joinToken}
          onClose={() => setJoinToken(null)}
          onJoined={(conversation) => {
            upsert(conversation);
            setTabState('messages');
            setActiveId(conversation.id);
            setOpen(true);
          }}
        />
      ) : null}
    </ChatContext.Provider>
  );
}

/**
 * Cuộc chung toàn công ty đứng đầu, rồi các cuộc đã ghim (ghim sau trên), rồi theo lượt chat gần nhất (tin mới nhất trên cùng).
 * Cuộc chưa có tin nào (vừa mở từ danh bạ, chưa nhắn) xếp sau mọi cuộc đã có tin, theo ngày tạo; trạng thái trực tuyến không ảnh hưởng thứ tự.
 */
export function compareConversations(a: ChatConversationView, b: ChatConversationView): number {
  // Cuộc 'company' cũ hoặc nhóm chung toàn công ty (`companyWide`).
  const companyA = isChatCompanyWide(a);
  const companyB = isChatCompanyWide(b);
  if (companyA && !companyB) return -1;
  if (companyB && !companyA) return 1;
  const pinned = comparePinned(a, b);
  if (pinned !== 0) return pinned;
  if (a.lastMessageAt && b.lastMessageAt) return b.lastMessageAt.localeCompare(a.lastMessageAt);
  if (a.lastMessageAt) return -1;
  if (b.lastMessageAt) return 1;
  return b.createdAt.localeCompare(a.createdAt);
}
