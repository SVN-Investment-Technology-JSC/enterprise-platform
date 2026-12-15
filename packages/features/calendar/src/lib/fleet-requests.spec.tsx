/** @jest-environment jsdom */
import type { CalendarFleet, CalendarFleetRequest } from '@enterprise-platform/contracts-calendar';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CalendarApi } from './calendar-api';
import { FleetRequestDialog } from './fleet-request-dialog';
import { FleetRequestsDialog } from './fleet-requests-dialog';
import { FleetRequestReview } from './fleet-request-review';
import { SettingsFleetFlow } from './settings-fleet-flow';
import { at, fakeApi, ME, PEOPLE_TREE } from '../test-support/fixtures';

const fleet: CalendarFleet = {
  vehicles: [
    { id: 'v1', plateNo: '51A-111.11', name: 'Innova', seats: 7, color: '#0ea5e9', active: true, sortOrder: 1, note: null },
    { id: 'v2', plateNo: '51B-222.22', name: 'Ford Transit', seats: 16, color: '#22c55e', active: true, sortOrder: 2, note: null },
  ],
  drivers: [{ id: 'dr1', userId: null, name: 'Anh Tài', phone: null, licenseNo: null, active: true, sortOrder: 1, note: null }],
};
const defaults = { startDate: '2026-12-21', dayStart: '08:00', dayEnd: '17:00' };

const request = (over: Partial<CalendarFleetRequest> = {}): CalendarFleetRequest => ({
  id: 'r1',
  requesterUserId: 'u-an',
  requesterName: 'Nguyễn Văn An',
  startAt: at(2026, 12, 21, 8),
  endAt: at(2026, 12, 21, 17),
  origin: 'Văn phòng',
  destination: 'Nhà máy Tây Ninh',
  purpose: 'Khảo sát hiện trường',
  passengers: 3,
  passengerUsers: [],
  priority: 'HIGH',
  projects: [{ id: 'p1', code: 'DA01', name: 'Dự án Một' }],
  preferredVehicleId: 'v1',
  preferredVehicleName: '51A-111.11',
  notifyBoss: false,
  notifyUsers: [],
  note: null,
  status: 'PENDING',
  decisionByUserId: null,
  decisionByName: null,
  decisionAt: null,
  decisionNote: null,
  dispatch: null,
  createdAt: at(2026, 12, 15, 8),
  updatedAt: at(2026, 12, 15, 8),
  ...over,
});

describe('Đăng ký xe: biểu mẫu', () => {
  const mount = (over: Partial<React.ComponentProps<typeof FleetRequestDialog>> = {}) => {
    const api = fakeApi();
    const onSaved = jest.fn();
    render(<FleetRequestDialog api={api as unknown as CalendarApi} fleet={fleet} request={null} defaults={defaults} selfUserId={ME} onSaved={onSaved} onClose={jest.fn()} {...over} />);
    return { api, onSaved };
  };

  it('thiếu điểm đến hoặc mục đích thì báo lỗi, không gọi máy chủ; đủ thì gửi đăng ký (không có tài xế)', async () => {
    const { api, onSaved } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Gửi đăng ký' }));
    expect(await screen.findByText('Nhập điểm đến.')).toBeTruthy();
    expect(api.createFleetRequest).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Điểm đến/), { target: { value: 'Đồng Nai' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi đăng ký' }));
    expect(await screen.findByText('Nhập mục đích, nội dung chuyến đi.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Mục đích/), { target: { value: 'Giao hàng' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi đăng ký' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const body = api.createFleetRequest.mock.calls[0][0];
    expect(body).toMatchObject({ destination: 'Đồng Nai', purpose: 'Giao hàng', priority: 'NORMAL', preferredVehicleId: null, passengers: null });
    expect(body).not.toHaveProperty('driverId');
    expect(body.startAt).toBe(at(2026, 12, 21, 8));
    expect(body.endAt).toBe(at(2026, 12, 21, 17));
  });

  it('chọn nhanh buổi sáng đổi giờ về; không còn ô "Cần báo lãnh đạo" (chỉ "Báo thêm cho người khác")', async () => {
    const { api } = mount();
    expect(screen.queryByRole('checkbox', { name: /Cần báo lãnh đạo/ })).toBeNull();
    expect(screen.getByText(/Báo thêm cho người khác/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Buổi sáng' }));
    fireEvent.change(screen.getByLabelText(/Điểm đến/), { target: { value: 'Đồng Nai' } });
    fireEvent.change(screen.getByLabelText(/Mục đích/), { target: { value: 'Giao hàng' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi đăng ký' }));
    await waitFor(() => expect(api.createFleetRequest).toHaveBeenCalled());
    expect(api.createFleetRequest.mock.calls[0][0]).toMatchObject({ endAt: at(2026, 12, 21, 12) });
    expect(api.createFleetRequest.mock.calls[0][0]).not.toHaveProperty('notifyBoss');
  });

  it('đăng ký được trả lại: nêu lý do, sửa rồi "Gửi lại"; đăng ký của người khác hoặc đã xử lý chỉ xem', async () => {
    const returned = request({ requesterUserId: ME, status: 'RETURNED', decisionByName: 'Chị Hà', decisionNote: 'Bổ sung dự án' });
    const { api, onSaved } = mount({ request: returned });
    expect(screen.getByText(/Chị Hà trả lại để chỉnh sửa/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Huỷ đăng ký' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Gửi lại' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.updateFleetRequest).toHaveBeenCalledWith('r1', expect.objectContaining({ destination: 'Nhà máy Tây Ninh' }));
  });

  it('đã duyệt: chỉ xem, hiện xe và tài xế đã xếp, không có nút gửi hay huỷ', async () => {
    mount({ request: request({ requesterUserId: ME, status: 'APPROVED', dispatch: { id: 'd1', plateNo: '51A-111.11', vehicleName: 'Innova', driverName: 'Anh Tài', status: 'ACTIVE' } }) });
    expect(screen.getByText(/xe 51A-111.11 \(Innova\), tài xế Anh Tài/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Gửi/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Huỷ đăng ký' })).toBeNull();
    expect((screen.getByLabelText(/Điểm đến/) as HTMLInputElement).disabled).toBe(true);
    await screen.findByText('Lịch sử điều chỉnh chuyến');
  });

  it('đã duyệt thành chuyến: hiện lịch sử điều chỉnh (người làm, lý do, cũ sang mới); không xem được lịch sử thì chỉ báo một dòng', async () => {
    const trip = { id: 'd1', plateNo: '51A-111.11', vehicleName: 'Innova', driverName: null, status: 'ACTIVE' as const };
    const history = {
      available: true,
      level: 'full' as const,
      requestId: 'r1',
      entries: [
        { id: 'h2', action: 'UPDATED' as const, createdAt: at(2026, 12, 21, 10), actorName: 'Chị Hà', reason: 'Khách đổi giờ', requestId: 'r1', changes: [{ field: 'startAt', label: 'Giờ đi', from: '08:00 ngày 21/12/2026', to: '09:00 ngày 21/12/2026' }] },
        { id: 'h1', action: 'APPROVED' as const, createdAt: at(2026, 12, 20, 9), actorName: 'Anh Duyệt', reason: null, requestId: 'r1', changes: [] },
      ],
    };
    const api = fakeApi({ dispatchHistory: jest.fn(async () => history) });
    render(<FleetRequestDialog api={api as unknown as CalendarApi} fleet={fleet} request={request({ requesterUserId: ME, status: 'APPROVED', dispatch: trip })} defaults={defaults} selfUserId={ME} onSaved={jest.fn()} onClose={jest.fn()} />);
    const box = (await screen.findByText(/Lịch sử điều chỉnh chuyến \(2\)/)).closest('details') as HTMLElement;
    expect(api.dispatchHistory).toHaveBeenCalledWith('d1');
    const list = within(box).getByRole('list', { name: 'Lịch sử điều chỉnh' });
    const items = within(list).getAllByRole('listitem').filter((li) => li.parentElement === list);
    expect(items[0]?.textContent).toContain('Điều chỉnh');
    expect(items[0]?.textContent).toContain('Chị Hà');
    expect(items[0]?.textContent).toContain('Lý do: Khách đổi giờ');
    expect(items[0]?.textContent).toContain('08:00 ngày 21/12/2026');
    expect(items[0]?.textContent).toContain('09:00 ngày 21/12/2026');
    expect(items[1]?.textContent).toContain('Duyệt đăng ký, tạo chuyến');
  });

  it('chuyến đã huỷ: người điều chỉnh được khôi phục kèm lý do; người khác không có nút', async () => {
    const trip = { id: 'd1', plateNo: '51A-111.11', vehicleName: 'Innova', driverName: null, status: 'CANCELLED' as const };
    const approved = request({ requesterUserId: ME, status: 'APPROVED', dispatch: trip });
    const api = fakeApi();
    const onSaved = jest.fn();
    render(<FleetRequestDialog api={api as unknown as CalendarApi} fleet={fleet} request={approved} defaults={defaults} selfUserId={ME} canAdjust onSaved={onSaved} onClose={jest.fn()} />);
    const button = screen.getByRole('button', { name: 'Khôi phục chuyến' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Lý do khôi phục chuyến/), { target: { value: 'Khách hẹn lại' } });
    fireEvent.click(button);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Đã khôi phục chuyến.'));
    expect(api.restoreDispatch).toHaveBeenCalledWith('d1', 'Khách hẹn lại');
  });

  it('chuyến đã huỷ nhưng người xem không điều chỉnh được: không có nút khôi phục', async () => {
    const trip = { id: 'd1', plateNo: '51A-111.11', vehicleName: 'Innova', driverName: null, status: 'CANCELLED' as const };
    mount({ request: request({ requesterUserId: ME, status: 'APPROVED', dispatch: trip }) });
    await screen.findByText('Lịch sử điều chỉnh chuyến');
    expect(screen.queryByRole('button', { name: 'Khôi phục chuyến' })).toBeNull();
  });

  it('người khác (người duyệt, người được báo) mở đăng ký chờ duyệt của người ta thì chỉ xem', () => {
    mount({ request: request({ requesterUserId: 'u-an' }) });
    expect(screen.queryByRole('button', { name: 'Gửi lại' })).toBeNull();
    expect(screen.getByText(/Người đăng ký: Nguyễn Văn An/)).toBeTruthy();
  });
});

describe('Duyệt đăng ký xe', () => {
  const rivalRow = request({
    rivals: [{ requestId: 'r2', requesterName: 'Trần Thị Bình', priority: 'URGENT', startAt: at(2026, 12, 21, 9), endAt: at(2026, 12, 21, 12), destination: 'Biên Hoà', projects: ['DA09'], preferredVehicleId: 'v1', sameVehicle: true }],
    busy: [{ dispatchId: 'd9', vehicleId: 'v2', plateNo: '51B-222.22', driverId: 'dr1', driverName: 'Anh Tài', startAt: at(2026, 12, 21, 7), endAt: at(2026, 12, 21, 10), destination: 'Vũng Tàu', requesterName: 'Chị Hà' }],
  });
  const mount = (row = rivalRow) => {
    const api = fakeApi();
    const onDone = jest.fn();
    render(<FleetRequestReview api={api as unknown as CalendarApi} fleet={fleet} request={row} onDone={onDone} onClose={jest.fn()} />);
    return { api, onDone };
  };

  it('đặt cạnh nhau đăng ký đang xem, đăng ký trùng (ưu tiên, dự án, cùng xe) và chuyến đã xếp', () => {
    mount();
    const compare = screen.getByText('Trùng giờ: so sánh để chọn').parentElement as HTMLElement;
    expect(within(compare).getByText('Đăng ký đang xem')).toBeTruthy();
    expect(within(compare).getByText('Trần Thị Bình')).toBeTruthy();
    expect(within(compare).getByText('Khẩn')).toBeTruthy();
    expect(within(compare).getByText(/Biên Hoà · DA09/)).toBeTruthy();
    expect(within(compare).getByText('Cùng chọn một xe mong muốn')).toBeTruthy();
    expect(within(compare).getByText(/Xe 51B-222.22, tài xế Anh Tài/)).toBeTruthy();
    expect(within(compare).getByText('Chuyến đã xếp, xe này đang bận')).toBeTruthy();
  });

  it('duyệt: dùng xe mong muốn (rảnh) làm mặc định, gửi xe và tài xế đã chọn', async () => {
    const { api, onDone } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Duyệt và xếp xe' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('Đã duyệt đăng ký, chuyến đã lên lịch.'));
    expect(api.approveFleetRequest).toHaveBeenCalledWith('r1', { vehicleId: 'v1', driverId: null });
  });

  it('xe mong muốn đang bận thì không chọn sẵn và nhắc chọn xe', async () => {
    const { api } = mount(request({ preferredVehicleId: 'v2', busy: rivalRow.busy }));
    expect((screen.getByRole('button', { name: 'Duyệt và xếp xe' }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.approveFleetRequest).not.toHaveBeenCalled();
  });

  it('từ chối và trả lại cần lý do; gửi đúng lý do', async () => {
    const { api, onDone } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Từ chối' }));
    const confirm = screen.getByRole('button', { name: 'Xác nhận từ chối' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Lý do từ chối/), { target: { value: 'Trùng chuyến khẩn' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('Đã từ chối đăng ký.'));
    expect(api.rejectFleetRequest).toHaveBeenCalledWith('r1', { reason: 'Trùng chuyến khẩn' });
    expect(api.returnFleetRequest).not.toHaveBeenCalled();
  });

  it('máy chủ báo xe bận khi duyệt: hiện lỗi, hộp vẫn mở để chọn lại', async () => {
    const api = fakeApi({ approveFleetRequest: jest.fn(async () => { throw new Error('Xe 51A-111.11 đã có lịch điều trùng giờ.'); }) });
    const onDone = jest.fn();
    render(<FleetRequestReview api={api as unknown as CalendarApi} fleet={fleet} request={rivalRow} onDone={onDone} onClose={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Duyệt và xếp xe' }));
    expect(await screen.findByText(/đã có lịch điều trùng giờ/)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('Hộp Đăng ký xe', () => {
  const queueRows = [
    request({ id: 'a', requesterName: 'An', priority: 'URGENT', preferredVehicleId: 'v1' }),
    request({ id: 'b', requesterName: 'Bình', priority: 'LOW', startAt: at(2026, 12, 22, 8), endAt: at(2026, 12, 22, 12), preferredVehicleId: null, rivals: [], busy: [] }),
  ];
  const mount = (over: Partial<React.ComponentProps<typeof FleetRequestsDialog>> = {}, api = fakeApi({ fleetRequests: jest.fn(async () => ({ requests: queueRows })) })) => {
    const onChanged = jest.fn();
    render(
      <FleetRequestsDialog api={api as unknown as CalendarApi} fleet={fleet} canRequest canApprove enabled selfUserId={ME} defaults={defaults} initialTab="queue" onChanged={onChanged} onClose={jest.fn()} {...over} />,
    );
    return { api, onChanged };
  };

  it('người duyệt: tab Chờ duyệt, Đăng ký của tôi, Lịch sử', async () => {
    mount();
    expect(await screen.findByRole('tab', { name: 'Chờ duyệt' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Đăng ký của tôi' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Lịch sử' })).toBeTruthy();
  });

  it('người chỉ có quyền đăng ký chỉ thấy Đăng ký của tôi và hỏi máy chủ đúng danh sách của mình', async () => {
    const mine = mount({ canApprove: false, initialTab: 'queue' }, fakeApi({ fleetRequests: jest.fn(async () => ({ requests: [request({ requesterUserId: ME })] })) }));
    expect(await screen.findByText('Nhà máy Tây Ninh')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Chờ duyệt' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Lịch sử' })).toBeNull();
    expect(mine.api.fleetRequests).toHaveBeenCalledWith('mine', undefined);
  });

  it('duyệt nhiều đăng ký một lượt: tick, chọn xe, gửi một yêu cầu batch', async () => {
    const { api, onChanged } = mount();
    const first = await screen.findByLabelText('Chọn đăng ký của An');
    fireEvent.click(first);
    fireEvent.click(await screen.findByLabelText('Chọn đăng ký của Bình'));
    // Đăng ký Bình chưa có xe: báo chọn xe trước khi gửi.
    fireEvent.click(screen.getByRole('button', { name: /Duyệt đã chọn \(2\)/ }));
    expect(await screen.findByText(/Chọn xe cho đăng ký của Bình/)).toBeTruthy();
    expect(api.approveFleetRequests).not.toHaveBeenCalled();
    // Chỉ duyệt đăng ký An (đã có xe mong muốn).
    fireEvent.click(screen.getByLabelText('Chọn đăng ký của Bình'));
    fireEvent.click(screen.getByRole('button', { name: /Duyệt đã chọn \(1\)/ }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith('Đã duyệt 1 đăng ký, chuyến đã lên lịch.'));
    expect(api.approveFleetRequests).toHaveBeenCalledWith({ items: [{ requestId: 'a', vehicleId: 'v1', driverId: null }] });
  });

  it('mở thẳng một đăng ký từ liên kết thông báo: người duyệt vào hộp duyệt', async () => {
    const api = fakeApi({ fleetRequests: jest.fn(async () => ({ requests: [] })), fleetRequest: jest.fn(async () => request({ id: 'zz' })) });
    mount({ focusRequestId: 'zz' }, api);
    expect(await screen.findByRole('dialog', { name: 'Duyệt đăng ký xe' })).toBeTruthy();
    expect(api.fleetRequest).toHaveBeenCalledWith('zz');
  });

  it('luồng tắt: báo không nhận đăng ký mới và ẩn nút đăng ký', async () => {
    mount({ enabled: false });
    expect(await screen.findByText(/Luồng đăng ký xe đang tắt/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Đăng ký xe$/ })).toBeNull();
  });
});

describe('Cài đặt, tab Duyệt xe', () => {
  const settings = { available: true, enabled: true, notifyUsers: [{ userId: 'u-binh', name: 'Trần Thị Bình' }] };
  const holders = {
    canGrant: true,
    approve: [
      { userId: 'u-an', name: 'Nguyễn Văn An', direct: true, roles: [], viaSettings: false },
      { userId: 'u-hc', name: 'Chị Hà', direct: false, roles: ['Trưởng phòng Hành chính'], viaSettings: false },
    ],
    adjust: [{ userId: 'u-hc', name: 'Chị Hà', direct: true, roles: ['Trưởng phòng Hành chính'], viaSettings: false }, { userId: 'u-cfg', name: 'Anh Cấu Hình', direct: false, roles: [], viaSettings: true }],
  };
  const mountFlow = (over: Record<string, unknown> = {}) => {
    const api = fakeApi({ fleetRequestSettings: jest.fn(async () => settings), fleetPermissionHolders: jest.fn(async () => holders), peopleTree: jest.fn(async () => PEOPLE_TREE), ...over });
    render(<SettingsFleetFlow api={api as unknown as CalendarApi} />);
    return api;
  };

  it('lưu bật tắt và người nhận mọi đăng ký mới; không còn danh sách "cần báo lãnh đạo" và "người phụ trách" kiểu chỉ nhận thông báo', async () => {
    const api = mountFlow({ updateFleetRequestSettings: jest.fn(async () => ({ ...settings, enabled: false })) });
    expect(await screen.findByText('Người duyệt đăng ký xe')).toBeTruthy();
    expect(screen.queryByText(/Cần báo lãnh đạo/)).toBeNull();
    expect(screen.queryByText(/Người phụ trách duyệt xe/)).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /Bật đăng ký xe/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(api.updateFleetRequestSettings).toHaveBeenCalledWith({ enabled: false, notifyUserIds: ['u-binh'] }));
    expect(await screen.findByText('Đã lưu cấu hình duyệt xe.')).toBeTruthy();
  });

  it('hai danh sách tách riêng: người duyệt và người điều chỉnh, kèm nguồn quyền (gán trực tiếp, theo vai trò, theo quyền cấu hình)', async () => {
    mountFlow();
    const approve = (await screen.findByText('Người duyệt đăng ký xe')).closest('section') as HTMLElement;
    const adjust = screen.getByText('Người điều chỉnh lịch điều xe (đã duyệt)').closest('section') as HTMLElement;
    expect(within(approve).getByText('Nguyễn Văn An')).toBeTruthy();
    expect(within(approve).getByText('gán trực tiếp')).toBeTruthy();
    expect(within(approve).getByText('theo vai trò Trưởng phòng Hành chính')).toBeTruthy();
    // Người theo vai trò chỉ đọc: không có nút gỡ; người gán trực tiếp có nút gỡ.
    expect(within(approve).getByRole('button', { name: 'Gỡ quyền của Nguyễn Văn An' })).toBeTruthy();
    expect(within(approve).queryByRole('button', { name: 'Gỡ quyền của Chị Hà' })).toBeNull();
    expect(within(adjust).getByText('gán trực tiếp · theo vai trò Trưởng phòng Hành chính')).toBeTruthy();
    expect(within(adjust).getByText('theo quyền Cấu hình Lịch biểu')).toBeTruthy();
    expect(within(adjust).queryByRole('button', { name: 'Gỡ quyền của Anh Cấu Hình' })).toBeNull();
  });

  it('người không phải quản trị: chỉ xem, có gợi ý cần quản trị phân quyền, không có ô thêm hay nút gỡ', async () => {
    mountFlow({ fleetPermissionHolders: jest.fn(async () => ({ ...holders, canGrant: false })) });
    await screen.findByText('Người duyệt đăng ký xe');
    expect(screen.getAllByText('Cần quản trị phân quyền để thay đổi.')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Gỡ quyền của/ })).toBeNull();
    expect(screen.queryByPlaceholderText('Thêm người')).toBeNull();
  });

  it('chỉ quản trị thêm được: chọn người rồi hỏi xác nhận "Cấp quyền ... cho ...?" mới gọi API đúng danh sách; lỗi máy chủ hiện lại', async () => {
    const api = mountFlow({ setFleetPermission: jest.fn(async () => ({ ...holders, adjust: [...holders.adjust, { userId: ME, name: 'Hồ Thọ', direct: true, roles: [], viaSettings: false }] })) });
    const adjust = (await screen.findByText('Người điều chỉnh lịch điều xe (đã duyệt)')).closest('section') as HTMLElement;
    fireEvent.click(within(adjust).getByPlaceholderText('Thêm người'));
    fireEvent.click(await screen.findByRole('option', { name: /Hồ Thọ/ }));
    expect(within(adjust).getByRole('group', { name: 'Xác nhận cấp quyền' }).textContent).toContain('Cấp quyền Điều chỉnh lịch điều xe cho Hồ Thọ?');
    expect(api.setFleetPermission).not.toHaveBeenCalled();
    fireEvent.click(within(adjust).getByRole('button', { name: 'Cấp quyền' }));
    await waitFor(() => expect(api.setFleetPermission).toHaveBeenCalledWith({ list: 'adjust', userId: ME, grant: true }));
    expect(await within(adjust).findByText('Hồ Thọ')).toBeTruthy();
  });

  it('gỡ quyền gán trực tiếp: hỏi xác nhận rồi gọi API; lỗi hiện đúng nội dung', async () => {
    const api = mountFlow({ setFleetPermission: jest.fn(async () => { throw new Error('Cần quản trị phân quyền để thay đổi.'); }) });
    const approve = (await screen.findByText('Người duyệt đăng ký xe')).closest('section') as HTMLElement;
    fireEvent.click(within(approve).getByRole('button', { name: 'Gỡ quyền của Nguyễn Văn An' }));
    expect(await screen.findByText(/Gỡ quyền Duyệt đăng ký xe của Nguyễn Văn An\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ quyền' }));
    await waitFor(() => expect(api.setFleetPermission).toHaveBeenCalledWith({ list: 'approve', userId: 'u-an', grant: false }));
    expect(await within(approve).findByText('Cần quản trị phân quyền để thay đổi.')).toBeTruthy();
  });

  it('chưa có bảng trong cơ sở dữ liệu: báo, khoá nút lưu', async () => {
    mountFlow({ fleetRequestSettings: jest.fn(async () => ({ available: false, enabled: false, notifyUsers: [] })) });
    expect(await screen.findByText(/Cơ sở dữ liệu chưa cập nhật/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
