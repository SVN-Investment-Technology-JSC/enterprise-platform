import {
  PostgresPoolRegistry,
  TenantDatabaseRegistry,
  inTransaction,
} from '@enterprise-platform/adapter-database';
import {
  STOCK_LEVEL_STATUSES,
  resolveTrackingMode,
  stockLevelStatus,
  stockShortage,
  suggestedOrderQuantity,
  type InventoryItemKind,
  type LookupMatchField,
  type MaterialTrackingMode,
  type ProfileLot,
  type ProfileRelatedItem,
  type ProfileReservation,
  type ProfileSerialItem,
  type ProfileTransaction,
  type ProfileWarehouseStock,
  type StockLevelRow,
  type StockLevelSortKey,
  type StockLevelStatus,
  type StockLevelSummary,
} from '@enterprise-platform/contracts-inventory';
import type { Pool, QueryResultRow } from 'pg';
import type {
  InventoryInsightStore,
  InventoryItemProfileCore,
  LookupMatch,
  StockLevelFilter,
  StockLevelPaging,
} from '../application/inventory-insight-store.port.js';
import { likePattern } from '../domain/stock-movement.js';
import { lowStockNotificationEvent } from './inventory-notification-events.js';
import { writeInventoryOutbox } from './postgres-inventory-store.js';
type Row = QueryResultRow & Record<string, unknown>;
const str = (value: unknown): string => String(value);
const opt = (value: unknown): string | undefined =>
  value == null || value === '' ? undefined : String(value);
const num = (value: unknown): number => Number(value ?? 0);
const round3 = (value: number): number => Math.round(value * 1000) / 1000;
const iso = (value: unknown): string =>
  value instanceof Date
    ? value.toISOString()
    : new Date(String(value)).toISOString();
const day = (value: unknown): string | undefined =>
  value == null
    ? undefined
    : value instanceof Date
      ? value.toISOString().slice(0, 10)
      : String(value).slice(0, 10);
/** Trạng thái tồn trong SQL, PHẢI khớp `stockLevelStatus` của contracts (xem NEAR_MIN_FACTOR = 1.2). */
const STATUS_SQL = `CASE
  WHEN b.min_stock <= 0 THEN 'NO_NORM'
  WHEN b.available <= 0 THEN 'OUT'
  WHEN b.available < b.min_stock THEN 'BELOW_MIN'
  WHEN b.available <= b.min_stock * 1.2 THEN 'NEAR_MIN'
  ELSE 'OK' END`;
const NEED_ORDER_STATUSES = ['OUT', 'BELOW_MIN', 'NEAR_MIN'] as const;
/** Biểu thức sắp xếp trên CTE `calc` (alias `c`); khoá lạ không bao giờ tới đây (service đã kiểm). */
const SORT_SQL: Readonly<Record<StockLevelSortKey, string>> = {
  code: 'lower(c.code)',
  name: 'lower(c.name)',
  unit: 'lower(c.unit)',
  category: "lower(COALESCE(c.category, ''))",
  onHand: 'c.on_hand',
  reserved: 'c.reserved',
  available: 'c.available',
  minStock: 'c.min_stock',
  maxStock: 'c.max_stock',
  shortage: 'c.shortage',
  suggestedOrder: 'c.suggested',
  status: `CASE c.status WHEN 'OUT' THEN 0 WHEN 'BELOW_MIN' THEN 1 WHEN 'NEAR_MIN' THEN 2 WHEN 'OK' THEN 3 ELSE 4 END`,
};
function emptySummary(): Record<StockLevelStatus, number> {
  return Object.fromEntries(
    STOCK_LEVEL_STATUSES.map((status) => [status, 0]),
  ) as Record<StockLevelStatus, number>;
}
function mapKind(value: unknown): InventoryItemKind {
  return value === 'ASSET'
    ? 'ASSET'
    : value === 'SERVICE'
      ? 'SERVICE'
      : 'MATERIAL';
}
/** Truy vấn định mức tồn và tra cứu theo mã quét (xem `InventoryInsightStore`). Chỉ đọc, trừ `recheckLowStock`. */
export class PostgresInventoryInsightStore implements InventoryInsightStore {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
  ) {}
  protected poolFor(tenantId: string): Promise<Pool> {
    return this.pools.forTenant(this.references.require(tenantId));
  }
  async stockLevels(
    tenantId: string,
    filter: StockLevelFilter,
    paging: StockLevelPaging,
  ) {
    const pool = await this.poolFor(tenantId);
    const params: unknown[] = [];
    const param = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };
    const where: string[] = [`m.kind = 'STOCK'`, 'm.is_active'];
    if (filter.search) {
      const pattern = param(likePattern(filter.search));
      where.push(
        `(m.code ILIKE ${pattern} OR m.name ILIKE ${pattern} OR m.barcode ILIKE ${pattern})`,
      );
    }
    if (filter.category)
      where.push(`m.trade_category = ${param(filter.category)}`);
    let warehouseSelect = 'NULL::numeric';
    if (filter.warehouseCode) {
      const code = param(filter.warehouseCode);
      where.push(
        `EXISTS (SELECT 1 FROM inventory_schema.material_inventory wi
                   JOIN inventory_schema.warehouses ww ON ww.id = wi.warehouse_id
                  WHERE wi.material_id = m.id AND ww.code = ${code})`,
      );
      warehouseSelect = `(SELECT COALESCE(sum(wi.quantity), 0) FROM inventory_schema.material_inventory wi
                            JOIN inventory_schema.warehouses ww ON ww.id = wi.warehouse_id
                           WHERE wi.material_id = m.id AND ww.code = ${code})`;
    }
    const cte = `
      WITH stock AS (
        SELECT material_id, sum(quantity) AS on_hand, sum(quantity_reserved) AS reserved, sum(quantity_blocked) AS blocked
          FROM inventory_schema.material_inventory GROUP BY material_id
      ), b AS (
        SELECT m.id, m.code, m.name, COALESCE(m.unit, '') AS unit, m.trade_category AS category,
               COALESCE(s.on_hand, 0) AS on_hand, COALESCE(s.reserved, 0) AS reserved, COALESCE(s.blocked, 0) AS blocked,
               COALESCE(s.on_hand, 0) - COALESCE(s.reserved, 0) - COALESCE(s.blocked, 0) AS available,
               COALESCE(m.min_stock, 0) AS min_stock, COALESCE(m.max_stock, 0) AS max_stock,
               ${warehouseSelect} AS warehouse_on_hand
          FROM inventory_schema.materials m
          LEFT JOIN stock s ON s.material_id = m.id
         WHERE ${where.join(' AND ')}
      ), calc AS (
        SELECT b.*, ${STATUS_SQL} AS status,
               CASE WHEN b.min_stock > 0 THEN GREATEST(b.min_stock - b.available, 0) ELSE 0 END AS shortage,
               CASE WHEN b.min_stock > 0 AND b.available <= b.min_stock * 1.2
                    THEN round(GREATEST((CASE WHEN b.max_stock > 0 AND b.max_stock >= b.min_stock THEN b.max_stock ELSE 2 * b.min_stock END)
                                        - GREATEST(b.available, 0), 0), 3)
                    ELSE 0 END AS suggested
          FROM b
      )`;
    const summaryResult = await pool.query<Row>(
      `${cte} SELECT status, count(*)::int AS n FROM calc GROUP BY status`,
      params,
    );
    const summary = emptySummary();
    for (const row of summaryResult.rows)
      summary[str(row.status) as StockLevelStatus] = num(row.n);
    const rowWhere: string[] = [];
    if (filter.status) rowWhere.push(`c.status = ${param(filter.status)}`);
    else if (filter.needOrder)
      rowWhere.push(
        `c.status = ANY(${param([...NEED_ORDER_STATUSES])}::text[])`,
      );
    const whereSql = rowWhere.length ? `WHERE ${rowWhere.join(' AND ')}` : '';
    const direction = paging.direction === 'desc' ? 'DESC' : 'ASC';
    const limit = param(paging.limit);
    const offset = param(paging.offset);
    const page = await pool.query<Row>(
      `${cte}
       SELECT c.*, count(*) OVER ()::int AS total
         FROM calc c ${whereSql}
        ORDER BY ${SORT_SQL[paging.sort]} ${direction}, lower(c.code) ASC
        LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    let total = page.rows[0] ? num(page.rows[0].total) : 0;
    if (!page.rows[0] && paging.offset > 0) {
      // Trang vượt quá cuối: vẫn trả đúng tổng để bảng lùi về trang cuối.
      const count = await pool.query<Row>(
        `${cte} SELECT count(*)::int AS total FROM calc c ${whereSql}`,
        params.slice(0, params.length - 2),
      );
      total = num(count.rows[0]?.total);
    }
    const rows: StockLevelRow[] = page.rows.map((row) => {
      const available = num(row.available);
      const minStock = num(row.min_stock);
      const maxStock = num(row.max_stock);
      return {
        materialId: str(row.id),
        code: str(row.code),
        name: str(row.name),
        unit: str(row.unit),
        category: opt(row.category),
        onHand: num(row.on_hand),
        reserved: num(row.reserved),
        blocked: num(row.blocked),
        available,
        minStock,
        maxStock,
        // Dùng đúng công thức của contracts để giao diện, Excel và SQL lọc không lệch nhau.
        shortage: stockShortage(available, minStock),
        suggestedOrder: suggestedOrderQuantity(available, minStock, maxStock),
        status: stockLevelStatus(available, minStock),
        warehouseOnHand:
          row.warehouse_on_hand == null
            ? undefined
            : num(row.warehouse_on_hand),
      };
    });
    return { rows, total, summary: summary as StockLevelSummary };
  }
  async findMatches(tenantId: string, code: string): Promise<LookupMatch[]> {
    const pool = await this.poolFor(tenantId);
    const columns = `m.id, m.code, m.name, m.kind, m.unit`;
    const tiers: readonly { field: LookupMatchField; sql: string }[] = [
      {
        field: 'CODE',
        sql: `SELECT ${columns}, m.code AS matched FROM inventory_schema.materials m WHERE lower(m.code) = lower($1)`,
      },
      {
        field: 'BARCODE',
        sql: `SELECT ${columns}, m.barcode AS matched FROM inventory_schema.materials m WHERE lower(btrim(m.barcode)) = lower($1)`,
      },
      {
        field: 'QR_CODE',
        sql: `SELECT ${columns}, m.qr_code AS matched FROM inventory_schema.materials m WHERE lower(btrim(m.qr_code)) = lower($1)`,
      },
      {
        field: 'INTERNAL_CODE',
        sql: `SELECT ${columns}, m.internal_code AS matched FROM inventory_schema.materials m WHERE lower(btrim(m.internal_code)) = lower($1)`,
      },
      {
        field: 'SERIAL',
        sql: `SELECT ${columns}, m.serial_number AS matched FROM inventory_schema.materials m WHERE upper(btrim(m.serial_number)) = upper($1)
              UNION
              SELECT ${columns}, st.serial_number AS matched
                FROM inventory_schema.serial_tracking st
                JOIN inventory_schema.materials m ON m.id = st.material_id
               WHERE upper(btrim(st.serial_number)) = upper($1)`,
      },
    ];
    for (const tier of tiers) {
      const result = await pool.query<Row>(
        `SELECT * FROM (${tier.sql}) found ORDER BY found.code LIMIT 20`,
        [code],
      );
      if (result.rows.length === 0) continue;
      const seen = new Set<string>();
      const matches: LookupMatch[] = [];
      for (const row of result.rows) {
        const id = str(row.id);
        if (seen.has(id)) continue;
        seen.add(id);
        matches.push({
          materialId: id,
          code: str(row.code),
          name: str(row.name),
          kind: mapKind(row.kind),
          unit: opt(row.unit),
          matchedBy: tier.field,
          matchedValue: opt(row.matched) ?? code,
        });
      }
      return matches;
    }
    return [];
  }
  async loadProfile(
    tenantId: string,
    match: LookupMatch,
  ): Promise<InventoryItemProfileCore | null> {
    const pool = await this.poolFor(tenantId);
    const id = match.materialId;
    const material = await pool.query<Row>(
      `SELECT m.*, p.code AS parent_code, p.name AS parent_name, p.status AS parent_status
         FROM inventory_schema.materials m
         LEFT JOIN inventory_schema.materials p ON p.id = m.parent_id
        WHERE m.id = $1`,
      [id],
    );
    const row = material.rows[0];
    if (!row) return null;
    const isAsset = match.kind === 'ASSET';
    const [
      balances,
      locations,
      lots,
      serialCounts,
      serialItems,
      reservations,
      transactions,
      ancestors,
      children,
      spare,
      usedIn,
    ] = await Promise.all([
      pool.query<Row>(
        `SELECT w.code, w.name, sum(b.quantity) AS on_hand, sum(b.quantity_reserved) AS reserved,
                  sum(b.quantity_blocked) AS blocked,
                  COALESCE(max(b.avg_cost) FILTER (WHERE b.location_id IS NULL), 0) AS avg_cost
             FROM inventory_schema.material_inventory b
             JOIN inventory_schema.warehouses w ON w.id = b.warehouse_id
            WHERE b.material_id = $1
            GROUP BY w.id, w.code, w.name
            ORDER BY w.code`,
        [id],
      ),
      pool.query<Row>(
        `SELECT w.code, w.name, l.location_text
             FROM inventory_schema.material_storage_locations l
             JOIN inventory_schema.warehouses w ON w.id = l.warehouse_id
            WHERE l.material_id = $1
            ORDER BY l.is_primary DESC, l.location_text`,
        [id],
      ),
      pool.query<Row>(
        `SELECT l.lot_no, l.manufactured_on, l.expires_on, l.quality_status, w.code, w.name,
                  b.quantity, b.quantity - b.quantity_reserved - b.quantity_blocked AS available
             FROM inventory_schema.lot_balances b
             JOIN inventory_schema.lots l ON l.id = b.lot_id
             JOIN inventory_schema.warehouses w ON w.id = b.warehouse_id
            WHERE l.material_id = $1 AND b.quantity > 0
            ORDER BY l.expires_on NULLS LAST, l.lot_no, w.code
            LIMIT 50`,
        [id],
      ),
      pool.query<Row>(
        `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE stock_state = 'IN_STOCK')::int AS in_stock,
                  count(*) FILTER (WHERE stock_state = 'ISSUED')::int AS issued
             FROM inventory_schema.serial_tracking WHERE material_id = $1`,
        [id],
      ),
      pool.query<Row>(
        `SELECT s.serial_number, s.stock_state, s.quality_status, w.code
             FROM inventory_schema.serial_tracking s
             LEFT JOIN inventory_schema.warehouses w ON w.id = s.current_warehouse_id
            WHERE s.material_id = $1
            ORDER BY (s.stock_state = 'IN_STOCK') DESC, s.serial_number
            LIMIT 20`,
        [id],
      ),
      pool.query<Row>(
        `SELECT r.reservation_code, r.status, r.reference_type, r.expires_at, w.code,
                  ri.quantity_reserved - ri.quantity_issued AS quantity
             FROM inventory_schema.reservation_items ri
             JOIN inventory_schema.reservations r ON r.id = ri.reservation_id
             JOIN inventory_schema.warehouses w ON w.id = ri.warehouse_id
            WHERE ri.material_id = $1
              AND r.status IN ('RESERVED', 'PARTIALLY_ISSUED')
              AND ri.quantity_reserved > ri.quantity_issued
            ORDER BY r.created_at DESC
            LIMIT 20`,
        [id],
      ),
      pool.query<Row>(
        `SELECT t.transaction_code, t.type, t.quantity, t.note, t.created_at, w.code, d.code AS document_code
             FROM inventory_schema.inventory_transactions t
             JOIN inventory_schema.warehouses w ON w.id = t.warehouse_id
             LEFT JOIN inventory_schema.stock_documents d ON d.id = t.document_id
            WHERE t.material_id = $1
            ORDER BY t.created_at DESC
            LIMIT 5`,
        [id],
      ),
      isAsset && row.parent_id
        ? pool.query<Row>(
            `WITH RECURSIVE up AS (
                 SELECT id, code, name, parent_id, 1 AS depth, ARRAY[id] AS seen
                   FROM inventory_schema.materials WHERE id = $1
                 UNION ALL
                 SELECT m.id, m.code, m.name, m.parent_id, u.depth + 1, u.seen || m.id
                   FROM inventory_schema.materials m JOIN up u ON m.id = u.parent_id
                  WHERE NOT m.id = ANY(u.seen)
               )
               SELECT code, name FROM up ORDER BY depth DESC`,
            [row.parent_id],
          )
        : Promise.resolve({ rows: [] as Row[] }),
      isAsset
        ? pool.query<Row>(
            `SELECT code, name, status, unit FROM inventory_schema.materials
                WHERE parent_id = $1 AND is_active ORDER BY code LIMIT 50`,
            [id],
          )
        : Promise.resolve({ rows: [] as Row[] }),
      isAsset
        ? pool.query<Row>(
            `SELECT m.code, m.name, m.unit, b.standard_quantity, b.is_critical_spare
                 FROM inventory_schema.asset_boms b
                 JOIN inventory_schema.materials m ON m.id = b.material_id
                WHERE b.asset_id = $1
                ORDER BY b.is_critical_spare DESC, m.code`,
            [id],
          )
        : Promise.resolve({ rows: [] as Row[] }),
      pool.query<Row>(
        `SELECT a.code, a.name, b.standard_quantity, b.is_critical_spare
             FROM inventory_schema.asset_boms b
             JOIN inventory_schema.materials a ON a.id = b.asset_id
            WHERE b.material_id = $1 AND a.is_active
            ORDER BY a.code LIMIT 30`,
        [id],
      ),
    ]);
    const shelf = new Map<string, string[]>();
    for (const location of locations.rows) {
      const list = shelf.get(str(location.code)) ?? [];
      list.push(str(location.location_text));
      shelf.set(str(location.code), list);
    }
    const byWarehouse: ProfileWarehouseStock[] = [];
    let costNumerator = 0;
    let costWeight = 0;
    for (const balance of balances.rows) {
      const onHand = num(balance.on_hand);
      const reserved = num(balance.reserved);
      const blocked = num(balance.blocked);
      if (onHand > 0) {
        costNumerator += onHand * num(balance.avg_cost);
        costWeight += onHand;
      }
      byWarehouse.push({
        warehouseCode: str(balance.code),
        warehouseName: str(balance.name),
        onHand,
        reserved,
        blocked,
        available: round3(onHand - reserved - blocked),
        locations: shelf.get(str(balance.code)) ?? [],
      });
    }
    // Kho đã khai vị trí kệ nhưng chưa có dòng tồn: vẫn hiện để biết hàng này xếp ở đâu.
    for (const location of locations.rows) {
      const code = str(location.code);
      if (!byWarehouse.some((entry) => entry.warehouseCode === code)) {
        byWarehouse.push({
          warehouseCode: code,
          warehouseName: str(location.name),
          onHand: 0,
          reserved: 0,
          blocked: 0,
          available: 0,
          locations: shelf.get(code) ?? [],
        });
      }
    }
    const totals = byWarehouse.reduce(
      (sum, entry) => ({
        onHand: sum.onHand + entry.onHand,
        reserved: sum.reserved + entry.reserved,
        blocked: sum.blocked + entry.blocked,
      }),
      { onHand: 0, reserved: 0, blocked: 0 },
    );
    const lotRows: ProfileLot[] = lots.rows.map((lot) => ({
      lotNo: str(lot.lot_no),
      warehouseCode: str(lot.code),
      warehouseName: str(lot.name),
      quantity: num(lot.quantity),
      available: num(lot.available),
      manufacturedOn: day(lot.manufactured_on),
      expiresOn: day(lot.expires_on),
      qualityStatus: str(lot.quality_status) as ProfileLot['qualityStatus'],
    }));
    const counts = serialCounts.rows[0] ?? {};
    const serialTotal = num(counts.total);
    const trackingMode: MaterialTrackingMode = resolveTrackingMode({
      trackingMode: row.tracking_mode as MaterialTrackingMode | undefined,
      isSerialized: Boolean(row.is_serialized),
    });
    const related = (item: Row): ProfileRelatedItem => ({
      code: str(item.code),
      name: str(item.name),
      unit: opt(item.unit),
      status: opt(item.status),
      quantity:
        item.standard_quantity == null
          ? undefined
          : num(item.standard_quantity),
      isCriticalSpare:
        item.is_critical_spare == null
          ? undefined
          : Boolean(item.is_critical_spare),
    });
    return {
      kind: match.kind,
      code: str(row.code),
      name: str(row.name),
      unit: opt(row.unit),
      category: opt(row.trade_category),
      barcode: opt(row.barcode),
      qrCode: opt(row.qr_code),
      description: opt(row.description),
      isActive: Boolean(row.is_active),
      trackingMode,
      minStock: num(row.min_stock),
      maxStock: num(row.max_stock),
      totals: {
        onHand: round3(totals.onHand),
        reserved: round3(totals.reserved),
        blocked: round3(totals.blocked),
        available: round3(totals.onHand - totals.reserved - totals.blocked),
      },
      avgCost:
        costWeight > 0
          ? Math.round((costNumerator / costWeight) * 10_000) / 10_000
          : null,
      byWarehouse,
      lots: lotRows,
      serials:
        trackingMode === 'SERIAL' || serialTotal > 0
          ? {
              total: serialTotal,
              inStock: num(counts.in_stock),
              issued: num(counts.issued),
              other: Math.max(
                serialTotal - num(counts.in_stock) - num(counts.issued),
                0,
              ),
              items: serialItems.rows.map(
                (serial): ProfileSerialItem => ({
                  serialNumber: str(serial.serial_number),
                  stockState: opt(
                    serial.stock_state,
                  ) as ProfileSerialItem['stockState'],
                  qualityStatus: str(
                    serial.quality_status ?? 'PASSED',
                  ) as ProfileSerialItem['qualityStatus'],
                  warehouseCode: opt(serial.code),
                }),
              ),
            }
          : undefined,
      reservations: reservations.rows.map(
        (reservation): ProfileReservation => ({
          reservationCode: str(reservation.reservation_code),
          status: str(reservation.status),
          referenceType: str(reservation.reference_type),
          warehouseCode: str(reservation.code),
          quantity: num(reservation.quantity),
          expiresAt: reservation.expires_at
            ? iso(reservation.expires_at)
            : undefined,
        }),
      ),
      recentTransactions: transactions.rows.map(
        (transaction): ProfileTransaction => ({
          transactionCode: str(transaction.transaction_code),
          type: str(transaction.type),
          quantity: num(transaction.quantity),
          warehouseCode: str(transaction.code),
          documentCode: opt(transaction.document_code),
          note: opt(transaction.note),
          createdAt: iso(transaction.created_at),
        }),
      ),
      asset: isAsset
        ? {
            type: opt(row.type),
            status: opt(row.status),
            criticality: opt(row.criticality),
            usageState: opt(row.usage_state),
            serialNumber: opt(row.serial_number),
            location: ancestors.rows.map((item) => ({
              code: str(item.code),
              name: str(item.name),
            })),
            assignedEmployeeId: opt(row.assigned_employee_id),
            parent: row.parent_code
              ? {
                  code: str(row.parent_code),
                  name: str(row.parent_name),
                  status: opt(row.parent_status),
                }
              : undefined,
            children: children.rows.map(related),
            spareParts: spare.rows.map(related),
          }
        : undefined,
      usedInAssets: usedIn.rows.map(related),
    };
  }
  async recheckLowStock(
    tenantId: string,
    materialCode: string,
  ): Promise<boolean> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const result = await client.query<Row>(
        `SELECT m.id, m.code, m.name, m.min_stock,
                COALESCE(sum(b.quantity - b.quantity_reserved - b.quantity_blocked), 0) AS available
           FROM inventory_schema.materials m
           LEFT JOIN inventory_schema.material_inventory b ON b.material_id = m.id
          WHERE m.code = $1 AND m.kind = 'STOCK' AND m.is_active
          GROUP BY m.id, m.code, m.name, m.min_stock
         HAVING m.min_stock > 0
            AND COALESCE(sum(b.quantity - b.quantity_reserved - b.quantity_blocked), 0) < m.min_stock`,
        [materialCode],
      );
      const found = result.rows[0];
      if (!found) return false;
      const materialId = str(found.id);
      const minimum = num(found.min_stock);
      // Khoá theo mặt hàng và mức tối thiểu: lưu lại cùng mức, hay chỉ sửa tối đa, không phát thêm.
      const alertId = `min-level:${materialId}:${minimum}`;
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        alertId,
      ]);
      const existing = await client.query(
        `SELECT 1 FROM integration_schema.outbox_events
          WHERE event_type = 'inventory.stock.low' AND aggregate_id = $1
            AND payload -> 'payload' ->> 'sourceId' = $2
          LIMIT 1`,
        [materialId, alertId],
      );
      if ((existing.rowCount ?? 0) > 0) return false;
      await writeInventoryOutbox(
        client,
        tenantId,
        lowStockNotificationEvent({
          alertId,
          materialId,
          materialCode: str(found.code),
          materialName: str(found.name),
          available: num(found.available),
          minimum,
        }),
      );
      return true;
    });
  }
}
