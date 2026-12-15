import type { CalendarDispatch } from '@enterprise-platform/contracts-calendar';
import { noticesForCancel, noticesForCreate, noticesForUpdate, tripChanges, tripPayloads, type TripSnapshot } from './calendar-fleet-notices.js';

const dispatch = (overrides: Partial<CalendarDispatch> = {}): CalendarDispatch => ({
  id: 'd1',
  vehicleId: 'v1',
  plateNo: '51A-123.45',
  vehicleName: 'Toyota Innova',
  vehicleColor: '#0ea5e9',
  driverId: 'dr1',
  driverName: 'Tài Một',
  startAt: '2026-12-01T01:00:00.000Z',
  endAt: '2026-12-01T10:00:00.000Z',
  destination: 'Tây Ninh',
  purpose: null,
  passengers: 3,
  requesterUserId: 'req',
  requesterName: 'Người đặt',
  projects: [{ id: 'p1', code: 'DA01', name: 'Dự án 1' }],
  note: null,
  status: 'ACTIVE',
  createdBy: 'actor',
  createdByName: 'Người điều',
  ...overrides,
});
const snap = (overrides: Partial<CalendarDispatch> = {}, driverUserId: string | null = 'drv'): TripSnapshot => ({ dispatch: dispatch(overrides), driverUserId });
const brief = (notices: ReturnType<typeof noticesForCreate>) => notices.map((n) => `${n.audience}:${n.kind}:${n.userId}`);

describe('thông báo chuyến điều xe', () => {
  it('tạo: tài xế có tài khoản và người đặt đều được báo; tài xế chỉ có tên thì bỏ qua êm', () => {
    expect(brief(noticesForCreate(snap()))).toEqual(['driver:assigned:drv', 'requester:assigned:req']);
    expect(brief(noticesForCreate(snap({}, null)))).toEqual(['requester:assigned:req']);
    expect(noticesForCreate(snap({ requesterUserId: null, requesterName: null }, null))).toEqual([]);
  });

  it('người vừa là tài xế vừa là người đặt chỉ nhận một thông báo', () => {
    expect(brief(noticesForCreate(snap({ requesterUserId: 'DRV' })))).toEqual(['driver:assigned:drv']);
  });

  it('sửa không đổi gì liên quan (số người, ghi chú) thì không báo', () => {
    expect(noticesForUpdate(snap(), snap({ passengers: 5, note: 'mang giấy tờ' }))).toEqual([]);
    expect(tripChanges(dispatch(), dispatch({ passengers: 1 }))).toEqual([]);
  });

  it('đổi giờ hoặc nơi đến: báo "đã đổi" cho tài xế và người đặt, nêu cái đã đổi', () => {
    const notices = noticesForUpdate(snap(), snap({ startAt: '2026-12-01T02:00:00.000Z', destination: 'Bình Dương' }));
    expect(brief(notices)).toEqual(['driver:changed:drv', 'requester:changed:req']);
    expect(notices[0]?.changes).toEqual(['giờ đi', 'nơi đến']);
  });

  it('đổi tài xế: người cũ nhận "không còn phụ trách", người mới nhận "được điều", người đặt biết tài xế đổi', () => {
    const notices = noticesForUpdate(snap(), snap({ driverId: 'dr2', driverName: 'Tài Hai' }, 'drv2'));
    expect(brief(notices)).toEqual(['driver:released:drv', 'driver:assigned:drv2', 'requester:changed:req']);
    expect(notices[2]?.changes).toEqual(['tài xế']);
  });

  it('thêm tài xế vào chuyến chưa có, hoặc bỏ tài xế khỏi chuyến', () => {
    expect(brief(noticesForUpdate(snap({ driverId: null, driverName: null }, null), snap()))).toEqual(['driver:assigned:drv', 'requester:changed:req']);
    expect(brief(noticesForUpdate(snap(), snap({ driverId: null, driverName: null }, null)))).toEqual(['driver:released:drv', 'requester:changed:req']);
  });

  it('đổi xe nhưng giữ tài xế: tài xế nhận "đã đổi"', () => {
    const notices = noticesForUpdate(snap(), snap({ vehicleId: 'v2', plateNo: '51B-999.99' }));
    expect(notices[0]).toMatchObject({ audience: 'driver', kind: 'changed', changes: ['xe'] });
  });

  it('đổi người đặt xe: người cũ "không còn đứng tên", người mới "được điều"', () => {
    expect(brief(noticesForUpdate(snap(), snap({ requesterUserId: 'req2' })))).toEqual(['requester:released:req', 'requester:assigned:req2']);
  });

  it('huỷ: báo tài xế và người đặt', () => {
    expect(brief(noticesForCancel(snap()))).toEqual(['driver:cancelled:drv', 'requester:cancelled:req']);
    expect(noticesForCancel(snap({ requesterUserId: null }, null))).toEqual([]);
  });

  it('gom thành sự kiện: một dòng cho mỗi (vai, loại), nội dung lấy khoảng đầu và giờ về của khoảng cuối', () => {
    const first = dispatch();
    const last = dispatch({ id: 'd2', startAt: '2026-12-03T01:00:00.000Z', endAt: '2026-12-03T10:00:00.000Z' });
    const payloads = tripPayloads(noticesForCreate(snap()), { first, last, periodCount: 2 }, { userId: 'actor', name: 'Người điều' });
    expect(payloads.map((p) => `${p.audience}:${p.kind}`)).toEqual(['driver:assigned', 'requester:assigned']);
    expect(payloads[0]).toMatchObject({
      eventId: 'd1',
      recipientUserIds: ['drv'],
      endAt: last.endAt,
      periodCount: 2,
      projects: ['DA01'],
      deepLink: '/calendar?dispatch=d1&at=2026-12-01T01%3A00%3A00.000Z',
    });
  });
});
