/**
 * Hợp đồng giao tiếp cho phân loại làm thêm / ca đêm và quỹ nghỉ bù (xem docs/HRM_THIET_KE_QUY_NGHI_BU_VA_CHOT_CHAN_DON_TU.md).
 * Chỉ kiểu dữ liệu: web và API dùng chung.
 */

/** Ngày làm việc kế tiếp sau ca xuyên đêm có được nghỉ không: không, nửa ngày, cả ngày. */
export type HrmNextDayRest = 'NONE' | 'HALF' | 'FULL';

export type HrmOvertimeRuleSet = 'NIGHT_REST' | 'CLOCK_WINDOW';
export type HrmOvertimeRounding = 'HALF_UP' | 'DOWN' | 'UP';

/** Nhóm `overtimeComp` trong `config_json` của phiên bản chính sách làm thêm (OT). */
export interface HrmOvertimeCompConfig {
  readonly enabled: boolean;
  /** Bật quản lý quỹ nghỉ bù (giữ chỗ & trừ quỹ khi tạo/duyệt đơn Nghỉ bù) độc lập với tính toán tự động từ OT. */
  readonly fundEnabled?: boolean;
  /** Tự cộng quỹ khi chốt công. Mặc định tắt: HR xem trước và xác nhận rồi mới cộng. */
  readonly autoAccrue?: boolean;
  readonly normalHoursPerDay: number;
  readonly monthlyCapHours: number;
  readonly yearlyCapHours: number | null;
  readonly compFactor: number;
  readonly dayBasisHours: number | null;
  readonly decimals: number;
  readonly rounding: HrmOvertimeRounding;
  readonly usageStepDays: number;
  readonly accrualMonthOffset: 0 | 1;
  readonly expiryMonths: number;
  /** Lũy kế tắt: số tháng (0 đến 2) đầu năm sau còn được dùng quỹ năm trước; thiếu là 0. */
  readonly expiryExtraMonths?: number;
  readonly accumulationCapDays: number | null;
  /** Bật/tắt lũy kế số dư nghỉ bù sang năm sau (tương tự phép năm). */
  readonly carryoverAllowed?: boolean;
  /** Số ngày nghỉ bù tối đa được chuyển sang năm sau; null là không giới hạn. */
  readonly maxCarryoverDays?: number | null;
  /** Tháng hết hạn phần nghỉ bù chuyển từ năm trước (1-12, cuối tháng đó ở năm sau); null là không thời hạn. */
  readonly carryoverExpiryMonth?: number | null;
  /** Thứ Bảy và Chủ nhật là ngày nghỉ khi phân loại ca đêm: đơn qua đêm sang thứ Bảy hoặc Chủ nhật tính như sáng hôm sau nghỉ cả ngày. */
  readonly weekendDayOff?: boolean;
}

export interface HrmOvertimeCompVersionSummary {
  readonly id: string;
  readonly versionNo: number;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly status: string;
  /** Mốc khóa lạc quan: gửi lại khi xóa phiên bản để không xóa nhầm bản người khác vừa đổi. */
  readonly updatedAt?: string;
  readonly config: HrmOvertimeCompConfig;
}

export interface RemoveHrmOvertimeCompVersionRequest {
  readonly reason: string;
  readonly expectedUpdatedAt: string;
}

/** Cấu hình làm thêm và nghỉ bù đang hiệu lực kèm lịch sử phiên bản. */
export interface HrmOvertimeCompSettings {
  readonly policyId: string | null;
  /** Phiên bản hiệu lực tại tháng được hỏi; null khi tenant chưa có chính sách OT. */
  readonly current: HrmOvertimeCompVersionSummary | null;
  readonly versions: readonly HrmOvertimeCompVersionSummary[];
  readonly legalWarnings: readonly string[];
}

/** Khi khoảng hiệu lực giao với phiên bản đã có: báo lỗi (mặc định) hoặc ghi đè phần giao nhau. */
export type HrmPolicyConflictMode = 'REPORT' | 'OVERWRITE';

export interface SaveHrmOvertimeCompSettingsRequest {
  /** Ngày hiệu lực: phải là mùng 1 của một tháng chưa chốt công. */
  readonly effectiveFrom: string;
  readonly onConflict?: HrmPolicyConflictMode;
  readonly config: Partial<HrmOvertimeCompConfig>;
  readonly reason?: string;
}

export type HrmOvertimeBlockSource = 'RULE' | 'MANUAL' | 'IMPORT_1OFFICE' | 'CT_DECLARED';

/** Một ca làm thêm đã phân loại (sau khi tách theo tháng). */
export interface HrmOvertimeBlock {
  readonly id: string;
  /** Mã đơn làm thêm; null với ca sinh từ giờ thực tế của đơn công tác. */
  readonly otRequestId: string | null;
  /** Dòng ngày của đơn công tác sinh ra ca này (nếu có). */
  readonly tripDayLineId?: string | null;
  readonly employeeId: string;
  readonly employeeCode: string | null;
  readonly employeeName: string | null;
  readonly periodMonth: string;
  /** Giờ địa phương dạng YYYY-MM-DDTHH:mm. */
  readonly start: string;
  readonly end: string;
  readonly hours: number;
  readonly crossesMidnight: boolean;
  /** Cột cũ: quy tắc công ty ghi cố định NIGHT_REST (CLOCK_WINDOW chỉ còn ở dữ liệu cũ); DECLARED là ca từ giờ thực tế đơn công tác. */
  readonly ruleSet: HrmOvertimeRuleSet | 'DECLARED';
  readonly restFractionSuggested: number;
  readonly otHoursSuggested: number;
  readonly nightHoursSuggested: number;
  readonly otHoursFinal: number;
  readonly nightHoursFinal: number;
  readonly source: HrmOvertimeBlockSource;
  readonly overrideReason: string | null;
  readonly overriddenAt: string | null;
  /** Kỳ công của tháng đã chốt: không sửa được. */
  readonly locked: boolean;
}

export interface OverrideHrmOvertimeBlockRequest {
  /** Giờ làm thêm chính thức của ca; phần còn lại của ca là ca đêm. */
  readonly otHours?: number;
  /** true: bỏ sửa tay, trả về gợi ý của quy tắc. */
  readonly revert?: boolean;
  readonly reason?: string;
}

export interface HrmOvertimeClassifyPreviewPart {
  readonly periodMonth: string;
  readonly start: string;
  readonly end: string;
  readonly hours: number;
  readonly restFraction: number;
  readonly otHours: number;
  readonly nightHours: number;
  readonly warnings: readonly string[];
}

export interface HrmOvertimeClassifyPreview {
  /** Quy tắc trần và nghỉ bù có đang bật cho tháng của đơn không. */
  readonly enabled: boolean;
  readonly ruleSet: HrmOvertimeRuleSet;
  readonly parts: readonly HrmOvertimeClassifyPreviewPart[];
  readonly otHours: number;
  readonly nightHours: number;
  /** Khoảng qua đêm bắt đầu từ thứ Hai đến thứ Sáu: giao diện hỏi "sáng hôm sau có đi làm". */
  readonly askNextDayRest: boolean;
}

export interface PreviewHrmOvertimeClassifyRequest {
  readonly employeeId: string;
  readonly fromAt: string;
  readonly toAt: string;
  readonly nextDayRest?: HrmNextDayRest;
}

/** Tổng hợp làm thêm của một nhân viên trong tháng. */
export interface HrmOvertimeMonthSummary {
  readonly employeeId: string;
  readonly employeeCode: string | null;
  readonly employeeName: string | null;
  readonly month: string;
  readonly actualOtHours: number;
  readonly countedOtHours: number;
  readonly nightHours: number;
  readonly excessOtHours: number;
  /** Số ngày nghỉ bù đề xuất theo chính sách. */
  readonly compDays: number;
  /** Cột "Giờ làm thêm/Ca đêm" của bảng công: giờ tính lương làm thêm cộng ca đêm. */
  readonly payrollHours: number;
  /** Tổng ngày nghỉ sau ca đêm của tháng (trừ vào ngày công). */
  readonly nightRestDays: number;
  readonly blockCount: number;
}

export interface HrmCompOffBalanceRow {
  readonly employeeId: string;
  readonly employeeCode: string | null;
  readonly employeeName: string | null;
  readonly year?: number;
  readonly openingBalance?: number;
  readonly accrued: number;
  readonly used: number;
  readonly reserved: number;
  readonly expired: number;
  readonly adjusted: number;
  /** Còn dùng được ngay (đã trừ giữ chỗ, không tính phần chuyển phép đã hết hạn). */
  readonly available: number;
  readonly carryoverRemaining?: number;
  readonly carryoverExpiryDate?: string | null;
  /** Lô sắp hết hạn gần nhất còn số dư. */
  readonly nextExpiry: { readonly days: number; readonly on: string } | null;
}

export type HrmCompOffLedgerSource = 'MANUAL' | 'IMPORT';

export type HrmCompOffLedgerKind = 'ACCRUAL' | 'RESERVE' | 'USAGE' | 'RELEASE' | 'ADJUST' | 'EXPIRE';

export interface HrmCompOffLedgerEntry {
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
  readonly createdBy: string | null;
  readonly createdAt: string;
  /** Người thực hiện (mã · tên); null khi dòng do hệ thống ghi. */
  readonly actorLabel?: string | null;
  readonly actorEmail?: string | null;
  /** Nguồn của dòng điều chỉnh: bấm tay hoặc import Excel; null với dòng khác hoặc dữ liệu cũ. */
  readonly source?: HrmCompOffLedgerSource | null;
  /** Mã lô import: các dòng cùng một lần import có chung giá trị. */
  readonly batchId?: string | null;
  /** Dòng này là dòng đảo của dòng điều chỉnh có id này. */
  readonly reversesId?: string | null;
  /** Id dòng đảo đã ghi cho dòng điều chỉnh này; null nếu chưa đảo. */
  readonly reversedById?: string | null;
}

/** Trạng thái cấu hình quỹ nghỉ bù hiện tại, cho màn Quỹ nghỉ bù biết quỹ có đang được dùng không. */
export interface HrmCompOffStatus {
  /** Bật dùng quỹ nghỉ bù: giữ chỗ và trừ quỹ khi tạo, duyệt đơn nghỉ bù. */
  readonly fundEnabled: boolean;
  /** Bật công thức tự tính từ làm thêm và ca đêm. */
  readonly formulaEnabled: boolean;
  /** Quỹ được cộng tự động khi chốt công (true) hay chờ HR xác nhận (false). */
  readonly autoAccrue: boolean;
}

/** Dòng điều chỉnh quỹ nghỉ bù kèm thông tin nhân viên, dùng cho màn lịch sử điều chỉnh toàn công ty. */
export interface HrmCompOffAdjustmentRow extends HrmCompOffLedgerEntry {
  readonly employeeId: string;
  readonly employeeName: string;
  readonly employeeCode: string;
  readonly department: string | null;
}

export interface HrmCompOffBalanceDetail {
  readonly employeeId: string;
  readonly available: number;
  readonly reserved: number;
  readonly usageStepDays: number;
  readonly lots: readonly {
    readonly lotId: string;
    readonly openedOn: string;
    readonly expiresOn: string | null;
    readonly granted: number;
    readonly remaining: number;
  }[];
  readonly entries: readonly HrmCompOffLedgerEntry[];
}

export type HrmCompOffConversionStatus = 'READY' | 'CONVERTED' | 'NOTHING' | 'CAP_REACHED';

export interface HrmCompOffConversionRow extends HrmOvertimeMonthSummary {
  readonly status: HrmCompOffConversionStatus;
  /** Số ngày đã ghi vào quỹ nếu đã chuyển đổi. */
  readonly convertedDays: number | null;
  readonly accrualOn: string;
  readonly expiresOn: string | null;
  readonly note: string | null;
}

export interface HrmCompOffConversionPreview {
  readonly month: string;
  /** Chỉ chuyển đổi khi bảng công đã chốt. */
  readonly locked: boolean;
  readonly enabled: boolean;
  readonly rows: readonly HrmCompOffConversionRow[];
}

/** Một nhân viên trong kế hoạch đảo quỹ đã cộng của tháng khi mở lại kỳ công. */
export interface HrmCompOffReversalRow {
  readonly employeeId: string;
  readonly employeeName: string | null;
  readonly employeeCode: string | null;
  /** Số ngày đã cộng của tháng (còn hiệu lực, đã trừ phần đã đảo). */
  readonly granted: number;
  /** Số ngày sẽ đảo: chỉ phần còn lại của lô, không bao giờ làm quỹ âm. */
  readonly reversible: number;
  /** Phần đã dùng (hoặc hết hạn): giữ nguyên, không đảo. */
  readonly kept: number;
  /** Số ngày đang giữ chỗ cho đơn nghỉ bù chờ duyệt: phải xử lý đơn trước khi mở lại. */
  readonly held: number;
}

export interface HrmCompOffReversalPreview {
  readonly month: string;
  readonly rows: readonly HrmCompOffReversalRow[];
  readonly totalReversible: number;
  readonly totalKept: number;
  /** Còn đơn nghỉ bù chờ duyệt đang giữ chỗ trong quỹ của tháng này: chặn mở lại. */
  readonly blocked: boolean;
}

export interface ConfirmHrmCompOffConversionRequest {
  readonly month: string;
  readonly rows: readonly {
    readonly employeeId: string;
    /** Số ngày HR chỉnh; khác đề xuất thì bắt buộc có `reason`. */
    readonly days?: number;
    readonly reason?: string;
  }[];
}

export interface HrmCompOffConversionResult {
  readonly month: string;
  readonly created: number;
  readonly skipped: readonly { readonly employeeId: string; readonly reason: string }[];
}

export interface AdjustHrmCompOffRequest {
  readonly employeeId: string;
  /** Dương cộng quỹ (mở lô mới), âm trừ quỹ theo lô gần hết hạn trước. */
  readonly days: number;
  readonly reason: string;
  /** Hạn dùng cho lô mới khi cộng; bỏ trống theo chính sách. */
  readonly expiresOn?: string | null;
}

export interface ImportHrmCompOffRow {
  readonly employeeCode: string;
  readonly days: number;
  readonly reason: string;
  readonly expiresOn?: string | null;
}

export interface ReverseHrmCompOffAdjustmentRequest {
  readonly reason: string;
}

export interface ImportHrmCompOffRequest {
  readonly rows: readonly ImportHrmCompOffRow[];
  readonly importKey?: string;
  /** Tên tệp Excel, chỉ để ghi nhật ký. */
  readonly fileName?: string;
}

export interface ImportHrmCompOffResult {
  /** Mã lô của lần import này; có ở mọi dòng điều chỉnh đã ghi. */
  readonly batchId?: string;
  readonly applied: number;
  readonly skipped: readonly {
    readonly rowIndex: number;
    readonly employeeCode: string;
    readonly reason: string;
  }[];
}

/** Số dư khả dụng cho form đơn nghỉ. */
export interface HrmCompOffAvailability {
  readonly enabled: boolean;
  readonly available: number;
  readonly reserved: number;
  readonly usageStepDays: number;
  readonly nextExpiry: { readonly days: number; readonly on: string } | null;
  /** Mã loại nghỉ "Nghỉ bù"; null nếu tenant chưa tạo. */
  readonly leaveTypeId: string | null;
}

// ---------------------------------------------------------------- giờ làm theo ngày của đơn công tác

/** Một khung giờ làm việc trong ngày: HH:mm; giờ kết thúc không sau giờ bắt đầu nghĩa là sang ngày hôm sau. */
export interface HrmTripDayWindow {
  readonly from: string;
  readonly to: string;
}

/**
 * PLANNED: giờ dự kiến (đăng ký trước, chỉ xem trước); ACTUAL_PENDING: giờ thực tế chờ người duyệt;
 * ACTUAL_APPROVED: đã duyệt và tính vào làm thêm; ACTUAL_REJECTED: bị từ chối hoặc đơn bị hủy hiệu lực.
 */
export type HrmTripDayLineStatus = 'PLANNED' | 'ACTUAL_PENDING' | 'ACTUAL_APPROVED' | 'ACTUAL_REJECTED';

export interface HrmTripDayLine {
  readonly date: string;
  readonly plannedWindows: readonly HrmTripDayWindow[];
  readonly actualWindows: readonly HrmTripDayWindow[];
  readonly status: HrmTripDayLineStatus;
  readonly decisionNote: string | null;
  /** Số phút ca của nhân viên trong ngày (0 khi không có ca). */
  readonly scheduledMinutes: number;
  /** Phút trong ca, phút làm thêm và phút đêm trong làm thêm; xem trước cho đến khi giờ thực tế được duyệt. */
  readonly normalMinutes: number;
  readonly otMinutes: number;
  readonly nightMinutes: number;
  /** Ngày kế tiếp bắt đầu làm từ chiều nên sáng hôm sau nghỉ (gợi ý hiển thị). */
  readonly restsNextMorning: boolean;
}

export interface HrmTripDayLines {
  readonly tripId: string;
  readonly employeeId: string;
  readonly fromDate: string;
  readonly toDate: string;
  readonly tripStatus: string;
  readonly lines: readonly HrmTripDayLine[];
  /** Người xem được duyệt hoặc từ chối giờ thực tế (quản lý trực tiếp hoặc người dự phòng). */
  readonly canDecide?: boolean;
  /** Người xem sửa được giờ khai (chính nhân viên hoặc người lập hộ). */
  readonly canEdit?: boolean;
}

export interface SaveHrmTripDayLinesRequest {
  readonly mode: 'PLANNED' | 'ACTUAL';
  readonly lines: readonly { readonly date: string; readonly windows: readonly HrmTripDayWindow[] }[];
}

export interface DecideHrmTripDayLinesRequest {
  readonly decision: 'APPROVE' | 'REJECT';
  /** Chỉ xử lý các ngày này; bỏ trống là mọi ngày đang chờ. */
  readonly dates?: readonly string[];
  /** Bắt buộc khi từ chối. */
  readonly note?: string;
}

/**
 * Báo cáo làm thêm giờ và quỹ nghỉ bù của một tháng, một dòng mỗi nhân viên (nguồn của trang NGHI-BU trong bảng chấm công
 * xuất lương). Giờ làm thêm theo chính sách của tháng (tháng đã chốt công thì theo ảnh chụp lúc chốt); số ngày nghỉ bù đã
 * nghỉ lấy theo ngày nghỉ của đơn nghỉ bù đã duyệt, nên khớp với ô NB trên bảng công dù đơn có được trừ quỹ hay chưa.
 */
export interface HrmCompOffMonthRow {
  readonly employeeId: string;
  readonly employeeCode: string | null;
  readonly employeeName: string | null;
  /** Giờ làm thêm thực tế (chưa áp trần), giờ tính lương (đã áp trần), giờ vượt trần, giờ ca đêm. */
  readonly actualOtHours: number;
  readonly countedOtHours: number;
  readonly excessOtHours: number;
  readonly nightHours: number;
  /** Cột "Giờ làm thêm/Ca đêm" của bảng công: giờ tính lương cộng giờ ca đêm. */
  readonly payrollHours: number;
  /** Ngày nghỉ bù đề xuất từ giờ vượt trần (chưa chắc đã chuyển vào quỹ). */
  readonly proposedCompDays: number;
  /** Tổng ngày nghỉ sau ca đêm của tháng (trừ vào ngày công). */
  readonly nightRestDays: number;
  /** Các ngày nghỉ sau ca đêm của tháng (yyyy-mm-dd) và phần ngày nghỉ (0,5 hoặc 1), để ghi chú trên bảng làm thêm giờ. */
  readonly nightRestDates: readonly { readonly date: string; readonly fraction: number }[];
  /** Ngày nghỉ bù đã duyệt rơi vào tháng (theo ngày nghỉ). */
  readonly compOffDaysTaken: number;
  /** Trong số đó, ngày của các đơn chưa có dòng nào trong sổ quỹ (tạo trước khi bật quản lý quỹ). */
  readonly compOffDaysNotInFund: number;
  /** Ngày nghỉ bù của đơn đang chờ duyệt rơi vào tháng. */
  readonly compOffDaysPending: number;
  /** Số ngày đã chuyển vào quỹ cho chính tháng này (ACCRUAL của tháng, đã trừ phần đảo). */
  readonly fundAccruedForMonth: number;
  /** Số dư quỹ còn dùng được và đang giữ chỗ tại thời điểm xem báo cáo (sổ quỹ không lưu số dư theo từng ngày). */
  readonly fundAvailable: number;
  readonly fundReserved: number;
}

export interface HrmCompOffMonthReport {
  readonly month: string;
  /** Quy tắc làm thêm và quỹ có bật ở tháng này không. */
  readonly policyEnabled: boolean;
  readonly fundEnabled: boolean;
  /** Tháng đã chốt công: giờ làm thêm lấy từ ảnh chụp lúc chốt. */
  readonly locked: boolean;
  readonly rows: readonly HrmCompOffMonthRow[];
}
