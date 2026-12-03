import { applyAssistantPushRule, isWebPushHandledByAssistant } from './assistant-push-guard';

describe('tránh báo trùng: Web Push khi máy có trợ lý của chính người dùng', () => {
  const originalFetch = globalThis.fetch;
  let unsubscribe: jest.Mock;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    window.localStorage.clear();
    document.cookie = 'ep_csrf=csrf-1; path=/';
    unsubscribe = jest.fn(async () => true);
    fetchMock = jest.fn(async () => ({ ok: true, status: 204 }) as Response);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: jest.fn(async () => ({
          pushManager: { getSubscription: jest.fn(async () => ({ endpoint: 'https://push.example/abc', unsubscribe })) },
        })),
      },
    });
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  });

  it('mine: ghi cờ theo người dùng, xoá đăng ký phía máy chủ rồi huỷ ở trình duyệt', async () => {
    window.localStorage.setItem('ep-push-owner', 'u1');
    await applyAssistantPushRule('u1', 'mine');
    expect(isWebPushHandledByAssistant('u1')).toBe(true);
    expect(isWebPushHandledByAssistant('u2')).toBe(false);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/platform/v1/push/subscription');
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(String(init.body))).toEqual({ endpoint: 'https://push.example/abc' });
    expect(new Headers(init.headers).get('x-csrf-token')).toBe('csrf-1');
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('ep-push-owner')).toBeNull();
  });

  it.each(['other', 'gone', 'none'] as const)('%s: bỏ cờ để Web Push đăng ký lại như cũ, không huỷ gì', async (status) => {
    await applyAssistantPushRule('u1', 'mine');
    fetchMock.mockClear();
    unsubscribe.mockClear();
    await applyAssistantPushRule('u1', status);
    expect(isWebPushHandledByAssistant('u1')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it('trình duyệt không có service worker: không lỗi', async () => {
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
    await expect(applyAssistantPushRule('u1', 'mine')).resolves.toBeUndefined();
    expect(isWebPushHandledByAssistant('u1')).toBe(true);
  });
});
