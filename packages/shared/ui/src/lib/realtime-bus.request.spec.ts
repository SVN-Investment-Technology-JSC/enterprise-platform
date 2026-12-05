import { registerRealtimeRequester, requestRealtime } from './realtime-bus';

describe('requestRealtime', () => {
  afterEach(() => registerRealtimeRequester(undefined));

  it('không có socket thì từ chối ngay', async () => {
    await expect(requestRealtime('call.invite', {})).rejects.toThrow('Chưa kết nối');
  });

  it('chuyển sự kiện, dữ liệu và thời hạn cho socket rồi trả đúng câu trả lời', async () => {
    const requester = jest.fn().mockResolvedValue({ ok: true });
    registerRealtimeRequester(requester);
    await expect(requestRealtime('call.invite', { a: 1 }, 5_000)).resolves.toEqual({ ok: true });
    expect(requester).toHaveBeenCalledWith('call.invite', { a: 1 }, 5_000);
    await requestRealtime('call.end', {});
    expect(requester).toHaveBeenLastCalledWith('call.end', {}, 8_000);
  });
});
