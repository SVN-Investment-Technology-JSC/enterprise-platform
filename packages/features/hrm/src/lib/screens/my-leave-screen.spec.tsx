/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { HrmMyCompOff, HrmMyLeaveBalanceRow, HrmMyLeaveBalances } from '@enterprise-platform/contracts-hrm';
import { HrmApiError } from '../hrm-api';
import { myLeaveApi } from '../hrm-my-leave-api';
import MyLeaveScreen from './my-leave-screen';

const mockActions = new Set<string>();
let mockLoading = false;
jest.mock('../hrm-permissions', () => ({
  useHrmPermissions: () => ({
    actions: [...mockActions],
    loading: mockLoading,
    error: '',
    displayName: '',
    can: (p: string) => mockActions.has(p),
    any: (list: readonly string[]) => list.some((p) => mockActions.has(p)),
  }),
}));
jest.mock('../hrm-my-leave-api', () => ({ myLeaveApi: { balances: jest.fn(), compOff: jest.fn() } }));

const api = myLeaveApi as jest.Mocked<typeof myLeaveApi>;
const year = new Date().getFullYear();

const row = (over: Partial<HrmMyLeaveBalanceRow>): HrmMyLeaveBalanceRow => ({
  id: 'b1',
  tenantId: 't',
  employeeId: 'me',
  leaveTypeId: 'type-al',
  leaveTypeCode: 'AL',
  leaveTypeName: 'Phép năm',
  isAnnual: true,
  year,
  openingBalance: 3,
  accrued: 8,
  used: 2,
  pending: 1,
  adjusted: 1,
  remaining: 10,
  available: 9,
  carryoverRemaining: 1.5,
  carryoverExpiryDate: `${year}-03-31`,
  entitlement: 12,
  carryover: 3,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});
const balances = (over: Partial<HrmMyLeaveBalances> = {}): HrmMyLeaveBalances => ({
  year,
  employeeId: 'me',
  summary: {
    openingBalance: 3,
    accrued: 8,
    adjusted: 1,
    entitlement: 12,
    used: 2,
    pending: 1,
    remaining: 10,
    available: 9,
    carryoverRemaining: 1.5,
    carryoverExpiryDate: `${year}-03-31`,
  },
  balances: [row({}), row({ id: 'b2', leaveTypeId: 'type-sk', leaveTypeCode: 'SK', leaveTypeName: 'Nghỉ ốm có quỹ', isAnnual: false, openingBalance: 0, accrued: 5, used: 1, pending: 0, adjusted: 0, remaining: 4 })],
  ...over,
});
const compOff = (over: Partial<HrmMyCompOff> = {}): HrmMyCompOff => ({
  enabled: true,
  employeeId: 'me',
  asOf: '2026-12-01',
  available: 3,
  reserved: 1,
  usageStepDays: 0.5,
  nextExpiry: { days: 1.5, on: '2026-12-31' },
  lots: [
    { lotId: 'l1', openedOn: '2026-10-01', expiresOn: '2027-04-30', granted: 1, remaining: 1, expired: false },
    { lotId: 'l2', openedOn: '2026-11-01', expiresOn: '2026-12-31', granted: 2, remaining: 1.5, expired: false },
  ],
  entries: [
    { id: 'e1', kind: 'ACCRUAL', days: 2, occurredOn: '2026-11-01', lotId: 'l2', expiresOn: '2026-12-31', periodMonth: '2026-10', sourceHours: 63, capHours: 40, excessHours: 23, requestId: null, reason: null, source: null, createdAt: '2026-11-01T01:00:00.000Z' },
    { id: 'e2', kind: 'ADJUST', days: -0.5, occurredOn: '2026-11-20', lotId: 'l2', expiresOn: null, periodMonth: null, sourceHours: null, capHours: null, excessHours: null, requestId: null, reason: 'Trừ nhầm lô', source: 'MANUAL', createdAt: '2026-11-20T01:00:00.000Z' },
  ],
  pagination: { page: 1, pageSize: 10, total: 25 },
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockActions.clear();
  mockLoading = false;
  api.balances.mockResolvedValue(balances());
  api.compOff.mockResolvedValue(compOff());
});

describe('Phép của tôi', () => {
  it('không có quyền hrm.self.leave: báo không có quyền và không gọi API', async () => {
    mockActions.add('hrm.self.read');
    mockActions.add('hrm.leave.read');
    mockActions.add('hrm.comp_off.view');
    render(<MyLeaveScreen />);
    expect(screen.getByRole('alert').textContent).toContain('Bạn chưa được cấp quyền xem phép năm và quỹ nghỉ bù của chính mình.');
    await new Promise((r) => setTimeout(r, 0));
    expect(api.balances).not.toHaveBeenCalled();
    expect(api.compOff).not.toHaveBeenCalled();
  });

  it('đang tải quyền: chưa gọi API', async () => {
    mockLoading = true;
    mockActions.add('hrm.self.leave');
    render(<MyLeaveScreen />);
    await new Promise((r) => setTimeout(r, 0));
    expect(api.balances).not.toHaveBeenCalled();
  });

  it('phép năm: thẻ tóm tắt, bảng theo loại, ngày bảo lưu dd/MM/yyyy', async () => {
    mockActions.add('hrm.self.leave');
    render(<MyLeaveScreen />);
    await waitFor(() => expect(screen.getByTestId('leave-stat-remaining').textContent).toContain('10'));
    expect(api.balances).toHaveBeenCalledWith(year);
    expect(screen.getByTestId('leave-stat-opening').textContent).toContain('3');
    expect(screen.getByTestId('leave-stat-accrued').textContent).toContain('8');
    expect(screen.getByTestId('leave-stat-used').textContent).toContain('2');
    expect(screen.getByTestId('leave-stat-pending').textContent).toContain('1');
    expect(screen.getByTestId('leave-stat-remaining').textContent).toContain('Dùng ngay được 9 ngày');
    expect(screen.getByTestId('leave-stat-carryover').textContent).toContain('1,5');
    expect(screen.getByTestId('leave-stat-carryover').textContent).toContain(`Dùng trước ngày 31/03/${year}`);
    const table = screen.getByTestId('my-leave-balances');
    expect(within(table).getByText('Phép năm')).toBeTruthy();
    expect(within(table).getByText('Nghỉ ốm có quỹ')).toBeTruthy();
  });

  it('đổi năm gọi lại API đúng năm', async () => {
    mockActions.add('hrm.self.leave');
    render(<MyLeaveScreen />);
    await waitFor(() => expect(api.balances).toHaveBeenCalledWith(year));
    const section = screen.getByTestId('my-annual-leave');
    fireEvent.click(within(section).getByRole('textbox'));
    fireEvent.click(await screen.findByRole('option', { name: `Năm ${year - 1}` }));
    await waitFor(() => expect(api.balances).toHaveBeenCalledWith(year - 1));
  });

  it('bảng sắp xếp được mọi cột: bấm tiêu đề đổi thứ tự tăng, giảm, bỏ sắp xếp', async () => {
    mockActions.add('hrm.self.leave');
    render(<MyLeaveScreen />);
    const table = await screen.findByTestId('my-leave-balances');
    const names = () => within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0]?.textContent);
    expect(names()).toEqual(['Phép năm', 'Nghỉ ốm có quỹ']);
    const header = within(table).getByRole('columnheader', { name: /Còn lại/ });
    fireEvent.click(within(header).getByRole('button'));
    expect(header.getAttribute('aria-sort')).toBe('ascending');
    expect(names()).toEqual(['Nghỉ ốm có quỹ', 'Phép năm']);
    fireEvent.click(within(header).getByRole('button'));
    expect(header.getAttribute('aria-sort')).toBe('descending');
    expect(names()).toEqual(['Phép năm', 'Nghỉ ốm có quỹ']);
    fireEvent.click(within(header).getByRole('button'));
    expect(header.getAttribute('aria-sort')).toBe('none');
  });

  it('kéo giãn cột bằng phím mũi tên và bấm đúp để về mặc định', async () => {
    mockActions.add('hrm.self.leave');
    render(<MyLeaveScreen />);
    const table = await screen.findByTestId('my-leave-balances');
    const col = () => table.querySelectorAll('col')[0] as HTMLElement;
    expect(col().style.width).toBe('220px');
    const handle = within(table).getByRole('separator', { name: 'Đổi độ rộng cột Loại phép' });
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(col().style.width).toBe('236px');
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(col().style.width).toBe('204px');
    fireEvent.doubleClick(handle);
    expect(col().style.width).toBe('220px');
  });

  it('quỹ nghỉ bù: số dư, giữ chỗ, hạn gần nhất, bảng lô và sổ giao dịch ngày dd/MM/yyyy', async () => {
    mockActions.add('hrm.self.leave');
    render(<MyLeaveScreen />);
    await waitFor(() => expect(screen.getByTestId('comp-stat-available').textContent).toContain('3'));
    expect(api.compOff).toHaveBeenCalledWith(1, 10);
    expect(screen.getByTestId('comp-stat-reserved').textContent).toContain('1');
    expect(screen.getByTestId('comp-stat-expiry').textContent).toContain('Dùng trước ngày 31/12/2026');
    const lots = screen.getByTestId('my-comp-off-lots');
    expect(within(lots).getByText('30/04/2027')).toBeTruthy();
    expect(within(lots).getByText('Sắp hết hạn (còn 30 ngày)')).toBeTruthy();
    const entries = screen.getByTestId('my-comp-off-entries');
    expect(within(entries).getByText('01/11/2026')).toBeTruthy();
    expect(within(entries).getByText('Điều chỉnh giảm')).toBeTruthy();
    expect(within(entries).getByText('-0,5')).toBeTruthy();
    expect(within(entries).getByText('Trừ nhầm lô')).toBeTruthy();
    expect(screen.getByText('Trang 1/3')).toBeTruthy();
  });

  it('phân trang sổ giao dịch gọi trang kế tiếp và quay lại', async () => {
    mockActions.add('hrm.self.leave');
    render(<MyLeaveScreen />);
    await screen.findByText('Trang 1/3');
    expect((screen.getByRole('button', { name: 'Trước' }) as HTMLButtonElement).disabled).toBe(true);
    api.compOff.mockResolvedValueOnce(compOff({ pagination: { page: 2, pageSize: 10, total: 25 } }));
    fireEvent.click(screen.getByRole('button', { name: 'Sau' }));
    await waitFor(() => expect(api.compOff).toHaveBeenLastCalledWith(2, 10));
    await screen.findByText('Trang 2/3');
    fireEvent.click(screen.getByRole('button', { name: 'Trước' }));
    await waitFor(() => expect(api.compOff).toHaveBeenLastCalledWith(1, 10));
  });

  it('quỹ nghỉ bù đang tắt: báo rõ, không dựng bảng lô và sổ', async () => {
    mockActions.add('hrm.self.leave');
    api.compOff.mockResolvedValue(compOff({ enabled: false, available: 0, reserved: 0, lots: [], entries: [], nextExpiry: null, pagination: { page: 1, pageSize: 10, total: 0 } }));
    render(<MyLeaveScreen />);
    expect((await screen.findByTestId('my-comp-off-disabled')).textContent).toContain('Công ty chưa bật quỹ nghỉ bù');
    expect(screen.queryByTestId('my-comp-off-lots')).toBeNull();
    expect(screen.queryByTestId('my-comp-off-entries')).toBeNull();
    // Phép năm vẫn hiện bình thường.
    expect(await screen.findByTestId('my-leave-balances')).toBeTruthy();
  });

  it('tài khoản chưa liên kết hồ sơ nhân sự: hiện lời báo của máy chủ, không bảng', async () => {
    mockActions.add('hrm.self.leave');
    const error = new HrmApiError('Tài khoản chưa được liên kết hồ sơ nhân viên', 404, 'HRM_EMPLOYEE_NOT_FOUND');
    api.balances.mockRejectedValue(error);
    api.compOff.mockRejectedValue(error);
    render(<MyLeaveScreen />);
    await waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(Array(2).fill('Tài khoản chưa được liên kết hồ sơ nhân viên')));
  });

  it('chưa có loại phép năm: nói rõ thay vì bảng số 0', async () => {
    mockActions.add('hrm.self.leave');
    api.balances.mockResolvedValue(balances({ summary: null, balances: [] }));
    render(<MyLeaveScreen />);
    expect(await screen.findByText(new RegExp(`Công ty chưa cấu hình loại phép năm áp dụng cho bạn trong năm ${year}`))).toBeTruthy();
    expect(screen.getByText('Chưa có quỹ phép nào trong năm này.')).toBeTruthy();
  });
});
