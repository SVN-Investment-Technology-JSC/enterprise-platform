import {
  PostgresPoolRegistry,
  TenantDatabaseRegistry,
  inTransaction,
} from '@enterprise-platform/adapter-database';
import {
  PURCHASE_ORDER_STATUS_LABELS,
  type PurchaseOrder,
  type PurchaseOrderLine,
  type PurchaseOrderListQuery,
  type PurchaseOrderStatus,
  type PurchasePurpose,
  type PurchasePurposeRef,
  type Supplier,
  type SupplierListQuery,
} from '@enterprise-platform/contracts-inventory';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type {
  MaterialPurchaseHistory,
  NewSupplier,
  OpenPurchaseLine,
  ProcedureInstanceRef,
  ProcedureOutcomeKind,
  ProposalPurchaseSummary,
  PurchaseDemandBase,
  PurchaseApprovalContext,
  PurchaseDecisionInput,
  PurchaseOrderInput,
  PurchasingStore,
  SupplierPatch,
} from '../application/purchasing-store.port.js';
import { InventoryError, MaterialNotFoundError } from '../domain/inventory.error.js';

type Row = QueryResultRow & Record<string, unknown>;
type Queryable = Pick<PoolClient, 'query'>;

const LIST_LIMIT = 200;
const DEMAND_LIMIT = 1000;
const EPSILON = 1e-6;
/** Đơn đã huỷ hoặc bị từ chối không còn giữ phần nhu cầu của đề xuất. */
const INACTIVE_ORDER_STATUSES = "('CANCELLED', 'REJECTED')";

const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value));
const optText = (value: unknown): string | null => (value == null ? null : String(value));
const dateText = (value: unknown): string | null => {
  if (value == null) return null;
  if (value instanceof Date) {
    const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000);
    return local.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
};
const round = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};
const likePattern = (search: string): string => `%${search.replace(/[\\%_]/g, '\\$&')}%`;

function toPurposeRefs(value: unknown): PurchasePurposeRef[] {
  const raw = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item: Record<string, unknown>) =>
    typeof item?.['type'] === 'string' && typeof item['code'] === 'string'
      ? [{ type: item['type'] as PurchasePurposeRef['type'], code: item['code'], label: typeof item['label'] === 'string' ? item['label'] : null }]
      : [],
  );
}

function toSupplier(row: Row): Supplier {
  return {
    id: String(row['id']),
    code: String(row['code']),
    name: String(row['name']),
    taxCode: optText(row['tax_code']),
    contactName: optText(row['contact_name']),
    phone: optText(row['phone']),
    email: optText(row['email']),
    address: optText(row['address']),
    note: optText(row['note']),
    isActive: Boolean(row['is_active']),
    createdAt: iso(row['created_at']),
  };
}

/** Nhà cung cấp và đơn mua của Kho (`inventory_schema.suppliers`, `purchase_orders`...). */
export class PostgresPurchasingStore implements PurchasingStore {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
  ) {}

  private poolFor(tenantId: string): Promise<Pool> {
    return this.pools.forTenant(this.references.require(tenantId));
  }

  // ------------------------------------------------------------ Nhà cung cấp

  async listSuppliers(tenantId: string, query: SupplierListQuery): Promise<Supplier[]> {
    const pool = await this.poolFor(tenantId);
    const values: unknown[] = [];
    const where: string[] = [];
    if (query.status === 'inactive') where.push('is_active = FALSE');
    else if (query.status !== 'all') where.push('is_active = TRUE');
    const search = query.search?.trim();
    if (search) {
      values.push(likePattern(search));
      where.push(`(code ILIKE $${values.length} OR name ILIKE $${values.length} OR tax_code ILIKE $${values.length} OR phone ILIKE $${values.length})`);
    }
    const result = await pool.query<Row>(
      `SELECT * FROM inventory_schema.suppliers ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY is_active DESC, name ASC LIMIT ${LIST_LIMIT}`,
      values,
    );
    return result.rows.map(toSupplier);
  }

  async createSupplier(tenantId: string, input: NewSupplier): Promise<Supplier> {
    const pool = await this.poolFor(tenantId);
    try {
      const result = await pool.query<Row>(
        `INSERT INTO inventory_schema.suppliers
           (code, name, tax_code, contact_name, phone, email, address, note, is_active, created_by)
         VALUES (COALESCE($1, 'NCC-' || lpad(nextval('inventory_schema.supplier_seq')::text, 6, '0')), $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [input.code, input.name, input.taxCode, input.contactName, input.phone, input.email, input.address, input.note, input.isActive, input.createdBy],
      );
      return toSupplier(result.rows[0]);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new InventoryError('SUPPLIER_CODE_EXISTS', `Mã nhà cung cấp ${input.code ?? ''} đã tồn tại.`.replace('  ', ' '), 409);
      }
      throw error;
    }
  }

  async updateSupplier(tenantId: string, id: string, patch: SupplierPatch): Promise<Supplier | null> {
    const pool = await this.poolFor(tenantId);
    const columns: [string, unknown][] = [];
    if (patch.name !== undefined) columns.push(['name', patch.name]);
    if (patch.taxCode !== undefined) columns.push(['tax_code', patch.taxCode]);
    if (patch.contactName !== undefined) columns.push(['contact_name', patch.contactName]);
    if (patch.phone !== undefined) columns.push(['phone', patch.phone]);
    if (patch.email !== undefined) columns.push(['email', patch.email]);
    if (patch.address !== undefined) columns.push(['address', patch.address]);
    if (patch.note !== undefined) columns.push(['note', patch.note]);
    if (patch.isActive !== undefined) columns.push(['is_active', patch.isActive]);
    if (!columns.length) {
      const current = await pool.query<Row>('SELECT * FROM inventory_schema.suppliers WHERE id = $1', [id]);
      return current.rows[0] ? toSupplier(current.rows[0]) : null;
    }
    const sets = columns.map(([column], index) => `${column} = $${index + 2}`);
    const result = await pool.query<Row>(
      `UPDATE inventory_schema.suppliers SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, ...columns.map(([, value]) => value)],
    );
    return result.rows[0] ? toSupplier(result.rows[0]) : null;
  }

  // ----------------------------------------------------------------- Đơn mua

  async listOrders(tenantId: string, query: PurchaseOrderListQuery): Promise<PurchaseOrder[]> {
    const pool = await this.poolFor(tenantId);
    const values: unknown[] = [];
    const where: string[] = [];
    if (query.status) {
      values.push(query.status);
      where.push(`o.status = $${values.length}`);
    }
    if (query.supplierId) {
      values.push(query.supplierId);
      where.push(`o.supplier_id = $${values.length}`);
    }
    if (query.proposalId) {
      values.push(query.proposalId);
      where.push(
        `EXISTS (SELECT 1 FROM inventory_schema.purchase_order_lines ol
                   JOIN inventory_schema.purchase_order_line_sources s ON s.order_line_id = ol.id
                   JOIN inventory_schema.material_proposal_lines pl ON pl.id = s.proposal_line_id
                  WHERE ol.order_id = o.id AND pl.proposal_id = $${values.length})`,
      );
    }
    const search = query.search?.trim();
    if (search) {
      values.push(likePattern(search));
      const n = values.length;
      where.push(
        `(o.code ILIKE $${n} OR sp.code ILIKE $${n} OR sp.name ILIKE $${n} OR EXISTS (
           SELECT 1 FROM inventory_schema.purchase_order_lines ol JOIN inventory_schema.materials m ON m.id = ol.material_id
            WHERE ol.order_id = o.id AND (m.code ILIKE $${n} OR m.name ILIKE $${n})))`,
      );
    }
    const headers = await pool.query<Row>(
      `SELECT o.*, sp.code AS supplier_code, sp.name AS supplier_name
         FROM inventory_schema.purchase_orders o JOIN inventory_schema.suppliers sp ON sp.id = o.supplier_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY o.created_at DESC LIMIT ${LIST_LIMIT}`,
      values,
    );
    return this.withLines(pool, headers.rows);
  }

  async getOrder(tenantId: string, id: string): Promise<PurchaseOrder | null> {
    const pool = await this.poolFor(tenantId);
    return this.load(pool, id);
  }

  async createOrder(tenantId: string, input: PurchaseOrderInput, actorId: string | null): Promise<PurchaseOrder> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      await this.assertSupplierActive(client, input.supplierId);
      const inserted = await client.query<Row>(
        `INSERT INTO inventory_schema.purchase_orders (code, supplier_id, order_date, expected_on, note, created_by, purpose, purpose_refs)
         VALUES ('DMH-' || lpad(nextval('inventory_schema.purchase_order_seq')::text, 6, '0'), $1, COALESCE($2::date, CURRENT_DATE), $3, $4, $5, $6, $7::jsonb)
         RETURNING id`,
        [input.supplierId, input.orderDate, input.expectedOn, input.note, actorId, input.purpose, JSON.stringify(input.purposeRefs)],
      );
      const id = String(inserted.rows[0]['id']);
      await this.writeLines(client, id, input);
      return (await this.load(client, id)) as PurchaseOrder;
    });
  }

  async replaceOrder(tenantId: string, id: string, input: PurchaseOrderInput): Promise<PurchaseOrder | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await client.query<Row>('SELECT code, status FROM inventory_schema.purchase_orders WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rows[0]) return null;
      this.assertStatus(current.rows[0], ['DRAFT', 'REJECTED'], 'Chỉ sửa được đơn mua đang Nháp hoặc Bị từ chối');
      await this.assertSupplierActive(client, input.supplierId);
      // Sửa lại đơn bị từ chối: về Nháp, sang vòng duyệt mới (quyết định cũ giữ làm lịch sử nhưng không còn tính).
      await client.query(
        `UPDATE inventory_schema.purchase_orders
            SET supplier_id = $2, order_date = COALESCE($3::date, order_date), expected_on = $4, note = $5, updated_at = now(),
                purpose = $6, purpose_refs = $7::jsonb,
                status = 'DRAFT',
                approval_round = approval_round + CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END,
                reject_note = NULL,
                procedure_instance_id = NULL, procedure_instance_code = NULL
          WHERE id = $1`,
        [id, input.supplierId, input.orderDate, input.expectedOn, input.note, input.purpose, JSON.stringify(input.purposeRefs)],
      );
      await client.query('DELETE FROM inventory_schema.purchase_order_lines WHERE order_id = $1', [id]);
      await this.writeLines(client, id, input);
      return this.load(client, id);
    });
  }

  async submitOrder(
    tenantId: string,
    id: string,
    actorId: string | null,
    approveNow: boolean,
    instance?: ProcedureInstanceRef,
  ): Promise<PurchaseOrder | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await client.query<Row>('SELECT code, status FROM inventory_schema.purchase_orders WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rows[0]) return null;
      this.assertStatus(current.rows[0], ['DRAFT'], 'Chỉ gửi duyệt được đơn mua đang ở trạng thái Nháp');
      await this.assertSourcesOpen(client, id);
      await client.query(
        `UPDATE inventory_schema.purchase_orders
            SET status = $3, submitted_by = $2, submitted_at = now(), reject_note = NULL,
                approved_by = CASE WHEN $4 THEN $2::uuid ELSE NULL END,
                approved_at = CASE WHEN $4 THEN now() ELSE NULL END,
                procedure_instance_id = $5, procedure_instance_code = $6,
                updated_at = now()
          WHERE id = $1`,
        [id, actorId, approveNow ? 'APPROVED' : 'PENDING_APPROVAL', approveNow, instance?.id ?? null, instance?.code ?? null],
      );
      return this.load(client, id);
    });
  }

  async applyProcedureOutcome(tenantId: string, id: string, instanceId: string, outcome: ProcedureOutcomeKind): Promise<PurchaseOrder | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await client.query<Row>(
        'SELECT status, procedure_instance_id FROM inventory_schema.purchase_orders WHERE id = $1 FOR UPDATE',
        [id],
      );
      const row = current.rows[0];
      if (!row || String(row['status']) !== 'PENDING_APPROVAL' || String(row['procedure_instance_id'] ?? '') !== instanceId) return null;
      if (outcome === 'APPROVED') {
        await this.assertSourcesOpen(client, id);
        await client.query(
          `UPDATE inventory_schema.purchase_orders SET status = 'APPROVED', approved_at = now(), updated_at = now() WHERE id = $1`,
          [id],
        );
      } else if (outcome === 'REJECTED') {
        await client.query(
          `UPDATE inventory_schema.purchase_orders
              SET status = 'REJECTED', reject_note = 'Quy trình duyệt đã từ chối đơn mua này.', updated_at = now() WHERE id = $1`,
          [id],
        );
      } else {
        await client.query(
          `UPDATE inventory_schema.purchase_orders
              SET status = 'DRAFT', approval_round = approval_round + 1, procedure_instance_id = NULL, procedure_instance_code = NULL,
                  updated_at = now()
            WHERE id = $1`,
          [id],
        );
      }
      return this.load(client, id);
    });
  }

  async listPendingProcedure(tenantId: string): Promise<{ id: string; instanceId: string }[]> {
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT id, procedure_instance_id FROM inventory_schema.purchase_orders
        WHERE status = 'PENDING_APPROVAL' AND procedure_instance_id IS NOT NULL LIMIT 200`,
    );
    return result.rows.map((row) => ({ id: String(row['id']), instanceId: String(row['procedure_instance_id']) }));
  }

  async decideOrder(tenantId: string, id: string, input: PurchaseDecisionInput): Promise<PurchaseOrder | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await client.query<Row>(
        'SELECT code, status, approval_round FROM inventory_schema.purchase_orders WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!current.rows[0]) return null;
      this.assertStatus(current.rows[0], ['PENDING_APPROVAL'], 'Chỉ duyệt hoặc từ chối được đơn mua đang Chờ duyệt');
      const round = Number(current.rows[0]['approval_round']);
      try {
        await client.query(
          `INSERT INTO inventory_schema.purchase_order_approvals (order_id, round, user_id, slot, decision, note)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [id, round, input.userId, input.slot, input.decision, input.note],
        );
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new InventoryError('APPROVAL_ALREADY_RECORDED', 'Bạn hoặc người cùng vai trò đã quyết định đơn này ở vòng duyệt hiện tại.', 409);
        }
        throw error;
      }
      if (input.decision === 'REJECTED') {
        await client.query(
          `UPDATE inventory_schema.purchase_orders SET status = 'REJECTED', reject_note = $2, updated_at = now() WHERE id = $1`,
          [id, input.note],
        );
        return this.load(client, id);
      }
      let complete = input.completesOn === 'ANY' || input.slot === 'OVERRIDE';
      if (!complete) {
        const done = await client.query<Row>(
          `SELECT slot FROM inventory_schema.purchase_order_approvals WHERE order_id = $1 AND round = $2 AND decision = 'APPROVED'`,
          [id, round],
        );
        const have = new Set(done.rows.map((row) => String(row['slot'])));
        complete = (input.completesOn as readonly string[]).every((slot) => have.has(slot));
      }
      if (complete) {
        await this.assertSourcesOpen(client, id);
        await client.query(
          `UPDATE inventory_schema.purchase_orders SET status = 'APPROVED', approved_by = $2, approved_at = now(), updated_at = now() WHERE id = $1`,
          [id, input.userId],
        );
      }
      return this.load(client, id);
    });
  }

  async withdrawOrder(tenantId: string, id: string): Promise<PurchaseOrder | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await client.query<Row>('SELECT code, status FROM inventory_schema.purchase_orders WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rows[0]) return null;
      this.assertStatus(current.rows[0], ['PENDING_APPROVAL'], 'Chỉ thu hồi được đơn mua đang Chờ duyệt');
      await client.query(
        `UPDATE inventory_schema.purchase_orders
            SET status = 'DRAFT', approval_round = approval_round + 1, procedure_instance_id = NULL, procedure_instance_code = NULL, updated_at = now()
          WHERE id = $1`,
        [id],
      );
      return this.load(client, id);
    });
  }

  async approvalContexts(tenantId: string, orderIds: readonly string[]): Promise<Map<string, PurchaseApprovalContext>> {
    const result = new Map<string, PurchaseApprovalContext>();
    if (!orderIds.length) return result;
    const pool = await this.poolFor(tenantId);
    const headers = await pool.query<Row>(
      'SELECT id, approval_round, submitted_by, procedure_instance_id, procedure_instance_code FROM inventory_schema.purchase_orders WHERE id = ANY($1::uuid[])',
      [orderIds],
    );
    const rows = await pool.query<Row>(
      `SELECT a.order_id, a.user_id, a.slot, a.decision, a.decided_at, a.note
         FROM inventory_schema.purchase_order_approvals a
         JOIN inventory_schema.purchase_orders o ON o.id = a.order_id AND o.approval_round = a.round
        WHERE a.order_id = ANY($1::uuid[]) ORDER BY a.decided_at`,
      [orderIds],
    );
    for (const header of headers.rows) {
      result.set(String(header['id']), {
        round: Number(header['approval_round']),
        submittedBy: optText(header['submitted_by']),
        records: [],
        procedureInstanceId: optText(header['procedure_instance_id']),
        procedureInstanceCode: optText(header['procedure_instance_code']),
      });
    }
    for (const row of rows.rows) {
      const context = result.get(String(row['order_id']));
      if (!context) continue;
      (context.records as PurchaseApprovalContext['records'][number][]).push({
        userId: String(row['user_id']),
        slot: String(row['slot']),
        decision: String(row['decision']) as 'APPROVED' | 'REJECTED',
        decidedAt: iso(row['decided_at']),
        note: optText(row['note']),
      });
    }
    return result;
  }

  async cancelOrder(tenantId: string, id: string, actorId: string | null, note: string | null): Promise<PurchaseOrder | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await client.query<Row>('SELECT code, status FROM inventory_schema.purchase_orders WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rows[0]) return null;
      this.assertStatus(current.rows[0], ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED'], 'Chỉ huỷ được đơn mua chưa nhập hàng');
      await client.query(
        `UPDATE inventory_schema.purchase_orders
            SET status = 'CANCELLED', cancelled_by = $2, cancelled_at = now(), cancel_note = $3, updated_at = now()
          WHERE id = $1`,
        [id, actorId, note],
      );
      return this.load(client, id);
    });
  }

  async setReceiptStatus(
    tenantId: string,
    id: string,
    status: 'APPROVED' | 'PARTIALLY_RECEIVED' | 'RECEIVED',
  ): Promise<PurchaseOrder | null> {
    const pool = await this.poolFor(tenantId);
    await pool.query(
      `UPDATE inventory_schema.purchase_orders SET status = $2, updated_at = now()
        WHERE id = $1 AND status IN ('APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED') AND status <> $2`,
      [id, status],
    );
    return this.load(pool, id);
  }

  async proposalIdsOfOrder(tenantId: string, id: string): Promise<string[]> {
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT DISTINCT pl.proposal_id
         FROM inventory_schema.purchase_order_lines ol
         JOIN inventory_schema.purchase_order_line_sources s ON s.order_line_id = ol.id
         JOIN inventory_schema.material_proposal_lines pl ON pl.id = s.proposal_line_id
        WHERE ol.order_id = $1`,
      [id],
    );
    return result.rows.map((row) => String(row['proposal_id']));
  }

  async demand(tenantId: string): Promise<PurchaseDemandBase[]> {
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT l.id AS line_id, l.quantity, l.needed_on, l.line_no, p.id AS proposal_id, p.code AS proposal_code, p.source_code, p.source_type,
              m.code AS material_code, m.name AS material_name, m.unit, w.code AS warehouse_code,
              COALESCE((SELECT SUM(s.quantity)
                          FROM inventory_schema.purchase_order_line_sources s
                          JOIN inventory_schema.purchase_order_lines ol ON ol.id = s.order_line_id
                          JOIN inventory_schema.purchase_orders o ON o.id = ol.order_id
                         WHERE s.proposal_line_id = l.id AND o.status NOT IN ${INACTIVE_ORDER_STATUSES}), 0) AS ordered
         FROM inventory_schema.material_proposal_lines l
         JOIN inventory_schema.material_proposals p ON p.id = l.proposal_id
         JOIN inventory_schema.materials m ON m.id = l.material_id
         LEFT JOIN inventory_schema.warehouses w ON w.id = l.warehouse_id
        WHERE p.status = 'OPEN'
        ORDER BY p.created_at DESC, l.needed_on ASC NULLS LAST, l.line_no ASC
        LIMIT ${DEMAND_LIMIT}`,
    );
    const lines: PurchaseDemandBase[] = [];
    for (const row of result.rows) {
      const needed = Number(row['quantity']);
      const ordered = Number(row['ordered']);
      const remaining = round(needed - ordered, 3);
      if (remaining <= EPSILON) continue;
      lines.push({
        proposalId: String(row['proposal_id']),
        proposalCode: String(row['proposal_code']),
        proposalLineId: String(row['line_id']),
        sourceCode: optText(row['source_code']),
        sourceType: optText(row['source_type']),
        materialCode: String(row['material_code']),
        materialName: String(row['material_name']),
        unit: String(row['unit'] ?? ''),
        needed,
        ordered: round(ordered, 3),
        remaining,
        neededOn: dateText(row['needed_on']),
        warehouseCode: optText(row['warehouse_code']),
      });
    }
    return lines;
  }

  async openLines(tenantId: string, materialCodes: readonly string[]): Promise<OpenPurchaseLine[]> {
    const codes = [...new Set(materialCodes.map((code) => code.toUpperCase()))];
    if (!codes.length) return [];
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT o.id AS order_id, o.status, ol.id AS line_id, upper(m.code) AS material_code, ol.quantity,
              COALESCE((SELECT SUM(s.quantity) FROM inventory_schema.purchase_order_line_sources s WHERE s.order_line_id = ol.id), 0) AS sourced
         FROM inventory_schema.purchase_order_lines ol
         JOIN inventory_schema.purchase_orders o ON o.id = ol.order_id
         JOIN inventory_schema.materials m ON m.id = ol.material_id
        WHERE o.status IN ('PENDING_APPROVAL', 'APPROVED', 'PARTIALLY_RECEIVED') AND upper(m.code) = ANY($1::text[])`,
      [codes],
    );
    return result.rows.map((row) => ({
      orderId: String(row['order_id']),
      status: String(row['status']),
      lineId: String(row['line_id']),
      materialCode: String(row['material_code']),
      quantity: Number(row['quantity']),
      sourced: Number(row['sourced']),
    }));
  }

  async purchaseHistory(tenantId: string, materialCodes: readonly string[]): Promise<Map<string, MaterialPurchaseHistory>> {
    const history = new Map<string, MaterialPurchaseHistory>();
    const codes = [...new Set(materialCodes.map((code) => code.toUpperCase()))];
    if (!codes.length) return history;
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT DISTINCT ON (upper(m.code)) upper(m.code) AS material_code, ol.unit_price,
              sp.id AS supplier_id, sp.code AS supplier_code, sp.name AS supplier_name
         FROM inventory_schema.purchase_order_lines ol
         JOIN inventory_schema.purchase_orders o ON o.id = ol.order_id
         JOIN inventory_schema.materials m ON m.id = ol.material_id
         JOIN inventory_schema.suppliers sp ON sp.id = o.supplier_id
        WHERE o.approved_at IS NOT NULL AND o.status IN ('APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED') AND upper(m.code) = ANY($1::text[])
        ORDER BY upper(m.code), o.approved_at DESC, o.created_at DESC`,
      [codes],
    );
    for (const row of result.rows) {
      history.set(String(row['material_code']), {
        supplier: { id: String(row['supplier_id']), code: String(row['supplier_code']), name: String(row['supplier_name']) },
        unitPrice: Number(row['unit_price']),
      });
    }
    return history;
  }

  async proposalSummaries(tenantId: string, proposalIds: readonly string[]): Promise<Map<string, ProposalPurchaseSummary>> {
    const summaries = new Map<string, ProposalPurchaseSummary>();
    if (!proposalIds.length) return summaries;
    const working = new Map<string, { orders: { id: string; code: string; status: string; supplierName: string; quantity: number }[]; orderedByMaterial: Map<string, number> }>();
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT pl.proposal_id, o.id AS order_id, o.code AS order_code, o.status, sp.name AS supplier_name,
              m.code AS material_code, SUM(s.quantity) AS quantity
         FROM inventory_schema.purchase_order_line_sources s
         JOIN inventory_schema.material_proposal_lines pl ON pl.id = s.proposal_line_id
         JOIN inventory_schema.materials m ON m.id = pl.material_id
         JOIN inventory_schema.purchase_order_lines ol ON ol.id = s.order_line_id
         JOIN inventory_schema.purchase_orders o ON o.id = ol.order_id
         JOIN inventory_schema.suppliers sp ON sp.id = o.supplier_id
        WHERE pl.proposal_id = ANY($1::uuid[]) AND o.status NOT IN ${INACTIVE_ORDER_STATUSES}
        GROUP BY pl.proposal_id, o.id, o.code, o.status, sp.name, m.code, o.created_at
        ORDER BY o.created_at`,
      [proposalIds],
    );
    for (const row of result.rows) {
      const key = String(row['proposal_id']);
      const summary =
        working.get(key) ?? { orders: [] as { id: string; code: string; status: string; supplierName: string; quantity: number }[], orderedByMaterial: new Map<string, number>() };
      working.set(key, summary);
      const quantity = Number(row['quantity']);
      const existing = summary.orders.find((order) => order.id === String(row['order_id']));
      if (existing) existing.quantity = round(existing.quantity + quantity, 3);
      else
        summary.orders.push({
          id: String(row['order_id']),
          code: String(row['order_code']),
          status: String(row['status']),
          supplierName: String(row['supplier_name']),
          quantity,
        });
      const code = String(row['material_code']);
      summary.orderedByMaterial.set(code, round((summary.orderedByMaterial.get(code) ?? 0) + quantity, 3));
    }
    for (const [key, value] of working) summaries.set(key, value);
    return summaries;
  }

  // ----------------------------------------------------------------- Nội bộ

  /** Mọi đề xuất nguồn của đơn còn Chờ xử lý (đóng rồi thì phải bỏ nguồn đó khỏi đơn trước khi duyệt). */
  private async assertSourcesOpen(client: Queryable, id: string): Promise<void> {
    const closed = await client.query<Row>(
      `SELECT DISTINCT p.code
         FROM inventory_schema.purchase_order_lines ol
         JOIN inventory_schema.purchase_order_line_sources s ON s.order_line_id = ol.id
         JOIN inventory_schema.material_proposal_lines pl ON pl.id = s.proposal_line_id
         JOIN inventory_schema.material_proposals p ON p.id = pl.proposal_id
        WHERE ol.order_id = $1 AND p.status NOT IN ('OPEN', 'PENDING_APPROVAL')`,
      [id],
    );
    if (closed.rows.length) {
      const codes = closed.rows.map((row) => String(row['code'])).join(', ');
      throw new InventoryError('PROPOSAL_NOT_OPEN', `Đề xuất vật tư ${codes} không còn chờ xử lý; sửa đơn để bỏ nguồn đó trước khi duyệt.`, 409);
    }
  }

  private assertStatus(row: Row, allowed: readonly PurchaseOrderStatus[], prefix: string): void {
    const status = String(row['status']) as PurchaseOrderStatus;
    if (!allowed.includes(status)) {
      throw new InventoryError(
        'PURCHASE_ORDER_STATE',
        `${prefix}; đơn ${String(row['code'])} đang ở trạng thái ${PURCHASE_ORDER_STATUS_LABELS[status] ?? status}.`,
        409,
      );
    }
  }

  private async assertSupplierActive(db: Queryable, supplierId: string): Promise<void> {
    const supplier = await db.query<Row>('SELECT code, name, is_active FROM inventory_schema.suppliers WHERE id = $1', [supplierId]);
    if (!supplier.rows[0]) throw new InventoryError('SUPPLIER_NOT_FOUND', 'Không tìm thấy nhà cung cấp.', 404);
    if (!supplier.rows[0]['is_active']) {
      throw new InventoryError('SUPPLIER_INACTIVE', `Nhà cung cấp ${String(supplier.rows[0]['name'])} đã ngừng dùng nên không lập đơn mua được.`, 409);
    }
  }

  /** Ghi các dòng và nguồn của đơn `orderId`; kiểm vật tư và nguồn, khoá các dòng đề xuất liên quan để chặn vượt số cần. */
  private async writeLines(db: Queryable, orderId: string, input: PurchaseOrderInput): Promise<void> {
    const codes = [...new Set(input.lines.map((line) => line.materialCode.toUpperCase()))];
    const materials = await db.query<Row>(
      'SELECT id, upper(code) AS code, kind FROM inventory_schema.materials WHERE upper(code) = ANY($1::text[])',
      [codes],
    );
    const materialIds = new Map(materials.rows.map((row) => [String(row['code']), String(row['id'])]));
    for (const line of input.lines) {
      if (!materialIds.has(line.materialCode.toUpperCase())) throw new MaterialNotFoundError(line.materialCode);
    }
    // Đơn mua dùng để nhập kho nên chỉ nhận hàng quản lý tồn; dịch vụ không có tồn để nhập.
    const service = materials.rows.find((row) => String(row['kind']) === 'SERVICE');
    if (service) throw new InventoryError('SERVICE_NOT_PURCHASABLE', `${String(service['code'])} là dịch vụ, không quản lý tồn nên không đưa vào đơn mua nhập kho.`, 400);

    const proposalLineIds = [...new Set(input.lines.flatMap((line) => line.sources.map((source) => source.proposalLineId)))];
    const proposalLines = new Map<string, { quantity: number; materialCode: string; proposalCode: string; proposalStatus: string }>();
    const usedElsewhere = new Map<string, number>();
    if (proposalLineIds.length) {
      const found = await db.query<Row>(
        `SELECT l.id, l.quantity, m.code AS material_code, p.code AS proposal_code, p.status AS proposal_status
           FROM inventory_schema.material_proposal_lines l
           JOIN inventory_schema.material_proposals p ON p.id = l.proposal_id
           JOIN inventory_schema.materials m ON m.id = l.material_id
          WHERE l.id = ANY($1::uuid[])
          ORDER BY l.id
          FOR UPDATE OF l`,
        [proposalLineIds],
      );
      for (const row of found.rows) {
        proposalLines.set(String(row['id']), {
          quantity: Number(row['quantity']),
          materialCode: String(row['material_code']),
          proposalCode: String(row['proposal_code']),
          proposalStatus: String(row['proposal_status']),
        });
      }
      const used = await db.query<Row>(
        `SELECT s.proposal_line_id, SUM(s.quantity) AS quantity
           FROM inventory_schema.purchase_order_line_sources s
           JOIN inventory_schema.purchase_order_lines ol ON ol.id = s.order_line_id
           JOIN inventory_schema.purchase_orders o ON o.id = ol.order_id
          WHERE s.proposal_line_id = ANY($1::uuid[]) AND o.id <> $2 AND o.status NOT IN ${INACTIVE_ORDER_STATUSES}
          GROUP BY s.proposal_line_id`,
        [proposalLineIds, orderId],
      );
      for (const row of used.rows) usedElsewhere.set(String(row['proposal_line_id']), Number(row['quantity']));
    }

    const requested = new Map<string, number>();
    input.lines.forEach((line, index) => {
      const seen = new Set<string>();
      for (const source of line.sources) {
        const target = proposalLines.get(source.proposalLineId);
        if (!target) throw new InventoryError('PROPOSAL_LINE_NOT_FOUND', `Dòng ${index + 1}: không tìm thấy dòng đề xuất vật tư được chọn làm nguồn.`, 404);
        if (seen.has(source.proposalLineId)) {
          throw new InventoryError('SOURCE_DUPLICATED', `Dòng ${index + 1}: một dòng đề xuất ${target.proposalCode} chỉ chọn một lần trong cùng dòng mua.`, 400);
        }
        seen.add(source.proposalLineId);
        // Mua trước, đề xuất sau: nguồn có thể là đề xuất còn Chờ duyệt (đơn hiện cờ "chưa duyệt nhu cầu" cho người duyệt).
        if (target.proposalStatus !== 'OPEN' && target.proposalStatus !== 'PENDING_APPROVAL') {
          throw new InventoryError('PROPOSAL_NOT_OPEN', `Dòng ${index + 1}: đề xuất vật tư ${target.proposalCode} không còn chờ xử lý.`, 409);
        }
        if (target.materialCode.toUpperCase() !== line.materialCode.toUpperCase()) {
          throw new InventoryError(
            'SOURCE_MATERIAL_MISMATCH',
            `Dòng ${index + 1}: nguồn ${target.proposalCode} là vật tư ${target.materialCode}, khác vật tư ${line.materialCode} của dòng mua.`,
            409,
          );
        }
        requested.set(source.proposalLineId, (requested.get(source.proposalLineId) ?? 0) + source.quantity);
      }
      const sourced = line.sources.reduce((sum, source) => sum + source.quantity, 0);
      if (sourced > line.quantity + EPSILON) {
        throw new InventoryError('SOURCE_EXCEEDS_LINE', `Dòng ${index + 1}: tổng số lượng các nguồn (${round(sourced, 3)}) vượt số lượng mua (${line.quantity}).`, 409);
      }
    });
    for (const [lineId, quantity] of requested) {
      const target = proposalLines.get(lineId);
      if (!target) continue;
      const remaining = round(target.quantity - (usedElsewhere.get(lineId) ?? 0), 3);
      if (quantity > remaining + EPSILON) {
        throw new InventoryError(
          'SOURCE_EXCEEDS_NEED',
          `Đề xuất ${target.proposalCode}, vật tư ${target.materialCode}: chỉ còn cần mua thêm ${Math.max(remaining, 0)}, đơn này đang đặt ${round(quantity, 3)}.`,
          409,
          { remaining: Math.max(remaining, 0), requested: round(quantity, 3) },
        );
      }
    }

    let lineNo = 0;
    for (const line of input.lines) {
      lineNo += 1;
      const inserted = await db.query<Row>(
        `INSERT INTO inventory_schema.purchase_order_lines (order_id, line_no, material_id, quantity, unit_price, vat_rate, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [orderId, lineNo, materialIds.get(line.materialCode.toUpperCase()), line.quantity, line.unitPrice, line.vatRate, line.note],
      );
      const lineId = String(inserted.rows[0]['id']);
      for (const source of line.sources) {
        await db.query(
          'INSERT INTO inventory_schema.purchase_order_line_sources (order_line_id, proposal_line_id, quantity) VALUES ($1, $2, $3)',
          [lineId, source.proposalLineId, source.quantity],
        );
      }
    }
  }

  private async load(db: Queryable, id: string): Promise<PurchaseOrder | null> {
    const header = await db.query<Row>(
      `SELECT o.*, sp.code AS supplier_code, sp.name AS supplier_name
         FROM inventory_schema.purchase_orders o JOIN inventory_schema.suppliers sp ON sp.id = o.supplier_id
        WHERE o.id = $1`,
      [id],
    );
    if (!header.rows[0]) return null;
    return (await this.withLines(db, header.rows))[0];
  }

  private async withLines(db: Queryable, headers: readonly Row[]): Promise<PurchaseOrder[]> {
    if (!headers.length) return [];
    const ids = headers.map((row) => String(row['id']));
    const lines = await db.query<Row>(
      `SELECT ol.id, ol.order_id, ol.line_no, ol.quantity, ol.unit_price, ol.vat_rate, ol.note,
              m.code AS material_code, m.name AS material_name, m.unit
         FROM inventory_schema.purchase_order_lines ol JOIN inventory_schema.materials m ON m.id = ol.material_id
        WHERE ol.order_id = ANY($1::uuid[]) ORDER BY ol.order_id, ol.line_no`,
      [ids],
    );
    const sources = await db.query<Row>(
      `SELECT s.order_line_id, s.proposal_line_id, s.quantity, p.id AS proposal_id, p.code AS proposal_code, p.status AS proposal_status
         FROM inventory_schema.purchase_order_line_sources s
         JOIN inventory_schema.purchase_order_lines ol ON ol.id = s.order_line_id
         JOIN inventory_schema.material_proposal_lines pl ON pl.id = s.proposal_line_id
         JOIN inventory_schema.material_proposals p ON p.id = pl.proposal_id
        WHERE ol.order_id = ANY($1::uuid[]) ORDER BY p.code, pl.line_no`,
      [ids],
    );
    const sourcesByLine = new Map<string, PurchaseOrderLine['sources'][number][]>();
    const orderOfLine = new Map(lines.rows.map((row) => [String(row['id']), String(row['order_id'])]));
    const proposalStatusesByOrder = new Map<string, Set<string>>();
    for (const row of sources.rows) {
      const key = String(row['order_line_id']);
      const orderKey = orderOfLine.get(key);
      if (orderKey) {
        const set = proposalStatusesByOrder.get(orderKey) ?? new Set<string>();
        set.add(String(row['proposal_status']));
        proposalStatusesByOrder.set(orderKey, set);
      }
      const list = sourcesByLine.get(key) ?? [];
      list.push({
        proposalId: String(row['proposal_id']),
        proposalCode: String(row['proposal_code']),
        proposalLineId: String(row['proposal_line_id']),
        quantity: Number(row['quantity']),
      });
      sourcesByLine.set(key, list);
    }
    const linesByOrder = new Map<string, PurchaseOrderLine[]>();
    for (const row of lines.rows) {
      const key = String(row['order_id']);
      const list = linesByOrder.get(key) ?? [];
      list.push({
        id: String(row['id']),
        lineNo: Number(row['line_no']),
        materialCode: String(row['material_code']),
        materialName: String(row['material_name']),
        unit: String(row['unit'] ?? ''),
        quantity: Number(row['quantity']),
        unitPrice: Number(row['unit_price']),
        vatRate: row['vat_rate'] == null ? null : Number(row['vat_rate']),
        note: optText(row['note']),
        sources: sourcesByLine.get(String(row['id'])) ?? [],
      });
      linesByOrder.set(key, list);
    }
    return headers.map((row) => {
      const orderLines = linesByOrder.get(String(row['id'])) ?? [];
      const proposalStatuses = proposalStatusesByOrder.get(String(row['id']));
      const proposalApproved: PurchaseOrder['proposalApproved'] = !proposalStatuses
        ? 'NONE'
        : [...proposalStatuses].every((status) => status === 'OPEN' || status === 'CLOSED')
          ? 'APPROVED'
          : 'PENDING';
      return {
        id: String(row['id']),
        purpose: (String(row['purpose'] ?? 'STOCK') as PurchasePurpose),
        purposeRefs: toPurposeRefs(row['purpose_refs']),
        proposalApproved,
        code: String(row['code']),
        status: String(row['status']) as PurchaseOrderStatus,
        supplierId: String(row['supplier_id']),
        supplierCode: String(row['supplier_code']),
        supplierName: String(row['supplier_name']),
        orderDate: dateText(row['order_date']) ?? '',
        expectedOn: dateText(row['expected_on']),
        note: optText(row['note']),
        subtotal: round(orderLines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0), 2),
        createdAt: iso(row['created_at']),
        createdBy: optText(row['created_by']),
        approvedAt: row['approved_at'] ? iso(row['approved_at']) : null,
        approvedBy: optText(row['approved_by']),
        cancelledAt: row['cancelled_at'] ? iso(row['cancelled_at']) : null,
        cancelNote: optText(row['cancel_note']),
        rejectNote: optText(row['reject_note']),
        lines: orderLines,
      };
    });
  }
}
