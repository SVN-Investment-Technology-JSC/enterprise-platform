/** @jest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ScreenshotEditor } from './screenshot-editor';
import type { SourceImage } from './screenshot-model';

const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({ toast: { success: (m: string) => mockToast.success(m), error: (m: string) => mockToast.error(m) } }));
jest.mock('./screenshot.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const source = { width: 400, height: 300 } as unknown as SourceImage;

// jsdom không có PointerEvent: dựng từ MouseEvent để sự kiện kéo mang đủ toạ độ và nút bấm.
class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
  }
}
(window as unknown as { PointerEvent: unknown }).PointerEvent = TestPointerEvent;

/** Mọi lệnh vẽ là hàm rỗng (jsdom không có canvas thật). */
const noopContext = new Proxy({}, { get: () => () => undefined, set: () => true });

let exporter: jest.Mock;
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(noopContext as never);
  exporter = jest.fn(async () => new Blob(['png'], { type: 'image/png' }));
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

const renderEditor = (props: Partial<{ onCancel: () => void; onSend: (file: File) => void }> = {}) =>
  render(<ScreenshotEditor source={source} exporter={exporter} onCancel={props.onCancel ?? jest.fn()} onSend={props.onSend ?? jest.fn()} />);

const canvas = () => screen.getByLabelText(/Ảnh chụp|Ảnh đã cắt/) as HTMLCanvasElement;
/** Kéo trên khung vẽ; jsdom không có bố cục nên toạ độ màn hình = clientX/Y. */
function drag(from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(canvas(), { clientX: from[0], clientY: from[1], button: 0, pointerId: 1 });
  fireEvent.pointerMove(canvas(), { clientX: to[0], clientY: to[1], pointerId: 1 });
  fireEvent.pointerUp(canvas(), { clientX: to[0], clientY: to[1], pointerId: 1 });
}

describe('ScreenshotEditor', () => {
  it('bắt đầu ở bước chọn vùng; Huỷ và Esc đều đóng', () => {
    const onCancel = jest.fn();
    renderEditor({ onCancel });
    expect(screen.getByText(/Kéo để chọn vùng cần chụp/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Huỷ/ }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('Enter lấy cả màn hình và sang bước vẽ; có đủ công cụ, màu, độ dày, hoàn tác', () => {
    renderEditor();
    fireEvent.keyDown(window, { key: 'Enter' });
    const tools = screen.getByRole('toolbar', { name: 'Công cụ vẽ' });
    for (const label of ['Bút vẽ', 'Khung chữ nhật', 'Mũi tên', 'Tô sáng', 'Chữ', 'Làm mờ (che thông tin)']) {
      expect(tools.querySelector(`[aria-label="${label}"]`)).not.toBeNull();
    }
    expect(screen.getByRole('group', { name: 'Màu' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Hoàn tác' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: /Gửi vào tin nhắn/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sao chép/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tải về/ })).toBeTruthy();
  });

  it('Gửi: xuất đúng vùng, trả về tệp PNG đặt tên theo giờ', async () => {
    const onSend = jest.fn();
    renderEditor({ onSend });
    fireEvent.click(screen.getByRole('button', { name: /Tiếp tục/ }));
    fireEvent.click(screen.getByRole('button', { name: /Gửi vào tin nhắn/ }));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(exporter).toHaveBeenCalledWith(source, { x: 0, y: 0, w: 400, h: 300 }, []);
    const file = onSend.mock.calls[0]![0] as File;
    expect(file.type).toBe('image/png');
    expect(file.name).toMatch(/^man-hinh-\d{8}-\d{6}\.png$/);
  });

  it('kéo chọn vùng xong là sang bước chú thích luôn (không cần Tiếp tục); ảnh xuất chỉ gồm vùng đã chọn (toạ độ ảnh gốc)', async () => {
    renderEditor();
    // Khung hiển thị 120 điểm cho ảnh 400x300 -> tỉ lệ 0,3.
    drag([30, 30], [90, 90]);
    expect(screen.queryByRole('button', { name: /Tiếp tục/ })).toBeNull();
    expect(screen.getByRole('toolbar', { name: 'Công cụ vẽ' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Gửi vào tin nhắn/ }));
    await waitFor(() => expect(exporter).toHaveBeenCalled());
    const crop = exporter.mock.calls[0]![1] as { x: number; y: number; w: number; h: number };
    expect(crop.x).toBeCloseTo(100, 0);
    expect(crop.y).toBeCloseTo(100, 0);
    expect(crop.w).toBeCloseTo(200, 0);
    expect(crop.h).toBeCloseTo(200, 0);
  });

  it('chỉ bấm một cái ở bước chọn vùng (vùng li ti) thì trở về cả ảnh và ở lại bước chọn', async () => {
    renderEditor();
    drag([50, 50], [51, 51]);
    expect(screen.getByText(/Kéo để chọn vùng cần chụp/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Tiếp tục/ }));
    fireEvent.click(screen.getByRole('button', { name: /Gửi vào tin nhắn/ }));
    await waitFor(() => expect(exporter).toHaveBeenCalled());
    expect(exporter.mock.calls[0]![1]).toEqual({ x: 0, y: 0, w: 400, h: 300 });
  });

  it('vẽ mũi tên rồi gửi: nét có trong ảnh; hoàn tác bỏ nét; làm lại đưa nét về', async () => {
    renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /Tiếp tục/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mũi tên' }));
    drag([20, 20], [100, 80]);
    const undo = screen.getByRole('button', { name: 'Hoàn tác' }) as HTMLButtonElement;
    expect(undo.disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Gửi vào tin nhắn/ }));
    await waitFor(() => expect(exporter).toHaveBeenCalledTimes(1));
    const drawn = exporter.mock.calls[0]![2] as Array<{ kind: string }>;
    expect(drawn.map((shape) => shape.kind)).toEqual(['arrow']);

    fireEvent.click(undo);
    fireEvent.click(screen.getByRole('button', { name: /Gửi vào tin nhắn/ }));
    await waitFor(() => expect(exporter).toHaveBeenCalledTimes(2));
    expect(exporter.mock.calls[1]![2]).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Làm lại' }));
    fireEvent.click(screen.getByRole('button', { name: /Gửi vào tin nhắn/ }));
    await waitFor(() => expect(exporter).toHaveBeenCalledTimes(3));
    expect((exporter.mock.calls[2]![2] as unknown[]).length).toBe(1);
  });

  it('công cụ Chữ: bấm vào ảnh, gõ chữ rồi Enter thì thêm nét chữ', async () => {
    renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /Tiếp tục/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Chữ' }));
    fireEvent.pointerDown(canvas(), { clientX: 40, clientY: 40, button: 0, pointerId: 1 });
    const input = await screen.findByLabelText('Nhập chữ');
    fireEvent.change(input, { target: { value: 'Lỗi ở đây' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: /Gửi vào tin nhắn/ }));
    await waitFor(() => expect(exporter).toHaveBeenCalled());
    const shapes = exporter.mock.calls[0]![2] as Array<{ kind: string; text?: string }>;
    expect(shapes).toEqual([expect.objectContaining({ kind: 'text', text: 'Lỗi ở đây' })]);
  });

  it('kéo ngược (phải → trái, dưới → trên) cũng chọn đúng vùng rồi sang bước chú thích', async () => {
    renderEditor();
    drag([90, 90], [30, 30]);
    fireEvent.click(screen.getByRole('button', { name: /Gửi vào tin nhắn/ }));
    await waitFor(() => expect(exporter).toHaveBeenCalled());
    const crop = exporter.mock.calls[0]![1] as { x: number; y: number; w: number; h: number };
    expect([crop.x, crop.y, crop.w, crop.h].map((v) => Math.round(v))).toEqual([100, 100, 200, 200]);
  });

  it('hệ điều hành huỷ lượt kéo chọn: ở lại bước chọn, vùng là cả ảnh', async () => {
    renderEditor();
    fireEvent.pointerDown(canvas(), { clientX: 30, clientY: 30, button: 0, pointerId: 1 });
    fireEvent.pointerMove(canvas(), { clientX: 90, clientY: 90, pointerId: 1 });
    fireEvent.pointerCancel(canvas(), { pointerId: 1 });
    expect(screen.getByText(/Kéo để chọn vùng cần chụp/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Tiếp tục/ }));
    fireEvent.click(screen.getByRole('button', { name: /Gửi vào tin nhắn/ }));
    await waitFor(() => expect(exporter).toHaveBeenCalled());
    expect(exporter.mock.calls[0]![1]).toEqual({ x: 0, y: 0, w: 400, h: 300 });
  });

  it('Chọn lại vùng quay về bước chọn vùng mà không mất nét đã vẽ', async () => {
    renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /Tiếp tục/ }));
    drag([20, 20], [100, 80]);
    fireEvent.click(screen.getByRole('button', { name: /Chọn lại vùng/ }));
    expect(screen.getByText(/Kéo để chọn vùng cần chụp/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Tiếp tục/ }));
    fireEvent.click(screen.getByRole('button', { name: /Gửi vào tin nhắn/ }));
    await waitFor(() => expect(exporter).toHaveBeenCalled());
    expect((exporter.mock.calls[0]![2] as unknown[]).length).toBe(1);
  });

  it('Sao chép: ghi ảnh PNG vào bộ nhớ đệm, báo cách dán rồi đóng', async () => {
    const write = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true });
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = class {
      constructor(readonly items: Record<string, Blob>) {}
    };
    const onCancel = jest.fn();
    renderEditor({ onCancel });
    fireEvent.click(screen.getByRole('button', { name: /Tiếp tục/ }));
    fireEvent.click(screen.getByRole('button', { name: /Sao chép/ }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const item = (write.mock.calls[0]![0] as Array<{ items: Record<string, Blob> }>)[0]!;
    expect(Object.keys(item.items)).toEqual(['image/png']);
    expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining('Ctrl+V'));
    expect(onCancel).toHaveBeenCalled();
  });

  it('Sao chép khi trình duyệt không cho: báo lỗi gợi ý Tải về, không đóng', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = undefined;
    const onCancel = jest.fn();
    renderEditor({ onCancel });
    fireEvent.click(screen.getByRole('button', { name: /Tiếp tục/ }));
    fireEvent.click(screen.getByRole('button', { name: /Sao chép/ }));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('Tải về')));
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('không xuất được ảnh thì báo lỗi và không gửi', async () => {
    exporter.mockResolvedValue(null);
    const onSend = jest.fn();
    renderEditor({ onSend });
    fireEvent.click(screen.getByRole('button', { name: /Tiếp tục/ }));
    fireEvent.click(screen.getByRole('button', { name: /Gửi vào tin nhắn/ }));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
    expect(onSend).not.toHaveBeenCalled();
  });
});
