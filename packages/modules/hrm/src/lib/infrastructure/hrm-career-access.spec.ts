import { expandTenantActions, HRM_ROLE_TEMPLATES } from '@enterprise-platform/contracts-identity';
import { careerIncludes, resolveCareerAccess } from './hrm-career-access';

/** Quyền hiệu lực như máy chủ tính (đã gồm quyền suy ra), cộng quản trị HRM như `HrmContextService.has`. */
function viewer(actions: readonly string[]) {
  const held = new Set(expandTenantActions([...actions]));
  return (action: string) => held.has(action) || held.has('hrm.manage') || held.has('tenant.manage');
}

async function access(
  actions: readonly string[],
  options: { isSelf?: boolean; inTeam?: boolean; wantsSalary?: boolean } = {},
) {
  const team = jest.fn(async () => options.inTeam ?? false);
  const result = await resolveCareerAccess({
    has: viewer(actions),
    isSelf: options.isSelf ?? false,
    wantsSalary: options.wantsSalary ?? true,
    inTeam: team,
  });
  return { ...result, teamCalls: team.mock.calls.length };
}

describe('quyền xem quá trình công tác', () => {
  it('toàn công ty: hrm.career.read xem được mọi nhân viên', async () => {
    expect(await access(['hrm.career.read'])).toMatchObject({ allowed: true });
  });

  it('theo đơn vị: hrm.career.read.unit chỉ xem nhân viên thuộc cấp', async () => {
    expect(await access(['hrm.career.read.unit'], { inTeam: true })).toMatchObject({ allowed: true });
    expect(await access(['hrm.career.read.unit'], { inTeam: false })).toMatchObject({ allowed: false });
  });

  it('chính mình với hrm.self.read; người khác thì không', async () => {
    expect(await access(['hrm.self.read'], { isSelf: true })).toMatchObject({ allowed: true });
    expect(await access(['hrm.self.read'], { isSelf: false, inTeam: true })).toMatchObject({ allowed: false });
  });

  it('không có quyền nào thì bị từ chối', async () => {
    expect(await access([], { inTeam: true })).toEqual({ allowed: false, salary: false, teamCalls: 0 });
  });

  it('giữ hành vi cũ: xem hồ sơ hoặc quyết định thì xem được quá trình công tác cùng phạm vi', async () => {
    expect(await access(['hrm.employee.read'])).toMatchObject({ allowed: true });
    expect(await access(['hrm.appointment.read'])).toMatchObject({ allowed: true });
    expect(await access(['hrm.appointment.read.unit'], { inTeam: true })).toMatchObject({ allowed: true });
    expect(await access(['hrm.appointment.read.unit'], { inTeam: false })).toMatchObject({ allowed: false });
    expect(await access(['hrm.manage'])).toMatchObject({ allowed: true, salary: true });
  });

  it('có quyền toàn công ty thì không cần tra sơ đồ tổ chức', async () => {
    expect((await access(['hrm.career.read'], { wantsSalary: false })).teamCalls).toBe(0);
  });
});

describe('mốc lương trong quá trình công tác', () => {
  it('người khác: cần hrm.salary.read; không có thì không trả mốc lương', async () => {
    expect(await access(['hrm.career.read'])).toMatchObject({ allowed: true, salary: false });
    expect(await access(['hrm.career.read', 'hrm.salary.read'])).toMatchObject({ allowed: true, salary: true });
  });

  it('người khác theo đơn vị: hrm.salary.read.unit chỉ với nhân viên thuộc cấp', async () => {
    expect(await access(['hrm.career.read', 'hrm.salary.read.unit'], { inTeam: true })).toMatchObject({ salary: true });
    expect(await access(['hrm.career.read', 'hrm.salary.read.unit'], { inTeam: false })).toMatchObject({
      allowed: true,
      salary: false,
    });
  });

  it('chính mình: cần hrm.self.salary; hrm.salary.read.unit không mở lương của chính mình', async () => {
    expect(await access(['hrm.self.read'], { isSelf: true })).toMatchObject({ allowed: true, salary: false });
    expect(await access(['hrm.self.read', 'hrm.self.salary'], { isSelf: true })).toMatchObject({ salary: true });
    expect(await access(['hrm.self.read', 'hrm.salary.read.unit'], { isSelf: true, inTeam: true })).toMatchObject({
      salary: false,
    });
  });

  it('không xin mốc lương thì không trả, kể cả khi có quyền', async () => {
    expect(await access(['hrm.career.read', 'hrm.salary.read'], { wantsSalary: false })).toMatchObject({
      salary: false,
    });
  });

  it('vai trò mẫu nhân viên: xem được quá trình công tác của mình, mốc lương theo hrm.self.salary', async () => {
    const employee = HRM_ROLE_TEMPLATES.find((role) => role.actions.includes('hrm.self.read'));
    expect(employee).toBeDefined();
    const actions = [...(employee?.actions ?? [])];
    expect(await access(actions, { isSelf: true })).toMatchObject({
      allowed: true,
      salary: actions.includes('hrm.self.salary'),
    });
  });
});

describe('tham số include', () => {
  it('đọc danh sách cách nhau bởi dấu phẩy, không phân biệt hoa thường', () => {
    expect(careerIncludes('pending,salary')).toEqual({ pending: true, salary: true });
    expect(careerIncludes(' SALARY ')).toEqual({ pending: false, salary: true });
    expect(careerIncludes(undefined)).toEqual({ pending: false, salary: false });
    expect(careerIncludes('')).toEqual({ pending: false, salary: false });
  });
});
