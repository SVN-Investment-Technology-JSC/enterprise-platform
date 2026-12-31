/**
 * Dữ liệu mẫu để thử giao diện Kho & Tài sản với số lượng lớn mà KHÔNG ghi gì vào hệ thống.
 *
 * Bật: mở trang Kho kèm `?demo=inventory` (tắt: `?demo=off`). Chỉ chạy ở bản phát triển (không chạy khi
 * `NODE_ENV === 'production'`). Mọi lời gọi `/api/inventory/v1/...` được trả từ bộ nhớ trình duyệt; riêng
 * `/capabilities` thử đọc quyền thật một lần, không đọc được thì cho đủ quyền quản trị.
 *
 * Dữ liệu sinh theo ĐÚNG quy tắc của module (đọc từ stock-document-policy, postgres-stock-document.store):
 *  - chứng từ đi qua sơ đồ trạng thái Nháp, Chờ duyệt, Đã duyệt, Đã ghi sổ, Từ chối, Đã huỷ; nhập khác, xuất khác,
 *    điều chỉnh (và nhập mua, xuất dự án không có chứng từ nguồn) phải duyệt trước khi ghi sổ;
 *  - tồn khả dụng = tồn thực tế − đã giữ − không Đạt; đã giữ khớp với phiếu giữ hàng còn hiệu lực;
 *  - tồn của mặt hàng theo lô bằng tổng số dư các lô; mặt hàng theo serial thì mỗi đơn vị tồn có một serial;
 *  - bút toán nhập dương, xuất âm, mã TXN-…; chứng từ xuất bán nháp gắn giữ hàng (yêu cầu xuất từ đơn bán).
 * Số lượng cố định, dữ liệu ổn định giữa các lần nạp (cùng một hạt giống), ngày tháng tính tương đối từ hôm nay.
 *
 * Thao tác ghi mô phỏng trong bộ nhớ: tạo, sửa nháp, gửi duyệt, duyệt, từ chối, ghi sổ, huỷ, đảo chứng từ.
 * Mọi thao tác ghi khác bị chặn bằng lời báo "Đang xem dữ liệu mẫu: thao tác này không được lưu."
 */
import {
  STOCK_DOCUMENT_STATUSES,
  STOCK_DOCUMENT_TYPES,
  STOCK_MOVEMENT_CATEGORIES,
  type Asset,
  type AssetBomLine,
  type AssetTestRecord,
  type AuditorCandidate,
  type CreateStockDocumentRequest,
  type InstalledMaterial,
  type InventoryItem,
  type InventorySettingsSnapshot,
  type InventoryTransaction,
  type Lot,
  type LotSuggestion,
  type Material,
  type MaterialCategory,
  type MaterialInventory,
  type MaterialStorageLocation,
  type MaterialTrackingMode,
  type MovementCounterpartyType,
  type PostedStockDocument,
  type QualityStatus,
  type RequisitionListItem,
  type Reservation,
  type ReservationItem,
  type ReservationStatus,
  type SerialCoverage,
  type SerialHistory,
  type SerialMovement,
  type SerialTracking,
  type StockApprovalReport,
  type StockApprovalReportRow,
  type StockDocument,
  type StockDocumentLine,
  type StockDocumentLineInput,
  type StockDocumentPage,
  type StockDocumentStatus,
  type StockDocumentType,
  type StockMovementAmounts,
  type StockMovementBreakdownRow,
  type StockMovementCategory,
  type StockMovementEntry,
  type StockMovementLine,
  type StockMovementPage,
  type StockMovementReport,
  type StockReport,
  type StocktakeLine,
  type StocktakeSession,
  type StocktakeStatus,
  type TransactionType,
  type UpdateStockDocumentRequest,
  type Warehouse,
} from '@enterprise-platform/contracts-inventory';

import { demoStockLevels } from './inventory-demo-insight';

const FLAG_KEY = 'inventory.demo';
const DAY_MS = 86_400_000;
/** Lời báo cho mọi thao tác ghi không được mô phỏng. */
export const DEMO_READ_ONLY_MESSAGE = 'Đang xem dữ liệu mẫu: thao tác này không được lưu.';

export function isDemoMode(): boolean {
  if (typeof window === 'undefined' || process.env.NODE_ENV === 'production') return false;
  try {
    const param = new URLSearchParams(window.location.search).get('demo');
    if (param === 'inventory') window.sessionStorage.setItem(FLAG_KEY, '1');
    if (param === 'off') window.sessionStorage.removeItem(FLAG_KEY);
    return window.sessionStorage.getItem(FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

export function leaveDemoMode(): void {
  try {
    window.sessionStorage.removeItem(FLAG_KEY);
  } catch {
    // Không có sessionStorage: vẫn tải lại trang để bỏ tham số.
  }
  const url = new URL(window.location.href);
  url.searchParams.set('demo', 'off');
  window.location.assign(url.toString());
}

// ---------------------------------------------------------------- Hạt giống ngẫu nhiên cố định

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Mut<T> = { -readonly [K in keyof T]: T[K] };

let rand = mulberry32(20261129);
let seq = 0;
const uuid = (): string => {
  seq += 1;
  const head = ((seq * 2654435761) >>> 0).toString(16).padStart(8, '0');
  return `${head}-0000-4000-8000-${seq.toString(16).padStart(12, '0')}`;
};
const chance = (p: number) => rand() < p;
const between = (low: number, high: number) => low + rand() * (high - low);
const int = (low: number, high: number) => Math.floor(between(low, high + 1));
const pick = <T,>(list: readonly T[]): T => list[Math.floor(rand() * list.length)];
const hex = (digits: number) => Math.floor(rand() * 16 ** digits).toString(16).toUpperCase().padStart(digits, '0');
const round3 = (value: number) => Math.round(value * 1000) / 1000;
const round2 = (value: number) => Math.round(value * 100) / 100;
const pad = (value: number) => String(value).padStart(2, '0');
const ymd = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const ago = (now: Date, days: number, hour = 9, minute = 0) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hour, minute, 0);
const fail = (message: string) => new Error(message);

// ---------------------------------------------------------------- Danh mục mẫu

const ACTOR = 'Người dùng mẫu';
/** Người lập các yêu cầu xuất do Bán hàng tạo tự động. */
const SALES_DEPARTMENT = 'Bộ phận Bán hàng';
const PEOPLE = ['Nguyễn Văn An', 'Trần Thị Bình', 'Lê Hoàng Cường', 'Phạm Minh Đức', 'Võ Thị Hạnh', 'Đặng Quốc Khánh'] as const;
const SUPPLIERS = [
  'Công ty CP Thiết bị điện Hà Nội',
  'Công ty TNHH Điện lực Sài Gòn',
  'Công ty CP Kỹ thuật điện Miền Nam',
  'Công ty TNHH Vật tư điện Tân Phát',
  'Công ty CP Thương mại Điện máy Đại Thành',
  'Công ty TNHH Thiết bị công nghiệp Bình An',
  'Công ty CP Cơ điện Thủ Đức',
  'Công ty TNHH Năng lượng Hoàng Gia',
] as const;
const CUSTOMERS = [
  'Công ty CP Xây lắp điện Phương Nam',
  'Công ty TNHH Năng lượng Thiên Phú',
  'Điện lực Bình Thuận',
  'Công ty CP Điện gió Gia Lai',
  'Tổng công ty Xây dựng Miền Trung',
  'Công ty TNHH MTV Điện lực Long An',
] as const;
const PROJECTS = ['Dự án lưới điện 22kV Bình Thuận', 'Dự án điện mặt trời mái nhà KCN Long Hậu', 'Dự án cải tạo TBA 110kV Savina', 'Dự án đường dây 22kV Đắk Nông'] as const;
const DEPARTMENTS = ['Phòng Kỹ thuật', 'Phòng Vận hành', 'Đội thi công số 1', 'Đội bảo trì'] as const;

const WAREHOUSE_SEEDS = [
  { code: 'KHO-1', name: 'Kho chính', location: 'Tầng trệt, nhà xưởng A, KCN Savina', levels: ['Khu', 'Kệ', 'Ngăn'] },
  { code: 'KHO-2', name: 'Kho bảo hành', location: 'Nhà xưởng A, khu cách ly hàng bảo hành', levels: ['Khu', 'Kệ'] },
  { code: 'KHO-3', name: 'Kho khác', location: 'Nhà kho phụ phía sau văn phòng', levels: [] as string[] },
  { code: 'KHO-4', name: 'Kho công trường', location: 'Công trường TBA 110kV Savina', levels: ['Khu', 'Ngăn'] },
] as const;

interface Family {
  prefix: string;
  name: string;
  variants: readonly string[];
  unit: 'Cái' | 'Bộ' | 'Gói' | 'Mét' | 'Kg';
  category: MaterialCategory;
  tracking: MaterialTrackingMode;
  price: readonly [number, number];
  min: readonly [number, number];
  group: string;
  makers: readonly string[];
  /** Có hạn dùng (lô). */
  expiry?: boolean;
  warrantyMonths?: number;
  /** Hay nằm ở kho công trường. */
  site?: boolean;
}

const FAMILIES: readonly Family[] = [
  { prefix: 'CAP-TT', name: 'Cáp trung thế Cu/XLPE/PVC/DSTA 24kV', variants: ['3x70mm²', '3x95mm²', '3x120mm²', '3x150mm²', '3x185mm²', '3x240mm²'], unit: 'Mét', category: 'CONSUMABLE', tracking: 'LOT', price: [650_000, 1_800_000], min: [300, 1200], group: 'Cáp điện', makers: ['LS Cable', 'Cadivi', 'Trần Phú'], site: true },
  { prefix: 'CAP-HT', name: 'Cáp hạ thế CVV', variants: ['4x10mm²', '4x16mm²', '4x25mm²', '4x35mm²', '4x50mm²', '4x70mm²', '4x95mm²'], unit: 'Mét', category: 'CONSUMABLE', tracking: 'NONE', price: [80_000, 600_000], min: [200, 800], group: 'Cáp điện', makers: ['Cadivi', 'Trần Phú'], site: true },
  { prefix: 'CAP-DK', name: 'Cáp điều khiển DVV', variants: ['4x1.5mm²', '7x1.5mm²', '10x1.5mm²', '14x1.5mm²', '19x1.5mm²', '24x1.5mm²'], unit: 'Mét', category: 'CONSUMABLE', tracking: 'NONE', price: [18_000, 95_000], min: [200, 600], group: 'Cáp điện', makers: ['Cadivi', 'Thibidi'] },
  { prefix: 'DAY-AC', name: 'Dây nhôm lõi thép', variants: ['AC-50', 'AC-70', 'AC-95', 'AC-120', 'AC-150', 'AC-185'], unit: 'Kg', category: 'CONSUMABLE', tracking: 'NONE', price: [62_000, 78_000], min: [300, 900], group: 'Dây dẫn', makers: ['Thibidi', 'Cadivi'], site: true },
  { prefix: 'DC-24', name: 'Đầu cáp co nguội 24kV', variants: ['3x70', '3x120', '3x185', '3x240'], unit: 'Bộ', category: 'SPARE_PART', tracking: 'NONE', price: [1_800_000, 4_600_000], min: [4, 12], group: 'Phụ kiện cáp', makers: ['3M', 'Raychem'] },
  { prefix: 'HN-24', name: 'Hộp nối cáp trung thế 24kV', variants: ['3x70', '3x120', '3x185', '3x240'], unit: 'Bộ', category: 'SPARE_PART', tracking: 'NONE', price: [2_400_000, 6_200_000], min: [3, 10], group: 'Phụ kiện cáp', makers: ['3M', 'Raychem'] },
  { prefix: 'DCOT', name: 'Đầu cốt đồng ép', variants: ['M10', 'M16', 'M25', 'M35', 'M50', 'M70', 'M95', 'M120'], unit: 'Cái', category: 'CONSUMABLE', tracking: 'NONE', price: [3_500, 38_000], min: [60, 300], group: 'Phụ kiện cáp', makers: ['Nam Phát', 'Hòa Phát'] },
  { prefix: 'KEP', name: 'Kẹp xiết cáp', variants: ['D16', 'D25', 'D35', 'D50'], unit: 'Cái', category: 'CONSUMABLE', tracking: 'NONE', price: [12_000, 55_000], min: [40, 200], group: 'Phụ kiện cáp', makers: ['Nam Phát'] },
  { prefix: 'BL', name: 'Bulông mạ kẽm nhúng nóng (gói 50 bộ)', variants: ['M12x60', 'M12x80', 'M16x80', 'M16x100', 'M20x100', 'M20x120'], unit: 'Gói', category: 'CONSUMABLE', tracking: 'NONE', price: [180_000, 640_000], min: [10, 40], group: 'Phụ kiện thép', makers: ['Hòa Phát', 'Nam Phát'], site: true },
  { prefix: 'BK', name: 'Băng keo cách điện (gói 10 cuộn)', variants: ['điện lực 19mm', 'cao su non 24kV', 'chống cháy 50mm'], unit: 'Gói', category: 'CONSUMABLE', tracking: 'NONE', price: [95_000, 420_000], min: [10, 30], group: 'Vật tư tiêu hao', makers: ['3M', 'Nitto'] },
  { prefix: 'MC-24', name: 'Máy cắt chân không 24kV', variants: ['630A 25kA', '1250A 25kA', '630A 31.5kA', '1250A 31.5kA'], unit: 'Bộ', category: 'ROTABLE', tracking: 'SERIAL', price: [90_000_000, 220_000_000], min: [1, 3], group: 'Thiết bị 22kV', makers: ['ABB', 'Schneider Electric', 'Siemens'], warrantyMonths: 24 },
  { prefix: 'DCL-24', name: 'Dao cách ly 24kV', variants: ['630A 1 pha', '630A 3 pha', '1250A 3 pha', '630A có tiếp địa'], unit: 'Bộ', category: 'SPARE_PART', tracking: 'NONE', price: [8_500_000, 28_000_000], min: [2, 8], group: 'Thiết bị 22kV', makers: ['Hyundai Electric', 'EMIC', 'Siemens'], warrantyMonths: 12 },
  { prefix: 'FCO', name: 'Cầu chì tự rơi FCO 24kV', variants: ['100A', '200A', '100A polymer'], unit: 'Cái', category: 'SPARE_PART', tracking: 'NONE', price: [680_000, 1_650_000], min: [10, 30], group: 'Thiết bị 22kV', makers: ['EMIC', 'Chint'] },
  { prefix: 'SI', name: 'Cầu chì ống SI 24kV', variants: ['16A', '25A', '40A', '63A', '100A'], unit: 'Cái', category: 'CONSUMABLE', tracking: 'NONE', price: [210_000, 540_000], min: [15, 50], group: 'Thiết bị 22kV', makers: ['EMIC', 'Siemens'] },
  { prefix: 'CSV', name: 'Chống sét van ZnO', variants: ['18kV 10kA', '24kV 10kA', '0.4kV 5kA', '12kV 5kA'], unit: 'Cái', category: 'SPARE_PART', tracking: 'NONE', price: [450_000, 2_900_000], min: [6, 20], group: 'Thiết bị 22kV', makers: ['Siemens', 'Hitachi Energy'] },
  { prefix: 'SU', name: 'Sứ đứng cách điện', variants: ['PIN 24kV', 'polymer 24kV', 'thủy tinh VHD-24'], unit: 'Cái', category: 'CONSUMABLE', tracking: 'NONE', price: [120_000, 380_000], min: [30, 120], group: 'Thiết bị 22kV', makers: ['Minh Long', 'EMIC'], site: true },
  { prefix: 'CHS', name: 'Chuỗi sứ cách điện polymer 24kV', variants: ['néo 70kN', 'néo 120kN', 'đỡ 70kN'], unit: 'Bộ', category: 'CONSUMABLE', tracking: 'NONE', price: [380_000, 920_000], min: [20, 80], group: 'Thiết bị 22kV', makers: ['Minh Long', 'EMIC'], site: true },
  { prefix: 'BI-24', name: 'Máy biến dòng đo lường 24kV', variants: ['100/5A', '200/5A', '300/5A', '400/5A', '600/5A'], unit: 'Cái', category: 'ROTABLE', tracking: 'SERIAL', price: [6_800_000, 14_500_000], min: [2, 6], group: 'Thiết bị 22kV', makers: ['EMIC', 'Siemens'], warrantyMonths: 24 },
  { prefix: 'BU-24', name: 'Máy biến điện áp 24kV', variants: ['22/0.11kV 100VA', '22/0.11kV 200VA', '22/√3 - 0.11/√3kV'], unit: 'Cái', category: 'ROTABLE', tracking: 'SERIAL', price: [9_500_000, 21_000_000], min: [1, 4], group: 'Thiết bị 22kV', makers: ['EMIC', 'Siemens'], warrantyMonths: 24 },
  { prefix: 'RL', name: 'Rơ le bảo vệ số', variants: ['quá dòng 50/51', 'khoảng cách 21', 'so lệch 87T', 'điện áp 27/59', 'tần số 81'], unit: 'Cái', category: 'ROTABLE', tracking: 'SERIAL', price: [12_000_000, 85_000_000], min: [1, 3], group: 'Bảo vệ - đo lường', makers: ['ABB', 'Siemens', 'Schneider Electric'], warrantyMonths: 36 },
  { prefix: 'MBA', name: 'Máy biến áp phân phối 22/0.4kV', variants: ['100kVA', '160kVA', '250kVA', '400kVA', '630kVA', '1000kVA'], unit: 'Cái', category: 'ROTABLE', tracking: 'SERIAL', price: [95_000_000, 520_000_000], min: [1, 2], group: 'Máy biến áp', makers: ['EEMC', 'Thibidi', 'ABB'], warrantyMonths: 24 },
  { prefix: 'RMU', name: 'Tủ trung thế RMU 24kV', variants: ['3 ngăn', '4 ngăn', '5 ngăn'], unit: 'Bộ', category: 'ROTABLE', tracking: 'SERIAL', price: [280_000_000, 650_000_000], min: [1, 2], group: 'Thiết bị 22kV', makers: ['Schneider Electric', 'ABB'], warrantyMonths: 24 },
  { prefix: 'MCCB', name: 'Aptomat khối MCCB', variants: ['100A 3P', '160A 3P', '250A 3P', '400A 3P', '630A 3P', '800A 3P'], unit: 'Cái', category: 'SPARE_PART', tracking: 'NONE', price: [1_400_000, 14_500_000], min: [3, 10], group: 'Thiết bị hạ thế', makers: ['Schneider Electric', 'ABB', 'Chint'] },
  { prefix: 'CTT', name: 'Contactor', variants: ['25A', '40A', '65A', '95A', '150A'], unit: 'Cái', category: 'SPARE_PART', tracking: 'NONE', price: [520_000, 4_800_000], min: [4, 12], group: 'Thiết bị hạ thế', makers: ['Schneider Electric', 'Chint'] },
  { prefix: 'RTG', name: 'Rơ le trung gian', variants: ['8 chân 24VDC', '11 chân 220VAC', '14 chân 24VDC'], unit: 'Cái', category: 'CONSUMABLE', tracking: 'NONE', price: [65_000, 180_000], min: [20, 60], group: 'Thiết bị hạ thế', makers: ['Omron', 'Chint'] },
  { prefix: 'INV', name: 'Biến tần', variants: ['Fimer PVS-100', 'ABB ACS580 55kW', 'ABB ACS580 110kW'], unit: 'Bộ', category: 'ROTABLE', tracking: 'SERIAL', price: [95_000_000, 260_000_000], min: [1, 3], group: 'Điện mặt trời', makers: ['Fimer', 'ABB'], warrantyMonths: 60 },
  { prefix: 'PV', name: 'Tấm pin mặt trời', variants: ['550W mono PERC', '590W mono N-type'], unit: 'Cái', category: 'SPARE_PART', tracking: 'NONE', price: [2_600_000, 3_200_000], min: [40, 120], group: 'Điện mặt trời', makers: ['Jinko', 'Trina'], warrantyMonths: 144, site: true },
  { prefix: 'AQ', name: 'Ắc quy khô', variants: ['12V 100Ah', '12V 200Ah', '48V 100Ah'], unit: 'Cái', category: 'SPARE_PART', tracking: 'LOT', price: [2_800_000, 11_500_000], min: [4, 16], group: 'Nguồn một chiều', makers: ['GS', 'Vision'], expiry: true, warrantyMonths: 24 },
  { prefix: 'DMB', name: 'Dầu máy biến áp', variants: ['Shell Diala S4 ZX-I (phuy 200kg)', 'Nynas Nytro 10XN (phuy 200kg)'], unit: 'Kg', category: 'CONSUMABLE', tracking: 'LOT', price: [52_000, 68_000], min: [400, 1200], group: 'Dầu - hóa chất', makers: ['Shell', 'Nynas'], expiry: true },
  { prefix: 'MO', name: 'Mỡ, dầu bôi trơn', variants: ['mỡ chịu nhiệt EP2', 'dầu thủy lực HLP 46'], unit: 'Kg', category: 'CONSUMABLE', tracking: 'LOT', price: [85_000, 120_000], min: [30, 120], group: 'Dầu - hóa chất', makers: ['Shell', 'Castrol'], expiry: true },
  { prefix: 'SG', name: 'Silica gel hút ẩm máy biến áp', variants: ['gói 1kg', 'gói 5kg'], unit: 'Gói', category: 'CONSUMABLE', tracking: 'LOT', price: [75_000, 290_000], min: [20, 60], group: 'Dầu - hóa chất', makers: ['Tân Á'], expiry: true },
  { prefix: 'GT', name: 'Găng tay cách điện', variants: ['24kV class 2', '1kV class 0'], unit: 'Bộ', category: 'TOOL', tracking: 'SERIAL', price: [1_800_000, 3_400_000], min: [4, 10], group: 'Bảo hộ an toàn', makers: ['Salisbury', 'Honeywell'] },
  { prefix: 'UG', name: 'Ủng cách điện', variants: ['24kV', 'class 0 1kV'], unit: 'Bộ', category: 'TOOL', tracking: 'SERIAL', price: [950_000, 2_100_000], min: [4, 10], group: 'Bảo hộ an toàn', makers: ['Honeywell', 'Bata'] },
  { prefix: 'SAO', name: 'Dụng cụ thao tác điện', variants: ['sào cách điện 24kV', 'bút thử điện 22kV'], unit: 'Bộ', category: 'TOOL', tracking: 'SERIAL', price: [1_200_000, 5_600_000], min: [2, 6], group: 'Bảo hộ an toàn', makers: ['Fluke', 'Hioki'] },
  { prefix: 'DO', name: 'Thiết bị đo kiểm', variants: ['megohm kế 5kV', 'ampe kìm True RMS', 'đồng hồ vạn năng số', 'camera nhiệt FLIR'], unit: 'Cái', category: 'TOOL', tracking: 'SERIAL', price: [3_500_000, 68_000_000], min: [1, 4], group: 'Thiết bị đo kiểm', makers: ['Fluke', 'Hioki', 'FLIR'], warrantyMonths: 12 },
  { prefix: 'XD', name: 'Xà đỡ thép mạ kẽm', variants: ['XD-1.2m', 'XD-2.0m', 'XD-2.4m', 'xà đỡ máy biến áp'], unit: 'Cái', category: 'CONSUMABLE', tracking: 'NONE', price: [420_000, 2_600_000], min: [10, 40], group: 'Phụ kiện thép', makers: ['Hòa Phát', 'Nam Phát'], site: true },
  { prefix: 'ONG', name: 'Ống luồn và máng cáp', variants: ['ống PVC D90', 'ống HDPE D110', 'máng cáp 200x100', 'thang cáp 300'], unit: 'Mét', category: 'CONSUMABLE', tracking: 'NONE', price: [28_000, 210_000], min: [100, 500], group: 'Phụ kiện thép', makers: ['Bình Minh', 'Hòa Phát'], site: true },
  { prefix: 'TD', name: 'Vật tư tiếp địa', variants: ['cọc tiếp địa D16 L2.4m', 'dây đồng trần M50', 'hóa chất hàn hóa nhiệt (gói 25 mẻ)'], unit: 'Cái', category: 'CONSUMABLE', tracking: 'NONE', price: [95_000, 1_650_000], min: [20, 80], group: 'Tiếp địa - chống sét', makers: ['Nam Phát'], site: true },
  { prefix: 'NHAN', name: 'Biển báo và nhãn nhận dạng', variants: ['biển cảnh báo nguy hiểm (gói 10)', 'nhãn đánh dấu cáp (gói 100)', 'đai thít cáp 300mm (gói 100)'], unit: 'Gói', category: 'CONSUMABLE', tracking: 'NONE', price: [60_000, 240_000], min: [10, 40], group: 'Vật tư tiêu hao', makers: ['Tân Á'] },
  { prefix: 'DCS', name: 'Vật tư điện mặt trời', variants: ['dây DC solar 4mm²', 'đầu nối MC4 (gói 20 cặp)'], unit: 'Mét', category: 'CONSUMABLE', tracking: 'NONE', price: [14_000, 420_000], min: [200, 800], group: 'Điện mặt trời', makers: ['Cadivi', 'Staubli'], site: true },
  { prefix: 'SCD', name: 'Thiết bị mạng SCADA', variants: ['switch công nghiệp 8 cổng', 'gateway Modbus-IEC 104'], unit: 'Cái', category: 'ROTABLE', tracking: 'SERIAL', price: [6_800_000, 24_000_000], min: [1, 4], group: 'Điều khiển - giám sát', makers: ['Moxa', 'Advantech'], warrantyMonths: 36 },
];

const SERVICES = [
  { code: 'DV-TN-MBA', name: 'Dịch vụ thí nghiệm máy biến áp', price: 12_000_000 },
  { code: 'DV-LD-TBA', name: 'Dịch vụ lắp đặt trạm biến áp', price: 45_000_000 },
  { code: 'DV-BT-DK', name: 'Dịch vụ bảo trì định kỳ thiết bị 22kV', price: 8_500_000 },
] as const;

// ---------------------------------------------------------------- Bộ nhớ dữ liệu mẫu

interface Cell {
  wh: Warehouse;
  mat: Material;
  family?: Family;
  low: boolean;
  avail: number;
  reserved: number;
  blocked: number;
  row?: Mut<MaterialInventory>;
  lots: Mut<Lot>[];
  serials: Mut<SerialTracking>[];
}

interface RequestPlan {
  reservation: Mut<Reservation>;
  lines: { cell: Cell; quantity: number }[];
  warehouse: string;
  sourceType: string;
  sourceId: string;
  warranty: boolean;
}

export interface DemoStore {
  now: Date;
  warehouses: Mut<Warehouse>[];
  materials: Mut<Material>[];
  assets: Mut<Asset>[];
  stock: Mut<MaterialInventory>[];
  lots: Mut<Lot>[];
  serials: Mut<SerialTracking>[];
  reservations: Mut<Reservation>[];
  documents: Mut<StockDocument>[];
  transactions: Mut<InventoryTransaction>[];
  stocktakes: Mut<StocktakeSession>[];
  stocktakeLines: Map<string, StocktakeLine[]>;
  locations: MaterialStorageLocation[];
  custody: Mut<Material>[];
  installations: InstalledMaterial[];
  requisitions: RequisitionListItem[];
  employees: AuditorCandidate[];
  tests: AssetTestRecord[];
  settings: InventorySettingsSnapshot;
  families: Map<string, Family>;
  cells: Cell[];
  allowSelfApproval: boolean;
  matByCode: Map<string, Mut<Material>>;
  matById: Map<string, Mut<Material>>;
  whByCode: Map<string, Mut<Warehouse>>;
  whById: Map<string, Mut<Warehouse>>;
  rowByKey: Map<string, Mut<MaterialInventory>>;
  usedCodes: Set<string>;
  lotCounter: Map<string, number>;
  serialCounter: number;
}

let store: DemoStore | undefined;

const SETTING_VERSION = 1;

function buildSettings(now: Date): InventorySettingsSnapshot {
  const at = ago(now, 30).toISOString();
  const entry = <K extends string, V>(key: K, value: V) => ({ key, value, version: SETTING_VERSION, updatedAt: at });
  const catalog = (usageStates: string[]) => ({
    enabledAttributes: [] as string[],
    enabledStatuses: [] as string[],
    usageStates,
    types: [] as string[],
    priceFieldsEnabled: true,
    warrantyFieldsEnabled: true,
  });
  return {
    'dashboard.cards': entry('dashboard.cards', { cardIds: [] as string[] }),
    'catalog.material': entry('catalog.material', catalog(['Trong kho', 'Đang vận hành', 'Mượn thí nghiệm', 'Gửi đi sửa'])),
    'catalog.asset': entry('catalog.asset', catalog(['Đang vận hành', 'Dự phòng', 'Mượn thí nghiệm', 'Gửi đi sửa'])),
    'catalog.unit': entry('catalog.unit', { units: ['Cái', 'Chiếc', 'Bộ', 'Mét', 'Kg', 'Lít', 'Đôi', 'Hộp', 'Thùng', 'Cuộn', 'Gói'], serviceUnits: ['Gói', 'Hệ thống', 'Bộ', 'Máy', 'Tổ máy', 'Nhà máy', 'Mẫu', 'Điểm đo', 'Vị trí'] }),
    'numbering.material': entry('numbering.material', { goods: { template: 'HH_{SO:4}' }, service: { template: 'DV_{SO:3}' } }),
    'catalog.trade': entry('catalog.trade', {
      goodsCategories: [...new Set(FAMILIES.map((family) => family.group))],
      serviceCategories: ['Dịch vụ kỹ thuật'],
      usageModes: ['Chỉ bán', 'Có thể bán và quà tặng', 'Chỉ tặng', 'Đi kèm combo', 'Chỉ dùng nội bộ'],
    }),
    'catalog.supplier': entry('catalog.supplier', { suppliers: [...SUPPLIERS] }),
    'supplier.input': entry('supplier.input', { mode: 'CATALOG_OR_FREE' as const }),
    'documents.approval': entry('documents.approval', { allowSelfApproval: false, mode: 'FIXED_APPROVER' as const, overrides: {}, approvers: {} }),
    'purchase.approval': entry('purchase.approval', { mode: 'NOT_APPLICABLE' as const, requirement: 'ANY' as const, allowSelfApproval: false, userIds: [] as string[] }),
    'proposal.approval': entry('proposal.approval', { mode: 'NOT_APPLICABLE' as const, requirement: 'ANY' as const, allowSelfApproval: false, userIds: [] as string[] }),
    'purchase.rules': entry('purchase.rules', { requireApprovedProposal: false }),
    'notifications.recipients': entry('notifications.recipients', { routes: {} }),
    'costing.method': entry('costing.method', { method: 'MOVING_AVERAGE' as const }),
    'warehouse.location.levels': entry('warehouse.location.levels', { levels: ['Khu', 'Kệ', 'Ngăn'] }),
    'tracking.defaultByCategory': entry('tracking.defaultByCategory', { SPARE_PART: 'NONE' as const, CONSUMABLE: 'NONE' as const, TOOL: 'SERIAL' as const, ROTABLE: 'SERIAL' as const }),
  } as InventorySettingsSnapshot;
}

function codePrefix(docType: StockDocumentType): string {
  if (docType === 'TRANSFER') return 'PC';
  if (docType === 'ADJUSTMENT') return 'PDC';
  return docType.startsWith('RECEIPT_') ? 'PN' : 'PX';
}

/** Quy tắc duyệt: nhập khác, xuất khác, điều chỉnh luôn; nhập mua, xuất dự án khi không có chứng từ nguồn. */
export function demoRequiresApproval(docType: StockDocumentType, sourceId?: string): boolean {
  if (docType === 'RECEIPT_OTHER' || docType === 'ISSUE_OTHER' || docType === 'ADJUSTMENT') return true;
  return (docType === 'RECEIPT_PURCHASE' || docType === 'ISSUE_PROJECT') && !sourceId?.trim();
}

const isReceipt = (docType: StockDocumentType) => docType.startsWith('RECEIPT_');
const isIssue = (docType: StockDocumentType) => docType.startsWith('ISSUE_');

function directionOf(docType: StockDocumentType, chosen?: 'IN' | 'OUT'): 'IN' | 'OUT' {
  if (docType === 'ADJUSTMENT') return chosen ?? 'IN';
  return isReceipt(docType) ? 'IN' : 'OUT';
}

// ---------------------------------------------------------------- Tiện ích dùng chung cho dữ liệu và thao tác

const key = (warehouseId: string, materialId: string) => `${warehouseId}|${materialId}`;
const trackingOf = (material: Pick<Material, 'trackingMode' | 'isSerialized'>): MaterialTrackingMode =>
  material.trackingMode ?? (material.isSerialized ? 'SERIAL' : 'NONE');
const roundTo = (value: number, step: number) => Math.max(step, Math.round(value / step) * step);
const priceStep = (value: number) => (value >= 5_000_000 ? 100_000 : value >= 500_000 ? 10_000 : value >= 50_000 ? 1_000 : 500);

function shuffle<T>(list: readonly T[]): T[] {
  const copy = [...list];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(rand() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

/** Số lượng hợp lý cho một dòng theo đơn vị tính, không vượt `cap`. */
function qtyFor(material: Pick<Material, 'unit' | 'trackingMode' | 'isSerialized'>, cap: number): number {
  let quantity = material.unit === 'Mét' ? int(10, 150) : material.unit === 'Kg' ? int(2, 25) : int(1, 6);
  if (trackingOf(material) === 'SERIAL') quantity = Math.min(quantity, 3);
  return Math.max(1, Math.min(quantity, Math.floor(cap)));
}

function makeLine(
  st: DemoStore,
  lineNo: number,
  material: Mut<Material>,
  quantity: number,
  direction: 'IN' | 'OUT',
  unitCost: number,
  extra: Partial<Mut<StockDocumentLine>> = {},
): Mut<StockDocumentLine> {
  void st;
  return {
    id: uuid(),
    lineNo,
    materialId: material.id,
    materialCode: material.code,
    materialName: material.name,
    unit: material.unit,
    quantity,
    direction,
    unitCost,
    costAmount: round2(quantity * unitCost),
    ...extra,
  };
}

function avgCostOf(st: DemoStore, warehouseId: string, material: Pick<Material, 'id' | 'purchasePrice'>): number {
  return st.rowByKey.get(key(warehouseId, material.id))?.avgCost ?? material.purchasePrice ?? 0;
}

// ---------------------------------------------------------------- Dựng dữ liệu

function build(now: Date): DemoStore {
  seq = 0;
  rand = mulberry32(20261129);
  const stamp = (date: Date) => date.toISOString();
  const clamp = (date: Date) => (date.getTime() > now.getTime() ? new Date(now.getTime() - 60_000) : date);

  const st: DemoStore = {
    now,
    warehouses: [],
    materials: [],
    assets: [],
    stock: [],
    lots: [],
    serials: [],
    reservations: [],
    documents: [],
    transactions: [],
    stocktakes: [],
    stocktakeLines: new Map(),
    locations: [],
    custody: [],
    installations: [],
    requisitions: [],
    employees: [],
    tests: [],
    settings: buildSettings(now),
    families: new Map(),
    cells: [],
    allowSelfApproval: false,
    matByCode: new Map(),
    matById: new Map(),
    whByCode: new Map(),
    whById: new Map(),
    rowByKey: new Map(),
    usedCodes: new Set(),
    lotCounter: new Map(),
    serialCounter: 0,
  };

  // ---- Kho
  for (const seed of WAREHOUSE_SEEDS) {
    const warehouse: Mut<Warehouse> = { id: uuid(), code: seed.code, name: seed.name, type: 'PHYSICAL', location: seed.location, locationLevels: [...seed.levels], isActive: true };
    st.warehouses.push(warehouse);
    st.whByCode.set(warehouse.code, warehouse);
    st.whById.set(warehouse.id, warehouse);
  }

  // ---- Mã vật tư (khoảng 150 mã, một phần ngừng dùng, kèm 3 dịch vụ)
  for (const family of FAMILIES) {
    family.variants.forEach((variant, index) => {
      const code = `${family.prefix}-${pad(index + 1)}`;
      const t = family.variants.length > 1 ? index / (family.variants.length - 1) : 0.5;
      const rawPrice = family.price[0] + (family.price[1] - family.price[0]) * t * between(0.92, 1.08);
      const price = roundTo(rawPrice, priceStep(rawPrice));
      const rawMin = family.min[0] + (family.min[1] - family.min[0]) * between(0.3, 1) * (0.4 + t * 0.6);
      const minStock = Math.max(1, family.unit === 'Mét' || family.unit === 'Kg' ? roundTo(rawMin, 10) : Math.round(rawMin));
      const sale = roundTo(price * between(1.15, 1.35), priceStep(price));
      const material: Mut<Material> = {
        id: uuid(),
        code,
        name: `${family.name} ${variant}`,
        category: family.category,
        unit: family.unit,
        minStock,
        maxStock: minStock * 5,
        isSerialized: family.tracking === 'SERIAL',
        trackingMode: family.tracking,
        barcode: `893${String(100_000_000 + st.materials.length * 37).padStart(9, '0')}`,
        manufacturer: pick(family.makers),
        supplier: pick(SUPPLIERS),
        purchasePrice: price,
        currency: 'VND',
        isActive: !chance(0.065),
        kind: 'STOCK',
        warrantyMonths: family.warrantyMonths,
        tradeMode: pick(['Chỉ bán', 'Có thể bán và quà tặng', 'Chỉ dùng nội bộ', 'Đi kèm combo']),
        salePrice: sale,
        vatRate: chance(0.8) ? 10 : 8,
        tradeCategory: family.group,
        description: `${family.group}, hàng chính hãng, có chứng nhận xuất xưởng (CO/CQ).`,
        createdAt: stamp(ago(now, int(60, 700))),
        createdBy: pick(PEOPLE),
      };
      st.materials.push(material);
      st.families.set(code, family);
    });
  }
  for (const service of SERVICES) {
    st.materials.push({
      id: uuid(),
      code: service.code,
      name: service.name,
      category: 'CONSUMABLE',
      unit: 'Gói',
      minStock: 0,
      maxStock: 0,
      isSerialized: false,
      trackingMode: 'NONE',
      purchasePrice: undefined,
      currency: 'VND',
      isActive: true,
      kind: 'SERVICE',
      tradeMode: 'Chỉ bán',
      salePrice: service.price,
      vatRate: 10,
      tradeCategory: 'Dịch vụ kỹ thuật',
      createdAt: stamp(ago(now, int(100, 500))),
      createdBy: pick(PEOPLE),
    });
  }
  for (const material of st.materials) {
    st.matByCode.set(material.code, material);
    st.matById.set(material.id, material);
  }

  // ---- Ô tồn: (kho, mã vật tư). Khoảng 13,5% dòng dưới mức tối thiểu (khả dụng < tồn tối thiểu).
  for (const material of st.materials) {
    const family = st.families.get(material.code);
    if (!family || material.kind !== 'STOCK' || !material.isActive) continue;
    const serial = trackingOf(material) === 'SERIAL';
    const odds: Record<string, number> = {
      'KHO-1': serial ? 0.7 : 0.84,
      'KHO-2': serial || material.category === 'ROTABLE' ? 0.42 : 0.08,
      'KHO-3': 0.16,
      'KHO-4': family.site ? 0.45 : 0.06,
    };
    for (const warehouse of st.warehouses) {
      if (!chance(odds[warehouse.code])) continue;
      st.cells.push({ wh: warehouse, mat: material, family, low: false, avail: 0, reserved: 0, blocked: 0, lots: [], serials: [] });
    }
  }
  // Đúng 13,5% ô nằm dưới mức tối thiểu (chọn ngẫu nhiên nhưng cố định theo hạt giống), phần còn lại đủ hàng.
  const lowCells = new Set(shuffle(st.cells).slice(0, Math.round(st.cells.length * 0.135)));
  for (const cell of st.cells) {
    const min = Math.max(cell.mat.minStock, 1);
    const serial = trackingOf(cell.mat) === 'SERIAL';
    cell.low = lowCells.has(cell);
    cell.avail = cell.low ? Math.floor(min * between(0.05, 0.85)) : Math.ceil(min * between(1.15, 4));
    if (!cell.low && trackingOf(cell.mat) === 'LOT' && cell.avail >= 4 && chance(0.12)) cell.blocked = Math.max(1, Math.floor(cell.avail * 0.15));
    if (!cell.low && serial && cell.avail >= 2 && chance(0.1)) cell.blocked = 1;
  }
  const cellsAt = (code: string) => st.cells.filter((cell) => cell.wh.code === code);

  // ---- Giữ hàng. 12 yêu cầu xuất từ đơn bán (mỗi yêu cầu một phiếu giữ hàng RESERVED), rồi các giữ hàng khác.
  const requestPlans: RequestPlan[] = [];
  const usedByPlan = new Set<Cell>();
  const reservationItem = (reservationId: string, cell: Cell, reserved: number, issued = 0): ReservationItem => ({
    id: uuid(),
    reservationId,
    warehouseId: cell.wh.id,
    materialId: cell.mat.id,
    quantityReserved: reserved,
    quantityIssued: issued,
  });
  const reservationCode = (createdAt: Date) => `RES-${createdAt.getTime()}-${hex(8)}`;
  for (let index = 0; index < 12; index += 1) {
    const warranty = index >= 10;
    const warehouse = warranty ? 'KHO-2' : 'KHO-1';
    const sourceType = warranty ? 'crm_warranty' : index % 2 === 0 ? 'crm_delivery' : 'crm_sales_order';
    const sourceId = uuid();
    const candidates = shuffle(cellsAt(warehouse).filter((cell) => !cell.low && cell.avail >= (warranty ? 2 : 3) && !usedByPlan.has(cell)));
    const chosen = candidates.slice(0, warranty ? 1 : int(1, 3));
    const createdAt = clamp(ago(now, int(0, 7), int(8, 16), int(0, 59)));
    const reservationId = uuid();
    const lines = chosen.map((cell) => {
      usedByPlan.add(cell);
      const quantity = warranty ? 1 : qtyFor(cell.mat, cell.avail * 0.6);
      cell.reserved += quantity;
      return { cell, quantity };
    });
    const reservation: Mut<Reservation> = {
      id: reservationId,
      reservationCode: reservationCode(createdAt),
      referenceType: sourceType,
      referenceId: sourceId,
      status: 'RESERVED',
      expiresAt: stamp(new Date(now.getTime() + int(5, 30) * DAY_MS)),
      createdBy: SALES_DEPARTMENT,
      createdAt: stamp(createdAt),
      sourceType,
      sourceId,
      idempotencyKey: `crm:${sourceType}:${sourceId}`,
      items: lines.map((line) => reservationItem(reservationId, line.cell, line.quantity)),
    };
    st.reservations.push(reservation);
    requestPlans.push({ reservation, lines, warehouse, sourceType, sourceId, warranty });
  }
  const otherStatuses: ReservationStatus[] = [
    'RESERVED', 'RESERVED', 'RESERVED', 'RESERVED', 'RESERVED', 'RESERVED',
    'PARTIALLY_ISSUED', 'PARTIALLY_ISSUED', 'PARTIALLY_ISSUED',
    'PENDING',
    'COMPLETED', 'COMPLETED', 'COMPLETED',
    'CANCELLED', 'CANCELLED',
    'EXPIRED',
  ];
  const otherSources = ['crm_sales_order', 'crm_sales_order', 'crm_sales_order', 'maintenance', 'procedure', 'crm_sales_order'];
  otherStatuses.forEach((status, index) => {
    const live = status === 'RESERVED' || status === 'PARTIALLY_ISSUED';
    const pool = shuffle(st.cells.filter((cell) => ['KHO-1', 'KHO-2', 'KHO-4'].includes(cell.wh.code) && (live ? !cell.low && cell.avail >= 3 && !usedByPlan.has(cell) : true)));
    const chosen = pool.slice(0, int(1, 2));
    const createdAt = clamp(ago(now, status === 'COMPLETED' || status === 'CANCELLED' || status === 'EXPIRED' ? int(10, 60) : int(1, 12), int(8, 16), int(0, 59)));
    const reservationId = uuid();
    const sourceType = otherSources[index % otherSources.length];
    const sourceId = uuid();
    const items = chosen.map((cell) => {
      const quantity = qtyFor(cell.mat, live ? cell.avail * 0.6 : 30);
      if (live) {
        usedByPlan.add(cell);
        cell.reserved += quantity;
        if (status === 'PARTIALLY_ISSUED') {
          const issued = Math.max(1, Math.floor(quantity * 0.4));
          return reservationItem(reservationId, cell, quantity + issued, issued);
        }
      }
      return reservationItem(reservationId, cell, quantity, status === 'COMPLETED' ? quantity : 0);
    });
    st.reservations.push({
      id: reservationId,
      reservationCode: reservationCode(createdAt),
      referenceType: sourceType,
      referenceId: sourceId,
      status,
      expiresAt: stamp(status === 'EXPIRED' ? ago(now, int(1, 9)) : new Date(now.getTime() + int(3, 25) * DAY_MS)),
      createdBy: sourceType === 'crm_sales_order' ? SALES_DEPARTMENT : pick(PEOPLE),
      createdAt: stamp(createdAt),
      sourceType,
      sourceId,
      idempotencyKey: `${sourceType}:${sourceId}`,
      items,
    });
  });

  // ---- Chốt dòng tồn, lô và serial của từng ô
  const makeLots = (cell: Cell, total: number) => {
    const good = total - cell.blocked;
    const parts: { quantity: number; blocked: boolean }[] = [];
    if (cell.blocked > 0) parts.push({ quantity: cell.blocked, blocked: true });
    if (good > 0) {
      const count = good <= 2 ? 1 : int(1, Math.min(3, good));
      let rest = good;
      for (let index = 0; index < count; index += 1) {
        const quantity = index === count - 1 ? rest : Math.max(1, Math.floor(rest * between(0.3, 0.6)));
        parts.push({ quantity, blocked: false });
        rest -= quantity;
      }
    }
    let reservedLeft = cell.reserved;
    for (const part of parts) {
      const reserved = part.blocked ? 0 : Math.min(reservedLeft, part.quantity);
      reservedLeft -= reserved;
      const manufactured = ago(now, int(40, 500));
      const n = (st.lotCounter.get(cell.mat.code) ?? 0) + 1;
      st.lotCounter.set(cell.mat.code, n);
      let expiresOn: string | undefined;
      if (cell.family?.expiry) {
        const roll = rand();
        const expiry = roll < 0.07 ? ago(now, int(3, 60)) : roll < 0.22 ? new Date(now.getTime() + int(5, 45) * DAY_MS) : new Date(manufactured.getTime() + 730 * DAY_MS);
        expiresOn = ymd(expiry);
      }
      const lot: Mut<Lot> = {
        id: uuid(),
        materialId: cell.mat.id,
        materialCode: cell.mat.code,
        lotNo: `L${String(manufactured.getFullYear()).slice(2)}${pad(manufactured.getMonth() + 1)}-${String(n).padStart(3, '0')}`,
        manufacturedOn: ymd(manufactured),
        expiresOn,
        qualityStatus: part.blocked ? pick<QualityStatus>(['QUARANTINE', 'PENDING_INSPECTION', 'DEFECTIVE']) : 'PASSED',
        supplier: pick(SUPPLIERS),
        certificateNo: `CO-${String(manufactured.getFullYear()).slice(2)}-${hex(5)}`,
        createdAt: stamp(manufactured),
        updatedAt: stamp(ago(now, int(0, 30))),
        quantity: part.quantity,
        balances: [
          {
            warehouseId: cell.wh.id,
            warehouseCode: cell.wh.code,
            warehouseName: cell.wh.name,
            quantity: part.quantity,
            quantityReserved: reserved,
            quantityBlocked: part.blocked ? part.quantity : 0,
            available: part.blocked ? 0 : part.quantity - reserved,
          },
        ],
      };
      cell.lots.push(lot);
      st.lots.push(lot);
    }
  };
  const makeSerials = (cell: Cell, total: number) => {
    const unassigned = total >= 2 && chance(0.08) ? 1 : 0;
    const prefix = cell.mat.code.replace(/[^A-Z0-9]/g, '').slice(0, 5);
    for (let index = 0; index < total - unassigned; index += 1) {
      st.serialCounter += 1;
      const created = ago(now, int(20, 400));
      const serial: Mut<SerialTracking> = {
        id: uuid(),
        materialId: cell.mat.id,
        materialCode: cell.mat.code,
        serialNumber: `${prefix}${String(created.getFullYear()).slice(2)}-${String(st.serialCounter).padStart(5, '0')}`,
        currentStatus: 'OPERATING',
        locationType: 'Trong kho',
        currentWarehouseId: cell.wh.id,
        qualityStatus: index < cell.blocked ? pick<QualityStatus>(['QUARANTINE', 'DEFECTIVE', 'PENDING_INSPECTION']) : 'PASSED',
        stockState: 'IN_STOCK',
        createdAt: stamp(created),
      };
      cell.serials.push(serial);
      st.serials.push(serial);
    }
  };
  for (const cell of st.cells) {
    const quantity = cell.avail + cell.blocked + cell.reserved;
    const price = cell.mat.purchasePrice ?? 0;
    const row: Mut<MaterialInventory> = {
      id: uuid(),
      warehouseId: cell.wh.id,
      materialId: cell.mat.id,
      quantity,
      quantityReserved: cell.reserved,
      quantityBlocked: cell.blocked,
      available: cell.avail,
      avgCost: roundTo(price * between(0.92, 1.08), priceStep(price)),
      updatedAt: stamp(ago(now, int(0, 40), int(8, 17), int(0, 59))),
    };
    cell.row = row;
    st.stock.push(row);
    st.rowByKey.set(key(cell.wh.id, cell.mat.id), row);
    const mode = trackingOf(cell.mat);
    if (quantity > 0 && mode === 'LOT') makeLots(cell, quantity);
    if (quantity > 0 && mode === 'SERIAL') makeSerials(cell, quantity);
  }

  // ---- Vị trí lưu trữ ở kho chính và kho công trường
  for (const cell of st.cells) {
    if (!['KHO-1', 'KHO-4'].includes(cell.wh.code) || !chance(0.7)) continue;
    const segments = cell.wh.code === 'KHO-1' ? [`Khu ${pick(['A', 'B', 'C', 'D'])}`, `Kệ ${int(1, 12)}`, `Ngăn ${int(1, 5)}`] : [`Khu ${pick(['A', 'B'])}`, `Ngăn ${int(1, 8)}`];
    st.locations.push({
      id: uuid(),
      warehouseCode: cell.wh.code,
      warehouseName: cell.wh.name,
      materialCode: cell.mat.code,
      materialName: cell.mat.name,
      locationText: segments.join(' / '),
      segments,
      isPrimary: true,
      updatedAt: stamp(ago(now, int(1, 90))),
      updatedBy: pick(PEOPLE),
    });
  }

  buildAssets(st);
  buildStocktakes(st, clamp);
  buildDocuments(st, requestPlans, clamp);
  buildLegacyLedger(st, clamp);
  buildCustody(st);
  buildRequisitions(st);

  st.documents.sort(compareDocuments);
  st.transactions.sort(compareTransactions);
  return st;
}

const compareDocuments = (left: StockDocument, right: StockDocument) =>
  right.createdAt.localeCompare(left.createdAt) || left.id.localeCompare(right.id);
const compareTransactions = (left: InventoryTransaction, right: InventoryTransaction) =>
  right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id);

// ---------------------------------------------------------------- Thiết bị lắp đặt (cây tài sản)

function buildAssets(st: DemoStore): void {
  const now = st.now;
  const tasks = (names: readonly string[]) => names.map((name, index) => ({ key: `task-${index + 1}`, name, durationMinutes: 20 + index * 15 }));
  const T_MBA = tasks(['Kiểm tra mức dầu, nhiệt độ cuộn dây', 'Lấy mẫu dầu phân tích khí hoà tan', 'Đo điện trở cách điện, tỷ số biến', 'Vệ sinh sứ xuyên, siết đầu cốt']);
  const T_MC = tasks(['Kiểm tra cơ cấu truyền động', 'Đo điện trở tiếp xúc', 'Thử đóng cắt không tải', 'Bôi trơn các khớp quay']);
  const T_RL = tasks(['Kiểm tra thông số cài đặt', 'Thử bảo vệ bằng hộp thử rơ le']);
  const T_INV = tasks(['Vệ sinh bộ lọc gió, quạt làm mát', 'Kiểm tra đầu nối DC/AC', 'Đọc nhật ký lỗi']);
  const T_DCL = tasks(['Vệ sinh sứ cách điện, kiểm tra tiếp điểm', 'Bôi trơn cơ cấu truyền động, thử thao tác']);
  const T_AQ = tasks(['Đo điện áp từng bình', 'Kiểm tra nội trở', 'Vệ sinh cực bình']);
  // [mã, tên, loại, cha, trạng thái, mức độ, đơn giá (triệu), có đầu việc, nhà sản xuất]
  const seeds: ReadonlyArray<readonly [string, string, string, string | undefined, string, Asset['criticality'], number, readonly { key: string; name: string; durationMinutes: number }[], string]> = [
    ['TBA-110', 'Trạm biến áp 110/22kV Savina', 'PLANT', undefined, 'OPERATING', 'CRITICAL', 0, [], 'Savina'],
    ['NMDMT-01', 'Nhà máy điện mặt trời Savina 1', 'PLANT', undefined, 'OPERATING', 'HIGH', 0, [], 'Savina'],
    ['TBA-110-MBA', 'Hệ thống máy biến áp lực', 'SYSTEM', 'TBA-110', 'OPERATING', 'CRITICAL', 0, [], 'Savina'],
    ['TBA-110-TT22', 'Hệ thống tủ trung thế 22kV', 'SYSTEM', 'TBA-110', 'OPERATING', 'CRITICAL', 0, [], 'Savina'],
    ['TBA-110-BV', 'Hệ thống bảo vệ và điều khiển', 'SYSTEM', 'TBA-110', 'OPERATING', 'HIGH', 0, [], 'Savina'],
    ['TBA-110-TD', 'Hệ thống tự dùng AC/DC', 'SYSTEM', 'TBA-110', 'OPERATING', 'HIGH', 0, [], 'Savina'],
    ['NMDMT-01-INV', 'Hệ thống biến tần', 'SYSTEM', 'NMDMT-01', 'OPERATING', 'HIGH', 0, [], 'Savina'],
    ['NMDMT-01-PV', 'Hệ thống dàn pin mặt trời', 'SYSTEM', 'NMDMT-01', 'OPERATING', 'MEDIUM', 0, [], 'Savina'],
    ['NMDMT-01-GS', 'Hệ thống giám sát SCADA', 'SYSTEM', 'NMDMT-01', 'OPERATING', 'MEDIUM', 0, [], 'Savina'],
    ['MBA-T1', 'Máy biến áp lực T1 110/22kV 40MVA', 'EQUIPMENT', 'TBA-110-MBA', 'OPERATING', 'CRITICAL', 18_500, T_MBA, 'Hitachi Energy'],
    ['MBA-T2', 'Máy biến áp lực T2 110/22kV 40MVA', 'EQUIPMENT', 'TBA-110-MBA', 'MAINTENANCE', 'CRITICAL', 18_500, T_MBA, 'Hitachi Energy'],
    ['MC-471', 'Máy cắt 24kV ngăn lộ 471', 'EQUIPMENT', 'TBA-110-TT22', 'OPERATING', 'CRITICAL', 210, T_MC, 'ABB'],
    ['MC-473', 'Máy cắt 24kV ngăn lộ 473', 'EQUIPMENT', 'TBA-110-TT22', 'OPERATING', 'CRITICAL', 210, T_MC, 'ABB'],
    ['MC-475', 'Máy cắt 24kV ngăn lộ 475', 'EQUIPMENT', 'TBA-110-TT22', 'OPERATING', 'HIGH', 210, T_MC, 'ABB'],
    ['DCL-471-1', 'Dao cách ly 24kV 471-1', 'EQUIPMENT', 'TBA-110-TT22', 'OPERATING', 'HIGH', 28, T_DCL, 'EMIC'],
    ['CSV-471', 'Chống sét van 22kV ngăn lộ 471', 'EQUIPMENT', 'TBA-110-TT22', 'OPERATING', 'MEDIUM', 3, [], 'Siemens'],
    ['BI-471', 'Máy biến dòng đo lường ngăn lộ 471', 'EQUIPMENT', 'TBA-110-TT22', 'OPERATING', 'HIGH', 14, T_DCL, 'EMIC'],
    ['BU-C41', 'Máy biến điện áp thanh cái C41', 'EQUIPMENT', 'TBA-110-TT22', 'OPERATING', 'HIGH', 21, T_DCL, 'EMIC'],
    ['RL-471', 'Rơ le bảo vệ quá dòng ngăn lộ 471', 'EQUIPMENT', 'TBA-110-BV', 'OPERATING', 'CRITICAL', 48, T_RL, 'ABB'],
    ['RL-87T', 'Rơ le so lệch máy biến áp 87T', 'EQUIPMENT', 'TBA-110-BV', 'OPERATING', 'CRITICAL', 85, T_RL, 'Siemens'],
    ['AQ-110V', 'Bộ ắc quy 110VDC 200Ah', 'EQUIPMENT', 'TBA-110-TD', 'OPERATING', 'HIGH', 95, T_AQ, 'GS'],
    ['NC-110V', 'Bộ nạp ắc quy 110VDC', 'EQUIPMENT', 'TBA-110-TD', 'OPERATING', 'MEDIUM', 38, T_DCL, 'Schneider Electric'],
    ['INV-01', 'Biến tần Fimer PVS-100 số 1', 'EQUIPMENT', 'NMDMT-01-INV', 'OPERATING', 'HIGH', 96, T_INV, 'Fimer'],
    ['INV-02', 'Biến tần Fimer PVS-100 số 2', 'EQUIPMENT', 'NMDMT-01-INV', 'OPERATING', 'HIGH', 96, T_INV, 'Fimer'],
    ['INV-03', 'Biến tần Fimer PVS-100 số 3', 'EQUIPMENT', 'NMDMT-01-INV', 'STOPPED', 'HIGH', 96, T_INV, 'Fimer'],
    ['PV-ARR-01', 'Dàn pin mặt trời khu A (2.400 tấm)', 'EQUIPMENT', 'NMDMT-01-PV', 'OPERATING', 'MEDIUM', 7_800, [], 'Jinko'],
    ['PV-ARR-02', 'Dàn pin mặt trời khu B (2.400 tấm)', 'EQUIPMENT', 'NMDMT-01-PV', 'OPERATING', 'MEDIUM', 7_800, [], 'Jinko'],
    ['SW-SCADA-01', 'Switch công nghiệp tủ SCADA', 'EQUIPMENT', 'NMDMT-01-GS', 'OPERATING', 'LOW', 12, [], 'Moxa'],
    ['MC-471-CD', 'Cơ cấu truyền động máy cắt 471', 'COMPONENT', 'MC-471', 'OPERATING', 'HIGH', 18, [], 'ABB'],
    ['MBA-T1-QM', 'Quạt làm mát máy biến áp T1', 'COMPONENT', 'MBA-T1', 'OPERATING', 'LOW', 6, [], 'Hitachi Energy'],
  ];
  const ids = new Map<string, string>(seeds.map((seed) => [seed[0], uuid()]));
  seeds.forEach(([code, name, type, parent, status, criticality, priceMillion, taskTemplate, maker], index) => {
    const built = ago(now, int(300, 2200));
    st.assets.push({
      id: ids.get(code) as string,
      code,
      internalCode: `TS-${String(index + 1).padStart(3, '0')}`,
      name,
      parentId: parent ? ids.get(parent) : undefined,
      type,
      serialNumber: priceMillion > 0 ? `${code.replace(/[^A-Z0-9]/g, '').slice(0, 6)}-${hex(5)}` : undefined,
      status,
      criticality,
      specs: priceMillion > 0 ? { 'Nhà sản xuất': maker, 'Năm sản xuất': built.getFullYear(), 'Điện áp định mức': type === 'EQUIPMENT' && code.startsWith('MBA') ? '110/22 kV' : '22 kV' } : undefined,
      taskTemplate: [...taskTemplate],
      qrCode: `QR-${code}`,
      unit: type === 'PLANT' || type === 'SYSTEM' ? undefined : 'Cái',
      purchasePrice: priceMillion > 0 ? priceMillion * 1_000_000 : undefined,
      currency: priceMillion > 0 ? 'VND' : undefined,
      warrantyUntil: priceMillion > 0 ? ymd(new Date(now.getTime() + int(-200, 900) * DAY_MS)) : undefined,
      manufactureYear: priceMillion > 0 ? built.getFullYear() : undefined,
      supplier: priceMillion > 0 ? pick(SUPPLIERS) : undefined,
      manufacturer: priceMillion > 0 ? maker : undefined,
      usageState: status === 'MAINTENANCE' ? 'Gửi đi sửa' : status === 'STOPPED' ? 'Dự phòng' : 'Đang vận hành',
      createdAt: built.toISOString(),
      updatedAt: ago(now, int(0, 60)).toISOString(),
    });
  });

  // Thí nghiệm, đo kiểm cho một số thiết bị trọng yếu.
  for (const code of ['MBA-T1', 'MBA-T2', 'MC-471', 'MC-473', 'RL-471', 'AQ-110V']) {
    const asset = st.assets.find((item) => item.code === code);
    if (!asset) continue;
    for (let index = 0; index < 2; index += 1) {
      const date = ago(now, 60 + index * 180);
      st.tests.push({
        id: uuid(),
        assetId: asset.id,
        assetCode: asset.code,
        testCode: `TN-${date.getFullYear()}-${hex(4)}`,
        testType: code.startsWith('MBA') ? 'Thí nghiệm cách điện và tỷ số biến' : code.startsWith('MC') ? 'Đo điện trở tiếp xúc' : 'Thử nghiệm định kỳ',
        testDate: ymd(date),
        nextTestDate: ymd(new Date(date.getTime() + 365 * DAY_MS)),
        resultStatus: index === 0 && code === 'MBA-T2' ? 'WARNING' : 'PASSED',
        measuredParameters: { 'Điện trở cách điện (MΩ)': int(900, 5000), 'Nhiệt độ (°C)': int(26, 34) },
        leadTester: pick(PEOPLE),
        testingAgency: 'Trung tâm Thí nghiệm điện',
        certificateNumber: `GCN-${date.getFullYear()}-${hex(5)}`,
        createdAt: date.toISOString(),
      });
    }
  }

  // Vật tư đang lắp trên thiết bị (từ sổ cái: lắp là xuất có tham chiếu thiết bị).
  const candidates = shuffle(st.cells.filter((cell) => cell.wh.code === 'KHO-4' || cell.wh.code === 'KHO-1')).slice(0, 12);
  candidates.forEach((cell, index) => {
    const asset = st.assets.filter((item) => item.type === 'EQUIPMENT')[index % 12];
    st.installations.push({
      unitId: uuid(),
      unitCode: `${cell.mat.code}-LD${String(index + 1).padStart(2, '0')}`,
      materialCode: cell.mat.code,
      materialName: `${cell.mat.name} (lắp tại ${asset?.code ?? 'TBA-110'})`,
      quantity: qtyFor(cell.mat, 20),
      unit: cell.mat.unit,
    });
  });
}

// ---------------------------------------------------------------- Kiểm kê

function buildStocktakes(st: DemoStore, clamp: (date: Date) => Date): void {
  const now = st.now;
  const year = now.getFullYear();
  const plan: { status: StocktakeStatus; wh: string; daysAgo: number; title: string }[] = [
    { status: 'POSTED', wh: 'KHO-1', daysAgo: 110, title: 'Kiểm kê định kỳ quý II' },
    { status: 'POSTED', wh: 'KHO-2', daysAgo: 96, title: 'Kiểm kê kho bảo hành' },
    { status: 'POSTED', wh: 'KHO-4', daysAgo: 70, title: 'Kiểm kê công trường TBA 110kV' },
    { status: 'POSTED', wh: 'KHO-3', daysAgo: 48, title: 'Kiểm kê kho khác cuối tháng' },
    { status: 'POSTED', wh: 'KHO-1', daysAgo: 25, title: 'Kiểm kê định kỳ quý III' },
    { status: 'PENDING_APPROVAL', wh: 'KHO-1', daysAgo: 4, title: 'Kiểm kê cáp điện và phụ kiện' },
    { status: 'COUNTING', wh: 'KHO-4', daysAgo: 2, title: 'Kiểm kê công trường đợt 2' },
    { status: 'DRAFT', wh: 'KHO-3', daysAgo: 1, title: 'Kiểm kê đột xuất kho khác' },
    { status: 'CANCELLED', wh: 'KHO-1', daysAgo: 15, title: 'Kiểm kê thử (đã huỷ)' },
  ];
  plan.forEach((item, index) => {
    const warehouse = st.whByCode.get(item.wh) as Mut<Warehouse>;
    const cells = shuffle(st.cells.filter((cell) => cell.wh.code === item.wh && cell.row)).slice(0, int(14, 28));
    const counted = item.status === 'DRAFT' ? 0 : item.status === 'COUNTING' ? Math.floor(cells.length * 0.55) : cells.length;
    const lines: StocktakeLine[] = cells.map((cell, lineIndex) => {
      const system = cell.row?.quantity ?? 0;
      const done = lineIndex < counted;
      let delta = chance(0.7) ? 0 : (chance(0.5) ? -1 : 1) * Math.max(1, Math.round(system * between(0.01, 0.06)));
      if (item.status === 'POSTED' && lineIndex < 2 && delta === 0) delta = lineIndex === 0 ? -1 : 2;
      const actual = Math.max(0, system + delta);
      const difference = done ? actual - system : 0;
      const unitCost = cell.row?.avgCost ?? 0;
      return {
        id: uuid(),
        sessionId: '',
        materialId: cell.mat.id,
        materialCode: cell.mat.code,
        materialName: cell.mat.name,
        unit: cell.mat.unit,
        binLocation: st.locations.find((loc) => loc.warehouseCode === item.wh && loc.materialCode === cell.mat.code)?.locationText,
        isSerialized: trackingOf(cell.mat) === 'SERIAL',
        isLotTracked: trackingOf(cell.mat) === 'LOT',
        systemQuantity: system,
        countRound1: done ? actual : undefined,
        actualQuantity: done ? actual : undefined,
        difference,
        unitCost,
        differenceValue: round2(difference * unitCost),
        reason: done && difference !== 0 ? 'Chênh lệch khi đếm, đã đối chiếu thẻ kho' : undefined,
        status: !done ? 'UNCOUNTED' : difference === 0 ? 'MATCHED' : difference > 0 ? 'SURPLUS' : 'DEFICIT',
      };
    });
    const created = clamp(ago(now, item.daysAgo, 8, 30));
    const sessionId = uuid();
    const withDiff = lines.filter((line) => line.difference !== 0);
    const session: Mut<StocktakeSession> = {
      id: sessionId,
      code: `KK-${year}-${String(index + 1).padStart(5, '0')}`,
      title: item.title,
      warehouseId: warehouse.id,
      warehouseCode: warehouse.code,
      warehouseName: warehouse.name,
      status: item.status,
      scopeType: index % 3 === 0 ? 'ALL' : 'CATEGORY',
      scopeCategories: index % 3 === 0 ? undefined : ['Cáp điện', 'Phụ kiện cáp'],
      stocktakeDate: ymd(created),
      snapshotAt: created.toISOString(),
      leadAuditor: pick(PEOPLE),
      auditors: [pick(PEOPLE), pick(PEOPLE)],
      totalItems: lines.length,
      countedItems: counted,
      differenceItems: withDiff.length,
      totalVarianceValue: round2(withDiff.reduce((sum, line) => sum + (line.differenceValue ?? 0), 0)),
      createdAt: created.toISOString(),
      updatedAt: clamp(new Date(created.getTime() + 6 * 3_600_000)).toISOString(),
      createdBy: pick(PEOPLE),
      note: item.status === 'CANCELLED' ? 'Huỷ do đếm nhầm kho.' : undefined,
    };
    if (item.status === 'PENDING_APPROVAL' || item.status === 'POSTED') {
      session.submittedBy = session.leadAuditor;
      session.submittedAt = clamp(new Date(created.getTime() + 5 * 3_600_000)).toISOString();
    }
    if (item.status === 'POSTED') {
      session.approvedBy = pick(PEOPLE);
      session.approvedAt = clamp(new Date(created.getTime() + 24 * 3_600_000)).toISOString();
      session.postedAt = clamp(new Date(created.getTime() + 25 * 3_600_000)).toISOString();
    }
    if (item.status === 'CANCELLED') session.cancelReason = 'Đếm nhầm kho, lập đợt mới.';
    st.stocktakes.push(session);
    st.stocktakeLines.set(sessionId, lines.map((line) => ({ ...line, sessionId })));
  });
  st.stocktakes.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

// ---------------------------------------------------------------- Chứng từ kho

interface DocOptions {
  docType: StockDocumentType;
  status: StockDocumentStatus;
  warehouse: string;
  target?: string;
  sourceType?: string;
  sourceId?: string;
  idempotencyKey?: string;
  daysAgo: number;
  lines: Mut<StockDocumentLine>[];
  creator: string;
  note?: string;
  rejectReason?: string;
  /** Huỷ khi đang ở trạng thái nào. */
  cancelFrom?: 'DRAFT' | 'PENDING' | 'APPROVED';
  reverses?: string;
}

function uniqueCode(st: DemoStore, docType: StockDocumentType, at: Date): string {
  let ms = at.getTime();
  let code = `${codePrefix(docType)}-${ms}-${hex(6)}`;
  while (st.usedCodes.has(code)) {
    ms += 1;
    code = `${codePrefix(docType)}-${ms}-${hex(6)}`;
  }
  st.usedCodes.add(code);
  return code;
}

function otherPerson(creator: string): string {
  let person: string = pick(PEOPLE);
  while (person === creator) person = pick(PEOPLE);
  return person;
}

function addDocument(st: DemoStore, options: DocOptions, clamp: (date: Date) => Date): Mut<StockDocument> {
  const warehouse = st.whByCode.get(options.warehouse) as Mut<Warehouse>;
  const target = options.target ? st.whByCode.get(options.target) : undefined;
  const createdAt = clamp(ago(st.now, options.daysAgo, int(8, 16), int(0, 59)));
  const after = (from: Date, minutesMin: number, minutesMax: number) => clamp(new Date(from.getTime() + int(minutesMin, minutesMax) * 60_000));
  const needsApproval = demoRequiresApproval(options.docType, options.sourceId) && !isExemptSource(options);
  const doc: Mut<StockDocument> = {
    id: uuid(),
    code: uniqueCode(st, options.docType, createdAt),
    docType: options.docType,
    status: options.status,
    warehouseId: warehouse.id,
    warehouseCode: warehouse.code,
    targetWarehouseId: target?.id,
    targetWarehouseCode: target?.code,
    sourceType: options.sourceType,
    sourceId: options.sourceId,
    idempotencyKey: options.idempotencyKey,
    documentDate: ymd(createdAt),
    note: options.note,
    rejectReason: options.rejectReason,
    reversesDocumentId: options.reverses,
    createdBy: options.creator,
    createdAt: createdAt.toISOString(),
    updatedAt: createdAt.toISOString(),
    lines: options.lines.map((line, index) => ({ ...line, lineNo: index + 1 })),
  };
  const touch = (date: Date) => {
    doc.updatedAt = date.toISOString();
  };
  const submit = (): Date => {
    const at = after(createdAt, 20, 120);
    doc.submittedBy = options.creator;
    doc.submittedAt = at.toISOString();
    touch(at);
    return at;
  };
  const approve = (from: Date): Date => {
    const at = after(from, 30, 600);
    doc.approvedBy = otherPerson(options.creator);
    doc.approvedAt = at.toISOString();
    touch(at);
    return at;
  };
  if (options.status === 'PENDING') submit();
  else if (options.status === 'APPROVED') approve(submit());
  else if (options.status === 'REJECTED') {
    const at = after(submit(), 30, 600);
    doc.rejectedBy = otherPerson(options.creator);
    doc.rejectedAt = at.toISOString();
    touch(at);
  } else if (options.status === 'POSTED') {
    let from = createdAt;
    if (needsApproval) from = approve(submit());
    const at = after(from, needsApproval ? 20 : 2, needsApproval ? 300 : 40);
    doc.postedBy = needsApproval ? options.creator : options.reverses || options.creator === SALES_DEPARTMENT ? otherPerson(options.creator) : options.creator;
    doc.postedAt = at.toISOString();
    touch(at);
  } else if (options.status === 'CANCELLED') {
    let from = createdAt;
    if (options.cancelFrom === 'PENDING') from = submit();
    if (options.cancelFrom === 'APPROVED') from = approve(submit());
    const at = after(from, 10, 900);
    doc.cancelledBy = options.creator;
    doc.cancelledAt = at.toISOString();
    touch(at);
  }
  st.documents.push(doc);
  if (options.status === 'POSTED') {
    const postedAt = new Date(doc.postedAt as string);
    for (const movement of movementsOf(st, doc)) st.transactions.push(toTransaction(st, doc, movement, postedAt));
  }
  return doc;
}

/** Nguồn miễn duyệt (Q1): kiểm kê, tháo thiết bị khỏi cây, số dư đầu kỳ, chứng từ đảo. */
function isExemptSource(options: Pick<DocOptions, 'docType' | 'sourceType' | 'sourceId' | 'reverses'>): boolean {
  if (options.reverses) return true;
  if (options.docType === 'ADJUSTMENT' && options.sourceType === 'stocktake' && options.sourceId) return true;
  if (options.docType === 'RECEIPT_OTHER' && options.sourceType === 'asset' && options.sourceId) return true;
  if (options.docType === 'RECEIPT_PURCHASE' && options.sourceType === 'OPENING_BALANCE') return true;
  if (options.docType === 'ISSUE_PROJECT' && options.sourceType === 'procedure_instance' && options.sourceId) return true;
  return false;
}

interface Movement {
  warehouse: Mut<Warehouse>;
  material: Mut<Material>;
  delta: number;
  type: TransactionType;
  unitCost: number;
  note?: string;
  line: StockDocumentLine;
  counterWarehouseId?: string;
}

/** Cùng cách `PostgresStockDocumentStore.movements` sinh bút toán: điều chuyển ra hai vế, điều chỉnh là ADJUST. */
function movementsOf(st: DemoStore, doc: StockDocument): Movement[] {
  const result: Movement[] = [];
  for (const line of doc.lines) {
    const material = st.matById.get(line.materialId) as Mut<Material>;
    const note = line.note ?? doc.note;
    if (doc.docType === 'TRANSFER') {
      const target = st.whById.get(doc.targetWarehouseId ?? '') as Mut<Warehouse>;
      result.push({ warehouse: st.whById.get(doc.warehouseId) as Mut<Warehouse>, material, delta: -line.quantity, type: 'EXPORT', unitCost: line.unitCost, note: `${note ? `${note} ` : ''}(Xuất chuyển đến kho ${target?.code ?? ''})`.trim(), line, counterWarehouseId: target?.id });
      result.push({ warehouse: target, material, delta: line.quantity, type: 'IMPORT', unitCost: line.unitCost, note, line, counterWarehouseId: doc.warehouseId });
      continue;
    }
    const inbound = line.direction === 'IN';
    result.push({
      warehouse: st.whById.get(doc.warehouseId) as Mut<Warehouse>,
      material,
      delta: inbound ? line.quantity : -line.quantity,
      type: doc.docType === 'ADJUSTMENT' ? 'ADJUST' : inbound ? 'IMPORT' : 'EXPORT',
      unitCost: line.unitCost,
      note,
      line,
    });
  }
  return result;
}

function counterpartyOf(doc: StockDocument): { type: MovementCounterpartyType; name: string } | undefined {
  const pickBy = <T,>(list: readonly T[]): T => list[Math.abs([...doc.id].reduce((sum, char) => sum + char.charCodeAt(0), 0)) % list.length];
  switch (doc.docType) {
    case 'RECEIPT_PURCHASE':
      return { type: 'SUPPLIER', name: pickBy(SUPPLIERS) };
    case 'RECEIPT_SALES_RETURN':
    case 'ISSUE_SALES':
    case 'ISSUE_WARRANTY':
      return { type: 'CUSTOMER', name: pickBy(CUSTOMERS) };
    case 'ISSUE_PROJECT':
      return doc.sourceType === 'maintenance' ? { type: 'ASSET', name: pickBy(['MBA-T1', 'MC-471', 'INV-02', 'AQ-110V']) } : { type: 'PROJECT', name: pickBy(PROJECTS) };
    case 'ISSUE_OTHER':
    case 'RECEIPT_OTHER':
      return { type: 'DEPARTMENT', name: pickBy(DEPARTMENTS) };
    default:
      return undefined;
  }
}

function toTransaction(st: DemoStore, doc: StockDocument, movement: Movement, at: Date): Mut<InventoryTransaction> {
  const counterparty = counterpartyOf(doc);
  const transfer = doc.docType === 'TRANSFER';
  const counterWarehouse = movement.counterWarehouseId ? st.whById.get(movement.counterWarehouseId) : undefined;
  return {
    id: uuid(),
    transactionCode: `TXN-${at.getTime()}-${hex(8).toLowerCase()}`,
    warehouseId: movement.warehouse.id,
    materialId: movement.material.id,
    serialNumber: movement.line.serials?.length === 1 ? movement.line.serials[0] : undefined,
    type: movement.type,
    quantity: movement.delta,
    unitCost: movement.unitCost,
    referenceType: doc.sourceType,
    referenceId: doc.sourceId,
    workflowStatus: 'APPROVED',
    note: movement.note,
    counterpartyType: transfer ? 'WAREHOUSE' : counterparty?.type,
    counterpartyName: transfer ? counterWarehouse?.name : counterparty?.name,
    counterpartyWarehouseId: transfer ? movement.counterWarehouseId : undefined,
    documentNumber: doc.docType === 'RECEIPT_PURCHASE' ? `HĐ-${doc.code.slice(-6)}` : undefined,
    createdBy: doc.postedBy ?? doc.createdBy,
    createdAt: at.toISOString(),
    documentId: doc.id,
  };
}

function buildDocuments(st: DemoStore, plans: RequestPlan[], clamp: (date: Date) => Date): void {
  const now = st.now;
  const add = (options: DocOptions) => addDocument(st, options, clamp);
  const cellsAt = (code: string) => st.cells.filter((cell) => cell.wh.code === code && cell.row);
  const daysOf = new Map<string, number>();
  const addTracked = (options: DocOptions) => {
    const doc = add(options);
    daysOf.set(doc.id, options.daysAgo);
    return doc;
  };
  const creatorOf = () => pick(PEOPLE) as string;

  /** Serial đã xuất (không còn trong kho) cho dòng lịch sử của mặt hàng theo serial. */
  const issuedSerials = (material: Mut<Material>, quantity: number, warehouseCode: string): string[] => {
    const prefix = material.code.replace(/[^A-Z0-9]/g, '').slice(0, 5);
    const created = ago(now, int(20, 400));
    const numbers: string[] = [];
    for (let index = 0; index < quantity; index += 1) {
      st.serialCounter += 1;
      const serialNumber = `${prefix}${String(created.getFullYear()).slice(2)}-${String(st.serialCounter).padStart(5, '0')}`;
      numbers.push(serialNumber);
      st.serials.push({
        id: uuid(),
        materialId: material.id,
        materialCode: material.code,
        serialNumber,
        currentStatus: 'OPERATING',
        locationType: 'Đã xuất',
        qualityStatus: 'PASSED',
        stockState: 'ISSUED',
        createdAt: created.toISOString(),
      });
    }
    void warehouseCode;
    return numbers;
  };

  /** Dòng xuất lịch sử: mặt hàng bất kỳ tại kho, kèm serial hoặc số lô khi mặt hàng theo dõi như vậy. */
  const historyOut = (warehouse: string, count: number, allowSerial: boolean): Mut<StockDocumentLine>[] => {
    const pool = shuffle(cellsAt(warehouse).filter((cell) => allowSerial || trackingOf(cell.mat) === 'NONE'));
    return pool.slice(0, count).map((cell) => {
      const mode = trackingOf(cell.mat);
      const quantity = qtyFor(cell.mat, mode === 'SERIAL' ? 3 : 80);
      const extra: Partial<Mut<StockDocumentLine>> = {};
      if (mode === 'SERIAL') extra.serials = issuedSerials(cell.mat, quantity, warehouse);
      if (mode === 'LOT') {
        const lot = cell.lots.find((item) => item.qualityStatus === 'PASSED');
        if (lot) Object.assign(extra, { lotId: lot.id, lotNo: lot.lotNo, lotExpiresOn: lot.expiresOn });
      }
      return makeLine(st, 0, cell.mat, quantity, 'OUT', cell.row?.avgCost ?? cell.mat.purchasePrice ?? 0, extra);
    });
  };

  /** Dòng xuất cho chứng từ chưa ghi sổ: chỉ mặt hàng thông thường, số lượng nhỏ hơn tồn khả dụng để ghi sổ được. */
  const outLines = (warehouse: string, count: number): Mut<StockDocumentLine>[] => {
    const pool = shuffle(cellsAt(warehouse).filter((cell) => !cell.low && cell.avail >= 2 && trackingOf(cell.mat) === 'NONE'));
    return pool.slice(0, count).map((cell) => makeLine(st, 0, cell.mat, qtyFor(cell.mat, cell.avail * 0.4), 'OUT', cell.row?.avgCost ?? 0));
  };

  /** Dòng nhập: mặt hàng thông thường hoặc theo lô (kèm số lô mới), không dùng mặt hàng theo serial. */
  const inLines = (count: number): Mut<StockDocumentLine>[] => {
    const pool = shuffle(st.materials.filter((material) => material.kind === 'STOCK' && material.isActive && trackingOf(material) !== 'SERIAL'));
    return pool.slice(0, count).map((material) => {
      const quantity = qtyFor(material, 400) * (material.unit === 'Mét' ? 5 : 2);
      const cost = roundTo((material.purchasePrice ?? 0) * between(0.95, 1.05), priceStep(material.purchasePrice ?? 0));
      const extra: Partial<Mut<StockDocumentLine>> = {};
      if (trackingOf(material) === 'LOT') {
        const made = ago(now, int(1, 30));
        extra.lotNo = `NK${String(made.getFullYear()).slice(2)}${pad(made.getMonth() + 1)}-${hex(3)}`;
        if (st.families.get(material.code)?.expiry) extra.lotExpiresOn = ymd(new Date(made.getTime() + 730 * DAY_MS));
      }
      return makeLine(st, 0, material, quantity, 'IN', cost, extra);
    });
  };

  const adjustLines = (warehouse: string, count: number): Mut<StockDocumentLine>[] =>
    shuffle(cellsAt(warehouse).filter((cell) => !cell.low && cell.avail >= 4 && trackingOf(cell.mat) === 'NONE'))
      .slice(0, count)
      .map((cell) => {
        const direction = chance(0.5) ? 'IN' : 'OUT';
        return makeLine(st, 0, cell.mat, Math.max(1, Math.min(int(1, 6), Math.floor(cell.avail * 0.3))), direction, cell.row?.avgCost ?? 0, { note: direction === 'IN' ? 'Thừa khi kiểm' : 'Thiếu khi kiểm' });
      });

  const NOTES = {
    purchase: ['Nhập mua theo hợp đồng nguyên tắc', 'Nhập mua bổ sung cho công trường', 'Nhập mua hàng dự phòng bảo trì'],
    other: ['Nhận hàng điều từ đơn vị bạn', 'Nhập lại vật tư thừa sau thi công', 'Nhận hàng mượn thí nghiệm trả về'],
    issueOther: ['Xuất cho đội bảo trì', 'Xuất vật tư tiêu hao sản xuất', 'Xuất mẫu thí nghiệm'],
    project: ['Xuất cho dự án lưới điện 22kV', 'Xuất cho công trình nhà máy điện mặt trời', 'Xuất thi công trạm biến áp'],
  };
  const uuidIf = (flag: boolean) => (flag ? uuid() : undefined);

  // ====================================================== ĐÃ GHI SỔ
  for (let index = 0; index < 8; index += 1) {
    addTracked({ docType: 'RECEIPT_PURCHASE', status: 'POSTED', warehouse: pick(['KHO-1', 'KHO-1', 'KHO-4', 'KHO-3']), daysAgo: int(3, 115), lines: inLines(int(1, 4)), creator: creatorOf(), note: pick(NOTES.purchase) });
  }
  for (let index = 0; index < 6; index += 1) {
    addTracked({ docType: 'RECEIPT_PURCHASE', status: 'POSTED', warehouse: pick(['KHO-1', 'KHO-4']), sourceType: 'purchase_order', sourceId: uuid(), daysAgo: int(3, 115), lines: inLines(int(1, 4)), creator: creatorOf(), note: `Nhập theo đơn mua PO-${int(2600, 2699)}` });
  }
  for (let index = 0; index < 2; index += 1) {
    addTracked({ docType: 'RECEIPT_PURCHASE', status: 'POSTED', warehouse: 'KHO-1', sourceType: 'OPENING_BALANCE', sourceId: uuid(), daysAgo: 118 + index * 2, lines: inLines(int(5, 8)), creator: creatorOf(), note: 'Số dư đầu kỳ' });
  }
  for (let index = 0; index < 4; index += 1) {
    addTracked({ docType: 'RECEIPT_OTHER', status: 'POSTED', warehouse: pick(['KHO-1', 'KHO-3']), daysAgo: int(5, 100), lines: inLines(int(1, 3)), creator: creatorOf(), note: pick(NOTES.other) });
  }
  for (let index = 0; index < 2; index += 1) {
    const asset = st.assets.filter((item) => item.type === 'EQUIPMENT')[index * 3];
    addTracked({ docType: 'RECEIPT_OTHER', status: 'POSTED', warehouse: 'KHO-1', sourceType: 'asset', sourceId: asset.id, daysAgo: int(10, 90), lines: inLines(1), creator: creatorOf(), note: `Tháo từ thiết bị ${asset.code} nhập về kho` });
  }

  // Xuất bán: 8 từ đơn bán, 10 từ đợt giao; vài phiếu có hàng theo serial, còn lại để làm gốc cho phiếu nhập trả.
  const sales: Mut<StockDocument>[] = [];
  for (let index = 0; index < 18; index += 1) {
    const fromOrder = index < 8;
    const allowSerial = index % 3 === 0;
    const sourceId = uuid();
    const orderNo = `DH26${String(int(1, 99999)).padStart(5, '0')}`;
    sales.push(
      addTracked({
        docType: 'ISSUE_SALES',
        status: 'POSTED',
        warehouse: 'KHO-1',
        sourceType: fromOrder ? 'crm_sales_order' : 'crm_delivery',
        sourceId,
        idempotencyKey: `crm:${fromOrder ? 'crm_sales_order' : 'crm_delivery'}:${sourceId}`,
        daysAgo: int(10, 108),
        lines: historyOut('KHO-1', int(1, 3), allowSerial),
        creator: SALES_DEPARTMENT,
        note: fromOrder ? `Xuất theo đơn bán ${orderNo}` : `Giao hàng đơn ${orderNo}, đợt ${orderNo}-01`,
      }),
    );
  }
  for (let index = 0; index < 4; index += 1) {
    addTracked({ docType: 'ISSUE_WARRANTY', status: 'POSTED', warehouse: 'KHO-2', sourceType: 'crm_warranty', sourceId: uuid(), daysAgo: int(6, 100), lines: historyOut('KHO-2', 1, true), creator: SALES_DEPARTMENT, note: `Xuất bảo hành theo yêu cầu BH26${String(int(1, 999)).padStart(3, '0')}` });
  }

  // Nhập trả hàng bán: lấy dòng từ phiếu xuất bán không có serial.
  const returnable = (fromOrder: boolean) =>
    sales.filter((doc) => (doc.sourceType === 'crm_sales_order') === fromOrder && doc.lines.every((line) => !line.serials?.length));
  const returnSources = { order: shuffle(returnable(true)), delivery: shuffle(returnable(false)) };
  const returnLines = (original: Mut<StockDocument>, partial: boolean): Mut<StockDocumentLine>[] =>
    original.lines.slice(0, 2).map((line) =>
      makeLine(st, 0, st.matById.get(line.materialId) as Mut<Material>, partial ? Math.max(1, Math.ceil(line.quantity / 2)) : line.quantity, 'IN', line.unitCost, { sourceLineId: line.id, lotNo: line.lotNo, lotId: line.lotId }),
    );
  for (let index = 0; index < 3; index += 1) {
    const original = returnSources.order[index];
    if (!original) continue;
    addTracked({ docType: 'RECEIPT_SALES_RETURN', status: 'POSTED', warehouse: original.warehouseCode, sourceType: 'crm_return', sourceId: uuid(), daysAgo: Math.max(0, (daysOf.get(original.id) ?? 20) - int(3, 9)), lines: returnLines(original, index === 1), creator: SALES_DEPARTMENT, note: `Nhập trả theo chứng từ ${original.code}: khách trả hàng` });
  }
  for (let index = 0; index < 2; index += 1) {
    const original = returnSources.delivery[index];
    if (!original) continue;
    addTracked({ docType: 'RECEIPT_SALES_RETURN', status: 'POSTED', warehouse: original.warehouseCode, sourceType: 'crm_delivery', sourceId: original.sourceId, daysAgo: Math.max(0, (daysOf.get(original.id) ?? 20) - int(2, 8)), lines: returnLines(original, false), creator: SALES_DEPARTMENT, note: `Nhập trả theo chứng từ ${original.code}: huỷ đơn đã giao` });
  }

  // Xuất dự án: quy trình, bảo trì, yêu cầu vật tư của Quy trình và xuất thủ công đã duyệt.
  const projectSources: { sourceType?: string; label: string }[] = [
    ...Array.from({ length: 5 }, () => ({ sourceType: 'procedure', label: 'Cấp vật tư theo hồ sơ Quy trình' })),
    ...Array.from({ length: 4 }, () => ({ sourceType: 'maintenance', label: 'Xuất cho lệnh bảo trì' })),
    { sourceType: 'procedure_instance', label: 'Cấp vật tư theo yêu cầu vật tư' },
    ...Array.from({ length: 2 }, () => ({ sourceType: undefined, label: pick(NOTES.project) })),
  ];
  for (const item of projectSources) {
    const warehouse = pick(['KHO-1', 'KHO-4']);
    addTracked({ docType: 'ISSUE_PROJECT', status: 'POSTED', warehouse, sourceType: item.sourceType, sourceId: uuidIf(Boolean(item.sourceType)), daysAgo: int(4, 105), lines: historyOut(warehouse, int(1, 4), false), creator: creatorOf(), note: item.label });
  }
  const manualIssues: Mut<StockDocument>[] = [];
  for (let index = 0; index < 6; index += 1) {
    const warehouse = pick(['KHO-1', 'KHO-4']);
    manualIssues.push(addTracked({ docType: 'ISSUE_OTHER', status: 'POSTED', warehouse, daysAgo: int(6, 100), lines: historyOut(warehouse, int(1, 3), false), creator: creatorOf(), note: pick(NOTES.issueOther) }));
  }
  const transfers: [string, string][] = [['KHO-1', 'KHO-4'], ['KHO-1', 'KHO-3'], ['KHO-1', 'KHO-2'], ['KHO-4', 'KHO-1'], ['KHO-3', 'KHO-1']];
  for (let index = 0; index < 16; index += 1) {
    const [from, to] = transfers[index % transfers.length];
    const lines = historyOut(from, int(1, 3), false);
    if (lines.length === 0) continue;
    addTracked({ docType: 'TRANSFER', status: 'POSTED', warehouse: from, target: to, daysAgo: int(3, 100), lines, creator: creatorOf(), note: `Điều chuyển ${from} sang ${to}` });
  }

  // Cặp phiếu điều chuyển kiểu cũ: xuất điều chuyển ở kho đi, nhập điều chuyển ở kho đến.
  for (let index = 0; index < 2; index += 1) {
    const out = historyOut('KHO-1', int(1, 2), false);
    if (out.length === 0) continue;
    const days = int(10, 90);
    addTracked({ docType: 'ISSUE_TRANSFER', status: 'POSTED', warehouse: 'KHO-1', daysAgo: days, lines: out, creator: creatorOf(), note: 'Xuất điều chuyển sang kho công trường' });
    addTracked({
      docType: 'RECEIPT_TRANSFER',
      status: 'POSTED',
      warehouse: 'KHO-4',
      daysAgo: Math.max(0, days - 1),
      lines: out.map((line) => makeLine(st, 0, st.matById.get(line.materialId) as Mut<Material>, line.quantity, 'IN', line.unitCost)),
      creator: creatorOf(),
      note: 'Nhập điều chuyển từ kho chính',
    });
  }

  // Điều chỉnh: năm phiếu từ đợt kiểm kê đã ghi sổ (nguồn miễn duyệt), hai phiếu thủ công đã duyệt.
  for (const session of st.stocktakes.filter((item) => item.status === 'POSTED')) {
    const diffLines = (st.stocktakeLines.get(session.id) ?? []).filter((line) => line.difference !== 0);
    if (diffLines.length === 0) continue;
    const posted = new Date(session.postedAt as string);
    const doc = addTracked({
      docType: 'ADJUSTMENT',
      status: 'POSTED',
      warehouse: session.warehouseCode,
      sourceType: 'stocktake',
      sourceId: session.id,
      daysAgo: Math.max(0, Math.round((now.getTime() - posted.getTime()) / DAY_MS)),
      lines: diffLines.map((line) => makeLine(st, 0, st.matById.get(line.materialId) as Mut<Material>, Math.abs(line.difference), line.difference > 0 ? 'IN' : 'OUT', line.unitCost ?? 0, { note: line.reason })),
      creator: session.leadAuditor ?? creatorOf(),
      note: `Điều chỉnh theo kết quả kiểm kê ${session.code}`,
    });
    session.documentId = doc.id;
    session.documentCode = doc.code;
  }
  for (let index = 0; index < 2; index += 1) {
    addTracked({ docType: 'ADJUSTMENT', status: 'POSTED', warehouse: 'KHO-1', daysAgo: int(8, 60), lines: adjustLines('KHO-1', int(1, 3)), creator: creatorOf(), note: 'Điều chỉnh tồn sau rà soát thẻ kho' });
  }

  // Chứng từ đảo của hai phiếu thủ công đã ghi sổ.
  for (const original of [manualIssues[0], st.documents.find((doc) => doc.docType === 'RECEIPT_OTHER' && doc.status === 'POSTED' && !doc.sourceType)]) {
    if (!original) continue;
    addTracked({
      docType: original.docType,
      status: 'POSTED',
      warehouse: original.warehouseCode,
      sourceType: original.sourceType,
      sourceId: original.sourceId,
      daysAgo: Math.max(0, (daysOf.get(original.id) ?? 10) - int(1, 4)),
      lines: original.lines.map((line) => makeLine(st, 0, st.matById.get(line.materialId) as Mut<Material>, line.quantity, line.direction === 'IN' ? 'OUT' : 'IN', line.unitCost)),
      creator: otherPerson(original.createdBy),
      note: `Đảo chứng từ ${original.code}`,
      reverses: original.id,
    });
  }

  // ====================================================== NHÁP
  // 12 yêu cầu xuất từ đơn bán, gắn giữ hàng (10 xuất bán, 2 xuất bảo hành).
  plans.forEach((plan, index) => {
    const orderNo = `DH26${String(int(1, 99999)).padStart(5, '0')}`;
    const lines = plan.lines.map(({ cell, quantity }, lineIndex) => {
      const mode = trackingOf(cell.mat);
      const extra: Partial<Mut<StockDocumentLine>> = { reservationId: plan.reservation.id };
      if (mode === 'SERIAL') {
        const ready = cell.serials.filter((serial) => serial.qualityStatus === 'PASSED' && serial.stockState === 'IN_STOCK');
        const take = (index + lineIndex) % 3 === 0 ? quantity : (index + lineIndex) % 3 === 1 ? Math.floor(quantity / 2) : 0;
        extra.serials = ready.slice(0, take).map((serial) => serial.serialNumber);
      }
      if (mode === 'LOT' && (index + lineIndex) % 2 === 0) {
        const lot = cell.lots.find((item) => item.qualityStatus === 'PASSED' && (item.balances[0]?.available ?? 0) >= quantity);
        if (lot) Object.assign(extra, { lotId: lot.id, lotNo: lot.lotNo, lotExpiresOn: lot.expiresOn });
      }
      return makeLine(st, 0, cell.mat, quantity, 'OUT', cell.row?.avgCost ?? 0, extra);
    });
    addTracked({
      docType: plan.warranty ? 'ISSUE_WARRANTY' : 'ISSUE_SALES',
      status: 'DRAFT',
      warehouse: plan.warehouse,
      sourceType: plan.sourceType,
      sourceId: plan.sourceId,
      idempotencyKey: plan.reservation.idempotencyKey,
      daysAgo: int(0, 6),
      lines,
      creator: SALES_DEPARTMENT,
      note: plan.warranty ? `Xuất bảo hành theo yêu cầu BH26${String(int(1, 999)).padStart(3, '0')}` : plan.sourceType === 'crm_delivery' ? `Giao hàng đơn ${orderNo}, đợt ${orderNo}-01` : `Xuất theo đơn bán ${orderNo}`,
    });
  });
  // 3 phiếu nhập trả nháp từ đợt giao hàng bị huỷ.
  for (let index = 2; index < 5; index += 1) {
    const original = returnSources.delivery[index];
    if (!original) continue;
    addTracked({ docType: 'RECEIPT_SALES_RETURN', status: 'DRAFT', warehouse: original.warehouseCode, sourceType: 'crm_delivery', sourceId: original.sourceId, daysAgo: int(0, 4), lines: returnLines(original, index === 3), creator: SALES_DEPARTMENT, note: `Nhập trả theo chứng từ ${original.code}: đơn hàng bị huỷ` });
  }

  // ====================================================== CÁC TRẠNG THÁI KHÁC
  type Recipe = [StockDocumentType, StockDocumentStatus, number, ((index: number) => Partial<DocOptions>)?];
  const reject = ['Số lượng không khớp hóa đơn, kiểm tra lại.', 'Thiếu chứng từ gốc đính kèm.', 'Sai kho nhận, chuyển đúng kho rồi gửi lại.', 'Đơn giá bất thường, đề nghị xác nhận.'];
  const recipes: Recipe[] = [
    ['RECEIPT_PURCHASE', 'DRAFT', 4, (i) => (i < 2 ? { sourceType: 'purchase_order', sourceId: uuid() } : {})],
    ['RECEIPT_OTHER', 'DRAFT', 2],
    ['ISSUE_PROJECT', 'DRAFT', 2, (i) => (i === 0 ? { sourceType: 'maintenance', sourceId: uuid() } : {})],
    ['ISSUE_OTHER', 'DRAFT', 2],
    ['TRANSFER', 'DRAFT', 3],
    ['ADJUSTMENT', 'DRAFT', 1],
    ['RECEIPT_OTHER', 'PENDING', 3],
    ['ISSUE_OTHER', 'PENDING', 3],
    ['ADJUSTMENT', 'PENDING', 2],
    ['RECEIPT_PURCHASE', 'PENDING', 1],
    ['ISSUE_PROJECT', 'PENDING', 1],
    ['RECEIPT_PURCHASE', 'APPROVED', 2],
    ['RECEIPT_OTHER', 'APPROVED', 2],
    ['ISSUE_OTHER', 'APPROVED', 1],
    ['ADJUSTMENT', 'APPROVED', 1],
    ['ISSUE_PROJECT', 'APPROVED', 1],
    ['RECEIPT_OTHER', 'REJECTED', 2, (i) => ({ rejectReason: reject[i] })],
    ['ISSUE_OTHER', 'REJECTED', 3, (i) => ({ rejectReason: reject[(i + 1) % reject.length] })],
    ['ADJUSTMENT', 'REJECTED', 2, (i) => ({ rejectReason: reject[(i + 2) % reject.length] })],
    ['RECEIPT_PURCHASE', 'REJECTED', 1, () => ({ rejectReason: reject[3] })],
    ['RECEIPT_PURCHASE', 'CANCELLED', 1, () => ({ cancelFrom: 'DRAFT' })],
    ['TRANSFER', 'CANCELLED', 2, () => ({ cancelFrom: 'DRAFT' })],
    ['ISSUE_PROJECT', 'CANCELLED', 1, () => ({ cancelFrom: 'DRAFT' })],
    ['RECEIPT_OTHER', 'CANCELLED', 2, () => ({ cancelFrom: 'PENDING' })],
    ['ISSUE_OTHER', 'CANCELLED', 1, () => ({ cancelFrom: 'PENDING' })],
    ['ADJUSTMENT', 'CANCELLED', 1, () => ({ cancelFrom: 'APPROVED' })],
    ['TRANSFER', 'CANCELLED', 1, () => ({ cancelFrom: 'DRAFT' })],
  ];
  for (const [docType, status, count, extraOf] of recipes) {
    for (let index = 0; index < count; index += 1) {
      const outbound = isIssue(docType) || docType === 'TRANSFER';
      const warehouse = docType === 'TRANSFER' ? pick(['KHO-1', 'KHO-4']) : outbound || docType === 'ADJUSTMENT' ? pick(['KHO-1', 'KHO-4']) : pick(['KHO-1', 'KHO-3', 'KHO-4']);
      const extra = extraOf?.(index) ?? {};
      const lines = docType === 'ADJUSTMENT' ? adjustLines(warehouse, int(1, 3)) : outbound ? outLines(warehouse, int(1, 3)) : inLines(int(1, 3));
      if (lines.length === 0) continue;
      const recent = status === 'DRAFT' || status === 'PENDING' || status === 'APPROVED';
      add({
        docType,
        status,
        warehouse,
        target: docType === 'TRANSFER' ? (warehouse === 'KHO-1' ? pick(['KHO-3', 'KHO-4']) : 'KHO-1') : undefined,
        daysAgo: recent ? int(0, 9) : int(5, 70),
        lines,
        creator: creatorOf(),
        note: docType === 'TRANSFER' ? 'Điều chuyển hàng cho công trường' : docType === 'ADJUSTMENT' ? 'Điều chỉnh tồn theo rà soát' : isReceipt(docType) ? pick(docType === 'RECEIPT_PURCHASE' ? NOTES.purchase : NOTES.other) : pick(docType === 'ISSUE_PROJECT' ? NOTES.project : NOTES.issueOther),
        ...extra,
      });
    }
  }
  // Bốn yêu cầu xuất bị huỷ khi đơn bán huỷ (không còn giữ hàng).
  for (let index = 0; index < 4; index += 1) {
    const fromOrder = index < 2;
    const warranty = index === 3;
    add({
      docType: warranty ? 'ISSUE_WARRANTY' : 'ISSUE_SALES',
      status: 'CANCELLED',
      warehouse: warranty ? 'KHO-2' : 'KHO-1',
      sourceType: warranty ? 'crm_warranty' : fromOrder ? 'crm_sales_order' : 'crm_delivery',
      sourceId: uuid(),
      daysAgo: int(8, 55),
      lines: historyOut(warranty ? 'KHO-2' : 'KHO-1', 1, false),
      creator: SALES_DEPARTMENT,
      note: 'Đơn bán bị huỷ, yêu cầu xuất không còn hiệu lực',
      cancelFrom: 'DRAFT',
    });
  }
}

// ---------------------------------------------------------------- Bút toán cũ (trước khi có chứng từ)

function buildLegacyLedger(st: DemoStore, clamp: (date: Date) => Date): void {
  const pool = shuffle(st.cells.filter((cell) => cell.row));
  const references: (string | undefined)[] = [undefined, 'MANUAL', 'OPENING_BALANCE', 'MAINTENANCE', 'PROCEDURE', 'ADJUSTMENT', 'crm_sales_order', 'MANUAL'];
  const add = (cell: Cell, type: TransactionType, quantity: number, daysAgo: number, status: InventoryTransaction['workflowStatus'], reference: string | undefined, counterWarehouse?: Warehouse) => {
    const at = clamp(ago(st.now, daysAgo, int(7, 17), int(0, 59)));
    const outbound = quantity < 0;
    st.transactions.push({
      id: uuid(),
      transactionCode: `TXN-${at.getTime()}-${hex(8).toLowerCase()}`,
      warehouseId: cell.wh.id,
      materialId: cell.mat.id,
      type,
      quantity,
      unitCost: cell.row?.avgCost ?? cell.mat.purchasePrice ?? 0,
      referenceType: reference,
      referenceId: reference ? uuid() : undefined,
      workflowStatus: status,
      note: type === 'ADJUST' ? 'Điều chỉnh sổ kho cũ' : outbound ? 'Xuất theo phiếu giấy cũ' : 'Nhập theo phiếu giấy cũ',
      counterpartyType: counterWarehouse ? 'WAREHOUSE' : type === 'IMPORT' ? 'SUPPLIER' : type === 'EXPORT' ? 'DEPARTMENT' : undefined,
      counterpartyName: counterWarehouse ? counterWarehouse.name : type === 'IMPORT' ? pick(SUPPLIERS) : type === 'EXPORT' ? pick(DEPARTMENTS) : undefined,
      counterpartyWarehouseId: counterWarehouse?.id,
      createdBy: pick(PEOPLE),
      createdAt: at.toISOString(),
    });
  };
  let cursor = 0;
  const next = () => pool[cursor++ % pool.length];
  for (let index = 0; index < 16; index += 1) add(next(), 'IMPORT', qtyFor(next().mat, 200) * 2, int(20, 400), 'APPROVED', pick(references));
  for (let index = 0; index < 16; index += 1) add(next(), 'EXPORT', -qtyFor(next().mat, 100), int(20, 400), 'APPROVED', pick(references));
  for (let index = 0; index < 5; index += 1) add(next(), 'ADJUST', (chance(0.5) ? -1 : 1) * int(1, 5), int(30, 380), 'APPROVED', 'ADJUSTMENT');
  for (let index = 0; index < 3; index += 1) {
    const cell = next();
    const quantity = qtyFor(cell.mat, 50);
    const other = pick(st.warehouses.filter((warehouse) => warehouse.id !== cell.wh.id));
    const days = int(40, 380);
    add(cell, 'TRANSFER_OUT', -quantity, days, 'APPROVED', undefined, other);
    add({ ...cell, wh: other as Warehouse }, 'TRANSFER_IN', quantity, days, 'APPROVED', undefined, cell.wh);
  }
  add(next(), 'BORROW', -1, 35, 'APPROVED', 'MAINTENANCE');
  add(next(), 'RETURN', 1, 28, 'APPROVED', 'MAINTENANCE');
  add(next(), 'EXPORT', -2, 90, 'REJECTED', 'MANUAL');
  add(next(), 'IMPORT', 5, 120, 'CANCELLED', 'MANUAL');
}

// ---------------------------------------------------------------- Sổ tài sản (cấp phát cho nhân sự)

function buildCustody(st: DemoStore): void {
  const now = st.now;
  const people: ReadonlyArray<readonly [string, string, string]> = [
    ['Nguyễn Văn An', 'Phòng Kỹ thuật', 'Kỹ sư trưởng'],
    ['Trần Thị Bình', 'Kho vận', 'Thủ kho'],
    ['Lê Hoàng Cường', 'Phòng Vận hành', 'Trưởng ca vận hành'],
    ['Phạm Minh Đức', 'Phòng Kỹ thuật', 'Kỹ sư điện'],
    ['Võ Thị Hạnh', 'Kho vận', 'Kế toán kho'],
    ['Đặng Quốc Khánh', 'Phòng Vận hành', 'Nhân viên vận hành'],
    ['Bùi Thị Lan', 'Hành chính', 'Chuyên viên hành chính'],
    ['Ngô Văn Minh', 'Đội bảo trì', 'Tổ trưởng bảo trì'],
    ['Hoàng Thu Hà', 'Kho vận', 'Nhân viên kho'],
    ['Trịnh Quang Huy', 'Đội thi công số 1', 'Chỉ huy công trường'],
  ];
  st.employees = people.map(([name, department, position], index) => ({
    id: uuid(),
    name,
    code: `NV${String(index + 1).padStart(3, '0')}`,
    department,
    position,
    email: `nv${String(index + 1).padStart(3, '0')}@savina.example`,
    hasWarehouseAccess: department === 'Kho vận',
  }));
  type Seed = readonly [string, 'INDUSTRIAL' | 'IT_OFFICE' | 'TOOL_PPE' | 'VEHICLE', number];
  const seeds: readonly Seed[] = [
    ['Laptop Dell Latitude 5440', 'IT_OFFICE', 26_500_000], ['Laptop Lenovo ThinkPad T14', 'IT_OFFICE', 24_800_000], ['Laptop HP ProBook 450 G10', 'IT_OFFICE', 19_900_000],
    ['Laptop HP ProBook 450 G10 (dự phòng)', 'IT_OFFICE', 19_900_000], ['Màn hình Dell U2424H 24 inch', 'IT_OFFICE', 6_200_000], ['Máy in HP LaserJet M404dn', 'IT_OFFICE', 7_400_000],
    ['Máy chiếu Epson EB-X51', 'IT_OFFICE', 11_800_000], ['Máy tính bảng Samsung Galaxy Tab S9', 'IT_OFFICE', 17_500_000], ['Điện thoại Samsung Galaxy A54', 'IT_OFFICE', 8_200_000],
    ['Điện thoại Samsung Galaxy A54 (công trường)', 'IT_OFFICE', 8_200_000], ['Máy scan Canon DR-C225', 'IT_OFFICE', 9_600_000], ['iPad Pro 11 inch', 'IT_OFFICE', 22_000_000],
    ['Bộ dụng cụ cơ khí Stanley 120 chi tiết', 'TOOL_PPE', 4_800_000], ['Máy khoan Bosch GSB 18V', 'TOOL_PPE', 5_600_000], ['Camera nhiệt FLIR E6', 'TOOL_PPE', 62_000_000],
    ['Megohm kế Fluke 1550C', 'TOOL_PPE', 78_000_000], ['Bộ dây an toàn toàn thân', 'TOOL_PPE', 3_100_000], ['Thang nhôm rút 5m', 'TOOL_PPE', 2_700_000],
    ['Máy cắt cầm tay Makita', 'TOOL_PPE', 3_900_000], ['Máy hàn Jasic 250A', 'TOOL_PPE', 6_800_000], ['Xe bán tải Ford Ranger 51C-123.45', 'VEHICLE', 780_000_000],
    ['Xe bán tải Toyota Hilux 51C-678.90', 'VEHICLE', 850_000_000], ['Xe tải Hyundai 2,5 tấn 51D-246.80', 'VEHICLE', 640_000_000], ['Xe máy Honda Wave 59X1-135.79', 'VEHICLE', 19_000_000],
    ['Xe máy Honda Wave 59X1-246.81', 'VEHICLE', 19_000_000], ['Xe nâng điện 1,5 tấn', 'VEHICLE', 320_000_000], ['Máy phát điện Cummins 100kVA', 'INDUSTRIAL', 420_000_000],
    ['Máy nén khí Pegasus 7,5kW', 'INDUSTRIAL', 38_000_000], ['Máy bơm nước Ebara 5,5kW', 'INDUSTRIAL', 21_000_000], ['Tủ điện di động công trường', 'INDUSTRIAL', 28_000_000],
    ['Máy cắt plasma Hypertherm', 'INDUSTRIAL', 96_000_000], ['Máy hàn MIG Lincoln 350', 'INDUSTRIAL', 54_000_000], ['Bộ giàn giáo khung 20 bộ', 'INDUSTRIAL', 36_000_000],
    ['Máy lọc dầu máy biến áp', 'INDUSTRIAL', 185_000_000], ['Thiết bị thử rơ le Omicron CMC 356', 'INDUSTRIAL', 640_000_000], ['Máy đo điện trở tiếp địa Kyoritsu 4105A', 'INDUSTRIAL', 17_500_000],
  ];
  const prefix = { IT_OFFICE: 'IT', TOOL_PPE: 'DC', VEHICLE: 'PT', INDUSTRIAL: 'CN' } as const;
  const counters: Record<string, number> = {};
  seeds.forEach(([name, category, price], index) => {
    counters[category] = (counters[category] ?? 0) + 1;
    const status = [5, 14, 27, 33].includes(index) ? 'MAINTENANCE' : [8, 22].includes(index) ? 'STOPPED' : [11, 18].includes(index) ? 'DISPOSED' : 'OPERATING';
    const assigned = status === 'OPERATING' && index % 2 === 0 && index < 30 ? st.employees[index % st.employees.length] : undefined;
    st.custody.push({
      id: uuid(),
      code: `TS-${prefix[category]}-${String(counters[category]).padStart(3, '0')}`,
      name,
      category: category === 'TOOL_PPE' ? 'TOOL' : 'ROTABLE',
      unit: 'Cái',
      minStock: 0,
      maxStock: 0,
      isSerialized: false,
      trackingMode: 'NONE',
      serialNumber: `SN${hex(8)}`,
      purchasePrice: price,
      currency: 'VND',
      isActive: true,
      kind: 'STOCK',
      status,
      assetCategory: category,
      assignedEmployeeId: assigned?.id,
      assignedAt: assigned ? ago(now, int(5, 300)).toISOString() : undefined,
      createdAt: ago(now, int(100, 900)).toISOString(),
      createdBy: pick(PEOPLE),
    });
  });
}

// ---------------------------------------------------------------- Yêu cầu cấp vật tư từ Quy trình

function buildRequisitions(st: DemoStore): void {
  const pool = shuffle(st.cells.filter((cell) => cell.row && trackingOf(cell.mat) === 'NONE' && cell.wh.code === 'KHO-1'));
  const equipment = st.assets.filter((asset) => asset.type === 'EQUIPMENT');
  for (let index = 0; index < 6; index += 1) {
    const created = ago(st.now, int(0, 14), int(8, 16));
    const orderCode = `PR-${created.getFullYear()}${pad(created.getMonth() + 1)}${pad(created.getDate())}-${hex(6)}`;
    const lines = pool.slice(index * 3, index * 3 + 3).map((cell) => ({ materialCode: cell.mat.code, materialName: cell.mat.name, quantity: qtyFor(cell.mat, 30), unit: cell.mat.unit }));
    st.requisitions.push({
      orderCode,
      instanceId: uuid(),
      title: `Yêu cầu vật tư bảo trì ${equipment[index % equipment.length].code}`,
      procedureStatus: index < 4 ? 'completed' : 'in_progress',
      createdAt: created.toISOString(),
      parentInstanceId: uuid(),
      parentCode: `QT-${created.getFullYear()}-${String(1000 + index)}`,
      assetCode: equipment[index % equipment.length].code,
      lines,
      fulfilment: { orderCode, status: index === 1 ? 'PARTIAL' : 'OPEN', documentCodes: [] },
    });
  }
}

// ---------------------------------------------------------------- Đọc: danh sách, lọc, phân trang

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const STATUS_LABEL: Readonly<Record<StockDocumentStatus, string>> = {
  DRAFT: 'Nháp',
  PENDING: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Từ chối',
  POSTED: 'Đã ghi sổ',
  CANCELLED: 'Đã huỷ',
};
/** Sơ đồ chuyển trạng thái của module (stock-document-policy). */
const TRANSITIONS: Readonly<Record<StockDocumentStatus, readonly StockDocumentStatus[]>> = {
  DRAFT: ['PENDING', 'POSTED', 'CANCELLED'],
  PENDING: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['POSTED', 'CANCELLED'],
  REJECTED: ['DRAFT'],
  POSTED: [],
  CANCELLED: [],
};

const copy = <T extends object>(value: T): T => ({ ...value });
const copyDoc = (doc: StockDocument): StockDocument => ({ ...doc, lines: doc.lines.map((line) => ({ ...line })) });
const normalizeSource = (value?: string | null) => (value?.trim().toLowerCase() || 'manual');
const includesText = (haystack: (string | undefined)[], needle: string) => haystack.some((item) => item?.toLowerCase().includes(needle));
const localDate = (iso: string) => ymd(new Date(iso));

function paging(q: URLSearchParams): { limit: number; offset: number } {
  const size = Math.trunc(Number(q.get('limit')));
  const skip = Math.trunc(Number(q.get('offset')));
  return { limit: Number.isFinite(size) && size > 0 ? Math.min(size, 200) : 50, offset: Number.isFinite(skip) && skip > 0 ? skip : 0 };
}

function validateDocQuery(q: URLSearchParams): void {
  const docTypes = [q.get('docType'), ...(q.get('docTypes')?.split(',') ?? [])].filter(Boolean) as string[];
  if (docTypes.some((type) => !(STOCK_DOCUMENT_TYPES as readonly string[]).includes(type))) throw fail('Loại chứng từ không hợp lệ.');
  const status = q.get('status');
  if (status && !(STOCK_DOCUMENT_STATUSES as readonly string[]).includes(status)) throw fail('Trạng thái chứng từ không hợp lệ.');
  for (const date of [q.get('fromDate'), q.get('toDate')]) if (date && !DATE_PATTERN.test(date)) throw fail('Ngày lọc phải có dạng YYYY-MM-DD.');
  const from = q.get('fromDate');
  const to = q.get('toDate');
  if (from && to && from > to) throw fail('Từ ngày phải trước hoặc bằng đến ngày.');
}

function docMatches(doc: StockDocument, q: URLSearchParams, normalized: boolean): boolean {
  const docTypes = q.get('docTypes')?.split(',').filter(Boolean);
  const warehouse = q.get('warehouseCode');
  const source = q.get('sourceType');
  const from = q.get('fromDate');
  const to = q.get('toDate');
  const search = q.get('search')?.trim().toLowerCase();
  return (
    (!q.get('docType') || doc.docType === q.get('docType')) &&
    (!docTypes?.length || docTypes.includes(doc.docType)) &&
    (!q.get('status') || doc.status === q.get('status')) &&
    (!warehouse || doc.warehouseCode === warehouse || doc.targetWarehouseCode === warehouse) &&
    (!source || (normalized ? normalizeSource(doc.sourceType) : doc.sourceType) === source) &&
    (!from || doc.documentDate >= from) &&
    (!to || doc.documentDate <= to) &&
    (!search || includesText([doc.code, ...doc.lines.flatMap((line) => [line.materialCode, line.materialName])], search))
  );
}

function listDocuments(st: DemoStore, q: URLSearchParams): StockDocumentPage {
  validateDocQuery(q);
  const { limit, offset } = paging(q);
  const filtered = st.documents.filter((doc) => docMatches(doc, q, false)).sort(compareDocuments);
  return { items: filtered.slice(offset, offset + limit).map(copyDoc), total: filtered.length, limit, offset };
}

/** Gộp chứng từ và bút toán cũ chưa có chứng từ, như `PostgresStockMovementStore`: lọc, sắp xếp chung rồi mới cắt trang. */
function listMovements(st: DemoStore, q: URLSearchParams): StockMovementPage {
  validateDocQuery(q);
  const kind = q.get('kind');
  const search = q.get('search')?.trim().toLowerCase().slice(0, 100);
  const { limit, offset } = paging(q);
  const docType = q.get('docType');
  const status = q.get('status');
  const warehouse = q.get('warehouseCode');
  const source = q.get('sourceType');
  const from = q.get('fromDate');
  const to = q.get('toDate');
  const entries: StockMovementEntry[] = [];
  if (kind !== 'legacy') {
    for (const doc of st.documents) {
      if (!docMatches(doc, q, true)) continue;
      const first = doc.lines[0];
      entries.push({
        kind: 'document',
        id: doc.id,
        code: doc.code,
        type: doc.docType,
        status: doc.status,
        warehouseCode: doc.warehouseCode,
        targetWarehouseCode: doc.targetWarehouseCode,
        occurredAt: doc.postedAt ?? doc.createdAt,
        movementDate: doc.documentDate,
        sourceType: normalizeSource(doc.sourceType),
        sourceId: doc.sourceId,
        lineCount: Math.max(doc.lines.length, 1),
        quantityTotal: doc.lines.reduce((sum, line) => sum + line.quantity, 0),
        materialCode: first?.materialCode,
        materialName: first?.materialName,
        createdBy: doc.createdBy,
        note: doc.note,
      });
    }
  }
  if (kind !== 'document' && !docType) {
    for (const tx of st.transactions) {
      if (tx.documentId) continue;
      const material = st.matById.get(tx.materialId);
      const wh = st.whById.get(tx.warehouseId);
      const legacyStatus: StockDocumentStatus = tx.workflowStatus === 'APPROVED' ? 'POSTED' : tx.workflowStatus === 'PENDING' ? 'PENDING' : tx.workflowStatus === 'REJECTED' ? 'REJECTED' : 'CANCELLED';
      const date = localDate(tx.createdAt);
      if (status && legacyStatus !== status) continue;
      if (warehouse && wh?.code !== warehouse) continue;
      if (source && normalizeSource(tx.referenceType) !== source) continue;
      if (from && date < from) continue;
      if (to && date > to) continue;
      if (search && !includesText([tx.transactionCode, material?.code, material?.name], search)) continue;
      entries.push({
        kind: 'legacy',
        id: tx.id,
        code: tx.transactionCode,
        type: tx.type,
        status: legacyStatus,
        warehouseCode: wh?.code ?? '',
        occurredAt: tx.createdAt,
        movementDate: date,
        sourceType: normalizeSource(tx.referenceType),
        sourceId: tx.referenceId,
        lineCount: 1,
        quantityTotal: Math.abs(tx.quantity),
        materialCode: material?.code,
        materialName: material?.name,
        createdBy: tx.createdBy,
        note: tx.note,
      });
    }
  }
  entries.sort((left, right) => right.occurredAt.localeCompare(left.occurredAt) || right.id.localeCompare(left.id));
  const pendingCount = st.documents.filter((doc) => doc.status === 'PENDING' && (!warehouse || doc.warehouseCode === warehouse || doc.targetWarehouseCode === warehouse)).length;
  return { rows: entries.slice(offset, offset + limit), total: entries.length, limit, offset, pendingCount };
}

function findDocument(st: DemoStore, key: string): Mut<StockDocument> {
  const found = st.documents.find((doc) => doc.id === key || doc.code === key);
  if (!found) throw fail(`Không tìm thấy chứng từ kho ${key}.`);
  return found;
}

// ---------------------------------------------------------------- Đọc: tồn, lô, serial, giữ hàng

function stockRowsOf(st: DemoStore, code: string): MaterialInventory[] {
  const warehouse = st.whByCode.get(code);
  if (!warehouse) throw fail(`Không tìm thấy kho ${code}.`);
  return st.stock.filter((row) => row.warehouseId === warehouse.id).map(copy);
}

function lotsOf(st: DemoStore, materialCode: string): Lot[] {
  return st.lots
    .filter((lot) => lot.materialCode === materialCode)
    .sort((left, right) => (left.expiresOn ?? '9999').localeCompare(right.expiresOn ?? '9999') || left.lotNo.localeCompare(right.lotNo))
    .map((lot) => ({ ...lot, balances: lot.balances.map(copy) }));
}

function suggestLots(st: DemoStore, q: URLSearchParams): LotSuggestion {
  const materialCode = q.get('materialCode') ?? '';
  const warehouseCode = q.get('warehouseCode') ?? '';
  const requested = Number(q.get('quantity')) || 0;
  const today = ymd(st.now);
  const candidates = lotsOf(st, materialCode)
    .filter((lot) => lot.qualityStatus === 'PASSED' && (!lot.expiresOn || lot.expiresOn >= today))
    .map((lot) => ({ lot, available: lot.balances.find((balance) => balance.warehouseCode === warehouseCode)?.available ?? 0 }))
    .filter((item) => item.available > 0);
  let left = requested;
  const lines = candidates.flatMap(({ lot, available }) => {
    if (left <= 0) return [];
    const quantity = Math.min(available, left);
    left -= quantity;
    return [{ lotId: lot.id, lotNo: lot.lotNo, expiresOn: lot.expiresOn, manufacturedOn: lot.manufacturedOn, available, quantity }];
  });
  const allocated = round3(requested - Math.max(left, 0));
  return { materialCode, warehouseCode, requested, allocated, shortage: round3(Math.max(left, 0)), lines };
}

function serialsOf(st: DemoStore, materialCode?: string): SerialTracking[] {
  return st.serials.filter((serial) => !materialCode || serial.materialCode === materialCode).map(copy);
}

function coverageOf(st: DemoStore, materialCode: string): SerialCoverage[] {
  const material = st.matByCode.get(materialCode);
  if (!material) return [];
  return st.stock
    .filter((row) => row.materialId === material.id)
    .map((row) => {
      const warehouse = st.whById.get(row.warehouseId) as Mut<Warehouse>;
      const serialized = st.serials.filter((serial) => serial.materialId === material.id && serial.currentWarehouseId === row.warehouseId && serial.stockState === 'IN_STOCK').length;
      return { warehouseCode: warehouse.code, warehouseName: warehouse.name, quantity: row.quantity, serialized, unassigned: Math.max(row.quantity - serialized, 0) };
    });
}

function serialHistory(st: DemoStore, number: string, materialCode?: string): SerialHistory {
  const serial = st.serials.find((item) => item.serialNumber.toLowerCase() === number.toLowerCase() && (!materialCode || item.materialCode === materialCode));
  if (!serial) throw fail(`Không tìm thấy serial ${number}.`);
  const material = st.matById.get(serial.materialId) as Mut<Material>;
  const movements: SerialMovement[] = [];
  const docs = st.documents.filter((doc) => doc.status === 'POSTED' && doc.lines.some((line) => line.materialId === serial.materialId && line.serials?.includes(serial.serialNumber))).sort((a, b) => (a.postedAt ?? '').localeCompare(b.postedAt ?? ''));
  for (const doc of docs) {
    const outbound = doc.lines.some((line) => line.serials?.includes(serial.serialNumber) && line.direction === 'OUT');
    movements.push({
      id: uuid(),
      movementType: doc.reversesDocumentId ? 'REVERSAL' : doc.docType === 'ISSUE_WARRANTY' ? 'WARRANTY_ISSUE' : doc.docType === 'TRANSFER' ? 'TRANSFER' : doc.docType === 'RECEIPT_SALES_RETURN' ? 'RETURN' : doc.docType === 'ADJUSTMENT' ? 'ADJUSTMENT' : outbound ? 'ISSUE' : 'RECEIPT',
      fromWarehouseCode: outbound ? doc.warehouseCode : undefined,
      toWarehouseCode: doc.docType === 'TRANSFER' ? doc.targetWarehouseCode : outbound ? undefined : doc.warehouseCode,
      documentId: doc.id,
      documentCode: doc.code,
      docType: doc.docType,
      sourceType: doc.sourceType,
      sourceId: doc.sourceId,
      stockState: outbound && doc.docType !== 'TRANSFER' ? 'ISSUED' : 'IN_STOCK',
      qualityStatus: serial.qualityStatus ?? 'PASSED',
      occurredAt: doc.postedAt ?? doc.createdAt,
      actorId: doc.postedBy ?? doc.createdBy,
    });
  }
  if (!movements.some((movement) => movement.movementType === 'RECEIPT')) {
    const home = serial.currentWarehouseId ? st.whById.get(serial.currentWarehouseId) : undefined;
    movements.unshift({ id: uuid(), movementType: 'RECEIPT', toWarehouseCode: home?.code, stockState: 'IN_STOCK', qualityStatus: 'PASSED', occurredAt: serial.createdAt, actorId: pick(PEOPLE) });
  }
  const lastIssueDoc = [...docs].reverse().find((doc) => isIssue(doc.docType) && doc.lines.some((line) => line.serials?.includes(serial.serialNumber)));
  const warehouse = serial.currentWarehouseId ? st.whById.get(serial.currentWarehouseId) : undefined;
  return {
    id: serial.id,
    serialNumber: serial.serialNumber,
    materialId: serial.materialId,
    materialCode: material.code,
    materialName: material.name,
    warehouseCode: warehouse?.code,
    stockState: serial.stockState,
    currentStatus: serial.currentStatus,
    qualityStatus: serial.qualityStatus ?? 'PASSED',
    lastIssue: lastIssueDoc ? { documentId: lastIssueDoc.id, documentCode: lastIssueDoc.code, docType: lastIssueDoc.docType, warehouseCode: lastIssueDoc.warehouseCode, sourceType: lastIssueDoc.sourceType, sourceId: lastIssueDoc.sourceId, issuedAt: lastIssueDoc.postedAt ?? lastIssueDoc.createdAt } : undefined,
    issuedAt: lastIssueDoc?.postedAt,
    movements,
  };
}

function rootOf(st: DemoStore, asset: Mut<Asset>): Mut<Asset> {
  let cursor = asset;
  for (let guard = 0; guard < 8 && cursor.parentId; guard += 1) {
    const parent = st.assets.find((item) => item.id === cursor.parentId);
    if (!parent) break;
    cursor = parent;
  }
  return cursor;
}

function itemsOf(st: DemoStore): InventoryItem[] {
  const items: InventoryItem[] = [];
  for (const material of st.materials) {
    if (material.kind !== 'STOCK') continue;
    const available = st.stock.filter((row) => row.materialId === material.id).reduce((sum, row) => sum + row.available, 0);
    items.push({ code: material.code, name: material.name, kind: 'STOCK', unit: material.unit, category: material.category, type: material.tradeCategory, status: material.isActive ? 'OPERATING' : 'DISPOSED', available });
  }
  for (const asset of st.assets) {
    const parent = asset.parentId ? st.assets.find((item) => item.id === asset.parentId) : undefined;
    const root = rootOf(st, asset);
    items.push({ code: asset.code, name: asset.name, kind: 'ASSET', unit: asset.unit, type: asset.type, status: asset.status, usageState: asset.usageState, available: 0, installedAtCode: parent?.code, installedAtName: parent?.name, rootCode: root.code, rootName: root.name });
  }
  return items;
}

function itemProfile(st: DemoStore, code: string): Asset {
  const asset = st.assets.find((item) => item.code === code);
  if (asset) return copy(asset);
  const material = st.matByCode.get(code) ?? st.custody.find((item) => item.code === code);
  if (!material) throw fail(`Không tìm thấy thiết bị ${code}.`);
  return {
    id: material.id,
    code: material.code,
    name: material.name,
    type: material.tradeCategory ?? 'Vật tư',
    serialNumber: material.serialNumber,
    status: material.isActive ? 'OPERATING' : 'DISPOSED',
    criticality: 'LOW',
    taskTemplate: [],
    unit: material.unit,
    purchasePrice: material.purchasePrice,
    currency: material.currency,
    manufacturer: material.manufacturer,
    supplier: material.supplier,
    createdAt: material.createdAt ?? st.now.toISOString(),
    updatedAt: material.createdAt ?? st.now.toISOString(),
  };
}

function sparePartsOf(st: DemoStore, assetCode: string): AssetBomLine[] {
  const spare = st.materials.filter((material) => material.kind === 'STOCK' && material.isActive && material.category === 'SPARE_PART');
  const seed = [...assetCode].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return Array.from({ length: 3 }, (_, index) => spare[(seed + index * 7) % spare.length]).map((material, index) => ({
    id: `${assetCode}-bom-${index + 1}`,
    materialCode: material.code,
    materialName: material.name,
    unit: material.unit,
    standardQuantity: index + 1,
    isCriticalSpare: index === 0,
  }));
}

function reportRange(q: URLSearchParams, now: Date): { fromDate: string; toDate: string } {
  const fromDate = q.get('fromDate') || `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
  const toDate = q.get('toDate') || ymd(now);
  for (const date of [fromDate, toDate]) if (!DATE_PATTERN.test(date)) throw fail('Ngày lọc phải có dạng YYYY-MM-DD.');
  if (fromDate > toDate) throw fail('Từ ngày phải trước hoặc bằng đến ngày.');
  return { fromDate, toDate };
}

function stockReport(st: DemoStore, q: URLSearchParams): StockReport {
  const groupBy = (q.get('groupBy') as 'WAREHOUSE' | 'LOT' | 'SERIAL' | null) ?? 'WAREHOUSE';
  const { limit, offset } = paging(q);
  const search = q.get('search')?.trim().toLowerCase();
  const warehouse = q.get('warehouseCode');
  const category = q.get('category');
  const materialCode = q.get('materialCode');
  const includeZero = q.get('includeZero') === 'true';
  const quality = q.get('qualityStatus');
  const matchMaterial = (material?: Mut<Material>) =>
    Boolean(material) && (!search || includesText([material?.code, material?.name], search)) && (!category || material?.tradeCategory === category) && (!materialCode || material?.code === materialCode);
  const base = { limit, offset, asOf: st.now.toISOString() };
  const columns = (material: Mut<Material>) => ({ materialId: material.id, materialCode: material.code, materialName: material.name, unit: material.unit, category: material.tradeCategory });
  const available = (onHand: number, reserved: number, blocked: number) => Math.max(round3(onHand - reserved - blocked), 0);

  if (groupBy === 'SERIAL') {
    const state = q.get('stockState') ?? 'IN_STOCK';
    const rows = st.serials
      .filter((serial) => matchMaterial(st.matById.get(serial.materialId)) && (state === 'ALL' || serial.stockState === state) && (!warehouse || st.whById.get(serial.currentWarehouseId ?? '')?.code === warehouse) && (!quality || serial.qualityStatus === quality))
      .sort((left, right) => (left.materialCode ?? '').localeCompare(right.materialCode ?? '') || left.serialNumber.localeCompare(right.serialNumber));
    const inStock = rows.filter((serial) => serial.stockState === 'IN_STOCK');
    return {
      ...base,
      groupBy: 'SERIAL',
      total: rows.length,
      totals: { serials: rows.length, inStock: inStock.length, blocked: inStock.filter((serial) => serial.qualityStatus !== 'PASSED').length, available: inStock.filter((serial) => serial.qualityStatus === 'PASSED').length },
      rows: rows.slice(offset, offset + limit).map((serial) => {
        const wh = serial.currentWarehouseId ? st.whById.get(serial.currentWarehouseId) : undefined;
        return { ...columns(st.matById.get(serial.materialId) as Mut<Material>), serialId: serial.id, serialNumber: serial.serialNumber, warehouseId: wh?.id, warehouseCode: wh?.code, warehouseName: wh?.name, stockState: serial.stockState, qualityStatus: serial.qualityStatus ?? 'PASSED', updatedAt: serial.createdAt };
      }),
    };
  }
  if (groupBy === 'LOT') {
    const within = Number(q.get('expiringWithinDays'));
    const today = new Date(`${ymd(st.now)}T00:00:00`).getTime();
    const rows = st.lots
      .flatMap((lot) => lot.balances.map((balance) => ({ lot, balance })))
      .filter(({ lot, balance }) => {
        const days = lot.expiresOn ? Math.round((new Date(`${lot.expiresOn}T00:00:00`).getTime() - today) / DAY_MS) : undefined;
        return (
          matchMaterial(st.matById.get(lot.materialId)) &&
          (includeZero || balance.quantity > 0) &&
          (!warehouse || balance.warehouseCode === warehouse) &&
          (!quality || lot.qualityStatus === quality) &&
          (!Number.isFinite(within) || within <= 0 || (days !== undefined && days <= within))
        );
      })
      .sort((left, right) => (left.lot.expiresOn ?? '9999').localeCompare(right.lot.expiresOn ?? '9999') || left.lot.lotNo.localeCompare(right.lot.lotNo));
    const totals = rows.reduce((sum, { balance }) => ({ onHand: sum.onHand + balance.quantity, reserved: sum.reserved + balance.quantityReserved, blocked: sum.blocked + balance.quantityBlocked }), { onHand: 0, reserved: 0, blocked: 0 });
    return {
      ...base,
      groupBy: 'LOT',
      total: rows.length,
      totals: { ...totals, available: available(totals.onHand, totals.reserved, totals.blocked) },
      rows: rows.slice(offset, offset + limit).map(({ lot, balance }) => ({
        ...columns(st.matById.get(lot.materialId) as Mut<Material>),
        lotId: lot.id,
        lotNo: lot.lotNo,
        warehouseId: balance.warehouseId,
        warehouseCode: balance.warehouseCode,
        warehouseName: balance.warehouseName ?? balance.warehouseCode,
        manufacturedOn: lot.manufacturedOn,
        expiresOn: lot.expiresOn,
        daysToExpiry: lot.expiresOn ? Math.round((new Date(`${lot.expiresOn}T00:00:00`).getTime() - today) / DAY_MS) : undefined,
        qualityStatus: lot.qualityStatus,
        onHand: balance.quantity,
        reserved: balance.quantityReserved,
        blocked: balance.quantityBlocked,
        available: balance.available,
      })),
    };
  }
  const rows = st.stock
    .filter((row) => matchMaterial(st.matById.get(row.materialId)) && (includeZero || row.quantity > 0) && (!warehouse || st.whById.get(row.warehouseId)?.code === warehouse))
    .sort((left, right) => (st.whById.get(left.warehouseId)?.code ?? '').localeCompare(st.whById.get(right.warehouseId)?.code ?? '') || (st.matById.get(left.materialId)?.code ?? '').localeCompare(st.matById.get(right.materialId)?.code ?? ''));
  const totals = rows.reduce((sum, row) => ({ onHand: sum.onHand + row.quantity, reserved: sum.reserved + row.quantityReserved, blocked: sum.blocked + row.quantityBlocked, stockValue: sum.stockValue + row.quantity * (row.avgCost ?? 0) }), { onHand: 0, reserved: 0, blocked: 0, stockValue: 0 });
  return {
    ...base,
    groupBy: 'WAREHOUSE',
    total: rows.length,
    totals: { onHand: round3(totals.onHand), reserved: round3(totals.reserved), blocked: round3(totals.blocked), available: available(totals.onHand, totals.reserved, totals.blocked), stockValue: round2(totals.stockValue) },
    rows: rows.slice(offset, offset + limit).map((row) => {
      const warehouse = st.whById.get(row.warehouseId) as Mut<Warehouse>;
      return { ...columns(st.matById.get(row.materialId) as Mut<Material>), warehouseId: warehouse.id, warehouseCode: warehouse.code, warehouseName: warehouse.name, onHand: row.quantity, reserved: row.quantityReserved, blocked: row.quantityBlocked, available: available(row.quantity, row.quantityReserved, row.quantityBlocked), avgCost: row.avgCost ?? 0, stockValue: round2(row.quantity * (row.avgCost ?? 0)) };
    }),
  };
}

const CATEGORY_DOC_TYPES: Readonly<Record<StockMovementCategory, readonly StockDocumentType[]>> = {
  RECEIPT: ['RECEIPT_PURCHASE', 'RECEIPT_OTHER'],
  ISSUE: ['ISSUE_SALES', 'ISSUE_PROJECT', 'ISSUE_WARRANTY', 'ISSUE_OTHER'],
  TRANSFER: ['TRANSFER', 'RECEIPT_TRANSFER', 'ISSUE_TRANSFER'],
  SALES_RETURN: ['RECEIPT_SALES_RETURN'],
  ADJUSTMENT: ['ADJUSTMENT'],
  REVERSAL: [],
};
const CATEGORY_LEDGER_TYPES: Readonly<Record<StockMovementCategory, readonly TransactionType[]>> = {
  RECEIPT: ['IMPORT', 'RETURN'],
  ISSUE: ['EXPORT', 'BORROW'],
  TRANSFER: ['TRANSFER_IN', 'TRANSFER_OUT'],
  SALES_RETURN: [],
  ADJUSTMENT: ['ADJUST'],
  REVERSAL: [],
};

function classify(doc: StockDocument | undefined, type: TransactionType): StockMovementCategory {
  if (doc?.reversesDocumentId) return 'REVERSAL';
  for (const category of STOCK_MOVEMENT_CATEGORIES) {
    if (doc ? CATEGORY_DOC_TYPES[category].includes(doc.docType) : CATEGORY_LEDGER_TYPES[category].includes(type)) return category;
  }
  return type === 'IMPORT' || type === 'TRANSFER_IN' || type === 'RETURN' ? 'RECEIPT' : 'ISSUE';
}

function movementReport(st: DemoStore, q: URLSearchParams): StockMovementReport {
  const { fromDate, toDate } = reportRange(q, st.now);
  const { limit, offset } = paging(q);
  const warehouse = q.get('warehouseCode');
  const docType = q.get('docType');
  const category = q.get('category');
  const search = q.get('search')?.trim().toLowerCase();
  const docs = new Map(st.documents.map((doc) => [doc.id, doc]));
  const lines: StockMovementLine[] = [];
  for (const tx of [...st.transactions].sort(compareTransactions)) {
    const date = localDate(tx.createdAt);
    if (date < fromDate || date > toDate || tx.workflowStatus !== 'APPROVED') continue;
    const doc = tx.documentId ? docs.get(tx.documentId) : undefined;
    const wh = st.whById.get(tx.warehouseId);
    const material = st.matById.get(tx.materialId);
    if (!wh || !material) continue;
    if (warehouse && wh.code !== warehouse) continue;
    if (docType && doc?.docType !== docType) continue;
    const kind = classify(doc, tx.type);
    if (category && kind !== category) continue;
    if (search && !includesText([tx.transactionCode, doc?.code, material.code, material.name], search)) continue;
    lines.push({
      transactionId: tx.id,
      transactionCode: tx.transactionCode,
      postedAt: tx.createdAt,
      category: kind,
      ledgerType: tx.type,
      documentId: doc?.id,
      documentCode: doc?.code,
      docType: doc?.docType,
      reversesDocumentCode: doc?.reversesDocumentId ? docs.get(doc.reversesDocumentId)?.code : undefined,
      warehouseCode: wh.code,
      warehouseName: wh.name,
      materialCode: material.code,
      materialName: material.name,
      unit: material.unit,
      quantity: tx.quantity,
      unitCost: tx.unitCost,
      value: round2(Math.abs(tx.quantity) * tx.unitCost),
      createdBy: tx.createdBy,
      note: tx.note,
    });
  }
  const empty = (): Mut<StockMovementAmounts> => ({ quantityIn: 0, quantityOut: 0, valueIn: 0, valueOut: 0, entries: 0 });
  const addTo = (target: Mut<StockMovementAmounts>, line: StockMovementLine) => {
    if (line.quantity > 0) {
      target.quantityIn = round3(target.quantityIn + line.quantity);
      target.valueIn = round2(target.valueIn + line.value);
    } else {
      target.quantityOut = round3(target.quantityOut + Math.abs(line.quantity));
      target.valueOut = round2(target.valueOut + line.value);
    }
    target.entries += 1;
  };
  const totals = empty();
  const summary = new Map(STOCK_MOVEMENT_CATEGORIES.map((item) => [item, empty()]));
  const breakdown = new Map<string, Mut<StockMovementBreakdownRow>>();
  for (const line of lines) {
    addTo(totals, line);
    addTo(summary.get(line.category) as Mut<StockMovementAmounts>, line);
    const groupKey = `${line.category}|${line.docType ?? ''}|${line.warehouseCode}`;
    const row = breakdown.get(groupKey) ?? { ...empty(), category: line.category, docType: line.docType, warehouseCode: line.warehouseCode, warehouseName: line.warehouseName };
    addTo(row, line);
    breakdown.set(groupKey, row);
  }
  return {
    fromDate,
    toDate,
    summary: STOCK_MOVEMENT_CATEGORIES.map((item) => ({ category: item, ...(summary.get(item) as StockMovementAmounts) })),
    breakdown: [...breakdown.values()].sort((left, right) => STOCK_MOVEMENT_CATEGORIES.indexOf(left.category) - STOCK_MOVEMENT_CATEGORIES.indexOf(right.category) || left.warehouseCode.localeCompare(right.warehouseCode)),
    totals,
    lines: lines.slice(offset, offset + limit),
    total: lines.length,
    limit,
    offset,
  };
}

function approvalReport(st: DemoStore, q: URLSearchParams): StockApprovalReport {
  const { fromDate, toDate } = reportRange(q, st.now);
  const { limit, offset } = paging(q);
  const rows: StockApprovalReportRow[] = st.documents
    .filter((doc) => demoRequiresApproval(doc.docType, doc.sourceId) && doc.documentDate >= fromDate && doc.documentDate <= toDate && (!q.get('warehouseCode') || doc.warehouseCode === q.get('warehouseCode')) && (!q.get('docType') || doc.docType === q.get('docType')) && (!q.get('status') || doc.status === q.get('status')))
    .sort((left, right) => right.documentDate.localeCompare(left.documentDate) || compareDocuments(left, right))
    .map((doc) => {
      const warehouse = st.whById.get(doc.warehouseId) as Mut<Warehouse>;
      const posted = doc.status === 'POSTED';
      return {
        documentId: doc.id,
        documentCode: doc.code,
        docType: doc.docType,
        status: doc.status,
        documentDate: doc.documentDate,
        warehouseCode: doc.warehouseCode,
        warehouseName: warehouse.name,
        reason: doc.note,
        rejectReason: doc.rejectReason,
        createdBy: doc.createdBy,
        createdAt: doc.createdAt,
        submittedBy: doc.submittedBy,
        submittedAt: doc.submittedAt,
        approvedBy: doc.approvedBy,
        approvedAt: doc.approvedAt,
        rejectedBy: doc.rejectedBy,
        rejectedAt: doc.rejectedAt,
        postedBy: doc.postedBy,
        postedAt: doc.postedAt,
        lineCount: doc.lines.length,
        quantityIn: doc.lines.filter((line) => line.direction === 'IN').reduce((sum, line) => sum + line.quantity, 0),
        quantityOut: doc.lines.filter((line) => line.direction === 'OUT').reduce((sum, line) => sum + line.quantity, 0),
        value: posted ? round2(doc.lines.reduce((sum, line) => sum + (line.costAmount ?? line.quantity * line.unitCost), 0)) : 0,
      };
    });
  return { fromDate, toDate, rows: rows.slice(offset, offset + limit), total: rows.length, limit, offset };
}

function stocktakePage(st: DemoStore, q: URLSearchParams) {
  const { limit, offset } = paging(q);
  const search = q.get('search')?.trim().toLowerCase();
  const filtered = st.stocktakes.filter((item) => (!q.get('status') || item.status === q.get('status')) && (!q.get('warehouseCode') || item.warehouseCode === q.get('warehouseCode')) && (!search || includesText([item.code, item.title], search)));
  return { items: filtered.slice(offset, offset + limit).map(copy), total: filtered.length, limit, offset };
}

// ---------------------------------------------------------------- Ghi mô phỏng: chứng từ kho

function assertTransition(doc: StockDocument, to: StockDocumentStatus): void {
  const allowed = TRANSITIONS[doc.status].includes(to) && !(doc.status === 'DRAFT' && to === 'POSTED' && demoRequiresApproval(doc.docType, doc.sourceId));
  if (allowed) return;
  if (doc.status === 'POSTED') throw fail('Chứng từ đã ghi sổ không đổi trạng thái được; sai thì tạo chứng từ đảo.');
  if (doc.status === 'DRAFT' && to === 'POSTED') throw fail('Chứng từ này cần được duyệt trước khi ghi sổ.');
  throw fail(`Không thể chuyển chứng từ từ trạng thái ${STATUS_LABEL[doc.status]} sang ${STATUS_LABEL[to]}.`);
}

function lineFromInput(st: DemoStore, docType: StockDocumentType, input: StockDocumentLineInput, lineNo: number, warehouseId: string): Mut<StockDocumentLine> {
  const code = input?.materialCode?.trim();
  if (!code) throw fail(`Dòng ${lineNo}: thiếu mã vật tư.`);
  const material = st.matByCode.get(code);
  if (!material) throw fail(`Không tìm thấy vật tư ${code}.`);
  if (material.kind === 'SERVICE') throw fail(`Mặt hàng dịch vụ không quản lý tồn (${code}).`);
  const quantity = Number(input.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) throw fail(`Dòng ${lineNo}: số lượng phải là số dương.`);
  const cost = input.unitCost === undefined || input.unitCost === null ? undefined : Number(input.unitCost);
  if (cost !== undefined && (!Number.isFinite(cost) || cost < 0)) throw fail(`Dòng ${lineNo}: đơn giá không hợp lệ.`);
  if (docType === 'ADJUSTMENT' && !input.direction) throw fail(`Dòng ${lineNo}: chứng từ điều chỉnh phải ghi rõ tăng (IN) hay giảm (OUT).`);
  const direction = directionOf(docType, input.direction);
  if (input.direction && docType !== 'ADJUSTMENT' && input.direction !== direction) {
    throw fail(direction === 'IN' ? `Dòng ${lineNo}: chứng từ nhập chỉ có dòng nhập.` : `Dòng ${lineNo}: chứng từ xuất hoặc điều chuyển chỉ có dòng xuất.`);
  }
  if (input.reservationId && !isIssue(docType)) throw fail(`Dòng ${lineNo}: chỉ dòng của chứng từ xuất mới trừ vào giữ hàng.`);
  if (input.sourceLineId && docType !== 'RECEIPT_SALES_RETURN') throw fail(`Dòng ${lineNo}: chỉ dòng nhập trả hàng bán mới tham chiếu dòng xuất gốc.`);
  const serials = input.serials?.map((serial) => serial.trim()).filter(Boolean);
  if (serials?.length && input.lot) throw fail(`Dòng ${lineNo}: một dòng chỉ ghi lô hoặc serial, không ghi cả hai.`);
  if (serials && new Set(serials.map((serial) => serial.toUpperCase())).size !== serials.length) throw fail(`Dòng ${lineNo}: có serial bị trùng trong danh sách.`);
  const lotNo = input.lot?.lotNo?.trim();
  const lot = lotNo ? st.lots.find((item) => item.materialId === material.id && item.lotNo === lotNo) : undefined;
  return makeLine(st, lineNo, material, quantity, direction, cost ?? avgCostOf(st, warehouseId, material), {
    reservationId: input.reservationId?.trim() || undefined,
    serials: serials?.length ? serials : undefined,
    lotId: lot?.id,
    lotNo,
    lotExpiresOn: input.lot?.expiresOn ?? lot?.expiresOn,
    sourceLineId: input.sourceLineId?.trim() || undefined,
    note: input.note?.trim() || undefined,
  });
}

function requireTarget(docType: StockDocumentType, warehouse: string, target?: string): void {
  if (docType !== 'TRANSFER') return;
  if (!target) throw fail('Chứng từ điều chuyển phải có kho đến.');
  if (target === warehouse) throw fail('Kho nguồn và kho đích phải khác nhau.');
}

function warehouseOf(st: DemoStore, code: string): Mut<Warehouse> {
  const warehouse = st.whByCode.get(code);
  if (!warehouse) throw fail(`Không tìm thấy kho ${code}.`);
  return warehouse;
}

function createDocument(st: DemoStore, input: CreateStockDocumentRequest): StockDocument {
  const docType = input?.docType;
  if (!docType || !(STOCK_DOCUMENT_TYPES as readonly string[]).includes(docType)) throw fail('Loại chứng từ không hợp lệ.');
  const warehouseCode = input.warehouseCode?.trim();
  if (!warehouseCode) throw fail('Kho không được để trống.');
  const target = input.targetWarehouseCode?.trim() || undefined;
  requireTarget(docType, warehouseCode, target);
  const sourceId = input.sourceId?.trim() || undefined;
  if (sourceId && !UUID_PATTERN.test(sourceId)) throw fail('Mã chứng từ nguồn không hợp lệ.');
  const date = input.documentDate?.trim();
  if (date && (!DATE_PATTERN.test(date) || Number.isNaN(Date.parse(date)))) throw fail('Ngày chứng từ phải có dạng YYYY-MM-DD.');
  if (!Array.isArray(input.lines) || input.lines.length === 0) throw fail('Chứng từ phải có ít nhất một dòng.');
  const key = input.idempotencyKey?.trim();
  const existing = key ? st.documents.find((doc) => doc.idempotencyKey === key) : undefined;
  if (existing) return copyDoc(existing);
  const warehouse = warehouseOf(st, warehouseCode);
  const targetWarehouse = target ? warehouseOf(st, target) : undefined;
  const now = new Date();
  const doc: Mut<StockDocument> = {
    id: uuid(),
    code: uniqueCode(st, docType, now),
    docType,
    status: 'DRAFT',
    warehouseId: warehouse.id,
    warehouseCode: warehouse.code,
    targetWarehouseId: targetWarehouse?.id,
    targetWarehouseCode: targetWarehouse?.code,
    sourceType: input.sourceType?.trim() || undefined,
    sourceId,
    idempotencyKey: key,
    documentDate: date || ymd(now),
    note: input.note?.trim() || undefined,
    createdBy: ACTOR,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    lines: input.lines.map((line, index) => lineFromInput(st, docType, line, index + 1, warehouse.id)),
  };
  st.documents.push(doc);
  st.documents.sort(compareDocuments);
  return copyDoc(doc);
}

function updateDocument(st: DemoStore, key: string, input: UpdateStockDocumentRequest): StockDocument {
  const doc = findDocument(st, key);
  if (doc.status === 'POSTED') throw fail('Chứng từ đã ghi sổ không được sửa.');
  if (doc.status !== 'DRAFT' && doc.status !== 'REJECTED') {
    throw fail(`Chỉ sửa được chứng từ ở trạng thái Nháp hoặc Từ chối; chứng từ đang ở trạng thái ${STATUS_LABEL[doc.status]}.`);
  }
  const warehouseCode = input?.warehouseCode?.trim() || doc.warehouseCode;
  const target = input?.targetWarehouseCode !== undefined ? input.targetWarehouseCode.trim() || undefined : doc.targetWarehouseCode;
  requireTarget(doc.docType, warehouseCode, target);
  const date = input?.documentDate?.trim();
  if (date && (!DATE_PATTERN.test(date) || Number.isNaN(Date.parse(date)))) throw fail('Ngày chứng từ phải có dạng YYYY-MM-DD.');
  const warehouse = warehouseOf(st, warehouseCode);
  const targetWarehouse = target ? warehouseOf(st, target) : undefined;
  if (input?.lines && input.lines.length === 0) throw fail('Chứng từ phải có ít nhất một dòng.');
  const lines = input?.lines ? input.lines.map((line, index) => lineFromInput(st, doc.docType, line, index + 1, warehouse.id)) : undefined;
  doc.status = 'DRAFT';
  doc.warehouseId = warehouse.id;
  doc.warehouseCode = warehouse.code;
  doc.targetWarehouseId = targetWarehouse?.id;
  doc.targetWarehouseCode = targetWarehouse?.code;
  if (date) doc.documentDate = date;
  if (input?.note !== undefined) doc.note = input.note.trim() || undefined;
  if (lines) doc.lines = lines;
  doc.updatedAt = new Date().toISOString();
  return copyDoc(doc);
}

function stamped(doc: Mut<StockDocument>, to: StockDocumentStatus, patch: Partial<Mut<StockDocument>>): StockDocument {
  const at = new Date().toISOString();
  Object.assign(doc, { status: to, updatedAt: at }, patch);
  return copyDoc(doc);
}

function submitDocument(st: DemoStore, key: string): StockDocument {
  const doc = findDocument(st, key);
  assertTransition(doc, 'PENDING');
  if (doc.lines.length === 0) throw fail('Chứng từ không có dòng nào để gửi duyệt.');
  return stamped(doc, 'PENDING', { submittedBy: ACTOR, submittedAt: new Date().toISOString(), rejectReason: undefined, rejectedBy: undefined, rejectedAt: undefined });
}

function approveDocument(st: DemoStore, key: string): StockDocument {
  const doc = findDocument(st, key);
  assertTransition(doc, 'APPROVED');
  if (!st.allowSelfApproval && doc.createdBy === ACTOR) throw fail('Không được tự duyệt chứng từ do mình lập.');
  return stamped(doc, 'APPROVED', { approvedBy: ACTOR, approvedAt: new Date().toISOString() });
}

function rejectDocument(st: DemoStore, key: string, reason?: string): StockDocument {
  const text = reason?.trim();
  if (!text) throw fail('Phải ghi lý do từ chối.');
  const doc = findDocument(st, key);
  assertTransition(doc, 'REJECTED');
  return stamped(doc, 'REJECTED', { rejectedBy: ACTOR, rejectedAt: new Date().toISOString(), rejectReason: text });
}

function cancelDocument(st: DemoStore, key: string): StockDocument {
  const doc = findDocument(st, key);
  assertTransition(doc, 'CANCELLED');
  return stamped(doc, 'CANCELLED', { cancelledBy: ACTOR, cancelledAt: new Date().toISOString() });
}

// ---- Ghi sổ: kiểm tồn khả dụng, giữ hàng, lô, serial rồi mới cộng trừ tồn và sinh bút toán.

interface Projection {
  quantity: number;
  reserved: number;
  blocked: number;
}

function recalcLot(lot: Mut<Lot>): void {
  lot.quantity = round3(lot.balances.reduce((sum, balance) => sum + balance.quantity, 0));
}

function reservationItemFor(st: DemoStore, line: StockDocumentLine, warehouseId: string): { reservation: Mut<Reservation>; item: Mut<ReservationItem> } | undefined {
  const reservation = line.reservationId ? st.reservations.find((item) => item.id === line.reservationId) : undefined;
  if (!reservation) return undefined;
  const item = reservation.items?.find((candidate) => candidate.materialId === line.materialId && candidate.warehouseId === warehouseId) ?? reservation.items?.find((candidate) => candidate.materialId === line.materialId);
  return item ? { reservation, item: item as Mut<ReservationItem> } : undefined;
}

function postDocument(st: DemoStore, doc: Mut<StockDocument>, actor: string, reversal = false): PostedStockDocument {
  if (doc.lines.length === 0) throw fail('Chứng từ không có dòng nào để ghi sổ.');
  const movements = movementsOf(st, doc);
  const projection = new Map<string, Projection>();
  const projected = (warehouseId: string, materialId: string): Projection => {
    const id = key(warehouseId, materialId);
    let value = projection.get(id);
    if (!value) {
      const row = st.rowByKey.get(id);
      value = { quantity: row?.quantity ?? 0, reserved: row?.quantityReserved ?? 0, blocked: row?.quantityBlocked ?? 0 };
      projection.set(id, value);
    }
    return value;
  };
  const taken = new Map<string, number>();

  // 1) Kiểm toàn bộ trước khi đổi gì: một dòng lỗi thì cả chứng từ không ghi sổ.
  for (const movement of movements) {
    const { line, material, warehouse } = movement;
    const mode = trackingOf(material);
    const lineNo = line.lineNo;
    const state = projected(warehouse.id, material.id);
    const quantity = Math.abs(movement.delta);
    if (!reversal && mode === 'SERIAL' && (doc.docType !== 'TRANSFER' || movement.delta < 0)) {
      if (!Number.isInteger(line.quantity)) throw fail(`Dòng ${lineNo}: ${material.code} theo dõi theo serial. Hàng theo dõi serial phải có số lượng nguyên.`);
      const count = line.serials?.length ?? 0;
      if (count !== line.quantity) throw fail(`Dòng ${lineNo}: ${material.code} theo dõi theo serial; chọn đủ ${line.quantity} serial trước khi ghi sổ (đang có ${count}).`);
    }
    if (movement.delta > 0) {
      if (!reversal && mode === 'LOT' && !line.lotNo) throw fail(`Dòng ${lineNo}: ${material.code} theo dõi theo lô; nhập số lô.`);
      if (!reversal && mode === 'SERIAL' && doc.docType !== 'TRANSFER') {
        for (const serial of line.serials ?? []) {
          const existing = st.serials.find((item) => item.materialId === material.id && item.serialNumber.toUpperCase() === serial.toUpperCase());
          if (existing && existing.stockState !== 'ISSUED') throw fail('Số serial đã có cho vật tư này (không phân biệt chữ hoa, chữ thường). Kiểm tra lại danh sách serial.');
        }
      }
      state.quantity = round3(state.quantity + quantity);
      continue;
    }
    // Xuất
    if (!reversal && mode === 'SERIAL') {
      for (const serial of line.serials ?? []) {
        const record = st.serials.find((item) => item.materialId === material.id && item.serialNumber.toUpperCase() === serial.toUpperCase());
        if (!record || record.currentWarehouseId !== warehouse.id || record.stockState !== 'IN_STOCK' || record.qualityStatus !== 'PASSED') {
          throw fail(`Serial ${serial} của ${material.code} không có trong kho ${warehouse.code} ở trạng thái Trong kho, Đạt.`);
        }
      }
    }
    if (!reversal && mode === 'LOT') {
      const lotTotal = st.lots.filter((lot) => lot.materialId === material.id).reduce((sum, lot) => sum + (lot.balances.find((balance) => balance.warehouseId === warehouse.id)?.quantity ?? 0), 0);
      if (line.lotNo) {
        const lot = st.lots.find((item) => item.materialId === material.id && item.lotNo === line.lotNo);
        const balance = lot?.balances.find((item) => item.warehouseId === warehouse.id);
        const used = taken.get(`${lot?.id}|${warehouse.id}`) ?? 0;
        if (!lot || !balance) throw fail(`Dòng ${lineNo}: lô ${line.lotNo} của ${material.code} không có ở kho ${warehouse.code}.`);
        if (lot.qualityStatus !== 'PASSED') throw fail(`Dòng ${lineNo}: lô ${line.lotNo} của ${material.code} không ở trạng thái Đạt nên không xuất được.`);
        if (balance.available - used < quantity && !line.reservationId) throw fail(`Dòng ${lineNo}: lô ${line.lotNo} của ${material.code} tại kho ${warehouse.code} chỉ còn ${Math.max(balance.available - used, 0)}, không đủ cho ${quantity}.`);
        taken.set(`${lot.id}|${warehouse.id}`, used + quantity);
      } else if (round3(state.quantity - lotTotal) < quantity) {
        throw fail(`Dòng ${lineNo}: ${material.code} tại kho ${warehouse.code} quản lý theo lô; phần không theo lô chỉ còn ${Math.max(round3(state.quantity - lotTotal), 0)}, không đủ cho ${quantity}. Hãy chọn lô.`);
      }
    }
    if (line.reservationId) {
      const found = reservationItemFor(st, line, warehouse.id);
      if (!found) throw fail(`Dòng ${lineNo}: giữ hàng của dòng xuất không tồn tại hoặc không đúng vật tư.`);
      if (found.reservation.status !== 'RESERVED' && found.reservation.status !== 'PARTIALLY_ISSUED') {
        throw fail(`Dòng ${lineNo}: giữ hàng ${found.reservation.reservationCode} đã đóng, không xuất theo được.`);
      }
      const outstanding = found.item.quantityReserved - found.item.quantityIssued;
      const usedBefore = taken.get(`res|${found.item.id}`) ?? 0;
      if (quantity > outstanding - usedBefore) throw fail(`${material.code}: xuất ${quantity} nhưng giữ hàng ${found.reservation.reservationCode} chỉ còn ${Math.max(outstanding - usedBefore, 0)}.`);
      taken.set(`res|${found.item.id}`, usedBefore + quantity);
      const usable = round3(state.quantity - state.blocked);
      if (usable < quantity) throw fail(`Không đủ tồn khả dụng: kho ${warehouse.code} chỉ còn ${Math.max(usable, 0)} ${material.code} khả dụng, không đủ cho ${quantity}.`);
      state.quantity = round3(state.quantity - quantity);
      state.reserved = Math.max(round3(state.reserved - quantity), 0);
      continue;
    }
    const availableNow = round3(state.quantity - state.reserved - state.blocked);
    if (availableNow < quantity) throw fail(`Không đủ tồn khả dụng: kho ${warehouse.code} chỉ còn ${Math.max(availableNow, 0)} ${material.code} khả dụng, không đủ cho ${quantity}.`);
    state.quantity = round3(state.quantity - quantity);
  }

  // 2) Áp dụng: tồn, giá vốn bình quân, giữ hàng, lô, serial và bút toán.
  const postedAt = new Date();
  const transactions: Mut<InventoryTransaction>[] = [];
  const costs = new Map<string, number>();
  for (const movement of movements) {
    const { line, material, warehouse } = movement;
    const mode = trackingOf(material);
    const quantity = Math.abs(movement.delta);
    const rowKey = key(warehouse.id, material.id);
    let row = st.rowByKey.get(rowKey);
    if (!row) {
      row = { id: uuid(), warehouseId: warehouse.id, materialId: material.id, quantity: 0, quantityReserved: 0, quantityBlocked: 0, available: 0, avgCost: material.purchasePrice ?? 0, updatedAt: postedAt.toISOString() };
      st.stock.push(row);
      st.rowByKey.set(rowKey, row);
    }
    let cost = movement.unitCost;
    if (movement.delta > 0) {
      if (doc.docType === 'TRANSFER') cost = costs.get(line.id) ?? movement.unitCost;
      if (cost > 0) row.avgCost = round2(((row.quantity * (row.avgCost ?? 0)) + quantity * cost) / (row.quantity + quantity));
      row.quantity = round3(row.quantity + quantity);
    } else {
      cost = row.avgCost ?? material.purchasePrice ?? 0;
      costs.set(line.id, cost);
      row.quantity = round3(row.quantity - quantity);
      const found = reservationItemFor(st, line, warehouse.id);
      if (line.reservationId && found) {
        row.quantityReserved = Math.max(round3(row.quantityReserved - quantity), 0);
        found.item.quantityIssued = round3(found.item.quantityIssued + quantity);
        const done = (found.reservation.items ?? []).every((item) => item.quantityIssued >= item.quantityReserved);
        found.reservation.status = done ? 'COMPLETED' : 'PARTIALLY_ISSUED';
      }
    }
    row.available = round3(row.quantity - row.quantityReserved - row.quantityBlocked);
    row.updatedAt = postedAt.toISOString();

    // Lô
    if (mode === 'LOT' && line.lotNo) {
      let lot = st.lots.find((item) => item.materialId === material.id && item.lotNo === line.lotNo);
      if (!lot && movement.delta > 0) {
        lot = { id: uuid(), materialId: material.id, materialCode: material.code, lotNo: line.lotNo, expiresOn: line.lotExpiresOn, qualityStatus: 'PASSED', createdAt: postedAt.toISOString(), updatedAt: postedAt.toISOString(), quantity: 0, balances: [] };
        st.lots.push(lot);
      }
      if (lot) {
        let balance = lot.balances.find((item) => item.warehouseId === warehouse.id) as Mut<Lot['balances'][number]> | undefined;
        if (!balance) {
          balance = { warehouseId: warehouse.id, warehouseCode: warehouse.code, warehouseName: warehouse.name, quantity: 0, quantityReserved: 0, quantityBlocked: 0, available: 0 };
          (lot.balances as Lot['balances'][number][]).push(balance);
        }
        balance.quantity = round3(balance.quantity + movement.delta);
        if (movement.delta < 0 && line.reservationId) balance.quantityReserved = Math.max(round3(balance.quantityReserved - quantity), 0);
        balance.quantityBlocked = lot.qualityStatus === 'PASSED' ? 0 : balance.quantity;
        balance.available = Math.max(round3(balance.quantity - balance.quantityReserved - balance.quantityBlocked), 0);
        lot.updatedAt = postedAt.toISOString();
        recalcLot(lot);
      }
    }
    // Serial
    if (mode === 'SERIAL') {
      for (const number of line.serials ?? []) {
        const record = st.serials.find((item) => item.materialId === material.id && item.serialNumber.toUpperCase() === number.toUpperCase());
        if (movement.delta > 0) {
          if (record) Object.assign(record, { stockState: 'IN_STOCK', currentWarehouseId: warehouse.id, locationType: 'Trong kho' });
          else st.serials.push({ id: uuid(), materialId: material.id, materialCode: material.code, serialNumber: number, currentStatus: 'OPERATING', locationType: 'Trong kho', currentWarehouseId: warehouse.id, qualityStatus: 'PASSED', stockState: 'IN_STOCK', createdAt: postedAt.toISOString() });
        } else if (record) {
          if (doc.docType === 'TRANSFER') Object.assign(record, { stockState: 'IN_STOCK' });
          else Object.assign(record, { stockState: 'ISSUED', currentWarehouseId: undefined, locationType: 'Đã xuất' });
        }
      }
    }
    const adjusted = doc.lines.find((item) => item.id === line.id) as Mut<StockDocumentLine>;
    if (movement.delta < 0) {
      adjusted.unitCost = cost;
      adjusted.costAmount = round2(adjusted.quantity * cost);
    }
    transactions.push(toTransaction(st, doc, { ...movement, unitCost: cost }, postedAt));
  }
  doc.status = 'POSTED';
  doc.postedBy = actor;
  doc.postedAt = postedAt.toISOString();
  doc.updatedAt = postedAt.toISOString();
  st.transactions.push(...transactions);
  st.transactions.sort(compareTransactions);
  return { document: copyDoc(doc), transactions: transactions.map(copy) };
}

function postDocumentByKey(st: DemoStore, key: string): PostedStockDocument {
  const doc = findDocument(st, key);
  assertTransition(doc, 'POSTED');
  return postDocument(st, doc, ACTOR);
}

function reverseDocument(st: DemoStore, key: string): PostedStockDocument {
  const original = findDocument(st, key);
  if (original.status !== 'POSTED') throw fail(`Chỉ đảo được chứng từ đã ghi sổ; chứng từ ${original.code} đang ở trạng thái ${STATUS_LABEL[original.status]}.`);
  if (original.reversesDocumentId) throw fail(`Chứng từ ${original.code} là chứng từ đảo, không đảo lại được.`);
  if (!st.allowSelfApproval && original.createdBy === ACTOR) throw fail('Bạn không được đảo chứng từ do chính mình lập.');
  const done = st.documents.find((doc) => doc.reversesDocumentId === original.id);
  if (done) throw fail(`Chứng từ ${original.code} đã được đảo bằng chứng từ ${done.code}.`);
  const transfer = original.docType === 'TRANSFER';
  const now = new Date();
  const reversal: Mut<StockDocument> = {
    id: uuid(),
    code: uniqueCode(st, original.docType, now),
    docType: original.docType,
    status: 'APPROVED',
    warehouseId: transfer ? original.targetWarehouseId ?? original.warehouseId : original.warehouseId,
    warehouseCode: transfer ? original.targetWarehouseCode ?? original.warehouseCode : original.warehouseCode,
    targetWarehouseId: transfer ? original.warehouseId : original.targetWarehouseId,
    targetWarehouseCode: transfer ? original.warehouseCode : original.targetWarehouseCode,
    sourceType: original.sourceType,
    sourceId: original.sourceId,
    documentDate: ymd(now),
    note: `Đảo chứng từ ${original.code}`,
    reversesDocumentId: original.id,
    createdBy: ACTOR,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    lines: original.lines.map((line) => ({ ...line, id: uuid(), direction: transfer ? line.direction : line.direction === 'IN' ? 'OUT' : 'IN', sourceLineId: undefined, reservationId: undefined })),
  };
  st.documents.push(reversal);
  try {
    const result = postDocument(st, reversal, ACTOR, true);
    st.documents.sort(compareDocuments);
    return result;
  } catch (cause) {
    st.documents.splice(st.documents.indexOf(reversal), 1);
    throw cause;
  }
}

// ---------------------------------------------------------------- Điểm vào

export interface DemoCapabilities {
  canManage: boolean;
  canWriteTransactions: boolean;
  canWriteQuality?: boolean;
  canApproveDocuments?: boolean;
  canReverseDocuments?: boolean;
  canCreateStocktake?: boolean;
  canApproveStocktake?: boolean;
}

const FULL_CAPABILITIES: DemoCapabilities = {
  canManage: true,
  canWriteTransactions: true,
  canWriteQuality: true,
  canApproveDocuments: true,
  canReverseDocuments: true,
  canCreateStocktake: true,
  canApproveStocktake: true,
};

/** Dựng lại dữ liệu mẫu từ đầu (dùng trong kiểm thử). */
export function resetDemoStore(now: Date = new Date()): DemoStore {
  store = build(now);
  return store;
}

function readRoute(st: DemoStore, route: string, q: URLSearchParams): unknown {
  let match: RegExpExecArray | null;
  switch (route) {
    case '/warehouses':
      return st.warehouses.filter((warehouse) => warehouse.isActive).map(copy);
    case '/warehouses/all':
      return st.warehouses.map(copy);
    case '/materials':
      return st.materials.filter((material) => q.get('all') === 'true' || material.isActive).map(copy);
    case '/materials/next-code': {
      // Mã dự kiến theo quy tắc mặc định: số lớn nhất đang có cùng tiền tố, cộng một.
      const service = q.get('group') === 'SERVICE';
      const prefix = service ? 'DV_' : 'HH_';
      const used = st.materials.map((material) => /^(?:DV|HH)_(\d+)$/.exec(material.code)).filter((found) => found && found[0].startsWith(prefix)).map((found) => Number(found?.[1]));
      return { code: `${prefix}${String(Math.max(0, ...used) + 1).padStart(service ? 3 : 4, '0')}` };
    }
    case '/assets':
      return st.assets.map(copy);
    case '/transactions': {
      const limit = Math.min(Math.max(Math.trunc(Number(q.get('limit'))) || 50, 1), 1000);
      return [...st.transactions].sort(compareTransactions).slice(0, limit).map(copy);
    }
    case '/reservations':
      return [...st.reservations].sort((left, right) => right.createdAt.localeCompare(left.createdAt)).map((reservation) => ({ ...reservation, items: reservation.items?.map(copy) }));
    case '/items':
      return itemsOf(st);
    case '/installations':
      return st.installations.map(copy);
    case '/stock-documents':
      return listDocuments(st, q);
    case '/stock-movements':
      return listMovements(st, q);
    case '/serials':
      return serialsOf(st, q.get('materialCode') ?? undefined);
    case '/serials/coverage':
      return coverageOf(st, q.get('materialCode') ?? '');
    case '/lots':
      return lotsOf(st, q.get('materialCode') ?? '');
    case '/lots/suggest':
      return suggestLots(st, q);
    case '/storage-locations': {
      const search = q.get('q')?.trim().toLowerCase();
      const limit = Math.min(Math.max(Math.trunc(Number(q.get('limit'))) || 500, 1), 5000);
      return st.locations
        .filter((item) => (!q.get('warehouseCode') || item.warehouseCode === q.get('warehouseCode')) && (!q.get('materialCode') || item.materialCode === q.get('materialCode')) && (!search || includesText([item.locationText, item.materialCode, item.materialName], search)))
        .slice(0, limit)
        .map(copy);
    }
    case '/custody':
      return st.custody.filter((item) => item.assignedEmployeeId).map(copy);
    case '/custody/assets':
      return st.custody.map(copy);
    case '/settings':
      return st.settings;
    case '/settings-approval-positions':
      return [
        { id: 'pos-giam-doc', name: 'Giám đốc' },
        { id: 'pos-ke-toan-truong', name: 'Kế toán trưởng' },
        { id: 'pos-truong-kho', name: 'Trưởng kho' },
        { id: 'pos-truong-phong-ky-thuat', name: 'Trưởng phòng Kỹ thuật' },
      ];
    case '/settings-approval-policy-log':
      return [];
    case '/settings/suppliers/legacy-candidates':
      return { candidates: [] };
    case '/stocktakes':
      return stocktakePage(st, q);
    case '/auditor-candidates':
      return st.employees.map(copy);
    case '/requisitions':
      return { items: st.requisitions };
    case '/requisitions/status': {
      const codes = (q.get('codes') ?? '').split(',').filter(Boolean);
      return { items: st.requisitions.filter((item) => codes.includes(item.orderCode)).map((item) => item.fulfilment) };
    }
    case '/stock-levels':
      return demoStockLevels(st, q);
    case '/reports/stock':
      return stockReport(st, q);
    case '/reports/movements':
      return movementReport(st, q);
    case '/reports/approvals':
      return approvalReport(st, q);
    default:
      break;
  }
  if ((match = /^\/stock-documents\/([^/]+)$/.exec(route))) return copyDoc(findDocument(st, decodeURIComponent(match[1])));
  if ((match = /^\/warehouses\/([^/]+)\/stock$/.exec(route))) return stockRowsOf(st, decodeURIComponent(match[1]));
  if ((match = /^\/items\/([^/]+)$/.exec(route))) return itemProfile(st, decodeURIComponent(match[1]));
  if ((match = /^\/materials\/([^/]+)\/history$/.exec(route))) {
    const material = st.matByCode.get(decodeURIComponent(match[1]));
    const limit = Math.min(Math.max(Math.trunc(Number(q.get('limit'))) || 50, 1), 1000);
    return material ? st.transactions.filter((tx) => tx.materialId === material.id).sort(compareTransactions).slice(0, limit).map(copy) : [];
  }
  if ((match = /^\/materials\/([^/]+)\/storage-locations$/.exec(route))) return st.locations.filter((item) => item.materialCode === decodeURIComponent(match?.[1] ?? '')).map(copy);
  if ((match = /^\/serials\/([^/]+)\/history$/.exec(route))) return serialHistory(st, decodeURIComponent(match[1]), q.get('materialCode') ?? undefined);
  if ((match = /^\/custody\/employees\/([^/]+)$/.exec(route))) return st.custody.filter((item) => item.assignedEmployeeId === decodeURIComponent(match?.[1] ?? '')).map(copy);
  if ((match = /^\/assets\/([^/]+)\/tests$/.exec(route))) {
    const id = decodeURIComponent(match[1]);
    return st.tests.filter((item) => item.assetId === id || item.assetCode === id).map(copy);
  }
  if ((match = /^\/assets\/([^/]+)\/spare-parts$/.exec(route))) return sparePartsOf(st, decodeURIComponent(match[1]));
  if (/^\/assets\/[^/]+\/documents$/.test(route)) return [];
  if ((match = /^\/stocktakes\/([^/]+)$/.exec(route))) {
    const found = st.stocktakes.find((item) => item.id === decodeURIComponent(match?.[1] ?? '') || item.code === decodeURIComponent(match?.[1] ?? ''));
    if (!found) throw fail('Không tìm thấy đợt kiểm kê.');
    return copy(found);
  }
  if ((match = /^\/stocktakes\/([^/]+)\/lines$/.exec(route))) {
    const found = st.stocktakes.find((item) => item.id === decodeURIComponent(match?.[1] ?? ''));
    const search = q.get('search')?.trim().toLowerCase();
    return (found ? st.stocktakeLines.get(found.id) ?? [] : [])
      .filter((line) => (!search || includesText([line.materialCode, line.materialName], search)) && (q.get('hasDiffOnly') !== 'true' || line.difference !== 0))
      .map(copy);
  }
  // Endpoint đọc chưa mô phỏng: trả mảng rỗng hợp lệ để màn không vỡ.
  return [];
}

function writeRoute(st: DemoStore, route: string, method: string, body: Record<string, unknown>): unknown {
  let match: RegExpExecArray | null;
  if (method === 'POST' && route === '/stock-documents') return createDocument(st, body as unknown as CreateStockDocumentRequest);
  if ((match = /^\/stock-documents\/([^/]+)$/.exec(route)) && method === 'PATCH') return updateDocument(st, decodeURIComponent(match[1]), body as UpdateStockDocumentRequest);
  if ((match = /^\/stock-documents\/([^/]+)\/(submit|approve|reject|post|cancel|reverse)$/.exec(route)) && method === 'POST') {
    const id = decodeURIComponent(match[1]);
    switch (match[2]) {
      case 'submit':
        return submitDocument(st, id);
      case 'approve':
        return approveDocument(st, id);
      case 'reject':
        return rejectDocument(st, id, typeof body.reason === 'string' ? body.reason : undefined);
      case 'post':
        return postDocumentByKey(st, id);
      case 'cancel':
        return cancelDocument(st, id);
      default:
        return reverseDocument(st, id);
    }
  }
  throw fail(DEMO_READ_ONLY_MESSAGE);
}

/** Trả lời một lời gọi API kho từ dữ liệu mẫu. `realCapabilities` là kết quả đọc thật của `/capabilities` (để lấy quyền). */
export async function demoRequest<T>(path: string, init: RequestInit | undefined, realCapabilities: () => Promise<DemoCapabilities | undefined>): Promise<T> {
  const url = new URL(path, 'http://demo.local');
  const route = url.pathname;
  const method = (init?.method ?? 'GET').toUpperCase();
  if (route === '/capabilities' && method === 'GET') {
    const real = await realCapabilities().catch(() => undefined);
    store ??= build(new Date());
    return (real ?? FULL_CAPABILITIES) as T;
  }
  const st = (store ??= build(new Date()));
  if (method === 'GET') return readRoute(st, route, url.searchParams) as T;
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  } catch {
    body = {};
  }
  return writeRoute(st, route, method, body) as T;
}
