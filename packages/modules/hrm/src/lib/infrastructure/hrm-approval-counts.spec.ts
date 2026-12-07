import { countApprovalTabs, foldVietnamese } from './hrm-approval-counts';

describe('đếm đơn theo tab', () => {
  it('bỏ dấu tiếng Việt như màn hình', () => {
    expect(foldVietnamese('Nguyễn Trần Như Quỳnh Đỗ')).toBe('nguyen tran nhu quynh do');
  });

  it('gọi MỘT truy vấn tổng hợp cho một loại đơn, đúng 4 số, tham số theo thứ tự phạm vi xem rồi phạm vi duyệt', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const pool = {
      query: async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
        return { rows: [{ all_count: 9, mine: 3, processing: 2, done: 4 }] };
      },
    };
    const approvals = {
      listFilter: async (_ctx: unknown, _kind: unknown, alias: string, first: number, options?: { decidableOnly?: boolean }) => ({
        sql: options?.decidableOnly ? `${alias}.id = ANY($${first}::uuid[])` : 'TRUE',
        params: options?.decidableOnly ? [['x']] : [],
      }),
    };
    const result = await countApprovalTabs(
      approvals as never,
      { pool: pool as never, tenantId: 't1', principal: { userId: 'u1', permissions: [] } },
      'ot',
      { search: 'Quỳnh', department: 'Hành chính', from: '2026-12-01', to: '2026-12-31', currentStep: 'Bước 2' },
    );
    expect(result).toEqual({ all: 9, mine: 3, processing: 2, done: 4 });
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain('FROM hrm_schema.ot_requests r');
    expect(calls[0].sql).toContain('(r.group_id IS NULL OR r.group_id = r.id)');
    expect(calls[0].sql).toContain('employee_directory');
    expect(calls[0].params[0]).toBe('t1');
    expect(calls[0].params[1]).toEqual(['x']);
    expect(calls[0].params).toContain('%quynh%');
  });
});
