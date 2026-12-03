/**
 * Hợp đồng phía web của trợ lý máy tính (xem `docs/desktop-assistant.md`, mục 1): liên kết máy với tài khoản và quản lý các
 * máy đã liên kết. Chỉ là kiểu và hằng số, không gọi mạng.
 */

/** Gốc API thiết bị của trợ lý (cùng nhóm với `/api/auth/v1/me`). */
export const DESKTOP_API_ROOT = '/api/auth/v1/desktop';

/** Trang cài đặt, liên kết và quản lý máy; cũng là đích của `verifyUrl` (`?code=WXYZ-2345`). Thuộc app `web`. */
export const DESKTOP_ASSISTANT_PAGE = '/account/desktop-assistant';

/** Tệp cài đặt bản mới nhất (đính kèm ở mục Releases của repo). */
export const DESKTOP_ASSISTANT_DOWNLOAD_URL =
  'https://github.com/SVN-Investment-Technology-JSC/enterprise-platform/releases/latest/download/erp-assistant.exe';

/** Một máy đã liên kết. `appVersion`/`lastSeenAt` có thể chưa có khi máy mới liên kết, chưa kết nối lần nào. */
export interface DesktopDevice {
  readonly id: string;
  readonly deviceName: string;
  readonly appVersion: string | null;
  readonly os: string;
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
  readonly online: boolean;
}

/** Thông tin yêu cầu liên kết của một mã, nếu server cho tra (không bắt buộc, xem `lookupLinkRequest`). */
export interface LinkRequestInfo {
  readonly deviceName: string;
  readonly os: string | null;
  readonly appVersion: string | null;
}

/** Kết quả đồng ý hoặc từ chối một yêu cầu liên kết. */
export interface LinkApproveResult {
  readonly approved: boolean;
  /** Tên máy, nếu server trả về. */
  readonly deviceName: string | null;
}
