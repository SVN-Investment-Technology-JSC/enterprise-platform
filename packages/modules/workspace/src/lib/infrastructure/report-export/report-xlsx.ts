import type {
  ReportBlock,
  ReportCell,
  ReportColumn,
  ReportDocument,
  ReportGanttRow,
  ReportTone,
} from '@enterprise-platform/contracts-workspace';
import ExcelJS from 'exceljs';
import {
  BRAND,
  alignOf,
  cellTone,
  formatDateTime,
  formatDay,
  formatMoneyCompact,
  formatValue,
  rawCell,
  sheetName,
  TONES,
  widthOf,
  type TableBlock,
} from './report-format.js';

/**
 * Xuất tài liệu báo cáo ra Excel (.xlsx) bằng ExcelJS.
 *
 * Bố cục: sheet "Tổng quan" (đầu báo cáo có tên công ty, tên báo cáo, kỳ, người xuất, giờ xuất; thẻ chỉ số; thông tin chung;
 * biểu đồ dạng bảng kèm thanh dữ liệu; các bảng ngắn), và mỗi bảng dài có sheet "Chi tiết" riêng (đóng băng hàng tiêu đề, bộ lọc
 * tự động, dòng tổng bằng công thức, lặp tiêu đề khi in). Số là SỐ THẬT (tiền `#,##0`, phần trăm `0%`, ngày `dd/mm/yyyy`) để người
 * dùng sắp xếp, lọc, cộng được. In A4, vừa chiều ngang, chân trang có số trang.
 */

const FONT = 'Arial';
/** Bảng nhiều hơn chừng này dòng (hoặc rộng hơn 8 cột) thì có sheet riêng. */
const OVERVIEW_MAX_ROWS = 14;
const OVERVIEW_MAX_COLUMNS = 8;
const MIN_COLUMNS = 8;
const MAX_ROW_HEIGHT = 300;

const argb = (hex: string) => `FF${hex}`;
const solid = (hex: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: argb(hex) } });
const thin = (hex: string = BRAND.border): Partial<ExcelJS.Border> => ({ style: 'thin', color: { argb: argb(hex) } });
const allBorders = (hex?: string): Partial<ExcelJS.Borders> => ({ top: thin(hex), left: thin(hex), bottom: thin(hex), right: thin(hex) });

interface SheetPlan {
  readonly ws: ExcelJS.Worksheet;
  /** Hàng tiếp theo còn trống. */
  row: number;
  readonly columns: number;
}

/** Ngày `YYYY-MM-DD` → Date UTC nửa đêm (Excel không có múi giờ nên dùng UTC để ngày không lệch). */
function dayDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : null;
}

/** Mốc ISO → ngày giờ treo tường theo múi giờ tenant (đặt vào Date UTC để Excel hiện đúng giờ địa phương). */
function wallDate(iso: string, timeZone: string): Date | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute')));
}

function numberFormatOf(column: ReportColumn, rows: readonly Readonly<Record<string, ReportCell>>[]): string {
  const decimals = rows.some((row) => {
    const value = rawCell(row[column.key]);
    return typeof value === 'number' && !Number.isInteger(value);
  });
  switch (column.format) {
    case 'money':
      return '#,##0';
    case 'percent':
      return decimals ? '0.0"%"' : '0"%"';
    case 'number':
      return decimals ? '#,##0.00' : '#,##0';
    case 'days':
      return '#,##0" ngày"';
    case 'hours':
      return '#,##0.0" giờ"';
    case 'date':
      return 'dd/mm/yyyy';
    case 'datetime':
      return 'dd/mm/yyyy hh:mm';
    default:
      return '@';
  }
}

/** Phần trăm lưu 0–100; thanh dữ liệu cần thang cố định 0–100. */
function isPercent(column: ReportColumn): boolean {
  return column.format === 'percent';
}

function columnLetter(index: number): string {
  let value = index;
  let letters = '';
  while (value > 0) {
    const rest = (value - 1) % 26;
    letters = String.fromCharCode(65 + rest) + letters;
    value = Math.floor((value - 1) / 26);
  }
  return letters;
}

function escapeFooter(text: string): string {
  return text.replace(/&/g, '&&');
}

function pageSetup(ws: ExcelJS.Worksheet, doc: ReportDocument, headerRow?: number) {
  ws.pageSetup = {
    paperSize: 9,
    orientation: doc.orientation,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: { left: 0.4, right: 0.4, top: 0.6, bottom: 0.7, header: 0.3, footer: 0.3 },
    ...(headerRow ? { printTitlesRow: `${headerRow}:${headerRow}` } : {}),
  };
  const company = doc.header.company ? `${escapeFooter(doc.header.company)} - ` : '';
  ws.headerFooter = {
    oddFooter: `&L&8${company}${escapeFooter(doc.title)}&C&8Trang &P / &N&R&8Xuất ${escapeFooter(formatDay(doc.generatedAt.slice(0, 10)))}`,
  };
  ws.views = [{ showGridLines: false, ...(headerRow ? { state: 'frozen', ySplit: headerRow, xSplit: 0 } : {}) } as ExcelJS.WorksheetView];
}

/** Ước số dòng chữ một ô cần khi xuống dòng trong cột rộng `width` ký tự. */
function linesNeeded(text: string, width: number): number {
  if (!text) return 1;
  const usable = Math.max(4, Math.floor(width * 1.05));
  let lines = 0;
  for (const paragraph of text.split(/\r?\n/)) lines += Math.max(1, Math.ceil(paragraph.length / usable));
  return lines;
}

/** Tổng độ rộng (số ký tự) của các cột từ `from` đến `to` thật sự đang đặt trên sheet. */
function spanWidth(ws: ExcelJS.Worksheet, from: number, to: number): number {
  let total = 0;
  for (let col = from; col <= to; col++) total += ws.getColumn(col).width ?? 10;
  return total;
}

/** Chia các cột 1..`columns` thành `groups` nhóm liền nhau có tổng độ rộng gần bằng nhau (để các thẻ chỉ số rộng đều dù cột không đều). */
function columnGroups(ws: ExcelJS.Worksheet, columns: number, groups: number): [number, number][] {
  const total = spanWidth(ws, 1, columns);
  const result: [number, number][] = [];
  let start = 1;
  for (let group = 1; group <= groups; group++) {
    let end = start;
    const target = (total * group) / groups;
    while (end < columns - (groups - group) && spanWidth(ws, 1, end) < target - 1) end += 1;
    if (group === groups) end = columns;
    result.push([start, end]);
    start = end + 1;
  }
  return result;
}

function fillRange(ws: ExcelJS.Worksheet, row: number, from: number, to: number, style: (cell: ExcelJS.Cell) => void) {
  for (let col = from; col <= to; col++) style(ws.getCell(row, col));
}

function merge(ws: ExcelJS.Worksheet, row: number, from: number, to: number) {
  if (to > from) ws.mergeCells(row, from, row, to);
}

/** Đầu báo cáo đầy đủ (sheet Tổng quan). Trả hàng kế tiếp. */
function writeFullBanner(plan: SheetPlan, doc: ReportDocument): void {
  const { ws, columns } = plan;
  let row = plan.row;
  const last = columns;

  if (doc.header.company) {
    ws.getCell(row, 1).value = doc.header.company.toUpperCase();
    ws.getCell(row, 1).font = { name: FONT, size: 11, bold: true, color: { argb: argb(BRAND.primary) } };
    ws.getRow(row).height = 20;
    merge(ws, row, 1, last);
    row += 1;
  }

  ws.getCell(row, 1).value = doc.title;
  merge(ws, row, 1, last);
  fillRange(ws, row, 1, last, (cell) => {
    cell.fill = solid(BRAND.primary);
  });
  ws.getCell(row, 1).font = { name: FONT, size: 18, bold: true, color: { argb: argb(BRAND.white) } };
  ws.getCell(row, 1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(row).height = 34;
  row += 1;

  if (doc.subtitle) {
    ws.getCell(row, 1).value = doc.subtitle;
    merge(ws, row, 1, last);
    fillRange(ws, row, 1, last, (cell) => {
      cell.fill = solid(BRAND.tint);
    });
    ws.getCell(row, 1).font = { name: FONT, size: 10, italic: true, color: { argb: argb(BRAND.primary) } };
    ws.getCell(row, 1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
    ws.getRow(row).height = Math.min(MAX_ROW_HEIGHT, 6 + 14 * linesNeeded(doc.subtitle, last * 13));
    row += 1;
  }
  row += 1;

  const info: [string, string][] = [];
  if (doc.header.periodText) info.push(['Kỳ báo cáo', doc.header.periodText]);
  info.push(['Phạm vi dữ liệu', doc.header.scopeText]);
  for (const filter of doc.header.filters) info.push([filter.label, filter.value]);
  info.push(['Người xuất', doc.header.generatedBy]);
  info.push(['Ngày giờ xuất', formatDateTime(doc.header.generatedAt, 'Asia/Ho_Chi_Minh')]);
  const labelSpan = Math.min(2, Math.max(1, last - 1));
  for (const [label, value] of info) {
    ws.getCell(row, 1).value = label;
    merge(ws, row, 1, labelSpan);
    fillRange(ws, row, 1, labelSpan, (cell) => {
      cell.fill = solid(BRAND.tint);
      cell.border = allBorders();
    });
    ws.getCell(row, 1).font = { name: FONT, size: 10, bold: true, color: { argb: argb(BRAND.primary) } };
    ws.getCell(row, 1).alignment = { vertical: 'middle', indent: 1 };

    const valueStart = labelSpan + 1;
    ws.getCell(row, valueStart).value = value;
    merge(ws, row, valueStart, last);
    fillRange(ws, row, valueStart, last, (cell) => {
      cell.border = allBorders();
    });
    ws.getCell(row, valueStart).font = { name: FONT, size: 10, color: { argb: argb(BRAND.text) } };
    ws.getCell(row, valueStart).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
    const width = Math.max(10, (last - labelSpan) * 13);
    ws.getRow(row).height = Math.min(MAX_ROW_HEIGHT, Math.max(18, 4 + 14 * linesNeeded(value, width)));
    row += 1;
  }
  plan.row = row + 1;
}

/** Đầu báo cáo gọn cho sheet chi tiết (2 hàng). */
function writeCompactBanner(plan: SheetPlan, doc: ReportDocument, heading: string): void {
  const { ws, columns } = plan;
  ws.getCell(1, 1).value = heading;
  merge(ws, 1, 1, columns);
  fillRange(ws, 1, 1, columns, (cell) => {
    cell.fill = solid(BRAND.primary);
  });
  ws.getCell(1, 1).font = { name: FONT, size: 14, bold: true, color: { argb: argb(BRAND.white) } };
  ws.getCell(1, 1).alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(1).height = 28;

  const parts = [doc.header.company, doc.title, doc.header.periodText ? `Kỳ: ${doc.header.periodText}` : undefined, doc.header.scopeText].filter(Boolean);
  ws.getCell(2, 1).value = parts.join('  |  ');
  merge(ws, 2, 1, columns);
  fillRange(ws, 2, 1, columns, (cell) => {
    cell.fill = solid(BRAND.tint);
  });
  ws.getCell(2, 1).font = { name: FONT, size: 9, italic: true, color: { argb: argb(BRAND.primary) } };
  ws.getCell(2, 1).alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(2).height = 18;
  plan.row = 4;
}

function writeSectionTitle(plan: SheetPlan, title: string | undefined): void {
  if (!title) return;
  const { ws, columns } = plan;
  ws.getCell(plan.row, 1).value = title;
  merge(ws, plan.row, 1, columns);
  fillRange(ws, plan.row, 1, columns, (cell) => {
    cell.border = { bottom: { style: 'medium', color: { argb: argb(BRAND.accent) } } };
  });
  ws.getCell(plan.row, 1).font = { name: FONT, size: 12, bold: true, color: { argb: argb(BRAND.primary) } };
  ws.getCell(plan.row, 1).alignment = { vertical: 'middle' };
  ws.getRow(plan.row).height = 22;
  plan.row += 1;
}

function writeKpis(plan: SheetPlan, block: Extract<ReportBlock, { type: 'kpis' }>): void {
  const { ws, columns } = plan;
  writeSectionTitle(plan, block.title);
  const maxPerRow = Math.min(4, Math.max(1, Math.floor(columns / 2)));
  const count = block.items.length || 1;
  const perRow = count <= maxPerRow ? count : Math.ceil(count / Math.ceil(count / maxPerRow));
  const groups = columnGroups(ws, columns, perRow);
  for (let start = 0; start < block.items.length; start += perRow) {
    const slice = block.items.slice(start, start + perRow);
    const labelRow = plan.row;
    const valueRow = labelRow + 1;
    const hintRow = labelRow + 2;
    slice.forEach((item, index) => {
      const [from, to] = groups[index] ?? [1, columns];
      const tone = TONES[item.tone ?? 'default'];
      const accent = item.tone && item.tone !== 'default' ? tone.solid : BRAND.accent;
      for (const rowNumber of [labelRow, valueRow, hintRow]) {
        merge(ws, rowNumber, from, to);
        fillRange(ws, rowNumber, from, to, (cell) => {
          cell.fill = solid(BRAND.tint);
          cell.border = {
            left: rowNumber === labelRow ? { style: 'medium', color: { argb: argb(accent) } } : thin(),
            right: thin(),
            top: rowNumber === labelRow ? thin() : undefined,
            bottom: rowNumber === hintRow ? thin() : undefined,
          };
        });
      }
      const label = ws.getCell(labelRow, from);
      label.value = item.label;
      label.font = { name: FONT, size: 9, bold: true, color: { argb: argb(BRAND.muted) } };
      label.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true, indent: 1 };

      const value = ws.getCell(valueRow, from);
      const format = item.format ?? 'text';
      if (typeof item.value === 'number') {
        value.value = format === 'percent' ? item.value : item.value;
        value.numFmt =
          format === 'money' ? '#,##0' : format === 'percent' ? (Number.isInteger(item.value) ? '0"%"' : '0.0"%"') : Number.isInteger(item.value) ? '#,##0' : '#,##0.0';
      } else {
        value.value = item.value ?? '';
      }
      value.font = { name: FONT, size: 16, bold: true, color: { argb: argb(item.tone && item.tone !== 'default' ? tone.fg : BRAND.primary) } };
      value.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

      const hint = ws.getCell(hintRow, from);
      hint.value = item.hint ?? (typeof item.value === 'number' && format === 'money' ? formatMoneyCompact(item.value) + ' đ' : '');
      hint.font = { name: FONT, size: 8, italic: true, color: { argb: argb(BRAND.muted) } };
      hint.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true, indent: 1 };
    });
    ws.getRow(labelRow).height = 24;
    ws.getRow(valueRow).height = 28;
    ws.getRow(hintRow).height = 20;
    plan.row += 4;
  }
  plan.row += 0;
}

function writeFacts(plan: SheetPlan, block: Extract<ReportBlock, { type: 'facts' }>): void {
  const { ws, columns } = plan;
  writeSectionTitle(plan, block.title);
  const half = Math.max(2, Math.floor(columns / 2));
  const labelSpan = Math.max(1, Math.round(half * 0.4));
  for (let start = 0; start < block.items.length; start += 2) {
    const pair = block.items.slice(start, start + 2);
    let height = 18;
    pair.forEach((item, index) => {
      const base = index * half;
      const labelFrom = base + 1;
      const labelTo = base + labelSpan;
      const valueFrom = labelTo + 1;
      const valueTo = Math.min(columns, base + half);
      ws.getCell(plan.row, labelFrom).value = item.label;
      merge(ws, plan.row, labelFrom, labelTo);
      fillRange(ws, plan.row, labelFrom, labelTo, (cell) => {
        cell.fill = solid(BRAND.tint);
        cell.border = allBorders();
      });
      ws.getCell(plan.row, labelFrom).font = { name: FONT, size: 10, bold: true, color: { argb: argb(BRAND.primary) } };
      ws.getCell(plan.row, labelFrom).alignment = { vertical: 'middle', wrapText: true, indent: 1 };

      const valueCell = ws.getCell(plan.row, valueFrom);
      const text = item.value;
      valueCell.value = text;
      merge(ws, plan.row, valueFrom, valueTo);
      fillRange(ws, plan.row, valueFrom, valueTo, (cell) => {
        cell.border = allBorders();
      });
      valueCell.font = { name: FONT, size: 10, color: { argb: argb(BRAND.text) } };
      valueCell.alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      const lines = Math.max(linesNeeded(text, (valueTo - valueFrom + 1) * 13), linesNeeded(item.label, (labelTo - labelFrom + 1) * 13));
      height = Math.max(height, 4 + 14 * lines);
    });
    ws.getRow(plan.row).height = Math.min(MAX_ROW_HEIGHT, height);
    plan.row += 1;
  }
  plan.row += 1;
}

interface TableOptions {
  readonly doc: ReportDocument;
  readonly autoFilter?: boolean;
}

/** Ghi một bảng; trả `{headerRow, firstRow, lastRow}`. */
function writeTable(plan: SheetPlan, block: TableBlock, options: TableOptions): { headerRow: number; firstRow: number; lastRow: number } {
  const { ws } = plan;
  const { columns, rows } = block;
  const timeZone = 'Asia/Ho_Chi_Minh';
  // Sheet chi tiết đã có tiêu đề ở đầu trang; chỉ sheet Tổng quan cần tiêu đề từng bảng.
  if (!options.autoFilter) writeSectionTitle(plan, block.title);

  const headerRow = plan.row;
  columns.forEach((column, index) => {
    const cell = ws.getCell(headerRow, index + 1);
    cell.value = column.label;
    cell.fill = solid(BRAND.primary);
    cell.font = { name: FONT, size: 10, bold: true, color: { argb: argb(BRAND.white) } };
    cell.alignment = { vertical: 'middle', horizontal: alignOf(column) === 'left' ? 'left' : 'center', wrapText: true, indent: alignOf(column) === 'left' ? 1 : 0 };
    cell.border = allBorders(BRAND.primary);
  });
  const headerLines = Math.max(...columns.map((column, index) => linesNeeded(column.label, Math.max(6, (ws.getColumn(index + 1).width ?? widthOf(column)) - 1))));
  ws.getRow(headerRow).height = Math.max(26, 6 + 13 * headerLines);

  const formats = columns.map((column) => numberFormatOf(column, rows));
  rows.forEach((row, rowIndex) => {
    const rowNumber = headerRow + 1 + rowIndex;
    let lines = 1;
    columns.forEach((column, index) => {
      const cell = ws.getCell(rowNumber, index + 1);
      const raw = rawCell(row[column.key]);
      const tone = cellTone(row[column.key]);
      const align = alignOf(column);
      const format = column.format ?? 'text';
      if (raw === null || raw === '') {
        cell.value = null;
      } else if (format === 'date' && typeof raw === 'string') {
        cell.value = dayDate(raw) ?? raw;
      } else if (format === 'datetime' && typeof raw === 'string') {
        cell.value = wallDate(raw, timeZone) ?? raw;
      } else if (typeof raw === 'number') {
        cell.value = raw;
      } else {
        cell.value = raw;
      }
      if (typeof cell.value === 'number' || cell.value instanceof Date) cell.numFmt = formats[index] ?? 'General';
      cell.font = { name: FONT, size: 10, bold: tone === 'bad' || tone === 'good' ? false : undefined, color: { argb: argb(tone ? TONES[tone].fg : BRAND.text) } };
      cell.alignment = {
        vertical: 'middle',
        horizontal: tone && tone !== 'default' && typeof raw === 'string' ? 'center' : align,
        wrapText: column.wrap === true,
        indent: align === 'left' && !(tone && tone !== 'default') ? 1 : 0,
      };
      cell.border = allBorders();
      if (tone && tone !== 'default') cell.fill = solid(TONES[tone].bg);
      else if (rowIndex % 2 === 1) cell.fill = solid(BRAND.zebra);
      if (column.wrap && typeof raw === 'string') lines = Math.max(lines, linesNeeded(raw, ws.getColumn(index + 1).width ?? widthOf(column)));
    });
    if (lines > 1) ws.getRow(rowNumber).height = Math.min(MAX_ROW_HEIGHT, 4 + 13.5 * lines);
    else ws.getRow(rowNumber).height = 18;
  });

  const firstRow = headerRow + 1;
  let lastRow = headerRow + rows.length;
  if (rows.length === 0) {
    const empty = ws.getCell(firstRow, 1);
    empty.value = block.emptyText ?? 'Không có dữ liệu trong phạm vi và kỳ đã chọn.';
    merge(ws, firstRow, 1, columns.length);
    empty.font = { name: FONT, size: 10, italic: true, color: { argb: argb(BRAND.muted) } };
    empty.alignment = { vertical: 'middle', horizontal: 'center' };
    fillRange(ws, firstRow, 1, columns.length, (cell) => {
      cell.border = allBorders();
    });
    ws.getRow(firstRow).height = 24;
    lastRow = firstRow;
  }

  // Thanh dữ liệu trong ô: cột phần trăm thang 0–100; cột số khác theo giá trị lớn nhất của cột.
  columns.forEach((column, index) => {
    if (!column.bar || rows.length === 0) return;
    const letter = columnLetter(index + 1);
    const color = 'BBD3F7';
    ws.addConditionalFormatting({
      ref: `${letter}${firstRow}:${letter}${headerRow + rows.length}`,
      rules: [
        {
          type: 'dataBar',
          priority: 1,
          gradient: false,
          minLength: 0,
          maxLength: 100,
          cfvo: isPercent(column) ? [{ type: 'num', value: 0 }, { type: 'num', value: 100 }] : [{ type: 'num', value: 0 }, { type: 'max' }],
          color: { argb: argb(color) },
        } as ExcelJS.DataBarRuleType,
      ],
    });
  });

  if (block.totals && rows.length > 0) {
    const totalRow = lastRow + 1;
    columns.forEach((column, index) => {
      const cell = ws.getCell(totalRow, index + 1);
      const raw = rawCell(block.totals?.[column.key]);
      const letter = columnLetter(index + 1);
      if (typeof raw === 'number') {
        // Công thức SUBTOTAL(109) để tổng đổi theo bộ lọc, nhưng CHỈ khi số tổng đúng là tổng các dòng; số tổng kiểu khác (trung bình,
        // đếm người khác nhau...) giữ nguyên là giá trị tĩnh để Excel không tính ra con số khác. Kèm kết quả để trình xem không tính lại vẫn thấy số.
        const sum = rows.reduce((acc, row) => acc + (typeof rawCell(row[column.key]) === 'number' ? (rawCell(row[column.key]) as number) : 0), 0);
        const isSum = column.format !== 'percent' && Math.abs(sum - raw) < 0.005;
        cell.value = isSum ? { formula: `SUBTOTAL(109,${letter}${firstRow}:${letter}${headerRow + rows.length})`, result: raw } : raw;
        cell.numFmt = formats[index] ?? 'General';
      } else {
        cell.value = raw;
      }
      cell.font = { name: FONT, size: 10, bold: true, color: { argb: argb(BRAND.primary) } };
      cell.fill = solid(BRAND.tint);
      cell.alignment = { vertical: 'middle', horizontal: alignOf(column), indent: alignOf(column) === 'left' ? 1 : 0 };
      cell.border = { top: { style: 'medium', color: { argb: argb(BRAND.primary) } }, bottom: thin(BRAND.primary), left: thin(), right: thin() };
    });
    ws.getRow(totalRow).height = 20;
    lastRow = totalRow;
  }

  if (options.autoFilter && rows.length > 0) {
    ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow + rows.length, column: columns.length } };
  }

  plan.row = lastRow + 1;
  if (block.note) {
    ws.getCell(plan.row, 1).value = block.note;
    merge(ws, plan.row, 1, Math.max(columns.length, 2));
    ws.getCell(plan.row, 1).font = { name: FONT, size: 9, italic: true, color: { argb: argb(BRAND.muted) } };
    ws.getCell(plan.row, 1).alignment = { wrapText: true, vertical: 'top' };
    ws.getRow(plan.row).height = Math.min(MAX_ROW_HEIGHT, 4 + 13 * linesNeeded(block.note, spanWidth(ws, 1, Math.max(columns.length, 2))));
    plan.row += 1;
  }
  plan.row += 1;
  return { headerRow, firstRow, lastRow };
}

function chartAsTable(block: Extract<ReportBlock, { type: 'chart' }>): TableBlock {
  const format = block.format ?? 'number';
  const total = block.kind === 'pie' ? (block.series[0]?.values ?? []).reduce((sum, value) => sum + value, 0) : 0;
  const columns: ReportColumn[] = [
    { key: 'label', label: block.kind === 'line' ? 'Kỳ' : 'Nhóm', width: 30, wrap: true },
    ...block.series.map((series, index) => ({ key: `s${index}`, label: series.name, format, width: 18, bar: block.series.length === 1 } as ReportColumn)),
    ...(block.kind === 'pie' ? [{ key: 'share', label: 'Tỷ lệ', format: 'percent', width: 12, bar: true } as ReportColumn] : []),
  ];
  const rows = block.labels.map((label, rowIndex) => {
    const row: Record<string, ReportCell> = { label };
    block.series.forEach((series, index) => {
      row[`s${index}`] = series.values[rowIndex] ?? 0;
    });
    if (block.kind === 'pie') row['share'] = total > 0 ? Math.round(((block.series[0]?.values[rowIndex] ?? 0) / total) * 1000) / 10 : 0;
    return row;
  });
  return { type: 'table', title: block.title, columns, rows };
}

function ganttAsTable(block: Extract<ReportBlock, { type: 'gantt' }>): TableBlock {
  const toneText: Record<ReportTone, string> = { default: '', good: 'Đúng tiến độ', warn: 'Cần chú ý', bad: 'Chậm / quá hạn', info: 'Đang thực hiện', muted: 'Chưa bắt đầu' };
  const dayMs = 86_400_000;
  const columns: ReportColumn[] = [
    { key: 'label', label: 'Hạng mục', width: 42, wrap: true },
    { key: 'kind', label: 'Loại', width: 12 },
    { key: 'start', label: 'Bắt đầu', format: 'date' },
    { key: 'end', label: 'Kết thúc', format: 'date' },
    { key: 'days', label: 'Số ngày', format: 'days', width: 11 },
    { key: 'percent', label: 'Hoàn thành', format: 'percent', width: 14, bar: true },
    { key: 'state', label: 'Tình trạng', width: 18 },
  ];
  const rows = block.rows.map((row: ReportGanttRow) => ({
    label: row.label,
    kind: row.kind === 'phase' ? 'Giai đoạn' : row.kind === 'milestone' ? 'Mốc' : 'Công việc',
    start: row.start,
    end: row.end,
    days: Math.max(1, Math.round((Date.parse(row.end) - Date.parse(row.start)) / dayMs) + 1),
    percent: row.percent,
    state: { v: row.note ?? toneText[row.tone], tone: row.tone },
  }));
  return { type: 'table', title: block.title, columns, rows };
}

/** Bảng nào có sheet riêng. */
function isDetail(block: ReportBlock): boolean {
  return block.type === 'table' && (block.rows.length > OVERVIEW_MAX_ROWS || block.columns.length > OVERVIEW_MAX_COLUMNS);
}

function detailSheetTitle(block: TableBlock, index: number, count: number): string {
  if (block.title) return block.title;
  return count === 1 ? 'Chi tiết' : `Chi tiết ${index + 1}`;
}

function columnWidths(tables: readonly TableBlock[], minimum: number): number[] {
  const count = Math.max(minimum, ...tables.map((table) => table.columns.length));
  const widths = Array.from({ length: count }, () => 0);
  for (const table of tables) table.columns.forEach((column, index) => (widths[index] = Math.max(widths[index] ?? 0, Math.min(60, widthOf(column)))));
  // Sheet tổng quan xếp nhiều bảng chồng nhau nên cột dùng chung: kẹp độ rộng để thẻ chỉ số và các bảng không lệch quá.
  return widths.map((width, index) => Math.min(index === 0 ? 34 : 24, Math.max(width, 13)));
}

export async function renderReportXlsx(doc: ReportDocument): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = doc.header.generatedBy;
  workbook.lastModifiedBy = doc.header.generatedBy;
  workbook.created = new Date(doc.generatedAt);
  workbook.modified = new Date(doc.generatedAt);
  workbook.title = doc.title;
  workbook.company = doc.header.company ?? '';
  workbook.subject = doc.title;

  const taken = new Set<string>();
  const overviewName = sheetName('Tổng quan', taken);
  taken.add(overviewName.toLowerCase());

  const detailTables = doc.blocks.filter((block): block is TableBlock => isDetail(block));
  const overviewBlocks = doc.blocks.filter((block) => !isDetail(block));
  const overviewTables = overviewBlocks.flatMap((block): TableBlock[] =>
    block.type === 'table' ? [block] : block.type === 'chart' ? [chartAsTable(block)] : block.type === 'gantt' ? [ganttAsTable(block)] : [],
  );

  const overview = workbook.addWorksheet(overviewName, { properties: { tabColor: { argb: argb(BRAND.primary) } } });
  const widths = columnWidths(overviewTables, MIN_COLUMNS);
  widths.forEach((width, index) => {
    overview.getColumn(index + 1).width = width;
  });
  const plan: SheetPlan = { ws: overview, row: 1, columns: widths.length };
  writeFullBanner(plan, doc);

  // Mục lục các sheet chi tiết (liên kết nhảy tới sheet).
  const detailNames = detailTables.map((table, index) => {
    const name = sheetName(detailSheetTitle(table, index, detailTables.length), taken);
    taken.add(name.toLowerCase());
    return name;
  });
  if (detailNames.length > 0) {
    writeSectionTitle(plan, 'Nội dung chi tiết');
    detailTables.forEach((table, index) => {
      const cell = overview.getCell(plan.row, 1);
      cell.value = { text: `${detailNames[index]}  (${table.rows.length.toLocaleString('vi-VN')} dòng)`, hyperlink: `#'${detailNames[index]}'!A1` };
      cell.font = { name: FONT, size: 10, underline: true, color: { argb: argb('1D4ED8') } };
      merge(overview, plan.row, 1, plan.columns);
      plan.row += 1;
    });
    plan.row += 1;
  }

  for (const block of overviewBlocks) {
    switch (block.type) {
      case 'kpis':
        writeKpis(plan, block);
        break;
      case 'facts':
        writeFacts(plan, block);
        break;
      case 'table':
        writeTable(plan, block, { doc });
        break;
      case 'chart':
        writeTable(plan, chartAsTable(block), { doc });
        break;
      case 'gantt':
        writeTable(plan, ganttAsTable(block), { doc });
        break;
      case 'text': {
        writeSectionTitle(plan, block.title);
        overview.getCell(plan.row, 1).value = block.text;
        merge(overview, plan.row, 1, plan.columns);
        overview.getCell(plan.row, 1).font = { name: FONT, size: 10, color: { argb: argb(BRAND.text) } };
        overview.getCell(plan.row, 1).alignment = { wrapText: true, vertical: 'top' };
        overview.getRow(plan.row).height = Math.min(MAX_ROW_HEIGHT, 6 + 13.5 * linesNeeded(block.text, plan.columns * 13));
        plan.row += 2;
        break;
      }
    }
  }
  for (const notice of doc.notices) {
    overview.getCell(plan.row, 1).value = `Lưu ý: ${notice}`;
    merge(overview, plan.row, 1, plan.columns);
    overview.getCell(plan.row, 1).font = { name: FONT, size: 9, italic: true, color: { argb: argb(TONES.warn.fg) } };
    overview.getCell(plan.row, 1).alignment = { wrapText: true, vertical: 'top' };
    overview.getRow(plan.row).height = Math.min(MAX_ROW_HEIGHT, 4 + 13 * linesNeeded(notice, plan.columns * 13));
    plan.row += 1;
  }
  pageSetup(overview, doc);

  detailTables.forEach((table, index) => {
    const ws = workbook.addWorksheet(detailNames[index] ?? `Chi tiết ${index + 1}`, { properties: { tabColor: { argb: argb(BRAND.accent) } } });
    const widthsDetail = columnWidths([table], 1);
    widthsDetail.length = table.columns.length;
    table.columns.forEach((column, columnIndex) => {
      ws.getColumn(columnIndex + 1).width = Math.max(8, Math.min(70, widthOf(column)));
    });
    const detailPlan: SheetPlan = { ws, row: 1, columns: table.columns.length };
    writeCompactBanner(detailPlan, doc, detailSheetTitle(table, index, detailTables.length));
    const { headerRow } = writeTable(detailPlan, table, { doc, autoFilter: true });
    pageSetup(ws, doc, headerRow);
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer as ArrayBuffer);
}

/** Dùng cho kiểm thử: chữ hiển thị của một giá trị theo định dạng cột. */
export function describeCell(cell: ReportCell | undefined, column: ReportColumn): string {
  return formatValue(rawCell(cell), column.format ?? 'text');
}
