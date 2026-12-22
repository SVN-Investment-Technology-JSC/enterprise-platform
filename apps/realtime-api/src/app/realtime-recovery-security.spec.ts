import { createServer, type IncomingMessage } from 'node:http';
import { Server } from 'socket.io';
import { RealtimeOriginPolicy } from './realtime.gateway';
import { deviceBearer, secureRealtimeRecovery } from './realtime-recovery-security';

type Done = (error: string | null | undefined, success: boolean) => void;

function setup(options: { deviceOk?: boolean; deviceSupported?: boolean; customers?: boolean } = {}) {
  const server = new Server(createServer(), { transports: ['websocket'] });
  const authenticate = jest.fn(async (cookie: string | undefined) => {
    if (cookie !== 'ep_access=ok') throw new Error('no session');
    return { kind: 'tenant-user', userId: 'u', tenantId: 't', sessionId: 's' } as never;
  });
  const authenticateDevice = jest.fn(async () => {
    if (options.deviceOk === false) throw new Error('revoked');
    return { deviceId: 'd', tenantId: 't', userId: 'u' };
  });
  const metrics = { authFailed: jest.fn() };
  secureRealtimeRecovery(
    server,
    options.deviceSupported === false ? { authenticate } : { authenticate, authenticateDevice },
    new RealtimeOriginPolicy(['https://erp.example']),
    metrics,
    null,
    options.customers ? { fromCookie: (cookie: string | undefined) => cookie === 'ep_connect=ok' } : null,
  );
  const allow = (headers: Record<string, string>) =>
    new Promise<{ error: string | null | undefined; success: boolean }>((resolve) => {
      const request = { headers } as unknown as IncomingMessage;
      (server.engine.opts.allowRequest as (r: IncomingMessage, done: Done) => void)(request, (error, success) => resolve({ error, success }));
    });
  return { allow, authenticate, authenticateDevice, metrics, close: () => server.close() };
}

const TOKEN = 'k'.repeat(43);

describe('allowRequest của realtime: web và trợ lý máy tính', () => {
  it('trình duyệt: cần Origin được phép và cookie phiên hợp lệ (như cũ)', async () => {
    const { allow, metrics } = setup();
    expect(await allow({ origin: 'https://erp.example', cookie: 'ep_access=ok' })).toEqual({ error: null, success: true });
    expect((await allow({ origin: 'https://evil.example', cookie: 'ep_access=ok' })).success).toBe(false);
    expect((await allow({ origin: 'https://erp.example', cookie: 'ep_access=bad' })).success).toBe(false);
    // Không Origin, không cookie, không khoá thiết bị: từ chối.
    expect((await allow({})).success).toBe(false);
    expect(metrics.authFailed).toHaveBeenCalledTimes(3);
  });

  it('trợ lý máy tính: không Origin, không cookie, chỉ khoá thiết bị còn hiệu lực trong Authorization', async () => {
    const { allow, authenticateDevice } = setup();
    expect(await allow({ authorization: `Bearer ${TOKEN}` })).toEqual({ error: null, success: true });
    expect(authenticateDevice).toHaveBeenCalledWith(TOKEN);
  });

  it('khoá thiết bị đã gỡ/sai thì từ chối; khoá quá ngắn không được coi là khoá; có cookie thì đi đường trình duyệt', async () => {
    const revoked = setup({ deviceOk: false });
    expect((await revoked.allow({ authorization: `Bearer ${TOKEN}` })).success).toBe(false);
    expect(revoked.metrics.authFailed).toHaveBeenCalledWith('session');

    const { allow, authenticateDevice } = setup();
    expect((await allow({ authorization: 'Bearer ngan' })).success).toBe(false);
    expect((await allow({ authorization: `Bearer ${TOKEN}`, cookie: 'ep_access=bad', origin: 'https://erp.example' })).success).toBe(false);
    expect(authenticateDevice).not.toHaveBeenCalled();
  });

  it('máy chủ xác thực không hỗ trợ khoá thiết bị thì từ chối trợ lý', async () => {
    const { allow } = setup({ deviceSupported: false });
    expect((await allow({ authorization: `Bearer ${TOKEN}` })).success).toBe(false);
  });

  it('deviceBearer chỉ nhận Bearer đủ dài', () => {
    expect(deviceBearer({ headers: { authorization: `Bearer ${TOKEN}` } })).toBe(TOKEN);
    expect(deviceBearer({ headers: { authorization: `Basic ${TOKEN}` } })).toBeUndefined();
    expect(deviceBearer({ headers: {} })).toBeUndefined();
    expect(deviceBearer({ headers: { authorization: `Bearer ${'x'.repeat(250)}` } })).toBeUndefined();
  });

  it('khách SVN Connect: trình duyệt cần Origin đúng + cookie ep_connect hợp lệ; app (không Origin, không cookie) cho qua để gateway kiểm thẻ auth.token', async () => {
    const { allow } = setup({ customers: true });
    expect(await allow({ origin: 'https://erp.example', cookie: 'ep_connect=ok' })).toEqual({ error: null, success: true });
    expect((await allow({ origin: 'https://evil.example', cookie: 'ep_connect=ok' })).success).toBe(false);
    expect((await allow({ origin: 'https://erp.example', cookie: 'ep_connect=bad' })).success).toBe(false);
    expect(await allow({})).toEqual({ error: null, success: true });
    // Có cookie mà không Origin (không phải app): vẫn phải qua kiểm Origin.
    expect((await allow({ cookie: 'ep_connect=ok' })).success).toBe(false);
    // Không bật Connect: như cũ.
    expect((await setup().allow({})).success).toBe(false);
  });
});
