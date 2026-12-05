import type {
  CustomReportCatalogEntry,
  CustomReportDocument,
  CustomReportParams,
} from '@enterprise-platform/contracts-workspace';
import type { WorkspaceActor } from '../workspace.application.js';
import type { WorkspaceStore } from '../workspace-store.port.js';

/**
 * Bối cảnh một báo cáo riêng chạy trong đó. `projectIds` là các dự án NGƯỜI GỌI ĐƯỢC XEM (đã qua cùng hàng rào phạm vi với
 * báo cáo chuẩn): nhà cung cấp chỉ truy vấn trong tập này, không tự mở rộng.
 */
export interface CustomReportContext {
  readonly actor: WorkspaceActor;
  readonly store: WorkspaceStore;
  readonly timezone: string;
  /** `YYYY-MM-DD` theo múi giờ tenant. */
  readonly today: string;
  readonly fromDay: string;
  readonly toDay: string;
  readonly projectIds: readonly string[];
  /** Mức phạm vi của người gọi: `self` chỉ việc của chính họ, `managed` dự án họ quản lý, `tenant` toàn bộ. */
  readonly level: 'self' | 'managed' | 'tenant';
  readonly userId?: string;
  /** Tên người theo id (người đang làm lẫn người đã nghỉ); không đọc được danh bạ thì rỗng. */
  readonly people: ReadonlyMap<string, string>;
  /** Tên đơn vị (phòng ban) theo id trong cây cơ cấu. */
  readonly orgUnits: ReadonlyMap<string, string>;
  /** Tên trạng thái dự án theo khoá, đúng như tenant đã đặt ở Cài đặt > Trạng thái và ưu tiên. */
  readonly projectStatusLabels: ReadonlyMap<string, string>;
}

/**
 * Một báo cáo riêng theo tenant. Thêm báo cáo cho một công ty = viết một provider và đăng ký trong `registry.ts`; tenant bật
 * trong Cài đặt. Provider chỉ ĐỌC dữ liệu (không ghi), và trả tài liệu dạng khối để giao diện vẽ chung.
 */
export interface CustomReportProvider extends CustomReportCatalogEntry {
  /** Lấy cả dự án đã huỷ trong phạm vi (mặc định bỏ, như báo cáo chuẩn). */
  readonly includeCancelled?: boolean;
  run(context: CustomReportContext, params: CustomReportParams): Promise<CustomReportDocument>;
}
