import type { Request } from 'express';
import type { RealtimeCalls } from './realtime-calls';
import type { RealtimeConnect } from './realtime-connect';
import { RealtimeConnectPartnerCallsController } from './realtime-connect-partner-calls.controller';
import type { RealtimeAuthClient } from './realtime-runtime';
import { RealtimeOriginPolicy } from './realtime.gateway';

/**
 * REST cuộc gọi PHÍA KHÁCH qua cầu nối tài khoản ERP (`/api/realtime/v1/connect-partner/<mã-dn>/calls`): phiên ERP của chính người dùng, doanh nghiệp theo liên kết do api
 * nội bộ trả (không theo client), khách dựng ở máy chủ.
 */

const A = '0a0a0a0a-0000-4000-8000-00000000000a';
const B = '0b0b0b0b-0000-4000-8000-00000000000b';
const CUSTOMER = 'cccccccc-0000-4000-8000-00000000000c';
const USER = '11111111-0000-4000-8000-000000000001';

function setup(rooms = [{ tenantId: B, tenantCode: 'cty-b', customerId: CUSTOMER }]) {
  const partnerRooms = jest.fn(async () => rooms);
  const connect = {
    // Thẻ khách cx1 không bao giờ được dùng ở đây.
    claimsFrom: jest.fn(() => ({ tenantId: B, accountId: CUSTOMER, sessionId: 's', expiresAt: Date.now() + 60_000 })),
    directory: { sessionAlive: async () => 'alive', partnerRooms },
  } as unknown as RealtimeConnect;
  const auth: RealtimeAuthClient = {
    authenticate: jest.fn(async (cookie: string | undefined) => {
      if (!cookie?.includes('ep_access=good')) throw new Error('401');
      return { kind: 'tenant-user', tenantId: A, tenantSlug: 'cty-a', membershipId: 'm', userId: USER, sessionId: 'sess-1', email: 'a@a', displayName: 'An', roles: [], permissions: [] };
    }) as RealtimeAuthClient['authenticate'],
  };
  const calls = {
    connectEnabled: true,
    customerDecline: jest.fn(async () => ({ ok: true, call: {} })),
    customerRinging: jest.fn(async () => ({ items: [] })),
    lifecycle: () => undefined,
  } as unknown as RealtimeCalls;
  const controller = new RealtimeConnectPartnerCallsController(auth, calls, connect, null, new RealtimeOriginPolicy(['https://erp.svndts.com']));
  return { controller, calls, partnerRooms, connect };
}

const req = (headers: Record<string, string>, tenantCode = 'cty-b'): Request => ({ headers, params: { tenantCode } }) as unknown as Request;

describe('RealtimeConnectPartnerCallsController (tài khoản ERP là khách của doanh nghiệp khác)', () => {
  it('khách dựng ở máy chủ từ liên kết: doanh nghiệp B + mã khách của mình ở B; mỗi phiên ERP là một thiết bị', async () => {
    const { controller, calls } = setup();
    await expect(controller.decline(req({ cookie: 'ep_access=good', origin: 'https://erp.svndts.com' }), 'call-1')).resolves.toEqual({ ok: true });
    expect(calls.customerDecline).toHaveBeenCalledWith({ tenantId: B, customerId: CUSTOMER, sessionId: 'erp:sess-1' }, { callId: 'call-1' }, expect.anything(), 'rest');
  });

  it('không có phiên ERP: 401 kể cả khi cầm thẻ khách cx1 hợp lệ (Bearer hoặc cookie ep_connect)', async () => {
    const { controller, connect } = setup();
    await expect(controller.ringing(req({ authorization: 'Bearer good' }))).rejects.toMatchObject({ status: 401 });
    await expect(controller.ringing(req({ cookie: 'ep_connect=good' }))).rejects.toMatchObject({ status: 401 });
    expect(connect.claimsFrom).not.toHaveBeenCalled();
  });

  it('doanh nghiệp mình không là khách, mã sai dạng, hay chính công ty mình: 404', async () => {
    await expect(setup().controller.ringing(req({ cookie: 'ep_access=good' }, 'cty-c'))).rejects.toMatchObject({ status: 404 });
    await expect(setup().controller.ringing(req({ cookie: 'ep_access=good' }, '../x'))).rejects.toMatchObject({ status: 404 });
    await expect(setup([]).controller.ringing(req({ cookie: 'ep_access=good' }))).rejects.toMatchObject({ status: 404 });
    await expect(setup([{ tenantId: A, tenantCode: 'cty-b', customerId: CUSTOMER }]).controller.ringing(req({ cookie: 'ep_access=good' }))).rejects.toMatchObject({ status: 404 });
  });

  it('Origin lạ: 403; app không gửi Origin: được', async () => {
    const { controller } = setup();
    await expect(controller.decline(req({ cookie: 'ep_access=good', origin: 'https://evil.example' }), 'c')).rejects.toMatchObject({ status: 403 });
    await expect(controller.decline(req({ cookie: 'ep_access=good' }), 'c')).resolves.toEqual({ ok: true });
  });

  it('nhớ danh sách phòng khách ngắn hạn (nhịp tim không hỏi api mỗi lần); danh sách rỗng thì không nhớ', async () => {
    const { controller, partnerRooms } = setup();
    await controller.ringing(req({ cookie: 'ep_access=good' }));
    await controller.ringing(req({ cookie: 'ep_access=good' }));
    expect(partnerRooms).toHaveBeenCalledTimes(1);
    expect(partnerRooms).toHaveBeenCalledWith(A, USER);
    const empty = setup([]);
    await empty.controller.ringing(req({ cookie: 'ep_access=good' })).catch(() => undefined);
    await empty.controller.ringing(req({ cookie: 'ep_access=good' })).catch(() => undefined);
    expect(empty.partnerRooms).toHaveBeenCalledTimes(2);
  });

  it('LiveKit: địa chỉ của ERP (không dùng CONNECT_LIVEKIT_URL của cổng khách)', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { LIVEKIT_URL: 'wss://erp.svndts.com/livekit', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's', CONNECT_LIVEKIT_URL: 'wss://connect.svndts.com/livekit' });
    try {
      await expect(setup().controller.config(req({ cookie: 'ep_access=good' }))).resolves.toEqual({ enabled: true, maxParticipants: 2, liveKitUrl: 'wss://erp.svndts.com/livekit' });
    } finally {
      for (const key of ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'CONNECT_LIVEKIT_URL']) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
});
