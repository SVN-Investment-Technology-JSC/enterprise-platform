/**
 * Tác động của quyết định nhân sự lên dữ liệu HRM ngoài bảng quyết định: kỳ lương (chặn kỳ đã chốt, đưa lần tính đang mở về
 * nháp), nghỉ việc và kết thúc hợp đồng. Dùng chung với các route thao tác tay (ngừng hoạt động nhân viên) để một luật cho
 * cả hai đường. Mọi hàm chạy trong transaction của bên gọi.
 */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { lifecycleAudit, lockLifecycleRow, updateLifecycleRow } from './hrm-lifecycle.js';
import { isoDate, lockEmployee } from './hrm-time.js';

const CLOSED_PERIOD_STATUSES = ['LOCKED', 'PAID'];
export const INACTIVE_EMPLOYMENT_STATUSES = ['RESIGNED', 'TERMINATED'];

/**
 * Kỳ lương bị ảnh hưởng bởi thay đổi có hiệu lực từ `date`: mặc định mọi kỳ kết thúc từ ngày đó trở đi (đổi lương, phụ cấp
 * kéo dài về sau); `onlyContaining` chỉ kỳ chứa đúng ngày đó (tiền thưởng / phạt một lần). Kỳ đã chốt hoặc đã trả thì từ
 * chối; lần tính chưa chốt của các kỳ còn lại quay về nháp để phải tính lại. Trả id các kỳ bị ảnh hưởng.
 */
export async function assertPayrollOpenFrom(
  db: Pick<PoolClient, 'query'>,
  tenantId: string,
  date: string,
  options: { onlyContaining?: boolean; lockedMessage?: string } = {},
): Promise<string[]> {
  const periods = await db.query(
    `SELECT id, status FROM hrm_schema.payroll_periods
      WHERE tenant_id = $1 AND to_date >= $2::date ${options.onlyContaining ? 'AND from_date <= $2::date' : ''}
      ORDER BY id FOR UPDATE`,
    [tenantId, date],
  );
  if (periods.rows.some((p) => CLOSED_PERIOD_STATUSES.includes(p.status)))
    throw new BadRequestException(options.lockedMessage ?? 'Không sửa mức lương trong kỳ lương đã chốt');
  const ids = periods.rows.map((p) => p.id as string);
  if (ids.length)
    await db.query(
      `UPDATE hrm_schema.payroll_runs SET status='DRAFT', calculated_at=NULL
        WHERE tenant_id = $1 AND payroll_period_id = ANY($2::uuid[]) AND status NOT IN ('FINALIZED','CANCELLED')`,
      [tenantId, ids],
    );
  return ids;
}

/**
 * Ngừng hoạt động nhân viên (nghỉ việc) từ ngày `effectiveDate`: trạng thái RESIGNED, ngày và lý do ngừng, ghi nhật ký
 * EMPLOYEE_DEACTIVATED. `expectedUpdatedAt` (thao tác tay) kiểm phiên bản bản ghi; quyết định chấm dứt HĐLĐ không truyền.
 * `today`: hôm nay theo cách của bên gọi (route cũ dùng ngày của máy chủ DB, quyết định dùng giờ Việt Nam).
 */
export async function deactivateEmployeeProfile(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  employeeId: string,
  input: {
    effectiveDate: string;
    reason: string;
    today: string;
    expectedUpdatedAt?: unknown;
    detail?: Record<string, unknown>;
  },
): Promise<Record<string, unknown>> {
  await lockEmployee(db, tenantId, employeeId);
  let before: { employment_status: string; join_date: unknown };
  if (input.expectedUpdatedAt !== undefined) {
    before = await lockLifecycleRow(db, 'employee_profiles', tenantId, employeeId, input.expectedUpdatedAt);
  } else {
    const found = await db.query(
      `SELECT * FROM hrm_schema.employee_profiles WHERE tenant_id=$1 AND employee_id=$2 AND deleted_at IS NULL FOR UPDATE`,
      [tenantId, employeeId],
    );
    if (!found.rows[0]) throw new NotFoundException('Không tìm thấy hồ sơ nhân viên');
    before = found.rows[0];
  }
  if (INACTIVE_EMPLOYMENT_STATUSES.includes(before.employment_status))
    throw new ConflictException('Nhân viên đã ngừng hoạt động');
  const date = input.effectiveDate;
  if (date < isoDate(before.join_date) || date > input.today)
    throw new BadRequestException('Ngày ngừng phải từ ngày vào làm đến hôm nay');
  const updated = await updateLifecycleRow(db, 'employee_profiles', tenantId, employeeId, {
    employment_status: 'RESIGNED',
    inactive_from: date,
    inactive_reason: input.reason,
    updated_by: actorId,
  });
  await lifecycleAudit(db, tenantId, actorId, 'EMPLOYEE_DEACTIVATED', employeeId, {
    effectiveDate: date,
    reason: input.reason,
    previousStatus: before.employment_status,
    ...(input.detail ?? {}),
  });
  return updated;
}

/**
 * Kết thúc mọi hợp đồng (kể cả phụ lục) đang hiệu lực của nhân viên vào ngày `date`: trạng thái TERMINATED, ngày và lý do
 * chấm dứt. Hợp đồng đã hết hạn trước ngày đó giữ nguyên. Trả số hợp đồng đã kết thúc.
 */
export async function terminateActiveContracts(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  employeeId: string,
  date: string,
  reason: string,
  detail: Record<string, unknown> = {},
): Promise<number> {
  const contracts = await db.query(
    `SELECT id, effective_from FROM hrm_schema.employment_contracts
      WHERE tenant_id = $1 AND employee_id = $2 AND status = 'ACTIVE' AND deleted_at IS NULL
        AND (effective_to IS NULL OR effective_to >= $3::date)
      ORDER BY parent_contract_id NULLS LAST, effective_from DESC
      FOR UPDATE`,
    [tenantId, employeeId, date],
  );
  for (const contract of contracts.rows) {
    const from = isoDate(contract.effective_from);
    const terminatedOn = from > date ? from : date;
    await updateLifecycleRow(db, 'employment_contracts', tenantId, contract.id, {
      status: 'TERMINATED',
      terminated_on: terminatedOn,
      termination_reason: reason,
      updated_by: actorId,
    });
    await lifecycleAudit(db, tenantId, actorId, 'CONTRACT_TERMINATED', contract.id, {
      effectiveDate: terminatedOn,
      reason,
      ...detail,
    });
  }
  return contracts.rowCount ?? 0;
}
