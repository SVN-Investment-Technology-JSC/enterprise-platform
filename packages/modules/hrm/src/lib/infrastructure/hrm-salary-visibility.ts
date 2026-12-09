import type {
  HrmEmployeeProfile,
  HrmEmploymentContract,
  HrmPersonnelDecision,
  UpdateHrmPersonnelDecisionPayload,
} from '@enterprise-platform/contracts-hrm';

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
    salaryGrade: null,
    contracts: profile.contracts?.map(redactContractSalary),
  };
}

/** Bỏ lương, ngạch, bậc trước và sau; vẫn cho biết quyết định có đổi lương. */
export function redactDecisionSalary(
  decision: HrmPersonnelDecision,
): HrmPersonnelDecision {
  return {
    ...decision,
    fromSalaryGradeId: null,
    fromSalaryStepId: null,
    fromBaseSalary: null,
    toSalaryGradeId: null,
    toSalaryStepId: null,
    toSalaryType: null,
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
    toSalaryGradeId: undefined,
    toSalaryStepId: undefined,
    toSalaryType: undefined,
    toBaseSalary: undefined,
    salaryEffectiveDate: undefined,
  };
}
