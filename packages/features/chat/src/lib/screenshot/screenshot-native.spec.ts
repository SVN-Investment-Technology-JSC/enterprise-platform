import { nativeScreenshotSupported, parseNativeResult, requestNativeScreenshot } from './screenshot-native';

const mockEnv = { host: undefined as unknown, caps: [] as string[] };
jest.mock('@enterprise-platform/shared-ui', () => ({
  getDesktopHost: () => mockEnv.host,
  hostSupports: (cap: string) => mockEnv.caps.includes(cap),
}));

const PNG = String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3);
const now = new Date(2026, 11, 10, 9, 5, 7);

describe('cắt màn hình bằng trợ lý máy tính', () => {
  it('chỉ dùng khi chạy trong trợ lý VÀ app báo khả năng screenshot', () => {
    mockEnv.host = undefined;
    mockEnv.caps = ['screenshot'];
    expect(nativeScreenshotSupported()).toBe(false);
    mockEnv.host = { postMessage: jest.fn() };
    mockEnv.caps = ['open-in-window'];
    expect(nativeScreenshotSupported()).toBe(false);
    mockEnv.caps = ['open-in-window', 'screenshot'];
    expect(nativeScreenshotSupported()).toBe(true);
  });

  it('đọc kết quả: đúng lượt, ảnh PNG thành tệp; tên lạ thì đặt tên theo giờ', async () => {
    const sent = parseNativeResult({ type: 'screenshot-result', id: 'a', status: 'sent', name: 'man-hinh-1.png', data: btoa(PNG) }, 'a', now);
    expect(sent?.status).toBe('sent');
    const file = (sent as { file: File }).file;
    expect([file.name, file.type, file.size]).toEqual(['man-hinh-1.png', 'image/png', PNG.length]);
    const renamed = parseNativeResult(JSON.stringify({ type: 'screenshot-result', id: 'a', status: 'sent', name: '../x.exe', data: btoa(PNG) }), 'a', now);
    expect((renamed as { file: File }).file.name).toBe('man-hinh-20261210-090507.png');
    expect(parseNativeResult({ type: 'screenshot-result', id: 'khac', status: 'copied' }, 'a')).toBeNull();
    expect(parseNativeResult({ type: 'visibility', id: 'a' }, 'a')).toBeNull();
    expect(parseNativeResult('rác', 'a')).toBeNull();
    expect(parseNativeResult({ type: 'screenshot-result', id: 'a', status: 'lạ' }, 'a')).toBeNull();
    expect(parseNativeResult({ type: 'screenshot-result', id: 'a', status: 'sent', data: btoa('GIF89a') }, 'a')).toEqual({ status: 'error', message: 'Ảnh cắt không hợp lệ.' });
    expect(parseNativeResult({ type: 'screenshot-result', id: 'a', status: 'sent', data: '%%%' }, 'a')?.status).toBe('error');
    for (const status of ['copied', 'saved', 'cancelled'] as const) {
      expect(parseNativeResult({ type: 'screenshot-result', id: 'a', status }, 'a')).toEqual({ status });
    }
    expect(parseNativeResult({ type: 'screenshot-result', id: 'a', status: 'error' }, 'a')).toEqual({ status: 'error', message: 'Không cắt được màn hình.' });
  });

  it('xin app rồi chờ đúng lượt của mình (bỏ qua kết quả của lượt khác), xong thì gỡ lắng nghe', async () => {
    const listeners: Array<(event: { data: unknown }) => void> = [];
    const host = {
      postMessage: jest.fn(),
      addEventListener: jest.fn((_t: string, l: (event: { data: unknown }) => void) => listeners.push(l)),
      removeEventListener: jest.fn(),
    };
    const pending = requestNativeScreenshot(host);
    const { id } = host.postMessage.mock.calls[0]![0] as { type: string; id: string };
    expect(host.postMessage.mock.calls[0]![0]).toEqual({ type: 'screenshot', id });
    listeners.forEach((l) => l({ data: { type: 'screenshot-result', id: 'lượt-khác', status: 'copied' } }));
    listeners.forEach((l) => l({ data: { type: 'screenshot-result', id, status: 'cancelled' } }));
    await expect(pending).resolves.toEqual({ status: 'cancelled' });
    expect(host.removeEventListener).toHaveBeenCalledWith('message', listeners[0]);
    mockEnv.host = undefined;
    await expect(requestNativeScreenshot()).resolves.toMatchObject({ status: 'error' });
  });
});
