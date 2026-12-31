/**
 * Cấu hình làm thêm và nghỉ bù của một tenant, lưu trong `config_json.overtimeComp` của phiên bản chính sách OT
 * (`hrm_schema.policy_versions`, policy_type = 'OT'). Không có bảng cấu hình thứ hai. Hàm thuần: đọc có mặc định, kiểm tra chặt dữ liệu người dùng gửi.
 */
import type { MonthlyCapConfig, RoundingMethod } from './overtime-monthly-cap.js';

export interface OvertimeCompPolicy {
  /** Ô tích "Áp dụng quy tắc trần làm thêm và nghỉ bù". Tắt: không cắt trần, không quy đổi. */
  readonly enabled: boolean;
  /** Bật quản lý quỹ nghỉ bù (giữ chỗ, trừ quỹ đơn Nghỉ bù). Tách khỏi `enabled` để dùng được khi chưa bật tính OT tự động. */
  readonly fundEnabled: boolean;
  /** Tự cộng quỹ nghỉ bù khi chốt công và ở tác vụ nền cuối tháng. Tắt (mặc định): chỉ cộng khi HR xác nhận. */
  readonly autoAccrue: boolean;
  readonly normalHoursPerDay: number;
  readonly monthlyCapHours: number;
  readonly yearlyCapHours: number | null;
  readonly compFactor: number;
  /** Số giờ quy đổi một ngày nghỉ; null là bằng giờ chuẩn một ngày. */
  readonly dayBasisHours: number | null;
  readonly decimals: number;
  readonly rounding: RoundingMethod;
  readonly usageStepDays: number;
  /** 0: cộng quỹ vào chính tháng phát sinh; 1: vào tháng kế tiếp. */
  readonly accrualMonthOffset: 0 | 1;
  /** Hạn dùng theo số tháng từ tháng cộng quỹ; 0 là không hạn (legacy, dùng carryover theo năm). */
  readonly expiryMonths: number;
  /**
   * Số tháng cho dùng thêm sau khi quỹ hết hạn (0 đến 2): đơn nghỉ có ngày nghỉ trong thời gian này vẫn trừ vào quỹ cũ,
   * ví dụ quỹ hết hạn 31/12, cho dùng thêm 1 tháng thì ngày nghỉ đến hết 31/01 vẫn dùng được quỹ đó.
   */
  readonly expiryExtraMonths: number;
  /** Trần số ngày nghỉ bù tích lũy; null là không giới hạn. */
  readonly accumulationCapDays: number | null;
  /** Bật/tắt lũy kế số dư nghỉ bù sang năm sau (tương tự phép năm). */
  readonly carryoverAllowed: boolean;
  /** Số ngày nghỉ bù tối đa chuyển sang năm sau; null là không giới hạn. */
  readonly maxCarryoverDays: number | null;
  /** Tháng hết hạn phần chuyển từ năm trước (1-12, cuối tháng đó ở năm sau); null là không thời hạn. */
  readonly carryoverExpiryMonth: number | null;
  /**
   * Thứ Bảy và Chủ nhật là ngày nghỉ khi phân loại ca đêm: đơn làm thêm qua đêm mà ngày hôm sau là thứ Bảy hoặc Chủ nhật tính như
   * sáng hôm sau nghỉ cả ngày (ca đêm tối đa số giờ chuẩn một ngày, phần vượt là làm thêm), dù đơn khai "đi làm". Mặc định tắt.
   */
  readonly weekendDayOff: boolean;
}

export const DEFAULT_OVERTIME_COMP_POLICY: OvertimeCompPolicy = {
  enabled: false,
  fundEnabled: false,
  autoAccrue: false,
  normalHoursPerDay: 8,
  monthlyCapHours: 40,
  yearlyCapHours: 200,
  compFactor: 1.5,
  dayBasisHours: null,
  decimals: 1,
  rounding: 'HALF_UP',
  usageStepDays: 0.5,
  accrualMonthOffset: 1,
  expiryMonths: 0,
  expiryExtraMonths: 0,
  accumulationCapDays: null,
  carryoverAllowed: false,
  maxCarryoverDays: null,
  carryoverExpiryMonth: 3,
  weekendDayOff: false,
};

const ROUNDINGS: readonly RoundingMethod[] = ['HALF_UP', 'DOWN', 'UP'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function num(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function numOrNull(v: unknown, fallback: number | null): number | null {
  if (v === null) return null;
  if (v === undefined) return fallback;
  const n = num(v, Number.NaN);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Đọc cấu hình từ `config_json` của chính sách OT; thiếu hay sai kiểu thì dùng mặc định.
 * Khung giờ đêm lấy từ khóa phẳng sẵn có `nightStartMinute`/`nightEndMinute` nếu nhóm `overtimeComp` không đặt riêng.
 */
export function parseOvertimeCompPolicy(config: Record<string, unknown> | null | undefined): OvertimeCompPolicy {
  const d = DEFAULT_OVERTIME_COMP_POLICY;
  const raw = isObject(config?.overtimeComp) ? config.overtimeComp : {};
  const rounding = ROUNDINGS.find((r) => r === raw.rounding) ?? d.rounding;
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : d.enabled;
  const fundEnabled = typeof raw.fundEnabled === 'boolean' ? raw.fundEnabled : enabled;
  return {
    enabled,
    fundEnabled,
    autoAccrue: typeof raw.autoAccrue === 'boolean' ? raw.autoAccrue : d.autoAccrue,
    normalHoursPerDay: num(raw.normalHoursPerDay, d.normalHoursPerDay),
    monthlyCapHours: num(raw.monthlyCapHours, d.monthlyCapHours),
    yearlyCapHours: numOrNull(raw.yearlyCapHours, d.yearlyCapHours),
    compFactor: num(raw.compFactor, d.compFactor),
    dayBasisHours: numOrNull(raw.dayBasisHours, d.dayBasisHours),
    decimals: num(raw.decimals, d.decimals),
    rounding,
    usageStepDays: num(raw.usageStepDays, d.usageStepDays),
    accrualMonthOffset: raw.accrualMonthOffset === 0 ? 0 : 1,
    expiryMonths: num(raw.expiryMonths, d.expiryMonths),
    expiryExtraMonths: num(raw.expiryExtraMonths, d.expiryExtraMonths),
    accumulationCapDays: numOrNull(raw.accumulationCapDays, d.accumulationCapDays),
    carryoverAllowed: typeof raw.carryoverAllowed === 'boolean' ? raw.carryoverAllowed : d.carryoverAllowed,
    maxCarryoverDays: numOrNull(raw.maxCarryoverDays, d.maxCarryoverDays),
    carryoverExpiryMonth: numOrNull(raw.carryoverExpiryMonth, d.carryoverExpiryMonth),
    weekendDayOff: typeof raw.weekendDayOff === 'boolean' ? raw.weekendDayOff : d.weekendDayOff,
  };
}

/**
 * Quy tắc dùng lô quỹ theo cấu hình. Lũy kế tắt: quỹ chỉ dùng trong năm cộng quỹ, và dùng thêm được tối đa
 * `expiryExtraMonths` tháng đầu năm sau. Lũy kế bật: hạn dùng do lô chuyển sang quyết định, không cộng thêm.
 */
export function compLotUseOf(policy: OvertimeCompPolicy): { readonly extraMonths: number; readonly yearOnly: boolean } {
  return policy.carryoverAllowed
    ? { extraMonths: 0, yearOnly: false }
    : { extraMonths: policy.expiryExtraMonths, yearOnly: true };
}

/** Cấu hình cho `summarizeOvertimeMonth`. */
export function monthlyCapConfigOf(policy: OvertimeCompPolicy): MonthlyCapConfig {
  return {
    capApplies: policy.enabled,
    monthlyCapHours: policy.monthlyCapHours,
    yearlyCapHours: policy.yearlyCapHours,
    nightCapped: false,
    compFactor: policy.compFactor,
    dayBasisHours: policy.dayBasisHours ?? policy.normalHoursPerDay,
    decimals: policy.decimals,
    rounding: policy.rounding,
  };
}

/** Kiểm tra nhóm `overtimeComp` do người dùng gửi; trả thông báo lỗi tiếng Việt hoặc null nếu hợp lệ. */
export function validateOvertimeCompPolicy(input: unknown): string | null {
  if (!isObject(input)) return 'Cấu hình làm thêm và nghỉ bù không hợp lệ';
  const has = (k: string) => input[k] !== undefined;
  const check = (k: string, ok: (n: number) => boolean, message: string): string | null => {
    if (!has(k) || input[k] === null) return null;
    const n = typeof input[k] === 'number' ? (input[k] as number) : Number.NaN;
    return Number.isFinite(n) && ok(n) ? null : message;
  };
  if (has('enabled') && typeof input.enabled !== 'boolean') return 'Ô áp dụng quy tắc phải là đúng hoặc sai';
  if (has('fundEnabled') && typeof input.fundEnabled !== 'boolean') return 'Ô bật quản lý quỹ nghỉ bù phải là đúng hoặc sai';
  if (has('autoAccrue') && typeof input.autoAccrue !== 'boolean') return 'Ô tự cộng quỹ nghỉ bù phải là đúng hoặc sai';
  if (has('carryoverAllowed') && typeof input.carryoverAllowed !== 'boolean') return 'Ô bật lũy kế nghỉ bù phải là đúng hoặc sai';
  if (has('weekendDayOff') && typeof input.weekendDayOff !== 'boolean') return 'Ô thứ Bảy và Chủ nhật là ngày nghỉ phải là đúng hoặc sai';
  if (has('rounding') && !ROUNDINGS.includes(input.rounding as RoundingMethod))
    return 'Phương pháp làm tròn phải là HALF_UP, DOWN hoặc UP';
  const errors = [
    check('normalHoursPerDay', (n) => n > 0 && n <= 24, 'Số giờ chuẩn một ngày phải lớn hơn 0 và không quá 24'),
    check('monthlyCapHours', (n) => n > 0 && n <= 744, 'Trần làm thêm theo tháng phải lớn hơn 0 và không quá 744 giờ'),
    check('yearlyCapHours', (n) => n > 0 && n <= 8784, 'Trần làm thêm theo năm phải lớn hơn 0'),
    check('compFactor', (n) => n > 0 && n <= 10, 'Hệ số quy đổi nghỉ bù phải lớn hơn 0 và không quá 10'),
    check('dayBasisHours', (n) => n > 0 && n <= 24, 'Số giờ quy đổi một ngày nghỉ phải lớn hơn 0 và không quá 24'),
    check('decimals', (n) => Number.isInteger(n) && n >= 0 && n <= 3, 'Số chữ số thập phân phải từ 0 đến 3'),
    check('usageStepDays', (n) => n > 0 && n <= 1 && Math.round((1 / n) * 1e6) % 1e6 === 0, 'Bước dùng nghỉ bù phải là ước của 1 ngày (ví dụ 0,5)'),
    check('accrualMonthOffset', (n) => n === 0 || n === 1, 'Tháng cộng quỹ phải là cùng tháng (0) hoặc tháng kế tiếp (1)'),
    check('expiryMonths', (n) => Number.isInteger(n) && n >= 0 && n <= 120, 'Hạn dùng phải từ 0 đến 120 tháng'),
    check('expiryExtraMonths', (n) => Number.isInteger(n) && n >= 0 && n <= 2, 'Thời gian cho dùng thêm sau khi hết hạn phải là 0, 1 hoặc 2 tháng'),
    check('accumulationCapDays', (n) => n > 0 && n <= 1000, 'Trần tích lũy nghỉ bù phải lớn hơn 0'),
    check('maxCarryoverDays', (n) => n >= 0 && n <= 365, 'Số ngày chuyển sang năm sau phải từ 0 đến 365'),
    check('carryoverExpiryMonth', (n) => Number.isInteger(n) && n >= 1 && n <= 12, 'Tháng hết hạn phép bù chuyển sang năm sau phải từ 1 đến 12'),
  ];
  return errors.find((e): e is string => e !== null) ?? null;
}

/**
 * Cảnh báo khi cấu hình vượt giới hạn theo luật mà hệ thống đang biết. Chỉ cảnh báo, không chặn: căn cứ pháp lý
 * (Bộ luật Lao động 2019 điều 107, Nghị định 145/2020) cần được pháp chế xác nhận cho từng trường hợp.
 */
export function overtimeCompLegalWarnings(policy: OvertimeCompPolicy): string[] {
  const warnings: string[] = [];
  if (policy.monthlyCapHours > 40)
    warnings.push('Trần làm thêm theo tháng lớn hơn 40 giờ, vượt mức theo luật; cần căn cứ pháp lý');
  if (policy.yearlyCapHours !== null && policy.yearlyCapHours > 300)
    warnings.push('Trần làm thêm theo năm lớn hơn 300 giờ, vượt mức cao nhất theo luật');
  else if (policy.yearlyCapHours !== null && policy.yearlyCapHours > 200)
    warnings.push('Trần làm thêm theo năm lớn hơn 200 giờ chỉ áp dụng cho một số ngành, cần căn cứ pháp lý');
  if (policy.yearlyCapHours === null) warnings.push('Chưa đặt trần làm thêm theo năm');
  if (!policy.enabled) warnings.push('Quy tắc trần làm thêm đang tắt: giờ làm thêm không bị cắt trần');
  return warnings;
}
