import { act, render } from '@testing-library/react';
import { toast } from 'sonner';
import { TenantLimitNotifier, resetTenantLimitNotifierCache } from './tenant-limit-notifier';
import { TENANT_LIMIT_BLOCKED_EVENT, type TenantLimitNotice } from './tenant-limit-notice';

jest.mock('sonner', () => ({ toast: { error: jest.fn() } }));

const notice: TenantLimitNotice = {
  kind: 'limit',
  status: 402,
  code: 'TENANT_LIMIT_EXCEEDED',
  message: 'Công ty đã dùng 5/5 người dùng.',
  resourceKey: 'active_users',
};

async function emit(principal: unknown) {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => principal });
  render(<TenantLimitNotifier />);
  await act(async () => {
    window.dispatchEvent(new CustomEvent(TENANT_LIMIT_BLOCKED_EVENT, { detail: notice }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('TenantLimitNotifier', () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    jest.clearAllMocks();
    resetTenantLimitNotifierCache();
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('quản trị tenant: có nút mở trang Gói & hạn mức', async () => {
    await emit({ kind: 'tenant-user', permissions: ['tenant.manage'] });
    const [title, options] = (toast.error as jest.Mock).mock.calls[0];
    expect(title).toBe('Đã hết hạn mức của gói');
    expect(options.id).toBe('tenant-limit:TENANT_LIMIT_EXCEEDED:active_users');
    expect(options.action.label).toBe('Xem gói & hạn mức');
    const { container } = render(options.description);
    expect(container.textContent).toContain(notice.message);
    expect(container.textContent).toContain('Liên hệ quản trị để nâng gói.');
  });

  it('người dùng thường: chỉ có gợi ý, không có nút', async () => {
    await emit({ kind: 'tenant-user', permissions: [] });
    const [, options] = (toast.error as jest.Mock).mock.calls[0];
    expect(options.action).toBeUndefined();
  });
});
