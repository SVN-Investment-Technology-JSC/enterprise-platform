import {
  MailDeliveryError,
  MailNotConfiguredError,
  SmtpMailer,
  describeMailError,
  formatFromHeader,
  isEmailAddress,
  parseFromHeader,
  smtpConfigFromEnv,
  type MailTransport,
  type SmtpConfig,
} from './adapter-mail.js';

const CONFIG: SmtpConfig = {
  host: 'smtp.example.com',
  port: 587,
  secure: false,
  requireTls: true,
  user: 'no-reply@auth.example.com',
  pass: 'bi-mat',
  from: 'SVN ERP <no-reply@auth.example.com>',
};

type SendMail = MailTransport['sendMail'];

function fakeTransport(result: { messageId?: string } | Error = { messageId: '<m1@example.com>' }) {
  return {
    sendMail: jest.fn<ReturnType<SendMail>, Parameters<SendMail>>(() =>
      result instanceof Error ? Promise.reject(result) : Promise.resolve(result),
    ),
  } satisfies MailTransport;
}

describe('smtpConfigFromEnv', () => {
  it('thiếu SMTP_HOST hoặc SMTP_FROM thì tắt', () => {
    expect(smtpConfigFromEnv({})).toBeNull();
    expect(smtpConfigFromEnv({ SMTP_HOST: 'smtp.example.com' })).toBeNull();
    expect(smtpConfigFromEnv({ SMTP_FROM: 'a@b.vn' })).toBeNull();
  });

  it('mặc định cổng 587 với STARTTLS; cổng 465 thì TLS ngay; SMTP_SECURE ghi đè', () => {
    expect(smtpConfigFromEnv({ SMTP_HOST: ' smtp.example.com ', SMTP_FROM: 'a@b.vn' })).toEqual({
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      requireTls: true,
      user: undefined,
      pass: undefined,
      from: 'a@b.vn',
    });
    expect(smtpConfigFromEnv({ SMTP_HOST: 'h', SMTP_FROM: 'a@b.vn', SMTP_PORT: '465' })?.secure).toBe(true);
    expect(smtpConfigFromEnv({ SMTP_HOST: 'h', SMTP_FROM: 'a@b.vn', SMTP_PORT: '465', SMTP_SECURE: 'false' })?.secure).toBe(false);
    expect(smtpConfigFromEnv({ SMTP_HOST: 'h', SMTP_FROM: 'a@b.vn', SMTP_PORT: 'abc' })?.port).toBe(587);
  });

  it('gửi không TLS chỉ khi bật SMTP_PLAINTEXT ở máy dev; production luôn bắt buộc STARTTLS', () => {
    const env = { SMTP_HOST: 'localhost', SMTP_PORT: '1025', SMTP_FROM: 'a@b.vn', SMTP_PLAINTEXT: 'true' };
    expect(smtpConfigFromEnv({ ...env, NODE_ENV: 'development' })?.requireTls).toBe(false);
    expect(smtpConfigFromEnv({ ...env, NODE_ENV: 'production' })?.requireTls).toBe(true);
    expect(smtpConfigFromEnv({ ...env, SMTP_PORT: '465', NODE_ENV: 'development' })?.requireTls).toBe(false);
  });

  it('chỉ nhận mật khẩu khi có tài khoản', () => {
    expect(smtpConfigFromEnv({ SMTP_HOST: 'h', SMTP_FROM: 'a@b.vn', SMTP_PASS: 'x' })?.pass).toBeUndefined();
    expect(smtpConfigFromEnv({ SMTP_HOST: 'h', SMTP_FROM: 'a@b.vn', SMTP_USER: 'u', SMTP_PASS: 'x' })).toMatchObject({ user: 'u', pass: 'x' });
  });
});

describe('isEmailAddress', () => {
  it.each([
    ['nguyen.van.a@svn.vn', true],
    ['a@b.co', true],
    ['khong-co-a-cong', false],
    ['a@b', false],
    ['a@b.vn, c@d.vn', false],
    ['Tên <a@b.vn>', false],
    ['a@b.vn\r\nBcc: x@y.vn', false],
    [42, false],
  ])('%s -> %s', (value, expected) => {
    expect(isEmailAddress(value)).toBe(expected);
  });
});

describe('SmtpMailer', () => {
  it('chưa cấu hình: trạng thái configured=false, gửi thì báo lỗi rõ ràng', async () => {
    const mailer = new SmtpMailer(null, () => fakeTransport());
    await expect(mailer.isConfigured()).resolves.toBe(false);
    await expect(mailer.status()).resolves.toEqual({ configured: false });
    const error = await mailer.send({ to: 'a@b.vn', subject: 's', text: 't' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MailNotConfiguredError);
    expect((error as Error).message).toBe('Hệ thống chưa cấu hình email.');
  });

  it('trạng thái không lộ tài khoản hay mật khẩu', async () => {
    const status = await new SmtpMailer(CONFIG, () => fakeTransport()).status();
    expect(status).toEqual({
      configured: true,
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      from: 'SVN ERP <no-reply@auth.example.com>',
      authenticated: true,
    });
    expect(JSON.stringify(status)).not.toContain('bi-mat');
  });

  it('gửi bằng người gửi cấu hình, tiêu đề một dòng, đánh dấu thư tự động; dùng lại một kết nối', async () => {
    const transport = fakeTransport();
    const factory = jest.fn(() => transport);
    const mailer = new SmtpMailer(CONFIG, factory);
    await expect(mailer.send({ to: 'a@b.vn', subject: 'Mã xác minh\r\nBcc: x@y.vn', text: 'Mã: 123456' })).resolves.toEqual({
      messageId: '<m1@example.com>',
    });
    await mailer.send({ to: 'c@d.vn', subject: 'Lần hai', text: 'x', html: '<p>x</p>' });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(transport.sendMail.mock.calls[0]).toEqual([
      {
        from: 'SVN ERP <no-reply@auth.example.com>',
        to: 'a@b.vn',
        subject: 'Mã xác minh Bcc: x@y.vn',
        text: 'Mã: 123456',
        headers: { 'Auto-Submitted': 'auto-generated' },
      },
    ]);
    expect(transport.sendMail.mock.calls[1]?.[0]).toMatchObject({ to: 'c@d.vn', html: '<p>x</p>' });
  });

  it('địa chỉ nhận sai thì không gọi máy chủ thư', async () => {
    const transport = fakeTransport();
    const mailer = new SmtpMailer(CONFIG, () => transport);
    await expect(mailer.send({ to: 'a@b.vn, c@d.vn', subject: 's', text: 't' })).rejects.toBeInstanceOf(MailDeliveryError);
    expect(transport.sendMail).not.toHaveBeenCalled();
  });

  it('máy chủ thư từ chối đăng nhập: lỗi nói rõ biến cần kiểm', async () => {
    const failure = Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535, response: '535 5.7.8 Username and Password not accepted' });
    const mailer = new SmtpMailer(CONFIG, () => fakeTransport(failure));
    const error = await mailer.send({ to: 'a@b.vn', subject: 's', text: 't' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MailDeliveryError);
    expect((error as MailDeliveryError).message).toMatch(/tài khoản và mật khẩu SMTP/);
    expect((error as MailDeliveryError).message).toMatch(/535 5\.7\.8/);
    expect((error as MailDeliveryError).code).toBe('EAUTH');
  });

  it('không kết nối được máy chủ thư: báo kiểm máy chủ, cổng', async () => {
    const down = fakeTransport(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ESOCKET' }));
    await expect(new SmtpMailer(CONFIG, () => down).send({ to: 'a@b.vn', subject: 's', text: 't' })).rejects.toThrow(
      /máy chủ, cổng/,
    );
  });

  it('nguồn động: đọc lại trước mỗi lần gửi, đổi máy chủ/tài khoản thì mở kết nối mới và đóng kết nối cũ, chỉ đổi người gửi thì dùng lại', async () => {
    let config: SmtpConfig | null = null;
    const first = { ...fakeTransport(), close: jest.fn() };
    const second = fakeTransport();
    const factory = jest.fn<MailTransport, [SmtpConfig]>().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const mailer = new SmtpMailer(async () => config, factory);
    await expect(mailer.send({ to: 'a@b.vn', subject: 's', text: 't' })).rejects.toBeInstanceOf(MailNotConfiguredError);
    config = CONFIG;
    await expect(mailer.isConfigured()).resolves.toBe(true);
    await mailer.send({ to: 'a@b.vn', subject: 's', text: 't' });
    config = { ...CONFIG, from: 'Khác <khac@example.com>' };
    await mailer.send({ to: 'a@b.vn', subject: 's', text: 't' });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(first.sendMail.mock.calls[1]?.[0]).toMatchObject({ from: 'Khác <khac@example.com>' });
    config = { ...CONFIG, pass: 'mat-khau-moi' };
    await mailer.send({ to: 'a@b.vn', subject: 's', text: 't' });
    expect(factory).toHaveBeenCalledTimes(2);
    expect(factory.mock.calls[1]?.[0]).toMatchObject({ pass: 'mat-khau-moi' });
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.sendMail).toHaveBeenCalledTimes(1);
  });
});

describe('tiêu đề người gửi', () => {
  it('ghép tên + địa chỉ, bỏ ký tự chèn tiêu đề; tên rỗng thì chỉ địa chỉ', () => {
    expect(formatFromHeader('no-reply@svn.vn', 'SVN ERP')).toBe('"SVN ERP" <no-reply@svn.vn>');
    expect(formatFromHeader('no-reply@svn.vn', ' Tên "xấu"\r\nBcc: <x@y.vn> ')).toBe('"Tên xấu Bcc: x@y.vn" <no-reply@svn.vn>');
    expect(formatFromHeader('no-reply@svn.vn', '')).toBe('no-reply@svn.vn');
    expect(formatFromHeader('no-reply@svn.vn', null)).toBe('no-reply@svn.vn');
  });

  it('tách SMTP_FROM dạng "Tên <địa chỉ>" hoặc chỉ địa chỉ', () => {
    expect(parseFromHeader('SVN ERP <no-reply@svn.vn>')).toEqual({ address: 'no-reply@svn.vn', name: 'SVN ERP' });
    expect(parseFromHeader('"SVN ERP" <no-reply@svn.vn>')).toEqual({ address: 'no-reply@svn.vn', name: 'SVN ERP' });
    expect(parseFromHeader(' no-reply@svn.vn ')).toEqual({ address: 'no-reply@svn.vn', name: null });
  });
});

describe('describeMailError', () => {
  it('lỗi lạ thì nêu mã phản hồi của máy chủ', () => {
    expect(describeMailError(Object.assign(new Error('x'), { responseCode: 550 })).message).toBe('Máy chủ thư không nhận thư (mã 550).');
    expect(describeMailError('chuỗi').message).toBe('Máy chủ thư không nhận thư.');
  });
});
