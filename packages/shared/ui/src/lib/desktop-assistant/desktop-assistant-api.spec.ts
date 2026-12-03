import { desktopAssistantLinkUrl } from './desktop-assistant-contract';
import {
  DesktopAssistantApiError,
  approveLinkRequest,
  checkInstallerAvailable,
  createLinkCode,
  describeLinkRequest,
  isUserCode,
  listDesktopDevices,
  normalizeUserCode,
  parseDevices,
  revokeDesktopDevice,
  safeInstallerUrl,
} from './desktop-assistant-api';

function reply(status: number, body?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (body === undefined) throw new Error('no body');
      return body;
    },
  } as Response;
}

describe('API thiết bị của trợ lý', () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    document.cookie = 'ep_csrf=csrf-1; path=/';
    fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('chuẩn hoá và kiểm mã người dùng', () => {
    expect(normalizeUserCode(' wxyz 2345 ')).toBe('WXYZ-2345');
    expect(normalizeUserCode('wxyz-2345')).toBe('WXYZ-2345');
    expect(isUserCode('WXYZ-2345')).toBe(true);
    for (const bad of ['', 'WXYZ', 'WXYZ-23456', 'wxyz-2345', 'WX-Z2345', 'WXYZ_2345']) expect(isUserCode(bad)).toBe(false);
  });

  it('đọc danh sách máy, bỏ mục sai dạng, điền giá trị thiếu', () => {
    const devices = parseDevices([
      { id: 'd1', deviceName: 'DESKTOP-AB12', appVersion: '0.2.0', os: 'windows', createdAt: '2026-12-01T00:00:00Z', lastSeenAt: '2026-12-03T10:00:00Z', online: true },
      { id: 'd2', createdAt: '2026-12-02T00:00:00Z' },
      { deviceName: 'thiếu id', createdAt: '2026-12-02T00:00:00Z' },
      null,
      'rác',
    ]);
    expect(devices).toHaveLength(2);
    expect(devices[0]).toMatchObject({ id: 'd1', online: true, appVersion: '0.2.0' });
    expect(devices[1]).toMatchObject({ id: 'd2', deviceName: 'Máy không tên', appVersion: null, lastSeenAt: null, online: false, os: 'windows' });
    expect(parseDevices({ không: 'phải mảng' })).toEqual([]);
  });

  it('liệt kê máy: gọi đúng đường dẫn hợp đồng, lỗi thì mang mã và câu tiếng Việt', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, [{ id: 'd1', createdAt: '2026-12-01T00:00:00Z' }]));
    await expect(listDesktopDevices()).resolves.toHaveLength(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/auth/v1/desktop/devices');

    fetchMock.mockResolvedValueOnce(reply(404));
    await expect(listDesktopDevices()).rejects.toMatchObject({ status: 404, message: 'Không tải được danh sách máy đã liên kết.' });

    fetchMock.mockRejectedValueOnce(new Error('mạng'));
    await expect(listDesktopDevices()).rejects.toBeInstanceOf(DesktopAssistantApiError);
  });

  it('gỡ máy: DELETE kèm CSRF; 404 (đã gỡ rồi) không phải lỗi; lỗi khác ném ra', async () => {
    fetchMock.mockResolvedValueOnce(reply(204));
    await revokeDesktopDevice('d 1');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/auth/v1/desktop/devices/d%201');
    expect(init.method).toBe('DELETE');
    expect(new Headers(init.headers).get('x-csrf-token')).toBe('csrf-1');

    fetchMock.mockResolvedValueOnce(reply(404));
    await expect(revokeDesktopDevice('d1')).resolves.toBeUndefined();

    fetchMock.mockResolvedValueOnce(reply(500, { message: 'Lỗi máy chủ.' }));
    await expect(revokeDesktopDevice('d1')).rejects.toMatchObject({ status: 500, message: 'Lỗi máy chủ.' });
  });

  it('đồng ý liên kết: POST đúng thân, kèm CSRF, trả tên máy nếu có', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { deviceName: 'DESKTOP-AB12' }));
    await expect(approveLinkRequest('wxyz2345', true)).resolves.toEqual({ approved: true, deviceName: 'DESKTOP-AB12' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/auth/v1/desktop/link-requests/approve');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ userCode: 'WXYZ-2345', approve: true });
    expect(new Headers(init.headers).get('x-csrf-token')).toBe('csrf-1');

    fetchMock.mockResolvedValueOnce(reply(204));
    await expect(approveLinkRequest('WXYZ-2345', false)).resolves.toEqual({ approved: false, deviceName: null });
  });

  it('đồng ý liên kết: mã sai dạng không gọi mạng; lỗi server có câu rõ ràng', async () => {
    await expect(approveLinkRequest('abc', true)).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(reply(404));
    await expect(approveLinkRequest('WXYZ-2345', true)).rejects.toThrow(/không đúng hoặc đã hết hạn/);
    fetchMock.mockResolvedValueOnce(reply(410));
    await expect(approveLinkRequest('WXYZ-2345', true)).rejects.toThrow(/hết hạn/);
    fetchMock.mockResolvedValueOnce(reply(409, { message: 'Yêu cầu đã được xử lý.' }));
    await expect(approveLinkRequest('WXYZ-2345', true)).rejects.toThrow('Yêu cầu đã được xử lý.');
    fetchMock.mockResolvedValueOnce(reply(429));
    await expect(approveLinkRequest('WXYZ-2345', true)).rejects.toThrow(/quá nhiều lần/);
  });

  it('cài một chạm: POST link-codes kèm CSRF, trả mã một lần; thiếu mã hoặc lỗi thì ném câu tiếng Việt', async () => {
    fetchMock.mockResolvedValueOnce(
      reply(201, { deviceCode: 'dc-secret', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-secret' }),
    );
    await expect(createLinkCode()).resolves.toEqual({
      deviceCode: 'dc-secret',
      expiresIn: 900,
      downloadUrl: '/api/auth/v1/desktop/installer?code=dc-secret',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/auth/v1/desktop/link-codes');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('x-csrf-token')).toBe('csrf-1');

    fetchMock.mockResolvedValueOnce(reply(201, { expiresIn: 900 }));
    await expect(createLinkCode()).rejects.toThrow(/không hợp lệ/);
    fetchMock.mockResolvedValueOnce(reply(429));
    await expect(createLinkCode()).rejects.toMatchObject({ status: 429, message: expect.stringContaining('quá nhiều lần') });
    fetchMock.mockResolvedValueOnce(reply(500));
    await expect(createLinkCode()).rejects.toThrow('Không tạo được mã cài đặt. Vui lòng thử lại.');
    fetchMock.mockRejectedValueOnce(new Error('mạng'));
    await expect(createLinkCode()).rejects.toBeInstanceOf(DesktopAssistantApiError);
  });

  it('đường tải chỉ nhận cùng origin; thiếu hoặc lạ thì tự dựng từ mã (không bao giờ đưa trình duyệt sang trang khác)', async () => {
    expect(safeInstallerUrl('/api/auth/v1/desktop/installer?code=abc', 'abc')).toBe('/api/auth/v1/desktop/installer?code=abc');
    for (const bad of [null, '', 'https://evil.example/x.exe', '//evil.example/x.exe', '/\\evil', 'javascript:alert(1)', '/other/path', '/api/x y']) {
      expect(safeInstallerUrl(bad, 'a+b')).toBe('/api/auth/v1/desktop/installer?code=a%2Bb');
    }
    fetchMock.mockResolvedValueOnce(reply(201, { deviceCode: 'dc-1', downloadUrl: 'https://evil.example/x.exe' }));
    await expect(createLinkCode()).resolves.toMatchObject({ downloadUrl: '/api/auth/v1/desktop/installer?code=dc-1' });
  });

  it('thăm dò đường tải: HEAD; 404 là mã hết hạn, 503 là chưa phát hành, mạng lỗi báo riêng; HEAD không hỗ trợ thì cho tải thẳng', async () => {
    const url = '/api/auth/v1/desktop/installer?code=dc-1';
    fetchMock.mockResolvedValueOnce(reply(200));
    await expect(checkInstallerAvailable(url)).resolves.toBeUndefined();
    const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe(url);
    expect(init.method).toBe('HEAD');

    fetchMock.mockResolvedValueOnce(reply(405));
    await expect(checkInstallerAvailable(url)).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(reply(404));
    await expect(checkInstallerAvailable('/api/auth/v1/desktop/installer', { anonymous: true })).rejects.toMatchObject({
      status: 404,
      message: expect.stringContaining('Không tìm thấy bộ cài'),
    });
    fetchMock.mockResolvedValueOnce(reply(404));
    await expect(checkInstallerAvailable(url)).rejects.toMatchObject({ status: 404, message: expect.stringContaining('hết hạn') });
    fetchMock.mockResolvedValueOnce(reply(503));
    await expect(checkInstallerAvailable(url)).rejects.toMatchObject({ status: 503, message: expect.stringContaining('quản trị viên') });
    fetchMock.mockResolvedValueOnce(reply(429));
    await expect(checkInstallerAvailable(url)).rejects.toMatchObject({ status: 429 });
    fetchMock.mockResolvedValueOnce(reply(500));
    await expect(checkInstallerAvailable(url)).rejects.toMatchObject({ status: 500, message: expect.stringContaining('thử lại sau') });
    fetchMock.mockRejectedValueOnce(new Error('mạng'));
    await expect(checkInstallerAvailable(url)).rejects.toMatchObject({ status: 0, message: expect.stringContaining('Kiểm tra mạng') });
  });

  it('đường dẫn mở app dùng đúng giao thức riêng và mã hoá mã một lần', () => {
    expect(desktopAssistantLinkUrl('abc+/=')).toBe('svnerp-assistant://link?code=abc%2B%2F%3D');
  });

  it('tra tên máy theo mã (describe) là tuỳ chọn: lỗi hay 404 thì trả null, không ném', async () => {
    fetchMock.mockResolvedValueOnce(
      reply(200, { userCode: 'WXYZ-2345', deviceName: 'DESKTOP-AB12', appVersion: '0.2.0', expiresAt: '2026-12-03T10:10:00Z' }),
    );
    await expect(describeLinkRequest('wxyz2345')).resolves.toEqual({
      userCode: 'WXYZ-2345',
      deviceName: 'DESKTOP-AB12',
      appVersion: '0.2.0',
      expiresAt: '2026-12-03T10:10:00Z',
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/auth/v1/desktop/link-requests/describe?code=WXYZ-2345');
    fetchMock.mockResolvedValueOnce(reply(404));
    await expect(describeLinkRequest('WXYZ-2345')).resolves.toBeNull();
    fetchMock.mockRejectedValueOnce(new Error('mạng'));
    await expect(describeLinkRequest('WXYZ-2345')).resolves.toBeNull();
    await expect(describeLinkRequest('x')).resolves.toBeNull();
  });
});
