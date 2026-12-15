import {
  PostgresPoolRegistry,
  TenantDatabaseRegistry,
  inTransaction,
} from '@enterprise-platform/adapter-database';
import { resolveTrackingMode } from '@enterprise-platform/contracts-inventory';
import type {
  CreateWarehouseRequest,
  UpdateWarehouseRequest,
  InstalledMaterial,
  Asset,
  InventoryItem,
  CreateAssetRequest,
  CreateMaterialRequest,
  UpdateMaterialRequest,
  InternalMaterialCatalogFingerprint,
  InternalMaterialCatalogItem,
  InternalMaterialCatalogQuery,
  MaterialKind,
  InventoryTransaction,
  Material,
  MaterialInventory,
  MaterialTrackingMode,
  Reservation,
  ReservationItem,
  ReservationShortage,
  AssetBomLine,
  SerialTracking,
  SettingsEntry,
  UpdateAssetRequest,
  Warehouse,
  AssetTestRecord,
  CreateAssetTestRecordRequest,
  AuditorCandidate,
} from '@enterprise-platform/contracts-inventory';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { randomUUID } from 'node:crypto';
import type { InventoryActor } from '../application/inventory.application.js';
import type {
  AppendTransactionInput,
  AssetChangeContext,
  CreateReservationInput,
  InstalledTracking,
  InventoryStore,
  RawApprovalPolicyChange,
} from '../application/inventory-store.port.js';
import {
  IdempotencyKeyConflictError,
  InsufficientStockError,
  InventoryError,
  MaterialNotFoundError,
  ReservationInsufficientStockError,
  ServiceMaterialNotStockedError,
  WarehouseNotFoundError,
} from '../domain/inventory.error.js';
import { assetStatusEquivalents, normalizeAssetStatus } from '../domain/asset-status.js';
import { likePattern } from '../domain/stock-movement.js';
import type { LegacySupplierValue } from '../domain/supplier-catalog.js';
import { assetStatusChangedEvent } from './inventory-asset-events.js';
import { reservationCreatedEvent } from './inventory-reservation-events.js';
import {
  EXPIRABLE_RESERVATION_SQL,
  OPEN_RESERVATION_STATUSES,
  loadReservationItems,
  mapReservation,
  mapReservationItem,
  newReservationCode,
  releaseLockedReservation,
  reservationEventHeader,
} from './postgres-reservation-support.js';
import {
  lowStockNotificationEvent,
  type InventoryNotificationEvent,
} from './inventory-notification-events.js';
import { loadNotificationRouting, notificationKeyOf } from './inventory-notification-routing.js';

type Row = QueryResultRow & Record<string, unknown>;

/**
 * Sửa hồ sơ thiết bị có đổi trạng thái: khoá dòng, đọc trạng thái trước, sửa, rồi ghi sự kiện
 * `inventory.asset.status-changed` vào outbox TRONG CÙNG transaction. Chỉ dòng `kind = 'ASSET'` mới phát sự kiện
 * (mã vật tư trong kho cũng có cột trạng thái nhưng không phải thiết bị).
 */
async function updateAssetWithStatusEvent(
  client: PoolClient,
  tenantId: string,
  code: string,
  runUpdate: (db: Pick<Pool, 'query'>) => Promise<{ rows: Row[] }>,
  context?: AssetChangeContext,
): Promise<Asset | null> {
  const before = (
    await client.query<Row>(
      `SELECT status, kind FROM inventory_schema.materials WHERE code = $1 FOR UPDATE`,
      [code],
    )
  ).rows[0];
  const row = (await runUpdate(client)).rows[0];
  if (!row) return null;
  if (before && before.kind === 'ASSET') {
    const event = assetStatusChangedEvent({
      assetId: str(row.id),
      assetCode: str(row.code),
      assetName: str(row.name),
      previousStatus: before.status,
      status: row.status,
      actorUserId: context?.actorUserId,
    });
    if (event) await writeInventoryOutbox(client, tenantId, event);
  }
  return mapAsset(row);
}

const str = (value: unknown): string => String(value);
const opt = (value: unknown): string | undefined =>
  value == null ? undefined : String(value);
const num = (value: unknown): number => Number(value ?? 0);
const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();

function mapBomLine(row: Row): AssetBomLine {
  return {
    id: str(row.id),
    materialCode: str(row.material_code),
    materialName: str(row.material_name),
    unit: str(row.unit),
    standardQuantity: num(row.standard_quantity),
    isCriticalSpare: Boolean(row.is_critical_spare),
    note: opt(row.note),
  };
}

function mapSettingsEntry(row: Row): SettingsEntry<unknown> {
  return {
    key: str(row.key),
    value: row.value,
    version: num(row.version),
    updatedAt: iso(row.updated_at),
    updatedBy: opt(row.updated_by),
  };
}

function mapWarehouse(row: Row): Warehouse {
  return {
    id: str(row.id),
    code: str(row.code),
    name: str(row.name),
    type: row.type as Warehouse['type'],
    orgUnitId: opt(row.org_unit_id),
    managerUserId: opt(row.manager_user_id),
    location: opt(row.location),
    locationLevels: Array.isArray(row.location_levels)
      ? row.location_levels.map((name) => String(name))
      : undefined,
    isActive: Boolean(row.is_active),
  };
}

function mapMaterial(row: Row): Material {
  return {
    id: str(row.id),
    code: str(row.code),
    name: str(row.name),
    category: row.category as Material['category'],
    unit: str(row.unit),
    minStock: num(row.min_stock),
    maxStock: num(row.max_stock),
    isSerialized: Boolean(row.is_serialized),
    // Dòng thiếu cột (câu SELECT liệt kê cột) rơi về suy từ cờ cũ, nên không bao giờ trả giá trị lạ.
    trackingMode: resolveTrackingMode({
      trackingMode: row.tracking_mode as MaterialTrackingMode | undefined,
      isSerialized: Boolean(row.is_serialized),
    }),
    barcode: opt(row.barcode),
    serialNumber: opt(row.serial_number),
    manufactureYear: row.manufacture_year === null || row.manufacture_year === undefined
      ? undefined
      : Number(row.manufacture_year),
    supplier: opt(row.supplier),
    manufacturer: opt(row.manufacturer),
    status: row.status ? (normalizeAssetStatus(String(row.status)) as Material['status']) : undefined,
    usageState: opt(row.usage_state),
    type: opt(row.type),
    purchasePrice: row.purchase_price === null || row.purchase_price === undefined
      ? undefined
      : Number(row.purchase_price),
    currency: opt(row.currency),
    isActive: Boolean(row.is_active),
    kind: row.kind === 'SERVICE' ? 'SERVICE' : 'STOCK',
    warrantyMonths: row.warranty_months == null ? undefined : Number(row.warranty_months),
    assignedEmployeeId: opt(row.assigned_employee_id),
    assignedAt: row.assigned_at ? iso(row.assigned_at) : undefined,
    assetCategory: opt(row.asset_category) as Material['assetCategory'],
    tradeMode: opt(row.trade_mode) as Material['tradeMode'],
    salePrice: row.sale_price == null ? undefined : Number(row.sale_price),
    vatRate: row.vat_rate == null ? undefined : Number(row.vat_rate),
    tradeCategory: opt(row.trade_category),
    description: opt(row.description),
    createdAt: row.created_at ? iso(row.created_at) : undefined,
    createdBy: opt(row.created_by),
  };
}

function mapCatalogItem(row: Row): InternalMaterialCatalogItem {
  const service = row.kind === 'SERVICE';
  const stocks = Array.isArray(row.stocks) ? (row.stocks as Row[]) : [];
  const byWarehouse = stocks.map((stock) => ({
    warehouseId: str(stock.warehouseId),
    warehouseCode: str(stock.warehouseCode),
    available: num(stock.available),
    avgCost: num(stock.avgCost),
  }));
  const total = Math.round(byWarehouse.reduce((sum, stock) => sum + stock.available, 0) * 1000) / 1000;
  return {
    id: str(row.id),
    code: str(row.code),
    name: str(row.name),
    unit: str(row.unit ?? ''),
    kind: service ? 'SERVICE' : 'STOCK',
    category: (opt(row.category) ?? null) as InternalMaterialCatalogItem['category'],
    isSerialized: Boolean(row.is_serialized),
    isActive: Boolean(row.is_active),
    warrantyMonths: row.warranty_months == null ? null : Number(row.warranty_months),
    salePrice: row.sale_price == null ? null : Number(row.sale_price),
    vatRate: row.vat_rate == null ? null : Number(row.vat_rate),
    tradeCategory: opt(row.trade_category) ?? null,
    avgCost: service ? null : num(row.avg_cost),
    availableByWarehouse: service ? null : byWarehouse,
    totalAvailable: service ? null : total,
    available: service ? 0 : total,
  };
}

function mapAsset(row: Row): Asset {
  return {
    id: str(row.id),
    code: str(row.code),
    internalCode: opt(row.internal_code),
    name: str(row.name),
    parentId: opt(row.parent_id),
    type: row.type as Asset['type'],
    orgUnitId: opt(row.org_unit_id),
    serialNumber: opt(row.serial_number),
    status: normalizeAssetStatus(opt(row.status)) as Asset['status'],
    criticality: row.criticality as Asset['criticality'],
    specs: (row.specs as Record<string, unknown>) ?? undefined,
    taskTemplate: (row.task_template as Asset['taskTemplate']) ?? [],
    qrCode: opt(row.qr_code),
    unit: opt(row.unit),
    // `null` là chưa khai báo; 0 là giá bằng không. Không gộp hai thứ này.
    purchasePrice: row.purchase_price == null ? undefined : num(row.purchase_price),
    currency: opt(row.currency),
    warrantyUntil: row.warranty_until ? iso(row.warranty_until).slice(0, 10) : undefined,
    manufactureYear: row.manufacture_year === null || row.manufacture_year === undefined
      ? undefined
      : Number(row.manufacture_year),
    supplier: opt(row.supplier),
    manufacturer: opt(row.manufacturer),
    usageState: opt(row.usage_state),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapInventory(row: Row): MaterialInventory {
  return {
    id: str(row.id),
    warehouseId: str(row.warehouse_id),
    locationId: opt(row.location_id),
    materialId: str(row.material_id),
    quantity: num(row.quantity),
    quantityReserved: num(row.quantity_reserved),
    quantityBlocked: num(row.quantity_blocked),
    available: num(row.available),
    avgCost: row.avg_cost == null ? undefined : num(row.avg_cost),
    updatedAt: iso(row.updated_at),
  };
}

export function mapTransaction(row: Row): InventoryTransaction {
  return {
    id: str(row.id),
    transactionCode: str(row.transaction_code),
    warehouseId: str(row.warehouse_id),
    locationId: opt(row.location_id),
    materialId: str(row.material_id),
    serialNumber: opt(row.serial_number),
    type: row.type as InventoryTransaction['type'],
    quantity: num(row.quantity),
    unitCost: num(row.unit_cost),
    referenceType: opt(row.reference_type),
    referenceId: opt(row.reference_id),
    workflowStatus: row.workflow_status as InventoryTransaction['workflowStatus'],
    note: opt(row.note),
    counterpartyType: opt(row.counterparty_type) as InventoryTransaction['counterpartyType'],
    counterpartyName: opt(row.counterparty_name),
    counterpartyAddress: opt(row.counterparty_address),
    counterpartyWarehouseId: opt(row.counterparty_warehouse_id),
    documentNumber: opt(row.document_number),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
    documentId: opt(row.document_id),
  };
}

function mapAssetTestRecord(row: Row): AssetTestRecord {
  return {
    id: str(row.id),
    assetId: str(row.asset_id),
    assetCode: opt(row.asset_code),
    testCode: str(row.test_code),
    testType: str(row.test_type),
    testDate: row.test_date ? iso(row.test_date).slice(0, 10) : '',
    nextTestDate: row.next_test_date ? iso(row.next_test_date).slice(0, 10) : undefined,
    resultStatus: row.result_status as AssetTestRecord['resultStatus'],
    measuredParameters: (row.measured_parameters as Record<string, unknown>) ?? {},
    leadTester: str(row.lead_tester),
    testingAgency: opt(row.testing_agency),
    certificateNumber: opt(row.certificate_number),
    attachmentUrls: Array.isArray(row.attachment_urls) ? (row.attachment_urls as string[]) : undefined,
    note: opt(row.note),
    createdAt: iso(row.created_at),
  };
}

function mapSerial(row: Row): SerialTracking {
  return {
    id: str(row.id),
    materialId: str(row.material_id),
    materialCode: opt(row.material_code),
    serialNumber: str(row.serial_number),
    internalCode: opt(row.internal_code),
    currentStatus: row.current_status as SerialTracking['currentStatus'],
    locationType: row.location_type as SerialTracking['locationType'],
    currentWarehouseId: opt(row.current_warehouse_id),
    currentAssetId: opt(row.current_asset_id),
    qualityStatus: (opt(row.quality_status) ?? undefined) as SerialTracking['qualityStatus'],
    stockState: (opt(row.stock_state) ?? undefined) as SerialTracking['stockState'],
    createdAt: iso(row.created_at),
  };
}

function newCode(prefix: string): string {
  const suffix = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
  return `${prefix}-${Date.now()}-${suffix}`;
}

export class PostgresInventoryStore implements InventoryStore {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
  ) {}

  /** Throws if the tenant's database reference was never registered by the guard. */
  private poolFor(tenantId: string): Promise<Pool> {
    return this.pools.forTenant(this.references.require(tenantId));
  }

  warehouse = {
    findByCode: async (tenantId: string, code: string): Promise<Warehouse | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.warehouses WHERE code = $1 LIMIT 1`,
        [code],
      );
      return result.rows[0] ? mapWarehouse(result.rows[0]) : null;
    },

    list: async (tenantId: string): Promise<Warehouse[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.warehouses WHERE is_active = true ORDER BY code`,
      );
      return result.rows.map(mapWarehouse);
    },

    /** Gồm cả kho đã ngừng dùng — màn Cài đặt phải thấy để bật lại được. */
    listAll: async (tenantId: string): Promise<Warehouse[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.warehouses ORDER BY code`,
      );
      return result.rows.map(mapWarehouse);
    },

    create: async (tenantId: string, input: CreateWarehouseRequest): Promise<Warehouse> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `INSERT INTO inventory_schema.warehouses (code, name, type, org_unit_id, location, is_active)
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING *`,
        [
          input.code,
          input.name,
          input.type ?? 'PHYSICAL',
          input.orgUnitId ?? null,
          input.location ?? null,
        ],
      );
      return mapWarehouse(result.rows[0]);
    },

    update: async (
      tenantId: string,
      code: string,
      patch: UpdateWarehouseRequest,
    ): Promise<Warehouse | null> => {
      const pool = await this.poolFor(tenantId);
      // COALESCE trên tham số NULL: bỏ trống một trường là giữ nguyên.
      const result = await pool.query<Row>(
        `UPDATE inventory_schema.warehouses
            SET name = COALESCE($2, name),
                type = COALESCE($3, type),
                location = COALESCE($4, location),
                is_active = COALESCE($5, is_active)
          WHERE code = $1
      RETURNING *`,
        [code, patch.name ?? null, patch.type ?? null, patch.location ?? null, patch.isActive ?? null],
      );
      return result.rows[0] ? mapWarehouse(result.rows[0]) : null;
    },

    /** Tổng tồn đang nằm trong kho — để chặn ngừng dùng một kho còn hàng. */
    stockTotal: async (tenantId: string, code: string): Promise<number> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT COALESCE(SUM(i.quantity), 0) AS n
           FROM inventory_schema.material_inventory i
           JOIN inventory_schema.warehouses w ON w.id = i.warehouse_id
          WHERE w.code = $1`,
        [code],
      );
      return num(result.rows[0]?.n ?? 0);
    },
  };

  /**
   * Vật tư và thiết bị dùng chung một bảng từ migration 0006.
   *
   * Mọi truy vấn ở nhóm này PHẢI lọc `kind IN ('STOCK', 'SERVICE')`; thiếu bộ lọc
   * thì thiết bị lọt vào danh sách vật tư. Dịch vụ (D6) nằm trong danh mục nhưng
   * sổ kho, giữ hàng, serial vẫn chỉ nhận STOCK.
   */
  material = {
    findByCode: async (tenantId: string, code: string): Promise<Material | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.materials WHERE (code = $1 OR UPPER(code) = UPPER($1)) AND kind IN ('STOCK', 'SERVICE') LIMIT 1`,
        [code],
      );
      return result.rows[0] ? mapMaterial(result.rows[0]) : null;
    },

    findAnyByCode: async (tenantId: string, code: string): Promise<Material | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.materials WHERE (code = $1 OR UPPER(code) = UPPER($1)) AND kind IN ('STOCK', 'SERVICE') LIMIT 1`,
        [code],
      );
      return result.rows[0] ? mapMaterial(result.rows[0]) : null;
    },

    codesMatching: async (tenantId: string, prefix: string, suffix: string): Promise<string[]> => {
      const pool = await this.poolFor(tenantId);
      const escape = (text: string) => text.replace(/[\\%_]/g, '\\$&');
      const result = await pool.query<Row>(
        `SELECT code FROM inventory_schema.materials WHERE upper(code) LIKE $1`,
        [`${escape(prefix.toUpperCase())}%${escape(suffix.toUpperCase())}`],
      );
      return result.rows.map((row) => str(row.code));
    },

    list: async (
      tenantId: string,
      includeInactive = false,
      filter?: { readonly locationText?: string },
    ): Promise<Material[]> => {
      const pool = await this.poolFor(tenantId);
      const whereClause = includeInactive
        ? `WHERE kind IN ('STOCK', 'SERVICE')`
        : `WHERE kind IN ('STOCK', 'SERVICE') AND is_active = true`;
      const locationText = filter?.locationText?.trim();
      // Lọc theo vị trí lưu trữ (0026): mặt hàng có ít nhất một vị trí ở kho nào đó khớp chuỗi.
      const locationClause = locationText
        ? `AND EXISTS (
             SELECT 1 FROM inventory_schema.material_storage_locations l
              WHERE l.material_id = materials.id AND l.location_text ILIKE $1)`
        : '';
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.materials ${whereClause} ${locationClause} ORDER BY code`,
        locationText ? [likePattern(locationText)] : [],
      );
      return result.rows.map(mapMaterial);
    },

    create: async (
      tenantId: string,
      input: CreateMaterialRequest,
      createdBy?: string,
      history?: { createdAt?: string; isActive?: boolean },
    ): Promise<Material> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `INSERT INTO inventory_schema.materials
           (code, name, category, type, unit, min_stock, max_stock, is_serialized, barcode,
            serial_number, manufacture_year, supplier, manufacturer,
            purchase_price, currency, is_active, kind, warranty_months,
            assigned_employee_id, assigned_at, asset_category, trade_mode, sale_price, created_by,
            trade_category, description, created_at, vat_rate, tracking_mode)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $26, $16, $17, $18, $19,
                 $20, $21, $22, $23, $24, $25, COALESCE($27::timestamptz, now()), $28, $29)
      RETURNING *`,
        [
          input.code,
          input.name,
          input.category,
          input.type?.trim() || null,
          input.unit,
          input.minStock ?? 0,
          input.maxStock ?? 0,
          input.isSerialized ?? false,
          input.barcode ?? null,
          input.serialNumber?.trim() || null,
          input.manufactureYear ?? null,
          input.supplier?.trim() || null,
          input.manufacturer?.trim() || null,
          input.purchasePrice ?? null,
          input.currency?.trim() || null,
          input.kind ?? 'STOCK',
          input.warrantyMonths ?? null,
          input.assignedEmployeeId?.trim() || null,
          input.assignedEmployeeId ? new Date().toISOString() : null,
          input.assetCategory ?? 'INDUSTRIAL',
          input.tradeMode?.trim() || null,
          input.salePrice ?? null,
          createdBy ?? null,
          input.tradeCategory?.trim() || null,
          input.description?.trim() || null,
          history?.isActive ?? true,
          history?.createdAt ?? null,
          input.vatRate ?? null,
          // Trigger `materials_sync_tracking_mode` giữ is_serialized khớp; app đã tính sẵn hai giá trị khớp nhau.
          resolveTrackingMode(input),
        ],
      );
      return mapMaterial(result.rows[0]);
    },

    update: async (
      tenantId: string,
      code: string,
      patch: UpdateMaterialRequest,
      history?: { createdBy?: string; createdAt?: string },
    ): Promise<Material | null> => {
      const pool = await this.poolFor(tenantId);
      // COALESCE trên tham số NULL: bỏ trống một trường là giữ nguyên.
      const result = await pool.query<Row>(
        `UPDATE inventory_schema.materials
            SET name = COALESCE($2, name),
                category = COALESCE($3, category),
                unit = COALESCE($4, unit),
                min_stock = COALESCE($5, min_stock),
                max_stock = COALESCE($6, max_stock),
                barcode = COALESCE($7, barcode),
                serial_number = COALESCE($8, serial_number),
                manufacture_year = COALESCE($9, manufacture_year),
                supplier = COALESCE($10, supplier),
                manufacturer = COALESCE($11, manufacturer),
                purchase_price = COALESCE($12, purchase_price),
                currency = COALESCE($13, currency),
                is_active = COALESCE($14, is_active),
                is_serialized = COALESCE($15, is_serialized),
                status = COALESCE($16, status),
                usage_state = COALESCE($17, usage_state),
                type = COALESCE($18, type),
                kind = COALESCE($19, kind),
                warranty_months = CASE WHEN $20::boolean THEN $21::integer ELSE warranty_months END,
                assigned_employee_id = COALESCE($22, assigned_employee_id),
                assigned_at = CASE WHEN $22 IS NOT NULL THEN now() ELSE assigned_at END,
                asset_category = COALESCE($23, asset_category),
                trade_mode = COALESCE($24, trade_mode),
                sale_price = COALESCE($25, sale_price),
                trade_category = COALESCE($26, trade_category),
                description = CASE WHEN $27::boolean THEN $28::text ELSE description END,
                -- Chỉ điền dấu vết khai báo cho mã chưa có người tạo; vế phải đọc giá trị trước khi cập nhật.
                created_by = CASE WHEN created_by IS NULL THEN $29::text ELSE created_by END,
                created_at = CASE WHEN created_by IS NULL AND $30::timestamptz IS NOT NULL THEN $30::timestamptz ELSE created_at END,
                vat_rate = CASE WHEN $31::boolean THEN $32::numeric ELSE vat_rate END
          WHERE code = $1 AND kind IN ('STOCK', 'SERVICE')
      RETURNING *`,
        [
          code,
          patch.name ?? null,
          patch.category ?? null,
          patch.unit ?? null,
          patch.minStock ?? null,
          patch.maxStock ?? null,
          patch.barcode ?? null,
          patch.serialNumber?.trim() || null,
          patch.manufactureYear ?? null,
          patch.supplier?.trim() || null,
          patch.manufacturer?.trim() || null,
          patch.purchasePrice ?? null,
          patch.currency?.trim() || null,
          patch.isActive ?? null,
          patch.isSerialized ?? null,
          normalizeAssetStatus(patch.status) ?? null,
          patch.usageState?.trim() || null,
          patch.type?.trim() || null,
          patch.kind ?? null,
          // `undefined` giữ nguyên, `null` xoá số tháng bảo hành.
          patch.warrantyMonths !== undefined,
          patch.warrantyMonths ?? null,
          patch.assignedEmployeeId?.trim() || null,
          patch.assetCategory ?? null,
          patch.tradeMode?.trim() || null,
          patch.salePrice ?? null,
          patch.tradeCategory?.trim() || null,
          // `undefined` giữ nguyên, chuỗi rỗng hoặc `null` xoá mô tả.
          patch.description !== undefined,
          patch.description?.trim() || null,
          history?.createdBy?.trim() || null,
          history?.createdAt ?? null,
          // `undefined` giữ nguyên, `null` xoá thuế suất VAT (về chưa khai).
          patch.vatRate !== undefined,
          patch.vatRate ?? null,
        ],
      );
      return result.rows[0] ? mapMaterial(result.rows[0]) : null;
    },

    countTransactions: async (tenantId: string, code: string): Promise<number> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT count(*)::int AS n
           FROM inventory_schema.inventory_transactions t
           JOIN inventory_schema.materials m ON m.id = t.material_id
          WHERE m.code = $1`,
        [code],
      );
      return num(result.rows[0]?.n ?? 0);
    },

    hasStockFootprint: async (tenantId: string, code: string): Promise<boolean> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT EXISTS (SELECT 1 FROM inventory_schema.material_inventory b WHERE b.material_id = m.id)
             OR EXISTS (SELECT 1 FROM inventory_schema.inventory_transactions t WHERE t.material_id = m.id)
             OR EXISTS (SELECT 1 FROM inventory_schema.reservation_items r WHERE r.material_id = m.id)
             OR EXISTS (SELECT 1 FROM inventory_schema.serial_tracking s WHERE s.material_id = m.id)
             OR EXISTS (SELECT 1 FROM inventory_schema.stock_document_lines l WHERE l.material_id = m.id)
             AS used
           FROM inventory_schema.materials m
          WHERE m.code = $1`,
        [code],
      );
      return Boolean(result.rows[0]?.used);
    },

    hasTrackingFootprint: async (tenantId: string, code: string): Promise<boolean> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT EXISTS (SELECT 1 FROM inventory_schema.material_inventory b WHERE b.material_id = m.id)
             OR EXISTS (SELECT 1 FROM inventory_schema.inventory_transactions t WHERE t.material_id = m.id)
             OR EXISTS (SELECT 1 FROM inventory_schema.reservation_items r WHERE r.material_id = m.id)
             OR EXISTS (SELECT 1 FROM inventory_schema.serial_tracking s WHERE s.material_id = m.id)
             OR EXISTS (SELECT 1 FROM inventory_schema.stock_document_lines l WHERE l.material_id = m.id)
             OR EXISTS (SELECT 1 FROM inventory_schema.lots l WHERE l.material_id = m.id)
             AS used
           FROM inventory_schema.materials m
          WHERE m.code = $1`,
        [code],
      );
      return Boolean(result.rows[0]?.used);
    },

    changeTrackingMode: async (
      tenantId: string,
      code: string,
      change: {
        readonly from: MaterialTrackingMode;
        readonly to: MaterialTrackingMode;
        readonly changedBy?: string;
        readonly reason?: string;
      },
    ): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        // Điều kiện `tracking_mode = from`: hai người đổi cùng lúc thì người sau không ghi đè lịch sử của người trước.
        const changed = await client.query<Row>(
          `UPDATE inventory_schema.materials
              SET tracking_mode = $2
            WHERE code = $1 AND kind IN ('STOCK', 'SERVICE') AND tracking_mode = $3
        RETURNING id`,
          [code, change.to, change.from],
        );
        const id = changed.rows[0]?.id;
        if (!id) {
          throw new InventoryError(
            'VALIDATION',
            `Cách theo dõi của mã ${code} vừa được người khác thay đổi. Hãy tải lại rồi thử lại.`,
          );
        }
        await client.query(
          `INSERT INTO inventory_schema.material_tracking_history
             (material_id, from_mode, to_mode, reason, changed_by)
           VALUES ($1, $2, $3, $4, $5::uuid)`,
          [id, change.from, change.to, change.reason?.trim() || null, change.changedBy ?? null],
        );
      });
    },

    unserializedStock: async (
      tenantId: string,
      code: string,
    ): Promise<{ warehouseCode: string; onHand: number; inStockSerials: number }[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `WITH m AS (SELECT id FROM inventory_schema.materials WHERE code = $1),
              stock AS (
                SELECT b.warehouse_id, SUM(b.quantity) AS on_hand
                  FROM inventory_schema.material_inventory b JOIN m ON m.id = b.material_id
                 GROUP BY b.warehouse_id),
              serials AS (
                SELECT s.current_warehouse_id AS warehouse_id, count(*) AS in_stock
                  FROM inventory_schema.serial_tracking s JOIN m ON m.id = s.material_id
                 WHERE s.stock_state = 'IN_STOCK'
                 GROUP BY s.current_warehouse_id)
         SELECT w.code AS warehouse_code, COALESCE(stock.on_hand, 0) AS on_hand,
                COALESCE(serials.in_stock, 0) AS in_stock
           FROM stock FULL JOIN serials ON serials.warehouse_id = stock.warehouse_id
           JOIN inventory_schema.warehouses w ON w.id = COALESCE(stock.warehouse_id, serials.warehouse_id)
          WHERE COALESCE(stock.on_hand, 0) <> COALESCE(serials.in_stock, 0)
          ORDER BY w.code`,
        [code],
      );
      return result.rows.map((row) => ({
        warehouseCode: str(row.warehouse_code),
        onHand: num(row.on_hand),
        inStockSerials: num(row.in_stock),
      }));
    },

    listLinks: async (tenantId: string, code: string): Promise<{ label: string; count: number }[]> => {
      const pool = await this.poolFor(tenantId);
      const found = await pool.query<Row>(
        `SELECT id::text AS id, assigned_employee_id IS NOT NULL AS assigned
           FROM inventory_schema.materials WHERE code = $1`,
        [code],
      );
      const row = found.rows[0];
      if (!row) return [];
      const id = str(row.id);
      const links: { label: string; count: number }[] = [];
      if (row.assigned) links.push({ label: 'đang cấp cho nhân viên', count: 1 });

      // Bảng của Kho trỏ vào mã: mọi khoá ngoại tới materials, cộng cột material_id của các bảng còn lại.
      const own: readonly [label: string, table: string, column: string][] = [
        ['số dư tồn', 'material_inventory', 'material_id'],
        ['bút toán kho', 'inventory_transactions', 'material_id'],
        ['điều chỉnh tồn', 'inventory_adjustments', 'material_id'],
        ['lô', 'lots', 'material_id'],
        ['theo dõi lô', 'lot_tracking', 'material_id'],
        ['giữ hàng', 'reservation_items', 'material_id'],
        ['serial', 'serial_tracking', 'material_id'],
        ['lịch sử serial', 'serial_movements', 'material_id'],
        ['dòng chứng từ kho', 'stock_document_lines', 'material_id'],
        ['dòng kiểm kê', 'stocktake_lines', 'material_id'],
        ['BOM thiết bị', 'asset_boms', 'material_id'],
        ['BOM thiết bị (là thiết bị cha)', 'asset_boms', 'asset_id'],
        ['lắp đặt', 'asset_installations', 'material_id'],
        ['lắp đặt (là thiết bị)', 'asset_installations', 'asset_id'],
        ['tài liệu thiết bị', 'asset_documents', 'asset_id'],
        ['nhật ký trạng thái', 'asset_status_logs', 'asset_id'],
        ['biên bản kiểm thử', 'asset_test_records', 'asset_id'],
        ['mã con', 'materials', 'parent_id'],
      ];
      // Nhãn, tên bảng và tên cột là hằng số ở trên (không đến từ người dùng); chỉ id là tham số.
      const ownCounts = await pool.query<Row>(
        own
          .map(
            ([label, table, column]) =>
              `SELECT '${label.replace(/'/g, "''")}'::text AS label, count(*)::int AS n
                 FROM inventory_schema.${table} WHERE ${column} = $1::uuid`,
          )
          .join(' UNION ALL '),
        [id],
      );
      for (const counted of ownCounts.rows) {
        const n = num(counted.n);
        if (n > 0) links.push({ label: str(counted.label), count: n });
      }

      // Phân hệ khác (CRM, bảo trì...) lưu mã theo cột material_id hoặc material_code; không biết trước tên
      // bảng nên dò theo tên cột, chỉ đọc. Bảng không tồn tại ở tenant này thì không có gì để dò.
      const columns = await pool.query<Row>(
        `SELECT table_schema, table_name, column_name
           FROM information_schema.columns
          WHERE column_name IN ('material_id', 'material_code')
            AND table_schema <> 'inventory_schema'
            AND right(table_schema, 7) = '_schema'
          ORDER BY table_schema, table_name, column_name`,
      );
      const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
      for (const column of columns.rows) {
        const schema = str(column.table_schema);
        const table = str(column.table_name);
        const name = str(column.column_name);
        const counted = await pool.query<Row>(
          `SELECT count(*)::int AS n FROM ${quote(schema)}.${quote(table)} WHERE ${quote(name)}::text = $1`,
          [name === 'material_id' ? id : code],
        );
        const n = num(counted.rows[0]?.n ?? 0);
        if (n > 0) links.push({ label: `${schema}.${table}`, count: n });
      }
      return links;
    },

    delete: async (tenantId: string, code: string): Promise<boolean> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query(`DELETE FROM inventory_schema.materials WHERE code = $1`, [code]);
      return (result.rowCount ?? 0) > 0;
    },

    catalog: async (
      tenantId: string,
      query: InternalMaterialCatalogQuery,
    ): Promise<InternalMaterialCatalogItem[]> => {
      const pool = await this.poolFor(tenantId);
      const where: string[] = [];
      const values: unknown[] = [];
      const push = (value: unknown): string => {
        values.push(value);
        return `$${values.length}`;
      };
      where.push(`m.kind = ANY(${push(query.kinds?.length ? [...query.kinds] : ['STOCK', 'SERVICE'])}::text[])`);
      // Tra theo id, mã thì trả cả mã đã ngừng dùng: bên gọi đang giữ tham chiếu tới chúng.
      if (query.ids?.length) where.push(`m.id = ANY(${push([...query.ids])}::uuid[])`);
      if (query.codes?.length) where.push(`m.code = ANY(${push([...query.codes])}::text[])`);
      if (!query.ids?.length && !query.codes?.length && !query.includeInactive) where.push('m.is_active = true');
      if (query.search) {
        const pattern = push(`%${query.search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`);
        where.push(`(m.code ILIKE ${pattern} OR m.name ILIKE ${pattern} OR m.trade_category ILIKE ${pattern})`);
      }
      if (query.tradeCategory) where.push(`lower(btrim(m.trade_category)) = lower(${push(query.tradeCategory)})`);
      if (query.cursor) where.push(`m.code > ${push(query.cursor)}`);
      const warehouseFilter = query.warehouseCode ? `AND w.code = ${push(query.warehouseCode)}` : '';
      const limit = query.limit ? `LIMIT ${push(query.limit + 1)}` : '';
      // Giá bình quân của mặt hàng: bình quân theo số lượng của các dòng tồn đang
      // có hàng; hết hàng ở mọi kho thì lấy giá bình quân cuối cùng còn ghi.
      const result = await pool.query<Row>(
        `SELECT m.id, m.code, m.name, m.unit, m.kind, m.category, m.is_serialized, m.is_active,
                m.warranty_months, m.sale_price, m.vat_rate, m.trade_category, stock.stocks,
                COALESCE(round(stock.value / NULLIF(stock.quantity, 0), 4), stock.fallback_avg, 0)
                  AS avg_cost
           FROM inventory_schema.materials m
           LEFT JOIN LATERAL (
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'warehouseId', b.warehouse_id, 'warehouseCode', w.code,
                        'available', b.available, 'avgCost', b.avg_cost
                      ) ORDER BY w.code
                    ) AS stocks,
                    SUM(GREATEST(b.quantity, 0) * b.avg_cost) AS value,
                    SUM(GREATEST(b.quantity, 0)) AS quantity,
                    MAX(b.avg_cost) AS fallback_avg
               FROM inventory_schema.material_inventory b
               JOIN inventory_schema.warehouses w ON w.id = b.warehouse_id
              WHERE b.material_id = m.id AND b.location_id IS NULL ${warehouseFilter}
           ) stock ON true
          WHERE ${where.join(' AND ')}
          ORDER BY m.code
          ${limit}`,
        values,
      );
      return result.rows.map(mapCatalogItem);
    },

    catalogFingerprint: async (
      tenantId: string,
      kinds: readonly MaterialKind[],
    ): Promise<InternalMaterialCatalogFingerprint> => {
      const pool = await this.poolFor(tenantId);
      // Giá, thuế suất rỗng ghi '<null>' để khác 0; danh mục rỗng ra md5('') cố định.
      const result = await pool.query<{ count: string; fingerprint: string }>(
        `SELECT count(*) AS count,
                md5(COALESCE(string_agg(
                  concat_ws('|', id::text, code, name, COALESCE(unit, ''),
                            COALESCE(sale_price::text, '<null>'), COALESCE(vat_rate::text, '<null>'),
                            is_active::text),
                  E'\n' ORDER BY id), '')) AS fingerprint
           FROM inventory_schema.materials
          WHERE kind = ANY($1::text[])`,
        [[...kinds]],
      );
      const row = result.rows[0];
      return { count: Number(row?.count ?? 0), fingerprint: String(row?.fingerprint ?? '') };
    },

    tradeCategories: async (tenantId: string, kinds: readonly MaterialKind[]): Promise<string[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<{ name: string }>(
        `SELECT min(btrim(trade_category)) AS name
           FROM inventory_schema.materials
          WHERE is_active = true AND kind = ANY($1::text[]) AND btrim(COALESCE(trade_category, '')) <> ''
          GROUP BY lower(btrim(trade_category))
          ORDER BY 1`,
        [[...kinds]],
      );
      return result.rows.map((row) => row.name);
    },
  };

  asset = {
    findByCode: async (tenantId: string, code: string): Promise<Asset | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.assets WHERE code = $1 LIMIT 1`,
        [code],
      );
      return result.rows[0] ? mapAsset(result.rows[0]) : null;
    },

    findAnyByCode: async (tenantId: string, code: string): Promise<Asset | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.assets WHERE code = $1 LIMIT 1`,
        [code],
      );
      return result.rows[0] ? mapAsset(result.rows[0]) : null;
    },

    list: async (tenantId: string): Promise<Asset[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.assets WHERE NOT (status = ANY($1::text[])) ORDER BY code`,
        [assetStatusEquivalents('DISPOSED')],
      );
      return result.rows.map(mapAsset);
    },

    create: async (
      tenantId: string,
      input: CreateAssetRequest,
      parentId?: string,
    ): Promise<Asset> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `INSERT INTO inventory_schema.assets
           (code, name, type, parent_id, status, criticality, internal_code,
            serial_number, qr_code, org_unit_id, specs, task_template,
            unit, purchase_price, currency, warranty_until)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb,
                 $13, $14, $15, $16)
      RETURNING *`,
        [
          input.code,
          input.name,
          input.type,
          parentId ?? null,
          normalizeAssetStatus(input.status) ?? 'OPERATING',
          input.criticality ?? 'MEDIUM',
          input.internalCode ?? null,
          input.serialNumber ?? null,
          input.qrCode ?? null,
          input.orgUnitId ?? null,
          JSON.stringify(input.specs ?? {}),
          JSON.stringify(input.taskTemplate ?? []),
          input.unit ?? null,
          input.purchasePrice ?? null,
          input.currency ?? null,
          input.warrantyUntil ?? null,
        ],
      );
      // VIEW `assets` không có cột nhóm tài sản (thêm sau ở migration 0019), nên ghi thẳng vào bảng gốc.
      if (input.assetCategory) {
        await pool.query(
          `UPDATE inventory_schema.materials SET asset_category = $2 WHERE code = $1 AND kind = 'ASSET'`,
          [input.code, input.assetCategory],
        );
      }
      return mapAsset(result.rows[0]);
    },

    countChildren: async (tenantId: string, code: string): Promise<number> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT count(*)::int AS n
           FROM inventory_schema.assets child
           JOIN inventory_schema.assets parent ON parent.id = child.parent_id
          WHERE parent.code = $1`,
        [code],
      );
      return num(result.rows[0]?.n ?? 0);
    },


    update: async (
      tenantId: string,
      code: string,
      patch: UpdateAssetRequest,
      parentId?: string | null,
      context?: AssetChangeContext,
    ): Promise<Asset | null> => {
      const pool = await this.poolFor(tenantId);
      // COALESCE trên tham số NULL: bỏ trống một trường nghĩa là giữ nguyên,
      // chứ không phải xoá trắng nó. Riêng cha thì cần phân biệt "không đổi"
      // (parentId === undefined) với "gỡ lên gốc" (parentCode === null), nên
      // dùng thêm một cờ boolean.
      const clearParent = patch.parentCode === null;
      const runUpdate = (db: Pick<Pool, 'query'>) => db.query<Row>(
        `UPDATE inventory_schema.assets
            SET specs = COALESCE($2::jsonb, specs),
                task_template = COALESCE($3::jsonb, task_template),
                name = COALESCE($4, name),
                status = COALESCE($5, status),
                criticality = COALESCE($6, criticality),
                internal_code = COALESCE($7, internal_code),
                serial_number = COALESCE($8, serial_number),
                qr_code = COALESCE($9, qr_code),
                org_unit_id = COALESCE($10, org_unit_id),
                parent_id = CASE WHEN $11 THEN NULL ELSE COALESCE($12, parent_id) END,
                unit = COALESCE($13, unit),
                purchase_price = COALESCE($14, purchase_price),
                currency = COALESCE($15, currency),
                warranty_until = COALESCE($16, warranty_until),
                manufacture_year = COALESCE($17, manufacture_year),
                supplier = COALESCE($18, supplier),
                manufacturer = COALESCE($19, manufacturer),
                usage_state = COALESCE($20, usage_state),
                type = COALESCE($21, type),
                updated_at = now()
          WHERE code = $1
      RETURNING *`,
        [
          code,
          patch.specs === undefined ? null : JSON.stringify(patch.specs),
          patch.taskTemplate === undefined ? null : JSON.stringify(patch.taskTemplate),
          patch.name ?? null,
          normalizeAssetStatus(patch.status) ?? null,
          patch.criticality ?? null,
          patch.internalCode ?? null,
          patch.serialNumber ?? null,
          patch.qrCode ?? null,
          patch.orgUnitId ?? null,
          clearParent,
          parentId ?? null,
          patch.unit ?? null,
          patch.purchasePrice ?? null,
          patch.currency ?? null,
          patch.warrantyUntil ?? null,
          patch.manufactureYear ?? null,
          patch.supplier?.trim() || null,
          patch.manufacturer?.trim() || null,
          patch.usageState?.trim() || null,
          patch.type?.trim() || null,
        ],
      );
      // Đổi trạng thái (thanh lý, khôi phục...) phải phát sự kiện cùng transaction với thay đổi, để Bảo trì không
      // bao giờ thấy thiết bị đã thanh lý mà sự kiện lại mất (hay sự kiện đi mà thay đổi bị huỷ).
      if (normalizeAssetStatus(patch.status) === undefined) {
        const result = await runUpdate(pool);
        return result.rows[0] ? mapAsset(result.rows[0]) : null;
      }
      return inTransaction(pool, (client) =>
        updateAssetWithStatusEvent(client, tenantId, code, runUpdate, context),
      );
    },
  };

  inventory = {
    findByMaterialAndWarehouse: async (
      tenantId: string,
      materialCode: string,
      warehouseCode: string,
    ): Promise<MaterialInventory | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT mi.* FROM inventory_schema.material_inventory mi
         JOIN inventory_schema.materials m ON mi.material_id = m.id
         JOIN inventory_schema.warehouses w ON mi.warehouse_id = w.id
         WHERE m.code = $1 AND w.code = $2 LIMIT 1`,
        [materialCode, warehouseCode],
      );
      return result.rows[0] ? mapInventory(result.rows[0]) : null;
    },

    listByWarehouse: async (
      tenantId: string,
      warehouseCode: string,
    ): Promise<MaterialInventory[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT mi.* FROM inventory_schema.material_inventory mi
         JOIN inventory_schema.warehouses w ON mi.warehouse_id = w.id
         WHERE w.code = $1 ORDER BY mi.updated_at DESC`,
        [warehouseCode],
      );
      return result.rows.map(mapInventory);
    },

    availableByMaterial: async (tenantId: string): Promise<Map<string, number>> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<{ code: string; available: string }>(
        `SELECT m.code, COALESCE(SUM(mi.available), 0) AS available
           FROM inventory_schema.materials m
           LEFT JOIN inventory_schema.material_inventory mi ON mi.material_id = m.id
          WHERE m.kind = 'STOCK'
          GROUP BY m.code`,
      );
      return new Map(result.rows.map((row) => [row.code, Number(row.available)]));
    },
  };

  item = {
    /**
     * Lắp một vật tư đang trong kho vào một node của cây.
     *
     * Đổi `kind` sang ASSET và gắn `parent_id`. KHÔNG đụng một dòng nào của sổ
     * cái: số lượng tồn vẫn nguyên, chỉ là mã này chuyển từ danh sách kho sang
     * cây lắp đặt. Nhờ vậy thao tác đảo ngược được bằng `returnToStock` mà không
     * mất lịch sử nhập/xuất.
     */
    /**
     * Số lượng đang lắp của TỪNG ĐƠN VỊ trên cây — cộng ngược từ sổ cái.
     *
     * `reference_id` trỏ tới chính đơn vị đã lắp (một dòng vật tư riêng), còn
     * `material_id` trỏ tới mã gốc trong kho mà nó lấy ra. Nhờ vậy không cần cột
     * nào ghi "đơn vị này vốn là mã gì" — sổ cái đã là nơi duy nhất biết điều đó.
     *
     * Bút toán lắp mang số ÂM (xuất kho) nên đảo dấu tổng là ra số đang nằm trên
     * đơn vị; bút toán tháo mang số dương và tự trừ đi. `HAVING` loại các đơn vị
     * đã tháo hết, kể cả sau nhiều vòng lắp–tháo.
     */
    listInstalled: async (tenantId: string): Promise<InstalledMaterial[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT u.id   AS unit_id,
                u.code AS unit_code,
                m.code AS material_code,
                m.name AS material_name,
                m.unit AS unit,
                -SUM(t.quantity) AS quantity
           FROM inventory_schema.inventory_transactions t
           JOIN inventory_schema.materials u ON u.id = t.reference_id
           JOIN inventory_schema.materials m ON m.id = t.material_id
          WHERE t.reference_type = 'asset'
          GROUP BY u.id, u.code, m.code, m.name, m.unit
         HAVING -SUM(t.quantity) > 0
          ORDER BY u.code`,
      );
      return result.rows.map((row) => ({
        unitId: String(row.unit_id),
        unitCode: String(row.unit_code),
        materialCode: String(row.material_code),
        materialName: String(row.material_name),
        quantity: num(row.quantity),
        unit: row.unit ? String(row.unit) : undefined,
      }));
    },

    /**
     * Sinh một ĐƠN VỊ ĐÃ LẮP: một dòng vật tư mới, `kind='ASSET'`, treo dưới cha.
     *
     * Phải là dòng riêng chứ không lật cờ mã gốc, vì `code` là UNIQUE: một mã kho
     * lắp ở hai chỗ không thể là một dòng. Và vì nó là dòng vật tư bình thường,
     * nó lại mang được con — mọi vật tư trên cây đều lắp tiếp được, không có cấp
     * nào là cấp cuối.
     *
     * Mã tự sinh dạng `<mã gốc>@<số>`, số lấy từ mã lớn nhất đang có nên không
     * đụng nhau kể cả khi hai người lắp cùng lúc (cả khối nằm trong một
     * transaction, dòng cha đã bị khoá).
     */
    /**
     * Hồ sơ ĐẦY ĐỦ của một mã, bất kể nó đang trong kho hay đã lắp.
     *
     * `asset.findByCode` đi qua view `assets` vốn lọc `kind = 'ASSET'`, nên mã
     * kho tra bằng đường đó luôn ra rỗng — đó là lý do trước đây chỉ mở được hồ
     * sơ từ cây thiết bị. Đọc thẳng bảng gốc thì mọi mã đều có hồ sơ.
     */
    findProfile: async (tenantId: string, code: string): Promise<Asset | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.materials WHERE code = $1 LIMIT 1`,
        [code],
      );
      return result.rows[0] ? mapAsset(result.rows[0]) : null;
    },

    /**
     * Sửa hồ sơ của một mã bất kể loại.
     *
     * Hai bảng đích khác nhau (view `assets` lọc theo kind) nên bên gọi phải
     * biết chọn đường — mà bên gọi là một hộp thoại chung cho mọi mã. Gom việc
     * chọn đường vào đây, ghi thẳng bảng gốc.
     */
    updateProfile: async (
      tenantId: string,
      code: string,
      patch: UpdateAssetRequest,
      parentId?: string | null,
      context?: AssetChangeContext,
    ): Promise<Asset | null> => {
      const pool = await this.poolFor(tenantId);
      const clearParent = parentId === null;
      const runUpdate = (db: Pick<Pool, 'query'>) => db.query<Row>(
        `UPDATE inventory_schema.materials
            SET specs = COALESCE($2::jsonb, specs),
                task_template = COALESCE($3::jsonb, task_template),
                name = COALESCE($4, name),
                status = COALESCE($5, status),
                criticality = COALESCE($6, criticality),
                internal_code = COALESCE($7, internal_code),
                serial_number = COALESCE($8, serial_number),
                qr_code = COALESCE($9, qr_code),
                org_unit_id = COALESCE($10, org_unit_id),
                parent_id = CASE WHEN $11 THEN NULL ELSE COALESCE($12, parent_id) END,
                unit = COALESCE($13, unit),
                purchase_price = COALESCE($14, purchase_price),
                currency = COALESCE($15, currency),
                warranty_until = COALESCE($16, warranty_until),
                manufacture_year = COALESCE($17, manufacture_year),
                supplier = COALESCE($18, supplier),
                manufacturer = COALESCE($19, manufacturer),
                usage_state = COALESCE($20, usage_state),
                type = COALESCE($21, type),
                updated_at = now()
          WHERE code = $1
      RETURNING *`,
        [
          code,
          patch.specs === undefined ? null : JSON.stringify(patch.specs),
          patch.taskTemplate === undefined ? null : JSON.stringify(patch.taskTemplate),
          patch.name ?? null,
          normalizeAssetStatus(patch.status) ?? null,
          patch.criticality ?? null,
          patch.internalCode ?? null,
          patch.serialNumber ?? null,
          patch.qrCode ?? null,
          patch.orgUnitId ?? null,
          clearParent,
          parentId ?? null,
          patch.unit ?? null,
          patch.purchasePrice ?? null,
          patch.currency ?? null,
          patch.warrantyUntil ?? null,
          patch.manufactureYear ?? null,
          patch.supplier?.trim() || null,
          patch.manufacturer?.trim() || null,
          patch.usageState?.trim() || null,
          patch.type?.trim() || null,
        ],
      );
      if (normalizeAssetStatus(patch.status) === undefined) {
        const result = await runUpdate(pool);
        return result.rows[0] ? mapAsset(result.rows[0]) : null;
      }
      return inTransaction(pool, (client) =>
        updateAssetWithStatusEvent(client, tenantId, code, runUpdate, context),
      );
    },

    createInstalledUnit: async (
      tenantId: string,
      code: string,
      parentCode?: string,
    ): Promise<{ unitId: string; unitCode: string; sourceId: string } | 'not_found'> => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const source = await client.query<Row>(
          `SELECT id, name, unit, specs FROM inventory_schema.materials WHERE code = $1`,
          [code],
        );
        if (!source.rows[0]) return 'not_found' as const;

        let parentDbId: string | null = null;
        if (parentCode?.trim()) {
          const parent = await client.query<Row>(
            `SELECT id FROM inventory_schema.materials WHERE code = $1 FOR UPDATE`,
            [parentCode.trim()],
          );
          if (!parent.rows[0]) return 'not_found' as const;
          parentDbId = String(parent.rows[0].id);
        }

        const created = await client.query<Row>(
          `WITH next AS (
             SELECT COALESCE(MAX(SUBSTRING(code FROM '@([0-9]+)$')::int), 0) + 1 AS seq
               FROM inventory_schema.materials
              WHERE code LIKE $1 || '@%'
           )
           INSERT INTO inventory_schema.materials
             (code, name, kind, parent_id, unit, specs, status, criticality,
              is_active, min_stock, max_stock, is_serialized)
           SELECT $1 || '@' || next.seq, $2, 'ASSET', $3, $4, $5,
                  'OPERATING', 'MEDIUM', true, 0, 0, false
             FROM next
           RETURNING id, code`,
          [
            code,
            String(source.rows[0].name),
            parentDbId,
            source.rows[0].unit ?? null,
            source.rows[0].specs ?? {},
          ],
        );

        return {
          unitId: String(created.rows[0].id),
          unitCode: String(created.rows[0].code),
          sourceId: String(source.rows[0].id),
        };
      });
    },

    /**
     * Đơn vị đã tháo hết thì NGỪNG DÙNG, không xoá.
     *
     * Giữ đúng luật của kho: dòng nào đã có bút toán trỏ vào thì không biến mất,
     * nếu không lịch sử lắp–tháo của nó thành mồ côi.
     */
    deactivateUnit: async (tenantId: string, unitCode: string): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await pool.query(
        `UPDATE inventory_schema.materials
            SET is_active = false, status = 'DISPOSED', parent_id = NULL, updated_at = now()
          WHERE code = $1 AND kind = 'ASSET'`,
        [unitCode],
      );
    },

    installedTracking: async (tenantId: string, itemId: string): Promise<InstalledTracking> => {
      const pool = await this.poolFor(tenantId);
      // Bút toán lắp cũ (trước khi đi qua chứng từ) ghi giá 0: bỏ qua, để bên gọi
      // dùng bình quân hiện tại thay vì kéo giá vốn về 0.
      const cost = await pool.query<Row>(
        `SELECT SUM(-t.quantity * t.unit_cost) / NULLIF(SUM(-t.quantity), 0) AS unit_cost
           FROM inventory_schema.inventory_transactions t
          WHERE t.reference_type = 'asset' AND t.reference_id = $1
            AND t.quantity < 0 AND t.unit_cost > 0`,
        [itemId],
      );
      // Serial còn Đã xuất mà lần luân chuyển kho gần nhất là chứng từ lắp vào đơn vị này.
      const serials = await pool.query<Row>(
        `SELECT s.serial_number
           FROM inventory_schema.serial_tracking s
           JOIN LATERAL (
             SELECT mv.source_type, mv.source_id
               FROM inventory_schema.serial_movements mv
              WHERE mv.serial_id = s.id AND mv.movement_type <> 'QUALITY_CHANGE'
              ORDER BY mv.occurred_at DESC, mv.id DESC
              LIMIT 1
           ) last ON true
          WHERE s.stock_state = 'ISSUED'
            AND last.source_type = 'asset' AND last.source_id = $1
          ORDER BY s.serial_number`,
        [itemId],
      );
      // Lô: xuất lắp trừ nhập tháo (kể cả chứng từ đảo) của các chứng từ gắn đơn vị.
      const lots = await pool.query<Row>(
        `SELECT lot.lot_no,
                SUM(CASE WHEN l.direction = 'OUT' THEN l.quantity ELSE -l.quantity END) AS quantity
           FROM inventory_schema.stock_document_lines l
           JOIN inventory_schema.stock_documents d ON d.id = l.document_id
           JOIN inventory_schema.lots lot ON lot.id = l.lot_id
          WHERE d.status = 'POSTED' AND d.source_type = 'asset' AND d.source_id = $1
          GROUP BY lot.lot_no, lot.expires_on
         HAVING SUM(CASE WHEN l.direction = 'OUT' THEN l.quantity ELSE -l.quantity END) > 0
          ORDER BY lot.expires_on NULLS LAST, lot.lot_no`,
        [itemId],
      );
      const unitCost = cost.rows[0]?.unit_cost;
      return {
        unitCost: unitCost == null ? undefined : Math.round(Number(unitCost) * 10_000) / 10_000,
        serials: serials.rows.map((row) => String(row.serial_number)),
        lots: lots.rows.map((row) => ({ lotNo: String(row.lot_no), quantity: num(row.quantity) })),
      };
    },

    outstandingSerials: async (tenantId: string, materialCode: string, itemId?: string): Promise<string[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT s.serial_number
           FROM inventory_schema.serial_tracking s
           JOIN inventory_schema.materials m ON m.id = s.material_id
           LEFT JOIN LATERAL (
             SELECT mv.source_type, mv.source_id
               FROM inventory_schema.serial_movements mv
              WHERE mv.serial_id = s.id AND mv.movement_type <> 'QUALITY_CHANGE'
              ORDER BY mv.occurred_at DESC, mv.id DESC
              LIMIT 1
           ) last ON true
          WHERE m.code = $1
            AND (s.stock_state = 'ISSUED' OR (s.stock_state IS NULL AND s.current_warehouse_id IS NULL))
          ORDER BY (last.source_type = 'asset' AND last.source_id = $2::uuid) IS TRUE DESC,
                   s.created_at, upper(btrim(s.serial_number)), s.id`,
        [materialCode, itemId ?? null],
      );
      return result.rows.map((row) => String(row.serial_number));
    },

    /**
     * Tháo một vật tư khỏi cây, trả về kho.
     *
     * Gỡ `parent_id` và đưa `kind` về STOCK. Vật tư đang có con thì KHÔNG cho
     * tháo: con sẽ mồ côi giữa cây, và người dùng không có cách nào thấy chúng
     * nữa ngoài việc tra thẳng database.
     */
    returnToStock: async (tenantId: string, code: string): Promise<'ok' | 'has_children' | 'not_found'> => {
      const pool = await this.poolFor(tenantId);
      const children = await pool.query<{ count: string }>(
        `SELECT count(*) AS count FROM inventory_schema.materials c
          WHERE c.parent_id = (SELECT id FROM inventory_schema.materials WHERE code = $1)`,
        [code],
      );
      if (Number(children.rows[0]?.count ?? 0) > 0) return 'has_children';
      /**
       * `category` phải có giá trị khi `kind = 'STOCK'` (ràng buộc
       * `materials_stock_requires_category`). Thiết bị thì `category` rỗng —
       * nó không thuộc nhóm vật tư nào cả — nên tháo thẳng về kho sẽ vi phạm
       * ràng buộc và trả 500.
       *
       * Điền `SPARE_PART` cho những mã chưa có nhóm: thứ vừa tháo khỏi một cụm
       * thiết bị chính là phụ tùng của cụm đó. Mã đã có nhóm thì giữ nguyên.
       */
      const result = await pool.query(
        `UPDATE inventory_schema.materials
            SET kind = 'STOCK',
                parent_id = NULL,
                category = COALESCE(category, 'SPARE_PART'),
                updated_at = now()
          WHERE code = $1`,
        [code],
      );
      return (result.rowCount ?? 0) > 0 ? 'ok' : 'not_found';
    },

    listAll: async (tenantId: string): Promise<InventoryItem[]> => {
      const pool = await this.poolFor(tenantId);
      /**
       * `roots` leo ngược cây `parent_id` để tìm gốc của mỗi nhánh.
       *
       * Dùng CTE đệ quy chứ không leo bằng vòng lặp ở tầng ứng dụng: cây thiết
       * bị sâu vài tầng, leo ở JavaScript là mỗi tầng một lượt truy vấn.
       * `cycle` chặn dữ liệu hỏng (A là cha của B, B là cha của A) làm treo.
       */
      const result = await pool.query<Row>(
        `WITH RECURSIVE roots AS (
           SELECT id, id AS root_id, ARRAY[id] AS seen FROM inventory_schema.materials
            WHERE parent_id IS NULL
           UNION ALL
           SELECT m.id, r.root_id, r.seen || m.id
             FROM inventory_schema.materials m
             JOIN roots r ON m.parent_id = r.id
            WHERE NOT m.id = ANY(r.seen)
         ),
         stock AS (
           SELECT material_id, COALESCE(SUM(available), 0) AS available
             FROM inventory_schema.material_inventory GROUP BY material_id
         )
         SELECT m.code, m.name, m.kind, m.unit, m.category, m.type, m.status,
                COALESCE(s.available, 0) AS available,
                m.usage_state,
                p.code AS installed_at_code, p.name AS installed_at_name,
                rt.code AS root_code, rt.name AS root_name
           FROM inventory_schema.materials m
           LEFT JOIN stock s ON s.material_id = m.id
           LEFT JOIN inventory_schema.materials p ON p.id = m.parent_id
           LEFT JOIN roots r ON r.id = m.id
           LEFT JOIN inventory_schema.materials rt ON rt.id = r.root_id AND rt.id <> m.id
          WHERE m.is_active
          ORDER BY m.kind, m.name`,
      );
      return result.rows.map((row) => ({
        code: String(row.code),
        name: String(row.name),
        kind: row.kind === 'ASSET' ? ('ASSET' as const) : ('STOCK' as const),
        unit: row.unit ? String(row.unit) : undefined,
        category: row.category ? (String(row.category) as InventoryItem['category']) : undefined,
        type: row.type ? (String(row.type) as InventoryItem['type']) : undefined,
        usageState: opt(row.usage_state),
        status: row.status ? (String(row.status) as InventoryItem['status']) : undefined,
        available: Number(row.available ?? 0),
        installedAtCode: row.installed_at_code ? String(row.installed_at_code) : undefined,
        installedAtName: row.installed_at_name ? String(row.installed_at_name) : undefined,
        rootCode: row.root_code ? String(row.root_code) : undefined,
        rootName: row.root_name ? String(row.root_name) : undefined,
      }));
    },
  };

  transaction = {
    /**
     * Appends a ledger row and moves the balance in the same transaction.
     * material_inventory is a derived cache of the ledger, never edited on its own.
     */
    append: async (
      tenantId: string,
      input: AppendTransactionInput,
    ): Promise<InventoryTransaction> => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const { warehouseId, materialId } = await this.resolveIds(
          client,
          input.warehouseCode,
          input.materialCode,
        );

        const inserted = await client.query<Row>(
          `INSERT INTO inventory_schema.inventory_transactions
             (id, transaction_code, warehouse_id, material_id, serial_number, type,
              quantity, unit_cost, reference_type, reference_id, workflow_status, note, created_by)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, 'APPROVED', $10, $11)
           RETURNING *`,
          [
            newCode('TXN'),
            warehouseId,
            materialId,
            input.serialNumber ?? null,
            input.type,
            input.quantity,
            input.unitCost ?? 0,
            input.referenceType ?? null,
            input.referenceId ?? null,
            input.note ?? null,
            input.createdBy,
          ],
        );

        if (input.quantity >= 0) {
          // Nhập: dựng dòng tồn nếu chưa có. Khoá duy nhất là NULLS NOT DISTINCT
          // (migration 0002) nên dòng cấp kho, vốn mang location NULL, va chạm
          // thật sự thay vì nhân đôi.
          await client.query(
            `INSERT INTO inventory_schema.material_inventory
               (id, warehouse_id, location_id, material_id, quantity, quantity_reserved, updated_at)
             VALUES (gen_random_uuid(), $1, NULL, $2, $3, 0, now())
             ON CONFLICT (warehouse_id, location_id, material_id)
             DO UPDATE SET quantity = inventory_schema.material_inventory.quantity + EXCLUDED.quantity,
                           updated_at = now()`,
            [warehouseId, materialId, input.quantity],
          );
        } else {
          /**
           * Xuất: trừ bình thường, nhưng KHÔNG được xuống dưới 0.
           *
           * Điều kiện nằm ngay trong mệnh đề WHERE chứ không phải một lần đọc
           * rồi so sánh ở tầng trên: hai thủ kho cùng xuất một mã trong cùng một
           * khoảnh khắc thì cả hai đều đọc thấy còn đủ, rồi cả hai cùng ghi. Đặt
           * ở đây thì hàng thứ hai bị khoá dòng chặn lại và tính trên số dư đã
           * cập nhật.
           *
           * Không có dòng tồn nào cũng rơi vào nhánh này: rowCount = 0, tức xuất
           * một mã chưa từng nhập kho — cũng phải từ chối.
           *
           * Kiểm theo tồn khả dụng (tồn trừ phần đã giữ), như đường ghi sổ chứng
           * từ (T1-09): lắp vật tư không được lấy hàng đã giữ cho đơn khác.
           */
          const moved = await client.query(
            `UPDATE inventory_schema.material_inventory
                SET quantity = quantity + $3, updated_at = now()
              WHERE warehouse_id = $1 AND location_id IS NULL AND material_id = $2
                AND quantity - quantity_reserved - quantity_blocked + $3 >= 0`,
            [warehouseId, materialId, input.quantity],
          );

          if ((moved.rowCount ?? 0) === 0) {
            const current = await client.query<{ available: string }>(
              `SELECT quantity - quantity_reserved - quantity_blocked AS available
                 FROM inventory_schema.material_inventory
                WHERE warehouse_id = $1 AND location_id IS NULL AND material_id = $2`,
              [warehouseId, materialId],
            );
            const available = Math.max(num(current.rows[0]?.available ?? 0), 0);
            // Cả bút toán vừa chèn ở trên cũng bị cuốn theo khi transaction rollback.
            throw new InsufficientStockError(
              input.materialCode,
              Math.abs(input.quantity),
              available,
              input.warehouseCode,
            );
          }
        }

        const lowStock = await client.query<Row>(
          `SELECT material.id, material.code, material.name, material.min_stock,
                  COALESCE(SUM(balance.available), 0) AS available
             FROM inventory_schema.materials material
             LEFT JOIN inventory_schema.material_inventory balance
               ON balance.material_id = material.id
            WHERE material.id = $1
            GROUP BY material.id, material.code, material.name, material.min_stock
           HAVING material.min_stock > 0
              AND COALESCE(SUM(balance.available), 0) < material.min_stock`,
          [materialId],
        );
        if (lowStock.rows[0]) {
          const row = lowStock.rows[0];
          await writeInventoryOutbox(
            client,
            tenantId,
            lowStockNotificationEvent({
              alertId: str(inserted.rows[0].id),
              materialId: str(row.id),
              materialCode: str(row.code),
              materialName: str(row.name),
              available: num(row.available),
              minimum: num(row.min_stock),
            }),
          );
        }

        return mapTransaction(inserted.rows[0]);
      });
    },

    listRecent: async (tenantId: string, limit: number): Promise<InventoryTransaction[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.inventory_transactions
         ORDER BY created_at DESC LIMIT $1`,
        [limit],
      );
      return result.rows.map(mapTransaction);
    },

    listByMaterial: async (
      tenantId: string,
      materialCode: string,
      limit: number,
    ): Promise<InventoryTransaction[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT t.* FROM inventory_schema.inventory_transactions t
           JOIN inventory_schema.materials m ON m.id = t.material_id
          WHERE m.code = $1
          ORDER BY t.created_at DESC LIMIT $2`,
        [materialCode, limit],
      );
      return result.rows.map(mapTransaction);
    },

    findByCode: async (
      tenantId: string,
      transactionCode: string,
    ): Promise<InventoryTransaction | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.inventory_transactions WHERE transaction_code = $1 LIMIT 1`,
        [transactionCode],
      );
      return result.rows[0] ? mapTransaction(result.rows[0]) : null;
    },

    listByReference: async (
      tenantId: string,
      referenceType: string,
      referenceId: string,
    ): Promise<InventoryTransaction[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.inventory_transactions
         WHERE reference_type = $1 AND reference_id = $2 ORDER BY created_at DESC`,
        [referenceType, referenceId],
      );
      return result.rows.map(mapTransaction);
    },
  };

  reservation = {
    create: async (tenantId: string, input: CreateReservationInput): Promise<Reservation> => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        // Chèn phiếu trước. Hai lời gọi cùng khoá chạy song song: bên sau chờ ở
        // khoá duy nhất; bên trước commit thì bên sau rơi vào DO NOTHING và đọc
        // lại kết quả của bên trước, bên trước rollback (thiếu tồn) thì bên sau
        // tự giữ như thường.
        const header = await client.query<Row>(
          `INSERT INTO inventory_schema.reservations
             (id, reservation_code, reference_type, reference_id, status, expires_at, created_by,
              source_type, source_id, idempotency_key, request_hash)
           VALUES (gen_random_uuid(), $1, $2, $3, 'RESERVED', $4, $5, $6, $7, $8, $9)
           ON CONFLICT (idempotency_key) DO NOTHING
           RETURNING *`,
          [
            newReservationCode(),
            input.referenceType,
            input.referenceId ?? null,
            input.expiresAt ?? null,
            input.createdBy,
            input.sourceType ?? null,
            input.sourceId ?? null,
            input.idempotencyKey ?? null,
            input.requestHash ?? null,
          ],
        );
        if (!header.rows[0]) {
          const winner = await client.query<Row>(
            `SELECT * FROM inventory_schema.reservations WHERE idempotency_key = $1`,
            [input.idempotencyKey],
          );
          if (opt(winner.rows[0]?.request_hash) !== input.requestHash) {
            throw new IdempotencyKeyConflictError(String(input.idempotencyKey));
          }
          return mapReservation(
            winner.rows[0],
            await loadReservationItems(client, str(winner.rows[0].id)),
          );
        }
        const reservationRow = header.rows[0];
        const reservationId = str(reservationRow.id);

        const lines = await this.resolveReservationLines(client, input.items);
        // Khoá dòng tồn theo thứ tự (warehouse_id, material_id) như đường ghi sổ
        // chứng từ, để hai giữ hàng chạm cùng các mã không khoá chéo nhau.
        const locked = await client.query<Row>(
          `SELECT b.id, b.warehouse_id, b.material_id, b.quantity, b.quantity_reserved,
                  b.quantity_blocked
             FROM inventory_schema.material_inventory b
             JOIN unnest($1::uuid[], $2::uuid[]) AS k(warehouse_id, material_id)
               ON k.warehouse_id = b.warehouse_id AND k.material_id = b.material_id
            WHERE b.location_id IS NULL
            ORDER BY b.warehouse_id, b.material_id
            FOR UPDATE OF b`,
          [lines.map((line) => line.warehouseId), lines.map((line) => line.materialId)],
        );
        const balances = new Map(
          locked.rows.map((row) => [
            `${str(row.warehouse_id)}|${str(row.material_id)}`,
            {
              id: str(row.id),
              available: num(row.quantity) - num(row.quantity_reserved) - num(row.quantity_blocked),
            },
          ]),
        );

        // Tất cả hoặc không (Q4): kiểm hết các dòng rồi mới báo, để bên gọi thấy
        // mọi dòng thiếu một lần.
        const shortages: ReservationShortage[] = [];
        for (const line of lines) {
          const balance = balances.get(`${line.warehouseId}|${line.materialId}`);
          const available = Math.round((balance?.available ?? 0) * 1000) / 1000;
          if (!balance || available < line.quantity) {
            shortages.push({
              materialId: line.materialId,
              materialCode: line.materialCode,
              warehouseId: line.warehouseId,
              warehouseCode: line.warehouseCode,
              requested: line.quantity,
              available: Math.max(available, 0),
            });
          }
        }
        if (shortages.length > 0) throw new ReservationInsufficientStockError(shortages);

        const items: ReservationItem[] = [];
        for (const line of lines) {
          const itemRow = await client.query<Row>(
            `INSERT INTO inventory_schema.reservation_items
               (id, reservation_id, warehouse_id, material_id, quantity_reserved, quantity_issued)
             VALUES (gen_random_uuid(), $1, $2, $3, $4, 0)
             RETURNING *`,
            [reservationId, line.warehouseId, line.materialId, line.quantity],
          );
          items.push(mapReservationItem(itemRow.rows[0]));
          await client.query(
            `UPDATE inventory_schema.material_inventory
                SET quantity_reserved = quantity_reserved + $2, updated_at = now()
              WHERE id = $1`,
            [balances.get(`${line.warehouseId}|${line.materialId}`)?.id, line.quantity],
          );
        }

        await writeInventoryOutbox(
          client,
          tenantId,
          reservationCreatedEvent(
            reservationEventHeader(reservationRow),
            lines.map((line) => ({
              materialId: line.materialId,
              materialCode: line.materialCode,
              warehouseId: line.warehouseId,
              warehouseCode: line.warehouseCode,
              quantity: line.quantity,
            })),
            input.createdBy,
          ),
        );
        return mapReservation(reservationRow, items);
      });
    },

    release: async (
      tenantId: string,
      reservationCode: string,
      actorUserId?: string,
    ): Promise<Reservation | null> => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        // Khoá phiếu trước: hai lần nhả song song không được trừ hai lần.
        const header = await client.query<Row>(
          `SELECT * FROM inventory_schema.reservations WHERE reservation_code = $1 FOR UPDATE`,
          [reservationCode],
        );
        if (!header.rows[0]) return null;

        // Đã đóng rồi thì trả nguyên trạng, không trừ thêm, không phát sự kiện.
        const status = str(header.rows[0].status);
        if (!(OPEN_RESERVATION_STATUSES as readonly string[]).includes(status)) {
          return mapReservation(
            header.rows[0],
            await loadReservationItems(client, str(header.rows[0].id)),
          );
        }
        return releaseLockedReservation(
          client,
          tenantId,
          header.rows[0],
          'CANCELLED',
          actorUserId ?? null,
          writeInventoryOutbox,
        );
      });
    },

    findByIdempotencyKey: async (
      tenantId: string,
      idempotencyKey: string,
    ): Promise<{ reservation: Reservation; requestHash?: string } | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.reservations WHERE idempotency_key = $1`,
        [idempotencyKey],
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        reservation: mapReservation(row, await loadReservationItems(pool, str(row.id))),
        requestHash: opt(row.request_hash),
      };
    },

    expireDue: async (tenantId: string, limit: number): Promise<Reservation[]> => {
      const pool = await this.poolFor(tenantId);
      const expired: Reservation[] = [];
      for (let index = 0; index < limit; index += 1) {
        const reservation = await inTransaction(pool, async (client) => {
          // SKIP LOCKED: giữ hàng đang bị đường xuất khoá thì để lượt sau, không
          // chờ. Postgres kiểm lại điều kiện trên bản đã khoá, nên giữ hàng vừa
          // được xuất đủ (COMPLETED) không bị chọn. Giữ hàng còn được chứng từ nháp, chờ duyệt, đã duyệt tham chiếu
          // thì bỏ qua (không hết hạn dưới chân người đang làm phiếu xuất); lượt sau xét lại.
          const header = await client.query<Row>(EXPIRABLE_RESERVATION_SQL);
          if (!header.rows[0]) return null;
          return releaseLockedReservation(
            client,
            tenantId,
            header.rows[0],
            'EXPIRED',
            null,
            writeInventoryOutbox,
          );
        });
        if (!reservation) break;
        expired.push(reservation);
      }
      return expired;
    },

    list: async (tenantId: string): Promise<Reservation[]> => {
      const pool = await this.poolFor(tenantId);
      const rows = await pool.query<Row>(
        `SELECT * FROM inventory_schema.reservations ORDER BY created_at DESC`,
      );
      const items = await pool.query<Row>(`SELECT * FROM inventory_schema.reservation_items`);
      return rows.rows.map((row) =>
        mapReservation(
          row,
          items.rows.filter((item) => str(item.reservation_id) === str(row.id)).map(mapReservationItem),
        ),
      );
    },

    findByCode: async (
      tenantId: string,
      reservationCode: string,
    ): Promise<Reservation | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.reservations WHERE reservation_code = $1 LIMIT 1`,
        [reservationCode],
      );
      if (!result.rows[0]) return null;
      const items = await pool.query<Row>(
        `SELECT * FROM inventory_schema.reservation_items WHERE reservation_id = $1`,
        [result.rows[0].id],
      );
      return mapReservation(result.rows[0], items.rows.map(mapReservationItem));
    },

    findByReference: async (
      tenantId: string,
      referenceType: string,
      referenceId: string,
    ): Promise<Reservation[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.reservations
         WHERE reference_type = $1 AND reference_id = $2 ORDER BY created_at DESC`,
        [referenceType, referenceId],
      );
      return result.rows.map((row) => mapReservation(row));
    },
  };

  serial = {
    list: async (tenantId: string): Promise<SerialTracking[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT s.*, m.code AS material_code
           FROM inventory_schema.serial_tracking s
           JOIN inventory_schema.materials m ON m.id = s.material_id
          ORDER BY m.code, s.serial_number`,
      );
      return result.rows.map(mapSerial);
    },

    listByMaterial: async (tenantId: string, materialCode: string): Promise<SerialTracking[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT s.*, m.code AS material_code
           FROM inventory_schema.serial_tracking s
           JOIN inventory_schema.materials m ON m.id = s.material_id
          WHERE m.code = $1
          ORDER BY s.serial_number`,
        [materialCode],
      );
      return result.rows.map(mapSerial);
    },

    /**
     * Khai một loạt sê-ri cho một mã.
     *
     * `ON CONFLICT DO NOTHING` theo cặp (mã, sê-ri): khai lại đúng số cũ là
     * chuyện thường khi ai đó bấm nhập hai lần, và nó không được sinh ra cá thể
     * ma. Trả về số dòng THẬT SỰ được thêm để màn hình nói đúng "đã thêm mấy".
     *
     * Từ 0013 cặp (mã, sê-ri) là unique theo `upper(btrim(serial_number))`, nên
     * hai người khai cùng lúc cũng chỉ thêm một dòng.
     *
     * Khai ở đây chỉ ghi danh mục cá thể, KHÔNG đưa sê-ri vào kho: `stock_state`
     * và kho hiện tại để trống (chưa vào sổ kho), kể cả khi request gửi kèm kho.
     * Trước T8-11 khai kèm kho đặt luôn Trong kho mà không có chứng từ nhập, nên
     * số sê-ri Trong kho vượt tồn. Sê-ri chỉ vào kho qua chứng từ nhập; chứng từ
     * nhập nhận lại đúng dòng chưa vào sổ kho này, không tạo dòng mới.
     */
    register: async (
      tenantId: string,
      materialCode: string,
      serialNumbers: readonly string[],
      currentStatus: string,
      locationType: string,
    ): Promise<number> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query(
        `INSERT INTO inventory_schema.serial_tracking
           (id, material_id, serial_number, current_status, location_type)
         SELECT gen_random_uuid(), m.id, sn, $3, $4
           FROM inventory_schema.materials m
           CROSS JOIN UNNEST($2::text[]) AS sn
          WHERE m.code = $1
            AND NOT EXISTS (
              SELECT 1 FROM inventory_schema.serial_tracking e
               WHERE e.material_id = m.id
                 AND upper(btrim(e.serial_number)) = upper(btrim(sn))
            )
         ON CONFLICT DO NOTHING`,
        [materialCode, [...serialNumbers], currentStatus, locationType],
      );
      return result.rowCount ?? 0;
    },

    update: async (
      tenantId: string,
      materialCode: string,
      serialNumber: string,
      patch: { currentStatus?: string; locationType?: string; internalCode?: string; newSerialNumber?: string },
    ): Promise<SerialTracking | null> => {
      const pool = await this.poolFor(tenantId);
      // Sửa số serial chỉ khi chưa phát sinh: số đã vào sổ kho còn nằm trong lịch sử và chứng từ.
      if (patch.newSerialNumber && patch.newSerialNumber !== serialNumber) {
        const usage = await this.serialUsage(pool, materialCode, serialNumber);
        if (usage === 'not_found') return null;
        if (usage === 'in_use') {
          throw new InventoryError(
            'SERIAL_IN_USE',
            `Serial ${serialNumber} đã phát sinh (vào kho, có lịch sử hoặc nằm trên chứng từ) nên không sửa số. Sai thì dùng chứng từ đảo hoặc điều chỉnh.`,
            409,
          );
        }
      }
      const result = await pool.query<Row>(
        `UPDATE inventory_schema.serial_tracking s
            SET current_status = COALESCE($3, s.current_status),
                location_type  = COALESCE($4, s.location_type),
                internal_code  = COALESCE($5, s.internal_code),
                serial_number  = COALESCE($6, s.serial_number)
           FROM inventory_schema.materials m
          WHERE m.id = s.material_id AND m.code = $1 AND s.serial_number = $2
      RETURNING s.*, m.code AS material_code`,
        [
          materialCode,
          serialNumber,
          patch.currentStatus ?? null,
          patch.locationType ?? null,
          patch.internalCode ?? null,
          patch.newSerialNumber ?? null,
        ],
      );
      return result.rows[0] ? mapSerial(result.rows[0]) : null;
    },

    remove: async (
      tenantId: string,
      materialCode: string,
      serialNumber: string,
    ): Promise<'deleted' | 'not_found' | 'in_use'> => {
      const pool = await this.poolFor(tenantId);
      const usage = await this.serialUsage(pool, materialCode, serialNumber);
      if (usage !== 'free') return usage;
      const result = await pool.query(
        `DELETE FROM inventory_schema.serial_tracking s
          USING inventory_schema.materials m
          WHERE m.id = s.material_id AND m.code = $1 AND s.serial_number = $2
            AND s.stock_state IS NULL
            AND NOT EXISTS (SELECT 1 FROM inventory_schema.serial_movements mv WHERE mv.serial_id = s.id)`,
        [materialCode, serialNumber],
      );
      return (result.rowCount ?? 0) > 0 ? 'deleted' : 'in_use';
    },
  };

  taskTemplate = {
    resolveAssetTaskTemplate: async (
      tenantId: string,
      assetCode: string,
    ): Promise<Record<string, unknown>[] | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT task_template FROM inventory_schema.assets WHERE code = $1 LIMIT 1`,
        [assetCode],
      );
      const template = result.rows[0]?.task_template;
      return Array.isArray(template) ? (template as Record<string, unknown>[]) : null;
    },
  };

  custody = {
    listByEmployee: async (tenantId: string, employeeId: string): Promise<Material[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.materials
          WHERE assigned_employee_id = $1 AND kind = 'ASSET' AND is_active = true
          ORDER BY code`,
        [employeeId],
      );
      return result.rows.map(mapMaterial);
    },

    listAssigned: async (tenantId: string): Promise<Material[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.materials
          WHERE assigned_employee_id IS NOT NULL AND kind = 'ASSET' AND is_active = true
          ORDER BY assigned_at DESC NULLS LAST, code`,
      );
      return result.rows.map(mapMaterial);
    },

    listAll: async (tenantId: string): Promise<Material[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.materials WHERE kind = 'ASSET' AND is_active = true ORDER BY code`,
      );
      return result.rows.map(mapMaterial);
    },

    listAssignable: async (tenantId: string): Promise<Material[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.materials
          WHERE kind = 'ASSET' AND is_active = true AND assigned_employee_id IS NULL
            AND (status IS NULL OR status = ANY($1::text[]))
          ORDER BY code`,
        [assetStatusEquivalents('OPERATING')],
      );
      return result.rows.map(mapMaterial);
    },

    find: async (tenantId: string, materialCode: string): Promise<Material | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT * FROM inventory_schema.materials WHERE code = $1 AND kind = 'ASSET' AND is_active = true`,
        [materialCode],
      );
      return result.rows[0] ? mapMaterial(result.rows[0]) : null;
    },

    assign: async (tenantId: string, materialCode: string, employeeId: string | null): Promise<Material | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `UPDATE inventory_schema.materials
            SET assigned_employee_id = $2::uuid,
                assigned_at = CASE WHEN $2::uuid IS NULL THEN NULL ELSE now() END
          WHERE code = $1 AND kind = 'ASSET'
            AND ($2::uuid IS NULL
                 OR (is_active = true
                     AND (status IS NULL OR status = ANY($3::text[]))
                     AND (assigned_employee_id IS NULL OR assigned_employee_id = $2::uuid)))
         RETURNING *`,
        [materialCode, employeeId, assetStatusEquivalents('OPERATING')],
      );
      return result.rows[0] ? mapMaterial(result.rows[0]) : null;
    },
  };

  assetTest = {
    listByAsset: async (tenantId: string, assetId: string): Promise<AssetTestRecord[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT r.*, m.code AS asset_code
           FROM inventory_schema.asset_test_records r
           JOIN inventory_schema.materials m ON m.id = r.asset_id
          WHERE r.asset_id = $1
          ORDER BY r.test_date DESC, r.created_at DESC`,
        [assetId],
      );
      return result.rows.map(mapAssetTestRecord);
    },

    create: async (tenantId: string, input: CreateAssetTestRecordRequest): Promise<AssetTestRecord> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `INSERT INTO inventory_schema.asset_test_records
           (asset_id, test_code, test_type, test_date, next_test_date, result_status,
            measured_parameters, lead_tester, testing_agency, certificate_number,
            attachment_urls, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11::jsonb, $12)
         RETURNING *`,
        [
          input.assetId,
          input.testCode,
          input.testType,
          input.testDate,
          input.nextTestDate ?? null,
          input.resultStatus,
          JSON.stringify(input.measuredParameters ?? {}),
          input.leadTester,
          input.testingAgency ?? null,
          input.certificateNumber ?? null,
          input.attachmentUrls ? JSON.stringify(input.attachmentUrls) : null,
          input.note ?? null,
        ],
      );
      const row = result.rows[0];
      const mat = await pool.query<Row>(`SELECT code FROM inventory_schema.materials WHERE id = $1`, [input.assetId]);
      return mapAssetTestRecord({ ...row, asset_code: mat.rows[0]?.code });
    },
  };

  bom = {
    listByAsset: async (tenantId: string, assetCode: string): Promise<AssetBomLine[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT b.id, b.standard_quantity, b.is_critical_spare, b.note,
                m.code AS material_code, m.name AS material_name, m.unit
           FROM inventory_schema.asset_boms b
           JOIN inventory_schema.assets a ON a.id = b.asset_id
           JOIN inventory_schema.materials m ON m.id = b.material_id AND m.kind = 'STOCK'
          WHERE a.code = $1
          ORDER BY b.is_critical_spare DESC, m.code`,
        [assetCode],
      );
      return result.rows.map(mapBomLine);
    },

    add: async (
      tenantId: string,
      assetCode: string,
      input: { materialCode: string; standardQuantity: number; isCriticalSpare?: boolean; note?: string },
    ): Promise<AssetBomLine> => {
      const pool = await this.poolFor(tenantId);
      // Chèn bằng SELECT để mã thiết bị và mã vật tư được phân giải trong cùng
      // một câu lệnh; sai mã thì không có dòng nào chèn và bên gọi báo 404.
      const inserted = await pool.query<Row>(
        `INSERT INTO inventory_schema.asset_boms
           (asset_id, material_id, standard_quantity, is_critical_spare, note)
         SELECT a.id, m.id, $3, $4, $5
           FROM inventory_schema.assets a, inventory_schema.materials m
          WHERE a.code = $1 AND m.code = $2 AND m.kind = 'STOCK'
      RETURNING id`,
        [
          assetCode,
          input.materialCode,
          input.standardQuantity,
          input.isCriticalSpare ?? false,
          input.note ?? null,
        ],
      );
      if (!inserted.rows[0]) {
        throw new InventoryError(
          'BOM_TARGET_NOT_FOUND',
          `Không tìm thấy thiết bị ${assetCode} hoặc vật tư ${input.materialCode}.`,
          404,
        );
      }
      const lines = await this.bom.listByAsset(tenantId, assetCode);
      const created = lines.find((line) => line.id === str(inserted.rows[0].id));
      if (!created) throw new InventoryError('BOM_TARGET_NOT_FOUND', 'Không đọc lại được phụ tùng vừa thêm.', 404);
      return created;
    },

    remove: async (tenantId: string, assetCode: string, bomId: string): Promise<boolean> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query(
        `DELETE FROM inventory_schema.asset_boms b
          USING inventory_schema.assets a
          WHERE b.asset_id = a.id AND a.code = $1 AND b.id = $2`,
        [assetCode, bomId],
      );
      return (result.rowCount ?? 0) > 0;
    },
  };

  suppliers = {
    listLegacyValues: async (tenantId: string): Promise<LegacySupplierValue[]> => {
      const pool = await this.poolFor(tenantId);
      // Ba nơi còn lưu nhà cung cấp bằng chữ tự do; gộp theo từng cách viết, chuẩn hóa để ở tầng ứng dụng.
      const result = await pool.query<Row>(
        `SELECT btrim(supplier) AS name, 'MATERIAL' AS source, count(*)::int AS count
           FROM inventory_schema.materials
          WHERE supplier IS NOT NULL AND btrim(supplier) <> ''
          GROUP BY btrim(supplier)
         UNION ALL
         SELECT btrim(supplier), 'LOT', count(*)::int
           FROM inventory_schema.lots
          WHERE supplier IS NOT NULL AND btrim(supplier) <> ''
          GROUP BY btrim(supplier)
         UNION ALL
         SELECT btrim(counterparty_name), 'TRANSACTION', count(*)::int
           FROM inventory_schema.inventory_transactions
          WHERE counterparty_type = 'SUPPLIER'
            AND counterparty_name IS NOT NULL AND btrim(counterparty_name) <> ''
          GROUP BY btrim(counterparty_name)`,
      );
      return result.rows.map((row) => ({
        name: String(row.name),
        source: row.source as LegacySupplierValue['source'],
        count: Number(row.count),
      }));
    },
  };

  settings = {
    list: async (tenantId: string): Promise<SettingsEntry<unknown>[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT key, value, version, updated_at, updated_by
           FROM inventory_schema.module_settings
          ORDER BY key`,
      );
      return result.rows.map(mapSettingsEntry);
    },

    get: async (tenantId: string, key: string): Promise<SettingsEntry<unknown> | null> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT key, value, version, updated_at, updated_by
           FROM inventory_schema.module_settings
          WHERE key = $1
          LIMIT 1`,
        [key],
      );
      return result.rows[0] ? mapSettingsEntry(result.rows[0]) : null;
    },

    put: async (
      tenantId: string,
      key: string,
      value: unknown,
      updatedBy: string,
      expectedVersion?: number,
      audit?: { readonly previous: unknown; readonly reason: string },
    ): Promise<SettingsEntry<unknown> | null> => {
      const pool = await this.poolFor(tenantId);
      // Mệnh đề WHERE nằm trên nhánh DO UPDATE: dòng chưa tồn tại thì INSERT đi
      // thẳng, dòng đã tồn tại mà version lệch thì không update và không trả
      // dòng nào — bên gọi đọc "không có dòng" thành xung đột version.
      const upsert = (db: Pick<Pool, 'query'>) => db.query<Row>(
        `INSERT INTO inventory_schema.module_settings (key, value, version, updated_at, updated_by)
         VALUES ($1, $2::jsonb, 1, now(), $3)
         ON CONFLICT (key) DO UPDATE
            SET value = EXCLUDED.value,
                version = inventory_schema.module_settings.version + 1,
                updated_at = now(),
                updated_by = EXCLUDED.updated_by
          WHERE $4::int IS NULL OR inventory_schema.module_settings.version = $4::int
         RETURNING key, value, version, updated_at, updated_by`,
        [key, JSON.stringify(value), updatedBy, expectedVersion ?? null],
      );
      if (!audit) {
        const result = await upsert(pool);
        return result.rows[0] ? mapSettingsEntry(result.rows[0]) : null;
      }
      // Có nhật ký: lưu và ghi nhật ký cùng một giao dịch, xung đột version thì không ghi gì.
      return inTransaction(pool, async (client) => {
        const result = await upsert(client);
        if (!result.rows[0]) return null;
        await client.query(
          `INSERT INTO inventory_schema.approval_policy_log (setting_key, previous, current, reason, changed_by)
           VALUES ($1, $2::jsonb, $3::jsonb, $4, $5)`,
          [key, JSON.stringify(audit.previous), JSON.stringify(value), audit.reason, updatedBy],
        );
        return mapSettingsEntry(result.rows[0]);
      });
    },

    listApprovalPolicyLog: async (tenantId: string, limit: number): Promise<RawApprovalPolicyChange[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, previous, current, reason, changed_by, changed_at
           FROM inventory_schema.approval_policy_log
          ORDER BY changed_at DESC
          LIMIT $1`,
        [limit],
      );
      return result.rows.map((row) => ({
        id: String(row['id']),
        previous: row['previous'],
        current: row['current'],
        reason: String(row['reason']),
        changedBy: row['changed_by'] ? String(row['changed_by']) : undefined,
        changedAt: new Date(row['changed_at'] as string).toISOString(),
      }));
    },
  };

  /** Đổi mã kho, mã vật tư của các dòng giữ hàng sang id; mã không có thì 404. */
  /**
   * Serial có đang được dùng không: đã vào sổ kho, đã có lịch sử, đang gắn thiết bị, hoặc nằm trên
   * chứng từ chưa ghi sổ. `free` mới được sửa số hay xoá.
   */
  private async serialUsage(
    pool: Pool,
    materialCode: string,
    serialNumber: string,
  ): Promise<'free' | 'in_use' | 'not_found'> {
    const result = await pool.query<Row>(
      `SELECT s.stock_state, s.current_asset_id,
              EXISTS (SELECT 1 FROM inventory_schema.serial_movements mv WHERE mv.serial_id = s.id) AS has_history,
              EXISTS (
                SELECT 1 FROM inventory_schema.stock_document_lines l
                 WHERE l.material_id = s.material_id
                   AND l.serial_numbers IS NOT NULL
                   AND upper(btrim($2)) = ANY (SELECT upper(btrim(x)) FROM unnest(l.serial_numbers) AS x)
              ) AS on_document
         FROM inventory_schema.serial_tracking s
         JOIN inventory_schema.materials m ON m.id = s.material_id
        WHERE m.code = $1 AND s.serial_number = $2`,
      [materialCode, serialNumber],
    );
    const row = result.rows[0];
    if (!row) return 'not_found';
    return row.stock_state != null || row.current_asset_id != null || row.has_history || row.on_document
      ? 'in_use'
      : 'free';
  }

  private async resolveReservationLines(
    client: PoolClient,
    items: CreateReservationInput['items'],
  ): Promise<
    {
      warehouseId: string;
      warehouseCode: string;
      materialId: string;
      materialCode: string;
      quantity: number;
    }[]
  > {
    const warehouses = await client.query<Row>(
      `SELECT id, code FROM inventory_schema.warehouses WHERE code = ANY($1::text[])`,
      [[...new Set(items.map((item) => item.warehouseCode))]],
    );
    const materials = await client.query<Row>(
      `SELECT id, code, kind FROM inventory_schema.materials
        WHERE code = ANY($1::text[]) AND kind IN ('STOCK', 'SERVICE')`,
      [[...new Set(items.map((item) => item.materialCode))]],
    );
    const warehouseIds = new Map(warehouses.rows.map((row) => [str(row.code), str(row.id)]));
    const materialIds = new Map(materials.rows.map((row) => [str(row.code), str(row.id)]));
    const services = new Set(
      materials.rows.filter((row) => row.kind === 'SERVICE').map((row) => str(row.code)),
    );
    return items.map((item) => {
      const warehouseId = warehouseIds.get(item.warehouseCode);
      if (!warehouseId) throw new WarehouseNotFoundError(item.warehouseCode);
      // D6: dịch vụ không có tồn nên không giữ hàng được.
      if (services.has(item.materialCode)) throw new ServiceMaterialNotStockedError(item.materialCode);
      const materialId = materialIds.get(item.materialCode);
      if (!materialId) throw new MaterialNotFoundError(item.materialCode);
      return {
        warehouseId,
        warehouseCode: item.warehouseCode,
        materialId,
        materialCode: item.materialCode,
        quantity: item.quantityReserved,
      };
    });
  }

  private async resolveIds(
    client: PoolClient,
    warehouseCode: string,
    materialCode: string,
  ): Promise<{ warehouseId: string; materialId: string }> {
    const warehouse = await client.query<Row>(
      `SELECT id FROM inventory_schema.warehouses WHERE (code = $1 OR UPPER(code) = UPPER($1)) LIMIT 1`,
      [warehouseCode],
    );
    if (!warehouse.rows[0]) throw new WarehouseNotFoundError(warehouseCode);

    const material = await client.query<Row>(
      `SELECT id, kind FROM inventory_schema.materials\n        WHERE (code = $1 OR UPPER(code) = UPPER($1)) AND kind IN ('STOCK', 'SERVICE') LIMIT 1`,
      [materialCode],
    );
    if (!material.rows[0]) throw new MaterialNotFoundError(materialCode);
    if (material.rows[0].kind === 'SERVICE') throw new ServiceMaterialNotStockedError(materialCode);

    return {
      warehouseId: str(warehouse.rows[0].id),
      materialId: str(material.rows[0].id),
    };
  }

  async listAuditorCandidates(actor: InventoryActor): Promise<AuditorCandidate[]> {
    return inTransaction(await this.poolFor(actor.tenantId), async (client) => {
      const hasHrm = await client
        .query(`SELECT to_regclass('hrm_schema.employee_directory') IS NOT NULL AS exists`)
        .then((r) => Boolean(r.rows[0]?.exists))
        .catch(() => false);

      const query = hasHrm
        ? `
          SELECT 
            u.id,
            u.full_name AS name,
            u.email,
            ed.employee_code AS code,
            COALESCE(ed.department_name, '') AS department,
            COALESCE(ed.position_name, '') AS position,
            CASE 
              WHEN u.system_role = 'tenant-admin' THEN true
              WHEN EXISTS (
                SELECT 1 FROM core_schema.user_roles ur
                JOIN core_schema.roles r ON r.id = ur.role_id
                LEFT JOIN core_schema.role_permissions rp ON rp.role_id = r.id
                LEFT JOIN core_schema.permission_actions pa ON pa.permission_id = rp.permission_id
                WHERE ur.user_id = u.id AND (r.key = 'tenant-admin' OR pa.action_key LIKE 'inventory.%' OR pa.action_key = '*')
              ) THEN true
              WHEN EXISTS (
                SELECT 1 FROM core_schema.user_permission_grants upg
                WHERE upg.user_id = u.id AND (upg.action_key LIKE 'inventory.%' OR upg.action_key = '*')
              ) THEN true
              ELSE false
            END AS "hasWarehouseAccess"
          FROM core_schema.users u
          LEFT JOIN hrm_schema.employee_directory ed ON ed.user_id = u.id AND ed.deleted_at IS NULL
          WHERE u.status = 'active'
          ORDER BY "hasWarehouseAccess" DESC, u.full_name ASC
        `
        : `
          SELECT 
            u.id,
            u.full_name AS name,
            u.email,
            NULL AS code,
            '' AS department,
            '' AS position,
            CASE 
              WHEN u.system_role = 'tenant-admin' THEN true
              WHEN EXISTS (
                SELECT 1 FROM core_schema.user_roles ur
                JOIN core_schema.roles r ON r.id = ur.role_id
                LEFT JOIN core_schema.role_permissions rp ON rp.role_id = r.id
                LEFT JOIN core_schema.permission_actions pa ON pa.permission_id = rp.permission_id
                WHERE ur.user_id = u.id AND (r.key = 'tenant-admin' OR pa.action_key LIKE 'inventory.%' OR pa.action_key = '*')
              ) THEN true
              WHEN EXISTS (
                SELECT 1 FROM core_schema.user_permission_grants upg
                WHERE upg.user_id = u.id AND (upg.action_key LIKE 'inventory.%' OR upg.action_key = '*')
              ) THEN true
              ELSE false
            END AS "hasWarehouseAccess"
          FROM core_schema.users u
          WHERE u.status = 'active'
          ORDER BY "hasWarehouseAccess" DESC, u.full_name ASC
        `;

      const result = await client.query(query);
      return result.rows.map((r: Row) => ({
        id: str(r.id),
        name: str(r.name || r.email),
        code: opt(r.code),
        department: opt(r.department),
        position: opt(r.position),
        email: opt(r.email),
        hasWarehouseAccess: Boolean(r.hasWarehouseAccess),
      }));
    });
  }
}

export async function writeInventoryOutbox(
  client: PoolClient,
  tenantId: string,
  input: InventoryNotificationEvent,
): Promise<void> {
  // Thông báo của Kho chỉ gửi tới người nhận đã cấu hình (chức danh/nhân viên); chưa cấu hình thì không ai nhận.
  const routingKey = notificationKeyOf(input.type);
  const payload = routingKey
    ? { ...input.payload, ...(await loadNotificationRouting(client, routingKey)) }
    : input.payload;
  const event = {
    id: randomUUID(),
    type: input.type,
    version: 1,
    occurredAt: new Date().toISOString(),
    tenantId,
    source: 'inventory',
    correlationId: input.aggregateId,
    payload,
  };
  await client.query(
    `INSERT INTO integration_schema.outbox_events
       (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [
      event.id,
      input.aggregateType,
      input.aggregateId,
      event.type,
      event.version,
      JSON.stringify(event),
      event.occurredAt,
    ],
  );
}
