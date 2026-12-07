import type { TenantOwnLimitsView } from '@enterprise-platform/contracts-tenancy';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PlanLimitBanner } from './plan-limit-banner';
import { loadOwnLimits, resetOwnLimitsCache } from './plan-limits-client';
import { PlanLimitsWorkspace } from './plan-limits-workspace';

jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: jest.fn(),
  openSupportContactDialog: jest.fn(),
  SupportContactPanel: ({ contact }: { contact: { phone?: string | null } | null }) => (
    <div data-testid="contact-panel">{contact?.phone ?? 'chưa cấu hình'}</div>
  ),
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { authFetch, openSupportContactDialog } = require('@enterprise-platform/shared-ui') as {
  authFetch: jest.Mock;
  openSupportContactDialog: jest.Mock;
};

const VIEW: TenantOwnLimitsView = {
  planName: 'Gói Khởi nghiệp',
  trialEndsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
  daysLeft: 5,
  subscriptionState: 'trial',
  warnPercent: 80,
  onTrialExpired: 'warn',
  customLimitMessage: null,
  contact: { displayName: 'Hỗ trợ', phone: '0909123456', email: null, zalo: null, website: null, workingHours: null, message: null, updatedAt: null },
  resources: [
    { resourceKey: 'active_users', label: 'Người dùng đang hoạt động', unit: 'người dùng', period: 'total', mode: 'limited', limitValue: 10, used: 9, state: 'warning', enforcement: 'hard' },
    { resourceKey: 'projects_month', label: 'Dự án tạo mới mỗi tháng', unit: 'dự án / tháng', period: 'monthly', mode: 'limited', limitValue: 4, used: 4, state: 'exceeded', enforcement: 'hard' },
    { resourceKey: 'procedure_definitions', label: 'Số quy trình', unit: 'quy trình', period: 'total', mode: 'unlimited', limitValue: null, used: 3, state: 'unlimited', enforcement: 'hard' },
    { resourceKey: 'customers_total', label: 'Số khách hàng', unit: 'khách hàng', period: 'total', mode: 'unlimited', limitValue: null, used: 0, state: 'unlimited', enforcement: 'hard' },
  ],
  features: [
    { featureKey: 'feature.video_call', label: 'Gọi thoại / video nội bộ', enabled: true },
    { featureKey: 'feature.call_recording', label: 'Ghi âm / ghi hình cuộc gọi', enabled: false },
    { featureKey: 'feature.api_access', label: 'API và tích hợp', enabled: false },
  ],
};

function respond(body: unknown, ok = true) {
  authFetch.mockResolvedValue({ ok, json: async () => body });
}

beforeEach(() => {
  authFetch.mockReset();
  resetOwnLimitsCache();
});

describe('PlanLimitsWorkspace', () => {
  it('hiện gói, hạn dùng thử, thanh tiến độ đúng màu, nhãn theo tháng, Không giới hạn; ẩn dòng chưa áp dụng', async () => {
    respond(VIEW);
    render(<PlanLimitsWorkspace />);
    expect((await screen.findByTestId('plan-name')).textContent).toContain('Gói Khởi nghiệp');
    expect((screen.getByTestId('plan-trial')).textContent).toContain('Dùng thử còn 5 ngày');

    const users = screen.getByTestId('limit-row-active_users');
    expect((within(users).getByRole('progressbar')).getAttribute('data-tone')).toBe('warning');
    expect((users).textContent).toContain('9 / 10');

    const month = screen.getByTestId('limit-row-projects_month');
    expect((within(month).getByRole('progressbar')).getAttribute('data-tone')).toBe('exceeded');
    expect((month).textContent).toContain('Theo tháng');

    const procedures = screen.getByTestId('limit-row-procedure_definitions');
    expect((procedures).textContent).toContain('Không giới hạn');
    expect(within(procedures).queryByRole('progressbar')).toBeNull();

    expect(screen.queryByTestId('limit-row-customers_total')).toBeNull();
    expect((screen.getByTestId('feature-feature.video_call')).textContent).toContain('Đang bật');
    expect((screen.getByTestId('feature-feature.call_recording')).textContent).toContain('Chưa bật');
    expect(screen.queryByTestId('feature-feature.api_access')).toBeNull();
    expect(screen.getByTestId('contact-panel').textContent).toBe('0909123456');
  });

  it('bấm tiêu đề cột để sắp xếp', async () => {
    respond(VIEW);
    render(<PlanLimitsWorkspace />);
    await screen.findByTestId('plan-name');
    const order = () => screen.getAllByTestId(/^limit-row-/).map((row) => row.getAttribute('data-testid'));
    // Mặc định: mức dùng giảm dần, không giới hạn đứng đầu.
    expect(order()[0]).toBe('limit-row-procedure_definitions');
    fireEvent.click(screen.getByRole('button', { name: /^Tài nguyên/ }));
    expect(order()).toEqual(['limit-row-projects_month', 'limit-row-active_users', 'limit-row-procedure_definitions']);
  });

  it('lỗi tải thì báo và cho thử lại', async () => {
    respond({}, false);
    render(<PlanLimitsWorkspace />);
    expect((await screen.findByRole('alert')).textContent).toContain('Không tải được');
    respond(VIEW);
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByTestId('plan-name')).toBeTruthy();
  });
});

describe('PlanLimitBanner và cache', () => {
  it('hiện dải cảnh báo nặng khi có tài nguyên đã hết', async () => {
    respond(VIEW);
    render(<PlanLimitBanner />);
    const banner = await screen.findByTestId('plan-banner-limits');
    expect((banner).getAttribute('data-severe')).toBe('true');
    expect((banner).textContent).toContain('Dự án tạo mới mỗi tháng: 4/4 (tháng này)');
    expect((screen.getByRole('link', { name: /Xem gói & hạn mức/ })).getAttribute('href')).toBe('/plan');
  });

  it('hết dùng thử: có dải cảnh báo và nút mở hộp thoại liên hệ với thông tin sẵn có, không chặn gì', async () => {
    respond({ ...VIEW, subscriptionState: 'trial_expired', daysLeft: 0, resources: [] });
    render(<PlanLimitBanner />);
    const banner = await screen.findByTestId('plan-banner-trial_expired');
    expect(banner.textContent).toContain('vẫn dùng được bình thường');
    fireEvent.click(within(banner).getByRole('button', { name: 'Liên hệ quản trị' }));
    expect(openSupportContactDialog).toHaveBeenCalledWith(
      expect.objectContaining({ context: 'trial_expired', contact: VIEW.contact }),
    );
  });

  it('không hiện gì khi mọi thứ dưới 80% hoặc khi lỗi', async () => {
    respond({ ...VIEW, resources: [{ ...VIEW.resources[0], used: 2 }] });
    const { container } = render(<PlanLimitBanner />);
    await waitFor(() => expect(authFetch).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.innerHTML).toBe('');
  });

  it('chỉ gọi API một lần trong thời gian cache, lỗi thì không giữ cache', async () => {
    respond(VIEW);
    await loadOwnLimits();
    await loadOwnLimits();
    expect(authFetch).toHaveBeenCalledTimes(1);
    resetOwnLimitsCache();
    authFetch.mockRejectedValue(new Error('mạng'));
    await expect(loadOwnLimits()).resolves.toBeNull();
    await Promise.resolve();
    await loadOwnLimits();
    expect(authFetch).toHaveBeenCalledTimes(3);
  });
});
