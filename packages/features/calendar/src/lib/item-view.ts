import { CALENDAR_SOURCE_LABEL } from '@enterprise-platform/contracts-calendar';
import { itemDays, type DisplayItem } from './calendar-layout';
import { dayDiff, formatDateOf, hhmmOfIso, startOfDay } from './date-utils';

/** Chữ hiển thị của một mục: mục bị che chỉ là khung giờ "Bận". */
export const BUSY_LABEL = 'Bận';

export function itemTitle(item: Pick<DisplayItem, 'masked' | 'title'>): string {
  return item.masked ? BUSY_LABEL : item.title;
}

/** Mở được chi tiết: lịch EVENT không bị che, hoặc mục nguồn khác có liên kết. */
export function itemTarget(
  item: DisplayItem,
): { readonly kind: 'event'; readonly eventId: string } | { readonly kind: 'dispatch'; readonly dispatchId: string } | { readonly kind: 'link'; readonly href: string } | null {
  if (item.masked) return null;
  if (item.source === 'DISPATCH') return item.refId ? { kind: 'dispatch', dispatchId: item.refId } : null;
  if (item.source === 'EVENT') return item.refId ? { kind: 'event', eventId: item.refId } : null;
  return item.link ? { kind: 'link', href: item.link } : null;
}

/** "09:00 - 10:30", "Cả ngày" hoặc "09:00 01/12 - 17:00 03/12" cho mục trải nhiều ngày. */
export function itemTimeLabel(item: Pick<DisplayItem, 'allDay' | 'startAt' | 'endAt'>): string {
  if (item.allDay) return 'Cả ngày';
  const { first, last } = itemDays(item);
  if (dayDiff(first, last) > 0) {
    return `${hhmmOfIso(item.startAt)} ${formatDateOf(first)} - ${hhmmOfIso(item.endAt)} ${formatDateOf(last)}`;
  }
  return `${hhmmOfIso(item.startAt)} - ${hhmmOfIso(item.endAt)}`;
}

/** Giờ ngắn đứng trước tiêu đề trên ô tháng: mục có giờ hiện giờ bắt đầu, còn lại để trống. */
export function itemStartLabel(item: Pick<DisplayItem, 'allDay' | 'startAt' | 'endAt'>): string {
  if (item.allDay) return '';
  const { first, last } = itemDays(item);
  return dayDiff(first, last) > 0 ? '' : hhmmOfIso(item.startAt);
}

/** Tên người hiển thị cạnh tiêu đề khi xem lịch nhiều người. */
export function subjectLabel(item: Pick<DisplayItem, 'subjects'>): string {
  const [first, ...rest] = item.subjects;
  if (!first) return '';
  return rest.length > 0 ? `${first} +${rest.length}` : first;
}

export function sourceLabel(item: Pick<DisplayItem, 'source' | 'typeName'>): string {
  return item.source === 'EVENT' ? (item.typeName ?? CALENDAR_SOURCE_LABEL.EVENT) : CALENDAR_SOURCE_LABEL[item.source];
}

/** Chữ trắng hay đen đọc rõ trên nền `color` (#rrggbb). Màu sai định dạng thì dùng chữ trắng. */
export function readableTextColor(color: string): string {
  const match = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!match) return '#ffffff';
  const value = Number.parseInt(match[1], 16);
  const channel = (shift: number) => {
    const c = ((value >> shift) & 255) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
  return luminance > 0.5 ? '#18181b' : '#ffffff';
}

/** Màu chỉ nhận dạng #rrggbb; sai thì dùng màu trung tính, tránh chèn chuỗi lạ vào style. */
export function safeColor(color: string | null | undefined, fallback = '#64748b'): string {
  return /^#[0-9a-f]{6}$/i.test((color ?? '').trim()) ? (color as string).trim() : fallback;
}

/** Chỉ mở đường dẫn họp http(s). */
export function safeHttpUrl(url: string | null | undefined): string | null {
  const text = (url ?? '').trim();
  if (!text) return null;
  try {
    const parsed = new URL(text);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** Ngày (đầu) của mục, dùng để cuộn/điều hướng tới khi mở từ liên kết. */
export function itemFirstDay(item: Pick<DisplayItem, 'startAt' | 'endAt'>): Date {
  return startOfDay(itemDays(item).first);
}
