'use client';

import type { ChatMessage } from '@enterprise-platform/contracts-workspace';
import { useEffect, useState } from 'react';
import { chatEditDeadline, chatEditWindowOpen } from './chat-message-rules';

/** setTimeout không nhận quá chừng này (ms); xa hơn thì hẹn lại từng đoạn. */
const MAX_TIMEOUT_MS = 2_000_000_000;

/**
 * Cửa sổ sửa của một tin còn mở không, tự chuyển sang "hết" đúng lúc hết hạn (nút "Sửa" biến mất mà không cần vẽ lại cả danh
 * sách mỗi phút). Chỉ hẹn giờ khi `active` (tin của chính mình, chưa xoá); tin người khác không tốn bộ hẹn giờ nào.
 */
export function useChatEditWindow(message: Pick<ChatMessage, 'createdAt'>, active: boolean): boolean {
  const [open, setOpen] = useState(() => active && chatEditWindowOpen(message));
  useEffect(() => {
    if (!active) {
      setOpen(false);
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const remaining = chatEditDeadline(message) - Date.now();
      if (remaining < 0) {
        setOpen(false);
        return;
      }
      setOpen(true);
      timer = setTimeout(arm, Math.min(remaining + 1, MAX_TIMEOUT_MS));
    };
    arm();
    return () => clearTimeout(timer);
  }, [active, message.createdAt]);
  return open;
}
