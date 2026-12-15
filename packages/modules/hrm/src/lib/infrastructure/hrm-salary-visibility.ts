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
  const changes = contract.amendmentChanges;
  return {
    ...contract,
    baseSalary: null,
    issuedSnapshot: null,
    // Phụ lục: vẫn cho biết có đổi lương / khoản phụ cấp nào, bỏ mọi số tiền.
    amendmentChanges: changes?.salary
      ? {
          ...changes,
          salary: {
            fromBaseSalary: null,
            baseSalary: null,
            allowances: changes.salary.allowances.map((a) => ({ ...a, fromAmount: null, toAmount: null })),
          },
        }
      : (changes ?? null),
  };
}

export function redactProfileSalary(
  profile: HrmEmployeeProfile,
): HrmEmployeeProfile {
  return {
    ...profile,
    contracts: profile.contracts?.map(redactContractSalary),
  };
}

/**
 * Bỏ lương trước và sau, tiền khen thưởng / kỷ luật và mức phụ cấp; vẫn cho biết quyết định có đổi lương, đổi khoản phụ cấp nào
 * và ai được khen thưởng / kỷ luật.
 */
export function redactDecisionSalary(
  decision: HrmPersonnelDecision,
): HrmPersonnelDecision {
  return {
    ...decision,
    fromBaseSalary: null,
    toBaseSalary: null,
    salaryEffectiveDate: null,
    totalAmount: null,
    members: decision.members?.map((m) => ({ ...m, amount: null })),
    allowanceChanges: decision.allowanceChanges?.map((a) => ({ ...a, fromAmount: null, toAmount: null })),
  };
}

/**
 * Người không xem được lương vẫn sửa được phần khác của quyết định: phần lương, phụ cấp, danh sách người kèm tiền thưởng /
 * phạt và cách thanh toán đã lưu giữ nguyên.
 */
export function keepDecisionSalary(
  body: UpdateHrmPersonnelDecisionPayload,
): UpdateHrmPersonnelDecisionPayload {
  return {
    ...body,
    salaryChanged: undefined,
    toBaseSalary: undefined,
    salaryEffectiveDate: undefined,
    members: undefined,
    payrollMode: undefined,
    allowanceChanges: undefined,
  };
}

/** Quyết định có phần tiền mà người lập phải xem được lương: đổi lương, đổi phụ cấp, tiền thưởng / phạt. */
export function decisionTouchesMoney(body: {
  readonly salaryChanged?: boolean;
  readonly allowanceChanges?: readonly unknown[] | null;
  readonly members?: readonly { readonly amount?: number | null }[] | null;
  readonly payrollMode?: string | null;
}): boolean {
  return (
    body.salaryChanged === true ||
    (Array.isArray(body.allowanceChanges) && body.allowanceChanges.length > 0) ||
    Boolean(body.payrollMode) ||
    (Array.isArray(body.members) && body.members.some((m) => m?.amount !== null && m?.amount !== undefined))
  );
}
