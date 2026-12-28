/**
 * Báo cáo riêng theo tenant (màn Báo cáo của Dự án & Công việc).
 *
 * Mỗi công ty có báo cáo dự án khác nhau. Thay vì cài cứng "nếu là công ty X", mỗi báo cáo riêng là một **nhà cung cấp** viết
 * bằng code ở server (đăng ký theo `key`), còn tenant **bật/tắt và chọn ai xem** trong Cài đặt. Nhà cung cấp trả về một
 * **tài liệu báo cáo dạng khối** (số liệu, bảng, biểu đồ, ghi chú); giao diện vẽ mọi khối bằng một bộ hiển thị chung và xuất
 * Excel từ chính tài liệu đó — thêm báo cáo mới không phải viết lại giao diện.
 */

/** Ai được xem một báo cáo riêng đã bật. Quản trị (quản trị tenant, hoặc người giữ `workspace.manage`) luôn xem được. */
export const CUSTOM_REPORT_AUDIENCES = ['everyone', 'admins'] as const;
export type CustomReportAudience = (typeof CUSTOM_REPORT_AUDIENCES)[number];

export const CUSTOM_REPORT_AUDIENCE_LABELS: Readonly<Record<CustomReportAudience, string>> = {
  everyone: 'Mọi người dùng module Dự án & Công việc (mỗi người chỉ thấy dữ liệu trong phạm vi của mình)',
  admins: 'Chỉ quản trị',
};

/**
 * Bộ lọc ngoài kỳ mà một báo cáo riêng dùng (kỳ thì báo cáo nào cũng có). Giao diện vẽ ô chọn tương ứng, server nhận qua
 * `CustomReportParams`: `project` → `projectIds`, `projectType` (phân loại dự án) → `groups`, `projectStatus` → `statuses`,
 * `person` → `userId`, `latestOnly` (hộp tick "mỗi dự án chỉ lấy dòng mới nhất") → `latest=1`, `projectPeriod` (thanh kỳ THỨ HAI, chọn
 * DỰ ÁN theo thời gian thực hiện) → `projectFrom` / `projectTo`. Thanh kỳ chính (luôn có) → `from` / `to`.
 * Báo cáo theo tin nhắn: thanh kỳ chính là NGÀY NHẮN TIN (chọn tin), `projectPeriod` chọn dự án.
 */
export const CUSTOM_REPORT_FILTERS = ['project', 'projectPeriod', 'projectType', 'projectStatus', 'person', 'latestOnly'] as const;
export type CustomReportFilter = (typeof CUSTOM_REPORT_FILTERS)[number];

/** Một báo cáo riêng mà code đã có sẵn, cho màn Cài đặt chọn bật. */
export interface CustomReportCatalogEntry {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  /** Các ô lọc báo cáo này dùng; vắng là chỉ có kỳ. */
  readonly filters?: readonly CustomReportFilter[];
  /** Tên của thanh kỳ chính, ví dụ "Ngày nhắn tin báo cáo"; vắng là "Kỳ báo cáo". */
  readonly periodLabel?: string;
  /** Trạng thái dự án chọn sẵn khi mở báo cáo (khoá trạng thái, ví dụ `active`); vắng là mọi trạng thái. */
  readonly defaultStatus?: string;
}

/** Cấu hình của tenant cho một báo cáo riêng. */
export interface CustomReportSetting {
  readonly key: string;
  readonly enabled: boolean;
  readonly audience: CustomReportAudience;
}

/** Cài đặt đã lưu cộng danh mục báo cáo có trong code. */
export interface CustomReportSettingsView {
  readonly catalog: readonly CustomReportCatalogEntry[];
  readonly settings: readonly CustomReportSetting[];
  readonly canEdit: boolean;
}

export interface SaveCustomReportSettingsRequest {
  readonly settings: readonly CustomReportSetting[];
}

/** Báo cáo riêng người đang đăng nhập được xem (đã bật và đủ quyền). */
export interface CustomReportListItem {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly filters: readonly CustomReportFilter[];
  readonly periodLabel?: string;
  readonly defaultStatus?: string;
}

/** Số liệu nổi bật. `tone` chỉ để tô màu (đỏ = cần chú ý). */
export interface CustomReportKpi {
  readonly label: string;
  readonly value: string;
  readonly hint?: string;
  readonly tone?: 'default' | 'good' | 'warn' | 'bad';
}

export type CustomReportCellFormat = 'text' | 'number' | 'percent' | 'money' | 'date';

export interface CustomReportColumn {
  readonly key: string;
  readonly label: string;
  readonly format?: CustomReportCellFormat;
  readonly align?: 'left' | 'right' | 'center';
  /** Độ rộng gợi ý (số ký tự) cho cột trong tệp Excel. */
  readonly width?: number;
  /** Cột chữ dài: xuống dòng trong ô (giữ cả dấu xuống dòng của nội dung) thay vì cắt. */
  readonly wrap?: boolean;
  /** Bề ngang tối thiểu (pt, ở cỡ chữ 8) trên PDF, Word; Excel vẫn theo `width`. */
  readonly paperMinWidth?: number;
}

export type CustomReportCell = string | number | null;

export interface CustomReportSeries {
  readonly name: string;
  readonly values: readonly number[];
}

/** Một khối của tài liệu báo cáo. */
export type CustomReportBlock =
  | {
      readonly type: 'kpis';
      readonly title?: string;
      readonly items: readonly CustomReportKpi[];
      /** Chỉ hiện trên màn hình, không đưa vào tệp Excel (để Excel đúng form mẫu, không kèm số liệu phụ). */
      readonly screenOnly?: boolean;
    }
  | {
      readonly type: 'table';
      readonly title?: string;
      readonly note?: string;
      readonly columns: readonly CustomReportColumn[];
      readonly rows: readonly Readonly<Record<string, CustomReportCell>>[];
    }
  | {
      readonly type: 'bars';
      readonly title?: string;
      readonly labels: readonly string[];
      readonly series: readonly CustomReportSeries[];
    }
  | { readonly type: 'text'; readonly title?: string; readonly text: string };

/** Tài liệu báo cáo do một nhà cung cấp trả về. */
export interface CustomReportDocument {
  readonly key: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly generatedAt: string;
  readonly blocks: readonly CustomReportBlock[];
}

/** Tham số chung của mọi báo cáo riêng; nhà cung cấp dùng phần nó cần. Ngày là `YYYY-MM-DD` theo múi giờ tenant. */
export interface CustomReportParams {
  readonly from?: string;
  readonly to?: string;
  /** Id dự án, cách nhau dấu phẩy. */
  readonly projectIds?: string;
  /** Phân loại dự án (tên), cách nhau dấu phẩy; `REPORT_NO_GROUP` là "Chưa phân loại". */
  readonly groups?: string;
  /** Trạng thái dự án, cách nhau dấu phẩy. */
  readonly statuses?: string;
  /** `1`: mỗi dự án chỉ một dòng, là dòng mới nhất trong kỳ (báo cáo nào hỗ trợ thì dùng). */
  readonly latest?: string;
  /** Kỳ thời gian thực hiện của DỰ ÁN (`YYYY-MM-DD`): lấy dự án có thời gian thực hiện giao với khoảng này; vắng là mọi dự án. */
  readonly projectFrom?: string;
  readonly projectTo?: string;
  readonly userId?: string;
}
