import { isLeaveGroupFollower, leaveGroupSummary, overtimeGroupSummary } from './leave-group-view';

const range = (id: string, fromDate: string, toDate: string, duration: number) => ({
  id,
  fromDate,
  toDate,
  fromAt: null,
  toAt: null,
  duration,
  status: 'PENDING' as const,
});

describe('đơn nghỉ nhiều khoản trên danh sách', () => {
  it('khoản bổ sung là dòng có groupId khác id của chính nó', () => {
    expect(isLeaveGroupFollower({ id: 'a', groupId: 'b' })).toBe(true);
    expect(isLeaveGroupFollower({ id: 'a', groupId: 'a' })).toBe(false);
    expect(isLeaveGroupFollower({ id: 'a', groupId: null })).toBe(false);
    expect(isLeaveGroupFollower({ id: 'a' })).toBe(false);
  });

  it('tóm tắt khoản chính: số khoản, thời gian từng khoản, tổng số ngày; đơn một khoản không có tóm tắt', () => {
    const summary = leaveGroupSummary({
      groupRanges: [range('a', '2026-11-13', '2026-11-20', 6.5), range('b', '2026-11-21', '2026-11-27', 5.5)],
    });
    expect(summary?.count).toBe(2);
    expect(summary?.totalDays).toBe(12);
    expect(summary?.periods).toEqual(['13/11/2026 - 20/11/2026', '21/11/2026 - 27/11/2026']);
    expect(leaveGroupSummary({ groupRanges: [range('a', '2026-11-13', '2026-11-13', 1)] })).toBeNull();
    expect(leaveGroupSummary({})).toBeNull();
  });
});

describe('khoảng làm thêm giờ không bị coi là khoản nghỉ', () => {
  const otRange = (id: string, plannedMinutes: number) => ({
    id,
    workDate: '2026-11-26',
    startTime: '17:00:00',
    endTime: '03:00:00',
    fromAt: '2026-11-26T10:00:00.000Z',
    toAt: '2026-11-26T20:00:00.000Z',
    plannedMinutes,
    status: 'PENDING' as const,
  });

  it('groupRanges của đơn OT không có `duration`: không có tóm tắt nghỉ (không ra "Số lượng nghỉ 0")', () => {
    const groupRanges = [otRange('a', 600), otRange('b', 420)];
    expect(leaveGroupSummary({ groupRanges })).toBeNull();
    expect(overtimeGroupSummary({ groupRanges })?.totalMinutes).toBe(1020);
  });
});

