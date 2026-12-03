import type { CalendarDispatch, CalendarVehicle } from '@enterprise-platform/contracts-calendar';
import { conflictLabel, dispatchConflicts, dispatchDisplayItems, dispatchesOfCell, dispatchSummary, vehicleLabel, visibleVehicles } from './fleet-model';

const vehicle = (id: string, over: Partial<CalendarVehicle> = {}): CalendarVehicle => ({ id, plateNo: `51A-${id}`, name: `Xe ${id}`, seats: 7, color: '#0ea5e9', active: true, sortOrder: 0, note: null, ...over });
const dispatch = (id: string, vehicleId: string, startAt: string, endAt: string, over: Partial<CalendarDispatch> = {}): CalendarDispatch => ({
  id,
  vehicleId,
  plateNo: 'P',
  vehicleName: 'V',
  vehicleColor: '#0ea5e9',
  driverId: null,
  driverName: null,
  startAt,
  endAt,
  destination: null,
  purpose: null,
  passengers: null,
  requesterUserId: null,
  requesterName: null,
  projects: [],
  note: null,
  status: 'ACTIVE',
  createdBy: 'u',
  createdByName: '',
  ...over,
});
const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).toISOString();

describe('dispatchesOfCell', () => {
  const list = [
    dispatch('b', 'v1', at(7, 13), at(7, 15)),
    dispatch('a', 'v1', at(7, 8), at(7, 10)),
    dispatch('night', 'v1', at(6, 22), at(8, 6)),
    dispatch('other', 'v2', at(7, 8), at(7, 10)),
    dispatch('next', 'v1', at(8, 8), at(8, 10)),
  ];

  it('chỉ lấy lịch của xe đó trong ngày đó, sớm trước', () => {
    expect(dispatchesOfCell(list, 'v1', new Date(2026, 11, 7)).map((item) => item.id)).toEqual(['night', 'a', 'b']);
  });

  it('lịch qua đêm hiện ở mọi ngày nó đi qua; lịch đúng 00:00 ngày sau không lọt vào ngày trước', () => {
    expect(dispatchesOfCell(list, 'v1', new Date(2026, 11, 6)).map((item) => item.id)).toEqual(['night']);
    expect(dispatchesOfCell(list, 'v1', new Date(2026, 11, 8)).map((item) => item.id)).toEqual(['night', 'next']);
    const edge = [dispatch('edge', 'v1', at(6, 20), new Date(2026, 11, 7, 0, 0).toISOString())];
    expect(dispatchesOfCell(edge, 'v1', new Date(2026, 11, 7))).toEqual([]);
  });
});

describe('visibleVehicles', () => {
  const vehicles = [vehicle('2', { sortOrder: 2 }), vehicle('1', { sortOrder: 1 }), vehicle('3', { active: false })];
  it('bỏ xe ngừng dùng, theo thứ tự cấu hình', () => {
    expect(visibleVehicles(vehicles, []).map((item) => item.id)).toEqual(['1', '2']);
  });
  it('lọc theo xe đã chọn', () => {
    expect(visibleVehicles(vehicles, ['2']).map((item) => item.id)).toEqual(['2']);
  });
});

describe('nhãn', () => {
  it('vehicleLabel và dispatchSummary', () => {
    expect(vehicleLabel(vehicle('1'))).toBe('51A-1 - Xe 1 (7 chỗ)');
    expect(dispatchSummary({ destination: 'Tây Ninh', purpose: 'x', driverName: 'Tài' })).toBe('Tây Ninh · Tài');
    expect(dispatchSummary({ destination: null, purpose: 'Kiểm định', driverName: null })).toBe('Kiểm định');
    expect(dispatchSummary({ destination: null, purpose: null, driverName: null })).toBe('Điều xe');
    expect(dispatchSummary({ destination: 'Tây Ninh', purpose: null, driverName: 'Tài', projects: [{ code: 'DA-1', name: 'A' }, { code: '', name: 'Dự án B' }] })).toBe('Tây Ninh · Tài · DA-1, Dự án B');
  });
});

describe('dispatchConflicts', () => {
  const list = [
    dispatch('a', 'v1', at(7, 8), at(7, 10), { driverId: 'd1', driverName: 'Tài' }),
    dispatch('b', 'v2', at(7, 9), at(7, 11), { driverId: 'd1' }),
    dispatch('c', 'v3', at(7, 9), at(7, 11), { driverId: null }),
    dispatch('x', 'v1', at(7, 9), at(7, 11), { status: 'CANCELLED' }),
  ];

  it('báo trùng theo xe và theo tài xế đang chọn; lịch đã huỷ không tính', () => {
    const result = dispatchConflicts(list, 'v1', 'd1', null);
    expect(result.vehicle.map((item) => item.id)).toEqual(['a']);
    expect(result.driver.map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('khi sửa một lịch thì không tự trùng với chính nó', () => {
    const result = dispatchConflicts(list, 'v1', 'd1', 'a');
    expect(result.vehicle).toEqual([]);
    expect(result.driver.map((item) => item.id)).toEqual(['b']);
  });

  it('đánh dấu mọi xe và tài xế đang bận trong khoảng; chưa chọn xe/tài xế thì không có trùng', () => {
    const result = dispatchConflicts(list, '', '', null);
    expect([...result.busyVehicleIds].sort()).toEqual(['v1', 'v2', 'v3']);
    expect([...result.busyDriverIds]).toEqual(['d1']);
    expect(result.vehicle).toEqual([]);
    expect(result.driver).toEqual([]);
  });
});

describe('conflictLabel và dispatchDisplayItems', () => {
  it('nhãn cảnh báo có giờ, ngày, nơi đến, người dùng xe và dự án', () => {
    const item = dispatch('a', 'v1', at(3, 7), at(3, 19), { destination: 'Tây Ninh', requesterName: 'Bình', projects: [{ id: 'p', code: 'DA-IMP-008', name: 'A' }] });
    expect(conflictLabel(item)).toBe('07:00 03/12 - 19:00 03/12 (Tây Ninh · Bình · DA-IMP-008)');
    expect(conflictLabel(dispatch('b', 'v1', at(3, 7), at(4, 9)))).toBe('07:00 03/12 - 09:00 04/12');
  });

  it('mục lưới tháng: màu theo xe, tiêu đề có biển số, nguồn DISPATCH', () => {
    const [item] = dispatchDisplayItems([dispatch('a', 'v1', at(3, 7), at(3, 19), { plateNo: '43B-102.50', vehicleColor: '#ef4444', destination: 'Tây Ninh' })]);
    expect(item).toMatchObject({ key: 'DISPATCH:a', source: 'DISPATCH', refId: 'a', title: '43B-102.50 · Tây Ninh', color: '#ef4444', masked: false });
  });
});
