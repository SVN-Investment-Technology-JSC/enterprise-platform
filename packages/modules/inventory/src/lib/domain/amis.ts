import type {
  AmisCatalogKind,
  AmisMatchState,
  AmisReconcileKind,
  AmisReconcileRow,
} from '@enterprise-platform/contracts-inventory';

/**
 * Logic thuần của Kết nối AMIS Kế toán (docs/amis-ke-toan.md): đọc phản hồi MISA, phân loại lỗi, ánh xạ danh mục, đối chiếu mã.
 * Không gọi mạng, không đọc DB.
 */

/** Mã `data_type` của `get_dictionary` / `get_dictionary_delete` theo tài liệu MISA. */
export const AMIS_DICTIONARY_TYPE: Readonly<Record<AmisCatalogKind, number>> = {
  account_object: 1,
  item: 2,
  stock: 3,
  unit: 4,
};

/** Lỗi do cấu hình (sai mã kết nối, ứng dụng bị ngắt...): không tự thử lại tới khi người dùng sửa cấu hình. */
export const AMIS_CONFIG_ERROR_CODES: ReadonlySet<string> = new Set([
  'InvalidAppID',
  'InvalidAPPID',
  'AppIDDisconnect',
  'DBAmisNotConnectDBACT',
  'InvalidAccessCode',
  'KeyPermanentlyBlocked',
  'AMIS_TOKEN_REJECTED',
]);

/** Token hỏng hoặc hết hạn: xin token mới một lần rồi gọi lại. */
export const AMIS_TOKEN_ERROR_CODES: ReadonlySet<string> = new Set(['InvalidToken', 'ExpiredToken', 'InvalidAccessToken']);

/** Câu tiếng Việt cho mã lỗi MISA (không lặp lại nội dung MISA gửi, có thể chứa dữ liệu khách). */
export function amisErrorMessage(code: string | undefined): string {
  switch (code) {
    case 'InvalidAppID':
    case 'InvalidAPPID':
      return 'MISA từ chối Client ID. Kiểm tra Client ID ở Super admin.';
    case 'AppIDDisconnect':
      return 'Ứng dụng đã bị ngắt kết nối phía MISA. Liên hệ MISA để mở lại.';
    case 'DBAmisNotConnectDBACT':
      return 'AMIS chưa chọn dữ liệu kế toán để kết nối. Vào AMIS, Kết nối ứng dụng, API kết nối để thiết lập.';
    case 'AMIS_TOKEN_REJECTED':
    case 'InvalidAccessCode':
      return 'MISA không cấp token. Kiểm tra mã kết nối và mã công ty.';
    case 'InvalidToken':
    case 'ExpiredToken':
    case 'InvalidAccessToken':
      return 'Token AMIS không còn hiệu lực.';
    case 'InvalidParam':
      return 'MISA báo tham số không hợp lệ.';
    case 'TooManyRequests':
      return 'Đã chạm giới hạn số lần gọi của MISA. Lần đồng bộ sau sẽ làm tiếp.';
    case 'KeyBlocked':
      return 'MISA tạm khoá kết nối do có nhiều lời gọi lỗi. Sẽ tự thử lại sau giờ mở khoá.';
    case 'KeyPermanentlyBlocked':
      return 'MISA đã khoá vĩnh viễn kết nối. Liên hệ MISA.';
    case 'AMIS_NETWORK':
      return 'Không kết nối được tới MISA.';
    case 'AMIS_TIMEOUT':
      return 'MISA không trả lời kịp.';
    case 'AMIS_TOO_MANY_ERRORS':
      return 'Dừng đồng bộ vì MISA trả lỗi liên tiếp. Lần sau sẽ thử lại.';
    case 'AMIS_TIME_BUDGET':
      return 'Đồng bộ chạy quá lâu nên dừng giữa chừng. Lần sau sẽ làm tiếp.';
    case 'AMIS_BAD_RESPONSE':
      return 'MISA trả dữ liệu không đúng định dạng.';
    default:
      return 'MISA báo lỗi khi xử lý yêu cầu.';
  }
}

/** Phản hồi chung của MISA: `{ Success, ErrorCode, ErrorMessage, Data, CustomData }`. */
export interface AmisEnvelope {
  readonly success: boolean;
  readonly errorCode?: string;
  readonly data: unknown;
  readonly customData: unknown;
  readonly retryAt?: string;
  readonly unblockAt?: string;
}

function field(body: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) {
    if (name in body) return body[name];
  }
  const lower = new Map(Object.keys(body).map((key) => [key.toLowerCase(), key]));
  for (const name of names) {
    const key = lower.get(name.toLowerCase());
    if (key) return body[key];
  }
  return undefined;
}

/** Chuỗi JSON thì giải ra; không phải JSON thì giữ nguyên. */
export function maybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!text || !/^[[{"]/.test(text)) return value;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return value;
  }
}

export function parseEnvelope(body: unknown): AmisEnvelope | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const record = body as Record<string, unknown>;
  const success = field(record, 'Success', 'success');
  const code = field(record, 'ErrorCode', 'error_code');
  const retryAt = field(record, 'RetryAt');
  const unblockAt = field(record, 'UnblockAt');
  return {
    success: success === true || success === 'true' || success === 'True',
    errorCode: typeof code === 'string' && code.trim() ? code.trim() : undefined,
    data: maybeJson(field(record, 'Data', 'data')),
    customData: maybeJson(field(record, 'CustomData', 'custom_data')),
    retryAt: typeof retryAt === 'string' ? retryAt : undefined,
    unblockAt: typeof unblockAt === 'string' ? unblockAt : undefined,
  };
}

/** Danh sách bản ghi trong `Data` (mảng, chuỗi JSON mảng, hoặc object có mảng con). */
export function dataRows(data: unknown): Record<string, unknown>[] {
  const value = maybeJson(data);
  if (Array.isArray(value)) return value.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null);
  if (typeof value === 'object' && value !== null) {
    for (const key of ['Data', 'data', 'Items', 'items', 'list', 'List']) {
      const inner = (value as Record<string, unknown>)[key];
      if (Array.isArray(inner)) return dataRows(inner);
    }
  }
  return [];
}

/** Token từ `Data` của hàm `token` (object có `access_token`, hoặc chính chuỗi token). */
export function tokenFromData(data: unknown, now: Date): { token: string; expiresAt: Date } | undefined {
  const value = maybeJson(data);
  let token: unknown;
  let expires: unknown;
  if (typeof value === 'string') token = value;
  else if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    token = field(record, 'access_token', 'AccessToken', 'token');
    expires = field(record, 'expired_time', 'expires_at', 'ExpiredTime');
  }
  if (typeof token !== 'string' || !token.trim() || token.length > 8192) return undefined;
  const parsed = typeof expires === 'string' || typeof expires === 'number' ? new Date(expires) : undefined;
  const fallback = new Date(now.getTime() + 23 * 3_600_000);
  const expiresAt = parsed && !Number.isNaN(parsed.getTime()) && parsed.getTime() > now.getTime() ? parsed : fallback;
  return { token: token.trim(), expiresAt };
}

/** Mốc thời gian MISA nhận cho `last_sync_time`: `YYYY-MM-DD HH:mm:ss` theo giờ Việt Nam. */
export function amisTimestamp(date: Date): string {
  const local = new Date(date.getTime() + 7 * 3_600_000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())} ${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}`;
}

/** Mốc cho lần lấy phần thay đổi kế tiếp: MISA trả trong `CustomData` (chuỗi ngày giờ) thì dùng, không thì giờ bắt đầu lượt trừ 5 phút. */
export function nextCursor(customData: unknown, runStartedAt: Date): string {
  const value = maybeJson(customData);
  const candidate =
    typeof value === 'string'
      ? value
      : typeof value === 'object' && value !== null
        ? field(value as Record<string, unknown>, 'last_sync_time', 'LastSyncTime', 'sync_time')
        : undefined;
  if (typeof candidate === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?/.test(candidate.trim())) return candidate.trim();
  return amisTimestamp(new Date(runStartedAt.getTime() - 5 * 60_000));
}

const str = (value: unknown, max: number): string | null => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, max) : null;
};
const bool = (value: unknown): boolean => value === true || value === 'true' || value === 1;
const num = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export interface AmisCatalogEntry {
  readonly kind: AmisCatalogKind;
  readonly amisId: string;
  readonly code: string | null;
  readonly name: string | null;
  readonly unitName: string | null;
  readonly inactive: boolean;
  readonly extra: Readonly<Record<string, unknown>>;
}

/**
 * Một bản ghi danh mục MISA → dòng lưu. Chỉ giữ trường cần cho đối chiếu: không lưu giá mua (giá vốn), không lưu đối tượng chỉ là
 * nhân viên (danh mục đối tượng của MISA có lương, người phụ thuộc...).
 */
export function catalogEntry(kind: AmisCatalogKind, row: Record<string, unknown>): AmisCatalogEntry | undefined {
  switch (kind) {
    case 'stock': {
      const id = str(row.stock_id, 64);
      if (!id) return undefined;
      return {
        kind, amisId: id, code: str(row.stock_code, 200), name: str(row.stock_name, 500), unitName: null, inactive: bool(row.inactive),
        extra: { inventoryAccount: str(row.inventory_account, 50) },
      };
    }
    case 'unit': {
      const id = str(row.unit_id, 64);
      if (!id) return undefined;
      const name = str(row.unit_name, 100);
      return { kind, amisId: id, code: name, name, unitName: null, inactive: bool(row.inactive), extra: {} };
    }
    case 'item': {
      const id = str(row.inventory_item_id, 64);
      if (!id) return undefined;
      return {
        kind, amisId: id, code: str(row.inventory_item_code, 200), name: str(row.inventory_item_name, 500),
        unitName: str(row.unit_name, 100), inactive: bool(row.inactive),
        extra: {
          itemType: num(row.inventory_item_type),
          categoryCode: str(row.inventory_item_category_code_list, 200),
          defaultStockId: str(row.default_stock_id, 64),
          minimumStock: num(row.minimum_stock),
          taxRate: num(row.tax_rate),
        },
      };
    }
    case 'account_object': {
      const id = str(row.account_object_id, 64);
      if (!id) return undefined;
      const vendor = bool(row.is_vendor);
      const customer = bool(row.is_customer);
      if (!vendor && !customer) return undefined;
      return {
        kind, amisId: id, code: str(row.account_object_code, 200), name: str(row.account_object_name, 500), unitName: null,
        inactive: bool(row.inactive), extra: { isVendor: vendor, isCustomer: customer },
      };
    }
  }
}

/** Id danh mục bị xoá trong `SyncDeletedDI` của `get_dictionary_delete`. */
export function deletedCatalogId(row: Record<string, unknown>): string | null {
  return str(row.id ?? row.Id ?? row.dictionary_id, 64);
}

export interface AmisBalanceEntry {
  readonly stockId: string;
  readonly itemId: string;
  readonly lotNo: string;
  readonly stockCode: string | null;
  readonly stockName: string | null;
  readonly itemCode: string | null;
  readonly itemName: string | null;
  readonly quantity: number;
  readonly amount: number | null;
  readonly unitPrice: number | null;
  readonly expiryDate: string | null;
}

function isoDate(value: unknown): string | null {
  const text = str(value, 40);
  if (!text) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  if (match) return match[1];
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

export function balanceEntry(row: Record<string, unknown>): AmisBalanceEntry | undefined {
  const stockId = str(row.stock_id, 64);
  const itemId = str(row.inventory_item_id, 64);
  if (!stockId || !itemId) return undefined;
  return {
    stockId,
    itemId,
    lotNo: str(row.lot_no, 200) ?? '',
    stockCode: str(row.stock_code, 200),
    stockName: str(row.stock_name, 500),
    itemCode: str(row.inventory_item_code, 200),
    itemName: str(row.inventory_item_name, 500),
    quantity: num(row.quantity_balance) ?? 0,
    amount: num(row.amount_balance),
    unitPrice: num(row.unit_price),
    expiryDate: isoDate(row.expiry_date),
  };
}

// ------------------------------------------------------------------ đối chiếu mã

/** Mã: bỏ khoảng trắng đầu cuối, không phân biệt hoa thường. */
export function normalizeCode(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/** Tên: bỏ dấu tiếng Việt, gộp khoảng trắng, không phân biệt hoa thường. */
export function normalizeName(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export interface ReconcileSide {
  readonly code: string;
  readonly name: string | null;
  readonly unit?: string | null;
  readonly inactive?: boolean;
}

/** So hai danh sách theo mã. Mã trùng nhau trong cùng một bên chỉ lấy bản đầu tiên. */
export function reconcile(kind: AmisReconcileKind, erp: readonly ReconcileSide[], amis: readonly ReconcileSide[]): AmisReconcileRow[] {
  const amisByCode = new Map<string, ReconcileSide>();
  for (const entry of amis) {
    const key = normalizeCode(entry.code);
    if (key && !amisByCode.has(key)) amisByCode.set(key, entry);
  }
  const rows: AmisReconcileRow[] = [];
  const seen = new Set<string>();
  for (const entry of erp) {
    const key = normalizeCode(entry.code);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const other = amisByCode.get(key);
    if (!other) {
      rows.push({ code: entry.code, state: 'erp_only', erpName: entry.name, amisName: null, erpInactive: entry.inactive });
      continue;
    }
    const sameName = kind === 'unit' || normalizeName(entry.name) === normalizeName(other.name);
    const row: AmisReconcileRow = {
      code: entry.code,
      state: sameName ? 'matched' : 'name_differs',
      erpName: entry.name,
      amisName: other.name,
      erpInactive: entry.inactive,
      amisInactive: other.inactive,
    };
    if (kind === 'item') {
      const unitDiffers = Boolean(entry.unit || other.unit) && normalizeName(entry.unit) !== normalizeName(other.unit);
      rows.push({ ...row, unitDiffers, erpUnit: entry.unit ?? null, amisUnit: other.unit ?? null });
    } else rows.push(row);
  }
  for (const [key, entry] of amisByCode) {
    if (seen.has(key)) continue;
    rows.push({
      code: entry.code,
      state: 'amis_only',
      erpName: null,
      amisName: entry.name,
      amisInactive: entry.inactive,
      ...(kind === 'item' ? { amisUnit: entry.unit ?? null } : {}),
    });
  }
  return rows.sort((a, b) => a.code.localeCompare(b.code, 'vi'));
}

export function summarize(rows: readonly AmisReconcileRow[]): Record<AmisMatchState, number> {
  const summary: Record<AmisMatchState, number> = { matched: 0, name_differs: 0, erp_only: 0, amis_only: 0 };
  for (const row of rows) summary[row.state] += 1;
  return summary;
}

// ------------------------------------------------------------------ đầu vào cấu hình

/** Mã công ty tự đặt: chữ, số, gạch ngang, gạch dưới, chấm; 2–100 ký tự. */
export function validOrgCompanyCode(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{1,99}$/.test(value);
}

/** Đồng bộ toàn bộ (thay bản chụp) khi chưa từng làm hoặc lần toàn bộ gần nhất đã quá 24 giờ. */
export function needsFullRefresh(lastFullAt: Date | null, now: Date): boolean {
  return !lastFullAt || now.getTime() - lastFullAt.getTime() >= 24 * 3_600_000;
}

/** Đến hạn đồng bộ theo chu kỳ (phút). */
export function syncDue(lastSyncAt: Date | null, intervalMinutes: number, now: Date): boolean {
  return !lastSyncAt || now.getTime() - lastSyncAt.getTime() >= Math.max(5, intervalMinutes) * 60_000 - 30_000;
}

/** Lỗi từ một lời gọi MISA (đã phân loại). `code` là mã MISA (`InvalidToken`...) hoặc mã nội bộ `AMIS_*`. */
export class AmisApiError extends Error {
  constructor(
    readonly code: string,
    /** HTTP status MISA trả (0: lỗi mạng, hết giờ). */
    readonly httpStatus: number,
    readonly retryAt?: Date,
    readonly unblockAt?: Date,
  ) {
    super(amisErrorMessage(code));
    Object.setPrototypeOf(this, AmisApiError.prototype);
  }

  get isConfigError(): boolean {
    return AMIS_CONFIG_ERROR_CODES.has(this.code);
  }

  get isTokenError(): boolean {
    return AMIS_TOKEN_ERROR_CODES.has(this.code);
  }
}
