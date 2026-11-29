import { todayInVietnam } from './vietnam-date.js';

describe('todayInVietnam', () => {
  it('lúc 0 giờ sáng giờ Việt Nam (17:00 UTC hôm trước) vẫn là ngày mới', () => {
    expect(todayInVietnam(new Date('2026-11-28T17:30:00Z'))).toBe('2026-11-29');
    expect(todayInVietnam(new Date('2026-11-29T03:00:00Z'))).toBe('2026-11-29');
    expect(todayInVietnam(new Date('2026-11-29T16:59:00Z'))).toBe('2026-11-29');
  });
});
