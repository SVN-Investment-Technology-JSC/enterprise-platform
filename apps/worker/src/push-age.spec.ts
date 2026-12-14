import { DEFAULT_PUSH_MAX_AGE_MS, isStalePush, pushMaxAgeMs } from './push-age';

describe('bỏ thông báo đẩy của tin chat quá cũ (worker chạy lại sau sự cố)', () => {
  const now = Date.parse('2026-12-14T08:00:00.000Z');

  it('tin trong 30 phút vẫn đẩy, cũ hơn thì bỏ', () => {
    expect(isStalePush('2026-12-14T07:45:00.000Z', DEFAULT_PUSH_MAX_AGE_MS, now)).toBe(false);
    expect(isStalePush('2026-12-14T07:29:59.000Z', DEFAULT_PUSH_MAX_AGE_MS, now)).toBe(true);
    expect(isStalePush('2026-12-11T10:24:09.169Z', DEFAULT_PUSH_MAX_AGE_MS, now)).toBe(true);
  });

  it('thiếu hay sai giờ, hoặc tắt giới hạn: không chặn', () => {
    expect(isStalePush(undefined, DEFAULT_PUSH_MAX_AGE_MS, now)).toBe(false);
    expect(isStalePush('khong-phai-ngay', DEFAULT_PUSH_MAX_AGE_MS, now)).toBe(false);
    expect(isStalePush('2026-12-11T10:24:09.169Z', 0, now)).toBe(false);
  });

  it('đọc cấu hình WORKER_PUSH_MAX_AGE_MS', () => {
    expect(pushMaxAgeMs(undefined)).toBe(DEFAULT_PUSH_MAX_AGE_MS);
    expect(pushMaxAgeMs('')).toBe(DEFAULT_PUSH_MAX_AGE_MS);
    expect(pushMaxAgeMs('600000')).toBe(600000);
    expect(pushMaxAgeMs('0')).toBe(0);
    expect(pushMaxAgeMs('abc')).toBe(DEFAULT_PUSH_MAX_AGE_MS);
  });
});
