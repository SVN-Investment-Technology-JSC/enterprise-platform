'use client';

import type { ChatAttachmentView, ChatMessageView, ChatReaction } from '@enterprise-platform/contracts-chat';
import { sendRealtime, toast, useRealtimeEvent, useRealtimeStatus, type DraggedDocument } from '@enterprise-platform/shared-ui';
import { ArrowDown, ArrowLeft, ExternalLink, ListTodo, Search } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChatApiError } from './chat-api';
import { useChat } from './chat-context';
import { ChatReminders, type ReminderDraft } from './chat-reminders';
import { threadItems, type DeliveryStatus } from './chat-model';
import { reconnectDelay } from './chat-refresh-plan';
import { reminderTitleFromMessage, taskPromptFromMessage } from './reminder-format';
import styles from './chat.module.scss';
import { ChatPostLocked } from './chat-kit';
import { copyMessageBody } from './clipboard';
import { Composer, type ComposerHandle, type ComposerSubmit } from './composer';
import { useThreadDrop } from './thread-drop';
import { ForwardDialog, StandaloneForwardDialog } from './forward-dialog';
import { flashMessage } from './jump-to-message';
import { useStickToBottom } from './stick-to-bottom';
import { MessageBubble } from './message-bubble';
import { MessagePressZone, useMessageActionMenu, type MessageMenuAnchor } from './message-action-menu';
import { usePeople } from './people-directory';
import { PinnedBar } from './pinned-bar';
import { ThreadSearch, type SearchPage } from './thread-search';
import { WorkGalleryContext, WorkMessageAttachments, downloadWorkAttachment, type WorkGallerySource } from './work-attachments';
import { attachmentIdsOf, mergeWork, toThreadMessage, withReader, workDeliveryStatus } from './work-chat-adapter';
import { workChatApi } from './work-chat-api';
import { isChatHostQuiet } from './desktop-notify';
import { WORK_CHAT_MAX_ATTACHMENTS, discardWorkUploads, problemOfWorkFile, uploadWorkFile, workAttachmentInfo } from './work-chat-attachments';
import { workReminderAdapter } from './work-chat-reminders-api';
import { forwardWorkMessage } from './work-forward';
import {
  WORK_CHAT_EDIT_WINDOW_MINUTES,
  workEntityType,
  workItemLabel,
  workItemQualifiedLabel,
  workItemUrl,
  type WorkChatMessage,
  type WorkChatPin,
  type WorkChatReader,
  type WorkChatSignal,
  type WorkInboxItem,
} from './work-chat-types';

const RELOAD_DEBOUNCE_MS = 300;
const TYPING_TTL_MS = 6_000;
const NEAR_BOTTOM_PX = 80;
const NEAR_TOP_PX = 60;
const NO_PROJECT_REASON = 'Chưa xác định được dự án của công việc này nên chưa đính kèm được tệp.';

/** Tin đang gửi (hiện ngay, mờ) hoặc gửi lỗi (có nút "Gửi lại"). */
interface PendingMessage {
  readonly clientId: string;
  readonly view: ChatMessageView;
  readonly request: ComposerSubmit;
  readonly state: 'sending' | 'failed';
}

function newClientId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

/** Ngữ cảnh cho đầu khung do nơi nhúng tự vẽ (`renderHeader`). */
export interface WorkThreadHeaderContext {
  /** Các nút chuẩn của đầu khung trao đổi: nhắc hẹn, tìm tin (và lối mở công việc khi có `item`). */
  readonly tools: ReactNode;
  /** Tin đã tải, cũ trước mới sau (không gồm tin đang gửi). */
  readonly messages: readonly WorkChatMessage[];
  readonly hasMore: boolean;
  /** Tải thêm tin cũ cho đủ `count` tin rồi trả về tất cả; `show` thì đưa luôn các tin đó lên khung. */
  readonly loadOlderUntil: (count: number, show: boolean) => Promise<readonly WorkChatMessage[]>;
  /** Cuộn tới một tin (tải thêm nếu chưa có); không tới được thì báo ở dòng trạng thái. */
  readonly jumpTo: (messageId: string) => void;
}

export interface WorkThreadPaneProps {
  /** Id công việc; với trao đổi chung của dự án là id dự án. */
  readonly workItemId: string;
  readonly item?: WorkInboxItem;
  /** Loại kênh đã biết (khung trao đổi trong phân hệ Dự án & Công việc); vắng thì theo `item`, hoặc thử công việc rồi tới dự án. */
  readonly entityType?: 'work_item' | 'project';
  /** Dự án chứa kênh khi không có `item`: tệp đính kèm tải lên kho tài liệu của dự án này. */
  readonly projectId?: string;
  readonly me: { readonly userId: string; readonly fullName: string };
  /** Khung đang hiện cho người dùng: ẩn thì có tin mới chỉ ghi nhớ, hiện lại mới tải (tải luồng là đã đọc). */
  readonly open: boolean;
  /** Vừa tải luồng (máy chủ đã ghi mốc đọc): đặt số chưa đọc của kênh về 0. */
  readonly markRead?: (workItemId: string) => void;
  /** Vừa xoá một tin. */
  readonly onRemoved?: () => void;
  /** Luồng vừa đổi: lần tải đầu, có tin mới nhất khác, hoặc mình vừa gửi / sửa / xoá (nơi nhúng tải lại chấm đỏ). */
  readonly onActivity?: () => void;
  readonly openDirect?: (userId: string) => void;
  readonly createTask?: (prompt: string) => void;
  /** Có thì đầu khung có nút quay lại. */
  readonly onBack?: () => void;
  /** Tên kênh (mặc định theo `item`). */
  readonly title?: string;
  readonly subtitle?: string;
  /** Nơi nhúng tự vẽ đầu khung (vẫn dùng các nút chuẩn trong `tools`). */
  readonly renderHeader?: (context: WorkThreadHeaderContext) => ReactNode;
  /** Có thì chỉ xem: không có ô soạn (hiện câu này thay), thanh nút rê chuột chỉ còn "⋯", menu ẩn các mục ghi. */
  readonly readOnlyNote?: string;
  /** Có thì không tải tệp mới lên được (vẫn đính kèm được tài liệu đã có). */
  readonly uploadDisabledReason?: string;
  /** Tin cần xem khi mở (đi từ thông báo nhắc tên): cuộn tới và làm nổi bật; không mở được thì báo ngắn. */
  readonly focusMessageId?: string;
  /** Chỉ nhắc (@) được những người này (thành viên dự án); vắng là mọi người trong danh bạ. */
  readonly mentionUserIds?: readonly string[];
  /** Nút riêng của nơi nhúng trong thanh công cụ ô soạn; `attach` đính kèm một tài liệu đã có vào tin đang soạn. */
  readonly renderComposerTools?: (attach: (document: DraggedDocument) => void) => ReactNode;
  /** Vừa gửi xong một tin có tệp (tệp đã nằm trong kho tài liệu của dự án): nơi nhúng nạp lại danh sách tài liệu. */
  readonly onUploaded?: () => void;
  /** Không nằm trong ChatProvider: hộp chuyển tiếp tự tải danh sách cuộc trò chuyện. */
  readonly standalone?: boolean;
}

const FOCUS_MISSING = 'Không mở được đúng tin được nhắc (tin quá cũ hoặc đã bị xoá), đang hiện các tin mới nhất.';

/**
 * Luồng trao đổi của MỘT công việc trong tab "Công việc" của khung chat. Dùng đúng các thành phần của chat nội bộ (bong bóng,
 * ô soạn, biểu tượng cảm xúc, trả lời, tìm tin, tin ghim, chuyển tiếp...) để hai bên là một thể thống nhất; khác ở chỗ xoá
 * là biến mất luôn (không có dòng "đã thu hồi"), tệp là tài liệu của dự án, và đầu khung ghi đủ dự án, công việc kèm lối vào
 * trang công việc. Mở luồng là đã đọc.
 */
export function WorkThreadView({ workItemId, item, onBack }: { workItemId: string; item: WorkInboxItem | undefined; onBack: () => void }) {
  const { me, work, openDirect, open, createTask } = useChat();
  const openDirectById = useMemo(() => (openDirect ? (userId: string) => void openDirect(userId) : undefined), [openDirect]);
  return (
    <WorkThreadPane
      workItemId={workItemId}
      item={item}
      onBack={onBack}
      me={me}
      open={open}
      markRead={work.markRead}
      onRemoved={work.refresh}
      openDirect={openDirectById}
      createTask={createTask}
    />
  );
}

/**
 * Thân luồng trao đổi công việc / dự án, KHÔNG cần ChatProvider: tab "Công việc" của khung chat và khung trao đổi trong phân hệ
 * Dự án & Công việc (ngăn kéo, tab Trao đổi của chi tiết công việc) cùng dùng, nên menu tin, thanh rê chuột, trạng thái "✓ Đã gửi /
 * Đã xem", ô soạn là một kiểu (chuẩn thao tác chat).
 */
export function WorkThreadPane(props: WorkThreadPaneProps) {
  const { workItemId, item, me, open, onBack, createTask, readOnlyNote, focusMessageId } = props;
  const readOnly = readOnlyNote !== undefined;
  const noopMarkRead = useCallback(() => undefined, []);
  const markRead = props.markRead ?? noopMarkRead;
  const openDirect = props.openDirect;
  /** Bản mới nhất của các hàm báo nơi nhúng (đổi theo mỗi lần vẽ), để các hàm ổn định gọi được mà không đổi tham chiếu. */
  const hooks = useRef({ onActivity: props.onActivity, onRemoved: props.onRemoved, onUploaded: props.onUploaded });
  hooks.current = { onActivity: props.onActivity, onRemoved: props.onRemoved, onUploaded: props.onUploaded };
  /**
   * Khung đang ẩn (cửa sổ chat của trợ lý máy tính chạy nền, hoặc thẻ trình duyệt ở nền): tải luồng là máy chủ ghi "đã đọc", nên có
   * tin mới thì CHỈ ghi nhớ, đợi hiện lại mới tải. Khung nổi trên web luôn bị gỡ khỏi màn hình khi đóng nên không vướng chuyện này.
   */
  const openRef = useRef(open);
  openRef.current = open;
  const staleWhileHidden = useRef(false);
  const showing = () => Boolean(openRef.current) && (typeof document === 'undefined' || document.visibilityState !== 'hidden');
  // Kênh trao đổi chung của dự án dùng cùng khung này (entityType 'project', id là id dự án).
  // Chưa biết loại kênh (mở từ đường dẫn/thông báo chỉ có id, kênh chưa nằm trong hộp thư đã tải) thì thử là công việc trước; máy chủ báo
  // không có công việc đó (404) thì thử lại là dự án, vì id dự án và id công việc không bao giờ trùng nhau.
  const [asProject, setAsProject] = useState(false);
  const hasItem = item !== undefined;
  const knownKind = props.entityType !== undefined || hasItem;
  const entityType = props.entityType ?? (hasItem ? workEntityType(item) : asProject ? 'project' : 'work_item');
  const projectId = item?.projectId ?? props.projectId;
  const { people: everyone, byId } = usePeople();
  const mentionKey = props.mentionUserIds ? props.mentionUserIds.map((id) => id.toLowerCase()).join(',') : null;
  // Chỉ nhắc được thành viên dự án (khi nơi nhúng biết danh sách); máy chủ vẫn kiểm lại và bỏ người lạ.
  const people = useMemo(() => {
    if (mentionKey === null) return everyone;
    const allowed = new Set(mentionKey.split(','));
    return everyone.filter((person) => allowed.has(person.id.toLowerCase()));
  }, [everyone, mentionKey]);
  const myId = me.userId.toLowerCase();
  const [messages, setMessages] = useState<readonly WorkChatMessage[]>([]);
  const [readers, setReaders] = useState<readonly WorkChatReader[]>([]);
  const [pins, setPins] = useState<readonly WorkChatPin[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<readonly PendingMessage[]>([]);
  const [replyTo, setReplyTo] = useState<ChatMessageView | null>(null);
  const [editing, setEditing] = useState<ChatMessageView | null>(null);
  const [typers, setTypers] = useState<ReadonlyMap<string, number>>(new Map());
  const [searching, setSearching] = useState(false);
  const [forwarding, setForwarding] = useState<ChatMessageView | null>(null);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [reminderDraft, setReminderDraft] = useState<ReminderDraft | null>(null);
  const reminderAdapter = useMemo(() => workReminderAdapter(workItemId, entityType), [workItemId, entityType]);
  const [unseenBelow, setUnseenBelow] = useState(false);
  const [tick, setTick] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const threadDrop = useThreadDrop(composer);
  const atBottom = useRef(true);
  /** Tin mới nhất của lần tải trước (báo `onActivity` khi đổi) và tin cần xem đã xử lý (mỗi lần mở chỉ cuộn tới một lần). */
  const newestSeen = useRef<string | null>(null);
  const focusHandled = useRef<string | undefined>(undefined);
  // Đang ở cuối: ảnh tải xong, thanh "Trả lời", ô soạn nhiều dòng, dòng "đang nhập"... đều kéo lại xuống cuối để tin mới nhất không bị khung soạn che.
  const stick = useStickToBottom(scroller, atBottom);
  const prepend = useRef<{ height: number; top: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Bản mới nhất của danh sách tin và cờ còn tin cũ, cho các hàm chạy qua nhiều lần chờ (nhảy tới tin, tải tin cũ). */
  const live = useRef({ messages, hasMore });
  live.current = { messages, hasMore };

  const nameOf = useCallback(
    (userId: string) => (userId.toLowerCase() === myId ? 'Bạn' : (byId.get(userId.toLowerCase())?.fullName ?? 'Người dùng')),
    [byId, myId],
  );
  // Tên thật (kể cả của mình) để tô "@Họ Tên" trong tin: người khác tag mình thì tên mình cũng xanh như tag người khác.
  const mentionNameOf = useCallback(
    (userId: string) =>
      byId.get(userId.toLowerCase())?.fullName ?? (userId.toLowerCase() === myId ? me.fullName : 'Người dùng'),
    [byId, me.fullName, myId],
  );

  /** Lúc bắt đầu lần tải luồng gần nhất (bỏ qua tải lại thừa khi vừa có lại kết nối). */
  const lastLoadAt = useRef(0);

  const loadLatest = useCallback(async () => {
    lastLoadAt.current = Date.now();
    try {
      const thread = await workChatApi.thread(workItemId, null, null, entityType);
      const first = live.current.messages.length === 0;
      const newest = mergeWork([], thread.messages).at(-1)?.id ?? '';
      setMessages((current) => mergeWork(current, thread.messages));
      // Lần tải đầu quyết định còn tin cũ hơn không; các lần làm mới sau chỉ thêm tin mới nên giữ nguyên cờ đó.
      if (first) setHasMore(Boolean(thread.hasMore));
      if (thread.readers) setReaders(thread.readers);
      if (thread.pins) setPins(thread.pins);
      setError(null);
      // Mở luồng là đã đọc: máy chủ đã ghi mốc đọc, đặt số chưa đọc của dòng về 0 ngay.
      markRead(workItemId);
      if (newestSeen.current !== newest) {
        newestSeen.current = newest;
        hooks.current.onActivity?.();
      }
    } catch (cause) {
      if (!knownKind && entityType === 'work_item' && cause instanceof ChatApiError && cause.status === 404) {
        setAsProject(true);
        return;
      }
      setError(cause instanceof ChatApiError ? cause.message : 'Không tải được trao đổi.');
    } finally {
      setLoading(false);
    }
  }, [entityType, knownKind, markRead, workItemId]);

  // Đổi công việc: bắt đầu lại.
  useEffect(() => {
    setLoading(true);
    setMessages([]);
    live.current = { messages: [], hasMore: false };
    setReaders([]);
    setPins([]);
    setPending([]);
    setReplyTo(null);
    setEditing(null);
    setTypers(new Map());
    setSearching(false);
    setForwarding(null);
    setUnseenBelow(false);
    atBottom.current = true;
    newestSeen.current = null;
    focusHandled.current = undefined;
    void loadLatest();
    return () => clearTimeout(timer.current);
  }, [loadLatest]);

  // Tin của luồng này đổi (người khác nhắn, sửa, xoá, thả cảm xúc, ghim): tải lại trang mới nhất (gộp các tín hiệu liền nhau).
  useRealtimeEvent(
    'workspace.chat.changed',
    (event) => {
      const signal = event.data as Partial<WorkChatSignal> | undefined;
      if (!signal || signal.entityType !== entityType || signal.entityId !== workItemId) return;
      if (signal.actorUserId) {
        // Người vừa gửi/sửa tin thì chắc chắn không còn đang gõ nữa.
        const actor = signal.actorUserId.toLowerCase();
        setTypers((current) => {
          if (!current.has(actor)) return current;
          const next = new Map(current);
          next.delete(actor);
          return next;
        });
      }
      if (signal.change === 'read') {
        // Có người vừa đọc tới tin này: cập nhật "Đã xem" tại chỗ, không tải lại cả luồng.
        if (signal.actorUserId && signal.messageId) setReaders((current) => withReader(current, signal.actorUserId as string, signal.messageId as string));
        return;
      }
      // `prefs` (tuỳ chọn riêng của mình đổi ở nơi khác) không đổi nội dung luồng; tải lại luồng còn bị tính là đã đọc.
      if ((signal.change as string | undefined) === 'prefs') return;
      if (signal.change === 'deleted' && signal.messageId) {
        const removed = signal.messageId;
        setMessages((current) => current.filter((message) => message.id !== removed));
      }
      if (!showing()) {
        staleWhileHidden.current = true;
        return;
      }
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void loadLatest(), RELOAD_DEBOUNCE_MS);
    },
    (connected) => {
      if (connected && !showing()) {
        staleWhileHidden.current = true;
        return;
      }
      // Có lại kết nối: bù tín hiệu đã lỡ, rải đều thời điểm để hàng trăm máy không cùng gọi một lúc.
      if (connected && Date.now() - lastLoadAt.current > 5_000) {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => void loadLatest(), reconnectDelay());
      }
    },
  );

  // Hiện lại sau khi ẩn mà trong lúc đó có tin mới: tải bù (lúc này người dùng đang nhìn nên tính là đã đọc là đúng).
  useEffect(() => {
    if (!open || !staleWhileHidden.current) return;
    staleWhileHidden.current = false;
    clearTimeout(timer.current);
    void loadLatest();
  }, [loadLatest, open]);

  // Thẻ trình duyệt hiện lại sau khi ở nền mà trong lúc đó có tin mới: tải bù.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'hidden' || !openRef.current || !staleWhileHidden.current) return;
      staleWhileHidden.current = false;
      clearTimeout(timer.current);
      void loadLatest();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [loadLatest]);

  // Dự phòng khi tín hiệu realtime không tới (chưa nối được / rớt, hoặc rớt âm thầm trong cửa sổ trợ lý nhúng): hỏi lại tin mới của công
  // việc đang mở, nếu không tin mới chỉ hiện sau khi bấm lại. Chưa có kết nối: 5 giây một lần; có kết nối: 20 giây một lần trong
  // trợ lý (trang im lặng), ngoài ra không hỏi.
  const realtimeConnected = useRealtimeStatus();
  useEffect(() => {
    if (!open) return undefined;
    const interval = realtimeConnected ? (isChatHostQuiet() ? 20_000 : 0) : 5_000;
    if (interval === 0) return undefined;
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') void loadLatest();
    }, interval);
    return () => clearInterval(poll);
  }, [open, realtimeConnected, loadLatest]);

  // Người khác đang gõ ở công việc này.
  useRealtimeEvent('workspace.chat.typing', (event) => {
    const typing = event.data as { entityType?: string; entityId?: string; userId?: string; typing?: boolean } | undefined;
    if (!typing || typing.entityType !== entityType || typing.entityId !== workItemId || !typing.userId || typing.userId.toLowerCase() === myId) return;
    const who = typing.userId.toLowerCase();
    setTypers((current) => {
      const next = new Map(current);
      if (typing.typing === true) next.set(who, Date.now() + TYPING_TTL_MS);
      else next.delete(who);
      return next;
    });
  });

  useEffect(() => {
    if (typers.size === 0) return;
    const interval = setInterval(() => {
      setTypers((current) => {
        const now = Date.now();
        const next = new Map([...current].filter(([, until]) => until > now));
        return next.size === current.size ? current : next;
      });
    }, 1_000);
    return () => clearInterval(interval);
  }, [typers.size]);

  // Nút "Sửa" tự ẩn đúng lúc hết cửa sổ 15 phút.
  useEffect(() => {
    const interval = setInterval(() => setTick((value) => value + 1), 30_000);
    return () => clearInterval(interval);
  }, []);

  const views = useMemo(() => messages.map(toThreadMessage), [messages]);
  const allViews = useMemo(() => [...views, ...pending.map((entry) => entry.view)], [views, pending]);
  const items = useMemo(() => threadItems(allViews), [allViews]);
  const lastItemKey = allViews.length > 0 ? (allViews[allViews.length - 1].clientId ?? allViews[allViews.length - 1].id) : '';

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

  /** Tải trang tin cũ hơn; `false` khi lỗi (màn xem ảnh dựa vào đó để không tự thử lại mãi). */
  const loadOlder = useCallback(async (): Promise<boolean> => {
    const first = live.current.messages[0];
    if (loadingOlder || !live.current.hasMore || !first) return true;
    const element = scroller.current;
    setLoadingOlder(true);
    try {
      const thread = await workChatApi.thread(workItemId, first.id, null, entityType);
      if (element) prepend.current = { height: element.scrollHeight, top: element.scrollTop };
      setMessages((current) => mergeWork(current, thread.messages));
      setHasMore(Boolean(thread.hasMore));
      return true;
    } catch (cause) {
      setError(cause instanceof ChatApiError ? cause.message : 'Không tải được tin cũ hơn.');
      return false;
    } finally {
      setLoadingOlder(false);
    }
  }, [entityType, loadingOlder, workItemId]);

  const gallerySource = useMemo<WorkGallerySource>(
    () => ({
      messages: allViews
        .filter((message) => !message.isDeleted && message.attachments.length > 0)
        .map((message) => ({ id: message.id, senderId: message.senderId, createdAt: message.createdAt, documentIds: message.attachments.map((attachment) => attachment.id) })),
      hasOlder: hasMore,
      loadingOlder,
      loadOlder,
      nameOf,
    }),
    [allViews, hasMore, loadingOlder, loadOlder, nameOf],
  );

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
    if (atBottom.current) setUnseenBelow(false);
    if (element.scrollTop < NEAR_TOP_PX) void loadOlder();
  };

  const jumpToBottom = () => {
    const element = scroller.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    atBottom.current = true;
    setUnseenBelow(false);
  };

  /**
   * Cuộn tới một tin và làm nháy nền. Tin chưa được tải thì xin máy chủ luồng "từ tin đó tới mới nhất"; không dùng được
   * (tin đã xoá, trước mốc xoá hội thoại, hoặc quá xa) thì ném lỗi để nơi gọi báo.
   */
  const jumpTo = useCallback(
    async (messageId: string) => {
      // Đang nhảy tới tin cũ: tạm ngừng bám đáy để không bị kéo giật về cuối.
      stick.hold();
      if (flashMessage(scroller.current, messageId)) return;
      const thread = await workChatApi.thread(workItemId, null, messageId, entityType);
      if (!thread.focusFound) throw new Error('Không mở được tin nhắn này (tin đã xoá, quá cũ hoặc trước lúc bạn xoá hội thoại).');
      atBottom.current = false;
      setMessages((current) => mergeWork(current, thread.messages));
      setHasMore(Boolean(thread.hasMore));
      // Chờ React vẽ xong các tin vừa chèn rồi mới cuộn.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (!flashMessage(scroller.current, messageId)) throw new Error('Không mở được tin nhắn này.');
    },
    [entityType, stick, workItemId],
  );

  // Đi từ thông báo nhắc tên: tải xong luồng thì cuộn tới tin cần xem (mỗi tin chỉ một lần); không mở được thì báo và giữ các tin mới nhất.
  useEffect(() => {
    if (loading || !focusMessageId || focusHandled.current === focusMessageId) return;
    focusHandled.current = focusMessageId;
    void jumpTo(focusMessageId).catch(() => setError(FOCUS_MISSING));
  }, [focusMessageId, jumpTo, loading]);

  /** Tải thêm tin cũ cho đủ `count` tin (Trợ lý tóm tắt đọc cả luồng); `show` thì chèn luôn lên đầu khung, giữ nguyên chỗ đang đọc. */
  const loadOlderUntil = useCallback(
    async (count: number, show: boolean): Promise<readonly WorkChatMessage[]> => {
      let all: readonly WorkChatMessage[] = live.current.messages;
      let more = live.current.hasMore;
      while (more && all.length < count && all[0]) {
        const thread = await workChatApi.thread(workItemId, all[0].id, null, entityType);
        all = mergeWork(all, thread.messages);
        more = Boolean(thread.hasMore);
      }
      if (show) {
        const element = scroller.current;
        if (element) prepend.current = { height: element.scrollHeight, top: element.scrollTop };
        setMessages((current) => mergeWork(current, all));
        setHasMore(more);
      }
      return all;
    },
    [entityType, workItemId],
  );

  /** "Xem tin nhắn gốc" từ ảnh/tệp (menu chuột phải / nhấn giữ, màn xem ảnh, khung xem tệp): cuộn tới tin, không tới được thì báo. */
  const showOriginal = useCallback(
    (messageId: string) => void jumpTo(messageId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.')),
    [jumpTo],
  );

  const searchMessages = useCallback(
    async (query: string, before: string | null): Promise<SearchPage> => {
      const page = await workChatApi.search(workItemId, query, before, entityType);
      return {
        hasMore: page.hasMore,
        hits: page.messages.map((message) => ({
          id: message.id,
          senderId: message.createdBy,
          body: message.body,
          createdAt: message.createdAt,
          hasAttachments: attachmentIdsOf(message).length > 0,
        })),
      };
    },
    [entityType, workItemId],
  );

  const send = useCallback(
    async (request: ComposerSubmit, clientId = newClientId()) => {
      const view: ChatMessageView = {
        id: `pending:${clientId}`,
        conversationId: item?.channelId ?? workItemId,
        senderId: me.userId,
        kind: 'text',
        body: request.body,
        mentions: request.mentions,
        replyTo: request.replyTo
          ? { id: request.replyTo.id, senderId: request.replyTo.senderId, excerpt: request.replyTo.body, isDeleted: false, hasAttachments: request.replyTo.attachments.length > 0 }
          : null,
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
      setPending((current) => [...current.filter((entry) => entry.clientId !== clientId), { clientId, view, request, state: 'sending' }]);
      setReplyTo(null);
      try {
        const attachmentIds = request.attachments.map((attachment) => attachment.id);
        const result = await workChatApi.send(workItemId, request.body, request.mentions, attachmentIds.length > 0 ? attachmentIds : undefined, request.replyTo?.id ?? null, entityType);
        setMessages((current) => mergeWork(current, [result.message]));
        setPending((current) => current.filter((entry) => entry.clientId !== clientId));
        if (result.droppedMentions.length > 0) {
          setError('Có người được nhắc không phải thành viên dự án nên sẽ không nhận được thông báo.');
        }
        markRead(workItemId);
        if (attachmentIds.length > 0) hooks.current.onUploaded?.();
        hooks.current.onActivity?.();
      } catch (cause) {
        setPending((current) => current.map((entry) => (entry.clientId === clientId ? { ...entry, state: 'failed' } : entry)));
        setError(cause instanceof ChatApiError ? cause.message : 'Không gửi được tin nhắn.');
      }
    },
    [entityType, item?.channelId, markRead, me.userId, workItemId],
  );

  const saveEdit = async (message: ChatMessageView, body: string, mentions: string[]) => {
    const updated = await workChatApi.edit(message.id, body, mentions);
    setMessages((current) => mergeWork(current, [updated]));
    setEditing(null);
    hooks.current.onActivity?.();
  };

  const remove = async (message: ChatMessageView) => {
    try {
      await workChatApi.remove(message.id);
      // Xoá là xoá luôn: tin biến khỏi khung ngay, không để lại dòng "đã thu hồi".
      setMessages((current) => current.filter((candidate) => candidate.id !== message.id));
      setPins((current) => current.filter((pin) => pin.message.id !== message.id));
      if (editing?.id === message.id) setEditing(null);
      if (replyTo?.id === message.id) setReplyTo(null);
      hooks.current.onRemoved?.();
      hooks.current.onActivity?.();
    } catch (cause) {
      setError(cause instanceof ChatApiError ? cause.message : 'Không xoá được tin nhắn.');
      throw cause;
    }
  };

  const react = async (message: ChatMessageView, reaction: ChatReaction | null) => {
    try {
      const updated = await workChatApi.react(message.id, reaction);
      setMessages((current) => mergeWork(current, [updated]));
    } catch (cause) {
      setError(cause instanceof ChatApiError ? cause.message : 'Không thả được cảm xúc.');
    }
  };

  const pinMessage = async (message: ChatMessageView, pin: boolean) => {
    try {
      const result = await (pin ? workChatApi.pin(message.id) : workChatApi.unpin(message.id));
      setPins(result.pins);
    } catch (cause) {
      setError(cause instanceof ChatApiError ? cause.message : pin ? 'Không ghim được tin nhắn.' : 'Không bỏ ghim được tin nhắn.');
    }
  };

  /** Tệp đính kèm là tài liệu của dự án chứa công việc: chưa biết dự án thì chưa đính kèm được. */
  const uploadFile = useCallback(
    async (file: File): Promise<ChatAttachmentView> => {
      if (!projectId) throw new ChatApiError(NO_PROJECT_REASON, 400);
      const info = await uploadWorkFile({ projectId, ...(entityType === 'work_item' ? { workItemId } : {}) }, file);
      return { id: info.id, fileName: info.fileName, contentType: info.contentType, sizeBytes: info.sizeBytes ?? file.size, isImage: info.isImage };
    },
    [entityType, projectId, workItemId],
  );

  /**
   * Tài liệu kéo từ tab Tài liệu / chi tiết công việc thả vào ô soạn: cùng dự án (hoặc kho dùng chung) thì đính kèm THEO THAM CHIẾU, không
   * tải lại tệp; khác dự án thì `null` để ô soạn tải về rồi gửi như tệp thường. Máy chủ vẫn kiểm lại quyền khi gửi tin.
   */
  const attachDocument = useCallback(
    async (doc: DraggedDocument): Promise<ChatAttachmentView | null> => {
      if (!projectId) return null;
      if (doc.projectId && doc.projectId.toLowerCase() !== projectId.toLowerCase()) return null;
      const info = await workAttachmentInfo(doc.documentId);
      if (info.unavailable) return null;
      return { id: info.id, fileName: info.fileName, contentType: info.contentType, sizeBytes: info.sizeBytes ?? doc.sizeBytes ?? 0, isImage: info.isImage };
    },
    [projectId],
  );
  const attachExisting = useCallback((doc: DraggedDocument) => composer.current?.addDocument(doc), []);

  const onTyping = useCallback(
    (typing: boolean) => {
      sendRealtime('chat.typing', { entityType, entityId: workItemId, typing });
    },
    [entityType, workItemId],
  );

  /**
   * Chuyển tiếp sang chat nội bộ kèm tệp: trình duyệt tải tài liệu của dự án về rồi tải lên chat nội bộ (xem `forwardWorkMessage`).
   * Tệp không chuyển được (quá 200 MB, đã xoá...) thì bỏ qua và báo tên; chữ và các tệp còn lại vẫn được chuyển.
   */
  const forwardToChat = async (message: ChatMessageView, conversationIds: string[]) => {
    const source = item ? workItemQualifiedLabel(item) : props.title ? (props.subtitle ? `${props.title} (${props.subtitle})` : props.title) : 'trao đổi công việc';
    const { skipped } = await forwardWorkMessage({
      body: message.body,
      documentIds: message.attachments.map((attachment) => attachment.id),
      fallbackBody: `(Tin có tệp đính kèm trong ${source})`,
      conversationIds,
    });
    if (skipped.length > 0) toast.warning(`Đã chuyển tiếp, nhưng không chuyển được: ${skipped.join(', ')}.`);
  };

  // Trạng thái chỉ hiện dưới tin cuối cùng của chính mình (như chat nội bộ).
  const lastOwn = [...allViews].reverse().find((message) => message.senderId.toLowerCase() === myId);
  const statusOf = (message: ChatMessageView): DeliveryStatus | undefined => {
    if (message.id.startsWith('pending:')) {
      const entry = pending.find((candidate) => candidate.view.id === message.id);
      return entry ? { kind: entry.state === 'failed' ? 'failed' : 'sending' } : undefined;
    }
    if (message.id !== lastOwn?.id) return undefined;
    return workDeliveryStatus(messages, readers, message.id, myId);
  };

  const typingNames = [...typers.keys()].map(nameOf);
  // Trao đổi công việc không có tên gợi nhớ: luôn hiện tên công việc thật.
  const title = props.title ?? (item ? workItemLabel(item) : 'Trao đổi công việc');
  const subtitle = props.subtitle ?? (item ? `${item.projectCode} · ${item.projectName}` : '');
  // Menu thao tác tin dùng chung (chuột phải, nút "⋯", Shift+F10, nhấn giữ). Xoá tin của trao đổi công việc là xoá với mọi người (mục "Thu hồi").
  const menu = useMessageActionMenu<ChatMessageView>({
    meId: myId,
    readOnly,
    canPost: !readOnly,
    editWindowMinutes: WORK_CHAT_EDIT_WINDOW_MINUTES,
    replyPerAttachment: false,
    isPinned: (target) => pins.some((pin) => pin.message.id === target.id),
    onReact: (target, reaction) => void react(target, reaction),
    onReply: (target) => {
      setEditing(null);
      setReplyTo(target);
    },
    onForward: setForwarding,
    onCopy: (target) => void copyMessageBody(target.body),
    onDownloadAttachment: downloadWorkAttachment,
    onPin: (target, pin) => void pinMessage(target, pin),
    onRemind: (target) => setReminderDraft({ title: reminderTitleFromMessage(target.body || 'Tin nhắn'), messageId: target.id }),
    onEdit: (target) => {
      setReplyTo(null);
      setEditing(target);
    },
    ...(createTask
      ? {
          extraItems: (target: ChatMessageView) =>
            target.kind === 'text' && target.body && !target.sticker
              ? [{ id: 'task', label: 'Tạo việc', icon: <ListTodo />, onSelect: () => createTask(taskPromptFromMessage(target, target.senderId.toLowerCase() === myId ? 'tôi' : nameOf(target.senderId), subtitle)) }]
              : [],
        }
      : {}),
    onRecall: remove,
    onError: (text) => setError(text),
  });
  const openByLongPress = (messageId: string, point: MessageMenuAnchor) => {
    const target = allViews.find((message) => message.id === messageId);
    if (target) menu.open(target, point);
  };
  void tick;

  // Nút chuẩn của đầu khung: nhắc hẹn, tìm tin, lối mở công việc (khi biết kênh nằm ở dự án nào).
  const headerTools = (
    <>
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
        title="Tìm tin nhắn trong cuộc trao đổi"
        onClick={() => setSearching((value) => !value)}
      >
        <Search aria-hidden="true" />
      </button>
      {item ? (
        <a
          className={styles.iconButton}
          href={workItemUrl(item)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={item.kind === 'project' ? 'Mở dự án' : 'Mở công việc trong dự án'}
          title={item.kind === 'project' ? 'Mở dự án (tab mới)' : 'Mở công việc trong dự án (tab mới)'}
        >
          <ExternalLink aria-hidden="true" />
        </a>
      ) : null}
    </>
  );
  const jumpOrReport = (messageId: string) =>
    void jumpTo(messageId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.'));

  return (
    <div className={styles.threadArea}>
      <section className={styles.thread} aria-label={`Trao đổi công việc: ${title}`} {...(readOnly ? {} : threadDrop.handlers)}>
        {threadDrop.over && !readOnly ? <div className={styles.threadDropHint}>Thả để đính kèm vào tin nhắn</div> : null}
        {props.renderHeader ? (
          props.renderHeader({ tools: headerTools, messages, hasMore, loadOlderUntil, jumpTo: jumpOrReport })
        ) : (
          <header className={styles.threadHeader}>
            {onBack ? (
              <button type="button" className={`${styles.iconButton} ${styles.backButton}`} aria-label="Quay lại danh sách" onClick={onBack}>
                <ArrowLeft aria-hidden="true" />
              </button>
            ) : null}
            <div className={styles.threadTitle}>
              <strong title={title}>{title}</strong>
              {subtitle ? <span title={subtitle}>{subtitle}</span> : null}
            </div>
            {headerTools}
          </header>
        )}

        {searching ? <ThreadSearch search={searchMessages} nameOf={nameOf} onJump={jumpTo} onClose={() => setSearching(false)} /> : null}
        <PinnedBar
          pins={pins.map((pin) => ({
            id: pin.message.id,
            senderId: pin.message.createdBy,
            body: pin.message.body,
            hasAttachments: attachmentIdsOf(pin.message).length > 0,
            pinnedBy: pin.pinnedBy,
          }))}
          nameOf={nameOf}
          onJump={jumpOrReport}
          onUnpin={
            readOnly
              ? undefined
              : (messageId) => {
                  const target = pins.find((pin) => pin.message.id === messageId)?.message;
                  if (target) void pinMessage(toThreadMessage(target), false);
                }
          }
        />

        <div className={styles.messages} ref={scroller} onScroll={onScroll} role="log" aria-live="polite" aria-label="Tin nhắn">
          {loadingOlder ? <div className={styles.loadingOlder}>Đang tải tin cũ hơn…</div> : null}
          {loading && messages.length === 0 ? <div className={styles.threadNotice}>Đang tải tin nhắn…</div> : null}
          {!loading && allViews.length === 0 ? (
            <div className={styles.empty}>
              <strong>Chưa có tin nhắn</strong>
              Gửi tin đầu tiên để trao đổi về công việc này.
            </div>
          ) : null}
          <WorkGalleryContext.Provider value={gallerySource}>
            <MessagePressZone onLongPress={openByLongPress}>
            {items.map((entry) => {
              if (entry.kind === 'date') return <div key={entry.key} className={styles.dateDivider}>{entry.label}</div>;
              if (entry.kind === 'system' || entry.kind === 'call') return null;
              const message = entry.message;
              const mine = message.senderId.toLowerCase() === myId;
              const failed = pending.find((candidate) => candidate.view.id === message.id && candidate.state === 'failed');
              return (
                <MessageBubble
                  key={entry.key}
                  message={message}
                  me={me.userId}
                  mine={mine}
                  first={entry.first}
                  last={entry.last}
                  showSender
                  nameOf={nameOf}
                  mentionNameOf={mentionNameOf}
                  status={statusOf(message)}
                  renderAttachments={(target) => (
                    <WorkMessageAttachments
                      documentIds={target.attachments.map((attachment) => attachment.id)}
                      {...(target.id.startsWith('pending:') ? {} : { messageId: target.id })}
                      onShowMessage={showOriginal}
                    />
                  )}
                  readOnly={readOnly}
                  onReply={
                    readOnly
                      ? undefined
                      : (target) => {
                          setEditing(null);
                          setReplyTo(target);
                        }
                  }
                  onReact={(target, reaction) => void react(target, reaction)}
                  onRetry={failed ? () => void send(failed.request, failed.clientId) : undefined}
                  onJump={(messageId) => void jumpTo(messageId).catch(() => undefined)}
                  onOpenDirect={openDirect ? (userId) => void openDirect(userId) : undefined}
                  onForward={setForwarding}
                  onOpenMenu={menu.open}
                  pinned={pins.some((pin) => pin.message.id === message.id)}
                />
              );
            })}
            </MessagePressZone>
          </WorkGalleryContext.Provider>
        </div>

        {unseenBelow ? (
          <button type="button" className={styles.jumpLatest} onClick={jumpToBottom}>
            <ArrowDown aria-hidden="true" /> Tin mới
          </button>
        ) : null}

        <div className={styles.typing} aria-live="polite">
          {typingNames.length > 0 ? (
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

        {readOnly ? (
          <ChatPostLocked>{readOnlyNote}</ChatPostLocked>
        ) : (
        <Composer
          ref={composer}
          conversationId={workItemId}
          me={me.userId}
          people={people}
          nameOf={nameOf}
          // @all nhắc mọi thành viên dự án chứa việc; máy chủ tự tính người nhận và bỏ qua êm nếu không hợp lệ.
          allowMentionAll={people.length >= 2}
          replyTo={replyTo}
          editing={editing}
          onCancelContext={() => {
            setReplyTo(null);
            setEditing(null);
          }}
          onSubmit={(request) => send(request)}
          onSaveEdit={saveEdit}
          onTyping={onTyping}
          uploadFile={uploadFile}
          attachDocument={attachDocument}
          validateFile={problemOfWorkFile}
          maxFiles={WORK_CHAT_MAX_ATTACHMENTS}
          attachDisabledReason={projectId ? null : NO_PROJECT_REASON}
          uploadDisabledReason={props.uploadDisabledReason ?? null}
          extraTools={props.renderComposerTools?.(attachExisting)}
          imageAccept="image/png,image/jpeg,image/webp"
          conversationTitle={title}
          ariaLabel="Nhập tin nhắn trao đổi công việc"
          blockSendOnFileError
          onDiscardUpload={(attachment) => discardWorkUploads([attachment.id])}
          draftKind="work"
          onRestoreContext={(context) => {
            if (context.editing) {
              setReplyTo(null);
              setEditing(context.editing);
            } else setReplyTo(context.replyTo);
          }}
        />
        )}
      </section>

      {menu.element}

      {forwarding && props.standalone ? (
        <StandaloneForwardDialog
          meId={me.userId}
          body={forwarding.body}
          attachmentCount={forwarding.attachments.length}
          attachmentsForwarded
          forward={(conversationIds) => forwardToChat(forwarding, conversationIds)}
          onClose={() => setForwarding(null)}
        />
      ) : forwarding ? (
        <ForwardDialog
          body={forwarding.body}
          attachmentCount={forwarding.attachments.length}
          attachmentsForwarded
          forward={(conversationIds) => forwardToChat(forwarding, conversationIds)}
          onClose={() => setForwarding(null)}
        />
      ) : null}
    </div>
  );
}
