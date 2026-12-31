import type {
  CreateMaterialRequest,
  InventoryTradeCatalog,
  Material,
  MaterialTrackingMode,
} from '@enterprise-platform/contracts-inventory';
import { resolveTrackingMode } from '@enterprise-platform/contracts-inventory';
import { formatCurrencyVn, parseVnNumber } from '@enterprise-platform/shared-ui';

/** Nhóm trên trang: dịch vụ không quản lý tồn, còn lại là hàng hóa. */
export type TradeGroup = 'GOODS' | 'SERVICE';

export const TRADE_GROUP_LABEL: Readonly<Record<TradeGroup, string>> = {
  GOODS: 'Hàng hóa',
  SERVICE: 'Dịch vụ',
};

/** Số bản ghi mỗi trang của bảng Hàng hóa và bảng Nhà kho. */
export const PAGE_SIZES = [15, 30, 45] as const;

/**
 * Mã "hình thức" của bản đầu. Dòng cũ còn lưu mã; từ nay "Sử dụng" là chuỗi admin khai trong Cài đặt,
 * nên mã cũ chỉ được đổi sang nhãn khi hiển thị, không ghi đè dữ liệu.
 */
const LEGACY_USAGE_LABEL: Readonly<Record<string, string>> = {
  SALE_ONLY: 'Chỉ bán',
  GIFT_ONLY: 'Chỉ tặng',
  INTERNAL_ONLY: 'Chỉ dùng nội bộ',
  MULTI: 'Nhiều hình thức',
};

/** Nhãn "Sử dụng" để hiển thị và so khớp; rỗng khi chưa khai. */
export function usageLabel(mode?: string): string {
  const value = (mode ?? '').trim();
  return LEGACY_USAGE_LABEL[value] ?? value;
}

export function tradeGroupOf(item: Pick<Material, 'kind'>): TradeGroup {
  return item.kind === 'SERVICE' ? 'SERVICE' : 'GOODS';
}

/** Danh mục phân loại của một nhóm; hàng hóa và dịch vụ mỗi nhóm một danh sách riêng. */
export function categoriesOf(group: TradeGroup, catalog?: InventoryTradeCatalog): readonly string[] {
  return (group === 'SERVICE' ? catalog?.serviceCategories : catalog?.goodsCategories) ?? [];
}

/** Danh mục kèm giá trị đang dùng, để một lần sửa không làm mất giá trị admin đã bỏ khỏi danh mục. */
const foldUnit = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi');

/**
 * Đưa một đơn vị gõ tay về đúng cách viết đã có ("GÓI", "gói " -> "Gói"); không khớp đơn vị nào thì giữ nguyên
 * (chỉ gọn khoảng trắng), để "kWp", "PV/STRING" không bị đổi hoa thường.
 */
export function canonicalUnit(raw: string, known: readonly string[]): string {
  const tidy = raw.trim().replace(/\s+/g, ' ');
  const folded = foldUnit(tidy);
  return known.find((unit) => foldUnit(unit) === folded) ?? tidy;
}

export function withCurrent(options: readonly string[], current: string): { value: string; label: string }[] {
  const all = current && !options.includes(current) ? [...options, current] : options;
  return all.map((value) => ({ value, label: value }));
}

export interface Choice {
  readonly value: string;
  readonly label: string;
}

function distinct(values: readonly (string | undefined)[]): string[] {
  return [...new Set(values.map((value) => (value ?? '').trim()).filter(Boolean))];
}

/**
 * Lựa chọn ô lọc "Phân loại": danh mục đã khai cộng giá trị mặt hàng đang dùng (để mặt hàng cũ vẫn lọc được
 * sau khi admin bỏ mục đó). Chọn nhóm thì chỉ hiện phân loại của nhóm đó.
 */
export function categoryChoices(
  items: readonly Material[],
  catalog: InventoryTradeCatalog | undefined,
  group: TradeGroup | '',
): Choice[] {
  const groups: TradeGroup[] = group ? [group] : ['GOODS', 'SERVICE'];
  const declared = groups.flatMap((g) => categoriesOf(g, catalog));
  const used = items.filter((item) => !group || tradeGroupOf(item) === group).map((item) => item.tradeCategory);
  return distinct([...declared, ...used]).map((value) => ({ value, label: value }));
}

/** Lựa chọn ô lọc "Sử dụng": danh mục đã khai cộng giá trị đang dùng, mã cũ đã đổi sang nhãn. */
export function usageChoices(items: readonly Material[], catalog: InventoryTradeCatalog | undefined): Choice[] {
  return distinct([...(catalog?.usageModes ?? []), ...items.map((item) => usageLabel(item.tradeMode))]).map(
    (value) => ({ value, label: value }),
  );
}

export interface TradeFilter {
  readonly search: string;
  readonly group: TradeGroup | '';
  /** Phân loại; so khớp nguyên văn. */
  readonly category: string;
  /** Nhãn "Sử dụng" (đã đổi mã cũ sang nhãn). */
  readonly usage: string;
  /** Trạng thái sử dụng: mặc định chỉ mặt hàng đang dùng. */
  readonly status: TradeStatus;
}

export type TradeStatus = 'ACTIVE' | 'INACTIVE' | 'ALL';

export const TRADE_STATUS_LABEL: Readonly<Record<TradeStatus, string>> = {
  ACTIVE: 'Đang dùng',
  INACTIVE: 'Ngừng dùng',
  ALL: 'Tất cả trạng thái',
};

export const EMPTY_FILTER: TradeFilter = { search: '', group: '', category: '', usage: '', status: 'ACTIVE' };

/** So khớp không phân biệt hoa thường và dấu tiếng Việt. */
export function fold(value: string | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd');
}

/**
 * `locationMatches`: mã mặt hàng có vị trí lưu trữ khớp chuỗi đang tìm (server tìm, vì giao diện không giữ vị trí của mọi
 * mặt hàng). Có ô tìm thì mặt hàng khớp mã, tên, barcode hoặc nằm trong tập này đều được giữ.
 */
export function filterTradeItems(
  items: readonly Material[],
  filter: TradeFilter,
  locationMatches?: ReadonlySet<string>,
): Material[] {
  const term = fold(filter.search.trim());
  return items.filter((item) => {
    if (filter.status === 'ACTIVE' && !item.isActive) return false;
    if (filter.status === 'INACTIVE' && item.isActive) return false;
    if (filter.group && tradeGroupOf(item) !== filter.group) return false;
    if (filter.category && (item.tradeCategory ?? '').trim() !== filter.category) return false;
    if (filter.usage && usageLabel(item.tradeMode) !== filter.usage) return false;
    if (!term) return true;
    if (locationMatches?.has(item.code)) return true;
    return [item.code, item.name, item.barcode].some((value) => fold(value).includes(term));
  });
}

export interface Page<T> {
  readonly rows: T[];
  readonly page: number;
  readonly pageCount: number;
  readonly total: number;
  /** Số thứ tự (1-based) của dòng đầu và dòng cuối trang; 0 khi rỗng. */
  readonly from: number;
  readonly to: number;
}

/** Cắt một trang; số trang quá lớn (sau khi lọc ra ít dòng hơn) thì lùi về trang cuối. */
export function paginate<T>(rows: readonly T[], page: number, pageSize: number): Page<T> {
  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pageCount);
  const start = (current - 1) * pageSize;
  const slice = rows.slice(start, start + pageSize);
  return {
    rows: slice,
    page: current,
    pageCount,
    total,
    from: total === 0 ? 0 : start + 1,
    to: start + slice.length,
  };
}

/** Giá bán hiển thị; chưa khai khác 0. */
export function formatSalePrice(price?: number): string {
  return formatCurrencyVn(price, { showUnit: true });
}

/** Thuế suất VAT bên bán dùng khi mặt hàng chưa khai. */
export const DEFAULT_SALE_VAT_RATE = 10;

export const VAT_RATE_INVALID_MESSAGE = 'Thuế suất VAT phải từ 0 đến 100, tối đa 2 chữ số thập phân.';

/** Thuế suất VAT hiển thị: `8,5%`; chưa khai (khác 0%) thì nói rõ bên bán sẽ tính mặc định. */
export function formatVatRate(rate?: number | null): string {
  if (rate === undefined || rate === null) return `Chưa khai (${DEFAULT_SALE_VAT_RATE}%)`;
  return `${formatCurrencyVn(rate, { maxDecimals: 2 })}%`;
}

/** Thuế suất VAT hợp lệ: số từ 0 đến 100, tối đa 2 chữ số thập phân (khớp kiểm ở Kho). */
export function isValidVatRate(rate: number): boolean {
  return (
    Number.isFinite(rate) && rate >= 0 && rate <= 100 && Math.abs(Math.round(rate * 100) - rate * 100) < 1e-6
  );
}

/**
 * Đọc ô nhập thuế suất VAT (giá trị chuẩn của `VnNumberInput`, vd. `8.5` khi gõ `8,5`).
 * Rỗng là chưa khai (`value` undefined); sai thì `invalid`.
 */
export function parseVatRateInput(canonical: string): { value?: number; invalid: boolean } {
  if (canonical.trim() === '') return { invalid: false };
  const value = Number(canonical);
  return isValidVatRate(value) ? { value, invalid: false } : { invalid: true };
}

// ---------------------------------------------------------------------------
// Xuất / nhập Excel
// ---------------------------------------------------------------------------

/** Cột xuất Excel; thứ tự ở đây là thứ tự cột trong tệp. */
export const EXPORT_COLUMNS = [
  { key: 'code', header: 'Mã' },
  { key: 'name', header: 'Tên' },
  { key: 'barcode', header: 'Barcode' },
  { key: 'group', header: 'Nhóm' },
  { key: 'category', header: 'Phân loại' },
  { key: 'unit', header: 'Đơn vị' },
  { key: 'tracking', header: 'Cách theo dõi' },
  { key: 'usage', header: 'Sử dụng' },
  { key: 'price', header: 'Giá bán' },
  { key: 'vat', header: 'Thuế VAT (%)' },
] as const;

export type ExportColumnKey = (typeof EXPORT_COLUMNS)[number]['key'];

/** Tiêu đề cột theo khoá, dùng chung cho xuất và đọc lại tệp (nhập). */
const EXPORT_HEADERS = Object.fromEntries(EXPORT_COLUMNS.map((column) => [column.key, column.header])) as Record<ExportColumnKey, string>;

/** Cột xuất mặc định: chín cột của tệp mẫu nhập; thuế VAT chọn thêm khi cần. */
export const DEFAULT_EXPORT_COLUMNS: readonly ExportColumnKey[] = EXPORT_COLUMNS.filter((column) => column.key !== 'vat').map(
  (column) => column.key,
);

export const TRACKING_MODE_DISPLAY_LABEL: Readonly<Record<MaterialTrackingMode, string>> = {
  NONE: 'Số lượng',
  LOT: 'Lô',
  SERIAL: 'Serial',
};

function exportValue(item: Material, key: ExportColumnKey): string | number {
  switch (key) {
    case 'code':
      return item.code;
    case 'name':
      return item.name;
    case 'barcode':
      return item.barcode ?? '';
    case 'group':
      return TRADE_GROUP_LABEL[tradeGroupOf(item)];
    case 'category':
      return item.tradeCategory ?? '';
    case 'unit':
      return item.unit;
    case 'tracking':
      return TRACKING_MODE_DISPLAY_LABEL[resolveTrackingMode(item)];
    case 'usage':
      return usageLabel(item.tradeMode);
    case 'price':
      return item.salePrice ?? '';
    case 'vat':
      return item.vatRate ?? '';
  }
}

/** Chuẩn hoá lựa chọn cột: bỏ khoá lạ, giữ thứ tự chuẩn; rỗng thì về mặc định. */
export function normalizeExportColumns(columns: readonly string[] | undefined): ExportColumnKey[] {
  const wanted = new Set(columns ?? []);
  const picked = EXPORT_COLUMNS.filter((column) => wanted.has(column.key)).map((column) => column.key);
  return picked.length > 0 ? picked : [...DEFAULT_EXPORT_COLUMNS];
}

export function toExportRows(
  items: readonly Material[],
  columns: readonly ExportColumnKey[] = DEFAULT_EXPORT_COLUMNS,
): Record<string, string | number>[] {
  const picked = normalizeExportColumns(columns);
  return items.map((item) =>
    Object.fromEntries(picked.map((key) => [EXPORT_COLUMNS.find((column) => column.key === key)?.header ?? key, exportValue(item, key)])),
  );
}

export async function exportTradeItems(items: readonly Material[], columns: readonly ExportColumnKey[] = DEFAULT_EXPORT_COLUMNS): Promise<void> {
  const XLSX = await import('xlsx');
  const picked = normalizeExportColumns(columns);
  const ws = XLSX.utils.json_to_sheet(toExportRows(items, picked));
  const widths: Readonly<Record<ExportColumnKey, number>> = { code: 16, name: 40, barcode: 18, group: 12, category: 20, unit: 10, tracking: 18, usage: 14, price: 14, vat: 14 };
  ws['!cols'] = picked.map((key) => ({ wch: widths[key] }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'HangHoa');
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  XLSX.writeFile(wb, `Hang_hoa_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.xlsx`);
}

/** Cột của tệp mẫu. Tiêu đề khớp đúng tên trường nên nút Nhập Excel tự ghép cột, không cần chỉnh. */
const TEMPLATE_HEADERS = [
  'Mã',
  'Tên',
  'Barcode',
  'Nhóm',
  'Phân loại',
  'Đơn vị',
  'Cách theo dõi',
  'Sử dụng',
  'Giá bán',
  'Giá vốn',
  'Nhà sản xuất',
  'Mô tả',
  'Người tạo',
  'Ngày tạo',
  'Trạng thái',
] as const;

/** Dòng mẫu: một hàng hóa và một dịch vụ; phân loại và sử dụng lấy từ danh mục của tenant để nhập lại là hợp lệ. */
export function tradeTemplateRows(catalog?: InventoryTradeCatalog): Record<string, string | number>[] {
  const [h, s, u] = [
    catalog?.goodsCategories[0] ?? '',
    catalog?.serviceCategories[0] ?? '',
    catalog?.usageModes[0] ?? 'Chỉ bán',
  ];
  const row = (values: Record<(typeof TEMPLATE_HEADERS)[number], string | number>) => values;
  return [
    row({
      Mã: 'VT-001',
      Tên: 'Cáp điện 3 lõi',
      Barcode: '8930000000011',
      Nhóm: 'Hàng hóa',
      'Phân loại': h,
      'Đơn vị': 'Mét',
      'Cách theo dõi': 'Số lượng',
      'Sử dụng': u,
      'Giá bán': 45000,
      'Giá vốn': 32000,
      'Nhà sản xuất': 'Cadivi',
      'Mô tả': 'Cáp đồng bọc PVC, 3 lõi',
      'Người tạo': 'Nguyễn Văn A',
      'Ngày tạo': '14/08/2026',
      'Trạng thái': 'Hoạt động',
    }),
    row({
      Mã: 'DV-001',
      Tên: 'Lắp đặt thiết bị',
      Barcode: '',
      Nhóm: 'Dịch vụ',
      'Phân loại': s,
      'Đơn vị': 'Gói',
      'Cách theo dõi': 'Số lượng',
      'Sử dụng': u,
      'Giá bán': 5250000,
      'Giá vốn': '',
      'Nhà sản xuất': '',
      'Mô tả': 'Theo định mức ban hành',
      'Người tạo': '',
      'Ngày tạo': '',
      'Trạng thái': 'Không hoạt động',
    }),
  ];
}

/** Giải thích từng cột, để người dùng điền đúng mà không phải hỏi. */
export function tradeTemplateGuide(): Record<string, string>[] {
  const g = (column: string, required: string, note: string) => ({ Cột: column, 'Bắt buộc': required, 'Cách điền': note });
  return [
    g('Mã', 'Không', 'Bỏ trống để Kho tự đánh mã theo quy tắc ở Cài đặt > Đánh số mã. Nếu điền: duy nhất, không trùng mã đã có trong Kho (kể cả mã đã ngừng dùng), tự đổi sang chữ hoa.'),
    g('Tên', 'Có', 'Tên hàng hóa hoặc dịch vụ.'),
    g('Barcode', 'Không', 'Mã vạch, bỏ trống nếu không có.'),
    g('Nhóm', 'Không', 'Hàng hóa hoặc Dịch vụ. Bỏ cột này thì chọn loại cho cả tệp ở bước ghép cột.'),
    g('Phân loại', 'Không', 'Mục trong danh mục Cài đặt. Mục chưa có thì được hỏi: thêm vào Cài đặt, bỏ trống hoặc ghép vào mục có sẵn.'),
    g('Đơn vị', 'Có', 'Đơn vị tính, ví dụ Cái, Bộ, Gói, Mét.'),
    g('Cách theo dõi', 'Không', 'Số lượng (mặc định), Lô hoặc Serial.'),
    g('Sử dụng', 'Không', 'Chỉ bán, Có thể bán và quà tặng, Chỉ tặng... theo danh mục Cài đặt.'),
    g('Giá bán', 'Không', 'Số không âm (VND). Bỏ trống là chưa khai báo, khác với 0.'),
    g('Giá vốn', 'Không', 'Giá nhập (VND). Bỏ trống là chưa khai báo, khác với 0.'),
    g('Nhà sản xuất', 'Không', 'Hãng sản xuất.'),
    g('Mô tả', 'Không', 'Ghi chú, thông tin thêm (tối đa 2000 ký tự).'),
    g('Người tạo', 'Không', 'Chỉ khi chuyển dữ liệu từ hệ cũ. Bỏ trống thì không ghi người tạo (không lấy người đang nhập).'),
    g('Ngày tạo', 'Không', 'Chỉ khi chuyển dữ liệu từ hệ cũ, dạng dd/mm/yyyy. Bỏ trống là ngày nhập.'),
    g('Trạng thái', 'Không', 'Hoạt động (mặc định) hoặc Không hoạt động để nhập thẳng vào trạng thái ngừng dùng.'),
  ];
}

/** Tệp mẫu để người dùng điền rồi nhập lại. */
export async function downloadTradeTemplate(catalog?: InventoryTradeCatalog): Promise<void> {
  const XLSX = await import('xlsx');
  const ws = XLSX.utils.json_to_sheet(tradeTemplateRows(catalog), { header: [...TEMPLATE_HEADERS] });
  ws['!cols'] = [16, 34, 16, 12, 18, 10, 24, 14, 14, 16, 34, 18, 12, 18].map((wch) => ({ wch }));
  const guide = XLSX.utils.json_to_sheet(tradeTemplateGuide());
  guide['!cols'] = [{ wch: 14 }, { wch: 10 }, { wch: 100 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'HangHoa');
  XLSX.utils.book_append_sheet(wb, guide, 'HuongDan');
  XLSX.writeFile(wb, 'Mau_nhap_hang_hoa.xlsx');
}

export interface ImportRow {
  /** Số dòng trong tệp (dòng 1 là tiêu đề). */
  readonly line: number;
  readonly input?: CreateMaterialRequest;
  readonly error?: string;
}

/** Chấp nhận cả "Vật tư" của tệp mẫu cũ. */
const GROUP_BY_FOLDED: Readonly<Record<string, TradeGroup>> = {
  'hang hoa': 'GOODS',
  'vat tu': 'GOODS',
  'dich vu': 'SERVICE',
};

function cell(row: Record<string, unknown>, header: string): string {
  const value = row[header];
  return value === undefined || value === null ? '' : String(value).trim();
}

/**
 * Đổi các dòng đọc từ Excel thành yêu cầu tạo; dòng sai được giữ lại kèm lý do để báo người dùng.
 * Có danh mục (và danh sách đó không rỗng) thì phân loại và sử dụng phải nằm trong danh mục, không tự thêm giá trị lạ.
 */
export function parseImportRows(
  rows: readonly Record<string, unknown>[],
  catalog?: InventoryTradeCatalog,
): ImportRow[] {
  const seen = new Set<string>();
  return rows.map((row, index) => {
    const line = index + 2;
    const code = cell(row, EXPORT_HEADERS.code).toUpperCase();
    const name = cell(row, EXPORT_HEADERS.name);
    const unit = cell(row, EXPORT_HEADERS.unit);
    if (!code) return { line, error: 'Thiếu mã.' };
    if (!name) return { line, error: 'Thiếu tên.' };
    if (!unit) return { line, error: 'Thiếu đơn vị.' };
    if (seen.has(code)) return { line, error: `Mã ${code} bị lặp trong tệp.` };
    seen.add(code);

    const groupText = cell(row, EXPORT_HEADERS.group);
    const group = groupText ? GROUP_BY_FOLDED[fold(groupText)] : 'GOODS';
    if (!group) return { line, error: `Nhóm "${groupText}" không hợp lệ (Hàng hóa hoặc Dịch vụ).` };

    const categoryText = cell(row, EXPORT_HEADERS.category);
    const categories = categoriesOf(group, catalog);
    if (categoryText && categories.length > 0 && !categories.includes(categoryText)) {
      return { line, error: `Phân loại "${categoryText}" chưa khai báo trong Cài đặt.` };
    }

    // Mã cũ (SALE_ONLY...) đổi sang nhãn trước khi so với danh mục.
    const usageText = usageLabel(cell(row, EXPORT_HEADERS.usage));
    const usageModes = catalog?.usageModes ?? [];
    if (usageText && usageModes.length > 0 && !usageModes.includes(usageText)) {
      return { line, error: `Sử dụng "${usageText}" chưa khai báo trong Cài đặt.` };
    }

    // Ô kiểu số dùng thẳng; đổi sang chuỗi rồi đọc lại sẽ hiểu 12.345 thành 12345.
    const priceRaw = row[EXPORT_HEADERS.price];
    const priceText = typeof priceRaw === 'number' ? priceRaw : cell(row, EXPORT_HEADERS.price);
    let salePrice: number | undefined;
    if (priceText !== '') {
      const parsedPrice = parseVnNumber(priceText);
      if (parsedPrice === null || parsedPrice < 0) return { line, error: 'Giá bán phải là số không âm.' };
      salePrice = parsedPrice;
    }

    return {
      line,
      input: {
        code,
        name,
        unit,
        category: 'CONSUMABLE',
        kind: group === 'SERVICE' ? 'SERVICE' : 'STOCK',
        barcode: cell(row, EXPORT_HEADERS.barcode) || undefined,
        tradeCategory: categoryText || undefined,
        tradeMode: usageText || undefined,
        salePrice,
        currency: salePrice === undefined ? undefined : 'VND',
      },
    };
  });
}

export async function readImportFile(file: File, catalog?: InventoryTradeCatalog): Promise<ImportRow[]> {
  const XLSX = await import('xlsx');
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) return [];
  return parseImportRows(XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' }), catalog);
}
