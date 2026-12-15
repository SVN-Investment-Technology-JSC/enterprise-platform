import type { ApprovalFlow, ApprovalFlowKind } from '@enterprise-platform/contracts-crm';
import type { ActiveApprovalFlowRef, ApprovalFlowStore, StoredApprovalFlow } from '../application/approval-flow.port.js';
import type { CrmDatabase } from './crm.database.js';

/** Tiền tố khoá `crm_schema.settings` của luồng duyệt. */
export const APPROVAL_FLOW_KEY_PREFIX = 'approval.flow.';

/** `pool` hoặc `client` của một giao dịch. */
export interface Queryable {
  query<Row = unknown>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
}

const FLOW_KEY_LIKE = `${APPROVAL_FLOW_KEY_PREFIX.replaceAll('.', '\\.')}%`;

/**
 * Luồng Hoạt động của một đối tượng đã có định nghĩa ở Quy trình. Một câu truy vấn, dùng cả trong giao dịch của nơi gửi
 * duyệt (đơn vượt hạn mức) lẫn khi đọc cách duyệt.
 */
export async function readActiveApprovalFlow(db: Queryable, kind: ApprovalFlowKind): Promise<ActiveApprovalFlowRef | undefined> {
  const result = await db.query<{ value: Partial<ApprovalFlow> }>(
    `SELECT value FROM crm_schema.settings
      WHERE key LIKE $1 AND value->>'kind' = $2 AND value->>'status' = 'ACTIVE' AND COALESCE(value->>'definitionId', '') <> ''
      ORDER BY updated_at DESC
      LIMIT 1`,
    [FLOW_KEY_LIKE, kind],
  );
  const value = result.rows[0]?.value;
  if (!value?.id || !value.definitionId) return undefined;
  return {
    flowId: value.id,
    name: value.name ?? '',
    version: value.version ?? 1,
    definitionId: value.definitionId,
    showDiagram: value.showDiagram !== false,
    followerUserIds: Array.isArray(value.followerUserIds) ? value.followerUserIds.filter((id): id is string => typeof id === 'string') : [],
  };
}

export class PostgresApprovalFlowStore implements ApprovalFlowStore {
  constructor(private readonly database: CrmDatabase) {}

  async list(tenantId: string): Promise<StoredApprovalFlow[]> {
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<{ value: StoredApprovalFlow }>(
      `SELECT value FROM crm_schema.settings WHERE key LIKE $1 ORDER BY updated_at DESC`,
      [FLOW_KEY_LIKE],
    );
    return result.rows.map((row) => row.value);
  }

  async get(tenantId: string, id: string): Promise<StoredApprovalFlow | undefined> {
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<{ value: StoredApprovalFlow }>(`SELECT value FROM crm_schema.settings WHERE key = $1`, [
      `${APPROVAL_FLOW_KEY_PREFIX}${id}`,
    ]);
    return result.rows[0]?.value;
  }

  async saveMany(tenantId: string, flows: readonly StoredApprovalFlow[], actorId: string): Promise<void> {
    if (!flows.length) return;
    await this.database.transaction(tenantId, async (client) => {
      for (const flow of flows) {
        await client.query(
          `INSERT INTO crm_schema.settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, version = crm_schema.settings.version + 1,
                                           updated_at = now(), updated_by = EXCLUDED.updated_by`,
          [`${APPROVAL_FLOW_KEY_PREFIX}${flow.id}`, JSON.stringify(flow), actorId],
        );
      }
    });
  }

  async remove(tenantId: string, id: string): Promise<boolean> {
    const pool = await this.database.pool(tenantId);
    const result = await pool.query(`DELETE FROM crm_schema.settings WHERE key = $1`, [`${APPROVAL_FLOW_KEY_PREFIX}${id}`]);
    return (result.rowCount ?? 0) > 0;
  }

  async active(tenantId: string, kind: ApprovalFlowKind): Promise<StoredApprovalFlow | undefined> {
    const flows = await this.list(tenantId);
    return flows.find((flow) => flow.kind === kind && flow.status === 'ACTIVE' && flow.definitionId);
  }

  async byDefinition(tenantId: string, definitionId: string): Promise<StoredApprovalFlow | undefined> {
    const flows = await this.list(tenantId);
    return flows.find((flow) => flow.definitionId === definitionId || flow.previousDefinitionIds?.includes(definitionId));
  }
}
