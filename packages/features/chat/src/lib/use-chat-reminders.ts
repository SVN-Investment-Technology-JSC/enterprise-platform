'use client';

import type { ChatReminder, CreateChatReminderRequest, UpdateChatReminderRequest } from '@enterprise-platform/contracts-chat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReminderAdapter } from './chat-reminders-api';
import { dueReminderCount, sortReminders } from './reminder-format';

export interface ChatRemindersState {
  readonly reminders: readonly ChatReminder[];
  readonly loading: boolean;
  /** Số nhắc đã đến giờ mà chưa hoàn thành (huy hiệu trên nút ở header). */
  readonly dueCount: number;
  readonly now: Date;
  readonly reload: () => Promise<void>;
  readonly create: (input: CreateChatReminderRequest) => Promise<ChatReminder>;
  readonly update: (id: string, patch: UpdateChatReminderRequest) => Promise<ChatReminder>;
  readonly remove: (id: string) => Promise<void>;
  readonly allowAll: boolean;
  readonly allLabel: string;
}

/**
 * Nhắc hẹn của một khung chat: tải một lần khi mở, cập nhật tại chỗ sau mỗi thao tác, và "đồng hồ" 30 giây để trạng thái
 * "đã đến giờ" tự đổi mà không cần tải lại. Lỗi tải không làm hỏng khung chat (danh sách rỗng); lỗi thao tác được ném cho
 * hộp thoại hiện ngay trong hộp.
 */
export function useChatReminders(adapter: ReminderAdapter): ChatRemindersState {
  const [reminders, setReminders] = useState<readonly ChatReminder[]>([]);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => new Date());
  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;

  const reload = useCallback(async () => {
    try {
      setReminders(sortReminders(await adapterRef.current.list()));
    } catch {
      /* khung chat vẫn dùng được khi không tải được nhắc hẹn */
    } finally {
      setLoading(false);
    }
  }, []);

  // `adapter` đổi (sang hội thoại khác) thì tải lại; adapter được tạo mới mỗi lần render nên so theo `key` do bên gọi giữ ổn định.
  const key = adapter.allLabel + String(adapter.allowAll);
  useEffect(() => {
    setLoading(true);
    void reload();
  }, [reload, key]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const replace = useCallback((next: ChatReminder) => {
    setReminders((current) => sortReminders([...current.filter((item) => item.id !== next.id), next]));
    return next;
  }, []);

  return useMemo(
    () => ({
      reminders,
      loading,
      dueCount: dueReminderCount(reminders, now),
      now,
      reload,
      create: async (input) => replace(await adapterRef.current.create(input)),
      update: async (id, patch) => replace(await adapterRef.current.update(id, patch)),
      remove: async (id) => {
        await adapterRef.current.remove(id);
        setReminders((current) => current.filter((item) => item.id !== id));
      },
      allowAll: adapter.allowAll,
      allLabel: adapter.allLabel,
    }),
    [reminders, loading, now, reload, replace, adapter.allowAll, adapter.allLabel],
  );
}
