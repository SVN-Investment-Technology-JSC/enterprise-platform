import { canSetContractSalary, mapContract } from './hrm-contracts';
import { canSeeEmployeeSalary, redactContractSalary } from './hrm-salary-visibility';

describe('canSetContractSalary', () => {
  it('chỉ người có hrm.salary.manage, hrm.manage hoặc tenant.manage đặt được lương trên hợp đồng', () => {
    expect(canSetContractSalary(['hrm.salary.manage'])).toBe(true);
    expect(canSetContractSalary(['hrm.manage'])).toBe(true);
    expect(canSetContractSalary(['tenant.manage'])).toBe(true);
    expect(canSetContractSalary(['hrm.contract.manage', 'hrm.employee.manage', 'hrm.salary.read'])).toBe(false);
    expect(canSetContractSalary(undefined)).toBe(false);
  });
});

describe('che tiền của phụ lục (thiếu quyền xem lương hoặc luật chức vụ thấp không xem chức vụ cao)', () => {
  const amendment = mapContract({
    id: 'a',
    tenant_id: 't',
    employee_id: 'boss',
    contract_code: 'HD/PL01',
    contract_type: 'AMENDMENT',
    effective_from: '2026-03-01',
    status: 'ACTIVE',
    base_salary: '50000000',
    parent_contract_id: 'p',
    amendment_changes: {
      kinds: ['SALARY', 'TERM'],
      salary: {
        fromBaseSalary: 40_000_000,
        baseSalary: 50_000_000,
        allowances: [{ payItemId: 'i', payItemName: 'Ăn trưa', fromAmount: 1, toAmount: 2 }],
      },
      term: { effectiveTo: '2027-01-01' },
    },
    created_at: '2026-03-01T00:00:00Z',
    updated_at: '2026-03-01T00:00:00Z',
  });
  const rank = { viewerRank: 5, hiddenEmployeeIds: new Set(['boss']) };

  it('người giữ chức vụ thấp hơn: bỏ mọi số tiền, vẫn biết có đổi lương / khoản nào', () => {
    expect(canSeeEmployeeSalary(['hrm.salary.read'], false, rank, 'boss')).toBe(false);
    const hidden = redactContractSalary(amendment);
    expect(hidden.baseSalary).toBeNull();
    expect(hidden.amendmentChanges).toEqual({
      kinds: ['SALARY', 'TERM'],
      salary: { fromBaseSalary: null, baseSalary: null, allowances: [{ payItemId: 'i', payItemName: 'Ăn trưa', fromAmount: null, toAmount: null }] },
      term: { effectiveTo: '2027-01-01' },
    });
  });

  it('người xem được lương thấy đủ', () => {
    expect(canSeeEmployeeSalary(['hrm.salary.read'], false, null, 'boss')).toBe(true);
    expect(amendment.amendmentChanges?.salary?.baseSalary).toBe(50_000_000);
  });
});
