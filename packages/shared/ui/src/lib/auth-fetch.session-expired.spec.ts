import { authFetch, SESSION_EXPIRED_EVENT } from './auth-fetch';

const reply = (status: number) => ({ status, ok: status >= 200 && status < 300 }) as Response;

describe('authFetch: sự kiện phiên hết hạn (cho trang chat của trợ lý máy tính)', () => {
  const originalFetch = global.fetch;
  let fired: number;
  const onExpired = () => {
    fired += 1;
  };

  beforeEach(() => {
    fired = 0;
    Object.defineProperty(document, 'cookie', { writable: true, value: 'ep_csrf=csrf-1' });
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
  });
  afterEach(() => {
    global.fetch = originalFetch;
    window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  });

  it('401 và máy chủ từ chối làm mới phiên: phát sự kiện, vẫn trả 401 như cũ', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(401));
    const response = await authFetch('/api/chat/v1/conversations');
    expect(response.status).toBe(401);
    expect(fired).toBe(1);
  });

  it('401, làm mới được nhưng gọi lại vẫn 401: phát sự kiện', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(200)).mockResolvedValueOnce(reply(401));
    await authFetch('/api/chat/v1/conversations');
    expect(fired).toBe(1);
  });

  it('401, làm mới được và gọi lại thành công: không phát', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(200)).mockResolvedValueOnce(reply(200));
    const response = await authFetch('/api/chat/v1/conversations');
    expect(response.status).toBe(200);
    expect(fired).toBe(0);
  });

  it('làm mới phiên lỗi MẠNG (không phải bị từ chối): không phát, tránh bắt app đăng nhập lại khi chỉ mất mạng', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(reply(401)).mockRejectedValueOnce(new Error('mất mạng'));
    await authFetch('/api/chat/v1/conversations');
    expect(fired).toBe(0);
  });

  it('không có CSRF (cookie phiên mất hẳn): coi như bị từ chối, phát sự kiện', async () => {
    Object.defineProperty(document, 'cookie', { writable: true, value: '' });
    global.fetch = jest.fn().mockResolvedValueOnce(reply(401));
    await authFetch('/api/chat/v1/conversations');
    expect(fired).toBe(1);
  });

  it('401 của chính các đường đăng nhập/làm mới: không phát', async () => {
    global.fetch = jest.fn().mockResolvedValue(reply(401));
    await authFetch('/api/auth/v1/login', { method: 'POST' });
    expect(fired).toBe(0);
  });
});
