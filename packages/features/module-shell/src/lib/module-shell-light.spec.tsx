/**
 * @jest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentType, ReactNode } from 'react';
import { ModuleShell } from './module-shell';
import type { ModuleNavItem } from './module-shell.types';

let mockDesktop = false;
jest.mock('@enterprise-platform/feature-chat', () => ({
  ChatLauncher: () => <div data-testid="chat-launcher" />,
}));
jest.mock('@enterprise-platform/feature-chat/user-avatar', () => ({
  UserAvatar: () => null,
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  AppIcon: ({ fallback: Fallback, className }: { fallback: ComponentType<{ className?: string }>; className?: string }) => (
    <Fallback className={className} />
  ),
  DesktopAssistantInvite: () => null,
  OpenInAppPrompt: () => null,
  NotificationBell: () => null,
  NotificationProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  SearchableSelect: () => null,
  SessionKeepAlive: () => null,
  useDesktopEmbed: () => mockDesktop,
}));
jest.mock('./assistant-launcher', () => ({ AssistantLauncher: () => null, useCreateTask: () => undefined }));
jest.mock('./assistant-chat', () => ({ useUnreadSummary: () => undefined }));
jest.mock('./module-switcher', () => ({ ModuleSwitcher: () => null }));
jest.mock('./use-shell-session', () => ({
  initialsOfName: () => 'TV',
  useShellSession: () => ({ principal: undefined, loggingOut: false, logoutError: undefined, logout: jest.fn() }),
}));

const NAV: readonly ModuleNavItem<'a' | 'b'>[] = [
  { id: 'a', label: 'Trang A' },
  { id: 'b', label: 'Trang B' },
];

function shell(props: Partial<Parameters<typeof ModuleShell<'a' | 'b'>>[0]> = {}) {
  return render(
    <ModuleShell<'a' | 'b'> moduleKey="test" title="Thử" appearance="light" nav={NAV} view="a" onViewChange={jest.fn()} {...props}>
      <p>nội dung</p>
    </ModuleShell>,
  );
}

const pinned = (container: HTMLElement) => container.querySelector('[data-shell-region="pinned-footer"]');

describe('ModuleShell light: vùng cố định cuối thanh bên (TC-FB-15)', () => {
  it('module không khai pinnedFooter thì không sinh vùng nào (module khác không đổi)', () => {
    const { container } = shell();
    expect(pinned(container)).toBeNull();
  });

  it('có pinnedFooter thì nằm trong thanh bên, ngoài vùng cuộn của menu, trước hàng nút chân', () => {
    const { container } = shell({ pinnedFooter: <button type="button">Kho hàng</button> });
    const region = pinned(container) as HTMLElement;
    expect(region).not.toBeNull();
    const sidebar = screen.getByRole('navigation', { name: 'Điều hướng Thử' });
    expect(sidebar.contains(region)).toBe(true);
    expect(within(region).getByRole('button', { name: 'Kho hàng' })).toBeTruthy();
    // Vùng cuộn chứa menu không chứa vùng cố định.
    const menuItem = screen.getByRole('button', { name: 'Trang A' });
    const scroll = menuItem.parentElement?.parentElement as HTMLElement;
    expect(scroll.contains(region)).toBe(false);
    // Đứng sau vùng cuộn, trước hàng chân.
    expect(scroll.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const home = within(sidebar).getByRole('link', { name: 'Trang chủ' });
    expect(region.compareDocumentPosition(home) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('thanh bên thu gọn vẫn hiện vùng cố định', () => {
    const { container } = shell({
      collapsible: true,
      collapsed: true,
      pinnedFooter: <button type="button" aria-label="Kho hàng">K</button>,
    });
    const region = pinned(container) as HTMLElement;
    expect(within(region).getByRole('button', { name: 'Kho hàng' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mở rộng thanh bên' })).toBeTruthy();
  });

  it('navSwitcher nằm đầu vùng cuộn, trước danh sách menu', () => {
    shell({ navSwitcher: <div>bộ chuyển</div> });
    const switcher = screen.getByText('bộ chuyển');
    const item = screen.getByRole('button', { name: 'Trang A' });
    expect(switcher.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('mục menu vẫn chọn được như cũ', () => {
    const onViewChange = jest.fn();
    shell({ onViewChange });
    screen.getByRole('button', { name: 'Trang B' }).click();
    expect(onViewChange).toHaveBeenCalledWith('b');
  });
});

describe('ModuleShell light: dòng ở mục riêng của thanh bên không có chú thích mô tả', () => {
  const section = (title?: string) => ({
    id: 'modules',
    title: 'Ứng dụng đang dùng',
    items: [{ id: 'inventory', label: 'Kho vật tư', title, onSelect: jest.fn() }],
  });

  it('không truyền title thì rê chuột không có chú thích', () => {
    shell({ sidebarSections: [section()] });
    const row = screen.getByRole('button', { name: 'Kho vật tư' });
    expect(row.getAttribute('title')).toBeNull();
    expect(row.querySelector('[title]')).toBeNull();
  });

  it('thanh bên thu gọn thì chú thích là tên dòng (nút chỉ còn biểu tượng)', () => {
    shell({ collapsible: true, collapsed: true, sidebarSections: [section()] });
    expect(screen.getByRole('button', { name: 'Kho vật tư' }).getAttribute('title')).toBe('Kho vật tư');
  });

  it('nơi gọi tự truyền title thì vẫn dùng', () => {
    shell({ sidebarSections: [section('Đang dùng 3 kho')] });
    expect(screen.getByRole('button', { name: 'Kho vật tư' }).getAttribute('title')).toBe('Đang dùng 3 kho');
  });
});

describe('ModuleShell light: chế độ nhúng trong khung xử lý của trợ lý máy tính', () => {
  afterEach(() => {
    mockDesktop = false;
  });

  it('web thường: có thanh bên, nút chat nổi và bậc Trang chủ', async () => {
    shell({ crumbs: ['Chi tiết'] });
    expect(screen.getByRole('navigation', { name: 'Điều hướng Thử' })).toBeTruthy();
    expect(await screen.findByTestId('chat-launcher')).toBeTruthy();
  });

  it('trong trợ lý: không thanh bên, không nút chat nổi, breadcrumb không có Trang chủ (về /dashboard là ra trình duyệt)', () => {
    mockDesktop = true;
    shell({ crumbs: ['Chi tiết'] });
    expect(screen.queryByRole('navigation', { name: 'Điều hướng Thử' })).toBeNull();
    expect(screen.queryByTestId('chat-launcher')).toBeNull();
    const breadcrumb = screen.getByRole('navigation', { name: 'Đường dẫn' });
    expect(within(breadcrumb).queryByRole('link', { name: 'Trang chủ' })).toBeNull();
    expect(screen.getByText('nội dung')).toBeTruthy();
  });

  it('embedTabs trong trợ lý: các mục của nav thành dải tab ngang, bấm tab chuyển màn; web thường không có dải này', () => {
    mockDesktop = true;
    const onViewChange = jest.fn();
    shell({ embedTabs: true, onViewChange });
    const tabs = screen.getByRole('tablist');
    expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Trang A', 'Trang B']);
    expect(screen.getByRole('tab', { name: 'Trang A' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Trang B' }));
    expect(onViewChange).toHaveBeenCalledWith('b');
    mockDesktop = false;
    shell({ embedTabs: true });
    expect(screen.getAllByRole('tablist')).toHaveLength(1);
  });

  it('khu phân hệ của trợ lý nhớ màn con đang xem: mở lại ở màn đầu thì về đúng màn đã lưu; web thường và trang mở từ thông báo không bị đổi', () => {
    mockDesktop = true;
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.pushState({}, '', '/modules/hrm?desktop=1&tabs=1');
    const onViewChange = jest.fn();
    // Lần đầu chưa có gì lưu: ở màn đầu, không tự chuyển.
    shell({ moduleKey: 'hrm', view: 'a', onViewChange });
    expect(onViewChange).not.toHaveBeenCalled();
    // Đổi sang màn B thì được ghi nhớ.
    shell({ moduleKey: 'hrm', view: 'b', onViewChange });
    expect(window.localStorage.getItem('ep-desktop-last-view:hrm')).toBe('b');
    cleanup();
    // Mở lại app (khu nạp mới ở màn đầu): tự về màn B.
    onViewChange.mockClear();
    shell({ moduleKey: 'hrm', view: 'a', onViewChange });
    expect(onViewChange).toHaveBeenCalledWith('b');
    cleanup();
    // Đã lưu màn mà người này không còn thấy: ở màn đầu, không gọi.
    window.localStorage.setItem('ep-desktop-last-view:hrm', 'zzz');
    onViewChange.mockClear();
    shell({ moduleKey: 'hrm', view: 'a', onViewChange });
    expect(onViewChange).not.toHaveBeenCalled();
    cleanup();
    // Địa chỉ nạp không có `tabs=1` (đã đổi màn trong phiên): không tự chuyển, không ghi đè.
    window.localStorage.setItem('ep-desktop-last-view:hrm', 'b');
    window.history.pushState({}, '', '/modules/hrm/requests?desktop=1');
    shell({ moduleKey: 'hrm', view: 'a', onViewChange });
    expect(onViewChange).not.toHaveBeenCalled();
    cleanup();
    // Web thường: không đụng gì.
    mockDesktop = false;
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/modules/hrm?tabs=1');
    shell({ moduleKey: 'hrm', view: 'a', onViewChange });
    expect(onViewChange).not.toHaveBeenCalled();
    mockDesktop = false;
  });

  it('khu phân hệ của trợ lý (?tabs=1): dải tab hiện không cần prop embedTabs, và nhớ trong phiên khi đổi màn làm mất truy vấn', () => {
    mockDesktop = true;
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/modules/workspace?desktop=1&tabs=1');
    shell();
    expect(within(screen.getByRole('tablist')).getAllByRole('tab')).toHaveLength(2);
    cleanup();
    // Đổi màn trong module: địa chỉ không còn `tabs=1` nhưng khu vẫn cần dải tab.
    window.history.pushState({}, '', '/modules/workspace?desktop=1');
    shell();
    expect(screen.getByRole('tablist')).toBeTruthy();
    cleanup();
    // Trang xử lý mở từ thông báo (WebView khác, chưa có `tabs=1` trong phiên): không dải tab.
    window.sessionStorage.clear();
    shell();
    expect(screen.queryByRole('tablist')).toBeNull();
    window.history.pushState({}, '', '/');
  });
});
