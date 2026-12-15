import type { CalendarFleetRequest } from '@enterprise-platform/contracts-calendar';
import {
  buildBatch,
  buildRequest,
  busyOf,
  conflictCount,
  dayPartTimes,
  detectDayPart,
  displayStatus,
  initialRequestForm,
  isEditableRequest,
  statusTone,
  whenLabel,
} from './fleet-request-model';

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();

const request = (over: Partial<CalendarFleetRequest> = {}): CalendarFleetRequest => ({
  id: 'r1',
  requesterUserId: 'u1',
  requesterName: 'An',
  startAt: at(21, 8),
  endAt: at(21, 17),
  origin: null,
  destination: 'Tây Ninh',
  purpose: 'Khảo sát',
  passengers: 3,
  passengerUsers: [{ userId: 'u2', name: 'Bình' }],
  priority: 'HIGH',
  projects: [{ id: 'p1', code: 'DA01', name: 'Dự án' }],
  preferredVehicleId: 'v1',
  preferredVehicleName: '51A-1',
  notifyBoss: true,
  notifyUsers: [],
  note: null,
  status: 'PENDING',
  decisionByUserId: null,
  decisionByName: null,
  decisionAt: null,
  decisionNote: null,
  dispatch: null,
  createdAt: at(15, 8),
  updatedAt: at(15, 8),
  ...over,
});

describe('biểu mẫu đăng ký xe', () => {
  const defaults = { startDate: '2026-12-21', dayStart: '07:30', dayEnd: '17:00' };

  it('mặc định đi cả ngày theo giờ làm việc của Lịch biểu, ưu tiên bình thường', () => {
    const form = initialRequestForm(null, defaults);
    expect(form).toMatchObject({ startDate: '2026-12-21', endDate: '2026-12-21', startTime: '07:30', endTime: '17:00', part: 'day', priority: 'NORMAL', notifyBoss: false });
  });

  it('chọn nhanh cả ngày, buổi sáng, buổi chiều; giờ tự chọn không có giờ cố định', () => {
    expect(dayPartTimes('day', '07:30', '17:00')).toEqual({ startTime: '07:30', endTime: '17:00' });
    expect(dayPartTimes('morning', '07:30', '17:00')).toEqual({ startTime: '07:30', endTime: '12:00' });
    expect(dayPartTimes('afternoon', '07:30', '17:00')).toEqual({ startTime: '13:00', endTime: '17:00' });
    expect(dayPartTimes('custom', '07:30', '17:00')).toBeNull();
  });

  it('sửa đăng ký cũ: nhận lại lựa chọn nhanh nếu giờ khớp, khác ngày hoặc giờ lạ thì là chọn giờ', () => {
    expect(detectDayPart({ startDate: '2026-12-21', endDate: '2026-12-21', startTime: '07:30', endTime: '12:00' }, '07:30', '17:00')).toBe('morning');
    expect(detectDayPart({ startDate: '2026-12-21', endDate: '2026-12-22', startTime: '07:30', endTime: '17:00' }, '07:30', '17:00')).toBe('custom');
    expect(detectDayPart({ startDate: '2026-12-21', endDate: '2026-12-21', startTime: '09:00', endTime: '10:00' }, '07:30', '17:00')).toBe('custom');
    expect(initialRequestForm(request(), defaults)).toMatchObject({ part: 'custom', destination: 'Tây Ninh', passengers: '3', passengerUserIds: ['u2'], preferredVehicleId: 'v1', notifyBoss: true });
  });

  it('kiểm tra: giờ, điểm đến, mục đích bắt buộc; hợp lệ thì dựng yêu cầu gọn', () => {
    const base = initialRequestForm(null, defaults);
    expect(buildRequest({ ...base, startTime: '' })).toEqual({ error: 'Chọn ngày và giờ đi.' });
    expect(buildRequest({ ...base, endTime: '07:00' })).toEqual({ error: 'Giờ về phải sau giờ đi.' });
    expect(buildRequest(base)).toEqual({ error: 'Nhập điểm đến.' });
    expect(buildRequest({ ...base, destination: ' Đồng Nai ' })).toEqual({ error: 'Nhập mục đích, nội dung chuyến đi.' });
    const built = buildRequest({ ...base, destination: ' Đồng Nai ', purpose: 'Giao hàng', passengers: '4', priority: 'URGENT', origin: '  ', preferredVehicleId: '', notifyBoss: true });
    expect(built).toMatchObject({ request: { destination: 'Đồng Nai', purpose: 'Giao hàng', passengers: 4, priority: 'URGENT', origin: null, preferredVehicleId: null, notifyBoss: true, note: null } });
  });
});

describe('hiển thị đăng ký', () => {
  it('nhãn và sắc thái theo trạng thái; chuyến đã huỷ sau khi duyệt', () => {
    expect(displayStatus(request())).toBe('Chờ duyệt');
    expect(displayStatus(request({ status: 'RETURNED' }))).toBe('Cần chỉnh sửa');
    expect(displayStatus(request({ status: 'REJECTED' }))).toBe('Từ chối');
    expect(displayStatus(request({ status: 'CANCELLED' }))).toBe('Đã huỷ');
    const approved = request({ status: 'APPROVED', dispatch: { id: 'd1', plateNo: '51A-1', vehicleName: 'Xe', driverName: null, status: 'ACTIVE' } });
    expect(displayStatus(approved)).toBe('Đã duyệt');
    expect(statusTone(approved)).toBe('success');
    const cancelled = { ...approved, dispatch: { ...(approved.dispatch as NonNullable<typeof approved.dispatch>), status: 'CANCELLED' as const } };
    expect(displayStatus(cancelled)).toBe('Đã duyệt, chuyến đã huỷ');
    expect(statusTone(cancelled)).toBe('neutral');
  });

  it('khoảng giờ cùng ngày gọn, khác ngày ghi đủ; chỉ chờ duyệt hoặc được trả lại mới sửa được', () => {
    expect(whenLabel(request())).toBe('21/12/2026 08:00 - 17:00');
    expect(whenLabel(request({ endAt: at(22, 12) }))).toBe('21/12/2026 08:00 - 22/12/2026 12:00');
    expect([request(), request({ status: 'RETURNED' })].every(isEditableRequest)).toBe(true);
    expect(['APPROVED', 'REJECTED', 'CANCELLED'].some((status) => isEditableRequest({ status: status as never }))).toBe(false);
  });

  it('số vướng và xe, tài xế bận từ thông tin trùng giờ', () => {
    const row = request({
      rivals: [{ requestId: 'r2', requesterName: 'Bình', priority: 'URGENT', startAt: at(21, 9), endAt: at(21, 10), destination: null, projects: [], preferredVehicleId: 'v1', sameVehicle: true }],
      busy: [{ dispatchId: 'd9', vehicleId: 'v2', plateNo: '51A-2', driverId: 'dr1', driverName: 'Tài', startAt: at(21, 8), endAt: at(21, 9), destination: null, requesterName: null }],
    });
    expect(conflictCount(row)).toBe(2);
    expect(conflictCount(request())).toBe(0);
    const busy = busyOf(row);
    expect([...busy.vehicleIds]).toEqual(['v2']);
    expect([...busy.driverIds]).toEqual(['dr1']);
  });
});

describe('duyệt nhiều đăng ký một lượt', () => {
  const a = request({ id: 'a', requesterName: 'An', startAt: at(21, 8), endAt: at(21, 12) });
  const b = request({ id: 'b', requesterName: 'Bình', startAt: at(21, 10), endAt: at(21, 14) });
  const c = request({ id: 'c', requesterName: 'Cường', startAt: at(22, 8), endAt: at(22, 12) });

  it('mỗi đăng ký được chọn phải có xe', () => {
    expect(buildBatch([], {})).toEqual({ error: 'Chọn ít nhất một đăng ký để duyệt.' });
    expect(buildBatch([a], {})).toMatchObject({ error: expect.stringContaining('Chọn xe cho đăng ký của An') });
  });

  it('chặn sớm hai đăng ký trùng giờ cùng xe hoặc cùng tài xế; khác ngày thì cùng xe được', () => {
    expect(buildBatch([a, b], { a: { vehicleId: 'v1', driverId: '' }, b: { vehicleId: 'v1', driverId: '' } })).toMatchObject({ error: expect.stringContaining('cùng một xe') });
    expect(buildBatch([a, b], { a: { vehicleId: 'v1', driverId: 'd1' }, b: { vehicleId: 'v2', driverId: 'd1' } })).toMatchObject({ error: expect.stringContaining('cùng một tài xế') });
    expect(buildBatch([a, c], { a: { vehicleId: 'v1', driverId: '' }, c: { vehicleId: 'v1', driverId: '' } })).toEqual({
      request: { items: [{ requestId: 'a', vehicleId: 'v1', driverId: null }, { requestId: 'c', vehicleId: 'v1', driverId: null }] },
    });
  });
});
