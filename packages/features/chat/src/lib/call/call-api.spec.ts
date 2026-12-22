import { callApi } from './call-api';

const mockAuthFetch = jest.fn();
const mockRequestRealtime = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  requestRealtime: (...args: unknown[]) => mockRequestRealtime(...args),
}));

const response = (ok: boolean, status: number, body?: unknown) => ({ ok, status, json: async () => body }) as Response;
const call = { callId: 'c1', conversationId: 'v1', participants: [{ userId: 'u', status: 'invited' }] };

describe('callApi.ringing', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('gọi đúng đường dẫn và trả danh sách cuộc đang chuông (ringOn vắng = all)', async () => {
    mockAuthFetch.mockResolvedValue(response(true, 200, { items: [{ call, ringTimeoutMs: 20_000 }, { call, ringTimeoutMs: 9_000, ringOn: 'desktop' }] }));
    const items = await callApi.ringing();
    expect(mockAuthFetch.mock.calls[0][0]).toBe('/api/realtime/v1/calls/ringing');
    expect(items).toEqual([
      { call, ringTimeoutMs: 20_000, ringOn: 'all' },
      { call, ringTimeoutMs: 9_000, ringOn: 'desktop' },
    ]);
  });

  it('404 và mọi lỗi khác: trả rỗng, không ném', async () => {
    mockAuthFetch.mockResolvedValue(response(false, 404, { message: 'not found' }));
    await expect(callApi.ringing()).resolves.toEqual([]);
    mockAuthFetch.mockResolvedValue(response(false, 500));
    await expect(callApi.ringing()).resolves.toEqual([]);
    mockAuthFetch.mockRejectedValue(new Error('mạng'));
    await expect(callApi.ringing()).resolves.toEqual([]);
  });

  it('bỏ mục sai dạng, thân sai dạng', async () => {
    mockAuthFetch.mockResolvedValue(response(true, 200, { items: [null, { call: {}, ringTimeoutMs: 1 }, { call, ringTimeoutMs: 'x' }, { call, ringTimeoutMs: 15_000 }] }));
    await expect(callApi.ringing()).resolves.toEqual([{ call, ringTimeoutMs: 15_000, ringOn: 'all' }]);
    mockAuthFetch.mockResolvedValue(response(true, 200, { unexpected: true }));
    await expect(callApi.ringing()).resolves.toEqual([]);
  });
});

describe('callApi: thao tác REST (nhận một lượt, từ chối, nhịp tim, rời khi đóng trang)', () => {
  const token = { url: 'wss://lk', token: 'jwt', roomName: 'r', identity: 'u', isHost: false };
  beforeEach(() => {
    mockAuthFetch.mockReset();
    mockRequestRealtime.mockReset();
  });

  it('acceptWithToken: POST đúng đường, trả ack + thẻ; lỗi nghiệp vụ thành ack lỗi; 404 = máy chủ cũ (null)', async () => {
    mockAuthFetch.mockResolvedValueOnce(response(true, 200, { ok: true, call, token }));
    await expect(callApi.acceptWithToken!('c1')).resolves.toEqual({ ack: { ok: true, call }, token });
    expect(mockAuthFetch.mock.calls[0][0]).toBe('/api/realtime/v1/calls/c1/accept');
    expect(mockAuthFetch.mock.calls[0][1]).toMatchObject({ method: 'POST' });
    mockAuthFetch.mockResolvedValueOnce(response(true, 200, { ok: false, error: 'ended', message: 'Cuộc gọi đã kết thúc.' }));
    await expect(callApi.acceptWithToken!('c1')).resolves.toEqual({ ack: { ok: false, error: 'ended', message: 'Cuộc gọi đã kết thúc.' } });
    mockAuthFetch.mockResolvedValueOnce(response(false, 404));
    await expect(callApi.acceptWithToken!('c1')).resolves.toBeNull();
    mockAuthFetch.mockRejectedValueOnce(new Error('mạng'));
    await expect(callApi.acceptWithToken!('c1')).resolves.toMatchObject({ ack: { ok: false, error: 'unavailable' } });
    // Thân thiếu thẻ: không tin.
    mockAuthFetch.mockResolvedValueOnce(response(true, 200, { ok: true, call }));
    await expect(callApi.acceptWithToken!('c1')).resolves.toMatchObject({ ack: { ok: false, error: 'unavailable' } });
  });

  it('decline: REST trước (không cần socket); máy chủ cũ hoặc mất mạng thì socket', async () => {
    mockAuthFetch.mockResolvedValueOnce(response(true, 200, { ok: true }));
    await expect(callApi.decline('c1')).resolves.toMatchObject({ ok: true });
    expect(mockRequestRealtime).not.toHaveBeenCalled();
    mockAuthFetch.mockResolvedValueOnce(response(false, 404));
    mockRequestRealtime.mockResolvedValueOnce({ ok: true, call });
    await expect(callApi.decline('c1')).resolves.toEqual({ ok: true, call });
    expect(mockRequestRealtime).toHaveBeenCalledWith('call.decline', { callId: 'c1' });
  });

  it('heartbeat: socket trước; socket chưa nối thì REST', async () => {
    mockRequestRealtime.mockResolvedValueOnce({ ok: true, call });
    await expect(callApi.heartbeat('c1')).resolves.toEqual({ ok: true, call });
    expect(mockAuthFetch).not.toHaveBeenCalled();
    mockRequestRealtime.mockRejectedValueOnce(new Error('Chưa kết nối máy chủ.'));
    mockAuthFetch.mockResolvedValueOnce(response(true, 200, { ok: true, call }));
    await expect(callApi.heartbeat('c1')).resolves.toEqual({ ok: true, call });
    expect(mockAuthFetch.mock.calls[0][0]).toBe('/api/realtime/v1/calls/c1/heartbeat');
  });

  it('endOnUnload: gửi beacon tới đường rời của cuộc gọi', () => {
    const sendBeacon = jest.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { value: sendBeacon, configurable: true });
    callApi.endOnUnload!('c1');
    expect(sendBeacon).toHaveBeenCalledWith('/api/realtime/v1/calls/c1/end', expect.any(Blob));
  });
});

describe('callApi: đã nhận ở thiết bị khác (409 answered_elsewhere)', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('acceptWithToken: 409 là lỗi nghiệp vụ có mã (không phải "mất mạng"), không có thẻ', async () => {
    mockAuthFetch.mockResolvedValue(response(false, 409, { ok: false, error: 'answered_elsewhere', message: 'Bạn đã nhận cuộc gọi này trên thiết bị khác.' }));
    await expect(callApi.acceptWithToken?.('c1')).resolves.toEqual({
      ack: { ok: false, error: 'answered_elsewhere', message: 'Bạn đã nhận cuộc gọi này trên thiết bị khác.' },
    });
  });

  it('token: 409 ném lỗi kèm mã trạng thái và mã lỗi để bộ điều khiển không thử lại / không gửi end', async () => {
    mockAuthFetch.mockResolvedValue(response(false, 409, { statusCode: 409, code: 'answered_elsewhere', message: 'Bạn đã nhận cuộc gọi này trên thiết bị khác.' }));
    await expect(callApi.token('c1')).rejects.toMatchObject({ status: 409, code: 'answered_elsewhere', message: 'Bạn đã nhận cuộc gọi này trên thiết bị khác.' });
  });
});
