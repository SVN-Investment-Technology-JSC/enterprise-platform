import { canSetContractSalary } from './hrm-contracts';

describe('canSetContractSalary', () => {
  it('chỉ người có hrm.salary.manage, hrm.manage hoặc tenant.manage đặt được lương trên hợp đồng', () => {
    expect(canSetContractSalary(['hrm.salary.manage'])).toBe(true);
    expect(canSetContractSalary(['hrm.manage'])).toBe(true);
    expect(canSetContractSalary(['tenant.manage'])).toBe(true);
    expect(canSetContractSalary(['hrm.contract.manage', 'hrm.employee.manage', 'hrm.salary.read'])).toBe(false);
    expect(canSetContractSalary(undefined)).toBe(false);
  });
});
