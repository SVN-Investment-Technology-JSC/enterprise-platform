/**
 * Khoản trừ chấm công theo bậc số lần trong tháng (như công thức bảng công của 1Office Savina):
 * - Đi muộn theo khung phút: mỗi khung đếm lần riêng; lần thứ k của khung trừ `amounts[k-1]`, các lần sau lấy mức cuối.
 *   Ví dụ khung 1–10 phút: 10.000 → 20.000 → 30.000; khung 11–30 phút: 20.000 → 30.000 → 50.000. Muộn ngoài mọi khung không trừ
 *   tiền ở khoản này (thường đã bị tính vắng nửa ca ở Bảng công).
 * - Quên chấm công: mỗi ngày Bảng công xếp "Bất thường" (thiếu giờ vào hoặc ra) là một lần.
 * Quy tắc thuần, tính trên các ngày của bảng công ĐÃ KHOÁ; không đọc DB.
 */
import type { HrmPayPenaltyTier } from '@enterprise-platform/contracts-hrm';
import type { PayrollTimesheetDay } from './payroll-timesheet-facts.js';

export interface TieredPenaltyParams {
  readonly basis: string;
  readonly tiers?: readonly HrmPayPenaltyTier[] | null;
  readonly amounts?: readonly number[] | null;
}

export interface TieredPenaltyResult {
  readonly amount: number;
  /** Từng lần bị trừ để truy xuất trên phiếu/snapshot. */
  readonly events: readonly { readonly date: string; readonly minutes?: number; readonly occurrence: number; readonly amount: number }[];
}

const stepAmount = (amounts: readonly number[], occurrence: number) =>
  amounts.length ? Number(amounts[Math.min(occurrence, amounts.length) - 1] ?? 0) : 0;

/** Khung chứa số phút đi muộn: (fromMinutes, toMinutes]; null khi không thuộc khung nào. */
export function lateTierIndex(tiers: readonly HrmPayPenaltyTier[], lateMinutes: number): number | null {
  const index = tiers.findIndex((t) => lateMinutes > t.fromMinutes && (t.toMinutes === null || lateMinutes <= t.toMinutes));
  return index >= 0 ? index : null;
}

export function tieredPenalty(days: readonly PayrollTimesheetDay[], params: TieredPenaltyParams): TieredPenaltyResult {
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const events: { date: string; minutes?: number; occurrence: number; amount: number }[] = [];
  if (params.basis === 'LATE_TIERED') {
    const tiers = params.tiers ?? [];
    const counters = tiers.map(() => 0);
    for (const day of ordered) {
      const late = Math.max(0, Number(day.lateMinutes || 0));
      if (!late) continue;
      const index = lateTierIndex(tiers, late);
      if (index === null) continue;
      const occurrence = ++counters[index];
      events.push({ date: day.date, minutes: late, occurrence, amount: stepAmount(tiers[index].amounts, occurrence) });
    }
  } else if (params.basis === 'MISSING_PUNCH_TIERED') {
    let occurrence = 0;
    for (const day of ordered) {
      if (day.status !== 'ABNORMAL') continue;
      occurrence++;
      events.push({ date: day.date, occurrence, amount: stepAmount(params.amounts ?? [], occurrence) });
    }
  }
  const amount = Math.round(events.reduce((n, e) => n + e.amount, 0) * 100) / 100;
  return { amount, events };
}
