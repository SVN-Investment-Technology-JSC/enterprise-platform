import type { ContractProcessSettings, ContractStatus } from '@enterprise-platform/contracts-crm';
import type { CompleteStepRecord, ContractProcessStore, ReopenStepRecord } from '../application/contract-process-store.port.js';
import { readContractProcessSettings, type ContractStepCompletion } from '../domain/contract-process.js';
import { CrmConflictError, CrmNotFoundError, CrmStaleVersionError } from '../domain/crm.error.js';
import { writeAuditLog, type CrmSqlClient } from './audit-log.js';
import type { CrmDatabase } from './crm.database.js';
import { toIso } from './sql-helpers.js';

export const CONTRACT_PROCESS_SETTING_KEY = 'contract.process';

/** Bước chuẩn bị hợp đồng: cấu hình ở `crm_schema.settings`, phần đã xong ở `contract_step_completions`. */
export class PostgresContractProcessStore implements ContractProcessStore {
  constructor(private readonly database: CrmDatabase) {}

  async settings(tenantId: string): Promise<ContractProcessSettings | undefined> {
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<{ value: unknown }>(`SELECT value FROM crm_schema.settings WHERE key = $1`, [
      CONTRACT_PROCESS_SETTING_KEY,
    ]);
    return result.rows[0] ? readContractProcessSettings(result.rows[0].value) : undefined;
  }

  async saveSettings(tenantId: string, settings: ContractProcessSettings, actorId: string): Promise<void> {
    const pool = await this.database.pool(tenantId);
    await pool.query(
      `INSERT INTO crm_schema.settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, version = crm_schema.settings.version + 1,
                                       updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [CONTRACT_PROCESS_SETTING_KEY, JSON.stringify(settings), actorId],
    );
  }

  async documentTypeNames(tenantId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM crm_schema.document_types WHERE id = ANY($1::uuid[])`,
      [[...ids]],
    );
    return new Map(result.rows.map((row) => [row.id, row.name]));
  }

  async completions(tenantId: string, contractId: string): Promise<ContractStepCompletion[]> {
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<{ step_id: string; step_name: string; note: string | null; done_by: string; done_at: Date }>(
      `SELECT step_id, step_name, note, done_by, done_at FROM crm_schema.contract_step_completions
        WHERE contract_id = $1 ORDER BY done_at, step_id`,
      [contractId],
    );
    return result.rows.map((row) => ({
      stepId: row.step_id,
      stepName: row.step_name,
      note: row.note,
      doneBy: row.done_by,
      doneAt: toIso(row.done_at) ?? '',
    }));
  }

  async uploadedDocumentTypes(tenantId: string, contractId: string): Promise<(string | null)[]> {
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<{ document_type_id: string | null }>(
      `SELECT DISTINCT document_type_id FROM crm_schema.documents
        WHERE entity_type = 'contract' AND entity_id = $1 AND current_version_no IS NOT NULL`,
      [contractId],
    );
    return result.rows.map((row) => row.document_type_id);
  }

  complete(tenantId: string, contractId: string, record: CompleteStepRecord): Promise<void> {
    return this.database.transaction(tenantId, async (client) => {
      const contract = await lockContractRow(client, contractId, record.allowedStatuses);
      if (contract.revision !== record.revision) throw new CrmStaleVersionError();
      const inserted = await client.query(
        `INSERT INTO crm_schema.contract_step_completions (contract_id, step_id, step_name, note, done_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (contract_id, step_id) DO NOTHING
         RETURNING step_id`,
        [contractId, record.stepId, record.stepName, record.note, record.actorId],
      );
      if (!inserted.rows.length) {
        throw new CrmConflictError('STEP_ALREADY_DONE', `Bước "${record.stepName}" đã được đánh dấu xong.`);
      }
      await writeStepLog(client, contractId, contract.code, 'step-complete', record.actorId, record.stepId, record.stepName, record.note);
    });
  }

  reopen(tenantId: string, contractId: string, record: ReopenStepRecord): Promise<void> {
    return this.database.transaction(tenantId, async (client) => {
      const contract = await lockContractRow(client, contractId, record.allowedStatuses);
      if (record.blockWhilePending) {
        const pending = await client.query(
          `SELECT 1 FROM crm_schema.object_approvals WHERE object_type = 'CONTRACT' AND object_id = $1 AND status = 'PENDING'`,
          [contractId],
        );
        if (pending.rows.length) {
          throw new CrmConflictError('APPROVAL_PENDING', 'Đang chờ duyệt; hãy thu hồi lần trình duyệt trước khi mở lại bước.');
        }
      }
      const removed = await client.query(
        `DELETE FROM crm_schema.contract_step_completions WHERE contract_id = $1 AND step_id = $2 RETURNING step_id`,
        [contractId, record.stepId],
      );
      if (!removed.rows.length) throw new CrmConflictError('STEP_NOT_DONE', `Bước "${record.stepName}" chưa được đánh dấu xong.`);
      await writeStepLog(client, contractId, contract.code, 'step-reopen', record.actorId, record.stepId, record.stepName, record.reason);
    });
  }
}

async function lockContractRow(client: CrmSqlClient, id: string, allowed: readonly ContractStatus[]) {
  const row = (
    await client.query<{ code: string; status: ContractStatus; revision: number }>(
      `SELECT code, status, revision FROM crm_schema.contracts WHERE id = $1 FOR UPDATE`,
      [id],
    )
  ).rows[0];
  if (!row) throw new CrmNotFoundError('Không tìm thấy hợp đồng.');
  if (!allowed.includes(row.status)) {
    throw new CrmConflictError('INVALID_CONTRACT_TRANSITION', 'Trạng thái hợp đồng vừa thay đổi; vui lòng tải lại.');
  }
  return row;
}

async function writeStepLog(
  client: CrmSqlClient,
  contractId: string,
  code: string,
  action: 'step-complete' | 'step-reopen',
  actorId: string,
  stepId: string,
  stepName: string,
  text: string | null,
): Promise<void> {
  await writeAuditLog(client, {
    // Cùng thực thể với `CONTRACT_AUDIT_ENTITY` để hiện ở lịch sử hợp đồng.
    entityType: 'contract',
    entityId: contractId,
    action,
    actorId,
    reason: text ? `${stepName}: ${text}` : stepName,
    metadata: { code, stepId },
  });
}

/** Trong transaction sửa hợp đồng (đã khoá dòng hợp đồng): xoá phần đã xong của các bước phải làm lại. */
export async function resetContractSteps(
  client: CrmSqlClient,
  contractId: string,
  code: string,
  stepIds: readonly string[],
  actorId: string,
): Promise<void> {
  const removed = await client.query<{ step_id: string; step_name: string }>(
    `DELETE FROM crm_schema.contract_step_completions WHERE contract_id = $1 AND step_id = ANY($2::varchar[])
     RETURNING step_id, step_name`,
    [contractId, [...stepIds]],
  );
  for (const row of removed.rows) {
    await writeStepLog(client, contractId, code, 'step-reopen', actorId, row.step_id, row.step_name, 'làm lại vì hợp đồng được sửa');
  }
}

/** Trong transaction xác nhận (đã khoá dòng hợp đồng): các bước bắt buộc vẫn còn đánh dấu xong. */
export async function assertStepsStillDone(
  client: CrmSqlClient,
  contractId: string,
  steps: readonly { readonly stepId: string; readonly name: string }[],
): Promise<void> {
  const result = await client.query<{ step_id: string }>(
    `SELECT step_id FROM crm_schema.contract_step_completions WHERE contract_id = $1`,
    [contractId],
  );
  const done = new Set(result.rows.map((row) => row.step_id));
  const missing = steps.filter((step) => !done.has(step.stepId));
  if (missing.length) {
    throw new CrmConflictError(
      'CONTRACT_STEPS_PENDING',
      `Còn bước chưa xong: ${missing.map((step) => `"${step.name}"`).join(', ')}. Hãy đánh dấu xong rồi xác nhận hợp đồng.`,
      { steps: missing.map((step) => step.stepId) },
    );
  }
}
