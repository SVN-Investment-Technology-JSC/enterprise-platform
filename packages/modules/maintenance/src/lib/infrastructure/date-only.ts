/**
 * Cột `date` của Postgres thành chuỗi `YYYY-MM-DD`. Driver `pg` trả cột `date` là một đối tượng `Date` (nửa đêm theo giờ
 * của tiến trình), không phải chuỗi: `String(date).slice(0, 10)` ra "Sat Nov 28". Đọc ngày bằng các hàm theo giờ của
 * tiến trình để ra đúng ngày đã lưu bất kể múi giờ máy chủ; giá trị đã là chuỗi thì cắt lấy phần ngày.
 */
export function dateOnly(value: unknown): string {
  if (value instanceof Date) {
    const pad = (part: number) => String(part).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}
