import {
  PostgresPoolRegistry,
  TenantDatabaseRegistry,
  inTransaction,
} from '@enterprise-platform/adapter-database';
import type {
  MaterialProposal,
  MaterialProposalLine,
  MaterialProposalListQuery,
  MaterialProposalPurchaseLink,
  MaterialProposalStatus,
} from '@enterprise-platform/contracts-inventory';
import { INVENTORY_MATERIAL_PROPOSAL_FULFILLED } from '@enterprise-platform/contracts-inventory';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type {
  MaterialProposalStore,
  NewMaterialProposal,
  NewMaterialProposalLine,
} from '../application/material-proposal-store.port.js';
import type {
  ProcedureInstanceRef,
  ProcedureOutcomeKind,
  PurchaseApprovalContext,
  PurchaseDecisionInput,
} from '../application/purchasing-store.port.js';
import {
  DocumentIdempotencyConflictError,
  InventoryError,
  MaterialNotFoundError,
  WarehouseNotFoundError,
} from '../domain/inventory.error.js';
import { writeInventoryOutbox } from './postgres-inventory-store.js';

type Row = QueryResultRow & Record<string, unknown>;
type Queryable = Pick<PoolClient, 'query'>;

const LIST_LIMIT = 200;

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

function toLine(row: Row): MaterialProposalLine {
  return {
    id: String(row['id']),
    lineNo: Number(row['line_no']),
    materialCode: String(row['material_code']),
    materialName: String(row['material_name']),
    unit: String(row['unit'] ?? ''),
    warehouseCode: optText(row['warehouse_code']),
    quantity: Number(row['quantity']),
    neededOn: dateText(row['needed_on']),
  };
}

function toProposal(row: Row, lines: readonly MaterialProposalLine[], purchases: readonly MaterialProposalPurchaseLink[]): MaterialProposal {
  return {
    id: String(row['id']),
    code: String(row['code']),
    status: String(row['status']) as MaterialProposalStatus,
    sourceType: String(row['source_type']),
    sourceId: String(row['source_id']),
    sourceCode: optText(row['source_code']),
    note: optText(row['note']),
    createdAt: iso(row['created_at']),
    createdBy: optText(row['created_by']),
    closedAt: row['closed_at'] ? iso(row['closed_at']) : null,
    closedBy: optText(row['closed_by']),
    closeNote: optText(row['close_note']),
    rejectNote: optText(row['reject_note']),
    lines,
    purchases,
    progress: null,
  };
}

/** Đề xuất vật tư của Kho (`inventory_schema.material_proposals`). */
export class PostgresMaterialProposalStore implements MaterialProposalStore {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
  ) {}

  private poolFor(tenantId: string): Promise<Pool> {
    return this.pools.forTenant(this.references.require(tenantId));
  }

  async create(tenantId: string, input: NewMaterialProposal): Promise<MaterialProposal> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const existing = await client.query<Row>(
        'SELECT id, request_hash FROM inventory_schema.material_proposals WHERE idempotency_key = $1',
        [input.idempotencyKey],
      );
      if (existing.rows[0]) {
        if (String(existing.rows[0]['request_hash']) !== input.requestHash) {
          throw new DocumentIdempotencyConflictError(input.idempotencyKey);
        }
        return (await this.load(client, String(existing.rows[0]['id']))) as MaterialProposal;
      }
      const codes = [...new Set(input.lines.map((line) => line.materialCode.toUpperCase()))];
      const materials = await client.query<Row>(
        'SELECT id, upper(code) AS code FROM inventory_schema.materials WHERE upper(code) = ANY($1::text[])',
        [codes],
      );
      const materialIds = new Map(materials.rows.map((row) => [String(row['code']), String(row['id'])]));
      const warehouseCodes = [...new Set(input.lines.map((line) => line.warehouseCode?.toUpperCase()).filter((code): code is string => !!code))];
      const warehouses = warehouseCodes.length
        ? await client.query<Row>('SELECT id, upper(code) AS code FROM inventory_schema.warehouses WHERE upper(code) = ANY($1::text[])', [warehouseCodes])
        : { rows: [] as Row[] };
      const warehouseIds = new Map(warehouses.rows.map((row) => [String(row['code']), String(row['id'])]));
      for (const line of input.lines) {
        if (!materialIds.has(line.materialCode.toUpperCase())) throw new MaterialNotFoundError(line.materialCode);
        if (line.warehouseCode && !warehouseIds.has(line.warehouseCode.toUpperCase())) throw new WarehouseNotFoundError(line.warehouseCode);
      }
      const header = await client.query<Row>(
        `INSERT INTO inventory_schema.material_proposals
           (code, source_type, source_id, source_code, note, idempotency_key, request_hash, created_by, status, submitted_by, submitted_at)
         VALUES ('DXVT-' || lpad(nextval('inventory_schema.material_proposal_seq')::text, 6, '0'), $1, $2, $3, $4, $5, $6, $7, $8::text,
                 CASE WHEN $8::text = 'PENDING_APPROVAL' THEN $7::uuid ELSE NULL END,
                 CASE WHEN $8::text = 'PENDING_APPROVAL' THEN now() ELSE NULL END)
         RETURNING id`,
        [
          input.sourceType,
          input.sourceId,
          input.sourceCode,
          input.note,
          input.idempotencyKey,
          input.requestHash,
          input.createdBy,
          input.initialStatus ?? 'OPEN',
        ],
      );
      const id = String(header.rows[0]['id']);
      let lineNo = 0;
      for (const line of input.lines) {
        lineNo += 1;
        await client.query(
          `INSERT INTO inventory_schema.material_proposal_lines (proposal_id, line_no, material_id, warehouse_id, quantity, needed_on)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            id,
            lineNo,
            materialIds.get(line.materialCode.toUpperCase()),
            line.warehouseCode ? warehouseIds.get(line.warehouseCode.toUpperCase()) : null,
            line.quantity,
            line.neededOn ?? null,
          ],
        );
      }
      return (await this.load(client, id)) as MaterialProposal;
    });
  }

  async list(tenantId: string, query: MaterialProposalListQuery): Promise<MaterialProposal[]> {
    const pool = await this.poolFor(tenantId);
    const values: unknown[] = [];
    const where: string[] = [];
    if (query.status) {
      values.push(query.status);
      where.push(`p.status = $${values.length}`);
    }
    const search = query.search?.trim();
    if (search) {
      values.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(
        `(p.code ILIKE $${values.length} OR p.source_code ILIKE $${values.length} OR EXISTS (
           SELECT 1 FROM inventory_schema.material_proposal_lines l JOIN inventory_schema.materials m ON m.id = l.material_id
            WHERE l.proposal_id = p.id AND (m.code ILIKE $${values.length} OR m.name ILIKE $${values.length})))`,
      );
    }
    const headers = await pool.query<Row>(
      `SELECT p.* FROM inventory_schema.material_proposals p
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY (p.status IN ('PENDING_APPROVAL', 'OPEN')) DESC, p.created_at DESC LIMIT ${LIST_LIMIT}`,
      values,
    );
    return this.withLines(pool, headers.rows);
  }

  async get(tenantId: string, id: string): Promise<MaterialProposal | null> {
    const pool = await this.poolFor(tenantId);
    return this.load(pool, id);
  }

  async settle(
    tenantId: string,
    id: string,
    to: 'CLOSED' | 'CANCELLED',
    actorId: string | null,
    note: string | null,
  ): Promise<MaterialProposal | null> {
    const pool = await this.poolFor(tenantId);
    await pool.query(
      `UPDATE inventory_schema.material_proposals
          SET status = $2, closed_by = $3, closed_at = now(), close_note = $4
        WHERE id = $1 AND (status = 'OPEN' OR ($2 = 'CANCELLED' AND status IN ('PENDING_APPROVAL', 'REJECTED')))`,
      [id, to, actorId, note],
    );
    return this.load(pool, id);
  }

  async submit(
    tenantId: string,
    id: string,
    actorId: string | null,
    to: 'PENDING_APPROVAL' | 'OPEN',
    instance?: ProcedureInstanceRef,
  ): Promise<MaterialProposal | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await client.query<Row>(
        'SELECT code, status, procedure_instance_id FROM inventory_schema.material_proposals WHERE id = $1 FOR UPDATE',
        [id],
      );
      const row = current.rows[0];
      if (!row) return null;
      const status = String(row['status']);
      const stuck = status === 'PENDING_APPROVAL' && !row['procedure_instance_id'];
      if (status !== 'REJECTED' && !stuck) {
        throw new InventoryError(
          'PROPOSAL_STATE',
          `Chỉ gửi duyệt được đề xuất Bị từ chối (hoặc Chờ duyệt chưa có hồ sơ Quy trình); đề xuất ${String(row['code'])} đang ở trạng thái ${status}.`,
          409,
        );
      }
      await client.query(
        `UPDATE inventory_schema.material_proposals
            SET status = $2, submitted_by = $3, submitted_at = now(), reject_note = NULL,
                approval_round = approval_round + CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END,
                procedure_instance_id = $4, procedure_instance_code = $5
          WHERE id = $1`,
        [id, to, actorId, instance?.id ?? null, instance?.code ?? null],
      );
      return this.load(client, id);
    });
  }

  async attachProcedure(tenantId: string, id: string, instance: ProcedureInstanceRef): Promise<MaterialProposal | null> {
    const pool = await this.poolFor(tenantId);
    await pool.query(
      `UPDATE inventory_schema.material_proposals SET procedure_instance_id = $2, procedure_instance_code = $3
        WHERE id = $1 AND status = 'PENDING_APPROVAL' AND procedure_instance_id IS NULL`,
      [id, instance.id, instance.code],
    );
    return this.load(pool, id);
  }

  async decide(tenantId: string, id: string, input: PurchaseDecisionInput): Promise<MaterialProposal | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await client.query<Row>(
        'SELECT code, status, approval_round FROM inventory_schema.material_proposals WHERE id = $1 FOR UPDATE',
        [id],
      );
      const row = current.rows[0];
      if (!row) return null;
      if (String(row['status']) !== 'PENDING_APPROVAL') {
        throw new InventoryError(
          'PROPOSAL_STATE',
          `Chỉ duyệt hoặc từ chối được đề xuất đang Chờ duyệt; đề xuất ${String(row['code'])} đang ở trạng thái ${String(row['status'])}.`,
          409,
        );
      }
      const round = Number(row['approval_round']);
      try {
        await client.query(
          `INSERT INTO inventory_schema.material_proposal_approvals (proposal_id, round, user_id, slot, decision, note)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [id, round, input.userId, input.slot, input.decision, input.note],
        );
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new InventoryError('APPROVAL_ALREADY_RECORDED', 'Bạn hoặc người cùng vai trò đã quyết định đề xuất này ở vòng duyệt hiện tại.', 409);
        }
        throw error;
      }
      if (input.decision === 'REJECTED') {
        await client.query(`UPDATE inventory_schema.material_proposals SET status = 'REJECTED', reject_note = $2 WHERE id = $1`, [id, input.note]);
        return this.load(client, id);
      }
      let complete = input.completesOn === 'ANY' || input.slot === 'OVERRIDE';
      if (!complete) {
        const done = await client.query<Row>(
          `SELECT slot FROM inventory_schema.material_proposal_approvals WHERE proposal_id = $1 AND round = $2 AND decision = 'APPROVED'`,
          [id, round],
        );
        const have = new Set(done.rows.map((item) => String(item['slot'])));
        complete = (input.completesOn as readonly string[]).every((slot) => have.has(slot));
      }
      if (complete) await client.query(`UPDATE inventory_schema.material_proposals SET status = 'OPEN' WHERE id = $1`, [id]);
      return this.load(client, id);
    });
  }

  async update(
    tenantId: string,
    id: string,
    input: { readonly note: string | null; readonly lines: readonly NewMaterialProposalLine[] },
  ): Promise<MaterialProposal | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await client.query<Row>('SELECT code, status FROM inventory_schema.material_proposals WHERE id = $1 FOR UPDATE', [id]);
      const row = current.rows[0];
      if (!row) return null;
      if (String(row['status']) !== 'REJECTED') {
        throw new InventoryError('PROPOSAL_STATE', `Chỉ sửa được đề xuất Bị từ chối; đề xuất ${String(row['code'])} đang ở trạng thái ${String(row['status'])}.`, 409);
      }
      const codes = [...new Set(input.lines.map((line) => line.materialCode.toUpperCase()))];
      const materials = await client.query<Row>('SELECT id, upper(code) AS code FROM inventory_schema.materials WHERE upper(code) = ANY($1::text[])', [codes]);
      const materialIds = new Map(materials.rows.map((item) => [String(item['code']), String(item['id'])]));
      const warehouseCodes = [...new Set(input.lines.map((line) => line.warehouseCode?.toUpperCase()).filter((code): code is string => !!code))];
      const warehouses = warehouseCodes.length
        ? await client.query<Row>('SELECT id, upper(code) AS code FROM inventory_schema.warehouses WHERE upper(code) = ANY($1::text[])', [warehouseCodes])
        : { rows: [] as Row[] };
      const warehouseIds = new Map(warehouses.rows.map((item) => [String(item['code']), String(item['id'])]));
      for (const line of input.lines) {
        if (!materialIds.has(line.materialCode.toUpperCase())) throw new MaterialNotFoundError(line.materialCode);
        if (line.warehouseCode && !warehouseIds.has(line.warehouseCode.toUpperCase())) throw new WarehouseNotFoundError(line.warehouseCode);
      }
      await client.query('DELETE FROM inventory_schema.material_proposal_lines WHERE proposal_id = $1', [id]);
      let lineNo = 0;
      for (const line of input.lines) {
        lineNo += 1;
        await client.query(
          `INSERT INTO inventory_schema.material_proposal_lines (proposal_id, line_no, material_id, warehouse_id, quantity, needed_on)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [id, lineNo, materialIds.get(line.materialCode.toUpperCase()), line.warehouseCode ? warehouseIds.get(line.warehouseCode.toUpperCase()) : null, line.quantity, line.neededOn ?? null],
        );
      }
      await client.query('UPDATE inventory_schema.material_proposals SET note = $2 WHERE id = $1', [id, input.note]);
      return this.load(client, id);
    });
  }

  async withdraw(tenantId: string, id: string): Promise<MaterialProposal | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await client.query<Row>('SELECT code, status FROM inventory_schema.material_proposals WHERE id = $1 FOR UPDATE', [id]);
      const row = current.rows[0];
      if (!row) return null;
      if (String(row['status']) !== 'PENDING_APPROVAL') {
        throw new InventoryError('PROPOSAL_STATE', `Chỉ thu hồi được đề xuất đang Chờ duyệt; đề xuất ${String(row['code'])} đang ở trạng thái ${String(row['status'])}.`, 409);
      }
      await client.query(
        `UPDATE inventory_schema.material_proposals
            SET status = 'REJECTED', reject_note = 'Người gửi đã thu hồi đề xuất để chỉnh sửa hoặc gửi lại.',
                approval_round = approval_round + 1, procedure_instance_id = NULL, procedure_instance_code = NULL
          WHERE id = $1`,
        [id],
      );
      return this.load(client, id);
    });
  }

  async approvalContexts(tenantId: string, ids: readonly string[]): Promise<Map<string, PurchaseApprovalContext>> {
    const result = new Map<string, PurchaseApprovalContext>();
    if (!ids.length) return result;
    const pool = await this.poolFor(tenantId);
    const headers = await pool.query<Row>(
      `SELECT id, approval_round, submitted_by, procedure_instance_id, procedure_instance_code
         FROM inventory_schema.material_proposals WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    const rows = await pool.query<Row>(
      `SELECT a.proposal_id, a.user_id, a.slot, a.decision, a.decided_at, a.note
         FROM inventory_schema.material_proposal_approvals a
         JOIN inventory_schema.material_proposals p ON p.id = a.proposal_id AND p.approval_round = a.round
        WHERE a.proposal_id = ANY($1::uuid[]) ORDER BY a.decided_at`,
      [ids],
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
      const context = result.get(String(row['proposal_id']));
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

  async applyProcedureOutcome(tenantId: string, id: string, instanceId: string, outcome: ProcedureOutcomeKind): Promise<MaterialProposal | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const current = await client.query<Row>(
        'SELECT status, procedure_instance_id FROM inventory_schema.material_proposals WHERE id = $1 FOR UPDATE',
        [id],
      );
      const row = current.rows[0];
      if (!row || String(row['status']) !== 'PENDING_APPROVAL' || String(row['procedure_instance_id'] ?? '') !== instanceId) return null;
      if (outcome === 'APPROVED') {
        await client.query(`UPDATE inventory_schema.material_proposals SET status = 'OPEN' WHERE id = $1`, [id]);
      } else if (outcome === 'REJECTED') {
        await client.query(
          `UPDATE inventory_schema.material_proposals SET status = 'REJECTED', reject_note = 'Quy trình duyệt đã từ chối đề xuất này.' WHERE id = $1`,
          [id],
        );
      } else {
        // Hồ sơ bị huỷ ở Quy trình: về Bị từ chối để gửi lại (đề xuất không có trạng thái Nháp).
        await client.query(
          `UPDATE inventory_schema.material_proposals
              SET status = 'REJECTED', reject_note = 'Hồ sơ duyệt ở Quy trình đã bị huỷ; gửi duyệt lại khi cần.',
                  approval_round = approval_round + 1, procedure_instance_id = NULL, procedure_instance_code = NULL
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
      `SELECT id, procedure_instance_id FROM inventory_schema.material_proposals
        WHERE status = 'PENDING_APPROVAL' AND procedure_instance_id IS NOT NULL LIMIT 200`,
    );
    return result.rows.map((row) => ({ id: String(row['id']), instanceId: String(row['procedure_instance_id']) }));
  }

  async linkPurchase(tenantId: string, id: string, instanceId: string, orderCode: string, actorId: string | null): Promise<MaterialProposal | null> {
    const pool = await this.poolFor(tenantId);
    const header = await pool.query<Row>('SELECT status FROM inventory_schema.material_proposals WHERE id = $1', [id]);
    if (!header.rows[0]) return null;
    if (String(header.rows[0]['status']) !== 'OPEN') {
      throw new InventoryError('PROPOSAL_NOT_OPEN', 'Chỉ gắn hồ sơ mua cho đề xuất còn chờ xử lý.', 409);
    }
    try {
      await pool.query(
        `INSERT INTO inventory_schema.material_proposal_purchases (proposal_id, instance_id, order_code, linked_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (proposal_id, instance_id) DO NOTHING`,
        [id, instanceId, orderCode, actorId],
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new InventoryError('PROPOSAL_PURCHASE_LINKED', `Hồ sơ mua ${orderCode} đã gắn vào đề xuất khác.`, 409);
      }
      throw error;
    }
    return this.load(pool, id);
  }

  async unlinkPurchase(tenantId: string, id: string, instanceId: string): Promise<MaterialProposal | null> {
    const pool = await this.poolFor(tenantId);
    await pool.query(
      `DELETE FROM inventory_schema.material_proposal_purchases p
        USING inventory_schema.material_proposals h
        WHERE p.proposal_id = $1 AND p.instance_id = $2 AND h.id = p.proposal_id AND h.status = 'OPEN'`,
      [id, instanceId],
    );
    return this.load(pool, id);
  }

  async findOpenByPurchase(tenantId: string, instanceId: string): Promise<MaterialProposal[]> {
    const pool = await this.poolFor(tenantId);
    const headers = await pool.query<Row>(
      `SELECT h.* FROM inventory_schema.material_proposals h
         JOIN inventory_schema.material_proposal_purchases p ON p.proposal_id = h.id
        WHERE p.instance_id = $1 AND h.status = 'OPEN'`,
      [instanceId],
    );
    return this.withLines(pool, headers.rows);
  }

  async settleFulfilled(tenantId: string, id: string, note: string): Promise<MaterialProposal | null> {
    const pool = await this.poolFor(tenantId);
    return inTransaction(pool, async (client) => {
      const updated = await client.query<Row>(
        `UPDATE inventory_schema.material_proposals
            SET status = 'CLOSED', closed_at = now(), close_note = $2
          WHERE id = $1 AND status = 'OPEN'
          RETURNING id`,
        [id, note],
      );
      if (!updated.rows[0]) return null;
      const proposal = (await this.load(client, id)) as MaterialProposal;
      await writeInventoryOutbox(client, tenantId, {
        type: INVENTORY_MATERIAL_PROPOSAL_FULFILLED,
        aggregateType: 'material_proposal',
        aggregateId: proposal.id,
        payload: {
          proposalId: proposal.id,
          proposalCode: proposal.code,
          sourceType: proposal.sourceType,
          sourceId: proposal.sourceId,
          lines: proposal.lines.map((line) => ({ materialCode: line.materialCode, warehouseCode: line.warehouseCode, quantity: line.quantity })),
        },
      });
      return proposal;
    });
  }

  async cancelBySource(tenantId: string, sourceType: string, sourceId: string, actorId: string | null, note: string): Promise<number> {
    const pool = await this.poolFor(tenantId);
    const result = await pool.query(
      `UPDATE inventory_schema.material_proposals
          SET status = 'CANCELLED', closed_by = $3, closed_at = now(), close_note = $4
        WHERE source_type = $1 AND source_id = $2 AND status IN ('OPEN', 'PENDING_APPROVAL', 'REJECTED')`,
      [sourceType, sourceId, actorId, note],
    );
    return result.rowCount ?? 0;
  }

  private async load(db: Queryable, id: string): Promise<MaterialProposal | null> {
    const header = await db.query<Row>('SELECT * FROM inventory_schema.material_proposals WHERE id = $1', [id]);
    if (!header.rows[0]) return null;
    return (await this.withLines(db, header.rows))[0];
  }

  private async withLines(db: Queryable, headers: readonly Row[]): Promise<MaterialProposal[]> {
    if (!headers.length) return [];
    const lines = await db.query<Row>(
      `SELECT l.id, l.proposal_id, l.line_no, l.quantity, l.needed_on, m.code AS material_code, m.name AS material_name, m.unit, w.code AS warehouse_code
         FROM inventory_schema.material_proposal_lines l
         JOIN inventory_schema.materials m ON m.id = l.material_id
         LEFT JOIN inventory_schema.warehouses w ON w.id = l.warehouse_id
        WHERE l.proposal_id = ANY($1::uuid[])
        ORDER BY l.proposal_id, l.line_no`,
      [headers.map((row) => String(row['id']))],
    );
    const byProposal = new Map<string, MaterialProposalLine[]>();
    for (const row of lines.rows) {
      const key = String(row['proposal_id']);
      const list = byProposal.get(key) ?? [];
      list.push(toLine(row));
      byProposal.set(key, list);
    }
    const links = await db.query<Row>(
      `SELECT proposal_id, instance_id, order_code, linked_at, linked_by
         FROM inventory_schema.material_proposal_purchases
        WHERE proposal_id = ANY($1::uuid[])
        ORDER BY linked_at`,
      [headers.map((row) => String(row['id']))],
    );
    const linksByProposal = new Map<string, MaterialProposalPurchaseLink[]>();
    for (const row of links.rows) {
      const key = String(row['proposal_id']);
      const list = linksByProposal.get(key) ?? [];
      list.push({
        instanceId: String(row['instance_id']),
        orderCode: String(row['order_code']),
        linkedAt: iso(row['linked_at']),
        linkedBy: optText(row['linked_by']),
      });
      linksByProposal.set(key, list);
    }
    return headers.map((row) => toProposal(row, byProposal.get(String(row['id'])) ?? [], linksByProposal.get(String(row['id'])) ?? []));
  }
}
