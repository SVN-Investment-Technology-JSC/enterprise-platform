import 'reflect-metadata';
import { HRM_ROLE_TEMPLATES, expandTenantActions } from '@enterprise-platform/contracts-identity';
import type { Request } from 'express';
import * as decisions from '../infrastructure/hrm-personnel-decisions';
import { loadTeamEmployeeIds } from '../infrastructure/hrm-attendance-monitor.js';
import { HrmPersonnelDecisionController } from './hrm-personnel-decision.controller';

jest.mock('../infrastructure/hrm-context.service.js', () => ({ HrmContextService: class {} }));
jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
jest.mock('../infrastructure/hrm-attendance-monitor.js', () => ({ loadTeamEmployeeIds: jest.fn() }));
jest.mock('../infrastructure/hrm-personnel-decisions.js', () => ({
  ...jest.requireActual('../infrastructure/hrm-personnel-decisions.js'),
  listDecisions: jest.fn(),
  loadDecision: jest.fn(),
  createDecision: jest.fn(),
  updateDraft: jest.fn(),
  approveDecision: jest.fn(),
  rejectDecision: jest.fn(),
  cancelDecision: jest.fn(),
  applyDecision: jest.fn(),
  quickAssignPosition: jest.fn(),
  loadAppointmentContext: jest.fn(),
}));

const EMPLOYEE = '11111111-1111-4111-8111-111111111111';
const req = { headers: {} } as Request;

const row = {
  id: 'd1',
  decision_no: 'QDNS-2026-0001',
  decision_type: 'PROMOTE',
  status: 'RECORDED',
  employee_id: EMPLOYEE,
  effective_date: '2026-12-01',
  reason: 'Hoàn thành tốt nhiệm vụ',
  from_position_name: 'Nhân viên',
  from_salary_grade_id: 'g1',
  from_salary_step_id: 's1',
  from_base_salary: '15000000',
  to_position_name: 'Trưởng nhóm',
  manager_mode: 'KEEP',
  subordinate_mode: 'KEEP',
  salary_changed: true,
  to_salary_grade_id: 'g2',
  to_salary_step_id: 's2',
  to_salary_type: 'GROSS',
  to_base_salary: '22000000',
  version: 1,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};
const full = decisions.mapDecision(row);
const salary = {
  fromSalaryGradeId: 'g1',
  fromSalaryStepId: 's1',
  fromBaseSalary: 15_000_000,
  toSalaryGradeId: 'g2',
  toSalaryStepId: 's2',
  toSalaryType: 'GROSS',
  toBaseSalary: 22_000_000,
};
const hidden = Object.fromEntries(Object.keys(salary).map((key) => [key, null]));
const currentSalary = { salaryGradeId: 'g1', salaryStepId: 's1', salaryType: 'GROSS', baseSalary: 15_000_000 };

function controllerFor(permissions: readonly string[]) {
  const context = { pool: {}, tenantId: 't', principal: { userId: 'u1', permissions } };
  return new HrmPersonnelDecisionController({
    getContext: jest.fn(async () => context),
    has: (_context: unknown, permission: string) => permissions.includes(permission),
  } as never);
}

const template = (key: string) =>
  expandTenantActions([...(HRM_ROLE_TEMPLATES.find((role) => role.key === key)?.actions ?? [])]);

/** Mọi đường trả quyết định cho người dùng. */
const routes: Record<string, (c: HrmPersonnelDecisionController) => Promise<{ data: unknown }>> = {
  'danh sách': async (c) => ({ data: (await c.list(req)).data[0] }),
  'chi tiết': (c) => c.get(req, 'd1'),
  'tạo': (c) => c.create(req, {} as never),
  'sửa': (c) => c.update(req, 'd1', { version: 1 }),
  'duyệt': (c) => c.approve(req, 'd1'),
  'từ chối': (c) => c.reject(req, 'd1', { reason: 'Sai' }),
  'huỷ': (c) => c.cancel(req, 'd1'),
  'thử lại áp dụng': (c) => c.retryApply(req, 'd1'),
  'gán chức danh nhanh': (c) => c.quickAppoint(req, EMPLOYEE, {}),
};

beforeEach(() => {
  jest.mocked(decisions.listDecisions).mockResolvedValue([full]);
  jest.mocked(decisions.loadDecision).mockResolvedValue(row);
  for (const name of ['createDecision', 'updateDraft', 'approveDecision', 'rejectDecision', 'cancelDecision', 'applyDecision', 'quickAssignPosition'] as const)
    jest.mocked(decisions[name]).mockReset().mockResolvedValue(full);
  jest.mocked(decisions.loadAppointmentContext).mockResolvedValue({ employeeId: EMPLOYEE, positionName: 'Nhân viên', salary: currentSalary, hasAccount: true } as never);
});

describe('lương trong quyết định nhân sự chỉ trả cho người xem được lương', () => {
  const both = ['hrm.appointment.read', 'hrm.appointment.manage', 'hrm.appointment.approve'];

  it.each(Object.entries(routes))('%s: người không có hrm.salary.read không nhận số lương, ngạch, bậc', async (_name, call) => {
    const { data } = await call(controllerFor(both));
    expect(data).toMatchObject({ ...hidden, decisionNo: 'QDNS-2026-0001', toPositionName: 'Trưởng nhóm', salaryChanged: true });
  });

  it.each(Object.entries(routes))('%s: người có hrm.salary.read và quản trị HRM nhận đủ', async (_name, call) => {
    expect((await call(controllerFor([...both, 'hrm.salary.read']))).data).toMatchObject(salary);
    expect((await call(controllerFor([...both, 'hrm.manage']))).data).toMatchObject(salary);
  });

  it('hiện trạng để lập quyết định: lương hiện tại theo cùng luật', async () => {
    const seen = await controllerFor(['hrm.appointment.read', 'hrm.salary.read']).appointmentContext(req, EMPLOYEE);
    expect(seen.data.salary).toEqual(currentSalary);
    const masked = await controllerFor(['hrm.appointment.read']).appointmentContext(req, EMPLOYEE);
    expect(masked.data).toMatchObject({ positionName: 'Nhân viên', salary: null });
  });

  it('vai trò mẫu: người duyệt thấy lương để duyệt, người quản lý hồ sơ thì không', async () => {
    expect((await controllerFor(template('hr-head')).get(req, 'd1')).data).toMatchObject(salary);
    expect((await controllerFor(template('hr-profile')).get(req, 'd1')).data).toMatchObject(hidden);
  });
});

describe('sửa quyết định có phần lương', () => {
  const body = { version: 1, reason: 'Bổ sung căn cứ', salaryChanged: false, toSalaryGradeId: null, toSalaryStepId: null, toSalaryType: null, toBaseSalary: null };
  const saved = () => jest.mocked(decisions.updateDraft).mock.calls[0][4];

  it('người không xem được lương sửa phần khác; phần lương đã lưu giữ nguyên', async () => {
    await controllerFor(['hrm.appointment.manage']).update(req, 'd1', body);
    expect(JSON.parse(JSON.stringify(saved()))).toEqual({ version: 1, reason: 'Bổ sung căn cứ' });
  });

  it('người xem được lương bỏ được phần lương', async () => {
    await controllerFor(['hrm.appointment.manage', 'hrm.salary.read']).update(req, 'd1', body);
    expect(saved()).toEqual(body);
  });
});

describe('phạm vi xem quyết định nhân sự theo đơn vị (hrm.appointment.read.unit)', () => {
  const OTHER = '22222222-2222-4222-8222-222222222222';
  const ME = '33333333-3333-4333-8333-333333333333';

  function unitController(permissions: readonly string[]) {
    const context = { pool: {}, tenantId: 't', principal: { userId: 'u1', permissions } };
    return new HrmPersonnelDecisionController({
      getContext: jest.fn(async () => context),
      has: (_context: unknown, permission: string) => permissions.includes(permission),
      resolveEmployee: jest.fn(async () => ({ employeeId: ME })),
    } as never);
  }

  beforeEach(() => {
    jest.mocked(decisions.listDecisions).mockResolvedValue([full]);
    jest.mocked(decisions.loadDecision).mockResolvedValue(row as never);
    jest.mocked(loadTeamEmployeeIds).mockResolvedValue([EMPLOYEE]);
  });

  it('quản lý chỉ có quyền theo đơn vị: danh sách bị giới hạn ở chính mình và cấp dưới', async () => {
    await unitController(['hrm.appointment.read.unit']).list(req);
    expect(decisions.listDecisions).toHaveBeenCalledWith({}, 't', expect.objectContaining({ employeeIds: [ME, EMPLOYEE] }));
  });

  it('người có quyền xem toàn tenant không bị giới hạn phạm vi', async () => {
    await unitController(['hrm.appointment.read', 'hrm.appointment.read.unit']).list(req);
    const filter = jest.mocked(decisions.listDecisions).mock.calls.at(-1)?.[2] as Record<string, unknown>;
    expect(filter['employeeIds']).toBeUndefined();
  });

  it('không có quyền nào: 403, không đụng tới dữ liệu', async () => {
    jest.mocked(decisions.listDecisions).mockClear();
    await expect(unitController(['hrm.self.read']).list(req)).rejects.toMatchObject({ status: 403 });
    expect(decisions.listDecisions).not.toHaveBeenCalled();
  });

  it('chi tiết: quyết định của nhân viên thuộc cấp xem được, của người ngoài phạm vi thì 403', async () => {
    const controller = unitController(['hrm.appointment.read.unit']);
    await expect(controller.get(req, 'd1')).resolves.toBeTruthy();
    jest.mocked(decisions.loadDecision).mockResolvedValue({ ...row, employee_id: OTHER } as never);
    await expect(controller.get(req, 'd2')).rejects.toMatchObject({ status: 403 });
  });

  it('quyền theo đơn vị không cho lập, sửa hay duyệt quyết định', async () => {
    const controller = unitController(['hrm.appointment.read.unit']);
    const meta = (name: string) => Reflect.getMetadata('hrm:required-permission', HrmPersonnelDecisionController.prototype[name as keyof HrmPersonnelDecisionController]);
    expect(meta('create')).toBe('hrm.appointment.manage');
    expect(meta('update')).toBe('hrm.appointment.manage');
    expect(meta('approve')).toBe('hrm.appointment.approve');
    expect(controller).toBeTruthy();
  });

  it('vai trò mẫu Trưởng bộ phận có quyền xem theo đơn vị nhưng không có quyền toàn tenant', () => {
    const held = template('department-head');
    expect(held).toContain('hrm.appointment.read.unit');
    expect(held).not.toContain('hrm.appointment.read');
  });
});

describe('cách lưu khi tạo quyết định (mode)', () => {
  const recordFlag = () => jest.mocked(decisions.createDecision).mock.calls.at(-1)?.[4];
  const manager = ['hrm.appointment.manage'];

  it('không gửi mode: chỉ ghi nhận lịch sử như cũ', async () => {
    await controllerFor(manager).create(req, { decisionType: 'PROMOTE' } as never);
    expect(recordFlag()).toBe(true);
  });

  it('mode RECORD: chỉ ghi nhận; mode APPLY: lập bản nháp đi qua luồng duyệt và áp dụng', async () => {
    await controllerFor(manager).create(req, { mode: 'RECORD' } as never);
    expect(recordFlag()).toBe(true);
    await controllerFor(manager).create(req, { mode: 'APPLY' } as never);
    expect(recordFlag()).toBe(false);
  });

  it('mode lạ bị từ chối, không ghi gì', async () => {
    jest.mocked(decisions.createDecision).mockClear();
    await expect(controllerFor(manager).create(req, { mode: 'NOW' } as never)).rejects.toMatchObject({ status: 400 });
    expect(decisions.createDecision).not.toHaveBeenCalled();
  });

  it('APPLY có đổi lương cần quyền xem lương; giữ lương thì không cần', async () => {
    jest.mocked(decisions.createDecision).mockClear();
    await expect(
      controllerFor(manager).create(req, { mode: 'APPLY', salaryChanged: true } as never),
    ).rejects.toMatchObject({ status: 403 });
    expect(decisions.createDecision).not.toHaveBeenCalled();
    await controllerFor(manager).create(req, { mode: 'APPLY', salaryChanged: false } as never);
    expect(recordFlag()).toBe(false);
    await controllerFor([...manager, 'hrm.salary.read']).create(req, { mode: 'APPLY', salaryChanged: true } as never);
    expect(recordFlag()).toBe(false);
  });

  it('ngày áp dụng lương là dữ liệu lương: người không xem được lương nhận null', async () => {
    jest.mocked(decisions.loadDecision).mockResolvedValue({ ...row, salary_effective_date: '2027-01-01' } as never);
    expect((await controllerFor(['hrm.appointment.read']).get(req, 'd1')).data).toMatchObject({ salaryEffectiveDate: null });
    expect((await controllerFor(['hrm.appointment.read', 'hrm.salary.read']).get(req, 'd1')).data).toMatchObject({
      salaryEffectiveDate: '2027-01-01',
    });
  });
});
