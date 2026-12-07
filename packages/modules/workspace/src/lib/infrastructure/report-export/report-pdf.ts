import type {
  ReportBlock,
  ReportColumn,
  ReportDocument,
  ReportGanttRow,
  ReportKpi,
  ReportTone,
} from '@enterprise-platform/contracts-workspace';
import PDFDocument from 'pdfkit';
import { NOTO_SANS_BOLD_BASE64, NOTO_SANS_REGULAR_BASE64 } from './noto-sans.generated.js';
import {
  BRAND,
  SERIES_PALETTE,
  TONES,
  alignOf,
  cellTone,
  formatCell,
  formatDateTime,
  formatDay,
  formatDecimal,
  formatInteger,
  formatMoneyCompact,
  formatValue,
  rawCell,
  widthOf,
} from './report-format.js';

/**
 * Xuất tài liệu báo cáo ra PDF A4 bằng pdfkit (thuần JavaScript, không cần trình duyệt không giao diện).
 *
 * Nhúng font Noto Sans (đã cắt gọn, có đủ dấu tiếng Việt) nên chữ không bao giờ vỡ dù máy xem không có font.
 * Bố cục tự dựng: đầu trang có tên công ty, dải tiêu đề, thẻ chỉ số, thông tin chung, bảng có đầu bảng lặp lại khi sang trang,
 * biểu đồ vẽ bằng nét vector (cột, cột chồng, ngang, tròn, đường), sơ đồ Gantt tóm tắt; chân trang có người xuất, giờ xuất, số trang.
 */

const REGULAR = 'Sans';
const BOLD = 'SansBold';
const PAGE_TOP = 58;
const PAGE_BOTTOM = 46;
const PAGE_SIDE = 34;

type PdfDoc = InstanceType<typeof PDFDocument>;

interface Layout {
  readonly doc: PdfDoc;
  readonly report: ReportDocument;
  readonly left: number;
  readonly width: number;
  y: number;
}

const rgb = (hex: string) => `#${hex}`;
const pageBottom = (doc: PdfDoc) => doc.page.height - PAGE_BOTTOM;

function setFont(doc: PdfDoc, bold: boolean, size: number): void {
  doc.font(bold ? BOLD : REGULAR).fontSize(size);
}

function textHeight(doc: PdfDoc, text: string, width: number, bold: boolean, size: number, align: 'left' | 'right' | 'center' = 'left'): number {
  setFont(doc, bold, size);
  if (!text) return size * 1.25;
  return doc.heightOfString(text, { width: Math.max(4, width), align, lineGap: 0.5 });
}

function drawText(
  doc: PdfDoc,
  text: string,
  x: number,
  y: number,
  width: number,
  options: { bold?: boolean; size?: number; color?: string; align?: 'left' | 'right' | 'center'; italic?: boolean } = {},
): void {
  setFont(doc, options.bold === true, options.size ?? 9);
  doc.fillColor(rgb(options.color ?? BRAND.text));
  doc.text(text, x, y, { width: Math.max(4, width), align: options.align ?? 'left', lineGap: 0.5 });
}

function newPage(layout: Layout): void {
  layout.doc.addPage();
  layout.y = PAGE_TOP;
}

function ensure(layout: Layout, height: number): void {
  if (layout.y + height > pageBottom(layout.doc)) newPage(layout);
}

/* ------------------------------------------------------------------ đầu, chân trang */

function drawHeaderAndFooters(doc: PdfDoc, report: ReportDocument): void {
  const range = doc.bufferedPageRange();
  const generated = formatDateTime(report.header.generatedAt, 'Asia/Ho_Chi_Minh');
  for (let index = 0; index < range.count; index++) {
    doc.switchToPage(range.start + index);
    const { width, height } = doc.page;
    const savedBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;

    // Đầu trang: biểu tượng chữ cái đầu + tên công ty bên trái, tên báo cáo bên phải, đường kẻ mảnh.
    const company = report.header.company ?? '';
    const initial = (company.trim().charAt(0) || 'B').toUpperCase();
    doc.roundedRect(PAGE_SIDE, 20, 20, 20, 4).fill(rgb(BRAND.primary));
    setFont(doc, true, 11);
    doc.fillColor(rgb(BRAND.white)).text(initial, PAGE_SIDE, 25, { width: 20, align: 'center', lineBreak: false });
    if (company) {
      setFont(doc, true, 8.5);
      doc.fillColor(rgb(BRAND.primary)).text(company, PAGE_SIDE + 27, 24, { width: (width - 2 * PAGE_SIDE) * 0.55, lineBreak: false, ellipsis: true });
    }
    setFont(doc, false, 8);
    doc.fillColor(rgb(BRAND.muted)).text(report.title, width / 2, 25, { width: width / 2 - PAGE_SIDE, align: 'right', lineBreak: false, ellipsis: true });
    doc.moveTo(PAGE_SIDE, 46).lineTo(width - PAGE_SIDE, 46).lineWidth(0.8).strokeColor(rgb(BRAND.accent)).stroke();

    // Chân trang.
    const footerY = height - 30;
    doc.moveTo(PAGE_SIDE, footerY - 5).lineTo(width - PAGE_SIDE, footerY - 5).lineWidth(0.5).strokeColor(rgb(BRAND.border)).stroke();
    setFont(doc, false, 7.5);
    doc.fillColor(rgb(BRAND.muted)).text(`Xuất bởi ${report.header.generatedBy}  ·  ${generated}`, PAGE_SIDE, footerY, {
      width: (width - 2 * PAGE_SIDE) * 0.75,
      lineBreak: false,
      ellipsis: true,
    });
    doc.fillColor(rgb(BRAND.muted)).text(`Trang ${index + 1} / ${range.count}`, width - PAGE_SIDE - 90, footerY, { width: 90, align: 'right', lineBreak: false });
    doc.page.margins.bottom = savedBottom;
  }
}

/* ------------------------------------------------------------------ khối chung */

function heading(layout: Layout, title: string | undefined, reserve = 90): void {
  if (!title) return;
  const { doc } = layout;
  // Giữ chỗ cho tiêu đề cộng một phần nội dung, để tiêu đề không bị bỏ lại một mình cuối trang.
  ensure(layout, reserve);
  layout.y += 6;
  setFont(doc, true, 11.5);
  doc.fillColor(rgb(BRAND.primary)).text(title, layout.left, layout.y, { width: layout.width, lineBreak: false, ellipsis: true });
  const lineY = layout.y + 17;
  doc.rect(layout.left, lineY, layout.width, 1.2).fill(rgb(BRAND.accent));
  layout.y = lineY + 7;
}

function drawTitleBand(layout: Layout): void {
  const { doc, report } = layout;
  const subtitle = report.subtitle ?? '';
  const titleH = textHeight(doc, report.title, layout.width - 28, true, 18);
  const subH = subtitle ? textHeight(doc, subtitle, layout.width - 28, false, 9) : 0;
  const height = titleH + subH + (subtitle ? 26 : 20);
  doc.rect(layout.left, layout.y, layout.width, height).fill(rgb(BRAND.primary));
  doc.rect(layout.left, layout.y, 5, height).fill(rgb(BRAND.accent));
  drawText(doc, report.title, layout.left + 18, layout.y + 10, layout.width - 28, { bold: true, size: 18, color: BRAND.white });
  if (subtitle) drawText(doc, subtitle, layout.left + 18, layout.y + 14 + titleH, layout.width - 28, { size: 9, color: 'CFE0FA' });
  layout.y += height + 10;
}

function drawMeta(layout: Layout): void {
  const { doc, report } = layout;
  const rows: [string, string][] = [];
  if (report.header.periodText) rows.push(['Kỳ báo cáo', report.header.periodText]);
  rows.push(['Phạm vi dữ liệu', report.header.scopeText]);
  for (const filter of report.header.filters) rows.push([filter.label, filter.value]);
  rows.push(['Người xuất', report.header.generatedBy]);
  rows.push(['Ngày giờ xuất', formatDateTime(report.header.generatedAt, 'Asia/Ho_Chi_Minh')]);

  const columnWidth = (layout.width - 12) / 2;
  const labelW = 70;
  const cellPad = 6;
  // Hai cột: lần lượt điền từng cặp nhãn - giá trị.
  const heights = rows.map(([, value]) => Math.max(14, textHeight(doc, value, columnWidth - labelW - cellPad, false, 8.5) + 6));
  const pairs: { left: number; right: number }[] = [];
  for (let i = 0; i < rows.length; i += 2) pairs.push({ left: i, right: i + 1 });
  const total = pairs.reduce((sum, pair) => sum + Math.max(heights[pair.left] ?? 0, heights[pair.right] ?? 0), 0);
  ensure(layout, Math.min(total + 12, 240));
  const startY = layout.y;
  doc.roundedRect(layout.left, startY, layout.width, total + 10, 4).fill(rgb(BRAND.tint));
  let y = startY + 5;
  for (const pair of pairs) {
    const rowH = Math.max(heights[pair.left] ?? 0, heights[pair.right] ?? 0);
    if (y + rowH > pageBottom(doc)) {
      newPage(layout);
      y = layout.y;
    }
    [pair.left, pair.right].forEach((index, offset) => {
      const entry = rows[index];
      if (!entry) return;
      const x = layout.left + 8 + offset * (columnWidth + 4);
      drawText(doc, entry[0], x, y + 2, labelW - 4, { bold: true, size: 8, color: BRAND.primary });
      drawText(doc, entry[1], x + labelW, y + 2, columnWidth - labelW - cellPad, { size: 8.5 });
    });
    y += rowH;
  }
  layout.y = Math.max(y, startY + total + 10) + 8;
}

function drawNotices(layout: Layout): void {
  const { doc, report } = layout;
  for (const notice of report.notices) {
    const h = textHeight(doc, notice, layout.width - 26, false, 8.5) + 10;
    ensure(layout, h + 4);
    doc.roundedRect(layout.left, layout.y, layout.width, h, 3).fill(rgb(TONES.warn.bg));
    doc.rect(layout.left, layout.y, 3, h).fill(rgb(TONES.warn.solid));
    drawText(doc, notice, layout.left + 12, layout.y + 5, layout.width - 22, { size: 8.5, color: TONES.warn.fg });
    layout.y += h + 5;
  }
  if (report.notices.length > 0) layout.y += 3;
}

function kpiValueText(item: ReportKpi): string {
  if (typeof item.value === 'number') {
    return item.format === 'money' ? `${formatMoneyCompact(item.value)}${Math.abs(item.value) >= 1e6 ? ' đ' : ' đ'}` : formatValue(item.value, item.format ?? 'number');
  }
  return item.value ?? '';
}

/** Số thẻ mỗi hàng sao cho các hàng đều nhau (6 thẻ: 3 + 3, không phải 5 + 1). */
export function kpisPerRow(count: number, max: number): number {
  if (count <= max) return Math.max(1, count);
  return Math.ceil(count / Math.ceil(count / max));
}

function drawKpis(layout: Layout, block: Extract<ReportBlock, { type: 'kpis' }>): void {
  const { doc } = layout;
  heading(layout, block.title);
  const perRow = kpisPerRow(block.items.length, layout.width > 600 ? 6 : 4);
  const gap = 8;
  const cardW = (layout.width - gap * (perRow - 1)) / perRow;
  for (let start = 0; start < block.items.length; start += perRow) {
    const slice = block.items.slice(start, start + perRow);
    // Chiều cao thẻ theo nội dung dài nhất trong hàng: nhãn, giá trị, chú thích có thể mỗi thứ nhiều dòng.
    const sizeOf = (value: string) => (value.length > 14 ? 11 : value.length > 10 ? 13 : 15);
    const labelH = Math.max(...slice.map((item) => textHeight(doc, item.label, cardW - 16, true, 7.5)));
    const valueH = Math.max(...slice.map((item) => textHeight(doc, kpiValueText(item), cardW - 16, true, sizeOf(kpiValueText(item)))));
    const hintH = Math.max(0, ...slice.map((item) => (item.hint ? textHeight(doc, item.hint, cardW - 16, false, 7) : 0)));
    const cardH = Math.max(56, 6 + labelH + 3 + valueH + (hintH > 0 ? 2 + hintH : 0) + 7);
    ensure(layout, cardH + gap);
    slice.forEach((item, index) => {
      const x = layout.left + index * (cardW + gap);
      const tone = TONES[item.tone ?? 'default'];
      const accent = item.tone && item.tone !== 'default' ? tone.solid : BRAND.accent;
      doc.roundedRect(x, layout.y, cardW, cardH, 4).fill(rgb(BRAND.tint));
      doc.roundedRect(x, layout.y, 3.5, cardH, 1.5).fill(rgb(accent));
      drawText(doc, item.label, x + 10, layout.y + 6, cardW - 16, { size: 7.5, bold: true, color: BRAND.muted });
      const value = kpiValueText(item);
      const valueY = layout.y + 6 + labelH + 3;
      drawText(doc, value, x + 10, valueY, cardW - 16, { size: sizeOf(value), bold: true, color: item.tone && item.tone !== 'default' ? tone.fg : BRAND.primary });
      if (item.hint) drawText(doc, item.hint, x + 10, valueY + valueH + 2, cardW - 16, { size: 7, color: BRAND.muted });
    });
    layout.y += cardH + gap;
  }
  layout.y += 2;
}

function drawFacts(layout: Layout, block: Extract<ReportBlock, { type: 'facts' }>): void {
  const { doc } = layout;
  heading(layout, block.title);
  const gap = 8;
  const colW = (layout.width - gap) / 2;
  const labelW = Math.min(92, colW * 0.4);
  for (let start = 0; start < block.items.length; start += 2) {
    const pair = block.items.slice(start, start + 2);
    const heights = pair.map((item) => Math.max(textHeight(doc, item.value, colW - labelW - 10, false, 8.5), textHeight(doc, item.label, labelW - 10, true, 8)) + 8);
    const rowH = Math.max(...heights, 18);
    ensure(layout, rowH);
    pair.forEach((item, index) => {
      const x = layout.left + index * (colW + gap);
      doc.rect(x, layout.y, labelW, rowH).fill(rgb(BRAND.tint));
      doc.rect(x, layout.y, colW, rowH).lineWidth(0.5).stroke(rgb(BRAND.border));
      drawText(doc, item.label, x + 6, layout.y + 4, labelW - 10, { size: 8, bold: true, color: BRAND.primary });
      drawText(doc, item.value, x + labelW + 6, layout.y + 4, colW - labelW - 10, { size: 8.5 });
    });
    layout.y += rowH;
  }
  layout.y += 10;
}

/* ------------------------------------------------------------------ bảng */

interface ColumnLayout {
  readonly column: ReportColumn;
  readonly x: number;
  readonly width: number;
}

/** Độ rộng tối thiểu (pt) của một cột để chữ ngày, số, tiền không bị bẻ giữa chừng. */
function minWidthOf(column: ReportColumn, size: number): number {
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

function layoutColumns(columns: readonly ReportColumn[], left: number, width: number, size: number): ColumnLayout[] {
  const weights = columns.map((column) => Math.max(6, Math.min(60, widthOf(column))));
  const sum = weights.reduce((a, b) => a + b, 0);
  const minimums = columns.map((column) => minWidthOf(column, size));
  let widths = weights.map((weight) => (weight / sum) * width);
  // Cột nào hẹp hơn mức tối thiểu thì nâng lên; phần thiếu trừ vào các cột còn dư rộng (theo tỷ lệ phần dư).
  for (let round = 0; round < 6; round++) {
    const deficit = widths.reduce((acc, w, i) => acc + Math.max(0, (minimums[i] ?? 0) - w), 0);
    if (deficit < 0.01) break;
    const slack = widths.reduce((acc, w, i) => acc + Math.max(0, w - (minimums[i] ?? 0)), 0);
    if (slack <= 0) break;
    const ratio = Math.min(1, deficit / slack);
    widths = widths.map((w, i) => {
      const min = minimums[i] ?? 0;
      return w < min ? min : w - (w - min) * ratio;
    });
  }
  let x = left;
  return columns.map((column, index) => {
    const w = widths[index] ?? 40;
    const entry = { column, x, width: w };
    x += w;
    return entry;
  });
}

function drawTable(layout: Layout, block: Extract<ReportBlock, { type: 'table' }>): void {
  const { doc } = layout;
  heading(layout, block.title, 110);
  const columns = block.columns;
  const size = columns.length > 10 ? 7 : columns.length > 7 ? 7.5 : 8;
  const padX = 4;
  const padY = 3.5;
  const cols = layoutColumns(columns, layout.left, layout.width, size);

  const headerHeight = () =>
    Math.max(...cols.map(({ column, width }) => textHeight(doc, column.label, width - padX * 2, true, size, alignOf(column) === 'left' ? 'left' : 'center'))) + padY * 2 + 1;

  const drawHeader = () => {
    const h = headerHeight();
    doc.rect(layout.left, layout.y, layout.width, h).fill(rgb(BRAND.primary));
    for (const { column, x, width } of cols) {
      const align = alignOf(column) === 'left' ? 'left' : 'center';
      const th = textHeight(doc, column.label, width - padX * 2, true, size, align);
      drawText(doc, column.label, x + padX, layout.y + (h - th) / 2, width - padX * 2, { bold: true, size, color: BRAND.white, align });
    }
    layout.y += h;
  };

  if (block.rows.length === 0) {
    ensure(layout, 40);
    drawHeader();
    const h = 24;
    doc.rect(layout.left, layout.y, layout.width, h).lineWidth(0.5).stroke(rgb(BRAND.border));
    drawText(doc, block.emptyText ?? 'Không có dữ liệu trong phạm vi và kỳ đã chọn.', layout.left, layout.y + 7, layout.width, { size: 8.5, color: BRAND.muted, align: 'center' });
    layout.y += h + 8;
    return;
  }

  const barMax = new Map<string, number>();
  for (const { column } of cols) {
    if (!column.bar) continue;
    const values = block.rows.map((row) => rawCell(row[column.key])).filter((value): value is number => typeof value === 'number');
    barMax.set(column.key, column.format === 'percent' ? 100 : Math.max(1, ...values));
  }

  ensure(layout, headerHeight() + 40);
  drawHeader();

  const rowHeightOf = (row: (typeof block.rows)[number]) =>
    Math.max(
      ...cols.map(({ column, width }) => {
        const text = formatCell(row[column.key], column);
        const inner = column.bar ? width - padX * 2 - 34 : width - padX * 2;
        return textHeight(doc, text, inner, false, size, alignOf(column)) ;
      }),
      size + 2,
    ) +
    padY * 2;

  const drawRow = (row: (typeof block.rows)[number], index: number, height: number, bold = false, fill?: string) => {
    doc.rect(layout.left, layout.y, layout.width, height).fill(rgb(fill ?? (index % 2 === 1 ? BRAND.zebra : BRAND.white)));
    for (const { column, x, width } of cols) {
      const cell = row[column.key];
      const tone = cellTone(cell);
      const text = formatCell(cell, column);
      const align = tone && tone !== 'default' && typeof rawCell(cell) === 'string' ? 'center' : alignOf(column);
      if (tone && tone !== 'default') doc.rect(x, layout.y, width, height).fill(rgb(TONES[tone].bg));
      const color = tone ? TONES[tone].fg : BRAND.text;
      if (column.bar && typeof rawCell(cell) === 'number') {
        const value = rawCell(cell) as number;
        const max = barMax.get(column.key) ?? 100;
        const barX = x + padX + 34;
        const barW = width - padX * 2 - 34;
        drawText(doc, text, x + padX, layout.y + Math.max(padY, (height - size * 1.25) / 2), 32, { size, color, align: 'left', bold });
        if (barW > 8) {
          const barH = 6;
          const barY = layout.y + (height - barH) / 2;
          doc.roundedRect(barX, barY, barW, barH, 2).fill(rgb('E2E8F0'));
          const fillW = Math.max(0, Math.min(1, value / max)) * barW;
          if (fillW > 0.5) doc.roundedRect(barX, barY, fillW, barH, 2).fill(rgb(tone && tone !== 'default' ? TONES[tone].solid : TONES.info.solid));
        }
      } else {
        const th = textHeight(doc, text, width - padX * 2, bold, size, align);
        drawText(doc, text, x + padX, layout.y + Math.max(padY, (height - th) / 2), width - padX * 2, { size, color, align, bold });
      }
    }
    // Đường kẻ ngang và dọc mảnh.
    doc.lineWidth(0.4).strokeColor(rgb(BRAND.border));
    doc.moveTo(layout.left, layout.y + height).lineTo(layout.left + layout.width, layout.y + height).stroke();
    for (const { x } of cols) doc.moveTo(x, layout.y).lineTo(x, layout.y + height).stroke();
    doc.moveTo(layout.left + layout.width, layout.y).lineTo(layout.left + layout.width, layout.y + height).stroke();
    layout.y += height;
  };

  block.rows.forEach((row, index) => {
    const height = rowHeightOf(row);
    if (layout.y + height > pageBottom(doc)) {
      newPage(layout);
      drawHeader();
    }
    drawRow(row, index, height);
  });

  if (block.totals) {
    const height = rowHeightOf(block.totals) + 2;
    if (layout.y + height > pageBottom(doc)) {
      newPage(layout);
      drawHeader();
    }
    doc.moveTo(layout.left, layout.y).lineTo(layout.left + layout.width, layout.y).lineWidth(1.2).strokeColor(rgb(BRAND.primary)).stroke();
    drawRow(block.totals, 0, height, true, BRAND.tint);
  }
  layout.y += 6;
  if (block.note) {
    const h = textHeight(doc, block.note, layout.width, false, 7.5);
    ensure(layout, h + 4);
    drawText(doc, block.note, layout.left, layout.y, layout.width, { size: 7.5, color: BRAND.muted });
    layout.y += h + 4;
  }
  layout.y += 8;
}

/* ------------------------------------------------------------------ biểu đồ */

const toneOrPalette = (tone: ReportTone | undefined, index: number) => (tone && tone !== 'default' ? TONES[tone].solid : (SERIES_PALETTE[index % SERIES_PALETTE.length] ?? '2563EB'));
/** Màu của điểm thứ `index` trong chuỗi: màu nghĩa của điểm nếu có, không thì theo chuỗi / bảng màu. */
const pointColor = (series: { tone?: ReportTone; pointTones?: readonly (ReportTone | undefined)[] }, index: number, fallbackIndex: number) =>
  series.pointTones?.[index] ? toneOrPalette(series.pointTones[index], fallbackIndex) : toneOrPalette(series.tone, fallbackIndex);

function axisLabel(value: number, format: string | undefined): string {
  if (format === 'money') return formatMoneyCompact(value);
  if (format === 'percent') return `${formatDecimal(value, 0)}%`;
  return Number.isInteger(value) ? formatInteger(value) : formatDecimal(value, 1);
}

/** Thang chia đẹp: bội của 1, 2, 5 × 10^n, tối đa ~5 vạch. */
function niceScale(max: number): { max: number; step: number } {
  if (max <= 0) return { max: 1, step: 0.25 };
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = [1, 2, 2.5, 5, 10].find((candidate) => candidate * power >= rough) ?? 10;
  const step = unit * power;
  return { max: Math.ceil(max / step) * step, step };
}

function drawLegend(layout: Layout, items: readonly { name: string; color: string }[], y: number): number {
  const { doc } = layout;
  let x = layout.left;
  setFont(doc, false, 7.5);
  for (const item of items) {
    const w = doc.widthOfString(item.name) + 18;
    if (x + w > layout.left + layout.width) break;
    doc.rect(x, y + 2, 8, 8).fill(rgb(item.color));
    drawText(doc, item.name, x + 12, y + 1.5, w, { size: 7.5, color: BRAND.muted });
    x += w + 8;
  }
  return y + 14;
}

function truncate(doc: PdfDoc, text: string, width: number, bold = false, size = 7): string {
  setFont(doc, bold, size);
  if (doc.widthOfString(text) <= width) return text;
  let value = text;
  while (value.length > 1 && doc.widthOfString(`${value}…`) > width) value = value.slice(0, -1);
  return `${value}…`;
}

/** Chiều cao cần giữ chỗ cho biểu đồ: biểu đồ vừa một trang thì giữ nguyên cả khối (không cắt đôi giữa hai trang). */
function chartNeeds(block: Extract<ReportBlock, { type: 'chart' }>, pageSpace: number): number {
  if (block.kind === 'pie') return Math.max(140, block.labels.length * 16 + 12);
  if (block.kind === 'hbar') {
    const full = block.labels.length * (block.series.length > 1 ? 11 * block.series.length + 6 : 17) + 22;
    return full <= pageSpace - 60 ? full : Math.min(200, full);
  }
  return 150 + 40;
}

function drawChart(layout: Layout, block: Extract<ReportBlock, { type: 'chart' }>): void {
  const { doc } = layout;
  // Tiêu đề và biểu đồ luôn đi cùng nhau: không để tiêu đề một mình cuối trang.
  heading(layout, block.title, chartNeeds(block, doc.page.height - PAGE_TOP - PAGE_BOTTOM) + 34);
  if (block.labels.length === 0 || block.series.length === 0) {
    ensure(layout, 30);
    drawText(doc, 'Không có dữ liệu.', layout.left, layout.y, layout.width, { size: 8.5, color: BRAND.muted });
    layout.y += 24;
    return;
  }
  const legendItems = block.series.map((series, index) => ({ name: series.name, color: toneOrPalette(series.tone, index) }));

  if (block.kind === 'pie') {
    const values = block.series[0]?.values ?? [];
    const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
    const radius = 62;
    const rowH = 16;
    const height = Math.max(radius * 2 + 16, block.labels.length * rowH + 12);
    ensure(layout, height);
    const cx = layout.left + radius + 14;
    const cy = layout.y + radius + 6;
    if (total <= 0) {
      drawText(doc, 'Không có dữ liệu.', layout.left, layout.y, layout.width, { size: 8.5, color: BRAND.muted });
      layout.y += 24;
      return;
    }
    let angle = -Math.PI / 2;
    values.forEach((value, index) => {
      const sweep = (Math.max(0, value) / total) * Math.PI * 2;
      if (sweep <= 0) return;
      const color = rgb(pointColor(block.series[0] ?? { name: '' }, index, index));
      if (sweep >= Math.PI * 2 - 1e-6) {
        doc.circle(cx, cy, radius).fill(color);
      } else {
        const x1 = cx + radius * Math.cos(angle);
        const y1 = cy + radius * Math.sin(angle);
        const x2 = cx + radius * Math.cos(angle + sweep);
        const y2 = cy + radius * Math.sin(angle + sweep);
        const large = sweep > Math.PI ? 1 : 0;
        doc.path(`M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${large} 1 ${x2} ${y2} Z`).fill(color);
      }
      angle += sweep;
    });
    doc.circle(cx, cy, radius * 0.5).fill(rgb(BRAND.white));
    drawText(doc, formatValue(total, block.format ?? 'number'), cx - 30, cy - 8, 60, { size: 9, bold: true, color: BRAND.primary, align: 'center' });
    drawText(doc, 'Tổng', cx - 30, cy + 4, 60, { size: 6.5, color: BRAND.muted, align: 'center' });
    let y = layout.y + 4;
    const legendX = cx + radius + 34;
    block.labels.forEach((label, index) => {
      const value = values[index] ?? 0;
      doc.rect(legendX, y + 2, 8, 8).fill(rgb(pointColor(block.series[0] ?? { name: '' }, index, index)));
      drawText(doc, truncate(doc, label, layout.left + layout.width - legendX - 130, false, 8), legendX + 13, y + 1, layout.left + layout.width - legendX - 130, { size: 8 });
      drawText(doc, `${formatValue(value, block.format ?? 'number')}  (${formatDecimal((value / total) * 100, 1)}%)`, layout.left + layout.width - 118, y + 1, 118, { size: 8, align: 'right', color: BRAND.muted });
      y += rowH;
    });
    layout.y += height + 4;
    return;
  }

  if (block.kind === 'hbar') {
    const rowH = block.series.length > 1 ? 11 * block.series.length + 6 : 17;
    ensure(layout, chartNeeds(block, doc.page.height - PAGE_TOP - PAGE_BOTTOM));
    let y = layout.y;
    if (block.series.length > 1) y = drawLegend(layout, legendItems, y);
    const labelW = Math.min(150, layout.width * 0.3);
    const valueW = 62;
    const barArea = layout.width - labelW - valueW - 8;
    const max = niceScale(Math.max(...block.series.flatMap((series) => series.values), 0)).max;
    block.labels.forEach((label, rowIndex) => {
      if (y + rowH > pageBottom(doc)) {
        newPage(layout);
        y = layout.y;
      }
      drawText(doc, truncate(doc, label, labelW - 6, false, 7.5), layout.left, y + 2, labelW - 4, { size: 7.5, align: 'right' });
      block.series.forEach((series, seriesIndex) => {
        const value = series.values[rowIndex] ?? 0;
        const barY = y + 1 + seriesIndex * 11;
        doc.rect(layout.left + labelW, barY, barArea, 8).fill(rgb('EEF2F7'));
        const w = Math.max(0, Math.min(1, value / max)) * barArea;
        if (w > 0.4) doc.rect(layout.left + labelW, barY, w, 8).fill(rgb(pointColor(series, rowIndex, seriesIndex)));
        drawText(doc, formatValue(value, block.format ?? 'number'), layout.left + labelW + barArea + 4, barY - 0.5, valueW, { size: 7.5, color: BRAND.text });
      });
      y += rowH;
    });
    layout.y = y + 6;
    return;
  }

  // Cột đứng / cột chồng / đường.
  const chartH = 150;
  ensure(layout, chartH + 40);
  let top = layout.y;
  if (block.series.length > 1) top = drawLegend(layout, legendItems, top);
  const axisW = 40;
  const plotX = layout.left + axisW;
  const plotW = layout.width - axisW - 6;
  const plotY = top + 6;
  const plotH = chartH - 34;
  const stacked = block.kind === 'stacked';
  const totalsMax = stacked
    ? Math.max(...block.labels.map((_, index) => block.series.reduce((sum, series) => sum + (series.values[index] ?? 0), 0)), 0)
    : Math.max(...block.series.flatMap((series) => series.values), 0);
  const scale = niceScale(totalsMax);
  for (let tick = 0; tick <= scale.max + scale.step / 2; tick += scale.step) {
    const ty = plotY + plotH - (tick / scale.max) * plotH;
    doc.moveTo(plotX, ty).lineTo(plotX + plotW, ty).lineWidth(0.4).strokeColor(rgb(tick === 0 ? BRAND.borderStrong : 'E2E8F0')).stroke();
    drawText(doc, axisLabel(tick, block.format), layout.left, ty - 4, axisW - 5, { size: 7, color: BRAND.muted, align: 'right' });
  }
  const groupW = plotW / block.labels.length;
  const barGroupW = Math.min(groupW * 0.72, 60 * Math.max(1, stacked ? 1 : block.series.length));
  const barW = stacked ? barGroupW : barGroupW / block.series.length;
  block.labels.forEach((label, index) => {
    const gx = plotX + index * groupW + (groupW - barGroupW) / 2;
    if (block.kind === 'line') {
      // vẽ sau
    } else if (stacked) {
      let acc = 0;
      block.series.forEach((series, seriesIndex) => {
        const value = series.values[index] ?? 0;
        const h = (value / scale.max) * plotH;
        if (h > 0) doc.rect(gx, plotY + plotH - ((acc + value) / scale.max) * plotH, barW, h).fill(rgb(toneOrPalette(series.tone, seriesIndex)));
        acc += value;
      });
    } else {
      block.series.forEach((series, seriesIndex) => {
        const value = series.values[index] ?? 0;
        const h = (value / scale.max) * plotH;
        const x = gx + seriesIndex * barW;
        if (h > 0) doc.rect(x + 0.5, plotY + plotH - h, Math.max(1, barW - 1), h).fill(rgb(pointColor(series, index, seriesIndex)));
        const valueText = axisLabel(value, block.format);
        setFont(doc, false, 6.5);
        // Chỉ ghi số trên đầu cột khi chữ vừa bề ngang cột (nhiều chuỗi sát nhau thì thôi, đã có trục).
        if (value > 0 && doc.widthOfString(valueText) <= barW + 4) drawText(doc, valueText, x - 4, plotY + plotH - h - 9, barW + 8, { size: 6.5, color: BRAND.muted, align: 'center' });
      });
    }
    drawText(doc, truncate(doc, label, groupW - 2, false, 7), plotX + index * groupW, plotY + plotH + 5, groupW, { size: 7, color: BRAND.text, align: 'center' });
  });
  if (block.kind === 'line') {
    block.series.forEach((series, seriesIndex) => {
      const color = rgb(toneOrPalette(series.tone, seriesIndex));
      const points = block.labels.map((_, index) => ({
        x: plotX + index * groupW + groupW / 2,
        y: plotY + plotH - ((series.values[index] ?? 0) / scale.max) * plotH,
      }));
      points.forEach((point, index) => (index === 0 ? doc.moveTo(point.x, point.y) : doc.lineTo(point.x, point.y)));
      doc.lineWidth(1.6).lineJoin('round').strokeColor(color).stroke();
      points.forEach((point) => doc.circle(point.x, point.y, 2.4).fill(color));
    });
  }
  layout.y = plotY + plotH + 24;
}

/* ------------------------------------------------------------------ Gantt */

function monthTicks(start: number, end: number): { at: number; label: string }[] {
  const ticks: { at: number; label: string }[] = [];
  const first = new Date(start);
  let year = first.getUTCFullYear();
  let month = first.getUTCMonth();
  const spanMonths = (end - start) / (30 * 86_400_000);
  const stepMonths = spanMonths > 30 ? 3 : 1;
  for (let guard = 0; guard < 400; guard++) {
    const at = Date.UTC(year, month, 1);
    if (at > end) break;
    if (at >= start - 86_400_000 * 3 || ticks.length === 0) ticks.push({ at, label: `${String(month + 1).padStart(2, '0')}/${String(year).slice(2)}` });
    month += stepMonths;
    if (month > 11) {
      year += Math.floor(month / 12);
      month %= 12;
    }
  }
  return ticks;
}

function drawGantt(layout: Layout, block: Extract<ReportBlock, { type: 'gantt' }>): void {
  const { doc } = layout;
  heading(layout, block.title);
  if (block.rows.length === 0) {
    drawText(doc, 'Chưa có công việc nào có ngày kế hoạch để vẽ sơ đồ.', layout.left, layout.y, layout.width, { size: 8.5, color: BRAND.muted });
    layout.y += 22;
    return;
  }
  const labelW = Math.min(210, layout.width * 0.36);
  const timeX = layout.left + labelW;
  const timeW = layout.width - labelW;
  const start = Date.parse(block.start);
  const end = Math.max(Date.parse(block.end), start + 86_400_000);
  const toX = (ms: number) => timeX + ((Math.min(Math.max(ms, start), end) - start) / (end - start)) * timeW;
  const rowH = 15;
  const ticks = monthTicks(start, end);

  const drawHead = () => {
    doc.rect(layout.left, layout.y, layout.width, 16).fill(rgb(BRAND.primary));
    drawText(doc, 'Hạng mục', layout.left + 5, layout.y + 4, labelW - 8, { size: 7.5, bold: true, color: BRAND.white });
    ticks.forEach((tick, index) => {
      const x = toX(tick.at);
      const next = ticks[index + 1] ? toX(ticks[index + 1]?.at ?? end) : timeX + timeW;
      if (next - x >= 18) drawText(doc, tick.label, x, layout.y + 4, next - x, { size: 6.5, bold: true, color: BRAND.white, align: 'center' });
    });
    layout.y += 16;
  };

  ensure(layout, 16 + rowH * 3);
  drawHead();
  let segmentTop = layout.y;
  const closeSegment = () => {
    // Đường lưới dọc theo tháng + vạch "hôm nay" cho đoạn vừa vẽ.
    const bottom = layout.y;
    doc.lineWidth(0.3).strokeColor(rgb('E2E8F0'));
    for (const tick of ticks) doc.moveTo(toX(tick.at), segmentTop).lineTo(toX(tick.at), bottom).stroke();
    const today = Date.parse(block.today);
    if (today >= start && today <= end) {
      const tx = toX(today);
      doc.lineWidth(1).dash(2, { space: 2 }).strokeColor(rgb(TONES.bad.solid)).moveTo(tx, segmentTop).lineTo(tx, bottom).stroke().undash();
    }
  };

  block.rows.forEach((row: ReportGanttRow, index) => {
    if (layout.y + rowH > pageBottom(doc)) {
      closeSegment();
      newPage(layout);
      drawHead();
      segmentTop = layout.y;
    }
    if (index % 2 === 1) doc.rect(layout.left, layout.y, layout.width, rowH).fill(rgb(BRAND.zebra));
    const indent = row.kind === 'phase' ? 0 : 8;
    drawText(doc, truncate(doc, row.label, labelW - 12 - indent, row.kind === 'phase', 7.5), layout.left + 5 + indent, layout.y + 3.5, labelW - 8 - indent, { size: 7.5, bold: row.kind === 'phase' });
    const x1 = toX(Date.parse(row.start));
    const x2 = Math.max(toX(Date.parse(row.end) + 86_400_000), x1 + 2);
    const midY = layout.y + rowH / 2;
    const color = rgb(TONES[row.tone].solid);
    if (row.kind === 'milestone') {
      const half = 4.5;
      doc.polygon([x1, midY - half], [x1 + half, midY], [x1, midY + half], [x1 - half, midY]).fill(color);
    } else if (row.kind === 'phase') {
      doc.rect(x1, midY - 3.5, x2 - x1, 7).fill(rgb(BRAND.primary));
      doc.polygon([x1, midY + 3.5], [x1 + 3.5, midY + 3.5], [x1, midY + 7]).fill(rgb(BRAND.primary));
      doc.polygon([x2, midY + 3.5], [x2 - 3.5, midY + 3.5], [x2, midY + 7]).fill(rgb(BRAND.primary));
      const doneW = ((x2 - x1) * Math.max(0, Math.min(100, row.percent))) / 100;
      if (doneW > 0.5) doc.rect(x1, midY - 1, doneW, 2).fill(rgb('93C5FD'));
    } else {
      doc.roundedRect(x1, midY - 3.5, x2 - x1, 7, 2).fill(rgb(TONES[row.tone].bg));
      doc.roundedRect(x1, midY - 3.5, x2 - x1, 7, 2).lineWidth(0.5).stroke(color);
      const doneW = ((x2 - x1) * Math.max(0, Math.min(100, row.percent))) / 100;
      if (doneW > 0.5) doc.roundedRect(x1, midY - 3.5, doneW, 7, 2).fill(color);
    }
    layout.y += rowH;
  });
  closeSegment();
  doc.lineWidth(0.5).strokeColor(rgb(BRAND.border)).rect(layout.left, segmentTop - 16, layout.width, layout.y - segmentTop + 16).stroke();
  // Chú giải.
  layout.y += 4;
  const legend = [
    { name: 'Giai đoạn', color: BRAND.primary },
    { name: 'Đang thực hiện', color: TONES.info.solid },
    { name: 'Đúng tiến độ / xong', color: TONES.good.solid },
    { name: 'Cần chú ý', color: TONES.warn.solid },
    { name: 'Quá hạn', color: TONES.bad.solid },
  ];
  ensure(layout, 16);
  layout.y = drawLegend(layout, legend, layout.y) + 6;
}

/* ------------------------------------------------------------------ văn bản */

function drawText_(layout: Layout, block: Extract<ReportBlock, { type: 'text' }>): void {
  const { doc } = layout;
  heading(layout, block.title);
  const h = textHeight(doc, block.text, layout.width, false, 9);
  ensure(layout, Math.min(h + 6, 80));
  drawText(doc, block.text, layout.left, layout.y, layout.width, { size: 9 });
  layout.y += h + 10;
}

export async function renderReportPdf(report: ReportDocument): Promise<Buffer> {
  const landscape = report.orientation === 'landscape';
  const doc = new PDFDocument({
    size: 'A4',
    layout: landscape ? 'landscape' : 'portrait',
    margins: { top: PAGE_TOP, bottom: PAGE_BOTTOM, left: PAGE_SIDE, right: PAGE_SIDE },
    bufferPages: true,
    font: Buffer.from(NOTO_SANS_REGULAR_BASE64, 'base64') as unknown as string,
    info: {
      Title: report.title,
      Author: report.header.generatedBy,
      Subject: report.subtitle ?? report.title,
      Creator: report.header.company ?? 'Báo cáo dự án',
      Producer: 'Enterprise Platform',
      CreationDate: new Date(report.generatedAt),
    },
  });
  doc.registerFont(REGULAR, Buffer.from(NOTO_SANS_REGULAR_BASE64, 'base64'));
  doc.registerFont(BOLD, Buffer.from(NOTO_SANS_BOLD_BASE64, 'base64'));

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const layout: Layout = { doc, report, left: PAGE_SIDE, width: doc.page.width - 2 * PAGE_SIDE, y: PAGE_TOP };
  drawTitleBand(layout);
  drawMeta(layout);
  drawNotices(layout);

  for (const block of report.blocks) {
    switch (block.type) {
      case 'kpis':
        drawKpis(layout, block);
        break;
      case 'facts':
        drawFacts(layout, block);
        break;
      case 'table':
        drawTable(layout, block);
        break;
      case 'chart':
        drawChart(layout, block);
        break;
      case 'gantt':
        drawGantt(layout, block);
        break;
      case 'text':
        drawText_(layout, block);
        break;
    }
  }

  drawHeaderAndFooters(doc, report);
  doc.end();
  return finished;
}

/** Chữ ngày dùng ở nơi khác cần cùng khuôn (xuất để kiểm thử). */
export const pdfDayText = formatDay;
