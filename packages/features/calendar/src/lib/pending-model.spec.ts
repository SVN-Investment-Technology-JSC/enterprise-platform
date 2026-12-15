import type { CalendarPendingItem } from '@enterprise-platform/contracts-calendar';
import { approverLabel, groupPending, pendingCountByDay, pendingOnDay, pendingSubtitle, pendingEligible, pendingRangeLabel, safeInternalLink } from './pending-model';

const item = (over: Partial<CalendarPendingItem>): CalendarPendingItem => ({
  key: 'LEAVE:1',
  kind: 'LEAVE',
  requestId: '1',
  subjectUserId: 'u1',
  subjectName: 'An',
  title: 'Nghỉ phép',
  fromDate: '2026-12-10',
  toDate: '2026-12-10',
  halfDay: false,
  approverNames: [],
  color: '#f59e0b',
  link: '/x',
  ...over,
});

describe('pending-model', () => {
  it('nhóm theo ngày bắt đầu tăng dần, nhãn có thứ và ngày/tháng', () => {
    const groups = groupPending([item({ key: 'b', fromDate: '2026-12-14' }), item({ key: 'a', fromDate: '2026-12-10' }), item({ key: 'c', fromDate: '2026-12-10' })]);
    expect(groups.map((g) => g.label)).toEqual(['T5 10/12', 'T2 14/12']);
    expect(groups[0]?.items.map((i) => i.key)).toEqual(['a', 'c']);
    expect(groupPending([])).toEqual([]);
  });

  it('nhãn khoảng ngày: nửa ngày, nhiều ngày, một ngày thì trống', () => {
    expect(pendingRangeLabel(item({ halfDay: true }))).toBe('Nửa ngày');
    expect(pendingRangeLabel(item({ toDate: '2026-12-12' }))).toBe('10/12 - 12/12 (3 ngày)');
    expect(pendingRangeLabel(item({}))).toBe('');
  });

  it('người chờ duyệt: tối đa hai tên rồi +N; không biết thì trống', () => {
    expect(approverLabel([])).toBe('');
    expect(approverLabel(['A'])).toBe('Chờ A');
    expect(approverLabel(['A', 'B', 'C', 'D'])).toBe('Chờ A, B +2');
  });

  it('chỉ nhận đường dẫn nội bộ', () => {
    expect(safeInternalLink('/modules/hrm/approvals?x=1')).toBe('/modules/hrm/approvals?x=1');
    for (const bad of ['https://evil.test', '//evil.test', 'javascript:alert(1)', '/\\evil', '', null, undefined]) expect(safeInternalLink(bad)).toBeNull();
  });

  it('hiện cột khi là quản lý (xem được người khác) hoặc có đơn; nhân viên không có đơn thì ẩn', () => {
    expect(pendingEligible(1, 0)).toBe(false);
    expect(pendingEligible(1, 2)).toBe(true);
    expect(pendingEligible(5, 0)).toBe(true);
  });

  it('đơn nhiều ngày hiện ở mọi ngày nó phủ (cả hai đầu), đếm theo ngày', () => {
    const list = [item({ key: 'a', fromDate: '2026-12-10', toDate: '2026-12-12' }), item({ key: 'b', fromDate: '2026-12-12', toDate: '2026-12-12' })];
    expect(pendingOnDay(list, '2026-12-09')).toEqual([]);
    expect(pendingOnDay(list, '2026-12-10').map((i) => i.key)).toEqual(['a']);
    expect(pendingOnDay(list, '2026-12-12').map((i) => i.key)).toEqual(['a', 'b']);
    expect(pendingOnDay(list, '2026-12-13')).toEqual([]);
    const counts = pendingCountByDay(list);
    expect([...counts.entries()]).toEqual([['2026-12-10', 1], ['2026-12-11', 1], ['2026-12-12', 2]]);
  });

  it('dòng phụ: công tác có nơi đến thì "Công tác · Nơi đến", nghỉ phép giữ tên loại', () => {
    expect(pendingSubtitle(item({ kind: 'TRIP', title: 'Công tác', destination: ' Bình Phước ' }))).toBe('Công tác · Bình Phước');
    expect(pendingSubtitle(item({ kind: 'TRIP', title: 'Công tác', destination: null }))).toBe('Công tác');
    expect(pendingSubtitle(item({ title: 'Nghỉ phép năm' }))).toBe('Nghỉ phép năm');
  });
});
