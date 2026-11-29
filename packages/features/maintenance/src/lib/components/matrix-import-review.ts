import type {
  MaintenanceFrequency,
  MaintenancePriority,
} from '@enterprise-platform/contracts-maintenance';
import { excelSerialToIsoDate } from './matrix-import';

/** Một dòng của file Excel nhập ma trận, sau khi đối chiếu với thiết bị, tần suất, quy trình đang có. */
export interface MatrixImportRow {
  rowNumber: number;
  assetCode: string;
  assetName?: string;
  frequencies: MaintenanceFrequency[];
  rawFrequency?: string;
  startDate?: string;
  rawStartDate?: string;
  procedureCode?: string;
  procedureDefinitionId?: string;
  /** Trống nghĩa là file không nêu ưu tiên: giữ nguyên ưu tiên hiện có của thiết bị. */
  priority?: MaintenancePriority;
  rawPriority?: string;
  errors: string[];
}

export interface MatrixImportReview {
  rows: MatrixImportRow[];
  totalRows: number;
  validRows: MatrixImportRow[];
  invalidRows: MatrixImportRow[];
}

/** Những gì cần để đối chiếu một dòng nhập: danh mục thiết bị, tần suất, quy trình đã công bố. */
export interface ImportContext {
  readonly assets: ReadonlyArray<{ code: string; name: string }>;
  readonly frequencies: ReadonlyArray<{ id: MaintenanceFrequency; label: string }>;
  readonly procedures: ReadonlyArray<{ definitionId: string; code: string }>;
  /** Ngày dùng khi file bỏ trống "Ngày bắt đầu" (hôm nay theo giờ máy). */
  readonly today: string;
}

/** Không phân biệt hoa thường và dấu: "Tháng", "thang" và "THÁNG" là một. */
export function normalizeText(value?: string): string {
  return (value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

/**
 * Đọc ngày trong ô Excel. Chỉ nhận dd/MM/yyyy và yyyy-MM-dd (số serial đã được đổi trước đó), và ngày phải có thật:
 * 31/02 là lỗi chứ không tự đổi thành 03/03. Không đoán các dạng khác vì `new Date(chuỗi)` lệch theo múi giờ.
 */
export function parseImportDate(raw: string): { iso?: string; error?: string } {
  const text = raw.trim();
  let y: number;
  let m: number;
  let d: number;
  const vn = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (vn) [d, m, y] = [Number(vn[1]), Number(vn[2]), Number(vn[3])];
  else if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else return { error: `Ngày đến hạn đầu tiên "${text}" không đúng định dạng, hãy nhập dd/MM/yyyy (VD: 05/12/2026)` };
  const check = new Date(Date.UTC(y, m - 1, d));
  if (m < 1 || m > 12 || check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    return { error: `Ngày đến hạn đầu tiên "${text}" không tồn tại` };
  }
  return { iso: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
}

function pick(item: Record<string, unknown>, names: readonly string[]): unknown {
  for (const name of names) {
    if (item[name]) return item[name];
  }
  return '';
}

function assetIndex(context: ImportContext) {
  return new Map(context.assets.map((asset) => [normalizeText(asset.code), asset]));
}

function procedureIndex(context: ImportContext) {
  return new Map(context.procedures.map((procedure) => [normalizeText(procedure.code), procedure]));
}

/** Đọc các dòng của trang tính (đã `sheet_to_json`) thành bản xem trước, gắn lỗi cho từng dòng chưa hợp lệ. */
export function parseImportSheet(rawData: readonly Record<string, unknown>[], context: ImportContext): MatrixImportReview {
  const knownAssets = assetIndex(context);
  const freqMap = new Map<string, MaintenanceFrequency>();
  for (const frequency of context.frequencies) {
    freqMap.set(normalizeText(frequency.id), frequency.id);
    freqMap.set(normalizeText(frequency.label), frequency.id);
  }
  const procMap = procedureIndex(context);

  const rows = rawData.map((item, index): MatrixImportRow => {
    const errors: string[] = [];

    const rawCode = String(pick(item, ['Mã thiết bị', 'Ma thiet bi', 'Thiết bị', 'Thiet bi'])).trim();
    const matchedAsset = rawCode ? knownAssets.get(normalizeText(rawCode)) : undefined;
    if (!rawCode) errors.push('Thiếu mã thiết bị');
    else if (!matchedAsset) errors.push(`Mã thiết bị "${rawCode}" không có trong hệ thống`);

    const rawFreq = String(pick(item, ['Tần suất', 'Tan suat', 'Chu kỳ', 'Chu ky'])).trim();
    const matchedFreqs: MaintenanceFrequency[] = [];
    for (const part of rawFreq.split(/[,;/+]+/).map((text) => text.trim()).filter(Boolean)) {
      const found = freqMap.get(normalizeText(part));
      if (found && !matchedFreqs.includes(found)) matchedFreqs.push(found);
    }
    if (!matchedFreqs.length) errors.push(rawFreq ? `Tần suất "${rawFreq}" không hợp lệ` : 'Thiếu tần suất');

    const startCell = pick(item, ['Ngày đến hạn đầu tiên', 'Ngay den han dau tien', 'Đến hạn đầu tiên', 'Ngày bắt đầu', 'Ngay bat dau', 'Bắt đầu', 'Bat dau']);
    // Ô ngày của Excel đọc ra là số serial (ngày kể từ 30/12/1899), không phải chuỗi: đổi thẳng, nếu không
    // new Date('46371') cho ra năm 46370.
    const rawStart = excelSerialToIsoDate(startCell) ?? String(startCell).trim();
    let startDate: string | undefined;
    if (rawStart) {
      const parsed = parseImportDate(rawStart);
      if (parsed.error) errors.push(parsed.error);
      else startDate = parsed.iso;
    } else {
      startDate = context.today;
    }

    const rawProc = String(pick(item, ['Mã quy trình', 'Ma quy trinh', 'Quy trình', 'Quy trinh'])).trim();
    let procDefId: string | undefined;
    let procCode: string | undefined;
    if (rawProc) {
      const matched = procMap.get(normalizeText(rawProc));
      if (matched) {
        procDefId = matched.definitionId;
        procCode = matched.code;
      } else {
        errors.push(`Mã quy trình "${rawProc}" không có trong danh mục đã công bố`);
        procCode = rawProc;
      }
    }

    const rawPriority = String(pick(item, ['Mức ưu tiên', 'Muc uu tien', 'Ưu tiên', 'Uu tien'])).trim();
    // File không nêu ưu tiên thì để trống (giữ nguyên ưu tiên hiện có), không ép về "Thường".
    let priority: MaintenancePriority | undefined;
    const normPriority = normalizeText(rawPriority);
    if (normPriority === 'cao' || normPriority === 'high') priority = 'High';
    else if (normPriority === 'thap' || normPriority === 'low') priority = 'Low';
    else if (normPriority === 'thuong' || normPriority === 'normal' || normPriority === 'trung binh') priority = 'Normal';

    return {
      rowNumber: index + 2,
      assetCode: matchedAsset ? matchedAsset.code : rawCode,
      assetName: matchedAsset?.name,
      frequencies: matchedFreqs,
      rawFrequency: rawFreq,
      startDate,
      rawStartDate: rawStart,
      procedureCode: procCode,
      procedureDefinitionId: procDefId,
      priority,
      rawPriority,
      errors,
    };
  });

  return summarizeImport(rows);
}

/** Tính lại lỗi của các dòng sau khi người dùng sửa ô trong bản xem trước. */
export function revalidateImportRows(rows: readonly MatrixImportRow[], context: ImportContext): MatrixImportReview {
  const knownAssets = assetIndex(context);
  const procMap = procedureIndex(context);

  return summarizeImport(
    rows.map((row) => {
      const errors: string[] = [];
      const code = row.assetCode.trim();
      const asset = code ? knownAssets.get(normalizeText(code)) : undefined;
      if (!code) errors.push('Thiếu mã thiết bị');
      else if (!asset) errors.push(`Mã thiết bị "${code}" không có trong hệ thống`);

      if (!row.frequencies.length) errors.push('Thiếu tần suất');
      if (row.rawStartDate && !row.startDate) {
        errors.push(parseImportDate(row.rawStartDate).error ?? `Ngày đến hạn đầu tiên "${row.rawStartDate}" không đúng định dạng`);
      }

      let procedureDefinitionId = row.procedureDefinitionId;
      if (row.procedureCode) {
        const procedure = procMap.get(normalizeText(row.procedureCode));
        if (procedure) procedureDefinitionId = procedure.definitionId;
        else errors.push(`Mã quy trình "${row.procedureCode}" không có trong danh mục đã công bố`);
      } else {
        procedureDefinitionId = undefined;
      }

      return {
        ...row,
        assetCode: asset ? asset.code : code,
        assetName: asset ? asset.name : row.assetName,
        procedureDefinitionId,
        errors,
      };
    }),
  );
}

function summarizeImport(rows: MatrixImportRow[]): MatrixImportReview {
  return {
    rows,
    totalRows: rows.length,
    validRows: rows.filter((row) => row.errors.length === 0),
    invalidRows: rows.filter((row) => row.errors.length > 0),
  };
}
