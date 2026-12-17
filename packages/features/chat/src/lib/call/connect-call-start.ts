import type { CallMedia } from '@enterprise-platform/contracts-realtime';
import { openCallWindow, readWindowAlive } from './call-window-link';

/**
 * Bắt đầu cuộc gọi tới KHÁCH (SVN Connect) từ bất kỳ đâu, không cần nằm trong `CallProvider` (nút gọi của hộp thư khách đăng ký qua `registerConnectCallHandler`
 * của feature-connect). `CallProvider` đang có trên trang tự đăng ký cách gọi của nó (trang phân hệ: cửa sổ cuộc gọi riêng; trợ lý: ngay trong khung chat);
 * không có thì mở cửa sổ cuộc gọi riêng `/call?start=<id>&connect=1` (phải gọi trong cú bấm để trình duyệt không chặn popup).
 */
export type ConnectCallStarter = (conversationId: string, media: CallMedia, title: string) => void;

let active: ConnectCallStarter | null = null;

/** `CallProvider` gắn cách gọi của mình (trả hàm gỡ). */
export function setConnectCallStarter(starter: ConnectCallStarter): () => void {
  active = starter;
  return () => {
    if (active === starter) active = null;
  };
}

export function startConnectCall(conversationId: string, media: CallMedia, title: string): void {
  if (active) return active(conversationId, media, title);
  // Đã có cửa sổ cuộc gọi đang mở: không mở cửa sổ thứ hai (cửa sổ đó báo bận nếu cần).
  if (readWindowAlive()) return;
  openCallWindow({ kind: 'start', conversationId, media, title, connect: true });
}
