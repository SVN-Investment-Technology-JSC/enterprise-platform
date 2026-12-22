import { Readable } from 'node:stream';
import { TokenVerifier } from 'livekit-server-sdk';
import { RealtimeCallsController } from './realtime-calls.controller';
import { RealtimeOriginPolicy } from './realtime.gateway';

const ENV = { LIVEKIT_URL: 'wss://call.example.vn', LIVEKIT_API_KEY: 'khoa-api', LIVEKIT_API_SECRET: 'bi-mat-rat-dai-de-ky-hmac-256-bit-xxxxxxxx' };
const principal = { tenantId: 't1', userId: 'u1', displayName: 'Nguyễn An', email: 'an@x.vn' };
const request = { headers: { cookie: 'ep_access=abc' } } as never;
const CALL = '11111111-1111-4111-8111-111111111111';

describe('RealtimeCallsController', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  const emitted: unknown[] = [];
  const gateway = { callEmitter: () => ({ user: async (event: unknown) => void emitted.push(event) }) };
  const controller = (calls: Record<string, unknown>, authenticate = jest.fn().mockResolvedValue(principal)) =>
    new RealtimeCallsController(
      { authenticate } as never,
      { lifecycle: jest.fn(), sinceStart: () => undefined, settings: { enabled: true, maxParticipants: 50 }, ...calls } as never,
      null,
      gateway as never,
      new RealtimeOriginPolicy(['https://erp.example.vn']),
    );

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

  it('calls/config: trả cấu hình theo công ty của người gọi (trần số người đã thu hẹp theo gói) và địa chỉ LiveKit để làm nóng kết nối', async () => {
    const settingsFor = jest.fn().mockResolvedValue({ enabled: true, maxParticipants: 8 });
    Object.assign(process.env, { LIVEKIT_URL: '', LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '' });
    expect(await controller({ settingsFor }).config(request)).toEqual({ enabled: true, maxParticipants: 8 });
    expect(settingsFor).toHaveBeenCalledWith('t1');
    Object.assign(process.env, ENV);
    expect(await controller({ settingsFor }).config(request)).toEqual({ enabled: true, maxParticipants: 8, liveKitUrl: 'wss://call.example.vn' });
    settingsFor.mockResolvedValueOnce({ enabled: false, maxParticipants: 8 });
    expect(await controller({ settingsFor }).config(request)).toEqual({ enabled: false, maxParticipants: 8 });
  });

  describe('REST nhận / từ chối / rời / nhịp tim', () => {
    const state = { callId: CALL, hostId: 'u0', startedAt: '2026-12-17T00:00:00.000Z', participants: [] };

    it('accept: nhận + thẻ vào phòng trong một lượt, gọi đúng logic chung (không socket, kênh rest) và phát sự kiện qua gateway', async () => {
      Object.assign(process.env, ENV);
      const accept = jest.fn(async (_p: unknown, _socket: unknown, _raw: unknown, emit: { user: (e: unknown) => Promise<void> }) => {
        await emit.user({ event: 'call.state' });
        return { ok: true, call: state };
      });
      const lifecycle = jest.fn();
      const response = await controller({ accept, lifecycle }).accept(request, CALL);
      expect(accept).toHaveBeenCalledWith(principal, null, { callId: CALL }, expect.any(Object), 'rest');
      expect(emitted).toContainEqual({ event: 'call.state' });
      if (!response.ok) throw new Error('expected ok');
      expect(response.call).toBe(state);
      expect(response.token).toMatchObject({ url: 'wss://call.example.vn', roomName: `ep-t1-${CALL}`, identity: 'u1', isHost: false });
      const claims = await new TokenVerifier(ENV.LIVEKIT_API_KEY, ENV.LIVEKIT_API_SECRET).verify(response.token.token);
      expect(claims.video?.room).toBe(`ep-t1-${CALL}`);
      expect(lifecycle).toHaveBeenCalledWith('call.token', expect.objectContaining({ callId: CALL, userId: 'u1', via: 'accept' }));
    });

    it('accept: lỗi nghiệp vụ là HTTP 200 { ok: false }; chưa đăng nhập 401; chưa cấu hình LiveKit "not_supported"; lỗi bất ngờ "unavailable"', async () => {
      Object.assign(process.env, ENV);
      const accept = jest.fn().mockResolvedValueOnce({ ok: false, error: 'ended', message: 'Cuộc gọi đã kết thúc.' });
      expect(await controller({ accept }).accept(request, CALL)).toEqual({ ok: false, error: 'ended', message: 'Cuộc gọi đã kết thúc.' });
      await expect(controller({ accept }, jest.fn().mockRejectedValue(new Error('x'))).accept(request, CALL)).rejects.toMatchObject({ status: 401 });
      accept.mockRejectedValueOnce(new Error('valkey down'));
      expect(await controller({ accept }).accept(request, CALL)).toMatchObject({ ok: false, error: 'unavailable' });
      Object.assign(process.env, { LIVEKIT_URL: '', LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '' });
      accept.mockClear();
      expect(await controller({ accept }).accept(request, CALL)).toMatchObject({ ok: false, error: 'not_supported' });
      expect(accept).not.toHaveBeenCalled();
    });

    it('đã nhận ở thiết bị khác (answered_elsewhere): accept và token trả 409 kèm mã, KHÔNG cấp thẻ', async () => {
      Object.assign(process.env, ENV);
      const message = 'Bạn đã nhận cuộc gọi này trên thiết bị khác.';
      const accept = jest.fn().mockResolvedValue({ ok: false, error: 'answered_elsewhere', message });
      await expect(controller({ accept }).accept(request, CALL)).rejects.toMatchObject({ status: 409, response: { statusCode: 409, ok: false, error: 'answered_elsewhere', code: 'answered_elsewhere', message } });
      const authorizeToken = jest.fn().mockResolvedValue({ ok: false, error: 'answered_elsewhere', message });
      await expect(controller({ authorizeToken }).token(request, CALL)).rejects.toMatchObject({ status: 409, response: { code: 'answered_elsewhere', error: 'answered_elsewhere' } });
    });

    it('trang lạ (Origin không được phép) bị chặn 403; app không gửi Origin vẫn dùng được', async () => {
      Object.assign(process.env, ENV);
      const decline = jest.fn().mockResolvedValue({ ok: true, call: state });
      const evil = { headers: { cookie: 'ep_access=abc', origin: 'https://evil.example' } } as never;
      await expect(controller({ decline }).decline(evil, CALL)).rejects.toMatchObject({ status: 403 });
      expect(decline).not.toHaveBeenCalled();
      const ours = { headers: { cookie: 'ep_access=abc', origin: 'https://erp.example.vn' } } as never;
      expect(await controller({ decline }).decline(ours, CALL)).toEqual({ ok: true });
      expect(await controller({ decline }).decline(request, CALL)).toEqual({ ok: true });
      expect(decline).toHaveBeenCalledWith(principal, { callId: CALL }, expect.any(Object), 'rest');
    });

    it('decline / end trả { ok: true } hoặc lỗi nghiệp vụ; heartbeat trả trạng thái như socket', async () => {
      const end = jest.fn().mockResolvedValueOnce({ ok: true, call: state }).mockResolvedValueOnce({ ok: false, error: 'forbidden', message: 'Bạn không thuộc cuộc gọi này.' });
      expect(await controller({ end }).end(request, CALL)).toEqual({ ok: true });
      expect(await controller({ end }).end(request, CALL)).toEqual({ ok: false, error: 'forbidden', message: 'Bạn không thuộc cuộc gọi này.' });
      expect(end).toHaveBeenCalledWith(principal, { callId: CALL }, expect.any(Object), 'rest');
      const heartbeat = jest.fn().mockResolvedValue({ ok: true, call: state });
      expect(await controller({ heartbeat }).heartbeat(request, CALL)).toEqual({ ok: true, call: state });
      expect(heartbeat).toHaveBeenCalledWith(principal, { callId: CALL }, null, expect.any(Object));
    });
  });

  describe('calls/:id/events (đo đạc máy khách)', () => {
    const body = { platform: 'web', events: [{ stage: 'answer_tapped', at: '2026-12-22T01:00:09.000Z' }] };

    it('người dùng lấy từ phiên (không từ thân), chuyển nguyên thân JSON đã parse; chưa đăng nhập 401; Origin lạ 403', async () => {
      const clientEvents = jest.fn(async () => undefined);
      await expect(controller({ clientEvents }).events(request, CALL, body)).resolves.toBeUndefined();
      expect(clientEvents).toHaveBeenCalledWith({ tenantId: 't1', userId: 'u1' }, CALL, body, expect.any(Object));
      await expect(controller({ clientEvents }, jest.fn().mockRejectedValue(new Error('x'))).events(request, CALL, body)).rejects.toMatchObject({ status: 401 });
      const evil = { headers: { cookie: 'ep_access=abc', origin: 'https://evil.example' } } as never;
      await expect(controller({ clientEvents }).events(evil, CALL, body)).rejects.toMatchObject({ status: 403 });
      expect(clientEvents).toHaveBeenCalledTimes(1);
    });

    it('thân text/plain (sendBeacon lúc đóng trang): đọc thân gốc rồi parse; thân rác thì chuyển null (RealtimeCalls tự bỏ)', async () => {
      const clientEvents = jest.fn(async () => undefined);
      const beacon = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { cookie: 'ep_access=abc', 'content-type': 'text/plain' } });
      await controller({ clientEvents }).events(beacon as never, CALL, undefined);
      expect(clientEvents).toHaveBeenLastCalledWith({ tenantId: 't1', userId: 'u1' }, CALL, body, expect.any(Object));
      const junk = Object.assign(Readable.from([Buffer.from('không phải json')]), { headers: { cookie: 'ep_access=abc' } });
      await controller({ clientEvents }).events(junk as never, CALL, undefined);
      expect(clientEvents).toHaveBeenLastCalledWith({ tenantId: 't1', userId: 'u1' }, CALL, null, expect.any(Object));
    });
  });

  it('calls/:id/recording: cho phép thì ok; tính năng bị tắt thì 403 TENANT_FEATURE_DISABLED kèm thông báo; chưa tham gia 403; hết cuộc 404', async () => {
    const authorize = jest.fn();
    const c = controller({ authorizeRecording: authorize });
    authorize.mockResolvedValueOnce({ ok: true });
    expect(await c.recording(request, CALL)).toEqual({ ok: true });
    authorize.mockResolvedValueOnce({ ok: false, error: 'feature_disabled', message: 'Ghi âm chưa bật cho gói của bạn.' });
    await expect(c.recording(request, CALL)).rejects.toMatchObject({
      status: 403,
      response: { code: 'TENANT_FEATURE_DISABLED', featureKey: 'feature.call_recording', message: 'Ghi âm chưa bật cho gói của bạn.' },
    });
    authorize.mockResolvedValueOnce({ ok: false, error: 'forbidden', message: 'Bạn chưa tham gia cuộc gọi này.' });
    await expect(c.recording(request, CALL)).rejects.toMatchObject({ status: 403 });
    authorize.mockResolvedValueOnce({ ok: false, error: 'ended', message: 'Cuộc gọi đã kết thúc.' });
    await expect(c.recording(request, CALL)).rejects.toMatchObject({ status: 404 });
  });
});
