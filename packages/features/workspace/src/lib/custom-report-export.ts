import type { CustomReportBlock, CustomReportCell, CustomReportColumn, CustomReportDocument } from '@enterprise-platform/contracts-workspace';
import type { ExportSheet, ExportTable } from './report-export';

/** Giá trị một ô như người đọc thấy; cùng cách với bảng trên màn hình, và là dạng ghi vào Excel. */
export function formatCustomCell(
  value: CustomReportCell,
  format: CustomReportColumn['format'] = 'text',
  target: 'screen' | 'excel' = 'screen',
): string | number {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number') {
    if (format === 'percent') return `${Math.round(value)}%`;
    // Excel: tiền là SỐ THẬT (cộng, lọc, sắp xếp được); định dạng ngàn do ô, không ghi thành chữ.
    if (format === 'money') return target === 'excel' ? Math.round(value) : new Intl.NumberFormat('vi-VN').format(Math.round(value));
    return format === 'number' ? new Intl.NumberFormat('vi-VN').format(value) : value;
  }
  if (format === 'date' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    const [y, m, d] = value.slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
  }
  return value;
}

/** Khối → các bảng của tệp Excel. Khối chữ không thành bảng (đi vào phần giới thiệu). */
function tablesOf(block: CustomReportBlock): ExportTable[] {
  switch (block.type) {
    case 'kpis':
      // Số liệu phụ chỉ để xem trên màn hình: Excel giữ đúng form (tiêu đề + bảng).
      if (block.screenOnly) return [];
      return [
        {
          title: block.title ?? 'Số liệu chính',
          headers: ['Chỉ số', 'Giá trị', 'Ghi chú'],
          rows: block.items.map((item) => [item.label, item.value, item.hint ?? '']),
        },
      ];
    case 'table':
      return [
        {
          title: block.title ?? 'Bảng',
          headers: block.columns.map((column) => column.label),
          rows: block.rows.map((row) => block.columns.map((column) => formatCustomCell(row[column.key] ?? null, column.format, 'excel'))),
          columnWidths: block.columns.map((column) => column.width),
          wrapColumns: block.columns.map((column) => column.wrap === true),
          numberFormats: block.columns.map((column) => (column.format === 'money' ? '#,##0' : undefined)),
        },
      ];
    case 'bars':
      return [
        {
          title: block.title ?? 'Biểu đồ',
          headers: ['', ...block.series.map((series) => series.name)],
          rows: block.labels.map((label, index) => [label, ...block.series.map((series) => series.values[index] ?? 0)]),
        },
      ];
    default:
      return [];
  }
}

/** Một trang tính cho cả tài liệu: tiêu đề + ghi chú ở đầu, rồi lần lượt các bảng theo thứ tự khối. */
export function customReportSheets(doc: CustomReportDocument): ExportSheet[] {
  const notes = doc.blocks.flatMap((block) => (block.type === 'text' ? [block.title ? `${block.title}: ${block.text}` : block.text] : []));
  return [
    {
      name: doc.title.slice(0, 31) || 'Báo cáo',
      intro: [doc.title, ...(doc.subtitle ? [doc.subtitle] : []), ...notes],
      tables: doc.blocks.flatMap(tablesOf),
    },
  ];
}

export function customReportFileName(doc: CustomReportDocument, now: Date = new Date()): string {
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const slug = doc.key.replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '') || 'bao-cao';
  return `bao-cao-${slug}-${stamp}.xlsx`;
}
