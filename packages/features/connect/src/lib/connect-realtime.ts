'use client';

import { CONNECT_CUSTOMER_SIGNAL_EVENT, CONNECT_STAFF_SIGNAL_EVENT, CONNECT_TYPING_EVENT, type ConnectTypingSignal } from '@enterprise-platform/contracts-connect';
import { sendRealtime, subscribeRealtime } from '@enterprise-platform/shared-ui';
import { currentCustomerApiBridge } from './connect-api';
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
    } else if (currentCustomerApiBridge()) {
      // Phía khách MỞ TRONG ERP (tài khoản ERP là khách của doanh nghiệp khác): socket chung của trang ERP đã vào phòng khách của mình ở đó, không mở socket khách.
      off = subscribeRealtime((event) => {
        if (event.event === CONNECT_CUSTOMER_SIGNAL_EVENT) callback.current();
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
  const bridge = currentCustomerApiBridge();
  if (bridge) {
    // Trong ERP: gửi qua socket chung kèm mã doanh nghiệp; máy chủ chỉ nhận khi socket đã vào phòng khách của mình ở doanh nghiệp đó.
    sendRealtime(CONNECT_TYPING_EVENT, { conversationId, tenantCode: bridge });
    return;
  }
  try {
    if (shared?.socket.connected) shared.socket.emit(CONNECT_TYPING_EVENT, { conversationId });
  } catch {
    /* tín hiệu tạm: bỏ qua */
  }
}

/** Trạng thái "đang nhập" giữ chừng này sau tín hiệu cuối (máy gửi nhắc lại mỗi ~3 giây khi còn gõ). */
export const CUSTOMER_TYPING_TTL_MS = 5_000;

/** Người đang nhập, đọc từ `data` (`ConnectTypingSignal`) của bao thư `connect.typing`. */
export interface TypingActor {
  /** Khoá trong danh sách người đang nhập: `customer:<mã>`, `staff:<mã>`, hoặc `staff:?` khi nhân viên gõ mà khách chưa được biết là ai. */
  readonly key: string;
  readonly actorType: 'customer' | 'staff';
  /** Mã người gõ (cùng không gian với `senderId` của tin, chữ thường); null khi máy chủ không lộ nhân viên này cho khách. */
  readonly actorId: string | null;
  /** Tên máy chủ gửi kèm; rỗng thì nơi hiện tự tra trong `people` (khách gõ) hoặc chỉ hiện "Đang soạn tin…". */
  readonly name: string;
}

/**
 * Đọc bao thư `connect.typing` (`{ data: ConnectTypingSignal }`, cả hai chiều): sai dạng hoặc khác hội thoại thì null. Thiếu `actorType` (máy chủ cũ) là khách gõ,
 * mã lấy ở `customerId`.
 */
export function readTypingSignal(payload: unknown, conversationId: string): TypingActor | null {
  const data = (payload as { data?: { [K in keyof ConnectTypingSignal]?: unknown } } | null)?.data;
  if (!data || typeof data.conversationId !== 'string' || data.conversationId.toLowerCase() !== conversationId.toLowerCase()) return null;
  const actorType: TypingActor['actorType'] = data.actorType === 'staff' ? 'staff' : 'customer';
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const rawId = text(data.actorId) || (actorType === 'customer' ? text(data.customerId) : '');
  // Khách gõ luôn có mã; chỉ nhân viên mới có thể ẩn danh (khách chưa được biết nhân viên đó).
  if (!rawId && actorType === 'customer') return null;
  const actorId = rawId ? rawId.toLowerCase() : null;
  return { key: `${actorType}:${actorId ?? '?'}`, actorType, actorId, name: text(data.name) };
}

/** Nghe "đang nhập" của người khác trong hội thoại đang mở (chỉ phía khách: socket chung của khách): khách khác trong nhóm và nhân viên. */
export function useCustomerTyping(kind: 'customer' | 'staff', conversationId: string, onTyping: (actor: TypingActor) => void): void {
  const callback = useRef(onTyping);
  callback.current = onTyping;
  useEffect(() => {
    if (kind !== 'customer') return undefined;
    const handler = (payload: unknown) => {
      const actor = readTypingSignal(payload, conversationId);
      if (actor) callback.current(actor);
    };
    if (currentCustomerApiBridge()) {
      return subscribeRealtime((event) => {
        if (event.event === CONNECT_TYPING_EVENT) handler(event);
      });
    }
    const socket = acquireCustomerSocket();
    socket?.on(CONNECT_TYPING_EVENT, handler);
    return () => {
      socket?.off(CONNECT_TYPING_EVENT, handler);
      releaseCustomerSocket(socket);
    };
  }, [kind, conversationId]);
}
