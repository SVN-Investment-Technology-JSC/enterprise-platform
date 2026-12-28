import type { MaintenanceOccurrence, MaintenanceSchedule } from '@enterprise-platform/contracts-maintenance';
import {
  daysUntilDue,
  describeCompletion,
  dueTime,
  isAssignedTo,
  isOpenOccurrence,
  isProcedureRejected,
  startOfDay,
} from './occurrence-rules';

/**
 * Phần tính toán của trang Tổng quan, tách khỏi giao diện để kiểm bằng test: nhóm việc theo mức khẩn cấp, lịch 7 ngày,
 * thiết bị cần chú ý, tỷ lệ đúng hạn, số phiếu hoàn thành theo tuần.
 */

// ---------------------------------------------------------------- Danh sách việc cần làm

export type WorkTab = 'all' | 'preventive' | 'incident' | 'mine';

export const WORK_TABS: readonly { readonly id: WorkTab; readonly label: string }[] = [
  { id: 'all', label: 'Tất cả' },
  { id: 'preventive', label: 'Bảo trì định kỳ' },
  { id: 'incident', label: 'Sự cố' },
  { id: 'mine', label: 'Của tôi' },
];

/** Phiếu chưa đóng thuộc một tab. */
export function filterForTab(occurrences: readonly MaintenanceOccurrence[], tab: WorkTab, userId: string): MaintenanceOccurrence[] {
  return occurrences.filter((item) => {
    if (!isOpenOccurrence(item)) return false;
    if (tab === 'preventive') return item.kind === 'preventive';
    if (tab === 'incident') return item.kind === 'incident';
    if (tab === 'mine') return isAssignedTo(item, userId);
    return true;
  });
}

export function countByTab(occurrences: readonly MaintenanceOccurrence[], userId: string): Record<WorkTab, number> {
  return {
    all: filterForTab(occurrences, 'all', userId).length,
    preventive: filterForTab(occurrences, 'preventive', userId).length,
    incident: filterForTab(occurrences, 'incident', userId).length,
    mine: filterForTab(occurrences, 'mine', userId).length,
  };
}

/** `attention`: hồ sơ Quy trình bị từ chối, phiếu mở lại chờ người bảo trì sửa và gửi lại; luôn lên đầu. */
export type UrgencyKey = 'attention' | 'overdue' | 'today' | 'week' | 'later';

export const URGENCY_LABEL: Readonly<Record<UrgencyKey, string>> = {
  attention: 'Cần xử lý',
  overdue: 'Quá hạn',
  today: 'Hôm nay',
  week: '7 ngày tới',
  later: 'Về sau',
};

const URGENCY_ORDER: readonly UrgencyKey[] = ['attention', 'overdue', 'today', 'week', 'later'];

export function urgencyOf(occurrence: MaintenanceOccurrence, now: Date = new Date()): UrgencyKey {
  if (isProcedureRejected(occurrence)) return 'attention';
  const days = daysUntilDue(occurrence, now);
  if (days === null) return 'later';
  if (days < 0) return 'overdue';
  if (days === 0) return 'today';
  return days <= 7 ? 'week' : 'later';
}

const PRIORITY_RANK = { Emergency: 0, High: 1, Normal: 2, Low: 3 } as const;

export interface WorkGroup {
  readonly key: UrgencyKey;
  readonly label: string;
  readonly items: readonly MaintenanceOccurrence[];
}

/** Gom theo mức khẩn cấp (nhóm trống bỏ đi); trong nhóm: ưu tiên cao trước, rồi hạn gần trước. */
export function groupByUrgency(items: readonly MaintenanceOccurrence[], now: Date = new Date()): WorkGroup[] {
  const buckets = new Map<UrgencyKey, MaintenanceOccurrence[]>();
  for (const item of items) {
    const key = urgencyOf(item, now);
    buckets.set(key, [...(buckets.get(key) ?? []), item]);
  }
  return URGENCY_ORDER.filter((key) => buckets.has(key)).map((key) => ({
    key,
    label: URGENCY_LABEL[key],
    items: [...(buckets.get(key) ?? [])].sort(
      (left, right) => (PRIORITY_RANK[left.priority] ?? 1) - (PRIORITY_RANK[right.priority] ?? 1) || dueTime(left) - dueTime(right),
    ),
  }));
}

// ---------------------------------------------------------------- Lịch 7 ngày tới

/** Lịch đang chạy mà hạn kế tiếp rơi vào `days` ngày kể từ hôm nay (kể cả hôm nay), gần nhất trước. */
export function upcomingSchedules(schedules: readonly MaintenanceSchedule[], now: Date = new Date(), days = 7): MaintenanceSchedule[] {
  const from = startOfDay(0, now);
  const to = startOfDay(days, now);
  return schedules
    .filter((schedule) => {
      if (schedule.status !== 'active' || !schedule.nextDueAt) return false;
      const due = Date.parse(schedule.nextDueAt);
      return !Number.isNaN(due) && due >= from && due < to;
    })
    .sort((left, right) => Date.parse(left.nextDueAt ?? '') - Date.parse(right.nextDueAt ?? ''));
}

// ---------------------------------------------------------------- So với kỳ trước, xu hướng

export interface PeriodStats {
  readonly days: number;
  readonly completed: number;
  readonly prevCompleted: number;
  readonly newIncidents: number;
  readonly prevNewIncidents: number;
  readonly onTimePercent: number | null;
  readonly prevOnTimePercent: number | null;
  readonly onTimeTotal: number;
}

function inWindow(value: string | undefined, from: number, to: number): boolean {
  if (!value) return false;
  const time = Date.parse(value);
  return !Number.isNaN(time) && time >= from && time < to;
}

function onTimeIn(occurrences: readonly MaintenanceOccurrence[], from: number, to: number): { total: number; percent: number | null } {
  let total = 0;
  let onTime = 0;
  for (const item of occurrences) {
    if (item.status !== 'completed' || !inWindow(item.completedAt, from, to)) continue;
    total += 1;
    if (!describeCompletion(item).late) onTime += 1;
  }
  return { total, percent: total === 0 ? null : Math.round((onTime / total) * 100) };
}

/**
 * Số liệu của kỳ `days` ngày gần nhất và của kỳ liền trước (cùng độ dài) để so sánh: phiếu hoàn thành, sự cố mới ghi
 * nhận, tỷ lệ đúng hạn. Số phiếu quá hạn không có kỳ trước vì đó là ảnh chụp tại thời điểm xem, không phải số đếm.
 */
export function periodStats(occurrences: readonly MaintenanceOccurrence[], now: Date = new Date(), days = 30): PeriodStats {
  const end = startOfDay(1, now);
  const start = startOfDay(1 - days, now);
  const prevStart = startOfDay(1 - 2 * days, now);
  const count = (pick: (item: MaintenanceOccurrence) => string | undefined, filter: (item: MaintenanceOccurrence) => boolean, from: number, to: number) =>
    occurrences.filter((item) => filter(item) && inWindow(pick(item), from, to)).length;
  const completedOf = (item: MaintenanceOccurrence) => item.status === 'completed';
  const incidentOf = (item: MaintenanceOccurrence) => item.kind === 'incident';
  const current = onTimeIn(occurrences, start, end);
  return {
    days,
    completed: count((item) => item.completedAt, completedOf, start, end),
    prevCompleted: count((item) => item.completedAt, completedOf, prevStart, start),
    newIncidents: count((item) => item.createdAt, incidentOf, start, end),
    prevNewIncidents: count((item) => item.createdAt, incidentOf, prevStart, start),
    onTimePercent: current.percent,
    prevOnTimePercent: onTimeIn(occurrences, prevStart, start).percent,
    onTimeTotal: current.total,
  };
}
