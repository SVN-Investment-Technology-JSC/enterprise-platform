import type {
  AssetCriticality,
  AssetStatus,
  AssetType,
  MaterialCategory,
  MaterialTrackingMode,
  QualityStatus,
  ReservationStatus,
  SerialMovementType,
  SerialStockState,
  TransactionType,
  WarehouseType,
} from '@enterprise-platform/contracts-inventory';
import {
  formatCurrencyVn,
  formatDateTime as formatSharedDateTime,
  formatQuantityVn,
} from '@enterprise-platform/shared-ui';

/**
 * Mọi nhãn tiếng Việt của module Kho gom về một chỗ. Trước đây chỉ AssetType được
 * dịch, còn lại đẩy thẳng giá trị enum của DB ra màn hình (CRITICAL, RESERVED,
 * IMPORT…). Gom lại đây để không còn chỗ nào lỡ hiển thị chuỗi thô.
 */

export const ASSET_TYPE_LABEL: Readonly<Record<AssetType, string>> = {
  PLANT: 'Nhà máy',
  SYSTEM: 'Hệ thống',
  EQUIPMENT: 'Thiết bị',
  COMPONENT: 'Chi tiết',
};

export const ASSET_STATUS_LABEL: Readonly<Record<AssetStatus, string>> = {
  OPERATING: 'Đang vận hành',
  STOPPED: 'Đang dừng',
  MAINTENANCE: 'Đang bảo trì',
  DISPOSED: 'Đã thanh lý',
};

/** Trạng thái chất lượng của lô và serial; chỉ hàng Đạt tính vào tồn khả dụng. */
export const QUALITY_STATUS_LABEL: Readonly<Record<QualityStatus, string>> = {
  PASSED: 'Đạt',
  QUARANTINE: 'Cách ly',
  DEFECTIVE: 'Lỗi',
  PENDING_INSPECTION: 'Chờ kiểm định',
};

/** Serial nằm ở đâu theo sổ kho. Không có giá trị nghĩa là mới khai ở danh mục, chưa vào kho. */
export const SERIAL_STOCK_STATE_LABEL: Readonly<Record<SerialStockState, string>> = {
  IN_STOCK: 'Trong kho',
  ISSUED: 'Đã xuất',
  IN_TRANSIT: 'Đang chuyển',
  SCRAPPED: 'Đã huỷ',
};

/** Mỗi dòng vòng đời của serial, nói theo việc đã xảy ra. */
export const SERIAL_MOVEMENT_LABEL: Readonly<Record<SerialMovementType, string>> = {
  RECEIPT: 'Nhập kho',
  ISSUE: 'Xuất kho',
  TRANSFER: 'Chuyển kho',
  RETURN: 'Trả lại kho',
  WARRANTY_ISSUE: 'Xuất bảo hành',
  ADJUSTMENT: 'Điều chỉnh sổ kho',
  REVERSAL: 'Đảo chứng từ',
  QUALITY_CHANGE: 'Đổi chất lượng',
};

export const QUALITY_STATUS_BADGE: Readonly<Record<QualityStatus, { bg: string; text: string; border: string }>> = {
  PASSED: { bg: '#f0fdf4', text: '#15803d', border: '#bbf7d0' },
  QUARANTINE: { bg: '#eff6ff', text: '#1d4ed8', border: '#bfdbfe' },
  DEFECTIVE: { bg: '#fef2f2', text: '#b91c1c', border: '#fecaca' },
  PENDING_INSPECTION: { bg: '#fffbeb', text: '#b45309', border: '#fde68a' },
};

export const ASSET_CRITICALITY_LABEL: Readonly<Record<AssetCriticality, string>> = {
  CRITICAL: 'Trọng yếu',
  HIGH: 'Cao',
  MEDIUM: 'Trung bình',
  LOW: 'Thấp',
};

export const WAREHOUSE_TYPE_LABEL: Readonly<Record<WarehouseType, string>> = {
  PHYSICAL: 'Kho vật lý',
  VIRTUAL_IN_TRANSIT: 'Kho ảo — đang luân chuyển',
};

export const MATERIAL_CATEGORY_LABEL: Readonly<Record<MaterialCategory, string>> = {
  SPARE_PART: 'Phụ tùng',
  CONSUMABLE: 'Vật tư tiêu hao',
  TOOL: 'Dụng cụ',
  ROTABLE: 'Vật tư luân chuyển',
};

export const MATERIAL_TRACKING_LABEL: Readonly<Record<MaterialTrackingMode, string>> = {
  NONE: 'Thông thường (theo số lượng)',
  LOT: 'Theo lô',
  SERIAL: 'Theo serial',
};

export const TRANSACTION_TYPE_LABEL: Readonly<Record<TransactionType, string>> = {
  IMPORT: 'Nhập kho',
  EXPORT: 'Xuất kho',
  TRANSFER_OUT: 'Xuất kho',
  TRANSFER_IN: 'Nhập kho',
  BORROW: 'Mượn',
  RETURN: 'Trả lại',
  ADJUST: 'Điều chỉnh',
};

export const RESERVATION_STATUS_LABEL: Readonly<Record<ReservationStatus, string>> = {
  PENDING: 'Chờ xử lý',
  RESERVED: 'Đang giữ',
  PARTIALLY_ISSUED: 'Đã xuất một phần',
  COMPLETED: 'Hoàn tất',
  CANCELLED: 'Đã huỷ',
  EXPIRED: 'Hết hạn',
};

/**
 * Nguồn phát sinh giao dịch là chuỗi tự do (`referenceType: string`), do bên gọi
 * đặt chứ không phải union trong contract — nên phải có đường lui trả nguyên
 * trạng. Danh sách dưới đây phủ các giá trị đang thực sự có trong dữ liệu.
 */
export function referenceLabel(value?: string): string {
  if (!value) return '—';
  const known: Record<string, string> = {
    OPENING_BALANCE: 'Tồn đầu kỳ',
    inventory_transaction: 'Giao dịch kho',
    PROCEDURE: 'Quy trình',
    MAINTENANCE: 'Bảo trì',
    RESERVATION: 'Phiếu giữ chỗ',
    MANUAL: 'Nhập tay',
    ADJUSTMENT: 'Kiểm kê',
  };
  return known[value] ?? value;
}

/** Số lượng và số thường: ngăn nghìn bằng dấu chấm, tối đa 3 chữ số thập phân. */
export function formatNumber(value: number): string {
  return formatQuantityVn(value);
}

/** Nhãn tiền tệ hiển thị; không khai báo hoặc VND thì dùng "đ". */
export function currencyLabel(currency?: string): string {
  return !currency || currency.toUpperCase() === 'VND' ? 'đ' : currency;
}

/** Đơn giá vật tư. Chưa khai báo (không có giá) khác hẳn với 0 đ nên hiện "—". */
export function formatMaterialPrice(price?: number, currency?: string): string {
  return price === undefined || price === null
    ? '—'
    : `${formatCurrencyVn(price)} ${currencyLabel(currency)}`;
}

export function formatDateTime(value?: string): string {
  return value ? formatSharedDateTime(value, '—') : '—';
}

/**
 * Ghi chú phiếu được lưu sẵn có thể chứa ngày dạng YYYY-MM-DD (ví dụ "Ngày nhận: 2026-10-09").
 * Chỉ đổi cách hiển thị sang dd/mm/yyyy, không sửa dữ liệu đã lưu.
 */
export function formatNoteDates(note: string): string {
  return note.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3/$2/$1');
}

/**
 * Trả về cấu hình step và min tăng giảm số lượng linh hoạt theo Đơn vị tính (ĐVT)
 * - Đơn vị đếm (cái, chiếc, bộ, bình, cuộn, hộp, thùng...): step = 1, min = 1
 * - Đơn vị đo lường thể tích/khối lượng/chiều dài (lít, kg, mét, m3...): step = 0.01, min = 0.01
 */
export function getUnitQuantityConfig(unit?: string): { step: string; min: number } {
  if (!unit) return { step: '1', min: 1 };
  const u = unit.trim().toLowerCase();

  // Đơn vị đo lường thể tích, khối lượng, độ dài, diện tích (cho phép số thập phân, bước nhảy 0.01)
  const decimalUnits = new Set([
    'lít', 'lit', 'l', 'ml', 'm3', 'mét khối',
    'kg', 'kilogam', 'kilo', 'g', 'gam', 'gram', 'tấn', 'tan', 'tạ', 'yến',
    'm', 'mét', 'met', 'cm', 'mm', 'km',
    'm2', 'mét vuông', 'ha',
  ]);

  if (
    decimalUnits.has(u) ||
    u.startsWith('lít') ||
    u.startsWith('lit') ||
    u.startsWith('kg') ||
    u.startsWith('mét') ||
    u.startsWith('tan')
  ) {
    return { step: '0.01', min: 0.01 };
  }

  // Mặc định cho các đơn vị đếm (cái, chiếc, bộ, bình, ống, thùng, cuộn, kiện, hộp...) là số nguyên (bước nhảy 1)
  return { step: '1', min: 1 };
}

/** Cảnh báo khi nhập kho không ghi đơn giá: giá vốn bình quân có thể bằng 0 và xuất bán sẽ bị chặn. */
export const ZERO_UNIT_COST_WARNING =
  'Chưa có đơn giá: vật tư chưa có giá vốn sẽ bị ghi giá vốn 0 và không xuất bán, xuất bảo hành được. Hãy nhập đơn giá thật.';

/** Đơn giá trống hoặc bằng 0 trên dòng nhập. */
export const isMissingUnitCost = (unitCost: number | undefined): boolean => !unitCost || unitCost <= 0;
