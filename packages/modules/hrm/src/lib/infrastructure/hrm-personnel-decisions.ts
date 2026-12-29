import type {
  CreateHrmPersonnelDecisionPayload,
  HrmAppointmentContext,
  HrmCareerEvent,
  HrmDecisionAllowanceChange,
  HrmOpenConcurrentPosition,
  HrmPersonnelDecision,
  HrmPersonnelDecisionMember,
  HrmReportingOverview,
  UpdateHrmPersonnelDecisionPayload,
} from '@enterprise-platform/contracts-hrm';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import {
  DECISION_TYPES,
  type DecisionType,
  blocksOtherDecisions,
  carriesAllowances,
  decisionNumberYear,
  decisionShapeErrors,
  isAssigningType,
  isDecisionDue,
  isMemberType,
  isRecordOnlyType,
  isTerminationType,
  needsCoreAction,
  nextDecisionNumber,
  replacesPrimaryPosition,
  requiresApply,
  salaryStartDate,
  takesPositionTarget,
} from '../domain/personnel-decision.js';
import { assertPayrollOpenFrom, deactivateEmployeeProfile, terminateActiveContracts } from './hrm-decision-effects.js';
import { loadCurrentAllowances } from './hrm-current-allowances.js';
import { startSalaryProfile } from './hrm-salary-profiles.js';
import { activeParentContract, createAmendmentFromDecision } from './hrm-contract-amendments.js';
import { decisionAmendmentErrors } from '../domain/contract-amendment.js';
import { applySalaryTableAllowances } from './hrm-salary-table.js';
import { loadAllowSelfApproval, SELF_APPROVAL_FORBIDDEN } from './hrm-approval-policy.js';

import { lifecycleAudit } from './hrm-lifecycle.js';
import { loadChiefFor } from './hrm-chief-fallback.js';
import {
  type HrmOrgAppointmentPort,
  HrmOrgAppointmentError,
} from './hrm-org-appointment.js';
import { isoDate, lockEmployee } from './hrm-time.js';
import { hrmTransaction } from './hrm-transaction.js';
import { requireDate, requireText, requireUuid } from './hrm-validation.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

export { loadCurrentAllowances };

type Queryable = Pick<PoolClient, 'query'>;
type Row = Record<string, any>;

const TODAY_SQL = `(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;
const OPEN_STATUSES = ['DRAFT', 'APPROVED', 'APPLY_PENDING'];
const DECISION_TITLES: Record<string, string> = {
  APPOINT: 'Bổ nhiệm',
  PROMOTE: 'Thăng chức',
  TRANSFER: 'Điều chuyển',
  CONCURRENT: 'Kiêm nhiệm',
  DISMISS: 'Miễn nhiệm',
  REVOKE: 'Bãi nhiệm',
  CHANGE_MANAGER: 'Đổi quản lý trực tiếp',
  SALARY_ADJUST: 'Điều chỉnh lương',
  REWARD: 'Khen thưởng',
  DISCIPLINE: 'Kỷ luật',
  RECEPTION: 'Tiếp nhận',
  TERMINATION: 'Chấm dứt HĐLĐ',
};

const INACTIVE_EMPLOYMENT = ['RESIGNED', 'TERMINATED'];

/** Phân công chính đang hiệu lực của một tài khoản (đọc Core, không ghi). */
const PRIMARY_POSITION_LATERAL = `
  LEFT JOIN LATERAL (
    SELECT a.node_id FROM core_schema.organization_node_assignments a
     WHERE a.user_id = %USER% AND a.deleted_at IS NULL AND a.status = 'active'
       AND (a.start_date IS NULL OR a.start_date <= ${TODAY_SQL})
       AND (a.end_date IS NULL OR a.end_date >= ${TODAY_SQL})
     ORDER BY a.is_primary DESC, a.created_at LIMIT 1
  ) pa ON true
  LEFT JOIN core_schema.organization_nodes pos ON pos.id = pa.node_id AND pos.deleted_at IS NULL
  LEFT JOIN core_schema.organization_nodes unit ON unit.id = pos.parent_id AND unit.deleted_at IS NULL`;

const DECISION_SELECT = `
  SELECT d.*, e.full_name AS employee_name, ep.employee_code,
         (d.effective_to IS NOT NULL AND d.effective_to < ${TODAY_SQL}) AS is_expired,
         fm.full_name AS from_manager_name, tm.full_name AS to_manager_name,
         st.full_name AS subordinate_target_name,
         (SELECT COALESCE(json_agg(json_build_object(
                   'employeeId', m.employee_id, 'employeeName', me.full_name, 'employeeCode', mp.employee_code,
                   'amount', m.amount, 'positionName', m.position_name, 'unitName', m.unit_name) ORDER BY m.sort_order), '[]'::json)
            FROM hrm_schema.personnel_decision_members m
            LEFT JOIN core_schema.employees me ON me.id = m.employee_id
            LEFT JOIN hrm_schema.employee_profiles mp ON mp.employee_id = m.employee_id AND mp.tenant_id = m.tenant_id
           WHERE m.decision_id = d.id) AS members_json,
         (SELECT COALESCE(json_agg(json_build_object(
                   'payItemId', a.pay_item_id, 'payItemName', pi.name, 'fromAmount', a.from_amount, 'toAmount', a.to_amount)
                   ORDER BY pi.sort_order, pi.name), '[]'::json)
            FROM hrm_schema.personnel_decision_allowances a
            LEFT JOIN hrm_schema.pay_items pi ON pi.id = a.pay_item_id
           WHERE a.decision_id = d.id) AS allowances_json
    FROM hrm_schema.personnel_decisions d
    LEFT JOIN core_schema.employees e ON e.id = d.employee_id
    LEFT JOIN hrm_schema.employee_profiles ep ON ep.employee_id = d.employee_id AND ep.tenant_id = d.tenant_id
    LEFT JOIN core_schema.employees fm ON fm.id = d.from_manager_employee_id
    LEFT JOIN core_schema.employees tm ON tm.id = d.to_manager_employee_id
    LEFT JOIN core_schema.employees st ON st.id = d.subordinate_target_employee_id`;

const num = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

const optionalIsoDate = (value: unknown): string | null =>
  value === null || value === undefined ? null : isoDate(value);

const jsonList = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

function mapMembers(value: unknown): HrmPersonnelDecisionMember[] {
  return jsonList<Record<string, unknown>>(value).map((m) => ({
    employeeId: String(m['employeeId']),
    employeeName: (m['employeeName'] as string | null) ?? null,
    employeeCode: (m['employeeCode'] as string | null) ?? null,
    amount: num(m['amount']),
    positionName: (m['positionName'] as string | null) ?? null,
    unitName: (m['unitName'] as string | null) ?? null,
  }));
}

function mapAllowanceChanges(value: unknown): HrmDecisionAllowanceChange[] {
  return jsonList<Record<string, unknown>>(value).map((a) => ({
    payItemId: String(a['payItemId']),
    payItemName: (a['payItemName'] as string | null) ?? null,
    fromAmount: num(a['fromAmount']),
    toAmount: num(a['toAmount']),
  }));
}

export function mapDecision(row: Row): HrmPersonnelDecision {
  const members = mapMembers(row.members_json);
  const amounts = members.map((m) => m.amount).filter((a): a is number => a !== null);
  return {
    id: row.id,
    decisionNo: row.decision_no,
    decisionType: row.decision_type,
    status: row.status,
    employeeId: row.employee_id,
    employeeName: row.employee_name ?? null,
    employeeCode: row.employee_code ?? null,
    effectiveDate: isoDate(row.effective_date),
    issueDate: optionalIsoDate(row.issue_date),
    effectiveTo: optionalIsoDate(row.effective_to),
    salaryEffectiveDate: optionalIsoDate(row.salary_effective_date),
    expired: row.is_expired === true,
    reason: row.reason,
    fromPositionName: row.from_position_name ?? null,
    fromUnitName: row.from_unit_name ?? null,
    fromManagerEmployeeId: row.from_manager_employee_id ?? null,
    fromManagerName: row.from_manager_name ?? null,
    fromBaseSalary: num(row.from_base_salary),
    toPositionNodeId: row.to_position_node_id ?? null,
    toPositionName: row.to_position_name ?? null,
    toUnitName: row.to_unit_name ?? null,
    managerMode: row.manager_mode,
    toManagerEmployeeId: row.to_manager_employee_id ?? null,
    toManagerName: row.to_manager_name ?? null,
    subordinateMode: row.subordinate_mode,
    subordinateTargetEmployeeId: row.subordinate_target_employee_id ?? null,
    subordinateTargetName: row.subordinate_target_name ?? null,
    salaryChanged: row.salary_changed === true,
    toBaseSalary: num(row.to_base_salary),
    decisionForm: row.decision_form ?? null,
    payrollMode: row.payroll_mode ?? null,
    members,
    totalAmount: amounts.length ? Math.round(amounts.reduce((n, a) => n + a, 0) * 100) / 100 : null,
    allowanceChanges: mapAllowanceChanges(row.allowances_json),
    contractAmendment: row.contract_amendment ?? null,
    amendmentContractType: row.amendment_contract_type ?? null,
    amendmentEffectiveTo: optionalIsoDate(row.amendment_effective_to),
    amendmentContractId: row.amendment_contract_id ?? null,
    attachmentId: row.attachment_id ?? null,
    replacesDecisionId: row.replaces_decision_id ?? null,
    createdBy: row.created_by ?? null,
    approvedBy: row.approved_by ?? null,
    approvedAt: row.approved_at ? new Date(row.approved_at).toISOString() : null,
    rejectedReason: row.rejected_reason ?? null,
    appliedAt: row.applied_at ? new Date(row.applied_at).toISOString() : null,
    appliedSteps: (row.applied_steps ?? {}) as Record<string, boolean>,
    applyAttempts: Number(row.apply_attempts ?? 0),
    applyError: row.apply_error ?? null,
    version: Number(row.version),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function todayInVietnam(db: Queryable): Promise<string> {
  const result = await db.query(`SELECT ${TODAY_SQL}::text AS today`);
  return result.rows[0].today as string;
}

export async function loadDecision(
  db: Queryable,
  tenantId: string,
  id: string,
  lock = false,
): Promise<Row> {
  requireUuid(id, 'Quyết định');
  const result = await db.query(
    `${DECISION_SELECT} WHERE d.tenant_id = $1 AND d.id = $2${lock ? ' FOR UPDATE OF d' : ''}`,
    [tenantId, id],
  );
  if (!result.rows[0]) throw new NotFoundException('Không tìm thấy quyết định nhân sự');
  return result.rows[0];
}

export async function listDecisions(
  db: Queryable,
  tenantId: string,
  filter: { status?: string; type?: string; employeeId?: string; employeeIds?: readonly string[] },
): Promise<HrmPersonnelDecision[]> {
  const where = ['d.tenant_id = $1'];
  const values: unknown[] = [tenantId];
  if (filter.status) {
    values.push(filter.status);
    where.push(`d.status = $${values.length}`);
  }
  if (filter.type) {
    values.push(filter.type);
    where.push(`d.decision_type = $${values.length}`);
  }
  // Khen thưởng / kỷ luật nhiều người: khớp cả người trong danh sách, không chỉ người đầu tiên.
  const memberOf = (param: string) =>
    `EXISTS (SELECT 1 FROM hrm_schema.personnel_decision_members m WHERE m.decision_id = d.id AND m.employee_id = ${param})`;
  if (filter.employeeId) {
    values.push(requireUuid(filter.employeeId, 'Nhân viên'));
    where.push(`(d.employee_id = $${values.length} OR ${memberOf(`$${values.length}::uuid`)})`);
  }
  // Phạm vi đơn vị: chỉ quyết định của các nhân viên này (danh sách rỗng = không thấy gì).
  if (filter.employeeIds) {
    values.push([...filter.employeeIds]);
    where.push(`(d.employee_id = ANY($${values.length}::uuid[]) OR ${memberOf(`ANY($${values.length}::uuid[])`)})`);
  }
  const result = await db.query(
    `${DECISION_SELECT} WHERE ${where.join(' AND ')} ORDER BY d.effective_date DESC, d.created_at DESC LIMIT 500`,
    values,
  );
  return result.rows.map(mapDecision);
}

const CONTRACT_TITLES: Record<string, string> = {
  PROBATION: 'Hợp đồng thử việc',
  DEFINITE: 'Hợp đồng xác định thời hạn',
  INDEFINITE: 'Hợp đồng không xác định thời hạn',
  AMENDMENT: 'Phụ lục / gia hạn hợp đồng',
};

interface ChainRow {
  id: string;
  type: string;
  nodeId: string | null;
  date: string;
  createdAt: number;
  replacesId: string | null;
}

/**
 * Dựng các nhánh kiêm nhiệm: mỗi Kiêm nhiệm / Bãi nhiệm trỏ về quyết định nó nối tiếp. Bãi nhiệm cũ chưa có
 * liên kết được ghép với kiêm nhiệm cuối chuỗi cùng chức danh, hiệu lực trước nó.
 */
function buildLanes(rows: readonly ChainRow[]) {
  const parent = new Map<string, string>();
  for (const r of rows) if (r.replacesId) parent.set(r.id, r.replacesId);
  const hasChild = new Set(parent.values());
  const concurrent = rows.filter((r) => r.type === 'CONCURRENT');
  for (const rv of rows.filter((r) => r.type === 'REVOKE' && !r.replacesId)) {
    const match = concurrent
      .filter(
        (c) => !hasChild.has(c.id) && c.nodeId === rv.nodeId && c.date <= rv.date && c.createdAt <= rv.createdAt,
      )
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    if (match) {
      parent.set(rv.id, match.id);
      hasChild.add(match.id);
    }
  }
  const laneOf = (id: string): string => {
    let cur = id;
    for (let i = 0; i < 200 && parent.has(cur); i++) cur = parent.get(cur) as string;
    return cur;
  };
  const endedLanes = new Set(rows.filter((r) => r.type === 'REVOKE').map((r) => laneOf(r.id)));
  return { parent, hasChild, laneOf, endedLanes };
}

const chainRowOf = (r: Row): ChainRow => ({
  id: r.id,
  type: r.decision_type,
  nodeId: r.to_position_node_id ?? null,
  date: isoDate(r.effective_date),
  createdAt: r.created_at ? new Date(r.created_at).getTime() : 0,
  replacesId: r.replaces_decision_id ?? null,
});

/** Quyết định hiện trong quá trình công tác: đã ghi nhận hoặc đã áp dụng. */
const CAREER_DONE_STATUSES = ['RECORDED', 'APPLIED'];
/** Quyết định đã duyệt nhưng chưa áp dụng (chưa đến ngày hiệu lực hoặc chờ thử lại): hiện "Chờ hiệu lực". */
const CAREER_PENDING_STATUSES = ['APPROVED', 'APPLY_PENDING'];

export interface CareerEventOptions {
  /** Thêm quyết định đã duyệt chưa áp dụng ("Chờ hiệu lực"). Mặc định không, giữ nguyên dữ liệu cho bản cũ. */
  readonly includePending?: boolean;
  /**
   * Thêm mốc thay đổi lương (hồ sơ lương, bỏ bản đã huỷ). Bên gọi PHẢI kiểm người xem có quyền xem lương của
   * nhân viên này trước khi bật.
   */
  readonly includeSalary?: boolean;
}

/**
 * Lịch sử bổ nhiệm và công tác của một nhân viên: các quyết định đã ghi nhận hoặc đã áp dụng cùng các mốc
 * hợp đồng đã phát hành (dữ liệu chuẩn của HĐ); tuỳ chọn thêm quyết định chờ hiệu lực và mốc lương. Chỉ đọc; không
 * đụng Core hay luồng gán chức danh. Không gộp phân công Core nên không có bản trùng với quyết định đã áp dụng.
 * Kiêm nhiệm và bãi nhiệm mang `laneId` để giao diện vẽ thành nhánh riêng, tách khỏi trục chính.
 */
export async function listCareerEvents(
  db: Queryable,
  tenantId: string,
  employeeId: string,
  options: CareerEventOptions = {},
): Promise<HrmCareerEvent[]> {
  requireUuid(employeeId, 'Nhân viên');
  const statuses = options.includePending
    ? [...CAREER_DONE_STATUSES, ...CAREER_PENDING_STATUSES]
    : CAREER_DONE_STATUSES;
  const decisions = await db.query(
    `SELECT id, decision_no, decision_type, status, effective_date, issue_date, effective_to, reason,
            to_position_node_id, to_position_name, to_unit_name, from_position_name, from_unit_name,
            replaces_decision_id, created_at,
            (effective_to IS NOT NULL AND effective_to < ${TODAY_SQL}) AS is_expired
       FROM hrm_schema.personnel_decisions
      WHERE tenant_id = $1 AND status = ANY($3::text[])
        AND (employee_id = $2 OR id IN (SELECT decision_id FROM hrm_schema.personnel_decision_members
                                         WHERE tenant_id = $1 AND employee_id = $2))`,
    [tenantId, employeeId, statuses],
  );
  const lanes = buildLanes(decisions.rows.map(chainRowOf));
  const contracts = await db.query(
    `SELECT id, contract_code, contract_type, effective_from, effective_to, terminated_on, note
       FROM hrm_schema.employment_contracts
      WHERE tenant_id = $1 AND employee_id = $2 AND deleted_at IS NULL AND status <> 'DRAFT'`,
    [tenantId, employeeId],
  );
  const events: HrmCareerEvent[] = [
    ...decisions.rows.map((r): HrmCareerEvent => {
      const inLane = r.decision_type === 'CONCURRENT' || r.decision_type === 'REVOKE';
      return {
        id: r.id,
        source: 'DECISION',
        kind: r.decision_type,
        title: DECISION_TITLES[r.decision_type as string] ?? 'Quyết định nhân sự',
        effectiveDate: isoDate(r.effective_date),
        endDate: null,
        positionName: r.to_position_name ?? r.from_position_name ?? null,
        unitName: r.to_unit_name ?? r.from_unit_name ?? null,
        reference: r.decision_no,
        note: r.reason ?? null,
        laneId: inLane ? lanes.laneOf(r.id) : null,
        replacesId: inLane ? (lanes.parent.get(r.id) ?? null) : null,
        status: r.status,
        issueDate: optionalIsoDate(r.issue_date),
        effectiveTo: optionalIsoDate(r.effective_to),
        pending: CAREER_PENDING_STATUSES.includes(r.status),
        expired: r.is_expired === true,
      };
    }),
    ...contracts.rows.map((r): HrmCareerEvent => ({
      id: r.id,
      source: 'CONTRACT',
      kind: r.contract_type,
      title: CONTRACT_TITLES[r.contract_type as string] ?? 'Hợp đồng lao động',
      effectiveDate: isoDate(r.effective_from),
      endDate: r.terminated_on ? isoDate(r.terminated_on) : r.effective_to ? isoDate(r.effective_to) : null,
      positionName: null,
      unitName: null,
      reference: r.contract_code,
      note: r.note ?? null,
    })),
    ...(options.includeSalary ? await salaryCareerEvents(db, tenantId, employeeId) : []),
  ];
  return events.sort(
    (a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || a.source.localeCompare(b.source),
  );
}

/** Mốc thay đổi lương lấy từ hồ sơ lương (nguồn lương duy nhất), bỏ bản đã huỷ. */
async function salaryCareerEvents(
  db: Queryable,
  tenantId: string,
  employeeId: string,
): Promise<HrmCareerEvent[]> {
  const result = await db.query(
    `SELECT id, effective_from, effective_to, base_salary, salary_type, change_reason,
            (effective_from > ${TODAY_SQL}) AS is_future
       FROM hrm_schema.employee_salary_profiles
      WHERE tenant_id = $1 AND employee_id = $2 AND status <> 'CANCELLED'`,
    [tenantId, employeeId],
  );
  return result.rows.map((r): HrmCareerEvent => ({
    id: r.id,
    source: 'SALARY',
    kind: 'SALARY',
    title: 'Thay đổi lương',
    effectiveDate: isoDate(r.effective_from),
    endDate: optionalIsoDate(r.effective_to),
    positionName: null,
    unitName: null,
    reference: null,
    note: r.change_reason ?? null,
    pending: r.is_future === true,
    baseSalary: num(r.base_salary),
    salaryType: r.salary_type ?? null,
  }));
}

/**
 * Kiêm nhiệm đang giữ của nhân viên: kiêm nhiệm cuối mỗi nhánh chưa bị bãi nhiệm. `excludeDecisionId` bỏ qua
 * một quyết định (đang sửa) để kiêm nhiệm nó nối tiếp vẫn chọn lại được.
 */
export async function listOpenConcurrent(
  db: Queryable,
  tenantId: string,
  employeeId: string,
  excludeDecisionId?: string,
): Promise<HrmOpenConcurrentPosition[]> {
  requireUuid(employeeId, 'Nhân viên');
  const result = await db.query(
    `SELECT id, decision_no, decision_type, effective_date, to_position_node_id, to_position_name, to_unit_name,
            replaces_decision_id, created_at
       FROM hrm_schema.personnel_decisions
      WHERE tenant_id = $1 AND employee_id = $2 AND status = 'RECORDED'
        AND decision_type IN ('CONCURRENT','REVOKE') AND ($3::uuid IS NULL OR id <> $3)`,
    [tenantId, employeeId, excludeDecisionId ?? null],
  );
  const lanes = buildLanes(result.rows.map(chainRowOf));
  return result.rows
    .filter(
      (r) =>
        r.decision_type === 'CONCURRENT' && !lanes.hasChild.has(r.id) && !lanes.endedLanes.has(lanes.laneOf(r.id)),
    )
    .sort((a, b) => isoDate(b.effective_date).localeCompare(isoDate(a.effective_date)))
    .map((r) => ({
      decisionId: r.id,
      decisionNo: r.decision_no,
      positionNodeId: r.to_position_node_id ?? null,
      positionName: r.to_position_name ?? null,
      unitName: r.to_unit_name ?? null,
      effectiveDate: isoDate(r.effective_date),
    }));
}

/**
 * Kiểm tra và hoàn thiện liên kết "nối tiếp kiêm nhiệm": chỉ Kiêm nhiệm / Bãi nhiệm ghi nhận mới được nối, đích
 * phải là kiêm nhiệm của cùng nhân viên, chưa có quyết định nối tiếp nào khác. Bãi nhiệm lấy chức danh từ đích.
 */
async function resolveChain(
  db: PoolClient,
  tenantId: string,
  input: DecisionInput,
  selfId: string | undefined,
  record: boolean,
): Promise<DecisionInput> {
  if (!input.replacesDecisionId) return input;
  if (!record || (input.decisionType !== 'CONCURRENT' && input.decisionType !== 'REVOKE'))
    throw new BadRequestException('Chỉ quyết định Kiêm nhiệm hoặc Bãi nhiệm mới nối tiếp được một kiêm nhiệm.');
  if (input.replacesDecisionId === selfId)
    throw new BadRequestException('Quyết định không thể nối tiếp chính nó.');
  const target = (
    await db.query(
      `SELECT id, employee_id, decision_type, status, effective_date, to_position_node_id
         FROM hrm_schema.personnel_decisions WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, input.replacesDecisionId],
    )
  ).rows[0];
  if (
    !target ||
    target.employee_id !== input.employeeId ||
    target.decision_type !== 'CONCURRENT' ||
    target.status !== 'RECORDED'
  )
    throw new BadRequestException('Kiêm nhiệm nối tiếp không hợp lệ.');
  if (input.effectiveDate < isoDate(target.effective_date))
    throw new BadRequestException('Ngày hiệu lực không được trước ngày của kiêm nhiệm được nối tiếp.');
  const open = await listOpenConcurrent(db, tenantId, input.employeeId, selfId);
  if (!open.some((o) => o.decisionId === target.id))
    throw new ConflictException({
      code: 'HRM_CONCURRENT_ALREADY_CHAINED',
      message: 'Kiêm nhiệm này đã có quyết định nối tiếp hoặc đã bị bãi nhiệm.',
    });
  return input.decisionType === 'REVOKE'
    ? { ...input, toPositionNodeId: target.to_position_node_id ?? input.toPositionNodeId }
    : input;
}

// ---------------------------------------------------------------------------
// Dữ liệu tham chiếu
// ---------------------------------------------------------------------------

interface EmployeeRow {
  id: string;
  user_id: string | null;
  full_name: string;
  employment_status: string;
}

async function employeeRow(
  db: Queryable,
  tenantId: string,
  employeeId: string,
): Promise<EmployeeRow> {
  const result = await db.query(
    `SELECT e.id, e.user_id, e.full_name, ep.employment_status
       FROM core_schema.employees e
       JOIN hrm_schema.employee_profiles ep ON ep.employee_id = e.id AND ep.tenant_id = e.tenant_id
      WHERE e.tenant_id = $1 AND e.id = $2 AND e.deleted_at IS NULL AND ep.deleted_at IS NULL`,
    [tenantId, employeeId],
  );
  if (!result.rows[0]) throw new NotFoundException('Không tìm thấy hồ sơ nhân viên');
  return result.rows[0] as EmployeeRow;
}

async function positionInfo(
  db: Queryable,
  nodeId: string,
): Promise<{ name: string; unitName: string | null }> {
  const result = await db.query(
    `SELECT n.name, COALESCE(n.category, t.category) AS category, unit.name AS unit_name
       FROM core_schema.organization_nodes n
       LEFT JOIN core_schema.organization_node_types t ON t.id = n.node_type_id
       LEFT JOIN core_schema.organization_nodes unit ON unit.id = n.parent_id AND unit.deleted_at IS NULL
      WHERE n.id = $1 AND n.deleted_at IS NULL`,
    [nodeId],
  );
  const row = result.rows[0];
  if (!row || row.category !== 'position')
    throw new BadRequestException('Chức danh được chọn không tồn tại trên sơ đồ tổ chức');
  return { name: row.name, unitName: row.unit_name ?? null };
}

async function currentPosition(
  db: Queryable,
  userId: string | null,
): Promise<{ nodeId: string; name: string; unitName: string | null } | null> {
  if (!userId) return null;
  const result = await db.query(
    `SELECT pos.id AS node_id, pos.name, unit.name AS unit_name
       FROM (SELECT $1::uuid AS user_id) u
       ${PRIMARY_POSITION_LATERAL.replace('%USER%', 'u.user_id')}
      WHERE pos.id IS NOT NULL`,
    [userId],
  );
  const row = result.rows[0];
  return row ? { nodeId: row.node_id, name: row.name, unitName: row.unit_name ?? null } : null;
}

async function currentSalary(db: Queryable, tenantId: string, employeeId: string) {
  const result = await db.query(
    `SELECT base_salary
       FROM hrm_schema.employee_salary_profiles
      WHERE tenant_id = $1 AND employee_id = $2 AND status <> 'CANCELLED'
        AND effective_from <= ${TODAY_SQL} AND (effective_to IS NULL OR effective_to >= ${TODAY_SQL})
      ORDER BY effective_from DESC LIMIT 1`,
    [tenantId, employeeId],
  );
  return result.rows[0] as Row | undefined;
}

// ---------------------------------------------------------------------------
// Quản lý trực tiếp
// ---------------------------------------------------------------------------

export async function loadReportingOverview(
  db: Queryable,
  tenantId: string,
  employeeId: string,
): Promise<HrmReportingOverview> {
  requireUuid(employeeId, 'Nhân viên');
  const resolved = await loadDirectManagerRef(db, tenantId, employeeId);
  return {
    manager: resolved
      ? {
          employeeId: resolved.employeeId,
          name: resolved.name,
          code: resolved.code ?? null,
          title: resolved.title,
          email: resolved.email,
          source: resolved.source ?? 'CORE_POSITION',
        }
      : null,
  };
}

/** Người quản lý trực tiếp hiện tại kèm mã nhân viên (dùng cho màn hình cách duyệt đơn). */
export interface HrmDirectManagerRef {
  employeeId: string;
  name: string;
  title: string | null;
  email: string | null;
  /** Mã nhân viên của người quản lý (nếu có hồ sơ HRM). */
  code?: string | null;
  source?: 'CORE_POSITION' | 'CHIEF_FALLBACK';
}

/** Người quản lý trực tiếp hiện tại để hiển thị trên hồ sơ (tên, chức danh, email). */
export async function loadDirectManager(
  db: Queryable,
  tenantId: string,
  employeeId: string,
): Promise<{ name: string; title: string | null; email: string | null } | null> {
  const manager = await loadDirectManagerRef(db, tenantId, employeeId);
  return manager
    ? { name: manager.name, title: manager.title, email: manager.email }
    : null;
}

/**
 * Quản lý trực tiếp theo sơ đồ tổ chức của Core: lấy chức danh đang giữ của nhân viên (chức danh chính, không có thì
 * chức danh sớm nhất), đi theo "Báo cáo cho" (ô ghi đè trên phân công thắng giá trị của chức danh) rồi lấy người đang
 * giữ chức danh đó. Chức danh trống hoặc người giữ đã nghỉ việc/là chính nhân viên thì leo tiếp lên cấp trên.
 * Trả null khi chưa khai báo "Báo cáo cho" hoặc không có ai giữ các chức danh phía trên.
 */
async function managerFromCorePositions(
  db: Queryable,
  tenantId: string,
  employeeId: string,
): Promise<HrmDirectManagerRef | null> {
  const column = await schemaReady(
    db,
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'core_schema' AND table_name = 'organization_nodes' AND column_name = 'reports_to_position_id'`,
  );
  if (!column) return null;
  const active = `a.deleted_at IS NULL AND a.status = 'active'
      AND (a.start_date IS NULL OR a.start_date <= ${TODAY_SQL})
      AND (a.end_date IS NULL OR a.end_date >= ${TODAY_SQL})`;
  const own = await db.query(
    `SELECT COALESCE(a.reports_to_position_override_id, n.reports_to_position_id) AS start_position_id
       FROM core_schema.employees e
       JOIN core_schema.organization_node_assignments a ON a.user_id = e.user_id AND ${active}
       JOIN core_schema.organization_nodes n ON n.id = a.node_id AND n.deleted_at IS NULL AND n.category = 'position'
      WHERE e.tenant_id = $1 AND e.id = $2 AND e.deleted_at IS NULL
      ORDER BY a.is_primary DESC, a.created_at LIMIT 1`,
    [tenantId, employeeId],
  );
  const start = own.rows[0]?.start_position_id as string | null | undefined;
  if (!start) return null;
  const result = await db.query(
    `WITH RECURSIVE chain AS (
       SELECT n.id, n.name, n.reports_to_position_id AS next_id, 1 AS lvl, ARRAY[n.id] AS seen
         FROM core_schema.organization_nodes n
        WHERE n.id = $3::uuid AND n.deleted_at IS NULL AND n.category = 'position'
       UNION ALL
       SELECT p.id, p.name, p.reports_to_position_id, c.lvl + 1, c.seen || p.id
         FROM chain c
         JOIN core_schema.organization_nodes p ON p.id = c.next_id AND p.deleted_at IS NULL AND p.category = 'position'
        WHERE NOT p.id = ANY(c.seen) AND c.lvl < 50
     )
     SELECT e.id AS manager_employee_id, e.full_name, e.work_email, c.name AS position_name, ep.employee_code
       FROM chain c
       JOIN core_schema.organization_node_assignments a ON a.node_id = c.id AND ${active}
       JOIN core_schema.users u ON u.id = a.user_id AND u.status = 'active' AND u.is_active = true
       JOIN core_schema.employees e ON e.user_id = a.user_id AND e.tenant_id = $1 AND e.deleted_at IS NULL AND e.id <> $2
       LEFT JOIN hrm_schema.employee_profiles ep ON ep.employee_id = e.id AND ep.tenant_id = $1 AND ep.deleted_at IS NULL
      WHERE ep.employment_status IS NULL OR ep.employment_status <> ALL($4::text[])
      ORDER BY c.lvl, a.is_primary DESC, a.created_at
      LIMIT 1`,
    [tenantId, employeeId, start, INACTIVE_EMPLOYMENT],
  );
  const row = result.rows[0];
  return row
    ? {
        employeeId: row.manager_employee_id,
        name: row.full_name,
        title: row.position_name ?? null,
        email: row.work_email ?? null,
        code: row.employee_code ?? null,
        source: 'CORE_POSITION',
      }
    : null;
}

/**
 * Như `loadDirectManager` nhưng trả thêm mã nhân viên của người quản lý.
 * Lấy theo chuỗi "Báo cáo cho" của chức danh trong sơ đồ tổ chức Core.
 * Nếu không có quản lý trực tiếp, trả về null để luồng duyệt chuyển sang chức danh dự phòng hoặc người có quyền duyệt toàn bộ.
 */
export async function loadDirectManagerRef(
  db: Queryable,
  tenantId: string,
  employeeId: string,
): Promise<HrmDirectManagerRef | null> {
  const fromCore = await managerFromCorePositions(db, tenantId, employeeId);
  if (fromCore) return fromCore;
  const chief = await loadChiefFor(db, tenantId, employeeId).catch(() => null);
  return chief
    ? {
        employeeId: chief.employeeId,
        name: chief.name,
        title: chief.title,
        email: chief.email,
        code: chief.code,
        source: 'CHIEF_FALLBACK',
      }
    : null;
}

export async function loadAppointmentContext(
  db: Queryable,
  tenantId: string,
  employeeId: string,
): Promise<HrmAppointmentContext> {
  requireUuid(employeeId, 'Nhân viên');
  const employee = await employeeRow(db, tenantId, employeeId);
  const [position, overview, salary] = await Promise.all([
    currentPosition(db, employee.user_id),
    loadReportingOverview(db, tenantId, employeeId),
    currentSalary(db, tenantId, employeeId),
  ]);
  const allowances = await loadCurrentAllowances(
    db,
    tenantId,
    employeeId,
    await todayInVietnam(db),
    salary ? Number(salary.base_salary) : null,
  );
  const manager = overview.manager
    ? {
        employeeId: overview.manager.employeeId,
        fullName: overview.manager.name,
        employeeCode: overview.manager.code,
      }
    : null;
  return {
    employeeId,
    positionNodeId: position?.nodeId ?? null,
    positionName: position?.name ?? null,
    unitName: position?.unitName ?? null,
    manager,
    salary: salary ? { baseSalary: Number(salary.base_salary) } : null,
    allowances: allowances.allowances,
    allowanceItems: allowances.items,
    hasAccount: !!employee.user_id,
  };
}

// ---------------------------------------------------------------------------
// Tạo và sửa bản nháp
// ---------------------------------------------------------------------------

interface DecisionInput {
  decisionType: DecisionType;
  employeeId: string;
  effectiveDate: string;
  reason: string;
  decisionNo: string | null;
  toPositionNodeId: string | null;
  replacesDecisionId: string | null;
  salaryChanged: boolean;
  toBaseSalary: number | null;
  attachmentId: string | null;
  issueDate: string | null;
  effectiveTo: string | null;
  salaryEffectiveDate: string | null;
  /** Khen thưởng / kỷ luật: người và số tiền (người đầu tiên = employeeId). */
  members: { employeeId: string; amount: number | null }[];
  decisionForm: string | null;
  payrollMode: 'PAYROLL' | 'PAID' | null;
  /** Đổi phụ cấp: amount null = bỏ khoản. */
  allowanceChanges: { payItemId: string; amount: number | null }[];
  /** Tự sinh phụ lục hợp đồng khi áp dụng (DRAFT / SIGNED), đổi loại / thời hạn hợp đồng. */
  contractAmendment: 'DRAFT' | 'SIGNED' | null;
  amendmentContractType: string | null;
  amendmentEffectiveTo: string | null;
}

const optionalDate = (value: unknown, field: string) =>
  value === null || value === undefined || value === '' ? null : requireDate(value, field);

const optionalUuid = (value: unknown, field: string) =>
  value === null || value === undefined || value === ''
    ? null
    : requireUuid(value, field);

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T))
    throw new BadRequestException({
      code: 'HRM_INVALID_INPUT',
      message: `${field}: giá trị không hợp lệ`,
    });
  return value as T;
}

/** Các trường gán quản lý trực tiếp đã bị gỡ khỏi quyết định; từ chối rõ ràng thay vì lặng lẽ bỏ qua. */
function assertNoManagerFields(body: Record<string, unknown>) {
  const used = (key: string) => body[key] !== undefined && body[key] !== null && body[key] !== 'KEEP';
  if (['managerMode', 'toManagerEmployeeId', 'subordinateMode', 'subordinateTargetEmployeeId'].some(used))
    throw new BadRequestException({
      code: 'HRM_DECISION_MANAGER_REMOVED',
      message:
        'Quyết định nhân sự không còn gán quản lý trực tiếp hay chuyển cấp dưới. Đổi "Báo cáo cho" của chức danh ở Cấu trúc tổ chức.',
    });
}

const optionalMoney = (value: unknown, field: string): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n))
    throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: `${field}: số tiền không hợp lệ` });
  return n;
};

function normalizeMembers(value: unknown): { employeeId: string; amount: number | null }[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value))
    throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: 'Danh sách người không hợp lệ' });
  return value.map((raw) => {
    const m = (raw ?? {}) as Record<string, unknown>;
    return { employeeId: requireUuid(m['employeeId'], 'Nhân viên'), amount: optionalMoney(m['amount'], 'Số tiền') };
  });
}

function normalizeAllowances(value: unknown): { payItemId: string; amount: number | null }[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value))
    throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: 'Danh sách phụ cấp không hợp lệ' });
  return value.map((raw) => {
    const a = (raw ?? {}) as Record<string, unknown>;
    return { payItemId: requireUuid(a['payItemId'], 'Khoản phụ cấp'), amount: optionalMoney(a['amount'], 'Mức phụ cấp') };
  });
}

function normalizeInput(
  body: Partial<CreateHrmPersonnelDecisionPayload>,
  base?: DecisionInput,
): DecisionInput {
  assertNoManagerFields(body as Record<string, unknown>);
  const pick = <K extends keyof DecisionInput>(key: K, fallback: DecisionInput[K]) =>
    (body as Record<string, unknown>)[key] === undefined
      ? (base?.[key] ?? fallback)
      : ((body as Record<string, unknown>)[key] as DecisionInput[K]);
  const salaryChanged = pick('salaryChanged', false) === true;
  const rawNo = pick('decisionNo', null);
  const rawSalary = pick('toBaseSalary', null);
  const decisionType = oneOf(pick('decisionType', 'APPOINT'), DECISION_TYPES, 'Loại quyết định');
  const members = isMemberType(decisionType) ? normalizeMembers(pick('members', [])) : normalizeMembers(body.members);
  const allowanceChanges = normalizeAllowances(pick('allowanceChanges', []));
  const rawForm = pick('decisionForm', null);
  const rawMode = pick('payrollMode', null);
  const rawAmendment = pick('contractAmendment', null);
  const contractAmendment = rawAmendment ? oneOf(rawAmendment, ['DRAFT', 'SIGNED'] as const, 'Phụ lục hợp đồng') : null;
  const rawContractType = pick('amendmentContractType', null);
  return {
    contractAmendment,
    amendmentContractType: contractAmendment && rawContractType ? requireText(rawContractType, 'Loại hợp đồng mới', 100) : null,
    amendmentEffectiveTo: contractAmendment && rawContractType
      ? optionalDate(pick('amendmentEffectiveTo', null), 'Ngày hết hạn hợp đồng mới')
      : null,
    decisionType,
    // Khen thưởng / kỷ luật: người đầu tiên của danh sách là người "chính" để các màn hình cũ đọc được.
    employeeId: requireUuid(
      isMemberType(decisionType) && members[0] ? members[0].employeeId : pick('employeeId', '' as string),
      'Nhân viên',
    ),
    members,
    decisionForm: rawForm ? requireText(rawForm, 'Hình thức', 30) : null,
    payrollMode: rawMode ? oneOf(rawMode, ['PAYROLL', 'PAID'] as const, 'Cách thanh toán') : null,
    allowanceChanges,
    effectiveDate: requireDate(pick('effectiveDate', '' as string), 'Ngày hiệu lực'),
    reason: requireText(pick('reason', '' as string), 'Lý do', 2000),
    decisionNo: rawNo ? requireText(rawNo, 'Số quyết định', 50) : null,
    toPositionNodeId: optionalUuid(pick('toPositionNodeId', null), 'Chức danh'),
    salaryChanged,
    toBaseSalary: salaryChanged && rawSalary !== null && rawSalary !== undefined ? Number(rawSalary) : null,
    attachmentId: optionalUuid(pick('attachmentId', null), 'Tệp đính kèm'),
    replacesDecisionId: optionalUuid(pick('replacesDecisionId', null), 'Kiêm nhiệm nối tiếp'),
    issueDate: optionalDate(pick('issueDate', null), 'Ngày ban hành'),
    effectiveTo: optionalDate(pick('effectiveTo', null), 'Hiệu lực đến'),
    // Ngày áp dụng lương chỉ có nghĩa khi đổi lương; giữ lương thì bỏ.
    salaryEffectiveDate: salaryChanged
      ? optionalDate(pick('salaryEffectiveDate', null), 'Ngày áp dụng lương')
      : null,
  };
}

interface PreparedMember {
  employeeId: string;
  amount: number | null;
  positionName: string | null;
  unitName: string | null;
}

/** Khen thưởng / kỷ luật: khoá và kiểm từng người (theo thứ tự id để hai quyết định đồng thời không khoá chéo). */
async function prepareMembers(db: PoolClient, tenantId: string, input: DecisionInput): Promise<PreparedMember[]> {
  for (const id of [...new Set(input.members.map((m) => m.employeeId))].sort()) await lockEmployee(db, tenantId, id);
  const out: PreparedMember[] = [];
  for (const member of input.members) {
    const employee = await employeeRow(db, tenantId, member.employeeId);
    if (INACTIVE_EMPLOYMENT.includes(employee.employment_status))
      throw new BadRequestException(`${employee.full_name} đã nghỉ việc, không thể lập quyết định`);
    const position = await currentPosition(db, employee.user_id);
    out.push({
      employeeId: member.employeeId,
      amount: member.amount,
      positionName: position?.name ?? null,
      unitName: position?.unitName ?? null,
    });
  }
  return out;
}

/** Khoản phụ cấp của quyết định phải là khoản phụ cấp / thu nhập thêm; ghi kèm mức hiện tại để xem trước / sau. */
async function prepareAllowances(
  db: PoolClient,
  tenantId: string,
  input: DecisionInput,
  baseSalary: number | null,
): Promise<{ payItemId: string; fromAmount: number | null; toAmount: number | null }[]> {
  if (!input.allowanceChanges.length) return [];
  const ids = input.allowanceChanges.map((c) => c.payItemId);
  const items = await db.query(
    `SELECT id FROM hrm_schema.pay_items WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND category IN ('ALLOWANCE','EARNING')`,
    [tenantId, ids],
  );
  if (items.rowCount !== new Set(ids).size)
    throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: 'Khoản phụ cấp không hợp lệ.' });
  const current = await loadCurrentAllowances(db, tenantId, input.employeeId, await todayInVietnam(db), baseSalary);
  return input.allowanceChanges.map((c) => ({
    payItemId: c.payItemId,
    fromAmount: current.allowances.find((a) => a.payItemId === c.payItemId)?.amount ?? null,
    toAmount: c.amount === null ? null : Math.round(c.amount),
  }));
}

async function prepareDecision(
  db: PoolClient,
  tenantId: string,
  input: DecisionInput,
  excludeDecisionId?: string,
  /** Chế độ ghi nhận lịch sử: không áp dụng sang Core/lương nên bỏ các rào chắn của việc áp dụng. */
  record = false,
) {
  const errors = [
    ...decisionShapeErrors(input),
    ...decisionAmendmentErrors({
      decisionType: input.decisionType,
      record,
      contractAmendment: input.contractAmendment,
      amendmentContractType: input.amendmentContractType,
      amendmentEffectiveTo: input.amendmentEffectiveTo,
      effectiveDate: input.effectiveDate,
    }),
  ];
  if (errors.length)
    throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: errors[0], errors });
  const type = input.decisionType;

  if (record && requiresApply(type))
    throw new BadRequestException(
      isTerminationType(type)
        ? 'Quyết định chấm dứt HĐLĐ phải được duyệt để áp dụng (nghỉ việc, kết thúc chức danh và hợp đồng).'
        : 'Quyết định điều chỉnh lương phải được duyệt để áp dụng vào mức lương.',
    );
  if (record && input.payrollMode === 'PAYROLL')
    throw new BadRequestException(
      `Quyết định ${type === 'REWARD' ? 'khen thưởng cộng vào' : 'kỷ luật trừ vào'} kỳ lương phải được duyệt để áp dụng.`,
    );

  if (isMemberType(type)) {
    // Khen thưởng / kỷ luật không đổi chức danh hay lương: không chặn quyết định khác, không ghi ảnh chụp "trước".
    const members = await prepareMembers(db, tenantId, input);
    const employee = await employeeRow(db, tenantId, input.employeeId);
    return {
      employee,
      members,
      allowances: [] as Awaited<ReturnType<typeof prepareAllowances>>,
      fromPositionNodeId: null,
      fromPositionName: null,
      fromUnitName: null,
      fromManagerEmployeeId: null,
      fromSalary: undefined as Row | undefined,
      toPositionName: null,
      toUnitName: null,
    };
  }

  await lockEmployee(db, tenantId, input.employeeId);
  const employee = await employeeRow(db, tenantId, input.employeeId);
  if (INACTIVE_EMPLOYMENT.includes(employee.employment_status))
    throw new BadRequestException('Nhân viên đã nghỉ việc, không thể lập quyết định');
  // Chấm dứt HĐLĐ không cần tài khoản: chưa liên kết thì không có chức danh nào trên Core để kết thúc.
  if (!record && needsCoreAction(type) && !isTerminationType(type) && !employee.user_id)
    throw new BadRequestException({
      code: 'HRM_EMPLOYEE_NO_ACCOUNT',
      message:
        'Nhân viên chưa liên kết tài khoản nên không thể cập nhật chức danh trên sơ đồ tổ chức. Liên kết tài khoản trước.',
    });

  const open = record || !blocksOtherDecisions(type)
    ? { rows: [] as Row[] }
    : await db.query(
        `SELECT decision_no FROM hrm_schema.personnel_decisions
          WHERE tenant_id = $1 AND employee_id = $2 AND status = ANY($3::text[])
            AND ($4::uuid IS NULL OR id <> $4) AND decision_type NOT IN ('REWARD','DISCIPLINE')
          LIMIT 1`,
        [tenantId, input.employeeId, OPEN_STATUSES, excludeDecisionId ?? null],
      );
  if (open.rows[0])
    throw new ConflictException({
      code: 'HRM_DECISION_OPEN_EXISTS',
      message: `Nhân viên đang có quyết định chưa hoàn tất (${open.rows[0].decision_no}). Hoàn tất hoặc hủy quyết định đó trước.`,
    });

  const position = await currentPosition(db, employee.user_id);
  if (!record && type === 'DISMISS' && !position)
    throw new BadRequestException('Nhân viên chưa giữ chức danh nào để miễn nhiệm');
  let target: { name: string; unitName: string | null } | null = null;
  if (isRecordOnlyType(type) && !record)
    throw new BadRequestException('Bãi nhiệm chỉ ghi nhận vào lịch sử công tác.');
  if (takesPositionTarget(type)) {
    target = await positionInfo(db, input.toPositionNodeId as string);
    if (!record && isAssigningType(type) && position && position.nodeId === input.toPositionNodeId)
      throw new BadRequestException('Nhân viên đang giữ chức danh này');
  }

  // Tạo phụ lục khi áp dụng: báo ngay lúc lập nếu nhân viên chưa có hợp đồng để gắn phụ lục.
  if (input.contractAmendment && !(await activeParentContract(db, tenantId, input.employeeId, input.effectiveDate)))
    throw new BadRequestException({
      code: 'HRM_DECISION_NO_CONTRACT',
      message: 'Nhân viên chưa có hợp đồng đang hiệu lực để lập phụ lục. Bỏ chọn "Tạo phụ lục hợp đồng" hoặc lập hợp đồng trước.',
    });
  const overview = await loadReportingOverview(db, tenantId, input.employeeId);
  const salary = await currentSalary(db, tenantId, input.employeeId);
  const allowances = carriesAllowances(type)
    ? await prepareAllowances(db, tenantId, input, salary ? Number(salary.base_salary) : null)
    : [];
  return {
    employee,
    members: [] as PreparedMember[],
    allowances,
    fromPositionNodeId: position?.nodeId ?? null,
    fromPositionName: position?.name ?? null,
    fromUnitName: position?.unitName ?? null,
    fromManagerEmployeeId: overview.manager?.employeeId ?? null,
    fromSalary: salary,
    toPositionName: target?.name ?? null,
    toUnitName: target?.unitName ?? null,
  };
}

/** Ghi lại danh sách người và thay đổi phụ cấp của quyết định (xoá rồi ghi lại khi sửa nháp). */
async function saveDecisionLines(
  db: Queryable,
  tenantId: string,
  decisionId: string,
  prepared: { members: readonly PreparedMember[]; allowances: Awaited<ReturnType<typeof prepareAllowances>> },
) {
  await db.query(`DELETE FROM hrm_schema.personnel_decision_members WHERE tenant_id = $1 AND decision_id = $2`, [
    tenantId,
    decisionId,
  ]);
  await db.query(`DELETE FROM hrm_schema.personnel_decision_allowances WHERE tenant_id = $1 AND decision_id = $2`, [
    tenantId,
    decisionId,
  ]);
  for (const [index, m] of prepared.members.entries())
    await db.query(
      `INSERT INTO hrm_schema.personnel_decision_members
         (tenant_id, decision_id, employee_id, sort_order, amount, position_name, unit_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [tenantId, decisionId, m.employeeId, index, m.amount, m.positionName, m.unitName],
    );
  for (const a of prepared.allowances)
    await db.query(
      `INSERT INTO hrm_schema.personnel_decision_allowances (tenant_id, decision_id, pay_item_id, from_amount, to_amount)
       VALUES ($1,$2,$3,$4,$5)`,
      [tenantId, decisionId, a.payItemId, a.fromAmount, a.toAmount],
    );
}

async function nextNumber(db: Queryable, tenantId: string, input: Pick<DecisionInput, 'effectiveDate' | 'issueDate'>) {
  const year = decisionNumberYear(input);
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `hrm:decision-no:${tenantId}`,
  ]);
  const existing = await db.query(
    `SELECT decision_no FROM hrm_schema.personnel_decisions WHERE tenant_id = $1 AND decision_no LIKE $2`,
    [tenantId, `QDNS-${year}-%`],
  );
  return nextDecisionNumber(
    year,
    existing.rows.map((row) => row.decision_no as string),
  );
}

function translateUnique(error: unknown): never {
  if ((error as { code?: string }).code === '23505')
    throw new ConflictException({
      code: 'HRM_DECISION_NO_DUPLICATE',
      message: 'Số quyết định đã tồn tại',
    });
  throw error;
}

/**
 * Cách lưu khi tạo quyết định. Không gửi hoặc `RECORD` (như cũ): chỉ ghi lịch sử công tác. `APPLY`: bản nháp đi qua
 * luồng duyệt rồi áp dụng đúng ngày hiệu lực.
 */
export function parseDecisionMode(value: unknown): 'RECORD' | 'APPLY' {
  if (value === undefined || value === null || value === '') return 'RECORD';
  return oneOf(value, ['RECORD', 'APPLY'] as const, 'Cách lưu quyết định');
}

export async function createDecision(
  pool: Pool,
  tenantId: string,
  actorId: string,
  body: CreateHrmPersonnelDecisionPayload,
  /** `record`: chỉ ghi lịch sử công tác (RECORDED), không đi vào luồng duyệt/áp dụng. */
  record = false,
): Promise<HrmPersonnelDecision> {
  const rawInput = normalizeInput(body);
  const id = await hrmTransaction(pool, async (db) => {
    const input = await resolveChain(db, tenantId, rawInput, undefined, record);
    const prepared = await prepareDecision(db, tenantId, input, undefined, record);
    const decisionNo = input.decisionNo ?? (await nextNumber(db, tenantId, input));
    const inserted = await db
      .query(
        `INSERT INTO hrm_schema.personnel_decisions (
           tenant_id, decision_no, decision_type, employee_id, effective_date, reason,
           from_position_node_id, from_position_name, from_unit_name, from_manager_employee_id,
           from_base_salary,
           to_position_node_id, to_position_name, to_unit_name,
           salary_changed, to_base_salary,
           attachment_id, created_by, status, replaces_decision_id,
           issue_date, effective_to, salary_effective_date, decision_form, payroll_mode,
           contract_amendment, amendment_contract_type, amendment_effective_to)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)
         RETURNING id`,
        [
          tenantId, decisionNo, input.decisionType, input.employeeId, input.effectiveDate, input.reason,
          prepared.fromPositionNodeId, prepared.fromPositionName, prepared.fromUnitName, prepared.fromManagerEmployeeId,
          prepared.fromSalary?.base_salary ?? null,
          input.toPositionNodeId, prepared.toPositionName, prepared.toUnitName,
          input.salaryChanged, input.toBaseSalary,
          input.attachmentId, actorId, record ? 'RECORDED' : 'DRAFT', input.replacesDecisionId,
          input.issueDate, input.effectiveTo, input.salaryEffectiveDate, input.decisionForm, input.payrollMode,
          input.contractAmendment, input.amendmentContractType, input.amendmentEffectiveTo,
        ],
      )
      .catch(translateUnique);
    const newId = inserted.rows[0].id as string;
    await saveDecisionLines(db, tenantId, newId, prepared);
    await lifecycleAudit(db, tenantId, actorId, 'PERSONNEL_DECISION_CREATED', newId, {
      decisionNo,
      type: input.decisionType,
      employeeId: input.employeeId,
      effectiveDate: input.effectiveDate,
      mode: record ? 'RECORD' : 'APPLY',
    });
    return newId;
  });
  return mapDecision(await loadDecision(pool, tenantId, id));
}

function inputFromRow(row: Row): DecisionInput {
  return {
    decisionType: row.decision_type,
    employeeId: row.employee_id,
    effectiveDate: isoDate(row.effective_date),
    reason: row.reason,
    decisionNo: row.decision_no,
    toPositionNodeId: row.to_position_node_id ?? null,
    salaryChanged: row.salary_changed === true,
    toBaseSalary: num(row.to_base_salary),
    attachmentId: row.attachment_id ?? null,
    replacesDecisionId: row.replaces_decision_id ?? null,
    issueDate: optionalIsoDate(row.issue_date),
    effectiveTo: optionalIsoDate(row.effective_to),
    salaryEffectiveDate: optionalIsoDate(row.salary_effective_date),
    members: mapMembers(row.members_json).map((m) => ({ employeeId: m.employeeId, amount: m.amount })),
    decisionForm: row.decision_form ?? null,
    payrollMode: row.payroll_mode ?? null,
    allowanceChanges: mapAllowanceChanges(row.allowances_json).map((a) => ({ payItemId: a.payItemId, amount: a.toAmount })),
    contractAmendment: row.contract_amendment ?? null,
    amendmentContractType: row.amendment_contract_type ?? null,
    amendmentEffectiveTo: optionalIsoDate(row.amendment_effective_to),
  };
}

export async function updateDraft(
  pool: Pool,
  tenantId: string,
  actorId: string,
  id: string,
  body: UpdateHrmPersonnelDecisionPayload,
): Promise<HrmPersonnelDecision> {
  await hrmTransaction(pool, async (db) => {
    const row = await loadDecision(db, tenantId, id, true);
    const record = row.status === 'RECORDED';
    if (row.status !== 'DRAFT' && !record)
      throw new ConflictException('Chỉ sửa được quyết định ở trạng thái nháp hoặc đã ghi nhận');
    if (Number(row.version) !== Number(body.version))
      throw new ConflictException({
        code: 'HRM_STALE_VERSION',
        message: 'Quyết định đã được người khác thay đổi. Tải lại trước khi lưu.',
      });
    const input = await resolveChain(
      db,
      tenantId,
      normalizeInput(
        { ...(body as Partial<CreateHrmPersonnelDecisionPayload>), decisionNo: undefined },
        inputFromRow(row),
      ),
      id,
      record,
    );
    const prepared = await prepareDecision(db, tenantId, input, id, record);
    await db
      .query(
        `UPDATE hrm_schema.personnel_decisions SET
           effective_date=$3, reason=$4,
           from_position_node_id=$5, from_position_name=$6, from_unit_name=$7, from_manager_employee_id=$8,
           from_base_salary=$9,
           to_position_node_id=$10, to_position_name=$11, to_unit_name=$12,
           salary_changed=$13, to_base_salary=$14,
           attachment_id=$15, replaces_decision_id=$16,
           issue_date=$17, effective_to=$18, salary_effective_date=$19, decision_form=$20, payroll_mode=$21,
           employee_id=$22, contract_amendment=$23, amendment_contract_type=$24, amendment_effective_to=$25,
           version=version+1, updated_at=now()
         WHERE tenant_id=$1 AND id=$2`,
        [
          tenantId, id, input.effectiveDate, input.reason,
          prepared.fromPositionNodeId, prepared.fromPositionName, prepared.fromUnitName, prepared.fromManagerEmployeeId,
          prepared.fromSalary?.base_salary ?? null,
          input.toPositionNodeId, prepared.toPositionName, prepared.toUnitName,
          input.salaryChanged, input.toBaseSalary,
          input.attachmentId, input.replacesDecisionId,
          input.issueDate, input.effectiveTo, input.salaryEffectiveDate, input.decisionForm, input.payrollMode,
          input.employeeId, input.contractAmendment, input.amendmentContractType, input.amendmentEffectiveTo,
        ],
      )
      .catch(translateUnique);
    await saveDecisionLines(db, tenantId, id, prepared);
    await lifecycleAudit(db, tenantId, actorId, 'PERSONNEL_DECISION_UPDATED', id, {
      decisionNo: row.decision_no,
    });
  });
  return mapDecision(await loadDecision(pool, tenantId, id));
}

// ---------------------------------------------------------------------------
// Duyệt, từ chối, hủy
// ---------------------------------------------------------------------------

/**
 * Quyết định cũ (lập trước khi gỡ tính năng) có thể còn bước gán quản lý hoặc chuyển cấp dưới chưa áp dụng.
 * Không còn nơi ghi quan hệ báo cáo nên không duyệt/áp dụng tiếp, tránh báo "đã áp dụng" mà không đổi gì.
 */
function assertNoLegacyManagerStep(d: Row, steps: Record<string, boolean>) {
  const pendingManager = d.manager_mode !== 'KEEP' && !steps['manager'];
  const pendingSubordinates = d.subordinate_mode === 'REASSIGN' && !steps['subordinates'];
  if (pendingManager || pendingSubordinates || d.decision_type === 'CHANGE_MANAGER')
    throw new ConflictException({
      code: 'HRM_DECISION_MANAGER_REMOVED',
      message:
        'Quyết định này có bước gán quản lý trực tiếp hoặc chuyển cấp dưới, tính năng đã được gỡ. Hủy quyết định và đổi "Báo cáo cho" của chức danh ở Cấu trúc tổ chức.',
    });
}

export async function approveDecision(
  pool: Pool,
  tenantId: string,
  actorId: string,
  id: string,
  deps: { org: HrmOrgAppointmentPort },
): Promise<HrmPersonnelDecision> {
  await hrmTransaction(pool, async (db) => {
    const row = await loadDecision(db, tenantId, id, true);
    if (row.status !== 'DRAFT')
      throw new ConflictException('Chỉ duyệt được quyết định ở trạng thái nháp');
    assertNoLegacyManagerStep(row, {});
    // Người được quyết định: nhân viên chính và (khen thưởng / kỷ luật) mọi người trong danh sách.
    const subject = await db.query(
      `SELECT 1 FROM core_schema.employees
        WHERE user_id = $2
          AND (id = $1 OR id IN (SELECT employee_id FROM hrm_schema.personnel_decision_members WHERE decision_id = $3))
        LIMIT 1`,
      [row.employee_id, actorId, id],
    );
    const involved = row.created_by === actorId || Boolean(subject.rowCount);
    if (involved && !(await loadAllowSelfApproval(db, tenantId)))
      throw new ForbiddenException({
        code: SELF_APPROVAL_FORBIDDEN,
        message: 'Người lập quyết định hoặc người được bổ nhiệm không được tự duyệt quyết định.',
      });
    await db.query(
      `UPDATE hrm_schema.personnel_decisions
          SET status='APPROVED', approved_by=$3, approved_at=now(), version=version+1, updated_at=now()
        WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id, actorId],
    );
    await lifecycleAudit(db, tenantId, actorId, 'PERSONNEL_DECISION_APPROVED', id, {
      decisionNo: row.decision_no,
    });
  });
  return applyDecision(pool, tenantId, id, deps);
}

/**
 * Gán chức danh nhanh từ Drawer "Sửa" của hồ sơ nhân sự: tạo một quyết định APPOINT rồi tự áp dụng ngay bởi
 * chính người thao tác, không qua `approveDecision` nên không bị chặn "không tự duyệt quyết định của mình"
 * (chắn đó dành cho quyết định đầy đủ cần người khác duyệt: thăng chức, điều chuyển, miễn nhiệm qua màn
 * Quyết định nhân sự). Vẫn đi qua mọi rào chắn của `createDecision` (đã giữ chức danh này, chưa liên kết tài
 * khoản, đang có quyết định khác dở dang...) và vẫn gọi Core qua `HrmOrgAppointmentPort` như mọi quyết định
 * khác — không ghi trực tiếp `core_schema`. Controller phải tự kiểm tra người gọi có cả hai quyền
 * `hrm.appointment.manage` và `hrm.appointment.approve` trước khi gọi hàm này.
 */
export async function quickAssignPosition(
  pool: Pool,
  tenantId: string,
  actorId: string,
  input: {
    employeeId: string;
    toPositionNodeId: string;
    reason: string;
    effectiveDate?: string;
    /** REPLACE (mặc định): thay chức danh chính (Bổ nhiệm). CONCURRENT: giữ chức danh cũ, thêm chức danh kiêm nhiệm. */
    mode?: 'REPLACE' | 'CONCURRENT';
  },
  deps: { org: HrmOrgAppointmentPort },
): Promise<HrmPersonnelDecision> {
  const effectiveDate = input.effectiveDate ?? (await todayInVietnam(pool));
  const created = await createDecision(pool, tenantId, actorId, {
    decisionType: input.mode === 'CONCURRENT' ? 'CONCURRENT' : 'APPOINT',
    employeeId: input.employeeId,
    toPositionNodeId: input.toPositionNodeId,
    effectiveDate,
    reason: input.reason,
  } as CreateHrmPersonnelDecisionPayload);
  await hrmTransaction(pool, async (db) => {
    await db.query(
      `UPDATE hrm_schema.personnel_decisions
          SET status='APPROVED', approved_by=$3, approved_at=now(), version=version+1, updated_at=now()
        WHERE tenant_id=$1 AND id=$2`,
      [tenantId, created.id, actorId],
    );
    await lifecycleAudit(db, tenantId, actorId, 'PERSONNEL_DECISION_SELF_APPLIED', created.id, {
      decisionNo: created.decisionNo,
      note: 'Gán chức danh nhanh từ hồ sơ nhân sự: tự áp dụng, không qua người duyệt khác',
    });
  });
  return applyDecision(pool, tenantId, created.id, deps);
}

export async function rejectDecision(
  pool: Pool,
  tenantId: string,
  actorId: string,
  id: string,
  reason: unknown,
): Promise<HrmPersonnelDecision> {
  const text = requireText(reason, 'Lý do từ chối', 1000);
  await hrmTransaction(pool, async (db) => {
    const row = await loadDecision(db, tenantId, id, true);
    if (row.status !== 'DRAFT')
      throw new ConflictException('Chỉ từ chối được quyết định ở trạng thái nháp');
    await db.query(
      `UPDATE hrm_schema.personnel_decisions
          SET status='REJECTED', rejected_reason=$3, version=version+1, updated_at=now()
        WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id, text],
    );
    await lifecycleAudit(db, tenantId, actorId, 'PERSONNEL_DECISION_REJECTED', id, {
      decisionNo: row.decision_no,
      reason: text,
    });
  });
  return mapDecision(await loadDecision(pool, tenantId, id));
}

export async function cancelDecision(
  pool: Pool,
  tenantId: string,
  actorId: string,
  id: string,
): Promise<HrmPersonnelDecision> {
  await hrmTransaction(pool, async (db) => {
    const row = await loadDecision(db, tenantId, id, true);
    // Khen thưởng / kỷ luật đã áp dụng vẫn hủy được: tiền vào lương đọc từ quyết định đã áp dụng nên hủy là gỡ khỏi kỳ lương
    // (kỳ lương đã khoá thì từ chối, kỳ đang mở quay về nháp để tính lại).
    const memberApplied = isMemberType(row.decision_type as DecisionType) && row.status === 'APPLIED';
    if (!OPEN_STATUSES.includes(row.status) && row.status !== 'RECORDED' && !memberApplied)
      throw new ConflictException('Quyết định đã hoàn tất hoặc đã đóng, không thể hủy');
    if (isMemberType(row.decision_type as DecisionType) && row.payroll_mode === 'PAYROLL' && row.applied_steps?.['payroll'])
      await assertPayrollOpenFrom(db, tenantId, isoDate(row.effective_date), {
        onlyContaining: true,
        lockedMessage: 'Kỳ lương chứa ngày hiệu lực đã chốt, không hủy được quyết định. Lập quyết định điều chỉnh ở kỳ sau.',
      });
    const successor = await db.query(
      `SELECT decision_no FROM hrm_schema.personnel_decisions
        WHERE tenant_id = $1 AND replaces_decision_id = $2 AND status = 'RECORDED' LIMIT 1`,
      [tenantId, id],
    );
    if (successor.rows[0])
      throw new ConflictException({
        code: 'HRM_DECISION_HAS_SUCCESSOR',
        message: `Quyết định đã có quyết định nối tiếp trong nhánh kiêm nhiệm (${successor.rows[0].decision_no}). Hủy quyết định đó trước.`,
      });
    if (!isMemberType(row.decision_type as DecisionType) && Object.values((row.applied_steps ?? {}) as Record<string, boolean>).some(Boolean))
      throw new ConflictException({
        code: 'HRM_DECISION_PARTIALLY_APPLIED',
        message:
          'Quyết định đã áp dụng một phần nên không thể hủy. Thử lại áp dụng để hoàn tất hoặc lập quyết định điều chỉnh.',
      });
    await db.query(
      `UPDATE hrm_schema.personnel_decisions
          SET status='CANCELLED', version=version+1, updated_at=now()
        WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id],
    );
    await lifecycleAudit(db, tenantId, actorId, 'PERSONNEL_DECISION_CANCELLED', id, {
      decisionNo: row.decision_no,
      ...(memberApplied ? { previousStatus: 'APPLIED', payrollMode: row.payroll_mode ?? null } : {}),
    });
  });
  return mapDecision(await loadDecision(pool, tenantId, id));
}

// ---------------------------------------------------------------------------
// Áp dụng
// ---------------------------------------------------------------------------

async function saveProgress(
  db: Queryable,
  tenantId: string,
  id: string,
  steps: Record<string, boolean>,
  coreAssignmentId?: string | null,
) {
  await db.query(
    `UPDATE hrm_schema.personnel_decisions
        SET applied_steps = $3::jsonb,
            core_assignment_id = COALESCE($4::uuid, core_assignment_id),
            updated_at = now()
      WHERE tenant_id = $1 AND id = $2`,
    [tenantId, id, JSON.stringify(steps), coreAssignmentId ?? null],
  );
}

/**
 * Ghi hồ sơ lương mới theo quyết định. Cùng ràng buộc với POST salary-profiles:
 * không sửa trong kỳ lương đã chốt, ngày hiệu lực phải sau hồ sơ lương đã lưu.
 * Mức mới bắt đầu từ ngày áp dụng lương của quyết định (không có thì ngày hiệu lực). Không đụng hợp đồng.
 */
async function applySalaryStep(db: PoolClient, tenantId: string, d: Row) {
  await startSalaryProfile(db, tenantId, {
    employeeId: d.employee_id as string,
    baseSalary: d.to_base_salary,
    effectiveFrom: salaryStartDate({
      effectiveDate: isoDate(d.effective_date),
      salaryEffectiveDate: optionalIsoDate(d.salary_effective_date),
    }),
    reason: `Theo ${d.decision_no}: ${d.reason}`,
    approvedBy: d.approved_by,
    createdBy: d.created_by ?? null,
    sourceDecisionId: d.id,
  });
}

/**
 * Đổi phụ cấp theo quyết định: ghi vào phụ cấp riêng của nhân viên (chính sách cá nhân của bảng "Mức lương nhân viên") thành
 * phiên bản mới từ ngày áp dụng lương, giữ các phiên bản trước nên không ghi đè quá khứ. Cùng rào chắn kỳ lương với đổi lương.
 */
async function applyAllowanceStep(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  d: Row,
  changes: readonly HrmDecisionAllowanceChange[],
) {
  const effective = salaryStartDate({
    effectiveDate: isoDate(d.effective_date),
    salaryEffectiveDate: optionalIsoDate(d.salary_effective_date),
  });
  await lockEmployee(db, tenantId, d.employee_id);
  await assertPayrollOpenFrom(db, tenantId, effective, {
    lockedMessage: 'Không đổi phụ cấp trong kỳ lương đã chốt',
  });
  await applySalaryTableAllowances(
    db,
    tenantId,
    actorId,
    d.employee_id,
    changes.map((c) => ({ payItemId: c.payItemId, amount: c.toAmount })),
    effective,
  );
}

/**
 * Áp dụng quyết định đã duyệt: Core (chức danh) → lương. Mỗi bước ghi tiến độ vào `applied_steps` nên thử lại đi tiếp từ bước
 * lỗi. Không ném lỗi nghiệp vụ: lỗi được lưu vào `apply_error` và quyết định
 * chuyển `APPLY_PENDING` để HR thấy và thử lại.
 */
export async function applyDecision(
  pool: Pool,
  tenantId: string,
  id: string,
  deps: { org: HrmOrgAppointmentPort },
): Promise<HrmPersonnelDecision> {
  const lockKey = `hrm:decision-apply:${id}`;
  const client = await pool.connect();
  try {
    const lock = await client.query(
      `SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok`,
      [lockKey],
    );
    if (!lock.rows[0].ok)
      throw new ConflictException({
        code: 'HRM_DECISION_APPLY_IN_PROGRESS',
        message: 'Quyết định đang được áp dụng, thử lại sau ít giây',
      });
    try {
      return await runApply(pool, tenantId, id, deps);
    } finally {
      await client.query(`SELECT pg_advisory_unlock(hashtextextended($1, 0))`, [lockKey]);
    }
  } finally {
    client.release();
  }
}

async function runApply(
  pool: Pool,
  tenantId: string,
  id: string,
  deps: { org: HrmOrgAppointmentPort },
): Promise<HrmPersonnelDecision> {
  const d = await loadDecision(pool, tenantId, id);
  if (!['APPROVED', 'APPLY_PENDING'].includes(d.status)) return mapDecision(d);
  // Chưa đến ngày hiệu lực: không đổi chức danh hay lương; worker áp dụng đúng ngày (applyDueDecisions).
  if (!isDecisionDue(isoDate(d.effective_date), await todayInVietnam(pool))) return mapDecision(d);

  const steps: Record<string, boolean> = { ...(d.applied_steps ?? {}) };
  await pool.query(
    `UPDATE hrm_schema.personnel_decisions SET apply_attempts = apply_attempts + 1 WHERE tenant_id = $1 AND id = $2`,
    [tenantId, id],
  );
  const type = d.decision_type as DecisionType;
  try {
    assertNoLegacyManagerStep(d, steps);
    const actor = (d.approved_by ?? d.created_by ?? id) as string;
    const note = `Theo ${d.decision_no}: ${d.reason}`;
    if (isTerminationType(type) && !steps['core']) {
      // Chấm dứt HĐLĐ: kết thúc mọi chức danh đang giữ trên Core (chưa liên kết tài khoản thì không có gì để kết thúc).
      const employee = await employeeRow(pool, tenantId, d.employee_id);
      if (employee.user_id) {
        const active = await pool.query(
          `SELECT node_id FROM core_schema.organization_node_assignments
            WHERE user_id = $1 AND deleted_at IS NULL AND status = 'active'
              AND (end_date IS NULL OR end_date >= $2::date)
            ORDER BY is_primary DESC, created_at`,
          [employee.user_id, isoDate(d.effective_date)],
        );
        for (const row of active.rows)
          await deps.org.apply(tenantId, {
            decisionId: d.id,
            action: 'END',
            userId: employee.user_id,
            nodeId: row.node_id,
            effectiveDate: isoDate(d.effective_date),
            note: note.slice(0, 500),
          });
      }
      steps['core'] = true;
      await saveProgress(pool, tenantId, id, steps);
    } else if (needsCoreAction(type) && !steps['core']) {
      const employee = await employeeRow(pool, tenantId, d.employee_id);
      if (!employee.user_id)
        throw new BadRequestException('Nhân viên chưa liên kết tài khoản');
      const result = await deps.org.apply(tenantId, {
        decisionId: d.id,
        action: type === 'DISMISS' ? 'END' : 'ASSIGN',
        userId: employee.user_id,
        nodeId: type === 'DISMISS' ? d.from_position_node_id : d.to_position_node_id,
        effectiveDate: isoDate(d.effective_date),
        isPrimary: replacesPrimaryPosition(type),
        endCurrent: replacesPrimaryPosition(type),
        note: note.slice(0, 500),
      });
      steps['core'] = true;
      await saveProgress(pool, tenantId, id, steps, result.assignmentId);
    }
    if (isTerminationType(type) && !steps['contract']) {
      await hrmTransaction(pool, async (db) => {
        await terminateActiveContracts(db, tenantId, actor, d.employee_id, isoDate(d.effective_date), note.slice(0, 2000), {
          decisionId: d.id,
          decisionNo: d.decision_no,
        });
        await saveProgress(db, tenantId, id, { ...steps, contract: true });
      });
      steps['contract'] = true;
    }
    if (isTerminationType(type) && !steps['employee']) {
      await hrmTransaction(pool, async (db) => {
        const status = (
          await db.query(
            `SELECT employment_status FROM hrm_schema.employee_profiles WHERE tenant_id = $1 AND employee_id = $2`,
            [tenantId, d.employee_id],
          )
        ).rows[0]?.employment_status;
        // Đã ngừng hoạt động bằng tay trước đó thì giữ nguyên ngày ngừng cũ.
        if (!INACTIVE_EMPLOYMENT.includes(status))
          await deactivateEmployeeProfile(db, tenantId, actor, d.employee_id, {
            effectiveDate: isoDate(d.effective_date),
            reason: note.slice(0, 2000),
            today: await todayInVietnam(db),
            detail: { decisionId: d.id, decisionNo: d.decision_no },
          });
        await saveProgress(db, tenantId, id, { ...steps, employee: true });
      });
      steps['employee'] = true;
    }
    if (d.salary_changed === true && !steps['salary']) {
      await hrmTransaction(pool, async (db) => {
        await applySalaryStep(db, tenantId, d);
        await saveProgress(db, tenantId, id, { ...steps, salary: true });
      });
      steps['salary'] = true;
    }
    const allowanceChanges = mapAllowanceChanges(d.allowances_json);
    if (allowanceChanges.length && !steps['allowance']) {
      await hrmTransaction(pool, async (db) => {
        await applyAllowanceStep(db, tenantId, actor, d, allowanceChanges);
        await saveProgress(db, tenantId, id, { ...steps, allowance: true });
      });
      steps['allowance'] = true;
    }
    // Sau lương / phụ cấp: phụ lục hợp đồng ghi nhận nội dung quyết định (lương đã áp ở trên nên phụ lục không ghi lại).
    if (d.contract_amendment && !steps['amendment']) {
      await hrmTransaction(pool, async (db) => {
        const amendmentId = await createAmendmentFromDecision(db, tenantId, actor, {
          id: d.id,
          decisionNo: d.decision_no,
          decisionType: d.decision_type,
          employeeId: d.employee_id,
          effectiveDate: isoDate(d.effective_date),
          issueDate: optionalIsoDate(d.issue_date),
          reason: d.reason,
          salaryChanged: d.salary_changed === true,
          toBaseSalary: num(d.to_base_salary),
          allowanceChanges: mapAllowanceChanges(d.allowances_json),
          toPositionName: d.to_position_name ?? null,
          toUnitName: d.to_unit_name ?? null,
          contractAmendment: d.contract_amendment,
          amendmentContractType: d.amendment_contract_type ?? null,
          amendmentEffectiveTo: optionalIsoDate(d.amendment_effective_to),
        });
        await db.query(
          `UPDATE hrm_schema.personnel_decisions SET amendment_contract_id = $3 WHERE tenant_id = $1 AND id = $2`,
          [tenantId, id, amendmentId],
        );
        await saveProgress(db, tenantId, id, { ...steps, amendment: true });
      });
      steps['amendment'] = true;
    }
    await hrmTransaction(pool, async (db) => {
      // Tiền khen thưởng / kỷ luật vào kỳ lương: kiểm kỳ và đưa lần tính về nháp cùng transaction với việc chuyển APPLIED,
      // để không có lần tính nào chen giữa mà bỏ sót số tiền.
      if (isMemberType(type) && d.payroll_mode === 'PAYROLL') {
        await assertPayrollOpenFrom(db, tenantId, isoDate(d.effective_date), {
          onlyContaining: true,
          lockedMessage: 'Kỳ lương chứa ngày hiệu lực đã chốt nên không đưa được tiền vào lương. Hủy và lập quyết định với ngày hiệu lực ở kỳ sau.',
        });
        steps['payroll'] = true;
        await saveProgress(db, tenantId, id, steps);
      }
      await db.query(
        `UPDATE hrm_schema.personnel_decisions
            SET status='APPLIED', applied_at=now(), apply_error=NULL, version=version+1, updated_at=now()
          WHERE tenant_id=$1 AND id=$2`,
        [tenantId, id],
      );
      await lifecycleAudit(db, tenantId, actor, 'PERSONNEL_DECISION_APPLIED', id, {
        decisionNo: d.decision_no,
        steps,
      });
    });
  } catch (error) {
    const message =
      error instanceof HrmOrgAppointmentError || error instanceof Error
        ? (error as Error).message
        : 'Lỗi không xác định khi áp dụng quyết định';
    const detail = (error as { getResponse?: () => unknown }).getResponse?.();
    const text =
      detail && typeof detail === 'object' && 'message' in detail
        ? String((detail as { message: unknown }).message)
        : message;
    await pool.query(
      `UPDATE hrm_schema.personnel_decisions
          SET status='APPLY_PENDING', apply_error=$3, applied_steps=$4::jsonb, version=version+1, updated_at=now()
        WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id, text.slice(0, 1000), JSON.stringify(steps)],
    );
  }
  return mapDecision(await loadDecision(pool, tenantId, id));
}

/** Worker gọi mỗi ngày: áp dụng các quyết định đã duyệt đến hạn hoặc đang chờ thử lại. */
export async function applyDueDecisions(
  pool: Pool,
  tenantId: string,
  deps: { org: HrmOrgAppointmentPort },
): Promise<{ applied: number; pending: number }> {
  // Tenant chưa chạy migration 0032 thì không có gì để áp dụng.
  if (!(await schemaReady(pool, `SELECT to_regclass('hrm_schema.personnel_decisions') IS NOT NULL AS ready`))) return { applied: 0, pending: 0 };
  const due = await pool.query(
    `SELECT id FROM hrm_schema.personnel_decisions
      WHERE tenant_id = $1 AND status IN ('APPROVED','APPLY_PENDING') AND effective_date <= ${TODAY_SQL}
      ORDER BY effective_date, created_at LIMIT 100`,
    [tenantId],
  );
  let applied = 0;
  let pending = 0;
  for (const row of due.rows) {
    try {
      const result = await applyDecision(pool, tenantId, row.id, deps);
      if (result.status === 'APPLIED') applied++;
      else pending++;
    } catch {
      pending++; // đang áp dụng ở nơi khác; lượt chạy sau sẽ xử lý
    }
  }
  return { applied, pending };
}
