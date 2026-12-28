import { PostgresPoolRegistry, TenantDatabaseRegistry, inTransaction } from '@enterprise-platform/adapter-database';
import type { AmisCatalogKind, AmisSyncRun } from '@enterprise-platform/contracts-inventory';
import type { Pool, PoolClient } from 'pg';
import type {
  AmisBalanceQuery,
  AmisConnectionPatch,
  AmisConnectionRow,
  AmisErpCatalogRow,
  AmisStore,
  AmisStoredBalance,
} from '../application/amis.port.js';
import type { AmisBalanceEntry, AmisCatalogEntry } from '../domain/amis.js';

/** Khoá advisory của lượt đồng bộ AMIS (một tenant một DB nên một khoá cố định là đủ). */
const SYNC_LOCK_KEY = "hashtext('inventory_schema.amis_sync')";
const BATCH = 500;
const KEEP_RUNS = 200;

type Row = Record<string, unknown>;

const dateOrNull = (value: unknown): Date | null => (value instanceof Date ? value : value ? new Date(String(value)) : null);
const strOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString());

function missingTable(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === '42P01' || code === '42703';
}

function chunks<T>(items: readonly T[], size = BATCH): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

/** Cột của `amis_connection` theo tên trường trong `AmisConnectionPatch`. */
const PATCH_COLUMNS: Readonly<Record<keyof AmisConnectionPatch, string>> = {
  enabled: 'enabled',
  mode: 'mode',
  orgCompanyCode: 'org_company_code',
  accessCodeEnc: 'access_code_enc',
  accessTokenEnc: 'access_token_enc',
  tokenExpiresAt: 'token_expires_at',
  intervalMinutes: 'interval_minutes',
  status: 'status',
  lastError: 'last_error',
  lastErrorCode: 'last_error_code',
  blockedUntil: 'blocked_until',
  companyName: 'company_name',
  lastCatalogSyncAt: 'last_catalog_sync_at',
  lastCatalogFullAt: 'last_catalog_full_at',
  lastBalanceSyncAt: 'last_balance_sync_at',
  lastBalanceFullAt: 'last_balance_full_at',
  cursors: 'cursors',
  updatedBy: 'updated_by',
};

/** Bảng `inventory_schema.amis_*` (migration `0034-amis-connection`). Mọi giá trị đi qua tham số. */
export class PostgresAmisStore implements AmisStore {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
  ) {}

  private pool(tenantId: string): Promise<Pool> {
    return this.pools.forTenant(this.references.require(tenantId));
  }

  async ready(tenantId: string): Promise<boolean> {
    const pool = await this.pool(tenantId);
    const result = await pool.query<{ ready: boolean }>(
      `SELECT to_regclass('inventory_schema.amis_connection') IS NOT NULL
          AND to_regclass('inventory_schema.amis_balances') IS NOT NULL AS ready`,
    );
    return result.rows[0]?.ready === true;
  }

  async connection(tenantId: string): Promise<AmisConnectionRow | undefined> {
    const pool = await this.pool(tenantId);
    let row: Row | undefined;
    try {
      row = (await pool.query<Row>(`SELECT * FROM inventory_schema.amis_connection WHERE id = 1`)).rows[0];
    } catch (error) {
      if (missingTable(error)) return undefined;
      throw error;
    }
    if (!row) return undefined;
    const cursors = typeof row.cursors === 'object' && row.cursors !== null ? (row.cursors as Record<string, string>) : {};
    return {
      enabled: row.enabled === true,
      mode: row.mode === 'push' ? 'push' : 'pull',
      orgCompanyCode: strOrNull(row.org_company_code),
      accessCodeEnc: strOrNull(row.access_code_enc),
      accessTokenEnc: strOrNull(row.access_token_enc),
      tokenExpiresAt: dateOrNull(row.token_expires_at),
      intervalMinutes: Number(row.interval_minutes ?? 15),
      status: (row.status as AmisConnectionRow['status']) ?? 'unconfigured',
      lastError: strOrNull(row.last_error),
      lastErrorCode: strOrNull(row.last_error_code),
      blockedUntil: dateOrNull(row.blocked_until),
      companyName: strOrNull(row.company_name),
      lastCatalogSyncAt: dateOrNull(row.last_catalog_sync_at),
      lastCatalogFullAt: dateOrNull(row.last_catalog_full_at),
      lastBalanceSyncAt: dateOrNull(row.last_balance_sync_at),
      lastBalanceFullAt: dateOrNull(row.last_balance_full_at),
      cursors,
      updatedAt: dateOrNull(row.updated_at),
    };
  }

  async updateConnection(tenantId: string, patch: AmisConnectionPatch): Promise<void> {
    const pool = await this.pool(tenantId);
    const columns: string[] = [];
    const values: unknown[] = [];
    for (const [key, value] of Object.entries(patch) as [keyof AmisConnectionPatch, unknown][]) {
      if (value === undefined) continue;
      columns.push(PATCH_COLUMNS[key]);
      values.push(key === 'cursors' ? JSON.stringify(value) : value);
    }
    const insertColumns = ['id', ...columns, 'updated_at'];
    const placeholders = ['1', ...columns.map((_, index) => `$${index + 1}`), 'now()'];
    const updates = [...columns.map((column) => `${column} = EXCLUDED.${column}`), 'updated_at = now()'];
    await pool.query(
      `INSERT INTO inventory_schema.amis_connection (${insertColumns.join(', ')}) VALUES (${placeholders.join(', ')})
       ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}`,
      values,
    );
  }

  async tryLock(tenantId: string): Promise<(() => Promise<void>) | undefined> {
    const pool = await this.pool(tenantId);
    const client = await pool.connect();
    try {
      const result = await client.query<{ locked: boolean }>(`SELECT pg_try_advisory_lock(${SYNC_LOCK_KEY}) AS locked`);
      if (!result.rows[0]?.locked) {
        client.release();
        return undefined;
      }
    } catch (error) {
      client.release();
      throw error;
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      try {
        await client.query(`SELECT pg_advisory_unlock(${SYNC_LOCK_KEY})`);
      } finally {
        client.release();
      }
    };
  }

  private async writeCatalog(client: Pick<PoolClient, 'query'>, entries: readonly AmisCatalogEntry[]): Promise<void> {
    for (const batch of chunks(entries)) {
      await client.query(
        `INSERT INTO inventory_schema.amis_catalog (kind, amis_id, code, name, unit_name, inactive, extra, synced_at)
         SELECT r.kind, r.amis_id, r.code, r.name, r.unit_name, r.inactive, r.extra, now()
           FROM jsonb_to_recordset($1::jsonb) AS r(kind text, amis_id text, code text, name text, unit_name text, inactive boolean, extra jsonb)
         ON CONFLICT (kind, amis_id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name, unit_name = EXCLUDED.unit_name,
           inactive = EXCLUDED.inactive, extra = EXCLUDED.extra, synced_at = now()`,
        [
          JSON.stringify(
            batch.map((entry) => ({
              kind: entry.kind, amis_id: entry.amisId, code: entry.code, name: entry.name, unit_name: entry.unitName,
              inactive: entry.inactive, extra: entry.extra,
            })),
          ),
        ],
      );
    }
  }

  async replaceCatalog(tenantId: string, kind: AmisCatalogKind, entries: readonly AmisCatalogEntry[]): Promise<void> {
    const pool = await this.pool(tenantId);
    await inTransaction(pool, async (client) => {
      await client.query(`DELETE FROM inventory_schema.amis_catalog WHERE kind = $1`, [kind]);
      await this.writeCatalog(client, entries);
    });
  }

  async upsertCatalog(tenantId: string, entries: readonly AmisCatalogEntry[]): Promise<void> {
    if (!entries.length) return;
    const pool = await this.pool(tenantId);
    await inTransaction(pool, (client) => this.writeCatalog(client, entries));
  }

  async deleteCatalog(tenantId: string, kind: AmisCatalogKind, amisIds: readonly string[]): Promise<void> {
    if (!amisIds.length) return;
    const pool = await this.pool(tenantId);
    for (const batch of chunks(amisIds)) {
      await pool.query(`DELETE FROM inventory_schema.amis_catalog WHERE kind = $1 AND amis_id = ANY($2::text[])`, [kind, batch]);
    }
  }

  private async writeBalances(client: Pick<PoolClient, 'query'>, entries: readonly AmisBalanceEntry[]): Promise<void> {
    for (const batch of chunks(entries)) {
      await client.query(
        `INSERT INTO inventory_schema.amis_balances
           (stock_id, item_id, lot_no, stock_code, stock_name, item_code, item_name, quantity, amount, unit_price, expiry_date, synced_at)
         SELECT r.stock_id, r.item_id, r.lot_no, r.stock_code, r.stock_name, r.item_code, r.item_name, r.quantity, r.amount, r.unit_price,
                r.expiry_date, now()
           FROM jsonb_to_recordset($1::jsonb) AS r(stock_id text, item_id text, lot_no text, stock_code text, stock_name text,
                item_code text, item_name text, quantity numeric, amount numeric, unit_price numeric, expiry_date date)
         ON CONFLICT (stock_id, item_id, lot_no) DO UPDATE SET stock_code = EXCLUDED.stock_code, stock_name = EXCLUDED.stock_name,
           item_code = EXCLUDED.item_code, item_name = EXCLUDED.item_name, quantity = EXCLUDED.quantity, amount = EXCLUDED.amount,
           unit_price = EXCLUDED.unit_price, expiry_date = EXCLUDED.expiry_date, synced_at = now()`,
        [
          JSON.stringify(
            batch.map((entry) => ({
              stock_id: entry.stockId, item_id: entry.itemId, lot_no: entry.lotNo, stock_code: entry.stockCode, stock_name: entry.stockName,
              item_code: entry.itemCode, item_name: entry.itemName, quantity: entry.quantity, amount: entry.amount,
              unit_price: entry.unitPrice, expiry_date: entry.expiryDate,
            })),
          ),
        ],
      );
    }
  }

  async replaceBalances(tenantId: string, entries: readonly AmisBalanceEntry[]): Promise<void> {
    const pool = await this.pool(tenantId);
    await inTransaction(pool, async (client) => {
      await client.query(`DELETE FROM inventory_schema.amis_balances`);
      await this.writeBalances(client, entries);
    });
  }

  async upsertBalances(tenantId: string, entries: readonly AmisBalanceEntry[]): Promise<void> {
    if (!entries.length) return;
    const pool = await this.pool(tenantId);
    await inTransaction(pool, (client) => this.writeBalances(client, entries));
  }

  async deleteBalances(tenantId: string, keys: readonly { stockId: string; itemId: string; lotNo: string }[]): Promise<void> {
    if (!keys.length) return;
    const pool = await this.pool(tenantId);
    for (const batch of chunks(keys)) {
      await pool.query(
        `DELETE FROM inventory_schema.amis_balances b
          USING jsonb_to_recordset($1::jsonb) AS r(stock_id text, item_id text, lot_no text)
          WHERE b.stock_id = r.stock_id AND b.item_id = r.item_id AND b.lot_no = COALESCE(r.lot_no, '')`,
        [JSON.stringify(batch.map((key) => ({ stock_id: key.stockId, item_id: key.itemId, lot_no: key.lotNo })))],
      );
    }
  }

  async counts(tenantId: string): Promise<{ items: number; stocks: number; units: number; accountObjects: number; balances: number }> {
    const pool = await this.pool(tenantId);
    try {
      const result = await pool.query<Row>(
        `SELECT (SELECT count(*) FROM inventory_schema.amis_catalog WHERE kind = 'item')::int AS items,
                (SELECT count(*) FROM inventory_schema.amis_catalog WHERE kind = 'stock')::int AS stocks,
                (SELECT count(*) FROM inventory_schema.amis_catalog WHERE kind = 'unit')::int AS units,
                (SELECT count(*) FROM inventory_schema.amis_catalog WHERE kind = 'account_object')::int AS account_objects,
                (SELECT count(*) FROM inventory_schema.amis_balances)::int AS balances`,
      );
      const row = result.rows[0] ?? {};
      return {
        items: Number(row.items ?? 0),
        stocks: Number(row.stocks ?? 0),
        units: Number(row.units ?? 0),
        accountObjects: Number(row.account_objects ?? 0),
        balances: Number(row.balances ?? 0),
      };
    } catch (error) {
      if (missingTable(error)) return { items: 0, stocks: 0, units: 0, accountObjects: 0, balances: 0 };
      throw error;
    }
  }

  async catalog(tenantId: string, kind: AmisCatalogKind): Promise<AmisErpCatalogRow[]> {
    const pool = await this.pool(tenantId);
    const result = await pool.query<Row>(
      `SELECT code, name, unit_name, inactive FROM inventory_schema.amis_catalog WHERE kind = $1 AND code IS NOT NULL ORDER BY code`,
      [kind],
    );
    return result.rows.map((row) => ({
      code: String(row.code),
      name: strOrNull(row.name),
      unit: strOrNull(row.unit_name),
      inactive: row.inactive === true,
    }));
  }

  async erpCatalog(tenantId: string, kind: 'item' | 'stock' | 'unit'): Promise<AmisErpCatalogRow[]> {
    const pool = await this.pool(tenantId);
    if (kind === 'stock') {
      const result = await pool.query<Row>(`SELECT code, name, is_active FROM inventory_schema.warehouses ORDER BY code`);
      return result.rows.map((row) => ({ code: String(row.code), name: strOrNull(row.name), inactive: row.is_active === false }));
    }
    if (kind === 'unit') {
      const result = await pool.query<Row>(
        `SELECT DISTINCT trim(unit) AS unit FROM inventory_schema.materials
          WHERE kind IN ('STOCK', 'SERVICE') AND trim(coalesce(unit, '')) <> '' ORDER BY 1`,
      );
      return result.rows.map((row) => ({ code: String(row.unit), name: String(row.unit) }));
    }
    // Hàng hoá và dịch vụ; tài sản thiết bị (ASSET) không phải vật tư hàng hoá của kế toán kho.
    const result = await pool.query<Row>(
      `SELECT code, name, unit, is_active FROM inventory_schema.materials WHERE kind IN ('STOCK', 'SERVICE') ORDER BY code`,
    );
    return result.rows.map((row) => ({
      code: String(row.code),
      name: strOrNull(row.name),
      unit: strOrNull(row.unit),
      inactive: row.is_active === false,
    }));
  }

  async balances(tenantId: string, query: AmisBalanceQuery): Promise<{ total: number; rows: AmisStoredBalance[] }> {
    const pool = await this.pool(tenantId);
    const where: string[] = [];
    const values: unknown[] = [];
    if (query.q) {
      values.push(`%${query.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`);
      where.push(`(b.item_code ILIKE $${values.length} OR b.item_name ILIKE $${values.length})`);
    }
    if (query.stockCode) {
      values.push(query.stockCode);
      where.push(`lower(b.stock_code) = lower($${values.length})`);
    }
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = await pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM inventory_schema.amis_balances b ${filter}`, values);
    values.push(query.limit, query.offset);
    const result = await pool.query<Row>(
      `SELECT b.*, erp.quantity AS erp_quantity
         FROM inventory_schema.amis_balances b
         LEFT JOIN LATERAL (
           SELECT sum(mi.quantity) AS quantity
             FROM inventory_schema.material_inventory mi
             JOIN inventory_schema.materials m ON m.id = mi.material_id
             JOIN inventory_schema.warehouses w ON w.id = mi.warehouse_id
            WHERE lower(trim(m.code)) = lower(trim(b.item_code)) AND lower(trim(w.code)) = lower(trim(b.stock_code))
         ) erp ON true
         ${filter}
         ORDER BY b.item_code NULLS LAST, b.stock_code NULLS LAST, b.lot_no
         LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return {
      total: Number(total.rows[0]?.total ?? 0),
      rows: result.rows.map((row) => ({
        stockId: String(row.stock_id),
        itemId: String(row.item_id),
        lotNo: String(row.lot_no ?? ''),
        stockCode: strOrNull(row.stock_code),
        stockName: strOrNull(row.stock_name),
        itemCode: strOrNull(row.item_code),
        itemName: strOrNull(row.item_name),
        quantity: Number(row.quantity ?? 0),
        amount: row.amount === null || row.amount === undefined ? null : Number(row.amount),
        unitPrice: row.unit_price === null || row.unit_price === undefined ? null : Number(row.unit_price),
        expiryDate: row.expiry_date ? (row.expiry_date instanceof Date ? row.expiry_date.toISOString().slice(0, 10) : String(row.expiry_date).slice(0, 10)) : null,
        erpQuantity: row.erp_quantity === null || row.erp_quantity === undefined ? null : Number(row.erp_quantity),
        syncedAt: dateOrNull(row.synced_at) ?? new Date(0),
      })),
    };
  }

  async startRun(tenantId: string, trigger: AmisSyncRun['trigger'], fullRefresh: boolean, startedBy: string | null): Promise<string> {
    const pool = await this.pool(tenantId);
    const result = await pool.query<{ id: string }>(
      `INSERT INTO inventory_schema.amis_sync_runs (trigger, full_refresh, started_by) VALUES ($1, $2, $3) RETURNING id::text`,
      [trigger, fullRefresh, startedBy],
    );
    await pool.query(
      `DELETE FROM inventory_schema.amis_sync_runs
        WHERE id NOT IN (SELECT id FROM inventory_schema.amis_sync_runs ORDER BY started_at DESC LIMIT ${KEEP_RUNS})`,
    );
    return String(result.rows[0]?.id);
  }

  async finishRun(tenantId: string, runId: string, result: { ok: boolean; counts: Record<string, number>; errorCode?: string; error?: string }): Promise<void> {
    const pool = await this.pool(tenantId);
    await pool.query(
      `UPDATE inventory_schema.amis_sync_runs SET finished_at = now(), ok = $2, counts = $3::jsonb, error_code = $4, error = $5 WHERE id = $1`,
      [runId, result.ok, JSON.stringify(result.counts), result.errorCode ?? null, result.error ?? null],
    );
  }

  async runs(tenantId: string, limit: number): Promise<AmisSyncRun[]> {
    const pool = await this.pool(tenantId);
    try {
      const result = await pool.query<Row>(
        `SELECT id::text, trigger, full_refresh, started_at, finished_at, ok, counts, error_code, error
           FROM inventory_schema.amis_sync_runs ORDER BY started_at DESC LIMIT $1`,
        [limit],
      );
      return result.rows.map((row) => ({
        id: String(row.id),
        trigger: row.trigger as AmisSyncRun['trigger'],
        fullRefresh: row.full_refresh === true,
        startedAt: iso(row.started_at),
        finishedAt: row.finished_at ? iso(row.finished_at) : null,
        ok: row.ok === null || row.ok === undefined ? null : row.ok === true,
        counts: typeof row.counts === 'object' && row.counts !== null ? (row.counts as Record<string, number>) : {},
        errorCode: strOrNull(row.error_code),
        error: strOrNull(row.error),
      }));
    } catch (error) {
      if (missingTable(error)) return [];
      throw error;
    }
  }
}
