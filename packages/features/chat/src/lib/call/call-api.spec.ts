import { callApi } from './call-api';

const mockAuthFetch = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: (...args: unknown[]) => mockAuthFetch(...args), requestRealtime: jest.fn() }));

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
