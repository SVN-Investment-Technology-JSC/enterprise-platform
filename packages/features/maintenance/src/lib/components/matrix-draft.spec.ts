import type { MaintenanceMatrixRow } from '@enterprise-platform/contracts-maintenance';
import {
  BULK_NO_ASSIGNEE,
  applyBulkPlan,
  bulkPlanIsEmpty,
  emptyBulkPlan,
  frequencySortValue,
  localToday,
  matchesStatusFilter,
  sameDraft,
  toDraft,
  toggleFrequency,
} from './matrix-draft';

const row = (overrides: Partial<MaintenanceMatrixRow> = {}): MaintenanceMatrixRow => ({
  asset: { code: 'MBA-01', name: 'Máy biến áp 1', type: 'MBA' },
  cells: { month: { scheduleId: 's1', status: 'active', nextDueAt: '2026-12-05T00:00:00.000Z' } },
  priority: 'Normal',
  ...overrides,
});

describe('localToday', () => {
  it('lấy ngày theo giờ máy, không lệch sang hôm qua lúc rạng sáng', () => {
    // 01:00 sáng ngày 29/11 giờ máy: toISOString ở múi giờ +7 sẽ ra 28/11.
    expect(localToday(new Date(2026, 10, 29, 1, 0, 0))).toBe('2026-11-29');
    expect(localToday(new Date(2026, 0, 5, 23, 59, 0))).toBe('2026-01-05');
  });
});

describe('bản nháp của thiết bị', () => {
  it('giữ cả chu kỳ đang chạy mà danh mục tần suất không còn, để lần lưu không tạm dừng nó', () => {
    const draft = toDraft(row({ cells: { month: { scheduleId: 'a', status: 'active' }, fortnight: { scheduleId: 'b', status: 'active' } } }));
    expect([...draft.frequencies].sort()).toEqual(['fortnight', 'month']);
  });

  it('bật chu kỳ thì điền sẵn ngày hôm nay, tắt thì bỏ ngày', () => {
    const on = toggleFrequency(toDraft(row()), 'week', '2026-11-29');
    expect(on.frequencies.has('week')).toBe(true);
    expect(on.startDates.get('week')).toBe('2026-11-29');
    const off = toggleFrequency(on, 'week', '2026-11-29');
    expect(off.frequencies.has('week')).toBe(false);
    expect(off.startDates.has('week')).toBe(false);
    expect(sameDraft(off, toDraft(row()))).toBe(true);
  });
});

describe('gán lịch hàng loạt', () => {
  const today = '2026-11-29';

  it('kế hoạch trống thì không có gì để áp', () => {
    expect(bulkPlanIsEmpty(emptyBulkPlan(today))).toBe(true);
    expect(bulkPlanIsEmpty({ ...emptyBulkPlan(today), frequencies: { week: 'keep' } })).toBe(true);
    expect(bulkPlanIsEmpty({ ...emptyBulkPlan(today), frequencies: { week: 'on' } })).toBe(false);
    expect(bulkPlanIsEmpty({ ...emptyBulkPlan(today), priority: 'High' })).toBe(false);
  });

  it('Bật chỉ thêm chu kỳ chưa chạy kèm ngày bắt đầu; chu kỳ đang chạy giữ nguyên', () => {
    const plan = { ...emptyBulkPlan(today), startDate: '2026-12-01', frequencies: { month: 'on', week: 'on' } as const };
    const next = applyBulkPlan(toDraft(row()), plan);
    expect([...next.frequencies].sort()).toEqual(['month', 'week']);
    expect(next.startDates.get('week')).toBe('2026-12-01');
    expect(next.startDates.has('month')).toBe(false);
  });

  it('Tắt bỏ chu kỳ; Giữ nguyên không đụng tới ưu tiên, quy trình, người phụ trách', () => {
    const base = toDraft(row({ priority: 'Low', assigneeId: 'u1', procedureDefinitionId: 'p1' }));
    const next = applyBulkPlan(base, { ...emptyBulkPlan(today), frequencies: { month: 'off' } });
    expect(next.frequencies.size).toBe(0);
    expect(next.priority).toBe('Low');
    expect(next.assigneeId).toBe('u1');
    expect(next.procedureDefinitionId).toBe('p1');
  });

  it('đổi ưu tiên, quy trình, người phụ trách và bỏ người phụ trách', () => {
    const base = toDraft(row({ assigneeId: 'u1' }));
    const next = applyBulkPlan(base, { ...emptyBulkPlan(today), priority: 'High', procedureDefinitionId: 'p2', assigneeId: 'u2' });
    expect([next.priority, next.procedureDefinitionId, next.assigneeId]).toEqual(['High', 'p2', 'u2']);
    expect(applyBulkPlan(base, { ...emptyBulkPlan(today), assigneeId: BULK_NO_ASSIGNEE }).assigneeId).toBe('');
  });

  it('không làm thay đổi bản nháp gốc', () => {
    const base = toDraft(row());
    applyBulkPlan(base, { ...emptyBulkPlan(today), frequencies: { week: 'on', month: 'off' } });
    expect([...base.frequencies]).toEqual(['month']);
  });
});

describe('bộ lọc trạng thái và sắp xếp chu kỳ', () => {
  it('lọc: chưa bật chu kỳ nào, bị tạm dừng do quy trình, có thay đổi chưa lưu', () => {
    const running = row();
    const idle = row({ cells: {} });
    const paused = row({ cells: {}, pausedReason: 'PROCEDURE_DEFINITION_UNAVAILABLE' });
    expect(matchesStatusFilter(idle, toDraft(idle), 'idle')).toBe(true);
    expect(matchesStatusFilter(running, toDraft(running), 'idle')).toBe(false);
    expect(matchesStatusFilter(paused, toDraft(paused), 'paused')).toBe(true);
    expect(matchesStatusFilter(running, toDraft(running), 'paused')).toBe(false);
    const disposed = row({ cells: {}, pausedReason: 'ASSET_DISPOSED' });
    expect(matchesStatusFilter(disposed, toDraft(disposed), 'paused')).toBe(true);
    expect(matchesStatusFilter(running, toDraft(running), 'unsaved')).toBe(false);
    expect(matchesStatusFilter(running, toggleFrequency(toDraft(running), 'week', '2026-11-29'), 'unsaved')).toBe(true);
    expect(matchesStatusFilter(running, toDraft(running), 'all')).toBe(true);
  });

  it('cột chu kỳ sắp theo hạn; ô tắt là rỗng nên luôn xếp cuối', () => {
    const running = row();
    const draft = toDraft(running);
    expect(frequencySortValue(running, draft, 'month')).toBe('2026-12-05T00:00:00.000Z');
    expect(frequencySortValue(running, draft, 'week')).toBeNull();
    const ticked = toggleFrequency(draft, 'week', '2026-11-30');
    expect(frequencySortValue(running, ticked, 'week')).toBe('2026-11-30');
  });
});
