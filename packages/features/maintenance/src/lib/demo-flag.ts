/**
 * Cờ chế độ dữ liệu mẫu (`?demo=maintenance`), tách riêng để giao diện hỏi "đang ở chế độ mẫu không" mà KHÔNG phải
 * nạp cả bộ dữ liệu mẫu vào bản chạy thật. Chỉ có tác dụng ở bản phát triển.
 */
export const DEMO_FLAG_KEY = 'maintenance.demo';

/** Đang ở chế độ dữ liệu mẫu (đã bật bằng `?demo=maintenance` trong phiên này). */
export function isDemoActive(): boolean {
  if (typeof window === 'undefined' || process.env.NODE_ENV === 'production') return false;
  try {
    return window.sessionStorage.getItem(DEMO_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}
