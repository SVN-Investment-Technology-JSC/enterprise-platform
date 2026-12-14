import type { DataScopeArea } from '@enterprise-platform/contracts-identity';
import type { ReportSourceDefinition, ReportSourceField } from '@enterprise-platform/contracts-report/engine';

/**
 * Nguồn dữ liệu HRM cho Báo cáo tuỳ biến. Mọi nguồn nối `hrm_schema.employee_directory d` để có mã, tên, đơn vị, chức danh
 * và để phạm vi xem lọc theo `d.employee_id` (xem `HrmReportSourcesController`). Chỉ các loại đơn đang dùng trên hệ thống
 * (không có đổi ca, tạm ứng, sửa hồ sơ). Không có trường lương.
 */

const STATUS_OPTIONS = [
  { value: 'PENDING', label: 'Chờ duyệt' },
  { value: 'PEER_CONFIRMED', label: 'Chờ duyệt (đã xác nhận)' },
  { value: 'APPROVED', label: 'Đã duyệt' },
  { value: 'REJECTED', label: 'Từ chối' },
  { value: 'CANCELLED', label: 'Đã huỷ' },
] as const;

const EMPLOYEE_FIELDS: readonly ReportSourceField[] = [
  { key: 'employee_code', label: 'Mã nhân viên', type: 'text', sql: 'd.employee_code' },
  { key: 'employee_name', label: 'Nhân viên', type: 'text', sql: 'd.full_name' },
  { key: 'unit_name', label: 'Đơn vị', type: 'text', sql: 'd.department_name' },
  { key: 'division_name', label: 'Khối / chi nhánh', type: 'text', sql: 'd.division_name' },
  { key: 'position_name', label: 'Chức danh', type: 'text', sql: 'd.position_name' },
];

const status = (alias: string): ReportSourceField => ({
  key: 'status',
  label: 'Trạng thái',
  type: 'enum',
  sql: `${alias}.status`,
  options: STATUS_OPTIONS,
});

/** Dự án liên quan của đơn (mã – tên), nếu đơn có gắn dự án. */
const projectOf = (kind: string, alias: string) =>
  `(SELECT NULLIF(concat_ws(' - ', pl.project_code, pl.project_name), '') FROM hrm_schema.request_project_links pl
    WHERE pl.tenant_id = ${alias}.tenant_id AND pl.request_kind = '${kind}' AND pl.request_id = ${alias}.id LIMIT 1)`;

const common = { module: 'hrm' as const, unitSql: 'd.department_id', personSql: 'd.employee_id', personKind: 'employee' as const };

export interface HrmReportSource extends ReportSourceDefinition {
  /** Loại dữ liệu xét phạm vi xem theo nhánh. */
  readonly area: DataScopeArea;
  /** Có MỘT trong các quyền này thì xem toàn công ty. */
  readonly readAll: readonly string[];
}

export const HRM_REPORT_SOURCES: readonly HrmReportSource[] = [
  {
    ...common,
    key: 'hrm.employees',
    category: 'hrm',
    label: 'Nhân sự',
    description: 'Danh sách nhân viên: đơn vị, chức danh, trạng thái, ngày vào làm. Không có lương và giấy tờ.',
    area: 'hrm.employee',
    readAll: ['hrm.employee.read'],
    from: `FROM hrm_schema.employee_directory d`,
    fields: [
      ...EMPLOYEE_FIELDS,
      {
        key: 'employment_status',
        label: 'Trạng thái làm việc',
        type: 'enum',
        sql: 'd.employment_status',
        options: [
          { value: 'PROBATION', label: 'Thử việc' },
          { value: 'OFFICIAL', label: 'Chính thức' },
          { value: 'ON_LEAVE', label: 'Tạm nghỉ' },
          { value: 'RESIGNED', label: 'Đã nghỉ việc' },
          { value: 'TERMINATED', label: 'Chấm dứt' },
        ],
      },
      { key: 'join_date', label: 'Ngày vào làm', type: 'date', sql: 'd.join_date' },
      { key: 'official_date', label: 'Ngày chính thức', type: 'date', sql: 'd.official_date' },
      { key: 'work_email', label: 'Email công việc', type: 'text', sql: 'd.work_email' },
      { key: 'phone', label: 'Điện thoại', type: 'text', sql: 'd.phone' },
    ],
  },
  {
    ...common,
    key: 'hrm.whereabouts',
    category: 'requests',
    label: 'Vắng mặt và công tác',
    description: 'Gộp đơn nghỉ phép, công tác, vắng mặt: ai vắng, ở đâu, từ ngày nào đến ngày nào, dự án nào.',
    area: 'hrm.request',
    readAll: ['hrm.request.read'],
    from: `FROM (
        SELECT t.id, t.tenant_id, t.employee_id, 'business_trip'::text AS kind, t.from_date::date AS from_date,
               t.to_date::date AS to_date, t.destination AS place, t.reason, t.status,
               ${projectOf('business_trip', 't')} AS project
        FROM hrm_schema.business_trip_requests t
        UNION ALL
        SELECT l.id, l.tenant_id, l.employee_id, 'leave', l.from_date::date, l.to_date::date, lt.name, l.reason, l.status,
               ${projectOf('leave', 'l')}
        FROM hrm_schema.leave_requests l LEFT JOIN hrm_schema.leave_types lt ON lt.id = l.leave_type_id
        UNION ALL
        SELECT a.id, a.tenant_id, a.employee_id, 'absence', a.work_date, a.work_date, COALESCE(a.reason_name, 'Vắng mặt'),
               a.reason, a.status, NULL
        FROM hrm_schema.absence_requests a
      ) w
      JOIN hrm_schema.employee_directory d ON d.tenant_id = w.tenant_id AND d.employee_id = w.employee_id`,
    period: { label: 'Thời gian vắng', fromSql: 'w.from_date', toSql: 'w.to_date' },
    fields: [
      {
        key: 'kind',
        label: 'Loại',
        type: 'enum',
        sql: 'w.kind',
        options: [
          { value: 'business_trip', label: 'Công tác' },
          { value: 'leave', label: 'Nghỉ phép' },
          { value: 'absence', label: 'Vắng mặt' },
        ],
      },
      ...EMPLOYEE_FIELDS,
      { key: 'from_date', label: 'Từ ngày', type: 'date', sql: 'w.from_date' },
      { key: 'to_date', label: 'Đến ngày', type: 'date', sql: 'w.to_date' },
      { key: 'days', label: 'Số ngày', type: 'number', sql: '(w.to_date - w.from_date + 1)' },
      { key: 'place', label: 'Nơi công tác / loại nghỉ', type: 'text', sql: 'w.place' },
      { key: 'project', label: 'Dự án liên quan', type: 'text', sql: 'w.project' },
      { key: 'reason', label: 'Lý do', type: 'text', sql: 'w.reason' },
      status('w'),
    ],
  },
  {
    ...common,
    key: 'hrm.trips',
    category: 'requests',
    label: 'Đơn công tác',
    description: 'Đơn công tác: nơi đến, số ngày, dự án liên quan, trạng thái.',
    area: 'hrm.request',
    readAll: ['hrm.request.read'],
    from: `FROM hrm_schema.business_trip_requests t
      JOIN hrm_schema.employee_directory d ON d.tenant_id = t.tenant_id AND d.employee_id = t.employee_id`,
    period: { label: 'Thời gian công tác', fromSql: 't.from_date', toSql: 't.to_date' },
    fields: [
      ...EMPLOYEE_FIELDS,
      { key: 'from_date', label: 'Từ ngày', type: 'date', sql: 't.from_date' },
      { key: 'to_date', label: 'Đến ngày', type: 'date', sql: 't.to_date' },
      { key: 'days', label: 'Số ngày', type: 'number', sql: 't.days_count' },
      { key: 'destination', label: 'Nơi công tác', type: 'text', sql: 't.destination' },
      { key: 'reason', label: 'Lý do', type: 'text', sql: 't.reason' },
      { key: 'project', label: 'Dự án liên quan', type: 'text', sql: projectOf('business_trip', 't') },
      status('t'),
      { key: 'created_at', label: 'Ngày tạo', type: 'datetime', sql: 't.created_at' },
    ],
  },
  {
    ...common,
    key: 'hrm.leave',
    category: 'requests',
    label: 'Đơn nghỉ phép',
    description: 'Đơn nghỉ phép: loại nghỉ, số ngày, trạng thái.',
    area: 'hrm.request',
    readAll: ['hrm.request.read'],
    from: `FROM hrm_schema.leave_requests l
      LEFT JOIN hrm_schema.leave_types lt ON lt.id = l.leave_type_id
      JOIN hrm_schema.employee_directory d ON d.tenant_id = l.tenant_id AND d.employee_id = l.employee_id`,
    period: { label: 'Thời gian nghỉ', fromSql: 'l.from_date', toSql: 'l.to_date' },
    fields: [
      ...EMPLOYEE_FIELDS,
      { key: 'leave_type', label: 'Loại nghỉ', type: 'text', sql: 'lt.name' },
      { key: 'from_date', label: 'Từ ngày', type: 'date', sql: 'l.from_date' },
      { key: 'to_date', label: 'Đến ngày', type: 'date', sql: 'l.to_date' },
      { key: 'duration', label: 'Số ngày nghỉ', type: 'number', sql: 'l.duration' },
      { key: 'reason', label: 'Lý do', type: 'text', sql: 'l.reason' },
      status('l'),
      { key: 'created_at', label: 'Ngày tạo', type: 'datetime', sql: 'l.created_at' },
    ],
  },
  {
    ...common,
    key: 'hrm.ot',
    category: 'requests',
    label: 'Đơn tăng ca',
    description: 'Đơn làm thêm giờ: ngày, số giờ đăng ký và được duyệt, trạng thái.',
    area: 'hrm.request',
    readAll: ['hrm.request.read'],
    from: `FROM hrm_schema.ot_requests o
      JOIN hrm_schema.employee_directory d ON d.tenant_id = o.tenant_id AND d.employee_id = o.employee_id`,
    period: { label: 'Ngày làm thêm', fromSql: 'o.work_date' },
    fields: [
      ...EMPLOYEE_FIELDS,
      { key: 'work_date', label: 'Ngày làm thêm', type: 'date', sql: 'o.work_date' },
      { key: 'planned_hours', label: 'Số giờ đăng ký', type: 'number', sql: 'round(o.planned_minutes / 60.0, 2)' },
      { key: 'approved_hours', label: 'Số giờ được duyệt', type: 'number', sql: 'round(COALESCE(o.approved_minutes, 0) / 60.0, 2)' },
      { key: 'reason', label: 'Lý do', type: 'text', sql: 'o.reason' },
      status('o'),
    ],
  },
  {
    ...common,
    key: 'hrm.absence',
    category: 'requests',
    label: 'Đơn vắng mặt',
    description: 'Đơn vắng mặt trong giờ làm: ngày, khung giờ, lý do.',
    area: 'hrm.request',
    readAll: ['hrm.request.read'],
    from: `FROM hrm_schema.absence_requests a
      JOIN hrm_schema.employee_directory d ON d.tenant_id = a.tenant_id AND d.employee_id = a.employee_id`,
    period: { label: 'Ngày vắng', fromSql: 'a.work_date' },
    fields: [
      ...EMPLOYEE_FIELDS,
      { key: 'work_date', label: 'Ngày', type: 'date', sql: 'a.work_date' },
      { key: 'from_at', label: 'Từ giờ', type: 'datetime', sql: 'a.from_at' },
      { key: 'to_at', label: 'Đến giờ', type: 'datetime', sql: 'a.to_at' },
      { key: 'hours', label: 'Số giờ', type: 'number', sql: 'round(a.duration_minutes / 60.0, 2)' },
      { key: 'reason_name', label: 'Lý do', type: 'text', sql: 'a.reason_name' },
      { key: 'reason', label: 'Mô tả', type: 'text', sql: 'a.reason' },
      status('a'),
    ],
  },
  {
    ...common,
    key: 'hrm.attendance',
    category: 'requests',
    label: 'Chấm công theo ngày',
    description: 'Giờ vào, giờ ra, số giờ làm và tình trạng chấm công từng ngày.',
    area: 'hrm.attendance',
    readAll: ['hrm.attendance.read', 'hrm.timesheet.read'],
    from: `FROM hrm_schema.attendances at
      JOIN hrm_schema.employee_directory d ON d.tenant_id = at.tenant_id AND d.employee_id = at.employee_id`,
    period: { label: 'Ngày công', fromSql: 'at.work_date' },
    fields: [
      ...EMPLOYEE_FIELDS,
      { key: 'work_date', label: 'Ngày', type: 'date', sql: 'at.work_date' },
      { key: 'check_in', label: 'Giờ vào', type: 'datetime', sql: 'at.check_in_at' },
      { key: 'check_out', label: 'Giờ ra', type: 'datetime', sql: 'at.check_out_at' },
      { key: 'worked_hours', label: 'Số giờ làm', type: 'number', sql: 'round(COALESCE(at.worked_minutes, 0) / 60.0, 2)' },
      {
        key: 'status',
        label: 'Tình trạng',
        type: 'enum',
        sql: 'at.status',
        options: [
          { value: 'VALID', label: 'Hợp lệ' },
          { value: 'LATE', label: 'Đi muộn' },
          { value: 'EARLY_LEAVE', label: 'Về sớm' },
          { value: 'MISSING_PUNCH', label: 'Thiếu chấm công' },
          { value: 'ABNORMAL', label: 'Bất thường' },
          { value: 'APPROVED_CORRECTION', label: 'Đã giải trình' },
        ],
      },
    ],
  },
];

export function hrmReportSource(key: string): HrmReportSource | undefined {
  return HRM_REPORT_SOURCES.find((s) => s.key === key);
}
