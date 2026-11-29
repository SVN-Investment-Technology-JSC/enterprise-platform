import { resolveIncidentOccurredAt } from './incident-time.js';

const NOW = new Date('2026-11-29T10:00:00.000Z');
const minutes = (count: number) => new Date(NOW.getTime() + count * 60_000).toISOString();
const days = (count: number) => new Date(NOW.getTime() + count * 86_400_000).toISOString();

describe('resolveIncidentOccurredAt', () => {
  it('bỏ trống thì là lúc ghi nhận (undefined)', () => {
    expect(resolveIncidentOccurredAt(undefined, NOW)).toBeUndefined();
    expect(resolveIncidentOccurredAt(null, NOW)).toBeUndefined();
    expect(resolveIncidentOccurredAt('', NOW)).toBeUndefined();
  });

  it('nhận giờ trong quá khứ và chuẩn hoá về ISO', () => {
    expect(resolveIncidentOccurredAt('2026-11-29T08:30:00+07:00', NOW)).toBe('2026-11-29T01:30:00.000Z');
    expect(resolveIncidentOccurredAt(days(-30), NOW)).toBe(days(-30));
  });

  it('từ chối giờ không đọc được hoặc kiểu sai', () => {
    expect(() => resolveIncidentOccurredAt('hôm qua', NOW)).toThrow('Giờ xảy ra sự cố không hợp lệ.');
    expect(() => resolveIncidentOccurredAt(12345, NOW)).toThrow('Giờ xảy ra sự cố không hợp lệ.');
  });

  it('từ chối tương lai quá vài phút; lệch đồng hồ trong 5 phút thì kẹp về hiện tại', () => {
    expect(() => resolveIncidentOccurredAt(minutes(10), NOW)).toThrow('không được ở tương lai');
    expect(resolveIncidentOccurredAt(minutes(3), NOW)).toBe(NOW.toISOString());
  });

  it('từ chối cũ hơn 90 ngày; đúng 89 ngày thì được', () => {
    expect(() => resolveIncidentOccurredAt(days(-91), NOW)).toThrow('quá cũ');
    expect(resolveIncidentOccurredAt(days(-89), NOW)).toBe(days(-89));
  });

  it('lỗi mang mã validation (thành HTTP 400)', () => {
    expect.assertions(1);
    try {
      resolveIncidentOccurredAt(days(-400), NOW);
    } catch (error) {
      expect(error).toMatchObject({ name: 'MaintenanceError', code: 'validation' });
    }
  });
});
