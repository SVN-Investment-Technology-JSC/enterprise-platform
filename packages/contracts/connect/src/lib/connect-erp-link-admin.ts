/**
 * Quản trị công ty A xem và thu hồi liên kết "tài khoản ERP làm khách của doanh nghiệp khác" của nhân viên mình (docs/connect-tai-khoan-erp.md mục 3.6). Chỉ quản trị
 * công ty (`tenant.manage` hoặc vai trò quản trị), chỉ web.
 *  - `GET /api/platform/v1/connect/erp-links` → {@link ConnectErpLinkAdminList}
 *  - `POST /api/platform/v1/connect/erp-links/:userId/revoke` (CSRF) → {@link ConnectErpLinkRevokeResponse}; không có liên kết đang hiệu lực: 404.
 * Thu hồi: liên kết dừng ngay (mọi request cầu nối kiểm liên kết trước), phiên cầu nối ở mọi doanh nghiệp bị thu hồi; hội thoại và tài khoản khách ở doanh nghiệp kia
 * KHÔNG bị xoá (doanh nghiệp đó tự xử lý). Nhân viên mở lại link mời khi đang đăng nhập ERP thì tạo liên kết mới (danh tính mới).
 */
export interface ConnectErpLinkCompany {
  readonly tenantCode: string;
  readonly tenantName: string;
  /** Lúc vào doanh nghiệp đó (ISO). */
  readonly joinedAt: string;
  /** Lần cuối dùng qua ERP (ISO); null = chưa biết / doanh nghiệp đó lỗi khi đọc. */
  readonly lastUsedAt: string | null;
}

export interface ConnectErpLinkAdminItem {
  readonly userId: string;
  readonly userName: string;
  readonly userEmail: string | null;
  /** Tài khoản ERP còn hoạt động (false: đã khoá/nghỉ việc; liên kết vẫn giữ cho tới khi thu hồi). */
  readonly userActive: boolean;
  readonly linkedAt: string;
  readonly companies: readonly ConnectErpLinkCompany[];
}

export interface ConnectErpLinkAdminList {
  readonly links: readonly ConnectErpLinkAdminItem[];
}

export interface ConnectErpLinkRevokeResponse {
  /** Số phiên cầu nối đã thu hồi ở các doanh nghiệp khác. */
  readonly revokedSessions: number;
}
