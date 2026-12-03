import type { CalendarDispatch, CalendarVehicle } from '@enterprise-platform/contracts-calendar';
import { dispatchesOfCell, dispatchSummary, vehicleLabel, visibleVehicles } from './fleet-model';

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
