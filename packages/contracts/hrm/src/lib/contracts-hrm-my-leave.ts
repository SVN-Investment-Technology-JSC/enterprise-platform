/**
 * Hợp đồng giao tiếp cho màn "Phép của tôi": nhân viên tự xem phép năm và quỹ nghỉ bù của CHÍNH MÌNH.
 * Quyền `hrm.self.leave`; nhân viên lấy từ phiên đăng nhập, không bao giờ nhận `employeeId` từ client.
 * Chỉ kiểu dữ liệu: web và API dùng chung.
 */
import type { HrmCompOffLedgerKind, HrmCompOffLedgerSource } from './contracts-hrm-comp-off.js';
import type { HrmLeaveBalance } from './contracts-hrm.js';

/** Một loại phép có quỹ của nhân viên trong năm (phép năm hoặc loại có trừ quỹ khác). */
export interface HrmMyLeaveBalanceRow extends HrmLeaveBalance {
  readonly leaveTypeCode: string;
  readonly leaveTypeName: string;
  /** Loại phép năm của tenant. */
  readonly isAnnual: boolean;
  /** Được hưởng năm nay: `openingBalance + accrued + adjusted`. */
  readonly entitlement: number;
  /** Phần chuyển từ năm trước (= `openingBalance`), đã nằm trong `entitlement`. */
  readonly carryover: number;
}

/** Tóm tắt phép năm (cộng các loại phép năm của nhân viên trong năm). */
export interface HrmMyLeaveSummary {
  /** Tồn đầu năm (phép chuyển từ năm trước). */
  readonly openingBalance: number;
  /** Phát sinh trong năm (cộng phép theo chính sách, kể cả thâm niên). */
  readonly accrued: number;
  readonly adjusted: number;
  /** Được hưởng = tồn đầu năm + phát sinh + điều chỉnh. */
  readonly entitlement: number;
  readonly used: number;
  /** Đang chờ duyệt (đơn nghỉ đã gửi, giữ chỗ quỹ). */
  readonly pending: number;
  readonly remaining: number;
  /** Số ngày có thể dùng ngay (đã trừ đơn chờ duyệt). */
  readonly available: number;
  /** Phép bảo lưu còn lại và hạn dùng; null khi không có. */
  readonly carryoverRemaining: number;
  readonly carryoverExpiryDate: string | null;
}

/** `GET /v1/me/leave-balances?year=` */
export interface HrmMyLeaveBalances {
  readonly year: number;
  readonly employeeId: string;
  /** null khi tenant chưa có loại phép năm nào áp dụng cho nhân viên. */
  readonly summary: HrmMyLeaveSummary | null;
  readonly balances: readonly HrmMyLeaveBalanceRow[];
}

/** Dòng sổ quỹ nghỉ bù của chính nhân viên (không lộ người thao tác hay mã nội bộ của dòng đảo). */
export interface HrmMyCompOffEntry {
  readonly id: string;
  readonly kind: HrmCompOffLedgerKind;
  readonly days: number;
  readonly occurredOn: string;
  readonly lotId: string;
  readonly expiresOn: string | null;
  readonly periodMonth: string | null;
  readonly sourceHours: number | null;
  readonly capHours: number | null;
  readonly excessHours: number | null;
  readonly requestId: string | null;
  readonly reason: string | null;
  readonly source: HrmCompOffLedgerSource | null;
  readonly createdAt: string;
}

export interface HrmMyCompOffLot {
  readonly lotId: string;
  /** Ngày nhận (ngày phát sinh của lô). */
  readonly openedOn: string;
  /** Hạn dùng; null là không hạn. */
  readonly expiresOn: string | null;
  readonly granted: number;
  readonly remaining: number;
  /** Quá hạn dùng tại ngày xem nhưng còn số dư chưa được hệ thống thu hồi. */
  readonly expired: boolean;
}

/**
 * `GET /v1/me/comp-off?page=&pageSize=`. Khi quỹ nghỉ bù đang tắt: `enabled=false`, số = 0, không lô, không dòng sổ.
 * Số dư và lô tính tại `asOf` (ngày hôm nay theo giờ Việt Nam).
 */
export interface HrmMyCompOff {
  readonly enabled: boolean;
  readonly employeeId: string;
  readonly asOf: string;
  /** Còn dùng được ngay (đã trừ giữ chỗ). */
  readonly available: number;
  /** Đang giữ chỗ cho đơn nghỉ bù chưa duyệt. */
  readonly reserved: number;
  readonly usageStepDays: number;
  readonly nextExpiry: { readonly days: number; readonly on: string } | null;
  /** Các lô còn số dư, gần hạn trước. */
  readonly lots: readonly HrmMyCompOffLot[];
  /** Sổ giao dịch, mới nhất trước, đã phân trang. */
  readonly entries: readonly HrmMyCompOffEntry[];
  readonly pagination: { readonly page: number; readonly pageSize: number; readonly total: number };
}
