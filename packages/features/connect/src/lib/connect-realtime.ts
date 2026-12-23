'use client';

import { CONNECT_CUSTOMER_SIGNAL_EVENT, CONNECT_STAFF_SIGNAL_EVENT, CONNECT_TYPING_EVENT } from '@enterprise-platform/contracts-connect';
import { subscribeRealtime } from '@enterprise-platform/shared-ui';
import { useEffect, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';

/**
 * Socket của KHÁCH dùng chung cho cả trang (danh sách, khung chat, "đang nhập"): mở khi có nơi đầu tiên cần, đóng khi nơi cuối cùng thôi dùng.
 * Trước đây mỗi khung/danh sách tự mở một socket riêng.
 */
let shared: { socket: Socket; users: number } | undefined;

function acquireCustomerSocket(): Socket | undefined {
  if (shared) {
    shared.users += 1;
    return shared.socket;
  }
  try {
    const socket = io('/', { path: '/realtime/socket.io', transports: ['websocket'], withCredentials: true });
    shared = { socket, users: 1 };
    return socket;
  } catch {
    return undefined;
  }
}

function releaseCustomerSocket(socket: Socket | undefined): void {
  if (!socket || !shared || shared.socket !== socket) return;
  shared.users -= 1;
  if (shared.users > 0) return;
  shared = undefined;
  socket.disconnect();
}

/**
 * Nghe tín hiệu `connect.*` và gọi `onSignal` để làm mới. Luôn có làm mới dự phòng theo chu kỳ (`fallbackMs`, chỉ khi tab đang hiện) phòng khi socket không nối được.
 *  - Khách: socket chung tới phòng của khách (tự gửi cookie phiên `ep_connect` của host cổng khách).
 *  - Nhân viên: dùng SOCKET CHUNG của trang (NotificationProvider của khung ERP / trang chat riêng phát lại `connect.staff.changed` qua `subscribeRealtime`), không mở
 *    thêm kết nối cho mỗi khung chat/danh sách khách như trước (mỗi trang từng giữ 2-3 socket trùng nhau, cùng nhận mọi tín hiệu của công ty).
 */
export function useConnectRealtime(kind: 'customer' | 'staff', onSignal: () => void, fallbackMs: number): void {
  const callback = useRef(onSignal);
  callback.current = onSignal;
  useEffect(() => {
    let socket: Socket | undefined;
    let off: (() => void) | undefined;
    const handler = () => callback.current();
    if (kind === 'staff') {
      off = subscribeRealtime((event) => {
        if (event.event === CONNECT_STAFF_SIGNAL_EVENT) callback.current();
      });
    } else {
      socket = acquireCustomerSocket();
      socket?.on(CONNECT_CUSTOMER_SIGNAL_EVENT, handler);
    }
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') callback.current();
    }, fallbackMs);
    return () => {
      clearInterval(timer);
      off?.();
      socket?.off(CONNECT_CUSTOMER_SIGNAL_EVENT, handler);
      releaseCustomerSocket(socket);
    };
  }, [kind, fallbackMs]);
}

/** Khách báo "đang nhập" trong một hội thoại (máy chủ chỉ chuyển tới thành viên của chính hội thoại; tín hiệu tạm, mất cũng không sao). */
export function sendCustomerTyping(conversationId: string): void {
  try {
    if (shared?.socket.connected) shared.socket.emit(CONNECT_TYPING_EVENT, { conversationId });
  } catch {
    /* tín hiệu tạm: bỏ qua */
  }
}

/** Trạng thái "đang nhập" giữ chừng này sau tín hiệu cuối (máy gửi nhắc lại mỗi ~3 giây khi còn gõ). */
export const CUSTOMER_TYPING_TTL_MS = 5_000;

/** Lấy mã người đang nhập từ bao thư `connect.typing` (`{ data: { conversationId, customerId } }`); sai dạng hoặc khác hội thoại thì null. */
export function typingSender(payload: unknown, conversationId: string): string | null {
  const data = (payload as { data?: { conversationId?: unknown; customerId?: unknown } } | null)?.data;
  if (!data || data.conversationId !== conversationId || typeof data.customerId !== 'string' || !data.customerId) return null;
  return data.customerId;
}

/** Nghe "đang nhập" của người khác trong hội thoại đang mở (chỉ phía khách: socket chung của khách). */
export function useCustomerTyping(kind: 'customer' | 'staff', conversationId: string, onTyping: (senderId: string) => void): void {
  const callback = useRef(onTyping);
  callback.current = onTyping;
  useEffect(() => {
    if (kind !== 'customer') return undefined;
    const socket = acquireCustomerSocket();
    const handler = (payload: unknown) => {
      const sender = typingSender(payload, conversationId);
      if (sender) callback.current(sender);
    };
    socket?.on(CONNECT_TYPING_EVENT, handler);
    return () => {
      socket?.off(CONNECT_TYPING_EVENT, handler);
      releaseCustomerSocket(socket);
    };
  }, [kind, conversationId]);
}
