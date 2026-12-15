import { randomUUID } from 'node:crypto';
import type { ApprovalObjectKind, ObjectApprovalStatus } from '@enterprise-platform/contracts-crm';
import type { ObjectApprovalState, ObjectApprovalStore, SubmitObjectApproval } from '../application/object-approval.port.js';
import { CrmConflictError } from '../domain/crm.error.js';
import { CRM_CONTRACT_APPROVAL_SOURCE_TYPE, CRM_ORDER_APPROVAL_SOURCE_TYPE } from './approval-flow-attributes.js';
import type { CrmDatabase } from './crm.database.js';
import { readActiveApprovalFlow } from './postgres-approval-flow.store.js';
import { toIso } from './sql-helpers.js';

export const OBJECT_APPROVAL_SOURCE: Readonly<Record<ApprovalObjectKind, string>> = {
  CONTRACT: CRM_CONTRACT_APPROVAL_SOURCE_TYPE,
  ORDER: CRM_ORDER_APPROVAL_SOURCE_TYPE,
};

const NOT_REQUIRED: ObjectApprovalState = {
  required: false,
  status: 'NONE',
  flowName: null,
  reason: null,
  instanceId: null,
  instanceCode: null,
  linkId: null,
  submittedAt: null,
  decidedAt: null,
};

/** Bảng chưa có (migration 0042 chưa chạy): coi như chưa có lần trình nào. */
const isMissingTable = (error: unknown) => (error as { code?: string } | null)?.code === '42P01';

interface Row {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'VOIDED';
  flow_name: string | null;
  reason: string | null;
  submitted_at: Date;
  decided_at: Date | null;
  link_id: string | null;
  instance_id: string | null;
  instance_code: string | null;
}

/** Lần trình duyệt của hợp đồng, đơn bán (`object_approvals`) và liên kết Quy trình `procedure_links` tương ứng. */
export class PostgresObjectApprovalStore implements ObjectApprovalStore {
  constructor(private readonly database: CrmDatabase) {}

  async state(tenantId: string, kind: ApprovalObjectKind, objectId: string): Promise<ObjectApprovalState> {
    const pool = await this.database.pool(tenantId);
    const flow = await readActiveApprovalFlow(pool, kind);
    let row: Row | undefined;
    try {
      row = (
        await pool.query<Row>(
          `SELECT a.id, a.status, a.flow_name, a.reason, a.submitted_at, a.decided_at,
                  l.id AS link_id, l.instance_id, l.instance_code
             FROM crm_schema.object_approvals a
             LEFT JOIN crm_schema.procedure_links l ON l.source_type = $3 AND l.source_id = a.id
            WHERE a.object_type = $1 AND a.object_id = $2
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT 1`,
          [kind, objectId, OBJECT_APPROVAL_SOURCE[kind]],
        )
      ).rows[0];
    } catch (error) {
      if (!isMissingTable(error)) throw error;
    }
    // Lần trình mới nhất đã hết hiệu lực (thu hồi, sửa sau khi duyệt) thì coi như chưa trình.
    if (!row || row.status === 'VOIDED') return { ...NOT_REQUIRED, required: !!flow, flowName: flow?.name ?? null };
    return {
      required: !!flow,
      status: row.status as ObjectApprovalStatus,
      flowName: row.flow_name ?? flow?.name ?? null,
      reason: row.reason,
      instanceId: row.instance_id,
      instanceCode: row.instance_code,
      linkId: row.link_id,
      submittedAt: toIso(row.submitted_at),
      decidedAt: row.decided_at ? toIso(row.decided_at) : null,
    };
  }

  submit(request: SubmitObjectApproval): Promise<{ approvalId: string; linkId: string }> {
    return this.database.transaction(request.tenantId, async (client) => {
      const flow = await readActiveApprovalFlow(client, request.kind);
      if (!flow) throw new CrmConflictError('NO_APPROVAL_FLOW', 'Chưa có quy trình duyệt đang hoạt động cho đối tượng này.');
      const pending = await client.query(
        `SELECT 1 FROM crm_schema.object_approvals WHERE object_type = $1 AND object_id = $2 AND status = 'PENDING' FOR UPDATE`,
        [request.kind, request.objectId],
      );
      if (pending.rows.length) throw new CrmConflictError('APPROVAL_PENDING', 'Đang chờ duyệt, không trình lại được.');
      const approvalId = randomUUID();
      const linkId = randomUUID();
      await client.query(
        `INSERT INTO crm_schema.object_approvals (id, object_type, object_id, flow_id, flow_name, submitted_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [approvalId, request.kind, request.objectId, flow.flowId, flow.name.slice(0, 300), request.actorId],
      );
      await client.query(
        `INSERT INTO crm_schema.procedure_links (id, source_type, source_id, definition_id, title, initiated_by, start_idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [linkId, OBJECT_APPROVAL_SOURCE[request.kind], approvalId, flow.definitionId, request.title.slice(0, 500), request.actorId, `crm:${linkId}`],
      );
      return { approvalId, linkId };
    });
  }

  async prepareWithdraw(tenantId: string, kind: ApprovalObjectKind, objectId: string) {
    const pool = await this.database.pool(tenantId);
    const row = (
      await pool.query<{ id: string; link_id: string | null; instance_id: string | null }>(
        `SELECT a.id, l.id AS link_id, l.instance_id
           FROM crm_schema.object_approvals a
           LEFT JOIN crm_schema.procedure_links l ON l.source_type = $3 AND l.source_id = a.id
          WHERE a.object_type = $1 AND a.object_id = $2 AND a.status = 'PENDING'`,
        [kind, objectId, OBJECT_APPROVAL_SOURCE[kind]],
      )
    ).rows[0];
    return row ? { approvalId: row.id, instanceId: row.instance_id, linkId: row.link_id } : null;
  }

  async finishWithdraw(tenantId: string, approvalId: string, actorId: string): Promise<void> {
    await this.database.transaction(tenantId, async (client) => {
      await client.query(
        `UPDATE crm_schema.object_approvals SET status = 'VOIDED', decided_by = $2, decided_at = now(), reason = 'Người trình đã thu hồi', updated_at = now()
          WHERE id = $1 AND status = 'PENDING'`,
        [approvalId, actorId],
      );
      await client.query(
        `UPDATE crm_schema.procedure_links SET status = 'CLOSED', lease_until = NULL, updated_at = now()
          WHERE source_id = $1 AND source_type IN ($2, $3) AND status NOT IN ('APPLIED', 'CLOSED')`,
        [approvalId, CRM_CONTRACT_APPROVAL_SOURCE_TYPE, CRM_ORDER_APPROVAL_SOURCE_TYPE],
      );
    });
  }

  async onEdit(tenantId: string, kind: ApprovalObjectKind, objectId: string): Promise<void> {
    const pool = await this.database.pool(tenantId);
    try {
      const pending = await pool.query(`SELECT 1 FROM crm_schema.object_approvals WHERE object_type = $1 AND object_id = $2 AND status = 'PENDING'`, [kind, objectId]);
      if (pending.rows.length) {
        throw new CrmConflictError('APPROVAL_PENDING', 'Đang chờ duyệt nên chưa sửa được; hãy thu hồi lần trình duyệt trước.');
      }
      await pool.query(
        `UPDATE crm_schema.object_approvals SET status = 'VOIDED', reason = 'Đối tượng được sửa sau khi duyệt', updated_at = now()
          WHERE object_type = $1 AND object_id = $2 AND status = 'APPROVED'`,
        [kind, objectId],
      );
    } catch (error) {
      if (!isMissingTable(error)) throw error;
    }
  }
}

/**
 * Áp kết quả `procedure.instance.completed` (nguồn `crm_contract_approval`, `crm_order_approval`): hoàn tất thì Đã duyệt;
 * từ chối hoặc huỷ thì Bị từ chối kèm lý do (đối tượng vẫn là Nháp, sửa rồi trình lại). Nhận trùng hoặc đến muộn (lần trình
 * đã thu hồi, đã đóng) thì bỏ qua. `sourceId` của sự kiện là id liên kết, như báo giá.
 */
export async function applyObjectApprovalResult(
  database: CrmDatabase,
  tenantId: string,
  payload: { sourceType?: string; sourceId?: string; status?: string; reason?: string; comment?: string; actorId?: string; instanceId?: string; instanceCode?: string },
): Promise<'applied' | 'ignored'> {
  const source = payload.sourceType;
  if ((source !== CRM_CONTRACT_APPROVAL_SOURCE_TYPE && source !== CRM_ORDER_APPROVAL_SOURCE_TYPE) || !payload.sourceId) return 'ignored';
  const result = payload.status === 'completed' ? 'completed' : payload.status === 'rejected' || payload.status === 'cancelled' ? payload.status : undefined;
  if (!result) return 'ignored';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID.test(payload.sourceId)) return 'ignored';
  return database.transaction(tenantId, async (client) => {
    const link = (
      await client.query<{ source_id: string; status: string; instance_id: string | null }>(
        `SELECT source_id, status, instance_id FROM crm_schema.procedure_links WHERE id = $1 AND source_type = $2 FOR UPDATE`,
        [payload.sourceId, source],
      )
    ).rows[0];
    if (!link || link.status === 'APPLIED' || link.status === 'CLOSED') return 'ignored';
    if (link.instance_id && payload.instanceId && link.instance_id !== payload.instanceId) return 'ignored';
    const reason =
      result === 'completed'
        ? null
        : (payload.reason?.trim() || payload.comment?.trim() || (result === 'rejected' ? 'Quy trình từ chối duyệt.' : 'Hồ sơ Quy trình đã bị huỷ.')).slice(0, 2000);
    await client.query(
      `UPDATE crm_schema.procedure_links
          SET result = $2, result_reason = $3, instance_id = COALESCE(instance_id, $4::uuid), instance_code = COALESCE(instance_code, $5),
              status = 'APPLIED', lease_until = NULL, lease_token = NULL, last_error = NULL, updated_at = now()
        WHERE id = $1`,
      [payload.sourceId, result, reason, payload.instanceId && UUID.test(payload.instanceId) ? payload.instanceId : null, payload.instanceCode ?? null],
    );
    const updated = await client.query(
      `UPDATE crm_schema.object_approvals
          SET status = $2, reason = $3, decided_by = $4, decided_at = now(), updated_at = now()
        WHERE id = $1 AND status = 'PENDING'`,
      [link.source_id, result === 'completed' ? 'APPROVED' : 'REJECTED', reason, payload.actorId && UUID.test(payload.actorId) ? payload.actorId : null],
    );
    return (updated.rowCount ?? 0) > 0 ? 'applied' : 'ignored';
  });
}
