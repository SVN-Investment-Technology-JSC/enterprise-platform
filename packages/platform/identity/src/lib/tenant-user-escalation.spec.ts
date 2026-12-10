import {
  TENANT_ACTION_IMPLIES,
  expandTenantActions,
  isHighRiskTenantAction,
  tenantActionAcceptors,
  tenantActionHeld,
} from '@enterprise-platform/contracts-identity';
import { TenantAuthorizationService, requiredActionsForUserUpdate } from './tenant-authorization.js';

describe('quyền sửa người dùng tách theo trường', () => {
  it('core.users.update bao hàm đặt lại mật khẩu, khoá/mở khoá và xem người dùng (người đang giữ quyền cũ không mất gì)', () => {
    expect(TENANT_ACTION_IMPLIES['core.users.update']).toEqual(
      expect.arrayContaining(['core.users.password.reset', 'core.users.status.manage', 'core.users.read']),
    );
    expect(tenantActionHeld(['core.users.update'], 'core.users.password.reset')).toBe(true);
    expect(tenantActionHeld(['core.users.password.reset'], 'core.users.update')).toBe(false);
    expect(tenantActionHeld(['core.users.status.manage'], 'core.users.password.reset')).toBe(false);
  });

  it('quyền ghi Người dùng và Tổ chức đều kéo theo quyền xem để vào được màn hình', () => {
    for (const key of ['create', 'update', 'delete']) {
      expect(expandTenantActions([`core.users.${key}`])).toContain('core.users.read');
      expect(expandTenantActions([`core.organization.${key}`])).toContain('core.organization.read');
    }
  });

  it('chọn quyền cần có theo trường được gửi', () => {
    expect(requiredActionsForUserUpdate({ fullName: 'A' })).toEqual(['core.users.update']);
    expect(requiredActionsForUserUpdate({ email: 'a@b.test' })).toEqual(['core.users.update']);
    expect(requiredActionsForUserUpdate({ password: 'x' })).toEqual(['core.users.password.reset']);
    expect(requiredActionsForUserUpdate({ status: 'disabled' })).toEqual(['core.users.status.manage']);
    expect(requiredActionsForUserUpdate({ fullName: 'A', password: 'x', status: 'active' }).sort()).toEqual(
      ['core.users.password.reset', 'core.users.status.manage', 'core.users.update'],
    );
    expect(requiredActionsForUserUpdate({})).toEqual(['core.users.update']);
  });

  it('khoá chấp nhận trên bảng gán thô gồm chính nó và mọi quyền quản lý bao hàm nó', () => {
    expect(tenantActionAcceptors('core.users.password.reset')).toEqual(['core.users.password.reset', 'core.users.update']);
    expect(tenantActionAcceptors('core.organization.assign').sort()).toEqual(
      ['core.organization.assign', 'core.organization.create', 'core.organization.update'].sort(),
    );
    expect(tenantActionAcceptors('core.calendar.fleet.manage')).toEqual(['core.calendar.fleet.manage', 'core.calendar.settings']);
  });
});

describe('quyền rủi ro cao', () => {
  it('nâng cao, quản lý, duyệt, xoá và dữ liệu nhạy cảm là rủi ro cao; xem, tạo, sửa thường thì không', () => {
    for (const key of ['finance.manage', 'crm.manage', 'finance.payment.approve', 'hrm.request.approve.all', 'hrm.employee.sensitive', 'core.users.delete', 'finance.books.lock'])
      expect(isHighRiskTenantAction(key)).toBe(true);
    for (const key of ['core.users.read', 'core.users.update', 'hrm.self.read', 'workspace.read', 'finance.read', 'core.calendar.create'])
      expect(isHighRiskTenantAction(key)).toBe(false);
  });
});

describe('chặn leo thang khi đổi mật khẩu, email, trạng thái', () => {
  const ADMIN = '11111111-1111-4111-8111-111111111111';
  const HR = '22222222-2222-4222-8222-222222222222';
  const ACCOUNTANT = '33333333-3333-4333-8333-333333333333';
  const STAFF = '44444444-4444-4444-8444-444444444444';
  const grants: Record<string, string[]> = {
    [HR]: ['core.users.update', 'core.users.read', 'hrm.employee.read'],
    [ACCOUNTANT]: ['core.users.read', 'finance.read', 'finance.payment.approve', 'finance.manage'],
    [STAFF]: ['hrm.self.read', 'workspace.read'],
  };
  const client = {
    async query(text: string, params: unknown[]) {
      const id = params[0] as string;
      if (text.includes("r.key='tenant-admin'")) {
        const ok = id === ADMIN;
        return { rows: ok ? [{}] : [], rowCount: ok ? 1 : 0 };
      }
      const keys = grants[id] ?? [];
      return { rows: keys.map((key) => ({ key })), rowCount: keys.length };
    },
  };
  const service = new TenantAuthorizationService(async (_tenant: string, operation: (pool: never) => Promise<unknown>) => operation(client as never) as never);
  const check = (target: string, actor: string) => service.assertNotHigherPrivilege(client as never, target, actor);

  it('nhân sự đặt lại mật khẩu của nhân viên thường được', async () => {
    await expect(check(STAFF, HR)).resolves.toBeUndefined();
  });

  it('nhân sự KHÔNG đổi được tài khoản của kế toán trưởng (có quyền duyệt/quản lý mà nhân sự không có)', async () => {
    await expect(check(ACCOUNTANT, HR)).rejects.toMatchObject({ status: 403 });
  });

  it('đổi chính mình và quản trị tenant thì không bị chặn', async () => {
    await expect(check(HR, HR)).resolves.toBeUndefined();
    await expect(check(ACCOUNTANT, ADMIN)).resolves.toBeUndefined();
  });

  it('người có quyền rủi ro cao tương đương thì đổi được', async () => {
    grants[HR] = [...grants[HR]!, 'finance.manage', 'finance.payment.approve'];
    await expect(check(ACCOUNTANT, HR)).resolves.toBeUndefined();
  });
});
