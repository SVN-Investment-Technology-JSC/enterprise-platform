import { MailDeliveryError, SmtpMailer, type MailTransport } from '@enterprise-platform/adapter-mail';
import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import { PlatformMailController } from './platform-mail.controller';
import type { PlatformIdentityService } from './platform-identity.service';

jest.mock('./platform-identity.service', () => ({
  PlatformIdentityService: class PlatformIdentityService {},
}));

const admin = { kind: 'platform-admin', userId: 'admin-1', sessionId: 's', email: 'root@platform.local' } as AuthenticatedPrincipal;
const tenantUser = { ...admin, kind: 'tenant-user' } as AuthenticatedPrincipal;

const CONFIG = {
  host: 'smtp.example.com',
  port: 587,
  secure: false,
  requireTls: true,
  user: 'u',
  pass: 'p',
  from: 'SVN ERP <no-reply@auth.example.com>',
};

function setup(principal: AuthenticatedPrincipal = admin, transport?: MailTransport, configured = true) {
  const sendMail = jest.fn().mockResolvedValue({ messageId: '<m1@example.com>' });
  const fake: MailTransport = transport ?? { sendMail };
  const mailer = new SmtpMailer(configured ? CONFIG : null, () => fake);
  const identity = { verifyAccessToken: jest.fn().mockResolvedValue(principal) } as unknown as PlatformIdentityService;
  return { controller: new PlatformMailController(identity, mailer), sendMail };
}

const request = (csrf = 'csrf') =>
  ({ headers: { 'x-csrf-token': csrf }, cookies: { ep_access: 'access', ep_csrf: 'csrf' } }) as never;

describe('PlatformMailController', () => {
  it('trạng thái chỉ cho super admin, không lộ mật khẩu', async () => {
    const { controller } = setup();
    await expect(controller.status(request())).resolves.toEqual({
      configured: true,
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      from: 'SVN ERP <no-reply@auth.example.com>',
      authenticated: true,
    });
    await expect(setup(tenantUser).controller.status(request())).rejects.toMatchObject({ status: 403 });
    await expect(setup().controller.status({ headers: {}, cookies: {} } as never)).rejects.toMatchObject({ status: 401 });
  });

  it('gửi thư thử tới địa chỉ nhập, cần CSRF', async () => {
    const { controller, sendMail } = setup();
    await expect(controller.test(request('sai'), { to: 'a@b.vn' })).rejects.toMatchObject({ status: 403 });
    await expect(controller.test(request(), { to: ' a@b.vn ' })).resolves.toEqual({ messageId: '<m1@example.com>' });
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]?.[0]).toMatchObject({ to: 'a@b.vn', subject: 'SVN ERP: thư thử cấu hình SMTP' });
    expect(String(sendMail.mock.calls[0]?.[0]?.text)).toContain('root@platform.local');
  });

  it('địa chỉ sai: 400; chưa cấu hình: 409; máy chủ thư lỗi: 502 kèm lời giải thích', async () => {
    await expect(setup().controller.test(request(), { to: 'khong-phai-email' })).rejects.toMatchObject({ status: 400 });
    await expect(setup(admin, undefined, false).controller.test(request(), { to: 'a@b.vn' })).rejects.toMatchObject({ status: 409 });
    const failing: MailTransport = {
      sendMail: jest.fn().mockRejectedValue(Object.assign(new Error('Invalid login'), { code: 'EAUTH' })),
    };
    const error = await setup(admin, failing).controller.test(request(), { to: 'a@b.vn' }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ status: 502 });
    expect((error as Error).message).toMatch(/SMTP_USER và SMTP_PASS/);
    expect(error).not.toBeInstanceOf(MailDeliveryError);
  });

  it('mỗi super admin tối đa 10 thư thử trong 10 phút', async () => {
    const { controller, sendMail } = setup();
    for (let i = 0; i < 10; i += 1) await controller.test(request(), { to: 'a@b.vn' });
    await expect(controller.test(request(), { to: 'a@b.vn' })).rejects.toMatchObject({ status: 429 });
    expect(sendMail).toHaveBeenCalledTimes(10);
  });
});
