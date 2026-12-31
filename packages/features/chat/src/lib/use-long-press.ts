'use client';

import { useCallback, useEffect, useRef, type TouchEvent } from 'react';

/** Nhấn giữ chừng này (ms) trên màn cảm ứng thì mở menu (tin nhắn, dòng hội thoại), như chuột phải. */
export const LONG_PRESS_MS = 450;
/** Ngón tay xê dịch quá chừng này (px) là đang cuộn: huỷ nhấn giữ. */
export const LONG_PRESS_SLOP_PX = 10;

/** Chỗ ngón tay khi nhấn giữ (toạ độ màn hình); `attachmentId`: ảnh/tệp đang nằm dưới ngón tay (ô mang `data-attachment-id`). */
export interface LongPressPoint {
  readonly x: number;
  readonly y: number;
  readonly attachmentId?: string;
}

/**
 * Nhấn giữ trên màn cảm ứng: giữ yên {@link LONG_PRESS_MS} thì gọi `onHold(target, point)`; vuốt (lệch quá {@link LONG_PRESS_SLOP_PX}) hoặc nhấc tay sớm thì
 * huỷ. `pick` chọn phần tử đích từ chỗ chạm (vắng: phần tử gắn các hàm này); trả `null` là không nhấn giữ ở đó. Nhấc tay sau khi đã mở menu không bị tính là
 * một cú bấm (ảnh, liên kết, dòng hội thoại bên dưới không mở).
 */
export function useTouchHold<T>(onHold: (target: T, point: LongPressPoint) => void, pick: (event: TouchEvent<HTMLElement>) => T | null) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const callback = useRef(onHold);
  callback.current = onHold;
  const picker = useRef(pick);
  picker.current = pick;
  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = undefined;
    start.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);
  return {
    /** Vừa mở menu bằng nhấn giữ (nơi dùng bỏ cú "bấm" sinh ra khi nhấc tay). Đọc xong thì tự xoá. */
    consumeFired: () => {
      const value = fired.current;
      fired.current = false;
      return value;
    },
    handlers: {
      onTouchStart: (event: TouchEvent<HTMLElement>) => {
        fired.current = false;
        if (event.touches.length !== 1) {
          cancel();
          return;
        }
        const target = picker.current(event);
        if (target === null) return;
        const touch = event.touches[0];
        start.current = { x: touch.clientX, y: touch.clientY };
        const attachmentId = (event.target as Element | null)?.closest?.('[data-attachment-id]')?.getAttribute('data-attachment-id') ?? undefined;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          const point = start.current;
          cancel();
          if (!point) return;
          fired.current = true;
          try {
            navigator.vibrate?.(12);
          } catch {
            /* máy không rung được */
          }
          callback.current(target, { x: point.x, y: point.y, ...(attachmentId ? { attachmentId } : {}) });
        }, LONG_PRESS_MS);
      },
      onTouchMove: (event: TouchEvent<HTMLElement>) => {
        const point = start.current;
        const touch = event.touches[0];
        if (point && touch && Math.hypot(touch.clientX - point.x, touch.clientY - point.y) > LONG_PRESS_SLOP_PX) cancel();
      },
      onTouchEnd: (event: TouchEvent<HTMLElement>) => {
        cancel();
        // Đã mở menu bằng nhấn giữ: chặn sự kiện chuột giả lập sau khi nhấc tay (nếu không, cú bấm đó mở ảnh/liên kết hoặc đóng ngay menu).
        if (fired.current && event.cancelable) event.preventDefault();
      },
      onTouchCancel: cancel,
    },
  };
}

/**
 * Nhấn giữ một tin (điện thoại không có chuột phải): giữ yên ~0,45 giây trên một bong bóng (`[data-message-id]`) thì gọi `onLongPress` với mã tin và chỗ ngón
 * tay. Gắn các hàm trả về vào vùng bao dải tin (mọi khung chat: chat nội bộ, chat khách hai phía, trao đổi công việc).
 */
export function useLongPress(onLongPress: (messageId: string, point: LongPressPoint) => void) {
  const hold = useTouchHold<string>(onLongPress, (event) => (event.target as Element | null)?.closest?.('[data-message-id]')?.getAttribute('data-message-id') ?? null);
  return hold.handlers;
}
