import { appliedRangeFilter, appliedRangeMeta, appliedRangeOrder, parseAppliedRange } from './hrm-applied-range';

describe('lọc theo ngày áp dụng', () => {
  it('đọc và kiểm tra tham số', () => {
    expect(parseAppliedRange({})).toEqual({ from: undefined, to: undefined, includePending: false, limit: undefined });
    expect(parseAppliedRange({ appliedFrom: '2026-10-01', appliedTo: '2026-10-31', includePending: '1', limit: '50' })).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
      includePending: true,
      limit: 50,
    });
    expect(() => parseAppliedRange({ appliedFrom: '2026-13-01' })).toThrow();
    expect(() => parseAppliedRange({ appliedTo: 'hôm nay' })).toThrow();
    expect(() => parseAppliedRange({ limit: '0' })).toThrow();
    expect(() => parseAppliedRange({ limit: 'abc' })).toThrow();
    expect(parseAppliedRange({ limit: '999999999' }).limit).toBe(20000);
  });

  it('không có khoảng thì không lọc, kể cả khi đòi kèm đơn chờ', () => {
    expect(appliedRangeFilter('leave', 'lr', 4, parseAppliedRange({ includePending: '1' }))).toEqual({ sql: 'TRUE', params: [] });
  });

  it('đánh số tham số từ nextIndex và so sánh cột thật của từng bảng', () => {
    const leave = appliedRangeFilter('leave', 'lr', 7, parseAppliedRange({ appliedFrom: '2026-10-01', appliedTo: '2026-10-31' }));
    expect(leave.params).toEqual(['2026-10-01', '2026-10-31']);
    expect(leave.sql).toBe('(lr.to_date >= $7::date AND lr.from_date <= $8::date)');
    const ot = appliedRangeFilter('ot', 'ot_requests', 3, parseAppliedRange({ appliedTo: '2026-10-31' }));
    expect(ot).toEqual({ sql: '(ot_requests.work_date <= $3::date)', params: ['2026-10-31'] });
  });

  it('includePending giữ mọi đơn chờ ngoài khoảng', () => {
    const { sql } = appliedRangeFilter('correction', 'c', 2, parseAppliedRange({ appliedFrom: '2026-10-01', includePending: '1' }));
    expect(sql).toBe(`(c.status IN ('PENDING','PEER_CONFIRMED') OR (c.request_date >= $2::date))`);
  });

  it('có limit thì đơn chờ xếp trước và chỉ đếm lại khi chạm giới hạn', async () => {
    const range = parseAppliedRange({ limit: '2' });
    expect(appliedRangeOrder('r', 'r.created_at DESC', range)).toContain('DESC, r.created_at DESC');
    expect(appliedRangeOrder('r', 'r.created_at DESC', parseAppliedRange({}))).toBe('r.created_at DESC');
    const count = jest.fn().mockResolvedValue(9);
    expect(await appliedRangeMeta(range, 1, count)).toEqual({ total: 1, truncated: false });
    expect(count).not.toHaveBeenCalled();
    expect(await appliedRangeMeta(range, 2, count)).toEqual({ total: 9, truncated: true });
    expect(await appliedRangeMeta(parseAppliedRange({}), 5, count)).toEqual({ total: 5, truncated: false });
  });
});
