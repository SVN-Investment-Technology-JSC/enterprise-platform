/** @jest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ScreenshotButton } from './screenshot-button';

const mockToast = { error: jest.fn() };
type Listener = (event: { data: unknown }) => void;
const mockHost = { postMessage: jest.fn(), listeners: [] as Listener[], addEventListener: jest.fn(), removeEventListener: jest.fn() };
const mockEnv = { inAssistant: false, caps: [] as string[] };
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: { error: (m: string) => mockToast.error(m), success: jest.fn() },
  getDesktopHost: () => (mockEnv.inAssistant ? mockHost : undefined),
  hostSupports: (cap: string) => mockEnv.caps.includes(cap),
}));
jest.mock('./screenshot.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const mockCapture = jest.fn();
const mockSupported = jest.fn();
jest.mock('./screenshot-capture', () => ({
  captureScreen: () => mockCapture(),
  screenCaptureSupported: () => mockSupported(),
}));
jest.mock('./screenshot-editor', () => ({
  ScreenshotEditor: ({ onCancel, onSend }: { onCancel: () => void; onSend: (file: File) => void }) => (
    <div role="dialog" aria-label="soạn ảnh">
      <button type="button" onClick={onCancel}>
        đóng
      </button>
      <button type="button" onClick={() => onSend(new File(['x'], 'man-hinh.png', { type: 'image/png' }))}>
        gửi
      </button>
    </div>
  ),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockSupported.mockReturnValue(true);
  mockEnv.inAssistant = false;
  mockEnv.caps = [];
  mockHost.listeners = [];
  mockHost.addEventListener.mockImplementation((_type: string, listener: Listener) => mockHost.listeners.push(listener));
  mockHost.removeEventListener.mockImplementation((_type: string, listener: Listener) => {
    mockHost.listeners = mockHost.listeners.filter((item) => item !== listener);
  });
});

/** PNG 1x1 tối thiểu (chỉ cần chữ ký PNG để trang nhận). */
const PNG_BASE64 = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13));

function reply(data: Record<string, unknown>) {
  const request = mockHost.postMessage.mock.calls[0]![0] as { type: string; id: string };
  for (const listener of [...mockHost.listeners]) listener({ data: { type: 'screenshot-result', id: request.id, ...data } });
}
afterEach(cleanup);

describe('ScreenshotButton', () => {
  it('nơi không chụp được màn hình (điện thoại): không hiện nút', () => {
    mockSupported.mockReturnValue(false);
    const { container } = render(<ScreenshotButton onPick={jest.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  it('bấm nút: chụp rồi mở trình soạn; Gửi trả tệp ra ngoài và đóng', async () => {
    mockCapture.mockResolvedValue({ source: { width: 10, height: 10 } });
    const onPick = jest.fn();
    render(<ScreenshotButton onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chụp màn hình' }));
    fireEvent.click(await screen.findByRole('button', { name: 'gửi' }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect((onPick.mock.calls[0]![0] as File).name).toBe('man-hinh.png');
    expect(screen.queryByRole('dialog', { name: 'soạn ảnh' })).toBeNull();
  });

  it('người dùng huỷ hộp chọn màn hình (null): không mở trình soạn, không báo lỗi', async () => {
    mockCapture.mockResolvedValue(null);
    render(<ScreenshotButton onPick={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chụp màn hình' }));
    await waitFor(() => expect(mockCapture).toHaveBeenCalled());
    expect(screen.queryByRole('dialog', { name: 'soạn ảnh' })).toBeNull();
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it('lỗi chụp: báo bằng thông báo nhỏ', async () => {
    mockCapture.mockRejectedValue(new Error('Thiết bị lỗi'));
    render(<ScreenshotButton onPick={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chụp màn hình' }));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Thiết bị lỗi'));
  });

  describe('trong trợ lý máy tính có lớp cắt màn hình riêng', () => {
    beforeEach(() => {
      mockEnv.inAssistant = true;
      mockEnv.caps = ['open-in-window', 'screenshot'];
    });

    it('bấm là xin app cắt màn hình ngay (không hộp chọn màn hình); Gửi vào chat đưa ảnh PNG vào ô soạn', async () => {
      mockSupported.mockReturnValue(false);
      const onPick = jest.fn();
      render(<ScreenshotButton onPick={onPick} />);
      const button = screen.getByRole('button', { name: 'Chụp màn hình' });
      expect(button.getAttribute('title')).toContain('Cắt màn hình');
      fireEvent.click(button);
      expect(mockCapture).not.toHaveBeenCalled();
      expect(mockHost.postMessage).toHaveBeenCalledWith({ type: 'screenshot', id: expect.stringMatching(/^shot-/) });
      await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
      reply({ status: 'sent', name: 'man-hinh-20261210-090000.png', mime: 'image/png', data: PNG_BASE64 });
      await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
      const file = onPick.mock.calls[0]![0] as File;
      expect([file.name, file.type]).toEqual(['man-hinh-20261210-090000.png', 'image/png']);
      await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
      expect(mockHost.listeners).toHaveLength(0);
    });

    it('chép / huỷ thì không đưa gì vào ô soạn; lỗi thì báo', async () => {
      const onPick = jest.fn();
      render(<ScreenshotButton onPick={onPick} />);
      const button = screen.getByRole('button', { name: 'Chụp màn hình' }) as HTMLButtonElement;
      fireEvent.click(button);
      reply({ status: 'copied' });
      await waitFor(() => expect(button.disabled).toBe(false));
      mockHost.postMessage.mockClear();
      fireEvent.click(button);
      reply({ status: 'error', message: 'Không chụp được màn hình.' });
      await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Không chụp được màn hình.'));
      expect(onPick).not.toHaveBeenCalled();
    });

    it('app cũ (chưa báo khả năng screenshot) thì vẫn dùng đường web', async () => {
      mockEnv.caps = ['open-in-window'];
      mockCapture.mockResolvedValue(null);
      render(<ScreenshotButton onPick={jest.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Chụp màn hình' }));
      await waitFor(() => expect(mockCapture).toHaveBeenCalled());
      expect(mockHost.postMessage).not.toHaveBeenCalled();
    });
  });

  it('đang bị khoá (đang sửa tin) thì nút không bấm được', () => {
    render(<ScreenshotButton disabled onPick={jest.fn()} />);
    expect((screen.getByRole('button', { name: 'Chụp màn hình' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
