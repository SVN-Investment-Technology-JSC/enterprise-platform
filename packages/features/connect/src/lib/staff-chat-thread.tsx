'use client';

import {
  CHAT_EDIT_WINDOW_MINUTES,
  type ChatAttachmentView,
  type ChatMessageView,
  type ChatNoteView,
  type ChatPerson,
  type ChatPinnedMessageView,
  type ChatPollView,
  type ChatReaction,
  type ChatReplyAttachment,
} from '@enterprise-platform/contracts-chat';
import { CONNECT_TYPING_EVENT, connectMeetingCardOf, isErpCardMessage, type ConnectMessagePage, type ConnectMessageView } from '@enterprise-platform/contracts-connect';
import {
  chatDayLabel,
  ChatDateDivider,
  ChatFileChips,
  ChatImageGrid,
  ChatJumpLatest,
  ChatSystemLine,
  ChatThreadNotice,
  ChatThreadStatus,
  ChatTypingDots,
  BoardBar,
  ChatReminders,
  Composer,
  NotesDialog,
  PollsDialog,
  replyPreviewOf,
  flashMessage,
  ImageLightbox,
  LocationBackendProvider,
  MessageBubble,
  MessagePressZone,
  PinnedBar,
  ThreadSearch,
  showOriginalPreviewAction,
  useChatFilePreview,
  useThreadDrop,
  reminderTitleFromMessage,
  maskLongNumbers,
  useChatUnreadRenderer,
  useVoiceRecorder,
  UserAvatar,
  VoiceRecordButton,
  VoiceRecordingStatus,
  type ComposerHandle,
  type ComposerSubmit,
  type ChatBoardApi,
  type DeliveryStatus,
  type ImageGallery,
  type ReminderDraft,
  type SearchPage,
} from '@enterprise-platform/feature-chat';
import { sendRealtime, subscribeRealtime, toast } from '@enterprise-platform/shared-ui';
import { ArrowLeft, Lock, MessageSquareX, Star, Zap } from 'lucide-react';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { createGroupApi, staffApi, type ConnectBackend } from './connect-api';
import { Attachment, downloadConnectFile } from './attachment';
import { ConnectIcon } from './connect-icon';
import styles from './connect.module.css';
import { SharedPanel } from './shared-panel';
import { readTypingSignal, useConnectRealtime } from './connect-realtime';
import { connectSystemText } from './display-name';
import { GroupEventCard, groupEventIdOf } from './group-events';
import { ConnectCallCard } from './call/connect-call-card';
import { ConnectMeetingCard } from './meetings/meeting-card';
import { StaffForwardDialog } from './staff-forward';
import { erpCardApi } from './crm-api';
import { ConnectErpCard, ErpCardRow } from './erp-card';
import { ErpRefButton, ErpRefZone } from './erp-ref-picker';
import { Avatar, Dialog } from './ui-parts';
import { retainViewing } from './viewing';
import { bumpCustomerListItem, sentPreview } from './list-bump';
import { useStickToBottom } from '@enterprise-platform/feature-chat/stick-to-bottom';
import { ComposerTriggerZone } from './composer-trigger';
import { useConnectMessageMenu } from './message-menu';
import { connectReminderAdapter } from './connect-reminders';
import { CONNECT_UNREAD_SUMMARY_MIN, loadConnectUnread } from './unread-summary';
import rx from './ui.module.css';
import { ReasonDialog, useCanModerate } from './moderation';
import { connectDeliveryStatus } from './message-receipt';
import { QuickRepliesManager, quickReplyTrigger } from './quick-replies';
import { SavedMessagesList } from './saved-messages';
import { useThreadWork } from './work/work-thread';
import { useConnectLocation } from './connect-location';

/** Tin quá hạn tự xoá của khách (W1, chỉ nhân viên còn thấy dòng này): vẽ như tin thu hồi (chữ nghiêng, không thao tác) với câu "Tin nhắn đã tự xoá". */
const asShown = (m: ConnectMessageView): ConnectMessageView => (m.autoDeleted ? { ...m, isDeleted: true } : m);

const REFRESH_FALLBACK_MS = 20_000;
/** Nhảy tới tin cũ chưa tải: tải lùi tối đa chừng này trang rồi mới bỏ cuộc. */
const MAX_JUMP_PAGES = 20;
/** "Đang nhập" của người khác tự tắt sau chừng này nếu không có nhịp mới (như chat nội bộ). */
const TYPING_TTL_MS = 6_000;
/** Gửi nhịp "đang nhập" của mình tối đa một lần trong chừng này. */
const TYPING_SEND_GAP_MS = 3_000;
/** Như chat nội bộ: cách đáy dưới chừng này là "đang ở cuối" (tự cuộn khi có tin mới, đánh dấu đã đọc). */
const NEAR_BOTTOM_PX = 80;
/** Cuộn lên gần đỉnh chừng này thì tự tải tin cũ hơn. */
const NEAR_TOP_PX = 60;
/** Tin liền nhau của cùng người, cách nhau dưới chừng này, gộp một chuỗi (một ảnh, một tên) như chat nội bộ. */
const RUN_GAP_MS = 5 * 60_000;
/** URL ký của tệp có hạn ngắn: nhớ trong khung chừng này để cuộn qua lại không xin lại. */
const URL_CACHE_MS = 4 * 60_000;
const noop = () => undefined;
const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();
/** Hai tin nằm chung một chuỗi (cùng người, cùng ngày, gần nhau, đều là tin thường). */
const joins = (a: ConnectMessageView | undefined, b: ConnectMessageView | undefined) =>
  Boolean(a && b) &&
  a?.senderId === b?.senderId &&
  [a, b].every((m) => m && m.kind !== 'system' && m.kind !== 'call' && !isErpCardMessage(m)) &&
  sameDay(a?.createdAt ?? '', b?.createdAt ?? '') &&
  Math.abs(Date.parse(b?.createdAt ?? '') - Date.parse(a?.createdAt ?? '')) < RUN_GAP_MS;

/** Tin đang gửi (hiện ngay, như chat nội bộ): gửi lỗi thì giữ lại với nút "Gửi lại". */
interface PendingSend {
  readonly clientId: string;
  readonly view: ConnectMessageView;
  readonly request: ComposerSubmit & { readonly sticker?: string };
  readonly state: 'sending' | 'failed';
}

const newClientId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

/** Điều khiển khung chat từ cột thông tin (nơi dùng giữ `controlRef`): tới tin, mở ô tìm, bỏ ghim. */
export interface StaffThreadControl {
  readonly jumpTo: (messageId: string, attachmentId?: string) => void;
  readonly openSearch: () => void;
  readonly unpin: (messageId: string) => void;
  /** Mở danh sách nhắc hẹn (hàng "Nhắc hẹn" ở cột thông tin). */
  readonly openReminders?: () => void;
}

/** Công cụ của khung chat cho đầu khung do nơi dùng dựng (nút "Tìm tin nhắn" đặt cạnh nút gọi, thông tin...). */
export interface StaffThreadTools {
  readonly searching: boolean;
  readonly toggleSearch: () => void;
  /** Mở/đóng "Tin nhắn đã lưu" (nút ⭐ ở đầu khung). Vắng ở bản cũ. */
  readonly savedOpen?: boolean;
  readonly toggleSaved?: () => void;
  /** Nút "Nhắc hẹn" (kèm danh sách và hộp tạo) để đặt ở đầu khung; vắng khi backend không có nhắc hẹn. */
  readonly reminders?: ReactNode;
}

interface Props {
  readonly backend: ConnectBackend;
  readonly conversationId: string;
  readonly meId: string;
  readonly title: string;
  readonly onBack?: () => void;
  readonly headerExtra?: ReactNode;
  /**
   * Đầu khung chat do màn "Khách hàng" / danh sách Tin nhắn dựng (tên, phụ trách, trạng thái, Nhận/Xong, gọi, thông tin); có thì thay cho đầu mặc định.
   * Truyền hàm để nhận công cụ của khung (nút Tìm tin nhắn).
   */
  readonly header?: ReactNode | ((tools: StaffThreadTools) => ReactNode);
  readonly onChanged?: () => void;
  /** Tên của chính nhân viên (biến {ten_nhan_vien} của mẫu trả lời nhanh). */
  readonly meName?: string;
  /** Mở hội thoại tại một tin (từ "Tin nhắn đã lưu" / kết quả tìm / Hub "Liên kết từ chat"): tải xong thì cuộn tới tin đó. */
  readonly focusMessageId?: string | null;
  /** Mở một tin ở hội thoại KHÁC (tin đã lưu của cuộc khác); vắng thì mở màn Khách hàng đúng hội thoại và tin. */
  readonly onOpenMessage?: (conversationId: string, messageId: string) => void;
  /** Mở đường dẫn của thẻ ERP phía nhân viên (`/customers?crm=…&order=…`: bảng điều khiển của khách); vắng thì chuyển trang. */
  readonly onOpenErpPath?: (path: string) => void;
  /** Mở một hội thoại khác (chat phiếu vừa tạo từ "⚡ Biến thành…"); vắng thì chip phiếu mở bản ghi trong ERP. */
  readonly onOpenConversation?: (conversationId: string) => void;
  /** Nhóm: bấm ảnh/tên người gửi để nhắn riêng (khách: hội thoại khách 1-1; đồng nghiệp: chat nội bộ). Vắng thì ảnh/tên không bấm được. */
  readonly onOpenDirect?: (userId: string, type: 'customer' | 'staff') => void;
  /** Tin đang ghim đổi (mục "Tin đã ghim" ở cột thông tin). */
  readonly onPinsChange?: (pins: readonly ChatPinnedMessageView[]) => void;
  /** Cột thông tin điều khiển khung (tới tin, tìm, bỏ ghim). */
  readonly controlRef?: Ref<StaffThreadControl>;
}

/**
 * Khung hội thoại khách cho NHÂN VIÊN, dựng bằng bộ phận của chat nội bộ (feature-chat) qua bộ chuyển `ConnectBackend`: bong bóng, trả lời, cảm xúc, sửa/thu hồi,
 * ghim (thanh tin ghim), tìm tin, chuyển tiếp (chỉ sang hội thoại khách khác), nhắc tên @, "đang nhập", nháp theo từng hội thoại, kéo thả tệp vào cả khung,
 * nhãn dán/emoji như chat nội bộ. Nhóm đã giải tán: chỉ xem lại, không gửi/thao tác tin. Cổng KHÁCH vẫn dùng `ConnectThread`.
 */
export function StaffChatThread({ backend, conversationId, meId, title, onBack, headerExtra, header, onChanged, meName, focusMessageId, onOpenMessage, onOpenErpPath, onOpenConversation, onOpenDirect, onPinsChange, controlRef }: Props) {
  const sharing = useConnectLocation(backend);
  const [pending, setPending] = useState<readonly PendingSend[]>([]);
  const [boardDialog, setBoardDialog] = useState<'notes' | 'polls' | null>(null);
  const [notes, setNotes] = useState<readonly ChatNoteView[]>([]);
  const [polls, setPolls] = useState<readonly ChatPollView[]>([]);
  const [data, setData] = useState<ConnectMessagePage>();
  const [older, setOlder] = useState<ConnectMessageView[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  /** Đang cuộn đọc tin cũ mà có tin mới: nút "Tin mới". */
  const [unseenBelow, setUnseenBelow] = useState(false);
  /** Màn xem ảnh lớn (cả cuộc: trước/sau, ảnh nhỏ, ←/→, vuốt). */
  const [viewer, setViewer] = useState<{ attachment: ChatAttachmentView; url: string; messageId: string } | null>(null);
  const [replyTo, setReplyTo] = useState<ChatMessageView | null>(null);
  /** Ảnh/tệp cụ thể của `replyTo` đang được trả lời (một ảnh trong album); null là cả tin. */
  const [replyAttachment, setReplyAttachment] = useState<string | null>(null);
  const [editing, setEditing] = useState<ChatMessageView | null>(null);
  const [error, setError] = useState<string>();
  const [infoOpen, setInfoOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [forwarding, setForwarding] = useState<ConnectMessageView | null>(null);
  const [savedOpen, setSavedOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [reminderDraft, setReminderDraft] = useState<ReminderDraft | null>(null);
  const reminderAdapter = useMemo(() => connectReminderAdapter(backend, conversationId), [backend, conversationId]);
  // Trợ lý tóm tắt tin chưa đọc (như chat nội bộ): chỉ khi khung chat đang bao có bộ dựng (công ty bật Trợ lý) và cuộc có nhiều tin chưa đọc lúc mở.
  const renderUnread = useChatUnreadRenderer();
  const [unread, setUnread] = useState<{ conversationId: string; messages: readonly ConnectMessageView[] }>({ conversationId: '', messages: [] });
  const unreadAsked = useRef('');
  /** Người khác đang nhập: mã người gõ (cùng không gian với `senderId`) → hạn hiện và người gõ. */
  const [typers, setTypers] = useState<ReadonlyMap<string, { until: number; name: string; type: 'customer' | 'staff' }>>(new Map());
  const scroller = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  // Đang ở cuối dải tin: chỉ khi đó mới tự cuộn theo tin mới và đánh dấu đã đọc (như chat nội bộ).
  const atBottom = useRef(true);
  const prepend = useRef<{ height: number; top: number } | null>(null);
  // Ảnh tải xong, khung soạn cao lên, khung nhúng đổi cỡ: đang ở cuối thì giữ tin mới nhất trong tầm nhìn.
  const stick = useStickToBottom(scroller, atBottom);
  const lastSeenId = useRef('');
  const olderLoaded = useRef(false);
  const olderBusy = useRef(false);
  const urls = useRef(new Map<string, { url: string; at: number }>());
  const composer = useRef<ComposerHandle>(null);
  const threadDrop = useThreadDrop(composer);
  // Tin cuối đã "đánh dấu đã đọc": chỉ gọi lại khi có tin mới hoặc đổi hội thoại (tải lại do sự kiện realtime không tự gọi lại, tránh vòng lặp).
  const markedRead = useRef('');
  // Tin cuối đã tải, chờ đánh dấu đã đọc khi người dùng THẬT SỰ nhìn thấy khung.
  const latest = useRef('');
  // Khung đang hiện trên màn hình (không nằm trong khung chat nổi đã đóng, tab đang ẩn...). Không có IntersectionObserver (máy cũ, kiểm thử) thì coi như đang hiện.
  const shown = useRef(typeof IntersectionObserver === 'undefined');
  const stale = useRef(false);
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const lastTypingSent = useRef(0);

  /**
   * Đánh dấu đã đọc chỉ khi khung đang hiện VÀ cửa sổ đang hiện (như chat nội bộ). Trước đây khung giữ trong khung chat nổi đã đóng (hoặc trang ở tab nền) vẫn tự
   * đánh dấu đã đọc mỗi khi khách nhắn: số đỏ trên biểu tượng chat không bao giờ hiện và không có thông báo tin khách.
   */
  const markIfSeen = useCallback(() => {
    const lastId = latest.current;
    if (!lastId || markedRead.current === lastId) return;
    if (!shown.current || !atBottom.current || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) return;
    markedRead.current = lastId;
    void backend.markRead(conversationId).then(() => changedRef.current?.()).catch(() => { markedRead.current = ''; });
  }, [backend, conversationId]);

  const load = useCallback(async () => {
    try {
      const page = await backend.page(conversationId);
      setData(page);
      // Đã nạp lùi tin cũ thì "còn tin cũ" theo lần nạp lùi, không theo trang mới nhất.
      if (!olderLoaded.current) setHasMore(page.hasMore);
      setError(undefined);
      const last = page.messages[page.messages.length - 1];
      latest.current = `${conversationId}:${last?.id ?? ''}`;
      // Người vừa gửi tin thì thôi "đang nhập".
      if (last) {
        setTypers((current) => {
          const sender = last.senderId.toLowerCase();
          if (!current.has(sender)) return current;
          const next = new Map(current);
          next.delete(sender);
          return next;
        });
      }
      markIfSeen();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được hội thoại.');
    }
  }, [backend, conversationId, markIfSeen]);
  const loadRef = useRef(load);
  loadRef.current = load;

  // Khung hiện ra (mở lại khung chat nổi, chuyển tab về) hoặc cửa sổ hiện lại: đánh dấu đã đọc phần tin đã tải; giữ chỗ "đang xem" để danh sách Tin nhắn không báo trùng.
  useEffect(() => {
    let release: (() => void) | undefined;
    const sync = () => {
      const visible = shown.current && (typeof document === 'undefined' || document.visibilityState === 'visible');
      if (visible && !release) release = retainViewing(conversationId);
      if (!visible && release) {
        release();
        release = undefined;
      }
      // Có tín hiệu tin mới trong lúc khung bị ẩn: tải lại khi hiện ra.
      if (visible && stale.current) {
        stale.current = false;
        void loadRef.current();
      }
      markIfSeen();
    };
    const node = root.current;
    let observer: IntersectionObserver | undefined;
    if (node && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver((entries) => {
        shown.current = entries.some((entry) => entry.isIntersecting);
        sync();
      });
      observer.observe(node);
    }
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', sync);
      release?.();
    };
  }, [conversationId, markIfSeen]);

  useEffect(() => {
    setData(undefined);
    setOlder([]);
    olderLoaded.current = false;
    atBottom.current = true;
    lastSeenId.current = '';
    setUnseenBelow(false);
    setViewer(null);
    setReplyTo(null);
    setReplyAttachment(null);
    setEditing(null);
    setSearching(false);
    setForwarding(null);
    setTypers(new Map());
    void load();
  }, [load]);
  // Khung đang ẩn (khung chat nổi đã đóng): không tải theo từng tín hiệu, chỉ ghi nhớ để tải khi hiện lại.
  useConnectRealtime(backend.kind, () => {
    if (shown.current) void load();
    else stale.current = true;
  }, REFRESH_FALLBACK_MS, conversationId);

  const people = useMemo<ChatPerson[]>(() => (data?.people ?? []).map((p) => ({ id: p.id, fullName: p.displayName, email: '', avatarVersion: null })), [data]);
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const nameOf = useCallback((id: string) => (id === meId ? 'Bạn' : (byId.get(id)?.fullName ?? 'Người dùng')), [byId, meId]);
  // Tên thật (kể cả của mình) để tô "@Họ Tên" trong tin như chat nội bộ.
  const mentionNameOf = useCallback((id: string) => byId.get(id)?.fullName ?? 'Người dùng', [byId]);

  // "Đang nhập" của khách và đồng nghiệp trong hội thoại này (tín hiệu tạm qua socket chung của trang): `data` là `ConnectTypingSignal`, người gõ là
  // `actorType` + `actorId`. Nhân viên luôn nhận mã người gõ; tín hiệu của chính mình (máy chủ vốn không gửi lại) thì bỏ.
  useEffect(() => {
    const off = subscribeRealtime((event) => {
      if (event.event !== CONNECT_TYPING_EVENT) return;
      const actor = readTypingSignal(event, conversationId);
      if (!actor?.actorId || (actor.actorType === 'staff' && actor.actorId === meId.toLowerCase())) return;
      const who = actor.actorId;
      setTypers((current) => new Map(current).set(who, { until: Date.now() + TYPING_TTL_MS, name: actor.name, type: actor.actorType }));
    });
    return () => {
      off();
    };
  }, [conversationId, meId]);
  useEffect(() => {
    if (typers.size === 0) return undefined;
    const timer = setInterval(() => {
      setTypers((current) => {
        const now = Date.now();
        const next = new Map([...current].filter(([, value]) => value.until > now));
        return next.size === current.size ? current : next;
      });
    }, 1_000);
    return () => clearInterval(timer);
  }, [typers.size]);
  const onTyping = useCallback(
    (typing: boolean) => {
      if (!typing) return;
      const now = Date.now();
      if (now - lastTypingSent.current < TYPING_SEND_GAP_MS) return;
      lastTypingSent.current = now;
      sendRealtime(CONNECT_TYPING_EVENT, { conversationId });
    },
    [conversationId],
  );

  const loaded = useMemo(() => [...older, ...(data?.messages ?? [])], [older, data]);
  // Tin đang gửi / gửi lỗi nằm cuối dải tin cho tới khi máy chủ trả về đúng tin đó (cùng `clientId`).
  const messages = useMemo(() => {
    if (pending.length === 0) return loaded;
    const sent = new Set(loaded.map((m) => m.clientId).filter(Boolean));
    return [...loaded, ...pending.filter((item) => !sent.has(item.clientId)).map((item) => item.view)];
  }, [loaded, pending]);
  const lastId = messages[messages.length - 1]?.id ?? '';
  const lastMine = messages[messages.length - 1]?.senderId === meId;
  // Tin mới ở cuối: đang ở cuối (hoặc tin của chính mình, hoặc lần đầu mở) thì cuộn xuống; đang đọc tin cũ thì hiện nút "Tin mới".
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !lastId || lastSeenId.current === lastId) return;
    const first = lastSeenId.current === '';
    lastSeenId.current = lastId;
    if (first || atBottom.current || lastMine) {
      element.scrollTop = element.scrollHeight;
      atBottom.current = true;
      setUnseenBelow(false);
    } else setUnseenBelow(true);
  }, [lastId, lastMine]);
  // Nạp tin cũ lên trên: giữ nguyên chỗ đang đọc.
  useLayoutEffect(() => {
    const element = scroller.current;
    const saved = prepend.current;
    if (!element || !saved) return;
    prepend.current = null;
    element.scrollTop = element.scrollHeight - saved.height + saved.top;
  }, [older]);
  const pins = data?.pins ?? [];
  const pinned = new Set(pins.map((p) => p.message.id));
  const conversation = data?.conversation;
  const isGroup = conversation?.kind === 'group';
  const dissolved = Boolean(conversation?.dissolvedAt);
  const manager = conversation?.myRole === 'owner' || conversation?.myRole === 'deputy';
  const canPost = !dissolved && (!isGroup || manager || conversation?.groupSettings?.membersPost !== false);
  const canPin = !dissolved && (!isGroup || manager || conversation?.groupSettings?.membersPin !== false);
  // Khách không có trong danh bạ nhân viên: ảnh là chữ viết tắt theo tên khách (nhân viên vẫn dùng ảnh đại diện ERP).
  const customerIds = useMemo(() => new Set((data?.people ?? []).filter((p) => p.type === 'customer').map((p) => p.id)), [data]);
  // Tin đang được trả lời: nháp khôi phục chỉ giữ mã + chữ của tin; tin đã có trong dải tin thì dùng bản đầy đủ (có ảnh cho khung trả lời).
  const replyMessage = useMemo(() => (replyTo ? (messages.find((message) => message.id === replyTo.id) ?? replyTo) : null), [messages, replyTo]);

  const guard = useCallback(async (work: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await work();
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.');
    }
  }, [load]);

  /** Trả lời một tin; `attachmentId` là ảnh/tệp cụ thể (một ảnh trong album). */
  const startReply = (message: ChatMessageView, attachmentId?: string | null) => {
    setEditing(null);
    setReplyTo(message);
    setReplyAttachment(attachmentId ?? null);
  };
  const reportDropped = (result: unknown) => {
    const dropped = (result as { droppedMentions?: readonly string[] } | undefined)?.droppedMentions ?? [];
    if (dropped.length > 0) setError(`${dropped.map(nameOf).join(', ')} không ở trong cuộc trò chuyện nên không được nhắc tên.`);
  };
  /** Gửi như chat nội bộ: tin hiện ngay ("Đang gửi"), lỗi thì giữ lại với "Gửi lại" (cùng `clientId`, máy chủ không tạo trùng). */
  const send = async (value: PendingSend['request'], clientId = newClientId()) => {
    const now = new Date().toISOString();
    const view: ConnectMessageView = {
      id: `pending:${clientId}`,
      conversationId,
      senderId: meId,
      senderType: 'staff',
      senderName: meName ?? '',
      seq: Number.MAX_SAFE_INTEGER,
      kind: 'text',
      body: value.body,
      ...(value.sticker ? { sticker: value.sticker } : {}),
      mentions: value.mentions,
      replyTo: value.replyTo ? replyPreviewOf(value.replyTo, value.replyAttachmentId) : null,
      attachments: value.attachments,
      reactions: [],
      systemEvent: null,
      clientId,
      isEdited: false,
      isDeleted: false,
      createdAt: now,
      updatedAt: now,
    };
    atBottom.current = true;
    setPending((current) => [...current.filter((item) => item.clientId !== clientId), { clientId, view, request: value, state: 'sending' }]);
    setReplyTo(null);
    setReplyAttachment(null);
    // Danh sách Khách hàng: cuộc vừa nhắn lên đầu ngay (như chat nội bộ), không chờ tín hiệu realtime.
    bumpCustomerListItem(conversationId, sentPreview(value));
    try {
      const result = await backend.send(conversationId, {
        body: value.sticker ? '' : value.body,
        ...(value.sticker ? { sticker: value.sticker } : {}),
        mentions: value.mentions,
        attachmentIds: value.attachments.map((a) => a.id),
        replyToId: value.replyTo?.id ?? null,
        ...(value.replyTo && value.replyAttachmentId ? { replyToAttachmentId: value.replyAttachmentId } : {}),
        clientId,
      });
      await load();
      setPending((current) => current.filter((item) => item.clientId !== clientId));
      bumpCustomerListItem(conversationId, sentPreview(value));
      changedRef.current?.();
      reportDropped(result);
    } catch (cause) {
      setPending((current) => current.map((item) => (item.clientId === clientId ? { ...item, state: 'failed' } : item)));
      setError(cause instanceof Error ? cause.message : 'Không gửi được tin nhắn.');
    }
  };
  const submit = (value: ComposerSubmit) => send(value);
  // Ghi âm (docs/chat-thao-tac-chuan.md §5): như chat nội bộ, tệp âm thanh gửi qua cùng hàng chờ gửi.
  const voice = useVoiceRecorder(
    async (file) => {
      const attachment = await upload(file);
      await send({ body: '', mentions: [], attachments: [attachment], replyTo: null });
    },
    (message) => setError(message),
  );
  const saveEdit = async (message: ChatMessageView, body: string, mentions: string[]) => {
    if (backend.kind === 'staff') await staffApi.editMessage(message.id, body, mentions);
    else await backend.edit(message.id, body);
    setEditing(null);
    await load();
  };
  const upload = async (file: File): Promise<ChatAttachmentView> => {
    const id = await backend.upload(conversationId, file);
    return { id, fileName: file.name, contentType: file.type || 'application/octet-stream', sizeBytes: file.size, isImage: file.type.startsWith('image/') };
  };
  const loadOlder = useCallback(async (): Promise<readonly ConnectMessageView[]> => {
    const first = messages[0];
    if (!first || olderBusy.current) return [];
    olderBusy.current = true;
    setLoadingOlder(true);
    try {
      const page = await backend.page(conversationId, first.id);
      const element = scroller.current;
      if (element) prepend.current = { height: element.scrollHeight, top: element.scrollTop };
      olderLoaded.current = true;
      setOlder((current) => [...page.messages, ...current]);
      setHasMore(page.hasMore);
      return page.messages;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được tin cũ.');
      return [];
    } finally {
      olderBusy.current = false;
      setLoadingOlder(false);
    }
  }, [backend, conversationId, messages]);
  // Trang đầu chưa lấp đầy khung (không cuộn được nên không có lượt cuộn lên): tự nạp thêm tin cũ.
  useEffect(() => {
    const element = scroller.current;
    if (!element || !hasMore || loadingOlder || element.clientHeight === 0) return;
    if (element.scrollHeight <= element.clientHeight + NEAR_TOP_PX) void loadOlder();
  }, [hasMore, loadingOlder, loadOlder]);
  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
    if (atBottom.current) {
      setUnseenBelow(false);
      markIfSeen();
    }
    if (element.scrollTop < NEAR_TOP_PX && hasMore && !loadingOlder && messages.length > 0) void loadOlder();
  };
  const jumpToBottom = () => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
    atBottom.current = true;
    setUnseenBelow(false);
    markIfSeen();
  };

  /** URL ký của ảnh/tệp (đường lấy tệp của Connect: kiểm người xem ở trong hội thoại), nhớ ngắn hạn; `fresh` xin URL mới (ảnh lỗi tải vì URL hết hạn). */
  const resolveUrl = useCallback(
    async (attachment: Pick<ChatAttachmentView, 'id'>, fresh?: boolean) => {
      const cached = urls.current.get(attachment.id);
      if (cached && !fresh && Date.now() - cached.at < URL_CACHE_MS) return cached.url;
      const { url } = await backend.attachmentUrl(attachment.id);
      urls.current.set(attachment.id, { url, at: Date.now() });
      return url;
    },
    [backend],
  );
  /** Ảnh thu nhỏ trong trích dẫn và khung "Đang trả lời": đường lấy tệp của Connect (kiểm người xem ở trong hội thoại). */
  const thumbUrl = useCallback((attachment: ChatReplyAttachment) => resolveUrl(attachment), [resolveUrl]);
  const download = useCallback((attachment: Pick<ChatAttachmentView, 'id' | 'fileName'>) => downloadConnectFile(backend, attachment.id, attachment.fileName), [backend]);
  // Bấm tệp: xem ngay trong trang (PDF, Word, Excel, CSV, văn bản...) như chat nội bộ, URL xin tươi mỗi lần mở.
  const fileSource = useMemo(
    () => ({ resolveUrl: async (file: { id: string }) => (await backend.attachmentUrl(file.id)).url, download: (file: { id: string; fileName: string }) => download(file) }),
    [backend, download],
  );
  // "Xem tin nhắn gốc" ở khung xem tệp: gọi qua ref vì hàm tới tin được dựng sau (cần `loadOlder`).
  const showOriginalRef = useRef<(messageId: string, attachmentId?: string) => void>(() => undefined);
  const fileActions = useMemo(() => [showOriginalPreviewAction((messageId, attachmentId) => showOriginalRef.current(messageId, attachmentId))], []);
  const filePreview = useChatFilePreview(fileActions, fileSource);
  const openImage = useCallback((attachment: ChatAttachmentView, url: string, messageId: string) => setViewer({ attachment, url, messageId }), []);
  // Thư viện ảnh của cả cuộc (đã tải): cũ đến mới; tới đầu thì nạp lùi tin cũ (như dải tin).
  const gallery = useMemo<ImageGallery>(
    () => ({
      items: messages.flatMap((m) =>
        m.isDeleted || m.autoDeleted ? [] : m.attachments.flatMap((a, index) => (a.isImage ? [{ key: `${m.id}:${index}`, attachment: a, messageId: m.id, senderId: m.senderId, createdAt: m.createdAt }] : [])),
      ),
      hasOlder: hasMore,
      hasNewer: false,
      loadingOlder,
      loadingNewer: false,
      loadOlder: () => void loadOlder(),
      loadNewer: noop,
      resolveUrl,
      nameOf: (id: string) => (id === meId ? 'Bạn' : (messages.find((m) => m.senderId === id)?.senderName || 'Người dùng')),
      download,
      originMessageId: viewer?.messageId,
    }),
    [messages, hasMore, loadingOlder, loadOlder, resolveUrl, meId, download, viewer?.messageId],
  );

  /** Cuộn tới một tin (tải lùi từng trang nếu tin chưa có trên màn hình); không tới được thì ném lỗi để nơi gọi báo. */
  const jumpTo = useCallback(
    async (messageId: string, attachmentId?: string | null) => {
      // Đang nhảy tới tin cũ: tạm không tự kéo về cuối (ảnh của trang tin cũ tải xong không giật về đáy).
      stick.hold();
      if (flashMessage(root.current, messageId, attachmentId)) return;
      let more = hasMore;
      for (let page = 0; page < MAX_JUMP_PAGES && more; page += 1) {
        const loaded = await loadOlder();
        more = loaded.length > 0;
        if (loaded.some((m) => m.id === messageId)) break;
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (!flashMessage(root.current, messageId, attachmentId)) throw new Error('Không mở được tin nhắn này (tin đã thu hồi, quá cũ hoặc trước lúc bạn xoá lịch sử).');
    },
    [hasMore, loadOlder, stick],
  );
  const jumpOrReport = (messageId: string, attachmentId?: string | null) =>
    void jumpTo(messageId, attachmentId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.'));
  showOriginalRef.current = jumpOrReport;
  const search = useCallback(
    async (query: string, before: string | null): Promise<SearchPage> => {
      const result = await backend.search(conversationId, query, before ?? undefined);
      return { hits: result.messages.map((m) => ({ id: m.id, senderId: m.senderId, body: m.body, createdAt: m.createdAt, hasAttachments: m.attachments.length > 0 })), hasMore: result.hasMore };
    },
    [backend, conversationId],
  );
  const toggleSearch = useCallback(() => setSearching((value) => !value), []);
  const toggleSaved = useCallback(() => setSavedOpen((value) => !value), []);
  // Cột thông tin (nơi dùng) đọc tin đang ghim và điều khiển khung: tới tin, mở ô tìm, bỏ ghim.
  const pinsKey = pins.map((pin) => pin.message.id).join(',');
  const pinsRef = useRef(pins);
  pinsRef.current = pins;
  const pinsChange = useRef(onPinsChange);
  pinsChange.current = onPinsChange;
  useEffect(() => {
    if (data) pinsChange.current?.(pinsRef.current);
  }, [data, pinsKey]);
  const jumpRef = useRef(jumpOrReport);
  jumpRef.current = jumpOrReport;
  const guardRef = useRef(guard);
  guardRef.current = guard;
  useImperativeHandle(
    controlRef,
    () => ({
      jumpTo: (messageId: string, attachmentId?: string) => jumpRef.current(messageId, attachmentId),
      openSearch: () => setSearching(true),
      unpin: (messageId: string) => void guardRef.current(() => backend.pin(messageId, false)),
      openReminders: () => setRemindersOpen(true),
    }),
    [backend],
  );

  // Bảng tin nhóm ở đầu khung (ghi chú đã ghim, bình chọn đang mở) như chat nội bộ; tải lại khi có tin mới.
  const groupApi = useMemo(() => createGroupApi(backend.kind), [backend.kind]);
  const boardApi = useMemo<ChatBoardApi>(
    () => ({
      createNote: groupApi.createNote,
      updateNote: groupApi.updateNote,
      deleteNote: groupApi.deleteNote,
      createPoll: groupApi.createPoll,
      votePoll: (id, pollId, optionIds) => groupApi.vote(id, pollId, [...optionIds]),
      addPollOption: groupApi.addOption,
      closePoll: groupApi.closePoll,
    }),
    [groupApi],
  );
  const boardVersion = data?.messages.length ?? 0;
  useEffect(() => {
    if (!isGroup) {
      setNotes([]);
      setPolls([]);
      return undefined;
    }
    let live = true;
    void Promise.all([groupApi.notes(conversationId), groupApi.polls(conversationId)])
      .then(([noteList, pollList]) => {
        if (!live) return;
        setNotes(noteList);
        setPolls(pollList);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [conversationId, groupApi, isGroup, boardVersion]);

  // Đặt một ảnh đã gửi làm ảnh nhóm (từ menu tin / màn xem ảnh): trưởng/phó nhóm, hoặc thành viên khi nhóm cho đổi ảnh (máy chủ kiểm lại).
  const canSetAvatar = isGroup && !dissolved && conversation?.myRole != null && (manager || conversation?.groupSettings?.membersEditInfo !== false);
  const setGroupAvatar = useCallback(
    async (attachment: ChatAttachmentView) => {
      const owner = messages.find((m) => m.attachments.some((a) => a.id === attachment.id));
      try {
        // Ảnh mình gửi: đặt thẳng. Ảnh người khác gửi: máy chủ chỉ nhận ảnh do chính mình tải lên, nên tải ảnh về rồi tải lên lại (như "Đổi ảnh nhóm").
        let done = false;
        if (owner?.senderId === meId) {
          done = await groupApi.setAvatar(conversationId, attachment.id).then(() => true, () => false);
        }
        if (!done) {
          const response = await fetch(await resolveUrl(attachment, true));
          if (!response.ok) throw new Error('Không tải được ảnh.');
          const blob = await response.blob();
          const id = await backend.upload(conversationId, new File([blob], attachment.fileName, { type: attachment.contentType || blob.type }));
          await groupApi.setAvatar(conversationId, id);
        }
        changedRef.current?.();
        try {
          toast.success('Đã đổi ảnh nhóm');
        } catch {
          /* không có Toaster */
        }
      } catch (cause) {
        setError(cause instanceof Error && cause.message ? cause.message : 'Không đặt được ảnh nhóm.');
        throw cause;
      }
    },
    [backend, conversationId, groupApi, meId, messages, resolveUrl],
  );
  // "⚡ Biến thành…" (W5): mục menu của tin, tô viền gợi ý, chip bản ghi đã tạo, hộp thoại tạo.
  const work = useThreadWork({ conversationId, refreshKey: data?.messages.length ?? 0, onOpenConversation });
  // Kiểm duyệt (quyền `connect.moderate`): "Gỡ tin" trong menu ⋯ của tin KHÁCH, bắt nhập lý do.
  const canModerate = useCanModerate(backend.kind === 'staff');
  const [removing, setRemoving] = useState<ConnectMessageView | null>(null);
  // Menu nhấn giữ theo mẫu màn 12 (chuột phải / nút "…" / nhấn giữ): lưu, ghim, chuyển tiếp, chưa đọc, xoá với tôi, thu hồi có hạn.
  const menu = useConnectMessageMenu({
    kind: backend.kind,
    meId,
    readOnly: dissolved,
    canPost,
    canPin,
    canForward: true,
    pinnedIds: pinned,
    editWindowMinutes: CHAT_EDIT_WINDOW_MINUTES,
    onReply: (message, attachmentId) => startReply(message, attachmentId),
    onEdit: (message) => {
      setReplyTo(null);
      setReplyAttachment(null);
      setEditing(message);
    },
    onForward: (message) => setForwarding(message),
    onPin: (message, pin) => void guard(() => backend.pin(message.id, pin)),
    onReact: (message, reaction) => void guard(() => backend.react(message.id, reaction)),
    onRecall: async (message) => {
      await backend.recall(message.id);
      await load();
    },
    onChanged: () => {
      void load();
      changedRef.current?.();
    },
    onMarkedUnread: () => changedRef.current?.(),
    onError: (text) => setError(text),
    onDownloadAttachment: download,
    ...(reminderAdapter ? { onRemind: (message: ConnectMessageView) => setReminderDraft({ title: reminderTitleFromMessage(message.body || 'Tin nhắn'), messageId: message.id }) } : {}),
    ...(canSetAvatar ? { onSetGroupAvatar: (_message: ConnectMessageView, attachment: ChatAttachmentView) => void setGroupAvatar(attachment).catch(() => undefined) } : {}),
    // Mục riêng của chat khách: "Biến thành…" (W5), "Gỡ tin" (kiểm duyệt).
    extraItems: (message) => [
      ...work.menuItems(message).map((item) => ({ id: item.id, label: item.label, icon: <Zap />, onSelect: item.onSelect })),
      ...(canModerate && message.senderType === 'customer' && !message.isDeleted && !message.autoDeleted && message.kind !== 'system'
        ? [{ id: 'moderate', label: 'Gỡ tin', danger: true, icon: <ConnectIcon slot="connect.moderate.remove" icon={MessageSquareX} size={16} />, onSelect: () => setRemoving(message) }]
        : []),
    ],
  });
  const openByLongPress = (id: string, anchor: { x: number; y: number; attachmentId?: string }) => {
    if (id.startsWith('pending:')) return;
    const target = messages.find((m) => m.id === id);
    if (target) menu.open(asShown(target), anchor);
  };
  // Trạng thái chỉ dưới tin CUỐI của mình (như chat nội bộ); tin đang gửi / gửi lỗi có dòng riêng.
  const lastOwnId = [...messages].reverse().find((m) => m.senderId === meId && m.kind !== 'system' && m.kind !== 'call' && !isErpCardMessage(m))?.id;
  const statusOf = (m: ConnectMessageView): DeliveryStatus | undefined => {
    const sending = pending.find((item) => item.view.id === m.id);
    if (sending) return { kind: sending.state === 'failed' ? 'failed' : 'sending' };
    if (m.id !== lastOwnId || m.isDeleted) return undefined;
    return connectDeliveryStatus(m, data?.members ?? [], meId);
  };
  // Mở từ "Tin nhắn đã lưu" / kết quả tìm: tải xong thì cuộn tới tin (tải lùi nếu cần).
  const focused = useRef('');
  useEffect(() => {
    if (!focusMessageId || !data || focused.current === `${conversationId}:${focusMessageId}`) return;
    focused.current = `${conversationId}:${focusMessageId}`;
    requestAnimationFrame(() => jumpOrReport(focusMessageId));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ chạy khi có dữ liệu / đổi tin cần mở
  }, [conversationId, data, focusMessageId]);
  const openSavedMessage = (targetConversation: string, messageId: string) => {
    setSavedOpen(false);
    if (targetConversation === conversationId) jumpOrReport(messageId);
    else if (onOpenMessage) onOpenMessage(targetConversation, messageId);
    else if (typeof window !== 'undefined') window.location.assign(`/customers?conversation=${encodeURIComponent(targetConversation)}&message=${encodeURIComponent(messageId)}`);
  };
  const myName = meName ?? (data?.people ?? []).find((p) => p.id === meId)?.displayName ?? null;
  const replyTriggers = useMemo(
    () => [quickReplyTrigger({ customerName: conversation?.kind === 'direct' ? (conversation?.alias || conversation?.title || null) : null, staffName: myName }, () => setManaging(true))],
    [conversation?.kind, conversation?.alias, conversation?.title, myName],
  );

  // Tên người đang nhập: tên máy chủ gửi kèm (nhân viên), không có thì tra đúng người (loại + mã) trong hội thoại.
  const typingNames = [...typers.entries()].map(([id, value]) => {
    if (value.name) return value.name;
    const person = (data?.people ?? []).find((p) => p.type === value.type && p.id.toLowerCase() === id);
    return person?.displayName ?? (value.type === 'customer' ? 'Khách' : nameOf(id));
  });
  // Nhóm: bấm ảnh/tên người gửi để nhắn riêng (đọc qua ref: bong bóng giữ hàm của lần vẽ đầu).
  const customerIdsRef = useRef(customerIds);
  customerIdsRef.current = customerIds;
  const openDirectRef = useRef(onOpenDirect);
  openDirectRef.current = onOpenDirect;
  const openMemberDirect = useCallback((userId: string) => openDirectRef.current?.(userId, customerIdsRef.current.has(userId) ? 'customer' : 'staff'), []);
  /** Tin của ảnh đang xem (Trả lời / Chuyển tiếp trong màn xem ảnh). */
  const viewerMessage = viewer ? messages.find((m) => m.id === viewer.messageId) : undefined;

  /** Một dòng của dải tin: tin hệ thống, thẻ cuộc gọi, thẻ ERP hoặc bong bóng. */
  const row = (m: ConnectMessageView, index: number): ReactNode => {
    // Tin hệ thống (vào/rời nhóm, đổi tên, giải tán nhóm...): một dòng giữa khung như chat nội bộ.
    if (m.kind === 'system') {
      // Thẻ cuộc họp online với khách (W6: mời / nhắc giờ / huỷ / biên bản); thẻ sự kiện nhóm (W3: RSVP ngay trong chat).
      if (connectMeetingCardOf(m.systemEvent)) return <ConnectMeetingCard key={m.id} message={m} side="staff" />;
      const eventId = groupEventIdOf(m);
      return eventId ? <GroupEventCard key={m.id} side={backend.kind} conversationId={conversationId} eventId={eventId} fallback={m.body} /> : <ChatSystemLine key={m.id}>{connectSystemText(m, nameOf)}</ChatSystemLine>;
    }
    // Thẻ cuộc gọi với khách (nhỡ / thời lượng / gọi lại): không có thao tác tin (sửa, thu hồi, cảm xúc, ghim).
    if (m.kind === 'call') {
      return (
        <div key={m.id} data-message-id={m.id} style={{ display: 'flex', justifyContent: m.senderId === meId ? 'flex-end' : 'flex-start', padding: '2px 0' }}>
          <ConnectCallCard message={m} side="staff" />
        </div>
      );
    }
    // Thẻ nghiệp vụ ERP: cùng khuôn với phía khách; nút dành cho khách thì nhân viên không thấy.
    if (isErpCardMessage(m) && !m.isDeleted) {
      return (
        <ErpCardRow key={m.id} messageId={m.id} mine={m.senderId === meId}>
          <ConnectErpCard
            card={m.erpCard}
            side="staff"
            onAction={async (actionId, note) => {
              await erpCardApi('staff').action(conversationId, m.id, actionId, note);
              await load();
            }}
            onOpen={onOpenErpPath ?? ((path) => window.location.assign(path))}
          />
        </ErpCardRow>
      );
    }
    const mine = m.senderId === meId;
    const prev = messages[index - 1];
    const next = messages[index + 1];
    const groupSender = isGroup && !mine && Boolean(onOpenDirect);
    const sending = pending.find((item) => item.view.id === m.id);
    return work.decorate(m, mine, (
      <MessageBubble
        key={m.id}
        message={asShown(m)}
        me={meId}
        mine={mine}
        first={!joins(prev, m)}
        last={!joins(m, next)}
        showSender={!mine && (isGroup || backend.kind === 'staff')}
        nameOf={(id) => (id === m.senderId && m.senderName ? m.senderName : nameOf(id))}
        mentionNameOf={mentionNameOf}
        status={statusOf(m)}
        {...(sending?.state === 'failed' ? { onRetry: () => void send(sending.request, sending.clientId) } : {})}
        {...(m.moderated ? { removedKind: 'moderated' as const } : m.autoDeleted ? { removedKind: 'autoDeleted' as const } : {})}
        onOpenMenu={(message, anchor) => menu.open(message as ConnectMessageView, anchor)}
        pinned={pinned.has(m.id)}
        readOnly={dissolved}
        {...(canPost ? { onReply: (message: ChatMessageView, attachmentId?: string) => startReply(message, attachmentId) } : {})}
        onJump={(id, attachmentId) => jumpOrReport(id, attachmentId)}
        replyThumbUrl={thumbUrl}
        onReact={(message, reaction: ChatReaction | null) => void guard(() => backend.react(message.id, reaction))}
        onForward={(message) => setForwarding(message as ConnectMessageView)}
        {...(groupSender ? { onOpenDirect: openMemberDirect } : {})}
        renderAvatar={(id) => (customerIds.has(id) ? <Avatar seed={id} name={nameOf(id)} size={30} /> : undefined)}
        renderReaderAvatar={(id) => (customerIds.has(id) ? <Avatar seed={id} name={nameOf(id)} size={16} /> : <UserAvatar userId={id} size={16} />)}
        renderAttachments={(message, pending) => {
          const images = message.attachments.filter((a) => a.isImage);
          const media = message.attachments.filter((a) => !a.isImage && /^(audio|video)\//.test(a.contentType ?? ''));
          const files = message.attachments.filter((a) => !a.isImage && !media.includes(a));
          return (
            <>
              <ChatImageGrid
                attachments={images}
                resolveUrl={resolveUrl}
                onOpen={(attachment, url) => openImage(attachment, url, message.id)}
                {...(pending || dissolved ? {} : { onReplyImage: (attachment: ChatAttachmentView) => startReply(message, attachment.id) })}
              />
              {media.length > 0 ? (
                <div className={styles.attach}>
                  {media.map((a) => <Attachment key={a.id} backend={backend} id={a.id} name={a.fileName} isImage={false} contentType={a.contentType} />)}
                </div>
              ) : null}
              <ChatFileChips attachments={files} onOpen={(attachment) => filePreview.open(attachment, files, pending ? undefined : () => message.id)} />
            </>
          );
        }}
      />
    ));
  };

  // Lấy phần chưa đọc MỘT lần mỗi lần mở cuộc (trang đầu tải trước khi đánh dấu đã đọc mang đúng số chưa đọc).
  useEffect(() => {
    if (!renderUnread || !data || unreadAsked.current === conversationId) return;
    unreadAsked.current = conversationId;
    const count = data.conversation?.unreadCount ?? 0;
    if (count < CONNECT_UNREAD_SUMMARY_MIN) return;
    const forId = conversationId;
    void loadConnectUnread(backend, forId, data, count, meId).then(
      (messages) => {
        if (unreadAsked.current === forId) setUnread({ conversationId: forId, messages });
      },
      () => undefined,
    );
  }, [backend, conversationId, data, meId, renderUnread]);
  const unreadList = unread.conversationId === conversationId ? unread.messages : [];
  const unreadNode =
    renderUnread && unreadList.length > 0 ? (
      <div key={unreadList.map((m) => m.id).join()} className={styles.unreadSummary} data-unread-summary="">
        {renderUnread({
          subject: title,
          notes: unreadList.map((m) => ({ at: m.createdAt, by: nameOf(m.senderId), text: maskLongNumbers(m.body) })),
          onOpenNote: (index) => {
            const target = unreadList[index];
            if (target) jumpOrReport(target.id);
          },
        })}
      </div>
    ) : null;
  const remindersNode = reminderAdapter ? (
    <ChatReminders
      adapter={reminderAdapter}
      open={remindersOpen}
      onOpenChange={setRemindersOpen}
      draft={reminderDraft}
      onDraftHandled={() => setReminderDraft(null)}
      onJumpToMessage={(messageId) => jumpOrReport(messageId)}
      buttonClassName={`${rx.icon} ${remindersOpen ? '' : rx.iconMuted}`}
    />
  ) : null;
  const headNode = typeof header === 'function' ? header({ searching, toggleSearch, savedOpen, toggleSaved, reminders: remindersNode }) : header;

  return (
    <LocationBackendProvider value={sharing.backend}>
    <section
      ref={root}
      className={`${styles.thread} ${styles.staffThread}`}
      aria-label={`Hội thoại ${title}`}
      data-connect-thread="staff-bubble"
      {...(canPost ? threadDrop.handlers : {})}
    >
      {canPost && threadDrop.over ? <div className={styles.staffDropHint}>Thả để đính kèm vào tin nhắn</div> : null}
      {headNode ?? (
        <header className={styles.head}>
          {onBack ? <button type="button" className={`${styles.iconBtn} ${styles.back}`} onClick={onBack} aria-label="Quay lại danh sách"><ArrowLeft size={18} /></button> : null}
          <div className={styles.headTitle}>{title}</div>
          <button type="button" className={styles.btn} aria-label="Tìm tin nhắn" aria-pressed={searching} onClick={toggleSearch}>Tìm</button>
          <button type="button" className={styles.btn} aria-label="Tin nhắn đã lưu" aria-pressed={savedOpen} onClick={toggleSaved}><Star size={14} aria-hidden="true" /> Đã lưu</button>
          <button type="button" className={styles.btn} aria-expanded={infoOpen} onClick={() => setInfoOpen((v) => !v)}>Tệp</button>
          {remindersNode}
          {headerExtra}
        </header>
      )}
      {infoOpen && !headNode ? <SharedPanel backend={backend} conversationId={conversationId} onShowMessage={jumpOrReport} /> : null}
      {searching ? <ThreadSearch search={search} nameOf={nameOf} onJump={jumpTo} onClose={() => setSearching(false)} /> : null}
      {isGroup ? <BoardBar notes={notes} polls={polls} onOpenNotes={() => setBoardDialog('notes')} onOpenPolls={() => setBoardDialog('polls')} /> : null}
      <PinnedBar
        pins={pins.map((pin) => ({ id: pin.message.id, senderId: pin.message.senderId, body: pin.message.body, hasAttachments: pin.message.attachments.length > 0, pinnedBy: pin.pinnedBy }))}
        nameOf={nameOf}
        onJump={(id) => jumpOrReport(id)}
        onUnpin={canPin ? (id) => void guard(() => backend.pin(id, false)) : undefined}
      />
      {unreadNode}
      <div ref={scroller} className={`${styles.messages} ${styles.staffMessages}`} role="log" aria-live="polite" aria-label="Tin nhắn" onScroll={onScroll}>
        {loadingOlder ? <ChatThreadNotice>Đang tải tin cũ hơn…</ChatThreadNotice> : null}
        {!data && !error ? <div className={styles.empty}>Đang tải…</div> : null}
        {data && messages.length === 0 ? <div className={styles.empty}>Chưa có tin nhắn</div> : null}
        <MessagePressZone onLongPress={openByLongPress}>
        {messages.flatMap((m, index) => {
          const prev = messages[index - 1];
          // Vạch ngày giữa các tin (như chat nội bộ).
          return !prev || !sameDay(prev.createdAt, m.createdAt) ? [<ChatDateDivider key={`d-${m.id}`}>{chatDayLabel(m.createdAt)}</ChatDateDivider>, row(m, index)] : [row(m, index)];
        })}
        </MessagePressZone>
      </div>
      {unseenBelow ? <ChatJumpLatest onClick={jumpToBottom} /> : null}
      <ChatThreadStatus error={error} onDismiss={() => setError(undefined)}>
        {voice.recording ? (
          <VoiceRecordingStatus seconds={voice.seconds} />
        ) : typingNames.length > 0 ? (
          <>
            <ChatTypingDots />
            <span>{typingNames.length === 1 ? `${typingNames[0]} đang nhập…` : `${typingNames.slice(0, 2).join(', ')}${typingNames.length > 2 ? ` và ${typingNames.length - 2} người khác` : ''} đang nhập…`}</span>
          </>
        ) : null}
      </ChatThreadStatus>
      {canPost ? (
        // "/" mở mẫu trả lời nhanh (mẫu màn 7, `ComposerTriggerZone`); "#" gắn đơn/chứng từ là bảng của phần CRM (`ErpRefZone`, kèm nút # trên thanh công cụ).
        <ErpRefZone kind="staff" conversationId={conversationId} onSent={() => void load().then(() => changedRef.current?.())}>
        <ComposerTriggerZone side="staff" composer={composer} triggers={replyTriggers}>
        <Composer
          ref={composer}
          conversationId={conversationId}
          me={meId}
          people={people}
          nameOf={nameOf}
          allowMentionAll={isGroup && (conversation?.memberCount ?? 0) >= 2}
          replyTo={replyMessage}
          replyAttachmentId={replyAttachment}
          replyThumbUrl={thumbUrl}
          editing={editing}
          onCancelContext={() => {
            setReplyTo(null);
            setReplyAttachment(null);
            setEditing(null);
          }}
          onSubmit={submit}
          onSaveEdit={saveEdit}
          onTyping={onTyping}
          onSendSticker={(stickerId, reply, attachmentId) =>
            send({ body: '', mentions: [], attachments: [], replyTo: reply, ...(reply && attachmentId ? { replyAttachmentId: attachmentId } : {}), sticker: stickerId })
          }
          onSendLocation={async (shared) => {
            const { warning } = await sharing.send(conversationId, shared);
            if (warning) setError(warning);
            atBottom.current = true;
            bumpCustomerListItem(conversationId, sentPreview({ location: shared }));
            await load();
            changedRef.current?.();
          }}
          allowLiveLocation={sharing.allowLive}
          uploadFile={upload}
          draftKind="connect"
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
          extraTools={<ErpRefButton />}
          trailingTools={<VoiceRecordButton voice={voice} disabled={Boolean(editing)} />}
          conversationTitle={title}
          ariaLabel="Nhập tin nhắn"
        />
        </ComposerTriggerZone>
        </ErpRefZone>
      ) : data ? (
        <div className={styles.staffLocked} role="status">
          <Lock size={15} aria-hidden="true" />
          {dissolved ? 'Nhóm đã giải tán: chỉ xem lại được lịch sử, không gửi tin được nữa.' : 'Chỉ trưởng nhóm và phó nhóm được gửi tin.'}
        </div>
      ) : null}
      {menu.element}
      {viewer ? (
        <ImageLightbox
          url={viewer.url}
          attachment={viewer.attachment}
          download={download}
          gallery={gallery}
          {...(viewerMessage && canPost && !dissolved ? { onReply: (attachment: ChatAttachmentView) => startReply(viewerMessage, attachment.id) } : {})}
          {...(viewerMessage ? { onForward: () => setForwarding(viewerMessage) } : {})}
          {...(canSetAvatar ? { onSetGroupAvatar: setGroupAvatar } : {})}
          onShowMessage={jumpOrReport}
          onClose={() => setViewer(null)}
        />
      ) : null}
      {filePreview.preview}
      {boardDialog === 'notes' ? (
        <NotesDialog conversationId={conversationId} notes={notes} canWrite={canPin} isAdmin={manager} me={meId} nameOf={nameOf} onChange={setNotes} onClose={() => setBoardDialog(null)} api={boardApi} />
      ) : null}
      {boardDialog === 'polls' ? (
        <PollsDialog conversationId={conversationId} polls={polls} canCreate={canPin} isAdmin={manager} me={meId} nameOf={nameOf} onChange={setPolls} onClose={() => setBoardDialog(null)} api={boardApi} />
      ) : null}
      {removing ? (
        <ReasonDialog
          title="Gỡ tin"
          confirm="Gỡ tin"
          danger
          onClose={() => setRemoving(null)}
          onSubmit={(reason) => staffApi.moderateMessage(removing.id, reason).then(() => load())}
        />
      ) : null}
      {savedOpen ? (
        <Dialog label="Tin nhắn đã lưu" onClose={() => setSavedOpen(false)} wide>
          <div style={{ padding: '0 16px 16px' }}>
            <SavedMessagesList kind="staff" meId={meId} conversationId={conversationId} conversationTitle={title} onOpen={openSavedMessage} />
          </div>
        </Dialog>
      ) : null}
      {managing ? <QuickRepliesManager onClose={() => setManaging(false)} /> : null}
      {work.dialog}
      {forwarding ? (
        <StaffForwardDialog
          conversationId={conversationId}
          messageId={forwarding.id}
          body={forwarding.body}
          attachmentCount={forwarding.attachments.length}
          onClose={() => setForwarding(null)}
          onDone={() => changedRef.current?.()}
        />
      ) : null}
    </section>
    </LocationBackendProvider>
  );
}
