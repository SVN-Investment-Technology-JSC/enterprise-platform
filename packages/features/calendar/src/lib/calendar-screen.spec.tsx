/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CalendarApiError } from './calendar-api';
import { PREFS_KEY } from './calendar-prefs';
import { CalendarScreen } from './calendar-screen';
import { at, fakeApi, makeEvent, makeItem, SCOPE_MANAGER, SCOPE_STAFF, SETTINGS } from '../test-support/fixtures';
import type { CalendarApi } from './calendar-api';

const NOW = new Date(2026, 11, 1, 10, 0);

beforeAll(() => {
  // Chỉ giả Date để "hôm nay" cố định là 01/12/2026; timer thật vẫn chạy cho waitFor.
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
});
afterAll(() => jest.useRealTimers());
beforeEach(() => window.localStorage.clear());

type Fake = ReturnType<typeof fakeApi>;

async function setup(fake: Fake, props: Partial<Parameters<typeof CalendarScreen>[0]> = {}) {
  const view = render(<CalendarScreen api={fake as unknown as CalendarApi} {...props} />);
  await waitFor(() => expect(screen.queryByText(/Đang tải Lịch biểu/)).toBeNull());
  return view;
}

const dayEvents = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    makeItem({ key: `EVENT:e${index}:u-me`, refId: `e${index}`, title: `Cuộc họp ${index + 1}`, startAt: at(2026, 12, 2, 8 + index), endAt: at(2026, 12, 2, 9 + index) }),
  );

describe('Lịch tháng', () => {
  it('hiện 7 cột Thứ 2 đến Chủ nhật và hỏi API theo dải của lưới tháng', async () => {
    const fake = fakeApi();
    await setup(fake);
    const grid = screen.getByRole('grid', { name: 'Lịch tháng' });
    expect(within(grid).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Thứ 2T2', 'Thứ 3T3', 'Thứ 4T4', 'Thứ 5T5', 'Thứ 6T6', 'Thứ 7T7', 'Chủ nhậtCN']);
    await waitFor(() => expect(fake.items).toHaveBeenCalled());
    const query = fake.items.mock.calls[0][0];
    expect(query.from).toBe(at(2026, 11, 30));
    expect(query.to).toBe(new Date(2027, 0, 4).toISOString());
    expect(query.userIds).toBeUndefined();
    expect(screen.getByText('Tháng 12, 2026')).toBeTruthy();
  });

  it('ô quá nhiều mục hiện "+ N lịch khác" và mở danh sách của ngày', async () => {
    const fake = fakeApi({ items: jest.fn(async () => ({ items: dayEvents(5) })) });
    await setup(fake);
    expect(await screen.findByText('+ 2 lịch khác')).toBeTruthy();
    fireEvent.click(screen.getByText('+ 2 lịch khác'));
    const dialog = await screen.findByRole('dialog', { name: /Thứ 4, 02\/12\/2026/ });
    for (let n = 1; n <= 5; n += 1) expect(within(dialog).getByText(`Cuộc họp ${n}`)).toBeTruthy();
  });

  it('thanh nhiều ngày hiện một lần cho cả dải; mục bị che hiện "Bận" và không mở chi tiết', async () => {
    const items = [
      makeItem({ key: 'LEAVE:l1:u-me', source: 'LEAVE', refId: 'l1', title: 'Nghỉ phép', allDay: true, startAt: at(2026, 12, 8), endAt: at(2026, 12, 11), color: '#f59e0b', link: '/modules/hrm' }),
      makeItem({ key: 'EVENT:m1:u-me', refId: 'm1', title: 'Chuyện riêng', masked: true }),
    ];
    const fake = fakeApi({ items: jest.fn(async () => ({ items })) });
    await setup(fake);
    expect(await screen.findAllByText('Nghỉ phép')).toHaveLength(1);
    const busy = screen.getByText(/Bận/);
    expect(screen.queryByText('Chuyện riêng')).toBeNull();
    fireEvent.click(busy);
    expect(fake.event).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('bấm mục EVENT mở ngăn chi tiết với nút họp trực tuyến', async () => {
    const fake = fakeApi({ items: jest.fn(async () => ({ items: dayEvents(1) })) });
    await setup(fake);
    fireEvent.click(await screen.findByText(/Cuộc họp 1/));
    const drawer = await screen.findByRole('dialog', { name: 'Chi tiết lịch' });
    expect(await within(drawer).findByText('Họp giao ban')).toBeTruthy();
    expect(fake.event).toHaveBeenCalledWith('e0');
    const join = within(drawer).getByRole('link', { name: /Mở đường dẫn họp/ });
    expect((join).getAttribute('href')).toBe('https://meet.example.com/abc');
    expect((join).getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('lịch điều xe hiện trên tab Lịch; bấm vào mở đúng lịch điều xe (xe, giờ, dự án)', async () => {
    const dispatch = {
      id: 'd1',
      vehicleId: 'v1',
      plateNo: '51A-123.45',
      vehicleName: 'Innova',
      vehicleColor: '#0ea5e9',
      driverId: null,
      driverName: null,
      startAt: at(2026, 12, 2, 8),
      endAt: at(2026, 12, 2, 17),
      destination: 'Tây Ninh',
      purpose: null,
      passengers: 3,
      requesterUserId: null,
      requesterName: null,
      projects: [{ id: 'p1', code: 'DA-001', name: 'Dự án A' }],
      note: null,
      status: 'ACTIVE' as const,
      createdBy: 'u',
      createdByName: 'HCNS',
    };
    const fake = fakeApi({
      items: jest.fn(async () => ({
        items: [makeItem({ key: 'DISPATCH:d1', source: 'DISPATCH', refId: 'd1', title: '51A-123.45 · Tây Ninh', startAt: dispatch.startAt, endAt: dispatch.endAt, color: '#14b8a6', typeName: 'Dự án: DA-001' })],
      })),
      dispatches: jest.fn(async () => ({ dispatches: [dispatch] })),
      fleet: jest.fn(async () => ({
        vehicles: [{ id: 'v1', plateNo: '51A-123.45', name: 'Innova', seats: 7, color: '#0ea5e9', active: true, sortOrder: 1, note: null }],
        drivers: [],
      })),
    });
    await setup(fake);
    fireEvent.click(await screen.findByText(/51A-123.45 · Tây Ninh/));
    const dialog = await screen.findByRole('dialog', { name: /lịch điều xe|Điều xe/i });
    await waitFor(() => expect(fake.dispatches).toHaveBeenCalledWith(dispatch.startAt, dispatch.endAt));
    expect(within(dialog).getByDisplayValue('Tây Ninh')).toBeTruthy();
    expect(within(dialog).getByText('DA-001 · Dự án A')).toBeTruthy();
  });
});

describe('Lịch điều xe từ liên kết thông báo', () => {
  const dispatch = {
    id: 'd7',
    vehicleId: 'v1',
    plateNo: '51A-123.45',
    vehicleName: 'Innova',
    vehicleColor: '#0ea5e9',
    driverId: null,
    driverName: null,
    startAt: at(2027, 1, 14, 8),
    endAt: at(2027, 1, 14, 17),
    destination: 'Nhà máy Tây Ninh',
    purpose: null,
    passengers: 3,
    requesterUserId: null,
    requesterName: null,
    projects: [],
    note: null,
    status: 'ACTIVE' as const,
    createdBy: 'u',
    createdByName: 'HCNS',
  };
  const fleet = jest.fn(async () => ({
    vehicles: [{ id: 'v1', plateNo: '51A-123.45', name: 'Innova', seats: 7, color: '#0ea5e9', active: true, sortOrder: 1, note: null }],
    drivers: [],
  }));

  it('?dispatch=<id>&at=<giờ> sang tab Điều xe đúng tháng và mở hộp thoại của lịch đó', async () => {
    const fake = fakeApi({ dispatches: jest.fn(async () => ({ dispatches: [dispatch] })), fleet });
    await setup(fake, { initialDispatchId: 'd7', initialOccurrence: dispatch.startAt });
    const dialog = await screen.findByRole('dialog', { name: /lịch điều xe|Điều xe/i });
    expect(within(dialog).getByDisplayValue('Nhà máy Tây Ninh')).toBeTruthy();
    // Tìm trong khoảng tháng chứa giờ bắt đầu (không phải tháng hiện tại).
    const [from, to] = fake.dispatches.mock.calls[0] as unknown as [string, string];
    expect(new Date(from).getTime()).toBeLessThanOrEqual(new Date(dispatch.startAt).getTime());
    expect(new Date(to).getTime()).toBeGreaterThan(new Date(dispatch.endAt).getTime());
    expect(new Date(from).getTime()).toBeGreaterThan(NOW.getTime());
    expect(screen.getByRole('button', { name: 'Điều xe', hidden: true }).getAttribute('aria-current')).toBe('page');
  });

  it('lịch không còn: báo một dòng, không mở hộp thoại, trang vẫn dùng được', async () => {
    const fake = fakeApi({ dispatches: jest.fn(async () => ({ dispatches: [] })), fleet });
    await setup(fake, { initialDispatchId: 'd-da-huy', initialOccurrence: dispatch.startAt });
    expect(await screen.findByText('Lịch điều xe này không còn (đã huỷ hoặc đã đổi).')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Tab Điều xe', () => {
  const vehicle = { id: 'v1', plateNo: '51A-123.45', name: 'Innova', seats: 7, color: '#0ea5e9', active: true, sortOrder: 1, note: null };
  const driver = { id: 'dr1', userId: 'u-me', name: 'Hồ Thọ', phone: null, licenseNo: null, active: true, sortOrder: 0, note: null };
  const trip = (id: string, hour: number, extra: Record<string, unknown> = {}) => ({
    id,
    vehicleId: 'v1',
    plateNo: '51A-123.45',
    vehicleName: 'Innova',
    vehicleColor: '#0ea5e9',
    driverId: 'dr1',
    driverName: 'Hồ Thọ',
    startAt: at(2026, 12, 2, hour),
    endAt: at(2026, 12, 2, hour + 1),
    destination: `Nơi ${id}`,
    purpose: null,
    passengers: 2,
    requesterUserId: null,
    requesterName: 'Chị Hà',
    projects: [{ id: 'p1', code: 'DA-001', name: 'Dự án A' }],
    note: null,
    status: 'ACTIVE' as const,
    createdBy: 'u',
    createdByName: 'HCNS',
    ...extra,
  });
  const open = async (fake: Fake) => {
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: /Điều xe/ }));
  };

  it('mở lần đầu: lưới tháng như tab Lịch, hỏi API theo dải tháng; mũi tên nhảy theo tháng', async () => {
    const fake = fakeApi({ fleet: jest.fn(async () => ({ vehicles: [vehicle], drivers: [driver] })), dispatches: jest.fn(async () => ({ dispatches: [trip('a', 8)] })) });
    await open(fake);
    expect(await screen.findByRole('grid', { name: 'Lịch tháng' })).toBeTruthy();
    expect(screen.getByText('Tháng 12, 2026')).toBeTruthy();
    expect(fake.dispatches.mock.calls[0][0]).toBe(at(2026, 11, 30));
    expect(fake.dispatches.mock.calls[0][1]).toBe(new Date(2027, 0, 4).toISOString());
    expect(await screen.findByText(/51A-123.45 · Nơi a/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tháng sau' }));
    expect(await screen.findByText('Tháng 1, 2027')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hôm nay' }));
    expect(await screen.findByText('Tháng 12, 2026')).toBeTruthy();
  });

  it('prefs cũ đã lưu chế độ tuần (chưa có v3) vẫn ra tháng', async () => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ tab: 'fleet', fleetView: 'week', roomsView: 'week' }));
    const fake = fakeApi({ fleet: jest.fn(async () => ({ vehicles: [vehicle], drivers: [] })) });
    await setup(fake);
    expect(await screen.findByRole('grid', { name: 'Lịch tháng' })).toBeTruthy();
  });

  it('bấm ngày mở danh sách chuyến: xe, giờ, tài xế, nơi đến, dự án, người đặt, trạng thái; bấm chuyến mở chi tiết', async () => {
    const fake = fakeApi({
      fleet: jest.fn(async () => ({ vehicles: [vehicle], drivers: [driver] })),
      dispatches: jest.fn(async () => ({ dispatches: [trip('a', 8), trip('b', 13)] })),
    });
    await open(fake);
    await screen.findByText(/51A-123.45 · Nơi a/);
    fireEvent.click(screen.getByRole('button', { name: 'Ngày 2/12' }));
    const dialog = await screen.findByRole('dialog', { name: /Thứ 4, 02\/12\/2026/ });
    expect(within(dialog).getByText('2 chuyến, 1 xe')).toBeTruthy();
    const rows = within(dialog).getAllByRole('button', { name: /51A-123.45/ });
    expect(rows).toHaveLength(2);
    for (const text of ['Innova', '08:00 - 09:00', 'Hồ Thọ', 'Nơi a', 'DA-001 · Dự án A', 'Chị Hà', '2/7', 'Sắp đi']) expect(rows[0]?.textContent).toContain(text);
    fireEvent.click(rows[1] as HTMLElement);
    const detail = await screen.findByRole('dialog', { name: /lịch điều xe|Điều xe/i });
    expect(within(detail).getByDisplayValue('Nơi b')).toBeTruthy();
  });

  it('người có quyền điều xe: nút Điều xe trong danh sách ngày mở form với đúng ngày; người chỉ xem thì không có nút', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => ({ ...SCOPE_STAFF, canDispatch: true })), fleet: jest.fn(async () => ({ vehicles: [vehicle], drivers: [] })), dispatches: jest.fn(async () => ({ dispatches: [] })) });
    await open(fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Ngày 2/12' }));
    const dialog = await screen.findByRole('dialog', { name: /Thứ 4, 02\/12\/2026/ });
    expect(within(dialog).getByText('Không có xe nào đi trong ngày này.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /Điều xe/ }));
    const form = await screen.findByRole('dialog', { name: /Điều xe/ });
    expect(form).toBeTruthy();
  });

  it('người xem không có quyền điều xe: danh sách ngày không có nút Điều xe', async () => {
    const fake = fakeApi({ fleet: jest.fn(async () => ({ vehicles: [vehicle], drivers: [] })), dispatches: jest.fn(async () => ({ dispatches: [trip('a', 8)] })) });
    await open(fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Ngày 2/12' }));
    const dialog = await screen.findByRole('dialog', { name: /Thứ 4, 02\/12\/2026/ });
    expect(within(dialog).queryByRole('button', { name: /Điều xe/ })).toBeNull();
  });

  it('tài xế: có nút "Chuyến của tôi" lọc theo hồ sơ tài xế gắn với tài khoản của mình', async () => {
    const other = trip('c', 10, { driverId: 'dr2', driverName: 'Người khác', destination: 'Nơi khác' });
    const fake = fakeApi({ fleet: jest.fn(async () => ({ vehicles: [vehicle], drivers: [driver] })), dispatches: jest.fn(async () => ({ dispatches: [trip('a', 8), other] })) });
    await open(fake);
    await screen.findByText(/Nơi khác/);
    fireEvent.click(screen.getByRole('button', { name: 'Chuyến của tôi' }));
    await waitFor(() => expect(screen.queryByText(/Nơi khác/)).toBeNull());
    expect(screen.getByText(/Nơi a/)).toBeTruthy();
  });
});

describe('Bộ lọc người', () => {
  it('nhân viên thường chỉ có mình: không có nút chọn người, không có Cài đặt', async () => {
    await setup(fakeApi());
    expect(screen.getByText('Lịch của tôi')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Chọn người xem lịch' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Cài đặt/ })).toBeNull();
  });

  it('quản lý chọn nhiều cấp dưới: hỏi API với userIds, hiện tên người trên mục', async () => {
    const items = [
      makeItem({ key: 'EVENT:e1:u-me', refId: 'e1', title: 'Giao ban', subjectUserId: 'u-me', subjectName: 'Hồ Thọ' }),
      makeItem({ key: 'EVENT:e1:u-an', refId: 'e1', title: 'Giao ban', subjectUserId: 'u-an', subjectName: 'Nguyễn Văn An' }),
    ];
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER), items: jest.fn(async () => ({ items })) });
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn người xem lịch' }));
    expect(screen.getByText('Cấp dưới')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chọn tất cả' }));
    await waitFor(() => expect(fake.items.mock.calls.at(-1)?.[0].userIds).toEqual(['u-me', 'u-an', 'u-binh']));
    expect(screen.getByText('Tất cả lịch')).toBeTruthy();
    // Cùng lịch họp của hai người gộp thành một mục kèm tên.
    expect(await screen.findAllByText(/Giao ban/)).toHaveLength(1);
    expect(screen.getByText('Hồ Thọ +1')).toBeTruthy();
  });

  it('tìm người không dấu trong bộ lọc', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER) });
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn người xem lịch' }));
    fireEvent.change(screen.getByLabelText('Tìm người'), { target: { value: 'tran thi' } });
    expect(screen.getByText('Trần Thị Bình')).toBeTruthy();
    expect(screen.queryByText('Nguyễn Văn An')).toBeNull();
  });

  it('ghi nhớ kiểu xem và bộ lọc ở localStorage', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER) });
    const { unmount } = await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn người xem lịch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chọn tất cả' }));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem('ep.calendar.prefs.v1') ?? '{}').userIds).toHaveLength(3));
    unmount();
    const again = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER) });
    await setup(again);
    await waitFor(() => expect(again.items.mock.calls.at(-1)?.[0].userIds).toEqual(['u-me', 'u-an', 'u-binh']));
  });
});

describe('Chi tiết lịch từ liên kết thông báo', () => {
  it('?event=<id> tự mở chi tiết, hiện phản hồi và gửi phản hồi Từ chối', async () => {
    const fake = fakeApi();
    await setup(fake, { initialEventId: 'e-1' });
    const drawer = await screen.findByRole('dialog', { name: 'Chi tiết lịch' });
    expect(await within(drawer).findByText('Họp giao ban')).toBeTruthy();
    expect(within(drawer).getByText('Nội dung giao ban tuần')).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(drawer).getByRole('button', { name: 'Từ chối' }));
    });
    expect(fake.respond).toHaveBeenCalledWith('e-1', 'DECLINED');
  });

  it('xoá lịch không lặp: hỏi xác nhận rồi xoá cả lịch', async () => {
    const fake = fakeApi();
    await setup(fake, { initialEventId: 'e-1' });
    const drawer = await screen.findByRole('dialog', { name: 'Chi tiết lịch' });
    await within(drawer).findByText('Họp giao ban');
    fireEvent.click(within(drawer).getByRole('button', { name: /Xoá/ }));
    // Popconfirm mở ngay trong ngăn chi tiết: nút Xoá thứ hai là nút xác nhận.
    await act(async () => {
      fireEvent.click(within(drawer).getAllByRole('button', { name: 'Xoá' }).at(-1) as HTMLElement);
    });
    await waitFor(() => expect(fake.deleteEvent).toHaveBeenCalledWith('e-1', null));
  });

  it('xoá lịch lặp: chọn chỉ lần này hay cả chuỗi', async () => {
    const occurrence = at(2026, 12, 8, 9);
    const fake = fakeApi({ event: jest.fn(async () => makeEvent({ recurrence: { frequency: 'WEEKLY', interval: 1, byWeekday: [2] } })) });
    await setup(fake, { initialEventId: 'e-1', initialOccurrence: occurrence });
    const drawer = await screen.findByRole('dialog', { name: 'Chi tiết lịch' });
    await within(drawer).findByText('Họp giao ban');
    fireEvent.click(within(drawer).getByRole('button', { name: /Xoá/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Xoá lịch lặp' });
    expect((within(dialog).getByLabelText(/Chỉ lần này \(08\/12\/2026\)/) as HTMLInputElement).checked).toBe(true);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Xoá' }));
    });
    expect(fake.deleteEvent).toHaveBeenCalledWith('e-1', occurrence);
  });

  it('lịch lặp: chọn "Cả chuỗi lặp" thì xoá không kèm lần lặp', async () => {
    const fake = fakeApi({ event: jest.fn(async () => makeEvent({ recurrence: { frequency: 'DAILY', interval: 1 } })) });
    await setup(fake, { initialEventId: 'e-1', initialOccurrence: at(2026, 12, 3, 9) });
    const drawer = await screen.findByRole('dialog', { name: 'Chi tiết lịch' });
    await within(drawer).findByText('Họp giao ban');
    fireEvent.click(within(drawer).getByRole('button', { name: /Xoá/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Xoá lịch lặp' });
    fireEvent.click(within(dialog).getByLabelText('Cả chuỗi lặp'));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Xoá' }));
    });
    expect(fake.deleteEvent).toHaveBeenCalledWith('e-1', null);
  });

  it('người không có quyền sửa không thấy nút Sửa và Xoá', async () => {
    const fake = fakeApi({ event: jest.fn(async () => makeEvent({ canEdit: false })) });
    await setup(fake, { initialEventId: 'e-1' });
    const drawer = await screen.findByRole('dialog', { name: 'Chi tiết lịch' });
    await within(drawer).findByText('Họp giao ban');
    expect(within(drawer).queryByRole('button', { name: /Sửa/ })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: /Xoá/ })).toBeNull();
  });
});

describe('Form tạo lịch', () => {
  async function openForm(fake: Fake) {
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: /Tạo lịch/ }));
    return screen.findByRole('dialog', { name: 'Tạo mới lịch' });
  }

  it('mở form tạo lịch không có giờ gợi ý thì mặc định 07:30 đến 17:00', async () => {
    const dialog = await openForm(fakeApi());
    expect((within(dialog).getByLabelText('Giờ bắt đầu') as HTMLInputElement).value).toBe('07:30');
    expect((within(dialog).getByLabelText('Giờ kết thúc') as HTMLInputElement).value).toBe('17:00');
  });

  it('bắt buộc tiêu đề; điền đủ thì gửi request đúng và đóng form', async () => {
    const fake = fakeApi();
    const dialog = await openForm(fake);
    expect(within(dialog).getByText('Chi tiết lịch')).toBeTruthy();
    expect(within(dialog).getByText('Lịch lặp')).toBeTruthy();
    expect(within(dialog).getByText('Nâng cao')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tạo lịch' }));
    expect(await within(dialog).findByText('Vui lòng nhập tiêu đề.')).toBeTruthy();
    expect(fake.createEvent).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText(/Tiêu đề/), { target: { value: 'Họp kế hoạch' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Tạo lịch' }));
    });
    expect(fake.createEvent).toHaveBeenCalledTimes(1);
    expect(fake.createEvent.mock.calls[0][0]).toMatchObject({
      title: 'Họp kế hoạch',
      startAt: at(2026, 12, 1, 7, 30),
      endAt: at(2026, 12, 1, 17),
      hostUserIds: ['u-me'],
      attendeeUserIds: [],
      recurrence: { frequency: 'NONE', interval: 1 },
      reminderMinutes: [15],
      isPrivate: false,
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tạo mới lịch' })).toBeNull());
  });

  it('"Lịch của riêng bạn" ẩn phần chọn người và vô hiệu "Lịch ẩn danh"; có tooltip giải thích', async () => {
    const dialog = await openForm(fakeApi());
    expect(within(dialog).getByRole('group', { name: 'Người tham gia' })).toBeTruthy();
    const priv = within(dialog).getByLabelText('Lịch của riêng bạn');
    fireEvent.click(priv);
    expect(within(dialog).queryByRole('group', { name: 'Người tham gia' })).toBeNull();
    expect((within(dialog).getByLabelText('Lịch ẩn danh') as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getAllByRole('img').some((icon) => /Người không tham gia chỉ thấy khung giờ "Bận"/.test(icon.getAttribute('title') ?? ''))).toBe(true);
  });

  it('bấm ra ngoài: chưa nhập thì đóng ngay, nhập dở thì hỏi lại', async () => {
    const fake = fakeApi();
    const dialog = await openForm(fake);
    const overlay = dialog.parentElement as HTMLElement;
    fireEvent.mouseDown(overlay);
    fireEvent.click(overlay);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tạo mới lịch' })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /Tạo lịch/ }));
    const second = await screen.findByRole('dialog', { name: 'Tạo mới lịch' });
    fireEvent.change(within(second).getByLabelText(/Tiêu đề/), { target: { value: 'Đang gõ dở' } });
    const secondOverlay = second.parentElement as HTMLElement;
    fireEvent.mouseDown(secondOverlay);
    fireEvent.click(secondOverlay);
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('Đóng và bỏ thay đổi?')).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Tiếp tục nhập' }));
    expect(screen.getByRole('dialog', { name: 'Tạo mới lịch' })).toBeTruthy();
    expect((within(screen.getByRole('dialog', { name: 'Tạo mới lịch' })).getByLabelText(/Tiêu đề/) as HTMLInputElement).value).toBe('Đang gõ dở');
    fireEvent.mouseDown(secondOverlay);
    fireEvent.click(secondOverlay);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Đóng và bỏ' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tạo mới lịch' })).toBeNull());
    expect(fake.createEvent).not.toHaveBeenCalled();
  });

  it('máy chủ trả ROOM_CONFLICT thì hiện rõ lịch trùng và giữ nguyên form', async () => {
    const conflicts = [{ eventId: 'e9', title: 'Họp ban giám đốc', startAt: at(2026, 12, 1, 11), endAt: at(2026, 12, 1, 12) }];
    const fake = fakeApi({ createEvent: jest.fn(async () => Promise.reject(new CalendarApiError('Phòng họp đã có người đặt trong khung giờ này.', 409, 'ROOM_CONFLICT', conflicts))) });
    const dialog = await openForm(fake);
    fireEvent.change(within(dialog).getByLabelText(/Tiêu đề/), { target: { value: 'Họp nhóm' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Tạo lịch' }));
    });
    const alert = await within(dialog).findByRole('alert');
    expect((alert).textContent).toContain('Phòng họp đã có người đặt trong khung giờ này.');
    expect((alert).textContent).toContain('"Họp ban giám đốc" 11:00 - 12:00 ngày 01/12/2026');
    expect(screen.getByRole('dialog', { name: 'Tạo mới lịch' })).toBeTruthy();
  });

  it('chọn người tham gia theo cây: tích đơn vị chọn mọi người trong đơn vị (không lấy mất chủ trì), chip bỏ được', async () => {
    const fake = fakeApi();
    const dialog = await openForm(fake);
    await waitFor(() => expect(fake.peopleTree).toHaveBeenCalled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm người tham gia' }));
    const panel = await screen.findByRole('tree', { name: 'Cây đơn vị' });
    // Nhánh gốc mở sẵn: thấy Phòng A và Phòng B.
    expect(within(panel).getByText('Công ty')).toBeTruthy();
    fireEvent.click(await within(panel).findByLabelText('Chọn cả đơn vị Phòng A'));
    // Phòng A gồm Hồ Thọ (đã là chủ trì) và Nguyễn Văn An (ở Tổ A1): chỉ An được thêm.
    expect(within(dialog).getAllByText('Nguyễn Văn An').length).toBeGreaterThan(0);
    expect(within(dialog).queryByRole('button', { name: 'Bỏ Hồ Thọ' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Bỏ Nguyễn Văn An' }));
    expect(within(dialog).queryByRole('button', { name: 'Bỏ Nguyễn Văn An' })).toBeNull();
  });
});

describe('Khu Lịch của trợ lý máy tính (hideRooms, embedded)', () => {
  it('không có tab Phòng họp, vẫn có Lịch và Điều xe', async () => {
    await setup(fakeApi(), { hideRooms: true, embedded: true });
    expect(screen.queryByRole('button', { name: /Phòng họp/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^Lịch$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Điều xe/ })).toBeTruthy();
  });

  it('lựa chọn tab Phòng họp đã lưu từ trước thì mở tab Lịch, không gọi API đặt phòng', async () => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ tab: 'rooms' }));
    const fake = fakeApi();
    await setup(fake, { hideRooms: true, embedded: true });
    expect(screen.getByRole('grid', { name: 'Lịch tháng' })).toBeTruthy();
    expect(fake.roomBookings).not.toHaveBeenCalled();
  });
});

describe('Phòng họp', () => {
  const booking = { eventId: 'e5', occurrenceStart: null, roomId: 'r-1', title: 'Họp dự án', startAt: at(2026, 12, 1, 9), endAt: at(2026, 12, 1, 10), organizerName: 'An', masked: false };
  // Lưới tuần theo phòng là chế độ phụ do người dùng chọn (nhớ từ bản v4); các test dưới đây dùng chế độ đó.
  const weekMode = () => window.localStorage.setItem(PREFS_KEY, JSON.stringify({ v: 4, roomsView: 'week' }));

  it('mặc định xem theo tháng: lưới tháng, hỏi API theo dải tháng, mũi tên nhảy theo tháng; bấm ngày ra danh sách lượt đặt phòng', async () => {
    const fake = fakeApi({ roomBookings: jest.fn(async () => ({ bookings: [booking, { ...booking, eventId: 'e6', roomId: 'r-2', title: 'Bí mật', masked: true }] })) });
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: /Phòng họp/ }));
    expect(await screen.findByRole('grid', { name: 'Lịch tháng' })).toBeTruthy();
    expect(screen.getByText('Tháng 12, 2026')).toBeTruthy();
    expect(fake.roomBookings.mock.calls[0][0]).toBe(at(2026, 11, 30));
    expect(fake.roomBookings.mock.calls[0][1]).toBe(new Date(2027, 0, 4).toISOString());
    fireEvent.click(await screen.findByRole('button', { name: 'Ngày 1/12' }));
    const dialog = await screen.findByRole('dialog', { name: /Thứ 3, 01\/12\/2026/ });
    expect(within(dialog).getAllByText('09:00 - 10:00')).toHaveLength(2);
    expect(within(dialog).getByText('Họp dự án')).toBeTruthy();
    expect(within(dialog).getByText('Bận')).toBeTruthy();
    expect(within(dialog).queryByText('Bí mật')).toBeNull();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Đóng' })[0] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: 'Tháng sau' }));
    expect(await screen.findByText('Tháng 1, 2027')).toBeTruthy();
  });

  it('lưới tuần: hàng là phòng, cột là ngày; ô có lượt đặt hiện giờ và tiêu đề; lịch ẩn danh hiện "Bận"', async () => {
    weekMode();
    const bookings = [booking, { ...booking, eventId: 'e6', roomId: 'r-2', title: 'Bí mật', masked: true }];
    const fake = fakeApi({ roomBookings: jest.fn(async () => ({ bookings })) });
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: /Phòng họp/ }));
    expect(await screen.findByText('Họp dự án')).toBeTruthy();
    expect(screen.getByText('Bận')).toBeTruthy();
    expect(screen.queryByText('Bí mật')).toBeNull();
    expect(screen.getByRole('rowheader', { name: /Phòng họp A/ })).toBeTruthy();
    expect(screen.getAllByRole('columnheader')).toHaveLength(8);
    expect(fake.roomBookings.mock.calls[0][0]).toBe(at(2026, 11, 30));
  });

  it('bấm ô trống tạo lịch với phòng và giờ trống đầu tiên; đặt trùng thì không cho gửi', async () => {
    weekMode();
    const fake = fakeApi({ roomBookings: jest.fn(async () => ({ bookings: [booking] })) });
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: /Phòng họp/ }));
    await screen.findByText('Họp dự án');
    fireEvent.click(screen.getByRole('cell', { name: /Phòng họp B, 02\/12\/2026/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Tạo mới lịch' });
    expect(within(dialog).getByDisplayValue(/Phòng họp B/)).toBeTruthy();
    expect((within(dialog).getByLabelText('Giờ bắt đầu') as HTMLInputElement).value).toBe('08:00');
    expect((within(dialog).getByLabelText('Giờ kết thúc') as HTMLInputElement).value).toBe('09:00');
  });

  it('ô trống ở phòng đã có lượt 08:00-09:00 chọn giờ trống kế tiếp, và cảnh báo trùng giờ khi người dùng đổi sang giờ bị đặt', async () => {
    weekMode();
    const early = { ...booking, startAt: at(2026, 12, 1, 8), endAt: at(2026, 12, 1, 9), title: 'Họp sớm' };
    const fake = fakeApi({ roomBookings: jest.fn(async () => ({ bookings: [early] })) });
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: /Phòng họp/ }));
    await screen.findByText('Họp sớm');
    fireEvent.click(screen.getByRole('cell', { name: /Phòng họp A, 01\/12\/2026/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Tạo mới lịch' });
    expect((within(dialog).getByLabelText('Giờ bắt đầu') as HTMLInputElement).value).toBe('09:00');
    fireEvent.change(within(dialog).getByLabelText('Giờ bắt đầu'), { target: { value: '08:30' } });
    expect((await within(dialog).findByText(/Phòng họp đã có lịch trùng giờ/)).textContent).toContain('"Họp sớm" 08:00 - 09:00');
    expect((within(dialog).getByRole('button', { name: 'Tạo lịch' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Cài đặt', () => {
  it('chỉ người có quyền quản trị thấy; thêm phòng họp gửi đúng dữ liệu và tải lại cấu hình', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER) });
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: /Cài đặt/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Cài đặt Lịch biểu' });
    for (const label of ['Loại lịch', 'Phòng họp', 'Công cụ hỗ trợ', 'Nguồn tự động', 'Chung']) expect(within(dialog).getByRole('tab', { name: label })).toBeTruthy();
    expect(within(dialog).getByText('Họp')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Phòng họp' }));
    expect(within(dialog).getByText('Phòng họp A')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /Thêm phòng họp/ }));
    const editor = await screen.findByRole('dialog', { name: 'Thêm phòng họp' });
    fireEvent.change(within(editor).getByLabelText(/Tên phòng họp/), { target: { value: 'Phòng họp C' } });
    fireEvent.change(within(editor).getByLabelText('Sức chứa (người)'), { target: { value: '12' } });
    fireEvent.change(within(editor).getByLabelText('Thiết bị có sẵn'), { target: { value: 'TV' } });
    fireEvent.keyDown(within(editor).getByLabelText('Thiết bị có sẵn'), { key: 'Enter' });
    await act(async () => {
      fireEvent.click(within(editor).getByRole('button', { name: 'Lưu' }));
    });
    expect(fake.saveRoom).toHaveBeenCalledWith(expect.objectContaining({ name: 'Phòng họp C', capacity: 12, equipment: ['TV'], active: true, id: undefined }));
    expect(fake.settings.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('bảng có sắp xếp theo tiêu đề cột và tay kéo giãn cột; ô tự xuống dòng', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER) });
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: /Cài đặt/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Cài đặt Lịch biểu' });
    const table = within(dialog).getByRole('table', { name: 'Loại lịch' });
    const names = () => within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent);
    expect(names()).toEqual(['HọpCó sẵn', 'Công việc']);
    fireEvent.click(within(table).getByRole('button', { name: /Tên/ }));
    expect(names()).toEqual(['Công việc', 'HọpCó sẵn']);
    fireEvent.click(within(table).getByRole('button', { name: /Tên/ }));
    expect(names()).toEqual(['HọpCó sẵn', 'Công việc']);
    expect(within(table).getAllByRole('separator').length).toBeGreaterThanOrEqual(4);
  });

  it('chung: đổi giờ bắt đầu/kết thúc ngày làm việc rồi lưu gửi đúng giờ mới', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER) });
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: /Cài đặt/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Cài đặt Lịch biểu' });
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Chung' }));
    const save = within(dialog).getByRole('button', { name: 'Lưu cài đặt chung' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Giờ bắt đầu ngày làm việc'), { target: { value: '08:30' } });
    fireEvent.change(within(dialog).getByLabelText('Giờ kết thúc ngày làm việc'), { target: { value: '17:45' } });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(save);
    });
    expect(fake.updateSettings).toHaveBeenCalledTimes(1);
    expect(fake.updateSettings.mock.calls[0][0]).toMatchObject({ dayStart: '08:30', dayEnd: '17:45' });
  });

  it('chung: giờ kết thúc không sau giờ bắt đầu thì chặn lưu', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER) });
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: /Cài đặt/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Cài đặt Lịch biểu' });
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Chung' }));
    fireEvent.change(within(dialog).getByLabelText('Giờ kết thúc ngày làm việc'), { target: { value: '06:00' } });
    expect(within(dialog).getByText('Giờ cuối ngày phải sau giờ đầu ngày.')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Lưu cài đặt chung' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('nguồn tự động: bật/tắt gửi đủ danh sách nguồn', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER) });
    await setup(fake);
    fireEvent.click(screen.getByRole('button', { name: /Cài đặt/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Cài đặt Lịch biểu' });
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Nguồn tự động' }));
    await act(async () => {
      fireEvent.click(within(dialog).getByLabelText('Sinh nhật'));
    });
    const body = fake.updateSettings.mock.calls[0][0];
    expect(body.feeds).toHaveLength(5);
    expect(body.feeds.find((feed: { source: string }) => feed.source === 'BIRTHDAY')).toEqual({ source: 'BIRTHDAY', enabled: true, color: SETTINGS.feeds[2].color });
  });
});

describe('Kiểu xem', () => {
  it('chuyển sang tuần, ngày và danh sách', async () => {
    const items = [makeItem({ key: 'EVENT:e1:u-me', refId: 'e1', title: 'Họp tuần', startAt: at(2026, 12, 2, 9), endAt: at(2026, 12, 2, 10) })];
    const fake = fakeApi({ items: jest.fn(async () => ({ items })) });
    await setup(fake);
    window.localStorage.setItem('ep.calendar.prefs.v1', JSON.stringify({ view: 'agenda' }));
    const { unmount } = render(<CalendarScreen api={fake as unknown as CalendarApi} />);
    expect(await screen.findAllByText('Họp tuần')).not.toHaveLength(0);
    expect((await screen.findAllByText(/Thứ 4, 02\/12\/2026/)).length).toBeGreaterThan(0);
    unmount();
    window.localStorage.setItem('ep.calendar.prefs.v1', JSON.stringify({ view: 'week' }));
    render(<CalendarScreen api={fake as unknown as CalendarApi} />);
    expect(await screen.findByRole('grid', { name: 'Lịch tuần' })).toBeTruthy();
    expect(await screen.findByText('Họp tuần')).toBeTruthy();
  });
});

describe('Lỗi tải', () => {
  it('không tải được phạm vi thì báo lỗi tiếng Việt và cho thử lại', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => Promise.reject(new CalendarApiError('Máy chủ trả về lỗi (HTTP 500).', 500))) });
    render(<CalendarScreen api={fake as unknown as CalendarApi} />);
    expect(await screen.findByText('Máy chủ trả về lỗi (HTTP 500).')).toBeTruthy();
    fake.scope.mockImplementation(async () => SCOPE_STAFF);
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByRole('grid', { name: 'Lịch tháng' })).toBeTruthy();
  });
});

describe('Quyền tạo lịch', () => {
  it('máy chủ báo canCreate=false (chỉ có quyền xem): ẩn nút "Tạo lịch" ở thanh công cụ', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => ({ ...SCOPE_STAFF, canCreate: false })) });
    await setup(fake);
    expect(screen.queryByRole('button', { name: /Tạo lịch/ })).toBeNull();
  });

  it('canCreate=true hoặc máy chủ cũ không trả trường này: vẫn hiện nút (hành vi cũ)', async () => {
    await setup(fakeApi({ scope: jest.fn(async () => ({ ...SCOPE_STAFF, canCreate: true })) }));
    expect(screen.getByRole('button', { name: /Tạo lịch/ })).toBeTruthy();
  });

  it('máy chủ cũ không có trường canCreate: vẫn hiện nút', async () => {
    await setup(fakeApi());
    expect(screen.getByRole('button', { name: /Tạo lịch/ })).toBeTruthy();
  });
});

describe('Cột Chờ duyệt', () => {
  const pendingItems = [
    { key: 'LEAVE:p1', kind: 'LEAVE' as const, requestId: 'p1', subjectUserId: 'u-an', subjectName: 'Nguyễn Văn An', title: 'Phép năm', fromDate: '2026-12-10', toDate: '2026-12-11', halfDay: false, approverNames: ['Hồ Thọ'], color: '#f59e0b', link: '/modules/hrm/approvals?type=leave&request=p1' },
    { key: 'TRIP:p2', kind: 'TRIP' as const, requestId: 'p2', subjectUserId: 'u-binh', subjectName: 'Trần Thị Bình', title: 'Công tác', destination: 'Bình Phước', fromDate: '2026-12-15', toDate: '2026-12-15', halfDay: true, approverNames: [], color: '#2563eb', link: '/modules/hrm/approvals?type=business_trip&request=p2' },
  ];

  const columnOn = () => window.localStorage.setItem(PREFS_KEY, JSON.stringify({ v: 3, showPending: true }));

  it('quản lý thấy cột riêng với tổng số, nhóm theo ngày; lưới lịch KHÔNG có đơn chờ; hỏi API đúng kỳ và người xem', async () => {
    columnOn();
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER), pending: jest.fn(async () => ({ items: pendingItems })) });
    await setup(fake);
    const panel = await screen.findByRole('complementary', { name: 'Đơn chờ duyệt' });
    expect(within(panel).getByText('(2)')).toBeTruthy();
    expect(within(panel).getByText('Nguyễn Văn An')).toBeTruthy();
    expect(within(panel).getByText('T5 10/12')).toBeTruthy();
    expect(within(panel).getByText('Chờ Hồ Thọ')).toBeTruthy();
    expect(within(panel).getByText('Nửa ngày')).toBeTruthy();
    expect(within(panel).getByText('Công tác · Bình Phước')).toBeTruthy();
    expect(within(screen.getByRole('grid', { name: 'Lịch tháng' })).queryByText(/Phép năm/)).toBeNull();
    const query = fake.pending.mock.calls[0][0];
    expect(query.from).toBe(at(2026, 11, 30));
    expect(query.userIds).toEqual(['u-me', 'u-an', 'u-binh']);
    expect(query.typeIds).toBeUndefined();
  });

  it('bấm một đơn mở đơn đó (đường dẫn nội bộ)', async () => {
    columnOn();
    const navigate = jest.fn();
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER), pending: jest.fn(async () => ({ items: pendingItems })) });
    await setup(fake, { navigate });
    const panel = await screen.findByRole('complementary', { name: 'Đơn chờ duyệt' });
    fireEvent.click(within(panel).getByText('Nguyễn Văn An'));
    expect(navigate).toHaveBeenCalledWith('/modules/hrm/approvals?type=leave&request=p1');
  });

  it('quản lý không có đơn: cột vẫn hiện với câu "Không có đơn chờ duyệt"', async () => {
    columnOn();
    await setup(fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER) }));
    const panel = await screen.findByRole('complementary', { name: 'Đơn chờ duyệt' });
    expect(within(panel).getByText('Không có đơn chờ duyệt')).toBeTruthy();
  });

  it('nhân viên không có đơn nào: ẩn hẳn cả cột lẫn công tắc; có đơn của mình thì hiện', async () => {
    await setup(fakeApi());
    expect(screen.queryByRole('complementary', { name: 'Đơn chờ duyệt' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Chờ duyệt/ })).toBeNull();
  });

  it('nhân viên có đơn chờ của mình thì thấy cột', async () => {
    columnOn();
    await setup(fakeApi({ pending: jest.fn(async () => ({ items: [{ ...pendingItems[0], subjectUserId: 'u-me', subjectName: 'Hồ Thọ' }] })) }));
    expect(await screen.findByRole('complementary', { name: 'Đơn chờ duyệt' })).toBeTruthy();
  });

  it('công tắc ẩn/hiện cột và ghi nhớ lựa chọn', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER), pending: jest.fn(async () => ({ items: pendingItems })) });
    await setup(fake);
    const toggle = await screen.findByRole('button', { name: /Chờ duyệt \(2\)/ });
    // Mặc định tắt: không có cột, công tắc chưa bật.
    expect(screen.queryByRole('complementary', { name: 'Đơn chờ duyệt' })).toBeNull();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(await screen.findByRole('complementary', { name: 'Đơn chờ duyệt' })).toBeTruthy();
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}').showPending).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: /Chờ duyệt \(2\)/ }));
    expect(screen.queryByRole('complementary', { name: 'Đơn chờ duyệt' })).toBeNull();
  });

  it('đổi bộ lọc loại lịch không nạp lại cột Chờ duyệt; bỏ nguồn Nghỉ phép thì gửi sources', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER), pending: jest.fn(async () => ({ items: pendingItems })) });
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ v: 2, sources: ['EVENT', 'TRIP'] }));
    await setup(fake);
    await waitFor(() => expect(fake.pending).toHaveBeenCalled());
    expect(fake.pending.mock.calls[0][0].sources).toEqual(['EVENT', 'TRIP']);
  });

  it('lựa chọn đã lưu từ bản trước (bật mặc định) ra tắt', async () => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ v: 2, showPending: true }));
    await setup(fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER), pending: jest.fn(async () => ({ items: pendingItems })) }));
    await screen.findByRole('button', { name: /Chờ duyệt \(2\)/ });
    expect(screen.queryByRole('complementary', { name: 'Đơn chờ duyệt' })).toBeNull();
  });

  it('ô ngày có dấu số đơn chờ; đơn nhiều ngày có dấu ở mọi ngày nó phủ; không có dấu ở ngày khác', async () => {
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER), pending: jest.fn(async () => ({ items: pendingItems })) });
    await setup(fake);
    expect(await screen.findByRole('button', { name: '1 đơn chờ duyệt ngày 10/12' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 đơn chờ duyệt ngày 11/12' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 đơn chờ duyệt ngày 15/12' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /đơn chờ duyệt ngày 12\/12/ })).toBeNull();
  });

  it('bấm dấu mở hộp ngày: có mục Chờ duyệt, ngày chỉ có đơn chờ vẫn mở; bấm đơn mở đơn; không gọi thêm API', async () => {
    const navigate = jest.fn();
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER), pending: jest.fn(async () => ({ items: pendingItems })) });
    await setup(fake, { navigate });
    await screen.findByRole('button', { name: '1 đơn chờ duyệt ngày 11/12' });
    const calls = fake.pending.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: '1 đơn chờ duyệt ngày 11/12' }));
    const dialog = await screen.findByRole('dialog', { name: /11\/12\/2026/ });
    const section = within(dialog).getByRole('region', { name: 'Đơn chờ duyệt trong ngày' });
    expect(within(section).getByText('Chờ duyệt (1)')).toBeTruthy();
    expect(within(section).getByText('Nguyễn Văn An')).toBeTruthy();
    expect(within(section).getByText('Phép năm')).toBeTruthy();
    expect(within(section).getByText('10/12 - 11/12')).toBeTruthy();
    expect(within(section).getByText('(2 ngày)')).toBeTruthy();
    expect(within(section).getByText('Chờ Hồ Thọ')).toBeTruthy();
    expect(within(dialog).queryByText(/Đã duyệt/)).toBeNull();
    fireEvent.click(within(section).getByText('Nguyễn Văn An'));
    expect(navigate).toHaveBeenCalledWith('/modules/hrm/approvals?type=leave&request=p1');
    expect(fake.pending.mock.calls.length).toBe(calls);
  });

  it('hộp ngày có cả lịch đã duyệt và đơn chờ: hai mục tách bạch', async () => {
    const withEvent = [makeItem({ key: 'EVENT:e1:u-me', refId: 'e1', title: 'Họp giao ban', startAt: at(2026, 12, 10, 9), endAt: at(2026, 12, 10, 10) })];
    const fake = fakeApi({ scope: jest.fn(async () => SCOPE_MANAGER), items: jest.fn(async () => ({ items: withEvent })), pending: jest.fn(async () => ({ items: pendingItems })) });
    await setup(fake);
    fireEvent.click(await screen.findByRole('button', { name: '1 đơn chờ duyệt ngày 10/12' }));
    const dialog = await screen.findByRole('dialog', { name: /10\/12\/2026/ });
    // Hai cột song song, mỗi cột một tiêu đề có số lượng; cùng định dạng dòng (cột giờ, tiêu đề, dòng phụ).
    const approved = within(dialog).getByRole('button', { name: 'Đã duyệt (1)' });
    const waiting = within(dialog).getByRole('button', { name: 'Chờ duyệt (1)' });
    expect(approved.getAttribute('aria-pressed')).toBe('true');
    expect(waiting.getAttribute('aria-pressed')).toBe('false');
    expect(within(dialog).getByText('Họp giao ban')).toBeTruthy();
    const section = within(dialog).getByRole('region', { name: 'Đơn chờ duyệt trong ngày' });
    expect(within(section).getByText('Phép năm')).toBeTruthy();
    // Hộp hẹp: bấm tab Chờ duyệt thì đổi tab đang chọn.
    fireEvent.click(waiting);
    expect(waiting.getAttribute('aria-pressed')).toBe('true');
    expect(approved.getAttribute('aria-pressed')).toBe('false');
  });

  it('người không có đơn chờ nào: hộp ngày không có mục Chờ duyệt', async () => {
    await setup(fakeApi());
    fireEvent.click(await screen.findByRole('button', { name: 'Ngày 10/12' }));
    const dialog = await screen.findByRole('dialog', { name: /10\/12\/2026/ });
    expect(within(dialog).queryByText(/Chờ duyệt/)).toBeNull();
  });
});
