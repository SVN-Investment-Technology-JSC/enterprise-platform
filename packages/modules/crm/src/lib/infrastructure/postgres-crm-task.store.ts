import type { AdjustmentDirection } from '@enterprise-platform/contracts-crm';
import type {
  CrmTaskStore,
  OtherPendingRecord,
  OwnerTaskKind,
  OwnerTaskRecord,
  PendingApprovalRecord,
  ReceiptTaskRecord,
  TaskProcedureLink,
} from '../application/crm-task-store.port.js';
import type { CrmDataScope } from '../application/data-scope.js';
import { CRM_ORDER_CREDIT_SOURCE_TYPE } from '../application/receivable-store.port.js';
import { CRM_CONTRACT_APPROVAL_SOURCE_TYPE, CRM_ORDER_APPROVAL_SOURCE_TYPE } from './approval-flow-attributes.js';
import type { CrmSqlClient } from './audit-log.js';
import type { CrmDatabase } from './crm.database.js';
import { CRM_BUSINESS_PLAN_SOURCE_TYPE } from './postgres-business-plan.store.js';
import { CRM_QUOTE_SOURCE_TYPE } from './postgres-quote.store.js';
import { CRM_TENDER_PLAN_SOURCE_TYPE } from './postgres-tender.store.js';
import { SqlConditions, toIso, toNumber } from './sql-helpers.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

const num = (value: string | number | null | undefined): number => Number(value ?? 0);

interface PendingRow {
  subject: 'QUOTE' | 'BUSINESS_PLAN';
  quote_id: string;
  code: string;
  quote_name: string | null;
  version_no: number;
  customer_id: string;
  customer_name: string;
  owner_user_id: string;
  submitted_by: string | null;
  submitted_at: Date | null;
  total_amount: string;
  margin_percent: string | null;
  approval_reasons: { message?: unknown }[] | null;
  link_status: string | null;
  instance_id: string | null;
  instance_code: string | null;
  revision: number | null;
}

interface OwnerRow {
  kind: OwnerTaskKind;
  quote_id: string;
  code: string;
  quote_name: string | null;
  version_no: number;
  customer_id: string;
  customer_name: string;
  owner_user_id: string;
  actor_user_id: string | null;
  at: Date | null;
  total_amount: string;
  margin_percent: string | null;
  reason: string | null;
}

interface LinkColumns {
  link_status: string | null;
  instance_id: string | null;
  instance_code: string | null;
}

interface CreditRow extends LinkColumns {
  order_id: string;
  code: string;
  customer_id: string;
  customer_name: string;
  owner_user_id: string;
  created_by: string;
  created_at: Date;
  order_amount: string;
  balance: string;
  credit_limit: string;
  message: string | null;
  mode: 'DIRECT' | 'PROCEDURE';
}

interface AdjustmentRow {
  id: string;
  code: string;
  customer_id: string;
  customer_name: string;
  owner_user_id: string;
  order_id: string | null;
  order_code: string | null;
  direction: AdjustmentDirection;
  amount: string;
  reason: string | null;
  revision: number;
  created_by: string;
  created_at: Date;
}

interface TenderRow extends LinkColumns {
  opportunity_id: string;
  package_name: string;
  package_code: string | null;
  inviter_name: string;
  submission_deadline: Date | null;
  plan_submitted_by: string | null;
  plan_submitted_at: Date | null;
  version: number;
  customer_id: string;
  customer_name: string;
  owner_user_id: string;
  expected_value: string | null;
}

interface ObjectApprovalRow extends LinkColumns {
  id: string;
  code: string;
  title: string | null;
  customer_id: string;
  customer_name: string;
  owner_user_id: string;
  submitted_by: string;
  submitted_at: Date;
  amount: string;
}

/** Hợp đồng, đơn bán duyệt theo luồng: bảng, cột tên và cột giá trị của từng loại. */
const OBJECT_APPROVAL_SOURCES = {
  CONTRACT: { table: 'contracts', title: 'o.title', amount: 'o.value', sourceType: CRM_CONTRACT_APPROVAL_SOURCE_TYPE },
  ORDER: { table: 'sales_orders', title: 'NULL::text', amount: 'o.total_amount', sourceType: CRM_ORDER_APPROVAL_SOURCE_TYPE },
} as const;

const linkOf = (row: LinkColumns): TaskProcedureLink | null =>
  row.link_status ? { status: row.link_status, instanceId: row.instance_id, instanceCode: row.instance_code } : null;

const reasonsOf = (value: PendingRow['approval_reasons']): { message: string; code: string }[] =>
  (Array.isArray(value) ? value : []).flatMap((reason: { message?: unknown; code?: unknown }) =>
    typeof reason?.message === 'string' && reason.message
      ? [{ message: reason.message, code: typeof reason.code === 'string' ? reason.code : '' }]
      : [],
  );

/**
 * Đọc việc cần xử lý (plan mục 17.4). Báo giá chờ duyệt lấy theo phiên bản hiện tại ở Chờ duyệt; PAKD chờ duyệt là
 * PAKD của phiên bản hiện tại có vòng đang mở trình riêng (`via = 'STANDALONE'`). Phạm vi dữ liệu như danh sách báo
 * giá (người phụ trách, người được gán giai đoạn, người theo dõi). Việc chờ duyệt khác (vượt hạn mức, điều chỉnh công
 * nợ, phương án chào thầu) đọc từ bảng sẵn có, phạm vi như màn của từng loại. Chỉ đọc.
 */
export class PostgresCrmTaskStore implements CrmTaskStore {
  constructor(private readonly database: CrmDatabase) {}

  async pendingApprovals(
    tenantId: string,
    scope: CrmDataScope,
    options: { readonly limit: number; readonly quoteIds?: readonly string[]; readonly procedureQuotesOnly?: boolean },
  ): Promise<PendingApprovalRecord[]> {
    const where = new SqlConditions([CRM_QUOTE_SOURCE_TYPE, CRM_BUSINESS_PLAN_SOURCE_TYPE]);
    where.opportunityScope(scope, 't.owner_user_id', 't.opportunity_id', 't.quote_id');
    if (options.quoteIds) where.add(`t.quote_id = ANY(${where.param([...options.quoteIds])}::uuid[])`);
    if (options.procedureQuotesOnly) where.add(`t.subject = 'QUOTE' AND t.instance_id IS NOT NULL`);
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<PendingRow>(
      `WITH tasks AS (
         SELECT 'QUOTE' AS subject, q.id AS quote_id, q.code, v.quote_name, v.version_no, q.customer_id, c.name AS customer_name,
                q.owner_user_id, q.opportunity_id, v.submitted_by, v.submitted_at, v.total_amount, v.margin_percent,
                v.approval_reasons, l.status AS link_status, l.instance_id, l.instance_code, v.revision
           FROM crm_schema.quotes q
           JOIN crm_schema.quote_versions v ON v.quote_id = q.id AND v.version_no = q.current_version
           JOIN crm_schema.customers c ON c.id = q.customer_id
           LEFT JOIN crm_schema.procedure_links l ON l.source_type = $1 AND l.source_id = v.id
          WHERE v.status = 'PENDING'
         UNION ALL
         SELECT 'BUSINESS_PLAN', q.id, q.code, v.quote_name, v.version_no, q.customer_id, c.name,
                q.owner_user_id, q.opportunity_id, p.submitted_by, p.submitted_at, v.total_amount, p.margin_percent,
                NULL::jsonb, l.status, l.instance_id, l.instance_code, p.version
           FROM crm_schema.quotes q
           JOIN crm_schema.quote_versions v ON v.quote_id = q.id AND v.version_no = q.current_version
           JOIN crm_schema.business_plans p ON p.quote_version_id = v.id
           JOIN crm_schema.business_plan_rounds r ON r.quote_id = p.quote_id AND r.round_no = p.current_round_no
           JOIN crm_schema.customers c ON c.id = q.customer_id
           LEFT JOIN crm_schema.procedure_links l ON l.source_type = $2 AND l.source_id = r.id
          WHERE p.status = 'PENDING' AND r.via = 'STANDALONE'
       )
       SELECT t.* FROM tasks t ${where.where()}
        ORDER BY t.submitted_at DESC NULLS LAST, t.quote_id DESC
        LIMIT ${where.param(options.limit)}`,
      where.params,
    );
    return result.rows.map(
      (row): PendingApprovalRecord => ({
        subject: row.subject,
        quoteId: row.quote_id,
        quoteCode: row.code,
        quoteName: row.quote_name,
        versionNo: row.version_no,
        customerId: row.customer_id,
        customerName: row.customer_name,
        ownerUserId: row.owner_user_id,
        submittedBy: row.submitted_by,
        submittedAt: toIso(row.submitted_at),
        totalAmount: num(row.total_amount),
        marginPercent: toNumber(row.margin_percent),
        reasons: reasonsOf(row.approval_reasons).map((reason) => reason.message),
        reasonCodes: reasonsOf(row.approval_reasons).map((reason) => reason.code),
        link: row.link_status ? { status: row.link_status, instanceId: row.instance_id, instanceCode: row.instance_code } : null,
        revision: row.revision ?? null,
      }),
    );
  }

  async otherPendingApprovals(tenantId: string, scope: CrmDataScope, options: { readonly limit: number }): Promise<OtherPendingRecord[]> {
    const pool = await this.database.pool(tenantId);
    const [credit, adjustments, tenders, contracts, orders] = await Promise.all([
      this.pendingCredit(pool, scope, options.limit),
      this.pendingAdjustments(pool, scope, options.limit),
      this.pendingTenderPlans(pool, scope, options.limit),
      this.pendingObjectApprovals(pool, 'CONTRACT', scope, options.limit),
      this.pendingObjectApprovals(pool, 'ORDER', scope, options.limit),
    ]);
    return [...credit, ...adjustments, ...tenders, ...contracts, ...orders];
  }

  /** Yêu cầu duyệt vượt hạn mức đang chờ của đơn Chờ duyệt hạn mức; phạm vi theo người phụ trách đơn (như màn đơn bán). */
  private async pendingCredit(pool: CrmSqlClient, scope: CrmDataScope, limit: number): Promise<OtherPendingRecord[]> {
    const where = new SqlConditions([CRM_ORDER_CREDIT_SOURCE_TYPE]);
    where.add(`r.status = 'PENDING'`);
    where.add(`o.status = 'CREDIT_PENDING'`);
    where.scope(scope, 'o.owner_user_id');
    const result = await pool.query<CreditRow>(
      `SELECT o.id AS order_id, o.code, o.customer_id, c.name AS customer_name, o.owner_user_id, r.created_by, r.created_at,
              r.order_amount, r.balance, r.credit_limit, r.message, r.mode, l.status AS link_status, l.instance_id, l.instance_code
         FROM crm_schema.order_credit_requests r
         JOIN crm_schema.sales_orders o ON o.id = r.order_id
         JOIN crm_schema.customers c ON c.id = o.customer_id
         LEFT JOIN crm_schema.procedure_links l ON l.source_type = $1 AND l.source_id = r.id
         ${where.where()}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT ${where.param(limit)}`,
      where.params,
    );
    return result.rows.map(
      (row): OtherPendingRecord => ({
        subject: 'ORDER_CREDIT',
        subjectId: row.order_id,
        code: row.code,
        title: null,
        customerId: row.customer_id,
        customerName: row.customer_name,
        ownerUserId: row.owner_user_id,
        submittedBy: row.created_by,
        submittedAt: toIso(row.created_at),
        amount: num(row.order_amount),
        reasons: row.message ? [row.message] : [],
        revision: null,
        orderId: row.order_id,
        orderCode: row.code,
        opportunityId: null,
        mode: row.mode,
        link: linkOf(row),
        balance: num(row.balance),
        creditLimit: num(row.credit_limit),
      }),
    );
  }

  /** Điều chỉnh công nợ Nháp (chờ duyệt); phạm vi theo người phụ trách khách (như màn công nợ). */
  private async pendingAdjustments(pool: CrmSqlClient, scope: CrmDataScope, limit: number): Promise<OtherPendingRecord[]> {
    const where = new SqlConditions();
    where.add(`d.status = 'DRAFT'`);
    where.scope(scope, 'c.owner_user_id');
    const result = await pool.query<AdjustmentRow>(
      `SELECT d.id, d.code, d.customer_id, c.name AS customer_name, c.owner_user_id, d.order_id, o.code AS order_code,
              d.direction, d.amount, d.reason, d.revision, d.created_by, d.created_at
         FROM crm_schema.receivable_adjustments d
         JOIN crm_schema.customers c ON c.id = d.customer_id
         LEFT JOIN crm_schema.sales_orders o ON o.id = d.order_id
         ${where.where()}
        ORDER BY d.created_at DESC, d.id DESC
        LIMIT ${where.param(limit)}`,
      where.params,
    );
    return result.rows.map(
      (row): OtherPendingRecord => ({
        subject: 'ADJUSTMENT',
        subjectId: row.id,
        code: row.code,
        title: null,
        customerId: row.customer_id,
        customerName: row.customer_name,
        ownerUserId: row.owner_user_id,
        submittedBy: row.created_by,
        submittedAt: toIso(row.created_at),
        amount: num(row.amount),
        reasons: row.reason ? [row.reason] : [],
        revision: row.revision,
        orderId: row.order_id,
        orderCode: row.order_code,
        opportunityId: null,
        mode: null,
        link: null,
        direction: row.direction,
      }),
    );
  }

  /** Phương án chào thầu đang chờ duyệt, kèm liên kết Quy trình của vòng hiện tại; phạm vi theo cơ hội. */
  private async pendingTenderPlans(pool: CrmSqlClient, scope: CrmDataScope, limit: number): Promise<OtherPendingRecord[]> {
    const where = new SqlConditions([CRM_TENDER_PLAN_SOURCE_TYPE]);
    where.add(`p.plan_status = 'PENDING'`);
    where.opportunityScope(scope, 'o.owner_user_id', 'o.id');
    const result = await pool.query<TenderRow>(
      `SELECT p.opportunity_id, p.package_name, p.package_code, p.inviter_name, p.submission_deadline, p.plan_submitted_by,
              p.plan_submitted_at, p.version, o.customer_id, c.name AS customer_name, o.owner_user_id, o.expected_value,
              l.status AS link_status, l.instance_id, l.instance_code
         FROM crm_schema.tender_profiles p
         JOIN crm_schema.opportunities o ON o.id = p.opportunity_id
         JOIN crm_schema.customers c ON c.id = o.customer_id
         LEFT JOIN crm_schema.tender_plan_rounds r ON r.profile_id = p.id AND r.round_no = p.plan_round_no
         LEFT JOIN crm_schema.procedure_links l ON l.source_type = $1 AND l.source_id = r.id
         ${where.where()}
        ORDER BY p.plan_submitted_at DESC NULLS LAST, p.id DESC
        LIMIT ${where.param(limit)}`,
      where.params,
    );
    return result.rows.map(
      (row): OtherPendingRecord => ({
        subject: 'TENDER_PLAN',
        subjectId: row.opportunity_id,
        code: row.package_code,
        title: row.package_name,
        customerId: row.customer_id,
        customerName: row.customer_name,
        ownerUserId: row.owner_user_id,
        submittedBy: row.plan_submitted_by,
        submittedAt: toIso(row.plan_submitted_at),
        amount: num(row.expected_value),
        reasons: [],
        revision: row.version,
        orderId: null,
        orderCode: null,
        opportunityId: row.opportunity_id,
        mode: null,
        link: linkOf(row),
        inviterName: row.inviter_name,
        submissionDeadline: toIso(row.submission_deadline),
      }),
    );
  }

  /** Hợp đồng, đơn bán Nháp có lần trình duyệt đang chờ; phạm vi theo người phụ trách (như màn hợp đồng, đơn bán). */
  private async pendingObjectApprovals(pool: CrmSqlClient, kind: 'CONTRACT' | 'ORDER', scope: CrmDataScope, limit: number): Promise<OtherPendingRecord[]> {
    const source = OBJECT_APPROVAL_SOURCES[kind];
    const where = new SqlConditions([source.sourceType, kind]);
    where.add(`a.object_type = $2`);
    where.add(`a.status = 'PENDING'`);
    where.add(`o.status = 'DRAFT'`);
    where.scope(scope, 'o.owner_user_id');
    const result = await pool.query<ObjectApprovalRow>(
      `SELECT o.id, o.code, ${source.title} AS title, o.customer_id, c.name AS customer_name, o.owner_user_id, a.submitted_by,
              a.submitted_at, ${source.amount} AS amount, l.status AS link_status, l.instance_id, l.instance_code
         FROM crm_schema.object_approvals a
         JOIN crm_schema.${source.table} o ON o.id = a.object_id
         JOIN crm_schema.customers c ON c.id = o.customer_id
         LEFT JOIN crm_schema.procedure_links l ON l.source_type = $1 AND l.source_id = a.id
         ${where.where()}
        ORDER BY a.submitted_at DESC, a.id DESC
        LIMIT ${where.param(limit)}`,
      where.params,
    );
    return result.rows.map(
      (row): OtherPendingRecord => ({
        subject: kind,
        subjectId: row.id,
        code: row.code,
        title: row.title,
        customerId: row.customer_id,
        customerName: row.customer_name,
        ownerUserId: row.owner_user_id,
        submittedBy: row.submitted_by,
        submittedAt: toIso(row.submitted_at),
        amount: num(row.amount),
        reasons: [],
        revision: null,
        orderId: kind === 'ORDER' ? row.id : null,
        orderCode: kind === 'ORDER' ? row.code : null,
        opportunityId: null,
        mode: null,
        link: linkOf(row),
      }),
    );
  }

  async ownerTasks(tenantId: string, ownerUserId: string, limit: number): Promise<OwnerTaskRecord[]> {
    const pool = await this.database.pool(tenantId);
    const result = await pool.query<OwnerRow>(
      `SELECT * FROM (
         SELECT CASE v.status WHEN 'REJECTED' THEN 'QUOTE_REJECTED' ELSE 'QUOTE_READY_TO_SEND' END AS kind,
                q.id AS quote_id, q.code, v.quote_name, v.version_no, q.customer_id, c.name AS customer_name, q.owner_user_id,
                CASE v.status WHEN 'REJECTED' THEN v.rejected_by ELSE v.approved_by END AS actor_user_id,
                CASE v.status WHEN 'REJECTED' THEN v.rejected_at ELSE COALESCE(v.approved_at, v.submitted_at) END AS at,
                v.total_amount, v.margin_percent,
                CASE v.status WHEN 'REJECTED' THEN v.decision_reason ELSE NULL END AS reason
           FROM crm_schema.quotes q
           JOIN crm_schema.quote_versions v ON v.quote_id = q.id AND v.version_no = q.current_version
           JOIN crm_schema.customers c ON c.id = q.customer_id
          WHERE q.owner_user_id = $1 AND v.status IN ('REJECTED', 'APPROVED')
         UNION ALL
         SELECT 'BUSINESS_PLAN_REJECTED', q.id, q.code, v.quote_name, v.version_no, q.customer_id, c.name, q.owner_user_id,
                p.decided_by, p.decided_at, v.total_amount, p.margin_percent, p.decision_reason
           FROM crm_schema.quotes q
           JOIN crm_schema.quote_versions v ON v.quote_id = q.id AND v.version_no = q.current_version
           JOIN crm_schema.business_plans p ON p.quote_version_id = v.id
           JOIN crm_schema.business_plan_rounds r ON r.quote_id = p.quote_id AND r.round_no = p.current_round_no
           JOIN crm_schema.customers c ON c.id = q.customer_id
          WHERE q.owner_user_id = $1 AND v.status = 'DRAFT' AND p.status = 'REJECTED' AND r.via = 'STANDALONE'
       ) t
       ORDER BY t.at DESC NULLS LAST, t.quote_id DESC
       LIMIT $2`,
      [ownerUserId, limit],
    );
    return result.rows.map(
      (row): OwnerTaskRecord => ({
        kind: row.kind,
        quoteId: row.quote_id,
        quoteCode: row.code,
        quoteName: row.quote_name,
        versionNo: row.version_no,
        customerId: row.customer_id,
        customerName: row.customer_name,
        ownerUserId: row.owner_user_id,
        actorUserId: row.actor_user_id,
        at: toIso(row.at),
        totalAmount: num(row.total_amount),
        marginPercent: toNumber(row.margin_percent),
        reasons: row.reason ? [row.reason] : [],
      }),
    );
  }

  async returnedReceipts(tenantId: string, collectorUserId: string, limit: number): Promise<ReceiptTaskRecord[]> {
    const pool = await this.database.pool(tenantId);
    if (!(await schemaReady(pool, `SELECT to_regclass('crm_schema.receipts') IS NOT NULL AS ready`))) return [];
    const result = await pool.query<{
      id: string;
      code: string;
      customer_id: string;
      customer_name: string;
      owner_user_id: string;
      amount: string;
      status: string;
      return_reason: string | null;
      voucher_error: string | null;
      revision: number;
      updated_at: Date | string;
      actor_id: string | null;
      actor_name: string | null;
      at: Date | string | null;
    }>(
      // Người trả lại là dòng nhật ký `return` mới nhất (kế toán bên Tài chính, tên ghi kèm nhật ký).
      `SELECT r.id, r.code, r.customer_id, c.name AS customer_name, c.owner_user_id, r.amount, r.status, r.return_reason,
              r.voucher_error, r.revision, r.updated_at, l.actor_id, l.actor_name, l.at
         FROM crm_schema.receipts r
         JOIN crm_schema.customers c ON c.id = r.customer_id
         LEFT JOIN LATERAL (
           SELECT a.actor_id, a.metadata->>'actorName' AS actor_name, a.at FROM crm_schema.audit_log a
            WHERE a.entity_type = 'receipt' AND a.entity_id = r.id AND a.action = 'return'
            ORDER BY a.at DESC, a.id DESC LIMIT 1) l ON r.status = 'RETURNED'
        WHERE r.created_by = $1
          AND (r.status = 'RETURNED' OR (r.status = 'PENDING_VOUCHER' AND r.voucher_error IS NOT NULL))
        ORDER BY r.updated_at DESC, r.id DESC
        LIMIT $2`,
      [collectorUserId, limit],
    );
    return result.rows.map(
      (row): ReceiptTaskRecord => ({
        receiptId: row.id,
        code: row.code,
        customerId: row.customer_id,
        customerName: row.customer_name,
        ownerUserId: row.owner_user_id,
        amount: num(row.amount),
        actorUserId: row.actor_id,
        actorName: row.actor_name,
        at: toIso(row.at ?? row.updated_at),
        reason: row.status === 'RETURNED' ? row.return_reason : row.voucher_error,
        revision: Number(row.revision),
      }),
    );
  }
}
