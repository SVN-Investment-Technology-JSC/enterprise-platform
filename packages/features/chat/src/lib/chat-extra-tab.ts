import { useSyncExternalStore, type ReactNode } from 'react';

/**
 * Tab bổ sung của khung chat do MỘT nơi khác đăng ký (SVN Connect: tab "Khách hàng"). Khung chat không biết gì về nơi đăng ký (không phụ thuộc ngược),
 * chưa ai đăng ký thì khung chat hoạt động đúng như trước: thanh tab, danh sách và cuộc đang mở không đổi.
 */
export interface ChatExtraTab {
  readonly key: string;
  readonly label: string;
  /** Số chưa đọc hiện làm huy hiệu trên tab. */
  readonly unread?: number;
  readonly icon?: ReactNode;
  /** Nội dung của tab: thay phần thân khung chat khi tab đang chọn. */
  readonly render: (context: { readonly meId: string }) => ReactNode;
}

let current: ChatExtraTab | null = null;
const listeners = new Set<() => void>();

function publish(): void {
  for (const listener of [...listeners]) listener();
}

/** Đăng ký (hoặc cập nhật) tab bổ sung; trả hàm gỡ. Gọi lại với cùng `key` là cập nhật (ví dụ số chưa đọc). */
export function registerChatExtraTab(tab: ChatExtraTab): () => void {
  current = tab;
  publish();
  return () => {
    if (current?.key === tab.key) {
      current = null;
      publish();
    }
  };
}

export function useChatExtraTab(): ChatExtraTab | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => null,
  );
}

/** Chỉ cho kiểm thử. */
export function resetChatExtraTabForTest(): void {
  current = null;
  publish();
}
