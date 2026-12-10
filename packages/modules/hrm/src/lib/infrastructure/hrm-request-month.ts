import type { HrmRequestKind } from '@enterprise-platform/contracts-hrm';

const TIME_ZONE = 'Asia/Ho_Chi_Minh';

/** Ngày YYYY-MM-DD của cột `date` (pg trả về Date theo giờ máy) hoặc của mốc thời gian theo múi giờ Việt Nam. */
function dayOf(value: unknown, isTimestamp: boolean): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (isTimestamp) {
    const at = new Date(value as string | number | Date);
    return Number.isNaN(at.getTime()) ? null : at.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });
  }
  if (value instanceof Date)
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  return String(value).slice(0, 10);
}

/**
 * Đơn có thể kéo dài qua nhiều tháng (không còn bắt tách theo tháng): kỳ công/kỳ lương đã chốt được kiểm trên CẢ khoảng ngày
 * (`assertOpenRange`), bảng công và lương tính theo từng ngày nên đơn vắt tháng tự chia đúng về từng tháng.
 *
 * Khoảng ngày mà đơn nói đến (theo ngày ghi trên đơn, không theo ngày tạo); null khi đơn không gắn với ngày nào
 * (đơn sửa hồ sơ, đơn tùy chỉnh không có thời gian).
 */
export function requestDateRange(kind: HrmRequestKind, row: Record<string, unknown>): { from: string; to: string } | null {
  let from: string | null;
  let to: string | null;
  switch (kind) {
    case 'leave':
    case 'business_trip':
    case 'shift_change':
      from = dayOf(row.from_date, false);
      to = dayOf(row.to_date, false) ?? from;
      break;
    case 'ot':
    case 'absence':
      from = to = dayOf(row.work_date, false);
      break;
    case 'correction':
    case 'advance':
      from = to = dayOf(row.request_date, false);
      break;
    case 'custom':
      from = dayOf(row.from_at, true) ?? dayOf(row.to_at, true);
      to = dayOf(row.to_at, true) ?? from;
      break;
    default:
      return null;
  }
  if (!from || !to) return null;
  return to < from ? { from: to, to: from } : { from, to };
}
