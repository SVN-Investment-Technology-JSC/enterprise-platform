import { at, makeEvent } from '../test-support/fixtures';
import { isRecurring, occurrenceRange, rangeText, recurrenceSummary } from './event-detail-model';

describe('chi tiết lịch', () => {
  it('lần lặp giữ độ dài của lần đầu', () => {
    const event = makeEvent();
    const range = occurrenceRange(event, at(2026, 12, 8, 9));
    expect(range).toEqual({ startAt: at(2026, 12, 8, 9), endAt: at(2026, 12, 8, 10) });
    expect(occurrenceRange(event, null)).toEqual({ startAt: event.startAt, endAt: event.endAt });
    expect(occurrenceRange(event, 'rác')).toEqual({ startAt: event.startAt, endAt: event.endAt });
  });

  it('chữ khoảng thời gian', () => {
    expect(rangeText({ startAt: at(2026, 12, 1, 9), endAt: at(2026, 12, 1, 10) }, false)).toBe('09:00 - 10:00, 01/12/2026');
    expect(rangeText({ startAt: at(2026, 12, 1), endAt: at(2026, 12, 3, 23, 59) }, true)).toBe('Cả ngày, 01/12/2026 - 03/12/2026');
    expect(rangeText({ startAt: at(2026, 12, 1), endAt: at(2026, 12, 2) }, true)).toBe('Cả ngày, 01/12/2026');
  });

  it('tóm tắt lịch lặp', () => {
    expect(recurrenceSummary({ frequency: 'NONE', interval: 1 })).toBe('Không lặp');
    expect(recurrenceSummary({ frequency: 'WEEKLY', interval: 2, byWeekday: [1, 3], count: 6 })).toBe('Lặp mỗi 2 tuần vào T2, T4, 6 lần');
    expect(recurrenceSummary({ frequency: 'DAILY', interval: 1, until: '2026-12-31' })).toBe('Lặp hằng ngày, đến 31/12/2026');
    expect(recurrenceSummary({ frequency: 'MONTHLY', interval: 1 })).toBe('Lặp hằng tháng, tối đa 2 năm');
    expect(isRecurring(makeEvent({ recurrence: { frequency: 'DAILY', interval: 1 } }))).toBe(true);
    expect(isRecurring(makeEvent())).toBe(false);
  });
});
