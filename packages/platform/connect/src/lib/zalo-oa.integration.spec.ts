import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ADMIN_URL, buildHarness, type Harness } from '../test-support/connect-harness.js';
import { ConnectSecrets } from './connect-secrets.js';
import { ZaloApiError, ZaloOaClient } from './zalo-oa-client.js';
import { ZaloOaService } from './zalo-oa.service.js';
import { ZaloZnsOtpProvider } from './otp-providers.js';

const integration = ADMIN_URL ? describe : describe.skip;
const SECRET = 'zalo-test-secret-key-0123456789abcdefghij';

interface Seen {
  readonly url: string;
  readonly headers: IncomingMessage['headers'];
  readonly body: string;
}

integration('Zalo OA: máy chủ Zalo giả (CHƯA kiểm với Zalo thật)', () => {
  let h: Harness;
  let server: Server;
  let base = '';
  const seen: Seen[] = [];
  let refreshCounter = 0;
  const behaviour = { znsError: 0, znsFailFirstWithInvalidToken: false, refreshFails: false, refreshDelayMs: 0 };

  beforeAll(async () => {
    h = await buildHarness();
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (c: Buffer) => chunks.push(c));
      request.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        seen.push({ url: request.url ?? '', headers: request.headers, body });
        response.setHeader('content-type', 'application/json');
        if (request.url === '/oauth') {
          setTimeout(() => {
            if (behaviour.refreshFails) {
              response.writeHead(400).end(JSON.stringify({ error: -118, error_description: 'refresh token sai' }));
              return;
            }
            refreshCounter += 1;
            response.end(JSON.stringify({ access_token: `access-${refreshCounter}`, refresh_token: `refresh-${refreshCounter}`, expires_in: '90000' }));
          }, behaviour.refreshDelayMs);
          return;
        }
        if (behaviour.znsFailFirstWithInvalidToken && request.headers['access_token'] === 'access-1') {
          response.end(JSON.stringify({ error: -216, message: 'Access token is invalid' }));
          return;
        }
        if (behaviour.znsError) {
          response.end(JSON.stringify({ error: behaviour.znsError, message: 'Template not approved' }));
          return;
        }
        response.end(JSON.stringify({ error: 0, message: 'Success', data: { msg_id: 'msg-123', sent_time: '1', quota: { dailyQuota: 100, remainingQuota: 99 } } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 180_000);
  afterAll(async () => {
    server?.close();
    await h?.close();
  }, 60_000);
  beforeEach(async () => {
    seen.length = 0;
    refreshCounter = 0;
    Object.assign(behaviour, { znsError: 0, znsFailFirstWithInvalidToken: false, refreshFails: false, refreshDelayMs: 0 });
    await h.platformPool.query(`UPDATE connect_platform_schema.zalo_oa_config SET app_id = '', oa_id = '', otp_template_id = '', notify_template_id = '', invite_template_id = '', app_secret_cipher = NULL, refresh_token_cipher = NULL, access_token_cipher = NULL, access_token_expires_at = NULL, last_error = NULL, consecutive_failures = 0`);
  });

  const service = () => new ZaloOaService(h.platform, ConnectSecrets.fromSecret(SECRET), new ZaloOaClient({ znsUrl: `${base}/zns`, oauthUrl: `${base}/oauth` }));
  const configure = (zalo: ZaloOaService) => zalo.save({ appId: '1234567890', oaId: '9876', otpTemplateId: 'tpl-otp', otpParamName: 'otp', appSecret: 'APP-SECRET-THAT', refreshToken: 'REFRESH-0' }, '00000000-0000-0000-0000-000000000001');

  it('lưu cấu hình: bí mật mã hoá ở DB, API chỉ trả trạng thái, không bao giờ trả bí mật', async () => {
    const zalo = service();
    const status = await configure(zalo);
    expect(status).toMatchObject({ configured: true, hasAppSecret: true, hasRefreshToken: true, appId: '1234567890', oaId: '9876', otpTemplateId: 'tpl-otp', encryptionReady: true });
    const json = JSON.stringify(status);
    for (const secret of ['APP-SECRET-THAT', 'REFRESH-0']) expect(json).not.toContain(secret);
    const row = (await h.platformPool.query(`SELECT * FROM connect_platform_schema.zalo_oa_config`)).rows[0];
    expect(JSON.stringify(row)).not.toContain('APP-SECRET-THAT');
    expect(JSON.stringify(row)).not.toContain('REFRESH-0');
    expect(row.app_secret_cipher.startsWith('v1.')).toBe(true);
    // Bỏ trống ô bí mật = giữ nguyên; chưa có khoá mã hoá thì từ chối lưu bí mật.
    await zalo.save({ oaId: '5555' }, '00000000-0000-0000-0000-000000000001');
    expect((await h.platformPool.query(`SELECT app_secret_cipher FROM connect_platform_schema.zalo_oa_config`)).rows[0].app_secret_cipher).toBe(row.app_secret_cipher);
    const noKey = new ZaloOaService(h.platform, undefined, new ZaloOaClient());
    await expect(noKey.save({ appSecret: 'x' }, '00000000-0000-0000-0000-000000000001')).rejects.toMatchObject({ status: 409 });
    await expect(zalo.save({ appId: 'có dấu cách <x>' }, '00000000-0000-0000-0000-000000000001')).rejects.toMatchObject({ status: 400 });
  });

  it('làm mới token: gọi đúng địa chỉ/tiêu đề, lưu token mới (refresh token xoay vòng) ở dạng mã hoá, không log token', async () => {
    const zalo = service();
    await configure(zalo);
    const logs: string[] = [];
    const spies = (['log', 'warn', 'error'] as const).map((level) => jest.spyOn(console, level).mockImplementation((...args: unknown[]) => void logs.push(args.join(' '))));
    const token = await zalo.refreshNow(true);
    spies.forEach((spy) => spy.mockRestore());
    expect(token).toBe('access-1');
    const call = seen.find((s) => s.url === '/oauth');
    expect(call?.headers['secret_key']).toBe('APP-SECRET-THAT');
    expect(new URLSearchParams(call?.body).get('refresh_token')).toBe('REFRESH-0');
    expect(new URLSearchParams(call?.body).get('grant_type')).toBe('refresh_token');
    expect(new URLSearchParams(call?.body).get('app_id')).toBe('1234567890');
    const row = (await h.platformPool.query(`SELECT * FROM connect_platform_schema.zalo_oa_config`)).rows[0];
    expect(JSON.stringify(row)).not.toMatch(/access-1|refresh-1/);
    const secrets = ConnectSecrets.fromSecret(SECRET);
    expect(secrets.decrypt(row.refresh_token_cipher, 'zalo.refresh_token')).toBe('refresh-1');
    expect(secrets.decrypt(row.access_token_cipher, 'zalo.access_token')).toBe('access-1');
    const status = await zalo.status();
    expect(status.accessTokenValid).toBe(true);
    expect(JSON.stringify(status)).not.toMatch(/access-1|refresh-1/);
    expect(logs.join('\n')).not.toMatch(/access-1|refresh-1|APP-SECRET-THAT|REFRESH-0/);
    // Còn hạn thì không gọi lại.
    seen.length = 0;
    expect(await zalo.accessToken()).toBe('access-1');
    expect(seen).toHaveLength(0);
  });

  it('nhiều replica làm mới cùng lúc: khoá dòng nên chỉ MỘT lần gọi Zalo (refresh token dùng một lần)', async () => {
    const a = service();
    const b = service();
    await configure(a);
    behaviour.refreshDelayMs = 150;
    const tokens = await Promise.all([a.accessToken(), b.accessToken(), a.accessToken(), b.accessToken()]);
    expect(new Set(tokens)).toEqual(new Set(['access-1']));
    expect(seen.filter((s) => s.url === '/oauth')).toHaveLength(1);
  });

  it('làm mới lỗi: ghi trạng thái lỗi (không kèm bí mật), tăng bộ đếm, báo cảnh báo', async () => {
    const zalo = service();
    await configure(zalo);
    behaviour.refreshFails = true;
    await expect(zalo.refreshNow(true)).rejects.toBeInstanceOf(ZaloApiError);
    await expect(zalo.refreshNow(true)).rejects.toBeInstanceOf(ZaloApiError);
    const status = await zalo.status();
    expect(status.lastError).toMatch(/Zalo không làm mới được token/);
    expect(status.lastErrorAt).not.toBeNull();
    expect(status.consecutiveFailures).toBe(2);
    expect(JSON.stringify(status)).not.toMatch(/REFRESH-0|APP-SECRET/);
  });

  it('gửi ZNS: đúng địa chỉ, tiêu đề access_token, số 84..., mẫu và tham số mã; token hết hạn thì tự làm mới và gửi lại một lần', async () => {
    const zalo = service();
    await configure(zalo);
    behaviour.znsFailFirstWithInvalidToken = true;
    const provider = new ZaloZnsOtpProvider(zalo);
    const sent = await provider.send({ requestId: 'req-1', tenantId: 't', tenantName: 'Công ty A', phoneE164: '+84901234567', code: '654321', ttlSeconds: 300 });
    expect(sent.messageId).toBe('msg-123');
    const zns = seen.filter((s) => s.url === '/zns');
    expect(zns).toHaveLength(2);
    expect(zns[0].headers['access_token']).toBe('access-1');
    expect(zns[1].headers['access_token']).toBe('access-2');
    expect(JSON.parse(zns[1].body)).toEqual({ phone: '84901234567', template_id: 'tpl-otp', template_data: { otp: '654321' }, tracking_id: 'req-1' });
  });

  it('Zalo từ chối (mẫu chưa duyệt): lỗi có mã, nhật ký lỗi không chứa số điện thoại hay mã OTP', async () => {
    const zalo = service();
    await configure(zalo);
    behaviour.znsError = -124;
    const provider = new ZaloZnsOtpProvider(zalo);
    await expect(provider.send({ requestId: 'req-2', tenantId: 't', tenantName: 'A', phoneE164: '+84901234567', code: '111222', ttlSeconds: 300 })).rejects.toMatchObject({ code: 'zalo_-124' });
    const status = await zalo.status();
    expect(JSON.stringify(status)).not.toMatch(/84901234567|111222/);
  });

  it('gửi thử từ Super admin dùng đúng đường gửi; chưa cấu hình thì không gửi', async () => {
    const zalo = service();
    expect(await zalo.configured()).toBe(false);
    await configure(zalo);
    expect(await zalo.configured()).toBe(true);
    await zalo.sendTest('+84912345678');
    const last = seen.filter((s) => s.url === '/zns').at(-1);
    expect(JSON.parse(last?.body ?? '{}').phone).toBe('84912345678');
  });

  it('tin "Bạn có tin nhắn mới" và lời mời: dùng mẫu riêng, tham số đúng, chỉ gửi khi đã nhập mẫu', async () => {
    const zalo = service();
    await configure(zalo);
    expect(await zalo.noticeReady('notify')).toBe(false);
    expect(await zalo.noticeReady('invite')).toBe(false);
    await expect(zalo.sendNewMessageNotice({ phoneE164: '+84901234567', businessName: 'Công ty A', trackingId: 't1' })).rejects.toMatchObject({ status: 409 });
    await zalo.save({ notifyTemplateId: 'tpl-new', notifyParamName: 'doanh_nghiep', inviteTemplateId: 'tpl-invite', inviteNameParam: 'ten', inviteLinkParam: 'duong_dan' }, '00000000-0000-0000-0000-000000000001');
    expect(await zalo.noticeReady('notify')).toBe(true);
    await zalo.sendNewMessageNotice({ phoneE164: '+84901234567', businessName: 'Công ty A', trackingId: 't2' });
    const notice = JSON.parse(seen.filter((x) => x.url === '/zns').at(-1)?.body ?? '{}');
    expect(notice).toMatchObject({ phone: '84901234567', template_id: 'tpl-new', template_data: { doanh_nghiep: 'Công ty A' } });
    // "Có tin nhắn mới" không kèm nội dung tin.
    expect(JSON.stringify(notice)).not.toMatch(/nội dung|excerpt/i);
    await zalo.sendInvite({ phoneE164: '+84901234567', name: 'Chị Lan', link: 'https://connect.svndts.com/cty-a/moi/abc', trackingId: 't3' });
    expect(JSON.parse(seen.filter((x) => x.url === '/zns').at(-1)?.body ?? '{}')).toMatchObject({ template_id: 'tpl-invite', template_data: { ten: 'Chị Lan', duong_dan: 'https://connect.svndts.com/cty-a/moi/abc' } });
    // Tên tham số sai bị từ chối.
    await expect(zalo.save({ inviteLinkParam: 'có dấu cách' }, '00000000-0000-0000-0000-000000000001')).rejects.toMatchObject({ status: 400 });
  });
});
