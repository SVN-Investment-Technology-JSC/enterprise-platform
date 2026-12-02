import { nextChatReminderOccurrence } from '@enterprise-platform/contracts-chat';

// Giờ Việt Nam (UTC+7): 08:00 VN = 01:00 UTC.
const vn = (iso: string) => new Date(`${iso}+07:00`);

describe('nextChatReminderOccurrence (nhắc lặp theo giờ Việt Nam)', () => {
  it('không lặp thì không có lần kế; giờ gốc còn ở tương lai thì chính là lần kế', () => {
    expect(nextChatReminderOccurrence(vn('2026-12-02T08:00:00'), 'NONE', vn('2026-12-01T00:00:00'))).toBeNull();
    expect(nextChatReminderOccurrence(vn('2026-12-02T08:00:00'), 'DAILY', vn('2026-12-01T00:00:00'))).toEqual(vn('2026-12-02T08:00:00'));
  });

  it('hằng ngày và hằng tuần: lần kế NGAY SAU mốc, giữ nguyên giờ trong ngày', () => {
    expect(nextChatReminderOccurrence(vn('2026-12-02T08:00:00'), 'DAILY', vn('2026-12-02T08:00:00'))).toEqual(vn('2026-12-03T08:00:00'));
    expect(nextChatReminderOccurrence(vn('2026-12-02T08:00:00'), 'DAILY', vn('2026-12-20T09:00:00'))).toEqual(vn('2026-12-21T08:00:00'));
    expect(nextChatReminderOccurrence(vn('2026-12-02T08:00:00'), 'WEEKLY', vn('2026-12-10T00:00:00'))).toEqual(vn('2026-12-16T08:00:00'));
  });

  it('hằng tháng: tháng ngắn lấy ngày cuối tháng rồi trở lại đúng ngày gốc', () => {
    const anchor = vn('2026-01-31T08:00:00');
    expect(nextChatReminderOccurrence(anchor, 'MONTHLY', vn('2026-01-31T09:00:00'))).toEqual(vn('2026-02-28T08:00:00'));
    expect(nextChatReminderOccurrence(anchor, 'MONTHLY', vn('2026-02-28T09:00:00'))).toEqual(vn('2026-03-31T08:00:00'));
    expect(nextChatReminderOccurrence(anchor, 'MONTHLY', vn('2026-04-30T09:00:00'))).toEqual(vn('2026-05-31T08:00:00'));
    // Qua năm.
    expect(nextChatReminderOccurrence(vn('2026-12-15T07:30:00'), 'MONTHLY', vn('2026-12-15T07:30:00'))).toEqual(vn('2027-01-15T07:30:00'));
  });

  it('quá hạn rất lâu vẫn tính nhanh và ra đúng lần kế', () => {
    const next = nextChatReminderOccurrence(vn('2020-01-01T08:00:00'), 'DAILY', vn('2026-12-02T09:00:00'));
    expect(next).toEqual(vn('2026-12-03T08:00:00'));
    expect(nextChatReminderOccurrence(vn('2020-01-31T08:00:00'), 'MONTHLY', vn('2026-12-02T09:00:00'))).toEqual(vn('2026-12-31T08:00:00'));
  });
});
