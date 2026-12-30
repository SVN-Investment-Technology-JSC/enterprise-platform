import {
  QUOTE_EXCEL_MAX_COLUMNS, QUOTE_EXCEL_MAX_HEADER, QUOTE_LINES_MAX, excelFieldKeys,
  quoteExcelLabel, type QuoteExcelField, type QuoteExcelTemplate,
} from '@enterprise-platform/contracts-crm';

export interface SheetGrid {
  name: string;
  cells: unknown[][];
  widths: number[];
  merges: number[][];
  error?: string;
}
const folded = (v: unknown) => String(v ?? '').trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/đ/g, 'd').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function columnName(index: number): string {
  return (index >= 26 ? columnName(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26);
}

export async function readSheetGrids(file: File): Promise<SheetGrid[]> {
  if (!/\.xlsx$/i.test(file.name) || file.size > 5 * 1024 * 1024) throw new Error('Chọn tệp .xlsx tối đa 5 MB.');
  const data = new Uint8Array(await file.arrayBuffer());
  if (data[0] !== 80 || data[1] !== 75) throw new Error('Tệp không đúng định dạng Excel.');
  const x = await import('xlsx');
  // Dành chỗ cho tiêu đề nhóm và dòng cộng. parseSheet đếm riêng số hạng mục thực tế.
  const max = 3 * QUOTE_LINES_MAX + QUOTE_EXCEL_MAX_HEADER + 120;
  const book = x.read(data, { type: 'array', cellHTML: false, cellFormula: false, cellStyles: true, bookVBA: false, sheetRows: max });
  const grids: SheetGrid[] = [];
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    if (!sheet?.['!ref']) continue;
    const range = x.utils.decode_range(String(sheet['!fullref'] ?? sheet['!ref']));
    if (range.e.r >= max) {
      grids.push({ name, cells: [], widths: [], merges: [], error: 'Trang tính quá dài. Tối đa ' + max + ' dòng kể cả tiêu đề và dòng tổng.' });
      continue;
    }
    const last = Math.min(QUOTE_EXCEL_MAX_COLUMNS, range.e.c);
    const cells = x.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1, blankrows: true, raw: true, range: { s: { r: 0, c: 0 }, e: { r: range.e.r, c: last } },
    });
    // Mã dạng số có định dạng 0000 cần giữ số 0 ở đầu. Không dùng chữ đã làm tròn cho cột giá.
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith('!') || cell?.t !== 'n' || !/^0{2,}$/.test(cell.z ?? '')) continue;
      const { r, c } = x.utils.decode_cell(address);
      if (cells[r] && c <= last) cells[r][c] = x.utils.format_cell(cell);
    }
    grids.push({
      name, cells,
      widths: Array.from({ length: Math.min(last + 1, QUOTE_EXCEL_MAX_COLUMNS) }, (_, i) =>
        Math.max(6, Math.min(90, Math.round(sheet['!cols']?.[i]?.wch ?? 17)))),
      merges: (sheet['!merges'] ?? []).map(({ s, e }) => [s.r, s.c, e.r, e.c]),
    });
  }
  if (!grids.length) throw new Error('Không tìm thấy trang tính có dữ liệu.');
  return grids;
}

function guess(label: string): QuoteExcelField | undefined {
  const key = folded(label);
  if (/^(stt|tt|no|so tt)$/.test(key)) return 'position';
  if (/^(ma|ma vt|ma hang|ma vat tu|ma thiet bi|sku|item code|code)\b/.test(key)) return 'code';
  if (/^(ten|dien giai|mo ta|noi dung|hang muc|description|item|san pham)/.test(key)) return 'name';
  if (/xuat xu|nhan hieu|thuong hieu|origin/.test(key)) return 'origin';
  if (/^(dvt|don vi|unit$)/.test(key)) return 'unit';
  if (/^(sl|so luong|khoi luong|kl|qty|quantity)\b/.test(key)) return 'quantity';
  if (/thanh tien|amount|total/.test(key)) return 'amount';
  if (/nhan cong|labor|labour/.test(key)) return 'labor';
  if (/don gia|gia ban|vat tu|unit price|price/.test(key)) return 'material';
  return undefined;
}

export function detectHeader(grid: SheetGrid): number {
  const i = grid.cells.slice(0, QUOTE_EXCEL_MAX_HEADER).findIndex((row) => {
    const fields = row.map((v) => guess(String(v ?? '')));
    return fields.includes('name') && fields.includes('quantity') && fields.includes('unit');
  });
  return i < 0 ? 1 : i + 1;
}

export function layoutFromGrid(grid: SheetGrid, headerRow = detectHeader(grid), firstRow?: number): QuoteExcelTemplate {
  const next = grid.cells[headerRow] ?? [];
  const start = firstRow ?? headerRow + (next.some((v) => guess(String(v)) === 'labor') ? 2 : 1);
  const hidden = grid.cells[headerRow - 1]?.indexOf('CRM-LINE-ID') ?? -1;
  // Không đưa các cột trống chỉ có định dạng in (chẳng hạn J:P của POSO) vào bản xuất.
  const region = start > headerRow && headerRow > 0 && start <= QUOTE_EXCEL_MAX_HEADER + 1
    ? grid.cells.slice(headerRow - 1, start - 1) : [];
  const end = hidden < 0 ? grid.widths.length : hidden;
  let count = 0;
  for (const row of region) row.forEach((value, i) => {
    if (i < end && String(value ?? '').trim()) count = Math.max(count, i + 1);
  });
  for (const [a, , c, d] of grid.merges) {
    if (a >= headerRow - 1 && c < start - 1 && d < end) count = Math.max(count, d + 1);
  }
  const widths = grid.widths.slice(0, count || end);
  const headers = region.map((row) => widths.map((_, j) => String(row[j] ?? '').trim()));
  const merges = grid.merges.filter(([a, , c, d]) => a >= headerRow - 1 && c < start - 1 && d < widths.length)
    .map(([a, b, c, d]) => [a - headerRow + 1, b, c - headerRow + 1, d]);
  const layout: QuoteExcelTemplate = {
    id: 'preview', name: grid.name, headerRow, firstRow: start, widths, headers, merges, active: true,
    isDefault: false, columns: {}, heading: '', footer: '',
  };
  for (let i = 0; i < widths.length; i++) {
    const field = guess(quoteExcelLabel(layout, i));
    if (field && layout.columns[field] === undefined) layout.columns[field] = i;
  }
  return layout;
}

export function layoutMatches(grid: SheetGrid, profile: QuoteExcelTemplate): boolean {
  return excelFieldKeys.every((key) => {
    const col = profile.columns[key];
    if (col === undefined) return true;
    return profile.headers.every((row, i) =>
      folded(row[col]) === folded(grid.cells[profile.headerRow - 1 + i]?.[col]));
  });
}

export function matchingLayouts(grid: SheetGrid, templates: QuoteExcelTemplate[]) {
  const marker = grid.cells.find((r) => r[0] === 'CRM-QUOTE');
  const matches = templates.filter((item) => item.active && layoutMatches(grid, item));
  const exact = matches.find((item) => item.id === marker?.[3]);
  return exact ? [exact] : matches;
}
