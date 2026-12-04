import type { CustomReportProvider } from './custom-report.provider.js';
import { savinaProjectReport } from './savina-du-an.report.js';

/**
 * Mọi báo cáo riêng mà code có. Báo cáo nào được hiện cho tenant nào do CÀI ĐẶT của tenant quyết định
 * (`CustomReportService`), không phải danh sách này: thêm báo cáo cho một công ty mới = thêm một provider vào đây.
 */
export const CUSTOM_REPORT_PROVIDERS: readonly CustomReportProvider[] = [savinaProjectReport];
