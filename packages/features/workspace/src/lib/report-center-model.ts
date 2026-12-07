import {
  REPORT_AUDIENCES,
  type ReportAudience,
  type ReportCell,
  type ReportCenterCatalogItem,
  type ReportCenterKey,
  type ReportCenterParams,
  type ReportColumn,
  type ReportRow,
} from '@enterprise-platform/contracts-workspace';
import { rawCell } from './report-center-format';

/** Nhóm báo cáo theo đối tượng, giữ thứ tự nhân viên → quản lý → lãnh đạo; nhóm rỗng bị bỏ. */
export function groupByAudience(items: readonly ReportCenterCatalogItem[]): { audience: ReportAudience; items: ReportCenterCatalogItem[] }[] {
  return REPORT_AUDIENCES.map((audience) => ({ audience, items: items.filter((item) => item.audience === audience) })).filter((group) => group.items.length > 0);
}

/* ------------------------------------------------------------------ kỳ chọn nhanh */

export const REPORT_PERIOD_PRESETS = ['week', 'month', 'lastMonth', 'quarter', 'year', 'custom'] as const;
export type CenterPeriodPreset = (typeof REPORT_PERIOD_PRESETS)[number] | 'all';

export const CENTER_PERIOD_LABELS: Readonly<Record<CenterPeriodPreset, string>> = {
  all: 'Tất cả',
  week: 'Tuần này',
  month: 'Tháng này',
  lastMonth: 'Tháng trước',
  quarter: 'Quý này',
  year: 'Năm nay',
  custom: 'Tuỳ chọn',
};

const pad = (value: number) => String(value).padStart(2, '0');
const key = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** Ngày đầu và cuối (`YYYY-MM-DD`, giờ máy người dùng) của kỳ chọn nhanh chứa `today`; tuần bắt đầu thứ Hai. */
export function centerPeriodRange(preset: Exclude<CenterPeriodPreset, 'all' | 'custom'>, today: Date = new Date()): { from: string; to: string } {
  const year = today.getFullYear();
  const month = today.getMonth();
  switch (preset) {
    case 'week': {
      const monday = new Date(year, month, today.getDate() - ((today.getDay() + 6) % 7));
      // Chủ nhật = thứ Hai + 6 ngày, tính từ chính thứ Hai (tuần có thể vắt qua cuối tháng).
      return { from: key(monday), to: key(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6)) };
    }
    case 'month':
      return { from: key(new Date(year, month, 1)), to: key(new Date(year, month + 1, 0)) };
    case 'lastMonth':
      return { from: key(new Date(year, month - 1, 1)), to: key(new Date(year, month, 0)) };
    case 'quarter': {
      const first = month - (month % 3);
      return { from: key(new Date(year, first, 1)), to: key(new Date(year, first + 3, 0)) };
    }
    case 'year':
      return { from: `${year}-01-01`, to: `${year}-12-31` };
  }
}

/** Kỳ mặc định khi mở từng báo cáo. */
export const DEFAULT_PERIOD: Readonly<Partial<Record<ReportCenterKey, CenterPeriodPreset>>> = {
  'my-tasks': 'all',
  'my-progress-log': 'month',
  'member-progress': 'month',
  'overdue-upcoming': 'all',
  'revenue-collection': 'year',
};

/** Tham số gửi server từ trạng thái form. */
export interface ReportFormState {
  readonly preset: CenterPeriodPreset;
  readonly customFrom: string;
  readonly customTo: string;
  readonly projectId: string;
  readonly projectIds: readonly string[];
  readonly unitIds: readonly string[];
  readonly userId: string;
  readonly statuses: readonly string[];
  readonly taskStatuses: readonly string[];
  readonly groups: readonly string[];
  readonly customerIds: readonly string[];
  readonly granularity: string;
}

export function emptyForm(reportKey: ReportCenterKey, today: Date = new Date()): ReportFormState {
  const preset = DEFAULT_PERIOD[reportKey] ?? 'all';
  const month = centerPeriodRange('month', today);
  return {
    preset,
    customFrom: month.from,
    customTo: month.to,
    projectId: '',
    projectIds: [],
    unitIds: [],
    userId: '',
    statuses: [],
    taskStatuses: [],
    groups: [],
    customerIds: [],
    granularity: 'month',
  };
}

export function formToParams(form: ReportFormState, today: Date = new Date()): ReportCenterParams {
  const range = form.preset === 'all' ? undefined : form.preset === 'custom' ? { from: form.customFrom, to: form.customTo } : centerPeriodRange(form.preset, today);
  const list = (values: readonly string[]) => (values.length > 0 ? values.join(',') : undefined);
  return {
    ...(range?.from ? { from: range.from } : {}),
    ...(range?.to ? { to: range.to } : {}),
    ...(form.projectId ? { projectId: form.projectId } : {}),
    ...(list(form.projectIds) ? { projectIds: list(form.projectIds) } : {}),
    ...(list(form.unitIds) ? { unitIds: list(form.unitIds) } : {}),
    ...(form.userId ? { userId: form.userId } : {}),
    ...(list(form.statuses) ? { statuses: list(form.statuses) } : {}),
    ...(list(form.taskStatuses) ? { taskStatuses: list(form.taskStatuses) } : {}),
    ...(list(form.groups) ? { groups: list(form.groups) } : {}),
    ...(list(form.customerIds) ? { customerIds: list(form.customerIds) } : {}),
    ...(form.granularity ? { granularity: form.granularity } : {}),
  };
}

/** Báo cáo đã đủ tham số bắt buộc để chạy chưa. */
export function missingRequired(item: ReportCenterCatalogItem, form: ReportFormState): string | undefined {
  if (item.required.includes('project') && !form.projectId) return 'Hãy chọn dự án cần báo cáo.';
  if (form.preset === 'custom' && form.customFrom && form.customTo && form.customTo < form.customFrom) return 'Đến ngày phải sau hoặc bằng Từ ngày.';
  return undefined;
}

/* ------------------------------------------------------------------ sắp xếp bảng */

export type SortDirection = 'asc' | 'desc';

function sortValue(cell: ReportCell | undefined, column: ReportColumn): string | number {
  const value = rawCell(cell);
  if (value === null) return Number.NEGATIVE_INFINITY;
  if (typeof value === 'number') return value;
  return column.format === 'date' || column.format === 'datetime' ? value : value.toLocaleLowerCase('vi');
}

/** Sắp một bảng theo cột: số theo giá trị, ngày theo thứ tự thời gian, chữ theo bảng chữ cái tiếng Việt; ô trống luôn xuống cuối. */
export function sortReportRows(rows: readonly ReportRow[], column: ReportColumn, direction: SortDirection): ReportRow[] {
  const sign = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = sortValue(a[column.key], column);
    const right = sortValue(b[column.key], column);
    const leftEmpty = left === Number.NEGATIVE_INFINITY;
    const rightEmpty = right === Number.NEGATIVE_INFINITY;
    if (leftEmpty || rightEmpty) return leftEmpty === rightEmpty ? 0 : leftEmpty ? 1 : -1;
    if (typeof left === 'number' && typeof right === 'number') return (left - right) * sign;
    return String(left).localeCompare(String(right), 'vi') * sign;
  });
}

/** Tải tệp về máy từ một Blob (tên tệp do server đặt). */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
