import type {
  MaintenanceFrequencyOption,
  MaintenancePriority,
  MaintenanceProcedureCatalogEntry,
  MaintenanceSchedule,
  UpdateMaintenanceScheduleRequest,
} from '@enterprise-platform/contracts-maintenance';
import { formatDate } from '@enterprise-platform/shared-ui';
import { startOfDay } from './occurrence-rules';

/**
 * Quy tắc thuần của màn Lịch bảo trì: nói về lịch bằng lời người dùng hiểu, kiểm biểu mẫu tạo/sửa lịch, dựng yêu cầu
 * cập nhật. Không phụ thuộc giao diện nên kiểm thử trực tiếp được. Mọi quy tắc phản ánh đúng việc máy chủ làm
 * (`MaintenanceApplication`, `PostgresMaintenanceStore`); chỗ nào máy chủ không kiểm thì giao diện chặn sớm để khỏi sinh
 * phiếu lỗi lúc scheduler chạy.
 */

export type IntervalUnit = MaintenanceFrequencyOption['intervalUnit'];

export const UNIT_LABEL: Readonly<Record<IntervalUnit, string>> = {
  day: 'ngày',
  week: 'tuần',
  month: 'tháng',
  year: 'năm',
};

/** Năm tần suất dựng sẵn của máy chủ; dùng khi chưa đọc được danh mục trong Cài đặt. */
export const DEFAULT_FREQUENCY_OPTIONS: readonly MaintenanceFrequencyOption[] = [
  { code: 'day', label: 'Ngày', intervalUnit: 'day', intervalCount: 1, sortOrder: 1, isActive: true },
  { code: 'week', label: 'Tuần', intervalUnit: 'week', intervalCount: 1, sortOrder: 2, isActive: true },
  { code: 'month', label: 'Tháng', intervalUnit: 'month', intervalCount: 1, sortOrder: 3, isActive: true },
  { code: 'quarter', label: 'Quý', intervalUnit: 'month', intervalCount: 3, sortOrder: 4, isActive: true },
  { code: 'year', label: 'Năm', intervalUnit: 'year', intervalCount: 1, sortOrder: 5, isActive: true },
];

/** Nhãn mức ưu tiên (có Khẩn cấp của sự cố; ô chọn mức của LỊCH chỉ dùng `MAINTENANCE_SCHEDULE_PRIORITIES`). */
export const PRIORITY_LABEL: Readonly<Record<MaintenancePriority, string>> = {
  Emergency: 'Khẩn cấp',
  High: 'Cao',
  Normal: 'Thường',
  Low: 'Thấp',
};

/** Thứ tự để sắp xếp: gấp lên trước khi sắp giảm dần. */
export const PRIORITY_RANK: Readonly<Record<MaintenancePriority, number>> = { Low: 1, Normal: 2, High: 3, Emergency: 4 };

// ---------------------------------------------------------------------------------------------------------------- Ngày

/** Ngày hôm nay theo giờ máy, dạng `YYYY-MM-DD` (không dùng UTC: buổi sáng ở Việt Nam UTC vẫn còn là hôm qua). */
export function todayLocalISO(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

const MONTH_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** Chuỗi ngày thô của JavaScript (kết quả `Date#toString`) bị cắt cụt: "Sat Nov 28" hoặc "Sat Nov 28 2026". */
const RAW_DATE_STRING = /^[A-Za-z]{3},?\s+([A-Za-z]{3})\s+(\d{1,2})(?:,?\s+(\d{4}))?(?:\s|$)/;

/**
 * Đưa mọi dạng ngày máy chủ có thể trả về (`YYYY-MM-DD`, ISO có giờ, hoặc chuỗi thô "Sat Nov 28" do lỗi cũ ở cột ngày
 * bắt đầu) về `YYYY-MM-DD` theo giờ máy; `undefined` khi không đọc được. Chuỗi thô không có năm thì suy ra năm gần nhất
 * không muộn hơn `reference` (hạn kế tiếp của lịch, hoặc hôm nay).
 */
export function normalizeDayISO(value: string | undefined, reference: Date = new Date()): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (DAY_ONLY.test(text)) return text;
  const raw = RAW_DATE_STRING.exec(text);
  if (raw) {
    const month = MONTH_ABBR.indexOf(raw[1].toLowerCase() as (typeof MONTH_ABBR)[number]);
    const day = Number(raw[2]);
    if (month < 0) return undefined;
    let year = raw[3] ? Number(raw[3]) : reference.getFullYear();
    if (!raw[3] && new Date(year, month, day).getTime() > reference.getTime()) year -= 1;
    const date = new Date(year, month, day);
    return date.getMonth() === month ? todayLocalISO(date) : undefined;
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? undefined : todayLocalISO(date);
}

/** Ngày bắt đầu của lịch theo chuẩn `dd/MM/yyyy`; `—` khi không đọc được. */
export function formatScheduleStart(schedule: Pick<MaintenanceSchedule, 'startDate' | 'nextDueAt'>, now: Date = new Date()): string {
  const due = schedule.nextDueAt ? new Date(schedule.nextDueAt) : undefined;
  const reference = due && !Number.isNaN(due.getTime()) ? due : now;
  return formatDate(normalizeDayISO(schedule.startDate, reference), '—');
}

// ------------------------------------------------------------------------------------------------------------ Tần suất

/** "Mỗi tuần", "Mỗi 3 tháng": chu kỳ lặp của một tần suất bằng lời. */
export function describeCycle(unit: IntervalUnit, count: number): string {
  return count === 1 ? `Mỗi ${UNIT_LABEL[unit]}` : `Mỗi ${count} ${UNIT_LABEL[unit]}`;
}

const DAYS_PER_UNIT: Readonly<Record<IntervalUnit, number>> = { day: 1, week: 7, month: 30, year: 365 };

/** Độ dài chu kỳ xấp xỉ theo ngày: chỉ để sắp xếp "ngắn đến dài". */
export function cycleDays(unit: IntervalUnit, count: number): number {
  return DAYS_PER_UNIT[unit] * count;
}

const VIETNAM_OFFSET_MS = 7 * 3_600_000;

/**
 * Cộng một chu kỳ vào ngày; sao y `addCycle` của máy chủ (`domain/next-due.ts`).
 *  - Tính theo LỊCH GIỜ VIỆT NAM (UTC+7), giữ giờ trong ngày: hạn lưu 00:00 giờ Việt Nam (17:00 UTC hôm trước) không lệch ngày.
 *  - `count` không phải số nguyên dương thì coi là 1. Ngày cộng `count` ngày, tuần cộng `count * 7` ngày (bỏ qua ngày neo).
 *  - Tháng (và đơn vị lạ) cộng `count` tháng, năm cộng `12 * count` tháng, giữ NGÀY NEO `anchorDay` (1 đến 31, mặc định là
 *    ngày của chính `date`): tháng ngắn lấy ngày cuối tháng, tháng sau trở lại ngày neo (31/01 → 28/02 → 31/03 → 30/04);
 *    29/02 sang năm thường thành 28/02 rồi lại 29/02 ở năm nhuận. Không bao giờ tràn sang tháng sau.
 */
export function addCycle(date: Date, unit: IntervalUnit, count: number, anchorDay?: number): Date {
  const step = Number.isInteger(count) && count > 0 ? count : 1;
  const local = new Date(date.getTime() + VIETNAM_OFFSET_MS);
  if (unit === 'day') local.setUTCDate(local.getUTCDate() + step);
  else if (unit === 'week') local.setUTCDate(local.getUTCDate() + step * 7);
  else {
    const months = unit === 'year' ? 12 * step : step;
    const anchor = Number.isInteger(anchorDay) && (anchorDay as number) >= 1 && (anchorDay as number) <= 31 ? (anchorDay as number) : local.getUTCDate();
    const total = local.getUTCFullYear() * 12 + local.getUTCMonth() + months;
    const year = Math.floor(total / 12);
    const month = total - year * 12;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    local.setUTCFullYear(year, month, Math.min(anchor, lastDay));
  }
  return new Date(local.getTime() - VIETNAM_OFFSET_MS);
}

/** 00:00 giờ Việt Nam của một ngày `YYYY-MM-DD` (hạn chuẩn máy chủ lưu). */
const vietnamMidnight = (iso: string) => new Date(Date.parse(`${iso}T00:00:00.000Z`) - VIETNAM_OFFSET_MS);
/** Ngày `YYYY-MM-DD` theo giờ Việt Nam của một mốc thời gian. */
const vietnamDay = (date: Date) => new Date(date.getTime() + VIETNAM_OFFSET_MS).toISOString().slice(0, 10);

/** Ngày neo của chu kỳ tháng/quý/năm: ngày trong tháng của ngày bắt đầu (`YYYY-MM-DD`); `undefined` khi không đọc được. */
export function anchorDayOf(startISO: string | undefined): number | undefined {
  const match = startISO ? /^\d{4}-\d{2}-(\d{2})/.exec(startISO) : null;
  return match ? Number(match[1]) : undefined;
}

/** Vài ngày đến hạn đầu tiên kể từ ngày bắt đầu (kể cả chính ngày bắt đầu), dạng `YYYY-MM-DD`. */
export function upcomingDueDates(
  startISO: string,
  unit: IntervalUnit,
  count: number,
  take = 3,
  anchorDay: number | undefined = anchorDayOf(startISO),
): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startISO)) return [];
  let cursor = vietnamMidnight(startISO);
  if (Number.isNaN(cursor.getTime())) return [];
  const out: string[] = [];
  for (let index = 0; index < take; index += 1) {
    out.push(vietnamDay(cursor));
    cursor = addCycle(cursor, unit, count, anchorDay);
  }
  return out;
}

/**
 * Mốc chu kỳ đầu tiên không sớm hơn `todayISO`, tính từ ngày bắt đầu: máy chủ dời lịch có ngày bắt đầu đã qua tới mốc này
 * và bỏ qua các kỳ đã qua (không sinh phiếu bù). `undefined` khi ngày không hợp lệ.
 */
export function firstDueOnOrAfter(
  startISO: string,
  unit: IntervalUnit,
  count: number,
  todayISO: string,
  anchorDay: number | undefined = anchorDayOf(startISO),
): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startISO) || Number.isNaN(vietnamMidnight(startISO).getTime())) return undefined;
  let cursor = vietnamMidnight(startISO);
  for (let guard = 0; guard < 20_000; guard += 1) {
    const iso = vietnamDay(cursor);
    if (iso >= todayISO) return iso;
    cursor = addCycle(cursor, unit, count, anchorDay);
  }
  return undefined;
}

export interface FrequencyInfo {
  readonly code: string;
  readonly label: string;
  /** "Mỗi 3 tháng"; rỗng khi tần suất không còn trong danh mục. */
  readonly cycle: string;
  readonly cycleDays: number;
  readonly active: boolean;
  readonly known: boolean;
  /** Đơn vị và số kỳ của chu kỳ; vắng khi tần suất không còn trong danh mục. */
  readonly unit?: IntervalUnit;
  readonly count?: number;
}

/**
 * Tra tần suất theo mã, kể cả tần suất đã tắt (lịch cũ vẫn dùng nó) và mã không còn trong danh mục (hiện nguyên mã).
 */
export function makeFrequencyLookup(options: readonly MaintenanceFrequencyOption[]): (code: string) => FrequencyInfo {
  const byCode = new Map<string, MaintenanceFrequencyOption>();
  for (const option of DEFAULT_FREQUENCY_OPTIONS) byCode.set(option.code, option);
  for (const option of options) byCode.set(option.code, option);
  return (code) => {
    const option = byCode.get(code);
    if (!option) return { code, label: code, cycle: '', cycleDays: Number.POSITIVE_INFINITY, active: false, known: false };
    return {
      code,
      label: option.label,
      cycle: describeCycle(option.intervalUnit, option.intervalCount),
      cycleDays: cycleDays(option.intervalUnit, option.intervalCount),
      active: option.isActive,
      known: true,
      unit: option.intervalUnit,
      count: option.intervalCount,
    };
  };
}

// ----------------------------------------------------------------------------------------------------------- Hạn kế tiếp

export type DueTone = 'late' | 'soon' | 'normal' | 'muted';

export interface DueDescription {
  /** Câu ngắn: "Còn 5 ngày", "Ngày mai", "Đã đến hạn từ 2 ngày trước". */
  readonly text: string;
  /** Dòng phụ: ngày cụ thể hoặc lý do chưa tính hạn. */
  readonly detail: string;
  readonly tone: DueTone;
}

/** Hạn sinh phiếu kế tiếp của một lịch, bằng lời. Lịch không chạy thì chưa tính hạn (khi chạy lại máy chủ tính lại). */
export function describeScheduleDue(schedule: MaintenanceSchedule, now: Date = new Date()): DueDescription {
  if (schedule.status === 'paused') {
    return { text: 'Chưa tính hạn', detail: 'Tính lại khi chạy lại lịch', tone: 'muted' };
  }
  if (schedule.status === 'draft') {
    return { text: 'Chưa tính hạn', detail: 'Tính khi kích hoạt lịch', tone: 'muted' };
  }
  const due = schedule.nextDueAt ? new Date(schedule.nextDueAt) : undefined;
  if (!due || Number.isNaN(due.getTime())) return { text: '—', detail: '', tone: 'muted' };
  const dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime();
  const days = Math.round((dueDay - startOfDay(0, now)) / 86_400_000);
  const detail = formatDate(due);
  if (days < 0) return { text: `Đã đến hạn từ ${-days} ngày trước`, detail, tone: 'late' };
  if (days === 0) return { text: 'Hôm nay', detail, tone: 'soon' };
  if (days === 1) return { text: 'Ngày mai', detail, tone: 'soon' };
  return { text: `Còn ${days} ngày`, detail, tone: days <= 7 ? 'soon' : 'normal' };
}

/** Giá trị để sắp xếp cột hạn: lịch đang chạy theo thời điểm đến hạn, lịch không chạy để trống (xếp cuối). */
export function dueSortValue(schedule: MaintenanceSchedule): number | undefined {
  if (schedule.status !== 'active' || !schedule.nextDueAt) return undefined;
  const value = Date.parse(schedule.nextDueAt);
  return Number.isNaN(value) ? undefined : value;
}

/**
 * Hạn mới sau khi bỏ qua kỳ tới: cộng một chu kỳ vào hạn hiện tại (không tính từ hôm nay, để lịch không trôi ngày).
 * `undefined` khi không biết hạn hiện tại.
 */
export function dueAfterSkip(schedule: MaintenanceSchedule, unit: IntervalUnit, count: number): Date | undefined {
  if (!schedule.nextDueAt) return undefined;
  const current = new Date(schedule.nextDueAt);
  if (Number.isNaN(current.getTime())) return undefined;
  return addCycle(current, unit, count, anchorDayOf(normalizeDayISO(schedule.startDate, current)));
}

// ----------------------------------------------------------------------------------------------------------- Quy trình

/**
 * Tình trạng quy trình gắn với lịch:
 *  - `none`: không gắn quy trình, lịch chỉ nhắc việc;
 *  - `ok`: quy trình đang công bố;
 *  - `archived`: quy trình đã ngừng dùng (máy chủ tự tạm dừng lịch đang chạy khi quy trình bị ngừng);
 *  - `missing`: không có trong danh mục (đã xoá, chưa công bố hoặc chưa đồng bộ);
 *  - `module_off`: module Quy trình đang tắt nên máy chủ tạm dừng lịch; bật lại module thì lịch tự chạy lại.
 */
export type ProcedureHealth = 'none' | 'ok' | 'archived' | 'missing' | 'module_off';

export function procedureHealth(
  schedule: Pick<MaintenanceSchedule, 'procedureDefinitionId' | 'status' | 'pausedReason'>,
  catalog: readonly MaintenanceProcedureCatalogEntry[] | undefined,
): ProcedureHealth {
  if (!schedule.procedureDefinitionId) return 'none';
  const entry = (catalog ?? []).find((item) => item.definitionId === schedule.procedureDefinitionId);
  if (!entry) return 'missing';
  if (entry.status !== 'published') return 'archived';
  if (schedule.status === 'paused' && schedule.pausedReason === 'PROCEDURE_ENTITLEMENT_DISABLED') return 'module_off';
  return 'ok';
}

/** Quy trình hỏng mà người dùng sửa được bằng cách chọn lại quy trình. */
export const needsProcedureRepick = (health: ProcedureHealth): boolean => health === 'archived' || health === 'missing';

/** Lịch này có việc cần người dùng chú ý ở phần quy trình (kể cả module Quy trình tắt). */
export const hasProcedureProblem = (health: ProcedureHealth): boolean => health !== 'none' && health !== 'ok';

export function describeProcedureProblem(health: ProcedureHealth): string {
  switch (health) {
    case 'archived':
      return 'Quy trình đã ngừng dùng';
    case 'missing':
      return 'Quy trình không còn trong danh mục (đã xoá hoặc chưa công bố)';
    case 'module_off':
      return 'Module Quy trình đang tắt';
    default:
      return '';
  }
}

/** Câu giải thích vì sao lịch không tạo được phiếu và việc cần làm, cho phần chú thích. */
export function describeProcedureAdvice(health: ProcedureHealth): string {
  switch (health) {
    case 'archived':
    case 'missing':
      return 'Lịch sẽ không tạo được phiếu bên Quy trình cho tới khi chọn lại quy trình đang công bố.';
    case 'module_off':
      return 'Lịch tự chạy lại khi module Quy trình được bật. Nhờ quản trị viên bật module này.';
    default:
      return '';
  }
}

/** Quy trình được chọn mới: chỉ bản đang công bố, kèm giải thích nếu quy trình đang chọn không dùng được. */
export function describeProcedureChoice(
  definitionId: string | undefined,
  catalog: readonly MaintenanceProcedureCatalogEntry[] | undefined,
): string | undefined {
  if (!definitionId) return undefined;
  const entry = (catalog ?? []).find((item) => item.definitionId === definitionId);
  if (!entry) return 'Quy trình này không còn trong danh mục (đã xoá hoặc chưa công bố). Hãy chọn một quy trình đang công bố.';
  if (entry.status !== 'published') return `Quy trình ${entry.code} đã ngừng dùng. Hãy chọn một quy trình đang công bố.`;
  return undefined;
}

// ------------------------------------------------------------------------------------------------------------ Trạng thái

export type StatusTone = 'running' | 'paused' | 'draft';

export interface StatusDescription {
  readonly label: string;
  readonly tone: StatusTone;
  /** Dòng giải thích dưới nhãn (vì sao đang dừng, việc cần làm). */
  readonly note: string;
}

export function describeStatus(schedule: MaintenanceSchedule, health: ProcedureHealth): StatusDescription {
  if (schedule.status === 'active') return { label: 'Đang chạy', tone: 'running', note: '' };
  if (schedule.status === 'draft') {
    return { label: 'Bản nháp', tone: 'draft', note: 'Chưa chạy, chưa sinh phiếu. Bấm Kích hoạt để bắt đầu.' };
  }
  switch (schedule.pausedReason) {
    case 'PROCEDURE_DEFINITION_UNAVAILABLE':
      return {
        label: 'Tạm dừng',
        tone: 'paused',
        note:
          health === 'ok'
            ? 'Tự dừng khi quy trình ngừng dùng. Quy trình đã công bố lại, bạn có thể chạy lại.'
            : 'Tự dừng vì quy trình đã ngừng dùng.',
      };
    case 'PROCEDURE_ENTITLEMENT_DISABLED':
      return { label: 'Tạm dừng', tone: 'paused', note: 'Tự dừng vì module Quy trình đang tắt.' };
    case 'ASSET_DISPOSED':
      return {
        label: 'Tạm dừng',
        tone: 'paused',
        note: 'Thiết bị đã thanh lý nên lịch tự dừng, không sinh phiếu mới. Nếu thiết bị được khôi phục, bạn có thể chạy lại.',
      };
    case 'ASSET_RESTORED':
      return {
        label: 'Tạm dừng',
        tone: 'paused',
        note: 'Thiết bị đã được khôi phục sau thanh lý. Lịch vẫn dừng, bấm Chạy lại nếu cần bảo trì tiếp.',
      };
    case 'MANUAL':
      return { label: 'Tạm dừng', tone: 'paused', note: 'Đã được tạm dừng thủ công.' };
    default:
      return { label: 'Tạm dừng', tone: 'paused', note: '' };
  }
}

// --------------------------------------------------------------------------------------------------------- Tìm và lọc

export function scheduleSearchText(schedule: MaintenanceSchedule, assetName: string | undefined): string {
  return [
    schedule.code,
    schedule.assetCode,
    assetName,
    schedule.title,
    schedule.procedureDefinitionCode,
    schedule.procedureDefinitionName,
    schedule.assigneeName,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' ')
    .toLowerCase();
}

// ----------------------------------------------------------------------------------------------------- Kiểm biểu mẫu tạo

export interface ScheduleDraft {
  readonly assetCode: string;
  readonly frequency: string;
  readonly startDate: string;
  readonly procedureDefinitionId: string;
}

export interface ScheduleFormContext {
  /** Mã các thiết bị chọn được. */
  readonly assetCodes: ReadonlySet<string>;
  /** Tần suất đang bật, chọn được cho lịch mới. */
  readonly activeFrequencies: ReadonlySet<string>;
  readonly frequencyLabel: (code: string) => string;
  readonly schedules: readonly Pick<MaintenanceSchedule, 'assetCode' | 'frequency' | 'status'>[];
  readonly procedureCatalog: readonly MaintenanceProcedureCatalogEntry[] | undefined;
}

export interface ScheduleErrors {
  asset?: string;
  frequency?: string;
  startDate?: string;
  procedure?: string;
}

/** Lịch đã có của thiết bị cho đúng tần suất đó: máy chủ chỉ cho MỘT lịch cho mỗi cặp thiết bị và tần suất. */
export function findDuplicateSchedule(
  schedules: ScheduleFormContext['schedules'],
  assetCode: string,
  frequency: string,
): ScheduleFormContext['schedules'][number] | undefined {
  return schedules.find((item) => item.assetCode === assetCode && item.frequency === frequency);
}

export function validateScheduleDraft(draft: ScheduleDraft, context: ScheduleFormContext): ScheduleErrors {
  const errors: ScheduleErrors = {};
  const code = draft.assetCode.trim();
  if (!code) errors.asset = 'Chọn thiết bị cần bảo trì.';
  else if (!context.assetCodes.has(code)) errors.asset = `Không có thiết bị mã “${code}” trong Kho.`;

  if (!draft.frequency || !context.activeFrequencies.has(draft.frequency)) {
    errors.frequency = 'Chọn tần suất bảo trì.';
  } else if (code) {
    const duplicate = findDuplicateSchedule(context.schedules, code, draft.frequency);
    if (duplicate) {
      const label = context.frequencyLabel(draft.frequency);
      errors.frequency =
        duplicate.status === 'active'
          ? `Thiết bị này đã có lịch “${label}” đang chạy. Hãy sửa lịch đó thay vì tạo thêm.`
          : duplicate.status === 'paused'
            ? `Thiết bị này đã có lịch “${label}” đang tạm dừng. Hãy bấm Chạy lại ở lịch đó thay vì tạo thêm.`
            : `Thiết bị này đã có lịch “${label}” ở dạng bản nháp. Hãy kích hoạt lịch đó thay vì tạo thêm.`;
    }
  }

  if (!draft.startDate) errors.startDate = 'Chọn ngày bắt đầu.';
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.startDate) || Number.isNaN(Date.parse(draft.startDate))) {
    errors.startDate = 'Ngày bắt đầu không hợp lệ.';
  }

  const procedureProblem = describeProcedureChoice(draft.procedureDefinitionId || undefined, context.procedureCatalog);
  if (procedureProblem) errors.procedure = procedureProblem;
  return errors;
}

export const hasErrors = (errors: object): boolean => Object.keys(errors).length > 0;

// ------------------------------------------------------------------------------------------------------- Sửa / chọn lại

export interface ScheduleEditDraft {
  readonly priority: MaintenancePriority;
  readonly procedureDefinitionId: string;
  readonly assigneeId: string;
  /** Chạy lại lịch (đang tạm dừng hoặc nháp) ngay sau khi lưu. */
  readonly resume: boolean;
}

/**
 * Yêu cầu cập nhật chỉ chứa phần thật sự đổi (máy chủ giữ nguyên khoá vắng mặt). Người phụ trách: `null` là bỏ, vắng là
 * giữ. Bật lại lịch và đổi quy trình đi chung MỘT yêu cầu để lịch không có lúc chạy với quy trình hỏng.
 */
export function buildSchedulePatch(
  schedule: MaintenanceSchedule,
  draft: ScheduleEditDraft,
  memberName: (userId: string) => string | undefined,
): UpdateMaintenanceScheduleRequest {
  const patch: { -readonly [K in keyof UpdateMaintenanceScheduleRequest]: UpdateMaintenanceScheduleRequest[K] } = {};
  if (draft.priority !== schedule.priority) patch.priority = draft.priority;
  const procedure = draft.procedureDefinitionId || undefined;
  if (procedure !== (schedule.procedureDefinitionId || undefined)) patch.procedureDefinitionId = procedure ?? null;
  const assignee = draft.assigneeId || undefined;
  if (assignee !== (schedule.assigneeId || undefined)) {
    patch.assigneeId = assignee ?? null;
    patch.assigneeName = assignee ? (memberName(assignee) ?? null) : null;
  }
  if (draft.resume && schedule.status !== 'active') patch.status = 'active';
  return patch;
}

/** Số lịch (mọi trạng thái) đang dùng từng mã tần suất. */
export function usageByFrequency(schedules: readonly Pick<MaintenanceSchedule, 'frequency'>[]): Map<string, number> {
  const usage = new Map<string, number>();
  for (const schedule of schedules) usage.set(schedule.frequency, (usage.get(schedule.frequency) ?? 0) + 1);
  return usage;
}
