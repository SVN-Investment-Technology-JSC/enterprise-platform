import type { HrmMyCompOffEntry, HrmMyCompOffLot } from '@enterprise-platform/contracts-hrm';
import { LEDGER_KIND_LABEL } from './comp-off-model';

/** Các năm chọn được trong "Phép của tôi": năm sau, năm nay và 5 năm trước, mới nhất trước. */
export function myLeaveYearOptions(currentYear: number): { value: string; label: string }[] {
  return Array.from({ length: 7 }, (_, i) => currentYear + 1 - i).map((year) => ({ value: String(year), label: `Năm ${year}` }));
}

export type SortDirection = 'asc' | 'desc';
export type SortValue = string | number | null | undefined;

/** So hai giá trị sắp xếp: ô trống luôn xuống cuối, số so theo giá trị, chữ so theo tiếng Việt. */
export function compareSortValues(a: SortValue, b: SortValue, direction: SortDirection): number {
  const emptyA = a === null || a === undefined || a === '';
  const emptyB = b === null || b === undefined || b === '';
  if (emptyA || emptyB) return emptyA === emptyB ? 0 : emptyA ? 1 : -1;
  const order =
    typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'vi', { numeric: true, sensitivity: 'base' });
  return direction === 'asc' ? order : -order;
}

/** Sắp xếp ổn định theo một cột; không có cột thì giữ nguyên thứ tự. */
export function sortRows<T>(rows: readonly T[], value: ((row: T) => SortValue) | undefined, direction: SortDirection): T[] {
  if (!value) return [...rows];
  return rows
    .map((row, index) => ({ row, index }))
    .sort((x, y) => compareSortValues(value(x.row), value(y.row), direction) || x.index - y.index)
    .map((item) => item.row);
}

/** Tên loại giao dịch của sổ quỹ nghỉ bù, nói theo người dùng cuối. */
export function myCompOffKindLabel(entry: Pick<HrmMyCompOffEntry, 'kind' | 'days' | 'source'>): string {
  if (entry.kind === 'ADJUST') {
    if (entry.source === 'IMPORT') return 'Điều chỉnh (nhập từ Excel)';
    return entry.days < 0 ? 'Điều chỉnh giảm' : 'Điều chỉnh tăng';
  }
  return LEDGER_KIND_LABEL[entry.kind] ?? entry.kind;
}

/** Diễn giải một dòng sổ: lý do nếu có, nếu không thì tháng công của lần cộng quỹ. */
export function myCompOffNote(entry: Pick<HrmMyCompOffEntry, 'kind' | 'reason' | 'periodMonth' | 'sourceHours' | 'excessHours'>): string {
  const parts: string[] = [];
  if (entry.kind === 'ACCRUAL' && entry.periodMonth) {
    parts.push(`Giờ làm thêm vượt trần của tháng ${entry.periodMonth.slice(5)}/${entry.periodMonth.slice(0, 4)}`);
    if (entry.excessHours !== null) parts.push(`${String(Math.round(entry.excessHours * 100) / 100).replace('.', ',')} giờ dư`);
  }
  if (entry.reason) parts.push(entry.reason);
  return parts.join(' · ');
}

/** Trạng thái của lô theo hạn dùng. */
export function myCompOffLotStatus(lot: Pick<HrmMyCompOffLot, 'expiresOn' | 'expired'>, asOf: string): string {
  if (lot.expired) return 'Quá hạn, chờ thu hồi';
  if (!lot.expiresOn) return 'Không thời hạn';
  const days = Math.round((Date.parse(`${lot.expiresOn}T00:00:00Z`) - Date.parse(`${asOf}T00:00:00Z`)) / 86_400_000);
  return days <= 30 ? `Sắp hết hạn (còn ${days} ngày)` : 'Còn hạn';
}

/** Số ngày kiểu Việt Nam: dấu phẩy thập phân, tối đa 2 chữ số, có dấu + khi dương nếu `signed`. */
export function formatMyLeaveDays(value: number | null | undefined, signed = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const text = String(Math.round(value * 100) / 100).replace('.', ',');
  return signed && value > 0 ? `+${text}` : text;
}
