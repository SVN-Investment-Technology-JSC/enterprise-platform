import { AuthRateLimiter, authRateLimiterOptionsFromEnv } from './auth-rate-limiter';

describe('AuthRateLimiter', () => {
  let clock: number;
  const options = {
    enabled: true,
    emailRule: { max: 3, windowMs: 1000 },
    ipRule: { max: 5, windowMs: 1000 },
    maxKeys: 100,
  };
  const make = (o = options) => new AuthRateLimiter(o, () => clock);
  beforeEach(() => (clock = 0));

  it('blocks an email after max failures with a generic 429', () => {
    const l = make();
    for (let i = 0; i < 3; i++) l.recordFailure('login', '1.1.1.1', ' User@X.com ');
    expect(() => l.assertAllowed('login', '2.2.2.2', 'user@x.com')).toThrow(
      expect.objectContaining({ status: 429 }),
    );
    expect(() => l.assertAllowed('login', '2.2.2.2', 'other@x.com')).not.toThrow();
  });

  it('blocks an IP independently of the email', () => {
    const l = make();
    for (let i = 0; i < 5; i++) l.recordFailure('login', '1.1.1.1', `u${i}@x.com`);
    expect(() => l.assertAllowed('login', '1.1.1.1', 'new@x.com')).toThrow();
  });

  it('expires after the window and resets email on success', () => {
    const l = make();
    for (let i = 0; i < 3; i++) l.recordFailure('login', '1.1.1.1', 'a@x.com');
    clock = 1001;
    expect(() => l.assertAllowed('login', '9.9.9.9', 'a@x.com')).not.toThrow();
    for (let i = 0; i < 3; i++) l.recordFailure('login', '1.1.1.1', 'a@x.com');
    l.recordSuccess('login', 'a@x.com');
    expect(() => l.assertAllowed('login', '9.9.9.9', 'a@x.com')).not.toThrow();
  });

  it('does not count successful logins and can be disabled', () => {
    const l = make();
    for (let i = 0; i < 20; i++) l.assertAllowed('login', '1.1.1.1', 'ok@x.com');
    const off = make({ ...options, enabled: false });
    for (let i = 0; i < 20; i++) off.recordFailure('login', '1.1.1.1', 'a@x.com');
    expect(() => off.assertAllowed('login', '1.1.1.1', 'a@x.com')).not.toThrow();
  });

  it('keeps scopes separate', () => {
    const l = make();
    for (let i = 0; i < 3; i++) l.recordFailure('login', '1.1.1.1', 'a@x.com');
    expect(() => l.assertAllowed('reset', '9.9.9.9', 'a@x.com')).not.toThrow();
  });
  describe('lockStatus / unlock (mở khoá cho quản trị)', () => {
    it('báo email đang bị chặn, số lần sai và thời gian còn lại; email khác không bị ảnh hưởng', () => {
      const l = make();
      clock = 100;
      l.recordFailure('login', '1.1.1.1', 'A@X.com');
      clock = 300;
      l.recordFailure('login', '1.1.1.1', 'a@x.com');
      clock = 500;
      l.recordFailure('login', '1.1.1.1', 'a@x.com');
      clock = 600;
      const status = l.lockStatus({ email: ' A@x.COM ' });
      expect(status.email).toMatchObject({ blocked: true, failures: 3, max: 3 });
      // Lần sai cũ nhất (t=100) rời cửa sổ 1000ms ở t=1100: còn 500ms, làm tròn lên 1 giây.
      expect(status.email.retryAfterSeconds).toBe(1);
      expect(l.lockStatus({ email: 'khac@x.com' }).email).toMatchObject({ blocked: false, failures: 0, retryAfterSeconds: 0 });
    });

    it('chưa đủ ngưỡng thì không bị chặn nhưng vẫn đếm số lần sai', () => {
      const l = make();
      l.recordFailure('login', '1.1.1.1', 'a@x.com');
      expect(l.lockStatus({ email: 'a@x.com' }).email).toMatchObject({ blocked: false, failures: 1 });
    });

    it('mở khoá email xoá bộ đếm login và đổi mật khẩu, cho phép đăng nhập lại ngay', () => {
      const l = make();
      for (let i = 0; i < 3; i++) {
        l.recordFailure('login', `9.9.9.${i}`, 'a@x.com');
        l.recordFailure('password-change', `9.9.8.${i}`, 'a@x.com');
      }
      expect(() => l.assertAllowed('login', '2.2.2.2', 'a@x.com')).toThrow();
      expect(l.unlock({ email: 'A@X.com' })).toBe(2);
      expect(() => l.assertAllowed('login', '2.2.2.2', 'a@x.com')).not.toThrow();
      expect(() => l.assertAllowed('password-change', '2.2.2.2', 'a@x.com')).not.toThrow();
      expect(l.lockStatus({ email: 'a@x.com' }).email.blocked).toBe(false);
    });

    it('mở khoá chỉ đúng email được chọn, không xoá của người khác', () => {
      const l = make();
      for (let i = 0; i < 3; i++) {
        l.recordFailure('login', '1.1.1.1', 'a@x.com');
        l.recordFailure('login', '1.1.1.2', 'b@x.com');
      }
      l.unlock({ email: 'a@x.com' });
      expect(() => l.assertAllowed('login', '3.3.3.3', 'a@x.com')).not.toThrow();
      expect(() => l.assertAllowed('login', '3.3.3.3', 'b@x.com')).toThrow();
    });

    it('mở khoá IP xoá bộ đếm IP ở mọi scope; trạng thái IP chỉ trả khi truyền IP', () => {
      const l = make();
      for (let i = 0; i < 5; i++) l.recordFailure('login', '1.1.1.1', `u${i}@x.com`);
      expect(l.lockStatus({ email: 'u0@x.com' }).ip).toBeNull();
      expect(l.lockStatus({ ip: '1.1.1.1' }).ip).toMatchObject({ blocked: true, failures: 5, max: 5 });
      expect(l.unlock({ ip: '1.1.1.1' })).toBeGreaterThan(0);
      expect(() => l.assertAllowed('login', '1.1.1.1', 'new@x.com')).not.toThrow();
    });

    it('hết hạn tự động: sau cửa sổ không còn bị chặn và unlock không có gì để xoá', () => {
      const l = make();
      for (let i = 0; i < 3; i++) l.recordFailure('login', '1.1.1.1', 'a@x.com');
      clock = 1001;
      expect(l.lockStatus({ email: 'a@x.com' }).email).toMatchObject({ blocked: false, failures: 0 });
      expect(l.unlock({ email: 'a@x.com' })).toBeGreaterThanOrEqual(0);
    });
  });
  describe('chính sách khoá tài khoản', () => {
    it('mặc định 5 lần sai/email, khoá 15 phút, loại request gửi đôi trong 1 giây', () => {
      const o = authRateLimiterOptionsFromEnv({} as NodeJS.ProcessEnv);
      expect(o.emailRule).toEqual({ max: 5, windowMs: 15 * 60 * 1000 });
      expect(o.dedupeMs).toBe(1000);
      expect(authRateLimiterOptionsFromEnv({ AUTH_RATE_LIMIT_EMAIL_MAX: '3', AUTH_RATE_LIMIT_DEDUPE_MS: '0' } as unknown as NodeJS.ProcessEnv)).toMatchObject({ emailRule: { max: 3 }, dedupeMs: 0 });
    });

    it('hai request cùng IP, email, mật khẩu trong thời gian ngắn chỉ tính một lần sai; khác mật khẩu thì tính riêng', () => {
      const l = new AuthRateLimiter({ ...options, emailRule: { max: 5, windowMs: 10_000 }, dedupeMs: 1000 }, () => clock);
      l.recordFailure('login', '1.1.1.1', 'a@x.com', 'pw1');
      l.recordFailure('login', '1.1.1.1', 'a@x.com', 'pw1');
      expect(l.lockStatus({ email: 'a@x.com' }).email.failures).toBe(1);
      l.recordFailure('login', '1.1.1.1', 'a@x.com', 'pw2');
      expect(l.lockStatus({ email: 'a@x.com' }).email.failures).toBe(2);
      clock = 1500;
      l.recordFailure('login', '1.1.1.1', 'a@x.com', 'pw1');
      expect(l.lockStatus({ email: 'a@x.com' }).email.failures).toBe(3);
    });

    it('không có dấu vân tay thì không loại trùng (không cho tấn công dồn dập né giới hạn)', () => {
      const l = new AuthRateLimiter({ ...options, dedupeMs: 1000 }, () => clock);
      for (let i = 0; i < 3; i++) l.recordFailure('login', '1.1.1.1', 'a@x.com');
      expect(l.lockStatus({ email: 'a@x.com' }).email.blocked).toBe(true);
    });

    it('thông báo chặn theo email chỉ gợi ý thời gian và quản trị viên, áp cho mọi email như nhau', () => {
      const l = make();
      for (let i = 0; i < 3; i++) l.recordFailure('login', '1.1.1.1', 'khong-ton-tai@x.com');
      expect(() => l.assertAllowed('login', '2.2.2.2', 'khong-ton-tai@x.com')).toThrow(/quản trị viên để mở khoá/);
    });

    it('trạng thái có thời điểm sai gần nhất và thời điểm tự hết khoá', () => {
      const l = make();
      clock = 10;
      for (let i = 0; i < 3; i++) l.recordFailure('login', '1.1.1.1', 'a@x.com');
      const status = l.lockStatus({ email: 'a@x.com' }).email;
      expect(status).toMatchObject({ blocked: true, lastFailureAt: 10 });
      expect(status.lockedUntil).toBe(10 + 1000);
    });
  });
});
