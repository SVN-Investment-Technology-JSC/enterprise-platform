import { isEmailCode, maskEmail } from '@enterprise-platform/contracts-identity';
import { AuthRateLimiter } from './auth-rate-limiter';
import {
  assertWithin,
  forgotCodeMail,
  generateEmailCode,
  generatePassword,
  hashEmail,
  hashEmailCode,
  newPasswordMail,
  recoveryCodeMail,
  sameHash,
} from './email-codes';
import { SystemMailSecrets } from './system-mail-settings';

describe('mã xác nhận qua email', () => {
  it('mã luôn đủ 6 chữ số; băm theo mã yêu cầu (cùng mã khác yêu cầu thì khác băm), so băm thời gian hằng', () => {
    for (let i = 0; i < 200; i += 1) expect(generateEmailCode()).toMatch(/^\d{6}$/);
    const a = hashEmailCode('11111111-1111-4111-8111-111111111111', '123456');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain('123456');
    expect(hashEmailCode('22222222-2222-4222-8222-222222222222', '123456')).not.toBe(a);
    expect(hashEmailCode('11111111-1111-4111-8111-111111111111'.toUpperCase(), '123456')).toBe(a);
    expect(sameHash(a, a)).toBe(true);
    expect(sameHash(a, hashEmailCode('11111111-1111-4111-8111-111111111111', '123457'))).toBe(false);
    expect(sameHash(a, 'ngan')).toBe(false);
    expect(hashEmail(' An@Gmail.com ')).toBe(hashEmail('an@gmail.com'));
  });

  it('kiểm mã và ẩn bớt email', () => {
    expect(isEmailCode('012345')).toBe(true);
    for (const bad of ['12345', '1234567', '12345a', ' 123456', 123456, null]) expect(isEmailCode(bad)).toBe(false);
    expect(maskEmail('nguyen.van.an@gmail.com')).toBe('ng***@gmail.com');
    expect(maskEmail('ab@x.vn')).toBe('a***@x.vn');
    expect(maskEmail('a@x.vn')).toBe('a***@x.vn');
  });

  it('mật khẩu mới: 14 ký tự, đủ chữ thường, chữ hoa, số, ký tự đặc biệt; không ký tự dễ nhầm; mỗi lần một khác', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 300; i += 1) {
      const password = generatePassword();
      expect(password).toHaveLength(14);
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[2-9]/);
      expect(password).toMatch(/[!@#$%*\-_+=?]/);
      expect(password).not.toMatch(/[0O1lI\s]/);
      seen.add(password);
    }
    expect(seen.size).toBe(300);
  });

  it('nội dung thư tiếng Việt ngắn: mã, hạn dùng; mật khẩu mới kèm lời khuyên đổi mật khẩu', () => {
    expect(recoveryCodeMail('123456').text).toContain('Mã xác nhận email cá nhân: 123456');
    expect(forgotCodeMail('654321')).toMatchObject({ subject: expect.stringContaining('654321') });
    expect(forgotCodeMail('654321').text).toContain('10 phút');
    const mail = newPasswordMail('an@savina.com', 'Ab3!xyzXYZ2345');
    expect(mail.text).toContain('Tài khoản: an@savina.com');
    expect(mail.text).toContain('Mật khẩu mới: Ab3!xyzXYZ2345');
    expect(mail.text).toContain('đổi mật khẩu sau khi đăng nhập');
  });

  it('giới hạn gửi: quá ngưỡng thì 429 với câu nói về gửi mã (không phải "đăng nhập sai")', () => {
    const limiter = new AuthRateLimiter({ enabled: true, emailRule: { max: 2, windowMs: 60_000 }, ipRule: { max: 10, windowMs: 60_000 }, maxKeys: 100 });
    for (let i = 0; i < 2; i += 1) {
      assertWithin(limiter, 'forgot-send', '1.1.1.1', 'a@b.vn');
      limiter.recordFailure('forgot-send', '1.1.1.1', 'a@b.vn');
    }
    let caught: unknown;
    try {
      assertWithin(limiter, 'forgot-send', '1.1.1.1', 'a@b.vn');
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ status: 429, response: { message: 'Đã gửi quá nhiều mã. Vui lòng thử lại sau ít phút.' } });
    expect(() => assertWithin(limiter, 'forgot-send', '1.1.1.1', 'khac@b.vn')).not.toThrow();
  });
});

describe('khoá mã hoá mật khẩu SMTP', () => {
  const KEY = 'k'.repeat(40);

  it('chỉ dùng được khi MAIL_SECRET_KEY đủ dài; mã rồi giải đúng, mỗi lần mã ra bản khác', () => {
    expect(SystemMailSecrets.fromEnv({})).toBeUndefined();
    expect(SystemMailSecrets.fromEnv({ MAIL_SECRET_KEY: 'ngan' })).toBeUndefined();
    const secrets = SystemMailSecrets.fromEnv({ MAIL_SECRET_KEY: KEY }) as SystemMailSecrets;
    const first = secrets.encrypt('mat-khau-ung-dung');
    expect(first).toMatch(/^v1\./);
    expect(first).not.toContain('mat-khau');
    expect(secrets.encrypt('mat-khau-ung-dung')).not.toBe(first);
    expect(secrets.decrypt(first)).toBe('mat-khau-ung-dung');
  });

  it('khoá gốc khác hoặc bản mã bị sửa thì không giải được', () => {
    const cipher = SystemMailSecrets.fromSecret(KEY).encrypt('bi-mat');
    expect(() => SystemMailSecrets.fromSecret('x'.repeat(40)).decrypt(cipher)).toThrow();
    const parts = cipher.split('.');
    parts[3] = Buffer.from('khac').toString('base64url');
    expect(() => SystemMailSecrets.fromSecret(KEY).decrypt(parts.join('.'))).toThrow();
    expect(() => SystemMailSecrets.fromSecret(KEY).decrypt('khong-phai-ban-ma')).toThrow();
  });
});
