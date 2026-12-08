import { announceTripRescheduled, tripRescheduledPayload, HRM_PROJECT_REQUEST_RESCHEDULED, RESCHEDULE_DETAIL_LABELS } from './hrm-trip-reschedule.js';

jest.mock('./hrm-request-project-links.js', () => ({
  ...jest.requireActual('./hrm-request-project-links.js'),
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
    // Câu đầu là ghi sự kiện; sau đó duyệt các đơn đã kéo theo (không có đơn nào ở đây).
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

describe('đơn đã kéo vào dự án theo đơn công tác: gỡ khi không còn rơi vào khoảng mới', () => {
  const { rangesOverlap, unlinkNoLongerOverlapping, HRM_PROJECT_REQUEST_UNLINKED } = jest.requireActual('./hrm-trip-reschedule.js') as typeof import('./hrm-trip-reschedule.js');
  const tripWindow = { id: trip.id, employeeId: trip.employee_id, projectId: trip.project_id, fromDate: '2026-12-09', toDate: '2026-12-10' };

  /** Giả lập: một liên kết BUSINESS_TRIP của đơn nghỉ có ngày `leave`, đơn công tác khác (nếu có) là `other`. */
  function fakeDb(leave: { from: string; to: string } | null, other: string | null) {
    const writes: { sql: string; values: unknown[] }[] = [];
    const query = jest.fn(async (sql: string, values: unknown[] = []) => {
      if (sql.includes('FROM hrm_schema.request_project_links') && sql.includes("link_type='BUSINESS_TRIP'")) return { rows: [{ id: 'l1', request_kind: 'leave', request_id: 'r1' }] };
      if (sql.includes('FROM hrm_schema.leave_requests')) return { rows: leave ? [{ from_date: leave.from, to_date: leave.to }] : [] };
      if (sql.includes('FROM hrm_schema.business_trip_requests')) return { rows: other ? [{ id: other }] : [] };
      writes.push({ sql, values });
      return { rows: [] };
    });
    return { db: { query } as never, writes };
  }

  it('hai khoảng ngày giao nhau theo ngày, kể cả chạm biên', () => {
    expect(rangesOverlap('2026-12-10', '2026-12-12', '2026-12-09', '2026-12-10')).toBe(true);
    expect(rangesOverlap('2026-12-11', '2026-12-12', '2026-12-09', '2026-12-10')).toBe(false);
  });

  it('đơn vẫn rơi trong khoảng mới thì giữ nguyên', async () => {
    const { db, writes } = fakeDb({ from: '2026-12-10', to: '2026-12-10' }, null);
    await expect(unlinkNoLongerOverlapping(db, 't', tripWindow)).resolves.toEqual({ unlinked: 0, moved: 0 });
    expect(writes).toHaveLength(0);
  });

  it('đơn ra ngoài khoảng mới: xoá liên kết ở HRM và phát sự kiện gỡ (không có đơn công tác khác phủ)', async () => {
    const { db, writes } = fakeDb({ from: '2026-12-02', to: '2026-12-02' }, null);
    await expect(unlinkNoLongerOverlapping(db, 't', tripWindow)).resolves.toEqual({ unlinked: 1, moved: 0 });
    expect(writes.some((w) => w.sql.includes('DELETE FROM hrm_schema.request_project_links'))).toBe(true);
    const outbox = writes.find((w) => w.sql.includes('outbox_events'));
    expect(outbox?.values[2]).toBe(HRM_PROJECT_REQUEST_UNLINKED);
    expect(JSON.parse(String(outbox?.values[4])).payload).toMatchObject({ requestId: 'r1', tripId: trip.id, newViaRequestId: null });
  });

  it('có đơn công tác khác cùng dự án vẫn phủ ngày: chuyển liên kết sang nó, không gỡ', async () => {
    const OTHER = '44444444-4444-4444-8444-444444444444';
    const { db, writes } = fakeDb({ from: '2026-12-02', to: '2026-12-02' }, OTHER);
    await expect(unlinkNoLongerOverlapping(db, 't', tripWindow)).resolves.toEqual({ unlinked: 0, moved: 1 });
    expect(writes.some((w) => w.sql.includes('SET via_request_id'))).toBe(true);
    expect(JSON.parse(String(writes.find((w) => w.sql.includes('outbox_events'))?.values[4])).payload.newViaRequestId).toBe(OTHER);
  });
});
