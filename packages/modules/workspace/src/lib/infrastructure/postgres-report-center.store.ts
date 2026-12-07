import type { Pool, QueryResultRow } from 'pg';
import type {
  RcActivity,
  RcContract,
  RcDocumentStat,
  RcMember,
  RcProcedureRef,
  RcProgressReport,
  RcProject,
  RcRelatedObject,
  RcRows,
  RcStandaloneTask,
  RcWorkItem,
  ReportCenterStore,
} from '../application/report-center/report-center.port.js';

type Row = QueryResultRow & Record<string, unknown>;

/** Trần số dòng công việc đọc cho một báo cáo; vượt thì cắt và báo để người dùng thu hẹp phạm vi. */
export const REPORT_WORK_ITEM_LIMIT = 20_000;

const text = (value: unknown): string => String(value ?? '');
const textOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const numeric = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));
const numericOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString());
/** Cột `date` của pg về dạng Date theo múi giờ máy chủ; ép về `YYYY-MM-DD` theo ngày địa phương của máy (đúng với DATE). */
function dayOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}

/**
 * Kho đọc của Trung tâm báo cáo. Chỉ SELECT, luôn lọc `project_id = ANY($1)` với tập dự án đã qua hàng rào phạm vi; không có
 * câu nào tự mở rộng phạm vi. Tách khỏi `PostgresWorkspaceStore` (8.000+ dòng) để tính năng mới không đụng code cũ.
 */
export class PostgresReportCenterStore implements ReportCenterStore {
  constructor(private readonly poolFor: (tenantId: string) => Promise<Pool>) {}

  async projects(tenantId: string, projectIds: readonly string[]): Promise<readonly RcProject[]> {
    if (projectIds.length === 0) return [];
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT p.id, p.code, p.name, p.description, p.status, COALESCE(trim(p.project_type), '') AS project_type, p.org_unit_id,
              p.customer_id, COALESCE(c.name, NULLIF(trim(p.customer_ref), '')) AS customer_name, p.owner_user_id,
              p.start_date, p.end_date, p.progress_percent, p.contract_value, p.budget, p.created_at, p.archived_at
         FROM workspace_schema.projects p
         LEFT JOIN workspace_schema.customers c ON c.id = p.customer_id
        WHERE p.id = ANY($1::uuid[]) AND p.deleted_at IS NULL
        ORDER BY p.code`,
      [projectIds],
    );
    return result.rows.map((row) => ({
      id: text(row['id']),
      code: text(row['code']),
      name: text(row['name']),
      description: textOrNull(row['description']),
      status: text(row['status']),
      projectType: text(row['project_type']),
      orgUnitId: textOrNull(row['org_unit_id']),
      customerId: textOrNull(row['customer_id']),
      customerName: textOrNull(row['customer_name']),
      ownerUserId: text(row['owner_user_id']),
      startDate: dayOrNull(row['start_date']),
      endDate: dayOrNull(row['end_date']),
      progressPercent: numeric(row['progress_percent']),
      contractValue: numericOrNull(row['contract_value']),
      budget: numericOrNull(row['budget']),
      createdAt: iso(row['created_at']),
      archivedAt: row['archived_at'] ? iso(row['archived_at']) : null,
    }));
  }

  async workItems(tenantId: string, projectIds: readonly string[], mineUserId?: string): Promise<RcRows<RcWorkItem>> {
    if (projectIds.length === 0) return { rows: [], truncated: false };
    const pool = await this.poolFor(tenantId);
    const values: unknown[] = [projectIds];
    let mine = '';
    if (mineUserId) {
      values.push(mineUserId);
      mine = `AND (w.assignee_user_id = $2 OR EXISTS (SELECT 1 FROM workspace_schema.work_item_participants wp
                                                       WHERE wp.work_item_id = w.id AND wp.user_id = $2))`;
    }
    values.push(REPORT_WORK_ITEM_LIMIT + 1);
    const result = await pool.query<Row>(
      `SELECT w.id, w.project_id, w.parent_id, w.code, w.title, w.item_type, w.status, w.priority, w.assignee_user_id,
              COALESCE((SELECT array_agg(wp.user_id::text) FROM workspace_schema.work_item_participants wp WHERE wp.work_item_id = w.id), '{}') AS participant_ids,
              w.planned_start, w.planned_end, w.actual_start, w.actual_end, w.progress_percent, w.estimate_hours,
              w.estimated_cost, w.actual_cost, w.updated_at
         FROM workspace_schema.work_items w
        WHERE w.project_id = ANY($1::uuid[]) ${mine}
        ORDER BY w.project_id, w.sort_order, w.code
        LIMIT $${values.length}`,
      values,
    );
    const truncated = result.rows.length > REPORT_WORK_ITEM_LIMIT;
    const rows = (truncated ? result.rows.slice(0, REPORT_WORK_ITEM_LIMIT) : result.rows).map(
      (row): RcWorkItem => ({
        id: text(row['id']),
        projectId: text(row['project_id']),
        parentId: textOrNull(row['parent_id']),
        code: text(row['code']),
        title: text(row['title']),
        itemType: text(row['item_type']) as RcWorkItem['itemType'],
        status: text(row['status']),
        priority: text(row['priority']),
        assigneeUserId: textOrNull(row['assignee_user_id']),
        participantIds: ((row['participant_ids'] as string[] | null) ?? []).map(String),
        plannedStart: dayOrNull(row['planned_start']),
        plannedEnd: dayOrNull(row['planned_end']),
        actualStart: dayOrNull(row['actual_start']),
        actualEnd: dayOrNull(row['actual_end']),
        progressPercent: numeric(row['progress_percent']),
        estimateHours: numericOrNull(row['estimate_hours']),
        estimatedCost: numericOrNull(row['estimated_cost']),
        actualCost: numeric(row['actual_cost']),
        updatedAt: iso(row['updated_at']),
      }),
    );
    return { rows, truncated };
  }

  async members(tenantId: string, projectIds: readonly string[]): Promise<readonly RcMember[]> {
    if (projectIds.length === 0) return [];
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT project_id, user_id, role FROM workspace_schema.project_members WHERE project_id = ANY($1::uuid[]) ORDER BY project_id, joined_at`,
      [projectIds],
    );
    return result.rows.map((row) => ({ projectId: text(row['project_id']), userId: text(row['user_id']), role: text(row['role']) as RcMember['role'] }));
  }

  async progressReports(
    tenantId: string,
    query: { readonly projectIds: readonly string[]; readonly fromDay: string; readonly toDay: string; readonly timezone: string; readonly userId?: string; readonly limit: number },
  ): Promise<RcRows<RcProgressReport>> {
    if (query.projectIds.length === 0 && !query.userId) return { rows: [], truncated: false };
    const pool = await this.poolFor(tenantId);
    const values: unknown[] = [query.projectIds, query.fromDay, query.toDay];
    let who = '';
    if (query.userId) {
      values.push(query.userId);
      who = `AND r.reported_by = $${values.length}::uuid`;
    }
    values.push(query.limit + 1);
    const result = await pool.query<Row>(
      `SELECT r.id, r.work_item_id, w.code AS item_code, w.title AS item_title, r.project_id, p.code AS project_code, p.name AS project_name,
              r.reported_on, r.reported_by, r.percent, r.description, r.created_at
         FROM workspace_schema.work_item_progress_reports r
         JOIN workspace_schema.work_items w ON w.id = r.work_item_id
         JOIN workspace_schema.projects p ON p.id = r.project_id AND p.deleted_at IS NULL
        WHERE r.project_id = ANY($1::uuid[])
          AND r.reported_on BETWEEN $2::date AND $3::date
          ${who}
        ORDER BY r.reported_on DESC, r.created_at DESC
        LIMIT $${values.length}`,
      values,
    );
    const truncated = result.rows.length > query.limit;
    const rows = (truncated ? result.rows.slice(0, query.limit) : result.rows).map(
      (row): RcProgressReport => ({
        id: text(row['id']),
        workItemId: text(row['work_item_id']),
        workItemCode: text(row['item_code']),
        workItemTitle: text(row['item_title']),
        projectId: text(row['project_id']),
        projectCode: text(row['project_code']),
        projectName: text(row['project_name']),
        reportedOn: dayOrNull(row['reported_on']) ?? '',
        reportedBy: text(row['reported_by']),
        percent: numeric(row['percent']),
        description: textOrNull(row['description']),
        createdAt: iso(row['created_at']),
      }),
    );
    return { rows, truncated };
  }

  async contracts(tenantId: string, projectIds: readonly string[]): Promise<readonly RcContract[]> {
    if (projectIds.length === 0) return [];
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT c.project_id, c.code, c.name, c.status, c.value, c.signed_date
         FROM workspace_schema.contracts c
        WHERE c.project_id = ANY($1::uuid[])
        ORDER BY c.signed_date NULLS LAST, c.code`,
      [projectIds],
    );
    return result.rows.map((row) => ({
      projectId: text(row['project_id']),
      code: text(row['code']),
      name: text(row['name']),
      status: text(row['status']),
      value: numericOrNull(row['value']),
      signedDate: dayOrNull(row['signed_date']),
    }));
  }

  async documentStats(tenantId: string, projectIds: readonly string[]): Promise<readonly RcDocumentStat[]> {
    if (projectIds.length === 0) return [];
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT d.project_id, COUNT(*) AS total, MAX(d.updated_at) AS latest_at
         FROM workspace_schema.documents d
        WHERE d.project_id = ANY($1::uuid[]) AND d.status = 'active'
        GROUP BY d.project_id`,
      [projectIds],
    );
    return result.rows.map((row) => ({ projectId: text(row['project_id']), count: numeric(row['total']), latestAt: row['latest_at'] ? iso(row['latest_at']) : null }));
  }

  async procedureRefs(tenantId: string, projectIds: readonly string[], limit: number): Promise<RcRows<RcProcedureRef>> {
    if (projectIds.length === 0) return { rows: [], truncated: false };
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT project_id, entity_type, external_code, cached_label, cached_status, created_at
         FROM workspace_schema.external_references
        WHERE project_id = ANY($1::uuid[]) AND module_key = 'procedure-engine'
        ORDER BY created_at DESC
        LIMIT $2`,
      [projectIds, limit + 1],
    );
    const truncated = result.rows.length > limit;
    const rows = (truncated ? result.rows.slice(0, limit) : result.rows).map(
      (row): RcProcedureRef => ({
        projectId: text(row['project_id']),
        entityType: text(row['entity_type']) as RcProcedureRef['entityType'],
        code: textOrNull(row['external_code']),
        label: textOrNull(row['cached_label']),
        status: textOrNull(row['cached_status']),
        createdAt: iso(row['created_at']),
      }),
    );
    return { rows, truncated };
  }

  async relatedObjects(tenantId: string, projectIds: readonly string[], limit: number): Promise<RcRows<RcRelatedObject>> {
    if (projectIds.length === 0) return { rows: [], truncated: false };
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT project_id, kind, kind_label, module_label, object_code, label, status, created_at
         FROM workspace_schema.related_objects
        WHERE project_id = ANY($1::uuid[])
        ORDER BY created_at DESC
        LIMIT $2`,
      [projectIds, limit + 1],
    );
    const truncated = result.rows.length > limit;
    const rows = (truncated ? result.rows.slice(0, limit) : result.rows).map(
      (row): RcRelatedObject => ({
        projectId: text(row['project_id']),
        kind: text(row['kind']),
        kindLabel: textOrNull(row['kind_label']),
        moduleLabel: textOrNull(row['module_label']),
        code: textOrNull(row['object_code']),
        label: text(row['label']),
        status: textOrNull(row['status']),
        createdAt: iso(row['created_at']),
      }),
    );
    return { rows, truncated };
  }

  async activity(tenantId: string, projectIds: readonly string[], limit: number): Promise<readonly RcActivity[]> {
    if (projectIds.length === 0) return [];
    const pool = await this.poolFor(tenantId);
    // Hai nguồn hoạt động: đổi trạng thái công việc và báo cáo tiến độ; mới nhất trước.
    const result = await pool.query<Row>(
      `SELECT * FROM (
         SELECT h.project_id, h.created_at AS at, h.created_by AS user_id, 'status' AS kind, w.code AS item_code, w.title AS item_title,
                COALESCE(h.from_status, '') || '>' || h.to_status AS detail
           FROM workspace_schema.work_item_status_history h
           JOIN workspace_schema.work_items w ON w.id = h.work_item_id
          WHERE h.project_id = ANY($1::uuid[])
         UNION ALL
         SELECT r.project_id, r.created_at, r.reported_by, 'progress', w.code, w.title, r.percent::text || '|' || COALESCE(r.description, '')
           FROM workspace_schema.work_item_progress_reports r
           JOIN workspace_schema.work_items w ON w.id = r.work_item_id
          WHERE r.project_id = ANY($1::uuid[])
       ) a
       ORDER BY at DESC
       LIMIT $2`,
      [projectIds, limit],
    );
    return result.rows.map((row) => ({
      projectId: text(row['project_id']),
      at: iso(row['at']),
      userId: textOrNull(row['user_id']),
      kind: text(row['kind']) as RcActivity['kind'],
      workItemCode: text(row['item_code']),
      workItemTitle: text(row['item_title']),
      text: text(row['detail']),
    }));
  }

  async standaloneTasks(tenantId: string, userId: string): Promise<readonly RcStandaloneTask[]> {
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT id, code, title, status, priority, due_date, planned_start, progress_percent, assignee_user_id
         FROM workspace_schema.standalone_tasks
        WHERE assignee_user_id = $1::uuid
          AND (status NOT IN ('done','cancelled') OR status_changed_at >= now() - interval '60 days')
        ORDER BY due_date NULLS LAST, code
        LIMIT 500`,
      [userId],
    );
    return result.rows.map((row) => ({
      id: text(row['id']),
      code: text(row['code']),
      title: text(row['title']),
      status: text(row['status']),
      priority: text(row['priority']),
      dueDate: dayOrNull(row['due_date']),
      plannedStart: dayOrNull(row['planned_start']),
      progressPercent: numeric(row['progress_percent']),
      assigneeUserId: text(row['assignee_user_id']),
    }));
  }
}
