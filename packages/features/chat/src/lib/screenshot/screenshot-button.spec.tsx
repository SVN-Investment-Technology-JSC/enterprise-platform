/** @jest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ScreenshotButton } from './screenshot-button';

const mockToast = { error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({ toast: { error: (m: string) => mockToast.error(m), success: jest.fn() } }));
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
});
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

  it('đang bị khoá (đang sửa tin) thì nút không bấm được', () => {
    render(<ScreenshotButton disabled onPick={jest.fn()} />);
    expect((screen.getByRole('button', { name: 'Chụp màn hình' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
