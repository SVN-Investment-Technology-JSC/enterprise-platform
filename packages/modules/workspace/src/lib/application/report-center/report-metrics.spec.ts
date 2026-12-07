import type { RcWorkItem } from './report-center.port.js';
import {
  addDays,
  dayNumber,
  daysLate,
  healthOf,
  isDueSoon,
  itemStats,
  mondayOf,
  moneyOf,
  periodSlots,
  plannedPercent,
  weekBucketOf,
} from './report-metrics.js';

const TODAY = '2026-12-06'; // thứ Bảy

const item = (over: Partial<RcWorkItem>): RcWorkItem => ({
  id: 'i', projectId: 'p', parentId: null, code: 'C', title: 'T', itemType: 'task', status: 'todo', priority: 'normal',
  assigneeUserId: 'u', participantIds: [], plannedStart: null, plannedEnd: null, actualStart: null, actualEnd: null,
  progressPercent: 0, estimateHours: null, estimatedCost: null, actualCost: 0, updatedAt: '', ...over,
});

describe('ngày và tuần', () => {
  it('cộng ngày qua cuối tháng và năm', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(dayNumber('2026-12-07') - dayNumber('2026-12-06')).toBe(1);
  });

  it('thứ Hai của tuần: thứ Bảy 06/12/2026 thuộc tuần bắt đầu 30/11', () => {
    expect(mondayOf('2026-12-06')).toBe('2026-11-30');
    expect(mondayOf('2026-11-30')).toBe('2026-11-30');
    expect(mondayOf('2026-12-07')).toBe('2026-12-07');
  });

  it('nhóm tuần đến hạn', () => {
    expect(weekBucketOf(null, TODAY)).toBe('noDate');
    expect(weekBucketOf('2026-12-05', TODAY)).toBe('overdue');
    expect(weekBucketOf('2026-12-06', TODAY)).toBe('thisWeek');
    expect(weekBucketOf('2026-12-07', TODAY)).toBe('nextWeek'); // thứ Hai tuần sau
    expect(weekBucketOf('2026-12-14', TODAY)).toBe('week2');
    expect(weekBucketOf('2026-12-21', TODAY)).toBe('week3');
    expect(weekBucketOf('2027-02-01', TODAY)).toBe('later');
  });
});

describe('quá hạn và sắp đến hạn (cùng định nghĩa với báo cáo chuẩn)', () => {
  it('chỉ việc chưa đóng và có hạn trước hôm nay mới quá hạn', () => {
    expect(daysLate({ status: 'in_progress', plannedEnd: '2026-12-01' }, TODAY)).toBe(5);
    expect(daysLate({ status: 'done', plannedEnd: '2026-12-01' }, TODAY)).toBe(0);
    expect(daysLate({ status: 'cancelled', plannedEnd: '2026-12-01' }, TODAY)).toBe(0);
    expect(daysLate({ status: 'todo', plannedEnd: null }, TODAY)).toBe(0);
    expect(daysLate({ status: 'todo', plannedEnd: TODAY }, TODAY)).toBe(0);
  });

  it('sắp đến hạn tính cả hôm nay và ngày cuối của khoảng', () => {
    expect(isDueSoon({ status: 'todo', plannedEnd: TODAY }, TODAY, 7)).toBe(true);
    expect(isDueSoon({ status: 'todo', plannedEnd: '2026-12-13' }, TODAY, 7)).toBe(true);
    expect(isDueSoon({ status: 'todo', plannedEnd: '2026-12-14' }, TODAY, 7)).toBe(false);
    expect(isDueSoon({ status: 'done', plannedEnd: '2026-12-08' }, TODAY, 7)).toBe(false);
  });

  it('thống kê một tập việc', () => {
    const stats = itemStats(
      [
        item({ status: 'done', progressPercent: 100 }),
        item({ status: 'in_progress', progressPercent: 50, plannedEnd: '2026-12-01', estimateHours: 8 }),
        item({ status: 'blocked', progressPercent: 20, plannedEnd: '2026-12-08', estimateHours: 4 }),
        item({ status: 'todo', progressPercent: 0 }),
        item({ status: 'cancelled', progressPercent: 90 }),
      ],
      TODAY,
    );
    expect(stats).toMatchObject({ total: 5, open: 3, done: 1, cancelled: 1, overdue: 1, dueSoon: 1, blocked: 1, inProgress: 1, estimateHours: 12 });
    // Việc huỷ không tính vào % hoàn thành: (100 + 50 + 20 + 0) / 4.
    expect(stats.completionPercent).toBe(43);
    expect(stats.openAveragePercent).toBe(23);
  });
});

describe('tiến độ kế hoạch theo thời gian', () => {
  it('thiếu ngày thì không có kế hoạch', () => {
    expect(plannedPercent(null, '2026-12-31', TODAY)).toBeUndefined();
  });
  it('chưa bắt đầu 0, quá kết thúc 100, giữa chừng theo tỷ lệ ngày', () => {
    expect(plannedPercent('2027-01-11', '2027-06-30', TODAY)).toBe(0);
    expect(plannedPercent('2026-01-01', '2026-06-30', TODAY)).toBe(100);
    expect(plannedPercent('2026-12-01', '2026-12-11', TODAY)).toBe(50);
  });
});

describe('sức khoẻ dự án (xanh, vàng, đỏ)', () => {
  const base = { status: 'active', startDate: '2026-06-01', endDate: '2027-06-01', progressPercent: 40, budget: null };
  const calm = itemStats([item({ status: 'in_progress', plannedEnd: '2027-01-01' })], TODAY);

  it('đúng tiến độ: xanh', () => {
    const health = healthOf({ project: { ...base, progressPercent: 45 }, stats: calm, today: TODAY });
    expect(health.state).toBe('good');
    expect(health.variance).toBeLessThan(10);
  });

  it('chậm từ 10 điểm: vàng; chậm từ 25 điểm: đỏ', () => {
    const planned = plannedPercent(base.startDate, base.endDate, TODAY) as number;
    expect(healthOf({ project: { ...base, progressPercent: planned - 12 }, stats: calm, today: TODAY }).state).toBe('warn');
    expect(healthOf({ project: { ...base, progressPercent: planned - 30 }, stats: calm, today: TODAY }).state).toBe('bad');
  });

  it('quá ngày kết thúc mà chưa xong: đỏ, kèm lý do', () => {
    const health = healthOf({ project: { ...base, endDate: '2026-11-30', progressPercent: 90 }, stats: calm, today: TODAY });
    expect(health.state).toBe('bad');
    expect(health.reasons.join(' ')).toContain('quá ngày kết thúc');
  });

  it('có việc quá hạn: vàng; từ 30% việc mở quá hạn (tối thiểu 3 việc): đỏ', () => {
    const planned = plannedPercent(base.startDate, base.endDate, TODAY) as number;
    const onTrack = { ...base, progressPercent: planned };
    const some = itemStats([item({ status: 'in_progress', plannedEnd: '2026-12-01' }), ...Array.from({ length: 9 }, () => item({ status: 'in_progress', plannedEnd: '2027-02-01' }))], TODAY);
    expect(healthOf({ project: onTrack, stats: some, today: TODAY }).state).toBe('warn');
    const many = itemStats([...Array.from({ length: 3 }, () => item({ status: 'in_progress', plannedEnd: '2026-12-01' })), ...Array.from({ length: 7 }, () => item({ status: 'in_progress', plannedEnd: '2027-02-01' }))], TODAY);
    expect(healthOf({ project: onTrack, stats: many, today: TODAY }).state).toBe('bad');
  });

  it('ngân sách: dự kiến vượt trên 10% là đỏ, đã chi từ 90% là vàng', () => {
    const planned = plannedPercent(base.startDate, base.endDate, TODAY) as number;
    const project = { ...base, progressPercent: planned, budget: 1000 };
    expect(healthOf({ project, stats: calm, today: TODAY, forecastCost: 1200, actualCost: 500 }).state).toBe('bad');
    expect(healthOf({ project, stats: calm, today: TODAY, forecastCost: 1000, actualCost: 950 }).state).toBe('warn');
    expect(healthOf({ project, stats: calm, today: TODAY, forecastCost: 800, actualCost: 300 }).state).toBe('good');
  });

  it('hoàn thành luôn xanh, lập kế hoạch và đã huỷ không đánh giá', () => {
    expect(healthOf({ project: { ...base, status: 'completed', progressPercent: 100 }, stats: calm, today: TODAY }).state).toBe('good');
    expect(healthOf({ project: { ...base, status: 'planning' }, stats: calm, today: TODAY }).state).toBe('muted');
    expect(healthOf({ project: { ...base, status: 'cancelled' }, stats: calm, today: TODAY }).state).toBe('muted');
  });

  it('dự án đỏ có điểm xếp hạng cao hơn vàng, vàng cao hơn xanh', () => {
    const planned = plannedPercent(base.startDate, base.endDate, TODAY) as number;
    const red = healthOf({ project: { ...base, progressPercent: planned - 40 }, stats: calm, today: TODAY });
    const amber = healthOf({ project: { ...base, progressPercent: planned - 12 }, stats: calm, today: TODAY });
    const green = healthOf({ project: { ...base, progressPercent: planned }, stats: calm, today: TODAY });
    expect(red.score).toBeGreaterThan(amber.score);
    expect(amber.score).toBeGreaterThan(green.score);
  });
});

describe('tiền của dự án', () => {
  const inputs = { contractValue: 2_400_000_000, budget: 1_800_000_000, committedCost: 30_000_000, forecastCostOverride: null, actualCost: 600_000_000, remainingEstimate: 100_000_000 };

  it('dự kiến = thực tế + cam kết + dự toán còn lại; lãi gộp và biên', () => {
    const money = moneyOf(inputs, 1_200_000_000);
    expect(money.forecastCost).toBe(730_000_000);
    expect(money.profit).toBe(1_670_000_000);
    expect(money.margin).toBe(69.6);
    expect(money.receivable).toBe(1_200_000_000);
  });

  it('ghi đè tay thắng công thức; chưa đọc được số đã thu thì không đoán công nợ', () => {
    const money = moneyOf({ ...inputs, forecastCostOverride: 900_000_000 }, null);
    expect(money.forecastCost).toBe(900_000_000);
    expect(money.collected).toBeNull();
    expect(money.receivable).toBeNull();
  });

  it('công nợ không âm khi thu vượt giá trị hợp đồng', () => {
    expect(moneyOf(inputs, 3_000_000_000).receivable).toBe(0);
  });
});

describe('chia kỳ', () => {
  it('tháng: cắt kỳ đầu và cuối theo khoảng', () => {
    const slots = periodSlots('2026-01-15', '2026-03-10', 'month');
    expect(slots.map((slot) => slot.label)).toEqual(['01/2026', '02/2026', '03/2026']);
    expect(slots[0]).toMatchObject({ from: '2026-01-15', to: '2026-01-31' });
    expect(slots[1]).toMatchObject({ from: '2026-02-01', to: '2026-02-28' });
    expect(slots[2]).toMatchObject({ from: '2026-03-01', to: '2026-03-10' });
  });

  it('quý và năm', () => {
    expect(periodSlots('2026-02-10', '2026-11-30', 'quarter').map((slot) => slot.label)).toEqual(['Quý 1/2026', 'Quý 2/2026', 'Quý 3/2026', 'Quý 4/2026']);
    expect(periodSlots('2025-06-01', '2026-12-31', 'year').map((slot) => slot.label)).toEqual(['Năm 2025', 'Năm 2026']);
  });
});
