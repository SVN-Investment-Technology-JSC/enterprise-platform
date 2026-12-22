import type { Request } from 'express';
import type { RealtimeCalls } from './realtime-calls';
import type { RealtimeConnect } from './realtime-connect';
import { RealtimeConnectCallsController, connectLiveKitUrl } from './realtime-connect-calls.controller';
import { RealtimeOriginPolicy } from './realtime.gateway';

/** REST cuộc gọi của KHÁCH: thẻ cx1 (Bearer/cookie), phiên còn sống, Origin bắt buộc khi dùng cookie; lỗi nghiệp vụ HTTP 200. */

const CLAIMS = { tenantId: 't-1', accountId: 'cccccccc-0000-4000-8000-00000000000a', sessionId: 's-1', expiresAt: Date.now() + 60_000 };

function setup(session: 'alive' | 'dead' | 'unknown' = 'alive') {
  const seen: Array<{ token?: string; cookie?: string }> = [];
  const connect = {
    claimsFrom: (cookie: string | undefined, token: unknown) => {
      seen.push({ cookie, token: typeof token === 'string' ? token : undefined });
      return cookie === 'good' || token === 'good' ? CLAIMS : undefined;
    },
    directory: { sessionAlive: async () => session },
  } as unknown as RealtimeConnect;
  const calls = {
    connectEnabled: true,
    customerDecline: jest.fn(async () => ({ ok: true, call: {} })),
    customerEnd: jest.fn(async () => ({ ok: false, error: 'not_found', message: 'Cuộc gọi không còn.' })),
    customerRinging: jest.fn(async () => ({ items: [] })),
    lifecycle: () => undefined,
  } as unknown as RealtimeCalls;
  const controller = new RealtimeConnectCallsController(calls, connect, null, new RealtimeOriginPolicy(['https://connect.svndts.com']));
  return { controller, calls, seen };
}

const req = (headers: Record<string, string>): Request => ({ headers }) as unknown as Request;

describe('RealtimeConnectCallsController (khách)', () => {
  it('Bearer của app: không cần Origin; khách lấy từ thẻ, không từ thân yêu cầu', async () => {
    const { controller, calls } = setup();
    await expect(controller.decline(req({ authorization: 'Bearer good' }), 'call-1')).resolves.toEqual({ ok: true });
    expect(calls.customerDecline).toHaveBeenCalledWith({ tenantId: 't-1', customerId: CLAIMS.accountId, sessionId: 's-1' }, { callId: 'call-1' }, expect.anything(), 'rest');
  });

  it('cookie của web: ghi phải có Origin được phép; Origin lạ 403; đọc (ringing) thì không bắt Origin', async () => {
    const { controller } = setup();
    await expect(controller.decline(req({ cookie: 'ep_connect=good' }), 'c')).rejects.toMatchObject({ status: 403 });
    await expect(controller.decline(req({ cookie: 'ep_connect=good', origin: 'https://evil.example' }), 'c')).rejects.toMatchObject({ status: 403 });
    await expect(controller.decline(req({ cookie: 'ep_connect=good', origin: 'https://connect.svndts.com' }), 'c')).resolves.toEqual({ ok: true });
    await expect(controller.ringing(req({ cookie: 'ep_connect=good' }))).resolves.toEqual({ items: [] });
  });

  it('thẻ sai hoặc phiên đã thu hồi: 401 CONNECT_UNAUTHORIZED; api tạm lỗi về phiên thì vẫn cho (thẻ đã ký còn hạn)', async () => {
    await expect(setup().controller.ringing(req({ authorization: 'Bearer bad' }))).rejects.toMatchObject({ status: 401 });
    const dead = setup('dead');
    await expect(dead.controller.ringing(req({ authorization: 'Bearer good' }))).rejects.toMatchObject({ status: 401, response: expect.objectContaining({ code: 'CONNECT_UNAUTHORIZED' }) });
    await expect(setup('unknown').controller.ringing(req({ authorization: 'Bearer good' }))).resolves.toEqual({ items: [] });
  });

  it('lỗi nghiệp vụ trả HTTP 200 { ok: false }', async () => {
    const { controller } = setup();
    await expect(controller.end(req({ authorization: 'Bearer good' }), 'c')).resolves.toEqual({ ok: false, error: 'not_found', message: 'Cuộc gọi không còn.' });
  });

  it('đo đạc của khách (:id/events): khách lấy từ thẻ; cookie web phải có Origin; luôn trả không nội dung', async () => {
    const { controller, calls } = setup();
    const customerClientEvents = jest.fn(async () => undefined);
    Object.assign(calls, { customerClientEvents });
    const body = { platform: 'web', events: [{ stage: 'room_connected', at: '2026-12-22T01:00:09.000Z' }] };
    await expect(controller.events(req({ authorization: 'Bearer good' }), 'call-1', body)).resolves.toBeUndefined();
    expect(customerClientEvents).toHaveBeenCalledWith({ tenantId: 't-1', customerId: CLAIMS.accountId, sessionId: 's-1' }, 'call-1', body, expect.anything());
    await expect(controller.events(req({ cookie: 'ep_connect=good' }), 'call-1', body)).rejects.toMatchObject({ status: 403 });
    await expect(controller.events(req({ authorization: 'Bearer bad' }), 'call-1', body)).rejects.toMatchObject({ status: 401 });
    expect(customerClientEvents).toHaveBeenCalledTimes(1);
  });

  it('địa chỉ LiveKit riêng cho khách (CONNECT_LIVEKIT_URL) chỉ nhận ws/wss', () => {
    expect(connectLiveKitUrl({ CONNECT_LIVEKIT_URL: 'wss://connect.svndts.com/livekit' }, 'wss://erp/livekit')).toBe('wss://connect.svndts.com/livekit');
    expect(connectLiveKitUrl({ CONNECT_LIVEKIT_URL: 'javascript:alert(1)' }, 'wss://erp/livekit')).toBe('wss://erp/livekit');
    expect(connectLiveKitUrl({}, 'wss://erp/livekit')).toBe('wss://erp/livekit');
  });
});
