import {
  HRM_ROLE_TEMPLATES,
  TENANT_MODULE_PRESETS,
  TENANT_PERMISSION_ACTIONS,
  expandTenantActions,
  invalidHrmTemplateActions,
} from '@enterprise-platform/contracts-identity';
import { TenantAuthorizationService, hrmTemplateId } from './tenant-authorization';

describe('HRM role templates', () => {
  it('only references valid actions, without duplicates', () => {
    expect(invalidHrmTemplateActions()).toEqual([]);
    const valid = new Set<string>(TENANT_PERMISSION_ACTIONS.map((a) => a.key));
    for (const t of HRM_ROLE_TEMPLATES) {
      expect(t.actions.length).toBeGreaterThan(0);
      expect(new Set(t.actions).size).toBe(t.actions.length);
      t.actions.forEach((a) => expect(valid.has(a)).toBe(true));
    }
    const keys = HRM_ROLE_TEMPLATES.map((t) => t.key);
    const names = HRM_ROLE_TEMPLATES.map((t) => t.name);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(names).size).toBe(names.length);
    expect(HRM_ROLE_TEMPLATES).toHaveLength(10);
  });

  it('keeps payroll duties separated', () => {
    const has = (key: string, a: string) =>
      HRM_ROLE_TEMPLATES.find((t) => t.key === key)?.actions.includes(a);
    expect(has('comp-ben', 'hrm.payroll.finalize')).toBe(false);
    expect(has('payroll-approver', 'hrm.payroll.calculate')).toBe(false);
    expect(has('payroll-accountant', 'hrm.payroll.finalize')).toBe(false);
  });

  it('bảng mức lương: nhập số cần salary.manage, cấu hình cột cần payroll.configure, xuất Excel là quyền riêng; vai trò chi trả/chốt lương không tự có', () => {
    const has = (key: string, a: string) => HRM_ROLE_TEMPLATES.find((t) => t.key === key)?.actions.includes(a);
    expect(has('comp-ben', 'hrm.salary.manage')).toBe(true);
    expect(has('comp-ben', 'hrm.payroll.configure')).toBe(true);
    expect(has('comp-ben', 'hrm.salary.export')).toBe(true);
    expect(has('hr-head', 'hrm.salary.read')).toBe(true);
    expect(has('hr-head', 'hrm.salary.export')).toBe(true);
    expect(has('hr-head', 'hrm.salary.manage')).toBe(false);
    for (const key of ['payroll-approver', 'payroll-accountant', 'timekeeper']) {
      expect(has(key, 'hrm.salary.manage')).toBe(false);
      expect(has(key, 'hrm.payroll.configure')).toBe(false);
    }
    // Phạm vi duyệt đơn không đổi: không vai trò nào ngoài chấm công viên được cấp duyệt đơn qua đợt này.
    expect(has('hr-head', 'hrm.request.approve')).toBe(false);
    expect(has('comp-ben', 'hrm.request.approve')).toBe(false);
  });

  it('generates stable distinct ids', () => {
    expect(hrmTemplateId('role', 'employee')).toBe(hrmTemplateId('role', 'employee'));
    expect(hrmTemplateId('role', 'employee')).not.toBe(hrmTemplateId('permission', 'employee'));
    expect(hrmTemplateId('role', 'employee')).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('seedHrmRoleTemplates idempotency', () => {
  it('creates once and skips on the second run', async () => {
    const existing = new Set<string>();
    const service = new TenantAuthorizationService(async () => {
      throw new Error('unused');
    });
    jest.spyOn(service, 'mutate').mockImplementation(async (_t, _a, op) =>
      op({
        query: async (sql: string, params: unknown[] = []) => {
          if (sql.includes('INSERT INTO core_schema.roles')) {
            const id = params[0] as string;
            if (existing.has(id)) return { rowCount: 0, rows: [] };
            existing.add(id);
            return { rowCount: 1, rows: [] };
          }
          return { rowCount: 1, rows: [] };
        },
      } as never),
    );
    const first = await service.seedHrmRoleTemplates('t', 'a');
    expect(first.created).toHaveLength(HRM_ROLE_TEMPLATES.length);
    const second = await service.seedHrmRoleTemplates('t', 'a');
    expect(second.created).toHaveLength(0);
    expect(second.skipped).toHaveLength(HRM_ROLE_TEMPLATES.length);
  });
});

describe('seedHrmRoleTemplates đồng bộ vai trò mẫu đã có', () => {
  /** Kho giả: roles (id), permission_actions theo permission id, và nhật ký audit. */
  function store() {
    const roles = new Set<string>();
    const actions = new Map<string, Set<string>>();
    const audits: { action: string; detail: { added: string[]; removed: string[] } }[] = [];
    const service = new TenantAuthorizationService(async () => {
      throw new Error('unused');
    });
    jest.spyOn(service as never, 'audit' as never).mockImplementation((async (_c: unknown, _a: unknown, action: string, _id: unknown, _b: unknown, detail: never) => {
      audits.push({ action, detail });
    }) as never);
    jest.spyOn(service, 'mutate').mockImplementation(async (_t, _a, op) =>
      op({
        query: async (sql: string, params: unknown[] = []) => {
          if (sql.includes('INSERT INTO core_schema.roles')) {
            const id = params[0] as string;
            if (roles.has(id)) return { rowCount: 0, rows: [] };
            roles.add(id);
            return { rowCount: 1, rows: [] };
          }
          if (sql.startsWith('INSERT INTO core_schema.permission_actions')) {
            const set = actions.get(params[0] as string) ?? new Set<string>();
            set.add(params[1] as string);
            actions.set(params[0] as string, set);
            return { rowCount: 1, rows: [] };
          }
          if (sql.startsWith('SELECT action_key FROM core_schema.permission_actions'))
            return { rows: [...(actions.get(params[0] as string) ?? [])].map((action_key) => ({ action_key })), rowCount: 1 };
          if (sql.startsWith('DELETE FROM core_schema.permission_actions')) {
            const set = actions.get(params[0] as string);
            for (const key of params[1] as string[]) set?.delete(key);
            return { rowCount: (params[1] as string[]).length, rows: [] };
          }
          if (sql.startsWith('SELECT id FROM core_schema.permissions')) return { rowCount: 1, rows: [{ id: params[0] }] };
          return { rowCount: 1, rows: [] };
        },
      } as never),
    );
    return { service, actions, audits };
  }

  it('không sync: vai trò đã có bị bỏ qua nguyên vẹn (hành vi cũ)', async () => {
    const { service, actions } = store();
    await service.seedHrmRoleTemplates('t', 'a');
    const permission = hrmTemplateId('permission', 'department-head');
    actions.get(permission)!.add('hrm.request.read'); // quyền cũ còn sót
    const again = await service.seedHrmRoleTemplates('t', 'a');
    expect(again.skipped).toHaveLength(HRM_ROLE_TEMPLATES.length);
    expect(actions.get(permission)!.has('hrm.request.read')).toBe(true);
  });

  it('sync: gỡ quyền không còn trong mẫu, thêm quyền còn thiếu, ghi nhật ký, chỉ vai trò khác mẫu', async () => {
    const { service, actions, audits } = store();
    await service.seedHrmRoleTemplates('t', 'a');
    const head = hrmTemplateId('permission', 'department-head');
    actions.get(head)!.add('hrm.request.read');
    actions.get(head)!.add('hrm.attendance.read');
    actions.get(head)!.delete('hrm.request.approve');
    const result = await service.seedHrmRoleTemplates('t', 'a', true);
    expect(result.updated).toHaveLength(1);
    expect(result.updated[0]).toMatchObject({ name: 'HRM - Trưởng bộ phận' });
    expect(result.updated[0].removed.sort()).toEqual(['hrm.attendance.read', 'hrm.request.read']);
    expect(result.updated[0].added).toEqual(['hrm.request.approve']);
    expect(result.skipped).toHaveLength(HRM_ROLE_TEMPLATES.length - 1);
    expect(actions.get(head)!.has('hrm.request.read')).toBe(false);
    expect(actions.get(head)!.has('hrm.request.approve')).toBe(true);
    expect(audits.filter((a) => a.action === 'role.template.hrm.sync')).toHaveLength(1);
  });

  it('sync lần hai khi đã khớp mẫu thì không đổi gì', async () => {
    const { service } = store();
    await service.seedHrmRoleTemplates('t', 'a');
    const result = await service.seedHrmRoleTemplates('t', 'a', true);
    expect(result.updated).toEqual([]);
    expect(result.created).toEqual([]);
  });
});

describe('Quyền hrm.self.leave (xem phép năm và quỹ nghỉ bù của chính mình)', () => {
  const action = TENANT_PERMISSION_ACTIONS.find((a) => a.key === 'hrm.self.leave');

  it('có trong danh mục, nhóm Phép và đơn, nhãn tiếng Việt, không phải quyền nâng cao', () => {
    expect(action).toMatchObject({
      group: 'Nhân sự & Công · Phép và đơn',
      label: 'Xem phép năm và quỹ nghỉ bù của chính mình',
    });
  });

  it('thuộc họ hrm.self.*: kéo theo quyền vào HRM và hrm.self.read, không kéo theo quyền toàn tenant', () => {
    const effective = expandTenantActions(['hrm.self.leave']);
    expect(effective).toEqual(expect.arrayContaining(['hrm.self.leave', 'hrm.self.read', 'hrm.read']));
    for (const wide of ['hrm.leave.read', 'hrm.comp_off.view', 'hrm.leave.manage'])
      expect(effective).not.toContain(wide);
  });

  it('quyền toàn tenant không tự cấp quyền của chính mình (hai quyền độc lập)', () => {
    for (const manager of ['hrm.leave.read', 'hrm.leave.manage', 'hrm.comp_off.view', 'hrm.comp_off.adjust'])
      expect(expandTenantActions([manager])).not.toContain('hrm.self.leave');
  });

  it('mọi vai trò mẫu HRM đều có quyền sau khi mở rộng (vì ai cũng là nhân viên), kể cả Nhân viên mặc định', () => {
    // Vai trò quản trị có hrm.manage (bao hàm mọi quyền HRM); các vai trò còn lại có quyền trực tiếp.
    for (const template of HRM_ROLE_TEMPLATES)
      expect(expandTenantActions(template.actions)).toContain('hrm.self.leave');
    expect(HRM_ROLE_TEMPLATES.find((t) => t.key === 'employee')?.actions).toContain('hrm.self.leave');
  });

  it('gói chọn nhanh "Cá nhân" có quyền; gói quản lý không tự thêm', () => {
    const preset = (id: string) => TENANT_MODULE_PRESETS.find((p) => p.id === id)?.actionKeys ?? [];
    expect(preset('hrm-self')).toContain('hrm.self.leave');
    expect(preset('hrm-manager')).not.toContain('hrm.self.leave');
  });

  it('sync vai trò mẫu: vai trò Nhân viên đã có sẽ được bổ sung quyền mới, không gỡ quyền đang có', async () => {
    const actions = new Map<string, Set<string>>();
    const roles = new Set<string>();
    const service = new TenantAuthorizationService(async () => {
      throw new Error('unused');
    });
    jest.spyOn(service as never, 'audit' as never).mockImplementation((async () => undefined) as never);
    jest.spyOn(service, 'mutate').mockImplementation(async (_t, _a, op) =>
      op({
        query: async (sql: string, params: unknown[] = []) => {
          if (sql.includes('INSERT INTO core_schema.roles')) {
            const id = params[0] as string;
            if (roles.has(id)) return { rowCount: 0, rows: [] };
            roles.add(id);
            return { rowCount: 1, rows: [] };
          }
          if (sql.startsWith('INSERT INTO core_schema.permission_actions')) {
            const set = actions.get(params[0] as string) ?? new Set<string>();
            set.add(params[1] as string);
            actions.set(params[0] as string, set);
            return { rowCount: 1, rows: [] };
          }
          if (sql.startsWith('SELECT action_key FROM core_schema.permission_actions'))
            return { rows: [...(actions.get(params[0] as string) ?? [])].map((action_key) => ({ action_key })), rowCount: 1 };
          if (sql.startsWith('SELECT id FROM core_schema.permissions')) return { rowCount: 1, rows: [{ id: params[0] }] };
          return { rowCount: 1, rows: [] };
        },
      } as never),
    );
    await service.seedHrmRoleTemplates('t', 'a');
    const employee = actions.get(hrmTemplateId('permission', 'employee'))!;
    employee.delete('hrm.self.leave'); // vai trò tạo trước khi có quyền mới
    const result = await service.seedHrmRoleTemplates('t', 'a', true);
    const updated = result.updated.find((u) => u.name === 'HRM - Nhân viên');
    expect(updated?.added).toEqual(['hrm.self.leave']);
    expect(updated?.removed).toEqual([]);
    expect(employee.has('hrm.self.leave')).toBe(true);
  });
});
