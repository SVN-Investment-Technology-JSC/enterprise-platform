import { TokenVerifier } from 'livekit-server-sdk';
import { RealtimeCallsController } from './realtime-calls.controller';

const ENV = { LIVEKIT_URL: 'wss://call.example.vn', LIVEKIT_API_KEY: 'khoa-api', LIVEKIT_API_SECRET: 'bi-mat-rat-dai-de-ky-hmac-256-bit-xxxxxxxx' };
const principal = { tenantId: 't1', userId: 'u1', displayName: 'Nguyễn An', email: 'an@x.vn' };
const request = { headers: { cookie: 'ep_access=abc' } } as never;
const CALL = '11111111-1111-4111-8111-111111111111';

describe('RealtimeCallsController', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  const controller = (calls: Record<string, unknown>, authenticate = jest.fn().mockResolvedValue(principal)) =>
    new RealtimeCallsController({ authenticate } as never, calls as never);

  it('phiên hết hạn thì 401, cả cấu hình lẫn thẻ', async () => {
    const c = controller({ settings: { enabled: true, maxParticipants: 50 } }, jest.fn().mockRejectedValue(new Error('x')));
    await expect(c.config(request)).rejects.toMatchObject({ status: 401 });
    await expect(c.token(request, CALL)).rejects.toMatchObject({ status: 401 });
  });

  it('calls/ringing: phiên hết hạn thì 401; có phiên thì trả cuộc đang đổ chuông của chính người gọi API (không nhận id từ client)', async () => {
    const out = { items: [{ call: { callId: CALL }, ringTimeoutMs: 30_000, ringOn: 'all' }] };
    const ringing = jest.fn().mockResolvedValue(out);
    await expect(controller({ ringing }, jest.fn().mockRejectedValue(new Error('x'))).ringing(request)).rejects.toMatchObject({ status: 401 });
    expect(ringing).not.toHaveBeenCalled();
    expect(await controller({ ringing }).ringing(request)).toBe(out);
    expect(ringing).toHaveBeenCalledWith(principal);
  });

  it('calls/test-ring: 401 khi hết phiên; thành công trả hẹn giờ; dồn thì 429; tắt tính năng thì 503; luôn dùng người gọi API từ phiên', async () => {
    const testRing = jest.fn().mockReturnValueOnce({ ok: true, delayMs: 10_000 }).mockReturnValueOnce({ ok: false, error: 'too_soon' }).mockReturnValueOnce({ ok: false, error: 'unavailable' });
    await expect(controller({ testRing }, jest.fn().mockRejectedValue(new Error('x'))).testRing(request)).rejects.toMatchObject({ status: 401 });
    expect(testRing).not.toHaveBeenCalled();
    const c = controller({ testRing });
    expect(await c.testRing(request)).toEqual({ scheduled: true, delayMs: 10_000 });
    expect(testRing).toHaveBeenCalledWith(principal);
    await expect(c.testRing(request)).rejects.toMatchObject({ status: 429 });
    await expect(c.testRing(request)).rejects.toMatchObject({ status: 503 });
  });

  it('chưa cấu hình LiveKit thì 503; chưa tham gia cuộc gọi thì 403; cuộc đã hết thì 404', async () => {
    const authorize = jest.fn();
    const c = controller({ authorizeToken: authorize });
    Object.assign(process.env, { LIVEKIT_URL: '', LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '' });
    await expect(c.token(request, CALL)).rejects.toMatchObject({ status: 503 });
    Object.assign(process.env, ENV);
    authorize.mockResolvedValueOnce({ ok: false, error: 'forbidden', message: 'Bạn chưa tham gia cuộc gọi này.' });
    await expect(c.token(request, CALL)).rejects.toMatchObject({ status: 403 });
    authorize.mockResolvedValueOnce({ ok: false, error: 'ended', message: 'Cuộc gọi đã kết thúc.' });
    await expect(c.token(request, CALL)).rejects.toMatchObject({ status: 404 });
  });

  it('cấp thẻ cho người đang tham gia: phòng theo công ty + cuộc gọi, định danh là userId, cờ chủ phòng theo cuộc gọi', async () => {
    Object.assign(process.env, ENV);
    const authorize = jest.fn().mockResolvedValue({ ok: true, call: { callId: CALL }, roomName: 'bo-qua', isHost: true });
    const response = await controller({ authorizeToken: authorize }).token(request, CALL);
    expect(authorize).toHaveBeenCalledWith(principal, CALL);
    expect(response).toMatchObject({ url: 'wss://call.example.vn', roomName: `ep-t1-${CALL}`, identity: 'u1', isHost: true });
    const claims = await new TokenVerifier(ENV.LIVEKIT_API_KEY, ENV.LIVEKIT_API_SECRET).verify(response.token);
    expect(claims.video?.room).toBe(`ep-t1-${CALL}`);
    expect(claims.sub).toBe('u1');
  });
});
