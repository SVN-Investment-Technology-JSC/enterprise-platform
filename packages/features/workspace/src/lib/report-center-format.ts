import type { ReportCell, ReportColumn, ReportFormat, ReportTone } from '@enterprise-platform/contracts-workspace';

/**
 * Định dạng số liệu của Trung tâm báo cáo theo chuẩn Việt Nam, cùng quy ước với bản xuất Excel / PDF ở server:
 * dấu chấm ngăn nghìn, dấu phẩy thập phân, ngày `dd/MM/yyyy`.
 */

const groupThousands = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');

export function formatInteger(value: number): string {
  const rounded = Math.round(value);
  return `${rounded < 0 ? '-' : ''}${groupThousands(String(Math.abs(rounded)))}`;
}

export function formatDecimal(value: number, maxDecimals = 1): string {
  const rounded = Number(value.toFixed(maxDecimals));
  const [whole = '0', fraction] = Math.abs(rounded).toString().split('.');
  return `${rounded < 0 ? '-' : ''}${groupThousands(whole)}${fraction ? `,${fraction}` : ''}`;
}

/** `21.100.000.000` → `21,1 tỷ`; `8.330.000` → `8,33 triệu`. */
export function formatMoneyCompact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${formatDecimal(value / 1e9, 2)} tỷ`;
  if (abs >= 1e6) return `${formatDecimal(value / 1e6, 1)} triệu`;
  return formatInteger(value);
}

export function formatDay(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatReportValue(value: string | number | null | undefined, format: ReportFormat = 'text'): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') {
    if (format === 'date') return formatDay(value);
    if (format === 'datetime') return formatDateTime(value);
    return value;
  }
  switch (format) {
    case 'money':
      return formatInteger(value);
    case 'percent':
      return `${formatDecimal(value, 1)}%`;
    case 'number':
      return Number.isInteger(value) ? formatInteger(value) : formatDecimal(value, 2);
    case 'days':
      return `${formatInteger(value)} ngày`;
    case 'hours':
      return `${formatDecimal(value, 1)} giờ`;
    default:
      return String(value);
  }
}

export const rawCell = (cell: ReportCell | undefined): string | number | null =>
  cell === undefined || cell === null ? null : typeof cell === 'object' ? cell.v : cell;

export const cellTone = (cell: ReportCell | undefined): ReportTone | undefined => (cell !== null && typeof cell === 'object' && cell !== undefined ? cell.tone : undefined);

export const formatCellText = (cell: ReportCell | undefined, column: ReportColumn): string => formatReportValue(rawCell(cell), column.format ?? 'text');

/** Căn lề mặc định theo định dạng: số phải, ngày giữa, chữ trái. */
export function alignOf(column: ReportColumn): 'left' | 'right' | 'center' {
  if (column.align) return column.align;
  switch (column.format) {
    case 'money':
    case 'number':
    case 'percent':
    case 'days':
    case 'hours':
      return 'right';
    case 'date':
    case 'datetime':
      return 'center';
    default:
      return 'left';
  }
}
