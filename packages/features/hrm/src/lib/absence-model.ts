/**
 * Đơn vắng mặt (kind `absence`): hàm thuần cho form tạo đơn và hiển thị. Máy chủ kiểm tra lại mọi quy tắc
 * (docs/hrm-don-vang-mat.md); ở đây chỉ báo sớm để người dùng sửa ngay.
 */

import type { HrmAbsenceGroupRange } from '@enterprise-platform/contracts-hrm';
import { firstOverlap, rangeLabel } from './request-ranges';
import { formatRequestPeriod } from './request-time-format';

/** Hai cách tính của một lý do vắng mặt: có lương (đã tính công, không trừ) hoặc không lương (trừ khỏi công và lương). */
export type AbsenceTreatment = 'PAID' | 'UNPAID';

export const ABSENCE_TREATMENT_LABEL: Readonly<Record<AbsenceTreatment, string>> = {
  PAID: 'Có lương',
  UNPAID: 'Không lương',
};

export function absenceTreatment(flags: { paid?: boolean; countsAsWork?: boolean }): AbsenceTreatment {
  return flags.paid === false && flags.countsAsWork !== true ? 'UNPAID' : 'PAID';
}

export function absenceTreatmentLabel(flags: { paid?: boolean; countsAsWork?: boolean }): string {
  return ABSENCE_TREATMENT_LABEL[absenceTreatment(flags)];
}

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "HH:mm" thành số phút từ 00:00; null nếu không hợp lệ. */
export function timeToMinutes(time: string | null | undefined): number | null {
  const match = TIME_PATTERN.exec((time ?? '').trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** Ca của ngày được chọn (HH:mm); thiếu `start` hoặc `end` là chưa biết ca. */
export interface AbsenceShiftHours {
  readonly start: string | null;
  readonly end: string | null;
  readonly breakStart?: string | null;
  readonly breakEnd?: string | null;
}

/** Phút làm việc của khoảng [from, to) nằm trong ca, đã trừ giờ nghỉ giữa ca. 0 khi khoảng ngoài ca. */
export function absenceShiftMinutes(from: string, to: string, shift: AbsenceShiftHours | null): number {
  const a = timeToMinutes(from);
  const b = timeToMinutes(to);
  const s = timeToMinutes(shift?.start);
  const e = timeToMinutes(shift?.end);
  if (a === null || b === null || b <= a) return 0;
  if (s === null || e === null || e <= s) return b - a;
  const start = Math.max(a, s);
  const end = Math.min(b, e);
  if (end <= start) return 0;
  const bs = timeToMinutes(shift?.breakStart);
  const be = timeToMinutes(shift?.breakEnd);
  const breakMinutes = bs !== null && be !== null && be > bs ? Math.max(0, Math.min(end, be) - Math.max(start, bs)) : 0;
  return Math.max(0, end - start - breakMinutes);
}

/** Lỗi nhập khoảng vắng (tiếng Việt) hoặc null nếu hợp lệ. Ca chưa biết thì chỉ kiểm tra thứ tự giờ. */
export function absenceWindowProblem(
  date: string,
  from: string,
  to: string,
  shift: AbsenceShiftHours | null,
): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Chọn ngày vắng mặt.';
  const a = timeToMinutes(from);
  const b = timeToMinutes(to);
  if (a === null) return 'Nhập giờ bắt đầu vắng (HH:mm).';
  if (b === null) return 'Nhập giờ kết thúc vắng (HH:mm).';
  const s = timeToMinutes(shift?.start);
  const e = timeToMinutes(shift?.end);
  // Ca qua đêm (giờ kết thúc ca không sau giờ bắt đầu): giờ trước giờ bắt đầu ca là của sáng hôm sau; kiểm đủ ở máy chủ.
  if (s !== null && e !== null && e <= s) return b === a ? 'Giờ kết thúc phải khác giờ bắt đầu.' : null;
  if (b <= a) return 'Giờ kết thúc phải sau giờ bắt đầu.';
  if (s !== null && e !== null && e > s) {
    if (a < s || b > e) return `Khoảng vắng phải nằm trong ca làm việc (${shift?.start} - ${shift?.end}).`;
    if (absenceShiftMinutes(from, to, shift) <= 0) return 'Khoảng vắng nằm trọn trong giờ nghỉ giữa ca nên không cần đơn.';
  }
  return null;
}

/** 60 thành "1 giờ", 90 thành "1 giờ 30 phút", 20 thành "20 phút". */
export function absenceRangeLength(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} giờ` : '', rest ? `${rest} phút` : ''].filter(Boolean).join(' ') || '0 phút';
}

/** "07:30 – 08:30 (1 giờ)". */
export function absenceRangeText(from: string, to: string): string {
  const a = timeToMinutes(from);
  const b = timeToMinutes(to);
  if (a === null || b === null || b <= a) return `${from} – ${to}`;
  return `${from} – ${to} (${absenceRangeLength(b - a)})`;
}

/** Một khoảng vắng: ngày, từ giờ, đến giờ ("HH:mm"). */
export interface AbsenceWindowInput {
  readonly date: string;
  readonly from: string;
  readonly to: string;
}

/** Khoảng vắng bổ sung của đơn nhiều khoảng; `shift` là ca của ngày đó (null khi chưa biết). */
export interface AbsenceExtraRange extends AbsenceWindowInput {
  readonly id: string;
  readonly shift: AbsenceShiftHours | null;
}

/** Khoảng vắng thành cặp "từ ngày giờ đến ngày giờ" (`YYYY-MM-DDTHH:mm`, giờ địa phương của tenant). */
export function absenceRangeAt(window: AbsenceWindowInput): { fromAt: string; toAt: string } {
  return {
    fromAt: `${window.date}T${window.from}`,
    toAt: `${absenceEndDate(window.date, window.from, window.to)}T${window.to}`,
  };
}

/** Thân gửi POST /absence-requests: giờ địa phương theo múi giờ của tenant (máy chủ hiểu như vậy khi không có múi giờ). */
export function absencePayload(input: {
  employeeId: string;
  date: string;
  from: string;
  to: string;
  reasonId: string;
  description: string;
  onBehalfReason?: string;
  /** Các khoảng vắng bổ sung: gửi cùng khoảng chính thành MỘT đơn nhiều khoảng. */
  extras?: readonly AbsenceWindowInput[];
}): Record<string, unknown> {
  const description = input.description.trim();
  const onBehalf = input.onBehalfReason?.trim();
  return {
    employeeId: input.employeeId,
    ...absenceRangeAt(input),
    reasonId: input.reasonId,
    ...(description ? { description } : {}),
    ...(onBehalf ? { onBehalfReason: onBehalf } : {}),
    ...(input.extras?.length ? { extraRanges: input.extras.map(absenceRangeAt) } : {}),
  };
}

/** Khoảng gợi ý kế tiếp: ngày liền sau khoảng cuối, cùng giờ đi và giờ về (ca của ngày đó do người dùng chỉnh lại). */
export function nextAbsenceWindow(last: AbsenceWindowInput): AbsenceWindowInput {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(last.date)) return { date: '', from: last.from, to: last.to };
  const next = new Date(`${last.date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return { date: next.toISOString().slice(0, 10), from: last.from, to: last.to };
}

/**
 * Lỗi của các khoảng vắng bổ sung trước khi gửi (tiếng Việt, kèm tên khoảng) hoặc null nếu hợp lệ. Khoảng chính do form chính
 * kiểm tra; ở đây kiểm tra từng khoảng bổ sung theo ca của ngày đó và chồng giờ giữa mọi khoảng.
 */
export function absenceExtrasProblem(
  main: AbsenceWindowInput,
  extras: readonly AbsenceExtraRange[],
): { title: string; message: string } | null {
  for (const [i, extra] of extras.entries()) {
    const label = rangeLabel(i + 1, 'absence');
    const problem = absenceWindowProblem(extra.date, extra.from, extra.to, extra.shift);
    if (problem) return { title: `${label} chưa hợp lệ`, message: `${label}: ${problem}` };
  }
  const clash = firstOverlap([main, ...extras].map(absenceRangeAt));
  if (clash)
    return {
      title: `${rangeLabel(clash[0], 'absence')} trùng thời gian`,
      message: `${rangeLabel(clash[0], 'absence')} và ${rangeLabel(clash[1], 'absence')} trùng thời gian; mỗi thời điểm chỉ thuộc một khoảng.`,
    };
  return null;
}

/**
 * Tóm tắt đơn vắng mặt nhiều khoảng từ khoảng chính: thời gian từng khoảng và tổng số phút. Đơn một khoảng hoặc dòng không phải
 * khoảng chính trả null.
 */
export function absenceGroupSummary(r: object): { count: number; periods: string[]; totalMinutes: number } | null {
  const value = (r as { groupRanges?: unknown }).groupRanges;
  const ranges = Array.isArray(value) ? (value as readonly HrmAbsenceGroupRange[]) : [];
  // Khoảng nghỉ và làm thêm giờ cũng có `groupRanges` nhưng không có `durationMinutes`: không phải đơn vắng mặt nhiều khoảng.
  if (ranges.length < 2 || !ranges.every((g) => typeof g.durationMinutes === 'number')) return null;
  return {
    count: ranges.length,
    periods: ranges.map((g) => formatRequestPeriod(g)),
    totalMinutes: ranges.reduce((n, g) => n + (Number(g.durationMinutes) || 0), 0),
  };
}

/** Đọc lại khoảng giờ "HH:mm" từ chuỗi giờ của đơn đã tạo (`fromAt`/`toAt` ISO) theo giờ Việt Nam. */
export function absenceTimeOf(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

/** Một khoảng vắng chưa có đơn (cùng hình với `HrmBoardDay.absenceSuggestions`). */
export interface AbsenceSuggestion {
  readonly kind: 'LATE' | 'EARLY' | 'GAP' | 'ABSENT';
  readonly from: string;
  readonly to: string;
}

const SUGGESTION_KIND_LABEL: Record<AbsenceSuggestion['kind'], string> = {
  LATE: 'đi trễ',
  EARLY: 'về sớm',
  GAP: 'ra ngoài giữa ca',
  ABSENT: 'cả ca',
};

/** "đi trễ 07:30 – 08:30". */
export function absenceSuggestionLabel(item: AbsenceSuggestion): string {
  return `${SUGGESTION_KIND_LABEL[item.kind]} ${item.from} – ${item.to}`;
}

/**
 * Đường dẫn mở form đơn vắng mặt điền sẵn: `/requests?new=absence&date=&from=&to=`; có `employee` thì mở luồng tạo hộ cho nhân viên đó.
 * Mobile dùng cùng dữ liệu `absenceSuggestions` của ngày công để làm nút tương tự.
 */
export function absenceSuggestionHref(date: string, item: AbsenceSuggestion, employeeId?: string): string {
  const query = new URLSearchParams({ new: 'absence', date, from: item.from, to: item.to });
  if (employeeId) query.set('employee', employeeId);
  return `/requests?${query.toString()}`;
}

/** Đọc `?new=absence&date=&from=&to=&employee=` từ chuỗi truy vấn; null nếu không phải yêu cầu tạo đơn vắng mặt hợp lệ. */
export function absencePresetFromQuery(search: string): { date: string; from: string; to: string; employeeId: string } | null {
  const q = new URLSearchParams(search);
  if (q.get('new') !== 'absence') return null;
  const date = q.get('date') ?? '';
  const from = q.get('from') ?? '';
  const to = q.get('to') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || timeToMinutes(from) === null || timeToMinutes(to) === null) return null;
  return { date, from, to, employeeId: q.get('employee') ?? '' };
}

/** Đọc `?new=correction&date=&employee=` (từ danh sách ngày vắng cả ca): mở form giải trình công điền sẵn ngày; null nếu không hợp lệ. */
export function correctionPresetFromQuery(search: string): { date: string; employeeId: string } | null {
  const q = new URLSearchParams(search);
  if (q.get('new') !== 'correction') return null;
  const date = q.get('date') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return { date, employeeId: q.get('employee') ?? '' };
}

/** Đường dẫn mở form giải trình công điền sẵn ngày (có `employee` thì theo luồng tạo hộ). */
export function correctionPresetHref(date: string, employeeId?: string): string {
  const query = new URLSearchParams({ new: 'correction', date });
  if (employeeId) query.set('employee', employeeId);
  return `/requests?${query.toString()}`;
}

/** Ngày của giờ kết thúc: cùng ngày công, hoặc ngày kế tiếp khi giờ kết thúc không sau giờ bắt đầu (ca qua đêm). */
export function absenceEndDate(date: string, from: string, to: string): string {
  const a = timeToMinutes(from);
  const b = timeToMinutes(to);
  if (a === null || b === null || b > a) return date;
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}
