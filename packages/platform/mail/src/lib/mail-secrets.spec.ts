import { MailSecrets } from './mail-secrets.js';

const KEY = 'khoa-thu-nghiem-khong-dung-that-0123456789';

describe('MailSecrets', () => {
  it('mã hoá rồi giải mã đúng, bản mã không chứa mật khẩu', () => {
    const secrets = MailSecrets.fromSecret(KEY);
    const token = secrets.encrypt('mat-khau-gia', 'user-1');
    expect(token.startsWith('v1.')).toBe(true);
    expect(token).not.toContain('mat-khau-gia');
    expect(secrets.decrypt(token, 'user-1')).toBe('mat-khau-gia');
  });

  it('mỗi lần mã hoá ra bản khác nhau (IV ngẫu nhiên)', () => {
    const secrets = MailSecrets.fromSecret(KEY);
    expect(secrets.encrypt('x', 'u')).not.toBe(secrets.encrypt('x', 'u'));
  });

  it('chép bản mã sang người khác hoặc đổi khoá thì giải mã thất bại', () => {
    const secrets = MailSecrets.fromSecret(KEY);
    const token = secrets.encrypt('mat-khau-gia', 'user-1');
    expect(() => secrets.decrypt(token, 'user-2')).toThrow();
    expect(() => MailSecrets.fromSecret(`${KEY}-khac`).decrypt(token, 'user-1')).toThrow();
  });

  it('bản mã bị sửa hoặc sai định dạng bị từ chối', () => {
    const secrets = MailSecrets.fromSecret(KEY);
    const token = secrets.encrypt('mat-khau-gia', 'u');
    const [v, iv, tag, body] = token.split('.');
    expect(() => secrets.decrypt([v, iv, tag, `${body![0] === 'A' ? 'B' : 'A'}${body!.slice(1)}`].join('.'), 'u')).toThrow();
    expect(() => secrets.decrypt('rac', 'u')).toThrow();
  });

  it('thiếu khoá hoặc khoá ngắn thì coi như chưa bật', () => {
    expect(MailSecrets.fromEnv({})).toBeUndefined();
    expect(MailSecrets.fromEnv({ MAIL_SECRET_KEY: 'ngan' })).toBeUndefined();
    expect(MailSecrets.fromEnv({ MAIL_SECRET_KEY: KEY })).toBeDefined();
  });
});
