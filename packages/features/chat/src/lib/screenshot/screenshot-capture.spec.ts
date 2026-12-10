import { captureScreen, screenCaptureSupported } from './screenshot-capture';

type MediaDevicesLike = { getDisplayMedia?: jest.Mock };

function setMediaDevices(value: MediaDevicesLike | undefined) {
  Object.defineProperty(navigator, 'mediaDevices', { value, configurable: true });
}

afterEach(() => {
  setMediaDevices(undefined);
  jest.restoreAllMocks();
});

describe('chụp màn hình', () => {
  it('chỉ báo hỗ trợ khi có getDisplayMedia (điện thoại thường không có)', () => {
    setMediaDevices(undefined);
    expect(screenCaptureSupported()).toBe(false);
    setMediaDevices({ getDisplayMedia: jest.fn() });
    expect(screenCaptureSupported()).toBe(true);
  });

  it('không hỗ trợ thì ném lỗi tiếng Việt', async () => {
    setMediaDevices({});
    await expect(captureScreen()).rejects.toThrow('chưa hỗ trợ chụp màn hình');
  });

  it('người dùng huỷ hộp chọn màn hình (NotAllowedError / AbortError): trả null, không phải lỗi', async () => {
    for (const name of ['NotAllowedError', 'AbortError']) {
      setMediaDevices({ getDisplayMedia: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { name })) });
      await expect(captureScreen()).resolves.toBeNull();
    }
  });

  it('lỗi thật thì ném tiếp', async () => {
    setMediaDevices({ getDisplayMedia: jest.fn().mockRejectedValue(Object.assign(new Error('Thiết bị lỗi'), { name: 'NotReadableError' })) });
    await expect(captureScreen()).rejects.toThrow('Thiết bị lỗi');
  });

  it('lấy một khung hình rồi dừng mọi luồng (không để biểu tượng đang chia sẻ nằm lại), kể cả khi lỗi', async () => {
    const stop = jest.fn();
    const stream = { getTracks: () => [{ stop }, { stop }] } as unknown as MediaStream;
    const getDisplayMedia = jest.fn().mockResolvedValue(stream);
    setMediaDevices({ getDisplayMedia });
    jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    // Khung hình 0x0 (chưa có hình): lỗi rõ ràng và vẫn dừng luồng.
    await expect(captureScreen()).rejects.toThrow('Không lấy được hình');
    expect(stop).toHaveBeenCalledTimes(2);
    // Hộp chọn mở sẵn ở "Toàn màn hình", không lấy tiếng.
    expect(getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({ video: expect.objectContaining({ displaySurface: 'monitor' }), audio: false }));
  });
});
