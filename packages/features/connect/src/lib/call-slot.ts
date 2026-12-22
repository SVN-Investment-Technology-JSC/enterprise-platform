'use client';

import { useSyncExternalStore } from 'react';

/**
 * CHỖ CẮM NÚT GỌI trong đầu khung chat Connect (khách và nhân viên). Phần gọi thật (chuông, màn cuộc gọi, realtime) làm ở nơi khác và chỉ cần đăng ký một
 * hàm xử lý ở đây (hoặc truyền prop `onCall` cho `CustomerInbox` / `CustomerPortalApp`); prop thắng đăng ký. Chưa ai đăng ký thì:
 * nhân viên dùng "Gọi" bằng link họp (cũ, `startCustomerCall`) khi công ty bật họp bằng link; khách không thấy nút gọi.
 */
export type ConnectCallMode = 'voice' | 'video';
export interface ConnectCallRequest {
  readonly side: 'staff' | 'customer';
  readonly conversationId: string;
  readonly mode: ConnectCallMode;
  /** Tên hiển thị của người được gọi (khách hoặc nhân viên/doanh nghiệp). */
  readonly peerName: string;
  /** Khách: mã doanh nghiệp đang chat. */
  readonly tenantCode?: string;
}
export type ConnectCallHandler = (request: ConnectCallRequest) => void | Promise<void>;

const handlers: { staff?: ConnectCallHandler; customer?: ConnectCallHandler } = {};
const listeners = new Set<() => void>();
let version = 0;

/** Đăng ký hàm gọi cho một phía; trả hàm gỡ đăng ký. */
export function registerConnectCallHandler(side: 'staff' | 'customer', handler: ConnectCallHandler): () => void {
  handlers[side] = handler;
  version += 1;
  listeners.forEach((listener) => listener());
  return () => {
    if (handlers[side] !== handler) return;
    delete handlers[side];
    version += 1;
    listeners.forEach((listener) => listener());
  };
}

/** Hàm gọi đang đăng ký cho một phía (cập nhật khi có đăng ký mới). */
export function useConnectCallHandler(side: 'staff' | 'customer'): ConnectCallHandler | undefined {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
    () => 0,
  );
  return handlers[side];
}
