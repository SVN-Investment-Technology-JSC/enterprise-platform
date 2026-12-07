import type { TenantOwnLimitsView } from '@enterprise-platform/contracts-tenancy';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PlanLimitBanner } from './plan-limit-banner';
import { loadOwnLimits, resetOwnLimitsCache } from './plan-limits-client';
import { PlanLimitsWorkspace } from './plan-limits-workspace';

jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { authFetch } = require('@enterprise-platform/shared-ui') as { authFetch: jest.Mock };

const VIEW: TenantOwnLimitsView = {
  planName: 'Gói Khởi nghiệp',
  trialEndsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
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
    expect(screen.getByText(/liên hệ quản trị hệ thống/i)).toBeTruthy();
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
    const banner = await screen.findByTestId('plan-limit-banner');
    expect((banner).getAttribute('data-severe')).toBe('true');
    expect((banner).textContent).toContain('Dự án tạo mới mỗi tháng: 4/4 (tháng này)');
    expect((screen.getByRole('link', { name: /Xem gói & hạn mức/ })).getAttribute('href')).toBe('/plan');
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
