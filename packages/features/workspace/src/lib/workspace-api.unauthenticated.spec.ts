import { getWorkItem, setRedirectOnUnauthenticated } from './workspace-api';

describe('workspace-api: gặp 401', () => {
  const originalFetch = globalThis.fetch;
  let navigations: number;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    document.cookie = 'ep_csrf=csrf-1; path=/';
    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 401, json: async () => ({}) }) as Response) as unknown as typeof fetch;
    navigations = 0;
    // Đang ở một trang khác `/` thì `assign('/')` mới là một điều hướng thật.
    window.history.pushState({}, '', '/modules/workspace/desktop/cong-viec/x');
    // jsdom không điều hướng thật mà báo "Not implemented: navigation" qua console.error: đếm số lần cố điều hướng.
    errorSpy = jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes('Not implemented: navigation')) navigations += 1;
    });
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    errorSpy.mockRestore();
    setRedirectOnUnauthenticated(true);
  });

  it('mặc định như cũ: làm mới phiên không cứu được thì đưa về trang đăng nhập rồi ném unauthenticated', async () => {
    await expect(getWorkItem('w1')).rejects.toThrow('unauthenticated');
    expect(navigations).toBe(1);
  });

  it('cửa sổ trợ lý tắt chuyển hướng: vẫn ném unauthenticated nhưng không điều hướng', async () => {
    setRedirectOnUnauthenticated(false);
    await expect(getWorkItem('w1')).rejects.toThrow('unauthenticated');
    expect(navigations).toBe(0);
    setRedirectOnUnauthenticated(true);
    await expect(getWorkItem('w1')).rejects.toThrow('unauthenticated');
    expect(navigations).toBe(1);
  });
});
