import type {
  CancelEmployeeSalaryProfileResult,
  HrmMySalary,
  HrmSalaryEntry,
  HrmSalaryOverviewAmount,
  HrmSalaryOverviewMeta,
  HrmSalaryOverviewRow,
  HrmSalaryOverviewSort,
} from '@enterprise-platform/contracts-hrm';
import { HRM_SALARY_OVERVIEW_SORTS } from '@enterprise-platform/contracts-hrm';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { lifecycleAudit } from './hrm-lifecycle.js';
import { invalidatePayrollRange } from './hrm-payroll-lifecycle.js';
import { isoDate, lockEmployee } from './hrm-time.js';

type Db = Pick<PoolClient, 'query'> | Pool;

/**
 * Mức lương theo thời gian. Hồ sơ lương (`employee_salary_profiles`) là nguồn lương duy nhất; bộ máy tính lương đọc các hồ sơ
 * ACTIVE/SUPERSEDED theo khoảng hiệu lực nên mức "hiện hành" luôn xác định theo NGÀY, không theo trạng thái ACTIVE mới nhất.
 */

/** Hồ sơ chưa huỷ áp dụng vào ngày `$day` (tham số SQL). */
const effectiveOn = (alias: string, day: string) =>
  `${alias}.status <> 'CANCELLED' AND ${alias}.effective_from <= ${day}::date AND (${alias}.effective_to IS NULL OR ${alias}.effective_to >= ${day}::date)`;

const conflict = (code: string, message: string) =>
  new ConflictException({ statusCode: 409, code, message });

/** Hôm nay theo giờ Việt Nam (YYYY-MM-DD). */
export function salaryToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
}

/** Lý do huỷ bắt buộc, 2–2000 ký tự. */
export function requireCancelReason(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length < 2 || text.length > 2000)
    throw new BadRequestException({
      statusCode: 400,
      code: 'HRM_SALARY_CANCEL_REASON_REQUIRED',
      message: 'Nhập lý do huỷ thay đổi lương (từ 2 đến 2000 ký tự).',
    });
  return text;
}

/** Ảnh chụp hồ sơ cho nhật ký (không gồm cột kỹ thuật thời gian). */
function snapshot(row: Record<string, unknown>) {
  return {
    id: row.id,
    employee_id: row.employee_id,
    base_salary: row.base_salary == null ? null : Number(row.base_salary),
    salary_type: row.salary_type,
    effective_from: row.effective_from ? isoDate(row.effective_from) : null,
    effective_to: row.effective_to ? isoDate(row.effective_to) : null,
    status: row.status,
    change_reason: row.change_reason ?? null,
  };
}

/**
 * Huỷ lần thay đổi lương mới nhất (chưa huỷ) của nhân viên: bắt buộc lý do; không huỷ được khi khoảng hiệu lực đã nằm trong kỳ
 * lương LOCKED/PAID hoặc lần tính đã chốt. Hồ sơ liền trước (bị hồ sơ này cắt ngắn) được mở lại; lần tính chưa chốt bị ảnh hưởng
 * quay về DRAFT. Chạy trong transaction của bên gọi.
 */
export async function cancelSalaryProfile(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  profileId: string,
  reasonInput: unknown,
): Promise<CancelEmployeeSalaryProfileResult> {
  const reason = requireCancelReason(reasonInput);
  const found = await db.query(
    `SELECT * FROM hrm_schema.employee_salary_profiles WHERE tenant_id=$1 AND id=$2`,
    [tenantId, profileId],
  );
  const target = found.rows[0] as Record<string, unknown> | undefined;
  if (!target)
    throw new NotFoundException({
      statusCode: 404,
      code: 'HRM_SALARY_PROFILE_NOT_FOUND',
      message: 'Không tìm thấy lần thay đổi lương này.',
    });
  const employeeId = String(target.employee_id);
  await lockEmployee(db, tenantId, employeeId);
  const rows = (
    await db.query(
      `SELECT * FROM hrm_schema.employee_salary_profiles
        WHERE tenant_id=$1 AND employee_id=$2 AND status<>'CANCELLED'
        ORDER BY effective_from DESC, created_at DESC
        FOR UPDATE`,
      [tenantId, employeeId],
    )
  ).rows as Record<string, unknown>[];
  const current = rows.find((row) => row.id === profileId);
  if (!current)
    throw conflict('HRM_SALARY_PROFILE_ALREADY_CANCELLED', 'Lần thay đổi lương này đã được huỷ trước đó.');
  if (rows[0]?.id !== profileId)
    throw conflict(
      'HRM_SALARY_PROFILE_NOT_LATEST',
      'Chỉ huỷ được lần thay đổi lương mới nhất của nhân viên. Huỷ lần mới hơn trước nếu cần.',
    );
  const from = isoDate(current.effective_from);
  const to = current.effective_to ? isoDate(current.effective_to) : null;
  const previous = rows[1];
  // Chỉ mở lại hồ sơ liền trước khi chính hồ sơ này đã cắt ngắn nó (kết thúc đúng ngày trước ngày áp dụng).
  const reopen =
    previous && previous.effective_to && isoDate(previous.effective_to) === addDays(from, -1)
      ? previous
      : undefined;
  try {
    // Mở lại hồ sơ trước làm nó áp dụng từ `from` trở đi; không mở lại thì chỉ khoảng của hồ sơ bị huỷ thay đổi.
    await invalidatePayrollRange(db, tenantId, from, reopen ? null : to);
  } catch (error) {
    if (error instanceof ConflictException)
      throw conflict(
        'HRM_SALARY_PROFILE_PAYROLL_LOCKED',
        'Mức lương này đã được dùng trong kỳ lương đã chốt nên không huỷ được. Hãy tạo thay đổi lương mới áp dụng từ kỳ sau.',
      );
    throw error;
  }
  const cancelled = (
    await db.query(
      `UPDATE hrm_schema.employee_salary_profiles
          SET status='CANCELLED', cancelled_by=$3, cancelled_at=now(), cancel_reason=$4, updated_at=now()
        WHERE tenant_id=$1 AND id=$2
        RETURNING *`,
      [tenantId, profileId, actorId, reason],
    )
  ).rows[0] as Record<string, unknown>;
  let reopened: Record<string, unknown> | null = null;
  if (reopen)
    reopened = (
      await db.query(
        `UPDATE hrm_schema.employee_salary_profiles
            SET status='ACTIVE', effective_to=NULL, updated_at=now()
          WHERE tenant_id=$1 AND id=$2
          RETURNING *`,
        [tenantId, reopen.id],
      )
    ).rows[0] as Record<string, unknown>;
  await lifecycleAudit(db, tenantId, actorId, 'SALARY_PROFILE_CANCELLED', profileId, {
    reason,
    employeeId,
    before: snapshot(current),
    after: snapshot(cancelled ?? { ...current, status: 'CANCELLED' }),
    reopened: reopen
      ? { before: snapshot(reopen), after: snapshot(reopened ?? { ...reopen, status: 'ACTIVE', effective_to: null }) }
      : null,
  });
  return { cancelledId: profileId, reopenedId: reopen ? String(reopen.id) : null };
}

/**
 * Bắt đầu mức lương mới từ `effectiveFrom` (dùng chung cho quyết định nhân sự và phụ lục hợp đồng). Cùng ràng buộc với
 * POST salary-profiles: không sửa trong kỳ lương đã chốt (lần tính chưa chốt quay về nháp), ngày áp dụng phải sau hồ sơ đã
 * lưu; hồ sơ đang mở được cắt ở ngày liền trước (SUPERSEDED) nên lịch sử không bị ghi đè. Trả id hồ sơ mới. Chạy trong
 * transaction của bên gọi.
 */
export async function startSalaryProfile(
  db: PoolClient,
  tenantId: string,
  input: {
    employeeId: string;
    baseSalary: number;
    effectiveFrom: string;
    reason: string;
    approvedBy?: string | null;
    createdBy?: string | null;
    sourceDecisionId?: string | null;
    sourceContractId?: string | null;
  },
): Promise<string> {
  const { employeeId, effectiveFrom } = input;
  await lockEmployee(db, tenantId, employeeId);
  const periods = await db.query(
    `SELECT id, status FROM hrm_schema.payroll_periods WHERE tenant_id = $1 AND to_date >= $2::date ORDER BY id FOR UPDATE`,
    [tenantId, effectiveFrom],
  );
  if (periods.rows.some((p) => ['LOCKED', 'PAID'].includes(p.status)))
    throw new BadRequestException('Không sửa mức lương trong kỳ lương đã chốt');
  await db.query(
    `UPDATE hrm_schema.payroll_runs SET status='DRAFT', calculated_at=NULL
      WHERE tenant_id = $1 AND payroll_period_id = ANY($2::uuid[]) AND status NOT IN ('FINALIZED','CANCELLED')`,
    [tenantId, periods.rows.map((p) => p.id)],
  );
  const newer = await db.query(
    `SELECT id FROM hrm_schema.employee_salary_profiles
      WHERE tenant_id = $1 AND employee_id = $2 AND effective_from >= $3::date AND status <> 'CANCELLED'`,
    [tenantId, employeeId, effectiveFrom],
  );
  if (newer.rowCount) throw new BadRequestException('Ngày hiệu lực phải sau hồ sơ lương đã lưu');
  await db.query(
    `UPDATE hrm_schema.employee_salary_profiles
        SET status='SUPERSEDED', effective_to=$3::date - 1, updated_at=now()
      WHERE tenant_id = $1 AND employee_id = $2 AND (effective_to IS NULL OR effective_to >= $3::date) AND status = 'ACTIVE'`,
    [tenantId, employeeId, effectiveFrom],
  );
  // Cột nguồn phụ lục (hrm 0113) chỉ ghi khi có, để quyết định vẫn chạy trên tenant chưa nâng cấp.
  const withContract = Boolean(input.sourceContractId);
  const inserted = await db.query(
    `INSERT INTO hrm_schema.employee_salary_profiles
       (tenant_id, employee_id, salary_type, base_salary,
        currency, change_reason, effective_from, status, approved_by, created_by, source_decision_id${withContract ? ', source_contract_id' : ''})
     VALUES ($1,$2,'GROSS',$3,'VND',$4,$5,'ACTIVE',$6,$7,$8${withContract ? ',$9' : ''})
     RETURNING id`,
    [
      tenantId,
      employeeId,
      input.baseSalary,
      input.reason.slice(0, 2000),
      effectiveFrom,
      input.approvedBy ?? null,
      input.createdBy ?? null,
      input.sourceDecisionId ?? null,
      ...(withContract ? [input.sourceContractId] : []),
    ],
  );
  return inserted.rows[0].id as string;
}

function addDays(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

function salaryEntry(row: Record<string, unknown>): HrmSalaryEntry {
  return {
    baseSalary: Number(row.base_salary),
    currency: String(row.currency || 'VND'),
    effectiveFrom: isoDate(row.effective_from),
    effectiveTo: row.effective_to ? isoDate(row.effective_to) : null,
    changeReason: (row.change_reason as string | null) ?? null,
  };
}

/**
 * Mức lương của chính nhân viên: mức áp dụng hôm nay, thay đổi sắp tới và lịch sử (bỏ hồ sơ đã huỷ). Chỉ đọc theo
 * `employeeId` đã phân giải từ tài khoản đăng nhập; không trả người tạo, người huỷ hay lý do huỷ.
 */
export async function loadMySalary(
  db: Db,
  tenantId: string,
  employeeId: string,
  today: string,
): Promise<HrmMySalary> {
  const { rows } = await db.query(
    `SELECT p.base_salary, p.salary_type, p.currency, p.effective_from, p.effective_to, p.change_reason
       FROM hrm_schema.employee_salary_profiles p
      WHERE p.tenant_id=$1 AND p.employee_id=$2 AND p.status <> 'CANCELLED'
      ORDER BY p.effective_from DESC, p.created_at DESC`,
    [tenantId, employeeId],
  );
  const history = (rows as Record<string, unknown>[]).map(salaryEntry);
  const current =
    history.find((e) => e.effectiveFrom <= today && (!e.effectiveTo || e.effectiveTo >= today)) ?? null;
  const upcoming =
    [...history].reverse().find((e) => e.effectiveFrom > today) ?? null;
  return { current, upcoming, history, asOf: today };
}

export interface SalaryOverviewQuery {
  /** null: toàn công ty; danh sách: chỉ những nhân viên này. */
  readonly employeeIds: readonly string[] | null;
  readonly search?: string;
  readonly unitId?: string;
  readonly includeInactive?: boolean;
  readonly sort?: string;
  readonly direction?: string;
  readonly page?: number;
  readonly pageSize?: number;
  readonly today: string;
}

const SORT_SQL: Record<HrmSalaryOverviewSort, string> = {
  name: 'd.full_name',
  department: 'd.department_name',
  position: 'd.position_name',
  salary: 'cur.base_salary',
  type: 'cur.salary_type',
  from: 'cur.effective_from',
  upcoming: 'nxt.effective_from',
};


function amount(prefix: string, row: Record<string, unknown>): HrmSalaryOverviewAmount | null {
  if (!row[`${prefix}_id`]) return null;
  return {
    profileId: String(row[`${prefix}_id`]),
    baseSalary: Number(row[`${prefix}_base_salary`]),
    currency: String(row[`${prefix}_currency`] || 'VND'),
    effectiveFrom: isoDate(row[`${prefix}_effective_from`]),
    effectiveTo: row[`${prefix}_effective_to`] ? isoDate(row[`${prefix}_effective_to`]) : null,
  };
}

/**
 * Danh sách nhân viên kèm mức lương đang hiệu lực hôm nay, ngày áp dụng và thay đổi sắp tới. Tìm theo tên/mã, lọc đơn vị,
 * sắp xếp và phân trang ở máy chủ. Phạm vi (`employeeIds`) do controller quyết định theo quyền.
 */
export async function listSalaryOverview(
  db: Db,
  tenantId: string,
  query: SalaryOverviewQuery,
): Promise<{ rows: HrmSalaryOverviewRow[]; meta: Omit<HrmSalaryOverviewMeta, 'scope'> }> {
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const pageSize = Math.min(500, Math.max(1, Math.floor(Number(query.pageSize) || 50)));
  const sortKey = (HRM_SALARY_OVERVIEW_SORTS as readonly string[]).includes(query.sort ?? '')
    ? (query.sort as HrmSalaryOverviewSort)
    : 'name';
  const direction = query.direction === 'desc' ? 'DESC' : 'ASC';
  const scope = query.employeeIds ? [...query.employeeIds] : null;
  const base = `d.tenant_id=$1 AND d.deleted_at IS NULL
      AND ($2::uuid[] IS NULL OR d.employee_id = ANY($2::uuid[]))
      AND ($3::boolean OR d.employment_status NOT IN ('RESIGNED','TERMINATED'))`;
  const args: unknown[] = [tenantId, scope, Boolean(query.includeInactive)];
  const search = (query.search ?? '').trim();
  const unitId = query.unitId && /^[0-9a-f-]{36}$/i.test(query.unitId) ? query.unitId : null;
  const filtered = `${base}
      AND ($4::text = '' OR d.full_name ILIKE '%'||$4||'%' OR d.employee_code ILIKE '%'||$4||'%')
      AND ($5::uuid IS NULL OR d.department_id = $5::uuid)`;
  const pick = (alias: string, where: string, order: string) => `LEFT JOIN LATERAL (
        SELECT p.id, p.base_salary, p.salary_type, p.currency, p.effective_from, p.effective_to
          FROM hrm_schema.employee_salary_profiles p
         WHERE p.tenant_id = d.tenant_id AND p.employee_id = d.employee_id AND ${where}
         ORDER BY ${order} LIMIT 1
      ) ${alias} ON true`;
  const { rows } = await db.query(
    `SELECT d.employee_id, d.employee_code, d.full_name, d.department_id, d.department_name, d.position_name,
            d.employment_status,
            cur.id AS cur_id, cur.base_salary AS cur_base_salary, cur.salary_type AS cur_salary_type,
            cur.currency AS cur_currency, cur.effective_from AS cur_effective_from, cur.effective_to AS cur_effective_to,
            nxt.id AS nxt_id, nxt.base_salary AS nxt_base_salary, nxt.salary_type AS nxt_salary_type,
            nxt.currency AS nxt_currency, nxt.effective_from AS nxt_effective_from, nxt.effective_to AS nxt_effective_to,
            count(*) OVER()::int AS total
       FROM hrm_schema.employee_directory d
       ${pick('cur', effectiveOn('p', '$6'), 'p.effective_from DESC, p.created_at DESC')}
       ${pick('nxt', `p.status <> 'CANCELLED' AND p.effective_from > $6::date`, 'p.effective_from ASC, p.created_at DESC')}
      WHERE ${filtered}
      ORDER BY ${SORT_SQL[sortKey]} ${direction} NULLS LAST, d.full_name ASC, d.employee_id ASC
      LIMIT $7 OFFSET $8`,
    [...args, search, unitId, query.today, pageSize, (page - 1) * pageSize],
  );
  const units = await db.query(
    `SELECT DISTINCT d.department_id AS id, d.department_name AS name
       FROM hrm_schema.employee_directory d
      WHERE ${base} AND d.department_id IS NOT NULL
      ORDER BY d.department_name`,
    args,
  );
  const list = rows as Record<string, unknown>[];
  return {
    rows: list.map((row) => ({
      employeeId: String(row.employee_id),
      employeeCode: (row.employee_code as string | null) ?? null,
      fullName: String(row.full_name ?? ''),
      departmentId: (row.department_id as string | null) ?? null,
      departmentName: (row.department_name as string | null) ?? null,
      positionName: (row.position_name as string | null) ?? null,
      employmentStatus: (row.employment_status as string | null) ?? null,
      current: amount('cur', row),
      upcoming: amount('nxt', row),
    })),
    meta: {
      page,
      pageSize,
      total: list.length ? Number(list[0].total) : 0,
      asOf: query.today,
      units: (units.rows as { id: string; name: string | null }[]).map((u) => ({
        id: String(u.id),
        name: u.name ?? 'Chưa đặt tên',
      })),
    },
  };
}
