import { OCCURRENCE_EVENT_TYPES, type OccurrenceChecklistItem, type OccurrenceEvent } from '@enterprise-platform/contracts-maintenance';
import { EVENT_TYPE_INFO, describeEventDetail, eventActor, eventTypeInfo, formatDateTimeSeconds, orderEvents, taskDoneEvents } from './occurrence-events';

const event = (overrides: Partial<OccurrenceEvent>): OccurrenceEvent => ({
  id: 'e1',
  occurrenceId: 'o1',
  at: '2026-11-10T08:00:00.000Z',
  type: 'note',
  summary: 'Ghi chú',
  ...overrides,
});

describe('lịch sử thao tác của phiếu', () => {
  it('mọi loại sự kiện của hợp đồng đều có nhãn tiếng Việt có dấu, không trùng nhau', () => {
    const labels = OCCURRENCE_EVENT_TYPES.map((type) => EVENT_TYPE_INFO[type].label);
    expect(labels.every((label) => /[A-Za-zÀ-ỹ]/.test(label) && label.trim() === label)).toBe(true);
    expect(new Set(labels).size).toBe(OCCURRENCE_EVENT_TYPES.length);
    expect(Object.keys(EVENT_TYPE_INFO).sort()).toEqual([...OCCURRENCE_EVENT_TYPES].sort());
  });

  it('loại lạ từ máy chủ mới hơn vẫn hiện được', () => {
    expect(eventTypeInfo('loai_moi').label).toBe('Thao tác khác');
    expect(eventTypeInfo('resubmitted').label).toBe('Gửi lại quy trình');
  });

  it('ngày giờ đầy đủ dd/MM/yyyy HH:mm:ss theo giờ máy', () => {
    const date = new Date(2026, 10, 9, 14, 5, 7);
    expect(formatDateTimeSeconds(date)).toBe('09/11/2026 14:05:07');
    expect(formatDateTimeSeconds(date.toISOString())).toBe('09/11/2026 14:05:07');
    expect(formatDateTimeSeconds('hỏng')).toBe('');
    expect(formatDateTimeSeconds(undefined)).toBe('');
  });

  it('người thực hiện: tên, hoặc Quy trình cho sự kiện của Quy trình, hoặc Hệ thống', () => {
    expect(eventActor(event({ actorName: ' Lan ' }))).toBe('Lan');
    expect(eventActor(event({ type: 'procedure_rejected' }))).toBe('Quy trình');
    expect(eventActor(event({ type: 'created' }))).toBe('Hệ thống');
  });

  it('sắp xếp cũ trước hoặc mới trước, ổn định khi cùng giây', () => {
    const list = [
      event({ id: 'b', at: '2026-11-10T08:00:05.000Z' }),
      event({ id: 'a', at: '2026-11-10T08:00:00.000Z' }),
      event({ id: 'c', at: '2026-11-10T08:00:05.000Z' }),
    ];
    expect(orderEvents(list, 'oldest').map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
    expect(orderEvents(list, 'newest').map((entry) => entry.id)).toEqual(['c', 'b', 'a']);
    expect(list.map((entry) => entry.id)).toEqual(['b', 'a', 'c']);
  });

  it('chi tiết: lý do trước, tên tiếng Việt, cách đóng đổi thành lời, bỏ giá trị rỗng', () => {
    const rows = describeEventDetail(
      event({ type: 'completed', detail: { previousInstanceCode: 'PR-1', mode: 'override', reason: 'Hồ sơ kẹt', attempt: 2, empty: '', nested: { a: 1 } } }),
    );
    expect(rows).toEqual([
      { label: 'Lý do', value: 'Hồ sơ kẹt' },
      { label: 'Lần gửi', value: '2' },
      { label: 'Mã hồ sơ cũ', value: 'PR-1' },
      { label: 'Cách đóng', value: 'Quản trị đóng tay khi hồ sơ chưa xong' },
    ]);
    expect(describeEventDetail(event({}))).toEqual([]);
  });
});

describe('mốc đầu việc xong dựng từ tiến độ Quy trình', () => {
  const task = (id: string, extra: Partial<OccurrenceChecklistItem> = {}): OccurrenceChecklistItem => ({ id, title: `Việc ${id}`, done: false, ...extra });

  it('chỉ việc đã xong, có giờ, chưa huỷ; kèm người, bước; id ổn định', () => {
    const result = taskDoneEvents('o1', [
      task('a', { done: true, status: 'completed', doneAt: '2026-11-10T08:00:00.000Z', doneByName: 'Tài', assigneeName: 'Lan', stepName: 'Thực hiện' }),
      task('b', { done: false }),
      task('c', { done: true, status: 'cancelled', doneAt: '2026-11-10T09:00:00.000Z' }),
      task('d', { done: true }),
      task('e', { done: true, doneAt: 'hỏng' }),
    ], []);
    expect(result).toEqual([
      { id: 'task-done-a', occurrenceId: 'o1', at: '2026-11-10T08:00:00.000Z', type: 'task_completed', actorName: 'Tài', summary: 'Tài làm xong đầu việc “Việc a”', detail: { stepName: 'Thực hiện', assigneeName: 'Lan' } },
    ]);
  });

  it('không có người thì ghi "Người thực hiện"; bỏ mốc đã có trong nhật ký (cùng giờ, nhắc đúng tên việc)', () => {
    const done = task('a', { done: true, doneAt: '2026-11-10T08:00:00.000Z' });
    expect(taskDoneEvents('o1', [done], [])[0]).toMatchObject({ summary: 'Người thực hiện làm xong đầu việc “Việc a”' });
    expect(taskDoneEvents('o1', [done], [event({ at: '2026-11-10T08:00:00.000Z', summary: 'Tài làm xong đầu việc 1/4: Việc a' })])).toEqual([]);
    expect(taskDoneEvents('o1', [done], [event({ at: '2026-11-10T08:00:00.000Z', summary: 'Việc khác' })])).toHaveLength(1);
  });
});
