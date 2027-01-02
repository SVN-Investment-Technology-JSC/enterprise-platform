/**
 * Hàm thuần cho danh sách "Đơn từ cần xử lý" dạng thẻ: tóm tắt một dòng của từng loại đơn, nhãn trạng thái, số đơn theo
 * loại (chip lọc nhanh), sắp xếp và các chip bộ lọc đang bật.
 */
import { absenceGroupSummary, absenceRangeLength, absenceTreatmentLabel } from '../../absence-model';
import { formatRequestPeriod } from '../../request-time-format';
import { leaveGroupSummary } from '../../leave-group-view';
import { otRequestView } from '../../ot-request-view';
import {
  appliedDateRange,
  rowKindLabel,
  states,
  statusTone,
  type ApprovalFilter,
  type Row,
} from './approvals-model';

const DATE_VN = /\b(\d{2}\/\d{2})\/(\d{4})\b/g;

/** Bỏ năm của các ngày dd/MM/yyyy thuộc năm hiện tại: "01/12/2026" thành "01/12" khi đang ở 2026. */
export function compactYear(text: string, now: Date = new Date()): string {
  const year = String(now.getFullYear());
  return text.replace(DATE_VN, (whole, dm: string, y: string) => (y === year ? dm : whole));
}

/**
 * Chữ thời gian gọn cho một dòng: bỏ năm hiện tại, "->" và "-" giữa hai ngày thành "–", khoảng cùng một ngày gộp
 * thành "ngày giờ đầu – giờ cuối".
 */
export function compactPeriodText(text: string, now: Date = new Date()): string {
  const day = '\\d{2}/\\d{2}(?:/\\d{4})?';
  const out = compactYear(text, now)
    .replace(/ -> /g, ' – ')
    .replace(new RegExp(`(${day}) - (?=${day})`, 'g'), '$1 – ')
    .replace(/(\d{2}:\d{2}) - (?=\d{2}:\d{2})/g, '$1 – ');
  const sameDay = new RegExp(`^(${day}) (\\d{2}:\\d{2}) – \\1 (\\d{2}:\\d{2})$`).exec(out);
  return sameDay ? `${sameDay[1]} ${sameDay[2]} – ${sameDay[3]}` : out;
}

/** Cộng `days` ngày vào ngày dd/MM/yyyy. */
function addDaysVn(dateVn: string, days: number): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(dateVn);
  if (!m || !days) return dateVn;
  const d = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]) + days));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
}

const numberText = (n: number) => String(Math.round(n * 100) / 100).replace('.', ',');

/** Số lượng nghỉ kèm đơn vị: "6 ngày" hoặc "4 giờ" (đơn vị chưa biết thì là ngày, đơn vị gốc của đơn nghỉ). */
function leaveQuantity(value: unknown, unit: unknown): string {
  const n = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(n) || n <= 0) return '';
  return `${numberText(n)} ${unit === 'HOURS' ? 'giờ' : 'ngày'}`;
}

export interface RowSummary {
  /** Thời gian áp dụng của khoảng đầu, ví dụ "26/11 17:00 – 27/11 03:00". */
  when: string;
  /** Đơn nhiều khoảng / khoản: "+4 khoảng", "+1 khoản". */
  more: string;
  /** Số lượng: "42 giờ", "6 ngày". */
  quantity: string;
  /** Thông tin thêm của loại đơn (địa điểm công tác). */
  extra: string;
  /** Các phần ghép bằng " · ", số lượng trong ngoặc: "26/11 17:00 – 27/11 03:00 · +4 khoảng · (42 giờ)". */
  text: string;
}

type SummaryParts = Pick<RowSummary, 'when' | 'more' | 'quantity' | 'extra'>;

function otSummary(r: Row, now: Date): SummaryParts | null {
  const view = otRequestView(r);
  const first = view.ranges[0];
  if (!first) return null;
  const range =
    first.endDayOffset > 0
      ? `${first.fullDate} ${first.fromTime} – ${addDaysVn(first.fullDate, first.endDayOffset)} ${first.toTime}`
      : `${first.fullDate} ${first.fromTime} – ${first.toTime}`;
  const quantity = view.multi ? view.totalLabel : first.hoursLabel;
  return {
    when: compactYear(range, now),
    more: view.multi ? `+${view.count - 1} khoảng` : '',
    quantity: quantity === '—' ? '' : quantity,
    extra: '',
  };
}

/** Tóm tắt một dòng của đơn: thời gian + số lượng (+ địa điểm công tác), theo từng loại đơn. */
export function rowSummary(r: Row, now: Date = new Date()): RowSummary {
  let parts: SummaryParts | null = null;
  const kind = r.source.kind;
  if (kind === 'OT') parts = otSummary(r, now);
  else if (kind === 'LEAVE') {
    const group = leaveGroupSummary(r);
    const ranges = group ? (r.groupRanges as readonly object[]) : [];
    const firstText = group ? formatRequestPeriod(ranges[0] as never) : formatRequestPeriod(r);
    parts = {
      when: compactPeriodText(firstText, now),
      more: group ? `+${group.count - 1} khoản` : '',
      quantity: leaveQuantity(r.duration, r.leaveUnit),
      extra: '',
    };
  } else if (kind === 'BUSINESS_TRIP') {
    const days = Number(r.daysCount);
    parts = {
      when: compactPeriodText(formatRequestPeriod(r), now),
      more: '',
      quantity: Number.isFinite(days) && days > 0 ? `${numberText(days)} ngày` : '',
      extra: typeof r.destination === 'string' ? r.destination.trim() : '',
    };
  } else if (kind === 'ABSENCE') {
    // Đơn nhiều khoảng: hiện khoảng đầu, "+N khoảng" và tổng thời lượng; duyệt hay từ chối là áp dụng cho cả nhóm.
    const group = absenceGroupSummary(r);
    const minutes = group ? group.totalMinutes : Number(r.durationMinutes);
    parts = {
      when: compactPeriodText(group ? group.periods[0] : formatRequestPeriod(r), now),
      more: group ? `+${group.count - 1} khoảng` : '',
      quantity: Number.isFinite(minutes) && minutes > 0 ? absenceRangeLength(minutes) : '',
      extra: absenceTreatmentLabel({ paid: r.paid === true, countsAsWork: r.countsAsWork === true }),
    };
  } else if (kind === 'ADVANCE') {
    const amount = Number(r.requestedAmount);
    parts = {
      when: compactPeriodText(formatRequestPeriod(r), now),
      more: '',
      quantity: Number.isFinite(amount) && amount > 0 ? `${amount.toLocaleString('vi-VN')} đ` : '',
      extra: '',
    };
  } else {
    parts = { when: compactPeriodText(formatRequestPeriod(r), now), more: '', quantity: '', extra: '' };
  }
  const result = parts ?? { when: '', more: '', quantity: '', extra: '' };
  const text = [result.when, result.more, result.quantity ? `(${result.quantity})` : '', result.extra].filter(Boolean).join(' · ');
  return { ...result, text };
}

/** Chip trạng thái của một dòng: "Chờ duyệt", "Đã duyệt", "Từ chối", "Đã hủy phê duyệt"...; lý do hủy phê duyệt ở tooltip. */
export function rowStatusChip(
  r: Pick<Row, 'status' | 'reversalReason'>,
  partlyApproved = false,
): { label: string; tone: string; title?: string } {
  // Đơn chờ duyệt đã có người duyệt nhưng chưa đủ: "Đang duyệt" màu xanh dương, khác "Chờ duyệt" (cam, chưa ai duyệt).
  if (partlyApproved && r.status === 'PENDING') {
    return { label: PARTLY_APPROVED_LABEL, tone: PARTLY_APPROVED_TONE, title: 'Đã có người duyệt, còn chờ người duyệt còn lại' };
  }
  return {
    label: states[r.status] || r.status,
    tone: statusTone(r.status),
    ...(r.reversalReason ? { title: `Lý do: ${r.reversalReason}` } : {}),
  };
}

export const PARTLY_APPROVED_LABEL = 'Đang duyệt';
export const PARTLY_APPROVED_TONE = 'bg-blue-50 text-blue-700';

/** Số đơn theo loại (khoá `source.kind`) của danh sách đưa vào. */
export function kindCounts(rows: readonly Pick<Row, 'source'>[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.source.kind] = (counts[r.source.kind] ?? 0) + 1;
  return counts;
}

/** Cột sắp xếp được của bảng: Nhân viên, Loại đơn, Thời gian áp dụng, Lý do, Trạng thái. */
export type ApprovalSortKey = 'EMPLOYEE' | 'KIND' | 'APPLIED' | 'REASON' | 'STATUS';
export interface ApprovalSortState {
  key: ApprovalSortKey;
  direction: 'asc' | 'desc';
}

/** Bấm tiêu đề cột: tăng dần, rồi giảm dần, rồi bỏ sắp xếp (về thứ tự mặc định: mới gửi nhất trước). */
export function nextSort(current: ApprovalSortState | null, key: ApprovalSortKey): ApprovalSortState | null {
  if (!current || current.key !== key) return { key, direction: 'asc' };
  return current.direction === 'asc' ? { key, direction: 'desc' } : null;
}

const createdMs = (r: Pick<Row, 'created'>) => Date.parse(r.created) || 0;
const vi = (a: string, b: string) => a.localeCompare(b, 'vi');

/** Sắp xếp danh sách (bản sao). Không chọn cột thì mới gửi nhất trước; đồng hạng thì đơn mới gửi hơn đứng trước. */
export function sortApprovals(rows: readonly Row[], sort: ApprovalSortState | null): Row[] {
  const newestFirst = (a: Row, b: Row) => createdMs(b) - createdMs(a);
  if (!sort) return [...rows].sort(newestFirst);
  const by: Record<ApprovalSortKey, (a: Row, b: Row) => number> = {
    EMPLOYEE: (a, b) => vi(a.employeeName, b.employeeName),
    KIND: (a, b) => vi(rowKindLabel(a), rowKindLabel(b)),
    // Ngày áp dụng: đơn không có ngày xếp sau.
    APPLIED: (a, b) => {
      const from = appliedDateRange(a).from;
      const other = appliedDateRange(b).from;
      if (!from !== !other) return from ? -1 : 1;
      return from < other ? -1 : from > other ? 1 : 0;
    },
    REASON: (a, b) => {
      const x = rowContent(a);
      const y = rowContent(b);
      return vi(`${x.reason} ${x.description}`.trim(), `${y.reason} ${y.description}`.trim());
    },
    STATUS: (a, b) => vi(states[a.status] ?? a.status, states[b.status] ?? b.status),
  };
  const sign = sort.direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => sign * by[sort.key](a, b) || newestFirst(a, b));
}

/** Giới hạn số dòng mỗi trang tự tính theo chiều cao bảng. */
export const ROWS_PER_PAGE_MIN = 5;
export const ROWS_PER_PAGE_MAX = 50;
/** Dùng khi chưa đo được (lần vẽ đầu, môi trường không có kích thước). */
export const ROWS_PER_PAGE_FALLBACK = 10;
/** Chiều cao ước lượng của một dòng và của hàng tiêu đề bảng (px). */
export const TABLE_ROW_HEIGHT = 64;
export const TABLE_HEAD_HEIGHT = 40;

/**
 * Số dòng mỗi trang vừa khít vùng bảng: (chiều cao vùng - chiều cao hàng tiêu đề) / chiều cao một dòng, trong khoảng
 * 5 đến 50. Chưa biết chiều cao (0, NaN) thì dùng mặc định.
 */
export function rowsPerPage(input: { areaHeight: number; headerHeight?: number; rowHeight?: number }): number {
  const rowHeight = input.rowHeight && input.rowHeight > 0 ? input.rowHeight : TABLE_ROW_HEIGHT;
  const free = input.areaHeight - (input.headerHeight ?? TABLE_HEAD_HEIGHT);
  if (!Number.isFinite(free) || free <= 0) return ROWS_PER_PAGE_FALLBACK;
  return Math.min(ROWS_PER_PAGE_MAX, Math.max(ROWS_PER_PAGE_MIN, Math.floor(free / rowHeight)));
}

/** Các nút số trang rút gọn: 1 2 3 4 5 … 10; ở giữa 1 … 4 5 6 … 10. "…" là dấu lược. */
export function pageNumbers(current: number, total: number): (number | '…')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  if (current <= 4) return [1, 2, 3, 4, 5, '…', total];
  if (current >= total - 3) return [1, '…', total - 4, total - 3, total - 2, total - 1, total];
  return [1, '…', current - 1, current, current + 1, '…', total];
}

export type FilterChipKey = 'department' | 'step' | 'status';

/**
 * Các bộ lọc trong hộp "Bộ lọc" (Phòng ban, Bước duyệt, Trạng thái) đang bật, để hiện thành chip xoá nhanh. Loại đơn có hàng
 * chip riêng và khoảng "Ngày công" nằm ngay trên thanh trên nên không lặp lại ở đây.
 */
export function activeFilterChips(
  filter: Pick<ApprovalFilter, 'department' | 'status'>,
  step: string,
): { key: FilterChipKey; label: string }[] {
  const chips: { key: FilterChipKey; label: string }[] = [];
  if (filter.department) chips.push({ key: 'department', label: filter.department });
  if (step) chips.push({ key: 'step', label: `Bước: ${step}` });
  if (filter.status) chips.push({ key: 'status', label: states[filter.status] ?? filter.status });
  return chips;
}

export interface RowContent {
  /** Lý do chọn từ danh mục (nghỉ phép: loại nghỉ). Rỗng khi chưa có. */
  reason: string;
  /** Mô tả tự do do người nộp nhập; đơn tuỳ chỉnh không có thì lấy các giá trị chữ đã nhập ở "Thông tin bổ sung". */
  description: string;
  /** Không có cả lý do lẫn mô tả: dòng hiện "Không có nội dung" để người duyệt biết là trống, không phải lỗi hiển thị. */
  empty: boolean;
}

const filled = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '—' ? '' : text;
};

/** Nội dung (lý do + mô tả) của đơn thuộc mọi loại đơn, dùng cho dòng danh sách và khối "Nội dung" của chi tiết. */
export function rowContent(r: Pick<Row, 'source' | 'reasonLabel' | 'descriptionText'> & { fields?: unknown }): RowContent {
  const reason = filled(r.reasonLabel);
  let description = filled(r.descriptionText);
  if (description && description.toLowerCase() === reason.toLowerCase()) description = '';
  if (!reason && !description && r.source.kind === 'CUSTOM' && r.fields && typeof r.fields === 'object') {
    description = Object.values(r.fields as Record<string, unknown>)
      .map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : ''))
      .filter(Boolean)
      .join(' · ');
  }
  return { reason, description, empty: !reason && !description };
}
