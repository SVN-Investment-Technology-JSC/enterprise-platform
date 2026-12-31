import { Inject, Injectable } from '@nestjs/common';
import {
  MATERIAL_CODE_MAX_LENGTH,
  MATERIAL_KINDS,
  approvalModeFor,
  resolveTrackingMode,
  type MaterialCodePreview,
  type MaterialKind,
} from '@enterprise-platform/contracts-inventory';
import type {
  CreateWarehouseRequest,
  UpdateWarehouseRequest,
  RegisterSerialsRequest,
  AssignSerialsRequest,
  AssignSerialsResult,
  EnableSerialTrackingRequest,
  EnableSerialTrackingResult,
  SerialCoverage,
  UpdateSerialRequest,
  InstallItemRequest,
  InstalledMaterial,
  UninstallMaterialRequest,
  AddAssetBomRequest,
  Asset,
  AssetBomLine,
  CreateAssetRequest,
  CreateMaterialRequest,
  ImportFailure,
  ImportMaterialRow,
  ImportMaterialsRequest,
  ImportMaterialsResult,
  CreateStockReservationRequest,
  InternalMaterialCatalogFingerprint,
  InternalMaterialCatalogPage,
  InternalMaterialCatalogQuery,
  InternalWarehouseCatalogPage,
  InternalWarehouseCatalogQuery,
  InventoryItem,
  InventorySettings,
  InventorySettingsKey,
  InventorySettingsSnapshot,
  InventoryDocumentApprovalSettings,
  StockDocumentType,
  ApprovalPolicyChange,
  ApprovalPositionOption,
  ApprovalProcedureOption,
  InventoryTransaction,
  LotAllocationInput,
  CustodyAsset,
  Material,
  MaterialInventory,
  MovementCounterparty,
  PendingStockMovement,
  PostedStockDocument,
  Reservation,
  MaterialDeleteResult,
  RetireResult,
  ReturnItemToStockRequest,
  SerialTracking,
  SettingsEntry,
  StockDocumentLotInput,
  UpdateAssetRequest,
  UpdateMaterialRequest,
  UpdateSettingsRequest,
  Warehouse,
  AssetTestRecord,
  CreateAssetTestRecordRequest,
  AuditorCandidate,
} from '@enterprise-platform/contracts-inventory';
import type { InstalledTracking, InventoryStore } from './inventory-store.port.js';
import { INVENTORY_STORE } from './inventory-store.port.js';
import {
  STOCK_DOCUMENT_STORE,
  type NewStockDocumentInput,
  type PostOptions,
  type StockDocumentLineDraft,
  type StockDocumentStore,
} from './stock-document-store.port.js';
import {
  AssetNotFoundError,
  DocumentIdempotencyConflictError,
  IdempotencyKeyConflictError,
  InsufficientAvailableStockError,
  InsufficientStockError,
  InventoryError,
  InvalidReservationError,
  MaterialNotFoundError,
  ServiceMaterialNotStockedError,
  SettingsVersionConflictError,
  UnknownSettingsKeyError,
  WarehouseNotFoundError,
} from '../domain/inventory.error.js';
import {
  assertExpiryInFuture,
  normalizeReservationRequest,
  reservationRequestHash,
} from '../domain/reservation-policy.js';
import { MaterialCodeAllocator } from './material-code-allocator.js';
import {
  INVENTORY_SETTINGS_DEFAULTS,
  isInventorySettingsKey,
  normalizeInventorySetting,
} from './inventory-settings.js';
import {
  INVENTORY_SETTINGS_KEYS,
  MOVEMENT_COUNTERPARTY_TYPES,
} from '@enterprise-platform/contracts-inventory';
import { isOperatingStatus, normalizeAssetStatus } from '../domain/asset-status.js';
import { assertSerializedLine } from '../domain/stock-document-policy.js';
import {
  assertSerialsUniqueAcrossLines,
  normalizeLineSerials,
  normalizeLotInput,
  serialKey,
  splitByLots,
  suggestLotsFefo,
  todayInVietnam,
} from '../domain/traceability-policy.js';
import type { TraceabilityStore } from './traceability-store.port.js';
import type { ProcedureApprovalPort, ProcedureApprovalSession } from './procedure-approval.port.js';
import type { InventoryOrganizationPort } from './organization.port.js';
import { filterWarehouseCatalog } from '../domain/inventory-report.js';
import {
  resolveCreateTracking,
  resolveUpdateTracking,
  trackingChangeBlockedMessage,
} from '../domain/tracking-policy.js';
import {
  SUPPLIER_CATALOG_MAX_ITEMS,
  SUPPLIER_NAME_MAX_LENGTH,
  type LegacySupplierCandidatesResponse,
} from '@enterprise-platform/contracts-inventory';
import { groupLegacySuppliers, type SupplierPolicy } from '../domain/supplier-catalog.js';
import { hasSupplier, memoizedSupplierPolicy } from './supplier-policy.js';

/** Resolved by the access guard from the caller's session or service token. */
export interface InventoryActor {
  readonly tenantId: string;
  readonly userId: string;
  readonly displayName: string;
  /** Sửa danh mục: thêm/sửa/ngừng vật tư và thiết bị. */
  readonly canManage: boolean;
  readonly canDeleteMaterial?: boolean;
  /**
   * Ghi phát sinh tồn kho: nhập, xuất, chuyển kho, giữ chỗ.
   *
   * Tách khỏi `canManage` để thủ kho làm được việc hằng ngày mà không có quyền
   * xoá danh mục. Bỏ trống = suy theo `canManage`, giữ nguyên hành vi cũ cho
   * mọi nơi gọi chưa cập nhật.
   */
  readonly canWriteTransactions?: boolean;
  /**
   * Duyệt, từ chối chứng từ kho (`inventory.document.approve`). Bỏ trống = suy
   * theo `canManage`, như `canWriteTransactions`.
   */
  readonly canApproveDocuments?: boolean;
  readonly canReadCost?: boolean;
  /**
   * Sửa giá nhập, giá vốn của vật tư và thiết bị (`inventory.cost.write`, đã nằm trong `inventory.manage`). Bỏ trống = suy
   * theo `canManage`, giữ nguyên hành vi cũ cho mọi nơi gọi chưa cập nhật.
   */
  readonly canWriteCost?: boolean;
  readonly canReverseDocuments?: boolean;
  /**
   * Đổi trạng thái chất lượng của lô, serial (`inventory.quality.write`). Bỏ
   * trống = suy theo `canManage`.
   */
  readonly canWriteQuality?: boolean;
  /**
   * Lập đợt kiểm kê, ghi số đếm, gửi duyệt, huỷ (`inventory.stocktake.create`).
   * Bỏ trống = suy theo `canManage`.
   */
  readonly canCreateStocktake?: boolean;
  /**
   * Duyệt, trả về đếm lại và ghi sổ cân kho (`inventory.stocktake.approve`).
   * Bỏ trống = suy theo `canManage`.
   */
  readonly canApproveStocktake?: boolean;
}

/** Một dòng chuyển kho (`POST /v1/transfers`). */
interface TransferInput {
  fromWarehouseCode: string;
  toWarehouseCode: string;
  materialCode: string;
  quantity: number;
  note?: string;
  lots?: readonly LotAllocationInput[];
  /** Serial chuyển, số phần tử bằng số lượng; bắt buộc với hàng theo serial (ISS-BE-005). */
  serials?: readonly string[];
}

@Injectable()
export class InventoryApplication {
  constructor(
    @Inject(INVENTORY_STORE) private readonly store: InventoryStore,
    @Inject(STOCK_DOCUMENT_STORE) private readonly documents: StockDocumentStore,
    /** Gợi ý lô FEFO khi lắp vật tư mà không chỉ định lô; thiếu thì không tự chọn lô. */
    private readonly traceability?: TraceabilityStore,
    /** Sơ đồ tổ chức để chọn và kiểm chức danh người duyệt; thiếu thì không khai báo được người duyệt. */
    private readonly organization?: InventoryOrganizationPort,
    /** Kiểm lại cảnh báo sắp hết sau khi đổi tối thiểu/tối đa; thiếu thì bỏ qua bước này. */
    private readonly levels?: { onLevelsChanged(tenantId: string, materialCode: string): Promise<void> },
    /** Quy trình duyệt: kiểm quy trình đã công bố khi cấu hình "Theo quy trình" và liệt kê để chọn. */
    private readonly procedures?: ProcedureApprovalPort,
  ) {}

  /**
   * Khai một kho mới.
   *
   * Mã viết hoa và là khoá nghiệp vụ: mọi bút toán trỏ vào kho qua mã này, nên
   * nó không sửa được sau khi tạo — đổi mã là làm mồ côi toàn bộ sổ cái của kho.
   */
  async createWarehouse(actor: InventoryActor, input: CreateWarehouseRequest): Promise<Warehouse> {
    this.requireManager(actor);
    const code = input?.code?.trim().toUpperCase();
    if (!code) throw new InventoryError('VALIDATION', 'Mã kho không được để trống.');
    if (!input?.name?.trim()) throw new InventoryError('VALIDATION', 'Tên kho không được để trống.');
    if (await this.store.warehouse.findByCode(actor.tenantId, code)) {
      throw new InventoryError('VALIDATION', `Mã kho ${code} đã tồn tại.`);
    }
    return this.store.warehouse.create(actor.tenantId, {
      ...input,
      code,
      name: input.name.trim(),
      location: input.location?.trim() || undefined,
    });
  }

  /**
   * Sửa một kho. Không có đường xoá — chỉ ngừng dùng.
   *
   * Và ngừng dùng một kho CÒN HÀNG thì từ chối: kho biến mất khỏi mọi ô chọn
   * trong khi số tồn vẫn nằm đó, không ai xuất ra được nữa và cũng không thấy
   * nó ở đâu. Chuyển hàng đi trước.
   */
  async updateWarehouse(
    actor: InventoryActor,
    code: string,
    patch: UpdateWarehouseRequest,
  ): Promise<Warehouse> {
    this.requireManager(actor);
    if (patch?.isActive === false) {
      const onHand = await this.store.warehouse.stockTotal(actor.tenantId, code);
      if (onHand > 0) {
        throw new InventoryError(
          'VALIDATION',
          `Kho ${code} còn ${onHand} đơn vị hàng. Chuyển hết đi trước khi ngừng dùng.`,
        );
      }
    }
    const updated = await this.store.warehouse.update(actor.tenantId, code, {
      ...patch,
      name: patch?.name?.trim() || undefined,
      location: patch?.location?.trim() || undefined,
    });
    if (!updated) throw new WarehouseNotFoundError(code);
    return updated;
  }

  /** Gồm cả kho đã ngừng dùng — màn Cài đặt phải thấy để bật lại được. */
  listAllWarehouses(actor: InventoryActor): Promise<Warehouse[]> {
    return this.store.warehouse.listAll(actor.tenantId);
  }

  async getWarehouse(actor: InventoryActor, code: string): Promise<Warehouse> {
    const warehouse = await this.store.warehouse.findByCode(actor.tenantId, code);
    if (!warehouse) throw new WarehouseNotFoundError(code);
    return warehouse;
  }

  /** Danh mục kho cho phân hệ khác (T4-19), lọc theo mã, id, chuỗi tìm. */
  async listWarehouseCatalog(
    actor: InventoryActor,
    query: InternalWarehouseCatalogQuery,
  ): Promise<InternalWarehouseCatalogPage> {
    const warehouses = await this.store.warehouse.listAll(actor.tenantId);
    return { warehouses: filterWarehouseCatalog(warehouses, query) };
  }

  listWarehouses(actor: InventoryActor): Promise<Warehouse[]> {
    return this.store.warehouse.list(actor.tenantId);
  }

  async getMaterial(actor: InventoryActor, code: string): Promise<Material> {
    const material = await this.store.material.findByCode(actor.tenantId, code);
    if (!material) throw new MaterialNotFoundError(code);
    return material;
  }

  /** Mã dự kiến cho mặt hàng sắp tạo trong nhóm `group`; số thật được cấp lúc lưu nên có thể nhảy lên. */
  async previewMaterialCode(actor: InventoryActor, group: string | undefined): Promise<MaterialCodePreview> {
    this.requireManager(actor);
    const code = await new MaterialCodeAllocator(this.store, actor.tenantId).peek(group === 'SERVICE' ? 'SERVICE' : 'GOODS');
    return { code };
  }

  /** `filter.locationText`: chỉ mặt hàng có vị trí lưu trữ khớp chuỗi (không phân biệt hoa thường). */
  listMaterials(
    actor: InventoryActor,
    includeInactive = false,
    filter?: { readonly locationText?: string },
  ): Promise<Material[]> {
    return this.store.material.list(actor.tenantId, includeInactive, filter);
  }

  /**
   * Danh mục mặt hàng cho phân hệ khác (T1-24): loại, tồn khả dụng theo kho, giá
   * vốn bình quân, số tháng bảo hành. Không có `limit` thì trả cả danh mục như
   * hành vi cũ mà Quy trình đang dùng; có `limit` thì phân trang theo mã.
   */
  async listMaterialCatalog(
    actor: InventoryActor,
    query: InternalMaterialCatalogQuery,
  ): Promise<InternalMaterialCatalogPage> {
    const normalized = normalizeCatalogQuery(query);
    const rows = await this.store.material.catalog(actor.tenantId, normalized);
    if (!normalized.limit || rows.length <= normalized.limit) {
      return { materials: rows, nextCursor: null };
    }
    const page = rows.slice(0, normalized.limit);
    return { materials: page, nextCursor: page[page.length - 1].code };
  }

  /**
   * Dấu vân tay danh mục cho đồng bộ bảng giá của Bán hàng: tính trên mọi mặt hàng
   * (kể cả ngừng dùng) của các nhóm `kinds`; không truyền thì cả hàng hoá và dịch vụ.
   */
  async materialCatalogFingerprint(
    actor: InventoryActor,
    kinds?: readonly string[],
  ): Promise<InternalMaterialCatalogFingerprint> {
    const normalized = [...new Set((kinds ?? []).map((kind) => requireMaterialKind(kind) as MaterialKind))];
    return this.store.material.catalogFingerprint(actor.tenantId, normalized.length ? normalized : ['STOCK', 'SERVICE']);
  }

  /** Phân loại đang dùng trên mặt hàng (lọc khi chọn mặt hàng ở phân hệ khác); mặc định cả hàng hoá và dịch vụ. */
  async listMaterialTradeCategories(actor: InventoryActor, kinds?: readonly string[]): Promise<{ categories: string[] }> {
    const normalized = (kinds ?? []).map((kind) => requireMaterialKind(kind) as MaterialKind);
    return { categories: await this.store.material.tradeCategories(actor.tenantId, normalized.length ? normalized : ['STOCK', 'SERVICE']) };
  }

  /**
   * Danh mục vật tư kèm tồn khả dụng, cho module khác chọn vật tư.
   *
   * Gộp tồn vào cùng một lời gọi thay vì để bên gọi tra từng mã: màn phân rã
   * công việc bên Quy trình cần thấy tồn ngay trên từng dòng chọn, mà tra rời
   * từng mã sẽ là một lượt HTTP cho mỗi dòng.
   */
  async listMaterialsWithStock(
    actor: InventoryActor,
  ): Promise<{ code: string; name: string; unit: string; available: number }[]> {
    const [materials, stock] = await Promise.all([
      this.store.material.list(actor.tenantId),
      this.store.inventory.availableByMaterial(actor.tenantId),
    ]);
    return materials.map(({ code, name, unit }) => ({
      code,
      name,
      unit,
      available: stock.get(code) ?? 0,
    }));
  }

  /**
   * Lịch sử nhập/xuất của một mã vật tư.
   *
   * Kiểm mã tồn tại trước khi truy sổ: mã sai mà trả mảng rỗng thì người dùng
   * tưởng vật tư chưa từng luân chuyển, trong khi thực ra họ gõ nhầm mã.
   */
  async listMaterialHistory(
    actor: InventoryActor,
    code: string,
    limit = 50,
  ): Promise<InventoryTransaction[]> {
    await this.getMaterial(actor, code);
    return this.store.transaction.listByMaterial(actor.tenantId, code, Math.min(limit, 200));
  }

  /**
   * Danh mục hợp nhất — vật tư kho và thiết bị trong một danh sách.
   *
   * Từ lượt gộp dữ liệu, cả hai đã là cùng một bảng; tách làm hai màn hình chỉ
   * còn là di sản của mô hình cũ.
   */
  /**
   * Lắp vật tư từ kho vào một thiết bị — một lệnh XUẤT.
   *
   * Mã vật tư KHÔNG rời khỏi danh mục kho. Lắp 1 mét cáp thì kho còn 2999 mét,
   * vì mét là đơn vị tính chứ không phải một khối cố định. Bản trước lật cờ
   * `kind` của cả mã: lắp 1 mét làm toàn bộ 3000 mét biến mất khỏi danh mục kho
   * trong khi số dư vẫn nằm đó, không ai trỏ tới.
   *
   * Phần đã lắp được suy ra từ chính bút toán này qua `reference_id`, nên không
   * có nguồn sự thật thứ hai để lệch.
   */
  async installItem(
    actor: InventoryActor,
    code: string,
    input: InstallItemRequest,
  ): Promise<InventoryTransaction> {
    this.requireManager(actor);
    this.requireStockWriter(actor);
    const posted = await this.installCore(actor, code, input);
    return posted.transactions[0];
  }

  /**
   * Lắp một dòng của yêu cầu vật tư Quy trình đã duyệt (ISS-BE-031). Cùng luồng
   * lắp như trên nhưng quyền là ghi phát sinh (thủ kho): hồ sơ Quy trình đã duyệt
   * là căn cứ, service cấp phát đã hỏi lại Quy trình trước khi gọi.
   *
   * Có khoá chống lặp: dòng đã lắp thì trả chứng từ cũ, không tạo đơn vị lắp mới;
   * cùng khoá khác nội dung thì 409.
   */
  async installItemForRequisition(
    actor: InventoryActor,
    code: string,
    input: InstallItemRequest,
    idempotency: { readonly key: string; readonly requestHash: string },
  ): Promise<PostedStockDocument> {
    this.requireStockWriter(actor);
    const [existing] = (
      await this.documents.findByIdempotencyPrefixes(actor.tenantId, [idempotency.key])
    ).filter((document) => document.idempotencyKey === idempotency.key);
    if (existing) {
      if (existing.requestHash !== idempotency.requestHash) {
        throw new DocumentIdempotencyConflictError(idempotency.key);
      }
      const document = await this.documents.get(actor.tenantId, existing.id);
      if (!document) throw new InventoryError('NOT_FOUND', `Không tìm thấy chứng từ ${existing.code}.`, 404);
      return { document, transactions: [] };
    }
    return this.installCore(actor, code, input, idempotency);
  }

  private async installCore(
    actor: InventoryActor,
    code: string,
    input: InstallItemRequest,
    idempotency?: { readonly key: string; readonly requestHash: string },
  ): Promise<PostedStockDocument> {
    const parentCode = input?.parentCode?.trim() || undefined;
    if (parentCode && code === parentCode) {
      throw new InventoryError('VALIDATION', 'Không thể lắp một vật tư vào chính nó.');
    }
    if (parentCode) {
      const parent = await this.store.asset.findAnyByCode(actor.tenantId, parentCode);
      if (!parent) throw new AssetNotFoundError(parentCode);
    }

    const warehouseCode = input?.warehouseCode?.trim();
    if (!warehouseCode) {
      throw new InventoryError('VALIDATION', 'Phải chọn kho xuất hàng.');
    }
    if (!(await this.store.warehouse.findByCode(actor.tenantId, warehouseCode))) {
      throw new InventoryError('NOT_FOUND', `Không tìm thấy kho ${warehouseCode}.`, 404);
    }

    const quantity = input.quantity ?? 1;
    this.requirePositive(quantity);
    const lines = await this.installLines(actor, code, warehouseCode, quantity, input);

    /**
     * Mỗi lần lắp sinh MỘT DÒNG vật tư riêng, không lật cờ mã gốc.
     *
     * `code` là UNIQUE nên một mã kho lắp ở hai chỗ không thể là một dòng. Và vì
     * đơn vị này là dòng vật tư bình thường, nó lại lắp được vật tư con — không
     * có cấp nào trên cây là cấp cuối.
     */
    const unit = await this.store.item.createInstalledUnit(actor.tenantId, code, parentCode);
    if (unit === 'not_found') {
      throw new InventoryError('NOT_FOUND', 'Không tìm thấy vật tư hoặc vật tư cha.', 404);
    }

    try {
      // Ghi qua chứng từ xuất dự án như đường xuất cũ: serial chuyển Đã xuất, lô
      // giảm tồn, bút toán mang giá vốn bình quân hiện tại. Nguồn là đơn vị vừa
      // tạo nên bút toán vẫn mang `reference_type = 'asset'` như trước.
      const actionNote = parentCode
        ? `Lắp ${code} vào ${parentCode}.`
        : `Xuất kho ${code} làm thiết bị gốc trên cây tài sản.`;
      const posted = await this.postLegacyDocument(actor, {
        docType: 'ISSUE_PROJECT',
        warehouseCode,
        sourceType: 'asset',
        sourceId: unit.unitId,
        idempotencyKey: idempotency?.key,
        requestHash: idempotency?.requestHash,
        note: input.note?.trim() || actionNote,
        createdBy: actor.userId,
        lines,
      }, { autoPickSerials: true, origin: 'asset_install' });
      // Hai lần gọi cùng khoá chạy song song: bên thua nhận chứng từ của bên thắng,
      // đơn vị lắp của mình không có bút toán nào nên dọn đi.
      if (idempotency && posted.document.sourceId !== unit.unitId) {
        await this.store.item.deactivateUnit(actor.tenantId, unit.unitCode);
      }
      return posted;
    } catch (cause) {
      // Dòng đơn vị được tạo ở một transaction khác với bút toán, nên khi bút
      // toán hỏng (thiếu tồn) nó không tự cuốn theo. Không dọn thì cây mọc ra
      // một node không có số lượng nào đứng sau.
      await this.store.item.deactivateUnit(actor.tenantId, unit.unitCode);
      throw cause;
    }
  }

  /**
   * Dòng chứng từ xuất khi lắp: vật tư theo serial phải chỉ đủ serial; có chỉ lô
   * thì tách theo lô; không chỉ lô mà vật tư có tồn theo lô tại kho thì chọn lô
   * theo FEFO, phần còn lại (nếu có) lấy từ phần không theo lô.
   */
  private async installLines(
    actor: InventoryActor,
    code: string,
    warehouseCode: string,
    quantity: number,
    input: InstallItemRequest,
  ): Promise<StockDocumentLineDraft[]> {
    const material = await this.store.material.findAnyByCode(actor.tenantId, code);
    if (!material) throw new MaterialNotFoundError(code);
    const serials = normalizeLineSerials(input.serials, quantity, 1);
    if (serials && input.lots?.length) {
      throw new InventoryError('VALIDATION', 'Một lần lắp chỉ ghi lô hoặc serial, không ghi cả hai.');
    }
    if (material.isSerialized) {
      if (input.lots?.length) {
        throw new InventoryError('VALIDATION', `${code} theo dõi theo serial; chọn serial thay vì lô.`);
      }
      // Không gửi serial (màn phiếu yêu cầu, xuất theo lô yêu cầu cũ): lúc ghi sổ tự
      // chọn serial Trong kho, Đạt tại kho xuất (`autoPickSerials`).
      return [{ materialCode: code, quantity, direction: 'OUT', unitCost: 0, serials }];
    }
    if (serials) {
      throw new InventoryError('VALIDATION', `${code} không theo dõi theo serial; bỏ danh sách serial.`);
    }
    const parts = input.lots?.length
      ? splitByLots(quantity, input.lots)
      : await this.fefoParts(actor, code, warehouseCode, quantity);
    return parts.map((part) => ({
      materialCode: code,
      quantity: part.quantity,
      direction: 'OUT' as const,
      unitCost: 0,
      lot: part.lotNo ? { lotNo: part.lotNo } : undefined,
    }));
  }

  /** Phân bổ FEFO trên các lô dùng được tại kho; không có lô thì một phần không theo lô. */
  private async fefoParts(
    actor: InventoryActor,
    code: string,
    warehouseCode: string,
    quantity: number,
  ): Promise<{ lotNo?: string; quantity: number }[]> {
    if (!this.traceability) return [{ quantity }];
    const candidates = await this.traceability.lotCandidates(actor.tenantId, code, warehouseCode);
    if (candidates.length === 0) return [{ quantity }];
    const allocation = suggestLotsFefo(candidates, quantity, todayInVietnam());
    const parts: { lotNo?: string; quantity: number }[] = allocation.lines
      .filter((line) => line.quantity > 0)
      .map((line) => ({ lotNo: line.lotNo, quantity: line.quantity }));
    if (allocation.shortage > 0) parts.push({ quantity: allocation.shortage });
    return parts;
  }

  /**
   * Hồ sơ đầy đủ của MỘT MÃ BẤT KỲ.
   *
   * Trước đây hồ sơ chỉ mở được từ cây thiết bị, vì `getAsset` đi qua view
   * `assets` vốn lọc `kind = 'ASSET'` — tra một mã kho bằng đường đó luôn ra
   * 404. Mà từ khi có vị trí và theo dõi theo sê-ri thì mã kho cũng có đủ thứ
   * để xem: sê-ri, tình trạng, vị trí, tài liệu.
   */
  async getItemProfile(actor: InventoryActor, code: string): Promise<Asset> {
    const item = await this.store.item.findProfile(actor.tenantId, code);
    if (!item) throw new AssetNotFoundError(code);
    return item;
  }

  /** Sửa hồ sơ của một mã bất kể loại. */
  async updateItemProfile(
    actor: InventoryActor,
    code: string,
    patch: UpdateAssetRequest,
  ): Promise<Asset> {
    this.requireManager(actor);
    this.requireValidYear(patch.manufactureYear);

    let parentId: string | undefined | null;
    if (patch.parentCode !== undefined) {
      const trimmed = patch.parentCode?.trim();
      if (!trimmed) parentId = null;
      else {
        const parent = await this.store.item.findProfile(actor.tenantId, trimmed);
        if (!parent) throw new AssetNotFoundError(trimmed);
        parentId = parent.id;
      }
    }

    const updated = await this.store.item.updateProfile(actor.tenantId, code, patch, parentId, {
      actorUserId: actor.userId,
    });
    if (!updated) throw new AssetNotFoundError(code);
    return updated;
  }

  /** Vật tư đang lắp trên từng thiết bị. */
  listInstalled(actor: InventoryActor): Promise<InstalledMaterial[]> {
    return this.store.item.listInstalled(actor.tenantId);
  }

  /**
   * Tháo bớt vật tư đang lắp trên một thiết bị, NHẬP ngược về kho.
   *
   * Cùng `reference_id` với lúc lắp nên hai bút toán triệt tiêu nhau: tháo hết
   * thì cặp thiết bị–vật tư biến mất khỏi cây thay vì nằm lại thành dòng 0.
   */
  async uninstallMaterial(
    actor: InventoryActor,
    unitCode: string,
    input: UninstallMaterialRequest,
  ): Promise<InventoryTransaction> {
    this.requireManager(actor);
    this.requireStockWriter(actor);

    const unit = await this.store.asset.findAnyByCode(actor.tenantId, unitCode);
    if (!unit) throw new AssetNotFoundError(unitCode);

    const warehouseCode = input?.warehouseCode?.trim();
    if (!warehouseCode) {
      throw new InventoryError('VALIDATION', 'Phải chọn kho tiếp nhận.');
    }
    if (!(await this.store.warehouse.findByCode(actor.tenantId, warehouseCode))) {
      throw new InventoryError('NOT_FOUND', `Không tìm thấy kho ${warehouseCode}.`, 404);
    }

    // Đơn vị này vốn là mã gì thì SỔ CÁI biết, không cột nào phải ghi lại.
    const installed = await this.store.item.listInstalled(actor.tenantId);
    const line = installed.find((entry) => entry.unitCode === unitCode);
    if (!line) {
      throw new InventoryError(
        'VALIDATION',
        `${unitCode} không phải một đơn vị đang lắp, hoặc đã tháo hết rồi.`,
      );
    }

    const quantity = input.quantity ?? line.quantity;
    this.requirePositive(quantity);

    // Tháo nhiều hơn số đang lắp là đẻ hàng từ hư không — cùng một luật với
    // chiều xuất, chỉ khác chiều.
    if (quantity > line.quantity) {
      throw new InventoryError(
        'VALIDATION',
        `${unitCode} chỉ đang lắp ${line.quantity} ${line.unit ?? ''}, không tháo được ${quantity}.`,
      );
    }

    // Còn cấu phần con thì không tháo: con sẽ mồ côi giữa cây.
    const children = await this.store.asset.countChildren(actor.tenantId, unitCode);
    if (children > 0) {
      throw new InventoryError(
        'VALIDATION',
        `${unitCode} còn ${children} vật tư con. Tháo các con đi trước.`,
      );
    }

    // Nhập về đúng giá vốn lúc lắp (lắp trước đây chưa ghi giá thì theo bình quân
    // hiện tại), đúng serial và lô đã lắp, để bình quân và tồn lô không lệch.
    const tracked = await this.store.item.installedTracking(actor.tenantId, unit.id);
    const lines = await this.returnLines(actor, line.materialCode, quantity, input, tracked);
    const posted = await this.postLegacyDocument(
      actor,
      {
        docType: 'RECEIPT_OTHER',
        warehouseCode,
        sourceType: 'asset',
        sourceId: unit.id,
        note: input.note?.trim() || `Tháo ${unitCode} về kho ${warehouseCode}.`,
        createdBy: actor.userId,
        lines,
      },
      // Nhập về đúng đơn vị đang lắp trên cây: nguồn tài sản, ghi sổ thẳng (Q1).
      { returnToStock: true, origin: 'asset_uninstall' },
    );
    const [receipt] = posted.transactions;

    // Tháo hết thì đơn vị rời khỏi cây. Ngừng dùng chứ không xoá — bút toán
    // lắp–tháo của nó vẫn phải trỏ được vào một dòng có thật.
    if (quantity === line.quantity) {
      await this.store.item.deactivateUnit(actor.tenantId, unitCode);
    }

    return receipt;
  }

  /**
   * Thanh lý: tháo vật tư khỏi cây lắp đặt và NHẬP nó về một kho cụ thể.
   *
   * Phải chọn kho, không có kho mặc định. Bản trước chỉ lật cờ trong danh mục mà
   * không ghi bút toán nào — vật tư "về kho" nhưng không kho nào tăng tồn, nên
   * đếm thực tế và số trên sổ lệch nhau kể từ thao tác đó mà không ai biết.
   *
   * Đây là một lệnh NHẬP thật, do thủ kho bấm trực tiếp trong module Kho, nên
   * ghi thẳng vào sổ cái là đúng chỗ.
   */
  async returnItemToStock(
    actor: InventoryActor,
    code: string,
    input: ReturnItemToStockRequest,
  ): Promise<InventoryTransaction | PendingStockMovement> {
    this.requireManager(actor);
    this.requireStockWriter(actor);

    const warehouseCode = input?.warehouseCode?.trim();
    if (!warehouseCode) {
      throw new InventoryError('VALIDATION', 'Phải chọn kho tiếp nhận trước khi thanh lý.');
    }
    const warehouse = await this.store.warehouse.findByCode(actor.tenantId, warehouseCode);
    if (!warehouse) {
      throw new InventoryError('NOT_FOUND', `Không tìm thấy kho ${warehouseCode}.`, 404);
    }

    // Thiết bị tháo ra là một cá thể; vật tư rời thì thủ kho đếm được bao nhiêu
    // nhập bấy nhiêu.
    const quantity = input.quantity ?? 1;
    this.requirePositive(quantity);

    /**
     * Vật tư trong kho bắt buộc phải có ĐƠN VỊ TÍNH (ràng buộc
     * `materials_stock_requires_category`). Thiết bị có thể chưa khai đơn vị,
     * nên kiểm ở đây để trả 400 kèm hướng dẫn, thay vì để ràng buộc database
     * ném ra và tầng trên biến thành "Internal server error".
     */
    const item = await this.store.asset.findAnyByCode(actor.tenantId, code);
    if (item && !item.unit?.trim()) {
      throw new InventoryError(
        'VALIDATION',
        'Vật tư chưa khai đơn vị tính nên chưa trả về kho được. Mở hồ sơ và chọn đơn vị trước.',
      );
    }
    const result = await this.store.item.returnToStock(actor.tenantId, code);
    if (result === 'has_children') {
      throw new InventoryError(
        'VALIDATION',
        'Vật tư này còn cấu phần con. Tháo hoặc chuyển các con đi trước, nếu không chúng sẽ mồ côi giữa cây.',
      );
    }
    if (result === 'not_found') {
      throw new InventoryError('NOT_FOUND', 'Không tìm thấy vật tư.', 404);
    }

    const tracked = item
      ? await this.store.item.installedTracking(actor.tenantId, item.id)
      : { serials: [], lots: [] };
    const lines = await this.returnLines(
      actor,
      code,
      quantity,
      { serials: input.serials },
      // Mã thanh lý là chính đơn vị, không phải mã đã xuất: lô của mã gốc không áp vào.
      // Serial: serial của chính mã này đang nằm ngoài kho (đã xuất, chưa vào sổ kho).
      {
        unitCost: tracked.unitCost,
        serials: await this.store.item.outstandingSerials(actor.tenantId, code, item?.id),
        lots: [],
      },
    );
    // Thiết bị trên cây là tài sản nguồn: nhập thẳng. Mã không có hồ sơ thiết bị
    // thì không có nguồn nào chứng minh hàng đã từng ra khỏi kho: gửi duyệt (ISS-BE-006).
    const posted = await this.postLegacyDocument(
      actor,
      {
        docType: 'RECEIPT_OTHER',
        warehouseCode,
        sourceType: item ? 'asset' : undefined,
        sourceId: item?.id,
        note: input.note?.trim() || `Thanh lý ${code} về kho ${warehouseCode}.`,
        createdBy: actor.userId,
        lines,
      },
      { returnToStock: true, origin: item ? 'asset_return' : undefined },
    );
    return legacyResult(posted);
  }

  /**
   * Dòng chứng từ nhập khi tháo, thanh lý. Giá: giá lúc lắp, chưa biết thì để 0
   * (ghi sổ lấy bình quân hiện tại, bình quân không đổi). Vật tư theo serial: serial
   * gửi lên phải là serial đang trên đơn vị (khi có ghi nhận); không gửi thì lấy
   * các serial đang trên đơn vị, thiếu thì 400.
   * Lô: theo yêu cầu, bỏ trống thì trả về các lô đã xuất khi lắp.
   */
  private async returnLines(
    actor: InventoryActor,
    materialCode: string,
    quantity: number,
    input: { serials?: readonly string[]; lots?: readonly LotAllocationInput[] },
    tracked: InstalledTracking,
  ): Promise<StockDocumentLineDraft[]> {
    const material = await this.store.material.findAnyByCode(actor.tenantId, materialCode);
    const unitCost = tracked.unitCost ?? 0;
    const serials = normalizeLineSerials(input.serials, quantity, 1);
    if (serials && input.lots?.length) {
      throw new InventoryError('VALIDATION', 'Một lần nhập chỉ ghi lô hoặc serial, không ghi cả hai.');
    }
    if (material?.isSerialized) {
      if (!serials) {
        // Không gửi serial: lấy các serial đang nằm trên đơn vị theo thứ tự cố định.
        if (Number.isInteger(quantity) && tracked.serials.length >= quantity) {
          return [{ materialCode, quantity, direction: 'IN', unitCost, serials: tracked.serials.slice(0, quantity) }];
        }
        throw new InventoryError(
          'SERIALS_REQUIRED',
          `${materialCode} theo dõi theo serial; đơn vị chỉ có ${tracked.serials.length} serial đã ghi nhận, không đủ ${quantity}. Ghi đủ ${quantity} serial nhập về kho.`,
        );
      }
      if (tracked.serials.length > 0) {
        const installed = new Set(tracked.serials.map(serialKey));
        const foreign = serials.filter((serial) => !installed.has(serialKey(serial)));
        if (foreign.length > 0) {
          throw new InventoryError(
            'SERIAL_NOT_INSTALLED',
            `Serial ${foreign.join(', ')} không nằm trên đơn vị này. Serial đang lắp: ${tracked.serials.join(', ')}.`,
          );
        }
      }
      return [{ materialCode, quantity, direction: 'IN', unitCost, serials }];
    }
    if (serials) {
      throw new InventoryError('VALIDATION', `${materialCode} không theo dõi theo serial; bỏ danh sách serial.`);
    }
    const parts = input.lots?.length
      ? splitByLots(quantity, input.lots)
      : allocateInstalledLots(quantity, tracked.lots);
    return parts.map((part) => ({
      materialCode,
      quantity: part.quantity,
      direction: 'IN' as const,
      unitCost,
      lot: part.lotNo ? { lotNo: part.lotNo } : undefined,
    }));
  }

  listItems(actor: InventoryActor): Promise<InventoryItem[]> {
    return this.store.item.listAll(actor.tenantId);
  }

  async getAsset(actor: InventoryActor, code: string): Promise<Asset> {
    const asset = await this.store.asset.findByCode(actor.tenantId, code);
    if (!asset) throw new AssetNotFoundError(code);
    return asset;
  }

  /** Sửa hồ sơ kỹ thuật của thiết bị: thông số và danh sách đầu việc mặc định. */
  /**
   * Chặn năm sản xuất vô lý ở TẦNG ỨNG DỤNG, không để CHECK của database bắt.
   *
   * Ràng buộc database vẫn giữ làm lưới an toàn cuối, nhưng nó ném ra lỗi
   * Postgres và tầng trên biến thành 500 — người dùng nhận "Internal server
   * error" cho một lỗi nhập liệu. Bắt ở đây mới trả về 400 kèm câu giải thích.
   */
  /** Đơn giá bỏ trống là chưa khai báo; có giá thì phải là số hữu hạn và không âm (0 là giá hợp lệ). */
  private requirePurchasePrice(price: number | undefined): void {
    if (price === undefined || price === null) return;
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) {
      throw new InventoryError('VALIDATION', 'Đơn giá phải là số không âm.');
    }
  }

  private requireValidYear(year: number | undefined): void {
    if (year === undefined) return;
    if (!Number.isInteger(year) || year < 1900 || year > 2200) {
      throw new InventoryError('VALIDATION', 'Năm sản xuất phải là số nguyên từ 1900 đến 2200.');
    }
  }

  async updateAsset(
    actor: InventoryActor,
    code: string,
    patch: UpdateAssetRequest,
  ): Promise<Asset> {
    this.requireValidYear(patch.manufactureYear);
    if (patch.purchasePrice !== undefined) {
      const existing = await this.store.asset.findAnyByCode(actor.tenantId, code);
      this.requireCostWrite(actor, patch.purchasePrice, existing?.purchasePrice);
    }
    for (const task of patch.taskTemplate ?? []) {
      if (!task.key?.trim() || !task.name?.trim()) {
        throw new InventoryError('VALIDATION', 'Mỗi đầu việc phải có mã và tên.');
      }
    }
    const keys = (patch.taskTemplate ?? []).map((task) => task.key.trim().toUpperCase());
    if (new Set(keys).size !== keys.length) {
      throw new InventoryError('VALIDATION', 'Mã đầu việc phải là duy nhất trong một thiết bị.');
    }

    let parentId: string | undefined;
    if (patch.parentCode) {
      if (patch.parentCode.trim().toUpperCase() === code.trim().toUpperCase()) {
        throw new InventoryError('VALIDATION', 'Thiết bị không thể là cha của chính nó.');
      }
      const parent = await this.store.asset.findAnyByCode(actor.tenantId, patch.parentCode.trim());
      if (!parent) throw new AssetNotFoundError(patch.parentCode.trim());
      parentId = parent.id;
    }

    if (patch.status !== undefined && normalizeAssetStatus(patch.status) !== 'OPERATING') {
      await this.assertNotInCustody(actor, code);
    }

    const updated = await this.store.asset.update(actor.tenantId, code, patch, parentId, {
      actorUserId: actor.userId,
    });
    if (!updated) throw new AssetNotFoundError(code);
    return updated;
  }

  listAssets(actor: InventoryActor): Promise<Asset[]> {
    return this.store.asset.list(actor.tenantId);
  }

  /** Feeds Role E task decomposition in the Procedure module. */
  async resolveAssetTaskTemplate(
    actor: InventoryActor,
    assetCode: string,
  ): Promise<Record<string, unknown>[] | null> {
    await this.getAsset(actor, assetCode);
    return this.store.taskTemplate.resolveAssetTaskTemplate(actor.tenantId, assetCode);
  }

  getStockLevel(
    actor: InventoryActor,
    materialCode: string,
    warehouseCode: string,
  ): Promise<MaterialInventory | null> {
    return this.store.inventory.findByMaterialAndWarehouse(
      actor.tenantId,
      materialCode,
      warehouseCode,
    );
  }

  listStockByWarehouse(actor: InventoryActor, warehouseCode: string): Promise<MaterialInventory[]> {
    return this.store.inventory.listByWarehouse(actor.tenantId, warehouseCode);
  }

  listRecentTransactions(actor: InventoryActor, limit = 50): Promise<InventoryTransaction[]> {
    return this.store.transaction.listRecent(actor.tenantId, Math.min(Math.max(limit, 1), 200));
  }

  listReservations(actor: InventoryActor): Promise<Reservation[]> {
    return this.store.reservation.list(actor.tenantId);
  }

  listSerials(actor: InventoryActor, materialCode?: string): Promise<SerialTracking[]> {
    const code = materialCode?.trim();
    return code
      ? this.store.serial.listByMaterial(actor.tenantId, code)
      : this.store.serial.list(actor.tenantId);
  }

  /**
   * Khai sê-ri cho một mã vật tư.
   *
   * Giá trị mặc định lấy từ chính danh mục admin đã khai, không phải hằng số
   * trong code: sau migration 0009 thì danh sách này là của tenant, đoán hộ họ
   * một giá trị dựng sẵn sẽ đẻ ra dữ liệu không nằm trong danh mục nào.
   *
   * Khai sê-ri không đưa sê-ri vào kho (T8-11): `warehouseCode` trong request bị
   * bỏ qua, sê-ri ở trạng thái chưa vào sổ kho cho tới khi có chứng từ nhập.
   */
  async registerSerials(
    actor: InventoryActor,
    input: RegisterSerialsRequest,
  ): Promise<{ added: number; total: number }> {
    this.requireManager(actor);

    const materialCode = input?.materialCode?.trim().toUpperCase();
    if (!materialCode) throw new InventoryError('VALIDATION', 'Thiếu mã vật tư.');
    const material = await this.store.material.findAnyByCode(actor.tenantId, materialCode);
    if (!material) throw new MaterialNotFoundError(materialCode);
    if (material.kind === 'SERVICE') throw new ServiceMaterialNotStockedError(materialCode);
    // Lô và serial loại trừ nhau: mặt hàng đã theo lô thì đổi cách theo dõi trước, không khai serial lẫn vào.
    if (resolveTrackingMode(material) === 'LOT') {
      throw new InventoryError(
        'VALIDATION',
        `Mã ${materialCode} đang theo dõi theo lô nên không khai serial. Hãy đổi cách theo dõi của mặt hàng trước.`,
      );
    }
    // Khai serial bật cờ theo dõi serial: chặn trước khi ghi gì nếu tồn chưa có serial (Q3-1).
    if (!material.isSerialized) await this.assertSerializable(actor, material.code);

    // Bỏ trùng và bỏ rỗng ngay: dán một cột từ Excel gần như luôn kéo theo dòng
    // trắng, và hai dòng giống nhau thì chỉ là một cá thể.
    const serials = [
      ...new Set((input.serialNumbers ?? []).map((value) => value.trim()).filter(Boolean)),
    ];
    if (serials.length === 0) {
      throw new InventoryError('VALIDATION', 'Chưa nhập số sê-ri nào.');
    }

    const states = (await this.getSettings(actor))['catalog.asset'].value.usageStates;
    const added = await this.store.serial.register(
      actor.tenantId,
      materialCode,
      serials,
      input.currentStatus?.trim() || 'OPERATING',
      input.locationType?.trim() || states[0] || '',
    );

    // Khai sê-ri CHÍNH LÀ tuyên bố mã này theo dõi theo cá thể. Không bật cờ thì
    // khối "Cá thể theo sê-ri" không hiện, và người vừa nhập xong tưởng dữ liệu
    // rơi mất.
    await this.store.material.update(actor.tenantId, materialCode, { isSerialized: true });

    const total = (await this.store.serial.listByMaterial(actor.tenantId, materialCode)).length;
    return { added, total };
  }

  /** Mức phủ serial theo kho của một mã: tồn, đã gắn serial, còn thiếu. */
  async serialCoverage(actor: InventoryActor, materialCode: string): Promise<SerialCoverage[]> {
    const code = materialCode?.trim().toUpperCase();
    if (!code) throw new InventoryError('VALIDATION', 'Thiếu mã vật tư.');
    if (!this.traceability) return [];
    return this.traceability.serialCoverage(actor.tenantId, code);
  }

  /**
   * Bật theo dõi serial cho mặt hàng đang theo dõi thông thường, kèm serial cho toàn bộ tồn hiện có ở mọi kho
   * trong một thao tác (ISS-BE-005: tồn và serial Trong kho phải khớp từng kho). Đây là đường duy nhất đổi
   * NONE sang SERIAL khi mặt hàng đã có lịch sử; `updateMaterial` vẫn chặn vì dấu vết tồn, bút toán.
   */
  async enableSerialTracking(
    actor: InventoryActor,
    input: EnableSerialTrackingRequest,
  ): Promise<EnableSerialTrackingResult> {
    this.requireManager(actor);
    if (!this.traceability) throw new InventoryError('VALIDATION', 'Chưa cấu hình truy vết.');
    const materialCode = input?.materialCode?.trim().toUpperCase();
    if (!materialCode) throw new InventoryError('VALIDATION', 'Thiếu mã vật tư.');
    const assignments = (input.assignments ?? []).map((item) => ({
      warehouseCode: item?.warehouseCode?.trim() ?? '',
      serials: (item?.serialNumbers ?? []).map((value) => value.trim()).filter(Boolean),
    }));
    const warehouseCodes = assignments.map((item) => item.warehouseCode);
    if (warehouseCodes.some((code) => !code)) throw new InventoryError('VALIDATION', 'Thiếu kho.');
    if (new Set(warehouseCodes).size !== warehouseCodes.length) {
      throw new InventoryError('VALIDATION', 'Mỗi kho chỉ khai một lần.');
    }
    if (assignments.some((item) => item.serials.some((value) => value.length > 100))) {
      throw new InventoryError('VALIDATION', 'Số serial dài tối đa 100 ký tự.');
    }
    const states = (await this.getSettings(actor))['catalog.asset'].value.usageStates;
    return this.traceability.enableSerialTracking(actor.tenantId, {
      materialCode,
      assignments: assignments.filter((item) => item.serials.length > 0),
      actorId: actor.userId,
      reason: input.reason,
      defaultStatus: 'OPERATING',
      defaultLocationType: states[0] || '',
    });
  }

  /**
   * Gắn số serial cho hàng ĐÃ có trong tồn của một kho (nhập qua API, tồn đầu kỳ).
   * Không đổi số lượng tồn; số serial không vượt phần chưa gắn. Hàng mới vào kho vẫn
   * đi qua phiếu nhập.
   */
  async assignSerialsToStock(
    actor: InventoryActor,
    input: AssignSerialsRequest,
  ): Promise<AssignSerialsResult> {
    this.requireManager(actor);
    if (!this.traceability) throw new InventoryError('VALIDATION', 'Chưa cấu hình truy vết.');
    const materialCode = input?.materialCode?.trim().toUpperCase();
    const warehouseCode = input?.warehouseCode?.trim();
    if (!materialCode) throw new InventoryError('VALIDATION', 'Thiếu mã vật tư.');
    if (!warehouseCode) throw new InventoryError('VALIDATION', 'Thiếu kho.');
    const serials = [
      ...new Set((input.serialNumbers ?? []).map((value) => value.trim()).filter(Boolean)),
    ];
    if (serials.length === 0) throw new InventoryError('VALIDATION', 'Chưa nhập số serial nào.');
    if (serials.some((value) => value.length > 100)) {
      throw new InventoryError('VALIDATION', 'Số serial dài tối đa 100 ký tự.');
    }
    const states = (await this.getSettings(actor))['catalog.asset'].value.usageStates;
    return this.traceability.assignSerialsToStock(actor.tenantId, {
      materialCode,
      warehouseCode,
      serials,
      actorId: actor.userId,
      defaultStatus: 'OPERATING',
      defaultLocationType: states[0] || '',
    });
  }

  /**
   * Chặn bật theo dõi serial khi đang có tồn mà số serial Trong kho không khớp tồn
   * ở từng kho (ISS-BE-005, Q3-1): bật lên thì tồn và serial lệch nhau ngay, mọi
   * phiếu xuất sau đó bị chặn vì thiếu serial.
   */
  private async assertSerializable(actor: InventoryActor, code: string): Promise<void> {
    const gaps = await this.store.material.unserializedStock(actor.tenantId, code);
    if (gaps.length === 0) return;
    const detail = gaps
      .map((gap) => `kho ${gap.warehouseCode} tồn ${gap.onHand}, ${gap.inStockSerials} serial Trong kho`)
      .join('; ');
    throw new InventoryError(
      'SERIALIZATION_STOCK_MISMATCH',
      `Vật tư đang có tồn chưa có serial (${detail}). Dùng chức năng Bật theo dõi serial ở thẻ kho của mặt hàng để khai đủ serial cho từng kho trong một lần.`,
      409,
    );
  }

  async updateSerial(
    actor: InventoryActor,
    materialCode: string,
    serialNumber: string,
    patch: UpdateSerialRequest,
  ): Promise<SerialTracking> {
    this.requireManager(actor);
    const updated = await this.store.serial.update(
      actor.tenantId,
      materialCode.trim().toUpperCase(),
      serialNumber.trim(),
      {
        currentStatus: patch?.currentStatus?.trim() || undefined,
        locationType: patch?.locationType?.trim() || undefined,
        internalCode: patch?.internalCode?.trim() || undefined,
        newSerialNumber: patch?.serialNumber?.trim() || undefined,
      },
    );
    if (!updated) {
      throw new InventoryError('NOT_FOUND', `Không tìm thấy sê-ri ${serialNumber}.`, 404);
    }
    return updated;
  }

  /** Xoá serial mới khai mà chưa phát sinh; đã phát sinh thì 409 và gợi ý chứng từ đảo. */
  async deleteSerial(actor: InventoryActor, materialCode: string, serialNumber: string): Promise<{ deleted: true }> {
    this.requireManager(actor);
    const outcome = await this.store.serial.remove(
      actor.tenantId,
      materialCode.trim().toUpperCase(),
      serialNumber.trim(),
    );
    if (outcome === 'not_found') {
      throw new InventoryError('NOT_FOUND', `Không tìm thấy sê-ri ${serialNumber}.`, 404);
    }
    if (outcome === 'in_use') {
      throw new InventoryError(
        'SERIAL_IN_USE',
        `Serial ${serialNumber} đã phát sinh (vào kho, có lịch sử hoặc nằm trên chứng từ) nên không xoá. Sai thì dùng chứng từ đảo hoặc điều chỉnh.`,
        409,
      );
    }
    return { deleted: true };
  }

  /**
   * Inbound movement — positive ledger quantity.
   *
   * Từ T1-06 ghi qua chứng từ kho một dòng (nhập theo đơn mua), tạo và ghi sổ
   * trong cùng một transaction, nên bút toán mới có `document_id`. Request và
   * response giữ nguyên; import tồn đầu kỳ cũng đi đường này.
   */
  async receiveStock(
    actor: InventoryActor,
    input: {
      warehouseCode: string;
      materialCode: string;
      quantity: number;
      unitCost?: number;
      referenceType?: string;
      referenceId?: string;
      note?: string;
      lot?: StockDocumentLotInput;
      /** Serial nhận vào cùng phiếu, số phần tử bằng số lượng (T8-11). */
      serials?: readonly string[];
      counterparty?: MovementCounterparty;
    },
    /**
     * Nguồn miễn duyệt; chỉ bên gọi trong tiến trình (nhập dữ liệu ban đầu) khai,
     * không bao giờ lấy từ thân request.
     */
    trusted: { readonly origin?: 'opening_balance' } = {},
  ): Promise<InventoryTransaction | PendingStockMovement> {
    this.requireStockWriter(actor);
    this.requirePositive(input.quantity);
    const normalizedLot = normalizeLotInput(input.lot, 'IN');
    const lot = normalizedLot?.supplier
      ? { ...normalizedLot, supplier: await this.resolveSupplierName(actor, normalizedLot.supplier) }
      : normalizedLot;
    // Đường cũ ghi thẳng qua store, không qua chuẩn hoá dòng của StockDocumentService:
    // kiểm số serial bằng số lượng ở đây.
    const serials = normalizeLineSerials(input.serials, input.quantity, 1);
    if (serials && lot) {
      throw new InventoryError('VALIDATION', 'Dòng 1: một dòng chỉ ghi lô hoặc serial, không ghi cả hai.');
    }
    await this.requireSerialsForTracked(actor, [{ ...input, serials }]);
    const posted = await this.postLegacyDocument(actor, {
      docType: 'RECEIPT_PURCHASE',
      warehouseCode: input.warehouseCode,
      sourceType: input.referenceType,
      sourceId: input.referenceId,
      note: input.note,
      createdBy: actor.userId,
      lines: [
        {
          materialCode: input.materialCode,
          quantity: input.quantity,
          direction: 'IN',
          unitCost: input.unitCost ?? 0,
          lot,
          serials,
        },
      ],
    }, { counterparty: await this.normalizeCounterpartyChecked(actor, input.counterparty), origin: trusted.origin });
    return legacyResult(posted);
  }

  /**
   * Outbound movement — stored as a negative ledger quantity.
   *
   * Ghi qua chứng từ xuất một dòng. Khác trước: kiểm theo tồn khả dụng (tồn trừ
   * phần đã giữ) thay vì tồn thực tế, để xuất tự do không lấy hàng đã giữ cho
   * người khác (T1-09). Lỗi vẫn là 400 INSUFFICIENT_STOCK như cũ.
   */
  async issueStock(
    actor: InventoryActor,
    input: {
      warehouseCode: string;
      materialCode: string;
      quantity: number;
      referenceType?: string;
      referenceId?: string;
      note?: string;
      lots?: readonly LotAllocationInput[];
      /** Serial xuất, số phần tử bằng số lượng; bắt buộc với hàng theo serial (ISS-BE-005). */
      serials?: readonly string[];
      counterparty?: MovementCounterparty;
    },
  ): Promise<InventoryTransaction | PendingStockMovement> {
    this.requireStockWriter(actor);
    this.requirePositive(input.quantity);
    const lines = await this.outboundLines(actor, input);
    // Phân bổ nhiều lô thành nhiều dòng của cùng một chứng từ; response giữ bút
    // toán của dòng đầu như trước.
    const posted = await this.postLegacyDocument(actor, {
      docType: 'ISSUE_PROJECT',
      warehouseCode: input.warehouseCode,
      sourceType: input.referenceType,
      sourceId: input.referenceId,
      note: input.note,
      createdBy: actor.userId,
      lines,
    }, { counterparty: await this.normalizeCounterpartyChecked(actor, input.counterparty) });
    return legacyResult(posted);
  }

  /**
   * Hai bút toán EXPORT ở kho nguồn và IMPORT ở kho đích (vế nhập tham chiếu vế
   * xuất), cùng một chứng từ TRANSFER và cùng một transaction: vế nhập lỗi thì
   * vế xuất cũng không còn.
   */
  async transferStock(
    actor: InventoryActor,
    input: TransferInput,
  ): Promise<{ out: InventoryTransaction; in: InventoryTransaction }> {
    const {
      transactions: [out, inbound],
    } = await this.createTransferDocument(actor, input, 'internal_transfer');
    return { out, in: inbound };
  }

  /**
   * Chuyển kho một dòng do người dùng lập (`POST /v1/transfers`): chứng từ TRANSFER phải qua người duyệt (2026-12-30),
   * nên chỉ tạo và gửi duyệt, trả chứng từ Chờ duyệt với `transactions: []`. Tồn và sổ cái chỉ đổi khi duyệt (duyệt là
   * ghi sổ luôn). Không tenant nào áp dụng duyệt thì `documents.approval` cho ghi sổ ngay như trước.
   */
  async requestTransfer(actor: InventoryActor, input: TransferInput): Promise<PostedStockDocument> {
    return this.createTransferDocument(actor, input, undefined);
  }

  private async createTransferDocument(
    actor: InventoryActor,
    input: TransferInput,
    origin: 'internal_transfer' | undefined,
  ): Promise<PostedStockDocument> {
    this.requireStockWriter(actor);
    this.requirePositive(input.quantity);
    if (input.fromWarehouseCode === input.toWarehouseCode) {
      throw new InvalidReservationError('Kho nguồn và kho đích phải khác nhau.');
    }
    const lines = await this.outboundLines(actor, input);

    return this.postLegacyDocument(
      actor,
      {
        docType: 'TRANSFER',
        warehouseCode: input.fromWarehouseCode,
        targetWarehouseCode: input.toWarehouseCode,
        note: input.note,
        createdBy: actor.userId,
        lines,
      },
      origin ? { origin } : undefined,
    );
  }

  /**
   * Phiếu nhập khác hoặc xuất khác nhiều dòng. Là chứng từ phải duyệt nên chỉ
   * tạo và gửi duyệt (ISS-BE-006): trả chứng từ Chờ duyệt, `transactions: []`;
   * người duyệt duyệt rồi ghi sổ trên màn Chứng từ kho, lúc đó ghi nguyên tử
   * (một dòng thiếu tồn thì không dòng nào được ghi).
   */
  async recordMovementLines(
    actor: InventoryActor,
    input: {
      kind: 'receipt' | 'issue';
      /**
       * Loại chứng từ. Bỏ trống: nhập khác / xuất khác. Màn Xuất/nhập kho khai `RECEIPT_PURCHASE` (nhập mua hàng) hoặc
       * `ISSUE_PROJECT` (xuất cho dự án) để nhiều vật tư của một lần thao tác nằm trên MỘT chứng từ như đường một dòng cũ.
       */
      docType?: 'RECEIPT_PURCHASE' | 'ISSUE_PROJECT';
      /** Nơi nhập đến từ / nơi xuất đi đến, áp cho mọi dòng của phiếu. */
      counterparty?: MovementCounterparty;
      lines: readonly {
        warehouseCode: string;
        materialCode: string;
        quantity: number;
        unitCost?: number;
        note?: string;
        /** Serial của dòng, số phần tử bằng số lượng; bắt buộc với hàng theo serial (ISS-BE-005). */
        serials?: readonly string[];
        /** Lô nhận vào (phiếu nhập): tạo lô mới hoặc cộng vào lô cùng số lô. Một dòng chỉ ghi lô hoặc serial. */
        lot?: StockDocumentLotInput;
        /** Phân bổ lô khi xuất (phiếu xuất): tách thành nhiều dòng cùng một chứng từ. */
        lots?: readonly LotAllocationInput[];
      }[];
    },
  ): Promise<PostedStockDocument> {
    this.requireStockWriter(actor);
    if (!input?.lines?.length) {
      throw new InventoryError('VALIDATION', 'Phiếu phải có ít nhất một dòng.');
    }
    if (input.kind !== 'receipt' && input.kind !== 'issue') {
      throw new InventoryError('VALIDATION', 'Loại phiếu không hợp lệ.');
    }
    const docType =
      input.docType ?? (input.kind === 'receipt' ? ('RECEIPT_OTHER' as const) : ('ISSUE_OTHER' as const));
    const allowed =
      input.kind === 'receipt' ? ['RECEIPT_OTHER', 'RECEIPT_PURCHASE'] : ['ISSUE_OTHER', 'ISSUE_PROJECT'];
    if (!allowed.includes(docType)) {
      throw new InventoryError('VALIDATION', 'Loại chứng từ không khớp với loại phiếu.');
    }
    for (const line of input.lines) this.requirePositive(line.quantity);
    // Một phiếu một kho. Nạp nhiều kho một lần đi đường nhập Excel hàng loạt, không phải phiếu.
    const warehouses = new Set(input.lines.map((line) => line.warehouseCode?.trim().toUpperCase()));
    if (warehouses.size > 1) {
      throw new InventoryError('VALIDATION', 'Một phiếu chỉ được thực hiện trong một kho.');
    }
    const counterparty = await this.normalizeCounterpartyChecked(actor, input.counterparty);
    const receipt = input.kind === 'receipt';
    const withSerials = input.lines.map((line, index) => ({
      ...line,
      serials: normalizeLineSerials(line.serials, line.quantity, index + 1),
    }));
    for (const [index, line] of withSerials.entries()) {
      if (line.serials && (line.lot || line.lots?.length)) {
        throw new InventoryError('VALIDATION', `Dòng ${index + 1}: một dòng chỉ ghi lô hoặc serial, không ghi cả hai.`);
      }
    }
    assertSerialsUniqueAcrossLines(withSerials);
    // Một dòng hàng serial thiếu serial thì 400 ngay, không tạo chứng từ nào.
    await this.requireSerialsForTracked(actor, withSerials);
    // Chứng từ chỉ có một ghi chú chung: gộp ghi chú các dòng, bỏ trùng.
    const note = [...new Set(input.lines.map((line) => line.note?.trim()).filter(Boolean))].join(' ; ');
    return this.postLegacyDocument(
      actor,
      {
        docType,
        warehouseCode: input.lines[0].warehouseCode,
        note: note || undefined,
        createdBy: actor.userId,
        lines: await this.movementDocumentLines(actor, receipt, withSerials),
      },
      { counterparty },
    );
  }

  /** Dòng chứng từ của phiếu nhiều dòng: nhập mang lô/serial, xuất tách theo phân bổ lô như đường một dòng cũ. */
  private async movementDocumentLines(
    actor: InventoryActor,
    receipt: boolean,
    lines: readonly {
      materialCode: string;
      quantity: number;
      unitCost?: number;
      serials?: readonly string[];
      lot?: StockDocumentLotInput;
      lots?: readonly LotAllocationInput[];
    }[],
  ): Promise<StockDocumentLineDraft[]> {
    const drafts: StockDocumentLineDraft[] = [];
    for (const line of lines) {
      if (receipt) {
        const normalizedLot = normalizeLotInput(line.lot, 'IN');
        const lot = normalizedLot?.supplier
          ? { ...normalizedLot, supplier: await this.resolveSupplierName(actor, normalizedLot.supplier) }
          : normalizedLot;
        drafts.push({
          materialCode: line.materialCode,
          quantity: line.quantity,
          direction: 'IN',
          unitCost: line.unitCost ?? 0,
          ...(line.serials ? { serials: line.serials } : {}),
          ...(lot ? { lot } : {}),
        });
      } else if (line.serials) {
        drafts.push({ materialCode: line.materialCode, quantity: line.quantity, direction: 'OUT', unitCost: 0, serials: line.serials });
      } else {
        for (const part of splitByLots(line.quantity, line.lots)) {
          drafts.push({
            materialCode: line.materialCode,
            quantity: part.quantity,
            direction: 'OUT',
            unitCost: 0,
            ...(part.lotNo ? { lot: { lotNo: part.lotNo } } : {}),
          });
        }
      }
    }
    return drafts;
  }

  /**
   * Đổi chữ nhà cung cấp người dùng nhập thành tên chuẩn của danh mục.
   *
   * Không đọc cấu hình khi chữ trống. `current` là giá trị đang lưu: sửa bản ghi cũ mà không đụng tới nhà
   * cung cấp (hoặc gửi lại đúng giá trị cũ chữ tự do) thì không bị chặn chỉ vì giá trị cũ ngoài danh mục.
   */
  private async resolveSupplierName(
    actor: InventoryActor,
    raw: string | undefined,
    loadPolicy?: () => Promise<SupplierPolicy>,
    current?: string | null,
  ): Promise<string | undefined> {
    if (!hasSupplier(raw)) return undefined;
    const policy = await (loadPolicy ?? memoizedSupplierPolicy(this.store.settings, actor.tenantId))();
    if (current && policy.sameSupplier(raw, current)) return raw?.trim();
    return policy.resolve(raw);
  }

  /** Nhà cung cấp của phiếu nhập (nhập mua theo hồ sơ Quy trình): chuẩn hoá và kiểm tên theo danh mục nhà cung cấp. */
  async supplierCounterparty(
    actor: InventoryActor,
    input: { name: string; address?: string; documentNumber?: string },
  ): Promise<MovementCounterparty | undefined> {
    return this.normalizeCounterpartyChecked(actor, { type: 'SUPPLIER', ...input });
  }

  /** Như `normalizeCounterparty`, và với loại nhà cung cấp thì kiểm tên theo danh mục. */
  private async normalizeCounterpartyChecked(
    actor: InventoryActor,
    counterparty: MovementCounterparty | undefined,
  ): Promise<MovementCounterparty | undefined> {
    const normalized = this.normalizeCounterparty(counterparty);
    if (normalized?.type !== 'SUPPLIER') return normalized;
    const name = await this.resolveSupplierName(actor, normalized.name);
    return name === undefined ? normalized : { ...normalized, name };
  }

  /**
   * Dòng xuất của đường xuất, chuyển nhanh: có serial thì một dòng mang đủ serial
   * (không trộn với lô); không thì tách theo lô như trước. Hàng theo serial thiếu
   * serial thì 400 SERIALS_REQUIRED trước khi tạo chứng từ (ISS-BE-005).
   */
  private async outboundLines(
    actor: InventoryActor,
    input: {
      materialCode: string;
      quantity: number;
      lots?: readonly LotAllocationInput[];
      serials?: readonly string[];
    },
  ): Promise<StockDocumentLineDraft[]> {
    const serials = normalizeLineSerials(input.serials, input.quantity, 1);
    if (serials && input.lots?.length) {
      throw new InventoryError('VALIDATION', 'Dòng 1: một dòng chỉ ghi lô hoặc serial, không ghi cả hai.');
    }
    await this.requireSerialsForTracked(actor, [{ ...input, serials }]);
    if (serials) {
      return [{ materialCode: input.materialCode, quantity: input.quantity, direction: 'OUT', unitCost: 0, serials }];
    }
    return splitByLots(input.quantity, input.lots).map((part) => ({
      materialCode: input.materialCode,
      quantity: part.quantity,
      direction: 'OUT' as const,
      unitCost: 0,
      lot: part.lotNo ? { lotNo: part.lotNo } : undefined,
    }));
  }

  /**
   * Mặt hàng theo serial: số lượng nguyên và đủ serial, báo sớm 400 SERIALS_REQUIRED
   * tiếng Việt trước khi tạo chứng từ (ISS-BE-005). Store vẫn kiểm lại lúc ghi sổ.
   */
  private async requireSerialsForTracked(
    actor: InventoryActor,
    lines: readonly { materialCode: string; quantity: number; serials?: readonly string[] }[],
  ): Promise<void> {
    const tracked = new Map<string, boolean>();
    for (const [index, line] of lines.entries()) {
      const code = line.materialCode?.trim();
      if (!code) continue;
      if (!tracked.has(code)) {
        const material = await this.store.material.findAnyByCode(actor.tenantId, code);
        tracked.set(code, material?.isSerialized === true);
      }
      if (!tracked.get(code)) continue;
      assertSerializedLine(
        { lineNo: index + 1, materialCode: code, quantity: line.quantity },
        line.serials?.length ?? 0,
        'request',
      );
    }
  }

  /**
   * Chuẩn hoá nơi nhập/xuất do client gửi. Không gửi gì thì để trống: các caller cũ
   * (quy trình, bảo trì) chưa khai báo thông tin này. Loại WAREHOUSE do chuyển kho
   * tự gán, client không được tự khai vì nó phải đi kèm id kho đối ứng.
   */
  private normalizeCounterparty(
    counterparty: MovementCounterparty | undefined,
  ): MovementCounterparty | undefined {
    if (!counterparty) return undefined;
    if (
      !MOVEMENT_COUNTERPARTY_TYPES.includes(counterparty.type) ||
      counterparty.type === 'WAREHOUSE'
    ) {
      throw new InventoryError('VALIDATION', 'Loại nơi nhập/xuất không hợp lệ.');
    }
    const name = counterparty.name?.trim();
    if (!name) throw new InventoryError('VALIDATION', 'Phải nhập tên nơi nhập/xuất.');
    if (name.length > 255) {
      throw new InventoryError('VALIDATION', 'Tên nơi nhập/xuất tối đa 255 ký tự.');
    }
    const documentNumber = counterparty.documentNumber?.trim() || undefined;
    if (documentNumber && documentNumber.length > 100) {
      throw new InventoryError('VALIDATION', 'Số chứng từ tối đa 100 ký tự.');
    }
    return {
      type: counterparty.type,
      name,
      address: counterparty.address?.trim() || undefined,
      documentNumber,
    };
  }

  /**
   * Tạo và ghi sổ chứng từ cho đường API cũ. Chứng từ phải duyệt (nhập khác, xuất
   * khác, nhập mua hoặc xuất dự án không nguồn) mà không có nguồn miễn thì store
   * chỉ tạo và gửi duyệt, trả `transactions: []` (ISS-BE-006). Lỗi thiếu tồn đổi
   * về `InsufficientStockError` (400) để màn Kho cũ nhận đúng mã.
   */
  private async postLegacyDocument(
    actor: InventoryActor,
    input: NewStockDocumentInput,
    options?: PostOptions,
  ): Promise<PostedStockDocument> {
    try {
      const stored = await this.store.settings.get(actor.tenantId, 'documents.approval');
      const policy = stored ? normalizeInventorySetting('documents.approval', stored.value) : undefined;
      const approvalWaivedFor = policy
        ? (docType: StockDocumentType) => approvalModeFor(policy, docType) === 'NOT_APPLICABLE'
        : undefined;
      const merged = approvalWaivedFor ? { ...options, approvalWaivedFor } : options;
      return merged
        ? await this.documents.createAndPost(actor.tenantId, input, actor.userId, merged)
        : await this.documents.createAndPost(actor.tenantId, input, actor.userId);
    } catch (error) {
      if (error instanceof InsufficientAvailableStockError) {
        throw new InsufficientStockError(
          error.materialCode,
          error.requested,
          error.available,
          error.warehouseCode,
        );
      }
      throw error;
    }
  }

  /**
   * Giữ hàng nhiều dòng, tất cả hoặc không (Q4), có khoá chống lặp (T1-11).
   *
   * Gọi lại cùng `idempotencyKey` và cùng nội dung trả giữ hàng đã tạo (trạng thái
   * hiện tại của nó), không giữ thêm; khác nội dung thì 409. Kiểm hạn ở tương lai
   * chỉ khi tạo mới, để lần thử lại muộn vẫn nhận được kết quả lần đầu.
   */
  async createStockReservation(
    actor: InventoryActor,
    request: CreateStockReservationRequest,
  ): Promise<Reservation> {
    this.requireStockWriter(actor);
    const normalized = normalizeReservationRequest(request);
    const requestHash = reservationRequestHash(normalized);

    if (normalized.idempotencyKey) {
      const existing = await this.store.reservation.findByIdempotencyKey(
        actor.tenantId,
        normalized.idempotencyKey,
      );
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new IdempotencyKeyConflictError(normalized.idempotencyKey);
        }
        return existing.reservation;
      }
    }
    assertExpiryInFuture(normalized.expiresAt, new Date());

    return this.store.reservation.create(actor.tenantId, {
      referenceType: normalized.referenceType,
      referenceId: normalized.referenceId,
      sourceType: normalized.sourceType,
      sourceId: normalized.sourceId,
      idempotencyKey: normalized.idempotencyKey,
      requestHash,
      expiresAt: normalized.expiresAt,
      createdBy: actor.userId,
      items: normalized.lines.map((line) => ({
        warehouseCode: line.warehouseCode,
        materialCode: line.materialCode,
        quantityReserved: line.quantity,
      })),
    });
  }

  /**
   * Nhả phần chưa xuất, trả về khả dụng. Idempotent theo trạng thái: giữ hàng đã
   * đóng (huỷ, hết hạn, xuất đủ) thì trả nguyên trạng, không trừ thêm — đủ cho bên
   * gọi thử lại mà không cần khoá chống lặp riêng.
   */
  async releaseReservation(actor: InventoryActor, code: string): Promise<Reservation> {
    this.requireStockWriter(actor);
    const released = await this.store.reservation.release(actor.tenantId, code, actor.userId);
    if (!released) {
      throw new InvalidReservationError(`Không tìm thấy phiếu giữ vật tư ${code}.`);
    }
    return released;
  }

  async getReservation(actor: InventoryActor, code: string): Promise<Reservation> {
    const reservation = await this.store.reservation.findByCode(actor.tenantId, code);
    if (!reservation) {
      throw new InvalidReservationError(`Không tìm thấy phiếu giữ vật tư ${code}.`);
    }
    return reservation;
  }

  findReservationsByReference(
    actor: InventoryActor,
    referenceType: string,
    referenceId: string,
  ): Promise<Reservation[]> {
    return this.store.reservation.findByReference(actor.tenantId, referenceType, referenceId);
  }

  /**
   * Tổng tồn khả dụng của một vật tư trên toàn bộ kho, kèm chi tiết từng kho.
   *
   * Quy trình gọi lúc chạy để biết bước có đủ vật tư không. Cộng dồn ở đây thay
   * vì bắt bên gọi lặp qua từng kho — số kho là chuyện nội bộ của Kho.
   */
  async getAvailability(
    actor: InventoryActor,
    materialCode: string,
  ): Promise<{
    materialCode: string;
    materialName: string;
    unit: string;
    available: number;
    byWarehouse: { warehouseCode: string; available: number }[];
  }> {
    const material = await this.getMaterial(actor, materialCode);
    const warehouses = await this.store.warehouse.list(actor.tenantId);

    const byWarehouse: { warehouseCode: string; available: number }[] = [];
    for (const warehouse of warehouses) {
      const row = await this.store.inventory.findByMaterialAndWarehouse(
        actor.tenantId,
        material.code,
        warehouse.code,
      );
      if (row) byWarehouse.push({ warehouseCode: warehouse.code, available: row.available });
    }

    return {
      materialCode: material.code,
      materialName: material.name,
      unit: material.unit,
      available: byWarehouse.reduce((sum, item) => sum + item.available, 0),
      byWarehouse,
    };
  }

  // ==========================================================================
  // Danh mục vật tư — thêm / sửa / ngừng hoạt động
  // ==========================================================================

  async createMaterial(actor: InventoryActor, input: CreateMaterialRequest): Promise<Material> {
    return this.createMaterialRecord(actor, input, actor.displayName);
  }

  /**
   * Nhập hàng hóa, dịch vụ từ hệ cũ theo lô. Mỗi dòng đi qua đúng các kiểm tra của tạo thường; dòng lỗi được báo
   * theo số dòng trong tệp và không chặn các dòng còn lại. Người tạo và ngày tạo lấy từ tệp (người tạo trống là
   * không ghi, để xử lý sau), không lấy người đang nhập.
   */
  async importMaterials(
    actor: InventoryActor,
    request: ImportMaterialsRequest,
  ): Promise<ImportMaterialsResult> {
    this.requireManager(actor);
    const rows = request?.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new InventoryError('VALIDATION', 'Không có dòng nào để nhập.');
    }
    if (rows.length > MAX_IMPORT_MATERIALS) {
      throw new InventoryError('VALIDATION', `Mỗi lần nhập tối đa ${MAX_IMPORT_MATERIALS} dòng.`);
    }
    const policy = request.onConflict ?? 'FAIL';
    if (policy !== 'FAIL' && policy !== 'SKIP' && policy !== 'UPDATE') {
      throw new InventoryError('VALIDATION', 'Cách xử lý mã trùng không hợp lệ.');
    }
    // Đọc danh mục nhà cung cấp một lần cho cả tệp, không mỗi dòng một lần.
    const loadPolicy = memoizedSupplierPolicy(this.store.settings, actor.tenantId);
    // Dòng không có mã được cấp mã tự động; một bộ đếm cho cả tệp để không đọc lại danh sách mã mỗi dòng.
    const codes = new MaterialCodeAllocator(this.store, actor.tenantId);
    const failures: ImportFailure[] = [];
    const skipped: { line: number; message: string }[] = [];
    let created = 0;
    let updated = 0;
    for (const row of rows) {
      try {
        const createdAt = row.createdAt?.trim();
        if (createdAt && Number.isNaN(Date.parse(createdAt))) {
          throw new InventoryError('VALIDATION', 'Ngày tạo không hợp lệ.');
        }
        const createdBy = row.createdBy?.trim();
        if (createdBy && createdBy.length > 255) {
          throw new InventoryError('VALIDATION', 'Tên người tạo quá dài.');
        }
        const history = { createdAt: createdAt || undefined, isActive: row.isActive };
        const code = row.code?.trim().toUpperCase();
        const existing =
          policy === 'FAIL' || !code ? null : await this.store.material.findAnyByCode(actor.tenantId, code);
        if (existing && policy === 'SKIP') {
          skipped.push({ line: row.line, message: `Mã ${code} đã có, giữ bản cũ.` });
        } else if (existing) {
          // Cập nhật: chỉ ghi các ô có giá trị trong tệp, ô trống không xoá dữ liệu đang có.
          if (existing.isActive === false) {
            skipped.push({ line: row.line, message: `Mã ${code} đã ngừng dùng, không cập nhật.` });
          } else {
            requireTradeFields(row);
            await this.updateMaterialRecord(
              actor,
              code,
              importPatch(row),
              { createdBy: createdBy || undefined, createdAt: createdAt || undefined },
              loadPolicy,
            );
            updated += 1;
          }
        } else {
          await this.createMaterialRecord(actor, row, createdBy || undefined, history, loadPolicy, codes);
          created += 1;
        }
      } catch (error) {
        // Lỗi ngoài dự kiến của một dòng (vd. trùng mã do hai lần nhập chạy cùng lúc) không được làm hỏng cả lô.
        // 23505: hai lần nhập chạy cùng lúc cùng tạo một mã; báo là trùng mã thay vì lỗi chung.
        const rowCode = row.code?.trim().toUpperCase() ?? '';
        const duplicate =
          (error as { code?: string } | null)?.code === '23505' ||
          (error instanceof InventoryError && error.message === duplicateMaterialCodeMessage(rowCode));
        failures.push({
          line: row.line,
          message:
            error instanceof InventoryError
              ? error.message
              : duplicate
                ? duplicateMaterialCodeMessage(rowCode)
                : 'Không tạo được mặt hàng này.',
          ...(duplicate ? { duplicate: true } : {}),
        });
      }
    }
    return { created, updated, skipped, failures };
  }

  private async createMaterialRecord(
    actor: InventoryActor,
    input: CreateMaterialRequest,
    createdBy: string | undefined,
    history?: { createdAt?: string; isActive?: boolean },
    loadPolicy?: () => Promise<SupplierPolicy>,
    codes?: MaterialCodeAllocator,
  ): Promise<Material> {
    this.requireValidYear(input.manufactureYear);
    this.requirePurchasePrice(input.purchasePrice);
    requireTradeFields(input);
    requireMaterialTextLengths(input);
    this.requireManager(actor);
    this.requireCostWrite(actor, input.purchasePrice);
    // Để trống thì Kho cấp mã theo quy tắc ở Cài đặt; gõ tay thì dùng đúng mã gõ.
    const manualCode = input.code?.trim().toUpperCase() || undefined;
    if (manualCode && manualCode.length > MATERIAL_CODE_MAX_LENGTH) {
      throw new InventoryError('VALIDATION', `Mã tối đa ${MATERIAL_CODE_MAX_LENGTH} ký tự.`);
    }
    if (!input.name?.trim()) throw new InventoryError('VALIDATION', 'Tên vật tư không được để trống.');
    if (!input.unit?.trim()) throw new InventoryError('VALIDATION', 'Đơn vị tính không được để trống.');
    const kind = requireMaterialKind(input.kind) ?? 'STOCK';
    this.requireStockBounds(input.minStock, input.maxStock, kind !== 'SERVICE');
    requireWarrantyMonths(input.warrantyMonths);
    if (kind === 'SERVICE' && input.isSerialized) {
      throw new InventoryError('VALIDATION', 'Mặt hàng dịch vụ không theo dõi serial.');
    }
    const tracking = resolveCreateTracking(input, kind);

    const supplier = await this.resolveSupplierName(actor, input.supplier, loadPolicy);
    const allocator = codes ?? new MaterialCodeAllocator(this.store, actor.tenantId);
    const group = kind === 'SERVICE' ? 'SERVICE' : 'GOODS';
    for (let attempt = 0; ; attempt += 1) {
      const code = manualCode ?? (await allocator.next(group));
      // Kiểm cả vật tư đã ngừng hoạt động: mã vẫn chiếm chỗ, và tạo trùng sẽ vỡ
      // ràng buộc UNIQUE với thông báo khó hiểu của Postgres.
      if (await this.store.material.findAnyByCode(actor.tenantId, code)) {
        // Mã tự cấp bị chiếm (gõ tay ở nơi khác vừa trùng mẫu): lấy số kế tiếp.
        if (manualCode || attempt >= MAX_AUTO_CODE_ATTEMPTS) {
          throw new InventoryError('VALIDATION', duplicateMaterialCodeMessage(code));
        }
        continue;
      }
      try {
        return await this.store.material.create(
          actor.tenantId,
          {
            ...input,
            code,
            name: input.name.trim(),
            kind,
            // Hai giá trị luôn khớp nhau: is_serialized chỉ còn là bản sao tương thích cho bản app cũ.
            trackingMode: tracking.mode,
            isSerialized: tracking.mode === 'SERIAL',
            ...(supplier !== undefined ? { supplier } : {}),
            // Dịch vụ không có tồn nên không có định mức tồn.
            ...(kind === 'SERVICE' ? { minStock: 0, maxStock: 0, isSerialized: false } : {}),
          },
          createdBy,
          history,
        );
      } catch (error) {
        // Hai người cùng xin một số: UNIQUE chặn người sau; đọc lại các mã đang có rồi xin số mới.
        if (!manualCode && (error as { code?: string } | null)?.code === '23505' && attempt < MAX_AUTO_CODE_ATTEMPTS) {
          allocator.reset();
          continue;
        }
        throw error;
      }
    }
  }

  async updateMaterial(
    actor: InventoryActor,
    code: string,
    patch: UpdateMaterialRequest,
  ): Promise<Material> {
    return this.updateMaterialRecord(actor, code, patch);
  }

  private async updateMaterialRecord(
    actor: InventoryActor,
    code: string,
    patch: UpdateMaterialRequest,
    history?: { createdBy?: string; createdAt?: string },
    loadPolicy?: () => Promise<SupplierPolicy>,
  ): Promise<Material> {
    this.requireValidYear(patch.manufactureYear);
    this.requirePurchasePrice(patch.purchasePrice);
    requireTradeFields(patch);
    requireMaterialTextLengths(patch);
    this.requireManager(actor);
    const current = await this.store.material.findAnyByCode(actor.tenantId, code);
    if (!current) throw new MaterialNotFoundError(code);
    this.requireCostWrite(actor, patch.purchasePrice, current.purchasePrice);
    // Mã đã ngừng dùng chỉ được "dùng lại"; muốn sửa thông tin phải dùng lại trước.
    if (current.isActive === false && patch.isActive !== true) {
      throw new InventoryError('VALIDATION', `Mã ${code} đã ngừng dùng; hãy dùng lại trước khi sửa.`);
    }
    const kind = requireMaterialKind(patch.kind) ?? current.kind;
    // Chỉ so sàn với trần khi lần sửa này đụng tới một trong hai: mã cũ đang lệch vẫn sửa được
    // các thông tin khác (tên, giá, dùng lại...), còn đã sửa định mức thì phải về hợp lệ.
    const touchesBounds = patch.minStock !== undefined || patch.maxStock !== undefined;
    this.requireStockBounds(
      patch.minStock ?? current.minStock,
      patch.maxStock ?? current.maxStock,
      touchesBounds && kind !== 'SERVICE',
    );
    requireWarrantyMonths(patch.warrantyMonths);
    if (kind !== current.kind && (await this.store.material.hasStockFootprint(actor.tenantId, code))) {
      throw new InventoryError(
        'VALIDATION',
        `Mã ${code} đã có tồn, bút toán, giữ hàng hoặc serial; không đổi được giữa hàng hoá và dịch vụ.`,
      );
    }
    if (kind === 'SERVICE' && (patch.isSerialized ?? current.isSerialized)) {
      throw new InventoryError('VALIDATION', 'Mặt hàng dịch vụ không theo dõi serial.');
    }
    const tracking = resolveUpdateTracking(current, kind, patch);
    // Bật theo dõi serial khi tồn chưa có serial thì chặn sớm, báo rõ từng kho (ISS-BE-005, Q3-1).
    if (tracking.mode === 'SERIAL' && tracking.current !== 'SERIAL') {
      await this.assertSerializable(actor, current.code);
    }
    if (tracking.mode !== tracking.current) {
      // Đổi cách theo dõi khi đã có tồn hay chứng từ sẽ làm lệch số liệu lô, serial đã ghi.
      if (await this.store.material.hasTrackingFootprint(actor.tenantId, code)) {
        throw new InventoryError('VALIDATION', trackingChangeBlockedMessage(code));
      }
      await this.store.material.changeTrackingMode(actor.tenantId, code, {
        from: tracking.current,
        to: tracking.mode,
        changedBy: actor.userId,
        reason: patch.trackingChangeReason,
      });
    }
    const supplier = await this.resolveSupplierName(actor, patch.supplier, loadPolicy, current.supplier);
    const effective = supplier !== undefined && supplier !== patch.supplier ? { ...patch, supplier } : patch;
    // Không truyền đối số thứ tư khi không phải nhập từ hệ cũ: đường sửa thường giữ nguyên chữ ký cũ.
    const updated = history
      ? await this.store.material.update(actor.tenantId, code, effective, history)
      : await this.store.material.update(actor.tenantId, code, effective);
    if (!updated) throw new MaterialNotFoundError(code);
    // Đổi định mức: nếu mặt hàng đã dưới tối thiểu thì báo ngay (một lần cho mỗi mức), không chờ lần xuất kế tiếp.
    if (touchesBounds && kind !== 'SERVICE') await this.levels?.onLevelsChanged(actor.tenantId, updated.code);
    return updated;
  }

  /**
   * Ngừng dùng một vật tư: ẩn mã khỏi các ô chọn, số liệu và lịch sử giữ nguyên.
   *
   * Sổ cái là append-only và mã vật tư là thứ mọi bút toán trỏ vào, nên mã đã có liên kết thì
   * không xoá. Chỉ mã chưa có liên kết nào (dữ liệu rác, tạo nhầm) mới xoá được, qua `deleteMaterial`.
   */
  async retireMaterial(actor: InventoryActor, code: string): Promise<RetireResult> {
    this.requireManager(actor);
    const material = await this.store.material.findAnyByCode(actor.tenantId, code);
    if (!material) throw new MaterialNotFoundError(code);

    const used = await this.store.material.countTransactions(actor.tenantId, code);
    await this.store.material.update(actor.tenantId, code, { isActive: false });
    return {
      code,
      mode: 'deactivated',
      reason:
        used > 0
          ? `Mã này đã có ${used} bút toán trong sổ cái. Đã ngừng dùng, lịch sử giữ nguyên.`
          : 'Đã ngừng dùng. Hàng đã vào sổ kho thì không xoá, chỉ nhập hoặc xuất.',
    };
  }

  /**
   * Xoá hẳn một mã chưa có liên kết nào. Từ chối nếu còn bất kỳ liên kết nào: tồn, bút toán, giữ hàng,
   * serial, lô, chứng từ, kiểm kê, BOM, lắp đặt, mã con, đang cấp cho nhân viên, hoặc dòng báo giá,
   * đơn hàng của phân hệ khác. Khi đó dùng "Ngừng dùng" để giữ lịch sử.
   */
  async deleteMaterial(actor: InventoryActor, code: string): Promise<MaterialDeleteResult> {
    this.requireManager(actor);
    if (actor.canDeleteMaterial !== true) throw new InventoryError('FORBIDDEN', 'Bạn không có quyền xoá mã vật tư.', 403);
    const material = await this.store.material.findAnyByCode(actor.tenantId, code);
    if (!material) throw new MaterialNotFoundError(code);
    const links = await this.store.material.listLinks(actor.tenantId, code);
    if (links.length > 0) {
      const detail = links.map((link) => `${link.label} (${link.count})`).join(', ');
      throw new InventoryError(
        'VALIDATION',
        `Mã ${code} đã có liên kết nên không xoá được: ${detail}. Hãy dùng "Ngừng dùng" để giữ lịch sử.`,
      );
    }
    if (!(await this.store.material.delete(actor.tenantId, code))) throw new MaterialNotFoundError(code);
    return { code, mode: 'deleted' };
  }

  // ==========================================================================
  // Danh mục thiết bị — thêm / thanh lý
  // ==========================================================================

  async createAsset(actor: InventoryActor, input: CreateAssetRequest): Promise<Asset> {
    this.requireValidYear(input.manufactureYear);
    this.requireManager(actor);
    this.requireCostWrite(actor, input.purchasePrice);
    const code = input.code?.trim().toUpperCase();
    if (!code) throw new InventoryError('VALIDATION', 'Mã thiết bị không được để trống.');
    if (!input.name?.trim()) throw new InventoryError('VALIDATION', 'Tên thiết bị không được để trống.');
    if (input.assetCategory && !ASSET_CATEGORIES.includes(input.assetCategory)) {
      throw new InventoryError('VALIDATION', 'Nhóm tài sản không hợp lệ.');
    }
    if (await this.store.asset.findAnyByCode(actor.tenantId, code)) {
      throw new InventoryError('VALIDATION', `Mã thiết bị ${code} đã tồn tại.`);
    }

    let parentId: string | undefined;
    if (input.parentCode?.trim()) {
      const parent = await this.store.asset.findAnyByCode(actor.tenantId, input.parentCode.trim());
      if (!parent) throw new AssetNotFoundError(input.parentCode.trim());
      parentId = parent.id;
    }
    return this.store.asset.create(actor.tenantId, { ...input, code, name: input.name.trim() }, parentId);
  }

  /**
   * Đánh dấu một thiết bị đã thanh lý — KHÔNG BAO GIỜ xoá.
   *
   * Còn thiết bị con thì từ chối hẳn: đánh dấu node cha là đã thanh lý trong khi
   * các con vẫn treo dưới nó tạo ra một nhánh cây mà phần gốc không còn tồn tại
   * về mặt nghiệp vụ. Tháo các con ra trước.
   */
  async retireAsset(actor: InventoryActor, code: string): Promise<RetireResult> {
    this.requireManager(actor);
    const asset = await this.store.asset.findAnyByCode(actor.tenantId, code);
    if (!asset) throw new AssetNotFoundError(code);

    const children = await this.store.asset.countChildren(actor.tenantId, code);
    if (children > 0) {
      throw new InventoryError(
        'VALIDATION',
        `Thiết bị còn ${children} cấu phần con. Tháo hoặc chuyển các con đi trước khi thanh lý.`,
      );
    }
    await this.assertNotInCustody(actor, code);
    await this.store.asset.update(actor.tenantId, code, { status: 'DISPOSED' }, undefined, {
      actorUserId: actor.userId,
    });
    return {
      code,
      mode: 'deactivated',
      reason: 'Đã đánh dấu thanh lý. Mã và toàn bộ lịch sử vẫn giữ trong sổ.',
    };
  }

  /**
   * Định mức tồn: không âm, và tồn tối thiểu không được lớn hơn tồn tối đa.
   *
   * Tồn tối đa bằng 0 hoặc để trống nghĩa là không đặt trần, khi đó không so. Mặt hàng dịch vụ
   * không có tồn (định mức luôn lưu 0/0) nên chỉ kiểm không âm.
   */
  private requireStockBounds(min?: number | null, max?: number | null, checkCeiling = true): void {
    if ((min ?? 0) < 0 || (max ?? 0) < 0) {
      throw new InventoryError('VALIDATION', 'Tồn tối thiểu không được âm.');
    }
    if (!checkCeiling) return;
    if (max != null && max > 0 && (min ?? 0) > max) {
      throw new InventoryError('VALIDATION', 'Tồn tối thiểu không được lớn hơn tồn tối đa.');
    }
  }

  /** Phụ tùng tiêu chuẩn của một thiết bị. */
  async listAssetBom(actor: InventoryActor, assetCode: string): Promise<AssetBomLine[]> {
    const asset = await this.store.asset.findAnyByCode(actor.tenantId, assetCode);
    if (!asset) throw new AssetNotFoundError(assetCode);
    return this.store.bom.listByAsset(actor.tenantId, assetCode);
  }

  async addAssetBom(
    actor: InventoryActor,
    assetCode: string,
    input: AddAssetBomRequest,
  ): Promise<AssetBomLine> {
    this.requireManager(actor);
    const quantity = Number(input?.standardQuantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new InventoryError('VALIDATION', 'Định mức phụ tùng phải là số dương.');
    }
    const materialCode = input?.materialCode?.trim().toUpperCase();
    if (!materialCode) throw new InventoryError('VALIDATION', 'Thiếu mã vật tư.');
    return this.store.bom.add(actor.tenantId, assetCode, {
      materialCode,
      standardQuantity: quantity,
      isCriticalSpare: input.isCriticalSpare,
      note: input.note?.trim() || undefined,
    });
  }

  async removeAssetBom(actor: InventoryActor, assetCode: string, bomId: string): Promise<void> {
    this.requireManager(actor);
    const removed = await this.store.bom.remove(actor.tenantId, assetCode, bomId);
    if (!removed) {
      throw new InventoryError('BOM_NOT_FOUND', 'Không tìm thấy dòng phụ tùng cần xoá.', 404);
    }
  }

  /**
   * Đọc cả cấu hình module. Khoá chưa có dòng trong bảng trả về mặc định với
   * `version: 0`, nên client vẫn gửi lại được `expectedVersion` ở lần ghi đầu.
   */
  /** Chức danh để chọn làm người duyệt cố định (quản trị Kho). */
  async listApprovalPositions(actor: InventoryActor): Promise<ApprovalPositionOption[]> {
    this.requireManager(actor);
    if (!this.organization) return [];
    return this.organization.positions(actor.tenantId);
  }

  /** Các quy trình đã công bố (theo phiên của người cấu hình) để chọn làm quy trình duyệt đề xuất, đơn mua. */
  async listApprovalProcedures(actor: InventoryActor, session: ProcedureApprovalSession): Promise<ApprovalProcedureOption[]> {
    this.requireManager(actor);
    if (!this.procedures) return [];
    return this.procedures.listPublished(actor.tenantId, session);
  }

  /** Chức danh người duyệt phải có thật trong sơ đồ tổ chức; chức danh dự phòng không trùng chức danh chính. */
  private async requireKnownApprovers(tenantId: string, policy: InventoryDocumentApprovalSettings): Promise<void> {
    const routes = Object.values(policy.approvers);
    if (routes.length === 0) return;
    if (!this.organization) {
      throw new InventoryError('ORGANIZATION_UNAVAILABLE', 'Chưa kết nối sơ đồ tổ chức nên chưa khai báo được người duyệt.', 503);
    }
    const known = new Set((await this.organization.positions(tenantId)).map((position) => position.id));
    for (const route of routes) {
      for (const id of [route.positionId, route.fallbackPositionId]) {
        if (id && !known.has(id)) {
          throw new InventoryError('VALIDATION', 'Chức danh người duyệt không còn trong sơ đồ tổ chức. Hãy chọn lại.');
        }
      }
    }
  }

  /**
   * Cách duyệt đơn mua: quản lý trực tiếp và quy trình chưa dùng được; chức danh phải có thật; duyệt song song (ALL)
   * phải có đủ hai người duyệt để đơn không kẹt vĩnh viễn.
   */
  private async requirePurchaseApprovalValid(
    tenantId: string,
    policy: InventorySettings['purchase.approval'],
    subject = 'đơn mua',
  ): Promise<void> {
    if (policy.mode === 'DIRECT_MANAGER') {
      throw new InventoryError(
        'VALIDATION',
        `Cách duyệt "Quản lý trực tiếp" chưa dùng được cho ${subject}. Hãy chọn Chức danh, Người đích danh, Theo quy trình hoặc Không áp dụng.`,
      );
    }
    if (policy.mode === 'PROCEDURE') {
      if (!policy.procedureDefinitionId) throw new InventoryError('VALIDATION', `Chọn quy trình duyệt ${subject}.`);
      if (!this.procedures) {
        throw new InventoryError('PROCEDURE_UNAVAILABLE', 'Chưa kết nối Quy trình nên chưa chọn được quy trình duyệt.', 503);
      }
      const definition = await this.procedures.publishedDefinition(tenantId, policy.procedureDefinitionId);
      if (!definition) {
        throw new InventoryError('VALIDATION', 'Quy trình đã chọn không tồn tại hoặc chưa công bố. Hãy chọn quy trình khác.');
      }
    }
    if (policy.mode === 'POSITION') {
      if (!policy.positionId) {
        throw new InventoryError('VALIDATION', 'Chọn chức danh duyệt đơn mua.');
      }
      if (policy.requirement === 'ALL' && !policy.fallbackPositionId) {
        throw new InventoryError('VALIDATION', 'Duyệt song song cần chọn cả chức danh dự phòng (hai chức danh cùng duyệt).');
      }
      if (!this.organization) {
        throw new InventoryError('ORGANIZATION_UNAVAILABLE', 'Chưa kết nối sơ đồ tổ chức nên chưa khai báo được người duyệt.', 503);
      }
      const known = new Set((await this.organization.positions(tenantId)).map((position) => position.id));
      for (const id of [policy.positionId, policy.fallbackPositionId]) {
        if (id && !known.has(id)) {
          throw new InventoryError('VALIDATION', 'Chức danh người duyệt không còn trong sơ đồ tổ chức. Hãy chọn lại.');
        }
      }
    }
    if (policy.mode === 'USERS') {
      if (policy.userIds.length === 0) throw new InventoryError('VALIDATION', 'Chọn ít nhất một người duyệt đơn mua.');
      if (policy.requirement === 'ALL' && policy.userIds.length < 2) {
        throw new InventoryError('VALIDATION', 'Duyệt song song cần chọn đủ hai người duyệt.');
      }
    }
  }

  /** Chức danh nhận thông báo phải có thật trong sơ đồ tổ chức (nhân viên: id đã chuẩn hoá dạng UUID). */
  private async requireKnownNotificationPositions(
    tenantId: string,
    value: InventorySettings['notifications.recipients'],
  ): Promise<void> {
    const wanted = new Set(Object.values(value.routes).flatMap((route) => route?.positionIds ?? []));
    if (wanted.size === 0) return;
    if (!this.organization) {
      throw new InventoryError('ORGANIZATION_UNAVAILABLE', 'Chưa kết nối sơ đồ tổ chức nên chưa chọn được chức danh nhận thông báo.', 503);
    }
    const known = new Set((await this.organization.positions(tenantId)).map((position) => position.id));
    for (const id of wanted) {
      if (!known.has(id)) {
        throw new InventoryError('VALIDATION', 'Chức danh nhận thông báo không còn trong sơ đồ tổ chức. Hãy chọn lại.');
      }
    }
  }

  /** Lịch sử đổi chính sách duyệt chứng từ, mới nhất trước (quản trị Kho). */
  async listApprovalPolicyLog(actor: InventoryActor): Promise<ApprovalPolicyChange[]> {
    this.requireManager(actor);
    const rows = await this.store.settings.listApprovalPolicyLog(actor.tenantId, 20);
    return rows.map((row) => ({
      ...row,
      previous: normalizeInventorySetting('documents.approval', row.previous),
      current: normalizeInventorySetting('documents.approval', row.current),
    }));
  }

  async getSettings(actor: InventoryActor): Promise<InventorySettingsSnapshot> {
    const stored = new Map(
      (await this.store.settings.list(actor.tenantId)).map((entry) => [entry.key, entry]),
    );
    const snapshot = {} as Record<string, SettingsEntry<unknown>>;
    for (const key of INVENTORY_SETTINGS_KEYS) {
      const entry = stored.get(key);
      snapshot[key] = entry
        ? { ...entry, value: normalizeInventorySetting(key, entry.value) }
        : {
            key,
            value: INVENTORY_SETTINGS_DEFAULTS[key],
            version: 0,
            updatedAt: new Date(0).toISOString(),
          };
    }
    return snapshot as InventorySettingsSnapshot;
  }

  async updateSetting<K extends InventorySettingsKey>(
    actor: InventoryActor,
    key: K,
    input: UpdateSettingsRequest<unknown>,
  ): Promise<SettingsEntry<unknown>> {
    this.requireManager(actor);
    if (!isInventorySettingsKey(key)) throw new UnknownSettingsKeyError(key);

    if (key === 'catalog.supplier') requireSupplierCatalogInput(input?.value);
    // Chuẩn hoá trước khi ghi: bảng là khoá–giá trị nên đây là chỗ duy nhất
    // ngăn một payload lạ nằm nguyên trạng trong database.
    const value = normalizeInventorySetting(key, input?.value);
    if (key === 'notifications.recipients') {
      await this.requireKnownNotificationPositions(
        actor.tenantId,
        value as InventorySettings['notifications.recipients'],
      );
    }
    if (key === 'purchase.approval') {
      await this.requirePurchaseApprovalValid(actor.tenantId, value as InventorySettings['purchase.approval']);
    }
    if (key === 'proposal.approval') {
      await this.requirePurchaseApprovalValid(actor.tenantId, value as InventorySettings['proposal.approval'], 'đề xuất vật tư');
    }
    // version 0 nghĩa là "lúc đọc chưa có dòng nào". Vẫn phải gửi xuống SQL chứ
    // không được bỏ qua: không dòng nào mang version 0, nên mệnh đề WHERE sẽ
    // chặn đúng trường hợp hai admin cùng đọc "chưa có" rồi cùng ghi. Chỉ khi
    // client không gửi gì mới là cố ý ghi đè bất chấp.
    const raw = input?.expectedVersion;
    const expected = Number.isInteger(raw) && Number(raw) >= 0 ? Number(raw) : undefined;
    // Chính sách duyệt chứng từ nới kiểm soát nội bộ (ISS-BE-006): đổi chế độ hoặc cho tự duyệt phải có lý do và vào nhật ký.
    let audit: { previous: unknown; reason: string } | undefined;
    if (key === 'documents.approval') {
      const stored = await this.store.settings.get(actor.tenantId, key);
      const previous = stored
        ? normalizeInventorySetting('documents.approval', stored.value)
        : INVENTORY_SETTINGS_DEFAULTS['documents.approval'];
      const next = value as InventoryDocumentApprovalSettings;
      await this.requireKnownApprovers(actor.tenantId, next);
      if (next.mode === 'PROCEDURE' || Object.values(next.overrides).includes('PROCEDURE')) {
        throw new InventoryError(
          'VALIDATION',
          'Cách duyệt "Theo quy trình" chưa dùng được. Hãy chọn Người duyệt cố định hoặc Không áp dụng.',
        );
      }
      if (JSON.stringify(previous) !== JSON.stringify(next)) {
        const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
        if (reason.length < 10 || reason.length > 500) {
          throw new InventoryError(
            'VALIDATION',
            'Đổi chính sách duyệt chứng từ phải ghi lý do từ 10 đến 500 ký tự.',
          );
        }
        audit = { previous, reason };
      }
    }
    const saved = await this.store.settings.put(
      actor.tenantId,
      key,
      value,
      actor.userId,
      expected,
      audit,
    );
    if (!saved) throw new SettingsVersionConflictError(key);
    return { ...saved, value: normalizeInventorySetting(key, saved.value) };
  }

  /**
   * Nhà cung cấp chữ tự do đang có trong dữ liệu cũ, đã gộp biến thể, để quản trị viên duyệt rồi thêm vào
   * danh mục. Chỉ đọc: việc thêm đi qua `PUT /settings/catalog.supplier` như mọi danh mục khác.
   */
  async listLegacySupplierCandidates(actor: InventoryActor): Promise<LegacySupplierCandidatesResponse> {
    this.requireManager(actor);
    const [values, entry] = await Promise.all([
      this.store.suppliers.listLegacyValues(actor.tenantId),
      this.store.settings.get(actor.tenantId, 'catalog.supplier'),
    ]);
    const catalog = normalizeInventorySetting('catalog.supplier', entry?.value).suppliers;
    return { candidates: groupLegacySuppliers(values, catalog) };
  }

  // --- Trang thiết bị nhân sự (HRM Custody) ---
  async listEmployeeCustody(actor: InventoryActor, employeeId: string): Promise<Material[]> {
    return this.store.custody.listByEmployee(actor.tenantId, employeeId);
  }

  async listCustodyAssets(actor: InventoryActor): Promise<Material[]> {
    return this.store.custody.listAll(actor.tenantId);
  }

  async listAssignedCustody(actor: InventoryActor): Promise<Material[]> {
    return this.store.custody.listAssigned(actor.tenantId);
  }

  async assignCustody(
    actor: InventoryActor,
    materialCode: string,
    employeeId: string | null,
  ): Promise<Material | null> {
    this.requireStockWriter(actor);
    if (employeeId !== null) {
      const asset = await this.store.custody.find(actor.tenantId, materialCode);
      if (!asset) throw new AssetNotFoundError(materialCode);
      if (asset.assignedEmployeeId && asset.assignedEmployeeId !== employeeId) {
        throw new InventoryError(
          'CUSTODY_ALREADY_ASSIGNED',
          `Tài sản ${materialCode} đang được cấp cho người khác. Cần thu hồi trước khi cấp lại.`,
          409,
        );
      }
      if (!isOperatingStatus(asset.status)) {
        throw new InventoryError(
          'CUSTODY_ASSET_UNAVAILABLE',
          `Tài sản ${materialCode} không ở trạng thái hoạt động nên chưa thể cấp phát.`,
          409,
        );
      }
    }
    const assigned = await this.store.custody.assign(actor.tenantId, materialCode, employeeId);
    if (assigned) return assigned;
    // Cấp thì kiểm trên đã loại các lý do đã biết; còn null nghĩa là vừa bị người khác cấp hay đổi trạng thái.
    if (employeeId !== null && (await this.store.custody.find(actor.tenantId, materialCode))) {
      throw new InventoryError(
        'CUSTODY_CONFLICT',
        `Tài sản ${materialCode} vừa thay đổi, vui lòng tải lại và thử lại.`,
        409,
      );
    }
    throw new AssetNotFoundError(materialCode);
  }

  async listAssignableCustody(actor: InventoryActor): Promise<CustodyAsset[]> {
    return (await this.store.custody.listAssignable(actor.tenantId)).map(toCustodyAsset);
  }

  async listEmployeeCustodyAssets(actor: InventoryActor, employeeId: string): Promise<CustodyAsset[]> {
    return (await this.store.custody.listByEmployee(actor.tenantId, employeeId)).map(toCustodyAsset);
  }

  // --- Biên bản thí nghiệm / đo kiểm tài sản ---
  async listAssetTests(actor: InventoryActor, assetId: string): Promise<AssetTestRecord[]> {
    return this.store.assetTest.listByAsset(actor.tenantId, assetId);
  }

  async createAssetTest(
    actor: InventoryActor,
    input: CreateAssetTestRecordRequest,
  ): Promise<AssetTestRecord> {
    this.requireStockWriter(actor);
    return this.store.assetTest.create(actor.tenantId, input);
  }

  private requireManager(actor: InventoryActor): void {
    if (!actor.canManage) {
      throw new InvalidReservationError('Bạn không có quyền sửa danh mục kho.');
    }
  }

  /**
   * Đổi giá nhập, giá vốn cần `inventory.cost.write`. Người chỉ sửa được danh mục vẫn sửa các trường khác; cố đặt giá nhập thì bị chặn
   * rõ ràng. Gửi lại đúng giá đang lưu (hoặc không gửi) không tính là đổi, nên màn sửa không vỡ với người chỉ xem được giá.
   */
  private requireCostWrite(actor: InventoryActor, requested: number | null | undefined, current?: number | null): void {
    if (requested === undefined) return;
    if (actor.canWriteCost ?? actor.canManage) return;
    if ((requested ?? null) === (current ?? null)) return;
    throw new InventoryError('FORBIDDEN', 'Bạn không có quyền sửa giá nhập, giá vốn (cần quyền "Sửa giá nhập và giá vốn").', 403);
  }

  /**
   * Tài sản đang cấp cho nhân sự thì Kho không đổi trạng thái hay thanh lý: Nhân sự phải thu hồi trước, để không có
   * tài sản vừa nằm trong tay nhân viên vừa ở bảo trì hay thanh lý.
   */
  private async assertNotInCustody(actor: InventoryActor, code: string): Promise<void> {
    const asset = await this.store.custody.find(actor.tenantId, code);
    if (asset?.assignedEmployeeId) {
      throw new InventoryError(
        'ASSET_IN_CUSTODY',
        `Tài sản ${code} đang được cấp cho nhân sự. Nhờ bộ phận Nhân sự thu hồi trước khi thực hiện.`,
        409,
      );
    }
  }

  /** Cổng cho nhập/xuất/chuyển kho và giữ chỗ — rộng hơn quyền sửa danh mục. */
  private requireStockWriter(actor: InventoryActor): void {
    if (!(actor.canWriteTransactions ?? actor.canManage)) {
      throw new InvalidReservationError('Bạn không có quyền ghi phát sinh tồn kho.');
    }
  }

  private requirePositive(quantity: number): void {
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new InvalidReservationError('Số lượng phải là số dương.');
    }
  }

  listAuditorCandidates(actor: InventoryActor): Promise<AuditorCandidate[]> {
    return this.store.listAuditorCandidates(actor);
  }
}

/**
 * Đường nhập xuất một dòng: đã ghi sổ thì trả bút toán đầu như trước; chứng từ
 * phải duyệt thì trả chứng từ Chờ duyệt kèm cờ `pendingApproval` (ISS-BE-006).
 */
function legacyResult(posted: PostedStockDocument): InventoryTransaction | PendingStockMovement {
  if (posted.document.status !== 'POSTED') {
    return { document: posted.document, transactions: [], pendingApproval: true };
  }
  return posted.transactions[0];
}

const MAX_CATALOG_PAGE = 500;
const CATALOG_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireMaterialKind(value: unknown): MaterialKind | undefined {
  if (value === undefined || value === null) return undefined;
  if (!(MATERIAL_KINDS as readonly unknown[]).includes(value)) {
    throw new InventoryError('VALIDATION', 'Loại mặt hàng phải là hàng hoá hoặc dịch vụ.');
  }
  return value as MaterialKind;
}

const MAX_TRADE_LABEL = 100;
const MAX_MATERIAL_DESCRIPTION = 2000;
const MAX_IMPORT_MATERIALS = 1000;

function requireTradeLabel(value: unknown, message: string): void {
  if (value == null) return;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > MAX_TRADE_LABEL) {
    throw new InventoryError('VALIDATION', message);
  }
}

/**
 * "Sử dụng" và "phân loại" là chuỗi lấy từ danh mục trong Cài đặt (admin tự khai, đổi tên được) nên chỉ kiểm
 * dạng chuỗi và độ dài, không so với danh sách hiện tại: một mặt hàng cũ vẫn phải lưu được sau khi admin bỏ
 * một mục khỏi danh mục. Giá bán không âm. Sai thì 400, không lặng lẽ bỏ qua.
 */
/** Số lần thử lại khi mã tự cấp bị trùng (người khác vừa dùng số đó). */
const MAX_AUTO_CODE_ATTEMPTS = 8;

function requireTradeFields(input: {
  tradeMode?: unknown;
  tradeCategory?: unknown;
  salePrice?: unknown;
  vatRate?: unknown;
  description?: unknown;
}): void {
  requireTradeLabel(input.tradeMode, 'Cách sử dụng không hợp lệ.');
  requireTradeLabel(input.tradeCategory, 'Phân loại không hợp lệ.');
  const description = input.description;
  if (description != null && (typeof description !== 'string' || description.length > MAX_MATERIAL_DESCRIPTION)) {
    throw new InventoryError('VALIDATION', `Mô tả tối đa ${MAX_MATERIAL_DESCRIPTION} ký tự.`);
  }
  const price = input.salePrice;
  if (price != null && (typeof price !== 'number' || !Number.isFinite(price) || price < 0)) {
    throw new InventoryError('VALIDATION', 'Giá bán phải là số không âm.');
  }
  requireVatRate(input.vatRate);
}

/** Thuế suất VAT bán ra: rỗng là chưa khai, có thì từ 0 đến 100, tối đa 2 chữ số thập phân (cột NUMERIC(5,2)). */
function requireVatRate(value: unknown): void {
  if (value == null) return;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 100 ||
    Math.abs(Math.round(value * 100) - value * 100) > 1e-6
  ) {
    throw new InventoryError('VALIDATION', 'Thuế suất VAT phải từ 0 đến 100, tối đa 2 chữ số thập phân.');
  }
}

function duplicateMaterialCodeMessage(code: string): string {
  return `Mã vật tư ${code} đã tồn tại.`;
}

/** Độ dài tối đa của các cột chữ trong `materials`; vượt thì DB báo lỗi chung, nên kiểm trước để báo đúng chỗ. */
const MATERIAL_TEXT_LIMITS: readonly { key: string; label: string; max: number }[] = [
  { key: 'code', label: 'Mã', max: 100 },
  { key: 'name', label: 'Tên', max: 255 },
  { key: 'unit', label: 'Đơn vị', max: 50 },
  { key: 'barcode', label: 'Barcode', max: 100 },
  { key: 'manufacturer', label: 'Nhà sản xuất', max: 180 },
];

function requireMaterialTextLengths(input: object): void {
  const record = input as Record<string, unknown>;
  for (const { key, label, max } of MATERIAL_TEXT_LIMITS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > max) {
      throw new InventoryError('VALIDATION', `${label} tối đa ${max} ký tự (hiện ${value.trim().length}).`);
    }
  }
}

/**
 * Danh mục nhà cung cấp gửi lên phải đúng hình dạng và độ dài. Bước chuẩn hoá khi lưu lặng lẽ bỏ mục lạ,
 * nên kiểm trước ở đây để người dùng được báo lỗi thay vì thấy mục của mình biến mất.
 */
function requireSupplierCatalogInput(value: unknown): void {
  const list = (value as { suppliers?: unknown } | null)?.suppliers;
  if (!Array.isArray(list)) {
    throw new InventoryError('VALIDATION', 'Danh mục nhà cung cấp phải là một danh sách.');
  }
  if (list.length > SUPPLIER_CATALOG_MAX_ITEMS) {
    throw new InventoryError(
      'VALIDATION',
      `Danh mục nhà cung cấp tối đa ${SUPPLIER_CATALOG_MAX_ITEMS} mục.`,
    );
  }
  for (const entry of list) {
    if (typeof entry === 'string' && entry.trim().length > SUPPLIER_NAME_MAX_LENGTH) {
      throw new InventoryError(
        'VALIDATION',
        `Tên nhà cung cấp tối đa ${SUPPLIER_NAME_MAX_LENGTH} ký tự (hiện ${entry.trim().length}).`,
      );
    }
  }
}

/** Các trường tệp nhập được phép ghi đè khi cập nhật mã có sẵn; trường không có giá trị thì không đưa vào. */
function importPatch(row: ImportMaterialRow): UpdateMaterialRequest {
  const patch: Record<string, unknown> = {
    name: row.name?.trim() || undefined,
    unit: row.unit?.trim() || undefined,
    barcode: row.barcode?.trim() || undefined,
    manufacturer: row.manufacturer?.trim() || undefined,
    tradeCategory: row.tradeCategory?.trim() || undefined,
    tradeMode: row.tradeMode?.trim() || undefined,
    salePrice: row.salePrice,
    vatRate: row.vatRate ?? undefined,
    purchasePrice: row.purchasePrice,
    currency: row.currency?.trim() || undefined,
    description: row.description?.trim() || undefined,
  };
  for (const key of Object.keys(patch)) if (patch[key] === undefined) delete patch[key];
  return patch as UpdateMaterialRequest;
}

function requireWarrantyMonths(value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1200) {
    throw new InventoryError('VALIDATION', 'Số tháng bảo hành phải là số nguyên từ 0 đến 1200.');
  }
}

/** Chuẩn hoá tham số danh mục nội bộ; giá trị sai thì 400, không lặng lẽ bỏ qua. */
function normalizeCatalogQuery(query: InternalMaterialCatalogQuery): InternalMaterialCatalogQuery {
  const ids = (query.ids ?? []).map((id) => id.trim()).filter(Boolean);
  if (ids.some((id) => !CATALOG_UUID.test(id))) {
    throw new InventoryError('VALIDATION', 'Danh sách id mặt hàng không hợp lệ.');
  }
  const codes = (query.codes ?? []).map((code) => code.trim().toUpperCase()).filter(Boolean);
  const kinds = (query.kinds ?? []).map((kind) => requireMaterialKind(kind) as MaterialKind);
  let limit: number | undefined;
  if (query.limit !== undefined) {
    limit = Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CATALOG_PAGE) {
      throw new InventoryError('VALIDATION', `limit phải là số nguyên từ 1 đến ${MAX_CATALOG_PAGE}.`);
    }
  }
  return {
    search: query.search?.trim() || undefined,
    ids: ids.length ? ids : undefined,
    codes: codes.length ? codes : undefined,
    warehouseCode: query.warehouseCode?.trim() || undefined,
    kinds: kinds.length ? kinds : undefined,
    tradeCategory: query.tradeCategory?.trim().slice(0, 100) || undefined,
    includeInactive: query.includeInactive === true || undefined,
    limit,
    cursor: query.cursor?.trim() || undefined,
  };
}

/**
 * Chia số tháo về theo các lô còn trên đơn vị (hạn dùng gần nhất trước); phần
 * vượt tổng các lô (lắp trước khi theo dõi lô) nhập không theo lô.
 */
function allocateInstalledLots(
  quantity: number,
  lots: InstalledTracking['lots'],
): { lotNo?: string; quantity: number }[] {
  const parts: { lotNo?: string; quantity: number }[] = [];
  let remaining = quantity;
  for (const lot of lots) {
    if (remaining <= 0) break;
    const take = Math.round(Math.min(lot.quantity, remaining) * 1000) / 1000;
    if (take <= 0) continue;
    parts.push({ lotNo: lot.lotNo, quantity: take });
    remaining = Math.round((remaining - take) * 1000) / 1000;
  }
  if (remaining > 0) parts.push({ quantity: remaining });
  return parts;
}

const ASSET_CATEGORIES: readonly string[] = ['INDUSTRIAL', 'IT_OFFICE', 'TOOL_PPE', 'VEHICLE'];

function toCustodyAsset(material: Material): CustodyAsset {
  return {
    id: material.id,
    code: material.code,
    name: material.name,
    assetCategory: material.assetCategory,
    serialNumber: material.serialNumber,
    status: material.status,
    assignedEmployeeId: material.assignedEmployeeId,
    assignedAt: material.assignedAt,
  };
}
