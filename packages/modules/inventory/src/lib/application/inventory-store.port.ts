import type {
  CreateWarehouseRequest,
  UpdateWarehouseRequest,
  InstalledMaterial,
  Asset,
  InventoryItem,
  CreateAssetRequest,
  CreateMaterialRequest,
  InternalMaterialCatalogFingerprint,
  InternalMaterialCatalogItem,
  InternalMaterialCatalogQuery,
  MaterialKind,
  InventoryTransaction,
  Material,
  MaterialInventory,
  MaterialTrackingMode,
  Reservation,
  SerialTracking,
  AssetBomLine,
  SettingsEntry,
  ApprovalPolicyChange,
  TransactionType,
  UpdateAssetRequest,
  UpdateMaterialRequest,
  Warehouse,
  AssetTestRecord,
  CreateAssetTestRecordRequest,
  AuditorCandidate,
} from '@enterprise-platform/contracts-inventory';
import type { InventoryActor } from './inventory.application.js';
import type { LegacySupplierValue } from '../domain/supplier-catalog.js';

/** Ngữ cảnh người làm khi sửa hồ sơ thiết bị, để sự kiện đổi trạng thái ghi được người thực hiện. */
export interface AssetChangeContext {
  readonly actorUserId?: string;
}

/** Ledger entry to append. Balances are derived from these, never written directly. */
export interface AppendTransactionInput {
  readonly warehouseCode: string;
  readonly materialCode: string;
  readonly type: TransactionType;
  /** Signed: positive for inbound, negative for outbound. */
  readonly quantity: number;
  readonly unitCost?: number;
  readonly serialNumber?: string;
  readonly referenceType?: string;
  readonly referenceId?: string;
  readonly note?: string;
  readonly createdBy: string;
}

/** Giá vốn, serial và lô của phần đã lắp trên một đơn vị (xem `item.installedTracking`). */
export interface InstalledTracking {
  /** Bình quân đơn giá các bút toán lắp có ghi giá; không có thì chưa biết. */
  readonly unitCost?: number;
  readonly serials: readonly string[];
  /** Lô còn nằm trên đơn vị, hạn dùng gần nhất trước. */
  readonly lots: readonly { readonly lotNo: string; readonly quantity: number }[];
}

export interface CreateReservationInput {
  readonly referenceType: string;
  readonly referenceId?: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly idempotencyKey?: string;
  /** Băm nội dung yêu cầu (`reservationRequestHash`), so khi gọi lại cùng khoá. */
  readonly requestHash?: string;
  readonly expiresAt?: string;
  readonly createdBy: string;
  readonly items: ReadonlyArray<{
    readonly warehouseCode: string;
    readonly materialCode: string;
    readonly quantityReserved: number;
  }>;
}

/**
 * Every method takes tenantId: the store resolves a pool per tenant through
 * TenantDatabaseRegistry, matching the maintenance and procedure modules. A tenant
 * is only reachable after its database reference has been registered by the guard.
 */
export interface InventoryStore {
  warehouse: {
    findByCode(tenantId: string, code: string): Promise<Warehouse | null>;
    list(tenantId: string): Promise<Warehouse[]>;
    /** Gồm cả kho đã ngừng dùng — màn Cài đặt phải thấy để bật lại được. */
    listAll(tenantId: string): Promise<Warehouse[]>;
    create(tenantId: string, input: CreateWarehouseRequest): Promise<Warehouse>;
    update(
      tenantId: string,
      code: string,
      patch: UpdateWarehouseRequest,
    ): Promise<Warehouse | null>;
    /** Tổng tồn đang nằm trong kho — để chặn ngừng dùng một kho còn hàng. */
    stockTotal(tenantId: string, code: string): Promise<number>;
  };

  material: {
    findByCode(tenantId: string, code: string): Promise<Material | null>;
    /** Gồm cả vật tư đã ngừng hoạt động; dùng khi cần kiểm mã trùng. */
    findAnyByCode(tenantId: string, code: string): Promise<Material | null>;
    /** Mã (cả đã ngừng dùng) bắt đầu bằng `prefix` và kết thúc bằng `suffix`, để cấp số kế tiếp cho mã tự sinh. */
    codesMatching(tenantId: string, prefix: string, suffix: string): Promise<string[]>;
    list(
      tenantId: string,
      includeInactive?: boolean,
      filter?: { readonly locationText?: string },
    ): Promise<Material[]>;
    create(
      tenantId: string,
      input: CreateMaterialRequest,
      createdBy?: string,
      /** Chỉ khi nhập từ hệ cũ: ngày tạo và trạng thái ban đầu. */
      history?: { createdAt?: string; isActive?: boolean },
    ): Promise<Material>;
    update(
      tenantId: string,
      code: string,
      patch: UpdateMaterialRequest,
      /** Chỉ khi nhập từ hệ cũ: điền người tạo, ngày tạo cho mã chưa có người tạo; mã đã có thì giữ nguyên. */
      history?: { createdBy?: string; createdAt?: string },
    ): Promise<Material | null>;
    /** Số giao dịch đã phát sinh; chỉ để giải thích vì sao mã bị ngừng dùng. */
    countTransactions(tenantId: string, code: string): Promise<number>;
    /** Có dòng tồn, giữ hàng hay serial nào không; chặn đổi loại hàng hoá, dịch vụ. */
    hasStockFootprint(tenantId: string, code: string): Promise<boolean>;
    /**
     * Có dòng tồn, bút toán, chứng từ, giữ hàng, serial hay lô nào không; chặn đổi cách theo dõi.
     * Rộng hơn `hasStockFootprint` ở chỗ tính cả lô.
     */
    hasTrackingFootprint(tenantId: string, code: string): Promise<boolean>;
    /** Đổi `tracking_mode` và ghi `material_tracking_history` trong một transaction. */
    changeTrackingMode(
      tenantId: string,
      code: string,
      change: {
        readonly from: MaterialTrackingMode;
        readonly to: MaterialTrackingMode;
        readonly changedBy?: string;
        readonly reason?: string;
      },
    ): Promise<void>;
    /**
     * Kho có tồn mà số serial Trong kho tại kho đó không khớp tồn (ISS-BE-005):
     * rỗng nghĩa là bật theo dõi serial không làm lệch sổ.
     */
    unserializedStock(
      tenantId: string,
      code: string,
    ): Promise<readonly { warehouseCode: string; onHand: number; inStockSerials: number }[]>;
    /**
     * Mọi nơi đang trỏ vào mã này (bảng của Kho và cột material_id, material_code của các phân hệ khác);
     * rỗng nghĩa là mã chưa có liên kết nào và xoá được.
     */
    listLinks(tenantId: string, code: string): Promise<{ label: string; count: number }[]>;
    /** Xoá hẳn một mã. Chỉ gọi sau khi `listLinks` trả rỗng. */
    delete(tenantId: string, code: string): Promise<boolean>;
    /**
     * Danh mục cho phân hệ khác (T1-24): một trang theo mã, kèm tồn khả dụng và
     * giá bình quân theo kho. Lấy `limit + 1` dòng để biết còn trang sau.
     */
    catalog(
      tenantId: string,
      query: InternalMaterialCatalogQuery,
    ): Promise<InternalMaterialCatalogItem[]>;
    /**
     * Số mặt hàng và md5 của `id, code, name, unit, sale_price, vat_rate, is_active` mọi mặt
     * hàng (kể cả ngừng dùng) thuộc `kinds`, xếp theo id, tính trong một câu SQL.
     */
    catalogFingerprint(
      tenantId: string,
      kinds: readonly MaterialKind[],
    ): Promise<InternalMaterialCatalogFingerprint>;
    /** Các phân loại đang gắn trên mặt hàng còn dùng của các nhóm `kinds`, xếp theo chữ. */
    tradeCategories(tenantId: string, kinds: readonly MaterialKind[]): Promise<string[]>;
  };

  /**
   * Danh mục hợp nhất: vật tư kho và thiết bị trong một truy vấn.
   *
   * Không ghép ở tầng application từ hai lời gọi `material.list` + `asset.list`:
   * vị trí lắp đặt và tồn gộp đều cần join, làm ở SQL là một lượt, làm ở
   * JavaScript là ba vòng lặp lồng nhau trên toàn bộ danh mục.
   */
  item: {
    listAll(tenantId: string): Promise<InventoryItem[]>;
    /**
     * Vật tư đang lắp trên từng thiết bị, suy ra từ sổ cái.
     *
     * Chỉ trả những cặp còn số dư dương: lắp rồi tháo hết thì cặp đó biến mất
     * khỏi cây thay vì nằm lại thành một dòng 0.
     */
    listInstalled(tenantId: string): Promise<InstalledMaterial[]>;
    /** Sinh dòng vật tư đại diện cho một lần lắp; nó lại mang được con. */
    /** Hồ sơ đầy đủ của một mã, bất kể đang trong kho hay đã lắp. */
    findProfile(tenantId: string, code: string): Promise<Asset | null>;
    /** Sửa hồ sơ của một mã bất kể loại; ghi thẳng bảng gốc. */
    updateProfile(
      tenantId: string,
      code: string,
      patch: UpdateAssetRequest,
      parentId?: string | null,
      context?: AssetChangeContext,
    ): Promise<Asset | null>;
    createInstalledUnit(
      tenantId: string,
      code: string,
      parentCode?: string,
    ): Promise<{ unitId: string; unitCode: string; sourceId: string } | 'not_found'>;
    /** Đơn vị đã tháo hết thì ngừng dùng, không xoá. */
    deactivateUnit(tenantId: string, unitCode: string): Promise<void>;
    /**
     * Thứ đã xuất khỏi kho để lắp vào đơn vị (hoặc vào chính mã `itemId`): giá
     * vốn bình quân lúc xuất, serial đang Đã xuất theo chứng từ lắp, lô còn
     * nằm trên đơn vị. Dùng khi tháo, thanh lý để nhập về đúng giá, serial, lô.
     */
    installedTracking(tenantId: string, itemId: string): Promise<InstalledTracking>;
    /**
     * Serial của chính mã `materialCode` đang ở ngoài kho (Đã xuất hoặc chưa vào sổ
     * kho), cho thanh lý mã theo serial mà không ghi serial. Serial gắn với
     * `itemId` (lần luân chuyển gần nhất mang nguồn là mã này) xếp trước, rồi theo
     * ngày tạo và số serial.
     */
    outstandingSerials(tenantId: string, materialCode: string, itemId?: string): Promise<string[]>;
    /** Tháo khỏi cây, trả về kho. Từ chối khi vật tư còn con. */
    returnToStock(
      tenantId: string,
      code: string,
    ): Promise<'ok' | 'has_children' | 'not_found'>;
  };

  asset: {
    findByCode(tenantId: string, code: string): Promise<Asset | null>;
    /** Gồm cả thiết bị đã thanh lý; dùng khi cần kiểm mã trùng. */
    findAnyByCode(tenantId: string, code: string): Promise<Asset | null>;
    list(tenantId: string): Promise<Asset[]>;
    create(tenantId: string, input: CreateAssetRequest, parentId?: string): Promise<Asset>;
    update(
      tenantId: string,
      code: string,
      patch: UpdateAssetRequest,
      parentId?: string | null,
      context?: AssetChangeContext,
    ): Promise<Asset | null>;
    /** Số thiết bị con đang trỏ vào; dùng để chặn tháo node còn con. */
    countChildren(tenantId: string, code: string): Promise<number>;
  };

  inventory: {
    findByMaterialAndWarehouse(
      tenantId: string,
      materialCode: string,
      warehouseCode: string,
    ): Promise<MaterialInventory | null>;
    listByWarehouse(tenantId: string, warehouseCode: string): Promise<MaterialInventory[]>;
    /**
     * Tổng tồn khả dụng của MỌI vật tư, gộp qua các kho, trong một truy vấn.
     *
     * Dùng cho danh mục: tra từng mã một sẽ là N lượt truy vấn cho một màn hình
     * chỉ cần một con số mỗi dòng. Mã không có dòng tồn nào thì vắng mặt trong
     * map — bên gọi hiểu là 0.
     */
    availableByMaterial(tenantId: string): Promise<Map<string, number>>;
  };

  /** Append-only ledger. Every stock movement goes through here. */
  transaction: {
    append(tenantId: string, input: AppendTransactionInput): Promise<InventoryTransaction>;
    /** Most recent ledger entries across all warehouses, for the ledger view. */
    listRecent(tenantId: string, limit: number): Promise<InventoryTransaction[]>;
    /**
     * Lịch sử nhập/xuất của MỘT mã vật tư, mới nhất trước.
     *
     * Tách khỏi `listRecent` chứ không lọc ở tầng trên: sổ cái của một tenant
     * lớn có hàng chục nghìn dòng, kéo hết về rồi lọc trong bộ nhớ là cách chắc
     * chắn làm chậm màn chi tiết vật tư.
     */
    listByMaterial(
      tenantId: string,
      materialCode: string,
      limit: number,
    ): Promise<InventoryTransaction[]>;
    findByCode(tenantId: string, transactionCode: string): Promise<InventoryTransaction | null>;
    listByReference(
      tenantId: string,
      referenceType: string,
      referenceId: string,
    ): Promise<InventoryTransaction[]>;
  };

  reservation: {
    /**
     * Giữ tất cả dòng hoặc không dòng nào: khoá dòng tồn theo thứ tự (kho, vật
     * tư), thiếu một dòng thì ném `ReservationInsufficientStockError` kèm mọi dòng
     * thiếu. Có khoá chống lặp đã dùng thì trả giữ hàng cũ nếu cùng `requestHash`,
     * khác thì ném `IdempotencyKeyConflictError`. Ghi `inventory.reservation.created`
     * vào outbox trong cùng transaction.
     */
    create(tenantId: string, input: CreateReservationInput): Promise<Reservation>;
    list(tenantId: string): Promise<Reservation[]>;
    findByCode(tenantId: string, reservationCode: string): Promise<Reservation | null>;
    /** Giữ hàng đã tạo bằng khoá chống lặp này, kèm băm nội dung lần đầu. */
    findByIdempotencyKey(
      tenantId: string,
      idempotencyKey: string,
    ): Promise<{ reservation: Reservation; requestHash?: string } | null>;
    /**
     * Nhả phần chưa xuất của các giữ hàng quá hạn (RESERVED, PARTIALLY_ISSUED),
     * đặt EXPIRED, ghi `inventory.reservation.expired`. Mỗi giữ hàng một
     * transaction, khoá `FOR UPDATE SKIP LOCKED` để không chờ đường xuất đang giữ
     * khoá; tối đa `limit` giữ hàng mỗi lần. Trả các giữ hàng vừa hết hạn.
     */
    expireDue(tenantId: string, limit: number): Promise<Reservation[]>;
    /**
     * Nhả giữ chỗ: trả số lượng về khả dụng và đóng phiếu.
     *
     * Idempotent — gọi lại trên phiếu đã đóng không trừ thêm lần nữa. Cần vậy vì
     * bên gọi là Quy trình, nhả sau khi transaction của nó đã commit nên có thể
     * thử lại.
     */
    release(
      tenantId: string,
      reservationCode: string,
      actorUserId?: string,
    ): Promise<Reservation | null>;
    findByReference(
      tenantId: string,
      referenceType: string,
      referenceId: string,
    ): Promise<Reservation[]>;
  };

  serial: {
    list(tenantId: string): Promise<SerialTracking[]>;
    listByMaterial(tenantId: string, materialCode: string): Promise<SerialTracking[]>;
    /**
     * Khai một loạt sê-ri vào danh mục cá thể, chưa vào sổ kho; trả số dòng thật
     * sự được thêm (bỏ qua số đã có). Sê-ri chỉ vào kho qua chứng từ nhập.
     */
    register(
      tenantId: string,
      materialCode: string,
      serialNumbers: readonly string[],
      currentStatus: string,
      locationType: string,
    ): Promise<number>;
    update(
      tenantId: string,
      materialCode: string,
      serialNumber: string,
      patch: { currentStatus?: string; locationType?: string; internalCode?: string; newSerialNumber?: string },
    ): Promise<SerialTracking | null>;
    /**
     * Xoá serial khai ở danh mục mà chưa phát sinh gì (chưa vào sổ kho, không có lịch sử, không nằm
     * trên chứng từ nháp). Trả `in_use` khi đã phát sinh, `not_found` khi không có.
     */
    remove(tenantId: string, materialCode: string, serialNumber: string): Promise<'deleted' | 'not_found' | 'in_use'>;
  };

  taskTemplate: {
    /** Feeds Role E task decomposition; read from assets.task_template. */
    resolveAssetTaskTemplate(
      tenantId: string,
      assetCode: string,
    ): Promise<Record<string, unknown>[] | null>;
  };

  custody: {
    listByEmployee(tenantId: string, employeeId: string): Promise<Material[]>;
    /** Mọi tài sản đang có người nhận, mới cấp trước. */
    listAssigned(tenantId: string): Promise<Material[]>;
    /** Mọi tài sản còn trong danh mục, kèm nhóm, trạng thái và người đang giữ (nếu có). */
    listAll(tenantId: string): Promise<Material[]>;
    /** Tài sản đang hoạt động, còn hoạt động trong danh mục và chưa có người nhận. */
    listAssignable(tenantId: string): Promise<Material[]>;
    find(tenantId: string, materialCode: string): Promise<Material | null>;
    /**
     * Cấp (`employeeId` có giá trị) hoặc thu hồi (null). Cấp chỉ thành công khi tài sản còn hoạt động và chưa có
     * người khác nhận; không thoả thì trả null để tầng trên báo lý do.
     */
    assign(tenantId: string, materialCode: string, employeeId: string | null): Promise<Material | null>;
  };

  assetTest: {
    listByAsset(tenantId: string, assetId: string): Promise<AssetTestRecord[]>;
    create(tenantId: string, input: CreateAssetTestRecordRequest): Promise<AssetTestRecord>;
  };

  /**
   * Phụ tùng tiêu chuẩn của một thiết bị. Bảng `asset_boms` đã có từ migration
   * đầu tiên nhưng chưa từng được nối dây.
   */
  bom: {
    listByAsset(tenantId: string, assetCode: string): Promise<AssetBomLine[]>;
    add(
      tenantId: string,
      assetCode: string,
      input: { materialCode: string; standardQuantity: number; isCriticalSpare?: boolean; note?: string },
    ): Promise<AssetBomLine>;
    remove(tenantId: string, assetCode: string, bomId: string): Promise<boolean>;
  };

  settings: {
    list(tenantId: string): Promise<SettingsEntry<unknown>[]>;
    get(tenantId: string, key: string): Promise<SettingsEntry<unknown> | null>;
    /**
     * Upsert kèm kiểm tra version. Trả `null` khi dòng đã tồn tại mà
     * `expectedVersion` không khớp — bên gọi biến nó thành 409 thay vì ghi đè
     * im lặng lên thay đổi của người khác.
     */
    put(
      tenantId: string,
      key: string,
      value: unknown,
      updatedBy: string,
      expectedVersion?: number,
      /** Ghi nhật ký đổi chính sách cùng giao dịch với việc lưu (chỉ `documents.approval`). */
      audit?: { readonly previous: unknown; readonly reason: string },
    ): Promise<SettingsEntry<unknown> | null>;
    /** Các lần đổi chính sách duyệt gần nhất, mới nhất trước. */
    listApprovalPolicyLog(tenantId: string, limit: number): Promise<RawApprovalPolicyChange[]>;
  };

  suppliers: {
    /**
     * Nhà cung cấp chữ tự do đang có trong dữ liệu, mỗi cách viết một dòng kèm số bản ghi dùng nó, từ hồ sơ
     * mặt hàng, lô và bút toán sổ cái loại nhà cung cấp. Chỉ đọc; chưa chuẩn hóa hay gộp.
     */
    listLegacyValues(tenantId: string): Promise<LegacySupplierValue[]>;
  };

  /** Danh sách nhân sự có thể tham gia tổ kiểm kê kèm cờ phân quyền kho hasWarehouseAccess */
  listAuditorCandidates(actor: InventoryActor): Promise<AuditorCandidate[]>;
}

export const INVENTORY_STORE = 'INVENTORY_STORE';

/** Dòng nhật ký đổi chính sách duyệt như lưu trong DB; tầng application chuẩn hoá `previous`, `current`. */
export type RawApprovalPolicyChange = Omit<ApprovalPolicyChange, 'previous' | 'current'> & {
  readonly previous: unknown;
  readonly current: unknown;
};
