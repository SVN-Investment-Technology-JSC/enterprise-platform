/**
 * Đơn vắng mặt (kind `absence`): hàm thuần cho form tạo đơn và hiển thị. Máy chủ kiểm tra lại mọi quy tắc
 * (docs/hrm-don-vang-mat.md); ở đây chỉ báo sớm để người dùng sửa ngay.
 */

/** Ba cách tính của một lý do vắng mặt. Tính công luôn kèm có lương. */
export type AbsenceTreatment = 'WORK' | 'PAID' | 'UNPAID';

export const ABSENCE_TREATMENT_LABEL: Readonly<Record<AbsenceTreatment, string>> = {
  WORK: 'Tính công, có lương',
  PAID: 'Không tính công, có lương',
  UNPAID: 'Không tính công, không lương',
};

export function absenceTreatment(flags: { paid?: boolean; countsAsWork?: boolean }): AbsenceTreatment {
  if (flags.countsAsWork === true) return 'WORK';
  return flags.paid === false ? 'UNPAID' : 'PAID';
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
  if (b <= a) return 'Giờ kết thúc phải sau giờ bắt đầu.';
  const s = timeToMinutes(shift?.start);
  const e = timeToMinutes(shift?.end);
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

/** Thân gửi POST /absence-requests: giờ địa phương theo múi giờ của tenant (máy chủ hiểu như vậy khi không có múi giờ). */
export function absencePayload(input: {
  employeeId: string;
  date: string;
  from: string;
  to: string;
  reasonId: string;
  description: string;
  onBehalfReason?: string;
}): Record<string, unknown> {
  const description = input.description.trim();
  const onBehalf = input.onBehalfReason?.trim();
  return {
    employeeId: input.employeeId,
    fromAt: `${input.date}T${input.from}`,
    toAt: `${input.date}T${input.to}`,
    reasonId: input.reasonId,
    ...(description ? { description } : {}),
    ...(onBehalf ? { onBehalfReason: onBehalf } : {}),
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
