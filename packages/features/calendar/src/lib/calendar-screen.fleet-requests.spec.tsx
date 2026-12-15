/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CalendarApi } from './calendar-api';
import { PREFS_KEY } from './calendar-prefs';
import { CalendarScreen } from './calendar-screen';
import { fakeApi, SCOPE_STAFF } from '../test-support/fixtures';

const vehicle = { id: 'v1', plateNo: '51A-123.45', name: 'Innova', seats: 7, color: '#0ea5e9', active: true, sortOrder: 1, note: null };

beforeEach(() => window.localStorage.setItem(PREFS_KEY, JSON.stringify({ tab: 'fleet', fleetView: 'month', roomsView: 'month' })));
afterEach(() => window.localStorage.clear());

async function setup(scope: Record<string, unknown>, extra: Record<string, unknown> = {}, props: Partial<Parameters<typeof CalendarScreen>[0]> = {}) {
  const fake = fakeApi({ scope: jest.fn(async () => ({ ...SCOPE_STAFF, ...scope })), fleet: jest.fn(async () => ({ vehicles: [vehicle], drivers: [] })), ...extra });
  render(<CalendarScreen api={fake as unknown as CalendarApi} {...props} />);
  await waitFor(() => expect(screen.queryByText(/Đang tải Lịch biểu/)).toBeNull());
  return fake;
}

describe('Tab Điều xe: nút theo quyền', () => {
  it('chỉ xem: không có Đăng ký xe, Chờ duyệt, Điều xe', async () => {
    const fake = await setup({});
    await screen.findByRole('grid', { name: 'Lịch tháng' });
    for (const name of [/Đăng ký xe/, /Chờ duyệt/, /Đăng ký của tôi/]) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(fake.fleetRequests).not.toHaveBeenCalled();
  });

  it('người đăng ký (luồng bật): có Đăng ký xe và Đăng ký của tôi; không hỏi danh sách chờ duyệt; bấm mở biểu mẫu', async () => {
    const fake = await setup({ canRequestFleet: true, fleetRequestsEnabled: true, fleetRequestsAvailable: true });
    expect(await screen.findByRole('button', { name: 'Đăng ký của tôi' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Chờ duyệt/ })).toBeNull();
    expect(fake.fleetRequests).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Đăng ký xe$/ }));
    expect(await screen.findByRole('dialog', { name: 'Đăng ký xe' })).toBeTruthy();
  });

  it('luồng tắt: người đăng ký không còn nút Đăng ký xe', async () => {
    await setup({ canRequestFleet: true, fleetRequestsEnabled: false, fleetRequestsAvailable: true });
    await screen.findByRole('grid', { name: 'Lịch tháng' });
    expect(screen.queryByRole('button', { name: /^Đăng ký xe$/ })).toBeNull();
  });

  it('chưa có bảng trong cơ sở dữ liệu: không nút nào dù có quyền', async () => {
    await setup({ canRequestFleet: true, canApproveFleet: true, fleetRequestsEnabled: false, fleetRequestsAvailable: false });
    await screen.findByRole('grid', { name: 'Lịch tháng' });
    expect(screen.queryByRole('button', { name: /Đăng ký xe|Chờ duyệt|Đăng ký của tôi/ })).toBeNull();
  });

  it('người duyệt: nút Chờ duyệt kèm số đăng ký đang chờ', async () => {
    const fake = await setup({ canRequestFleet: true, canApproveFleet: true, fleetRequestsEnabled: true, fleetRequestsAvailable: true }, { fleetRequests: jest.fn(async () => ({ requests: [{ id: 'a' }, { id: 'b' }] })) });
    expect(await screen.findByRole('button', { name: 'Chờ duyệt (2)' })).toBeTruthy();
    expect(fake.fleetRequests).toHaveBeenCalledWith('queue');
  });

  it('nút Điều xe (điều chỉnh, điều xe trực tiếp) theo cờ canDispatch của máy chủ; quyền cấu hình Lịch biểu một mình không đủ', async () => {
    await setup({ canManage: true, canDispatch: false });
    await screen.findByRole('grid', { name: 'Lịch tháng' });
    // Chỉ còn nút ở thanh bên (tab), không có nút "Điều xe" trên thanh công cụ.
    expect(screen.getAllByRole('button', { name: 'Điều xe' })).toHaveLength(1);
  });

  it('người trong danh sách điều chỉnh (canDispatch) thấy nút Điều xe trên thanh công cụ', async () => {
    await setup({ canDispatch: true });
    await screen.findByRole('grid', { name: 'Lịch tháng' });
    expect(screen.getAllByRole('button', { name: /Điều xe/ }).length).toBeGreaterThanOrEqual(2);
  });

  it('liên kết thông báo ?fleetRequest=<id>: sang tab Điều xe và mở hộp đăng ký', async () => {
    window.localStorage.clear();
    const fake = await setup(
      { canRequestFleet: true, canApproveFleet: true, fleetRequestsEnabled: true, fleetRequestsAvailable: true },
      { fleetRequest: jest.fn(async () => ({ id: 'zz', requesterName: 'An', requesterUserId: 'u-an', status: 'PENDING', priority: 'NORMAL', startAt: new Date(2026, 11, 21, 8).toISOString(), endAt: new Date(2026, 11, 21, 17).toISOString(), destination: 'Tây Ninh', purpose: 'Khảo sát', projects: [], passengerUsers: [], notifyUsers: [], origin: null, passengers: null, preferredVehicleId: null, preferredVehicleName: null, notifyBoss: false, note: null, rivals: [], busy: [], dispatch: null })) },
      { initialFleetRequestId: 'zz' },
    );
    expect(await screen.findByRole('dialog', { name: 'Duyệt đăng ký xe' })).toBeTruthy();
    expect(fake.fleetRequest).toHaveBeenCalledWith('zz');
  });
});
