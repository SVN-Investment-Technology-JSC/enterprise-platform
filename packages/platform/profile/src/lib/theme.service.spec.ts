import { nativeUiTheme, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ThemeService } from './theme.service';

const principal = (roles: string[], permissions: string[] = []) =>
  ({ tenantId: 't1', userId: 'u1', roles, permissions }) as unknown as TenantUserPrincipal;

function setup() {
  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    if (/INSERT INTO core_schema.ui_theme/.test(sql)) return { rows: [{ overrides: JSON.parse(String(params?.[0])), updated_at: new Date('2026-12-03T00:00:00Z') }] };
    return { rows: [{ overrides: { thSize: '13', bogus: 'x' }, updated_at: new Date('2026-12-02T00:00:00Z') }] };
  });
  const access = {
    pool: jest.fn(async () => ({ query })),
    transaction: jest.fn(async (_tenant: string, work: (db: { query: typeof query }) => unknown) => work({ query })),
  };
  return { service: new ThemeService(access as never), query, access };
}

describe('ThemeService', () => {
  it('ai cũng đọc được; khoá lạ trong dữ liệu cũ bị bỏ', async () => {
    const { service } = setup();
    const theme = await service.get(principal([]));
    expect(theme).toEqual({
      overrides: { thSize: '13' },
      updatedAt: '2026-12-02T00:00:00.000Z',
      css: { vars: { '--ep-th-size': '13px' }, flags: ['th'], fonts: [] },
      native: nativeUiTheme({ thSize: '13' }),
    });
    // Mobile đọc bản đã tính đủ: giá trị công ty đặt cùng mặc định của mọi mục còn lại.
    expect(theme.native.overridden).toEqual(['thSize']);
    expect(theme.native.table.thSize).toBe(13);
    expect(theme.native.fontSizes.body).toBe(14);
  });

  it('bản lưu trả về cũng kèm bản native', async () => {
    const { service } = setup();
    const saved = await service.save(principal(['tenant-admin']), { overrides: { accent: '#dc2626' } });
    expect(saved.native.families.primary).toMatchObject({ base: '#dc2626', overridden: true });
  });

  it('người không phải quản trị không đổi được', async () => {
    const { service, query } = setup();
    await expect(service.save(principal(['employee']), { overrides: { thSize: '13' } })).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
  });

  it('quản trị tenant lưu được; giá trị đã chuẩn hoá', async () => {
    const { service, query } = setup();
    const saved = await service.save(principal(['tenant-admin']), { overrides: { accent: '#FFC90A', thSize: 14 } });
    expect(saved.overrides).toEqual({ accent: '#ffc90a', thSize: '14' });
    expect(query.mock.calls[0][1]).toEqual([JSON.stringify({ accent: '#ffc90a', thSize: '14' }), 'u1']);
  });

  it('quyền tenant.manage cũng được', async () => {
    const { service } = setup();
    await expect(service.save(principal([], ['tenant.manage']), { overrides: {} })).resolves.toBeDefined();
  });

  it('người được cấp core.appearance.manage đổi được; quyền khác thì không', async () => {
    const { service } = setup();
    await expect(service.save(principal(['employee'], ['core.appearance.manage']), { overrides: {} })).resolves.toBeDefined();
    await expect(service.save(principal(['employee'], ['core.calendar.settings']), { overrides: {} })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('giá trị sai thì từ chối cả lượt và không ghi', async () => {
    const { service, query } = setup();
    await expect(service.save(principal(['tenant-admin']), { overrides: { thSize: '999', accent: 'red' } })).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('thân rỗng là đặt lại mặc định', async () => {
    const { service, query } = setup();
    await service.save(principal(['tenant-admin']), undefined);
    expect(query.mock.calls[0][1]?.[0]).toBe('{}');
  });
});
