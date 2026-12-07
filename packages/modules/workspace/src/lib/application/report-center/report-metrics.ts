import type { ReportTone } from '@enterprise-platform/contracts-workspace';
import type { Day, RcProject, RcWorkItem } from './report-center.port.js';

/**
 * Phép tính chỉ số của Trung tâm báo cáo: hàm thuần, không đụng CSDL, để kiểm thử đủ ca. Cùng định nghĩa với các màn đang có
 * (`report.projectProgress`, `workload`, `overdue`): việc "đóng" là `done` hoặc `cancelled`; việc "quá hạn" là việc chưa đóng có
 * hạn (`planned_end`) trước hôm nay; đếm mọi loại mục (giai đoạn, việc, mốc) như các màn đó.
 */

export const MS_PER_DAY = 86_400_000;

/** Việc tính vào "đã xong" của tiến độ: hoàn thành. Việc huỷ không tính vào tử số lẫn mẫu số của tỷ lệ hoàn thành. */
export const isClosed = (status: string): boolean => status === 'done' || status === 'cancelled';
export const isOpen = (status: string): boolean => !isClosed(status);

export function dayNumber(day: Day): number {
  return Math.floor(Date.parse(`${day.slice(0, 10)}T00:00:00Z`) / MS_PER_DAY);
}

export const daysBetween = (from: Day, to: Day): number => dayNumber(to) - dayNumber(from);

export function addDays(day: Day, amount: number): Day {
  return new Date((dayNumber(day) + amount) * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Số ngày trễ của một việc (0 nếu chưa trễ hay đã đóng hay không có hạn). */
export function daysLate(item: Pick<RcWorkItem, 'status' | 'plannedEnd'>, today: Day): number {
  if (isClosed(item.status) || !item.plannedEnd) return 0;
  return Math.max(0, daysBetween(item.plannedEnd, today));
}

export const isOverdue = (item: Pick<RcWorkItem, 'status' | 'plannedEnd'>, today: Day): boolean => daysLate(item, today) > 0;

/** Việc chưa đóng có hạn trong `[hôm nay, hôm nay + horizon]`. */
export function isDueSoon(item: Pick<RcWorkItem, 'status' | 'plannedEnd'>, today: Day, horizonDays: number): boolean {
  if (isClosed(item.status) || !item.plannedEnd) return false;
  const left = daysBetween(today, item.plannedEnd);
  return left >= 0 && left <= horizonDays;
}

/**
 * Tiến độ kế hoạch theo thời gian (0–100): tỷ lệ thời gian đã trôi giữa ngày bắt đầu và kết thúc của dự án. `undefined` khi thiếu
 * ngày; chưa tới ngày bắt đầu là 0, quá ngày kết thúc là 100.
 */
export function plannedPercent(start: Day | null, end: Day | null, today: Day): number | undefined {
  if (!start || !end) return undefined;
  const total = daysBetween(start, end);
  if (total <= 0) return today >= end ? 100 : 0;
  const elapsed = daysBetween(start, today);
  return Math.round(Math.min(100, Math.max(0, (elapsed / total) * 100)));
}

export interface ItemStats {
  readonly total: number;
  readonly open: number;
  readonly closed: number;
  readonly done: number;
  readonly cancelled: number;
  readonly overdue: number;
  readonly dueSoon: number;
  readonly blocked: number;
  readonly inProgress: number;
  readonly estimateHours: number;
  /** Trung bình % hoàn thành của các việc chưa đóng. */
  readonly openAveragePercent: number;
  /** % hoàn thành của các việc không huỷ (việc xong = 100). */
  readonly completionPercent: number;
}

export function itemStats(items: readonly RcWorkItem[], today: Day, soonDays = 7): ItemStats {
  let done = 0;
  let cancelled = 0;
  let overdue = 0;
  let dueSoon = 0;
  let blocked = 0;
  let inProgress = 0;
  let hours = 0;
  let openPercent = 0;
  let open = 0;
  let percentSum = 0;
  let counted = 0;
  for (const item of items) {
    if (item.status === 'cancelled') {
      cancelled += 1;
      continue;
    }
    counted += 1;
    percentSum += item.status === 'done' ? 100 : item.progressPercent;
    if (item.status === 'done') {
      done += 1;
      continue;
    }
    open += 1;
    openPercent += item.progressPercent;
    hours += item.estimateHours ?? 0;
    if (isOverdue(item, today)) overdue += 1;
    if (isDueSoon(item, today, soonDays)) dueSoon += 1;
    if (item.status === 'blocked') blocked += 1;
    if (item.status === 'in_progress') inProgress += 1;
  }
  return {
    total: items.length,
    open,
    closed: done + cancelled,
    done,
    cancelled,
    overdue,
    dueSoon,
    blocked,
    inProgress,
    estimateHours: Math.round(hours * 10) / 10,
    openAveragePercent: open > 0 ? Math.round(openPercent / open) : 0,
    completionPercent: counted > 0 ? Math.round(percentSum / counted) : 0,
  };
}

/* ------------------------------------------------------------------ sức khoẻ dự án (RAG) */

export type HealthState = 'good' | 'warn' | 'bad' | 'muted';

export interface HealthInput {
  readonly project: Pick<RcProject, 'status' | 'startDate' | 'endDate' | 'progressPercent' | 'budget'>;
  readonly stats: ItemStats;
  readonly today: Day;
  /** Chi phí dự kiến và ngân sách; chỉ truyền khi người xem được xem tài chính của dự án. */
  readonly forecastCost?: number;
  readonly actualCost?: number;
}

export interface Health {
  readonly state: HealthState;
  readonly label: string;
  /** Vì sao (mỗi lý do một câu ngắn), để bảng xếp hạng giải thích được màu. */
  readonly reasons: readonly string[];
  readonly planned: number | undefined;
  /** Tiến độ thực trừ kế hoạch theo thời gian (điểm phần trăm); âm là chậm. */
  readonly variance: number | undefined;
  /** Điểm xếp hạng: càng cao càng đáng lo (dùng để sắp xếp). */
  readonly score: number;
}

export const HEALTH_LABELS: Readonly<Record<HealthState, string>> = {
  good: 'Tốt',
  warn: 'Cần chú ý',
  bad: 'Nguy cơ',
  muted: 'Chưa bắt đầu',
};

/**
 * Ngưỡng (ghi rõ để người đọc báo cáo kiểm được):
 * - Nguy cơ (đỏ): dự án đang chạy đã quá ngày kết thúc; hoặc chậm hơn kế hoạch từ 25 điểm trở lên; hoặc ≥ 30% việc mở bị quá hạn
 *   (tối thiểu 3 việc); hoặc chi phí dự kiến vượt ngân sách trên 10%.
 * - Cần chú ý (vàng): chậm hơn kế hoạch từ 10 điểm; hoặc có việc quá hạn; hoặc có việc vướng mắc; hoặc đã chi ≥ 90% ngân sách.
 * - Tốt (xanh): còn lại. Dự án hoàn thành luôn xanh; chưa bắt đầu / tạm dừng xám / vàng.
 */
export function healthOf(input: HealthInput): Health {
  const { project, stats, today } = input;
  const planned = plannedPercent(project.startDate, project.endDate, today);
  const progress = project.status === 'completed' ? 100 : project.progressPercent;
  const variance = planned === undefined ? undefined : progress - planned;

  if (project.status === 'completed') return { state: 'good', label: 'Hoàn thành', reasons: [], planned, variance, score: 0 };
  if (project.status === 'cancelled') return { state: 'muted', label: 'Đã huỷ', reasons: [], planned, variance, score: 0 };
  if (project.status === 'planning') return { state: 'muted', label: HEALTH_LABELS.muted, reasons: ['Dự án đang lập kế hoạch.'], planned, variance, score: 0 };

  const red: string[] = [];
  const amber: string[] = [];
  if (project.endDate && project.endDate < today) red.push(`Đã quá ngày kết thúc ${daysBetween(project.endDate, today)} ngày mà chưa hoàn thành.`);
  if (variance !== undefined && variance <= -25) red.push(`Chậm kế hoạch ${Math.abs(variance)} điểm (thực tế ${progress}%, kế hoạch ${planned}%).`);
  else if (variance !== undefined && variance <= -10) amber.push(`Chậm kế hoạch ${Math.abs(variance)} điểm.`);
  if (stats.overdue >= 3 && stats.open > 0 && stats.overdue / stats.open >= 0.3) red.push(`${stats.overdue}/${stats.open} việc đang mở đã quá hạn.`);
  else if (stats.overdue > 0) amber.push(`${stats.overdue} việc quá hạn.`);
  if (stats.blocked > 0) amber.push(`${stats.blocked} việc vướng mắc.`);

  const budget = project.budget ?? undefined;
  if (budget && budget > 0) {
    if (input.forecastCost !== undefined && input.forecastCost > budget * 1.1) red.push('Chi phí dự kiến vượt ngân sách trên 10%.');
    else if (input.actualCost !== undefined && input.actualCost >= budget * 0.9) amber.push('Đã chi từ 90% ngân sách.');
  }

  if (red.length > 0) return { state: 'bad', label: HEALTH_LABELS.bad, reasons: [...red, ...amber], planned, variance, score: 100 + red.length * 10 + amber.length + Math.max(0, -(variance ?? 0)) / 10 };
  if (amber.length > 0) return { state: 'warn', label: HEALTH_LABELS.warn, reasons: amber, planned, variance, score: 50 + amber.length * 5 + Math.max(0, -(variance ?? 0)) / 10 };
  return { state: 'good', label: HEALTH_LABELS.good, reasons: [], planned, variance, score: Math.max(0, -(variance ?? 0)) / 10 };
}

/* ------------------------------------------------------------------ tiền */

export interface MoneyFigures {
  readonly contractValue: number | null;
  readonly collected: number | null;
  readonly receivable: number | null;
  readonly budget: number | null;
  readonly committed: number;
  readonly actualCost: number;
  readonly forecastCost: number;
  readonly profit: number | null;
  readonly margin: number | null;
}

/**
 * Số liệu tiền của một dự án. `collected` (đã thu) lấy từ phiếu thu đã ghi sổ của Tài chính; chưa đọc được (module tắt, không đủ
 * quyền) thì `null`, và công nợ phải thu cũng `null` — không đoán.
 */
export function moneyOf(
  inputs: { contractValue: number | null; budget: number | null; committedCost: number; forecastCostOverride: number | null; actualCost: number; remainingEstimate: number },
  collected: number | null,
): MoneyFigures {
  const forecast = inputs.forecastCostOverride ?? inputs.actualCost + inputs.committedCost + inputs.remainingEstimate;
  const profit = inputs.contractValue === null ? null : round2(inputs.contractValue - forecast);
  return {
    contractValue: inputs.contractValue,
    collected,
    receivable: inputs.contractValue === null || collected === null ? null : round2(Math.max(0, inputs.contractValue - collected)),
    budget: inputs.budget,
    committed: round2(inputs.committedCost),
    actualCost: round2(inputs.actualCost),
    forecastCost: round2(forecast),
    profit,
    margin: profit === null || !inputs.contractValue ? null : Math.round((profit / inputs.contractValue) * 1000) / 10,
  };
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/* ------------------------------------------------------------------ nhóm theo tuần, kỳ */

export type WeekBucket = 'overdue' | 'thisWeek' | 'nextWeek' | 'week2' | 'week3' | 'later' | 'noDate';

export const WEEK_BUCKET_LABELS: Readonly<Record<WeekBucket, string>> = {
  overdue: 'Quá hạn',
  thisWeek: 'Tuần này',
  nextWeek: 'Tuần sau',
  week2: 'Sau 2 tuần',
  week3: 'Sau 3 tuần',
  later: 'Muộn hơn',
  noDate: 'Chưa có hạn',
};
export const WEEK_BUCKETS: readonly WeekBucket[] = ['overdue', 'thisWeek', 'nextWeek', 'week2', 'week3', 'later', 'noDate'];

/** Thứ Hai của tuần chứa `day`. */
export function mondayOf(day: Day): Day {
  const weekday = (dayNumber(day) + 3) % 7; // 1970-01-01 là thứ Năm → thứ Hai = 0
  return addDays(day, -weekday);
}

export function weekBucketOf(plannedEnd: Day | null, today: Day): WeekBucket {
  if (!plannedEnd) return 'noDate';
  if (plannedEnd < today) return 'overdue';
  const monday = mondayOf(today);
  const weeks = Math.floor(daysBetween(monday, plannedEnd) / 7);
  return weeks <= 0 ? 'thisWeek' : weeks === 1 ? 'nextWeek' : weeks === 2 ? 'week2' : weeks === 3 ? 'week3' : 'later';
}

export interface PeriodSlot {
  readonly key: string;
  readonly label: string;
  readonly from: Day;
  readonly to: Day;
}

/** Chia `[from, to]` thành các kỳ tháng / quý / năm (kỳ đầu và cuối cắt theo khoảng). */
export function periodSlots(from: Day, to: Day, granularity: 'month' | 'quarter' | 'year'): PeriodSlot[] {
  const slots: PeriodSlot[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  const step = granularity === 'month' ? 1 : granularity === 'quarter' ? 3 : 12;
  if (granularity === 'quarter') month = Math.floor((month - 1) / 3) * 3 + 1;
  if (granularity === 'year') month = 1;
  const pad = (value: number) => String(value).padStart(2, '0');
  for (let guard = 0; guard < 240; guard++) {
    const start = `${year}-${pad(month)}-01`;
    if (start > to) break;
    const endMonth = month + step - 1;
    const endYear = year + Math.floor((endMonth - 1) / 12);
    const endMonthNorm = ((endMonth - 1) % 12) + 1;
    const lastDay = new Date(Date.UTC(endYear, endMonthNorm, 0)).getUTCDate();
    const end = `${endYear}-${pad(endMonthNorm)}-${pad(lastDay)}`;
    const label =
      granularity === 'month' ? `${pad(month)}/${year}` : granularity === 'quarter' ? `Quý ${Math.floor((month - 1) / 3) + 1}/${year}` : `Năm ${year}`;
    slots.push({ key: start, label, from: start < from ? from : start, to: end > to ? to : end });
    month += step;
    if (month > 12) {
      year += Math.floor((month - 1) / 12);
      month = ((month - 1) % 12) + 1;
    }
  }
  return slots;
}

/* ------------------------------------------------------------------ màu nghĩa */

export function workItemTone(status: string): ReportTone {
  switch (status) {
    case 'done':
      return 'good';
    case 'in_progress':
      return 'info';
    case 'review':
      return 'warn';
    case 'blocked':
      return 'bad';
    default:
      return 'muted';
  }
}

export function projectTone(status: string): ReportTone {
  switch (status) {
    case 'active':
      return 'info';
    case 'completed':
      return 'good';
    case 'on_hold':
      return 'warn';
    default:
      return 'muted';
  }
}

export function priorityTone(priority: string): ReportTone {
  switch (priority) {
    case 'urgent':
      return 'bad';
    case 'high':
      return 'warn';
    case 'low':
      return 'muted';
    default:
      return 'default';
  }
}

/** Tiến độ so với kế hoạch: màu của số "tiến độ". */
export function progressTone(variance: number | undefined): ReportTone {
  if (variance === undefined) return 'default';
  if (variance <= -25) return 'bad';
  if (variance <= -10) return 'warn';
  return 'good';
}

export function healthTone(state: HealthState): ReportTone {
  return state;
}

/** Trạng thái hồ sơ Quy trình (bản lưu đệm) → màu. */
export function procedureTone(status: string | null): ReportTone {
  const value = (status ?? '').toLowerCase();
  if (['completed', 'approved', 'done'].includes(value)) return 'good';
  if (['rejected', 'cancelled', 'failed', 'reversed'].includes(value)) return 'bad';
  if (['running', 'pending', 'in_progress', 'active', 'waiting'].includes(value)) return 'warn';
  return 'muted';
}

export const PROCEDURE_STATUS_LABELS: Readonly<Record<string, string>> = {
  completed: 'Hoàn tất',
  approved: 'Đã duyệt',
  done: 'Hoàn tất',
  rejected: 'Bị từ chối',
  reversed: 'Huỷ hiệu lực',
  cancelled: 'Đã huỷ',
  failed: 'Thất bại',
  running: 'Đang chạy',
  pending: 'Chờ xử lý',
  in_progress: 'Đang xử lý',
  active: 'Đang chạy',
  waiting: 'Đang chờ',
  draft: 'Nháp',
};
