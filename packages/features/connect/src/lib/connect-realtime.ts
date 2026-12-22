'use client';

import { CONNECT_CUSTOMER_SIGNAL_EVENT, CONNECT_STAFF_SIGNAL_EVENT } from '@enterprise-platform/contracts-connect';
import { subscribeRealtime } from '@enterprise-platform/shared-ui';
import { useEffect, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';

/**
 * Nghe tín hiệu `connect.*` và gọi `onSignal` để làm mới. Luôn có làm mới dự phòng theo chu kỳ (`fallbackMs`, chỉ khi tab đang hiện) phòng khi socket không nối được.
 *  - Khách: socket riêng tới phòng của khách (tự gửi cookie phiên `ep_connect` của host cổng khách).
 *  - Nhân viên: dùng SOCKET CHUNG của trang (NotificationProvider của khung ERP / trang chat riêng phát lại `connect.staff.changed` qua `subscribeRealtime`), không mở
 *    thêm kết nối cho mỗi khung chat/danh sách khách như trước (mỗi trang từng giữ 2-3 socket trùng nhau, cùng nhận mọi tín hiệu của công ty).
 */
export function useConnectRealtime(kind: 'customer' | 'staff', onSignal: () => void, fallbackMs: number): void {
  const callback = useRef(onSignal);
  callback.current = onSignal;
  useEffect(() => {
    let socket: Socket | undefined;
    let off: (() => void) | undefined;
    if (kind === 'staff') {
      off = subscribeRealtime((event) => {
        if (event.event === CONNECT_STAFF_SIGNAL_EVENT) callback.current();
      });
    } else {
      try {
        socket = io('/', { path: '/realtime/socket.io', transports: ['websocket'], withCredentials: true });
        socket.on(CONNECT_CUSTOMER_SIGNAL_EVENT, () => callback.current());
      } catch {
        socket = undefined;
      }
    }
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') callback.current();
    }, fallbackMs);
    return () => {
      clearInterval(timer);
      off?.();
      socket?.disconnect();
    };
  }, [kind, fallbackMs]);
}
