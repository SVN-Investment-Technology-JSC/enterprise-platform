'use client';

import {
  CHAT_COMPANY_GROUP_LABEL,
  CHAT_COMPANY_TITLE,
  CHAT_STICKER_FALLBACK_BODY,
  type ChatAttachmentView,
  type ChatConversationView,
  type ChatMemberView,
  type ChatMessageView,
  type ChatPinnedMessageView,
  type ChatReaction,
  type SendChatLocation,
} from '@enterprise-platform/contracts-chat';
import type { CoreChatSignal, CoreChatTyping } from '@enterprise-platform/contracts-realtime';
import { sendRealtime, toast, useRealtimeEvent, useRealtimeStatus } from '@enterprise-platform/shared-ui';
import { ArrowDown, ArrowLeft, Bell, BellOff, ListTodo, Lock, PanelRight, Search } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { chatReplyThumbUrl, downloadChatAttachment } from './attachments';
import { chatApi } from './chat-api';
import { useChat } from './chat-context';
import { copyMessageBody } from './clipboard';
import { deliveryStatus, mergeMessages, replyPreviewOf, systemText, threadItems, type DeliveryStatus } from './chat-model';
import { reconnectDelay } from './chat-refresh-plan';
import styles from './chat.module.scss';
import { Composer, type ComposerHandle, type ComposerSubmit } from './composer';
import { useVoiceRecorder, VoiceRecordButton, VoiceRecordingStatus } from './voice-record';
import { useThreadDrop } from './thread-drop';
import { directDisplayName, useContactAlias } from './contact-aliases';
import { ChatReminders, type ReminderDraft } from './chat-reminders';
import { coreReminderAdapter } from './chat-reminders-api';
import { CallButtons } from './call/call-button';
import { CallCardView } from './call/call-card';
import { ConversationAvatar } from './conversation-avatar';
import { ConversationInfoPanel } from './conversation-info';
import { BoardBar, NotesDialog, PollsDialog } from './group-board';
import { mayPinInGroup, mayPostInGroup } from './group-model';
import groupStyles from './group-info.module.scss';
import { useGroupBoard } from './use-group-info';
import { ForwardDialog } from './forward-dialog';
import { liveLocation } from './location/live-location';
import { flashMessage } from './jump-to-message';
import { useStickToBottom } from './stick-to-bottom';
import { MessageBubble } from './message-bubble';
import { MessagePressZone, useMessageActionMenu, type MessageMenuAnchor } from './message-action-menu';
import { onMessageJump, takeMessageJump } from './message-jump';
import { usePeople } from './people-directory';
import { PinnedBar } from './pinned-bar';
import { maskLongNumbers, reminderTitleFromMessage, taskPromptFromMessage } from './reminder-format';
import { isChatHostQuiet } from './desktop-notify';
import { lastSeenLabel, usePresence } from './presence';
import { ThreadSearch, type SearchPage } from './thread-search';

const TYPING_TTL_MS = 6_000;
const NEAR_BOTTOM_PX = 80;
const NEAR_TOP_PX = 60;
/** Khung tin hẹp hơn mức này thì panel thông tin phủ lên như ngăn kéo thay vì nằm cạnh. */
const INFO_SIDE_MIN_PX = 760;
/** Cửa sổ hẹp hơn mức này (điện thoại, máy tính bảng dọc, cửa sổ trợ lý hẹp): panel luôn là ngăn kéo, trên điện thoại phủ kín bề ngang. */
const INFO_DRAWER_WINDOW_PX = 900;
const INFO_STORAGE_KEY = 'ep-chat:info-panel';
/** Nhảy tới tin cũ chưa được tải: tải lùi tối đa chừng này trang (30 tin/trang) rồi mới bỏ cuộc. */
const MAX_JUMP_PAGES = 40;
/** Cuộc nhóm mở ra có từ chừng này tin chưa đọc thì Trợ lý tóm tắt phần chưa đọc. */
const UNREAD_SUMMARY_MIN = 15;
/** Đọc lùi tối đa chừng này tin để lấy phần chưa đọc (một lần gửi Trợ lý nhận tối đa 200 dòng). */
const UNREAD_SUMMARY_MAX = 200;

/** Vị trí tin chưa đọc đầu tiên: đếm lùi tin chữ chưa thu hồi của người khác, như số chưa đọc của máy chủ; -1 là chưa đủ tin. */
function firstUnreadIndex(messages: readonly ChatMessageView[], count: number, me: string): number {
  let seen = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.kind !== 'text' || message.isDeleted || message.senderId.toLowerCase() === me.toLowerCase()) continue;
    seen += 1;
    if (seen === count) return index;
  }
  return -1;
}

/** Tin chữ chưa đọc của một cuộc, cũ trước. Tải riêng, không đưa lên dải tin; thiếu thì tải lùi, đọc tối đa `UNREAD_SUMMARY_MAX` tin. */
async function loadUnread(conversationId: string, count: number, me: string): Promise<ChatMessageView[]> {
  const page = await chatApi.messages(conversationId);
  let all = mergeMessages([], page.messages);
  let more = page.hasMore;
  let start = firstUnreadIndex(all, count, me);
  while (start < 0 && more && all.length > 0 && all.length < UNREAD_SUMMARY_MAX) {
    const older = await chatApi.messages(conversationId, all[0].id);
    const merged = mergeMessages(all, older.messages);
    more = older.hasMore && merged.length > all.length;
    all = merged;
    start = firstUnreadIndex(all, count, me);
  }
  return all
    .slice(Math.max(start, 0))
    .filter((message) => message.kind === 'text' && !message.isDeleted && message.body.trim())
    .slice(-UNREAD_SUMMARY_MAX);
}

function readInfoOpen(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(INFO_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeInfoOpen(open: boolean): void {
  try {
    window.localStorage.setItem(INFO_STORAGE_KEY, open ? '1' : '0');
  } catch {
    // Trình duyệt chặn lưu trữ: chỉ không nhớ được trạng thái.
  }
}

/** Đo bề ngang vùng chat để chọn kiểu panel (cạnh bên hay ngăn kéo); không đo được thì theo bề ngang cửa sổ. */
function useNarrow(element: HTMLElement | null, threshold: number): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (!element) return;
    const measure = () => {
      const width = element.getBoundingClientRect().width || window.innerWidth;
      setNarrow(width < threshold || window.innerWidth <= INFO_DRAWER_WINDOW_PX);
    };
    measure();
    window.addEventListener('resize', measure);
    if (typeof ResizeObserver === 'undefined') return () => window.removeEventListener('resize', measure);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [element, threshold]);
  return narrow;
}

/** Cột thông tin của khung chat nên là ngăn kéo (khung hẹp hơn mức nằm cạnh, hoặc cửa sổ hẹp) — cùng ngưỡng với chat nội bộ, cho nơi dựng khung chat khác (ERP Connect). */
export function useChatInfoNarrow(element: HTMLElement | null): boolean {
  return useNarrow(element, INFO_SIDE_MIN_PX);
}

interface PendingMessage {
  readonly clientId: string;
  readonly view: ChatMessageView;
  readonly request: ComposerSubmit;
  /** `sent`: máy chủ đã nhận nhưng còn giữ ở hàng chờ cho tới khi mọi tin gửi TRƯỚC nó cũng xong, để không bị nhảy lên trên tin gửi trước. */
  readonly state: 'sending' | 'failed' | 'sent';
  /** Tin thật từ máy chủ khi `state === 'sent'`. */
  readonly message?: ChatMessageView;
}

function newClientId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

/** Cuộc trò chuyện đang mở: tiêu đề, dải tin (tải thêm khi cuộn lên), "đang nhập", ô soạn tin. */
export function ThreadView({ conversation, onBack }: { conversation: ChatConversationView; onBack: () => void }) {
  const { me, open, upsert, remove, openDirect, createTask, renderUnread, setConversationPrefs, setActiveId, conversations = [] } = useChat();
  const { people, byId } = usePeople();
  const presence = usePresence();
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [members, setMembers] = useState<readonly ChatMemberView[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<readonly PendingMessage[]>([]);
  const [replyTo, setReplyTo] = useState<ChatMessageView | null>(null);
  /** Ảnh/tệp cụ thể của `replyTo` đang được trả lời (một ảnh trong album); null là cả tin. */
  const [replyAttachment, setReplyAttachment] = useState<string | null>(null);
  const [editing, setEditing] = useState<ChatMessageView | null>(null);
  const [typers, setTypers] = useState<ReadonlyMap<string, number>>(new Map());
  const [pins, setPins] = useState<readonly ChatPinnedMessageView[]>([]);
  const [searching, setSearching] = useState(false);
  const [forwarding, setForwarding] = useState<ChatMessageView | null>(null);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [reminderDraft, setReminderDraft] = useState<ReminderDraft | null>(null);
  const [boardDialog, setBoardDialog] = useState<'notes' | 'polls' | null>(null);
  const [infoOpen, setInfoOpen] = useState(readInfoOpen);
  /** Tăng khi có tin mới/sửa/thu hồi để panel thông tin tải lại ảnh, tệp, liên kết. */
  const [sharedVersion, setSharedVersion] = useState(0);
  const [area, setArea] = useState<HTMLDivElement | null>(null);
  const narrow = useNarrow(area, INFO_SIDE_MIN_PX);
  const isGroupConversation = conversation.kind === 'group';
  /** Ghi chú ghim và bình chọn đang mở của nhóm (thanh đầu hội thoại, mục "Bảng tin nhóm"); tải lại khi có tín hiệu/tin mới. */
  const board = useGroupBoard(conversation.id, isGroupConversation, sharedVersion);
  const [unseenBelow, setUnseenBelow] = useState(false);
  /** Tin chưa đọc lúc mở cuộc (hoặc mở lại khung chat), để Trợ lý tóm tắt; không đổi theo tin mới, bớt tin bị thu hồi, rời cuộc thì bỏ. */
  const [unread, setUnread] = useState<readonly ChatMessageView[]>([]);
  /** Tăng khi bắt đầu lấy lại phần chưa đọc, khi thôi lấy và khi xoá lịch sử: lượt tải cũ đang chạy thì bỏ kết quả. */
  const unreadRun = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const threadDrop = useThreadDrop(composer);
  const atBottom = useRef(true);
  // Đang ở cuối: ảnh tải xong, thanh "Trả lời", ô soạn nhiều dòng, dòng "đang nhập"... đều kéo lại xuống cuối để tin mới nhất không bị khung soạn che.
  const stick = useStickToBottom(scroller, atBottom);
  const prepend = useRef<{ height: number; top: number } | null>(null);
  const lastMarked = useRef<string | null>(null);
  const sequence = useRef(0);
  /** Lúc bắt đầu lần tải trang mới nhất gần nhất (bỏ qua tải lại thừa khi vừa có lại kết nối). */
  const lastLoadAt = useRef(0);
  const firstLoad = useRef(true);
  /**
   * Bản mới nhất của danh sách tin và cờ còn tin cũ, cho việc nhảy tới tin cũ (chạy qua nhiều lần chờ); số chưa đọc đọc lúc mở
   * cuộc, trước khi "đã xem" đặt nó về 0.
   */
  const live = useRef({ messages, hasMore, unreadCount: conversation.unreadCount });
  live.current = { messages, hasMore, unreadCount: conversation.unreadCount };
  const id = conversation.id;
  const kind = conversation.kind;
  const myId = me.userId;

  const nameOf = useCallback(
    (userId: string) => (userId.toLowerCase() === myId.toLowerCase() ? 'Bạn' : (byId.get(userId.toLowerCase())?.fullName ?? 'Người dùng')),
    [byId, myId],
  );
  // Tên thật (kể cả của mình) để tô "@Họ Tên" trong tin: người khác tag mình thì tên mình cũng xanh như tag người khác.
  const mentionNameOf = useCallback(
    (userId: string) =>
      byId.get(userId.toLowerCase())?.fullName ?? (userId.toLowerCase() === myId.toLowerCase() ? me.fullName : 'Người dùng'),
    [byId, me.fullName, myId],
  );

  const loadLatest = useCallback(async () => {
    lastLoadAt.current = Date.now();
    const mine = ++sequence.current;
    try {
      const page = await chatApi.messages(id);
      if (mine !== sequence.current) return;
      setMessages((current) => mergeMessages(current, page.messages));
      setMembers(page.members);
      if (page.pins) setPins(page.pins);
      // Lần tải đầu quyết định còn tin cũ hơn không; các lần làm mới sau chỉ thêm tin mới nên giữ nguyên cờ đó.
      if (firstLoad.current) setHasMore(page.hasMore);
      firstLoad.current = false;
      upsert(page.conversation);
      setError(null);
    } catch (cause) {
      if (mine === sequence.current) setError(cause instanceof Error ? cause.message : 'Không tải được tin nhắn.');
    } finally {
      if (mine === sequence.current) setLoading(false);
    }
  }, [id, upsert]);

  // Đổi cuộc: bắt đầu lại.
  useEffect(() => {
    setMessages([]);
    setMembers([]);
    setPending([]);
    setReplyTo(null);
    setReplyAttachment(null);
    setEditing(null);
    setTypers(new Map());
    setPins([]);
    setSearching(false);
    setForwarding(null);
    setUnread([]);
    setLoading(true);
    setHasMore(false);
    firstLoad.current = true;
    lastMarked.current = null;
    atBottom.current = true;
    void loadLatest();
  }, [id, loadLatest]);

  // Mở cuộc nhóm (hoặc mở lại khung chat) có nhiều tin chưa đọc: lấy phần chưa đọc cho Trợ lý tóm tắt.
  useEffect(() => {
    const count = live.current.unreadCount;
    if (!open || !renderUnread || (kind !== 'group' && kind !== 'company') || count < UNREAD_SUMMARY_MIN) return undefined;
    // Đợt chưa đọc lần trước đã đọc rồi: bỏ ngay, không để bản tóm tắt của nó đứng thay cho đợt tin mới.
    setUnread([]);
    const run = ++unreadRun.current;
    void loadUnread(id, count, myId).then(
      (list) => run === unreadRun.current && setUnread(list),
      () => undefined,
    );
    return () => {
      unreadRun.current += 1;
    };
  }, [id, kind, myId, open, renderUnread]);

  const loadOlder = useCallback(async () => {
    if (loadingOlder || !hasMore || messages.length === 0) return;
    const element = scroller.current;
    setLoadingOlder(true);
    try {
      const page = await chatApi.messages(id, messages[0].id);
      if (element) prepend.current = { height: element.scrollHeight, top: element.scrollTop };
      setMessages((current) => mergeMessages(current, page.messages));
      setHasMore(page.hasMore);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được tin cũ hơn.');
    } finally {
      setLoadingOlder(false);
    }
  }, [hasMore, id, loadingOlder, messages]);

  // Tín hiệu của chính cuộc này: tải lại trang mới nhất (gộp các tín hiệu liền nhau).
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Cuộc gọi của hội thoại này kết thúc: máy chủ ghi thẻ cuộc gọi chậm hơn một nhịp và người gọi KHÔNG nhận `core.chat.changed` cho tin đó,
  // nên tải lại hai lần (sau 1,5 s và 4 s) để thẻ hiện ra mà không phải thoát ra vào lại.
  const callTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(
    () => () => {
      for (const timer of callTimers.current) clearTimeout(timer);
    },
    [],
  );
  useRealtimeEvent('call.state', (event) => {
    const state = event.data as { conversationId?: string; status?: string };
    if (state.status !== 'ended' || state.conversationId !== id) return;
    for (const timer of callTimers.current) clearTimeout(timer);
    callTimers.current = [1_500, 4_000].map((delay) => setTimeout(() => void loadLatest(), delay));
  });
  useRealtimeEvent(
    'core.chat.changed',
    (event) => {
      const signal = event.data as CoreChatSignal;
      if (signal.conversationId !== id) return;
      if (signal.change === 'message.created' || signal.change === 'message.edited' || signal.change === 'message.deleted') {
        setSharedVersion((value) => value + 1);
      }
      if (signal.change === 'message.deleted') setUnread((current) => current.filter((message) => message.id !== signal.messageId));
      if (signal.change === 'message.created') {
        setTypers((current) => {
          if (!current.has(signal.actorUserId.toLowerCase())) return current;
          const next = new Map(current);
          next.delete(signal.actorUserId.toLowerCase());
          return next;
        });
      }
      clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => void loadLatest(), 200);
    },
    (connected) => {
      // Có lại kết nối: bù tín hiệu đã lỡ, rải đều thời điểm để hàng trăm máy không cùng gọi một lúc.
      if (connected && Date.now() - lastLoadAt.current > 5_000) {
        clearTimeout(reloadTimer.current);
        reloadTimer.current = setTimeout(() => void loadLatest(), reconnectDelay());
      }
    },
  );
  useEffect(() => () => clearTimeout(reloadTimer.current), []);

  // Dự phòng khi tín hiệu realtime không tới (kết nối chưa nối được / đã rớt, hoặc rớt âm thầm trong cửa sổ trợ lý nhúng): khung tin
  // nhắn tự hỏi lại tin mới của cuộc đang mở, nếu không tin mới chỉ hiện sau khi người dùng bấm lại hay mở lại cuộc. Chưa có kết nối:
  // 5 giây một lần; có kết nối: không hỏi, trừ trong trợ lý (trang im lặng) hỏi thêm 20 giây một lần làm lưới an toàn.
  const realtimeConnected = useRealtimeStatus();
  useEffect(() => {
    if (!open) return undefined;
    const interval = realtimeConnected ? (isChatHostQuiet() ? 20_000 : 0) : 5_000;
    if (interval === 0) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void loadLatest();
    }, interval);
    return () => clearInterval(timer);
  }, [open, realtimeConnected, loadLatest]);

  // Khung chat hiện lại (cửa sổ trợ lý vừa mở / chuyển lại mục Chat): lấy ngay tin đã đến lúc khung đang ẩn.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) void loadLatest();
    wasOpen.current = open;
  }, [open, loadLatest]);

  useRealtimeEvent('core.chat.typing', (event) => {
    const signal = event.data as CoreChatTyping;
    if (signal.conversationId !== id || signal.userId.toLowerCase() === myId.toLowerCase()) return;
    setTypers((current) => {
      const next = new Map(current);
      if (signal.typing) next.set(signal.userId.toLowerCase(), Date.now() + TYPING_TTL_MS);
      else next.delete(signal.userId.toLowerCase());
      return next;
    });
  });

  useEffect(() => {
    if (typers.size === 0) return;
    const timer = setInterval(() => {
      setTypers((current) => {
        const now = Date.now();
        const next = new Map([...current].filter(([, until]) => until > now));
        return next.size === current.size ? current : next;
      });
    }, 1_000);
    return () => clearInterval(timer);
  }, [typers.size]);

  // Đã xem: báo máy chủ khi cuộc đang mở, cửa sổ đang hiện và đang ở cuối dải tin.
  const markSeen = useCallback(() => {
    const latest = [...messages].reverse().find((message) => !message.id.startsWith('pending:'));
    if (!latest || latest.id === lastMarked.current || !open || document.visibilityState !== 'visible' || !atBottom.current) return;
    lastMarked.current = latest.id;
    void chatApi
      .markRead(id, latest.id)
      .then(upsert)
      .catch(() => {
        lastMarked.current = null;
      });
  }, [id, messages, open, upsert]);

  useEffect(() => {
    markSeen();
    const onVisible = () => markSeen();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [markSeen]);

  // Tin đang/đã gửi của chính mình xếp theo ĐÚNG THỨ TỰ bấm gửi: giữ ở cuối dải theo thứ tự hàng chờ. Tin đã được máy chủ xác nhận nhưng còn
  // đứng sau một tin gửi trước chưa xong thì vẫn nằm trong hàng chờ (state 'sent'), nên không nhảy lên trên tin gửi trước (lỗi "alo" tụt xuống dưới).
  const allMessages = useMemo(() => {
    const heldIds = new Set(pending.flatMap((item) => (item.state === 'sent' && item.message ? [item.message.id] : [])));
    const base = heldIds.size ? messages.filter((message) => !heldIds.has(message.id)) : messages;
    return [...base, ...pending.map((item) => (item.state === 'sent' && item.message ? item.message : item.view))];
  }, [messages, pending]);

  // Khi đoạn đầu hàng chờ đã được máy chủ nhận hết (không còn tin đang gửi chen trước), chuyển chúng vào dải tin chính theo đúng thứ tự.
  useEffect(() => {
    const stop = pending.findIndex((item) => item.state !== 'sent');
    const ready = stop === -1 ? pending.length : stop;
    if (ready === 0) return;
    const run = pending.slice(0, ready);
    const flush = run.flatMap((item) => (item.message ? [item.message] : []));
    const flushed = new Set(run.map((item) => item.clientId));
    if (flush.length > 0) setMessages((current) => mergeMessages(current, flush));
    setPending((current) => current.filter((item) => !flushed.has(item.clientId)));
  }, [pending]);
  const items = useMemo(() => threadItems(allMessages), [allMessages]);
  const lastItemKey = allMessages.length > 0 ? (allMessages[allMessages.length - 1].clientId ?? allMessages[allMessages.length - 1].id) : '';
  // Tin đang được trả lời: nháp khôi phục chỉ giữ mã + chữ của tin; tin đã có trong dải tin thì dùng bản đầy đủ (có ảnh cho khung trả lời).
  const replyMessage = useMemo(() => (replyTo ? (messages.find((message) => message.id === replyTo.id) ?? replyTo) : null), [messages, replyTo]);

  // Giữ vị trí khi chèn tin cũ lên trên; tự cuộn xuống khi có tin mới mà đang ở cuối.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (prepend.current) {
      element.scrollTop = element.scrollHeight - prepend.current.height + prepend.current.top;
      prepend.current = null;
      return;
    }
    if (atBottom.current) {
      element.scrollTop = element.scrollHeight;
      setUnseenBelow(false);
    } else setUnseenBelow(true);
    // Theo mã tin cuối (không chỉ số tin): tin mới tới đúng lúc một tin khác bị ẩn/thu hồi (số tin không đổi) vẫn cuộn xuống.
  }, [items.length, lastItemKey]);

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
    if (atBottom.current) {
      setUnseenBelow(false);
      markSeen();
    }
    if (element.scrollTop < NEAR_TOP_PX) void loadOlder();
  };

  const jumpToBottom = () => {
    const element = scroller.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    atBottom.current = true;
    setUnseenBelow(false);
    markSeen();
  };

  /**
   * Cuộn tới một tin và làm nháy nền (có `attachmentId`: nháy viền đúng ảnh đó trong album). Tin chưa được tải (cũ hơn các trang đã có) thì
   * tải lùi từng trang cho tới khi gặp; không gặp (tin đã thu hồi, trước mốc xoá lịch sử, hoặc quá xa) thì ném lỗi để nơi gọi báo.
   */
  const jumpTo = useCallback(
    async (messageId: string, attachmentId?: string | null) => {
      // Đang nhảy tới tin cũ: tạm ngừng bám đáy để không bị kéo giật về cuối.
      stick.hold();
      if (flashMessage(scroller.current, messageId, attachmentId)) return;
      const element = scroller.current;
      let found = false;
      let more = live.current.hasMore;
      let oldest = live.current.messages[0]?.id;
      for (let page = 0; page < MAX_JUMP_PAGES && more && oldest && !found; page += 1) {
        const result = await chatApi.messages(id, oldest);
        // Giữ nguyên vị trí đang xem khi chèn tin cũ lên trên (như `loadOlder`).
        if (element) prepend.current = { height: element.scrollHeight, top: element.scrollTop };
        atBottom.current = false;
        setMessages((current) => mergeMessages(current, result.messages));
        setHasMore(result.hasMore);
        more = result.hasMore;
        found = result.messages.some((message) => message.id === messageId);
        oldest = result.messages[0]?.id ?? oldest;
      }
      // Chờ React vẽ xong các tin vừa chèn rồi mới cuộn.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (!flashMessage(scroller.current, messageId, attachmentId)) {
        throw new Error('Không mở được tin nhắn này (tin đã thu hồi, quá cũ hoặc trước lúc bạn xoá lịch sử).');
      }
    },
    [id, stick],
  );

  const searchMessages = useCallback(
    async (query: string, before: string | null): Promise<SearchPage> => {
      const page = await chatApi.search(id, query, before);
      return {
        hasMore: page.hasMore,
        hits: page.messages.map((message) => ({
          id: message.id,
          senderId: message.senderId,
          body: message.body,
          createdAt: message.createdAt,
          hasAttachments: message.attachments.length > 0,
        })),
      };
    },
    [id],
  );

  const pinMessage = async (message: ChatMessageView, pin: boolean) => {
    try {
      const result = await (pin ? chatApi.pin(message.id) : chatApi.unpin(message.id));
      setPins(result.pins);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : pin ? 'Không ghim được tin nhắn.' : 'Không bỏ ghim được tin nhắn.');
    }
  };

  const send = useCallback(
    async (request: ComposerSubmit, clientId = newClientId()) => {
      const view: ChatMessageView = {
        id: `pending:${clientId}`,
        conversationId: id,
        senderId: myId,
        kind: 'text',
        body: request.sticker ? CHAT_STICKER_FALLBACK_BODY : request.body,
        ...(request.sticker ? { sticker: request.sticker } : {}),
        mentions: request.mentions,
        // Tin "đang gửi" đã có trích dẫn đúng ảnh được trả lời (dựng như máy chủ).
        replyTo: request.replyTo ? replyPreviewOf(request.replyTo, request.replyAttachmentId) : null,
        attachments: request.attachments,
        reactions: [],
        systemEvent: null,
        clientId,
        isEdited: false,
        isDeleted: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      atBottom.current = true;
      setPending((current) => [...current.filter((item) => item.clientId !== clientId), { clientId, view, request, state: 'sending' }]);
      setReplyTo(null);
      setReplyAttachment(null);
      try {
        const result = await chatApi.send(id, {
          body: request.sticker ? '' : request.body,
          ...(request.sticker ? { sticker: request.sticker } : {}),
          mentions: request.mentions,
          replyToId: request.replyTo?.id ?? null,
          ...(request.replyTo && request.replyAttachmentId ? { replyToAttachmentId: request.replyAttachmentId } : {}),
          attachmentIds: request.attachments.map((attachment) => attachment.id),
          clientId,
        });
        // Giữ tin ở hàng chờ (đánh dấu 'sent') thay vì bỏ ngay: hiệu ứng ở trên sẽ chuyển vào dải tin khi mọi tin gửi trước nó cũng xong,
        // nhờ vậy tin gửi sau được xác nhận trước không bị hiện lên trên tin gửi trước còn đang gửi.
        setPending((current) =>
          current.map((item) => (item.clientId === clientId ? { ...item, state: 'sent' as const, message: result.message } : item)),
        );
        setSharedVersion((value) => value + 1);
        if (result.droppedMentions.length > 0) {
          setError(`${result.droppedMentions.map(nameOf).join(', ')} không ở trong cuộc trò chuyện nên không được nhắc tên.`);
        }
        void loadLatest();
      } catch (cause) {
        setPending((current) => current.map((item) => (item.clientId === clientId ? { ...item, state: 'failed' } : item)));
        setError(cause instanceof Error ? cause.message : 'Không gửi được tin nhắn.');
      }
    },
    [id, loadLatest, myId, nameOf],
  );

  /**
   * Gửi vị trí (tĩnh hoặc chia sẻ trực tiếp). Chia sẻ trực tiếp: máy chủ trả tin kèm hạn, từ đây trang này theo dõi vị trí và báo lên máy chủ cho tới khi
   * hết hạn hoặc bấm dừng. Lỗi được ném lại để hộp chia sẻ hiện ngay trong hộp.
   */
  // Ghi âm (docs/chat-thao-tac-chuan.md §5): tải tệp âm thanh lên như tệp đính kèm rồi gửi qua cùng hàng chờ gửi (có "Đang gửi"/"Gửi lỗi").
  const voice = useVoiceRecorder(
    async (file) => {
      const attachment = await chatApi.upload(id, file);
      await send({ body: '', mentions: [], attachments: [attachment], replyTo: null });
    },
    (message) => setError(message),
  );

  const sendLocation = useCallback(
    async (location: SendChatLocation) => {
      const result = await chatApi.send(id, { body: '', location, clientId: newClientId() });
      atBottom.current = true;
      setMessages((current) => mergeMessages(current, [result.message]));
      setSharedVersion((value) => value + 1);
      const live = result.message.location;
      if (live?.live && live.liveUntil) {
        const started = liveLocation().start({ conversationId: id, messageId: result.message.id, liveUntil: live.liveUntil });
        if (!started) setError('Thiết bị này không theo dõi được vị trí nên không cập nhật vị trí trực tiếp.');
      }
      void loadLatest();
    },
    [id, loadLatest],
  );

  const saveEdit = async (message: ChatMessageView, body: string, mentions: string[]) => {
    const updated = await chatApi.edit(message.id, { body, mentions });
    setMessages((current) => mergeMessages(current, [updated]));
    setEditing(null);
    setSharedVersion((value) => value + 1);
  };

  /** Thu hồi (sau hộp xác nhận của menu tin): lỗi ném ra để hộp báo ngay trong hộp. */
  const recall = async (message: ChatMessageView) => {
    const updated = await chatApi.recall(message.id);
    setMessages((current) => mergeMessages(current, [updated]));
    setSharedVersion((value) => value + 1);
  };

  /** Xoá chỉ ở phía tôi: tin biến mất khỏi dải tin của mình (mọi thiết bị), người khác vẫn thấy; tin cuối ở danh sách lùi về tin trước đó. */
  const hide = async (message: ChatMessageView) => {
    await chatApi.hideMessage(message.id);
    setMessages((current) => current.filter((item) => item.id !== message.id));
    setPins((current) => current.filter((pin) => pin.message.id !== message.id));
    setSharedVersion((value) => value + 1);
    void loadLatest();
  };

  /** Lưu / bỏ lưu (Tin nhắn đã lưu): đổi ngay dấu trên tin. */
  const save = async (message: ChatMessageView, saved: boolean) => {
    const result = await chatApi.saveMessage(message.id, saved);
    setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, saved: result.saved } : item)));
  };

  /** Đánh dấu chưa đọc từ tin này: cuộc hiện dấu chưa đọc ở danh sách; đóng khung để dấu còn đó (mở lại là đọc), như Đánh dấu chưa đọc ở danh sách. */
  const markUnreadFrom = async (message: ChatMessageView) => {
    const result = await chatApi.markUnreadFrom(message.id);
    upsert({ ...conversation, markedUnread: true, unreadCount: result.unreadCount });
    onBack();
  };

  const react = async (message: ChatMessageView, reaction: ChatReaction | null) => {
    try {
      const updated = await chatApi.react(message.id, reaction);
      setMessages((current) => mergeMessages(current, [updated]));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thả được cảm xúc.');
    }
  };

  const toggleMute = async () => {
    try {
      upsert(await chatApi.update(id, { muted: !conversation.muted }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không đổi được cài đặt thông báo.');
    }
  };

  const toggleInfo = () => {
    const next = !infoOpen;
    setInfoOpen(next);
    writeInfoOpen(next);
  };

  const closeInfo = useCallback(() => {
    setInfoOpen(false);
    writeInfoOpen(false);
  }, []);

  // Đặt một ảnh đã gửi trong nhóm làm ảnh nhóm (từ hộp xem ảnh hoặc lưới Ảnh/Video của panel).
  const isGroup = conversation.kind === 'group';
  // Đặt ảnh từ một ảnh đã gửi: thành viên nhóm, hoặc người quản lý cuộc chung (quyền do máy chủ báo qua `canManage`).
  // Nhóm chung công ty (`companyWide`): như cuộc chung, chỉ khi máy chủ báo `canManage`.
  const canSetAvatar =
    (isGroup && conversation.myRole !== null && (!conversation.companyWide || conversation.canManage === true)) ||
    (conversation.kind === 'company' && conversation.canManage === true);
  const setGroupAvatar = useCallback(
    async (attachment: ChatAttachmentView) => {
      try {
        upsert(await chatApi.setGroupAvatar(id, attachment.id));
        toast.success('Đã đổi ảnh nhóm.');
      } catch (cause) {
        toast.error(cause instanceof Error && cause.message ? cause.message : 'Không đổi được ảnh nhóm.');
        throw cause;
      }
    },
    [id, upsert],
  );

  // Đã xoá lịch sử phía mình: dải tin trống, danh sách bên trái không còn tin cuối, vẫn ở lại cuộc này.
  const onCleared = useCallback(() => {
    sequence.current += 1;
    unreadRun.current += 1;
    setMessages([]);
    setPending([]);
    setReplyTo(null);
    setReplyAttachment(null);
    setEditing(null);
    setHasMore(false);
    setLoading(false);
    setUnseenBelow(false);
    setUnread([]);
    firstLoad.current = true;
    lastMarked.current = null;
    atBottom.current = true;
    upsert({ ...conversation, lastMessage: null, lastMessageAt: null, unreadCount: 0, unreadMentionCount: 0 });
    setSharedVersion((value) => value + 1);
    void loadLatest();
  }, [conversation, loadLatest, upsert]);

  const onTyping = useCallback((typing: boolean) => {
    sendRealtime('core-chat.typing', { conversationId: id, typing });
  }, [id]);

  // Người nhắc tên được: thành viên cuộc (cuộc chung: mọi người).
  const mentionable = useMemo(() => {
    if (conversation.kind === 'company') return people;
    const allowed = new Set(conversation.memberIds.map((memberId) => memberId.toLowerCase()));
    return people.filter((person) => allowed.has(person.id.toLowerCase()));
  }, [conversation.kind, conversation.memberIds, people]);

  // Trạng thái chỉ hiện dưới tin cuối cùng của chính mình (như Messenger).
  const lastOwn = [...allMessages].reverse().find((message) => message.kind === 'text' && message.senderId.toLowerCase() === myId.toLowerCase());
  const statusOf = (message: ChatMessageView): DeliveryStatus | undefined => {
    if (message.id.startsWith('pending:')) {
      const item = pending.find((entry) => entry.view.id === message.id);
      return item ? { kind: item.state === 'failed' ? 'failed' : 'sending' } : undefined;
    }
    if (message.id !== lastOwn?.id || message.isDeleted) return undefined;
    return deliveryStatus(message, members, myId);
  };

  // Chat 1-1: các nhóm mình và người kia cùng ở ("Nhóm chung").
  const commonGroups = useMemo(
    () =>
      conversation.kind === 'direct' && conversation.peerUserId
        ? conversations.filter((item) => item.kind === 'group' && item.memberIds.some((memberId) => memberId.toLowerCase() === conversation.peerUserId?.toLowerCase()))
        : [],
    [conversation.kind, conversation.peerUserId, conversations],
  );

  const reminderAdapter = useMemo(() => coreReminderAdapter(conversation.id, conversation.kind), [conversation.id, conversation.kind]);

  const peer = conversation.peerUserId;
  const peerOnline = peer ? presence.online.has(peer.toLowerCase()) : false;
  // Chat 1-1 hiện tên gợi nhớ của mình nếu có (tên người gửi trong nhóm vẫn là tên thật).
  const peerAlias = useContactAlias(conversation.kind === 'direct' ? peer : null);
  const title = conversation.kind === 'direct' ? directDisplayName(peerAlias, nameOf(peer ?? '')) : (conversation.title ?? CHAT_COMPANY_TITLE);
  const titleTooltip = peerAlias ? `${title} (${nameOf(peer ?? '')})` : title;
  const subtitle =
    conversation.kind === 'company'
      ? `Tin nhắn gửi đến toàn bộ ${conversation.memberCount} người trong công ty`
      : conversation.kind === 'group'
        ? `${conversation.companyWide ? `${CHAT_COMPANY_GROUP_LABEL} · ` : ''}${conversation.memberCount} thành viên · ${conversation.memberIds.filter((memberId) => presence.online.has(memberId.toLowerCase())).length} đang trực tuyến`
        : peerOnline
          ? 'Đang trực tuyến'
          : lastSeenLabel(peer ? presence.lastSeen.get(peer.toLowerCase()) : undefined);
  const typingNames = [...typers.keys()].map(nameOf);
  const unreadNotes = useMemo(
    () => unread.map((message) => ({ at: message.createdAt, by: nameOf(message.senderId), text: maskLongNumbers(message.body) })),
    [nameOf, unread],
  );
  const openUnread = (index: number) => {
    const target = unread[index];
    if (target) void jumpTo(target.id).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.'));
  };

  // Mở từ "Tin nhắn đã lưu": tải xong trang tin đầu thì cuộn tới tin (khung đang mở đúng cuộc đó thì cuộn ngay).
  useEffect(() => {
    if (loading) return undefined;
    const jump = () => {
      const target = takeMessageJump(id);
      if (target) void jumpTo(target).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.'));
    };
    jump();
    return onMessageJump(jump);
  }, [id, jumpTo, loading]);

  const canPost = mayPostInGroup(conversation);
  const startReply = (target: ChatMessageView, attachmentId?: string) => {
    setEditing(null);
    setReplyTo(target);
    setReplyAttachment(attachmentId ?? null);
  };
  // Menu thao tác tin dùng chung (chuột phải, nút "⋯", Shift+F10, nhấn giữ): cùng mục, cùng thứ tự với chat khách.
  const menu = useMessageActionMenu<ChatMessageView>({
    meId: myId,
    canPost,
    isPinned: (target) => pins.some((pin) => pin.message.id === target.id),
    onReact: (target, reaction) => void react(target, reaction),
    onReply: startReply,
    onForward: setForwarding,
    onCopy: (target) => void copyMessageBody(target.body),
    onDownloadAttachment: downloadChatAttachment,
    ...(mayPinInGroup(conversation) ? { onPin: (target: ChatMessageView, pin: boolean) => void pinMessage(target, pin) } : {}),
    onSave: save,
    onRemind: (target) => setReminderDraft({ title: reminderTitleFromMessage(target.body || 'Tin nhắn'), messageId: target.id }),
    onMarkUnread: markUnreadFrom,
    onEdit: (target) => {
      setReplyTo(null);
      setReplyAttachment(null);
      setEditing(target);
    },
    ...(canSetAvatar ? { onSetGroupAvatar: (_target: ChatMessageView, attachment: ChatAttachmentView) => void setGroupAvatar(attachment).catch(() => undefined) } : {}),
    ...(createTask
      ? {
          extraItems: (target: ChatMessageView) =>
            target.kind === 'text' && target.body && !target.sticker
              ? [
                  {
                    id: 'task',
                    label: 'Tạo việc',
                    icon: <ListTodo />,
                    onSelect: () => createTask(taskPromptFromMessage(target, target.senderId.toLowerCase() === myId.toLowerCase() ? 'tôi' : nameOf(target.senderId))),
                  },
                ]
              : [],
        }
      : {}),
    onRecall: recall,
    onHide: hide,
    onError: (text) => setError(text),
    onNotice: (text) => toast.success(text),
  });
  const openByLongPress = (messageId: string, point: MessageMenuAnchor) => {
    const target = allMessages.find((message) => message.id === messageId);
    if (target) menu.open(target, point);
  };

  return (
    <div
      ref={setArea}
      className={[styles.threadArea, infoOpen && narrow ? styles.threadAreaNarrow : ''].filter(Boolean).join(' ')}
    >
      <section className={styles.thread} aria-label={`Trò chuyện: ${title}`} {...threadDrop.handlers}>
        {threadDrop.over ? <div className={styles.threadDropHint}>Thả để đính kèm vào tin nhắn</div> : null}
        <header className={styles.threadHeader}>
          <button type="button" className={`${styles.iconButton} ${styles.backButton}`} aria-label="Quay lại danh sách" onClick={onBack}>
            <ArrowLeft aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.threadIdentity}
            aria-label={`Xem thông tin hội thoại ${title}`}
            aria-expanded={infoOpen}
            title={infoOpen ? 'Ẩn thông tin hội thoại' : 'Xem thông tin hội thoại'}
            onClick={toggleInfo}
          >
            <ConversationAvatar conversation={conversation} size={36} presence={peerOnline ? 'online' : 'offline'} />
            <span className={styles.threadTitle}>
              <strong title={titleTooltip}>{title}</strong>
              <span title={subtitle} className={conversation.kind === 'direct' && peerOnline ? styles.threadStatusOnline : undefined}>
                {subtitle}
              </span>
            </span>
          </button>
          <CallButtons conversation={conversation} title={title} />
          <ChatReminders
            adapter={reminderAdapter}
            open={remindersOpen}
            onOpenChange={setRemindersOpen}
            draft={reminderDraft}
            onDraftHandled={() => setReminderDraft(null)}
            onJumpToMessage={(messageId) => void jumpTo(messageId).catch(() => undefined)}
          />
          <button
            type="button"
            className={searching ? `${styles.iconButton} ${styles.iconButtonActive}` : styles.iconButton}
            aria-label="Tìm tin nhắn"
            aria-pressed={searching}
            title="Tìm tin nhắn trong cuộc trò chuyện"
            onClick={() => setSearching((value) => !value)}
          >
            <Search aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.iconButton}
            aria-label={conversation.muted ? 'Bật thông báo cuộc này' : 'Tắt thông báo cuộc này'}
            title={conversation.muted ? 'Bật thông báo cuộc này' : 'Tắt thông báo cuộc này'}
            onClick={() => void toggleMute()}
          >
            {conversation.muted ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />}
          </button>
          <button
            type="button"
            className={infoOpen ? `${styles.iconButton} ${styles.iconButtonActive}` : styles.iconButton}
            aria-label="Thông tin hội thoại"
            aria-pressed={infoOpen}
            title={infoOpen ? 'Ẩn thông tin hội thoại' : 'Hiện thông tin hội thoại'}
            onClick={toggleInfo}
          >
            <PanelRight aria-hidden="true" />
          </button>
        </header>

        {searching ? <ThreadSearch search={searchMessages} nameOf={nameOf} onJump={jumpTo} onClose={() => setSearching(false)} /> : null}
        {isGroupConversation ? (
          <BoardBar notes={board.notes} polls={board.polls} onOpenNotes={() => setBoardDialog('notes')} onOpenPolls={() => setBoardDialog('polls')} />
        ) : null}
        <PinnedBar
          pins={pins.map((pin) => ({
            id: pin.message.id,
            senderId: pin.message.senderId,
            body: pin.message.body,
            hasAttachments: pin.message.attachments.length > 0,
            pinnedBy: pin.pinnedBy,
          }))}
          nameOf={nameOf}
          onJump={(messageId) => void jumpTo(messageId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.'))}
          onUnpin={
            mayPinInGroup(conversation)
              ? (messageId) => {
                  const target = pins.find((pin) => pin.message.id === messageId)?.message;
                  if (target) void pinMessage(target, false);
                }
              : undefined
          }
        />
        {renderUnread && unreadNotes.length > 0 ? (
          // Đợt tin khác (kể cả khi bớt tin bị thu hồi) là bản tóm tắt khác: dựng lại, không mang kết quả cũ.
          <div key={unread.map((message) => message.id).join()} className={styles.unreadSummary}>
            {renderUnread({ subject: title, notes: unreadNotes, onOpenNote: openUnread })}
          </div>
        ) : null}

        <div className={styles.messages} ref={scroller} onScroll={onScroll} role="log" aria-live="polite" aria-label="Tin nhắn">
          {loadingOlder ? <div className={styles.loadingOlder}>Đang tải tin cũ hơn…</div> : null}
          {loading && messages.length === 0 ? <div className={styles.threadNotice}>Đang tải tin nhắn…</div> : null}
          {!loading && allMessages.length === 0 ? (
            <div className={styles.empty}>
              <strong>Chưa có tin nhắn</strong>
              Gửi lời chào để bắt đầu trò chuyện.
            </div>
          ) : null}
          <MessagePressZone onLongPress={openByLongPress}>
          {items.map((item) => {
            if (item.kind === 'date') return <div key={item.key} className={styles.dateDivider}>{item.label}</div>;
            if (item.kind === 'system') {
              const event = item.message.systemEvent;
              return (
                <div key={item.key} className={styles.systemMessage}>
                  {(event ? systemText(event, nameOf(item.message.senderId), nameOf, conversation.kind) : '') || item.message.body}
                </div>
              );
            }
            if (item.kind === 'call') {
              return <CallCardView key={item.key} message={item.message} card={item.card} me={myId} conversation={conversation} title={title} />;
            }
            const message = item.message;
            const mine = message.senderId.toLowerCase() === myId.toLowerCase();
            const failed = pending.find((entry) => entry.view.id === message.id && entry.state === 'failed');
            return (
              <MessageBubble
                key={item.key}
                message={message}
                me={myId}
                mine={mine}
                first={item.first}
                last={item.last}
                showSender={conversation.kind !== 'direct'}
                nameOf={nameOf}
                mentionNameOf={mentionNameOf}
                status={statusOf(message)}
                {...(canPost ? { onReply: startReply } : {})}
                onReact={(target, reaction) => void react(target, reaction)}
                onRetry={failed ? () => void send(failed.request, failed.clientId) : undefined}
                onJump={(messageId, attachmentId) => void jumpTo(messageId, attachmentId).catch(() => undefined)}
                onSetGroupAvatar={canSetAvatar ? setGroupAvatar : undefined}
                onOpenDirect={(userId) => void openDirect(userId)}
                onForward={setForwarding}
                onOpenMenu={menu.open}
                pinned={pins.some((pin) => pin.message.id === message.id)}
              />
            );
          })}
          </MessagePressZone>
        </div>

        {unseenBelow ? (
          <button type="button" className={styles.jumpLatest} onClick={jumpToBottom}>
            <ArrowDown aria-hidden="true" /> Tin mới
          </button>
        ) : null}

        <div className={styles.typing} aria-live="polite">
          {voice.recording ? (
            <VoiceRecordingStatus seconds={voice.seconds} />
          ) : typingNames.length > 0 ? (
            <>
              <span className={styles.typingDots} aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              {typingNames.length === 1 ? `${typingNames[0]} đang nhập…` : `${typingNames.slice(0, 2).join(', ')}${typingNames.length > 2 ? ` và ${typingNames.length - 2} người khác` : ''} đang nhập…`}
            </>
          ) : error ? (
            <span className={styles.statusFailed} role="alert">
              {error}{' '}
              <button type="button" className={styles.linkButton} onClick={() => setError(null)}>
                Đóng
              </button>
            </span>
          ) : null}
        </div>

        {canPost ? (
          <Composer
            ref={composer}
            conversationId={id}
            me={myId}
            people={mentionable}
            nameOf={nameOf}
            allowMentionAll={conversation.kind === 'company' || (conversation.kind === 'group' && conversation.memberCount >= 2)}
            replyTo={replyMessage}
            replyAttachmentId={replyAttachment}
            replyThumbUrl={chatReplyThumbUrl}
            editing={editing}
            onCancelContext={() => {
              setReplyTo(null);
              setReplyAttachment(null);
              setEditing(null);
            }}
            onSubmit={(request) => send(request)}
            onSaveEdit={saveEdit}
            onTyping={onTyping}
            onSendLocation={sendLocation}
            onSendSticker={(stickerId, reply, attachmentId) =>
              send({ body: '', mentions: [], attachments: [], replyTo: reply, ...(attachmentId ? { replyAttachmentId: attachmentId } : {}), sticker: stickerId })
            }
            allowLiveLocation={conversation.kind !== 'company'}
            trailingTools={<VoiceRecordButton voice={voice} disabled={Boolean(editing)} />}
            conversationTitle={title}
            draftKind="chat"
            onRestoreContext={(context) => {
              if (context.editing) {
                setReplyTo(null);
                setReplyAttachment(null);
                setEditing(context.editing);
              } else {
                setReplyTo(context.replyTo);
                setReplyAttachment(context.replyAttachmentId ?? null);
              }
            }}
          />
        ) : (
          <div className={groupStyles.postLocked} role="status">
            <Lock aria-hidden="true" /> Chỉ trưởng nhóm và phó nhóm được gửi tin.
          </div>
        )}
      </section>

      {infoOpen ? (
        <>
          {narrow ? <div className={styles.infoScrim} aria-hidden="true" onClick={closeInfo} /> : null}
          <ConversationInfoPanel
            conversation={conversation}
            title={title}
            nameOf={nameOf}
            me={myId}
            people={people}
            version={sharedVersion}
            onClose={closeInfo}
            onChanged={upsert}
            onCleared={onCleared}
            onLeft={() => remove(id)}
            onSetGroupAvatar={isGroup || conversation.canManage === true ? setGroupAvatar : undefined}
            onOpenReminders={() => setRemindersOpen(true)}
            onPrefs={(patch) => void setConversationPrefs?.(id, patch)}
            onSearch={() => {
              setSearching(true);
              if (narrow) closeInfo();
            }}
            onOpenDirect={(userId) => void openDirect(userId)}
            onOpenConversation={(next) => {
              upsert(next);
              setActiveId?.(next.id);
            }}
            pins={pins}
            onJumpToMessage={(messageId, attachmentId) => {
              if (narrow) closeInfo();
              void jumpTo(messageId, attachmentId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.'));
            }}
            onUnpin={(messageId) => {
              const target = pins.find((pin) => pin.message.id === messageId)?.message;
              if (target) void pinMessage(target, false);
            }}
            board={board}
            commonGroups={commonGroups}
          />
        </>
      ) : null}

      {menu.element}

      {forwarding ? (
        <ForwardDialog
          body={forwarding.body}
          attachmentCount={forwarding.attachments.length}
          attachmentsForwarded
          forward={async (conversationIds) => {
            await chatApi.forward(forwarding.id, conversationIds);
          }}
          onClose={() => setForwarding(null)}
        />
      ) : null}

      {boardDialog === 'notes' ? (
        <NotesDialog
          conversationId={id}
          notes={board.notes}
          canWrite={mayPinInGroup(conversation)}
          isAdmin={conversation.myRole === 'owner' || conversation.myRole === 'deputy'}
          me={myId}
          nameOf={nameOf}
          onChange={board.setNotes}
          onClose={() => setBoardDialog(null)}
        />
      ) : null}
      {boardDialog === 'polls' ? (
        <PollsDialog
          conversationId={id}
          polls={board.polls}
          canCreate={mayPinInGroup(conversation)}
          isAdmin={conversation.myRole === 'owner' || conversation.myRole === 'deputy'}
          me={myId}
          nameOf={nameOf}
          onChange={board.setPolls}
          onClose={() => setBoardDialog(null)}
        />
      ) : null}
    </div>
  );
}
