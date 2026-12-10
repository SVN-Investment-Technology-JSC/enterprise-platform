import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { hrmFetch as realFetch } from '../hrm-api';
import { AbsentDaysDialog, pendingAbsentDaysText } from './absent-days-panel';

jest.mock('../hrm-api', () => {
  const actual = jest.requireActual('../hrm-api');
  return { ...actual, hrmFetch: jest.fn() };
});
const hrmFetch = realFetch as unknown as jest.Mock;

const row = (id: string, name: string, status: string, over: Record<string, unknown> = {}) => ({
  id,
  employeeId: `emp-${id}`,
  employeeCode: `NV${id}`,
  employeeName: name,
  departmentName: 'Kỹ thuật',
  date: '2026-11-17',
  shiftName: 'Ca sáng',
  shiftStart: '07:30',
  shiftEnd: '11:30',
  absentMinutes: 240,
  status,
  confirmedAt: null,
  ...over,
});
const data = {
  rows: [row('1', 'An', 'PENDING'), row('2', 'Bình', 'PENDING', { date: '2026-11-18' }), row('3', 'Cường', 'CONFIRMED'), row('4', 'Dung', 'RESOLVED')],
  counts: { PENDING: 2, CONFIRMED: 1, RESOLVED: 1 },
};

describe('AbsentDaysDialog: xác nhận ngày vắng cả ca', () => {
  beforeEach(() => {
    hrmFetch.mockReset();
    hrmFetch.mockImplementation(async (path: string) => (path.includes('/absent-days?') ? { data: data } : { data: { updated: 1 } }));
  });

  it('mặc định chỉ hiện ngày chờ xác nhận, có số lượng theo trạng thái và liên kết tạo đơn vắng mặt / giải trình công', async () => {
    render(<AbsentDaysDialog month="2026-11" locked={false} onClose={jest.fn()} onChanged={jest.fn()} />);
    const table = await screen.findByTestId('absent-days-table');
    expect(within(table).getAllByRole('row')).toHaveLength(3); // tiêu đề + 2 ngày chờ
    expect(screen.getByRole('button', { name: 'Chờ xác nhận (2)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tất cả (4)' })).toBeTruthy();
    const links = within(table).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links.some((h) => h?.includes('new=absence') && h.includes('from=07%3A30') && h.includes('to=11%3A30') && h.includes('employee=emp-1'))).toBe(true);
    expect(links.some((h) => h?.includes('new=correction') && h.includes('date=2026-11-17'))).toBe(true);
  });

  it('xác nhận từng dòng, xác nhận đã chọn và xác nhận tất cả gọi đúng API', async () => {
    const changed = jest.fn();
    render(<AbsentDaysDialog month="2026-11" locked={false} onClose={jest.fn()} onChanged={changed} />);
    await screen.findByTestId('absent-days-table');
    fireEvent.click(screen.getAllByRole('button', { name: 'Xác nhận' })[0]);
    await waitFor(() => expect(hrmFetch).toHaveBeenCalledWith('/timesheet-months/2026-11/absent-days/confirm', { method: 'POST', body: JSON.stringify({ ids: ['1'] }) }));
    fireEvent.click(screen.getByLabelText('Chọn Bình ngày 18/11/2026'));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đã chọn (1)' }));
    await waitFor(() => expect(hrmFetch).toHaveBeenCalledWith('/timesheet-months/2026-11/absent-days/confirm', { method: 'POST', body: JSON.stringify({ ids: ['2'] }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận tất cả (2)' }));
    await waitFor(() => expect(hrmFetch).toHaveBeenCalledWith('/timesheet-months/2026-11/absent-days/confirm', { method: 'POST', body: JSON.stringify({ all: true }) }));
    expect(changed).toHaveBeenCalled();
  });

  it('đã xác nhận có nút Mở lại; tháng đã chốt công thì không có nút xác nhận', async () => {
    const { unmount } = render(<AbsentDaysDialog month="2026-11" locked={false} onClose={jest.fn()} onChanged={jest.fn()} />);
    await screen.findByTestId('absent-days-table');
    fireEvent.click(screen.getByRole('button', { name: 'Đã xác nhận (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mở lại' }));
    await waitFor(() => expect(hrmFetch).toHaveBeenCalledWith('/timesheet-months/2026-11/absent-days/reopen', { method: 'POST', body: JSON.stringify({ ids: ['3'] }) }));
    unmount();
    render(<AbsentDaysDialog month="2026-11" locked onClose={jest.fn()} onChanged={jest.fn()} />);
    await screen.findByTestId('absent-days-table');
    expect(screen.queryByRole('button', { name: 'Xác nhận' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Xác nhận tất cả (2)' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('câu báo chặn chốt khớp máy chủ', () => {
    expect(pendingAbsentDaysText(3)).toBe('còn 3 ngày vắng cả ca chờ xác nhận');
  });
});
