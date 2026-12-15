import {
  TENANT_ACTION_IMPLIES,
  TENANT_ADVANCED_ACTION_KEYS,
  TENANT_CONFIGURABLE_PERMISSION_ACTIONS,
  TENANT_MODULE_PRESETS,
  TENANT_PERMISSION_ACTIONS,
  TENANT_RETIRED_ACTION_KEYS,
  expandTenantActions,
  impliedBySelection,
  isTenantActionRetired,
  tenantActionHeld,
  tenantActionTier,
  tenantModulePermissions,
  tenantModulesForActions,
} from '@enterprise-platform/contracts-identity';

describe('luật manage bao hàm quyền hẹp', () => {
  const catalog = new Set<string>(TENANT_PERMISSION_ACTIONS.map((a) => a.key));

  it('mọi action trong bảng bao hàm đều có trong catalog', () => {
    for (const [manager, implied] of Object.entries(TENANT_ACTION_IMPLIES)) {
      expect(catalog.has(manager)).toBe(true);
      for (const key of implied) expect(catalog.has(key)).toBe(true);
    }
  });

  it('expandTenantActions và tenantActionHeld cho cùng kết quả', () => {
    for (const [manager, implied] of Object.entries(TENANT_ACTION_IMPLIES)) {
      const effective = expandTenantActions([manager]);
      for (const key of implied) {
        expect(effective).toContain(key);
        expect(tenantActionHeld([manager], key)).toBe(true);
      }
    }
  });

  it('workspace.manage không kéo theo quyền xóa tài liệu', () => {
    expect(expandTenantActions(['workspace.manage'])).not.toContain(
      'workspace.document.delete',
    );
    expect(tenantActionHeld(['workspace.manage'], 'workspace.document.delete')).toBe(
      false,
    );
    expect(
      tenantActionHeld(['workspace.document.delete'], 'workspace.document.delete'),
    ).toBe(true);
  });

  it('workspace.project.admin chỉ kéo theo xem và ghi công việc', () => {
    const effective = expandTenantActions(['workspace.project.admin']);
    expect(effective).toEqual(
      expect.arrayContaining(['workspace.read', 'workspace.task.write']),
    );
    for (const key of [
      'workspace.manage',
      'workspace.document.write',
      'workspace.document.delete',
      'workspace.project.create',
    ]) {
      expect(effective).not.toContain(key);
      expect(tenantActionHeld(['workspace.project.admin'], key)).toBe(false);
    }
  });

  it('workspace.report.all chỉ kéo theo xem; workspace.manage không tự có nó', () => {
    expect([...expandTenantActions(['workspace.report.all'])].sort()).toEqual(['workspace.read', 'workspace.report.all']);
    expect(tenantActionHeld(['workspace.report.all'], 'workspace.task.write')).toBe(false);
    expect(tenantActionHeld(['workspace.manage'], 'workspace.report.all')).toBe(false);
  });

  it.each([
    ['crm.manage', 'crm.order.credit.approve'],
    ['crm.read.all', 'crm.receivable.adjustment.approve'],
    ['finance.manage', 'finance.receipt.reverse'],
    ['finance.manage', 'finance.payment.reverse'],
    ['finance.manage', 'finance.transfer.reverse'],
    ['finance.payment.approve', 'finance.payment.reverse'],
    ['finance.manage', 'finance.voucher.source.unpost'],
    ['finance.payment.approve', 'finance.voucher.source.unpost'],
    ['finance.manage', 'finance.voucher.source.override'],
    ['finance.payment.approve', 'finance.voucher.source.override'],
    ['finance.voucher.source.process', 'finance.voucher.source.override'],
    ['shared.manage', 'shared.trash.purge'],
    ['shared.document.write', 'shared.nas.delete'],
    ['correspondence.manage', 'correspondence.letter.delete'],
  ])('%s không cấp %s', (existing, sensitive) => {
    expect(catalog.has(sensitive)).toBe(true);
    expect(expandTenantActions([existing])).not.toContain(sensitive);
    expect(tenantActionHeld([existing], sensitive)).toBe(false);
  });

  it('quyền hẹp không kéo ngược lên manage', () => {
    expect(tenantActionHeld(['inventory.read'], 'inventory.manage')).toBe(false);
    // Quyền ghi kéo theo quyền xem (để vào được Kho) nhưng không kéo ngược lên quản lý hay giá vốn.
    expect(
      tenantActionHeld(['inventory.transaction.write'], 'inventory.read'),
    ).toBe(true);
    expect(
      tenantActionHeld(['inventory.transaction.write'], 'inventory.manage'),
    ).toBe(false);
  });

  it('mọi action nâng cao và preset đều hợp lệ trong catalog', () => {
    for (const key of TENANT_ADVANCED_ACTION_KEYS) {
      expect(catalog.has(key)).toBe(true);
      expect(tenantActionTier(key)).toBe('advanced');
    }
    const basicCount = TENANT_PERMISSION_ACTIONS.filter(
      (a) => tenantActionTier(a.key) === 'basic',
    ).length;
    expect(basicCount).toBeGreaterThanOrEqual(80);
    expect(basicCount).toBeLessThanOrEqual(130);
    for (const preset of TENANT_MODULE_PRESETS) {
      expect(preset.actionKeys.length).toBeGreaterThan(0);
      for (const key of preset.actionKeys) expect(catalog.has(key)).toBe(true);
    }
    expect(impliedBySelection(['inventory.manage']).get('inventory.read')).toBe(
      'inventory.manage',
    );
  });
});

describe('tenantModulePermissions', () => {
  it('lấy action theo tiền tố của module, gồm cả action mới thêm', () => {
    expect(tenantModulePermissions('inventory')).toEqual(
      expect.arrayContaining([
        'inventory.read',
        'inventory.stocktake.create',
        'inventory.stocktake.approve',
      ]),
    );
    expect(tenantModulePermissions('inventory')).not.toContain('module.access');
  });

  it('module có cổng vào thì nhận module.access', () => {
    for (const module of ['assistant', 'hrm', 'procedure-engine', 'social', 'workspace'])
      expect(tenantModulePermissions(module)).toContain('module.access');
    expect(tenantModulePermissions('assistant')).toEqual(['module.access']);
  });

  it('module lạ không có quyền nào', () => {
    expect(tenantModulePermissions('unknown')).toEqual([]);
  });
});

describe('quyền Lịch biểu', () => {
  const CALENDAR = [
    'core.calendar.read',
    'core.calendar.create',
    'core.calendar.room.book',
    'core.calendar.view_team',
    'core.calendar.view_all',
    'core.calendar.event.manage',
    'core.calendar.settings',
    'core.calendar.fleet.dispatch',
    'core.calendar.fleet.manage',
    'core.calendar.fleet.request',
  ];
  const entries = TENANT_PERMISSION_ACTIONS.filter((a) => a.key.startsWith('core.calendar.'));

  it('đủ 10 action; nhóm "Hệ thống · Lịch biểu" (4 action điều xe ở nhóm "· Điều xe"), nhãn tiếng Việt có dấu, không trùng khoá', () => {
    expect(entries.map((a) => a.key).sort()).toEqual([...CALENDAR].sort());
    expect(new Set(entries.map((a) => a.key)).size).toBe(entries.length);
    for (const entry of entries) {
      expect(entry.group).toBe(entry.key.includes('.fleet.') ? 'Hệ thống · Lịch biểu · Điều xe' : 'Hệ thống · Lịch biểu');
      expect(entry.label).toMatch(/[ạảãàáâấầẩẫậăắằẳẵặẹẻẽèéêếềểễệịỉĩìíọỏõòóôốồổỗộơớờởỡợụủũùúưứừửữựỳỷỹýđ]/i);
      expect(entry.label).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    }
  });

  it('view_all ⊃ view_team ⊃ read; create, room.book, event.manage, settings, fleet.dispatch ⊃ read', () => {
    expect(expandTenantActions(['core.calendar.view_all'])).toEqual(
      expect.arrayContaining(['core.calendar.view_team', 'core.calendar.read']),
    );
    expect(tenantActionHeld(['core.calendar.view_all'], 'core.calendar.read')).toBe(true);
    expect(tenantActionHeld(['core.calendar.view_team'], 'core.calendar.read')).toBe(true);
    expect(tenantActionHeld(['core.calendar.view_team'], 'core.calendar.view_all')).toBe(false);
    for (const key of ['core.calendar.create', 'core.calendar.room.book', 'core.calendar.event.manage', 'core.calendar.settings', 'core.calendar.fleet.dispatch', 'core.calendar.fleet.manage']) {
      expect(expandTenantActions([key])).toContain('core.calendar.read');
      expect(tenantActionHeld([key], 'core.calendar.read')).toBe(true);
    }
  });

  it('không quyền nào kéo theo quyền ghi hay quản trị ngoài ý muốn', () => {
    expect(tenantActionHeld(['core.calendar.view_all'], 'core.calendar.create')).toBe(false);
    expect(tenantActionHeld(['core.calendar.view_all'], 'core.calendar.event.manage')).toBe(false);
    expect(tenantActionHeld(['core.calendar.event.manage'], 'core.calendar.create')).toBe(false);
    expect(tenantActionHeld(['core.calendar.settings'], 'core.calendar.event.manage')).toBe(false);
    expect(tenantActionHeld(['core.calendar.read'], 'core.calendar.create')).toBe(false);
    expect(tenantActionHeld(['core.calendar.create'], 'core.calendar.room.book')).toBe(false);
    expect(tenantActionHeld(['core.calendar.fleet.dispatch'], 'core.calendar.settings')).toBe(false);
    expect(tenantActionHeld(['core.calendar.fleet.manage'], 'core.calendar.fleet.dispatch')).toBe(false);
    expect(tenantActionHeld(['core.calendar.fleet.dispatch'], 'core.calendar.fleet.manage')).toBe(false);
    // Quyền cấu hình Lịch biểu đã gồm điều xe và khai báo xe: khớp code trước đây (settings ngầm điều được xe), nay minh bạch trên màn Phân quyền.
    expect(tenantActionHeld(['core.calendar.settings'], 'core.calendar.fleet.dispatch')).toBe(true);
    expect(tenantActionHeld(['core.calendar.settings'], 'core.calendar.fleet.manage')).toBe(true);
  });

  it('Điều xe: quyền chung chỉ còn đăng ký xe, quản lý xe và tài xế, khoá cũ dispatch; KHÔNG còn quyền duyệt trong phân quyền chung (duyệt, điều chỉnh là cấu hình của Lịch biểu)', () => {
    const keys = TENANT_PERMISSION_ACTIONS.map((a) => a.key).filter((key) => key.startsWith('core.calendar.fleet.')).sort();
    expect(keys).toEqual(['core.calendar.fleet.dispatch', 'core.calendar.fleet.manage', 'core.calendar.fleet.request']);
    expect(keys).not.toContain('core.calendar.fleet.approve');
    const legacy = TENANT_PERMISSION_ACTIONS.find((a) => a.key === 'core.calendar.fleet.dispatch');
    expect(legacy?.label).toMatch(/^Điều xe \(cũ, đã ngưng\)/);
    expect(legacy?.label).toContain('không còn tác dụng');
    expect(tenantActionTier('core.calendar.fleet.dispatch')).toBe('advanced');
    expect(Object.entries(TENANT_ACTION_IMPLIES).flatMap(([k, v]) => [k, ...v])).not.toContain('core.calendar.fleet.approve');
    for (const key of ['core.calendar.fleet.request', 'core.calendar.fleet.dispatch', 'core.calendar.settings']) expect(tenantActionHeld([key], 'core.calendar.read')).toBe(true);
    // Không quyền nào trong nhóm gồm quyền tạo lịch cá nhân; khoá cũ không gồm đăng ký xe; cấu hình gồm đăng ký, khoá cũ và quản lý xe.
    for (const key of ['core.calendar.fleet.request', 'core.calendar.fleet.dispatch', 'core.calendar.fleet.manage']) expect(tenantActionHeld([key], 'core.calendar.create')).toBe(false);
    expect(tenantActionHeld(['core.calendar.fleet.dispatch'], 'core.calendar.fleet.request')).toBe(false);
    for (const key of ['core.calendar.fleet.request', 'core.calendar.fleet.dispatch', 'core.calendar.fleet.manage']) expect(tenantActionHeld(['core.calendar.settings'], key)).toBe(true);
  });

  it('khoá cũ dispatch đã ngưng: ẩn khỏi danh mục cấu hình và gói chọn nhanh, nhưng vẫn là khoá hợp lệ (vai trò đang giữ không vỡ)', () => {
    expect(isTenantActionRetired('core.calendar.fleet.dispatch')).toBe(true);
    expect([...TENANT_RETIRED_ACTION_KEYS]).toEqual(['core.calendar.fleet.dispatch']);
    expect(TENANT_CONFIGURABLE_PERMISSION_ACTIONS.some((a) => a.key === 'core.calendar.fleet.dispatch')).toBe(false);
    expect(TENANT_CONFIGURABLE_PERMISSION_ACTIONS.length).toBe(TENANT_PERMISSION_ACTIONS.length - 1);
    expect(TENANT_PERMISSION_ACTIONS.some((a) => a.key === 'core.calendar.fleet.dispatch')).toBe(true);
    for (const preset of TENANT_MODULE_PRESETS) expect(preset.actionKeys.some((k) => isTenantActionRetired(k))).toBe(false);
    // Vai trò cũ còn giữ khoá: bao hàm vẫn tính như trước, không lỗi.
    expect(expandTenantActions(['core.calendar.fleet.dispatch'])).toContain('core.calendar.read');
    expect(tenantActionHeld(['core.calendar.settings'], 'core.calendar.fleet.dispatch')).toBe(true);
  });

  it('gói chọn nhanh Điều xe chỉ còn "nhân viên đăng ký xe"; không có gói duyệt hay điều chỉnh', () => {
    const fleet = TENANT_MODULE_PRESETS.filter((p) => p.actionKeys.some((k) => k.startsWith('core.calendar.fleet.')));
    expect(fleet.map((p) => [p.id, p.label])).toEqual([['core-calendar-fleet-request', 'Điều xe: nhân viên đăng ký xe']]);
  });

  it('core.calendar.* không ánh xạ vào phân hệ nào (không cần cổng vào phân hệ)', () => {
    expect(tenantModulesForActions(CALENDAR)).toEqual([]);
  });
});

describe('quyền Giao diện hệ thống', () => {
  it('có đúng một action core.appearance.manage, nhóm riêng, nhãn tiếng Việt; chỉ quản trị mới có sẵn', () => {
    const entries = TENANT_PERMISSION_ACTIONS.filter((a) => a.key.startsWith('core.appearance.'));
    expect(entries.map((a) => a.key)).toEqual(['core.appearance.manage']);
    expect(entries[0]?.group).toBe('Hệ thống · Giao diện');
    expect(tenantActionHeld(['core.calendar.settings'], 'core.appearance.manage')).toBe(false);
    expect(tenantActionHeld(['core.appearance.manage'], 'core.appearance.manage')).toBe(true);
  });
});

describe('quyền HRM mở rộng: quá trình công tác, lương, chính sách và quy trình bảng lương', () => {
  const has = (held: string[], key: string) => expandTenantActions(held).includes(key);

  it('giữ hành vi cũ: ai xem hồ sơ hoặc quyết định nhân sự thì xem quá trình công tác ở cùng phạm vi', () => {
    expect(has(['hrm.employee.read'], 'hrm.career.read')).toBe(true);
    expect(has(['hrm.employee.manage'], 'hrm.career.read')).toBe(true);
    expect(has(['hrm.appointment.read'], 'hrm.career.read')).toBe(true);
    expect(has(['hrm.appointment.read.unit'], 'hrm.career.read.unit')).toBe(true);
    expect(has(['hrm.appointment.read.unit'], 'hrm.career.read')).toBe(false);
    expect(has(['hrm.career.read'], 'hrm.career.read.unit')).toBe(true);
  });

  it('quyền xem theo đơn vị và quyền chính sách không mở bảng lương toàn công ty', () => {
    for (const key of ['hrm.payroll.read.unit', 'hrm.payroll.policy.read', 'hrm.payroll.policy.manage']) {
      expect(has([key], 'hrm.payroll.read')).toBe(false);
    }
    expect(has(['hrm.payroll.policy.manage'], 'hrm.payroll.policy.read')).toBe(true);
    expect(has(['hrm.payroll.configure'], 'hrm.payroll.policy.read')).toBe(true);
    expect(has(['hrm.payroll.configure'], 'hrm.payroll.read')).toBe(false);
  });

  it('quy trình bảng lương: nhập, gửi duyệt, duyệt, mở điều chỉnh đều xem được bảng lương; xem toàn công ty kéo theo xem đơn vị', () => {
    for (const key of ['hrm.payroll.input', 'hrm.payroll.submit', 'hrm.payroll.approve', 'hrm.payroll.reopen']) {
      expect(has([key], 'hrm.payroll.read')).toBe(true);
    }
    expect(has(['hrm.payroll.read'], 'hrm.payroll.read.unit')).toBe(true);
    expect(has(['hrm.payroll.approve'], 'hrm.payroll.finalize')).toBe(false);
  });

  it('mức lương: của mình, đơn vị, toàn công ty là ba quyền tách biệt', () => {
    expect(has(['hrm.self.salary'], 'hrm.self.read')).toBe(true);
    expect(has(['hrm.self.salary'], 'hrm.salary.read.unit')).toBe(false);
    expect(has(['hrm.salary.read.unit'], 'hrm.salary.read')).toBe(false);
    expect(has(['hrm.salary.read'], 'hrm.salary.read.unit')).toBe(true);
    expect(has(['hrm.salary.manage'], 'hrm.salary.read.unit')).toBe(true);
  });

  it('xuất Excel bảng mức lương: cần xem được nhưng không mở rộng phạm vi xem và không kéo theo bảng lương tháng', () => {
    expect(has(['hrm.salary.export'], 'hrm.salary.read.unit')).toBe(true);
    expect(has(['hrm.salary.export'], 'hrm.salary.read')).toBe(false);
    expect(has(['hrm.salary.export'], 'hrm.salary.manage')).toBe(false);
    expect(has(['hrm.salary.export'], 'hrm.payroll.read')).toBe(false);
    expect(has(['hrm.salary.read'], 'hrm.salary.export')).toBe(false);
    expect(has(['hrm.salary.manage'], 'hrm.salary.export')).toBe(false);
  });
});

describe('Báo cáo (ứng dụng lõi) trong ma trận phân quyền', () => {
  it('mọi quyền report.* nằm ở nhóm "Báo cáo" (nguồn dữ liệu là nhóm con) để quản trị tích gán cho vai trò hoặc người', () => {
    const reportActions = TENANT_PERMISSION_ACTIONS.filter((a) => a.key.startsWith('report.'));
    expect(reportActions.length).toBeGreaterThanOrEqual(11);
    for (const action of reportActions) expect(action.group === 'Báo cáo' || action.group.startsWith('Báo cáo · ')).toBe(true);
  });

  it('có gói chọn nhanh cho nhóm Báo cáo, đều gồm report.access (trực tiếp hoặc do report.manage bao hàm)', () => {
    const presets = TENANT_MODULE_PRESETS.filter((p) => p.moduleName === 'Báo cáo');
    expect(presets.map((p) => p.id)).toEqual(['report-viewer', 'report-author', 'report-manager']);
    for (const preset of presets) expect(expandTenantActions(preset.actionKeys)).toContain('report.access');
  });
});

describe('quyền Mail', () => {
  it('chỉ có hai quyền, cùng nhóm "Mail", không gán sẵn; cấu hình máy chủ đã gồm dùng Mail', () => {
    const actions = TENANT_PERMISSION_ACTIONS.filter((a) => a.key.startsWith('mail.'));
    expect(actions.map((a) => a.key).sort()).toEqual(['mail.settings', 'mail.use']);
    for (const action of actions) expect(action.group).toBe('Mail');
    expect(tenantActionHeld(['mail.settings'], 'mail.use')).toBe(true);
    expect(tenantActionHeld(['mail.use'], 'mail.settings')).toBe(false);
  });

  it('có gói chọn nhanh Mail', () => {
    const presets = TENANT_MODULE_PRESETS.filter((p) => p.moduleName === 'Mail');
    expect(presets.map((p) => p.id)).toEqual(['mail-user', 'mail-admin']);
    for (const preset of presets) expect(expandTenantActions(preset.actionKeys)).toContain('mail.use');
  });
});

describe('quyền xem giá vốn, lợi nhuận tách khỏi quyền lập báo giá', () => {
  const costOf = (keys: string[]) => tenantActionHeld(keys, 'crm.quote.cost.read');

  it('lập báo giá (và các quyền nghiệp vụ khác) không kéo theo xem giá vốn, lợi nhuận, biên', () => {
    for (const key of ['crm.quote.write', 'crm.opportunity.write', 'crm.order.write', 'crm.contract.write', 'crm.read.all', 'crm.report.read', 'crm.receivable.read']) {
      expect(costOf([key])).toBe(false);
      expect(expandTenantActions([key])).not.toContain('crm.quote.cost.read');
    }
    expect(costOf(['crm.quote.write', 'crm.opportunity.write', 'crm.order.write'])).toBe(false);
  });

  it('quản trị bán hàng và người duyệt báo giá (cần thấy biên để duyệt) có sẵn; cấp riêng cũng được', () => {
    expect(costOf(['crm.manage'])).toBe(true);
    expect(costOf(['crm.quote.approve'])).toBe(true);
    expect(costOf(['crm.quote.cost.read'])).toBe(true);
    expect(expandTenantActions(['crm.quote.write', 'crm.quote.cost.read'])).toEqual(expect.arrayContaining(['crm.read', 'crm.quote.cost.read']));
  });

  it('gói chọn nhanh: nhân viên kinh doanh không có giá vốn; quản lý, giám đốc, quản trị CRM có', () => {
    const preset = (id: string) => {
      const found = TENANT_MODULE_PRESETS.find((entry) => entry.id === id);
      if (!found) throw new Error(`thiếu gói ${id}`);
      return [...found.actionKeys];
    };
    expect(costOf(preset('crm-sales'))).toBe(false);
    expect(costOf(preset('crm-view'))).toBe(false);
    for (const id of ['crm-manager', 'crm-director', 'crm-manage']) expect(costOf(preset(id))).toBe(true);
    // Kho: thủ kho xem được giá vốn nhưng không sửa; quản trị kho có cả hai.
    expect(tenantActionHeld(preset('inventory-keeper'), 'inventory.cost.read')).toBe(true);
    expect(tenantActionHeld(preset('inventory-keeper'), 'inventory.cost.write')).toBe(false);
    expect(tenantActionHeld(preset('inventory-manage'), 'inventory.cost.write')).toBe(true);
  });

  it('nhãn quyền ngắn, đúng nhóm, không còn mô tả dài', () => {
    const byKey = new Map(TENANT_PERMISSION_ACTIONS.map((a) => [a.key, a]));
    expect(byKey.get('crm.quote.cost.read')).toMatchObject({ group: 'Kinh doanh', label: 'Xem giá vốn, lợi nhuận, biên' });
    // Nhãn lập báo giá chỉ nhắc giá vốn để nói rõ là KHÔNG gồm.
    expect(byKey.get('crm.quote.write')?.label).toContain('không gồm xem giá vốn');
    expect(byKey.get('inventory.cost.write')).toMatchObject({ group: 'Kho & Tài sản', label: expect.stringMatching(/^Sửa giá nhập và giá vốn/) });
    expect(tenantActionTier('inventory.cost.write')).toBe('basic');
  });
});
