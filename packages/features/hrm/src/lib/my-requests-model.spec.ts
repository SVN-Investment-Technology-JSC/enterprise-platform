import {
  detailStatusMeta,
  inMonth,
  matchesScope,
  matchesStatusFilter,
  mergeCreatedOnBehalf,
  monthStats,
  pickSelectedId,
  previousMonthLabel,
  proxyForNameOf,
  requestMonthOf,
  requestPeriodMonth,
  rowStatusMeta,
  type MyRequestRow,
} from './my-requests-model';

const row = (over: Partial<MyRequestRow> = {}): MyRequestRow => ({
  id: 'r1',
  code: 'NP-1',
  kind: 'leave',
  typeName: 'Đơn nghỉ',
  createdAt: '10/10/2026',
  rawCreatedAt: '2026-10-10T03:00:00.000Z',
  effectiveDate: '13/10/2026',
  duration: '1 ngày',
  reason: 'Việc gia đình',
  description: '—',
  approver: 'Quản lý',
  workflowStatus: 'PENDING_APPROVAL',
  requestStatus: 'PENDING',
  statusText: 'Chờ phê duyệt',
  ...over,
});

describe('my-requests-model', () => {
  it('tháng của đơn tính theo giờ Việt Nam (đơn lúc 20:00 UTC ngày cuối tháng đã sang tháng sau)', () => {
    expect(
      requestMonthOf(row({ rawCreatedAt: '2026-09-30T20:00:00.000Z' })),
    ).toBe('2026-10');
    expect(
      requestMonthOf(row({ rawCreatedAt: '2026-09-30T16:59:00.000Z' })),
    ).toBe('2026-09');
    expect(requestMonthOf(row({ rawCreatedAt: undefined }))).toBe('');
    expect(inMonth(row(), null)).toBe(true);
    expect(inMonth(row(), '2026-09')).toBe(false);
  });

  it('lọc tháng theo thời gian của đơn: tạo 02/12 cho 30/11 thì thuộc tháng 11, không thuộc tháng 12', () => {
    const created = '2026-12-02T03:00:00.000Z';
    const periodMonth = requestPeriodMonth({ requestDate: '2026-11-30' });
    expect(periodMonth).toBe('2026-11');
    expect(inMonth(row({ rawCreatedAt: created, periodMonth }), '2026-11')).toBe(true);
    expect(inMonth(row({ rawCreatedAt: created, periodMonth }), '2026-12')).toBe(false);
    // Đơn không có thời gian rơi về tháng tạo.
    expect(inMonth(row({ rawCreatedAt: created }), '2026-12')).toBe(true);
  });

  it('tháng của thời gian đơn: mốc giờ theo giờ Việt Nam, cột ngày lấy đúng ngày ghi', () => {
    expect(requestPeriodMonth({ fromAt: '2026-11-30T17:30:00.000Z' })).toBe('2026-12');
    expect(requestPeriodMonth({ fromAt: '2026-11-30T16:59:00.000Z' })).toBe('2026-11');
    expect(requestPeriodMonth({ fromDate: '2026-10-05', toDate: '2026-11-02' })).toBe('2026-10');
    expect(requestPeriodMonth({ workDate: '2026-09-15T00:00:00.000Z' })).toBe('2026-09');
    expect(requestPeriodMonth({})).toBe('');
  });

  it('nhóm trạng thái: chờ duyệt, đã duyệt (gồm đã áp dụng), từ chối; đơn đã rút chỉ ở bộ lọc riêng', () => {
    const pending = row();
    const peer = row({ workflowStatus: 'PENDING_PEER' });
    const applied = row({
      workflowStatus: 'APPROVED',
      requestStatus: 'APPLIED',
    });
    const rejected = row({
      workflowStatus: 'REJECTED',
      requestStatus: 'REJECTED',
    });
    const cancelled = row({ requestStatus: 'CANCELLED' });
    expect(matchesStatusFilter(pending, 'PENDING')).toBe(true);
    expect(matchesStatusFilter(peer, 'PENDING')).toBe(true);
    expect(matchesStatusFilter(applied, 'APPROVED')).toBe(true);
    expect(matchesStatusFilter(rejected, 'REJECTED')).toBe(true);
    expect(matchesStatusFilter(cancelled, 'PENDING')).toBe(false);
    expect(matchesStatusFilter(cancelled, 'CANCELLED')).toBe(true);
    expect(matchesStatusFilter(cancelled, 'ALL')).toBe(true);
  });

  it('thẻ tổng quan đếm theo tháng và so với tháng trước', () => {
    const rows = [
      row({ id: 'a', rawCreatedAt: '2026-10-05T03:00:00.000Z' }),
      row({
        id: 'b',
        rawCreatedAt: '2026-10-06T03:00:00.000Z',
        workflowStatus: 'APPROVED',
        requestStatus: 'APPLIED',
      }),
      row({
        id: 'c',
        rawCreatedAt: '2026-10-07T03:00:00.000Z',
        requestStatus: 'CANCELLED',
      }),
      row({
        id: 'd',
        rawCreatedAt: '2026-09-07T03:00:00.000Z',
        workflowStatus: 'REJECTED',
        requestStatus: 'REJECTED',
      }),
    ];
    expect(monthStats(rows, '2026-10')).toEqual({
      total: 3,
      pending: 1,
      approved: 1,
      rejected: 0,
    });
    expect(previousMonthLabel('2026-10')).toBe('tháng 9');
    expect(previousMonthLabel('2026-01')).toBe('tháng 12');
  });

  it('nhãn trạng thái: danh sách theo đơn, chi tiết ưu tiên kết quả quy trình', () => {
    expect(rowStatusMeta(row()).label).toBe('Chờ duyệt');
    expect(rowStatusMeta(row({ workflowStatus: 'PENDING_PEER' })).label).toBe(
      'Chờ đồng nghiệp',
    );
    expect(rowStatusMeta(row({ requestStatus: 'CANCELLED' })).label).toBe(
      'Đã rút / hủy',
    );
    expect(detailStatusMeta(row(), 'completed')).toEqual({
      label: 'Đã duyệt',
      tone: 'emerald',
    });
    expect(detailStatusMeta(row(), 'rejected').tone).toBe('rose');
    expect(detailStatusMeta(row({ statusText: 'Chờ HR' })).label).toBe(
      'Chờ HR',
    );
  });

  it('giữ đơn đang chọn nếu còn trong danh sách, không thì chọn đơn đầu', () => {
    const list = [{ id: 'a' }, { id: 'b' }];
    expect(pickSelectedId(list, 'b')).toBe('b');
    expect(pickSelectedId(list, 'x')).toBe('a');
    expect(pickSelectedId(list, null)).toBe('a');
    expect(pickSelectedId([], 'a')).toBeNull();
  });
});

describe('đơn mình tạo hộ trong Đơn từ của tôi', () => {
  const ME = 'e-me';
  const proxied = { id: 'p1', employeeId: 'e-a', createdByMe: true, onBehalfOfName: 'Nhân viên A' };

  it('nhận ra đơn mình tạo hộ và tên người được làm hộ', () => {
    expect(proxyForNameOf(proxied, ME)).toBe('Nhân viên A');
    expect(proxyForNameOf({ ...proxied, onBehalfOfName: null }, ME)).toBe('nhân viên khác');
  });

  it('đơn của chính mình hoặc đơn người khác tạo hộ cho mình không phải đơn "tôi tạo hộ"', () => {
    expect(proxyForNameOf({ id: 'o1', employeeId: ME }, ME)).toBeUndefined();
    expect(proxyForNameOf({ id: 'o2', employeeId: ME, createdOnBehalf: true, onBehalfByName: 'Người khác' }, ME)).toBeUndefined();
    expect(proxyForNameOf({ ...proxied, employeeId: ME }, ME)).toBeUndefined();
  });

  it('gộp đơn tạo hộ vào danh sách, bỏ trùng id và bỏ dòng không có dấu createdByMe', () => {
    const own = [{ id: 'o1', employeeId: ME }];
    const merged = mergeCreatedOnBehalf(
      own,
      [proxied, proxied, { id: 'o1', employeeId: ME }, { id: 'x1', employeeId: 'e-b' }, { id: 'o1', employeeId: 'e-a', createdByMe: true }],
      ME,
    );
    expect(merged.map((item) => (item as { id: string }).id)).toEqual(['o1', 'p1']);
  });

  it('bộ lọc phạm vi: tất cả, đơn của tôi, tôi tạo hộ', () => {
    const mine = row();
    const proxy = row({ id: 'p1', proxyForName: 'Nhân viên A' });
    expect([mine, proxy].filter((r) => matchesScope(r, 'ALL'))).toHaveLength(2);
    expect([mine, proxy].filter((r) => matchesScope(r, 'OWN'))).toEqual([mine]);
    expect([mine, proxy].filter((r) => matchesScope(r, 'PROXY'))).toEqual([proxy]);
  });
});
