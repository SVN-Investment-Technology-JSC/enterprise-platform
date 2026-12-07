import type { ReportCell, ReportColumn, ReportDocument } from '@enterprise-platform/contracts-workspace';
import { formatDay, rawCell } from './report-format.js';

/**
 * CSV cho bảng dữ liệu thô: UTF-8 có BOM (Excel đọc đúng tiếng Việt), ngăn cách bằng dấu chấm phẩy (Excel tiếng Việt dùng `;`).
 * Số giữ nguyên số (tiền: đồng, phần trăm: 0–100), ngày `dd/MM/yyyy`. Mỗi bảng của báo cáo là một đoạn, cách nhau dòng trống.
 */
const SEPARATOR = ';';
/** Dấu BOM UTF-8: Excel nhờ nó mà đọc đúng tiếng Việt. */
const BOM = String.fromCharCode(0xfeff);

function escapeCsv(value: string): string {
  // Chặn "công thức" khi mở bằng Excel: ô chữ bắt đầu bằng = + - @ bị Excel hiểu là công thức.
  const safe = /^[=+@]/.test(value) || /^-(?!\d)/.test(value) ? `'${value}` : value;
  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function csvValue(cell: ReportCell | undefined, column: ReportColumn): string {
  const value = rawCell(cell);
  if (value === null || value === '') return '';
  if (typeof value === 'number') return String(value);
  if (column.format === 'date') return formatDay(value);
  return value;
}

export function renderReportCsv(doc: ReportDocument): Buffer {
  const lines: string[] = [];
  for (const block of doc.blocks) {
    if (block.type !== 'table' || block.rows.length === 0) continue;
    if (lines.length > 0) lines.push('');
    if (block.title) lines.push(escapeCsv(block.title));
    lines.push(block.columns.map((column) => escapeCsv(column.label)).join(SEPARATOR));
    for (const row of block.rows) lines.push(block.columns.map((column) => escapeCsv(csvValue(row[column.key], column))).join(SEPARATOR));
    if (block.totals) lines.push(block.columns.map((column) => escapeCsv(csvValue(block.totals?.[column.key], column))).join(SEPARATOR));
  }
  if (lines.length === 0) lines.push(escapeCsv(doc.title), 'Không có dữ liệu.');
  return Buffer.from(`${BOM}${lines.join('\r\n')}\r\n`, 'utf8');
}
