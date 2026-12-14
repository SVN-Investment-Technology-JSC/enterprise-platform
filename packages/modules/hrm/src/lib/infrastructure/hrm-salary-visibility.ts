import type {
  HrmEmployeeProfile,
  HrmEmploymentContract,
  HrmPersonnelDecision,
  HrmSalaryColumnDef,
  HrmSalaryTableRow,
  UpdateHrmPersonnelDecisionPayload,
} from '@enterprise-platform/contracts-hrm';
import type { SalaryRankFilter } from './hrm-payslip-policy.js';

/**
 * Trường liên quan lương trong payload hồ sơ nhân viên chỉ trả cho người có `hrm.salary.read`
 * (hoặc hrm.manage/tenant.manage), hoặc khi người xem là chính nhân viên đó.
 */
export function canSeeSalaryFields(
  permissions: readonly string[] | undefined,
  isSelf: boolean,
): boolean {
  if (isSelf) return true;
  const list = permissions ?? [];
  return (
    list.includes('hrm.salary.read') ||
    list.includes('hrm.manage') ||
    list.includes('tenant.manage')
  );
}

/**
 * Như `canSeeSalaryFields`, thêm luật "chức vụ thấp hơn không xem lương chức vụ cao hơn" (Thiết lập lương). Chính chủ
 * luôn xem được; `rank` null (luật tắt, người xem được miễn hoặc chưa có thứ tự) thì không giới hạn thêm.
 */
export function canSeeEmployeeSalary(
  permissions: readonly string[] | undefined,
  isSelf: boolean,
  rank: SalaryRankFilter | null,
  employeeId: string,
): boolean {
  if (isSelf) return true;
  if (rank?.hiddenEmployeeIds.has(employeeId)) return false;
  return canSeeSalaryFields(permissions, false);
}

/** Thông tin bảo hiểm (`hrm.insurance.read`, tách khỏi quyền xem lương): cơ sở đóng bảo hiểm và cột lấy từ nguồn này. */
export function canSeeInsurance(permissions: readonly string[] | undefined, isSelf: boolean): boolean {
  if (isSelf) return true;
  const list = permissions ?? [];
  return list.includes('hrm.insurance.read') || list.includes('hrm.manage') || list.includes('tenant.manage');
}

export function redactInsuranceRow(row: HrmSalaryTableRow, columns: readonly HrmSalaryColumnDef[]): HrmSalaryTableRow {
  const keys = columns.filter((c) => c.source === 'INSURANCE_BASE').map((c) => c.key);
  const values = { ...row.values };
  for (const key of keys) if (key in values) values[key] = null;
  return { ...row, insuranceBase: null, values };
}

export function redactContractSalary(
  contract: HrmEmploymentContract,
): HrmEmploymentContract {
  return { ...contract, baseSalary: null, issuedSnapshot: null };
}

export function redactProfileSalary(
  profile: HrmEmployeeProfile,
): HrmEmployeeProfile {
  return {
    ...profile,
    contracts: profile.contracts?.map(redactContractSalary),
  };
}

/** Bỏ lương trước và sau; vẫn cho biết quyết định có đổi lương. */
export function redactDecisionSalary(
  decision: HrmPersonnelDecision,
): HrmPersonnelDecision {
  return {
    ...decision,
    fromBaseSalary: null,
    toBaseSalary: null,
    salaryEffectiveDate: null,
  };
}

/** Người không xem được lương vẫn sửa được phần khác của quyết định: phần lương đã lưu giữ nguyên. */
export function keepDecisionSalary(
  body: UpdateHrmPersonnelDecisionPayload,
): UpdateHrmPersonnelDecisionPayload {
  return {
    ...body,
    salaryChanged: undefined,
    toBaseSalary: undefined,
    salaryEffectiveDate: undefined,
  };
}
