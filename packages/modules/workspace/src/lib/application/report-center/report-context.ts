import {
  REPORT_AUDIENCE_LABELS,
  type ReportAudience,
  type ReportBlock,
  type ReportCenterKey,
  type ReportDocument,
  type ReportTone,
} from '@enterprise-platform/contracts-workspace';
import type { FinanceInputs } from '../../domain/finance.rules.js';
import type {
  Day,
  ExtrasResult,
  ProjectMaterialIssue,
  ProjectVoucherSummary,
  RcActivity,
  RcContract,
  RcDocumentStat,
  RcMember,
  RcProcedureRef,
  RcProgressReport,
  RcProject,
  RcRelatedObject,
  RcStandaloneTask,
  RcWorkItem,
} from './report-center.port.js';
import { itemStats, type ItemStats } from './report-metrics.js';

/** Tham số đã chuẩn hoá (ngày đúng định dạng, danh sách đã tách). */
export interface ParsedParams {
  readonly from?: Day;
  readonly to?: Day;
  readonly projectId?: string;
  readonly projectIds: readonly string[];
  readonly unitIds: readonly string[];
  readonly userId?: string;
  readonly statuses: readonly string[];
  readonly taskStatuses: readonly string[];
  readonly groups: readonly string[];
  readonly customerIds: readonly string[];
  readonly granularity: 'month' | 'quarter' | 'year';
}

export interface ReportPerson {
  readonly name: string;
  readonly unitNames: readonly string[];
  readonly positionName?: string;
  /** Id các node cơ cấu (chức danh và đơn vị cha) người này thuộc về, để lọc theo phòng ban. */
  readonly orgNodeIds?: readonly string[];
}

/** Dữ liệu đã đọc cho một lần chạy báo cáo (chỉ phần báo cáo cần được nạp). */
export interface ReportData {
  readonly projects: readonly RcProject[];
  readonly items: readonly RcWorkItem[];
  readonly itemsTruncated: boolean;
  readonly members: readonly RcMember[];
  readonly progress: readonly RcProgressReport[];
  readonly progressTruncated: boolean;
  readonly contracts: readonly RcContract[];
  readonly finance: ReadonlyMap<string, FinanceInputs>;
  readonly vouchers?: ExtrasResult<ProjectVoucherSummary>;
  readonly issues?: ExtrasResult<readonly ProjectMaterialIssue[]>;
  readonly documents: readonly RcDocumentStat[];
  readonly procedureRefs: readonly RcProcedureRef[];
  readonly relatedObjects: readonly RcRelatedObject[];
  readonly activity: readonly RcActivity[];
  readonly standalone: readonly RcStandaloneTask[];
}

export interface ReportContext {
  readonly key: ReportCenterKey;
  readonly audience: ReportAudience;
  readonly tz: string;
  readonly today: Day;
  /** Kỳ đã chọn (hoặc mặc định của báo cáo). */
  readonly from: Day;
  readonly to: Day;
  /** Người dùng có chọn kỳ hay không (báo cáo dùng để biết có lọc theo kỳ hay lấy tất cả). */
  readonly hasPeriod: boolean;
  readonly params: ParsedParams;
  readonly level: 'self' | 'managed' | 'tenant';
  readonly userId: string;
  readonly userName: string;
  readonly company?: string;
  readonly generatedAt: string;
  readonly people: ReadonlyMap<string, ReportPerson>;
  readonly orgUnits: ReadonlyMap<string, string>;
  /** Phòng ban đã chọn cộng mọi đơn vị con (rỗng nếu không lọc). */
  readonly unitSet: ReadonlySet<string>;
  readonly labels: {
    readonly workItem: ReadonlyMap<string, string>;
    readonly project: ReadonlyMap<string, string>;
    readonly priority: ReadonlyMap<string, string>;
  };
  readonly data: ReportData;
  /** Người xem có được xem số tiền của dự án này không. */
  readonly moneyVisible: (projectId: string) => boolean;
  /** Lưu ý hiện đầu báo cáo; builder và service cùng thêm vào. */
  readonly notices: string[];
  /** Số dòng tối đa của bảng Danh sách công việc; vượt thì cắt và ghi tổng số. */
  readonly itemListLimit: number;
  /** Mô tả điều kiện lọc đã áp (nhãn, giá trị) để in ở đầu tệp. */
  readonly filters: { label: string; value: string }[];
}

/* ------------------------------------------------------------------ nhãn, tên */

export const dayText = (day: Day): string => {
  const [y, m, d] = day.split('-');
  return y && m && d ? `${d}/${m}/${y}` : day;
};

export const periodText = (from: Day, to: Day): string => `${dayText(from)} – ${dayText(to)}`;

export function personName(ctx: ReportContext, userId: string | null | undefined): string {
  if (!userId) return '';
  return ctx.people.get(userId)?.name ?? '';
}

export const workItemStatusLabel = (ctx: ReportContext, status: string): string => ctx.labels.workItem.get(status) ?? status;
export const projectStatusLabel = (ctx: ReportContext, status: string): string => ctx.labels.project.get(status) ?? status;
export const priorityLabel = (ctx: ReportContext, priority: string): string => ctx.labels.priority.get(priority) ?? priority;

export function unitName(ctx: ReportContext, unitId: string | null): string {
  return unitId ? (ctx.orgUnits.get(unitId) ?? '') : '';
}

export const NO_UNIT_LABEL = 'Chưa gắn phòng ban';
export const NO_TYPE_LABEL = 'Chưa phân loại';
export const NO_CUSTOMER_LABEL = 'Chưa có khách hàng';

/** Cộng dồn số liệu việc theo dự án (một lần quét). */
export function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}

export function statsByProject(items: readonly RcWorkItem[], today: Day): Map<string, ItemStats> {
  const result = new Map<string, ItemStats>();
  for (const [projectId, list] of groupBy(items, (item) => item.projectId)) result.set(projectId, itemStats(list, today));
  return result;
}

/** Tên tệp gợi ý: `<TênBáoCáo>_<PhạmVi>_<yyyyMMdd>` (đã bỏ dấu, không ký tự lạ). */
export function fileNameOf(parts: readonly string[], today: Day): string {
  return [...parts.filter(Boolean), today.replace(/-/g, '')].join('_');
}

export function scopeTextOf(ctx: ReportContext): string {
  if (ctx.key === 'my-tasks' || ctx.key === 'my-progress-log' || ctx.key === 'my-workload') return 'Dữ liệu của chính người xuất';
  return scopeTextOfLevel(ctx.level);
}

export function scopeTextOfLevel(level: ReportContext['level']): string {
  switch (level) {
    case 'tenant':
      return 'Toàn bộ dự án trong phạm vi được xem';
    case 'managed':
      return 'Dự án do người xuất phụ trách hoặc quản lý';
    default:
      return 'Dự án người xuất tham gia';
  }
}

/** Dựng tài liệu từ các khối: điền đầu báo cáo, lưu ý, tên tệp theo khuôn chung. */
export function documentOf(
  ctx: ReportContext,
  input: {
    readonly title: string;
    readonly subtitle?: string;
    readonly fileParts: readonly string[];
    readonly orientation?: 'portrait' | 'landscape';
    readonly blocks: readonly ReportBlock[];
    readonly period?: boolean;
  },
): ReportDocument {
  return {
    key: ctx.key,
    title: input.title,
    ...(input.subtitle ? { subtitle: input.subtitle } : {}),
    audience: ctx.audience,
    header: {
      ...(ctx.company ? { company: ctx.company } : {}),
      ...(input.period !== false ? { periodText: periodText(ctx.from, ctx.to) } : {}),
      scopeText: scopeTextOf(ctx),
      filters: ctx.filters,
      generatedBy: ctx.userName,
      generatedAt: ctx.generatedAt,
    },
    fileName: fileNameOf(input.fileParts, ctx.today),
    orientation: input.orientation ?? 'portrait',
    blocks: input.blocks,
    notices: [...ctx.notices],
    generatedAt: ctx.generatedAt,
  };
}

export const AUDIENCE_TEXT = REPORT_AUDIENCE_LABELS;

/** Số thập phân 1 chữ số. */
export const round1 = (value: number): number => Math.round(value * 10) / 10;

export const percentOf = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

export function toneByRatio(ratio: number, warnAt: number, badAt: number): ReportTone {
  return ratio >= badAt ? 'bad' : ratio >= warnAt ? 'warn' : 'good';
}
