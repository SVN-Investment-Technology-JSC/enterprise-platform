/**
 * Luật thuần của quy trình bảng lương (GĐ5): trạng thái lần tính, chênh lệch của lần điều chỉnh sau chốt và
 * dữ liệu phiếu lương trả cho nhân viên. Không đụng DB để kiểm bằng spec.
 *
 * Trạng thái: DRAFT/REJECTED -> (tính) CALCULATED -> (gửi duyệt) IN_REVIEW -> (duyệt) APPROVED -> (chốt) FINALIZED.
 * IN_REVIEW -> (từ chối) REJECTED. Đầu vào đổi khi chưa chốt -> DRAFT.
 */

/** Trạng thái được tính lại, thêm/sửa điều chỉnh tay, hủy lần tính. */
export const PAYROLL_RUN_EDITABLE_STATUSES: readonly string[] = ['DRAFT', 'CALCULATED', 'REJECTED'];

/** Thông báo khi lần tính không được sửa/tính lại/hủy; null nếu được. */
export function payrollRunEditBlock(status: string | undefined | null): string | null {
  switch (status) {
    case 'IN_REVIEW':
      return 'Bảng lương đang chờ duyệt; cần người duyệt từ chối trước khi sửa hoặc tính lại.';
    case 'APPROVED':
      return 'Bảng lương đã duyệt; cần người duyệt từ chối (hoặc thay đổi đầu vào để đưa về nháp) trước khi sửa hoặc tính lại.';
    case 'FINALIZED':
      return 'Lần lương đã chốt; muốn sửa thì mở lần điều chỉnh.';
    case 'CANCELLED':
      return 'Lần tính đã hủy.';
    default:
      return status && PAYROLL_RUN_EDITABLE_STATUSES.includes(status) ? null : 'Lần lương không được điều chỉnh.';
  }
}

/**
 * Trạng thái lịch thu hồi tạm ứng / thu hồi phép mà lần tính đọc. Lần thường: lịch chưa trừ (SCHEDULED). Lần điều chỉnh
 * sau chốt: khoản đã trừ ở bản chốt (DEDUCTED) được tính lại y như cũ để chênh lệch không hoàn lại hay trừ lần hai; lịch
 * mới chưa trừ để dành cho kỳ sau. Dùng chung cho đường công thức cũ và đường chính sách lương.
 */
export function payrollSettledDeductionStatus(runKind: string | null | undefined): 'SCHEDULED' | 'DEDUCTED' {
  return runKind === 'ADJUSTMENT' ? 'DEDUCTED' : 'SCHEDULED';
}

/** Chốt: bắt buộc duyệt thì chỉ từ APPROVED; không bắt buộc thì CALCULATED hoặc APPROVED (hành vi cũ). */
export function payrollFinalizeAllowed(status: string, requireReview: boolean): boolean {
  return requireReview ? status === 'APPROVED' : ['CALCULATED', 'APPROVED'].includes(status);
}

export interface PayrollTotalsRow {
  readonly gross_salary?: unknown;
  readonly total_allowance?: unknown;
  readonly total_ot_pay?: unknown;
  readonly total_statutory_deductions?: unknown;
  readonly personal_income_tax?: unknown;
  readonly advance_deductions?: unknown;
  readonly other_deductions?: unknown;
  readonly net_salary?: unknown;
}

export interface PayrollItemRow {
  readonly item_code: string;
  readonly item_type: string;
  readonly description?: string | null;
  readonly amount: unknown;
}

export interface PayrollItemDelta {
  readonly itemCode: string;
  readonly itemType: string;
  readonly description: string;
  readonly before: number;
  readonly after: number;
  readonly delta: number;
}

export interface PayrollAdjustmentDelta {
  readonly baseRunId: string;
  readonly grossSalary: number;
  readonly totalAllowance: number;
  readonly totalOtPay: number;
  readonly totalStatutoryDeductions: number;
  readonly personalIncomeTax: number;
  readonly advanceDeductions: number;
  readonly otherDeductions: number;
  readonly totalDeductions: number;
  readonly netSalary: number;
  readonly items: readonly PayrollItemDelta[];
}

const money = (value: unknown) => Math.round(Number(value ?? 0) * 100) / 100;
const diff = (after: unknown, before: unknown) => money(money(after) - money(before));
const deductionsOf = (t: PayrollTotalsRow | undefined) =>
  t
    ? money(t.total_statutory_deductions) + money(t.personal_income_tax) + money(t.advance_deductions) + money(t.other_deductions)
    : 0;

/** Gộp khoản theo (loại, mã): điều chỉnh tay cùng mã cộng dồn. Không gồm NET_PAY (đã ở thực lĩnh). */
function groupItems(items: readonly PayrollItemRow[]) {
  const map = new Map<string, { itemCode: string; itemType: string; description: string; amount: number }>();
  for (const item of items) {
    if (item.item_type === 'NET_PAY') continue;
    const key = `${item.item_type}|${item.item_code}`;
    const current = map.get(key);
    if (current) current.amount = money(current.amount + money(item.amount));
    else
      map.set(key, {
        itemCode: item.item_code,
        itemType: item.item_type,
        description: item.description ?? item.item_code,
        amount: money(item.amount),
      });
  }
  return map;
}

/**
 * Chênh lệch của một nhân viên giữa lần điều chỉnh (after) và bản đã chốt gần nhất (before).
 * Nhân viên mới có trong lần điều chỉnh: before = undefined, chênh lệch = toàn bộ.
 * Tạm ứng/thu hồi phép đã trừ ở bản trước được tính lại y như cũ nên chênh lệch của chúng bằng 0 (không trừ lần hai).
 */
export function payrollAdjustmentDelta(
  baseRunId: string,
  before: PayrollTotalsRow | undefined,
  after: PayrollTotalsRow,
  beforeItems: readonly PayrollItemRow[],
  afterItems: readonly PayrollItemRow[],
): PayrollAdjustmentDelta {
  const b = before ?? {};
  const old = groupItems(beforeItems);
  const now = groupItems(afterItems);
  const items: PayrollItemDelta[] = [];
  for (const key of new Set([...old.keys(), ...now.keys()])) {
    const o = old.get(key);
    const n = now.get(key);
    const known = n ?? o;
    const delta = diff(n?.amount ?? 0, o?.amount ?? 0);
    if (!known || delta === 0) continue;
    items.push({
      itemCode: known.itemCode,
      itemType: known.itemType,
      description: known.description,
      before: o?.amount ?? 0,
      after: n?.amount ?? 0,
      delta,
    });
  }
  return {
    baseRunId,
    grossSalary: diff(after.gross_salary, b.gross_salary),
    totalAllowance: diff(after.total_allowance, b.total_allowance),
    totalOtPay: diff(after.total_ot_pay, b.total_ot_pay),
    totalStatutoryDeductions: diff(after.total_statutory_deductions, b.total_statutory_deductions),
    personalIncomeTax: diff(after.personal_income_tax, b.personal_income_tax),
    advanceDeductions: diff(after.advance_deductions, b.advance_deductions),
    otherDeductions: diff(after.other_deductions, b.other_deductions),
    totalDeductions: money(deductionsOf(after) - deductionsOf(before)),
    netSalary: diff(after.net_salary, b.net_salary),
    items,
  };
}

/** Không có gì thay đổi: không phát hành phiếu điều chỉnh, không cần chi trả. */
export function isEmptyAdjustmentDelta(delta: PayrollAdjustmentDelta | null | undefined): boolean {
  return !delta || (delta.netSalary === 0 && delta.grossSalary === 0 && delta.totalDeductions === 0 && delta.items.length === 0);
}

// ---------------------------------------------------------------------------------------------------------------
// Phiếu lương trả cho nhân viên (GET my-payslips) và cho người xem theo đơn vị.
// ---------------------------------------------------------------------------------------------------------------

/** Một lần bị trừ của khoản phạt theo bậc (đi muộn theo khung phút, quên chấm công). */
export interface PayslipPenaltyEvent {
  /** Ngày công (YYYY-MM-DD). */
  readonly date: string;
  /** Số phút đi muộn; không có với quên chấm công. */
  readonly minutes?: number;
  /** Lần thứ mấy trong tháng (đi muộn: đếm riêng từng khung phút). */
  readonly occurrence: number;
  readonly amount: number;
}

export interface PayslipLine {
  readonly name: string;
  readonly type: string;
  readonly amount: number;
  readonly explanation: string;
  readonly change?: 'INCREASE' | 'DECREASE';
  readonly delta?: number;
  /** Khoản phạt theo bậc: từng lần bị trừ, lấy từ snapshot đã lưu lúc tính lương (không tính lại). */
  readonly penaltyEvents?: readonly PayslipPenaltyEvent[];
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

/** Chuẩn hoá danh sách lần bị trừ trong snapshot (bỏ phần tử hỏng, chỉ giữ ngày, phút, lần thứ, số tiền). */
function penaltyEventsOf(value: unknown): PayslipPenaltyEvent[] {
  if (!Array.isArray(value)) return [];
  const events: PayslipPenaltyEvent[] = [];
  for (const raw of value) {
    if (!isObject(raw) || typeof raw.date !== 'string') continue;
    const minutes = Number(raw.minutes);
    events.push({
      date: raw.date,
      ...(raw.minutes !== undefined && raw.minutes !== null && Number.isFinite(minutes) ? { minutes } : {}),
      occurrence: Number(raw.occurrence) || 0,
      amount: money(raw.amount),
    });
  }
  return events;
}

/**
 * Lần bị trừ của từng khoản phạt theo bậc, theo mã khoản lương (payItemId) — đọc từ `total.input_snapshot.penalties`
 * (snapshot dòng bảng lương lưu lúc tính, đã chép vào phiếu khi phát hành).
 */
export function payslipPenaltyEvents(snapshot: unknown): Map<string, PayslipPenaltyEvent[]> {
  const total = isObject(snapshot) && isObject(snapshot.total) ? snapshot.total : null;
  const input = total ? (typeof total.input_snapshot === 'string' ? safeJson(total.input_snapshot) : total.input_snapshot) : null;
  return penaltyEventsByPayItem(isObject(input) ? input.penalties : null);
}

/** `input_snapshot.penalties` của dòng bảng lương → lần bị trừ theo payItemId (khoản không có lần nào thì bỏ). */
export function penaltyEventsByPayItem(penalties: unknown): Map<string, PayslipPenaltyEvent[]> {
  const out = new Map<string, PayslipPenaltyEvent[]>();
  if (!Array.isArray(penalties)) return out;
  for (const penalty of penalties) {
    if (!isObject(penalty) || typeof penalty.payItemId !== 'string') continue;
    const events = penaltyEventsOf(penalty.events);
    if (events.length) out.set(penalty.payItemId, events);
  }
  return out;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Mã khoản lương (payItemId) của một dòng bảng lương, lưu trong calculation_snapshot khi tính theo chính sách. */
export function payrollItemPayItemId(item: Json): string | null {
  const snapshot = isObject(item.calculation_snapshot)
    ? item.calculation_snapshot
    : isObject(item.calculationSnapshot)
      ? item.calculationSnapshot
      : null;
  return snapshot && typeof snapshot.payItemId === 'string' ? snapshot.payItemId : null;
}

/** Diễn giải ngắn của một khoản: chỉ lấy câu diễn giải có sẵn trong snapshot, không lộ công thức/đầu vào. */
function explanationOf(item: Json): string {
  const snapshot = isObject(item.calculation_snapshot) ? item.calculation_snapshot : {};
  for (const value of [item.explanation, snapshot.explanation, isObject(snapshot.policyLine) ? snapshot.policyLine.explanation : undefined])
    if (typeof value === 'string' && value.trim()) return value.trim();
  return '';
}

/**
 * Dòng phiếu lương từ snapshot đã phát hành (phiếu thường hoặc phiếu điều chỉnh). Bỏ NET_PAY (đã có thực lĩnh).
 * Phiếu thường: khoản phạt theo bậc kèm `penaltyEvents` (từng lần bị trừ). Gọi SAU khi đã bỏ khoản ẩn
 * (`withoutHiddenItems`) để khoản bị ẩn không lộ chi tiết.
 */
export function payslipLines(snapshot: unknown): PayslipLine[] {
  if (!isObject(snapshot) || !Array.isArray(snapshot.items)) return [];
  const adjustment = snapshot.kind === 'ADJUSTMENT';
  const penalties = adjustment ? new Map<string, PayslipPenaltyEvent[]>() : payslipPenaltyEvents(snapshot);
  const lines: PayslipLine[] = [];
  for (const raw of snapshot.items) {
    if (!isObject(raw)) continue;
    const type = String(raw.item_type ?? raw.itemType ?? raw.category ?? '');
    if (type === 'NET_PAY') continue;
    const amount = money(raw.amount);
    const name = String(raw.description ?? raw.name ?? raw.item_code ?? '');
    if (adjustment) {
      if (amount === 0) continue;
      lines.push({
        name,
        type,
        amount: Math.abs(amount),
        explanation: amount > 0 ? 'Tăng so với phiếu trước' : 'Giảm so với phiếu trước',
        change: amount > 0 ? 'INCREASE' : 'DECREASE',
        delta: amount,
      });
    } else {
      const payItemId = payrollItemPayItemId(raw);
      const events = payItemId ? penalties.get(payItemId) : undefined;
      lines.push({ name, type, amount: Math.abs(amount), explanation: explanationOf(raw), ...(events ? { penaltyEvents: events } : {}) });
    }
  }
  return lines;
}

const without = (value: Json, keys: readonly string[]): Json =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));

/** Bốn số cuối tài khoản, phần còn lại che. */
export function maskAccountNumber(value: unknown): string | null {
  const text = typeof value === 'string' ? value.replace(/\s+/g, '') : '';
  if (!text) return null;
  return text.length <= 4 ? text : `${'*'.repeat(Math.min(text.length - 4, 8))}${text.slice(-4)}`;
}

/** Chỉ giữ tên ngân hàng và 4 số cuối tài khoản. */
export function maskBeneficiary(value: unknown): Json | null {
  if (!isObject(value)) return null;
  return {
    bank_name: value.bank_name ?? null,
    bank_account_last4: maskAccountNumber(value.bank_account_number)?.slice(-4) ?? null,
  };
}

/**
 * Lọc snapshot phiếu lương trước khi trả cho nhân viên hoặc người xem theo đơn vị:
 * - giữ mọi khoá web/mobile cũ đang đọc: period.*, total.* (trừ số tài khoản), salaryProfiles, items[].item_code,
 *   item_type, description, amount;
 * - bỏ items[].calculation_snapshot (công thức, đầu vào, thành phần, nguồn nội bộ);
 * - total.beneficiary_snapshot chỉ còn tên ngân hàng và 4 số cuối tài khoản;
 * - bỏ total.input_snapshot (đầu vào tính lương nội bộ, kể cả chi tiết phạt của khoản bị ẩn; chi tiết phạt của khoản được
 *   hiện đã có ở `lines[].penaltyEvents`).
 * `keepBeneficiary = false` (người xem theo đơn vị) thì bỏ hẳn thông tin ngân hàng.
 */
export function sanitizePayslipSnapshot(snapshot: unknown, options: { keepBeneficiary?: boolean } = {}): Json {
  if (!isObject(snapshot)) return {};
  const keepBeneficiary = options.keepBeneficiary !== false;
  const out: Json = { ...snapshot };
  if (isObject(snapshot.total)) {
    const total = without(snapshot.total, ['beneficiary_snapshot', 'input_snapshot']);
    const beneficiary = snapshot.total.beneficiary_snapshot;
    out.total = keepBeneficiary && beneficiary ? { ...total, beneficiary_snapshot: maskBeneficiary(beneficiary) } : total;
  }
  if (Array.isArray(snapshot.items))
    out.items = snapshot.items.map((item) =>
      isObject(item) ? without(item, ['calculation_snapshot', 'calculationSnapshot']) : item,
    );
  return out;
}
