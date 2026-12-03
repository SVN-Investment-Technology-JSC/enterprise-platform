/** @jest-environment jsdom */
import { syncPushSubscription } from './push-client';

describe('Web Push chat khi máy có Trợ lý desktop ERP', () => {
  const originalFetch = globalThis.fetch;
  let subscribe: jest.Mock;
  let register: jest.Mock;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    window.localStorage.clear();
    subscribe = jest.fn(async () => ({ toJSON: () => ({ endpoint: 'https://push.example/1', keys: { p256dh: 'a', auth: 'b' } }) }));
    register = jest.fn(async () => undefined);
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: class PushManager {} });
    Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'granted' } });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { register, ready: Promise.resolve({ pushManager: { getSubscription: async () => null, subscribe } }) },
    });
    fetchMock = jest.fn(async (url: string) =>
      String(url).endsWith('/config')
        ? ({ ok: true, status: 200, json: async () => ({ enabled: true, publicKey: 'AQAB' }) } as Response)
        : ({ ok: true, status: 204 } as Response),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  });

  it('trợ lý trên máy này là của người dùng (cờ bật): KHÔNG đăng ký Web Push, không gọi máy chủ', async () => {
    window.localStorage.setItem('ep-desktop-assistant-push-off:u1', '1');
    await expect(syncPushSubscription('u1')).resolves.toBe('off');
    expect(register).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('cờ đã bỏ (đổi tài khoản, gỡ trợ lý) hoặc của người khác: đăng ký như cũ', async () => {
    window.localStorage.setItem('ep-desktop-assistant-push-off:u2', '1');
    await expect(syncPushSubscription('u1')).resolves.toBe('active');
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith('/subscription') && (init as RequestInit).method === 'PUT')).toBe(true);
  });
});
