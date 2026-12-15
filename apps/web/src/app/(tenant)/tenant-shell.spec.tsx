/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { TenantShell } from './tenant-shell';

const push = jest.fn();
let pathname = '/dashboard';
jest.mock('next/navigation', () => ({ usePathname: () => pathname, useRouter: () => ({ push }) }));

const CATALOG = {
  modules: [
    { key: 'crm', name: 'Kinh doanh', launchUrl: '/modules/crm', icon: 'BH', entitlementStatus: 'active' },
    { key: 'hrm', name: 'Nhân sự & Công', launchUrl: '/modules/hrm', icon: 'HRM', entitlementStatus: 'active' },
    { key: 'assistant', name: 'Trợ lý', launchUrl: '/modules/assistant', icon: 'AI', entitlementStatus: 'active' },
    { key: 'finance', name: 'Tài chính', launchUrl: '/modules/finance', icon: 'FIN', entitlementStatus: 'not-entitled' },
  ],
};

jest.mock('@enterprise-platform/shared-ui', () => ({
  AppIcon: () => null,
  authFetch: jest.fn(async () => ({ ok: true, json: async () => CATALOG })),
}));

// Khung thật rất nặng: chỉ cần mục "Ứng dụng đang dùng" và hàm tìm nhanh mà TenantShell truyền xuống.
jest.mock('@enterprise-platform/feature-module-shell', () => {
  const actual = jest.requireActual('../../../../../packages/features/module-shell/src/lib/core-apps') as typeof import('../../../../../packages/features/module-shell/src/lib/core-apps');
  const sections = jest.requireActual('../../../../../packages/features/module-shell/src/lib/module-sections') as typeof import('../../../../../packages/features/module-shell/src/lib/module-sections');
  const launcherOnly = jest.requireActual('../../../../../packages/features/module-shell/src/lib/launcher-only-modules') as typeof import('../../../../../packages/features/module-shell/src/lib/launcher-only-modules');
  const coreIcons = jest.requireActual('../../../../../packages/features/module-shell/src/lib/core-app-icons') as typeof import('../../../../../packages/features/module-shell/src/lib/core-app-icons');
  return {
    ...actual,
    ...coreIcons,
    ...launcherOnly,
    ...sections,
    ModuleShell: ({ sidebarSections, nav, children, onQuickSearch }: { onQuickSearch?: () => void; sidebarSections: { items: { id: string; label: string; active?: boolean; onSelect: () => void }[] }[]; nav: { id: string; label: string }[]; children: ReactNode }) => (
      <div>
        <ul aria-label="Điều hướng">
          {nav.map((item) => (
            <li key={item.id}>{item.label}</li>
          ))}
        </ul>
        <ul aria-label="Ứng dụng đang dùng">
          {sidebarSections[0].items.map((item) => (
            <li key={item.id}>
              <button type="button" aria-current={item.active ? 'page' : undefined} onClick={item.onSelect}>
                {item.label}
              </button>
            </li>
          ))}
        </ul>
        {/* Không dùng role button để không lẫn vào danh sách nút ứng dụng của các test khác. */}
        <span role="link" tabIndex={0} aria-label="Mở tìm nhanh" onClick={onQuickSearch} />
        {children}
      </div>
    ),
  };
});

function renderShell(permissions: string[], canManage = false) {
  return render(
    <TenantShell canManage={canManage} permissions={permissions}>
      <p>nội dung</p>
    </TenantShell>,
  );
}

beforeEach(() => {
  push.mockReset();
  pathname = '/dashboard';
});

describe('TenantShell: ứng dụng lõi Lịch biểu', () => {
  it('không nằm trong nhóm điều hướng "Cá nhân"', async () => {
    renderShell(['core.calendar.read']);
    await screen.findByRole('button', { name: 'Kinh doanh' });
    const nav = screen.getByRole('list', { name: 'Điều hướng' });
    expect(nav.textContent).toContain('Tài khoản của tôi');
    expect(nav.textContent).not.toContain('Lịch biểu');
  });

  it('hiện ở cuối "Ứng dụng đang dùng", dưới mọi phân hệ đang bật (không có Trợ lý, không có phân hệ chưa kích hoạt)', async () => {
    renderShell(['core.calendar.read']);
    await screen.findByRole('button', { name: 'Kinh doanh' });
    const labels = screen.getAllByRole('button').map((button) => button.textContent);
    expect(labels).toEqual(['Kinh doanh', 'Nhân sự & Công', 'Lịch biểu']);
  });

  it('bấm mở /calendar bằng điều hướng trong ứng dụng và được đánh dấu khi đang ở /calendar', async () => {
    pathname = '/calendar';
    renderShell(['core.calendar.read']);
    const button = await screen.findByRole('button', { name: 'Lịch biểu' });
    expect(button.getAttribute('aria-current')).toBe('page');
    fireEvent.click(button);
    expect(push).toHaveBeenCalledWith('/calendar');
  });

  it('ẩn khi không có quyền xem lịch; quyền xem cấp dưới hoặc quản trị tenant thì vẫn thấy', async () => {
    const { unmount } = renderShell(['core.users.read']);
    await screen.findByRole('button', { name: 'Kinh doanh' });
    expect(screen.queryByRole('button', { name: 'Lịch biểu' })).toBeNull();
    unmount();

    const team = renderShell(['core.calendar.view_team']);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Lịch biểu' })).toBeTruthy());
    team.unmount();

    renderShell([], true);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Lịch biểu' })).toBeTruthy());
  });
});

describe('TenantShell: ứng dụng lõi Báo cáo theo quyền', () => {
  it('chỉ hiện khi có report.access (quản trị tenant luôn thấy), nằm sau Lịch biểu', async () => {
    const none = renderShell(['core.calendar.read']);
    await screen.findByRole('button', { name: 'Lịch biểu' });
    expect(screen.queryByRole('button', { name: 'Báo cáo' })).toBeNull();
    none.unmount();

    const granted = renderShell(['core.calendar.read', 'report.access']);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Báo cáo' })).toBeTruthy());
    const labels = screen.getAllByRole('button').map((button) => button.textContent);
    expect(labels.indexOf('Lịch biểu')).toBeLessThan(labels.indexOf('Báo cáo'));
    granted.unmount();

    renderShell([], true);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Báo cáo' })).toBeTruthy());
  });

  it('bấm mở /reports bằng điều hướng trong ứng dụng', async () => {
    renderShell(['report.access']);
    fireEvent.click(await screen.findByRole('button', { name: 'Báo cáo' }));
    expect(push).toHaveBeenCalledWith('/reports');
  });
});

describe('TenantShell: tìm nhanh mục con của phân hệ', () => {
  const search = async (permissions: string[], canManage: boolean, term: string) => {
    renderShell(permissions, canManage);
    await screen.findByRole('button', { name: 'Kinh doanh' });
    fireEvent.click(screen.getByRole('link', { name: 'Mở tìm nhanh' }));
    const box = await screen.findByLabelText('Từ khoá tìm nhanh');
    // Chưa gõ: chỉ trang và ứng dụng, chưa có mục con.
    expect(screen.queryByRole('option', { name: /Đơn từ của tôi/ })).toBeNull();
    fireEvent.change(box, { target: { value: term } });
    return () => screen.queryAllByRole('option').map((option) => option.textContent ?? '');
  };

  it('gõ "đơn từ" ra mục con của Nhân sự theo quyền người dùng; mục báo cáo cần quyền riêng', async () => {
    const options = await search(['hrm.self.read'], false, 'đơn từ');
    const text = options().join('|');
    expect(text).toContain('Đơn từ của tôi');
    expect(text).not.toContain('Tổng hợp đơn từ');
    expect(text).not.toContain('Đơn từ cần xử lý');
  });

  it('quản trị tenant thấy đủ mục con, kể cả cấu hình; mục chỉ ra cho phân hệ đang bật (Tài chính chưa kích hoạt thì không có)', async () => {
    const options = await search([], true, 'đơn từ');
    const text = options().join('|');
    expect(text).toContain('Tổng hợp đơn từ');
    expect(text).toContain('Đơn từ cần xử lý');
    const finance = await Promise.resolve(options().filter((row) => row.includes('Phiếu thu')));
    expect(finance).toEqual([]);
  });

  it('tìm theo tên mục ở phân hệ khác: "báo giá" ra mục của Kinh doanh', async () => {
    const options = await search([], false, 'bao gia');
    expect(options().join('|')).toContain('Báo giá');
  });
});
