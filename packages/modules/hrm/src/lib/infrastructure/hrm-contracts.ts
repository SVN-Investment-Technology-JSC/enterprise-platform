import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import type {
  CreateEmploymentContractRequest,
  HrmEmploymentContract,
} from '@enterprise-platform/contracts-hrm';
import { isoDate, lockEmployee } from './hrm-time.js';
import { requireDate, requireText, requireUuid } from './hrm-validation.js';
import { lifecycleAudit, timestamp } from './hrm-lifecycle.js';

export function mapContract(row: Record<string, any>): HrmEmploymentContract {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    employeeId: row.employee_id,
    contractCode: row.contract_code,
    contractType: row.contract_type,
    signDate: row.sign_date ? isoDate(row.sign_date) : null,
    effectiveFrom: isoDate(row.effective_from),
    effectiveTo: row.effective_to ? isoDate(row.effective_to) : null,
    status: row.status,
    baseSalary: row.base_salary == null ? null : Number(row.base_salary),
    note: row.note,
    fileUrl: row.file_url,
    parentContractId: row.parent_contract_id || null,
    issuedSnapshot: row.issued_snapshot || null,
    terminatedOn: row.terminated_on ? isoDate(row.terminated_on) : null,
    terminationReason: row.termination_reason || null,
    amendmentChanges: row.amendment_changes ?? null,
    sourceDecisionId: row.source_decision_id ?? null,
    cancelledAt: row.cancelled_at ? timestamp(row.cancelled_at) : null,
    cancelReason: row.cancel_reason ?? null,
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}
export const contractColumns: Record<string, string> = {
  contractCode: 'contract_code',
  contractType: 'contract_type',
  signDate: 'sign_date',
  effectiveFrom: 'effective_from',
  effectiveTo: 'effective_to',
  baseSalary: 'base_salary',
  note: 'note',
  fileUrl: 'file_url',
};
/**
 * Đặt hoặc đổi mức lương trên hợp đồng cần `hrm.salary.manage` (hoặc hrm.manage/tenant.manage): người chỉ có quyền
 * hợp đồng/hồ sơ lập được hợp đồng nhưng không tự đặt được lương (cùng luật với việc không xem được lương).
 */
export function canSetContractSalary(
  permissions: readonly string[] | undefined,
): boolean {
  const list = permissions ?? [];
  return (
    list.includes('hrm.salary.manage') ||
    list.includes('hrm.manage') ||
    list.includes('tenant.manage')
  );
}
export function contractInput(body: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(contractColumns)
      .filter(([k]) => body[k] !== undefined)
      .map(([k, v]) => [v, body[k]]),
  );
}
export function validateContract(row: Record<string, any>) {
  requireText(row.contract_code, 'Số hợp đồng', 100);
  requireText(row.contract_type, 'Loại hợp đồng', 100);
  const from = requireDate(isoDate(row.effective_from), 'Ngày hiệu lực');
  if (
    row.effective_to &&
    requireDate(isoDate(row.effective_to), 'Ngày hết hạn') < from
  )
    throw new BadRequestException('Ngày hết hạn phải từ ngày hiệu lực');
  if (row.sign_date) requireDate(isoDate(row.sign_date), 'Ngày ký');
  if (
    row.base_salary != null &&
    ((typeof row.base_salary !== 'number' &&
      typeof row.base_salary !== 'string') ||
      !Number.isFinite(Number(row.base_salary)) ||
      Number(row.base_salary) < 0)
  )
    throw new BadRequestException('Mức lương phải là số không âm');
  if (
    row.file_url != null &&
    (typeof row.file_url !== 'string' ||
      !/^(\/[^/]|https?:\/\/)/.test(row.file_url))
  )
    throw new BadRequestException(
      'Đường dẫn chứng từ phải là đường dẫn nội bộ hoặc HTTP(S)',
    );
}
export async function insertContract(
  db: PoolClient,
  tenantId: string,
  employeeId: string,
  actorId: string,
  body: CreateEmploymentContractRequest,
  parentId?: string,
) {
  requireUuid(employeeId, 'Nhân viên');
  const targetStatus = body.status === 'DRAFT' ? 'DRAFT' : 'ACTIVE';
  const effectiveSignDate = body.signDate || body.effectiveFrom;
  const input = contractInput({
    ...body as unknown as Record<string, unknown>,
    signDate: effectiveSignDate,
  });
  validateContract(input);
  await lockEmployee(db, tenantId, employeeId);
  const result = await db.query(
    `INSERT INTO hrm_schema.employment_contracts(
      tenant_id,employee_id,contract_code,contract_type,sign_date,effective_from,effective_to,
      status,base_salary,note,file_url,created_by,issued_at,issued_by${parentId ? ',parent_contract_id' : ''}
    )
    VALUES(
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14${parentId ? ',$15' : ''}
    ) ON CONFLICT DO NOTHING RETURNING *`,
    [
      tenantId,
      employeeId,
      body.contractCode.trim(),
      body.contractType.trim(),
      effectiveSignDate,
      body.effectiveFrom,
      body.effectiveTo || null,
      targetStatus,
      body.baseSalary ?? null,
      body.note || null,
      body.fileUrl || null,
      actorId,
      targetStatus === 'ACTIVE' ? new Date() : null,
      targetStatus === 'ACTIVE' ? actorId : null,
      ...(parentId ? [parentId] : []),
    ],
  );
  if (!result.rowCount) throw new ConflictException('Số hợp đồng đã tồn tại');

  // Nếu là hợp đồng chính thức và có hiệu lực, tự động cập nhật trạng thái OFFICIAL & officialDate
  if (targetStatus === 'ACTIVE' && ['DEFINITE', 'INDEFINITE'].includes(body.contractType)) {
    await db.query(
      `UPDATE hrm_schema.employee_profiles
       SET employment_status = 'OFFICIAL',
           official_date = $3::date,
           updated_by = $4,
           updated_at = clock_timestamp()
       WHERE tenant_id = $1 AND employee_id = $2
         AND deleted_at IS NULL
         AND employment_status NOT IN ('RESIGNED', 'TERMINATED')`,
      [tenantId, employeeId, effectiveSignDate, actorId],
    );
  }

  await lifecycleAudit(
    db,
    tenantId,
    actorId,
    targetStatus === 'ACTIVE' ? 'CONTRACT_ISSUED' : 'CONTRACT_DRAFT_CREATED',
    result.rows[0].id,
    { employeeId, parentContractId: parentId || null },
  );
  return result.rows[0];
}
/** Obtain the employee lock before row locks to serialize issue/amend/terminate. */
export async function contractEmployee(
  db: PoolClient,
  tenantId: string,
  id: string,
) {
  requireUuid(id, 'Hợp đồng');
  const row = (
    await db.query(
      'SELECT employee_id FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL',
      [tenantId, id],
    )
  ).rows[0];
  if (!row) throw new NotFoundException('Không tìm thấy hợp đồng');
  await lockEmployee(db, tenantId, row.employee_id);
  return row.employee_id as string;
}

/** Hợp đồng chính thức (không gồm thử việc/phụ lục) dùng làm mốc tính phép năm. */
export const OFFICIAL_CONTRACT_TYPES = ['DEFINITE', 'INDEFINITE'];

/** Ngày ký của HĐLĐ chính thức đầu tiên đã ban hành; null nếu chưa có. */
export async function firstOfficialContractSignDate(
  db: PoolClient,
  tenantId: string,
  employeeId: string,
): Promise<string | null> {
  const result = await db.query(
    `SELECT min(sign_date) AS sign_date FROM hrm_schema.employment_contracts
     WHERE tenant_id=$1 AND employee_id=$2 AND parent_contract_id IS NULL AND deleted_at IS NULL
       AND sign_date IS NOT NULL AND contract_type = ANY($3::text[]) AND status IN ('ACTIVE','TERMINATED')`,
    [tenantId, employeeId, OFFICIAL_CONTRACT_TYPES],
  );
  return result.rows[0]?.sign_date ? isoDate(result.rows[0].sign_date) : null;
}
