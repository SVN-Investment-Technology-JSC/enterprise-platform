/** Token DI của `FinanceAccessReader`. */
export const FINANCE_ACCESS_READER = Symbol('CRM_FINANCE_ACCESS_READER');

/**
 * Hỏi Platform xem người dùng có xem được phiếu thu Tài chính lập từ CRM không. Chỉ phục vụ ẩn hiện nút "Xem phiếu thu":
 * quyền thật vẫn do Tài chính kiểm khi đọc phiếu. Không đọc được thì trả `false`, không bao giờ ném lỗi.
 */
export interface FinanceAccessReader {
  canViewVouchers(input: { tenantId: string; userId: string; sessionId?: string }): Promise<boolean>;
}
