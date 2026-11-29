import {
  defaultOccurredAt,
  normalizeTime,
  occurredAtBounds,
  occurredAtToDate,
  sameOccurredAt,
  validateOccurredAt,
} from './incident-occurred-at';

const NOW = new Date(2026, 10, 29, 10, 30, 45); // 29/11/2026 10:30:45 giờ máy

describe('thời điểm xảy ra sự cố', () => {
  it('mặc định là bây giờ theo giờ máy, làm tròn xuống phút', () => {
    expect(defaultOccurredAt(NOW)).toEqual({ date: '2026-11-29', time: '10:30' });
  });

  it('chuẩn hoá giờ gõ tay, từ chối giờ sai', () => {
    expect(normalizeTime('9:5')).toBe('09:05');
    expect(normalizeTime('08h30')).toBe('08:30');
    expect(normalizeTime(' 23:59 ')).toBe('23:59');
    for (const bad of ['24:00', '12:60', '1230', 'abc', '', '12:']) expect(normalizeTime(bad)).toBeUndefined();
  });

  it('đổi sang Date theo giờ máy; ngày không có thật là không đọc được', () => {
    expect(occurredAtToDate({ date: '2026-11-28', time: '08:05' })?.getTime()).toBe(new Date(2026, 10, 28, 8, 5).getTime());
    expect(occurredAtToDate({ date: '2026-02-31', time: '08:05' })).toBeUndefined();
    expect(occurredAtToDate({ date: '', time: '08:05' })).toBeUndefined();
  });

  it('không cho chọn tương lai và không quá 90 ngày', () => {
    expect(validateOccurredAt({ date: '2026-11-29', time: '10:30' }, NOW)).toBeUndefined();
    expect(validateOccurredAt({ date: '2026-11-29', time: '10:31' }, NOW)).toBe('Thời điểm xảy ra không được ở tương lai');
    expect(validateOccurredAt({ date: '2026-11-30', time: '00:00' }, NOW)).toContain('tương lai');
    expect(validateOccurredAt({ date: '2026-09-01', time: '10:30' }, NOW)).toBeUndefined();
    expect(validateOccurredAt({ date: '2026-08-01', time: '10:30' }, NOW)).toContain('90 ngày');
    expect(validateOccurredAt({ date: '2026-11-29', time: 'xx' }, NOW)).toContain('HH:mm');
    expect(validateOccurredAt({ date: '', time: '10:00' }, NOW)).toContain('chọn ngày');
    expect(validateOccurredAt({ date: '2026-02-31', time: '10:00' }, NOW)).toContain('không tồn tại');
  });

  it('khoảng ngày chọn được là từ 90 ngày trước đến hôm nay', () => {
    expect(occurredAtBounds(NOW)).toEqual({ min: '2026-08-31', max: '2026-11-29' });
  });

  it('so sánh với mặc định theo ngày và giờ chuẩn hoá', () => {
    const base = { date: '2026-11-29', time: '10:30' };
    expect(sameOccurredAt(base, { date: '2026-11-29', time: '10:30' })).toBe(true);
    expect(sameOccurredAt({ ...base, time: '09:05' }, { ...base, time: '9:5' })).toBe(true);
    expect(sameOccurredAt(base, { ...base, time: '10:31' })).toBe(false);
    expect(sameOccurredAt(base, { ...base, date: '2026-11-28' })).toBe(false);
  });
});
