'use client';

import { toast, useRealtimeEvent } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatApiError } from './chat-api';
import { isLookingAtPage, notifyChat, retractChatNotice } from './desktop-notify';
import { reconnectDelay, shouldRefreshOnVisible } from './chat-refresh-plan';
import type { NameOf } from './chat-model';
import { applyPrefs, isMutedNow, type PrefsPatch } from './conversation-prefs';
import { workChatApi } from './work-chat-api';
import { workChatPrefsApi } from './work-chat-prefs-api';
import { workItemLabel, type WorkChatSignal, type WorkInboxItem, type WorkInboxUnread } from './work-chat-types';

const REFRESH_DEBOUNCE_MS = 400;
const FALLBACK_POLL_MS = 45_000;
/** Lúc thiết bị này vừa tự đổi tuỳ chọn: tín hiệu `prefs` dội lại ngay sau đó không cần tải lại. */
const SELF_PREFS_ECHO_MS = 3_000;
const NO_UNREAD: WorkInboxUnread = { total: 0, mentions: 0, channels: 0 };

export interface WorkInboxState {
  /** Tenant có phân hệ Workspace và người dùng dùng được hộp thư (không thì tab "Công việc" ẩn). */
  readonly available: boolean;
  readonly loaded: boolean;
  readonly items: readonly WorkInboxItem[];
  /**
   * Tra một kênh theo id, KỂ CẢ kênh không nằm trong trang đầu của hộp thư (danh sách bên trái phân trang và lọc riêng nên có thể đang
   * hiện kênh mà `items` chưa có). Khung chat cần loại kênh (`project` hay `work_item`) để gọi đúng đường dẫn: tra hụt là coi kênh
   * chung của dự án như công việc và máy chủ báo "Công việc … không tồn tại".
   */
  readonly find: (workItemId: string) => WorkInboxItem | undefined;
  /** Ghi nhớ các kênh đang hiện trong danh sách (đã phân trang/lọc) để `find` tra được. */
  readonly remember: (items: readonly WorkInboxItem[]) => void;
  /** Tăng mỗi lần hộp thư tải lại xong (tín hiệu realtime, đổi tuỳ chọn...): danh sách phân trang nghe để tải lại đúng trang đang xem. */
  readonly refreshTick: number;
  readonly unread: WorkInboxUnread;
  readonly hasMore: boolean;
  readonly loadMore: () => Promise<void>;
  readonly refresh: () => Promise<void>;
  /** Đặt số chưa đọc của một kênh về 0 ngay (đã mở đọc), không đợi tải lại. */
  readonly markRead: (workItemId: string) => void;
  /** Ghim, tắt thông báo, đánh dấu chưa đọc hoặc ẩn một kênh (cập nhật ngay, lỗi thì tải lại và báo). */
  readonly setPrefs: (workItemId: string, patch: PrefsPatch & { readonly hidden?: boolean }) => Promise<void>;
  /** Đặt (hoặc xoá khi null) tên gợi nhớ riêng của cuộc trao đổi; lỗi thì ném ra để hộp thoại hiện. */
  /** "Đánh dấu đã đọc" từ menu: đặt về 0 ngay và ghi mốc đọc phía máy chủ. */
  readonly markAsRead: (workItemId: string) => Promise<void>;
  /** "Đánh dấu đã đọc tất cả" mọi kênh trong hộp thư (không phụ thuộc trang/bộ lọc đang xem): đặt về 0 ngay; trả số kênh máy chủ vừa đánh dấu. */
  readonly markAllAsRead: () => Promise<number>;
  /** Xoá hội thoại phía mình (ẩn kênh và xoá lịch sử của riêng mình); lỗi thì ném ra để hộp xác nhận hiện. */
  readonly deleteConversation: (workItemId: string) => Promise<void>;
}

/** Tin của hộp thư dùng để báo: tên người gửi + nội dung rút gọn. */
function noticeBody(item: WorkInboxItem, nameOf: NameOf): string {
  const last = item.lastMessage;
  if (!last) return 'Có tin nhắn mới.';
  const text = last.body.trim() || (last.hasAttachment ? 'Đã gửi tệp đính kèm' : 'Tin nhắn mới');
  return `${nameOf(last.senderId)}: ${text.length > 140 ? `${text.slice(0, 140)}…` : text}`;
}

/**
 * Hộp thư trao đổi công việc của người dùng (chat của MỌI công việc trong các dự án mình tham gia) cho tab "Công việc" của khung chat.
 * Nghe tín hiệu `workspace.chat.changed` để làm mới (gộp tín hiệu liền nhau) và báo tin mới bằng thông báo Windows khi
 * người dùng không đang xem đúng luồng đó. Mất kết nối realtime thì hỏi lại định kỳ. Tenant không có Workspace (403/404)
 * thì tắt hẳn, không gọi lại.
 */
export function useWorkInbox(options: {
  readonly meId: string;
  readonly nameOf: NameOf;
  /** Người dùng đang xem đúng luồng công việc này trong khung chat (khung mở, tab Công việc, cửa sổ đang chọn). */
  readonly isWatching: (workItemId: string) => boolean;
  readonly onOpenWork: (workItemId: string) => void;
  /** Kênh đang mở bị ẩn hoặc xoá: đóng luồng đang xem. */
  readonly onRemoved?: (workItemId: string) => void;
}): WorkInboxState {
  const { meId } = options;
  const [available, setAvailable] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [items, setItems] = useState<readonly WorkInboxItem[]>([]);
  const known = useRef(new Map<string, WorkInboxItem>());
  const remember = useCallback((list: readonly WorkInboxItem[]) => {
    for (const item of list) known.current.set(item.workItemId, item);
  }, []);
  const [unread, setUnread] = useState<WorkInboxUnread>(NO_UNREAD);
  const [hasMore, setHasMore] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const nextBefore = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingNotices = useRef(new Set<string>());
  const latest = useRef(options);
  latest.current = options;
  const availableRef = useRef(true);
  const lastSelfPrefsAt = useRef(0);
  /** Lúc bắt đầu lần tải hộp thư gần nhất (để bỏ qua tải lại thừa khi có lại kết nối hoặc tab hiện lại). */
  const lastRefreshAt = useRef(0);

  const refresh = useCallback(async () => {
    if (!availableRef.current) return;
    lastRefreshAt.current = Date.now();
    try {
      const [page, counts] = await Promise.all([workChatApi.inbox(), workChatApi.unread()]);
      if (!Array.isArray(page?.items)) throw new Error('Không tải được trao đổi công việc.');
      setItems(page.items);
      remember(page.items);
      setHasMore(page.hasMore);
      nextBefore.current = page.nextBefore;
      setUnread(counts ?? NO_UNREAD);
      setLoaded(true);
      setRefreshTick((tick) => tick + 1);
      // Báo các tin mới do người khác gửi mà người dùng chưa đang xem.
      for (const messageId of [...pendingNotices.current]) {
        const item = page.items.find((candidate) => candidate.lastMessage?.id === messageId);
        if (!item?.lastMessage) continue;
        pendingNotices.current.delete(messageId);
        // Kênh đang tắt thông báo chỉ báo khi tin mới nhắc đích danh người dùng (`@tên`, `@all` vượt qua việc tắt).
        if (item.unread === 0 || (isMutedNow(item) && !item.lastMessage.mentionsMe) || item.lastMessage.senderId.toLowerCase() === latest.current.meId.toLowerCase()) continue;
        if (latest.current.isWatching(item.workItemId) && isLookingAtPage()) continue;
        const heading = workItemLabel(item);
        const body = noticeBody(item, latest.current.nameOf);
        const open = () => latest.current.onOpenWork(item.workItemId);
        void notifyChat({
          id: `work:${messageId}`,
          title: item.unreadMentions > 0 ? `${heading} (nhắc đến bạn)` : heading,
          body: `${item.projectName} — ${body}`,
          userId: latest.current.meId,
          onClick: open,
          inApp: () =>
            toast(
              { title: heading, description: `${item.projectName} — ${body}` },
              { id: `ep-work-chat:${item.workItemId}`, duration: 6_000, action: { label: 'Xem', onClick: open } },
            ),
        });
      }
      if (pendingNotices.current.size > 20) pendingNotices.current.clear();
    } catch (cause) {
      // Tenant không có phân hệ Workspace, hoặc người dùng không có quyền: ẩn tab, không gọi lại.
      if (cause instanceof ChatApiError && (cause.status === 403 || cause.status === 404)) {
        availableRef.current = false;
        setAvailable(false);
      }
      setLoaded(true);
    }
  }, []);

  const schedule = useCallback(
    (delayMs: number = REFRESH_DEBOUNCE_MS) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void refresh(), delayMs);
    },
    [refresh],
  );

  useEffect(() => {
    void refresh();
    return () => clearTimeout(timer.current);
  }, [refresh]);

  const connectedRef = useRef(true);
  useRealtimeEvent(
    'workspace.chat.changed',
    (event) => {
      const signal = event.data as Partial<WorkChatSignal> | undefined;
      // Cả kênh công việc lẫn kênh trao đổi chung của dự án (cùng nằm trong hộp thư).
      if (!signal || (signal.entityType !== 'work_item' && signal.entityType !== 'project')) return;
      // Tuỳ chọn riêng đổi từ tab/thiết bị khác của chính mình: tải lại hộp thư (bỏ qua tiếng vọng của thao tác vừa làm ở đây).
      if (signal.change === 'prefs') {
        if (Date.now() - lastSelfPrefsAt.current >= SELF_PREFS_ECHO_MS) schedule();
        return;
      }
      if (signal.change === 'created' && signal.messageId && signal.actorUserId?.toLowerCase() !== meId.toLowerCase()) {
        pendingNotices.current.add(signal.messageId);
      }
      if (signal.change === 'deleted' && signal.messageId) {
        // Tin bị xoá: bỏ khỏi hàng chờ báo, đóng thông báo Windows và toast của tin đó (xoá là xoá luôn).
        pendingNotices.current.delete(signal.messageId);
        retractChatNotice(`work:${signal.messageId}`);
        if (signal.entityId) toast.dismiss(`ep-work-chat:${signal.entityId}`);
      }
      // Người khác đọc tới tin nào không làm đổi dòng nào trong hộp thư của mình (số chưa đọc của mình do chính mình đọc mới đổi).
      if (signal.change === 'read') return;
      schedule();
    },
    (connected) => {
      connectedRef.current = connected;
      // Có lại kết nối: bù tín hiệu đã lỡ, rải đều thời điểm (hàng trăm máy không cùng gọi một lúc); bỏ qua nếu vừa mới tải.
      if (connected && Date.now() - lastRefreshAt.current > 5_000) schedule(REFRESH_DEBOUNCE_MS + reconnectDelay());
    },
  );

  // Không có kết nối realtime: hỏi lại định kỳ để số tin chưa đọc vẫn đúng.
  useEffect(() => {
    const poll = setInterval(() => {
      if (!connectedRef.current) void refresh();
    }, FALLBACK_POLL_MS);
    return () => clearInterval(poll);
  }, [refresh]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && shouldRefreshOnVisible(lastRefreshAt.current, Date.now())) schedule();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [schedule]);

  const loadMore = useCallback(async () => {
    if (!nextBefore.current) return;
    const page = await workChatApi.inbox(nextBefore.current);
    setItems((current) => {
      const known = new Set(current.map((item) => item.channelId));
      return [...current, ...page.items.filter((item) => !known.has(item.channelId))];
    });
    setHasMore(page.hasMore);
    nextBefore.current = page.nextBefore;
  }, []);

  const markRead = useCallback((workItemId: string) => {
    setItems((current) =>
      current.map((item) =>
        item.workItemId === workItemId && (item.unread > 0 || item.markedUnread) ? { ...item, unread: 0, unreadMentions: 0, markedUnread: false } : item,
      ),
    );
    schedule();
  }, [schedule]);

  const fail = useCallback(
    (cause: unknown, fallback: string) => {
      toast.error(cause instanceof Error ? cause.message : fallback);
      void refresh();
    },
    [refresh],
  );

  const removeLocal = useCallback((workItemId: string) => {
    setItems((current) => current.filter((item) => item.workItemId !== workItemId));
    latest.current.onRemoved?.(workItemId);
  }, []);

  const setPrefs = useCallback(
    async (workItemId: string, patch: PrefsPatch & { readonly hidden?: boolean }) => {
      if (patch.hidden) removeLocal(workItemId);
      else setItems((current) => current.map((item) => (item.workItemId === workItemId ? applyPrefs(item, patch) : item)));
      lastSelfPrefsAt.current = Date.now();
      try {
        await workChatPrefsApi.update(workItemId, patch);
        lastSelfPrefsAt.current = Date.now();
        schedule();
      } catch (cause) {
        fail(cause, 'Không cập nhật được tuỳ chọn cuộc trò chuyện.');
      }
    },
    [fail, removeLocal, schedule],
  );

  const markAsRead = useCallback(
    async (workItemId: string) => {
      const before = items.find((item) => item.workItemId === workItemId);
      markRead(workItemId);
      if (!before) return;
      lastSelfPrefsAt.current = Date.now();
      try {
        await workChatPrefsApi.markRead(workItemId);
        lastSelfPrefsAt.current = Date.now();
      } catch (cause) {
        fail(cause, 'Không đánh dấu đã đọc được.');
      }
    },
    [fail, items, markRead],
  );

  const markAllAsRead = useCallback(async (): Promise<number> => {
    setItems((current) =>
      current.map((item) => (item.unread > 0 || item.markedUnread ? { ...item, unread: 0, unreadMentions: 0, markedUnread: false } : item)),
    );
    setUnread(NO_UNREAD);
    lastSelfPrefsAt.current = Date.now();
    try {
      const result = await workChatPrefsApi.readAll();
      lastSelfPrefsAt.current = Date.now();
      // Tải lại một lần để danh sách phân trang (cột trái) và tổng chưa đọc khớp với máy chủ.
      schedule();
      return result?.count ?? 0;
    } catch (cause) {
      fail(cause, 'Không đánh dấu đã đọc tất cả được.');
      return 0;
    }
  }, [fail, schedule]);

  const deleteConversation = useCallback(
    async (workItemId: string) => {
      await workChatPrefsApi.deleteConversation(workItemId);
      lastSelfPrefsAt.current = Date.now();
      removeLocal(workItemId);
      schedule();
    },
    [removeLocal, schedule],
  );

  const find = useCallback((workItemId: string) => items.find((item) => item.workItemId === workItemId) ?? known.current.get(workItemId), [items]);

  return { available, loaded, items, find, remember, refreshTick, unread, hasMore, loadMore, refresh, markRead, setPrefs, markAsRead, markAllAsRead, deleteConversation };
}
