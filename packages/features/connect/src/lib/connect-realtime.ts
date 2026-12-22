'use client';

import { CONNECT_CUSTOMER_SIGNAL_EVENT, CONNECT_STAFF_SIGNAL_EVENT } from '@enterprise-platform/contracts-connect';
import { useEffect, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';

/**
 * Nghe tín hiệu `connect.*` qua socket (khách: phòng riêng của khách; nhân viên: phòng tenant) và gọi `onSignal` để làm mới. Luôn có làm mới dự phòng theo chu kỳ
 * (`fallbackMs`) phòng khi socket không nối được. Socket tự gửi cookie phiên của host hiện tại (khách: `ep_connect`).
 */
export function useConnectRealtime(kind: 'customer' | 'staff', onSignal: () => void, fallbackMs: number): void {
  const callback = useRef(onSignal);
  callback.current = onSignal;
  useEffect(() => {
    let socket: Socket | undefined;
    try {
      socket = io('/', { path: '/realtime/socket.io', transports: ['websocket'], withCredentials: true });
      socket.on(kind === 'customer' ? CONNECT_CUSTOMER_SIGNAL_EVENT : CONNECT_STAFF_SIGNAL_EVENT, () => callback.current());
    } catch {
      socket = undefined;
    }
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') callback.current();
    }, fallbackMs);
    return () => {
      clearInterval(timer);
      socket?.disconnect();
    };
  }, [kind, fallbackMs]);
}
