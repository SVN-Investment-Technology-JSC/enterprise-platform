/** Dữ kiện cho người đang duyệt một đơn (`GET approval-scope/facts`); chỉ người duyệt được đúng đơn đó đọc được. */
export interface HrmApprovalFacts {
  /** Đơn nghỉ: phép năm còn lại chưa trừ đơn này, và số ngày phép năm của đơn này. */
  readonly annualLeave: { readonly available: number; readonly thisRequest: number } | null;
  /** Người cùng quản lý trực tiếp đã được duyệt nghỉ hoặc công tác trùng ngày của đơn. */
  readonly away: readonly {
    readonly name: string;
    readonly kind: 'leave' | 'business_trip';
    readonly fromDate: string;
    readonly toDate: string;
  }[];
  /** Đơn làm thêm: số phút đã duyệt trong tháng (YYYY-MM) của đơn. */
  readonly overtime: { readonly month: string; readonly approvedMinutes: number } | null;
}
