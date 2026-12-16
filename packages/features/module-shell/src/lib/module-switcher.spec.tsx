/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentType } from 'react';
import { foldText } from './module-launcher';
import { sortForLauncher } from './module-launcher-order';
import { ModuleSwitcher } from './module-switcher';

const mockAuthFetch = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  AppIcon: ({ fallback: Fallback, className }: { fallback: ComponentType<{ className?: string }>; className?: string }) => (
    <Fallback className={className} />
  ),
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  useBrandSlot: () => ({ item: undefined, hasCustom: false, loaded: true }),
}));

const CATALOG = [
  { key: 'crm', name: 'Kinh doanh', description: 'Khách hàng', launchUrl: '/modules/crm', icon: 'BH', entitlementStatus: 'not-entitled' },
  { key: 'finance', name: 'Tài chính', description: 'Phiếu thu, phiếu chi', launchUrl: '/modules/finance', icon: 'FIN', entitlementStatus: 'active' },
  { key: 'hrm', name: 'Nhân sự & Công', description: 'Quản lý nhân sự', launchUrl: '/modules/hrm', icon: 'HRM', entitlementStatus: 'active' },
  { key: 'workspace', name: 'Dự án & Công việc', description: 'Dự án, công việc', launchUrl: '/modules/workspace', icon: 'WS', entitlementStatus: 'active' },
];

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  mockAuthFetch.mockReset();
  useMe({ kind: 'tenant-user', roles: ['tenant-admin'], permissions: [] });
});

/** Đặt người đang đăng nhập (`/me`); danh mục phân hệ luôn là CATALOG. */
function useMe(me: Record<string, unknown>) {
  mockAuthFetch.mockImplementation(async (url: string) =>
    String(url).includes('/api/auth/v1/me')
      ? { ok: true, json: async () => me }
      : { ok: true, json: async () => ({ modules: CATALOG }) },
  );
}

async function openSwitcher(options: { readonly waitCoreApps?: boolean } = {}) {
  render(<ModuleSwitcher moduleKey="workspace" homeHref="/apps" />);
  fireEvent.click(screen.getByRole('button', { name: 'Chuyển phân hệ' }));
  const panel = await screen.findByRole('dialog', { name: 'Chuyển phân hệ' });
  await within(panel).findByRole('link', { name: /Tài chính/ });
  // Ứng dụng lõi hiện sau khi biết quyền của người dùng.
  if (options.waitCoreApps ?? true) await within(panel).findByRole('link', { name: /Báo cáo/ });
  return panel;
}

describe('ModuleSwitcher', () => {
  it('một lưới: Trang chủ đầu tiên, phân hệ theo thứ tự dùng hằng ngày, phân hệ chưa kích hoạt mờ ở cuối', async () => {
    const panel = await openSwitcher();
    const links = within(panel).getAllByRole('link').filter((link) => link.hasAttribute('data-tile'));
    // Ứng dụng lõi (Lịch biểu, Báo cáo; không phải phân hệ) luôn ở cuối, dưới cả phân hệ chưa kích hoạt.
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/dashboard',
      '/modules/workspace',
      '/modules/hrm',
      '/modules/finance',
      '/calendar',
      '/reports',
      '/mail',
      '/customers',
    ]);
    expect(within(links[1]).getByText('Dự án & Công việc')).toBeTruthy();
    expect(links[0].getAttribute('href')).toBe('/dashboard');
    expect(links[1].getAttribute('aria-current')).toBe('page');
    // Kinh doanh chưa kích hoạt: vẫn hiện nhưng không phải link.
    const inactive = within(panel).getByText('Kinh doanh').parentElement;
    expect(inactive?.tagName).toBe('SPAN');
    expect(inactive?.getAttribute('aria-disabled')).toBe('true');
    // Không còn giao diện cũ.
    expect(within(panel).queryByRole('button', { name: 'Giao diện cũ' })).toBeNull();
  });

  it('tìm không dấu theo tên, chỉ ra phân hệ đang dùng', async () => {
    const panel = await openSwitcher();
    fireEvent.change(within(panel).getByRole('searchbox'), { target: { value: 'tai chinh' } });
    const options = within(within(panel).getByRole('listbox', { name: 'Kết quả tìm' })).getAllByRole('option');
    expect(options.map((option) => option.getAttribute('href'))).toEqual(['/modules/finance']);
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    fireEvent.change(within(panel).getByRole('searchbox'), { target: { value: 'kinh doanh' } });
    expect(within(panel).queryAllByRole('option')).toHaveLength(0);
  });

  it('phím G mở menu phân hệ', async () => {
    render(<ModuleSwitcher moduleKey="finance" homeHref="/apps" />);
    act(() => {
      fireEvent.keyDown(document.body, { key: 'g' });
    });
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Chuyển phân hệ' })).toBeTruthy());
  });
});

describe('ứng dụng lõi Lịch biểu trong menu', () => {
  it('nối vào cuối lưới, hiện mã LB, mở /calendar không kèm tiền tố phân hệ', async () => {
    const panel = await openSwitcher();
    const tiles = within(panel).getAllByRole('link').filter((link) => link.hasAttribute('data-tile'));
    // Lịch biểu đứng trước Báo cáo và Mail, đều là ứng dụng lõi ở cuối lưới.
    const last = tiles[tiles.length - 4];
    expect(tiles[tiles.length - 3].getAttribute('href')).toBe('/reports');
    expect(tiles[tiles.length - 2].getAttribute('href')).toBe('/mail');
    expect(tiles[tiles.length - 1].getAttribute('href')).toBe('/customers');
    expect(last.getAttribute('href')).toBe('/calendar');
    expect(within(last).getByText('Lịch biểu')).toBeTruthy();
    // Chưa gán icon thương hiệu thì hiện hình mặc định (svg) thay cho mã ngắn.
    expect(last.querySelector('svg')).not.toBeNull();
    expect(within(last).queryByText('LB')).toBeNull();
    expect(last.getAttribute('aria-current')).toBeNull();
    // Kinh doanh (chưa kích hoạt, mờ) vẫn nằm trên Lịch biểu.
    const names = Array.from(panel.querySelectorAll('[class*="cardName"]')).map((node) => node.textContent);
    expect(names.indexOf('Kinh doanh')).toBeLessThan(names.indexOf('Lịch biểu'));
  });

  it('không nhân đôi khi danh mục nhớ trong phiên đã có sẵn', async () => {
    window.sessionStorage.setItem(
      'module-switcher.catalog.v2',
      JSON.stringify({ at: Date.now(), modules: [...CATALOG, { key: 'calendar', name: 'Lịch biểu', description: '', launchUrl: '/calendar', icon: 'LB', entitlementStatus: 'active' }] }),
    );
    const panel = await openSwitcher();
    expect(within(panel).getAllByText('Lịch biểu')).toHaveLength(1);
  });

  it('đang ở /calendar thì ô Lịch biểu được đánh dấu đang mở và bấm không tải lại trang', async () => {
    window.history.pushState({}, '', '/calendar');
    try {
      const panel = await openSwitcher();
      const tile = within(panel).getByText('Lịch biểu').closest('a') as HTMLAnchorElement;
      expect(tile.getAttribute('aria-current')).toBe('page');
      expect(fireEvent.click(tile)).toBe(false);
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('tìm không dấu ra Lịch biểu', async () => {
    const panel = await openSwitcher();
    fireEvent.change(within(panel).getByRole('searchbox'), { target: { value: 'lich bieu' } });
    const options = within(within(panel).getByRole('listbox', { name: 'Kết quả tìm' })).getAllByRole('option');
    expect(options.map((option) => option.getAttribute('href'))).toEqual(['/calendar']);
  });
});

describe('ứng dụng lõi theo quyền trong menu', () => {
  const hrefs = (panel: HTMLElement) =>
    within(panel)
      .getAllByRole('link')
      .filter((link) => link.hasAttribute('data-tile'))
      .map((link) => link.getAttribute('href'));

  it('người không có quyền Báo cáo và Lịch biểu thì không thấy hai ô này', async () => {
    useMe({ kind: 'tenant-user', roles: [], permissions: ['crm.read'] });
    const panel = await openSwitcher({ waitCoreApps: false });
    await waitFor(() => expect(mockAuthFetch.mock.calls.some(([url]) => String(url).includes('/api/auth/v1/me'))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hrefs(panel)).not.toContain('/reports');
    expect(hrefs(panel)).not.toContain('/calendar');
    expect(hrefs(panel)).not.toContain('/mail');
    expect(hrefs(panel)).not.toContain('/customers');
  });

  it('có mail.use thì thấy Mail, không thấy Báo cáo', async () => {
    useMe({ kind: 'tenant-user', roles: [], permissions: ['mail.use'] });
    const panel = await openSwitcher({ waitCoreApps: false });
    await within(panel).findByRole('link', { name: /Mail/ });
    expect(hrefs(panel)).toContain('/mail');
    expect(hrefs(panel)).not.toContain('/reports');
  });

  it('có report.access thì thấy Báo cáo, không thấy Lịch biểu', async () => {
    useMe({ kind: 'tenant-user', roles: [], permissions: ['report.access'] });
    const panel = await openSwitcher();
    expect(hrefs(panel)).toContain('/reports');
    expect(hrefs(panel)).not.toContain('/calendar');
  });
});

describe('foldText / sortForLauncher', () => {
  it('bỏ dấu tiếng Việt', () => {
    expect(foldText('Đơn từ cần xử lý')).toBe('don tu can xu ly');
  });
  it('phân hệ đang dùng trước, chưa kích hoạt sau; phân hệ mới giữ thứ tự danh mục', () => {
    const keys = sortForLauncher([
      { key: 'shared' },
      { key: 'new-b' },
      { key: 'crm', entitlementStatus: 'not-entitled' },
      { key: 'social' },
      { key: 'new-a' },
      { key: 'workspace', entitlementStatus: 'active' },
    ]).map((module) => module.key);
    expect(keys).toEqual(['social', 'workspace', 'shared', 'new-b', 'new-a', 'crm']);
  });
  it('ứng dụng lõi luôn ở cuối, kể cả dưới phân hệ chưa kích hoạt và phân hệ mới', () => {
    const keys = sortForLauncher([
      { key: 'calendar', entitlementStatus: 'active' },
      { key: 'crm', entitlementStatus: 'not-entitled' },
      { key: 'brand-new' },
      { key: 'social' },
    ]).map((module) => module.key);
    expect(keys).toEqual(['social', 'brand-new', 'crm', 'calendar']);
  });
});
