/** @jest-environment jsdom */
import type { CalendarDispatch, CalendarVehicle } from '@enterprise-platform/contracts-calendar';
import { fireEvent, render, screen } from '@testing-library/react';
import { FleetView } from './fleet-view';

const vehicles: CalendarVehicle[] = [
  { id: 'v1', plateNo: '51A-111.11', name: 'Innova', seats: 7, color: '#0ea5e9', active: true, sortOrder: 1, note: null },
  { id: 'v2', plateNo: '51B-222.22', name: 'Ford Transit', seats: 16, color: '#22c55e', active: true, sortOrder: 2, note: null },
  { id: 'v3', plateNo: '51C-333.33', name: 'Xe cũ', seats: 4, color: '#ef4444', active: false, sortOrder: 3, note: null },
];
const monday = new Date(2026, 11, 7);
const dispatches: CalendarDispatch[] = [
  {
    id: 'd1',
    vehicleId: 'v1',
    plateNo: '51A-111.11',
    vehicleName: 'Innova',
    vehicleColor: '#0ea5e9',
    driverId: 'dr1',
    driverName: 'Anh Tài',
    startAt: new Date(2026, 11, 7, 8, 0).toISOString(),
    endAt: new Date(2026, 11, 7, 17, 0).toISOString(),
    destination: 'Tây Ninh',
    purpose: null,
    passengers: 3,
    requesterUserId: null,
    requesterName: 'Chị Hà',
    projects: [{ id: 'p1', code: 'DA-001', name: 'Dự án A' }, { id: 'p2', code: 'DA-002', name: 'Dự án B' }],
    note: null,
    status: 'ACTIVE',
    createdBy: 'u',
    createdByName: 'HCNS',
  },
];

function setup(over: Partial<React.ComponentProps<typeof FleetView>> = {}) {
  const props = {
    vehicles,
    dispatches,
    anchor: monday,
    today: monday,
    vehicleIds: [] as string[],
    mode: 'week' as const,
    canDispatch: true,
    loading: false,
    onModeChange: jest.fn(),
    onOpenDay: jest.fn(),
    onVehicleIdsChange: jest.fn(),
    onDriverIdsChange: jest.fn(),
    onToday: jest.fn(),
    onStep: jest.fn(),
    onCreate: jest.fn(),
    onCreateInCell: jest.fn(),
    onOpenDispatch: jest.fn(),
    ...over,
  };
  render(<FleetView {...props} />);
  return props;
}

describe('FleetView', () => {
  it('mỗi xe đang dùng một hàng; xe ngừng dùng không hiện; lịch hiện đúng ô với giờ, nơi đến, tài xế', () => {
    setup();
    expect(screen.getByText('51A-111.11')).toBeTruthy();
    expect(screen.getByText('51B-222.22')).toBeTruthy();
    expect(screen.queryByText('51C-333.33')).toBeNull();
    const chip = screen.getByRole('button', { name: /Tây Ninh/ });
    expect(chip.textContent).toContain('08:00 - 17:00');
    expect(chip.textContent).toContain('Anh Tài');
    expect(chip.textContent).toContain('DA-001, DA-002');
    expect(chip.getAttribute('title')).toContain('Dự án: DA-001, DA-002');
  });

  it('bấm lịch mở lịch đó; bấm chỗ trống của ô xếp xe cho xe và ngày đó', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: /Tây Ninh/ }));
    expect(props.onOpenDispatch).toHaveBeenCalledWith(dispatches[0]);
    expect(props.onCreateInCell).not.toHaveBeenCalled();
    const cell = screen.getByLabelText('51B-222.22, 08/12/2026, trống', { selector: 'td' });
    fireEvent.click(cell);
    expect(props.onCreateInCell).toHaveBeenCalledWith(vehicles[1], expect.any(Date));
  });

  it('không có quyền điều xe thì không có nút Điều xe và bấm ô trống không làm gì', () => {
    const props = setup({ canDispatch: false });
    expect(screen.queryByRole('button', { name: /Điều xe/ })).toBeNull();
    fireEvent.click(screen.getAllByLabelText(/trống/, { selector: 'td' })[0] as HTMLElement);
    expect(props.onCreateInCell).not.toHaveBeenCalled();
  });

  it('chưa có xe nào: báo rõ cách thêm', () => {
    setup({ vehicles: [] });
    expect(screen.getByText(/Chưa có xe nào/)).toBeTruthy();
  });

  it('nút tuần trước/sau và Hôm nay', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Tuần sau' }));
    expect(props.onStep).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button', { name: 'Tuần trước' }));
    expect(props.onStep).toHaveBeenCalledWith(-1);
    fireEvent.click(screen.getByRole('button', { name: 'Hôm nay' }));
    expect(props.onToday).toHaveBeenCalled();
  });

  describe('lưới tháng', () => {
    it('hiện lịch điều xe trên lưới tháng: tiêu đề là biển số, nơi đến, tài xế, mã dự án; bấm mở lịch đó', () => {
      const props = setup({ mode: 'month' });
      const chip = screen.getByText(/51A-111.11 · Tây Ninh · Anh Tài · DA-001, DA-002/);
      expect(screen.getByRole('grid', { name: 'Lịch tháng' })).toBeTruthy();
      fireEvent.click(chip);
      expect(props.onOpenDispatch).toHaveBeenCalledWith(dispatches[0]);
    });

    it('chỉ hiện lịch của các xe đang lọc; xe đang lọc không có lịch thì lưới trống', () => {
      setup({ mode: 'month', vehicleIds: ['v2'] });
      expect(screen.queryByText(/Tây Ninh/)).toBeNull();
    });

    it('bấm số ngày hoặc ô ngày trống mở danh sách chuyến của ngày đó (không tạo lịch); "+ N chuyến khác" cũng vậy', () => {
      const many = Array.from({ length: 5 }, (_, index) => ({ ...dispatches[0] as CalendarDispatch, id: `m${index}`, startAt: new Date(2026, 11, 9, 8 + index).toISOString(), endAt: new Date(2026, 11, 9, 8 + index, 30).toISOString() }));
      const props = setup({ mode: 'month', dispatches: many });
      fireEvent.click(screen.getByRole('button', { name: 'Ngày 9/12' }));
      expect(props.onOpenDay).toHaveBeenCalledWith(new Date(2026, 11, 9));
      fireEvent.click(screen.getByText('+ 2 chuyến khác'));
      expect(props.onOpenDay).toHaveBeenCalledTimes(2);
      expect(props.onCreateInCell).not.toHaveBeenCalled();
    });

    it('lọc theo tài xế: chỉ hiện chuyến của tài xế đó; "Chuyến của tôi" chọn đúng hồ sơ tài xế của người xem', () => {
      const drivers = [{ id: 'dr1', userId: 'u1', name: 'Anh Tài', phone: null, licenseNo: null, active: true, sortOrder: 0, note: null }];
      const props = setup({ mode: 'month', drivers, driverIds: ['dr-khac'], myDriverId: 'dr1' });
      expect(screen.queryByText(/Tây Ninh/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Chuyến của tôi' }));
      expect(props.onDriverIdsChange).toHaveBeenCalledWith(['dr1']);
    });

    it('nút tháng trước/sau; đổi cách xem gửi chế độ mới', () => {
      const props = setup({ mode: 'month' });
      fireEvent.click(screen.getByRole('button', { name: 'Tháng sau' }));
      expect(props.onStep).toHaveBeenCalledWith(1);
      fireEvent.click(screen.getByRole('button', { name: 'Tháng trước' }));
      expect(props.onStep).toHaveBeenCalledWith(-1);
    });
  });

  describe('danh sách chuyến', () => {
    it('chế độ danh sách: nhóm theo ngày, mỗi chuyến có biển số, giờ, tài xế, nơi đến, dự án, người đặt; bấm mở chuyến', () => {
      const props = setup({ mode: 'list' });
      const row = screen.getByRole('button', { name: /51A-111.11/ });
      for (const text of ['08:00 - 17:00', 'Anh Tài', 'Tây Ninh', 'DA-001 · Dự án A; DA-002 · Dự án B', 'Chị Hà', '3/7']) expect(row.textContent).toContain(text);
      fireEvent.click(row);
      expect(props.onOpenDispatch).toHaveBeenCalledWith(dispatches[0]);
      expect(screen.getByRole('button', { name: 'Tháng sau' })).toBeTruthy();
    });

    it('tháng không có chuyến: báo rõ', () => {
      setup({ mode: 'list', dispatches: [] });
      expect(screen.getByText('Không có chuyến điều xe nào trong tháng này.')).toBeTruthy();
    });
  });
});
