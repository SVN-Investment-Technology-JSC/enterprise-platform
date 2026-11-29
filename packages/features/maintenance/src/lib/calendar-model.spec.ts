import type { MaintenanceOccurrence, MaintenanceSchedule } from '@enterprise-platform/contracts-maintenance';
import { buildCalendarEntries, dayKey, groupByDay, monthGrid, weekDays, worstTone } from './calendar-model';
import { makeFrequencyLookup } from './schedule-rules';

const NOW = new Date(2026, 10, 29, 10, 0, 0); // 29/11/2026
const at = (month: number, day: number, hour = 8) => new Date(2026, month - 1, day, hour, 0, 0).toISOString();
const frequency = makeFrequencyLookup([]);

const schedule = (extra: Partial<MaintenanceSchedule>): MaintenanceSchedule => ({
  id: 's1', code: 'SCH-1', title: 'Bảo trì', assetCode: 'A1', frequency: 'week', priority: 'Normal', status: 'active',
  startDate: '2026-01-01', timezone: 'Asia/Ho_Chi_Minh', nextDueAt: at(12, 3), createdAt: at(1, 1), updatedAt: at(1, 1), ...extra,
});
const occurrence = (extra: Partial<MaintenanceOccurrence>): MaintenanceOccurrence => ({
  id: 'o1', kind: 'preventive', title: 'Bảo trì', assetCode: 'A1', dueAt: at(11, 28), priority: 'Normal', status: 'generated', createdAt: at(11, 28), ...extra,
});

describe('lịch: lưới ngày', () => {
  it('lưới tháng bắt đầu từ thứ Hai và đủ tuần', () => {
    const grid = monthGrid(new Date(2026, 10, 1)); // 1/11/2026 là Chủ nhật
    expect(dayKey(grid[0])).toBe('2026-10-26');
    // Tháng bắt đầu bằng Chủ nhật: 6 ngày của tháng trước + 30 ngày = 36 ô, làm tròn thành 6 tuần.
    expect(grid).toHaveLength(42);
    expect(grid.every((_, index) => index === 0 || grid[index].getTime() > grid[index - 1].getTime())).toBe(true);
    // Tháng 3/2027 bắt đầu bằng thứ Hai và dài 31 ngày: vừa 5 tuần.
    expect(monthGrid(new Date(2027, 2, 1))).toHaveLength(35);
    expect(dayKey(monthGrid(new Date(2027, 2, 1))[0])).toBe('2027-03-01');
  });

  it('tuần bắt đầu từ thứ Hai', () => {
    expect(weekDays(new Date(2026, 10, 29)).map(dayKey)).toEqual(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
  });
});

describe('lịch: dựng các mục', () => {
  it('phiếu theo ngày đến hạn với màu theo tình trạng: quá hạn, đang mở, đã hoàn thành', () => {
    const entries = buildCalendarEntries({
      schedules: [], frequency, from: '2026-11-01', to: '2026-11-30', now: NOW,
      occurrences: [occurrence({ id: 'late', dueAt: at(11, 20) }), occurrence({ id: 'today', dueAt: at(11, 29) }), occurrence({ id: 'done', status: 'completed', dueAt: at(11, 10) }), occurrence({ id: 'out', dueAt: at(12, 5) })],
    });
    expect(entries.map((entry) => [entry.occurrenceId, entry.tone])).toEqual([['done', 'done'], ['late', 'overdue'], ['today', 'open']]);
  });

  it('việc sắp tới suy ra từ hạn kế tiếp của lịch đang chạy, cộng dần theo chu kỳ, không vẽ ở quá khứ, bỏ lịch tạm dừng', () => {
    const entries = buildCalendarEntries({
      schedules: [schedule({ nextDueAt: at(12, 3) }), schedule({ id: 's2', status: 'paused' }), schedule({ id: 's3', startDate: '2026-01-20', nextDueAt: at(11, 20), frequency: 'month' })],
      occurrences: [], frequency, from: '2026-11-01', to: '2026-12-31', now: NOW,
    });
    const weekly = entries.filter((entry) => entry.scheduleId === 's1').map((entry) => entry.date);
    expect(weekly).toEqual(['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-24', '2026-12-31']);
    expect(entries.filter((entry) => entry.scheduleId === 's3').map((entry) => entry.date)).toEqual(['2026-12-20']);
    expect(entries.some((entry) => entry.scheduleId === 's2')).toBe(false);
    expect(entries[0]).toMatchObject({ tone: 'upcoming', sub: 'Tuần' });
  });

  it('lịch tháng giữ ngày neo của ngày bắt đầu: 31 → 28/02 → 31/03, không trôi về 28', () => {
    const entries = buildCalendarEntries({
      schedules: [schedule({ frequency: 'month', startDate: '2026-10-31', nextDueAt: '2026-11-30T00:00:00.000Z' })],
      occurrences: [], frequency, from: '2026-11-01', to: '2027-04-30', now: NOW,
    });
    expect(entries.map((entry) => entry.date)).toEqual(['2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('gom theo ngày: nhiều máy cùng một ngày đều có mặt, mức khẩn cấp cao nhất để tô ô', () => {
    const entries = buildCalendarEntries({
      schedules: [], frequency, from: '2026-11-01', to: '2026-11-30', now: NOW,
      occurrences: Array.from({ length: 6 }, (_, index) => occurrence({ id: `p${index}`, assetCode: `M${index}`, dueAt: at(11, 29, 8 + index) })),
    });
    const byDay = groupByDay(entries);
    expect(byDay.get('2026-11-29')).toHaveLength(6);
    expect(worstTone(byDay.get('2026-11-29') ?? [])).toBe('open');
    expect(worstTone([])).toBeUndefined();
  });
});
