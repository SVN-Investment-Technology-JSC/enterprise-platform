import type { Pool } from 'pg';
import { loadPendingCalendarRequests } from './hrm-calendar-pending';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const query = { from: '2026-12-01', to: '2026-12-31', userIds: [U1, U2] };

function pool(handlers: Record<string, unknown[]>) {
  const run = jest.fn(async (sql: string) => {
    const hit = Object.keys(handlers).find((k) => sql.includes(k));
    return { rows: hit ? handlers[hit] : [] };
  });
  return { db: { query: run } as unknown as Pool, run };
}

describe('loadPendingCalendarRequests', () => {
  it('không có hồ sơ nhân viên thì không truy vấn đơn', async () => {
    const { db, run } = pool({});
    expect(await loadPendingCalendarRequests(db, 't1', query)).toEqual({ leaves: [], trips: [] });
    expect(run.mock.calls.some(([sql]) => String(sql).includes('leave_requests'))).toBe(false);
  });

  it('chỉ đọc, chỉ lấy đơn PENDING, không chọn lý do, nơi đến, dự án hay dữ liệu lương', async () => {
    const { db, run } = pool({
      'FROM hrm_schema.employee_directory': [
        { employee_id: 'e1', user_id: U1 },
        { employee_id: 'e2', user_id: U2 },
      ],
      'FROM hrm_schema.leave_requests': [
        { id: 'l1', employee_id: 'e1', from_date: '2026-12-10', to_date: '2026-12-11', leave_type_name: 'Phép năm', unit: 'DAYS', duration: 2, day_quantity: 2, from_at: null, to_at: null },
      ],
      'FROM hrm_schema.business_trip_requests': [
        { id: 't1', employee_id: 'e2', from_date: '2026-12-12', to_date: '2026-12-12', days_count: 0.5, from_at: null, to_at: null, destination: 'Bình Phước', project_name: null },
      ],
    });
    const result = await loadPendingCalendarRequests(db, 't1', query);
    expect(result.leaves).toEqual([
      { requestId: 'l1', userId: U1, fromDate: '2026-12-10', toDate: '2026-12-11', halfDay: false, leaveTypeName: 'Phép năm', approverNames: [] },
    ]);
    expect(result.trips).toEqual([{ requestId: 't1', userId: U2, fromDate: '2026-12-12', toDate: '2026-12-12', halfDay: true, destination: 'Bình Phước', projectName: null, approverNames: [] }]);
    const sqls = run.mock.calls.map(([sql]) => String(sql));
    for (const sql of sqls) expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
    const leaveSql = sqls.find((s) => s.includes('hrm_schema.leave_requests')) as string;
    expect(leaveSql).toContain("r.status='PENDING'");
    expect(leaveSql).not.toMatch(/r\.reason\b|salary|payroll/i);
    const tripSql = sqls.find((s) => s.includes('hrm_schema.business_trip_requests')) as string;
    expect(tripSql).toContain("b.status='PENDING'");
    expect(tripSql).not.toMatch(/b\.reason\b|salary|payroll/i);
  });
});
