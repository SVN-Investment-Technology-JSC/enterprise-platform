import {
  DesktopAssistantApiError,
  approveLinkRequest,
  isUserCode,
  listDesktopDevices,
  lookupLinkRequest,
  normalizeUserCode,
  parseDevices,
  revokeDesktopDevice,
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

  it('tra tên máy là tuỳ chọn: lỗi hay thiếu thì trả null, không ném', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { deviceName: 'DESKTOP-AB12', os: 'windows', appVersion: '0.2.0' }));
    await expect(lookupLinkRequest('WXYZ-2345')).resolves.toEqual({ deviceName: 'DESKTOP-AB12', os: 'windows', appVersion: '0.2.0' });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/auth/v1/desktop/link-requests/lookup?code=WXYZ-2345');
    fetchMock.mockResolvedValueOnce(reply(404));
    await expect(lookupLinkRequest('WXYZ-2345')).resolves.toBeNull();
    fetchMock.mockRejectedValueOnce(new Error('mạng'));
    await expect(lookupLinkRequest('WXYZ-2345')).resolves.toBeNull();
    await expect(lookupLinkRequest('x')).resolves.toBeNull();
  });
});
