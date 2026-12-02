'use client';

import { toast, useRealtimeEvent } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatApiError } from './chat-api';
import { isLookingAtPage, notifyChat } from './desktop-notify';
import type { NameOf } from './chat-model';
import { workChatApi } from './work-chat-api';
import type { WorkChatSignal, WorkInboxItem, WorkInboxUnread } from './work-chat-types';

const REFRESH_DEBOUNCE_MS = 400;
const FALLBACK_POLL_MS = 45_000;
const NO_UNREAD: WorkInboxUnread = { total: 0, mentions: 0, channels: 0 };

export interface WorkInboxState {
  /** Tenant có phân hệ Workspace và người dùng dùng được hộp thư (không thì tab "Công việc" ẩn). */
  readonly available: boolean;
  readonly loaded: boolean;
  readonly items: readonly WorkInboxItem[];
  readonly unread: WorkInboxUnread;
  readonly hasMore: boolean;
  readonly loadMore: () => Promise<void>;
  readonly refresh: () => Promise<void>;
  /** Đặt số chưa đọc của một kênh về 0 ngay (đã mở đọc), không đợi tải lại. */
  readonly markRead: (workItemId: string) => void;
}

/** Tin của hộp thư dùng để báo: tên người gửi + nội dung rút gọn. */
function noticeBody(item: WorkInboxItem, nameOf: NameOf): string {
  const last = item.lastMessage;
  if (!last) return 'Có tin nhắn mới.';
  const text = last.body.trim() || (last.hasAttachment ? 'Đã gửi tệp đính kèm' : 'Tin nhắn mới');
  return `${nameOf(last.senderId)}: ${text.length > 140 ? `${text.slice(0, 140)}…` : text}`;
}

/**
 * Hộp thư trao đổi công việc của người dùng (các công việc có liên quan tới mình) cho tab "Công việc" của khung chat.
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
}): WorkInboxState {
  const { meId } = options;
  const [available, setAvailable] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [items, setItems] = useState<readonly WorkInboxItem[]>([]);
  const [unread, setUnread] = useState<WorkInboxUnread>(NO_UNREAD);
  const [hasMore, setHasMore] = useState(false);
  const nextBefore = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingNotices = useRef(new Set<string>());
  const latest = useRef(options);
  latest.current = options;
  const availableRef = useRef(true);

  const refresh = useCallback(async () => {
    if (!availableRef.current) return;
    try {
      const [page, counts] = await Promise.all([workChatApi.inbox(), workChatApi.unread()]);
      if (!Array.isArray(page?.items)) throw new Error('Không tải được trao đổi công việc.');
      setItems(page.items);
      setHasMore(page.hasMore);
      nextBefore.current = page.nextBefore;
      setUnread(counts ?? NO_UNREAD);
      setLoaded(true);
      // Báo các tin mới do người khác gửi mà người dùng chưa đang xem.
      for (const messageId of [...pendingNotices.current]) {
        const item = page.items.find((candidate) => candidate.lastMessage?.id === messageId);
        if (!item?.lastMessage) continue;
        pendingNotices.current.delete(messageId);
        if (item.unread === 0 || item.lastMessage.senderId.toLowerCase() === latest.current.meId.toLowerCase()) continue;
        if (latest.current.isWatching(item.workItemId) && isLookingAtPage()) continue;
        const heading = `${item.workItemCode} · ${item.workItemTitle}`;
        const body = noticeBody(item, latest.current.nameOf);
        const open = () => latest.current.onOpenWork(item.workItemId);
        void notifyChat({
          id: `work:${messageId}`,
          title: item.unreadMentions > 0 ? `${heading} (nhắc đến bạn)` : heading,
          body: `${item.projectName} — ${body}`,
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

  const schedule = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void refresh(), REFRESH_DEBOUNCE_MS);
  }, [refresh]);

  useEffect(() => {
    void refresh();
    return () => clearTimeout(timer.current);
  }, [refresh]);

  const connectedRef = useRef(true);
  useRealtimeEvent(
    'workspace.chat.changed',
    (event) => {
      const signal = event.data as Partial<WorkChatSignal> | undefined;
      if (!signal || signal.entityType !== 'work_item') return;
      if (signal.change === 'created' && signal.messageId && signal.actorUserId?.toLowerCase() !== meId.toLowerCase()) {
        pendingNotices.current.add(signal.messageId);
      }
      if (signal.change === 'deleted' && signal.messageId) pendingNotices.current.delete(signal.messageId);
      schedule();
    },
    (connected) => {
      connectedRef.current = connected;
      if (connected) schedule();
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
      if (document.visibilityState === 'visible') schedule();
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
    setItems((current) => current.map((item) => (item.workItemId === workItemId && item.unread > 0 ? { ...item, unread: 0, unreadMentions: 0 } : item)));
    schedule();
  }, [schedule]);

  return { available, loaded, items, unread, hasMore, loadMore, refresh, markRead };
}
