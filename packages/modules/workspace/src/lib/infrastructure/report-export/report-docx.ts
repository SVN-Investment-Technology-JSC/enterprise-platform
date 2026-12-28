import type { ReportBlock, ReportDocument } from '@enterprise-platform/contracts-workspace';
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  Packer,
  PageNumber,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TabStopType,
  TextRun,
  VerticalAlignTable,
  WidthType,
} from 'docx';
import {
  BRAND,
  TONES,
  alignOf,
  cellTone,
  chartAsTable,
  columnWidths,
  fitPaperTable,
  formatCell,
  formatDateTime,
  ganttAsTable,
  kpiValueText,
  kpisPerRow,
  paperFontSize,
  rawCell,
  type TableBlock,
} from './report-format.js';

/**
 * Bản Word (.docx) của báo cáo: khổ A4, cùng lề, cỡ chữ và cách lược cột với bản PDF để sửa tiếp được. Biểu đồ và Gantt in
 * dạng bảng số liệu như bản Excel.
 */

const FONT = 'Arial';
const A4 = { width: 595.28, height: 841.89 };
const PAGE_SIDE = 34;
/** 1 pt = 20 twip. */
const twip = (pt: number) => Math.round(pt * 20);

const ALIGN = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT } as const;
type Align = keyof typeof ALIGN;

interface TextStyle {
  readonly size?: number;
  readonly bold?: boolean;
  readonly color?: string;
}

/** Bỏ ký tự điều khiển không hợp lệ trong XML (trừ tab, xuống dòng): để lọt vào thì Word báo tệp hỏng. */
const xmlSafe = (text: string) =>
  [...text].filter((char) => char >= ' ' ? char !== '\uFFFE' && char !== '\uFFFF' : char === '\t' || char === '\n' || char === '\r').join('').normalize('NFC');

/** Chữ thuần thành các đoạn chạy; xuống dòng thành ngắt dòng của Word. */
function runs(text: string, style: TextStyle = {}): TextRun[] {
  return xmlSafe(text)
    .split(/\r?\n/)
    .map((line, index) => new TextRun({ text: line, break: index > 0 ? 1 : undefined, size: Math.round((style.size ?? 9) * 2), bold: style.bold, color: style.color ?? BRAND.text }));
}

const paragraph = (text: string, style: TextStyle & { readonly align?: Align; readonly after?: number } = {}) =>
  new Paragraph({ alignment: ALIGN[style.align ?? 'left'], spacing: { after: twip(style.after ?? 0) }, children: runs(text, style) });

interface CellOptions {
  /** Bề ngang ô (pt). */
  readonly width: number;
  readonly fill?: string;
  readonly span?: number;
}

const cell = (children: Paragraph[], { width, fill, span }: CellOptions) =>
  new TableCell({
    width: { size: twip(width), type: WidthType.DXA },
    columnSpan: span,
    verticalAlign: VerticalAlignTable.CENTER,
    margins: { top: twip(3), bottom: twip(3), left: twip(4), right: twip(4) },
    shading: fill ? { type: ShadingType.CLEAR, color: 'auto', fill } : undefined,
    children,
  });

const line = { style: BorderStyle.SINGLE, size: 4, color: BRAND.border };
const GRID = { top: line, bottom: line, left: line, right: line, insideHorizontal: line, insideVertical: line };

const grid = (widths: readonly number[], rows: TableRow[]) =>
  new Table({
    width: { size: widths.reduce((sum, width) => sum + twip(width), 0), type: WidthType.DXA },
    columnWidths: widths.map(twip),
    layout: TableLayoutType.FIXED,
    borders: GRID,
    rows,
  });

/** Khoảng cách sau bảng; cũng giữ cho hai bảng liền nhau không dính thành một trong Word. */
const gap = () => new Paragraph({ spacing: { after: 0, line: twip(8), lineRule: 'exact' }, children: [] });

const heading = (title: string | undefined) =>
  title
    ? [
        new Paragraph({
          heading: HeadingLevel.HEADING_2,
          keepNext: true,
          spacing: { before: twip(8), after: twip(5) },
          border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: BRAND.accent, space: 2 } },
          children: runs(title, { size: 11.5, bold: true, color: BRAND.primary }),
        }),
      ]
    : [];

/** Bảng "nhãn, giá trị" hai cặp mỗi hàng (điều kiện báo cáo, thông tin chung). */
function pairs(items: readonly { readonly label: string; readonly value: string }[], width: number): Table {
  const labelWidth = 92;
  const valueWidth = width / 2 - labelWidth;
  const rows: TableRow[] = [];
  for (let start = 0; start < items.length; start += 2) {
    const cells = [items[start], items[start + 1]].flatMap((item) => [
      cell([paragraph(item?.label ?? '', { size: 8, bold: true, color: BRAND.primary })], { width: labelWidth, fill: item ? BRAND.tint : undefined }),
      cell([paragraph(item?.value ?? '', { size: 8.5 })], { width: valueWidth }),
    ]);
    rows.push(new TableRow({ cantSplit: true, children: cells }));
  }
  return grid([labelWidth, valueWidth, labelWidth, valueWidth], rows);
}

function kpis(block: Extract<ReportBlock, { type: 'kpis' }>, width: number, landscape: boolean): Table {
  const perRow = kpisPerRow(block.items.length, landscape ? 6 : 4);
  const each = width / perRow;
  const rows: TableRow[] = [];
  for (let start = 0; start < block.items.length; start += perRow) {
    const cells = Array.from({ length: perRow }, (_, offset) => {
      const item = block.items[start + offset];
      if (!item) return cell([paragraph('')], { width: each });
      const tone = TONES[item.tone ?? 'default'];
      return cell(
        [
          paragraph(item.label, { size: 8, color: BRAND.muted }),
          paragraph(kpiValueText(item), { size: 14, bold: true, color: tone.fg }),
          ...(item.hint ? [paragraph(item.hint, { size: 7.5, color: BRAND.muted })] : []),
        ],
        { width: each, fill: tone.bg },
      );
    });
    rows.push(new TableRow({ cantSplit: true, children: cells }));
  }
  return grid(Array.from({ length: perRow }, () => each), rows);
}

function table(source: TableBlock, width: number): (Paragraph | Table)[] {
  const block = fitPaperTable(source, width);
  const { columns } = block;
  const size = paperFontSize(columns.length);
  const widths = columnWidths(columns, width, size);
  const header = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: columns.map((column, index) =>
      cell([paragraph(column.label, { size, bold: true, color: BRAND.white, align: alignOf(column) === 'left' ? 'left' : 'center' })], {
        width: widths[index] ?? 0,
        fill: BRAND.primary,
      }),
    ),
  });
  const rowOf = (row: TableBlock['rows'][number], fill: string | undefined, bold = false) =>
    new TableRow({
      cantSplit: true,
      children: columns.map((column, index) => {
        const value = row[column.key];
        const tone = cellTone(value);
        const toned = tone !== undefined && tone !== 'default';
        const align = toned && typeof rawCell(value) === 'string' ? 'center' : alignOf(column);
        return cell([paragraph(formatCell(value, column), { size, bold, align, color: tone ? TONES[tone].fg : undefined })], {
          width: widths[index] ?? 0,
          fill: toned ? TONES[tone].bg : fill,
        });
      }),
    });
  const empty = () =>
    new TableRow({
      children: [
        cell([paragraph(block.emptyText ?? 'Không có dữ liệu trong phạm vi và kỳ đã chọn.', { size: 8.5, color: BRAND.muted, align: 'center' })], {
          width,
          span: columns.length,
        }),
      ],
    });
  const rows = block.rows.length > 0 ? block.rows.map((row, index) => rowOf(row, index % 2 === 1 ? BRAND.zebra : undefined)) : [empty()];
  if (block.totals && block.rows.length > 0) rows.push(rowOf(block.totals, BRAND.tint, true));
  return [
    ...heading(block.title),
    grid(widths, [header, ...rows]),
    ...(block.note ? [paragraph(block.note, { size: 7.5, color: BRAND.muted })] : []),
    gap(),
  ];
}

function blockContent(block: ReportBlock, width: number, landscape: boolean): (Paragraph | Table)[] {
  switch (block.type) {
    case 'kpis':
      return block.items.length > 0 ? [...heading(block.title), kpis(block, width, landscape), gap()] : [];
    case 'facts':
      return block.items.length > 0 ? [...heading(block.title), pairs(block.items, width), gap()] : [];
    case 'table':
      return table(block, width);
    case 'chart':
      return table(chartAsTable(block), width);
    case 'gantt':
      return table(ganttAsTable(block), width);
    case 'text':
      return [...heading(block.title), paragraph(block.text, { after: 8 })];
  }
}

export async function renderReportDocx(report: ReportDocument): Promise<Buffer> {
  const landscape = report.orientation === 'landscape';
  const width = (landscape ? A4.height : A4.width) - 2 * PAGE_SIDE;
  const generated = formatDateTime(report.header.generatedAt, 'Asia/Ho_Chi_Minh');
  const { company } = report.header;
  const right = [{ type: TabStopType.RIGHT, position: twip(width) }];
  const small = { size: 7.5, color: BRAND.muted };
  const pageNumber = { size: 15, color: BRAND.muted };

  const document = new Document({
    title: xmlSafe(report.title),
    creator: xmlSafe(report.header.generatedBy),
    description: xmlSafe(report.subtitle ?? report.title),
    styles: { default: { document: { run: { font: FONT, size: 18 } } } },
    sections: [
      {
        properties: {
          page: {
            // Thư viện tự đổi chiều rộng, cao khi khổ ngang.
            size: { width: twip(A4.width), height: twip(A4.height), orientation: landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT },
            margin: { top: twip(56), bottom: twip(48), left: twip(PAGE_SIDE), right: twip(PAGE_SIDE), header: twip(24), footer: twip(22) },
          },
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({ tabStops: right, children: [...runs(company ?? '', { size: 8.5, bold: true, color: BRAND.primary }), new TextRun('\t'), ...runs(report.title, small)] }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                tabStops: right,
                children: [
                  ...runs(`Xuất bởi ${report.header.generatedBy}  ·  ${generated}`, small),
                  new TextRun({ ...pageNumber, children: ['\tTrang ', PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES] }),
                ],
              }),
            ],
          }),
        },
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, spacing: { after: twip(3) }, children: runs(report.title, { size: 18, bold: true, color: BRAND.primary }) }),
          ...(report.subtitle ? [paragraph(report.subtitle, { color: BRAND.muted, after: 6 })] : []),
          pairs(
            [
              ...(report.header.periodText ? [{ label: 'Kỳ báo cáo', value: report.header.periodText }] : []),
              { label: 'Phạm vi dữ liệu', value: report.header.scopeText },
              ...report.header.filters,
              { label: 'Người xuất', value: report.header.generatedBy },
              { label: 'Ngày giờ xuất', value: generated },
            ],
            width,
          ),
          gap(),
          ...report.notices.map((notice) => paragraph(notice, { size: 8.5, color: TONES.warn.fg, after: 4 })),
          ...report.blocks.flatMap((block) => blockContent(block, width, landscape)),
        ],
      },
    ],
  });
  return Packer.toBuffer(document);
}
