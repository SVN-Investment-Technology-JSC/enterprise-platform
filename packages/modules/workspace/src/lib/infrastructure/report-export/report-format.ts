import type {
  ReportBlock,
  ReportCell,
  ReportColumn,
  ReportFormat,
  ReportTone,
} from '@enterprise-platform/contracts-workspace';

/**
 * Định dạng và bảng màu dùng chung cho mọi bản xuất (Excel, PDF, CSV) để một báo cáo trông cùng một "giọng" ở mọi nơi.
 * Chuẩn Việt Nam: dấu chấm ngăn nghìn, dấu phẩy thập phân, ngày `dd/MM/yyyy`.
 */

export const BRAND = {
  /** Xanh navy: dải tiêu đề, đầu bảng. */
  primary: '16325C',
  /** Xanh nhấn: đường kẻ nhấn, cột biểu đồ. */
  accent: '2563EB',
  /** Nền nhạt của thẻ và khối. */
  tint: 'EAF1FB',
  zebra: 'F6F8FB',
  border: 'D5DCE6',
  borderStrong: '9AA8BC',
  text: '1E293B',
  muted: '64748B',
  white: 'FFFFFF',
} as const;

/** Mỗi sắc thái có màu chữ (`fg`), nền nhạt (`bg`) và màu đặc dùng cho thanh / điểm (`solid`). */
export const TONES: Readonly<Record<ReportTone, { readonly fg: string; readonly bg: string; readonly solid: string }>> = {
  default: { fg: BRAND.text, bg: 'FFFFFF', solid: '2563EB' },
  good: { fg: '166534', bg: 'DCFCE7', solid: '16A34A' },
  warn: { fg: '92400E', bg: 'FEF3C7', solid: 'F59E0B' },
  bad: { fg: '991B1B', bg: 'FEE2E2', solid: 'DC2626' },
  info: { fg: '1E40AF', bg: 'DBEAFE', solid: '2563EB' },
  muted: { fg: '475569', bg: 'E2E8F0', solid: '94A3B8' },
};

/** Màu lần lượt cho các chuỗi số liệu của biểu đồ (không dùng đỏ/vàng/xanh lá để không nhầm với trạng thái). */
export const SERIES_PALETTE = ['2563EB', '0EA5E9', '7C3AED', '0D9488', 'DB2777', 'EA580C', '65A30D', '64748B'] as const;

export const pad2 = (value: number) => String(value).padStart(2, '0');

/** `1234567.8` → `1.234.568` (làm tròn tới đơn vị). */
export function formatInteger(value: number): string {
  const rounded = Math.round(value);
  return `${rounded < 0 ? '-' : ''}${groupThousands(String(Math.abs(rounded)))}`;
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** Số thập phân kiểu Việt Nam, bỏ số 0 thừa: `12.5` → `12,5`. */
export function formatDecimal(value: number, maxDecimals = 1): string {
  const rounded = Number(value.toFixed(maxDecimals));
  const [whole = '0', fraction] = Math.abs(rounded).toString().split('.');
  const sign = rounded < 0 ? '-' : '';
  return `${sign}${groupThousands(whole)}${fraction ? `,${fraction}` : ''}`;
}

/** Tiền gọn cho thẻ chỉ số: `21.100.000.000` → `21,1 tỷ`; `8.330.000` → `8,33 triệu`; dưới một triệu giữ đủ số. */
export function formatMoneyCompact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${formatDecimal(value / 1e9, 2)} tỷ`;
  if (abs >= 1e6) return `${formatDecimal(value / 1e6, 1)} triệu`;
  return formatInteger(value);
}

/** `YYYY-MM-DD` hoặc ISO → `dd/MM/yyyy`; không đọc được thì trả nguyên văn. */
export function formatDay(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
}

/** ISO → `dd/MM/yyyy HH:mm` theo múi giờ cho trước. */
export function formatDateTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

/** Giá trị thô của một ô (bỏ lớp màu). */
export function rawCell(cell: ReportCell | undefined): string | number | null {
  if (cell === undefined || cell === null) return null;
  return typeof cell === 'object' ? cell.v : cell;
}

export function cellTone(cell: ReportCell | undefined): ReportTone | undefined {
  return cell !== null && typeof cell === 'object' ? cell.tone : undefined;
}

/** Chữ hiển thị của một giá trị theo định dạng (dùng cho PDF, CSV và giao diện chữ). */
export function formatValue(value: string | number | null, format: ReportFormat = 'text', timeZone = 'Asia/Ho_Chi_Minh'): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') {
    if (format === 'date') return formatDay(value);
    if (format === 'datetime') return formatDateTime(value, timeZone);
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

/** Chữ của một ô bảng. */
export function formatCell(cell: ReportCell | undefined, column: ReportColumn, timeZone?: string): string {
  return formatValue(rawCell(cell), column.format ?? 'text', timeZone);
}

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

/** Độ rộng gợi ý (số ký tự) khi báo cáo không khai. */
export function widthOf(column: ReportColumn): number {
  if (column.width) return column.width;
  switch (column.format) {
    case 'money':
      return 16;
    case 'percent':
    case 'days':
    case 'hours':
      return 11;
    case 'date':
      return 12;
    case 'datetime':
      return 17;
    case 'number':
      return 11;
    default:
      return column.wrap ? 40 : 22;
  }
}

/** Tên sheet Excel hợp lệ: tối đa 31 ký tự, không chứa `\ / ? * [ ] :`, không trùng. */
export function sheetName(raw: string, taken: ReadonlySet<string>): string {
  const base = raw.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet';
  if (!taken.has(base.toLowerCase())) return base;
  for (let index = 2; index < 100; index++) {
    const suffix = ` (${index})`;
    const candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return base;
}

/** Khối bảng của tài liệu (kiểu hẹp để dùng chung). */
export type TableBlock = Extract<ReportBlock, { type: 'table' }>;

/** Bỏ dấu tiếng Việt để làm tên tệp an toàn: "Tiến độ dự án" → "TienDoDuAn". */
export function fileSafe(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');
}

/* ------------------------------------------------------------------ bảng trên bản giấy (PDF, Word) */

/** Cỡ chữ (pt) của bảng theo số cột. */
export const paperFontSize = (columns: number): number => (columns > 10 ? 7 : columns > 7 ? 7.5 : 8);

/** Độ rộng tối thiểu (pt) của một cột để chữ ngày, số, tiền không bị bẻ giữa chừng. */
export function minWidthOf(column: ReportColumn, size: number): number {
  const k = size / 8;
  switch (column.format) {
    case 'date':
      return 58 * k;
    case 'datetime':
      return 82 * k;
    case 'money':
      return 70 * k;
    case 'days':
    case 'hours':
      return 46 * k;
    case 'percent':
      return (column.bar ? 84 : 40) * k;
    case 'number':
      return 34 * k;
    default:
      return column.align === 'center' ? 52 * k : 40 * k;
  }
}

/** Bề ngang để cột còn đọc được: như `minWidthOf`, riêng cột chữ được rộng hơn để không bẻ từng âm tiết. */
function readableWidthOf(column: ReportColumn, size: number): number {
  const plain = (column.format ?? 'text') === 'text' && column.align !== 'center';
  const text = !plain ? 0 : column.wrap ? 110 : widthOf(column) > 12 ? 60 : 0;
  return Math.max(minWidthOf(column, size), (text * size) / 8);
}

/**
 * Bảng vừa bề ngang trang giấy (`width`, pt): thiếu chỗ thì bỏ dần cột `paperOptional` từ phải sang và ghi tên các cột đó dưới bảng.
 * Bảng không khai cột nào `paperOptional` thì giữ nguyên.
 */
export function fitPaperTable(block: TableBlock, width: number): TableBlock {
  const columns = [...block.columns];
  const dropped: string[] = [];
  const tooWide = () => columns.reduce((sum, column) => sum + readableWidthOf(column, paperFontSize(columns.length)), 0) > width;
  for (let index = columns.length - 1; index >= 0 && tooWide(); index--) {
    if (columns[index]?.paperOptional && columns.length > 1) dropped.unshift(...columns.splice(index, 1).map((column) => column.label));
  }
  if (dropped.length === 0) return block;
  const note = `Không đủ chỗ in các cột: ${dropped.join(', ')}. Xuất Excel để có đủ.`;
  return { ...block, columns, note: block.note ? `${block.note} ${note}` : note };
}
