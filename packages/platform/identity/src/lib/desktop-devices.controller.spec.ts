import { HttpException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { DesktopDevicesController, SlidingWindowLimiter } from './desktop-devices.controller.js';
import { DesktopLinkError, type DesktopDevicesService } from './desktop-devices.js';
import { InstallerUnavailableError } from './desktop-installer.js';
import type { PlatformIdentityService } from './platform-identity.service.js';

jest.mock('./platform-identity.service.js', () => ({ PlatformIdentityService: class {} }));

const principal = { kind: 'tenant-user', tenantId: 'tenant-1', userId: 'user-1', sessionId: 's' };

function request(options: { cookies?: Record<string, string>; headers?: Record<string, string>; ip?: string } = {}): Request {
  return { cookies: options.cookies ?? {}, headers: options.headers ?? {}, ip: options.ip ?? '10.0.0.1', socket: {} } as unknown as Request;
}
const signedIn = { cookies: { ep_access: 'jwt', ep_csrf: 'csrf-1' }, headers: { 'x-csrf-token': 'csrf-1' } };

function build() {
  const devices = {
    createLinkRequest: jest.fn().mockResolvedValue({ deviceCode: 'dc', userCode: 'ABCD-2345' }),
    exchange: jest.fn().mockResolvedValue({ status: 'pending' }),
    describeLinkRequest: jest.fn().mockResolvedValue({ userCode: 'ABCD-2345' }),
    decide: jest.fn().mockResolvedValue(undefined),
    createPreapprovedLink: jest.fn().mockResolvedValue({ deviceCode: 'pre', expiresIn: 900 }),
    isInstallCodeLive: jest.fn().mockResolvedValue(true),
    revokeSelf: jest.fn().mockResolvedValue(true),
    deviceStatus: jest.fn().mockResolvedValue('other'),
    describeInstallCode: jest.fn().mockResolvedValue({ tenantId: 'tenant-1', userId: 'user-1' }),
    createWebHandoff: jest.fn().mockResolvedValue({ code: 'C'.repeat(43), next: '/desktop/chat' }),
    redeemWebHandoff: jest.fn().mockResolvedValue({ deviceId: 'd1', tenantId: 'tenant-1', userId: 'user-1', next: '/desktop/chat?tab=work' }),
    listDevices: jest.fn().mockResolvedValue([]),
    revoke: jest.fn().mockResolvedValue(true),
    verifyDevice: jest.fn().mockResolvedValue({ deviceId: 'd1', tenantId: 'tenant-1', userId: 'user-1' }),
  };
  const identity = {
    verifyTenantSession: jest.fn().mockResolvedValue(principal),
    tenantUserDisplayName: jest.fn().mockResolvedValue('Nguyễn Văn An'),
    createDesktopWebSession: jest.fn().mockResolvedValue({ principal, accessToken: 'at', refreshToken: 'rt', csrfToken: 'ct' }),
  };
  const controller = new DesktopDevicesController(devices as unknown as DesktopDevicesService, identity as unknown as PlatformIdentityService);
  return { controller, devices, identity };
}

describe('SlidingWindowLimiter', () => {
  it('cho tối đa N lần trong cửa sổ rồi mở lại khi cửa sổ trôi qua', () => {
    let now = 0;
    const limiter = new SlidingWindowLimiter(2, 1000, () => now);
    expect([limiter.allow('a'), limiter.allow('a'), limiter.allow('a'), limiter.allow('b')]).toEqual([true, true, false, true]);
    now = 1001;
    expect(limiter.allow('a')).toBe(true);
  });
});

describe('DesktopDevicesController', () => {
  it('đường cho app không cần đăng nhập và bị giới hạn tần suất theo IP', async () => {
    const { controller, devices } = build();
    for (let index = 0; index < 300; index += 1) await controller.create({ deviceName: 'M' }, request());
    await expect(controller.create({ deviceName: 'M' }, request())).rejects.toMatchObject({ status: 429 });
    await expect(controller.create({ deviceName: 'M' }, request({ ip: '10.0.0.2' }))).resolves.toBeDefined();
    expect(devices.createLinkRequest).toHaveBeenCalledTimes(301);
  });

  it('lỗi nghiệp vụ đổi thành mã HTTP đúng', async () => {
    const { controller, devices } = build();
    devices.createLinkRequest.mockRejectedValueOnce(new DesktopLinkError('INVALID', 'Thiếu tên máy.'));
    await expect(controller.create({}, request())).rejects.toMatchObject({ status: 400 });
    devices.exchange.mockRejectedValueOnce(new DesktopLinkError('INVALID', 'Mã thiết bị không hợp lệ.'));
    await expect(controller.token({ deviceCode: 'x' }, request())).rejects.toBeInstanceOf(HttpException);
    devices.describeLinkRequest.mockRejectedValueOnce(new DesktopLinkError('NOT_FOUND', 'Mã sai.'));
    await expect(controller.describe('XXXX-XXXX', request(signedIn))).rejects.toMatchObject({ status: 404 });
  });

  it('đường cho trang web cần phiên đăng nhập; lệnh ghi cần thêm mã CSRF trùng cookie', async () => {
    const { controller, devices } = build();
    await expect(controller.list(request())).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.list(request(signedIn))).resolves.toEqual([]);
    await expect(controller.approve({ userCode: 'ABCD-2345' }, request({ cookies: signedIn.cookies }))).rejects.toMatchObject({ status: 403 });
    await expect(
      controller.approve({ userCode: 'ABCD-2345' }, request({ cookies: signedIn.cookies, headers: { 'x-csrf-token': 'khac' } })),
    ).rejects.toMatchObject({ status: 403 });
    await controller.approve({ userCode: 'ABCD-2345' }, request(signedIn));
    expect(devices.decide).toHaveBeenCalledWith('tenant-1', 'user-1', 'ABCD-2345', true);
    await controller.approve({ userCode: 'ABCD-2345', approve: false }, request(signedIn));
    expect(devices.decide).toHaveBeenLastCalledWith('tenant-1', 'user-1', 'ABCD-2345', false);
    await expect(controller.linkCode(request({ cookies: signedIn.cookies }))).rejects.toMatchObject({ status: 403 });
    await expect(controller.linkCode(request(signedIn))).resolves.toEqual({
      deviceCode: 'pre',
      expiresIn: 900,
      downloadUrl: '/api/auth/v1/desktop/installer?code=pre',
    });
  });

  it('phiên hết hạn thì từ chối; gỡ máy không có thì 404', async () => {
    const { controller, devices, identity } = build();
    identity.verifyTenantSession.mockRejectedValueOnce(new Error('hết hạn'));
    await expect(controller.list(request(signedIn))).rejects.toBeInstanceOf(UnauthorizedException);
    devices.revoke.mockResolvedValueOnce(false);
    await expect(controller.revoke('d9', request(signedIn))).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.revoke('d1', request(signedIn))).resolves.toBeUndefined();
    expect(devices.revoke).toHaveBeenLastCalledWith('tenant-1', 'user-1', 'd1');
  });

  it('tải file cài đặt: tên file cố định, mã gắn ở cuối nội dung, mã sai/hết hạn thì 404, nơi phát hành chưa có bản thì 503, bị giới hạn tần suất', async () => {
    const { controller, devices } = build();
    const code = 'A'.repeat(43);
    const headers: Record<string, string> = {};
    const sent: Buffer[] = [];
    const response = {
      status: jest.fn().mockReturnThis(),
      setHeader: jest.fn().mockImplementation((name: string, value: string) => {
        headers[name] = value;
        return response;
      }),
      end: jest.fn().mockImplementation((bytes: Buffer) => sent.push(bytes)),
    };
    const asResponse = response as unknown as import('express').Response;
    const installer = { get: jest.fn().mockResolvedValue(Buffer.from('MZ-binary')) };
    (controller as unknown as { installer: typeof installer }).installer = installer;

    await controller.download(code, request(), asResponse);
    expect(headers['Content-Disposition']).toBe('attachment; filename="SVN-ERP-Assistant.exe"');
    expect(headers['Content-Disposition']).not.toContain(code);
    expect(headers['Cache-Control']).toBe('no-store');
    expect(sent[0].toString('latin1')).toBe(`MZ-binary\0SVNERP-LINK:${code}:END\0`);
    expect(headers['Content-Length']).toBe(String(sent[0].length));

    // Không kèm mã: bộ cài chung, không kiểm mã.
    devices.isInstallCodeLive.mockClear();
    await controller.download(undefined, request(), asResponse);
    expect(headers['Content-Disposition']).toBe('attachment; filename="SVN-ERP-Assistant.exe"');
    expect(devices.isInstallCodeLive).not.toHaveBeenCalled();

    devices.isInstallCodeLive.mockResolvedValueOnce(false);
    await expect(controller.download('sai', request(), asResponse)).rejects.toBeInstanceOf(NotFoundException);
    expect(installer.get).toHaveBeenCalledTimes(2);

    installer.get.mockRejectedValueOnce(new InstallerUnavailableError('chưa phát hành'));
    await expect(controller.download(code, request(), asResponse)).rejects.toMatchObject({ status: 503 });

    for (let index = 0; index < 1000; index += 1) await controller.download(code, request({ ip: '10.9.9.9' }), asResponse).catch(() => undefined);
    await expect(controller.download(code, request({ ip: '10.9.9.9' }), asResponse)).rejects.toMatchObject({ status: 429 });
  });

  it('máy tự gỡ liên kết bằng Bearer; khoá sai thì 401, không cần cookie', async () => {
    const { controller, devices } = build();
    await expect(controller.revokeSelf(request({ headers: { authorization: 'Bearer khoa-thiet-bi' } }))).resolves.toBeUndefined();
    expect(devices.revokeSelf).toHaveBeenCalledWith('khoa-thiet-bi');
    devices.revokeSelf.mockResolvedValueOnce(false);
    await expect(controller.revokeSelf(request({ headers: { authorization: 'Bearer sai' } }))).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.revokeSelf(request())).resolves.toBeUndefined();
    expect(devices.revokeSelf).toHaveBeenLastCalledWith(undefined);
  });

  it('phiên web cho cửa sổ chat: xin mã bằng Bearer; đổi mã thì đặt cookie phiên rồi chuyển 303 tới trang chat; mã hỏng thì về trang báo hết hạn', async () => {
    const { controller, devices, identity } = build();
    await expect(controller.webSession({ next: '/desktop/chat' }, request({ headers: { authorization: 'Bearer khoa' } }))).resolves.toEqual({
      url: `/api/auth/v1/desktop/web-session/redeem?code=${'C'.repeat(43)}`,
      next: '/desktop/chat',
    });
    expect(devices.createWebHandoff).toHaveBeenCalledWith('khoa', '/desktop/chat');
    devices.createWebHandoff.mockResolvedValueOnce(null);
    await expect(controller.webSession({}, request())).rejects.toBeInstanceOf(UnauthorizedException);

    const cookies: Record<string, string> = {};
    const redirects: [number, string][] = [];
    const response = {
      setHeader: jest.fn(),
      cookie: jest.fn().mockImplementation((name: string, value: string) => (cookies[name] = value)),
      redirect: jest.fn().mockImplementation((status: number, url: string) => redirects.push([status, url])),
    } as unknown as import('express').Response;
    await controller.redeemWebSession('C'.repeat(43), request(), response);
    expect(identity.createDesktopWebSession).toHaveBeenCalledWith('tenant-1', 'user-1', 'd1');
    expect(cookies).toMatchObject({ ep_access: 'at', ep_refresh: 'rt', ep_csrf: 'ct' });
    expect(redirects.at(-1)).toEqual([303, '/desktop/chat?tab=work']);

    devices.redeemWebHandoff.mockResolvedValueOnce(null);
    await controller.redeemWebSession('sai', request(), response);
    expect(redirects.at(-1)).toEqual([303, '/desktop/chat?expired=1']);
    identity.createDesktopWebSession.mockRejectedValueOnce(new UnauthorizedException());
    await controller.redeemWebSession('C'.repeat(43), request(), response);
    expect(redirects.at(-1)).toEqual([303, '/desktop/chat?expired=1']);
  });

  it('mô tả mã dựng sẵn: trả người sở hữu (không tiêu thụ mã), mã sai thì 404, lỗi tra tên thì vẫn trả userId', async () => {
    const { controller, devices, identity } = build();
    await expect(controller.describeLinkCode({ deviceCode: 'D'.repeat(43) }, request())).resolves.toEqual({ userId: 'user-1', userName: 'Nguyễn Văn An' });
    identity.tenantUserDisplayName.mockRejectedValueOnce(new Error('db'));
    await expect(controller.describeLinkCode({ deviceCode: 'D'.repeat(43) }, request())).resolves.toEqual({ userId: 'user-1' });
    devices.describeInstallCode.mockResolvedValue(null);
    await expect(controller.describeLinkCode({ deviceCode: 'sai' }, request())).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.describeLinkCode(undefined, request())).rejects.toBeInstanceOf(NotFoundException);
  });

  it('xin mã cài dựng sẵn bị giới hạn theo NGƯỜI dùng, không theo IP (cả công ty chung một IP)', async () => {
    const { controller, identity } = build();
    const office = { ...signedIn, ip: '203.0.113.7' };
    for (let index = 0; index < 30; index += 1) await controller.linkCode(request(office));
    await expect(controller.linkCode(request(office))).rejects.toMatchObject({ status: 429 });
    // Người khác cùng IP văn phòng vẫn xin được.
    identity.verifyTenantSession.mockResolvedValue({ ...principal, userId: 'user-2' });
    await expect(controller.linkCode(request(office))).resolves.toMatchObject({ deviceCode: 'pre' });
  });

  it('cả công ty chung một IP tĩnh: 50 máy cùng xin phiên chat, cùng hỏi mã, 50 người cùng duyệt đều không bị chặn', async () => {
    const { controller, identity } = build();
    const office = '203.0.113.7';
    for (let machine = 0; machine < 50; machine += 1) {
      const auth = { authorization: `Bearer khoa-may-${machine}-${'x'.repeat(30)}` };
      await controller.webSession({}, request({ ip: office, headers: auth }));
      await controller.token({ deviceCode: `ma-may-${machine}-${'y'.repeat(30)}` }, request({ ip: office }));
      identity.verifyTenantSession.mockResolvedValueOnce({ ...principal, userId: `user-${machine}` });
      await controller.approve({ userCode: 'ABCD-2345' }, request({ ...signedIn, ip: office }));
    }
    // Một máy hỏi dồn quá mức thì vẫn bị chặn riêng máy đó.
    const greedy = { authorization: `Bearer khoa-tham-${'z'.repeat(30)}` };
    for (let index = 0; index < 30; index += 1) await controller.webSession({}, request({ ip: office, headers: greedy }));
    await expect(controller.webSession({}, request({ ip: office, headers: greedy }))).rejects.toMatchObject({ status: 429 });
  });

  it('trạng thái máy trình duyệt nhớ: cần đăng nhập, hỏi đúng người và công ty đang đăng nhập', async () => {
    const { controller, devices } = build();
    await expect(controller.deviceStatus('d9', request())).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.deviceStatus('d9', request(signedIn))).resolves.toEqual({ state: 'other' });
    expect(devices.deviceStatus).toHaveBeenCalledWith('tenant-1', 'user-1', 'd9');
  });

  it('`me` xác thực bằng Bearer khoá thiết bị, không bằng cookie', async () => {
    const { controller, devices } = build();
    await expect(controller.me(request({ headers: { authorization: 'Bearer khoa-thiet-bi' } }))).resolves.toEqual({ deviceId: 'd1', tenantId: 'tenant-1', userId: 'user-1' });
    expect(devices.verifyDevice).toHaveBeenCalledWith('khoa-thiet-bi');
    devices.verifyDevice.mockResolvedValueOnce(null);
    await expect(controller.me(request({ headers: { authorization: 'Bearer sai' } }))).rejects.toBeInstanceOf(UnauthorizedException);
    // Chỉ có cookie, không có Bearer: bộ điều khiển gọi dịch vụ với `undefined` (dịch vụ thật trả null → 401).
    devices.verifyDevice.mockResolvedValueOnce(null);
    await expect(controller.me(request({ cookies: { ep_access: 'jwt' } }))).rejects.toBeInstanceOf(UnauthorizedException);
    expect(devices.verifyDevice).toHaveBeenLastCalledWith(undefined);
  });
});
