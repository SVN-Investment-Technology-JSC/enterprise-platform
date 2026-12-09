/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { HrmDesktopRequestsPage } from './desktop-requests-page';

let mockPermissions = { loading: false, error: '', any: () => true };
jest.mock('../hrm-permissions', () => ({
  hrmPagePermissions: { '/requests': ['hrm.self.read'] },
  useHrmPermissions: () => mockPermissions,
}));
jest.mock('./requests-screen', () => ({ __esModule: true, default: () => <p>Màn Đơn từ</p> }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  DesktopPageFrame: ({ path, title, children }: { path: string; title: string; children: (context: unknown) => unknown }) => (
    <section data-path={path} data-title={title}>
      {children({ principal: { kind: 'tenant-user' }, host: null }) as never}
    </section>
  ),
}));

describe('HrmDesktopRequestsPage', () => {
  it('có quyền: dựng màn Đơn từ trong khung với đúng đường dẫn có basePath', () => {
    mockPermissions = { loading: false, error: '', any: () => true };
    const { container } = render(<HrmDesktopRequestsPage search="?embed=1" />);
    expect(screen.getByText('Màn Đơn từ')).toBeTruthy();
    expect(container.querySelector('section')?.getAttribute('data-path')).toBe('/modules/hrm/desktop/don-tu');
    expect(container.querySelector('section')?.getAttribute('data-title')).toBe('Đơn từ');
  });

  it('đang tải quyền: báo đang tải; chưa được cấp quyền: báo bằng tiếng Việt, không dựng màn Đơn từ', () => {
    mockPermissions = { loading: true, error: '', any: () => false };
    const first = render(<HrmDesktopRequestsPage search="" />);
    expect(screen.getByText('Đang tải quyền HRM…')).toBeTruthy();
    first.unmount();
    mockPermissions = { loading: false, error: '', any: () => false };
    render(<HrmDesktopRequestsPage search="" />);
    expect(screen.getByText('Chưa được cấp quyền truy cập')).toBeTruthy();
    expect(screen.queryByText('Màn Đơn từ')).toBeNull();
  });

  it('lỗi tải quyền: hiện lỗi', () => {
    mockPermissions = { loading: false, error: 'Mất kết nối', any: () => false };
    render(<HrmDesktopRequestsPage search="" />);
    expect(screen.getByText('Mất kết nối')).toBeTruthy();
  });
});
