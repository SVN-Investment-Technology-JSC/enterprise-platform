/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SystemAnnouncementDialog } from './system-announcement-dialog';

const mockAuthFetch = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  formatDateTime: () => '25/12/2026 09:00',
}));

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

describe('SystemAnnouncementDialog (Bảng điều khiển ?announcement=<id>)', () => {
  beforeEach(() => mockAuthFetch.mockReset());
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('không có tham số thì không hiện gì, không gọi máy chủ', () => {
    window.history.replaceState(null, '', '/dashboard');
    const { container } = render(<SystemAnnouncementDialog />);
    expect(container.textContent).toBe('');
    expect(mockAuthFetch).not.toHaveBeenCalled();
  });

  it('mở hộp với nội dung đầy đủ; đóng thì bỏ tham số khỏi địa chỉ, giữ phần còn lại', async () => {
    window.history.replaceState(null, '', `/dashboard?announcement=${ID}&x=1#chat/c1`);
    mockAuthFetch.mockResolvedValue(
      reply({ id: ID, kind: 'maintenance', title: 'Bảo trì hệ thống', body: 'Dòng 1\nDòng 2', createdAt: '2026-12-25T02:00:00.000Z' }),
    );
    render(<SystemAnnouncementDialog />);
    expect(await screen.findByText('Bảo trì hệ thống')).toBeTruthy();
    expect(screen.getByText(/Dòng 1/).textContent).toBe('Dòng 1\nDòng 2');
    expect(screen.getByText('Bảo trì · 25/12/2026 09:00')).toBeTruthy();
    expect(mockAuthFetch.mock.calls[0]?.[0]).toBe(`/api/platform/v1/announcements/${ID}`);

    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    await waitFor(() => expect(screen.queryByText('Bảo trì hệ thống')).toBeNull());
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe('/dashboard?x=1#chat/c1');
  });

  it('thông báo không thuộc doanh nghiệp mình (404) thì báo không tìm thấy', async () => {
    window.history.replaceState(null, '', `/dashboard?announcement=${ID}`);
    mockAuthFetch.mockResolvedValue(reply({ message: 'x' }, 404));
    render(<SystemAnnouncementDialog />);
    expect(await screen.findByText('Không tìm thấy thông báo.')).toBeTruthy();
  });

  it('tham số hỏng thì bỏ đi, không mở hộp', () => {
    window.history.replaceState(null, '', '/dashboard?announcement=abc');
    render(<SystemAnnouncementDialog />);
    expect(mockAuthFetch).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });
});
