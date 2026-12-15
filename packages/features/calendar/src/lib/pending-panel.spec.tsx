/** @jest-environment jsdom */
import type { CalendarPendingItem } from '@enterprise-platform/contracts-calendar';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { PendingPanel } from './pending-panel';

const item = (over: Partial<CalendarPendingItem> = {}): CalendarPendingItem => ({
  key: 'LEAVE:1',
  kind: 'LEAVE',
  requestId: '1',
  subjectUserId: 'u1',
  subjectName: 'Nguyễn Văn An',
  title: 'Phép năm',
  fromDate: '2026-12-10',
  toDate: '2026-12-12',
  halfDay: false,
  approverNames: ['Hồ Thọ'],
  color: '#f59e0b',
  link: '/modules/hrm/approvals?type=leave&request=1',
  ...over,
});

const props = { loading: false, error: '', open: false, onToggle: jest.fn(), onOpen: jest.fn() };

describe('PendingPanel', () => {
  it('rộng: luôn mở, tiêu đề có tổng số, mỗi đơn có người, loại, khoảng ngày và người chờ duyệt', () => {
    render(<PendingPanel {...props} items={[item()]} collapsible={false} />);
    const panel = screen.getByRole('complementary', { name: 'Đơn chờ duyệt' });
    expect(within(panel).getByRole('heading', { name: /Chờ duyệt \(1\)/ })).toBeTruthy();
    expect(within(panel).getByText('Nguyễn Văn An')).toBeTruthy();
    expect(within(panel).getByText('Phép năm')).toBeTruthy();
    expect(within(panel).getByText('10/12 - 12/12 (3 ngày)')).toBeTruthy();
    expect(within(panel).getByText('Chờ Hồ Thọ')).toBeTruthy();
  });

  it('hẹp: thu gọn thì chỉ có nút tiêu đề; bấm để mở', () => {
    const onToggle = jest.fn();
    const { rerender } = render(<PendingPanel {...props} onToggle={onToggle} items={[item()]} collapsible />);
    const head = screen.getByRole('button', { name: /Chờ duyệt \(1\)/ });
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Nguyễn Văn An')).toBeNull();
    fireEvent.click(head);
    expect(onToggle).toHaveBeenCalled();
    rerender(<PendingPanel {...props} onToggle={onToggle} items={[item()]} collapsible open />);
    expect(screen.getByRole('button', { name: /Chờ duyệt \(1\)/ }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Nguyễn Văn An')).toBeTruthy();
  });

  it('trống thì có câu ngắn; lỗi thì báo; đơn không có đường dẫn thì không bấm được', () => {
    const { rerender } = render(<PendingPanel {...props} items={[]} collapsible={false} />);
    expect(screen.getByText('Không có đơn chờ duyệt')).toBeTruthy();
    rerender(<PendingPanel {...props} items={[]} error="Lỗi mạng" collapsible={false} />);
    expect(screen.getByText('Lỗi mạng')).toBeTruthy();
    rerender(<PendingPanel {...props} items={[item({ link: 'https://evil.test' })]} collapsible={false} />);
    expect((screen.getByText('Nguyễn Văn An').closest('button') as HTMLButtonElement).disabled).toBe(true);
  });
});
