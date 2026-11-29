import type { MaintenanceOccurrence, MaintenanceSchedule } from '@enterprise-platform/contracts-maintenance';
import { countByTab, filterForTab, groupByUrgency, periodStats, upcomingSchedules, urgencyOf } from './overview-model';

const NOW = new Date(2026, 10, 29, 10, 0, 0); // 29/11/2026 10:00 (Chủ nhật)
const at = (days: number, hour = 12) => new Date(2026, 10, 29 + days, hour, 0, 0).toISOString();

function sched(extra: Partial<MaintenanceSchedule>): MaintenanceSchedule {
  return { id: 's', code: 'SCH-1', title: 'Bảo trì', assetCode: 'A1', frequency: 'month', priority: 'Normal', status: 'active', startDate: '2026-01-01', timezone: 'Asia/Ho_Chi_Minh', nextDueAt: at(2), createdAt: at(-90), updatedAt: at(-1), ...extra };
}

function occ(extra: Partial<MaintenanceOccurrence>): MaintenanceOccurrence {
  return { id: 'o', kind: 'preventive', title: 'Bảo trì', assetCode: 'A1', dueAt: at(0), priority: 'Normal', status: 'generated', createdAt: at(-30), ...extra };
}

describe('Tổng quan: nhóm việc cần làm', () => {
  const rows = [
    occ({ id: 'late', dueAt: at(-2) }),
    occ({ id: 'today', dueAt: at(0) }),
    occ({ id: 'soon', dueAt: at(3), kind: 'incident', assigneeId: 'me' }),
    occ({ id: 'far', dueAt: at(40), assigneeId: 'me' }),
    occ({ id: 'done', status: 'completed', dueAt: at(-1) }),
  ];

  it('mỗi tab chỉ gồm phiếu chưa đóng đúng loại; "Của tôi" theo người giao', () => {
    expect(filterForTab(rows, 'all', 'me').map((item) => item.id)).toEqual(['late', 'today', 'soon', 'far']);
    expect(filterForTab(rows, 'incident', 'me').map((item) => item.id)).toEqual(['soon']);
    expect(filterForTab(rows, 'mine', 'me').map((item) => item.id)).toEqual(['soon', 'far']);
    expect(countByTab(rows, 'me')).toEqual({ all: 4, preventive: 3, incident: 1, mine: 2 });
  });

  it('mức khẩn cấp: quá hạn, hôm nay, 7 ngày tới, về sau', () => {
    expect(rows.slice(0, 4).map((item) => urgencyOf(item, NOW))).toEqual(['overdue', 'today', 'week', 'later']);
  });

  it('gom theo nhóm theo thứ tự khẩn cấp, bỏ nhóm trống; trong nhóm ưu tiên cao lên trước rồi hạn gần', () => {
    const groups = groupByUrgency(
      [occ({ id: 'a', dueAt: at(-1) }), occ({ id: 'b', dueAt: at(-3), priority: 'Low' }), occ({ id: 'c', dueAt: at(-1), priority: 'High' }), occ({ id: 'd', dueAt: at(20) })],
      NOW,
    );
    expect(groups.map((group) => group.key)).toEqual(['overdue', 'later']);
    expect(groups[0].items.map((item) => item.id)).toEqual(['c', 'a', 'b']);
  });

  it('phiếu có hồ sơ Quy trình bị từ chối vào nhóm "Cần xử lý" và lên đầu, dù hạn còn xa', () => {
    const procedure = { attempt: 1, instanceId: 'i', instanceCode: 'PR-1', updatedAt: at(-1) };
    const rejected = occ({ id: 'rej', dueAt: at(30), procedure: { ...procedure, status: 'rejected', rejectionReason: 'Thiếu biên bản' } });
    const done = occ({ id: 'rejDone', status: 'completed', dueAt: at(30), procedure: { ...procedure, status: 'rejected' } });
    expect(urgencyOf(rejected, NOW)).toBe('attention');
    expect(urgencyOf(done, NOW)).toBe('later');
    const groups = groupByUrgency([occ({ id: 'late', dueAt: at(-5) }), rejected], NOW);
    expect(groups.map((group) => [group.key, group.label])).toEqual([['attention', 'Cần xử lý'], ['overdue', 'Quá hạn']]);
    expect(groups[0].items.map((item) => item.id)).toEqual(['rej']);
  });

  it('nhiều phiếu vẫn nhóm đủ, không làm rơi phiếu nào', () => {
    const many = Array.from({ length: 300 }, (_, index) => occ({ id: `p${index}`, dueAt: at((index % 30) - 10) }));
    expect(groupByUrgency(many, NOW).reduce((sum, group) => sum + group.items.length, 0)).toBe(300);
  });
});

describe('Tổng quan: việc sắp tới và tỷ lệ đúng hạn', () => {
  it('lịch sắp đến hạn: chỉ lịch đang chạy trong 7 ngày tới, gần nhất trước', () => {
    const list = upcomingSchedules([sched({ id: 'b', nextDueAt: at(5) }), sched({ id: 'a', nextDueAt: at(1) }), sched({ id: 'x', nextDueAt: at(9) }), sched({ id: 'p', status: 'paused' })], NOW);
    expect(list.map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('tỷ lệ đúng hạn tính trên phiếu hoàn thành trong kỳ; kỳ trước dùng để so', () => {
    const rows = [
      occ({ status: 'completed', dueAt: at(-3), completedAt: at(-3) }),
      occ({ status: 'completed', dueAt: at(-8), completedAt: at(-2) }),
      occ({ status: 'completed', dueAt: at(-40), completedAt: at(-40) }),
      occ({ kind: 'incident', createdAt: at(-1), dueAt: at(-1) }),
    ];
    expect(periodStats(rows, NOW, 30)).toMatchObject({ completed: 2, prevCompleted: 1, newIncidents: 1, onTimePercent: 50, onTimeTotal: 2 });
    expect(periodStats([], NOW, 30).onTimePercent).toBeNull();
  });
});
