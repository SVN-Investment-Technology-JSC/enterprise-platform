import type { PoolClient } from 'pg';

/**
 * Tenant đã áp migration 0091 (cột `request_procedure_bindings.direct_approval_mode` và bảng
 * `direct_approval_decisions`) chưa. Chưa áp thì duyệt trực tiếp chạy như cũ: một người duyệt là đủ (ANY).
 * Không import module khác để tránh vòng phụ thuộc (hrm-procedure-links dùng hàm này).
 */
export async function directApprovalSchemaReady(db: Pick<PoolClient, 'query'>): Promise<boolean> {
  try {
    const result = await db.query(
      `SELECT to_regclass('hrm_schema.direct_approval_decisions') IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'hrm_schema' AND table_name = 'request_procedure_bindings'
               AND column_name = 'direct_approval_mode'
          ) AS ready`,
    );
    return result?.rows?.[0]?.ready === true;
  } catch {
    return false;
  }
}
