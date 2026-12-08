import { announceTripRescheduled, tripRescheduledPayload, HRM_PROJECT_REQUEST_RESCHEDULED, RESCHEDULE_DETAIL_LABELS } from './hrm-trip-reschedule.js';

jest.mock('./hrm-request-project-links.js', () => ({
  findRequestProjectLink: jest.fn(async () => ({ projectId: 'p1', projectCode: 'DT001', projectName: 'Dự án A', status: 'REGISTERED' })),
  attachOverlappingRequestsToTrip: jest.fn(async () => undefined),
}));
import { attachOverlappingRequestsToTrip } from './hrm-request-project-links.js';

const trip = {
  id: '11111111-1111-4111-8111-111111111111',
  project_id: '22222222-2222-4222-8222-222222222222',
  employee_id: '33333333-3333-4333-8333-333333333333',
  destination: 'NM ĐMT Phù Mỹ',
  from_date: '2026-12-09',
  to_date: '2026-12-10',
  days_count: 2,
  reason_name: 'Công tác theo kế hoạch',
};

describe('đơn công tác gắn dự án đổi thời gian: báo sang dự án', () => {
  it('nội dung sự kiện có ngày mới và chỉ các dòng chi tiết liên quan thời gian / nơi công tác', () => {
    const payload = tripRescheduledPayload(trip, new Date('2026-12-08T00:00:00Z'));
    expect(payload).toMatchObject({ requestKind: 'business_trip', requestId: trip.id, projectId: trip.project_id, fromDate: '2026-12-09', toDate: '2026-12-10' });
    const labels = payload.detailsPatch.map((d) => d.label);
    expect(labels.every((label) => RESCHEDULE_DETAIL_LABELS.includes(label))).toBe(true);
    expect(labels).toEqual(expect.arrayContaining(['Địa điểm công tác', 'Số ngày công tác']));
    expect(labels).not.toContain('Lý do');
  });

  it('ghi sự kiện vào outbox cùng giao dịch và kéo thêm đơn rơi vào khoảng mới', async () => {
    const query = jest.fn(async () => ({ rows: [] }));
    await announceTripRescheduled({ query } as never, 't1', trip);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, values] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('outbox_events');
    expect(values[2]).toBe(HRM_PROJECT_REQUEST_RESCHEDULED);
    expect(JSON.parse(String(values[4])).payload.toDate).toBe('2026-12-10');
    expect(attachOverlappingRequestsToTrip).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tripId: trip.id, fromDate: '2026-12-09', toDate: '2026-12-10', project: expect.objectContaining({ id: trip.project_id }) }),
    );
  });

  it('đơn không gắn dự án: không phát gì', async () => {
    const query = jest.fn();
    await announceTripRescheduled({ query } as never, 't1', { ...trip, project_id: null });
    expect(query).not.toHaveBeenCalled();
  });
});
