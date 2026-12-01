/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { hrmFetch } from '../../hrm-api';
import { downloadPayrollWorkbook } from '../../hrm-xlsx';
import { TimesheetReportPanel } from './timesheet-report-panel';

jest.mock('../../hrm-api', () => {
  const actual = jest.requireActual('../../hrm-api');
  return { ...actual, hrmFetch: jest.fn() };
});
jest.mock('../../hrm-xlsx', () => ({ downloadPayrollWorkbook: jest.fn() }));
jest.mock('../toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;
const exportMock = downloadPayrollWorkbook as jest.MockedFunction<typeof downloadPayrollWorkbook>;

const day = (date: string, over: Record<string, unknown> = {}) => ({
  date,
  kind: 'WORK',
  status: 'PRESENT',
  scheduledMinutes: 480,
  workdayUnits: 1,
  leave: null,
  tripId: null,
  sources: [],
  anomalies: [],
  ...over,
});

const employee = (id: string, name: string, trip: boolean) => ({
  employeeId: id,
  employeeCode: id.toUpperCase(),
  employeeName: name,
  departmentName: 'Phòng A',
  positionName: 'Chuyên viên',
  days: {
    '2026-10-01': day('2026-10-01'),
    '2026-10-02': trip ? day('2026-10-02', { status: 'TRIP', tripId: 't', sources: [{ kind: 'TRIP', minutes: 480 }] }) : day('2026-10-02'),
  },
  standard: { mode: 'DYNAMIC', workdays: 24.5 },
  totals: { otMinutes: 0 },
});

beforeEach(() => {
  fetchMock.mockReset();
  exportMock.mockReset();
  fetchMock.mockImplementation((async (path: string) => {
    if (path === '/reports/filter-options') return { data: { departments: [], employees: [], leaveTypes: [] } };
    if (path.startsWith('/timesheet-board'))
      return {
        data: {
          calendar: [
            { date: '2026-10-01', weekday: 4, kind: 'WORK' },
            { date: '2026-10-02', weekday: 5, kind: 'WORK' },
          ],
          employees: [employee('e1', 'Bình', true), employee('e2', 'An', false)],
          meta: { total: 2, page: 1, pageSize: 200 },
        },
      };
    if (path.startsWith('/reports/')) return { data: { rows: [] } };
    if (path.startsWith('/comp-off/month-report')) return { data: { month: '2026-10', policyEnabled: false, fundEnabled: false, locked: false, rows: [] } };
    return { data: {} };
  }) as never);
});

describe('TimesheetReportPanel', () => {
  it('chưa xem bảng thì chưa xuất được; xem bảng rồi thì hiện bảng xem trước đúng ký hiệu', async () => {
    render(<TimesheetReportPanel />);
    expect((screen.getByRole('button', { name: /Xuất Excel/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Xem bảng/ }));
    await screen.findByText('Bình');
    expect(screen.getByText('CT')).toBeTruthy();
    expect(screen.getByText('Chức vụ')).toBeTruthy();
  });

  it('bấm tiêu đề cột thì sắp xếp, và xuất theo đúng thứ tự đang xem', async () => {
    render(<TimesheetReportPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Xem bảng/ }));
    await screen.findByText('Bình');
    fireEvent.click(screen.getByText('Họ và tên'));
    const names = screen.getAllByRole('row').map((r) => r.textContent ?? '');
    expect(names.findIndex((t) => t.includes('An'))).toBeLessThan(names.findIndex((t) => t.includes('Bình')));
    fireEvent.click(screen.getByRole('button', { name: /Xuất Excel/ }));
    expect(exportMock).toHaveBeenCalledTimes(1);
    const workbook = exportMock.mock.calls[0]![1];
    expect(workbook.sheets.map((s) => s.name)).toEqual(['TH', 'CT', 'LTG-CĐ', 'QUY-NB']);
  });

  it('tắt trang phụ thì file xuất chỉ còn trang TH', async () => {
    render(<TimesheetReportPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Xem bảng/ }));
    await screen.findByText('Bình');
    fireEvent.click(screen.getByLabelText(/Trang CT/));
    fireEvent.click(screen.getByLabelText(/Trang LTG-CĐ/));
    fireEvent.click(screen.getByLabelText(/Trang QUY-NB/));
    fireEvent.click(screen.getByRole('button', { name: /Xuất Excel/ }));
    expect(exportMock.mock.calls[0]![1].sheets.map((s) => s.name)).toEqual(['TH']);
  });
});
