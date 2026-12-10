import { syncEmployeeProcedureResults } from './hrm-procedure-sync.js';
import {
  PROXY_LIST_TABLES,
  attachProxyOwners,
  isCreatedOnBehalfBy,
  proxyCreatedFilter,
  proxyCreatedScope,
} from './hrm-request-proxy-list.js';

jest.mock('./hrm-procedure-sync.js', () => ({ syncEmployeeProcedureResults: jest.fn(async () => undefined) }));

type Call = { sql: string; params: unknown[] };
const fakeDb = (rows: unknown[], calls: Call[] = []) => ({
  query: async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    return { rows, rowCount: rows.length };
  },
});

describe('danh sách "tôi tạo hộ"', () => {
  it('bộ lọc chỉ lấy đơn tạo hộ do chính người gọi gửi và loại đơn của chính mình', () => {
    const filter = proxyCreatedFilter('lr', 4, 'u-actor');
    expect(filter.params).toEqual(['u-actor']);
    expect(filter.sql).toContain('lr.created_on_behalf = true');
    expect(filter.sql).toContain('lr.submitted_by = $4::uuid');
    expect(filter.sql).toContain('NOT EXISTS');
    expect(filter.sql).toContain('me.user_id = $4::uuid AND me.id = lr.employee_id');
  });

  it('đồng bộ kết quả quy trình của các chủ đơn do mình tạo hộ rồi trả bộ lọc', async () => {
    const calls: Call[] = [];
    const db = fakeDb([{ employee_id: 'e-a' }, { employee_id: 'e-b' }], calls);
    const scope = await proxyCreatedScope(db as never, 't1', 'u-actor', 'ot_requests', 'ot_requests', 6);
    expect(calls[0].sql).toContain('hrm_schema.ot_requests');
    expect(calls[0].params).toEqual(['t1', 'u-actor']);
    expect(syncEmployeeProcedureResults).toHaveBeenCalledTimes(2);
    expect(scope.sql).toContain('ot_requests.submitted_by = $6::uuid');
    expect(scope.params).toEqual(['u-actor']);
  });

  it('gắn dấu createdByMe và tên người được làm hộ, một truy vấn cho cả danh sách', async () => {
    const calls: Call[] = [];
    const db = fakeDb([{ id: 'e1', full_name: 'Nhân viên A' }], calls);
    const rows = await attachProxyOwners(db as never, 't1', [
      { id: 'r1', employeeId: 'e1' },
      { id: 'r2', employeeId: 'e1' },
      { id: 'r3', employeeId: 'e2' },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].params).toEqual(['t1', ['e1', 'e2']]);
    expect(rows).toEqual([
      { id: 'r1', employeeId: 'e1', createdByMe: true, onBehalfOfName: 'Nhân viên A' },
      { id: 'r2', employeeId: 'e1', createdByMe: true, onBehalfOfName: 'Nhân viên A' },
      { id: 'r3', employeeId: 'e2', createdByMe: true, onBehalfOfName: null },
    ]);
  });

  it('danh sách rỗng thì không truy vấn', async () => {
    const calls: Call[] = [];
    expect(await attachProxyOwners(fakeDb([], calls) as never, 't1', [])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('chỉ xác nhận người tạo hộ với đúng loại đơn tạo hộ được phép', async () => {
    expect(Object.keys(PROXY_LIST_TABLES).sort()).toEqual(['absence', 'business_trip', 'correction', 'leave', 'ot']);
    const calls: Call[] = [];
    const ok = await isCreatedOnBehalfBy(fakeDb([{ '?column?': 1 }], calls) as never, 't1', 'leave', '11111111-1111-4111-8111-111111111111', 'u1');
    expect(ok).toBe(true);
    expect(calls[0].sql).toContain('hrm_schema.leave_requests');
    expect(calls[0].sql).toContain('created_on_behalf = true AND submitted_by = $3::uuid');
    // Loại đơn không có tạo hộ, hay id không hợp lệ: không truy vấn, không cho xem.
    const none: Call[] = [];
    expect(await isCreatedOnBehalfBy(fakeDb([{}], none) as never, 't1', 'shift_change', '11111111-1111-4111-8111-111111111111', 'u1')).toBe(false);
    expect(await isCreatedOnBehalfBy(fakeDb([{}], none) as never, 't1', 'leave', 'x; DROP TABLE', 'u1')).toBe(false);
    expect(none).toHaveLength(0);
    expect(await isCreatedOnBehalfBy(fakeDb([]) as never, 't1', 'leave', '11111111-1111-4111-8111-111111111111', 'u2')).toBe(false);
  });
});
