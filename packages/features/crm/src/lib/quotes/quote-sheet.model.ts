import {
  QUOTE_LINES_MAX, quoteSheetLine, quoteExcelProblem,
  type QuoteDetail, type QuoteSheetRow, type QuoteSheetDecision, type QuoteExcelTemplate, type QuoteExcelField,
} from '@enterprise-platform/contracts-crm';
import { layoutMatches, matchingLayouts, readSheetGrids, type SheetGrid } from './quote-excel-layout';
import { basicExcelTemplate, quoteExcelLibrary } from './quote-excel-library';

export type Incoming = QuoteSheetRow & { key?: string; singlePrice?: boolean; noOrigin?: boolean };
export type QuoteSheet = {
  name: string; rows: Incoming[]; code?: string; version?: number; error?: string; templateName?: string;
  candidates?: QuoteExcelTemplate[]; grid?: SheetGrid;
};
export type Difference = QuoteSheetDecision & { original: QuoteSheetRow | null; index: number };
const normalize = (v: unknown) => String(v ?? '').normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ');
const identity = (row: QuoteSheetRow) => normalize(row.name) + '|' + normalize(row.unit);
const byCode = (row: QuoteSheetRow) => row.code ? normalize(row.code) + '|' + normalize(row.unit) : '';
const empty = (value: unknown) => value == null || (typeof value === 'string' && !value.trim());
const totalLabel = /^(?:tổng cộng|tổng tiền|cộng tiền|cộng nhóm|tổng nhóm|tạm tính|thuế (?:vat|gtgt)|grand total|sub[ -]?total|total)(?=$|[\s:.(-])/;
const groupLabel = /^(?:nhóm|phần|hạng mục|group|section|[ivxlcdm]+|[a-z])(?=$|[\s:.)-])/;

export function parseSheet(name: string, cells: unknown[][], template?: QuoteExcelTemplate): QuoteSheet | null {
  const head = template ? template.headerRow - 1 : cells.findIndex(
    (r) => normalize(r[0]) === 'stt' && normalize(r[1]).includes('tên') &&
      ['đvt', 'đơn vị tính'].includes(normalize(r[3])) && ['sl', 'số lượng'].includes(normalize(r[4])),
  );
  if (head < 0 || (!template && (normalize(cells[head + 1]?.[5]) !== 'vật tư' ||
      normalize(cells[head + 1]?.[6]) !== 'nhân công'))) return null;
  const columns: QuoteExcelTemplate['columns'] = template?.columns ?? {
    name: 1, origin: 2, unit: 3, quantity: 4, material: 5, labor: 6, amount: 7,
    ...(normalize(cells[head][10]) === 'mã vật tư' ? { code: 10 } : {}),
  };
  const rows: Incoming[] = [];
  const marker = cells.find((r) => r[0] === 'CRM-QUOTE');
  const legacyKey = !marker?.[3] && normalize(cells[head]?.[9]) === 'mã dòng';
  const keyCol = legacyKey || !template ? 9 : cells[head]?.indexOf('CRM-LINE-ID');
  if (marker && (!marker[1] || !Number.isInteger(Number(marker[2])) || Number(marker[2]) < 1))
    throw new Error('Mã hoặc phiên bản báo giá trên tệp không hợp lệ.');
  const first = template ? template.firstRow - 1 : head + 2;
  const mapped = Object.values(columns);
  const headers = cells.slice(head, first);
  let section: 'items' | 'summary' | 'end' = 'items';
  for (let i = first; i < cells.length; i++) {
    const row = cells[i];
    const get = (key: QuoteExcelField) => columns[key] === undefined ? undefined : row[columns[key]];
    if (row[0] === 'CRM-QUOTE') {
      section = 'end';
      continue;
    }
    const endMarker = keyCol >= 0 && row[keyCol] === 'CRM-END';
    if (endMarker) section = 'end';
    const key = marker && keyCol >= 0 && !endMarker && row[keyCol] ? String(row[keyCol]) : undefined;
    if (mapped.every((index) => empty(row[index]))) continue;

    // Dòng cộng có thể nằm giữa các nhóm. Chỉ dấu ẩn của CRM mới kết thúc bảng.
    const hasUnit = !empty(get('unit'));
    const hasQuantity = !empty(get('quantity'));
    if (!key && (!hasUnit || (endMarker && !hasQuantity) || totalLabel.test(normalize(get('unit')))) &&
        row.some((v) => totalLabel.test(normalize(v)))) {
      if (section !== 'end') section = 'summary';
      continue;
    }
    // Một số bảng lặp lại toàn bộ tiêu đề cột ở đầu mỗi nhóm.
    if ((!key || key === cells[head]?.[keyCol]) && headers.length && headers.every((header, offset) =>
      mapped.every((col) => normalize(header[col]) === normalize(cells[i + offset]?.[col])))) {
      i += headers.length - 1;
      continue;
    }
    if (!key && !hasUnit && !hasQuantity && empty(get('material')) && empty(get('labor'))) {
      if (groupLabel.test(normalize(row[0])) || groupLabel.test(normalize(get('name')))) continue;
      if (section !== 'items' && empty(get('amount')) && !/^\d+$/.test(normalize(get('position')))) continue;
    }
    // Ghi chú gộp toàn chiều ngang chỉ có chữ ở cột đầu, kể cả khi cột đầu là số lượng.
    if (section !== 'items' && !key && typeof row[0] === 'string' && row.slice(1).every(empty)) continue;
    if (section === 'end') {
      throw new Error('Dòng ' + (i + 1) + ' có dữ liệu sau dấu kết thúc báo giá. Hãy đưa các hạng mục lên trước phần tổng cuối bảng.');
    }
    section = 'items';
    const number = (value: unknown, field: string) => {
      const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
      if (typeof n === 'number' && Number.isFinite(n) && n >= 0) return n;
      throw new Error('Dòng ' + (i + 1) + ' có ' + field + ' không hợp lệ. Dùng ô số trong Excel.');
    };
    const quantity = number(get('quantity'), 'số lượng');
    const text = (key: QuoteExcelField) => String(get(key) ?? '').trim();
    if (!quantity || !text('name') || !text('unit')) throw new Error('Kiểm tra tên, đơn vị và số lượng tại dòng ' + (i + 1) + '.');
    rows.push({
      name: text('name'), unit: text('unit'), origin: text('origin'), quantity,
      ...(columns.code !== undefined ? { code: text('code') } : {}),
      ...(columns.amount !== undefined ? { amount: empty(get('amount')) ? null : number(get('amount'), 'thành tiền') } : {}),
      material: empty(get('material')) ? null : number(get('material'), 'đơn giá vật tư'),
      labor: empty(get('labor')) ? null : number(get('labor'), 'đơn giá nhân công'),
      singlePrice: columns.labor === undefined, noOrigin: columns.origin === undefined,
      key,
    });
    if (rows.length > QUOTE_LINES_MAX) throw new Error('Tệp vượt giới hạn ' + QUOTE_LINES_MAX + ' dòng.');
  }
  if (!rows.length) throw new Error('Không tìm thấy hạng mục nào trong trang tính.');
  return { name, rows, templateName: template?.name ?? 'Mẫu chuẩn', ...(marker ? { code: String(marker[1]), version: Number(marker[2]) } : {}) };
}

export function readGrid(grid: SheetGrid, templates: QuoteExcelTemplate[], selected?: QuoteExcelTemplate): QuoteSheet {
  const { name, cells } = grid;
  const invalid = (error: string): QuoteSheet => ({ name, rows: [], error, grid });
  if (grid.error) return invalid(grid.error);
  const legacy = cells.some((r) => r[0] === 'CRM-QUOTE' && !r[3]) &&
    cells.some((r) => normalize(r[0]) === 'stt' && normalize(r[9]) === 'mã dòng');
  const exportedId = cells.find((r) => r[0] === 'CRM-QUOTE')?.[3];
  let candidates = selected ? [selected] : legacy ? [] : matchingLayouts(grid, templates);
  // Mẫu riêng luôn được ưu tiên. Vẫn đọc được tệp chuẩn đã gửi trước khi công ty thiết lập mẫu riêng.
  if (!selected && !legacy && (!candidates.length || exportedId && !templates.some((t) => t.id === exportedId))) {
    const standards = quoteExcelLibrary.map((item) => item.template)
      .filter((item) => !exportedId || item.id === exportedId);
    const matches = matchingLayouts(grid, standards);
    if (matches.length) candidates = matches;
  }
  if (candidates.length > 1)
    return { ...invalid('Nhiều mẫu có cùng tiêu đề. Chọn mẫu để đối chiếu.'), candidates };
  if (!selected && exportedId && candidates[0]?.id !== exportedId)
    return { ...invalid('Mẫu lúc xuất đã thay đổi hoặc ngừng sử dụng. Kiểm tra lại cột trước khi đọc.'), candidates };
  const profile = candidates[0];
  if (profile) {
    const error = quoteExcelProblem(profile);
    if (error || !layoutMatches(grid, profile)) return invalid(error ?? 'Cột trong tệp đã thay đổi.');
  }
  try {
    const result = parseSheet(name, cells, profile);
    return result ?? invalid('Không nhận ra mẫu. Hãy chọn cột cho tệp này hoặc nhờ quản trị viên lưu mẫu.');
  } catch (error) {
    return invalid(error instanceof Error ? error.message : 'Không đọc được trang tính.');
  }
}

export async function readQuoteExcel(file: File, templates: QuoteExcelTemplate[] = []): Promise<QuoteSheet[]> {
  return (await readSheetGrids(file)).map((grid) => readGrid(grid, templates));
}

function unique(rows: [string, QuoteSheetRow][], field: (row: QuoteSheetRow) => string) {
  const result = new Map<string, string | null>();
  for (const [id, row] of rows) {
    const key = field(row);
    if (key) result.set(key, result.has(key) ? null : id);
  }
  return result;
}

export function compareSheet(detail: QuoteDetail, sheet: QuoteSheet, manual: Record<number, string> = {}): Difference[] {
  const originals = new Map(detail.version.lines.map((l) => [l.id, quoteSheetLine(detail.version, l)]));
  const used = new Set<string>();
  const matches = new Map<number, string>();
  const link = (i: number, id: string | null | undefined) => {
    if (!id || !originals.has(id) || used.has(id) || matches.has(i)) return;
    matches.set(i, id);
    used.add(id);
  };
  sheet.rows.forEach((_, i) => link(i, manual[i]));
  // Ưu tiên mã dòng ổn định, không để hạng mục mới chiếm dòng gốc đã có mã.
  const validKeys = unique(sheet.rows.map((r, i) => [String(i), r]), (r) => (r as Incoming).key ?? '');
  sheet.rows.forEach((r, i) => {
    if (!r.key || validKeys.get(r.key) == null) return;
    const original = originals.get(r.key);
    if (original && identity(original) === identity(r)) link(i, r.key);
  });
  const candidatesBy = (field: (r: QuoteSheetRow) => string) => {
    const existing = unique([...originals], field);
    const incoming = unique(sheet.rows.map((r, i) => [String(i), r]), field);
    return (row: Incoming) => {
      const key = field(row);
      return incoming.get(key) != null ? existing.get(key) : null;
    };
  };
  const codeMatch = candidatesBy(byCode);
  const nameMatch = candidatesBy(identity);
  sheet.rows.forEach((row, i) => {
    const code = codeMatch(row);
    const name = nameMatch(row);
    // Tên và mã trỏ tới hai mặt hàng khác nhau. Cần Sales ghép lại, kể cả khi chỉ một dòng chưa dùng.
    if (code && name && code !== name) return;
    link(i, code ?? name);
  });
  const changes: Difference[] = [];
  sheet.rows.forEach((raw, index) => {
    const lineId = matches.get(index) ?? null;
    const original = lineId ? (originals.get(lineId) ?? null) : null;
    const { key, singlePrice, noOrigin, ...incoming } = raw;
    if (original && noOrigin) incoming.origin = original.origin;
    if (original && singlePrice && incoming.material === Math.round(((original.material ?? 0) + (original.labor ?? 0)) * 100) / 100) {
      incoming.material = original.material;
      incoming.labor = original.labor;
    }
    const keyChanged = !!key && key !== lineId;
    if (original && !keyChanged && (incoming.code === undefined || original.code === incoming.code) &&
        (incoming.amount === undefined || (incoming.amount != null && Math.round(incoming.amount) === original.amount)) &&
        (['quantity', 'material', 'labor', 'name', 'origin', 'unit'] as const).every((k) => original[k] === incoming[k])) return;
    changes.push({
      index, original, incoming, lineId, ...(keyChanged ? { keyChanged } : {}),
      quantity: !!original && !keyChanged && original.quantity !== incoming.quantity,
      price: false, add: !detail.version.lines.length, remove: false,
    });
  });
  originals.forEach((original, lineId) => {
    if (!used.has(lineId)) changes.push({
      index: -changes.length - 1, original, lineId, incoming: null, quantity: false, price: false, add: false, remove: false,
    });
  });
  return changes;
}

export function customerSheet(detail: QuoteDetail) {
  const v = detail.version;
  return [
    ['BẢNG CHÀO GIÁ CHI TIẾT', v.form.quoteName ?? detail.code],
    ['Khách hàng', detail.customerName],
    ['CRM-QUOTE', detail.code, v.versionNo],
    [
      'STT',
      'Tên vật tư/Thiết bị yêu cầu',
      'Nhãn hiệu/Xuất xứ',
      'ĐVT',
      'SL',
      'Đơn giá (VNĐ)',
      null,
      'Thành tiền (VNĐ)',
      'Ghi chú',
      'Mã dòng',
      'Mã vật tư',
    ],
    [null, null, null, null, null, 'Vật tư', 'Nhân công'],
    ...v.lines.map((l, i) => {
      const r = quoteSheetLine(v, l);
      return [i + 1, r.name, r.origin, r.unit, r.quantity, r.material, r.labor, l.lineAmount, '', l.id, r.code];
    }),
    [null, 'TỔNG CỘNG TRƯỚC THUẾ', null, null, null, null, null, v.totals.totalAmount - v.totals.vatAmount],
    [null, 'THUẾ VAT', null, null, null, null, null, v.totals.vatAmount],
    [null, 'TỔNG CỘNG SAU THUẾ', null, null, null, null, null, v.totals.totalAmount],
  ];
}

export async function exportCustomerSheet(detail: QuoteDetail, template: QuoteExcelTemplate = basicExcelTemplate) {
  const { exportMappedSheet } = await import('./quote-excel-export');
  return exportMappedSheet(detail, template);
}
