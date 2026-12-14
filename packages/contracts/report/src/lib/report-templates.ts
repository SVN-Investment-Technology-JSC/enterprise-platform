import type { ReportBody, ReportCategory } from './report-contracts.js';

/** Mẫu hệ thống: ai vào Báo cáo cũng thấy, không sửa được (nhân bản để chỉnh). Số liệu vẫn theo quyền người xem. */
export interface ReportTemplate {
  readonly id: `tpl-${string}`;
  readonly name: string;
  readonly description: string;
  readonly category: ReportCategory;
  readonly body: ReportBody;
}

const NOT_CANCELLED = { field: 'status', op: 'not_in', value: ['REJECTED', 'CANCELLED'] } as const;

export const REPORT_TEMPLATES: readonly ReportTemplate[] = [
  {
    id: 'tpl-vang-mat-cong-tac',
    name: 'Vắng mặt và công tác',
    description: 'Ai đang nghỉ, đi công tác, vắng mặt; ở đâu, đến khi nào, dự án nào. Mặc định hôm nay.',
    category: 'requests',
    body: {
      period: 'today',
      blocks: [
        {
          id: 'trip',
          title: 'Đang công tác',
          kind: 'kpi',
          tone: 'accent',
          source: 'hrm.whereabouts',
          query: { measures: [{ agg: 'count' }], filters: [NOT_CANCELLED, { field: 'kind', op: 'eq', value: 'business_trip' }] },
        },
        {
          id: 'leave',
          title: 'Nghỉ phép',
          kind: 'kpi',
          source: 'hrm.whereabouts',
          query: { measures: [{ agg: 'count' }], filters: [NOT_CANCELLED, { field: 'kind', op: 'eq', value: 'leave' }] },
        },
        {
          id: 'absence',
          title: 'Vắng mặt',
          kind: 'kpi',
          tone: 'warn',
          source: 'hrm.whereabouts',
          query: { measures: [{ agg: 'count' }], filters: [NOT_CANCELLED, { field: 'kind', op: 'eq', value: 'absence' }] },
        },
        {
          id: 'pending',
          title: 'Chưa duyệt',
          kind: 'kpi',
          tone: 'bad',
          source: 'hrm.whereabouts',
          query: { measures: [{ agg: 'count' }], filters: [{ field: 'status', op: 'in', value: ['PENDING', 'PEER_CONFIRMED'] }] },
        },
        {
          id: 'list',
          title: 'Danh sách',
          kind: 'table',
          source: 'hrm.whereabouts',
          query: {
            columns: ['employee_name', 'unit_name', 'kind', 'from_date', 'to_date', 'place', 'project', 'status'],
            filters: [NOT_CANCELLED],
            sort: [
              { key: 'unit_name', dir: 'asc' },
              { key: 'employee_name', dir: 'asc' },
            ],
          },
        },
        {
          id: 'by-unit',
          title: 'Theo đơn vị',
          kind: 'bar',
          source: 'hrm.whereabouts',
          query: { groupBy: ['unit_name'], measures: [{ agg: 'count_distinct', field: 'employee_code', label: 'Số người' }], filters: [NOT_CANCELLED] },
        },
      ],
    },
  },
  {
    id: 'tpl-don-tu-theo-nhan-vien',
    name: 'Công tác theo nhân viên',
    description: 'Số đơn và số ngày công tác của từng nhân viên trong kỳ, kèm danh sách đơn.',
    category: 'requests',
    body: {
      period: 'this_month',
      blocks: [
        {
          id: 'by-person',
          title: 'Tổng hợp theo nhân viên',
          kind: 'table',
          source: 'hrm.trips',
          query: {
            groupBy: ['employee_name', 'unit_name'],
            measures: [
              { agg: 'count', label: 'Số đơn' },
              { agg: 'sum', field: 'days', label: 'Số ngày' },
            ],
            filters: [NOT_CANCELLED],
            sort: [{ key: 'm1', dir: 'desc' }],
          },
        },
        {
          id: 'list',
          title: 'Danh sách đơn công tác',
          kind: 'table',
          source: 'hrm.trips',
          query: {
            columns: ['employee_name', 'unit_name', 'destination', 'reason', 'from_date', 'to_date', 'days', 'project', 'status'],
            filters: [NOT_CANCELLED],
            sort: [{ key: 'from_date', dir: 'desc' }],
          },
        },
      ],
    },
  },
  {
    id: 'tpl-tang-ca-theo-don-vi',
    name: 'Giờ tăng ca theo đơn vị',
    description: 'Tổng giờ làm thêm đã duyệt theo đơn vị và nhân viên trong kỳ.',
    category: 'requests',
    body: {
      period: 'this_month',
      blocks: [
        {
          id: 'total',
          title: 'Tổng giờ được duyệt',
          kind: 'kpi',
          tone: 'accent',
          source: 'hrm.ot',
          query: { measures: [{ agg: 'sum', field: 'approved_hours' }], filters: [{ field: 'status', op: 'eq', value: 'APPROVED' }] },
        },
        {
          id: 'by-unit',
          title: 'Theo đơn vị',
          kind: 'bar',
          source: 'hrm.ot',
          query: {
            groupBy: ['unit_name'],
            measures: [{ agg: 'sum', field: 'approved_hours', label: 'Giờ được duyệt' }],
            filters: [{ field: 'status', op: 'eq', value: 'APPROVED' }],
          },
        },
        {
          id: 'by-person',
          title: 'Theo nhân viên',
          kind: 'table',
          source: 'hrm.ot',
          query: {
            groupBy: ['employee_name', 'unit_name'],
            measures: [
              { agg: 'count', label: 'Số đơn' },
              { agg: 'sum', field: 'planned_hours', label: 'Giờ đăng ký' },
              { agg: 'sum', field: 'approved_hours', label: 'Giờ được duyệt' },
            ],
            filters: [NOT_CANCELLED],
            sort: [{ key: 'm2', dir: 'desc' }],
          },
        },
      ],
    },
  },
  {
    id: 'tpl-tien-do-du-an',
    name: 'Tiến độ dự án',
    description: 'Dự án đang chạy: tiến độ, số việc, việc quá hạn.',
    category: 'workspace',
    body: {
      period: 'none',
      blocks: [
        {
          id: 'running',
          title: 'Dự án đang chạy',
          kind: 'kpi',
          tone: 'accent',
          source: 'workspace.projects',
          query: { measures: [{ agg: 'count' }], filters: [{ field: 'status', op: 'eq', value: 'active' }] },
        },
        {
          id: 'overdue',
          title: 'Việc quá hạn',
          kind: 'kpi',
          tone: 'bad',
          source: 'workspace.tasks',
          query: { measures: [{ agg: 'count' }], filters: [{ field: 'overdue', op: 'eq', value: true }] },
        },
        {
          id: 'by-status',
          title: 'Dự án theo trạng thái',
          kind: 'donut',
          source: 'workspace.projects',
          query: { groupBy: ['status'], measures: [{ agg: 'count' }] },
        },
        {
          id: 'list',
          title: 'Danh sách dự án đang chạy',
          kind: 'table',
          source: 'workspace.projects',
          query: {
            columns: ['code', 'name', 'unit_name', 'owner_name', 'start_date', 'end_date', 'progress', 'open_tasks', 'overdue_tasks'],
            filters: [{ field: 'status', op: 'eq', value: 'active' }],
            sort: [{ key: 'overdue_tasks', dir: 'desc' }],
          },
        },
      ],
    },
  },
];

export function reportTemplate(id: string): ReportTemplate | undefined {
  return REPORT_TEMPLATES.find((t) => t.id === id);
}
