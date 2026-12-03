/**
 * Hợp đồng phía web của trợ lý máy tính (xem `docs/desktop-assistant.md`, mục 1): liên kết máy với tài khoản và quản lý các
 * máy đã liên kết. Chỉ là kiểu và hằng số, không gọi mạng.
 */

/** Gốc API thiết bị của trợ lý (cùng nhóm với `/api/auth/v1/me`). */
export const DESKTOP_API_ROOT = '/api/auth/v1/desktop';

/** Trang cài đặt, liên kết và quản lý máy; cũng là đích của `verifyUrl` (`?code=WXYZ-2345`). Thuộc app `web`. */
export const DESKTOP_ASSISTANT_PAGE = '/account/desktop-assistant';

/** Đường tải bộ cài (cùng origin, mã nằm trong query); máy chủ đặt tên tệp `SVN-ERP-Assistant-<mã>.exe` nên chạy xong là tự cài và tự liên kết. */
export const DESKTOP_INSTALLER_PATH = `${DESKTOP_API_ROOT}/installer`;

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

/** Đường dẫn riêng của app trợ lý (đã đăng ký ở Windows khi cài); chỉ nhận lệnh `link`. */
export const DESKTOP_ASSISTANT_PROTOCOL = 'svnerp-assistant:';

/** Đường dẫn để app hoàn tất liên kết bằng mã một lần của luồng cài một chạm. Chỉ dùng làm `href` cho nút người dùng bấm. */
export function desktopAssistantLinkUrl(deviceCode: string): string {
  return `${DESKTOP_ASSISTANT_PROTOCOL}//link?code=${encodeURIComponent(deviceCode)}`;
}

/** Mã một lần của luồng cài một chạm: server tạo sẵn yêu cầu đã duyệt cho đúng người đang đăng nhập. */
export interface DesktopLinkCode {
  /** Bí mật, dùng một lần. Dùng cho đường dẫn dự phòng `desktopAssistantLinkUrl`; đường tải đã mang sẵn mã trong `downloadUrl`. */
  readonly deviceCode: string;
  /** Đường tải bộ cài cùng origin, không cần cookie: `/api/auth/v1/desktop/installer?code=<deviceCode>`. */
  readonly downloadUrl: string;
  /** Số giây còn hiệu lực (15 phút). */
  readonly expiresIn: number;
}

/** Thông tin máy đang xin liên kết bằng mã (luồng đối chiếu mã), để người dùng nhìn tên máy trước khi đồng ý. */
export interface LinkRequestInfo {
  readonly userCode: string;
  readonly deviceName: string;
  readonly appVersion: string | null;
  readonly expiresAt: string | null;
}

/** Kết quả đồng ý hoặc từ chối một yêu cầu liên kết. */
export interface LinkApproveResult {
  readonly approved: boolean;
  /** Tên máy, nếu server trả về. */
  readonly deviceName: string | null;
}
