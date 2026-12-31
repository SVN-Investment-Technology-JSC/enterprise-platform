import type { InventoryApprovalState, PurchaseApprovalSettings, PurchaseRulesSettings } from './contracts-inventory-purchasing.js';
import type { InventoryNumberingSettings } from './material-code.js';

// Inventory Service (AMM - Asset & Materials Management)
// Schema: inventory_schema
// Principles: Ledger-only inventory, hierarchical assets, serialized tracking, pessimistic locking

// ============================================================================
// ASSET HIERARCHY & LIFECYCLE
// ============================================================================

/**
 * Loại vật tư — CHUỖI TỰ DO, danh mục do tenant khai trong Cài đặt.
 *
 * Trước là union bốn giá trị (nhà máy / hệ thống / thiết bị / chi tiết). Bốn cái
 * tên đó là cách phân cấp của riêng ngành điện; đơn vị khác phân loại theo trục
 * khác hẳn. Cột `materials.type` ở database vốn không có ràng buộc nào nên mở ra
 * không cần migration.
 */
export type AssetType = string;
/** Tình trạng vật tư — chuỗi tự do, danh mục khai trong Cài đặt. */
export type AssetStatus = string;
export type AssetCriticality = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
/** Nhóm tài sản: thiết bị công nghiệp, CNTT văn phòng, dụng cụ bảo hộ, phương tiện. */
export type AssetCategory = 'INDUSTRIAL' | 'IT_OFFICE' | 'TOOL_PPE' | 'VEHICLE';

/** Một đầu việc trong hồ sơ bảo trì mặc định của thiết bị. */
export interface AssetTaskItem {
  readonly key: string;
  readonly name: string;
  readonly durationMinutes?: number;
  readonly note?: string;
}

export interface UpdateAssetRequest {
  /** Loại vật tư, giá trị lấy từ danh mục trong Cài đặt. */
  readonly type?: AssetType;
  /** Thông số kỹ thuật dạng cặp khoá–giá trị. */
  readonly specs?: Record<string, unknown>;
  readonly taskTemplate?: readonly AssetTaskItem[];
  /** Bỏ trống một trường nghĩa là giữ nguyên, không phải xoá trắng. */
  readonly name?: string;
  readonly parentCode?: string | null;
  readonly status?: AssetStatus;
  readonly criticality?: AssetCriticality;
  readonly internalCode?: string;
  readonly serialNumber?: string;
  readonly qrCode?: string;
  readonly orgUnitId?: string;
  readonly unit?: string;
  readonly purchasePrice?: number;
  readonly currency?: string;
  readonly warrantyUntil?: string;
  /** Năm sản xuất. Chỉ năm — người dùng thường không biết ngày chính xác. */
  readonly manufactureYear?: number;
  /** Mua của ai. */
  readonly supplier?: string;
  /** Ai làm ra nó. Khác nhà cung cấp: một đại lý bán hàng của nhiều hãng. */
  readonly manufacturer?: string;
  /** Đang ở đâu — giá trị lấy từ danh mục trong Cài đặt. */
  readonly usageState?: string;
}

export interface CreateAssetRequest {
  readonly code: string;
  readonly name: string;
  readonly type: AssetType;
  /** Mã thiết bị cha; bỏ trống là node gốc. */
  readonly parentCode?: string;
  readonly status?: AssetStatus;
  readonly criticality?: AssetCriticality;
  readonly internalCode?: string;
  readonly serialNumber?: string;
  readonly qrCode?: string;
  readonly orgUnitId?: string;
  readonly specs?: Record<string, unknown>;
  readonly taskTemplate?: readonly AssetTaskItem[];
  /** Đơn vị tính của thiết bị, ví dụ "Cái", "Bộ". */
  readonly unit?: string;
  /** Giá mua. Bỏ trống nghĩa là chưa khai báo, khác hẳn với 0. */
  readonly purchasePrice?: number;
  /** Mã tiền tệ của `purchasePrice`, ví dụ VND, USD. */
  readonly currency?: string;
  /** Ngày hết hạn bảo hành, dạng YYYY-MM-DD. */
  readonly warrantyUntil?: string;
  /** Năm sản xuất. Chỉ năm — người dùng thường không biết ngày chính xác. */
  readonly manufactureYear?: number;
  /** Mua của ai. */
  readonly supplier?: string;
  /** Ai làm ra nó. Khác nhà cung cấp: một đại lý bán hàng của nhiều hãng. */
  readonly manufacturer?: string;
  /** Nhóm tài sản; bỏ trống là thiết bị công nghiệp. */
  readonly assetCategory?: AssetCategory;
}

export interface CreateMaterialRequest {
  /** Bỏ trống để Kho tự cấp mã theo quy tắc ở Cài đặt > Đánh số mã; gõ tay thì dùng đúng mã gõ. */
  readonly code?: string;
  readonly name: string;
  readonly category: MaterialCategory;
  /** Loại vật tư, giá trị lấy từ danh mục trong Cài đặt (catalog.asset.types). */
  readonly type?: AssetType;
  readonly unit: string;
  readonly minStock?: number;
  readonly maxStock?: number;
  /** Cờ cũ, tương đương `trackingMode = 'SERIAL'`. Gửi cả hai thì phải khớp nhau. */
  readonly isSerialized?: boolean;
  /**
   * Cách theo dõi tồn, chọn riêng cho từng mặt hàng (không có công tắc toàn tenant). Bỏ trống: `SERIAL` nếu
   * `isSerialized`, ngược lại `NONE`.
   */
  readonly trackingMode?: MaterialTrackingMode;
  readonly barcode?: string;
  /** Số sê-ri của vật tư cá thể; tuỳ chọn. */
  readonly serialNumber?: string;
  readonly manufactureYear?: number;
  readonly supplier?: string;
  readonly manufacturer?: string;
  readonly purchasePrice?: number;
  readonly currency?: string;
  /** Hàng hoá (mặc định) hoặc dịch vụ. Dịch vụ không quản lý tồn (D6). */
  readonly kind?: MaterialKind;
  /** Số tháng bảo hành mặc định khi bán; bỏ trống là chưa khai. */
  readonly warrantyMonths?: number | null;
  readonly assignedEmployeeId?: string;
  readonly assetCategory?: 'INDUSTRIAL' | 'IT_OFFICE' | 'TOOL_PPE' | 'VEHICLE';
  /** Hình thức kinh doanh; bỏ trống là chưa khai. */
  readonly tradeMode?: TradeMode;
  /** Giá bán mặc định (VND); bỏ trống là chưa khai, khác 0. */
  readonly salePrice?: number;
  /** Thuế suất VAT bán ra (%), 0 đến 100, tối đa 2 chữ số thập phân; bỏ trống là chưa khai (bên bán coi là 10%), khác 0. */
  readonly vatRate?: number | null;
  /** Phân loại hàng hóa hoặc dịch vụ, lấy từ danh mục `catalog.trade` trong Cài đặt. */
  readonly tradeCategory?: string;
  /** Mô tả, ghi chú; bỏ trống là chưa khai. */
  readonly description?: string;
}

/**
 * Một dòng nhập hàng hóa, dịch vụ từ hệ cũ. Khác `CreateMaterialRequest` ở chỗ giữ được dấu vết khai báo
 * của hệ cũ: người tạo (bỏ trống nếu người đó đã nghỉ việc), ngày tạo và trạng thái.
 */
export interface ImportMaterialRow extends CreateMaterialRequest {
  /** Số dòng trong tệp, để báo lỗi đúng dòng. */
  readonly line: number;
  /** Người tạo ở hệ cũ; bỏ trống là không ghi người tạo (khác với tạo thường, lấy người đang đăng nhập). */
  readonly createdBy?: string;
  /** Ngày tạo ở hệ cũ, dạng ISO. */
  readonly createdAt?: string;
  /** Mặc định đang dùng; `false` nhập thẳng vào trạng thái ngừng dùng. */
  readonly isActive?: boolean;
}

/** Cách xử lý dòng có mã đã có trong Kho: báo lỗi (mặc định), bỏ qua giữ bản cũ, hoặc cập nhật bản cũ bằng dữ liệu trong tệp. */
export type ImportConflictPolicy = 'FAIL' | 'SKIP' | 'UPDATE';

export interface ImportMaterialsRequest {
  readonly rows: readonly ImportMaterialRow[];
  readonly onConflict?: ImportConflictPolicy;
}

/** Một dòng nhập không thành công. `duplicate` là trùng mã với hàng đã có, để tách khỏi lỗi dữ liệu khi xuất lại các dòng chưa nhập. */
export interface ImportFailure {
  readonly line: number;
  readonly message: string;
  readonly duplicate?: boolean;
}

export interface ImportMaterialsResult {
  readonly created: number;
  /** Số dòng đã cập nhật vào mã có sẵn (chỉ khi `onConflict` là UPDATE). */
  readonly updated: number;
  /** Dòng bỏ qua có chủ đích (mã đã có và giữ bản cũ), kèm lý do; không phải lỗi. */
  readonly skipped: readonly { readonly line: number; readonly message: string }[];
  /** Dòng không tạo được, theo số dòng trong tệp; các dòng còn lại vẫn được tạo. */
  readonly failures: readonly ImportFailure[];
}

export interface UpdateMaterialRequest {
  /** Mô tả, ghi chú; bỏ qua là giữ nguyên, chuỗi rỗng là xoá. */
  readonly description?: string;
  readonly tradeMode?: TradeMode;
  readonly salePrice?: number;
  /** Thuế suất VAT bán ra (%); bỏ qua là giữ nguyên, `null` là xoá (về chưa khai). */
  readonly vatRate?: number | null;
  readonly tradeCategory?: string;
  /** Loại vật tư, giá trị lấy từ danh mục trong Cài đặt. */
  readonly type?: AssetType;
  /** Tình trạng và vị trí sử dụng — cùng hai cột với vật tư đã lắp. */
  readonly status?: AssetStatus;
  readonly usageState?: string;
  /** Bật theo dõi theo cá thể. Khai sê-ri lần đầu tự bật cờ này. Gửi cùng `trackingMode` thì phải khớp. */
  readonly isSerialized?: boolean;
  /**
   * Đổi cách theo dõi. Chỉ đổi được khi mã chưa có tồn, bút toán, chứng từ, giữ hàng, lô hay serial.
   * Mỗi lần đổi ghi `material_tracking_history`.
   */
  readonly trackingMode?: MaterialTrackingMode;
  /** Lý do đổi cách theo dõi, lưu vào lịch sử; tuỳ chọn. */
  readonly trackingChangeReason?: string;
  readonly name?: string;
  readonly category?: MaterialCategory;
  readonly unit?: string;
  readonly minStock?: number;
  readonly maxStock?: number;
  readonly barcode?: string;
  readonly serialNumber?: string;
  readonly manufactureYear?: number;
  readonly supplier?: string;
  readonly manufacturer?: string;
  readonly purchasePrice?: number;
  readonly currency?: string;
  readonly isActive?: boolean;
  /**
   * Đổi giữa hàng hoá và dịch vụ. Chỉ đổi được khi mã chưa có bút toán, dòng tồn
   * hay serial nào.
   */
  readonly kind?: MaterialKind;
  /** `null` xoá số tháng bảo hành đã khai. */
  readonly warrantyMonths?: number | null;
  readonly assignedEmployeeId?: string;
  readonly assetCategory?: 'INDUSTRIAL' | 'IT_OFFICE' | 'TOOL_PPE' | 'VEHICLE';
}

/**
 * Kết quả của một lệnh ngừng hoạt động.
 *
 * Sổ cái kho là append-only: xoá cứng một vật tư đã phát sinh giao dịch sẽ làm
 * mồ côi lịch sử tồn, và xoá thiết bị đang có con sẽ làm đứt cây. Nên mặc định
 * là *ngừng hoạt động* (`isActive=false` / `status='DISPOSED'`), chỉ xoá hẳn khi
 * bản ghi chưa từng được dùng.
 */
/**
 * Kết quả ngừng dùng một mã.
 *
 * KHÔNG có chế độ xoá. Hàng đã vào sổ kho thì chỉ nhập hoặc xuất, không bao giờ
 * biến mất: một mã bị xoá sẽ làm mồ côi mọi bút toán trỏ vào nó, và số liệu tồn
 * của những kỳ đã chốt không còn đối chiếu được. Ngừng dùng chỉ ẩn mã khỏi các
 * ô chọn, lịch sử giữ nguyên.
 */
export interface RetireResult {
  readonly code: string;
  readonly mode: 'deactivated';
  readonly reason?: string;
}

/** Kết quả xoá hẳn một mã chưa có liên kết nào (dữ liệu rác, tạo nhầm). */
export interface MaterialDeleteResult {
  readonly code: string;
  readonly mode: 'deleted';
}

/**
 * Thanh lý một vật tư khỏi cây lắp đặt: tháo ra và NHẬP về một kho cụ thể.
 *
 * Bắt buộc chọn kho. Trước đây thao tác này chỉ lật cờ trong danh mục mà không
 * ghi bút toán nào, nên vật tư "về kho" mà không kho nào tăng tồn — sổ sách và
 * hiện vật lệch nhau ngay từ lúc đó.
 */
/**
 * Một dòng vật tư ĐANG LẮP trên một thiết bị.
 *
 * Không phải một bản ghi riêng mà là số dư suy ra từ sổ cái: mọi lần lắp là một
 * bút toán xuất có tham chiếu tới thiết bị, mọi lần tháo là một bút toán nhập
 * cùng tham chiếu đó. Cộng lại ra số đang nằm trên thiết bị.
 *
 * Làm vậy để không phải bịa thêm một nguồn sự thật thứ hai cạnh sổ cái — thứ
 * chắc chắn sẽ lệch khỏi sổ ở lần đầu có ai đó ghi vào một nơi mà quên nơi kia.
 */
export interface InstalledMaterial {
  /** Dòng vật tư đại diện cho lần lắp này — cũng là một node của cây. */
  readonly unitId: string;
  readonly unitCode: string;
  /** Mã gốc trong kho mà đơn vị này lấy ra. */
  readonly materialCode: string;
  readonly materialName: string;
  readonly quantity: number;
  readonly unit?: string;
}

/**
 * Lắp vật tư từ kho vào một thiết bị.
 *
 * Đây là một lệnh XUẤT: hàng rời khỏi kho ra hiện trường. Mã vật tư ở lại danh
 * mục kho với phần tồn còn lại — lắp 1 mét cáp thì kho còn 2999 mét, vì mét là
 * đơn vị tính chứ không phải một khối cố định.
 */
export interface InstallItemRequest {
  /** Mã thiết bị cha. Bỏ trống nếu lắp làm Cụm/Thiết bị gốc trên cây (Root Asset). */
  readonly parentCode?: string;
  readonly warehouseCode: string;
  /** Mặc định 1. */
  readonly quantity?: number;
  readonly note?: string;
  /**
   * Serial lắp vào thiết bị. Bắt buộc với vật tư theo dõi theo serial, số phần
   * tử bằng số lượng; serial phải đang Trong kho, Đạt tại kho xuất.
   */
  readonly serials?: readonly string[];
  /**
   * Lấy từ lô nào. Bỏ trống thì máy chủ tự chọn lô theo FEFO khi vật tư có tồn
   * theo lô tại kho xuất; vật tư không theo lô thì bỏ qua.
   */
  readonly lots?: readonly LotAllocationInput[];
}

/** Tháo bớt một đơn vị đang lắp, nhập ngược về kho. */
export interface UninstallMaterialRequest {
  readonly warehouseCode: string;
  readonly quantity?: number;
  readonly note?: string;
  /** Serial tháo ra. Bắt buộc với vật tư theo serial, số phần tử bằng số lượng. */
  readonly serials?: readonly string[];
  /** Nhập về lô nào. Bỏ trống thì trả về đúng các lô đã xuất khi lắp. */
  readonly lots?: readonly LotAllocationInput[];
}

export interface ReturnItemToStockRequest {
  readonly warehouseCode: string;
  /** Mặc định 1: thiết bị tháo ra là một cá thể. */
  readonly quantity?: number;
  readonly note?: string;
  /** Serial nhập về. Bắt buộc khi mã theo dõi theo serial, số phần tử bằng số lượng. */
  readonly serials?: readonly string[];
}

/**
 * Một dòng trong danh mục HỢP NHẤT: vật tư kho và thiết bị nằm chung một chỗ.
 *
 * Từ lượt gộp dữ liệu 0006, cả hai đã là cùng một bảng — chỉ khác `kind`. Tách
 * làm hai danh sách trên giao diện là di sản của mô hình cũ, và nó khiến câu hỏi
 * thường gặp nhất ("cái máy này là vật tư gì, còn bao nhiêu, đang lắp ở đâu")
 * phải tra hai màn hình.
 */
export interface InventoryItem {
  readonly code: string;
  readonly name: string;
  /** STOCK = vật tư luân chuyển; ASSET = thiết bị có hồ sơ kỹ thuật. */
  readonly kind: 'STOCK' | 'ASSET';
  readonly unit?: string;
  readonly category?: MaterialCategory;
  readonly type?: AssetType;
  readonly status?: AssetStatus;
  /** Đang ở đâu — giá trị lấy từ danh mục trong Cài đặt. */
  readonly usageState?: string;
  /** Tồn khả dụng gộp mọi kho. Thiết bị lắp đặt thường bằng 0. */
  readonly available: number;
  /**
   * Thiết bị/vật tư này đang gắn vào đâu — cha trực tiếp trong cây thiết bị.
   *
   * Ví dụ "Máy biến áp lực T1" gắn vào "Trạm biến áp 110kV Savina".
   */
  readonly installedAtCode?: string;
  readonly installedAtName?: string;
  /** Gốc của nhánh — trạm/nhà máy chứa nó, để lọc theo vị trí lớn. */
  readonly rootCode?: string;
  readonly rootName?: string;
}

export interface Asset {
  readonly id: string;
  readonly code: string;
  readonly internalCode?: string;
  readonly name: string;
  readonly parentId?: string;
  readonly type: AssetType;
  readonly orgUnitId?: string;
  readonly serialNumber?: string;
  readonly status: AssetStatus;
  readonly criticality: AssetCriticality;
  readonly specs?: Record<string, unknown>;
  /** Đầu việc bảo trì mặc định; Procedure đóng băng danh sách này khi công bố vai trò E. */
  readonly taskTemplate: readonly AssetTaskItem[];
  readonly qrCode?: string;
  readonly unit?: string;
  readonly purchasePrice?: number;
  readonly currency?: string;
  readonly warrantyUntil?: string;
  /** Năm sản xuất. Chỉ năm — người dùng thường không biết ngày chính xác. */
  readonly manufactureYear?: number;
  /** Mua của ai. */
  readonly supplier?: string;
  /** Ai làm ra nó. Khác nhà cung cấp: một đại lý bán hàng của nhiều hãng. */
  readonly manufacturer?: string;
  /** Đang ở đâu — giá trị lấy từ danh mục trong Cài đặt. */
  readonly usageState?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Một dòng phụ tùng của thiết bị, đã kèm sẵn thông tin vật tư.
 *
 * Trả kèm mã/tên/đơn vị thay vì chỉ `materialId`: màn hình nào cũng cần ba
 * trường đó, để client tự tra thì mỗi dòng là một lượt gọi thêm.
 */
export interface AssetBomLine {
  readonly id: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly standardQuantity: number;
  readonly isCriticalSpare: boolean;
  readonly note?: string;
}

export interface AddAssetBomRequest {
  readonly materialCode: string;
  readonly standardQuantity: number;
  readonly isCriticalSpare?: boolean;
  readonly note?: string;
}

export interface AssetBom {
  readonly id: string;
  readonly assetId: string;
  readonly materialId: string;
  readonly standardQuantity: number;
  readonly isCriticalSpare: boolean;
  readonly note?: string;
}

export interface AssetStatusLog {
  readonly id: string;
  readonly assetId: string;
  readonly fromStatus: AssetStatus;
  readonly toStatus: AssetStatus;
  readonly reason?: string;
  readonly workOrderId?: string;
  readonly changedBy: string;
  readonly createdAt: string;
}

export interface AssetInstallation {
  readonly id: string;
  readonly assetId: string;
  readonly materialId: string;
  readonly serialNumber?: string;
  readonly action: 'INSTALL' | 'REMOVE' | 'REPLACE';
  readonly workOrderId?: string;
  readonly technicianId: string;
  readonly note?: string;
  readonly installedAt: string;
}

// ============================================================================
// WAREHOUSE & MATERIALS
// ============================================================================

export type WarehouseType = 'PHYSICAL' | 'VIRTUAL_IN_TRANSIT';
export type MaterialCategory = 'SPARE_PART' | 'CONSUMABLE' | 'TOOL' | 'ROTABLE';

/**
 * Cách theo dõi tồn của một mặt hàng. Ba giá trị loại trừ nhau.
 *
 * - `NONE`: chỉ đếm số lượng (đinh, vít, ốc không cần truy xuất).
 * - `LOT`: theo lô (nhiều lần nhập cùng thông tin gom thành một lô; có hạn dùng, kiểm định).
 * - `SERIAL`: theo từng cá thể có số serial riêng (máy bơm, động cơ, thiết bị đo).
 *
 * Độc lập với nhóm (`MaterialCategory`): nhóm chỉ gợi ý giá trị điền sẵn lúc tạo mặt hàng, không quyết định.
 */
export const MATERIAL_TRACKING_MODES = ['NONE', 'LOT', 'SERIAL'] as const;
export type MaterialTrackingMode = (typeof MATERIAL_TRACKING_MODES)[number];

export function isMaterialTrackingMode(value: unknown): value is MaterialTrackingMode {
  return (MATERIAL_TRACKING_MODES as readonly unknown[]).includes(value);
}

/**
 * Nơi duy nhất quyết định một mặt hàng theo dõi thế nào. Bản ghi từ API luôn có `trackingMode`; hàm này còn
 * phục vụ dữ liệu cũ hơn (chỉ có cờ `isSerialized`) và dữ liệu dựng tay trong test.
 */
export function resolveTrackingMode(material?: {
  readonly trackingMode?: MaterialTrackingMode;
  readonly isSerialized?: boolean;
}): MaterialTrackingMode {
  if (!material) return 'NONE';
  if (isMaterialTrackingMode(material.trackingMode)) return material.trackingMode;
  return material.isSerialized ? 'SERIAL' : 'NONE';
}

/** Gợi ý cách theo dõi theo nhóm, điền sẵn lúc TẠO mặt hàng. Tenant sửa được ở `tracking.defaultByCategory`. */
export type TrackingDefaultsByCategory = Readonly<Record<MaterialCategory, MaterialTrackingMode>>;

export const DEFAULT_TRACKING_BY_CATEGORY: TrackingDefaultsByCategory = {
  SPARE_PART: 'NONE',
  CONSUMABLE: 'NONE',
  TOOL: 'SERIAL',
  ROTABLE: 'SERIAL',
};

export function suggestTrackingMode(
  category: MaterialCategory | undefined,
  defaults: TrackingDefaultsByCategory = DEFAULT_TRACKING_BY_CATEGORY,
): MaterialTrackingMode {
  return (category && defaults[category]) || 'NONE';
}

/**
 * Loại mặt hàng trong danh mục vật tư. SERVICE (dịch vụ, phần mềm) có trong danh
 * mục để Bán hàng chọn nhưng không có dòng tồn; chứng từ kho và giữ hàng từ chối
 * (D6). Thiết bị (`ASSET`) đi đường riêng, không nằm trong union này.
 */
export const MATERIAL_KINDS = ['STOCK', 'SERVICE'] as const;
/**
 * Mã hình thức kinh doanh dựng sẵn từ bản đầu (chỉ bán, chỉ tặng, chỉ dùng nội bộ, nhiều hình thức).
 * Chỉ để đọc dòng cũ: giao diện đổi mã sang nhãn tiếng Việt.
 */
export const TRADE_MODES = ['SALE_ONLY', 'GIFT_ONLY', 'INTERNAL_ONLY', 'MULTI'] as const;
/**
 * "Sử dụng" của mặt hàng — CHUỖI TỰ DO lấy từ danh mục `catalog.trade.usageModes` trong Cài đặt
 * (Chỉ bán, Chỉ tặng, Đi kèm combo...). Dòng cũ có thể còn mã trong `TRADE_MODES`.
 */
export type TradeMode = string;

export type MaterialKind = (typeof MATERIAL_KINDS)[number];
/**
 * Tình trạng và "đang ở đâu" của một cá thể — CHUỖI TỰ DO, không phải union.
 *
 * Trước đây là hai union khớp đúng CHECK của database. Migration 0009 gỡ hai
 * CHECK đó để admin tenant tự khai danh mục, nên giữ union ở đây sẽ chặn lại
 * đúng thứ vừa mở ra: TypeScript từ chối "Mượn thí nghiệm" trong khi database
 * đã nhận.
 *
 * Danh mục hợp lệ nằm trong `InventoryCatalogSettings` — cùng một danh sách với
 * vật tư không có sê-ri, để hai bên không nói hai thứ tiếng.
 */
export type SerialStatus = string;
export type LocationType = string;

export interface Warehouse {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly type: WarehouseType;
  readonly orgUnitId?: string;
  readonly managerUserId?: string;
  readonly location?: string;
  /**
   * Tên các cấp vị trí của riêng kho này (ví dụ Khu, Kệ, Ngăn). Không có nghĩa là dùng mẫu của tenant
   * (`warehouse.location.levels`); mảng rỗng nghĩa là kho này nhập vị trí thành một chuỗi, không chia cấp.
   */
  readonly locationLevels?: readonly string[];
  readonly isActive: boolean;
}

/** Khai một kho mới. Mã là khoá nghiệp vụ nên không sửa được sau khi tạo. */
export interface CreateWarehouseRequest {
  readonly code: string;
  readonly name: string;
  readonly type?: WarehouseType;
  /** Organization node resolved by Platform Core before calling Inventory. */
  readonly orgUnitId?: string;
  readonly location?: string;
}

/**
 * Sửa một kho. KHÔNG có đường xoá — hàng đã vào sổ thì kho phải còn để mọi bút
 * toán trỏ vào nó vẫn đọc được. Ngừng dùng bằng `isActive: false`.
 */
export interface UpdateWarehouseRequest {
  readonly name?: string;
  readonly type?: WarehouseType;
  readonly location?: string;
  readonly isActive?: boolean;
}

export interface WarehouseLocation {
  readonly id: string;
  readonly warehouseId: string;
  readonly code: string;
  readonly name: string;
  readonly qrCode?: string;
}

// ============================================================================
// VỊ TRÍ LƯU TRỮ CỦA MẶT HÀNG THEO KHO
// ============================================================================

/** Độ dài tối đa của chuỗi vị trí và của tên một cấp. */
export const STORAGE_LOCATION_TEXT_MAX = 255;
export const STORAGE_LOCATION_LEVEL_NAME_MAX = 50;
/** Ký tự nối các cấp khi ghép `locationText` từ `segments`. */
export const STORAGE_LOCATION_SEPARATOR = ' / ';

/**
 * Một vị trí lưu trữ của mặt hàng trong một kho. Chỉ là thông tin tùy chọn (chuỗi tự do): không ràng buộc với
 * `WarehouseLocation`, không đổi cách tính tồn. Một cặp (kho, mặt hàng) có thể có nhiều vị trí, đúng một vị trí chính.
 */
export interface MaterialStorageLocation {
  readonly id: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly materialCode: string;
  readonly materialName: string;
  /** Chuỗi hiển thị và tìm kiếm, ví dụ `Khu A / Kệ 3 / Ngăn 2`. */
  readonly locationText: string;
  /** Các phần theo từng cấp, chỉ để form chia ô; lệch với `locationText` thì `locationText` thắng. */
  readonly segments?: readonly string[];
  readonly isPrimary: boolean;
  readonly note?: string;
  readonly updatedAt: string;
  readonly updatedBy?: string;
}

/** Một vị trí khai báo. Thiếu `locationText` thì ghép từ `segments`; cả hai trống thì dòng bị bỏ qua. */
export interface StorageLocationInput {
  readonly locationText?: string;
  readonly segments?: readonly string[];
  readonly isPrimary?: boolean;
  readonly note?: string;
}

/**
 * Thay toàn bộ danh sách vị trí của một mặt hàng ở một kho trong một lần ghi. Danh sách rỗng là xóa hết vị trí của
 * cặp đó. Không có vị trí nào đánh dấu chính thì vị trí đầu tiên là vị trí chính.
 */
export interface ReplaceStorageLocationsRequest {
  readonly locations: readonly StorageLocationInput[];
}

export interface BulkStorageLocationItem {
  readonly materialCode: string;
  readonly warehouseCode: string;
  readonly locationText: string;
  readonly isPrimary?: boolean;
  readonly note?: string;
}

export interface BulkStorageLocationsRequest {
  readonly items: readonly BulkStorageLocationItem[];
  /** Cập nhật vị trí chính theo file; mặc định false. */
  readonly overwritePrimary?: boolean;
}

export interface BulkStorageLocationsResult {
  readonly successCount: number;
  readonly errorCount: number;
  readonly errors: readonly {
    readonly materialCode: string;
    readonly warehouseCode: string;
    readonly message: string;
  }[];
}

export interface StorageLocationQuery {
  /** Tìm theo chuỗi vị trí, mã hoặc tên mặt hàng. */
  readonly q?: string;
  readonly warehouseCode?: string;
  readonly materialCode?: string;
  readonly limit?: number;
}

/** Khai tên cấp của một kho. `levels: null` bỏ ghi đè, kho quay về dùng mẫu của tenant. */
export interface UpdateWarehouseLocationLevelsRequest {
  readonly levels: readonly string[] | null;
}

export interface WarehouseLocationLevels {
  readonly warehouseCode: string;
  readonly levels: readonly string[] | null;
}

/** Mẫu tên cấp của tenant (khoá cài đặt `warehouse.location.levels`). Rỗng là không chia cấp. */
export interface WarehouseLocationLevelsSettings {
  readonly levels: readonly string[];
}

export interface Material {
  readonly type?: AssetType;
  readonly status?: AssetStatus;
  readonly usageState?: string;
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly category: MaterialCategory;
  readonly unit: string;
  readonly minStock: number;
  readonly maxStock: number;
  readonly isSerialized: boolean;
  /**
   * Cách theo dõi tồn. API luôn trả; kiểu để tuỳ chọn cho dữ liệu dựng tay, đọc qua `resolveTrackingMode`.
   * Với hàng theo serial, `isSerialized` luôn khớp (`true`).
   */
  readonly trackingMode?: MaterialTrackingMode;
  readonly barcode?: string;
  /**
   * Số sê-ri của chính mã vật tư này. TUỲ CHỌN.
   *
   * Khác `isSerialized`: cờ đó nói "mỗi đơn vị tồn có sê-ri riêng, theo dõi ở
   * bảng `serial_tracking`". Trường này là sê-ri của một vật tư cá thể — máy
   * biến áp T1 chỉ có đúng một cái, sê-ri nằm ngay trên nó chứ không cần bảng
   * theo dõi riêng.
   */
  readonly serialNumber?: string;
  /** Năm sản xuất. Chỉ năm — người dùng thường không biết ngày chính xác. */
  readonly manufactureYear?: number;
  /** Mua của ai. */
  readonly supplier?: string;
  /** Ai làm ra nó. Khác nhà cung cấp: một đại lý bán hàng của nhiều hãng. */
  readonly manufacturer?: string;
  /** Giá nhập. Bỏ trống nghĩa là chưa khai, khác hẳn 0. */
  readonly purchasePrice?: number;
  readonly currency?: string;
  readonly isActive: boolean;
  /** Hàng hoá hoặc dịch vụ (không quản lý tồn). */
  readonly kind: MaterialKind;
  /** Số tháng bảo hành mặc định; không có là chưa khai. */
  readonly warrantyMonths?: number;
  readonly assignedEmployeeId?: string;
  readonly assignedAt?: string;
  readonly assetCategory?: 'INDUSTRIAL' | 'IT_OFFICE' | 'TOOL_PPE' | 'VEHICLE';
  readonly tradeMode?: TradeMode;
  readonly salePrice?: number;
  /** Thuế suất VAT bán ra (%); không có là chưa khai (bên bán coi là 10%), khác 0. */
  readonly vatRate?: number;
  /** Phân loại hàng hóa hoặc dịch vụ; không có là chưa khai. */
  readonly tradeCategory?: string;
  /** Mô tả, ghi chú của mặt hàng; không có là chưa khai. */
  readonly description?: string;
  readonly createdAt?: string;
  readonly createdBy?: string;
}

/**
 * Tài sản nhìn từ phía cấp phát cho nhân sự (API nội bộ cho HRM). Cố ý không có giá mua, kho, lịch sử bảo trì
 * hay chứng từ: người cấp phát chỉ cần biết tài sản nào, đang ở trạng thái nào và ai đang giữ.
 */
export interface CustodyAsset {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly assetCategory?: 'INDUSTRIAL' | 'IT_OFFICE' | 'TOOL_PPE' | 'VEHICLE';
  readonly serialNumber?: string;
  readonly status?: AssetStatus;
  /** Id dòng liên kết nhân sự (`core_schema.employees.id`), cùng khoá HRM dùng cho hồ sơ nhân viên. */
  readonly assignedEmployeeId?: string;
  readonly assignedAt?: string;
}

/** Thân `POST v1/internal/custody/assign`. `employeeId` là null khi thu hồi. */
export interface AssignCustodyRequest {
  readonly materialCode: string;
  readonly employeeId: string | null;
}

export interface SerialTracking {
  readonly id: string;
  readonly materialId: string;
  /** Mã vật tư gốc — kèm sẵn để màn hình khỏi phải tra ngược. */
  readonly materialCode?: string;
  readonly serialNumber: string;
  readonly internalCode?: string;
  readonly currentStatus: SerialStatus;
  readonly locationType: LocationType;
  readonly currentWarehouseId?: string;
  readonly currentAssetId?: string;
  readonly qualityStatus?: QualityStatus;
  readonly stockState?: SerialStockState;
  readonly createdAt: string;
}

// ---------------------------------------------------------------- Chất lượng, lô, serial

/**
 * Trạng thái chất lượng của lô và serial (INV-06). Chỉ hàng Đạt mới tính vào tồn
 * khả dụng; ba trạng thái còn lại cộng vào `quantityBlocked` của tồn.
 */
export const QUALITY_STATUSES = ['PASSED', 'QUARANTINE', 'DEFECTIVE', 'PENDING_INSPECTION'] as const;
export type QualityStatus = (typeof QUALITY_STATUSES)[number];

/** Trạng thái chất lượng của lô và serial; chỉ hàng Đạt tính vào tồn khả dụng. */
export const QUALITY_STATUS_LABEL: Readonly<Record<QualityStatus, string>> = {
  PASSED: 'Đạt',
  QUARANTINE: 'Cách ly',
  DEFECTIVE: 'Lỗi',
  PENDING_INSPECTION: 'Chờ kiểm định',
};

/**
 * Serial nằm ở đâu theo sổ kho: Trong kho, Đã xuất, Đang chuyển, Đã huỷ. Khác
 * `currentStatus` (trạng thái sử dụng do admin tenant khai). Không có giá trị là
 * serial khai ở danh mục chưa vào sổ kho.
 */
export type SerialStockState = 'IN_STOCK' | 'ISSUED' | 'IN_TRANSIT' | 'SCRAPPED';

/** Serial nằm ở đâu theo sổ kho. Không có giá trị nghĩa là mới khai ở danh mục, chưa vào kho. */
export const SERIAL_STOCK_STATE_LABEL: Readonly<Record<SerialStockState, string>> = {
  IN_STOCK: 'Trong kho',
  ISSUED: 'Đã xuất',
  IN_TRANSIT: 'Đang chuyển',
  SCRAPPED: 'Đã huỷ',
};

export type SerialMovementType =
  | 'RECEIPT'
  | 'ISSUE'
  | 'TRANSFER'
  | 'RETURN'
  | 'WARRANTY_ISSUE'
  | 'ADJUSTMENT'
  | 'REVERSAL'
  | 'QUALITY_CHANGE';

/** Tồn của một lô tại một kho. `available` = số lượng − đã giữ − không Đạt. */
export interface LotBalance {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName?: string;
  readonly quantity: number;
  readonly quantityReserved: number;
  readonly quantityBlocked: number;
  readonly available: number;
}

/** Lô của một mặt hàng, lưu ở server (INV-04). Số lô duy nhất trong mặt hàng. */
export interface Lot {
  readonly id: string;
  readonly materialId: string;
  readonly materialCode: string;
  readonly lotNo: string;
  /** YYYY-MM-DD. */
  readonly manufacturedOn?: string;
  /** YYYY-MM-DD; dùng được đến hết ngày này. */
  readonly expiresOn?: string;
  readonly qualityStatus: QualityStatus;
  readonly supplier?: string;
  readonly certificateNo?: string;
  readonly note?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Tổng số lượng mọi kho. */
  readonly quantity: number;
  readonly balances: readonly LotBalance[];
}

export interface LotQualityEvent {
  readonly id: string;
  readonly fromStatus: QualityStatus;
  readonly toStatus: QualityStatus;
  readonly reason: string;
  readonly actorId: string;
  readonly occurredAt: string;
}

export interface LotDetail extends Lot {
  readonly qualityEvents: readonly LotQualityEvent[];
}

/** Một lô trong gợi ý xuất FEFO: hạn dùng gần nhất trước. */
export interface LotSuggestionLine {
  readonly lotId: string;
  readonly lotNo: string;
  readonly expiresOn?: string;
  readonly manufacturedOn?: string;
  readonly available: number;
  /** Số nên lấy từ lô này để đủ số yêu cầu. */
  readonly quantity: number;
}

export interface LotSuggestion {
  readonly materialCode: string;
  readonly warehouseCode: string;
  readonly requested: number;
  /** Tổng các dòng gợi ý; nhỏ hơn `requested` khi các lô dùng được không đủ. */
  readonly allocated: number;
  readonly shortage: number;
  readonly lines: readonly LotSuggestionLine[];
}

export interface ChangeQualityRequest {
  readonly qualityStatus: QualityStatus;
  /** Bắt buộc: lý do đổi trạng thái, ghi vào lịch sử. */
  readonly reason: string;
  /** Chỉ dùng cho serial: mã vật tư khi cùng số serial có ở nhiều mặt hàng. */
  readonly materialCode?: string;
}

export interface SerialMovement {
  readonly id: string;
  readonly movementType: SerialMovementType;
  readonly fromWarehouseCode?: string;
  readonly toWarehouseCode?: string;
  readonly documentId?: string;
  readonly documentCode?: string;
  readonly docType?: StockDocumentType;
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly stockState?: SerialStockState;
  readonly qualityStatus: QualityStatus;
  readonly previousQualityStatus?: QualityStatus;
  readonly reason?: string;
  readonly occurredAt: string;
  readonly actorId: string;
}

/** Lần xuất gần nhất của serial: chứng từ xuất và chứng từ nguồn (đơn bán, bảo hành). */
export interface SerialLastIssue {
  readonly documentId: string;
  readonly documentCode: string;
  readonly docType: StockDocumentType;
  readonly warehouseCode?: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly issuedAt: string;
}

/** Tra cứu một serial: mặt hàng, kho, trạng thái, lần xuất gần nhất và toàn bộ lịch sử. */
export interface SerialHistory {
  readonly id: string;
  readonly serialNumber: string;
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly warehouseCode?: string;
  readonly stockState?: SerialStockState;
  readonly currentStatus: SerialStatus;
  readonly qualityStatus: QualityStatus;
  readonly lastIssue?: SerialLastIssue;
  /** Bằng `lastIssue.issuedAt`; tiện cho bên tính hạn bảo hành. */
  readonly issuedAt?: string;
  readonly movements: readonly SerialMovement[];
}

/**
 * Mức phủ serial của một mặt hàng tại một kho: tồn trên sổ kho, số serial đã
 * gắn, số còn thiếu. `unassigned` > 0 nghĩa là còn hàng chưa có số serial.
 */
export interface SerialCoverage {
  readonly warehouseCode: string;
  readonly warehouseName?: string;
  /** Tồn trên sổ kho. */
  readonly quantity: number;
  /** Số serial đang Trong kho tại kho này. */
  readonly serialized: number;
  /** `quantity - serialized`, không âm. */
  readonly unassigned: number;
}

/** Gắn số serial cho hàng đã có trong tồn của một kho (hàng nhập từ API, tồn đầu kỳ, không kèm serial). */
export interface AssignSerialsRequest {
  readonly materialCode: string;
  readonly warehouseCode: string;
  readonly serialNumbers: readonly string[];
}

export interface AssignSerialsResult {
  readonly assigned: number;
  readonly coverage: SerialCoverage;
}

/** Serial của một kho khi bật theo dõi serial cho mặt hàng đang có tồn. */
export interface EnableSerialWarehouseInput {
  readonly warehouseCode: string;
  readonly serialNumbers: readonly string[];
}

/**
 * Bật theo dõi serial cho mặt hàng đang theo dõi thông thường (không theo lô), kèm số serial cho toàn bộ tồn hiện có
 * ở MỌI kho trong cùng một thao tác: kho nào có tồn thì phải khai đủ đúng bằng số lượng tồn, kho không có tồn thì
 * không khai. Mặt hàng chưa có tồn thì `assignments` để trống.
 */
export interface EnableSerialTrackingRequest {
  readonly materialCode: string;
  readonly assignments: readonly EnableSerialWarehouseInput[];
  readonly reason?: string;
}

export interface EnableSerialTrackingResult {
  readonly assigned: number;
  readonly coverage: readonly SerialCoverage[];
}

/** Thông tin lô trên dòng nhập: tạo lô mới hoặc cộng vào lô đã có cùng số lô. */
export interface StockDocumentLotInput {
  readonly lotNo: string;
  readonly manufacturedOn?: string;
  readonly expiresOn?: string;
  readonly supplier?: string;
  readonly certificateNo?: string;
}

/** Một phần số lượng xuất hoặc chuyển lấy từ một lô (đường API cũ `issues`, `transfers`). */
export interface LotAllocationInput {
  readonly lotNo: string;
  readonly quantity: number;
}

/**
 * `POST v1/issues`: xuất nhanh một mặt hàng. Không có chứng từ nguồn thì thành
 * chứng từ Chờ duyệt (ISS-BE-006). Hàng theo serial phải gửi đủ `serials`, số
 * phần tử bằng số lượng nguyên (ISS-BE-005); một dòng chỉ ghi lô hoặc serial.
 */
export interface IssueStockRequest {
  readonly warehouseCode: string;
  readonly materialCode: string;
  readonly quantity: number;
  readonly referenceType?: string;
  readonly referenceId?: string;
  readonly note?: string;
  readonly lots?: readonly LotAllocationInput[];
  readonly serials?: readonly string[];
  readonly counterparty?: MovementCounterparty;
}

/** `POST v1/transfers`: chuyển kho nhanh; hàng theo serial gửi đủ `serials` (ISS-BE-005). */
export interface TransferStockRequest {
  readonly fromWarehouseCode: string;
  readonly toWarehouseCode: string;
  readonly materialCode: string;
  readonly quantity: number;
  readonly note?: string;
  readonly lots?: readonly LotAllocationInput[];
  readonly serials?: readonly string[];
}

/**
 * `POST v1/movements/batch`: phiếu nhập khác hoặc xuất khác nhiều dòng, một kho.
 * Trả `PostedStockDocument` với chứng từ Chờ duyệt, `transactions: []` (ISS-BE-006).
 * Dòng hàng theo serial gửi đủ `serials` (ISS-BE-005).
 */
export interface MovementBatchRequest {
  readonly kind: 'receipt' | 'issue';
  /**
   * Bỏ trống: nhập khác / xuất khác. `RECEIPT_PURCHASE` (nhập mua hàng) và `ISSUE_PROJECT` (xuất cho dự án) dùng cho
   * màn Xuất/nhập kho để nhiều vật tư của một lần thao tác nằm trên một chứng từ.
   */
  readonly docType?: 'RECEIPT_PURCHASE' | 'ISSUE_PROJECT';
  readonly counterparty?: MovementCounterparty;
  readonly lines: readonly {
    readonly warehouseCode: string;
    readonly materialCode: string;
    readonly quantity: number;
    readonly unitCost?: number;
    readonly note?: string;
    readonly serials?: readonly string[];
    /** Lô nhận vào (phiếu nhập). Một dòng chỉ ghi lô hoặc serial. */
    readonly lot?: StockDocumentLotInput;
    /** Phân bổ lô khi xuất (phiếu xuất). */
    readonly lots?: readonly LotAllocationInput[];
  }[];
}

export type AssetTestResultStatus = 'PASSED' | 'FAILED' | 'WARNING';

export interface AssetTestRecord {
  readonly id: string;
  readonly assetId: string;
  readonly assetCode?: string;
  readonly testCode: string;
  readonly testType: string;
  readonly testDate: string;
  readonly nextTestDate?: string;
  readonly resultStatus: AssetTestResultStatus;
  readonly measuredParameters: Record<string, unknown>;
  readonly leadTester: string;
  readonly testingAgency?: string;
  readonly certificateNumber?: string;
  readonly attachmentUrls?: readonly string[];
  readonly note?: string;
  readonly createdAt: string;
}

export interface CreateAssetTestRecordRequest {
  readonly assetId: string;
  readonly testCode: string;
  readonly testType: string;
  readonly testDate: string;
  readonly nextTestDate?: string;
  readonly resultStatus: AssetTestResultStatus;
  readonly measuredParameters?: Record<string, unknown>;
  readonly leadTester: string;
  readonly testingAgency?: string;
  readonly certificateNumber?: string;
  readonly attachmentUrls?: readonly string[];
  readonly note?: string;
}

/**
 * Khai sê-ri cho một mã vật tư.
 *
 * Thời điểm duy nhất người ta cầm hiện vật trong tay và đọc được sê-ri là lúc
 * nhập kho, nên đây là chỗ khai. Bỏ qua lúc đó thì sau phải ra tận hiện trường.
 */
export interface RegisterSerialsRequest {
  readonly materialCode: string;
  /**
   * Bị bỏ qua từ T8-11: khai sê-ri chỉ ghi danh mục cá thể (chưa vào sổ kho).
   * Sê-ri vào kho qua chứng từ nhập (`serials` của dòng nhập).
   */
  readonly warehouseCode?: string;
  readonly serialNumbers: readonly string[];
  /** Tình trạng ban đầu, mặc định lấy giá trị đầu trong danh mục. */
  readonly currentStatus?: string;
  readonly locationType?: string;
}

/** Sửa tình trạng / vị trí sử dụng của MỘT cá thể. */
export interface UpdateSerialRequest {
  /** Đổi số serial; chỉ khi serial chưa phát sinh (chưa vào kho, chưa có lịch sử). */
  readonly serialNumber?: string;
  readonly currentStatus?: string;
  readonly locationType?: string;
  readonly internalCode?: string;
}

// ============================================================================
// INVENTORY LEDGER & TRANSACTIONS
// ============================================================================

export type TransactionType = 'IMPORT' | 'EXPORT' | 'TRANSFER_OUT' | 'TRANSFER_IN' | 'BORROW' | 'RETURN' | 'ADJUST';
export type WorkflowStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export interface MaterialInventory {
  readonly id: string;
  readonly warehouseId: string;
  readonly locationId?: string;
  readonly materialId: string;
  readonly quantity: number;
  readonly quantityReserved: number;
  /** Phần tồn không Đạt (lô, serial Cách ly, Lỗi, Chờ kiểm định). */
  readonly quantityBlocked: number;
  readonly available: number; // quantity - quantityReserved - quantityBlocked (generated)
  /** Giá vốn bình quân gia quyền của dòng tồn (kho, vật tư), 4 chữ số thập phân. */
  readonly avgCost?: number;
  readonly updatedAt: string;
}

/** Loại đối tác của một lần nhập (nơi nhập đến từ) hoặc xuất (nơi xuất đi đến). */
export type MovementCounterpartyType =
  | 'SUPPLIER'
  | 'DEPARTMENT'
  | 'CUSTOMER'
  | 'PROJECT'
  | 'ASSET'
  | 'WAREHOUSE';

export const MOVEMENT_COUNTERPARTY_TYPES: readonly MovementCounterpartyType[] = [
  'SUPPLIER',
  'DEPARTMENT',
  'CUSTOMER',
  'PROJECT',
  'ASSET',
  'WAREHOUSE',
];

/** Nơi nhập/xuất của cả phiếu, áp cho mọi dòng của phiếu. */
export interface MovementCounterparty {
  readonly type: MovementCounterpartyType;
  /** Tên nhà cung cấp, phòng ban, khách hàng, dự án hoặc mã thiết bị. */
  readonly name: string;
  readonly address?: string;
  /** Số hóa đơn / chứng từ gốc. */
  readonly documentNumber?: string;
}

export interface InventoryTransaction {
  readonly id: string;
  readonly transactionCode: string;
  readonly warehouseId: string;
  readonly locationId?: string;
  readonly materialId: string;
  readonly serialNumber?: string;
  readonly type: TransactionType;
  readonly quantity: number; // + or -
  readonly unitCost: number;
  readonly referenceType?: string;
  readonly referenceId?: string;
  readonly workflowStatus: WorkflowStatus;
  readonly note?: string;
  /** Nơi nhập đến từ / nơi xuất đi đến. Dòng cũ trước migration 0013 không có. */
  readonly counterpartyType?: MovementCounterpartyType;
  readonly counterpartyName?: string;
  readonly counterpartyAddress?: string;
  /** Chuyển kho: kho đích (dòng xuất) hoặc kho nguồn (dòng nhập). */
  readonly counterpartyWarehouseId?: string;
  readonly documentNumber?: string;
  readonly createdBy: string;
  readonly createdAt: string;
  /** Chứng từ kho sinh ra bút toán; bút toán trước migration 0011 không có. */
  readonly documentId?: string;
}

export type ReservationStatus = 'PENDING' | 'RESERVED' | 'PARTIALLY_ISSUED' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED';

export interface Reservation {
  readonly id: string;
  readonly reservationCode: string;
  readonly referenceType: string;
  readonly referenceId?: string;
  readonly status: ReservationStatus;
  readonly expiresAt?: string;
  readonly createdBy: string;
  readonly createdAt: string;
  /** Chứng từ nguồn (đơn bán, hợp đồng...). Giữ hàng tạo trước migration 0012 không có. */
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly idempotencyKey?: string;
  readonly items?: ReservationItem[];
}

export interface ReservationItem {
  readonly id: string;
  readonly reservationId: string;
  readonly warehouseId: string;
  readonly materialId: string;
  readonly quantityReserved: number;
  readonly quantityIssued: number;
}

export interface InventoryAdjustment {
  readonly id: string;
  readonly warehouseId: string;
  readonly materialId: string;
  readonly systemQuantity: number;
  readonly actualQuantity: number;
  readonly difference: number; // actualQuantity - systemQuantity (generated)
  readonly reason: string;
  readonly status: 'PENDING' | 'APPROVED' | 'REJECTED';
  readonly approvedBy?: string;
  readonly createdAt: string;
}

// ============================================================================
// API REQUESTS/RESPONSES
// ============================================================================

/**
 * Giữ hàng một hoặc nhiều dòng, tất cả hoặc không (Q4): thiếu một dòng thì không
 * dòng nào được giữ, trả 409 `RESERVATION_INSUFFICIENT_STOCK` kèm `shortages`.
 *
 * Kho đặt ở đầu phiếu, hoặc riêng từng dòng (`items[].warehouseCode`) khi giữ ở
 * nhiều kho. Bên gọi mới (Bán hàng) dùng `sourceType`, `sourceId`; bên gọi cũ dùng
 * `referenceType`, `referenceId` — thiếu một cặp thì lấy theo cặp kia.
 */
export interface CreateStockReservationRequest {
  readonly warehouseCode?: string;
  readonly referenceType?: string;
  readonly referenceId?: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
  /**
   * Gọi lại cùng khoá và cùng nội dung trả lại giữ hàng đã tạo, không giữ thêm;
   * cùng khoá mà khác nội dung trả 409 `IDEMPOTENCY_KEY_CONFLICT`.
   */
  readonly idempotencyKey?: string;
  /** ISO 8601, phải sau thời điểm gọi. Bỏ trống thì không tự hết hạn. */
  readonly expiresAt?: string;
  readonly notes?: string;
  readonly items: Array<{
    readonly materialCode: string;
    readonly quantityReserved: number;
    readonly warehouseCode?: string;
  }>;
}

/** Một dòng thiếu tồn khi giữ hàng, trả trong lỗi 409 `RESERVATION_INSUFFICIENT_STOCK`. */
export interface ReservationShortage {
  readonly materialId?: string;
  readonly materialCode: string;
  readonly warehouseId?: string;
  readonly warehouseCode: string;
  readonly requested: number;
  readonly available: number;
}

export interface ResolveAssetTaskTemplateRequest {
  readonly assetCode: string;
}

export interface ResolveAssetTaskTemplateResponse {
  readonly taskTemplate: Record<string, unknown>[];
}

export interface ResolveMaterialTaskTemplateRequest {
  readonly materialCode: string;
  readonly assetCode?: string;
}

export interface ResolveMaterialTaskTemplateResponse {
  readonly taskTemplate: Record<string, unknown>[];
}

// ============================================================================
// EVENTS
// ============================================================================

export const INVENTORY_RESERVATION_CREATED_EVENT = 'inventory.reservation.created';
export const INVENTORY_RESERVATION_RELEASED_EVENT = 'inventory.reservation.released';
export const INVENTORY_RESERVATION_EXPIRED_EVENT = 'inventory.reservation.expired';

export const INVENTORY_RESERVATION_EVENT_TYPES = [
  INVENTORY_RESERVATION_CREATED_EVENT,
  INVENTORY_RESERVATION_RELEASED_EVENT,
  INVENTORY_RESERVATION_EXPIRED_EVENT,
] as const;

export type InventoryReservationEventType = (typeof INVENTORY_RESERVATION_EVENT_TYPES)[number];

/** Một dòng trong sự kiện giữ hàng: số đã giữ lúc tạo, hoặc số vừa nhả khi nhả, hết hạn. */
export interface InventoryReservationEventLine {
  readonly materialId: string;
  readonly materialCode: string;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly quantity: number;
}

/**
 * Payload chung của `inventory.reservation.*`. Trường `referenceType`,
 * `referenceId`, `materialCode`, `quantityReserved` có từ trước (chưa ai phát);
 * giữ lại để không bỏ trường, với giữ hàng nhiều dòng thì `materialCode` và
 * `quantityReserved` lấy theo dòng đầu.
 */
export interface InventoryStockReservationCreatedPayload {
  readonly reservationId: string;
  readonly reservationCode: string;
  readonly referenceType: string;
  /** Giữ hàng không gắn đối tượng thì null. */
  readonly referenceId: string | null;
  readonly materialCode: string;
  readonly quantityReserved: number;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly expiresAt: string | null;
  readonly lines: readonly InventoryReservationEventLine[];
  /** Null khi hệ thống tự làm. */
  readonly actorUserId: string | null;
}

/** `inventory.reservation.released` và `.expired`: phần chưa xuất vừa được trả về khả dụng. */
export interface InventoryReservationReleasedPayload {
  readonly reservationId: string;
  readonly reservationCode: string;
  readonly referenceType: string;
  readonly referenceId: string | null;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly status: 'CANCELLED' | 'EXPIRED';
  readonly releasedLines: readonly InventoryReservationEventLine[];
  readonly releasedQuantity: number;
  /** Null khi hệ thống tự làm (job hết hạn). */
  readonly actorUserId: string | null;
}

export type InventoryReservationExpiredPayload = InventoryReservationReleasedPayload;

export const INVENTORY_STOCK_ISSUED_EVENT = 'inventory.stock.issued';
export const INVENTORY_STOCK_RETURNED_EVENT = 'inventory.stock.returned';

export const INVENTORY_STOCK_EVENT_TYPES = [
  INVENTORY_STOCK_ISSUED_EVENT,
  INVENTORY_STOCK_RETURNED_EVENT,
] as const;

export type InventoryStockEventType = (typeof INVENTORY_STOCK_EVENT_TYPES)[number];

/** Một dòng đã ghi sổ trong sự kiện xuất kho, nhập trả. */
export interface InventoryStockEventLine {
  readonly lineId: string;
  readonly lineNo: number;
  readonly materialId: string;
  readonly materialCode: string;
  /** IN cộng tồn, OUT trừ tồn; chứng từ đảo có chiều ngược với chứng từ gốc. */
  readonly direction: StockDocumentLineDirection;
  readonly quantity: number;
  /** Giá vốn đơn vị lúc ghi sổ (4 chữ số thập phân). */
  readonly unitCost: number;
  /** `quantity × unitCost`, làm tròn 2 chữ số. */
  readonly costAmount: number;
  readonly lotId: string | null;
  readonly lotNo: string | null;
  readonly serials: readonly string[];
  readonly reservationId: string | null;
  /** Dòng xuất gốc của dòng nhập trả, nếu có. */
  readonly sourceLineId: string | null;
}

/**
 * `inventory.stock.issued`: chứng từ xuất (ISSUE_*) vừa ghi sổ, trong cùng
 * transaction với ghi sổ (T1-27). Bên nghe chống trùng theo `documentId`.
 *
 * Chứng từ đảo của chứng từ xuất cũng phát sự kiện này với `reversesDocumentId`
 * khác null và dòng chiều IN: bên nghe hiểu là huỷ tác dụng của chứng từ gốc,
 * không phải một lần giao thêm.
 *
 * `transactionCode`, `materialCode`, `quantityIssued`, `warehouseCode`,
 * `referenceType`, `referenceId` có từ trước (chưa ai phát); giữ để không bỏ
 * trường, lấy theo dòng đầu và nguồn của chứng từ.
 */
export interface InventoryStockIssuedPayload {
  readonly transactionCode: string;
  readonly materialCode: string;
  readonly quantityIssued: number;
  readonly warehouseCode: string;
  readonly referenceType?: string;
  readonly referenceId?: string;
  readonly documentId: string;
  readonly documentCode: string;
  readonly docType: StockDocumentType;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly warehouseId: string;
  readonly reversesDocumentId: string | null;
  readonly postedAt: string;
  readonly lines: readonly InventoryStockEventLine[];
  readonly totalCostAmount: number;
  /** Null khi hệ thống tự làm. */
  readonly actorUserId: string | null;
}

/**
 * `inventory.stock.returned`: chứng từ nhập trả hàng bán (RECEIPT_SALES_RETURN)
 * vừa ghi sổ. `qualityStatus` là trạng thái chất lượng hàng nhận về (Chờ kiểm
 * định với nhập trả qua API nội bộ).
 */
export interface InventoryStockReturnedPayload extends InventoryStockIssuedPayload {
  readonly qualityStatus: QualityStatus;
  /**
   * Chứng từ xuất gốc mà phiếu nhập trả tham chiếu (theo `sourceLineId` của dòng đầu); không có dòng tham chiếu thì
   * null. Trường thêm sau, bên nghe cũ bỏ qua được.
   */
  readonly returnsDocumentId?: string | null;
}

/**
 * `inventory.stock-document.cancelled`: chứng từ kho có nguồn (`sourceType`,
 * `sourceId`) vừa bị huỷ (thủ kho bấm Huỷ trên màn Kho, hoặc phân hệ nguồn huỷ
 * qua `POST v1/internal/issue-requests/:id/cancel`), ghi trong cùng transaction
 * với việc huỷ. Chứng từ chưa ghi sổ nên tồn kho không đổi. Bên nghe chống trùng
 * theo `documentId`.
 */
export const INVENTORY_STOCK_DOCUMENT_CANCELLED_EVENT = 'inventory.stock-document.cancelled';

export interface InventoryStockDocumentCancelledPayload {
  readonly documentId: string;
  readonly documentCode: string;
  readonly docType: StockDocumentType;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly warehouseCode: string;
  /** Trạng thái ngay trước khi huỷ (Nháp, Chờ duyệt, Đã duyệt). */
  readonly previousStatus: StockDocumentStatus;
  readonly cancelledAt: string;
  readonly reason: string | null;
  /** Người dùng huỷ; null khi phân hệ khác huỷ thay mà không gửi người làm. */
  readonly actorUserId: string | null;
  /** `true`: phân hệ nguồn tự huỷ qua API nội bộ (không phải thủ kho huỷ trên màn Kho). */
  readonly cancelledBySource: boolean;
}

export interface InventoryStockTransferredPayload {
  readonly transactionCode: string;
  readonly materialCode: string;
  readonly quantity: number;
  readonly fromWarehouse: string;
  readonly toWarehouse: string;
}

// ---------------------------------------------------------------- Cấu hình module

/**
 * Khoá cấu hình của module Kho.
 *
 * Union đóng, cố ý: bảng lưu là khoá–giá trị nên đây là lớp chặn duy nhất giữ
 * cho nó không trôi thành kho dữ liệu tự do. Thêm tính năng cấu hình mới = thêm
 * một khoá ở đây, không phát sinh bảng.
 */
export const INVENTORY_SETTINGS_KEYS = [
  'dashboard.cards',
  'catalog.material',
  'catalog.asset',
  'catalog.unit',
  'numbering.material',
  'catalog.trade',
  'catalog.supplier',
  'supplier.input',
  'documents.approval',
  'purchase.approval',
  'proposal.approval',
  'purchase.rules',
  'costing.method',
  'warehouse.location.levels',
  'tracking.defaultByCategory',
  'notifications.recipients',
] as const;

export type InventorySettingsKey = (typeof INVENTORY_SETTINGS_KEYS)[number];

// ------------------------------------------------- Người nhận thông báo của Kho

/**
 * Loại thông báo của Kho mà quản trị chọn người nhận. Mỗi loại ứng với một sự kiện outbox của Kho (`eventType`);
 * Kho chỉ gửi tới chức danh/nhân viên đã chọn, KHÔNG gửi cho "mọi người có quyền ghi".
 */
export const INVENTORY_NOTIFICATION_KEYS = [
  'ISSUE_REQUEST_CREATED',
  'DOCUMENT_PENDING_APPROVAL',
  'RETURN_PENDING',
  'STOCKTAKE_PENDING',
  'STOCK_LOW',
  'RESERVATION_EXPIRING',
] as const;
export type InventoryNotificationKey = (typeof INVENTORY_NOTIFICATION_KEYS)[number];

export const INVENTORY_NOTIFICATION_EVENT_TYPE: Readonly<Record<InventoryNotificationKey, string>> = {
  ISSUE_REQUEST_CREATED: 'inventory.issue-request.created',
  DOCUMENT_PENDING_APPROVAL: 'inventory.document.pending-approval',
  RETURN_PENDING: 'inventory.return-request.created',
  STOCKTAKE_PENDING: 'inventory.stocktake.pending',
  STOCK_LOW: 'inventory.stock.low',
  RESERVATION_EXPIRING: 'inventory.reservation.expiring',
};

export const INVENTORY_NOTIFICATION_LABEL: Readonly<Record<InventoryNotificationKey, { readonly label: string; readonly description: string }>> = {
  ISSUE_REQUEST_CREATED: { label: 'Yêu cầu xuất mới từ đơn bán', description: 'Bán hàng gửi yêu cầu xuất kho (chứng từ xuất nháp) cần thủ kho xử lý.' },
  DOCUMENT_PENDING_APPROVAL: { label: 'Chứng từ chờ duyệt', description: 'Chứng từ kho vừa được gửi duyệt, cần người duyệt xử lý.' },
  RETURN_PENDING: { label: 'Phiếu nhập trả chờ thủ kho', description: 'Có phiếu nhập trả hàng bán (nháp) chờ ghi sổ khi hàng về kho.' },
  STOCKTAKE_PENDING: { label: 'Kiểm kê chờ duyệt', description: 'Đợt kiểm kê đã gửi duyệt (kèm số dòng chênh lệch).' },
  STOCK_LOW: { label: 'Hàng dưới mức tối thiểu', description: 'Tồn khả dụng của vật tư xuống dưới mức tối thiểu.' },
  RESERVATION_EXPIRING: { label: 'Giữ chỗ sắp hết hạn', description: 'Giữ chỗ vật tư sắp hết hạn, cần gia hạn hoặc nhả.' },
};

/** Người nhận một loại thông báo: các chức danh (người đang giữ chức danh nhận) và/hoặc nhân viên cụ thể. */
export interface InventoryNotificationRoute {
  readonly positionIds: readonly string[];
  readonly userIds: readonly string[];
}

/** Loại chưa có dòng (hoặc cả hai danh sách rỗng) nghĩa là CHƯA có người nhận: thông báo không gửi tới ai. */
export interface InventoryNotificationRecipientsSettings {
  readonly routes: Partial<Record<InventoryNotificationKey, InventoryNotificationRoute>>;
}

/** Danh sách id thẻ dashboard admin đã chọn. Thứ tự trong mảng là thứ tự hiển thị. */
export interface DashboardCardSelection {
  readonly cardIds: readonly string[];
}

/** Những trường tuỳ chọn mà form vật tư/thiết bị được phép hiện. */
export interface InventoryCatalogSettings {
  readonly enabledAttributes: readonly string[];
  readonly enabledStatuses: readonly string[];
  /**
   * Danh mục "đang ở đâu": vận hành, mượn thí nghiệm, gửi đi sửa…
   *
   * Câu hỏi ĐỘC LẬP với tình trạng. Một máy biến áp có thể vừa còn tốt vừa đang
   * cho mượn — gộp hai vế vào một cột thì chọn vế này là mất vế kia.
   *
   * Rỗng nghĩa là tenant chưa khai, và khi đó ô chọn không hiện. Không có giá
   * trị dựng sẵn: mỗi đơn vị gọi tên các trạng thái này một khác.
   */
  readonly usageStates: readonly string[];
  /**
   * Danh mục "Loại vật tư".
   *
   * Rỗng thì cột Loại để trống và ô chọn không có gì — không bịa giá trị dựng
   * sẵn, vì mỗi đơn vị phân loại theo một trục khác nhau.
   */
  readonly types: readonly string[];
  readonly priceFieldsEnabled: boolean;
  readonly warrantyFieldsEnabled: boolean;
}

/**
 * Danh mục đơn vị tính.
 *
 * Trước đây đơn vị là ô nhập tự do, nên cùng một thứ vào kho dưới ba cái tên
 * ("Cái", "cái", "chiếc") và không cộng gộp được. Cho chọn từ danh mục thì mọi
 * dòng nói cùng một ngôn ngữ; admin tự thêm/xoá nên không phải chờ bản mới.
 */
/**
 * Đơn vị dựng sẵn của dịch vụ, lấy từ các tệp dịch vụ thực tế (xếp theo mức dùng). Chỉ là mặc định cho tenant chưa khai:
 * admin thêm bớt ở Cài đặt > Đơn vị tính.
 */
export const DEFAULT_SERVICE_UNITS: readonly string[] = [
  'Gói',
  'Hệ thống',
  'Bộ',
  'Máy',
  'Tổ máy',
  'Nhà máy',
  'Mẫu',
  'Điểm đo',
  'Vị trí',
];

export interface InventoryUnitCatalog {
  /** Đơn vị của hàng hóa (Cái, Mét, Kg...). */
  readonly units: readonly string[];
  /** Đơn vị của dịch vụ (Gói, Hệ thống, Điểm đo...); danh mục riêng vì dịch vụ không đếm bằng đơn vị của hàng. */
  readonly serviceUnits: readonly string[];
}

/**
 * Danh mục cho trang Hàng hóa: phân loại (mỗi nhóm một danh sách riêng) và hình thức sử dụng.
 * Rỗng nghĩa là tenant chưa khai: ô chọn không có gì, không bịa giá trị dựng sẵn.
 */
export interface InventoryTradeCatalog {
  /** Phân loại của hàng hóa (mặt hàng có tồn kho). */
  readonly goodsCategories: readonly string[];
  /** Phân loại của dịch vụ. */
  readonly serviceCategories: readonly string[];
  /** Sử dụng: chỉ bán, chỉ tặng, đi kèm combo... */
  readonly usageModes: readonly string[];
}

/** Trần số nhà cung cấp trong danh mục và độ dài tên (khớp `materials.supplier` varchar 180). */
export const SUPPLIER_CATALOG_MAX_ITEMS = 500;
export const SUPPLIER_NAME_MAX_LENGTH = 180;

/**
 * Danh mục nhà cung cấp của tenant, khai ở Cài đặt.
 *
 * Trước đây nhà cung cấp là chữ tự do ở bốn nơi (hồ sơ mặt hàng, lô, bút toán sổ cái), nên "Cty A" và
 * "Công ty A" là hai nhà khác nhau. Danh mục là danh sách tên chuẩn để chọn; không phải bảng đối tác.
 */
export interface InventorySupplierCatalog {
  readonly suppliers: readonly string[];
}

/**
 * Cách nhập nhà cung cấp.
 * - `CATALOG_ONLY` (mặc định): chỉ chọn từ danh mục. Chỉ có hiệu lực khi danh mục có ít nhất một nhà cung cấp;
 *   danh mục rỗng thì vẫn nhập tự do, để tenant chưa khai danh mục không bị chặn nhập kho.
 * - `CATALOG_OR_FREE`: chọn từ danh mục hoặc gõ tự do.
 */
export const SUPPLIER_INPUT_MODES = ['CATALOG_ONLY', 'CATALOG_OR_FREE'] as const;
export type SupplierInputMode = (typeof SUPPLIER_INPUT_MODES)[number];

export interface InventorySupplierInputSettings {
  readonly mode: SupplierInputMode;
}

/**
 * Quy tắc "chỉ chọn từ danh mục" có hiệu lực không: chọn `CATALOG_ONLY` VÀ danh mục có ít nhất một mục.
 *
 * Danh mục rỗng thì nhập tự do. Mặc định của tenant là `CATALOG_ONLY` nên nếu rỗng mà vẫn chặn thì mọi lần
 * nhập kho có nhà cung cấp ở tenant hiện có sẽ lỗi ngay sau khi nâng cấp. Server và giao diện cùng gọi hàm
 * này để không lệch nhau.
 */
export function isSupplierCatalogEnforced(
  suppliers: readonly string[],
  mode: SupplierInputMode,
): boolean {
  return mode === 'CATALOG_ONLY' && suppliers.some((name) => name.trim() !== '');
}

/** Một nhà cung cấp tìm thấy trong dữ liệu cũ (chữ tự do), đã gộp các biến thể viết khác nhau. */
export interface LegacySupplierCandidate {
  /** Tên đề xuất đưa vào danh mục: biến thể được dùng nhiều nhất. */
  readonly name: string;
  /** Các cách viết khác nhau đã gộp vào mục này (gồm cả `name`). */
  readonly variants: readonly string[];
  readonly materialCount: number;
  readonly lotCount: number;
  readonly transactionCount: number;
  /** Đã có trong danh mục (so sánh sau chuẩn hóa) nên không cần thêm. */
  readonly inCatalog: boolean;
}

export interface LegacySupplierCandidatesResponse {
  readonly candidates: readonly LegacySupplierCandidate[];
}

/**
 * Quy tắc duyệt chứng từ kho (nhập khác, xuất khác, điều chỉnh).
 *
 * Người lập được tự duyệt, tự đảo chứng từ và đợt kiểm kê của mình (Posotec, 2026-12-13); nhật ký xử lý ghi `selfApproved`.
 */
export interface InventoryDocumentApprovalSettings {
  /**
   * @deprecated Không còn tác dụng với phiếu kho lẫn đợt kiểm kê: người lập luôn được tự duyệt. Giữ trường để API cũ và
   * dữ liệu cấu hình đã lưu vẫn hợp lệ.
   */
  readonly allowSelfApproval: boolean;
  /**
   * `FIXED_APPROVER` (mặc định): loại chứng từ phải duyệt thì chỉ ghi sổ khi Đã duyệt (ISS-BE-006).
   * `NOT_APPLICABLE`: tenant không áp dụng bước duyệt, tạo chứng từ là ghi sổ ngay.
   */
  readonly mode: InventoryApprovalMode;
  /** Chế độ riêng theo nhóm chứng từ; nhóm không có ở đây thì theo `mode` mặc định. */
  readonly overrides: Partial<Record<InventoryApprovalGroup, InventoryApprovalMode>>;
  /**
   * Người duyệt cố định theo chức danh, áp cho cách duyệt `FIXED_APPROVER`. Khoá `DEFAULT` là của dòng mặc định;
   * nhóm có chọn riêng cách duyệt dùng khoá của chính nó. Không có khai báo thì ai có quyền duyệt kho đều duyệt được.
   */
  readonly approvers: Partial<Record<InventoryApproverKey, InventoryApproverRoute>>;
}

export type InventoryApproverKey = 'DEFAULT' | InventoryApprovalGroup;

/** Chức danh duyệt và chức danh dự phòng (tuỳ chọn), như cấu hình duyệt trực tiếp của HRM. */
export interface InventoryApproverRoute {
  readonly positionId: string;
  readonly fallbackPositionId?: string;
}

/** Chức danh trong sơ đồ tổ chức, để chọn làm người duyệt. */
export interface ApprovalPositionOption {
  readonly id: string;
  readonly name: string;
}

/**
 * Cách duyệt: `FIXED_APPROVER` người có quyền duyệt kho duyệt trong Kho (mặc định, giữ ISS-BE-006);
 * `PROCEDURE` duyệt qua Procedure Engine (chưa dùng được); `NOT_APPLICABLE` không áp dụng, tạo phiếu là ghi sổ ngay.
 */
export const INVENTORY_APPROVAL_MODES = ['FIXED_APPROVER', 'PROCEDURE', 'NOT_APPLICABLE'] as const;
export type InventoryApprovalMode = (typeof INVENTORY_APPROVAL_MODES)[number];

/** Nhóm chứng từ cấu hình duyệt riêng, giống từng loại đơn ở cấu hình duyệt của HRM. */
export const INVENTORY_APPROVAL_GROUPS = ['RECEIPT', 'ISSUE', 'TRANSFER', 'ADJUSTMENT'] as const;
export type InventoryApprovalGroup = (typeof INVENTORY_APPROVAL_GROUPS)[number];

export const INVENTORY_APPROVAL_GROUP_LABEL: Readonly<Record<InventoryApprovalGroup, string>> = {
  RECEIPT: 'Phiếu nhập kho',
  ISSUE: 'Phiếu xuất kho',
  TRANSFER: 'Phiếu chuyển kho',
  ADJUSTMENT: 'Phiếu điều chỉnh tồn',
};

/** Nhóm duyệt của một loại chứng từ. Chuyển kho (cả hai vế) là nhóm riêng, không tính vào nhập hay xuất. */
export function approvalGroupOf(docType: string): InventoryApprovalGroup {
  if (docType === 'TRANSFER' || docType === 'ISSUE_TRANSFER' || docType === 'RECEIPT_TRANSFER') return 'TRANSFER';
  if (docType === 'ADJUSTMENT') return 'ADJUSTMENT';
  return docType.startsWith('RECEIPT_') ? 'RECEIPT' : 'ISSUE';
}

/** Khai báo người duyệt áp cho một loại chứng từ, nếu cách duyệt là người duyệt cố định và có khai báo chức danh. */
export function approverRouteFor(
  settings: Pick<InventoryDocumentApprovalSettings, 'mode' | 'overrides' | 'approvers'>,
  docType: string,
): InventoryApproverRoute | undefined {
  const group = approvalGroupOf(docType);
  const own = settings.overrides[group];
  if ((own ?? settings.mode) !== 'FIXED_APPROVER') return undefined;
  return settings.approvers[own ? group : 'DEFAULT'];
}

/** Chế độ áp dụng cho một loại chứng từ: riêng theo nhóm nếu có, không thì mặc định. */
export function approvalModeFor(
  settings: Pick<InventoryDocumentApprovalSettings, 'mode' | 'overrides'>,
  docType: string,
): InventoryApprovalMode {
  return settings.overrides[approvalGroupOf(docType)] ?? settings.mode;
}

/**
 * Phương pháp tính giá xuất kho. Union đóng; hiện chỉ có bình quân gia quyền tức
 * thời (D4). FIFO làm ở P2.
 */
export const COSTING_METHODS = ['MOVING_AVERAGE'] as const;
export type CostingMethod = (typeof COSTING_METHODS)[number];

export interface InventoryCostingSettings {
  readonly method: CostingMethod;
}

export interface InventorySettings {
  readonly 'dashboard.cards': DashboardCardSelection;
  readonly 'catalog.material': InventoryCatalogSettings;
  readonly 'catalog.asset': InventoryCatalogSettings;
  readonly 'catalog.unit': InventoryUnitCatalog;
  readonly 'numbering.material': InventoryNumberingSettings;
  readonly 'catalog.trade': InventoryTradeCatalog;
  readonly 'catalog.supplier': InventorySupplierCatalog;
  readonly 'supplier.input': InventorySupplierInputSettings;
  readonly 'documents.approval': InventoryDocumentApprovalSettings;
  readonly 'purchase.approval': PurchaseApprovalSettings;
  readonly 'proposal.approval': PurchaseApprovalSettings;
  readonly 'purchase.rules': PurchaseRulesSettings;
  readonly 'costing.method': InventoryCostingSettings;
  readonly 'warehouse.location.levels': WarehouseLocationLevelsSettings;
  readonly 'tracking.defaultByCategory': TrackingDefaultsByCategory;
  readonly 'notifications.recipients': InventoryNotificationRecipientsSettings;
}

export interface SettingsEntry<TValue> {
  readonly key: string;
  readonly value: TValue;
  readonly version: number;
  readonly updatedAt: string;
  readonly updatedBy?: string;
}

/** Đọc cả module: mọi khoá đều có mặt, khoá thiếu dòng được điền giá trị mặc định. */
export type InventorySettingsSnapshot = {
  readonly [K in InventorySettingsKey]: SettingsEntry<InventorySettings[K]>;
};

export interface UpdateSettingsRequest<TValue> {
  readonly value: TValue;
  /** Version đã đọc; lệch thì trả 409. Bỏ trống là ghi đè bất chấp. */
  readonly expectedVersion?: number;
  /** Lý do đổi, bắt buộc (10 đến 500 ký tự) khi đổi chính sách duyệt chứng từ `documents.approval`. */
  readonly reason?: string;
}

/** Một lần đổi chính sách duyệt chứng từ, để hiển thị lịch sử ở Cài đặt. */
export interface ApprovalPolicyChange {
  readonly id: string;
  readonly previous: InventoryDocumentApprovalSettings;
  readonly current: InventoryDocumentApprovalSettings;
  readonly reason: string;
  readonly changedBy?: string;
  readonly changedAt: string;
}

// ------------------------------------------------- Tài liệu đính kèm thiết bị

/**
 * Đuôi tệp được phép và content-type tương ứng.
 *
 * Kiểm cả hai chiều: đuôi phải nằm trong danh sách, và content-type client khai
 * phải khớp đúng đuôi đó. Chỉ kiểm một chiều thì đổi tên `a.exe` thành `a.pdf`
 * là qua được.
 */
export const ASSET_DOCUMENT_TYPES: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
};

export const ASSET_DOCUMENT_MAX_BYTES = 50 * 1024 * 1024;

export interface AssetDocument {
  readonly id: string;
  readonly assetCode: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
  readonly note?: string;
  readonly uploadedBy: string;
  readonly createdAt: string;
}

/** Tài liệu thiết bị cho phân hệ khác đọc (chỉ đọc): siêu dữ liệu và URL tải ký ngắn hạn, không có `object_key`. */
export interface InternalAssetDocument {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number | null;
  readonly note: string | null;
  readonly createdAt: string;
  readonly downloadUrl: string;
  readonly expiresInSeconds: number;
}

export interface CreateAssetDocumentRequest {
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
  readonly note?: string;
}

/**
 * Tệp đi thẳng từ trình duyệt lên object storage bằng `uploadUrl`; server không
 * làm trung gian truyền dữ liệu.
 */
export interface CreateAssetDocumentResponse {
  readonly document: AssetDocument;
  readonly uploadUrl: string;
  readonly expiresInSeconds: number;
}

// ============================================================================
// STOCKTAKE (KIỂM KÊ KHO)
// ============================================================================

export type StocktakeStatus =
  | 'DRAFT'
  | 'COUNTING'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'POSTED'
  | 'CANCELLED';

export type StocktakeScopeType = 'ALL' | 'CATEGORY' | 'SPECIFIC_ITEMS';

export interface StocktakeLotAllocation {
  readonly lotNumber: string;
  readonly systemQty: number;
  readonly actualQty: number;
  readonly expiryDate?: string;
}

export interface StocktakeSerialAllocation {
  readonly serialNumber: string;
  readonly status: 'FOUND' | 'MISSING' | 'EXTRA';
}

export interface StocktakeLineAudit {
  readonly id: string;
  readonly lineId: string;
  readonly previousQuantity?: number;
  readonly newQuantity: number;
  readonly operator: string;
  readonly timestamp: string;
  readonly reason?: string;
}

export interface StocktakeLine {
  readonly id: string;
  readonly sessionId: string;
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly binLocation?: string;
  readonly binLocationOriginal?: string;
  readonly isSerialized?: boolean;
  readonly isLotTracked?: boolean;
  readonly systemQuantity: number;
  /** Tồn thực tế hiện tại của kho (chỉ có khi đợt chưa ghi sổ), để thấy biến động sau snapshot. */
  readonly currentQuantity?: number;
  readonly countRound1?: number;
  readonly countRound2?: number;
  readonly actualQuantity?: number;
  readonly difference: number; // actualQuantity - systemQuantity
  readonly unitCost?: number;
  readonly differenceValue?: number;
  readonly reason?: string;
  readonly status: 'UNCOUNTED' | 'MATCHED' | 'SURPLUS' | 'DEFICIT';
  readonly lotAllocations?: readonly StocktakeLotAllocation[];
  readonly serialAllocations?: readonly StocktakeSerialAllocation[];
  readonly note?: string;
  readonly updatedAt?: string;
  readonly audits?: readonly StocktakeLineAudit[];
}

export interface StocktakeSession {
  readonly id: string;
  readonly code: string; // KK-YYYY-xxxxx
  readonly title: string;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName?: string;
  readonly status: StocktakeStatus;
  readonly scopeType: StocktakeScopeType;
  readonly scopeCategories?: readonly string[];
  readonly specificMaterialCodes?: readonly string[];
  readonly stocktakeDate?: string;
  readonly snapshotAt?: string;
  readonly leadAuditor?: string;
  readonly auditors?: readonly string[];
  readonly approvedBy?: string;
  readonly approvedAt?: string;
  readonly note?: string;
  readonly totalItems: number;
  readonly countedItems: number;
  readonly differenceItems: number;
  readonly totalVarianceValue: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly createdBy?: string;
  readonly submittedBy?: string;
  readonly submittedAt?: string;
  readonly postedAt?: string;
  /** Lý do khi quản lý trả đợt về đếm lại (lần trả gần nhất). */
  readonly rejectReason?: string;
  readonly cancelReason?: string;
  /** Chứng từ điều chỉnh sinh ra khi ghi sổ; trống nếu chưa ghi sổ hoặc đợt không có chênh lệch. */
  readonly documentId?: string;
  readonly documentCode?: string;
  readonly lines?: readonly StocktakeLine[];
}

export interface StocktakeListQuery {
  readonly warehouseCode?: string;
  readonly status?: StocktakeStatus;
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface StocktakePage {
  readonly items: readonly StocktakeSession[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface UpdateStocktakeLinesRequest {
  readonly lines: readonly UpdateStocktakeLineInput[];
}

/** Trả về đếm lại, huỷ đợt: bắt buộc có lý do. */
export interface StocktakeReasonRequest {
  readonly reason: string;
}

export interface StocktakeLinesResult {
  readonly session: StocktakeSession;
  readonly lines: readonly StocktakeLine[];
}

/**
 * Vật tư có giữ chỗ không còn đủ hàng sau khi ghi sổ kiểm kê. Kiểm kê phản ánh tồn
 * thực tế nên vẫn ghi sổ được; hệ thống KHÔNG tự huỷ giữ chỗ, người bán xử lý.
 */
export interface StocktakeReservationShortfall {
  readonly materialCode: string;
  readonly materialName?: string;
  readonly unit?: string;
  readonly warehouseCode: string;
  /** Tồn thực tế sau điều chỉnh. */
  readonly quantity: number;
  /** Số lượng đang giữ chỗ. */
  readonly reserved: number;
  /** Số lượng giữ chỗ không còn hàng bảo đảm (luôn dương). */
  readonly shortfall: number;
  /** Mã các giữ chỗ còn mở của vật tư tại kho (tối đa 20, cũ nhất trước). */
  readonly reservationCodes: readonly string[];
}

export interface StocktakePostResult {
  readonly session: StocktakeSession;
  /** Chứng từ điều chỉnh đã ghi sổ; trống khi đợt không có dòng chênh lệch. */
  readonly document?: StockDocument;
  /** Giữ chỗ thiếu hàng sau điều chỉnh; trống hoặc vắng khi không có. */
  readonly reservationShortfalls?: readonly StocktakeReservationShortfall[];
}

export interface CreateStocktakeRequest {
  readonly code?: string;
  readonly title: string;
  readonly warehouseCode: string;
  readonly stocktakeDate?: string;
  readonly scopeType: StocktakeScopeType;
  readonly scopeCategories?: readonly string[];
  readonly specificMaterialCodes?: readonly string[];
  readonly leadAuditor?: string;
  readonly auditors?: readonly string[];
  readonly note?: string;
}

export interface UpdateStocktakeLineInput {
  readonly lineId: string;
  readonly binLocation?: string;
  readonly countRound1?: number;
  readonly countRound2?: number;
  readonly actualQuantity?: number;
  readonly reason?: string;
  readonly note?: string;
  readonly lotAllocations?: readonly StocktakeLotAllocation[];
  readonly serialAllocations?: readonly StocktakeSerialAllocation[];
}

// ---------------------------------------------------------------- Chứng từ kho

export const STOCK_DOCUMENT_TYPES = [
  'RECEIPT_PURCHASE',
  'RECEIPT_SALES_RETURN',
  'RECEIPT_TRANSFER',
  'RECEIPT_OTHER',
  'ISSUE_SALES',
  'ISSUE_PROJECT',
  'ISSUE_WARRANTY',
  'ISSUE_TRANSFER',
  'ISSUE_OTHER',
  'ADJUSTMENT',
  'TRANSFER',
] as const;

export type StockDocumentType = (typeof STOCK_DOCUMENT_TYPES)[number];

export const STOCK_DOCUMENT_TYPE_LABEL: Readonly<Record<StockDocumentType, string>> = {
  RECEIPT_PURCHASE: 'Nhập mua hàng',
  RECEIPT_SALES_RETURN: 'Nhập trả hàng bán',
  RECEIPT_TRANSFER: 'Nhập điều chuyển',
  RECEIPT_OTHER: 'Nhập khác',
  ISSUE_SALES: 'Xuất bán hàng',
  ISSUE_PROJECT: 'Xuất cho dự án',
  ISSUE_WARRANTY: 'Xuất bảo hành',
  ISSUE_TRANSFER: 'Xuất điều chuyển',
  ISSUE_OTHER: 'Xuất khác',
  ADJUSTMENT: 'Điều chỉnh tồn',
  TRANSFER: 'Điều chuyển kho',
};

export const STOCK_DOCUMENT_STATUSES = [
  'DRAFT',
  'PENDING',
  'APPROVED',
  'REJECTED',
  'POSTED',
  'CANCELLED',
] as const;

export type StockDocumentStatus = (typeof STOCK_DOCUMENT_STATUSES)[number];

export const STOCK_DOCUMENT_STATUS_LABEL: Readonly<Record<StockDocumentStatus, string>> = {
  DRAFT: 'Nháp',
  PENDING: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Từ chối',
  POSTED: 'Đã ghi sổ',
  CANCELLED: 'Đã huỷ',
};

/** Chiều của dòng: IN cộng tồn, OUT trừ tồn. Dòng điều chuyển ghi OUT (xuất khỏi kho đi). */
export type StockDocumentLineDirection = 'IN' | 'OUT';

export interface StockDocumentLine {
  readonly id: string;
  readonly lineNo: number;
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit?: string;
  readonly quantity: number;
  readonly direction: StockDocumentLineDirection;
  readonly unitCost: number;
  readonly costAmount?: number;
  readonly reservationId?: string;
  readonly lotId?: string;
  readonly lotNo?: string;
  readonly lotExpiresOn?: string;
  /** Serial của dòng, đúng bằng số lượng. */
  readonly serials?: readonly string[];
  /** Dòng xuất gốc mà dòng nhập trả này lấy giá vốn. */
  readonly sourceLineId?: string;
  readonly note?: string;
}

export interface StockDocument {
  readonly id: string;
  readonly code: string;
  readonly docType: StockDocumentType;
  readonly status: StockDocumentStatus;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly targetWarehouseId?: string;
  readonly targetWarehouseCode?: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly idempotencyKey?: string;
  /** Ngày chứng từ, dạng YYYY-MM-DD. */
  readonly documentDate: string;
  readonly note?: string;
  readonly rejectReason?: string;
  readonly reversesDocumentId?: string;
  readonly createdBy: string;
  readonly submittedBy?: string;
  readonly submittedAt?: string;
  readonly approvedBy?: string;
  readonly approvedAt?: string;
  readonly rejectedBy?: string;
  readonly rejectedAt?: string;
  readonly postedBy?: string;
  readonly postedAt?: string;
  readonly cancelledBy?: string;
  readonly cancelledAt?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines: readonly StockDocumentLine[];
  /** Nhật ký xử lý đầy đủ (chỉ có khi xem chi tiết một chứng từ), cũ trước mới sau. */
  readonly events?: readonly StockDocumentEvent[];
}

export const STOCK_DOCUMENT_EVENT_ACTIONS = [
  'CREATED',
  'UPDATED',
  'SUBMITTED',
  'APPROVED',
  'REJECTED',
  'POSTED',
  'CANCELLED',
  'REVERSED',
  'WITHDRAWN',
] as const;
export type StockDocumentEventAction = (typeof STOCK_DOCUMENT_EVENT_ACTIONS)[number];

export const STOCK_DOCUMENT_EVENT_LABELS: Readonly<Record<StockDocumentEventAction, string>> = {
  CREATED: 'Lập',
  UPDATED: 'Sửa',
  SUBMITTED: 'Gửi duyệt',
  APPROVED: 'Duyệt',
  REJECTED: 'Từ chối',
  POSTED: 'Ghi sổ',
  CANCELLED: 'Huỷ',
  REVERSED: 'Đảo',
  WITHDRAWN: 'Thu hồi',
};

/** Một dòng nhật ký xử lý chứng từ kho (chỉ ghi thêm). */
export interface StockDocumentEvent {
  readonly action: StockDocumentEventAction;
  readonly actorId?: string;
  /** Người duyệt cũng là người lập chứng từ (được phép, ghi rõ để kiểm soát). */
  readonly selfApproved: boolean;
  readonly note?: string;
  readonly occurredAt: string;
}

export interface StockDocumentLineInput {
  readonly materialCode: string;
  readonly quantity: number;
  /** Bỏ trống thì suy theo loại chứng từ; chứng từ điều chỉnh bắt buộc ghi. */
  readonly direction?: StockDocumentLineDirection;
  readonly unitCost?: number;
  /**
   * Dòng xuất trừ vào giữ hàng này (id): ghi sổ giảm cả tồn lẫn phần đã giữ và
   * tăng số đã xuất của giữ hàng. Chỉ dùng cho dòng của chứng từ xuất (ISSUE_*).
   */
  readonly reservationId?: string;
  /**
   * Danh sách serial cho mặt hàng theo dõi theo serial: số phần tử phải bằng số
   * lượng (nguyên). Dòng nhập tạo hoặc nhận lại serial; dòng xuất kiểm serial có,
   * đúng mặt hàng, đúng kho, Trong kho và Đạt.
   */
  readonly serials?: readonly string[];
  /**
   * Lô của dòng. Dòng nhập tạo lô mới hoặc cộng vào lô cùng số lô; dòng xuất và
   * điều chuyển chỉ cần `lotNo` của lô đã có. Không ghi cùng lúc lô và serial.
   */
  readonly lot?: StockDocumentLotInput;
  /**
   * Chỉ cho dòng nhập trả hàng bán (RECEIPT_SALES_RETURN): id dòng xuất gốc đã ghi
   * sổ, cùng mặt hàng. Giá vốn nhập trả lấy theo giá vốn của dòng đó; bỏ trống thì
   * lấy giá bình quân hiện tại của kho nhận.
   */
  readonly sourceLineId?: string;
  readonly note?: string;
}

export interface CreateStockDocumentRequest {
  readonly docType: StockDocumentType;
  readonly warehouseCode: string;
  readonly targetWarehouseCode?: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
  /** Gọi lại cùng khoá trả về chứng từ đã tạo, không tạo thêm. */
  readonly idempotencyKey?: string;
  readonly documentDate?: string;
  readonly note?: string;
  readonly lines: readonly StockDocumentLineInput[];
}

/** Sửa chứng từ nháp (hoặc bị từ chối, sửa xong quay về nháp). Không đổi được loại chứng từ. */
export interface UpdateStockDocumentRequest {
  readonly warehouseCode?: string;
  readonly targetWarehouseCode?: string;
  readonly documentDate?: string;
  readonly note?: string;
  readonly lines?: readonly StockDocumentLineInput[];
}

export interface RejectStockDocumentRequest {
  readonly reason: string;
}

export interface StockDocumentListQuery {
  readonly docType?: StockDocumentType;
  /** Lọc theo nhiều loại cùng lúc (màn thủ kho: xuất bán và xuất bảo hành). */
  readonly docTypes?: readonly StockDocumentType[];
  readonly status?: StockDocumentStatus;
  readonly warehouseCode?: string;
  /** Loại chứng từ nguồn, ví dụ đơn bán, bảo hành. */
  readonly sourceType?: string;
  /** Ngày chứng từ từ ngày này (YYYY-MM-DD, tính cả ngày này). */
  readonly fromDate?: string;
  /** Ngày chứng từ đến ngày này (YYYY-MM-DD, tính cả ngày này). */
  readonly toDate?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface StockDocumentPage {
  readonly items: readonly StockDocument[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

/** Kết quả ghi sổ: chứng từ và các bút toán vừa sinh, theo thứ tự dòng. */
export interface PostedStockDocument {
  readonly document: StockDocument;
  readonly transactions: readonly InventoryTransaction[];
}

/**
 * Kết quả của đường nhập xuất nhanh (`POST /receipts`, `/issues`, `/items/:code/return`)
 * khi chứng từ phải qua người duyệt (ISS-BE-006): chứng từ ở Chờ duyệt, chưa có
 * bút toán nào, tồn chưa đổi. Có chứng từ nguồn (hoặc nguồn miễn duyệt) thì các
 * đường này vẫn trả bút toán như trước.
 */
export interface PendingStockMovement extends PostedStockDocument {
  readonly pendingApproval: true;
}

export function isPendingStockMovement(value: unknown): value is PendingStockMovement {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { pendingApproval?: unknown }).pendingApproval === true
  );
}

// ---------------------------------------------------------------- Cấp vật tư theo yêu cầu Quy trình (ISS-BE-031)

/** Nguồn của chứng từ xuất cấp theo yêu cầu vật tư của Quy trình; `sourceId` là id hồ sơ. */
export const PROCEDURE_REQUISITION_SOURCE_TYPE = 'procedure_instance';

/**
 * Khoá chống lặp của một yêu cầu vật tư: mỗi mã yêu cầu chỉ sinh một lần cấp.
 * Xuất tiêu hao dùng đúng khoá này; lắp vào thiết bị dùng `<khoá>:install:<dòng>/<số dòng>`.
 */
export function procedureRequisitionKey(orderCode: string): string {
  return `procedure-requisition:${orderCode}`;
}

export interface FulfilRequisitionLine {
  readonly materialCode: string;
  readonly quantity: number;
  /** Serial xuất, đủ bằng số lượng; bắt buộc với hàng theo dõi serial (ISS-BE-005). */
  readonly serials?: readonly string[];
}

/**
 * `POST /v1/requisitions/:orderCode/fulfil`. Một kho xuất cho cả yêu cầu. Có
 * `assetCode` thì từng dòng lắp vào thiết bị đó; không có thì xuất tiêu hao bằng
 * một chứng từ nhiều dòng.
 */
export interface FulfilRequisitionRequest {
  /** Id hồ sơ Quy trình của yêu cầu; server hỏi Quy trình hồ sơ còn, đã duyệt và đúng mã. */
  readonly instanceId: string;
  readonly warehouseCode: string;
  readonly assetCode?: string;
  readonly note?: string;
  readonly lines: readonly FulfilRequisitionLine[];
}

/** OPEN: chưa cấp; PARTIAL: lắp thiết bị dở dang (gọi lại cùng nội dung để cấp nốt); FULFILLED: đã cấp đủ. */
export type RequisitionFulfilmentStatus = 'OPEN' | 'PARTIAL' | 'FULFILLED';

export interface RequisitionFulfilmentDocument {
  readonly id: string;
  readonly code: string;
  readonly status: StockDocumentStatus;
}

export interface FulfilRequisitionResult {
  readonly orderCode: string;
  readonly instanceId: string;
  readonly mode: 'ISSUE' | 'INSTALL';
  readonly status: RequisitionFulfilmentStatus;
  /** Mã chứng từ xuất (chứng từ đầu tiên khi lắp nhiều dòng). */
  readonly documentCode: string;
  readonly documents: readonly RequisitionFulfilmentDocument[];
  /** Gọi lại cùng khoá: trả chứng từ đã có, không ghi gì thêm. */
  readonly replayed: boolean;
}

export interface RequisitionStatusEntry {
  readonly orderCode: string;
  readonly status: RequisitionFulfilmentStatus;
  readonly documentCode?: string;
  readonly documentCodes: readonly string[];
}

/** `GET /v1/requisitions/status?codes=a,b`. */
export interface RequisitionStatusResponse {
  readonly items: readonly RequisitionStatusEntry[];
}

export interface RequisitionListLine {
  readonly materialCode: string;
  readonly quantity: number;
  readonly materialName?: string;
  readonly unit?: string;
}

/**
 * Một yêu cầu cấp vật tư chưa cấp xong, Kho đọc từ Quy trình bằng service token
 * nên mọi thủ kho đều thấy, không cần có mặt trong hồ sơ.
 */
export interface RequisitionListItem {
  /** Mã hồ sơ yêu cầu bên Quy trình, cũng là mã yêu cầu khi cấp. */
  readonly orderCode: string;
  /** Id hồ sơ yêu cầu; vắng khi hồ sơ không còn (chưa cấp được). */
  readonly instanceId?: string;
  readonly title: string;
  /** Trạng thái hồ sơ yêu cầu bên Quy trình: chỉ `completed` mới cấp được. */
  readonly procedureStatus: string;
  readonly createdAt: string;
  readonly parentInstanceId: string;
  readonly parentCode: string;
  readonly assetCode?: string;
  readonly lines: readonly RequisitionListLine[];
  /** OPEN hoặc PARTIAL; yêu cầu đã cấp đủ không có trong danh sách. */
  readonly fulfilment: RequisitionStatusEntry;
}

/** `GET /v1/requisitions`: yêu cầu còn mở, mới nhất trước. */
export interface RequisitionListResponse {
  readonly items: readonly RequisitionListItem[];
}

// ---------------------------------------------------------------- Nhập mua theo hồ sơ mua của Quy trình

/**
 * Nguồn của phiếu nhập mua theo hồ sơ mua của Quy trình; `sourceId` là id hồ sơ mua. Phiếu đi đường tin cậy
 * `procedure_purchase`: server đã kiểm hồ sơ còn, đúng mã, đã đủ người duyệt và số nhận không vượt số mua còn lại,
 * nên ghi sổ thẳng, không qua duyệt kho lần nữa.
 */
export const PROCEDURE_PURCHASE_SOURCE_TYPE = 'procedure_purchase';

/** Khoá chống lặp của một lần nhập (mỗi lần nhập một khoá do client sinh, nhận nhiều đợt thì nhiều khoá). */
export function procedurePurchaseReceiptKey(orderCode: string, receiptKey: string): string {
  return `procedure-purchase:${orderCode}:${receiptKey}`;
}

/** OPEN: chưa nhận gì; PARTIAL: đã nhận một phần; RECEIVED: đã nhận đủ mọi dòng. */
export type PurchaseReceiptStatus = 'OPEN' | 'PARTIAL' | 'RECEIVED';

export interface PurchaseReceiptOrderLine {
  readonly materialCode: string;
  readonly materialName?: string;
  readonly unit?: string;
  /** Số lượng mua trên hồ sơ. */
  readonly ordered: number;
  /** Đã nhập (cộng các phiếu nhập đã ghi sổ của hồ sơ, trừ phần đã đảo). */
  readonly received: number;
  /** Còn phải nhập, không âm. */
  readonly remaining: number;
}

export interface PurchaseReceiptDocumentRef {
  readonly id: string;
  readonly code: string;
  readonly status: StockDocumentStatus;
  readonly postedAt?: string;
}

/** Một hồ sơ mua của Quy trình chờ Kho nhập (đọc bằng service token nên mọi thủ kho đều thấy). */
export interface PurchaseReceiptOrder {
  /** Mã hồ sơ mua bên Quy trình. */
  readonly orderCode: string;
  readonly instanceId: string;
  readonly title: string;
  /** Trạng thái hồ sơ mua bên Quy trình. */
  readonly procedureStatus: string;
  /** Đã qua phê duyệt (hoàn thành, hoặc đủ người duyệt dù còn bước sau như chi tiền): mới nhập được. */
  readonly approvalsComplete: boolean;
  readonly createdAt: string;
  readonly parentInstanceId: string;
  readonly parentCode: string;
  readonly status: PurchaseReceiptStatus;
  readonly lines: readonly PurchaseReceiptOrderLine[];
  readonly documents: readonly PurchaseReceiptDocumentRef[];
}

/** `GET /v1/purchase-receipts`: hồ sơ mua còn phải nhập (mới nhất trước); `?all=1` gồm cả hồ sơ đã nhập đủ. */
export interface PurchaseReceiptListResponse {
  readonly items: readonly PurchaseReceiptOrder[];
}

export interface ReceivePurchaseLine {
  readonly materialCode: string;
  readonly quantity: number;
  /** Đơn giá theo hoá đơn nhà cung cấp (≥ 0); cập nhật giá vốn bình quân. */
  readonly unitCost: number;
  readonly serials?: readonly string[];
  readonly lot?: StockDocumentLotInput;
  readonly note?: string;
}

/** `POST /v1/purchase-receipts/:orderCode/receive`: một lần nhập (một phiếu nhập mua), nhận nhiều đợt được. */
export interface ReceivePurchaseRequest {
  /** Id hồ sơ mua bên Quy trình; server hỏi lại hồ sơ còn, đúng mã, đã đủ người duyệt. */
  readonly instanceId: string;
  /** Khoá chống lặp của lần nhập này (UUID do client sinh): bấm lại hoặc mạng lỗi gửi lại không nhập hai lần. */
  readonly receiptKey: string;
  readonly warehouseCode: string;
  readonly documentDate?: string;
  readonly supplierName: string;
  readonly supplierAddress?: string;
  /** Số hoá đơn / chứng từ gốc của nhà cung cấp. */
  readonly invoiceNumber?: string;
  readonly note?: string;
  readonly lines: readonly ReceivePurchaseLine[];
}

export interface ReceivePurchaseResult {
  readonly orderCode: string;
  readonly instanceId: string;
  readonly document: PurchaseReceiptDocumentRef;
  /** Hồ sơ sau lần nhập này (số đã nhận, còn lại). */
  readonly order: Pick<PurchaseReceiptOrder, 'status' | 'lines'>;
  /** Gọi lại cùng khoá cùng nội dung: trả phiếu đã có, không nhập thêm. */
  readonly replayed: boolean;
}

// ============================================================================
// API NỘI BỘ CHO BÁN HÀNG (T1-24, T1-25, T1-26)
// ============================================================================

/**
 * Tham số `GET v1/internal/materials`. Mọi trường tuỳ chọn; `ids`, `codes`,
 * `kind` nhận danh sách cách nhau bằng dấu phẩy.
 *
 * Không có `limit` thì trả cả danh mục (hành vi cũ mà Quy trình đang dùng); có
 * `limit` thì phân trang theo mã, trang sau gọi lại với `cursor = nextCursor`.
 */
export interface InternalMaterialCatalogQuery {
  /** Tìm theo mã, tên hoặc phân loại, không phân biệt hoa thường. */
  readonly search?: string;
  readonly ids?: readonly string[];
  readonly codes?: readonly string[];
  /** Chỉ tính tồn tại kho này. */
  readonly warehouseCode?: string;
  /** Mặc định cả STOCK và SERVICE. */
  readonly kinds?: readonly MaterialKind[];
  /** Đúng phân loại này (không phân biệt hoa thường). */
  readonly tradeCategory?: string;
  /**
   * Trả cả mặt hàng ngừng dùng (`includeInactive=true`). Mặc định chỉ mặt hàng
   * đang dùng, trừ khi tra theo `ids`, `codes`. Đồng bộ bảng giá của Bán hàng cần
   * cả mặt hàng ngừng dùng.
   */
  readonly includeInactive?: boolean;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface InternalMaterialWarehouseStock {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  /** Tồn khả dụng = thực tế − đã giữ − không Đạt. */
  readonly available: number;
  /** Giá vốn bình quân của dòng tồn tại kho này. */
  readonly avgCost: number;
}

/**
 * Một mặt hàng cho phân hệ khác. Mặt hàng dịch vụ có `avgCost`,
 * `availableByWarehouse`, `totalAvailable` là null (không quản lý tồn).
 *
 * `available` là trường cũ Quy trình đang đọc: bằng `totalAvailable`, dịch vụ
 * nhận 0.
 */
export interface InternalMaterialCatalogItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly unit: string;
  readonly kind: MaterialKind;
  readonly category: MaterialCategory | null;
  readonly isSerialized: boolean;
  readonly isActive: boolean;
  readonly warrantyMonths: number | null;
  /** Giá bán khai trong danh mục hàng hoá (cột Giá ở màn Hàng hóa của Kho); null là chưa khai. */
  readonly salePrice: number | null;
  /** Thuế suất VAT bán ra (%) khai ở mặt hàng; null là chưa khai (bên bán coi là 10%), khác 0. */
  readonly vatRate: number | null;
  /** Phân loại hàng hoá hoặc dịch vụ (cột Phân loại ở màn Hàng hóa của Kho); null là chưa khai. */
  readonly tradeCategory: string | null;
  /**
   * Giá vốn bình quân của mặt hàng: bình quân theo số lượng của giá bình quân các
   * kho đang có hàng (chỉ kho `warehouseCode` khi có lọc). Là giá ước tính cho báo
   * giá; giá vốn thực tế ghi trên dòng xuất lúc ghi sổ.
   */
  readonly avgCost: number | null;
  readonly availableByWarehouse: readonly InternalMaterialWarehouseStock[] | null;
  readonly totalAvailable: number | null;
  readonly available: number;
}

export interface InternalMaterialCatalogPage {
  readonly materials: readonly InternalMaterialCatalogItem[];
  /** Có khi còn trang sau (chỉ khi gọi với `limit`). */
  readonly nextCursor: string | null;
}

/**
 * `GET v1/internal/materials/fingerprint?kind=STOCK,SERVICE`: dấu vân tay của
 * danh mục mặt hàng (kể cả ngừng dùng) thuộc các nhóm `kind`, mặc định cả hàng
 * hoá và dịch vụ. Bên gọi so với lần đồng bộ trước để biết danh mục có đổi không.
 *
 * `fingerprint` là md5 (hex) của `id|code|name|unit|sale_price|vat_rate|is_active` từng
 * mặt hàng, xếp theo `id`, nối bằng xuống dòng. Chỉ đổi khi mã, tên, đơn vị, giá bán,
 * thuế suất VAT, trạng thái đổi hoặc thêm, xoá mặt hàng; giá hoặc thuế suất rỗng khác 0. Danh mục rỗng trả
 * md5 của chuỗi rỗng và `count = 0`.
 */
export interface InternalMaterialCatalogFingerprint {
  readonly count: number;
  readonly fingerprint: string;
}

/** Một dòng của yêu cầu xuất. */
export interface InternalIssueRequestLine {
  readonly materialCode: string;
  readonly quantity: number;
  /** Giữ hàng (id) mà dòng xuất trừ vào. */
  readonly reservationId?: string;
  /** Lô gợi ý; thủ kho đổi được trước khi ghi sổ. */
  readonly lotNo?: string;
  /** Serial gợi ý; mặt hàng theo serial bắt buộc đủ serial lúc ghi sổ. */
  readonly serials?: readonly string[];
  readonly note?: string;
}

/**
 * `POST v1/internal/issue-requests`: tạo chứng từ xuất NHÁP từ đợt giao hàng
 * (ISSUE_SALES) hoặc bảo hành (ISSUE_WARRANTY). Thủ kho chọn serial, lô rồi ghi
 * sổ trên màn Kho; ghi sổ phát `inventory.stock.issued`.
 *
 * Cùng `idempotencyKey` và cùng nội dung trả lại chứng từ đã tạo; khác nội dung
 * thì 409 `IDEMPOTENCY_KEY_CONFLICT`.
 */
export interface InternalIssueRequest {
  readonly idempotencyKey: string;
  /** Mặc định ISSUE_SALES. */
  readonly docType?: 'ISSUE_SALES' | 'ISSUE_WARRANTY';
  /** Bỏ trống thì Kho nhận vào kho tạm và thủ kho chọn kho xuất (Bán hàng không chọn kho). */
  readonly warehouseCode?: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly documentDate?: string;
  readonly note?: string;
  readonly lines: readonly InternalIssueRequestLine[];
}

/** Một dòng nhập trả. */
export interface InternalReturnReceiptLine {
  readonly materialCode: string;
  readonly quantity: number;
  /** Serial nhận về; mặt hàng theo serial bắt buộc đủ serial. */
  readonly serials?: readonly string[];
  /** Lô gốc của hàng trả về (để chép hạn dùng). */
  readonly lotNo?: string;
  /** Dòng xuất gốc (id dòng chứng từ) để lấy giá vốn lúc xuất. */
  readonly sourceLineId?: string;
  readonly note?: string;
}

/**
 * `POST v1/internal/return-receipts`: tạo VÀ ghi sổ chứng từ nhập trả hàng bán
 * (RECEIPT_SALES_RETURN) vào kho được chỉ định (kho cách ly). Hàng nhận về ở
 * trạng thái Chờ kiểm định, không tính vào tồn khả dụng. Có khoá chống lặp như
 * `issue-requests`. Ghi sổ phát `inventory.stock.returned`.
 */
export interface InternalReturnReceiptRequest {
  readonly idempotencyKey: string;
  readonly warehouseCode: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly documentDate?: string;
  readonly note?: string;
  readonly lines: readonly InternalReturnReceiptLine[];
}

/**
 * `POST v1/internal/stock-documents`: chứng từ kho do phân hệ khác yêu cầu (Bán
 * hàng: bảo hành chuyển hàng lỗi sang kho lỗi, loại bỏ hàng lỗi). Chỉ nhận
 * điều chuyển (ghi sổ ngay, nguồn đã duyệt) và xuất khác (gửi duyệt, người có
 * `inventory.document.approve` duyệt rồi ghi sổ). Khoá chống lặp bắt buộc như
 * hai API trên.
 */
export interface InternalStockDocumentRequest {
  readonly idempotencyKey: string;
  readonly docType: 'TRANSFER' | 'ISSUE_OTHER';
  readonly warehouseCode: string;
  /** Bắt buộc với điều chuyển. */
  readonly targetWarehouseCode?: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly documentDate?: string;
  readonly note?: string;
  readonly lines: readonly InternalIssueRequestLine[];
}

/**
 * `POST v1/internal/serials/:serial/quality`, `POST v1/internal/lots/:id/quality`:
 * đổi trạng thái chất lượng thay người kiểm định của phân hệ khác (kỹ thuật
 * bảo hành ở Bán hàng). Lý do bắt buộc; `actorUserId` là người chịu trách nhiệm
 * ghi vào lịch sử chất lượng.
 */
export interface InternalChangeQualityRequest extends ChangeQualityRequest {
  readonly actorUserId?: string;
}

/**
 * `POST v1/internal/issue-requests/:id/cancel`: phân hệ nguồn huỷ chứng từ xuất
 * nó đã yêu cầu mà Kho chưa ghi sổ (Nháp, Chờ duyệt, Đã duyệt, Từ chối) đúng
 * nguồn (`sourceType`, `sourceId` phải khớp); gọi lại khi đã huỷ trả chứng từ đã
 * huỷ. Chứng từ đã ghi sổ thì 409 `ISSUE_REQUEST_POSTED`. Huỷ xong phát
 * `inventory.stock-document.cancelled` (kèm `previousStatus`).
 */
export interface InternalCancelIssueRequest {
  readonly sourceType: string;
  readonly sourceId: string;
  readonly reason?: string | null;
  /** Người dùng phân hệ nguồn bấm huỷ (ghi vào người huỷ và sự kiện). */
  readonly actorUserId?: string | null;
}

/**
 * Tình trạng hàng của một phiếu yêu cầu xuất so với tồn kho, để thủ kho biết xác nhận được ngay hay phải xử lý:
 * - `READY`: kho của phiếu đủ hàng cho mọi dòng;
 * - `TRANSFER_NEEDED`: kho của phiếu thiếu nhưng kho khác còn đủ, phải đổi kho xuất hoặc chuyển kho trước;
 * - `SHORTAGE`: tổng mọi kho không đủ, cần đề xuất vật tư (mua, nhập kho).
 */
export const ISSUE_READINESS_TIERS = ['READY', 'TRANSFER_NEEDED', 'SHORTAGE'] as const;
export type IssueReadinessTier = (typeof ISSUE_READINESS_TIERS)[number];

export const ISSUE_READINESS_LABELS: Readonly<Record<IssueReadinessTier, string>> = {
  READY: 'Đủ hàng',
  TRANSFER_NEEDED: 'Cần đổi kho hoặc chuyển kho',
  SHORTAGE: 'Thiếu hàng',
};

/** Một vật tư của phiếu (các dòng cùng mã gộp lại, vì một dòng có thể chia nhiều lô). */
export interface IssueReadinessLine {
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string | null;
  /** Số cần xuất của vật tư trên phiếu. */
  readonly needed: number;
  /** Tồn khả dụng ở kho của phiếu. */
  readonly availableHere: number;
  /** Tồn khả dụng mọi kho. */
  readonly availableTotal: number;
  /** Phần thiếu so với tổng mọi kho (0 khi đủ). */
  readonly shortage: number;
  readonly tier: IssueReadinessTier;
  readonly byWarehouse: readonly { readonly warehouseCode: string; readonly available: number }[];
  /** Các phiếu yêu cầu khác đang chờ xử lý cùng vật tư (xếp theo hạn giao rồi theo mã); rỗng khi không tranh hàng. */
  readonly competing: readonly IssueReadinessCompetingRequest[];
  /** Tổng nhu cầu còn mở của mọi phiếu chờ cùng vật tư, tính cả phiếu này. */
  readonly openDemand: number;
  /** Phần thiếu khi cộng dồn mọi phiếu chờ so với tổng tồn mọi kho (0 khi đủ cho tất cả). */
  readonly cumulativeShortage: number;
}

/** Một phiếu yêu cầu khác cùng cần vật tư; chỉ để thủ kho cân nhắc, không khoá gì. */
export interface IssueReadinessCompetingRequest {
  readonly documentId: string;
  readonly documentCode: string;
  /** Hạn giao của phiếu (ngày chứng từ, YYYY-MM-DD). */
  readonly documentDate: string;
  /** Số còn cần xuất của vật tư này trên phiếu đó. */
  readonly quantity: number;
}

export interface IssueReadiness {
  readonly documentId: string;
  readonly warehouseCode: string;
  /** Mức nặng nhất trong các dòng. */
  readonly tier: IssueReadinessTier;
  /** Có vật tư mà tổng các phiếu chờ vượt tồn mọi kho dù từng phiếu vẫn đủ: thủ kho cần cân nhắc ưu tiên. */
  readonly contested: boolean;
  readonly lines: readonly IssueReadinessLine[];
}

/**
 * `POST v1/stock-documents/:id/reject-request`: thủ kho từ chối phiếu yêu cầu xuất do phân hệ khác tạo (chưa ghi sổ).
 * Lý do bắt buộc. Phiếu chuyển sang Đã huỷ và phát `inventory.stock-document.cancelled` kèm lý do (`cancelledBySource`
 * là `false`) để phân hệ nguồn đưa đợt giao về trạng thái chờ người bán xử lý.
 */
export interface RejectIssueRequestRequest {
  readonly reason: string;
}

export interface CreateWarehouseMaterialProposalLine {
  readonly materialCode: string;
  readonly quantity: number;
  readonly warehouseCode?: string;
  readonly neededOn?: string;
}

/**
 * `POST v1/material-proposals`: thủ kho tạo đề xuất vật tư. Có `sourceId` là id phiếu yêu cầu xuất đang thiếu hàng
 * (đề xuất mang mã phiếu); không có thì là đề xuất tự lập (nhu cầu khác, không gắn phiếu). Gửi lại đúng nội dung của
 * cùng phiếu trả đề xuất đã tạo; khác nội dung thì tạo đề xuất mới.
 */
export interface CreateWarehouseMaterialProposalRequest {
  readonly sourceId?: string;
  readonly sourceCode?: string;
  readonly note?: string;
  readonly lines: readonly CreateWarehouseMaterialProposalLine[];
}

/** Nguồn của đề xuất vật tư do thủ kho lập từ phiếu yêu cầu xuất. */
export const WAREHOUSE_ISSUE_REQUEST_PROPOSAL_SOURCE = 'inventory_issue_request';
/** Nguồn của đề xuất vật tư do thủ kho tự lập, không gắn phiếu. */
export const WAREHOUSE_MANUAL_PROPOSAL_SOURCE = 'inventory_manual';

/**
 * `GET v1/internal/issue-requests?sourceType=&sourceIds=a,b`: chứng từ của các
 * nguồn (tối đa 100 nguồn), để phân hệ nguồn đối soát khi lỡ sự kiện. Chứng từ đã
 * ghi sổ kèm dòng như trong `inventory.stock.issued` (giá vốn, serial, giữ hàng).
 */
export interface InternalIssueRequestStatus {
  readonly documentId: string;
  readonly documentCode: string;
  readonly docType: StockDocumentType;
  readonly status: StockDocumentStatus;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly warehouseCode: string;
  readonly reversesDocumentId: string | null;
  /** Phiếu nhập trả hàng bán (RECEIPT_SALES_RETURN): chứng từ xuất gốc mà dòng của phiếu tham chiếu; loại khác null. */
  readonly returnsDocumentId: string | null;
  readonly postedAt: string | null;
  readonly cancelledAt: string | null;
  /** Người ghi sổ (hoặc huỷ); null khi chưa có. */
  readonly actorUserId: string | null;
  readonly lines: readonly InventoryStockEventLine[];
}

/**
 * `POST v1/internal/issue-requests/:id/return`: phân hệ nguồn yêu cầu nhập trả
 * toàn bộ phần còn lại của một chứng từ xuất đã ghi sổ (đơn bán huỷ sau khi đã
 * xuất). Kho tạo phiếu nhập trả hàng bán NHÁP (RECEIPT_SALES_RETURN) cùng kho,
 * cùng nguồn với chứng từ xuất, mỗi dòng tham chiếu dòng xuất gốc (`sourceLineId`,
 * giá vốn theo dòng gốc), số lượng và serial còn chưa trả, lô gốc, chất lượng Đạt.
 * Thủ kho sửa số lượng (trả một phần), kho nhận (kho cách ly...) rồi ghi sổ; ghi
 * sổ phát `inventory.stock.returned` kèm `returnsDocumentId`.
 *
 * Cùng khoá cùng nội dung trả phiếu đã tạo (trạng thái hiện tại), khác nội dung
 * thì 409. Chứng từ gốc chưa ghi sổ: 409 `ISSUE_REQUEST_NOT_POSTED`; đã bị đảo:
 * 409 `STOCK_DOCUMENT_ALREADY_REVERSED`; không còn gì để trả (đã có phiếu nhập trả
 * chưa huỷ cho toàn bộ số đã xuất): 409 `NOTHING_TO_RETURN`.
 */
export interface InternalIssueReturnRequest {
  readonly idempotencyKey: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly reason?: string | null;
  /** Người dùng phân hệ nguồn yêu cầu (ghi vào ghi chú phiếu); không có thì tài khoản dịch vụ. */
  readonly actorUserId?: string | null;
  readonly documentDate?: string | null;
}

/** Kết quả của hai API nội bộ tạo chứng từ. */
export interface InternalStockDocumentResult {
  readonly documentId: string;
  readonly documentCode: string;
  readonly docType: StockDocumentType;
  readonly status: StockDocumentStatus;
  readonly document: StockDocument;
}

// ---------------------------------------------------------------- Danh mục kho cho phân hệ khác (T4-19)

/**
 * `GET v1/internal/warehouses?search=&codes=&ids=&includeInactive=`: kho cho
 * phân hệ khác chọn (Bán hàng chọn kho xuất trong kế hoạch giao). Mặc định chỉ
 * kho đang dùng; `includeInactive=true` trả cả kho đã ngừng để hiện tên kho cũ.
 */
export interface InternalWarehouseCatalogQuery {
  /** Tìm theo mã hoặc tên, không phân biệt hoa thường. */
  readonly search?: string;
  readonly codes?: readonly string[];
  readonly ids?: readonly string[];
  readonly includeInactive?: boolean;
}

export interface InternalWarehouseCatalogItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isActive: boolean;
  /** Kho vật lý hay kho ảo (hàng đang luân chuyển). */
  readonly type: WarehouseType;
}

export interface InternalWarehouseCatalogPage {
  readonly warehouses: readonly InternalWarehouseCatalogItem[];
}

// ---------------------------------------------------------------- Báo cáo kho (T7-06, T7-07)

/** Báo cáo tồn xem theo kho (mặt hàng tại kho), theo lô, hoặc theo serial. */
export const STOCK_REPORT_GROUPS = ['WAREHOUSE', 'LOT', 'SERIAL'] as const;
export type StockReportGroupBy = (typeof STOCK_REPORT_GROUPS)[number];

/**
 * `GET v1/reports/stock`. Lọc theo mặt hàng (mã hoặc tên), nhóm vật tư, kho;
 * `expiringWithinDays` chỉ dùng cho báo cáo theo lô và gồm cả lô đã hết hạn.
 * Dòng tồn bằng 0 bị ẩn trừ khi `includeZero`. Serial mặc định chỉ lấy serial
 * Trong kho; `stockState=ALL` lấy mọi trạng thái.
 */
export interface StockReportQuery {
  readonly groupBy?: StockReportGroupBy;
  readonly search?: string;
  readonly materialCode?: string;
  /** Phân loại khai trong Cài đặt (trade_category), không phải nhóm kỹ thuật `category`. */
  readonly category?: string;
  readonly warehouseCode?: string;
  readonly expiringWithinDays?: number;
  readonly qualityStatus?: QualityStatus;
  readonly stockState?: SerialStockState | 'ALL';
  readonly includeZero?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

/**
 * Bốn loại tồn (INV-07). Theo Q2, MVP không có cột hàng đang vận chuyển.
 * `available` = `onHand` − `reserved` − `blocked`.
 */
export interface StockQuantities {
  /** Tồn thực tế. */
  readonly onHand: number;
  /** Đã giữ cho đơn bán, công việc. */
  readonly reserved: number;
  /** Chờ kiểm định, cách ly hoặc lỗi: có trong kho nhưng không được xuất. */
  readonly blocked: number;
  /** Khả dụng. */
  readonly available: number;
}

interface StockReportMaterialColumns {
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit?: string;
  /** Phân loại khai trong Cài đặt (trade_category). */
  readonly category?: string;
}

/** Một mặt hàng tại một kho (cộng mọi vị trí trong kho). */
export interface StockReportWarehouseRow extends StockQuantities, StockReportMaterialColumns {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  /** Giá vốn bình quân hiện tại tại kho. */
  readonly avgCost: number;
  /** Giá trị tồn = tồn thực tế × giá bình quân, làm tròn 2 chữ số. */
  readonly stockValue: number;
}

/** Một lô tại một kho. */
export interface StockReportLotRow extends StockQuantities, StockReportMaterialColumns {
  readonly lotId: string;
  readonly lotNo: string;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly manufacturedOn?: string;
  /** Hạn dùng, dạng YYYY-MM-DD. */
  readonly expiresOn?: string;
  /** Số ngày còn lại tới hạn dùng theo giờ Việt Nam; âm là đã hết hạn. */
  readonly daysToExpiry?: number;
  readonly qualityStatus: QualityStatus;
}

/** Một serial; `warehouseCode` trống khi serial không ở kho nào (đã xuất). */
export interface StockReportSerialRow extends StockReportMaterialColumns {
  readonly serialId: string;
  readonly serialNumber: string;
  readonly warehouseId?: string;
  readonly warehouseCode?: string;
  readonly warehouseName?: string;
  readonly stockState?: SerialStockState;
  readonly qualityStatus: QualityStatus;
  readonly updatedAt: string;
}

/** Tổng của cả tập đã lọc (không chỉ trang đang xem). */
export interface StockReportTotals extends StockQuantities {
  /** Chỉ báo cáo theo kho có giá trị tồn. */
  readonly stockValue?: number;
}

/** Tổng của báo cáo serial: đếm số serial. */
export interface SerialReportTotals {
  readonly serials: number;
  /** Serial Trong kho. */
  readonly inStock: number;
  /** Serial Trong kho nhưng không Đạt. */
  readonly blocked: number;
  /** Serial Trong kho và Đạt. */
  readonly available: number;
}

interface StockReportPageBase {
  /** Số dòng của cả tập đã lọc. */
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  /** Thời điểm lấy số liệu (ISO). */
  readonly asOf: string;
}

export type StockReport =
  | (StockReportPageBase & {
      readonly groupBy: 'WAREHOUSE';
      readonly rows: readonly StockReportWarehouseRow[];
      readonly totals: StockReportTotals;
    })
  | (StockReportPageBase & {
      readonly groupBy: 'LOT';
      readonly rows: readonly StockReportLotRow[];
      readonly totals: StockReportTotals;
    })
  | (StockReportPageBase & {
      readonly groupBy: 'SERIAL';
      readonly rows: readonly StockReportSerialRow[];
      readonly totals: SerialReportTotals;
    });

/**
 * Nhóm nghiệp vụ của báo cáo nhập xuất (RPT-05). Chứng từ đảo tách riêng để số
 * nhập, xuất gốc không bị lẫn số sửa sai.
 */
export const STOCK_MOVEMENT_CATEGORIES = [
  'RECEIPT',
  'ISSUE',
  'TRANSFER',
  'SALES_RETURN',
  'ADJUSTMENT',
  'REVERSAL',
] as const;
export type StockMovementCategory = (typeof STOCK_MOVEMENT_CATEGORIES)[number];

export const MOVEMENT_CATEGORY_LABEL: Readonly<Record<StockMovementCategory, string>> = {
  RECEIPT: 'Nhập kho',
  ISSUE: 'Xuất kho',
  TRANSFER: 'Điều chuyển',
  SALES_RETURN: 'Nhập trả hàng bán',
  ADJUSTMENT: 'Điều chỉnh',
  REVERSAL: 'Chứng từ đảo',
};

/**
 * `GET v1/reports/movements`. Kỳ tính theo ngày ghi sổ (giờ Việt Nam), gồm cả
 * hai đầu; bỏ trống thì lấy từ đầu tháng tới hôm nay.
 */
export interface StockMovementReportQuery {
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly warehouseCode?: string;
  readonly docType?: StockDocumentType;
  readonly category?: StockMovementCategory;
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
}

/** Số lượng và giá trị theo chiều nhập, xuất. */
export interface StockMovementAmounts {
  readonly quantityIn: number;
  readonly quantityOut: number;
  readonly valueIn: number;
  readonly valueOut: number;
  /** Số bút toán sổ kho. */
  readonly entries: number;
}

export interface StockMovementSummaryRow extends StockMovementAmounts {
  readonly category: StockMovementCategory;
}

/** Một nhóm, một loại chứng từ, một kho. `docType` trống là bút toán không có chứng từ. */
export interface StockMovementBreakdownRow extends StockMovementAmounts {
  readonly category: StockMovementCategory;
  readonly docType?: StockDocumentType;
  readonly warehouseCode: string;
  readonly warehouseName: string;
}

/** Một bút toán sổ kho trong kỳ. `quantity` âm là xuất. */
export interface StockMovementLine {
  readonly transactionId: string;
  readonly transactionCode: string;
  readonly postedAt: string;
  readonly category: StockMovementCategory;
  readonly ledgerType: TransactionType;
  readonly documentId?: string;
  readonly documentCode?: string;
  readonly docType?: StockDocumentType;
  readonly reversesDocumentCode?: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit?: string;
  readonly quantity: number;
  readonly unitCost: number;
  /** |số lượng| × đơn giá, làm tròn 2 chữ số. */
  readonly value: number;
  readonly createdBy: string;
  readonly note?: string;
}

export interface StockMovementReport {
  readonly fromDate: string;
  readonly toDate: string;
  /** Đủ sáu nhóm theo thứ tự `STOCK_MOVEMENT_CATEGORIES`, nhóm không phát sinh là 0. */
  readonly summary: readonly StockMovementSummaryRow[];
  readonly breakdown: readonly StockMovementBreakdownRow[];
  readonly totals: StockMovementAmounts;
  /** Trang bút toán chi tiết. */
  readonly lines: readonly StockMovementLine[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

/**
 * `GET v1/reports/approvals`: lịch sử chứng từ phải duyệt (điều chỉnh, nhập khác,
 * xuất khác) theo ngày chứng từ. Lý do là ghi chú của chứng từ; người duyệt,
 * từ chối, ghi sổ là id người dùng.
 */
export interface StockApprovalReportQuery {
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly warehouseCode?: string;
  readonly docType?: StockDocumentType;
  readonly status?: StockDocumentStatus;
  readonly limit?: number;
  readonly offset?: number;
}

export interface StockApprovalReportRow {
  readonly documentId: string;
  readonly documentCode: string;
  readonly docType: StockDocumentType;
  readonly status: StockDocumentStatus;
  readonly documentDate: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly reason?: string;
  readonly rejectReason?: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly submittedBy?: string;
  readonly submittedAt?: string;
  readonly approvedBy?: string;
  readonly approvedAt?: string;
  readonly rejectedBy?: string;
  readonly rejectedAt?: string;
  readonly postedBy?: string;
  readonly postedAt?: string;
  readonly lineCount: number;
  readonly quantityIn: number;
  readonly quantityOut: number;
  /** Tổng giá vốn các dòng sau ghi sổ; chứng từ chưa ghi sổ là 0. */
  readonly value: number;
}

export interface StockApprovalReport {
  readonly fromDate: string;
  readonly toDate: string;
  readonly rows: readonly StockApprovalReportRow[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface AuditorCandidate {
  readonly id: string;
  readonly name: string;
  readonly code?: string;
  readonly department?: string;
  readonly position?: string;
  readonly email?: string;
  readonly hasWarehouseAccess: boolean;
}

// ============================================================================
// Xuất/nhập kho: danh sách gộp chứng từ và bút toán cũ (`GET /v1/stock-movements`)
// ============================================================================

/** `document`: một chứng từ kho. `legacy`: bút toán sổ kho từ trước khi có chứng từ. */
export const STOCK_MOVEMENT_KINDS = ['document', 'legacy'] as const;

export type StockMovementKind = (typeof STOCK_MOVEMENT_KINDS)[number];

/** Nguồn phát sinh khi chứng từ hoặc bút toán không ghi nguồn. */
export const STOCK_MOVEMENT_MANUAL_SOURCE = 'manual';

export interface StockMovementEntry {
  readonly kind: StockMovementKind;
  /** Id chứng từ (`document`) hoặc id bút toán (`legacy`). */
  readonly id: string;
  /** Số chứng từ hoặc mã bút toán. */
  readonly code: string;
  /** Loại chứng từ (`StockDocumentType`) hoặc loại bút toán (`TransactionType`). */
  readonly type: string;
  readonly status: StockDocumentStatus;
  readonly warehouseCode: string;
  /** Kho đích của chứng từ điều chuyển. */
  readonly targetWarehouseCode?: string;
  /** Thời điểm ghi sổ; chứng từ chưa ghi sổ lấy thời điểm lập. */
  readonly occurredAt: string;
  /** Ngày chứng từ hoặc ngày ghi bút toán (giờ Việt Nam), dạng YYYY-MM-DD. */
  readonly movementDate: string;
  /** Nguồn phát sinh đã chuẩn hoá: chữ thường, trống thành `manual`. */
  readonly sourceType: string;
  readonly sourceId?: string;
  readonly lineCount: number;
  readonly quantityTotal: number;
  /** Mặt hàng của dòng đầu tiên, để nhận diện nhanh trên danh sách. */
  readonly materialCode?: string;
  readonly materialName?: string;
  readonly createdBy: string;
  readonly note?: string;
}

export interface StockMovementListQuery {
  /** Số chứng từ, mã bút toán, mã hoặc tên mặt hàng. */
  readonly search?: string;
  /** Bỏ trống lấy cả chứng từ lẫn bút toán cũ. */
  readonly kind?: StockMovementKind;
  /** Lọc theo loại chứng từ; khi có thì không trả bút toán cũ. */
  readonly docType?: StockDocumentType;
  readonly status?: StockDocumentStatus;
  /** Khớp kho đi hoặc kho đích của chứng từ điều chuyển. */
  readonly warehouseCode?: string;
  readonly sourceType?: string;
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface StockMovementPage {
  readonly rows: readonly StockMovementEntry[];
  /** Tổng số dòng khớp bộ lọc, không phụ thuộc trang. */
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  /** Số chứng từ đang Chờ duyệt (theo kho nếu có lọc kho), để hiện trên nhãn tab. */
  readonly pendingCount: number;
}

// ---------------------------------------------------------------------------
// Đề xuất vật tư: Bán hàng gửi sang khi đơn xác nhận mà tồn không đủ
// ---------------------------------------------------------------------------

/**
 * Trạng thái đề xuất vật tư. `PENDING_APPROVAL` và `REJECTED` chỉ xuất hiện khi tenant bật duyệt đề xuất (cài đặt
 * `proposal.approval`, cách duyệt khác Không áp dụng); không bật thì đề xuất vào thẳng `OPEN`. Chỉ `OPEN` (đã duyệt) mới
 * vào "Nhu cầu cần mua" và mới tính tiến độ mua, nhập.
 */
export const MATERIAL_PROPOSAL_STATUSES = ['PENDING_APPROVAL', 'REJECTED', 'OPEN', 'CLOSED', 'CANCELLED'] as const;
export type MaterialProposalStatus = (typeof MATERIAL_PROPOSAL_STATUSES)[number];

export const MATERIAL_PROPOSAL_STATUS_LABELS: Readonly<Record<MaterialProposalStatus, string>> = {
  PENDING_APPROVAL: 'Chờ duyệt',
  REJECTED: 'Bị từ chối',
  OPEN: 'Chờ xử lý',
  CLOSED: 'Đã xử lý',
  CANCELLED: 'Đã huỷ',
};

/** Nguồn phiếu: đơn bán của Bán hàng. */
export const MATERIAL_PROPOSAL_CRM_ORDER_SOURCE = 'crm_order';

export interface MaterialProposalLine {
  readonly id: string;
  readonly lineNo: number;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly warehouseCode: string | null;
  /** Số lượng thiếu cần đề xuất. */
  readonly quantity: number;
  /** Ngày cần hàng (YYYY-MM-DD), lấy từ ngày giao dự kiến của đơn nguồn; không có thì `null`. */
  readonly neededOn: string | null;
}

/** Hồ sơ mua của Quy trình đã gắn vào đề xuất. */
export interface MaterialProposalPurchaseLink {
  readonly instanceId: string;
  /** Mã hồ sơ mua (mã đơn mua ghi trên hồ sơ Quy trình). */
  readonly orderCode: string;
  readonly linkedAt: string;
  readonly linkedBy: string | null;
}

/** Đề xuất đang ở giai đoạn nào so với việc mua: chưa gắn hồ sơ mua, đang mua, hay đã nhập đủ. */
export const MATERIAL_PROPOSAL_STAGES = ['WAITING', 'PURCHASING', 'RECEIVED'] as const;
export type MaterialProposalStage = (typeof MATERIAL_PROPOSAL_STAGES)[number];

export const MATERIAL_PROPOSAL_STAGE_LABELS: Readonly<Record<MaterialProposalStage, string>> = {
  WAITING: 'Chờ mua',
  PURCHASING: 'Đang mua',
  RECEIVED: 'Đã nhập đủ',
};

/** Tiến độ một dòng đề xuất: cần, đã đặt mua, đã nhập, còn thiếu (cùng đơn vị với dòng). */
export interface MaterialProposalLineProgress {
  readonly lineId: string;
  readonly materialCode: string;
  readonly needed: number;
  readonly ordered: number;
  readonly received: number;
  readonly remaining: number;
}

export interface MaterialProposalProgress {
  readonly stage: MaterialProposalStage;
  readonly lines: readonly MaterialProposalLineProgress[];
}

export interface MaterialProposal {
  readonly id: string;
  readonly code: string;
  readonly status: MaterialProposalStatus;
  readonly sourceType: string;
  readonly sourceId: string;
  /** Mã chứng từ nguồn để hiển thị (mã đơn bán). */
  readonly sourceCode: string | null;
  readonly note: string | null;
  readonly createdAt: string;
  readonly createdBy: string | null;
  readonly closedAt: string | null;
  readonly closedBy: string | null;
  readonly closeNote: string | null;
  readonly lines: readonly MaterialProposalLine[];
  /** Hồ sơ mua đã gắn (rỗng khi chưa gắn). */
  readonly purchases: readonly MaterialProposalPurchaseLink[];
  /**
   * Tiến độ mua và nhập, tính lúc đọc. `null` khi đề xuất không còn Chờ xử lý, hoặc khi chưa hỏi được Quy trình
   * (`progressUnavailable`): danh sách vẫn trả về, chỉ thiếu tiến độ.
   */
  readonly progress: MaterialProposalProgress | null;
  readonly progressUnavailable?: boolean;
  /** Đơn mua của Kho còn hiệu lực có dòng phục vụ đề xuất này (không gồm đơn huỷ hoặc bị từ chối). */
  readonly purchaseOrders?: readonly MaterialProposalPurchaseOrderRef[];
  /** Lý do từ chối gần nhất khi đề xuất Bị từ chối. */
  readonly rejectNote?: string | null;
  /** Có khi đề xuất đang Chờ duyệt, Bị từ chối hoặc đã có quyết định; tính theo người đang xem. */
  readonly approval?: InventoryApprovalState;
}

/** Đơn mua nội bộ phục vụ một đề xuất; `quantity` là tổng số lượng các dòng mua dành cho đề xuất đó. */
export interface MaterialProposalPurchaseOrderRef {
  readonly id: string;
  readonly code: string;
  readonly status: string;
  readonly supplierName: string;
  readonly quantity: number;
}

export interface MaterialProposalListQuery {
  readonly status?: MaterialProposalStatus;
  readonly search?: string;
  /** Chỉ các đề xuất đang Chờ duyệt mà người đang xem duyệt được (giống `awaitingMe` của đơn mua). */
  readonly awaitingMe?: boolean | string;
}

export interface InternalMaterialProposalLine {
  readonly materialCode: string;
  readonly warehouseCode?: string;
  readonly quantity: number;
  /** Ngày cần hàng (YYYY-MM-DD), thường là ngày giao dự kiến của đơn. */
  readonly neededOn?: string;
}

/**
 * Bán hàng tạo đề xuất vật tư cho phần thiếu của một đơn. Bắt buộc `idempotencyKey`: cùng khoá cùng nội dung trả phiếu
 * đã tạo, khác nội dung thì 409 `IDEMPOTENCY_KEY_CONFLICT`.
 */
export interface InternalMaterialProposalRequest {
  readonly idempotencyKey: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly sourceCode?: string;
  readonly note?: string;
  readonly actorUserId?: string;
  readonly lines: readonly InternalMaterialProposalLine[];
}

export interface CloseMaterialProposalRequest {
  readonly note?: string;
}

/** Gắn một hồ sơ mua của Quy trình vào đề xuất. */
export interface LinkMaterialProposalPurchaseRequest {
  readonly instanceId: string;
  readonly orderCode: string;
}

/** Sự kiện Kho phát khi đề xuất vật tư đã nhập đủ và tự đóng; Bán hàng nghe để giữ thêm hàng cho đơn nguồn. */
export const INVENTORY_MATERIAL_PROPOSAL_FULFILLED = 'inventory.material-proposal.fulfilled';

export interface MaterialProposalFulfilledPayload {
  readonly proposalId: string;
  readonly proposalCode: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly lines: readonly { readonly materialCode: string; readonly warehouseCode: string | null; readonly quantity: number }[];
}
