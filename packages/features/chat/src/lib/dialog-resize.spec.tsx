import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Shell } from './conversation-dialogs';
import { clampDialogSize, DIALOG_RESIZE_MIN, readDialogSize, resizeBy } from './dialog-resize';

// jsdom của bộ test chưa có PointerEvent: thêm bản tối thiểu (kế thừa MouseEvent, có pointerId/pointerType).
if (typeof window.PointerEvent === 'undefined') {
  class TestPointerEvent extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  (window as unknown as { PointerEvent: unknown }).PointerEvent = TestPointerEvent;
}

describe('kích thước hộp kéo đổi cỡ (phần thuần)', () => {
  it('giữ trong [nhỏ nhất, khung nhìn − lề]', () => {
    expect(clampDialogSize({ width: 100, height: 100 }, { width: 1440, height: 900 })).toEqual(DIALOG_RESIZE_MIN);
    expect(clampDialogSize({ width: 5000, height: 5000 }, { width: 1440, height: 900 })).toEqual({ width: 1408, height: 868 });
    expect(clampDialogSize({ width: 800.4, height: 600.6 }, { width: 1440, height: 900 })).toEqual({ width: 800, height: 601 });
  });

  it('hộp nằm giữa: kéo một cạnh đổi cỡ gấp đôi độ dời; cạnh trái kéo sang trái là rộng ra; cạnh dưới chỉ đổi chiều cao', () => {
    const start = { width: 900, height: 700 };
    expect(resizeBy(start, 'e', 50, 30)).toEqual({ width: 1000, height: 700 });
    expect(resizeBy(start, 'w', -50, 0)).toEqual({ width: 1000, height: 700 });
    expect(resizeBy(start, 's', 40, 20)).toEqual({ width: 900, height: 740 });
    expect(resizeBy(start, 'se', 10, 10)).toEqual({ width: 920, height: 720 });
    expect(resizeBy(start, 'sw', 10, 10)).toEqual({ width: 880, height: 720 });
  });

  it('đọc kích thước đã nhớ: hỏng/thiếu thì bỏ qua', () => {
    window.localStorage.setItem('k1', '{"width":900,"height":700}');
    window.localStorage.setItem('k2', 'không phải json');
    window.localStorage.setItem('k3', '{"width":"900"}');
    expect(readDialogSize('k1')).toEqual({ width: 900, height: 700 });
    expect(readDialogSize('k2')).toBeNull();
    expect(readDialogSize('k3')).toBeNull();
    expect(readDialogSize('k4')).toBeNull();
  });
});

describe('Shell có resizeKey', () => {
  let wide = true;
  beforeEach(() => {
    wide = true;
    window.localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
    window.matchMedia = ((query: string) => ({
      matches: wide,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => cleanup());

  const dialog = () => screen.getByRole('dialog');

  it('có tay nắm ở cạnh/góc; kéo cạnh phải đổi bề ngang, nhớ cỡ; thả chuột ngoài hộp không đóng hộp', () => {
    const onClose = jest.fn();
    render(<Shell labelId="x" title="Họp" onClose={onClose} resizeKey="size-test" />);
    const handles = dialog().querySelectorAll('[data-resize]');
    expect([...handles].map((handle) => handle.getAttribute('data-resize'))).toEqual(['w', 'e', 's', 'sw', 'se']);
    dialog().getBoundingClientRect = () => ({ width: 900, height: 700, top: 100, left: 270, right: 1170, bottom: 800, x: 270, y: 100, toJSON: () => ({}) });
    const right = dialog().querySelector('[data-resize="e"]') as HTMLElement;
    fireEvent.pointerDown(right, { pointerId: 1, clientX: 1170, clientY: 400, button: 0, pointerType: 'mouse' });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 1220, clientY: 400 });
    expect(dialog().style.width).toBe('1000px');
    expect(dialog().style.height).toBe('700px');
    // Kéo ra ngoài quá màn hình: dừng ở khung nhìn − lề.
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 2000, clientY: 400 });
    expect(dialog().style.width).toBe('1408px');
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 2000, clientY: 400 });
    expect(onClose).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem('size-test') ?? 'null')).toEqual({ width: 1408, height: 700 });
    // Bấm đúp tay nắm: về cỡ mặc định.
    fireEvent.doubleClick(right);
    expect(dialog().style.width).toBe('');
    expect(window.localStorage.getItem('size-test')).toBeNull();
  });

  it('mở lại dùng cỡ đã nhớ (kẹp theo khung nhìn hiện tại); bấm lớp phủ vẫn đóng', () => {
    window.localStorage.setItem('size-test', JSON.stringify({ width: 3000, height: 640 }));
    const onClose = jest.fn();
    render(<Shell labelId="x" title="Họp" onClose={onClose} resizeKey="size-test" />);
    expect(dialog().style.width).toBe('1408px');
    expect(dialog().style.height).toBe('640px');
    fireEvent.mouseDown(dialog().parentElement as HTMLElement);
    expect(onClose).toHaveBeenCalled();
  });

  it('màn hẹp (< 600px) hoặc hộp không có resizeKey: không có tay nắm, không đặt cỡ', () => {
    wide = false;
    window.localStorage.setItem('size-test', JSON.stringify({ width: 900, height: 640 }));
    const view = render(<Shell labelId="x" title="Họp" onClose={jest.fn()} resizeKey="size-test" />);
    expect(dialog().querySelector('[data-resize]')).toBeNull();
    expect(dialog().style.width).toBe('');
    view.unmount();
    wide = true;
    render(<Shell labelId="y" title="Khác" onClose={jest.fn()} />);
    expect(dialog().querySelector('[data-resize]')).toBeNull();
  });
});
