import { TENANT_PERMISSION_ACTIONS, expandTenantActions, tenantActionHeld } from '@enterprise-platform/contracts-identity';

describe('quyền Dự án & Công việc, Quy trình tách ở nhóm 4', () => {
  const keys = new Set(TENANT_PERMISSION_ACTIONS.map((action) => action.key as string));

  it('các action mới có trong danh mục duy nhất', () => {
    for (const key of [
      'workspace.finance.write',
      'workspace.customer.write',
      'workspace.customer.delete',
      'workspace.report.export',
      'procedure.instance.create_on_behalf',
    ]) {
      expect(keys.has(key)).toBe(true);
    }
  });

  it('workspace.manage vẫn gồm xem và sửa tài chính, khách hàng, tạo dự án, xuất báo cáo (người đang giữ không mất gì)', () => {
    for (const key of [
      'workspace.finance.read',
      'workspace.finance.write',
      'workspace.customer.write',
      'workspace.project.create',
      'workspace.report.export',
    ]) {
      expect(tenantActionHeld(['workspace.manage'], key)).toBe(true);
    }
  });

  it('xoá khách hàng/hợp đồng phải cấp đích danh: manage không kéo theo', () => {
    expect(tenantActionHeld(['workspace.manage'], 'workspace.customer.delete')).toBe(false);
    expect(tenantActionHeld(['workspace.customer.delete'], 'workspace.customer.write')).toBe(false);
  });

  it('ghi công việc không kéo theo tài chính, khách hàng, tạo dự án hay xuất báo cáo', () => {
    for (const key of [
      'workspace.finance.read',
      'workspace.finance.write',
      'workspace.customer.write',
      'workspace.project.create',
      'workspace.report.export',
    ]) {
      expect(tenantActionHeld(['workspace.task.write'], key)).toBe(false);
    }
  });

  it('sửa tài chính kéo theo xem tài chính; các quyền mới đều kéo theo vào được Workspace, không kéo theo quyền ghi chung', () => {
    expect(expandTenantActions(['workspace.finance.write'])).toEqual(
      expect.arrayContaining(['workspace.read', 'workspace.finance.read']),
    );
    for (const key of ['workspace.customer.write', 'workspace.customer.delete', 'workspace.project.create', 'workspace.report.export']) {
      const effective = expandTenantActions([key]);
      expect(effective).toContain('workspace.read');
      expect(effective).not.toContain('workspace.task.write');
    }
  });

  it('procedure.instance.create_on_behalf kéo theo vào được Quy trình, không kéo theo override', () => {
    const effective = expandTenantActions(['procedure.instance.create_on_behalf']);
    expect(effective).toContain('procedure.access');
    expect(effective).not.toContain('procedure.instance.override');
    expect(effective).not.toContain('procedure.instance.create');
  });
});
