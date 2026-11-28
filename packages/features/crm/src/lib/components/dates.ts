/**
 * Hôm nay dạng `yyyy-mm-dd` theo giờ máy người dùng (không theo UTC: 0h–7h sáng ở Việt Nam UTC vẫn là ngày hôm qua).
 * Dùng điền sẵn ngày chứng từ khi lập mới (ngày ký, hiệu lực từ, ngày thu, ngày báo giá...); sửa bản ghi cũ thì giữ
 * ngày đã lưu.
 */
export function todayLocalIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
