import {
  HRM_FINALIZE_WARNING_LABELS,
  HRM_PAYSLIP_POLICY_DEFAULTS,
  type HrmFinalizeWarning,
  type HrmFinalizeWarningCode,
  type HrmFinalizeWarningEmployee,
  type HrmFinalizeWarningSettings,
  type HrmPayslipPolicySettings,
} from '@enterprise-platform/contracts-hrm';

/**
 * Luật thuần của cài đặt phiếu lương (không truy cập DB): kiểm tra cài đặt, luật thứ tự chức vụ, hạn trao đổi, hạn mở
 * điều chỉnh, số tháng phiếu được xem, ẩn khoản trên phiếu và dựng cảnh báo khi chốt.
 */

export class PayslipPolicyError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;

function optionalInt(value: unknown, label: string, min: number, max: number): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new PayslipPolicyError(`${label} phải là số nguyên từ ${min} đến ${max}.`);
  return n;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Kiểm tra và chuẩn hoá cài đặt gửi lên (thiếu trường thì lấy mặc định). */
export function parsePayslipPolicy(input: unknown): HrmPayslipPolicySettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PayslipPolicyError('Cài đặt không hợp lệ.');
  const body = input as Record<string, unknown>;
  const d = HRM_PAYSLIP_POLICY_DEFAULTS;
  const exempt = body.salaryRankExemptUserIds ?? [];
  if (!Array.isArray(exempt) || exempt.length > 500 || exempt.some((id) => typeof id !== 'string' || !UUID.test(id)))
    throw new PayslipPolicyError('Danh sách người được miễn không hợp lệ.');
  const hidden = body.payslipHiddenItemCodes ?? [];
  if (
    !Array.isArray(hidden) ||
    hidden.length > 300 ||
    hidden.some((code) => typeof code !== 'string' || !code.trim() || code.length > 100)
  )
    throw new PayslipPolicyError('Danh sách khoản ẩn trên phiếu không hợp lệ.');
  const w = (body.finalizeWarnings ?? {}) as Record<string, unknown>;
  if (typeof w !== 'object' || Array.isArray(w)) throw new PayslipPolicyError('Cảnh báo khi chốt không hợp lệ.');
  const changePercent = optionalInt(w.changePercent, 'Ngưỡng chênh lệch', 1, 1000) ?? d.finalizeWarnings.changePercent;
  return {
    salaryRankRestrict: bool(body.salaryRankRestrict, d.salaryRankRestrict),
    salaryRankExemptUserIds: [...new Set(exempt as string[])],
    reopenWindowDays: optionalInt(body.reopenWindowDays, 'Số ngày được mở điều chỉnh', 0, 3650),
    payslipFeedbackDays:
      body.payslipFeedbackDays === undefined
        ? d.payslipFeedbackDays
        : optionalInt(body.payslipFeedbackDays, 'Số ngày được trao đổi', 0, 365),
    payslipHistoryMonths: optionalInt(body.payslipHistoryMonths, 'Số tháng được xem phiếu', 1, 600),
    payslipHiddenItemCodes: [...new Set((hidden as string[]).map((code) => code.trim()))],
    finalizeWarnings: {
      negativeNet: bool(w.negativeNet, d.finalizeWarnings.negativeNet),
      missingBank: bool(w.missingBank, d.finalizeWarnings.missingBank),
      payWithoutWork: bool(w.payWithoutWork, d.finalizeWarnings.payWithoutWork),
      changeVsPrevious: bool(w.changeVsPrevious, d.finalizeWarnings.changeVsPrevious),
      changePercent,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Chức vụ thấp hơn không xem, sửa lương chức vụ cao hơn
// ---------------------------------------------------------------------------------------------------------------

/**
 * Thứ tự chức vụ: số nhỏ = cao. Người xem bị chặn khi thứ tự của mình LỚN hơn thứ tự người được xem.
 * Cùng thứ tự vẫn xem được; một trong hai chưa có thứ tự thì không giới hạn.
 */
export function salaryRankHides(viewerRank: number | null | undefined, targetRank: number | null | undefined): boolean {
  if (viewerRank === null || viewerRank === undefined || targetRank === null || targetRank === undefined) return false;
  return viewerRank > targetRank;
}

/** Người được miễn luật thứ tự chức vụ: quản trị HRM/tenant hoặc có tên trong danh sách chỉ định. */
export function salaryRankExempt(
  permissions: readonly string[] | undefined,
  userId: string,
  settings: Pick<HrmPayslipPolicySettings, 'salaryRankRestrict' | 'salaryRankExemptUserIds'>,
): boolean {
  if (!settings.salaryRankRestrict) return true;
  const list = permissions ?? [];
  if (list.includes('hrm.manage') || list.includes('tenant.manage')) return true;
  return settings.salaryRankExemptUserIds.includes(userId);
}

// ---------------------------------------------------------------------------------------------------------------
// Trao đổi trên phiếu, hạn mở điều chỉnh, số tháng phiếu được xem
// ---------------------------------------------------------------------------------------------------------------

const toDate = (value: Date | string | null | undefined): Date | null => {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Hạn gửi trao đổi: phát hành + N ngày. null khi không giới hạn (null) hoặc trao đổi đang tắt (0). */
export function feedbackDeadline(publishedAt: Date | string | null | undefined, days: number | null): Date | null {
  if (days === null || days === 0) return null;
  const base = toDate(publishedAt);
  return base ? new Date(base.getTime() + days * DAY_MS) : null;
}

/** Nhân viên còn gửi trao đổi được không. */
export function feedbackOpen(publishedAt: Date | string | null | undefined, days: number | null, now: Date = new Date()): boolean {
  if (days === 0) return false;
  if (!toDate(publishedAt)) return false;
  const deadline = feedbackDeadline(publishedAt, days);
  return !deadline || now.getTime() <= deadline.getTime();
}

/** Đã quá hạn mở điều chỉnh sau chốt chưa (tính từ lần chốt đầu tiên của kỳ). */
export function reopenWindowExpired(
  finalizedAt: Date | string | null | undefined,
  days: number | null,
  now: Date = new Date(),
): boolean {
  if (days === null) return false;
  const base = toDate(finalizedAt);
  if (!base) return false;
  return now.getTime() > base.getTime() + days * DAY_MS;
}

/**
 * Giữ phiếu của N tháng (kỳ) gần nhất của chính nhân viên; null = giữ tất cả. Tháng của phiếu do `monthOf` trả (YYYY-MM).
 * Tính theo kỳ có phiếu, không theo lịch: tháng chưa phát hành không làm mất phiếu tháng trước.
 */
export function keepRecentMonths<T>(rows: readonly T[], months: number | null, monthOf: (row: T) => string): T[] {
  if (months === null) return [...rows];
  const recent = new Set([...new Set(rows.map(monthOf))].sort().reverse().slice(0, months));
  return rows.filter((row) => recent.has(monthOf(row)));
}

type Json = Record<string, unknown>;

/** Bỏ các khoản bị ẩn khỏi snapshot phiếu (theo mã khoản); tổng tiền giữ nguyên. */
export function withoutHiddenItems(snapshot: Json, hiddenCodes: readonly string[]): Json {
  if (!hiddenCodes.length || !Array.isArray(snapshot.items)) return snapshot;
  const hidden = new Set(hiddenCodes);
  return {
    ...snapshot,
    items: snapshot.items.filter((item) => {
      if (!item || typeof item !== 'object') return true;
      const code = (item as Json).item_code ?? (item as Json).itemCode;
      return !(typeof code === 'string' && hidden.has(code));
    }),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Cảnh báo khi chốt lương
// ---------------------------------------------------------------------------------------------------------------

export interface FinalizeWarningRow {
  readonly employeeId: string;
  readonly fullName: string;
  readonly employeeCode: string | null;
  readonly gross: number;
  readonly net: number;
  readonly hasBank: boolean;
  /** Tổng công (ngày công quy đổi) và phút được trả lương trong kỳ công. */
  readonly workUnits: number;
  readonly paidMinutes: number;
  /** Thực lĩnh ở bản chốt mới nhất của kỳ trước; null khi kỳ trước không có. */
  readonly previousNet: number | null;
}

const money = (n: number) => new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 }).format(Math.round(n));

/** Dựng danh sách cảnh báo theo quy tắc đang bật; quy tắc không có ai vi phạm thì không trả. */
export function buildFinalizeWarnings(
  rows: readonly FinalizeWarningRow[],
  settings: HrmFinalizeWarningSettings,
): HrmFinalizeWarning[] {
  const groups = new Map<HrmFinalizeWarningCode, HrmFinalizeWarningEmployee[]>();
  const add = (code: HrmFinalizeWarningCode, row: FinalizeWarningRow, detail: string) => {
    const list = groups.get(code) ?? [];
    list.push({ employeeId: row.employeeId, fullName: row.fullName, employeeCode: row.employeeCode, detail });
    groups.set(code, list);
  };
  for (const row of rows) {
    if (settings.negativeNet && row.net < 0) add('NEGATIVE_NET', row, `Thực lĩnh ${money(row.net)}`);
    if (settings.missingBank && row.net > 0 && !row.hasBank) add('MISSING_BANK', row, `Thực lĩnh ${money(row.net)}, chưa có số tài khoản hoặc ngân hàng`);
    if (settings.payWithoutWork && row.gross > 0 && row.workUnits <= 0 && row.paidMinutes <= 0)
      add('PAY_WITHOUT_WORK', row, `Tổng thu nhập ${money(row.gross)} nhưng kỳ công không có công`);
    if (settings.changeVsPrevious && row.previousNet !== null) {
      const prev = row.previousNet;
      const diff = row.net - prev;
      const percent = prev === 0 ? (diff === 0 ? 0 : Infinity) : (Math.abs(diff) / Math.abs(prev)) * 100;
      if (percent > settings.changePercent) {
        const sign = diff > 0 ? '+' : '';
        const pct = Number.isFinite(percent) ? ` (${sign}${Math.round((diff / Math.abs(prev)) * 100)}%)` : '';
        add('CHANGE_VS_PREVIOUS', row, `Tháng trước ${money(prev)}, tháng này ${money(row.net)}${pct}`);
      }
    }
  }
  const order: HrmFinalizeWarningCode[] = ['NEGATIVE_NET', 'MISSING_BANK', 'PAY_WITHOUT_WORK', 'CHANGE_VS_PREVIOUS'];
  return order
    .filter((code) => groups.has(code))
    .map((code) => ({
      code,
      label: HRM_FINALIZE_WARNING_LABELS[code],
      employees: groups.get(code)!.sort((a, b) => a.fullName.localeCompare(b.fullName, 'vi')),
    }));
}
