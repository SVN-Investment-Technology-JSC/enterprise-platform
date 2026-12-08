/** @jest-environment jsdom */
import type { SocialDirectory } from '@enterprise-platform/contracts-social';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DIRECTORY_VIEW_KEY } from './directory.model';
import { DirectoryView } from './directory-view';

const mockLoadDirectory = jest.fn();
const mockOpenChat = jest.fn();

jest.mock('../../social-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
}));
jest.mock('../../social-discovery-api', () => ({ loadDirectory: () => mockLoadDirectory() }));
jest.mock('@enterprise-platform/feature-chat', () => ({ openChat: (...args: unknown[]) => mockOpenChat(...args) }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  AppIcon: ({ fallback: Fallback }: { fallback: () => React.ReactElement }) => <Fallback />,
}));
jest.mock('../../social-navigation', () => ({
  SocialLink: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <a href="#profile" className={className}>
      {children}
    </a>
  ),
}));
jest.mock('../user-avatar', () => ({ UserAvatar: ({ user }: { user: { name: string } }) => <i data-avatar={user.name} /> }));

const directory: SocialDirectory = {
  generatedAt: '2026-12-08T00:00:00.000Z',
  people: [
    { userId: 'u1', displayName: 'An Nguyễn', position: 'Trưởng phòng', unitName: 'Phòng Kỹ thuật', phone: '0901 234 567', email: 'an@x.vn', employeeCode: 'NV001' },
    { userId: 'u2', displayName: 'Bình Trần', position: 'Kế toán', unitName: 'Phòng Kế toán', phone: '0912345678' },
    { userId: 'u3', displayName: 'Chi Lê', unitName: 'Phòng Kỹ thuật' },
    { userId: 'u4', displayName: 'Dũng Phạm', phone: '0987000111' },
  ],
};

const renderView = async () => {
  render(<DirectoryView />);
  await screen.findByText('An Nguyễn');
};
const cards = () => screen.getAllByRole('listitem');

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  mockLoadDirectory.mockResolvedValue(directory);
});
afterEach(cleanup);

describe('DirectoryView', () => {
  it('hiện số người và số phòng ban, mỗi thẻ có chức danh, phòng ban, số điện thoại', async () => {
    await renderView();
    expect(screen.getByText('4 người · 2 phòng ban')).toBeTruthy();
    expect(cards()).toHaveLength(4);
    expect(screen.getByText('0901 234 567')).toBeTruthy();
    expect(screen.getAllByText('Phòng Kỹ thuật').length).toBeGreaterThan(0);
    // Người thiếu số hiện "Chưa cập nhật", không có nút gọi.
    expect(screen.getAllByText('Chưa cập nhật')).toHaveLength(1);
    expect(screen.queryByLabelText('Gọi Chi Lê')).toBeNull();
    expect(screen.getByLabelText('Gọi An Nguyễn').getAttribute('href')).toBe('tel:0901234567');
  });

  it('tìm theo số điện thoại (bỏ khoảng trắng) và theo tên không dấu', async () => {
    await renderView();
    const search = screen.getByLabelText('Tìm trong danh bạ');
    fireEvent.change(search, { target: { value: '0901234' } });
    expect(cards()).toHaveLength(1);
    expect(screen.getByText('An Nguyễn')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'binh tran' } });
    expect(screen.getByText('Bình Trần')).toBeTruthy();
    expect(screen.queryByText('An Nguyễn')).toBeNull();
    expect(screen.getByText('1 / 4 người · 2 phòng ban')).toBeTruthy();
  });

  it('lọc theo phòng ban rồi xoá bộ lọc khi không còn ai', async () => {
    await renderView();
    const group = screen.getByRole('group', { name: 'Lọc theo phòng ban' });
    fireEvent.click(within(group).getByRole('button', { name: /Phòng Kế toán/ }));
    expect(cards()).toHaveLength(1);
    expect(screen.getByText('Bình Trần')).toBeTruthy();
    fireEvent.click(within(group).getByRole('button', { name: /Chưa có phòng ban/ }));
    expect(screen.getByText('Dũng Phạm')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tìm trong danh bạ'), { target: { value: 'zzzz' } });
    expect(screen.getByText('Không có ai khớp với tìm kiếm.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá bộ lọc' }));
    expect(cards().length).toBeGreaterThan(0);
  });

  it('đổi sang dạng bảng, nhớ lựa chọn, bấm tiêu đề cột để sắp xếp', async () => {
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Bảng' }));
    expect(window.localStorage.getItem(DIRECTORY_VIEW_KEY)).toBe('table');
    const table = screen.getByRole('table');
    const names = () => within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0]?.textContent);
    expect(names()).toEqual(['An Nguyễn', 'Bình Trần', 'Chi Lê', 'Dũng Phạm']);
    fireEvent.click(within(table).getByRole('button', { name: /Họ tên/ }));
    expect(names()).toEqual(['Dũng Phạm', 'Chi Lê', 'Bình Trần', 'An Nguyễn']);
    expect(within(table).getByRole('columnheader', { name: /Họ tên/ }).getAttribute('aria-sort')).toBe('descending');
    cleanup();
    await renderView();
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('sao chép số điện thoại và báo "Đã sao chép"', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await renderView();
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Sao chép số của An Nguyễn'));
    });
    expect(writeText).toHaveBeenCalledWith('0901 234 567');
    expect(screen.getByLabelText('Đã sao chép số điện thoại')).toBeTruthy();
  });

  it('nhắn tin mở cuộc trò chuyện với đúng người', async () => {
    await renderView();
    fireEvent.click(screen.getByLabelText('Nhắn tin cho Bình Trần'));
    expect(mockOpenChat).toHaveBeenCalledWith({ userId: 'u2' });
  });

  it('phím / đưa con trỏ vào ô tìm', async () => {
    await renderView();
    fireEvent.keyDown(document.body, { key: '/' });
    expect(document.activeElement).toBe(screen.getByLabelText('Tìm trong danh bạ'));
  });

  it('lỗi tải hiện thông báo của máy chủ và cho thử lại', async () => {
    mockLoadDirectory.mockRejectedValueOnce(new Error('Bạn không có quyền xem danh bạ.'));
    render(<DirectoryView />);
    expect((await screen.findByRole('alert')).textContent).toContain('Bạn không có quyền xem danh bạ.');
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(screen.getByText('An Nguyễn')).toBeTruthy());
    expect(mockLoadDirectory).toHaveBeenCalledTimes(2);
  });

  it('danh bạ trống', async () => {
    mockLoadDirectory.mockResolvedValueOnce({ generatedAt: directory.generatedAt, people: [] });
    render(<DirectoryView />);
    expect(await screen.findByText('Danh bạ chưa có ai.')).toBeTruthy();
  });
});
