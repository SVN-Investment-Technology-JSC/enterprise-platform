import {
  ALL_MONTHS_LIMIT,
  appliedDateRange,
  appliedListQuery,
  filterApprovals,
  inMonth,
  loadRangeOf,
  pendingOutsideMonth,
  tabCounts,
  type ActionAbility,
  type ApprovalFilter,
  type Row,
} from './approvals-model';

const row = (id: string, status: string, extra: Record<string, unknown> = {}): Row =>
  ({
    id,
    key: `LEAVE:${id}`,
    status,
    source: { kind: 'LEAVE', label: 'Nghỉ phép' },
    employeeName: 'An',
    employeeCode: 'NV1',
    department: 'Kho',
    created: '2026-10-01T01:00:00.000Z',
    period: '',
    reasonLabel: '—',
    descriptionText: '—',
    ...extra,
  }) as unknown as Row;

// Tôi được duyệt mọi đơn chờ, trừ đơn "mine-done" (tôi đã duyệt phần mình).
const ability: ActionAbility = { eligible: (r) => r.id !== 'waiting-other', procedureActionable: () => false };
const base: ApprovalFilter = { tab: 'ALL', kind: '', department: '', status: '', search: '', from: '', to: '', month: '2026-10' };

const rows = [
  row('oct', 'APPROVED', { fromDate: '2026-10-10', toDate: '2026-10-10' }),
  row('sep-oct', 'APPROVED', { fromDate: '2026-09-29', toDate: '2026-10-02' }),
  row('oct-nov', 'REJECTED', { fromDate: '2026-10-30', toDate: '2026-11-02' }),
  row('sep', 'APPROVED', { fromDate: '2026-09-10', toDate: '2026-09-10' }),
  row('oct-pending', 'PENDING', { fromDate: '2026-10-12', toDate: '2026-10-12' }),
  row('sep-pending', 'PENDING', { fromDate: '2026-09-11', toDate: '2026-09-11' }),
  row('nov-pending', 'PENDING', { fromDate: '2026-11-11', toDate: '2026-11-11' }),
  row('waiting-other', 'PENDING', { fromDate: '2026-08-11', toDate: '2026-08-11' }),
];
const ids = (f: Partial<ApprovalFilter>) => filterApprovals(rows, { ...base, ...f }, ability).map((r) => r.id).sort();

describe('lọc theo tháng ở màn Đơn từ cần xử lý', () => {
  it('đơn nhiều ngày / vắt tháng thuộc mọi tháng nó chạm tới', () => {
    expect(inMonth(rows[1], '2026-09')).toBe(true);
    expect(inMonth(rows[1], '2026-10')).toBe(true);
    expect(inMonth(rows[1], '2026-11')).toBe(false);
    expect(inMonth(rows[2], '2026-11')).toBe(true);
    expect(inMonth(rows[3], '2026-10')).toBe(false);
    // Không chọn tháng (tất cả các tháng) thì mọi đơn đều thuộc.
    expect(inMonth(rows[3], '')).toBe(true);
    expect(inMonth(rows[3], undefined)).toBe(true);
  });

  it('"Tất cả" và "Đã xử lý" theo tháng', () => {
    expect(ids({ tab: 'DONE' })).toEqual(['oct', 'oct-nov', 'sep-oct']);
    expect(ids({ tab: 'ALL' })).toEqual(['oct', 'oct-nov', 'oct-pending', 'sep-oct']);
    expect(ids({ tab: 'ALL', month: '' })).toHaveLength(rows.length);
  });

  it('hai tab chờ luôn hiện MỌI đơn chờ bất kể tháng (đơn chờ ở tháng khác không bị lọt)', () => {
    expect(ids({ tab: 'MINE' })).toEqual(['nov-pending', 'oct-pending', 'sep-pending']);
    expect(ids({ tab: 'PROCESSING' })).toEqual(['waiting-other']);
    expect(ids({ tab: 'MINE', month: '2026-01' })).toEqual(['nov-pending', 'oct-pending', 'sep-pending']);
  });

  it('khoảng ngày công nhập tay thắng tháng và áp cho mọi tab', () => {
    expect(ids({ tab: 'ALL', from: '2026-11-01', to: '2026-11-30' })).toEqual(['nov-pending', 'oct-nov']);
    expect(ids({ tab: 'MINE', from: '2026-11-01', to: '2026-11-30' })).toEqual(['nov-pending']);
  });

  it('số ở tab bằng số dòng của tab; đơn chờ ngoài tháng chỉ làm tăng hai tab chờ', () => {
    const counts = tabCounts(rows, base, ability);
    expect(counts).toEqual({ all: 4, mine: 3, processing: 1, done: 3 });
    for (const [tab, count] of [['ALL', counts.all], ['MINE', counts.mine], ['PROCESSING', counts.processing], ['DONE', counts.done]] as const)
      expect(ids({ tab })).toHaveLength(count);
    expect(tabCounts(rows, { ...base, month: '' }, ability)).toEqual({ all: 8, mine: 3, processing: 1, done: 4 });
  });

  it('báo số đơn chờ nằm ngoài tháng đang xem (không báo khi xem tất cả tháng hoặc nhập khoảng ngày công)', () => {
    expect(pendingOutsideMonth(rows, base, ability)).toEqual({ total: 3, mine: 2 });
    expect(pendingOutsideMonth(rows, { ...base, month: '' }, ability)).toEqual({ total: 0, mine: 0 });
    expect(pendingOutsideMonth(rows, { ...base, from: '2026-10-01' }, ability)).toEqual({ total: 0, mine: 0 });
  });

  it('khoảng nạp từ máy chủ: khoảng nhập tay thắng tháng; tất cả các tháng thì có giới hạn', () => {
    expect(loadRangeOf({ month: '2026-02', from: '', to: '' })).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(loadRangeOf({ month: '2026-02', from: '2026-03-05', to: '' })).toEqual({ from: '2026-03-05', to: '' });
    expect(loadRangeOf({ month: '', from: '', to: '' })).toEqual({ from: '', to: '' });
    expect(appliedListQuery({ from: '2026-02-01', to: '2026-02-28' })).toEqual(['appliedFrom=2026-02-01', 'appliedTo=2026-02-28', 'includePending=1']);
    expect(appliedListQuery({ from: '', to: '2026-02-28' })).toEqual(['appliedTo=2026-02-28', 'includePending=1']);
    expect(appliedListQuery({ from: '', to: '' })).toEqual([`limit=${ALL_MONTHS_LIMIT}`]);
  });

  it('đơn tuỳ chỉnh lấy ngày áp dụng từ thời điểm bắt đầu / kết thúc (giờ Việt Nam)', () => {
    expect(
      appliedDateRange({ created: '2026-10-01T00:00:00Z', fromAt: '2026-10-31T17:30:00Z', toAt: '2026-11-01T02:00:00Z' } as never),
    ).toEqual({ from: '2026-11-01', to: '2026-11-01' });
  });
});
