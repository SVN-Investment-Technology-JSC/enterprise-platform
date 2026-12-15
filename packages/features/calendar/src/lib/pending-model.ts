import type { CalendarPendingItem } from '@enterprise-platform/contracts-calendar';
import { addDays, dayDiff, parseYmd, toYmd } from './date-utils';

/** Logic thuần của đơn chờ duyệt (nghỉ và công tác chưa duyệt) trong hộp ngày và dấu ở ô ngày. */

const shortDate = (ymd: string): string => (ymd.length >= 10 ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}` : ymd);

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
