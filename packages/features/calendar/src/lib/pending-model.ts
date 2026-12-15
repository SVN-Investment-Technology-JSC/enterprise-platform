import type { CalendarPendingItem } from '@enterprise-platform/contracts-calendar';
import { addDays, dayDiff, parseYmd, toYmd, WEEKDAY_TINY, weekdayIndex } from './date-utils';

/** Logic thuần của cột "Chờ duyệt" (đơn nghỉ và công tác chưa duyệt cạnh lịch). */

/** Rộng tối thiểu (px) của vùng lịch để cột "Chờ duyệt" nằm cạnh lưới; hẹp hơn thì xuống dưới và thu gọn. */
export const PENDING_SIDE_MIN_WIDTH = 880;

export interface PendingGroup {
  /** yyyy-mm-dd của ngày bắt đầu. */
  readonly date: string;
  /** "T5 10/12". */
  readonly label: string;
  readonly items: readonly CalendarPendingItem[];
}

const shortDate = (ymd: string): string => (ymd.length >= 10 ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}` : ymd);

/** Nhóm theo ngày bắt đầu, xếp tăng dần; trong nhóm giữ thứ tự đầu vào (máy chủ đã xếp theo ngày, rồi mã). */
export function groupPending(items: readonly CalendarPendingItem[]): PendingGroup[] {
  const byDate = new Map<string, CalendarPendingItem[]>();
  for (const item of items) byDate.set(item.fromDate, [...(byDate.get(item.fromDate) ?? []), item]);
  return [...byDate.keys()]
    .sort()
    .map((date) => {
      const day = parseYmd(date);
      return { date, label: day ? `${WEEKDAY_TINY[weekdayIndex(day)]} ${shortDate(date)}` : shortDate(date), items: byDate.get(date) ?? [] };
    });
}

/** "10/12 - 12/12 (3 ngày)", "Nửa ngày" hoặc "" cho đơn một ngày (ngày đã có ở tiêu đề nhóm). */
export function pendingRangeLabel(item: Pick<CalendarPendingItem, 'fromDate' | 'toDate' | 'halfDay'>): string {
  if (item.halfDay) return 'Nửa ngày';
  const from = parseYmd(item.fromDate);
  const to = parseYmd(item.toDate);
  if (!from || !to || item.fromDate === item.toDate) return '';
  return `${shortDate(item.fromDate)} - ${shortDate(item.toDate)} (${dayDiff(from, to) + 1} ngày)`;
}

/** "Chờ Nguyễn Văn A", "Chờ A, B" (tối đa hai tên rồi "+N"); không biết người duyệt thì trả rỗng. */
export function approverLabel(names: readonly string[]): string {
  const list = names.filter(Boolean);
  if (list.length === 0) return '';
  const shown = list.slice(0, 2).join(', ');
  return `Chờ ${shown}${list.length > 2 ? ` +${list.length - 2}` : ''}`;
}

/** Chỉ mở đường dẫn nội bộ của ứng dụng (bắt đầu bằng một dấu gạch chéo), không nhận địa chỉ ngoài. */
export function safeInternalLink(link: string | null | undefined): string | null {
  const href = (link ?? '').trim();
  return href.startsWith('/') && !href.startsWith('//') && !href.includes('\\') ? href : null;
}

/**
 * Có hiện cột "Chờ duyệt" không: người xem bật công tắc VÀ (đang có đơn chờ trong kỳ, hoặc là người quản lý, tức phạm vi xem
 * có người khác ngoài mình). Nhân viên thường không có đơn nào thì ẩn hẳn cả cột lẫn công tắc.
 */
export function pendingEligible(peopleCount: number, itemCount: number): boolean {
  return peopleCount > 1 || itemCount > 0;
}

/** Đơn chờ duyệt CÓ GIAO với ngày `ymd` (đơn nhiều ngày hiện ở mọi ngày nó phủ). */
export function pendingOnDay(items: readonly CalendarPendingItem[], ymd: string): CalendarPendingItem[] {
  return items.filter((item) => item.fromDate <= ymd && ymd <= item.toDate);
}

const MAX_SPAN_DAYS = 400;

/** Số đơn chờ duyệt của từng ngày (yyyy-mm-dd), để đánh dấu ô ngày trên lưới tháng. */
export function pendingCountByDay(items: readonly CalendarPendingItem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const from = parseYmd(item.fromDate);
    const to = parseYmd(item.toDate);
    if (!from || !to) continue;
    const span = Math.min(dayDiff(from, to), MAX_SPAN_DAYS);
    for (let offset = 0; offset <= span; offset += 1) {
      const key = toYmd(addDays(from, offset));
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

/** Dòng phụ của đơn chờ duyệt: "Công tác · Bình Phước" (có nơi đến), không thì tên loại ("Công tác", "Nghỉ phép năm"). */
export function pendingSubtitle(item: Pick<CalendarPendingItem, 'title' | 'destination'>): string {
  const place = (item.destination ?? '').trim();
  return place ? `${item.title} · ${place}` : item.title;
}
