import {
  ROWS_PER_PAGE_FALLBACK,
  ROWS_PER_PAGE_MAX,
  ROWS_PER_PAGE_MIN,
  activeFilterChips,
  compactPeriodText,
  compactYear,
  kindCounts,
  nextSort,
  pageNumbers,
  rowContent,
  rowStatusChip,
  rowSummary,
  rowsPerPage,
  sortApprovals,
} from './approval-list-model';
import { approvalCounts, filterApprovals, normalizeTab, type ActionAbility, type ApprovalFilter, type Row } from './approvals-model';

const NOW = new Date('2026-12-01T03:00:00+07:00');
const vnAt = (date: string, time: string) => new Date(`${date}T${time}:00+07:00`).toISOString();

const row = (kind: string, extra: Record<string, unknown> = {}): Row =>
  ({
    id: `${kind}-1`,
    key: `${kind}:1`,
    status: 'PENDING',
    source: { kind, label: kind === 'LEAVE' ? 'Nghỉ phép' : kind === 'OT' ? 'Tăng ca' : kind === 'BUSINESS_TRIP' ? 'Công tác' : kind === 'ATTENDANCE' ? 'Giải trình công' : 'Đơn tuỳ chỉnh' },
    employeeName: 'Nguyễn Văn An',
    employeeCode: 'NV001',
    department: 'Kỹ thuật',
    created: '2026-11-20T01:00:00.000Z',
    period: '',
    reasonLabel: '—',
    descriptionText: '—',
    ...extra,
  }) as unknown as Row;

describe('rowSummary: tóm tắt thời gian và thời lượng một dòng theo từng loại đơn', () => {
  it('tăng ca một khoảng qua đêm và nhiều khoảng (giờ, không phải phút)', () => {
    const one = row('OT', { workDate: '2026-11-26', startTime: '17:00:00', endTime: '03:00:00', fromAt: vnAt('2026-11-26', '17:00'), toAt: vnAt('2026-11-27', '03:00'), plannedMinutes: 600 });
    expect(rowSummary(one, NOW).text).toBe('26/11 17:00 – 27/11 03:00 · (10 giờ)');
    const range = (id: string, d1: string, t1: string, d2: string, t2: string, m: number) => ({ id, workDate: d1, startTime: `${t1}:00`, endTime: `${t2}:00`, fromAt: vnAt(d1, t1), toAt: vnAt(d2, t2), plannedMinutes: m });
    const many = row('OT', {
      groupRanges: [
        range('a', '2026-11-26', '17:00', '2026-11-27', '03:00', 600),
        range('b', '2026-11-27', '17:00', '2026-11-28', '00:00', 420),
        range('c', '2026-11-28', '16:00', '2026-11-28', '23:00', 420),
        range('d', '2026-11-29', '17:00', '2026-11-30', '04:00', 660),
        range('e', '2026-11-30', '17:00', '2026-12-01', '00:00', 420),
      ],
    });
    const s = rowSummary(many, NOW);
    expect(s.text).toBe('26/11 17:00 – 27/11 03:00 · +4 khoảng · (42 giờ)');
    expect(s.more).toBe('+4 khoảng');
    expect(s.quantity).toBe('42 giờ');
    // Cùng ngày: giờ đầu – giờ cuối.
    const same = row('OT', { workDate: '2026-11-15', startTime: '13:00:00', endTime: '17:00:00', fromAt: vnAt('2026-11-15', '13:00'), toAt: vnAt('2026-11-15', '17:00'), plannedMinutes: 270 });
    expect(rowSummary(same, NOW).text).toBe('15/11 13:00 – 17:00 · (4,5 giờ)');
  });

  it('nghỉ phép theo ngày hoặc giờ (leaveUnit), nhiều khoản; khác năm hiện tại giữ năm', () => {
    const days = row('LEAVE', { fromDate: '2026-12-01', toDate: '2026-12-08', duration: 6, leaveUnit: 'DAYS' });
    expect(rowSummary(days, NOW).text).toBe('01/12 – 08/12 · (6 ngày)');
    const hours = row('LEAVE', { fromDate: '2026-12-10', toDate: '2026-12-10', fromAt: vnAt('2026-12-10', '07:30'), toAt: vnAt('2026-12-10', '11:30'), duration: 4, leaveUnit: 'HOURS' });
    expect(rowSummary(hours, NOW).text).toBe('10/12 07:30 – 11:30 · (4 giờ)');
    const half = row('LEAVE', { fromDate: '2026-12-10', toDate: '2026-12-10', duration: 0.5, leaveUnit: 'DAYS' });
    expect(rowSummary(half, NOW).text).toBe('10/12 · (0,5 ngày)');
    const range = (id: string, d: string, duration: number) => ({ id, fromDate: d, toDate: d, fromAt: null, toAt: null, duration });
    const group = row('LEAVE', { duration: 2.5, leaveUnit: 'DAYS', groupRanges: [range('a', '2026-12-02', 1), range('b', '2026-12-09', 1.5)] });
    expect(rowSummary(group, NOW).text).toBe('02/12 · +1 khoản · (2,5 ngày)');
    const old = row('LEAVE', { fromDate: '2025-12-30', toDate: '2026-01-02', duration: 3, leaveUnit: 'DAYS' });
    expect(rowSummary(old, NOW).text).toBe('30/12/2025 – 02/01 · (3 ngày)');
    // Chưa có số lượng thì không bịa.
    expect(rowSummary(row('LEAVE', { fromDate: '2026-12-02', toDate: '2026-12-03' }), NOW).text).toBe('02/12 – 03/12');
  });

  it('công tác: thời gian, số ngày, địa điểm; giải trình công: ngày và giờ; tạm ứng: số tiền; đơn tuỳ chỉnh không có thời gian', () => {
    const trip = row('BUSINESS_TRIP', { fromDate: '2026-12-01', toDate: '2026-12-02', daysCount: 1.5, destination: ' Tây Ninh ' });
    expect(rowSummary(trip, NOW).text).toBe('01/12 – 02/12 · (1,5 ngày) · Tây Ninh');
    const correction = row('ATTENDANCE', { requestDate: '2026-12-01', newCheckInAt: '08:00:00', newCheckOutAt: '17:00:00' });
    expect(rowSummary(correction, NOW).text).toBe('01/12 (08:00 – 17:00)');
    const advance = row('ADVANCE', { requestedAmount: 5000000 });
    expect(rowSummary(advance, NOW).quantity).toMatch(/^5[.\u00a0 ]?000[.\u00a0 ]?000 đ$/);
    expect(rowSummary(row('CUSTOM', { typeName: 'Xin cấp đồng phục' }), NOW).text).toBe('');
  });

  it('compactYear / compactPeriodText', () => {
    expect(compactYear('01/12/2026 07:30 -> 08/12/2025 17:00', NOW)).toBe('01/12 07:30 -> 08/12/2025 17:00');
    expect(compactPeriodText('01/12/2026 07:30 -> 01/12/2026 17:00', NOW)).toBe('01/12 07:30 – 17:00');
    expect(compactPeriodText('01/12/2026 - 03/12/2026', NOW)).toBe('01/12 – 03/12');
    expect(compactPeriodText('12/10/2026 (08:30 - 17:30)', NOW)).toBe('12/10 (08:30 – 17:30)');
  });
});

describe('rowContent: lý do và mô tả của mọi loại đơn', () => {
  it('đủ lý do và mô tả; chỉ một trong hai; trùng nhau chỉ hiện một', () => {
    expect(rowContent(row('LEAVE', { reasonLabel: 'Nghỉ việc riêng', descriptionText: 'Có việc gia đình' }))).toEqual({ reason: 'Nghỉ việc riêng', description: 'Có việc gia đình', empty: false });
    expect(rowContent(row('OT', { reasonLabel: '—', descriptionText: 'Theo yêu cầu' }))).toEqual({ reason: '', description: 'Theo yêu cầu', empty: false });
    expect(rowContent(row('BUSINESS_TRIP', { reasonLabel: 'Khảo sát', descriptionText: 'khảo sát' })).description).toBe('');
  });

  it('trống: empty = true (hiện "Không có nội dung"); đơn tuỳ chỉnh lấy giá trị chữ ở thông tin bổ sung', () => {
    expect(rowContent(row('LEAVE')).empty).toBe(true);
    expect(rowContent(row('LEAVE', { reasonLabel: '   ', descriptionText: '' })).empty).toBe(true);
    const custom = rowContent(row('CUSTOM', { fields: { a: 'Size L', b: 2, c: { x: 1 }, d: '' } }));
    expect(custom).toEqual({ reason: '', description: 'Size L · 2', empty: false });
    expect(rowContent(row('LEAVE', { fields: { a: 'x' } })).empty).toBe(true);
  });
});

describe('rowStatusChip', () => {
  it('chờ duyệt, đã duyệt, từ chối, đã hủy phê duyệt kèm lý do', () => {
    expect(rowStatusChip({ status: 'PENDING' }).label).toBe('Chờ duyệt');
    expect(rowStatusChip({ status: 'APPROVED' }).label).toBe('Đã duyệt');
    expect(rowStatusChip({ status: 'REJECTED' }).label).toBe('Từ chối');
    expect(rowStatusChip({ status: 'REVERSED', reversalReason: 'Nhập nhầm' })).toMatchObject({ label: 'Đã hủy phê duyệt', title: 'Lý do: Nhập nhầm' });
  });
});

describe('bộ đếm và liên kết cũ: không còn "Quá hạn"', () => {
  const ability: ActionAbility = { eligible: () => true, procedureActionable: () => false };
  it('approvalCounts chỉ có all, mine, processing, done; đơn gửi từ rất lâu không bị đếm riêng', () => {
    const old = row('LEAVE', { created: '2020-01-01T00:00:00.000Z' });
    const counts = approvalCounts([old, row('OT', { status: 'APPROVED' })], ability);
    expect(counts).toEqual({ all: 2, mine: 1, processing: 0, done: 1 });
    expect(Object.keys(counts)).not.toContain('overdue');
  });

  it('normalizeTab: OVERDUE và giá trị lạ về "Chờ tôi duyệt"; DONE_MONTH về "Đã xử lý"', () => {
    expect(normalizeTab('OVERDUE')).toBe('MINE');
    expect(normalizeTab('overdue')).toBe('MINE');
    expect(normalizeTab('abc')).toBe('MINE');
    expect(normalizeTab(null)).toBe('MINE');
    expect(normalizeTab('')).toBe('MINE');
    expect(normalizeTab('all')).toBe('ALL');
    expect(normalizeTab('PROCESSING')).toBe('PROCESSING');
    expect(normalizeTab('done')).toBe('DONE');
    expect(normalizeTab('DONE_MONTH')).toBe('DONE');
  });

  it('filterApprovals: tab OVERDUE không còn là một bộ lọc; tìm theo phòng ban', () => {
    const rows = [row('LEAVE', { id: 'a', employeeName: 'An', department: 'Kho vận' }), row('OT', { id: 'b', employeeName: 'Bình', department: 'Kế toán' })];
    const filter: ApprovalFilter = { tab: 'ALL', kind: '', department: '', status: '', search: '', from: '', to: '' };
    expect(filterApprovals(rows, { ...filter, tab: 'OVERDUE' as never }, ability)).toHaveLength(2);
    expect(filterApprovals(rows, { ...filter, search: 'ke toan' }, ability).map((r) => r.id)).toEqual(['b']);
  });

  it('kindCounts: số đơn theo loại', () => {
    expect(kindCounts([row('LEAVE'), row('LEAVE'), row('OT')])).toEqual({ LEAVE: 2, OT: 1 });
  });
});

describe('sắp xếp theo cột', () => {
  const a = row('LEAVE', { id: 'a', employeeName: 'Đặng An', created: '2026-11-01T00:00:00Z', fromDate: '2026-12-05', toDate: '2026-12-05', reasonLabel: 'Việc nhà', status: 'APPROVED' });
  const b = row('OT', { id: 'b', employeeName: 'Bùi Bình', created: '2026-11-03T00:00:00Z', workDate: '2026-12-01', reasonLabel: 'Cuối tháng' });
  const c = row('BUSINESS_TRIP', { id: 'c', employeeName: 'Lê Cường', created: '2026-11-02T00:00:00Z', fromDate: '2026-12-03', toDate: '2026-12-04', reasonLabel: '—', descriptionText: 'Đi Tây Ninh', status: 'REJECTED' });
  const ids = (rows: Row[]) => rows.map((r) => r.id);

  it('mặc định mới gửi nhất trước; không sửa mảng đầu vào', () => {
    const input = [a, b, c];
    expect(ids(sortApprovals(input, null))).toEqual(['b', 'c', 'a']);
    expect(ids(input)).toEqual(['a', 'b', 'c']);
  });

  it('từng cột, tăng và giảm', () => {
    expect(ids(sortApprovals([a, b, c], { key: 'EMPLOYEE', direction: 'asc' }))).toEqual(['b', 'a', 'c']);
    expect(ids(sortApprovals([a, b, c], { key: 'EMPLOYEE', direction: 'desc' }))).toEqual(['c', 'a', 'b']);
    expect(ids(sortApprovals([a, b, c], { key: 'KIND', direction: 'asc' }))).toEqual(['c', 'a', 'b']);
    expect(ids(sortApprovals([a, b, c], { key: 'APPLIED', direction: 'asc' }))).toEqual(['b', 'c', 'a']);
    expect(ids(sortApprovals([a, b, c], { key: 'REASON', direction: 'asc' }))).toEqual(['b', 'c', 'a']);
    expect(ids(sortApprovals([a, b, c], { key: 'STATUS', direction: 'asc' }))).toEqual(['b', 'a', 'c']);
  });

  it('nextSort: tăng dần, giảm dần, bỏ; đổi cột thì tăng dần', () => {
    const first = nextSort(null, 'KIND');
    expect(first).toEqual({ key: 'KIND', direction: 'asc' });
    expect(nextSort(first, 'KIND')).toEqual({ key: 'KIND', direction: 'desc' });
    expect(nextSort({ key: 'KIND', direction: 'desc' }, 'KIND')).toBeNull();
    expect(nextSort({ key: 'KIND', direction: 'desc' }, 'STATUS')).toEqual({ key: 'STATUS', direction: 'asc' });
  });
});

describe('rowsPerPage: số dòng mỗi trang tính theo chiều cao vùng bảng', () => {
  it('màn cao nhiều dòng hơn màn thấp', () => {
    const low = rowsPerPage({ areaHeight: 360, headerHeight: 40, rowHeight: 64 });
    const high = rowsPerPage({ areaHeight: 800, headerHeight: 40, rowHeight: 64 });
    expect(low).toBe(5);
    expect(high).toBe(11);
    expect(high).toBeGreaterThan(low);
  });

  it('kẹp trong khoảng 5 đến 50; chưa đo được thì mặc định', () => {
    expect(rowsPerPage({ areaHeight: 100 })).toBe(ROWS_PER_PAGE_MIN);
    expect(rowsPerPage({ areaHeight: 100000 })).toBe(ROWS_PER_PAGE_MAX);
    expect(rowsPerPage({ areaHeight: 0 })).toBe(ROWS_PER_PAGE_FALLBACK);
    expect(rowsPerPage({ areaHeight: Number.NaN })).toBe(ROWS_PER_PAGE_FALLBACK);
    expect(rowsPerPage({ areaHeight: 30, headerHeight: 40 })).toBe(ROWS_PER_PAGE_FALLBACK);
    expect(rowsPerPage({ areaHeight: 360, rowHeight: 0 })).toBe(5);
  });
});

describe('pageNumbers: số trang rút gọn', () => {
  it('ít trang: liệt kê hết; nhiều trang: có dấu lược', () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(2, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(pageNumbers(1, 10)).toEqual([1, 2, 3, 4, 5, '…', 10]);
    expect(pageNumbers(4, 10)).toEqual([1, 2, 3, 4, 5, '…', 10]);
    expect(pageNumbers(5, 10)).toEqual([1, '…', 4, 5, 6, '…', 10]);
    expect(pageNumbers(7, 10)).toEqual([1, '…', 6, 7, 8, 9, 10]);
    expect(pageNumbers(10, 10)).toEqual([1, '…', 6, 7, 8, 9, 10]);
  });
});

describe('activeFilterChips', () => {
  it('chỉ phòng ban, bước duyệt, trạng thái; khoảng Ngày công và loại đơn không nằm trong chip', () => {
    expect(activeFilterChips({ department: '', status: '' }, '')).toEqual([]);
    expect(activeFilterChips({ department: 'Kho vận', status: 'APPROVED' }, 'Quản lý duyệt').map((c) => c.label)).toEqual(['Kho vận', 'Bước: Quản lý duyệt', 'Đã duyệt']);
  });
});
