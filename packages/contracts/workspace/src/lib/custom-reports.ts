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

/** Một báo cáo riêng mà code đã có sẵn, cho màn Cài đặt chọn bật. */
export interface CustomReportCatalogEntry {
  readonly key: string;
  readonly name: string;
  readonly description: string;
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
}

export type CustomReportCell = string | number | null;

export interface CustomReportSeries {
  readonly name: string;
  readonly values: readonly number[];
}

/** Một khối của tài liệu báo cáo. */
export type CustomReportBlock =
  | { readonly type: 'kpis'; readonly title?: string; readonly items: readonly CustomReportKpi[] }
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
  readonly projectIds?: string;
  readonly userId?: string;
}
