import type { HrmPayslip, HrmPayslipLine, HrmPayslipPenaltyEvent } from '@enterprise-platform/contracts-hrm';

/** Khoản trừ: loại có chữ "DEDUCT" (bảo hiểm, thuế, thu hồi tạm ứng, khấu trừ khác). */
export const isDeductionLine = (line: Pick<HrmPayslipLine, 'type'>) => line.type.toUpperCase().includes('DEDUCT');

export const isAdjustmentPayslip = (row: Pick<HrmPayslip, 'kind'>) => row.kind === 'ADJUSTMENT';

/**
 * Thứ tự danh sách phiếu: phiếu thường giữ thứ tự máy chủ trả (mới nhất trước); phiếu điều chỉnh đứng ngay sau phiếu gốc
 * (cũ trước, mới sau). Phiếu điều chỉnh không tìm thấy phiếu gốc giữ nguyên chỗ.
 */
export function orderPayslips<T extends Pick<HrmPayslip, 'id' | 'kind' | 'adjustsPayslipId' | 'issuedAt'>>(rows: readonly T[]): T[] {
  const ids = new Set(rows.map((r) => r.id));
  const childrenOf = new Map<string, T[]>();
  for (const row of rows)
    if (isAdjustmentPayslip(row) && row.adjustsPayslipId && ids.has(row.adjustsPayslipId) && row.adjustsPayslipId !== row.id)
      childrenOf.set(row.adjustsPayslipId, [...(childrenOf.get(row.adjustsPayslipId) ?? []), row]);
  const placed = new Set<string>();
  const out: T[] = [];
  const visit = (row: T) => {
    if (placed.has(row.id)) return;
    placed.add(row.id);
    out.push(row);
    for (const child of [...(childrenOf.get(row.id) ?? [])].sort((a, b) => a.issuedAt.localeCompare(b.issuedAt))) visit(child);
  };
  for (const row of rows) {
    const attached = isAdjustmentPayslip(row) && row.adjustsPayslipId && ids.has(row.adjustsPayslipId) && row.adjustsPayslipId !== row.id;
    if (!attached) visit(row);
  }
  for (const row of rows) visit(row);
  return out;
}

/** Số có dấu của một dòng: phiếu điều chỉnh dùng `delta`; phiếu thường: khoản trừ âm, khoản thu dương. */
export function signedLineAmount(line: HrmPayslipLine): number {
  if (typeof line.delta === 'number') return line.delta;
  return isDeductionLine(line) ? -line.amount : line.amount;
}

export interface PayslipLineGroups {
  readonly earnings: readonly HrmPayslipLine[];
  readonly deductions: readonly HrmPayslipLine[];
  /** Tổng thu nhập (phiếu điều chỉnh: tổng chênh lệch có dấu). */
  readonly totalEarnings: number;
  /** Tổng khấu trừ, số dương (phiếu điều chỉnh: tổng chênh lệch có dấu của khoản trừ). */
  readonly totalDeductions: number;
}

/** Chia dòng phiếu thành Thu nhập và Khấu trừ. */
export function groupPayslipLines(lines: readonly HrmPayslipLine[], adjustment = false): PayslipLineGroups {
  const earnings = lines.filter((l) => !isDeductionLine(l));
  const deductions = lines.filter((l) => isDeductionLine(l));
  const sum = (list: readonly HrmPayslipLine[], pick: (l: HrmPayslipLine) => number) =>
    Math.round(list.reduce((total, l) => total + pick(l), 0) * 100) / 100;
  return {
    earnings,
    deductions,
    totalEarnings: sum(earnings, (l) => (adjustment ? signedLineAmount(l) : l.amount)),
    totalDeductions: sum(deductions, (l) => (adjustment ? (l.delta ?? 0) : l.amount)),
  };
}

/** Số tiền có dấu kiểu Việt Nam: "+1.000.000 đ", "−500.000 đ". */
export function formatSignedVnd(value: number): string {
  const text = `${Math.abs(value).toLocaleString('vi-VN')} đ`;
  return value > 0 ? `+${text}` : value < 0 ? `−${text}` : text;
}

/** Ngày công YYYY-MM-DD → "dd/MM/yyyy" (giữ nguyên nếu không đúng dạng). */
export function penaltyEventDate(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso;
}

/** Đọc `penaltyEvents` (từng lần bị trừ) từ dữ liệu không định kiểu, ví dụ calculationSnapshot của khoản trong bảng lương. */
export function readPenaltyEvents(value: unknown): HrmPayslipPenaltyEvent[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return [];
    const e = raw as Record<string, unknown>;
    if (typeof e['date'] !== 'string') return [];
    const minutes = typeof e['minutes'] === 'number' ? e['minutes'] : undefined;
    return [{ date: e['date'], ...(minutes !== undefined ? { minutes } : {}), occurrence: Number(e['occurrence']) || 0, amount: Number(e['amount']) || 0 }];
  });
}
