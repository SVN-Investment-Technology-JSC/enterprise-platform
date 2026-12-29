import type { FinishedQuoteDecision, QuoteApprovalTarget, QuoteProcedureApprovals } from '../application/procedure-approval.port.js';
import type { CrmDatabase } from './crm.database.js';
import { CRM_QUOTE_SOURCE_TYPE } from './postgres-quote.store.js';
import { applyQuoteProcedureResult } from './quote-procedure-links.js';

/** Liên kết hồ sơ Quy trình ↔ phiên bản báo giá trong DB của tenant. */
export class PostgresQuoteProcedureApprovals implements QuoteProcedureApprovals {
  constructor(private readonly database: CrmDatabase) {}

  async find(tenantId: string, instanceId: string): Promise<QuoteApprovalTarget | undefined> {
    const pool = await this.database.pool(tenantId);
    const row = (
      await pool.query<{
        link_id: string;
        link_status: string;
        quote_id: string;
        version_no: number;
        current_version: number;
        version_status: string;
        submitted_by: string | null;
      }>(
        `SELECT l.id AS link_id, l.status AS link_status, v.quote_id, v.version_no, q.current_version,
                v.status AS version_status, v.submitted_by
           FROM crm_schema.procedure_links l
           JOIN crm_schema.quote_versions v ON v.id = l.source_id
           JOIN crm_schema.quotes q ON q.id = v.quote_id
          WHERE l.source_type = $1 AND l.instance_id = $2::uuid`,
        [CRM_QUOTE_SOURCE_TYPE, instanceId],
      )
    ).rows[0];
    if (!row) return undefined;
    return {
      linkId: row.link_id,
      linkStatus: row.link_status,
      quoteId: row.quote_id,
      versionNo: row.version_no,
      currentVersion: row.current_version,
      versionStatus: row.version_status,
      submittedBy: row.submitted_by,
    };
  }

  async apply(tenantId: string, decision: FinishedQuoteDecision): Promise<void> {
    await applyQuoteProcedureResult(this.database, tenantId, {
      instanceId: decision.instanceId,
      sourceType: CRM_QUOTE_SOURCE_TYPE,
      sourceId: decision.linkId,
      status: decision.status,
      actorId: decision.actorId,
      comment: decision.comment,
    });
  }
}
