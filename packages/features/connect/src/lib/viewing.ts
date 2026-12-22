/**
 * Hội thoại khách nhân viên ĐANG NHÌN THẤY trên trang này (khung chat đang hiện, không nằm trong khung chat nổi đã đóng hay tab bị ẩn). Một trang có thể mở cùng một
 * hội thoại ở nhiều chỗ (màn Khách hàng, tab Khách hàng và danh sách Tin nhắn của khung chat), nên đếm số chỗ đang giữ.
 *
 * Dùng để: danh sách Tin nhắn không bật số đỏ / không báo "tin khách mới" cho đúng hội thoại người dùng đang đọc (tin sẽ được đánh dấu đã đọc ngay sau đó).
 */
const holders = new Map<string, number>();

/** Đánh dấu đang nhìn thấy hội thoại `id`; trả hàm nhả. Gọi nhả nhiều lần không sao. */
export function retainViewing(id: string): () => void {
  holders.set(id, (holders.get(id) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (holders.get(id) ?? 1) - 1;
    if (left <= 0) holders.delete(id);
    else holders.set(id, left);
  };
}

/** Hội thoại `id` đang hiện trước mắt người dùng (có chỗ giữ và cửa sổ trình duyệt đang hiện). */
export function isViewing(id: string): boolean {
  if (!holders.has(id)) return false;
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

/** Chỉ cho kiểm thử. */
export function resetViewingForTest(): void {
  holders.clear();
}
