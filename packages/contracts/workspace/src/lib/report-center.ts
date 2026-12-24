/**
 * Trung tâm báo cáo của Dự án & Công việc.
 *
 * Khác "báo cáo riêng theo tenant" (`custom-reports.ts`, mỗi công ty một bộ): đây là **thư viện báo cáo dựng sẵn dùng chung
 * cho mọi tenant**, nhóm theo đối tượng người xem (nhân viên, quản lý dự án / trưởng phòng, lãnh đạo). Mỗi báo cáo có form
 * tham số, trả về MỘT tài liệu dạng khối (`ReportDocument`) mà giao diện web, bản xuất Excel / PDF / Word / CSV và ứng dụng di động
 * cùng dựng từ một nguồn, nên số liệu trên màn hình và trong tệp luôn khớp.
 *
 * API (đều qua guard Workspace; phạm vi dữ liệu luôn do server kẹp theo vai trò, không tin tham số từ máy khách):
 *
 *     GET  /v1/report-center/catalog                       → ReportCenterCatalog   (chỉ báo cáo người gọi được dùng)
 *     GET  /v1/report-center/reports/:key?<tham số>        → ReportDocument        (xem)
 *     GET  /v1/report-center/reports/:key/export?format=xlsx|pdf|docx|csv&<tham số>
 *                                                          → tệp nhị phân (Content-Disposition: attachment)
 *     GET  /v1/report-center/settings                      → ReportCenterSettingsView
 *     PUT  /v1/report-center/settings                      ← SaveReportCenterSettingsRequest → ReportCenterSettingsView
 *
 * Số trong tài liệu là số THÔ (tiền: đồng; phần trăm: 0–100; ngày: `YYYY-MM-DD`; mốc giờ: ISO) để mỗi nơi tự định dạng
 * theo chuẩn Việt Nam (`#,##0`, `dd/MM/yyyy`).
 */

/** Nhóm đối tượng xem. Quyết định ai thấy báo cáo mặc định (quản trị tenant có thể giới hạn thêm). */
export const REPORT_AUDIENCES = ['staff', 'manager', 'executive'] as const;
export type ReportAudience = (typeof REPORT_AUDIENCES)[number];

export const REPORT_AUDIENCE_LABELS: Readonly<Record<ReportAudience, string>> = {
  staff: 'Nhân viên',
  manager: 'Quản lý dự án và trưởng phòng',
  executive: 'Lãnh đạo',
};

export const REPORT_AUDIENCE_HINTS: Readonly<Record<ReportAudience, string>> = {
  staff: 'Chỉ dữ liệu của chính bạn.',
  manager: 'Dự án bạn phụ trách hoặc quản lý.',
  executive: 'Toàn bộ danh mục dự án trong phạm vi được xem.',
};

/** Khoá ổn định của từng báo cáo trong thư viện (đừng đổi tên: máy khách và cài đặt tenant lưu theo khoá này). */
export const REPORT_CENTER_KEYS = [
  'my-tasks',
  'my-progress-log',
  'my-workload',
  'project-detail',
  'member-progress',
  'overdue-upcoming',
  'by-department',
  'budget-cost',
  'portfolio',
  'project-health',
  'revenue-collection',
  'staffing',
] as const;
export type ReportCenterKey = (typeof REPORT_CENTER_KEYS)[number];

/** Tham số một báo cáo có thể nhận; danh mục báo cáo khai những tham số nào báo cáo dùng để giao diện vẽ đúng form. */
export const REPORT_PARAM_KEYS = [
  'period', // from + to (YYYY-MM-DD)
  'project', // một dự án (projectId) — bắt buộc với báo cáo chi tiết dự án
  'projects', // nhiều dự án (projectIds, cách nhau dấu phẩy)
  'unit', // phòng ban (unitIds)
  'person', // một người (userId)
  'projectStatus', // trạng thái dự án (statuses)
  'taskStatus', // trạng thái công việc (taskStatuses)
  'projectType', // phân loại dự án (groups)
  'customer', // khách hàng (customerIds)
  'granularity', // month | quarter | year (doanh thu và thu tiền)
] as const;
export type ReportParamKey = (typeof REPORT_PARAM_KEYS)[number];

export const REPORT_GRANULARITIES = ['month', 'quarter', 'year'] as const;
export type ReportCenterGranularity = (typeof REPORT_GRANULARITIES)[number];

/** Tham số đọc từ query string. Mọi ngày là `YYYY-MM-DD` theo múi giờ tenant; danh sách cách nhau dấu phẩy. */
export interface ReportCenterParams {
  readonly from?: string;
  readonly to?: string;
  /** Dự án đích danh (báo cáo chi tiết một dự án). */
  readonly projectId?: string;
  readonly projectIds?: string;
  /** Phòng ban (id đơn vị trong cây cơ cấu). */
  readonly unitIds?: string;
  readonly userId?: string;
  /** Trạng thái dự án. */
  readonly statuses?: string;
  /** Trạng thái công việc. */
  readonly taskStatuses?: string;
  /** Phân loại dự án (tên; `__none__` là chưa phân loại). */
  readonly groups?: string;
  readonly customerIds?: string;
  readonly granularity?: string;
  /** Chỉ bản xuất: mã các phần, trường bị bỏ khỏi tệp (`report-fields.ts`). Xem trên màn hình luôn trả đủ để còn chọn. */
  readonly hide?: string;
}

export const REPORT_EXPORT_FORMATS = ['xlsx', 'pdf', 'docx', 'csv'] as const;
export type ReportExportFormat = (typeof REPORT_EXPORT_FORMATS)[number];

/** Một báo cáo trong thư viện. */
export interface ReportCenterCatalogItem {
  readonly key: ReportCenterKey;
  readonly name: string;
  readonly description: string;
  readonly audience: ReportAudience;
  /** Tham số báo cáo dùng, để vẽ form. */
  readonly params: readonly ReportParamKey[];
  /** Tham số bắt buộc (ví dụ `project` cho báo cáo chi tiết dự án). */
  readonly required: readonly ReportParamKey[];
  /** Báo cáo có phần số liệu tiền (chỉ người có quyền tài chính dự án mới thấy phần đó). */
  readonly hasMoney: boolean;
  readonly formats: readonly ReportExportFormat[];
}

export interface ReportCenterCatalog {
  readonly items: readonly ReportCenterCatalogItem[];
  /** Người gọi có quyền xem số liệu tài chính dự án (ít nhất ở một dự án trong phạm vi). */
  readonly canSeeMoney: boolean;
  /** Người gọi được xuất tệp báo cáo (`workspace.report.export`). Vắng (server cũ) là được. */
  readonly canExport?: boolean;
}

/* ------------------------------------------------------------------ tài liệu báo cáo */

/** Màu nghĩa: `good` xanh, `warn` vàng, `bad` đỏ, `info` xanh dương, `muted` xám. */
export type ReportTone = 'default' | 'good' | 'warn' | 'bad' | 'info' | 'muted';

export type ReportFormat = 'text' | 'number' | 'money' | 'percent' | 'date' | 'datetime' | 'days' | 'hours';

export interface ReportColumn {
  readonly key: string;
  readonly label: string;
  readonly format?: ReportFormat;
  readonly align?: 'left' | 'right' | 'center';
  /** Độ rộng gợi ý (số ký tự). */
  readonly width?: number;
  /** Cột chữ dài: xuống dòng trong ô thay vì cắt. */
  readonly wrap?: boolean;
  /** Vẽ thanh dữ liệu trong ô (cột phần trăm hay số cần so sánh trực quan). */
  readonly bar?: boolean;
  /** Bản giấy (PDF, Word) được bỏ cột này khi bảng không vừa bề ngang trang; màn hình, Excel, CSV luôn có đủ. */
  readonly paperOptional?: boolean;
  /** Bề ngang tối thiểu (pt, ở cỡ chữ 8) trên bản giấy, cho cột có chữ không nên ngắt dòng; Excel vẫn theo `width`. */
  readonly paperMinWidth?: number;
}

/** Ô bảng: giá trị thô, hoặc giá trị kèm màu nghĩa (trạng thái xanh/vàng/đỏ). */
export type ReportCell = string | number | null | { readonly v: string | number | null; readonly tone?: ReportTone };

export type ReportRow = Readonly<Record<string, ReportCell>>;

export interface ReportKpi {
  readonly label: string;
  readonly value: string | number | null;
  readonly format?: ReportFormat;
  readonly hint?: string;
  readonly tone?: ReportTone;
}

export interface ReportChartSeries {
  readonly name: string;
  readonly values: readonly number[];
  /** Màu cả chuỗi; vắng thì lấy theo bảng màu. */
  readonly tone?: ReportTone;
  /** Màu nghĩa từng điểm (lát biểu đồ tròn, cột): dùng khi mỗi nhóm có ý nghĩa riêng như trạng thái xanh/vàng/đỏ. */
  readonly pointTones?: readonly (ReportTone | undefined)[];
}

export type ReportChartKind = 'bar' | 'hbar' | 'stacked' | 'pie' | 'line';

export interface ReportGanttRow {
  readonly label: string;
  readonly kind: 'phase' | 'task' | 'milestone';
  /** `YYYY-MM-DD`; việc thiếu ngày thì bị bỏ ở phía server. */
  readonly start: string;
  readonly end: string;
  readonly percent: number;
  readonly tone: ReportTone;
  readonly note?: string;
}

export type ReportBlock =
  | { readonly type: 'kpis'; readonly title?: string; readonly items: readonly ReportKpi[] }
  | {
      /** Khối thông tin chung dạng "nhãn: giá trị" (trang bìa báo cáo dự án). */
      readonly type: 'facts';
      readonly title?: string;
      readonly items: readonly { readonly label: string; readonly value: string; readonly format?: ReportFormat }[];
    }
  | {
      readonly type: 'table';
      readonly title?: string;
      readonly note?: string;
      readonly columns: readonly ReportColumn[];
      readonly rows: readonly ReportRow[];
      /** Dòng tổng (khoá cột như `rows`); cột đầu tiên thường mang chữ "Tổng". */
      readonly totals?: ReportRow;
      readonly emptyText?: string;
    }
  | {
      readonly type: 'chart';
      readonly title?: string;
      readonly kind: ReportChartKind;
      readonly labels: readonly string[];
      readonly series: readonly ReportChartSeries[];
      readonly format?: ReportFormat;
    }
  | {
      readonly type: 'gantt';
      readonly title?: string;
      readonly start: string;
      readonly end: string;
      readonly today: string;
      readonly rows: readonly ReportGanttRow[];
    }
  | { readonly type: 'text'; readonly title?: string; readonly text: string };

/** Đầu báo cáo: ai xuất, cho ai, kỳ nào, phạm vi nào. Tệp Excel / PDF in ra đúng các dòng này. */
export interface ReportHeader {
  /** Tên công ty (gốc cây cơ cấu của tenant); vắng thì không in. */
  readonly company?: string;
  readonly periodText?: string;
  /** Phạm vi dữ liệu, ví dụ "Toàn bộ dự án" hoặc "Dự án do bạn quản lý". */
  readonly scopeText: string;
  /** Điều kiện lọc đã áp (nhãn, giá trị) để người đọc tệp biết tệp là toàn bộ hay một phần. */
  readonly filters: readonly { readonly label: string; readonly value: string }[];
  readonly generatedBy: string;
  readonly generatedAt: string;
}

export interface ReportDocument {
  /** `standard`: báo cáo chuẩn; `custom:<khoá>`: báo cáo riêng của tenant (chỉ dùng khi xuất tệp). */
  readonly key: ReportCenterKey | 'standard' | `custom:${string}`;
  readonly title: string;
  readonly subtitle?: string;
  readonly audience: ReportAudience;
  readonly header: ReportHeader;
  /** Tên tệp gợi ý, chưa có đuôi: `<TenBaoCao>_<PhamVi>_<yyyyMMdd>`. */
  readonly fileName: string;
  readonly orientation: 'portrait' | 'landscape';
  readonly blocks: readonly ReportBlock[];
  /** Lưu ý hiện đầu báo cáo (ví dụ phần tài chính bị ẩn do không đủ quyền, module Tài chính chưa bật). */
  readonly notices: readonly string[];
  readonly generatedAt: string;
}

/* ------------------------------------------------------------------ cài đặt của tenant */

/**
 * `default`: theo nhóm đối tượng của báo cáo. `admins`: chỉ quản trị tenant hoặc người giữ `workspace.manage`. Quản trị
 * chỉ THU HẸP được người xem, không mở rộng hơn quyền dữ liệu (phạm vi xem luôn do server kẹp theo vai trò).
 */
export const REPORT_CENTER_VIEWERS = ['default', 'admins'] as const;
export type ReportCenterViewers = (typeof REPORT_CENTER_VIEWERS)[number];

export interface ReportCenterSetting {
  readonly key: ReportCenterKey;
  readonly enabled: boolean;
  readonly viewers: ReportCenterViewers;
}

export interface ReportCenterSettingsView {
  readonly catalog: readonly Pick<ReportCenterCatalogItem, 'key' | 'name' | 'description' | 'audience'>[];
  readonly settings: readonly ReportCenterSetting[];
  readonly canEdit: boolean;
}

export interface SaveReportCenterSettingsRequest {
  readonly settings: readonly ReportCenterSetting[];
}
