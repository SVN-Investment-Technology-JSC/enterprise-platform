import type { ReportSourceDefinition } from '@enterprise-platform/contracts-report/engine';

/**
 * Nguồn Dự án và Công việc cho Báo cáo tuỳ biến. Phạm vi lọc trên dự án `p` (xem `WorkspaceReportSourcesController`):
 * quản trị thấy mọi dự án, người khác thấy dự án mình là thành viên và dự án thuộc nhánh được cấp. Tên người và đơn vị
 * tra từ danh bạ sau khi chạy (trường `lookup`).
 */
const TODAY = `(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;
const OPEN = `w.status NOT IN ('done', 'cancelled')`;

const PROJECT_STATUS = [
  { value: 'planning', label: 'Lập kế hoạch' },
  { value: 'active', label: 'Đang chạy' },
  { value: 'on_hold', label: 'Tạm dừng' },
  { value: 'completed', label: 'Hoàn thành' },
  { value: 'cancelled', label: 'Huỷ' },
] as const;

export const WORKSPACE_REPORT_SOURCES: readonly ReportSourceDefinition[] = [
  {
    key: 'workspace.projects',
    module: 'workspace',
    category: 'workspace',
    label: 'Dự án',
    description: 'Dự án: trạng thái, đơn vị phụ trách, chủ nhiệm, thời gian, tiến độ, số việc và việc quá hạn.',
    from: 'FROM workspace_schema.projects p',
    period: { label: 'Thời gian thực hiện', fromSql: 'p.start_date', toSql: 'p.end_date' },
    unitSql: 'p.org_unit_id',
    personSql: 'p.owner_user_id',
    personKind: 'user',
    fields: [
      { key: 'code', label: 'Mã dự án', type: 'text', sql: 'p.code' },
      { key: 'name', label: 'Tên dự án', type: 'text', sql: 'p.name' },
      { key: 'status', label: 'Trạng thái', type: 'enum', sql: 'p.status', options: PROJECT_STATUS },
      { key: 'project_type', label: 'Nhóm dự án', type: 'text', sql: 'p.project_type' },
      { key: 'unit_name', label: 'Đơn vị phụ trách', type: 'text', sql: 'p.org_unit_id::text', lookup: 'unit' },
      { key: 'owner_name', label: 'Chủ nhiệm', type: 'text', sql: 'p.owner_user_id::text', lookup: 'user' },
      { key: 'start_date', label: 'Ngày bắt đầu', type: 'date', sql: 'p.start_date' },
      { key: 'end_date', label: 'Ngày kết thúc', type: 'date', sql: 'p.end_date' },
      { key: 'progress', label: 'Tiến độ (%)', type: 'number', sql: 'p.progress_percent' },
      { key: 'total_tasks', label: 'Số việc', type: 'number', sql: '(SELECT count(*) FROM workspace_schema.work_items w WHERE w.project_id = p.id)' },
      { key: 'open_tasks', label: 'Việc đang mở', type: 'number', sql: `(SELECT count(*) FROM workspace_schema.work_items w WHERE w.project_id = p.id AND ${OPEN})` },
      {
        key: 'overdue_tasks',
        label: 'Việc quá hạn',
        type: 'number',
        sql: `(SELECT count(*) FROM workspace_schema.work_items w WHERE w.project_id = p.id AND ${OPEN} AND w.planned_end < ${TODAY})`,
      },
      { key: 'archived', label: 'Đã lưu trữ', type: 'bool', sql: 'p.archived_at IS NOT NULL' },
    ],
  },
  {
    key: 'workspace.tasks',
    module: 'workspace',
    category: 'workspace',
    label: 'Công việc',
    description: 'Công việc của các dự án: người thực hiện, hạn, trạng thái, quá hạn.',
    from: 'FROM workspace_schema.work_items w JOIN workspace_schema.projects p ON p.id = w.project_id',
    period: { label: 'Thời gian kế hoạch', fromSql: 'COALESCE(w.planned_start, w.planned_end)', toSql: 'w.planned_end' },
    unitSql: 'p.org_unit_id',
    personSql: 'w.assignee_user_id',
    personKind: 'user',
    fields: [
      { key: 'project_code', label: 'Mã dự án', type: 'text', sql: 'p.code' },
      { key: 'project_name', label: 'Dự án', type: 'text', sql: 'p.name' },
      { key: 'unit_name', label: 'Đơn vị phụ trách', type: 'text', sql: 'p.org_unit_id::text', lookup: 'unit' },
      { key: 'code', label: 'Mã việc', type: 'text', sql: 'w.code' },
      { key: 'title', label: 'Công việc', type: 'text', sql: 'w.title' },
      {
        key: 'status',
        label: 'Trạng thái',
        type: 'enum',
        sql: 'w.status',
        options: [
          { value: 'todo', label: 'Chưa làm' },
          { value: 'in_progress', label: 'Đang làm' },
          { value: 'blocked', label: 'Bị chặn' },
          { value: 'review', label: 'Chờ duyệt' },
          { value: 'done', label: 'Xong' },
          { value: 'cancelled', label: 'Huỷ' },
        ],
      },
      {
        key: 'priority',
        label: 'Ưu tiên',
        type: 'enum',
        sql: 'w.priority',
        options: [
          { value: 'low', label: 'Thấp' },
          { value: 'normal', label: 'Bình thường' },
          { value: 'high', label: 'Cao' },
          { value: 'urgent', label: 'Khẩn' },
        ],
      },
      { key: 'assignee_name', label: 'Người thực hiện', type: 'text', sql: 'w.assignee_user_id::text', lookup: 'user' },
      { key: 'planned_start', label: 'Bắt đầu', type: 'date', sql: 'w.planned_start' },
      { key: 'planned_end', label: 'Hạn', type: 'date', sql: 'w.planned_end' },
      { key: 'actual_end', label: 'Ngày xong', type: 'date', sql: 'w.actual_end' },
      { key: 'progress', label: 'Tiến độ (%)', type: 'number', sql: 'w.progress_percent' },
      { key: 'overdue', label: 'Quá hạn', type: 'bool', sql: `(${OPEN} AND w.planned_end < ${TODAY})` },
    ],
  },
];

export function workspaceReportSource(key: string): ReportSourceDefinition | undefined {
  return WORKSPACE_REPORT_SOURCES.find((s) => s.key === key);
}
