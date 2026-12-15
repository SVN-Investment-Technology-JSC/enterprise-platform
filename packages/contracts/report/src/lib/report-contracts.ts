/**
 * Báo cáo tuỳ biến (ứng dụng lõi "Báo cáo", `/reports`).
 *
 * Người dùng tự dựng báo cáo từ NGUỒN DỮ LIỆU của các phân hệ: chọn trường, lọc, nhóm, tổng hợp và hiển thị dạng thẻ số,
 * bảng hoặc biểu đồ. Báo cáo chỉ lưu CÁCH LẤY dữ liệu; số liệu luôn được phân hệ gốc tính lại bằng quyền của NGƯỜI XEM
 * (trình duyệt gọi thẳng API của phân hệ bằng phiên của người xem), nên chia sẻ báo cáo không chia sẻ dữ liệu.
 */

/** Phân hệ dùng để xếp báo cáo: ai cần báo cáo gì thì vào đúng nhóm đó. */
export const REPORT_CATEGORIES = [
  { key: 'hrm', label: 'Nhân sự' },
  { key: 'requests', label: 'Đơn từ & Chấm công' },
  { key: 'payroll', label: 'Lương' },
  { key: 'workspace', label: 'Dự án & Công việc' },
  { key: 'finance', label: 'Tài chính' },
  { key: 'inventory', label: 'Kho' },
  { key: 'crm', label: 'CRM' },
  { key: 'maintenance', label: 'Bảo trì' },
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number]['key'];
export function isReportCategory(value: unknown): value is ReportCategory {
  return REPORT_CATEGORIES.some((c) => c.key === value);
}

/**
 * Phân hệ có nguồn dữ liệu cho báo cáo: đường API (cùng gốc với web) và quyền dùng nguồn. Phân hệ chưa có ở đây thì chưa
 * có nguồn (đợt sau: Lương, Tài chính, Kho, CRM, Bảo trì).
 */
export const REPORT_SOURCE_MODULES = [
  { module: 'hrm', label: 'Nhân sự', base: '/api/hrm/v1', permission: 'report.source.hrm' },
  { module: 'workspace', label: 'Dự án & Công việc', base: '/api/workspace/v1', permission: 'report.source.workspace' },
] as const;
export type ReportSourceModule = (typeof REPORT_SOURCE_MODULES)[number]['module'];

export type ReportFieldType = 'text' | 'number' | 'money' | 'date' | 'datetime' | 'enum' | 'bool';
export type ReportAggregate = 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max';
export type ReportFilterOp =
  | 'eq'
  | 'neq'
  | 'in'
  | 'not_in'
  | 'contains'
  | 'gte'
  | 'lte'
  | 'empty'
  | 'not_empty';

export const REPORT_AGGREGATE_LABELS: Readonly<Record<ReportAggregate, string>> = {
  count: 'Đếm số dòng',
  count_distinct: 'Đếm không trùng',
  sum: 'Tổng',
  avg: 'Trung bình',
  min: 'Nhỏ nhất',
  max: 'Lớn nhất',
};
export const REPORT_FILTER_LABELS: Readonly<Record<ReportFilterOp, string>> = {
  eq: 'bằng',
  neq: 'khác',
  in: 'là một trong',
  not_in: 'không thuộc',
  contains: 'chứa',
  gte: 'từ',
  lte: 'đến',
  empty: 'để trống',
  not_empty: 'có giá trị',
};

export interface ReportFieldDescriptor {
  readonly key: string;
  readonly label: string;
  readonly type: ReportFieldType;
  /** Giá trị cho trường danh mục (`enum`), để lọc và hiện nhãn. */
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  /** Không lọc được theo trường này (tên người, đơn vị: dùng bộ lọc chung của trang). */
  readonly filterable?: boolean;
  /** Người xem không có quyền thấy trường này (ví dụ số tiền): trường vẫn hiện trong danh sách nhưng không dùng được. */
  readonly locked?: boolean;
  readonly lockedReason?: string;
}

export interface ReportSourceDescriptor {
  readonly key: string;
  readonly module: ReportSourceModule;
  readonly category: ReportCategory;
  readonly label: string;
  readonly description: string;
  readonly fields: readonly ReportFieldDescriptor[];
  /** Bộ lọc chung của trang mà nguồn nhận: Kỳ (dữ liệu GIAO với kỳ), Đơn vị, Nhân viên (theo mã nhân sự hay tài khoản). */
  readonly pageFilters: {
    readonly period?: string;
    readonly unit?: boolean;
    readonly person?: 'employee' | 'user';
  };
}

export interface ReportFilter {
  readonly field: string;
  readonly op: ReportFilterOp;
  readonly value?: string | number | boolean | readonly (string | number)[] | null;
}

export interface ReportMeasure {
  readonly agg: ReportAggregate;
  /** Vắng với `count`: đếm số dòng. */
  readonly field?: string;
  readonly label?: string;
}

export interface ReportSort {
  /** Khoá trường, hoặc `m0`, `m1`... cho chỉ số tổng hợp. */
  readonly key: string;
  readonly dir: 'asc' | 'desc';
}

/**
 * Câu hỏi gửi cho nguồn. Hai dạng: danh sách (`columns`) hoặc tổng hợp (`measures`, có thể kèm `groupBy`). Mọi trường
 * phải nằm trong danh mục của nguồn; giá trị luôn đi dạng tham số.
 */
export interface ReportQuery {
  readonly columns?: readonly string[];
  readonly groupBy?: readonly string[];
  readonly measures?: readonly ReportMeasure[];
  readonly filters?: readonly ReportFilter[];
  readonly sort?: readonly ReportSort[];
  readonly limit?: number;
  /** Bộ lọc chung của trang (đã đổi thành ngày cụ thể). */
  readonly period?: { readonly from?: string; readonly to?: string };
  /** Đơn vị đã gồm đơn vị con. */
  readonly unitIds?: readonly string[];
  /** Mã nhân sự hoặc tài khoản, theo `pageFilters.person` của nguồn. */
  readonly personIds?: readonly string[];
}

export interface ReportResultColumn {
  readonly key: string;
  readonly label: string;
  readonly type: ReportFieldType;
  readonly options?: ReportFieldDescriptor['options'];
}

export interface ReportResult {
  readonly columns: readonly ReportResultColumn[];
  readonly rows: readonly (readonly unknown[])[];
  /** Nhiều hơn giới hạn dòng: đã cắt, nên thu hẹp bộ lọc. */
  readonly truncated: boolean;
  /** Phạm vi dữ liệu người xem nhận được, ví dụ "Toàn công ty", "Nhánh: VPĐD miền Nam", "Chỉ của bạn". */
  readonly scope: string;
}

/** Số dòng tối đa một khối. */
export const REPORT_MAX_ROWS = 5000;

/* ------------------------------ định nghĩa báo cáo ------------------------------ */

export type ReportBlockKind = 'kpi' | 'table' | 'bar' | 'donut';
export const REPORT_BLOCK_KIND_LABELS: Readonly<Record<ReportBlockKind, string>> = {
  kpi: 'Thẻ số',
  table: 'Bảng',
  bar: 'Biểu đồ cột',
  donut: 'Biểu đồ tròn',
};

export interface ReportBlock {
  readonly id: string;
  readonly title: string;
  readonly kind: ReportBlockKind;
  readonly source: string;
  readonly query: ReportQuery;
  /** Màu nhấn của thẻ số. */
  readonly tone?: 'default' | 'accent' | 'warn' | 'bad' | 'good';
}

export type ReportPeriodPreset =
  | 'none'
  | 'today'
  | 'this_week'
  | 'this_month'
  | 'last_month'
  | 'this_quarter'
  | 'this_year'
  | 'custom';
export const REPORT_PERIOD_LABELS: Readonly<Record<ReportPeriodPreset, string>> = {
  none: 'Mọi thời gian',
  today: 'Hôm nay',
  this_week: 'Tuần này',
  this_month: 'Tháng này',
  last_month: 'Tháng trước',
  this_quarter: 'Quý này',
  this_year: 'Năm nay',
  custom: 'Tự chọn',
};

export interface ReportBody {
  readonly blocks: readonly ReportBlock[];
  /** Kỳ mặc định khi mở báo cáo. */
  readonly period: ReportPeriodPreset;
  readonly from?: string;
  readonly to?: string;
}

export type ReportShareTarget = 'user' | 'unit' | 'role';
export interface ReportShare {
  readonly targetType: ReportShareTarget;
  readonly targetId: string;
  readonly targetName?: string;
  /** Chia sẻ cho đơn vị: gồm cả đơn vị con. */
  readonly includeChildren: boolean;
  readonly canEdit: boolean;
}

export interface ReportSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: ReportCategory;
  readonly ownerId: string | null;
  readonly ownerName: string;
  /** Mẫu hệ thống: có sẵn, không sửa được (nhân bản để chỉnh). */
  readonly isTemplate: boolean;
  readonly mine: boolean;
  readonly canEdit: boolean;
  readonly canShare: boolean;
  readonly canDelete: boolean;
  readonly pinned: boolean;
  readonly blockKinds: readonly ReportBlockKind[];
  readonly updatedAt: string;
}

export interface ReportDetail extends ReportSummary {
  readonly body: ReportBody;
  readonly shares: readonly ReportShare[];
}

export interface SaveReportRequest {
  readonly name: string;
  readonly description?: string;
  readonly category: ReportCategory;
  readonly body: ReportBody;
}

/** Năng lực của người xem trong ứng dụng Báo cáo. */
export interface ReportCapabilities {
  readonly canCreate: boolean;
  readonly canShare: boolean;
  readonly canExport: boolean;
  readonly canManage: boolean;
  /** Phân hệ có nguồn người xem được dùng. */
  readonly sourceModules: readonly ReportSourceModule[];
}

/* ------------------------------ tiện ích thuần ------------------------------ */

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** Đổi kỳ chọn nhanh thành ngày cụ thể; `today` dạng `YYYY-MM-DD` theo giờ Việt Nam. Tuần bắt đầu thứ Hai. */
export function resolveReportPeriod(
  preset: ReportPeriodPreset,
  today: string,
  custom: { from?: string; to?: string } = {},
): { from?: string; to?: string } {
  const [y, m, d] = today.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d));
  switch (preset) {
    case 'none':
      return {};
    case 'today':
      return { from: today, to: today };
    case 'this_week': {
      const offset = (day.getUTCDay() + 6) % 7;
      const start = new Date(Date.UTC(y, m - 1, d - offset));
      const end = new Date(Date.UTC(y, m - 1, d - offset + 6));
      return { from: iso(start), to: iso(end) };
    }
    case 'this_month':
      return { from: iso(new Date(Date.UTC(y, m - 1, 1))), to: iso(new Date(Date.UTC(y, m, 0))) };
    case 'last_month':
      return { from: iso(new Date(Date.UTC(y, m - 2, 1))), to: iso(new Date(Date.UTC(y, m - 1, 0))) };
    case 'this_quarter': {
      const q = Math.floor((m - 1) / 3);
      return { from: iso(new Date(Date.UTC(y, q * 3, 1))), to: iso(new Date(Date.UTC(y, q * 3 + 3, 0))) };
    }
    case 'this_year':
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'custom':
      return { from: custom.from || undefined, to: custom.to || undefined };
  }
}

/** Ngày hôm nay theo giờ Việt Nam (UTC+7), dạng `YYYY-MM-DD`. */
export function vietnamToday(now: Date = new Date()): string {
  return iso(new Date(now.getTime() + 7 * 3600_000));
}
