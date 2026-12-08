import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { clampPanelSize, PANEL_MIN_HEIGHT, PANEL_MIN_WIDTH, PanelResizer, usePanelSize } from './panel-resizer';

const KEY = 'ep.chat.panelSize';

// jsdom chưa có PointerEvent (fireEvent sẽ rơi về Event trơn, mất toạ độ và nút bấm): bù bằng MouseEvent có `pointerId`.
class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
  }
}

/** Khung giả: tay nắm là con của một phần tử có cỡ 800×600, như khung chat thật. */
function mount(onChange = jest.fn()) {
  const view = render(
    <div data-testid="panel">
      <PanelResizer onChange={onChange} />
    </div>,
  );
  (screen.getByTestId('panel') as HTMLElement).getBoundingClientRect = () => ({ width: 800, height: 600 }) as DOMRect;
  return { onChange, ...view };
}

describe('Đổi cỡ khung chat nổi', () => {
  beforeAll(() => {
    Object.defineProperty(window, 'PointerEvent', { value: TestPointerEvent, configurable: true });
  });

  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
  });

  it('kẹp cỡ: không nhỏ hơn mức tối thiểu, không tràn ra ngoài màn hình, số hỏng về mức tối thiểu', () => {
    const viewport = { w: 1400, h: 900 };
    expect(clampPanelSize({ w: 100, h: 100 }, viewport)).toEqual({ w: PANEL_MIN_WIDTH, h: PANEL_MIN_HEIGHT });
    expect(clampPanelSize({ w: 5000, h: 5000 }, viewport)).toEqual({ w: 1368, h: 804 });
    expect(clampPanelSize({ w: Number.NaN, h: 700.4 }, viewport)).toEqual({ w: PANEL_MIN_WIDTH, h: 700 });
    // Màn nhỏ hơn mức tối thiểu: vẫn trả mức tối thiểu (CSS tự kẹp theo màn hình).
    expect(clampPanelSize({ w: 900, h: 900 }, { w: 500, h: 300 })).toEqual({ w: PANEL_MIN_WIDTH, h: PANEL_MIN_HEIGHT });
  });

  it('kéo mép trái sang trái thì rộng ra, chiều cao giữ nguyên; thả thì nhớ', () => {
    const { onChange } = mount();
    const edge = screen.getByRole('separator', { name: 'Kéo để đổi bề rộng khung chat' });
    fireEvent.pointerDown(edge, { button: 0, clientX: 500, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(edge, { clientX: 400, clientY: 250, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith({ w: 900, h: 600 });
    fireEvent.pointerUp(edge, { clientX: 350, clientY: 250, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith({ w: 950, h: 600 });
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? 'null')).toEqual({ w: 950, h: 600 });
  });

  it('kéo mép trên lên trên thì cao ra; kéo góc đổi cả hai', () => {
    const { onChange } = mount();
    const top = screen.getByRole('separator', { name: 'Kéo để đổi chiều cao khung chat' });
    fireEvent.pointerDown(top, { button: 0, clientX: 500, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(top, { clientX: 100, clientY: 200, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith({ w: 800, h: 700 });
    fireEvent.pointerUp(top, { clientX: 100, clientY: 200, pointerId: 1 });

    const corner = screen.getByRole('separator', { name: 'Kéo để đổi cỡ khung chat' });
    fireEvent.pointerDown(corner, { button: 0, clientX: 500, clientY: 300, pointerId: 2 });
    fireEvent.pointerMove(corner, { clientX: 450, clientY: 280, pointerId: 2 });
    expect(onChange).toHaveBeenLastCalledWith({ w: 850, h: 620 });
  });

  it('kéo quá nhỏ thì dừng ở mức tối thiểu; kéo quá lớn thì dừng ở mép màn hình', () => {
    const { onChange } = mount();
    const corner = screen.getByRole('separator', { name: 'Kéo để đổi cỡ khung chat' });
    fireEvent.pointerDown(corner, { button: 0, clientX: 500, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(corner, { clientX: 1500, clientY: 1500, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith({ w: PANEL_MIN_WIDTH, h: PANEL_MIN_HEIGHT });
    fireEvent.pointerMove(corner, { clientX: -2000, clientY: -2000, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith({ w: 1368, h: 804 });
  });

  it('chuột phải không kéo; di chuyển khi chưa bấm xuống không làm gì', () => {
    const { onChange } = mount();
    const edge = screen.getByRole('separator', { name: 'Kéo để đổi bề rộng khung chat' });
    fireEvent.pointerMove(edge, { clientX: 100, clientY: 100 });
    fireEvent.pointerDown(edge, { button: 2, clientX: 500, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(edge, { clientX: 100, clientY: 100, pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('mũi tên đổi 24px và nhớ; bấm đúp về cỡ mặc định và xoá cỡ đã nhớ', () => {
    const { onChange } = mount();
    const left = screen.getByRole('separator', { name: 'Kéo để đổi bề rộng khung chat' });
    fireEvent.keyDown(left, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith({ w: 824, h: 600 });
    fireEvent.keyDown(left, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith({ w: 776, h: 600 });
    const top = screen.getByRole('separator', { name: 'Kéo để đổi chiều cao khung chat' });
    fireEvent.keyDown(top, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith({ w: 800, h: 624 });
    fireEvent.keyDown(top, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(window.localStorage.getItem(KEY)).not.toBeNull();

    fireEvent.doubleClick(left);
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('mở lại: đọc cỡ đã nhớ (kẹp theo màn hình hiện tại); dữ liệu hỏng hoặc chưa có thì dùng cỡ mặc định', () => {
    expect(renderHook(() => usePanelSize()).result.current[0]).toBeNull();
    window.localStorage.setItem(KEY, JSON.stringify({ w: 5000, h: 650 }));
    expect(renderHook(() => usePanelSize()).result.current[0]).toEqual({ w: 1368, h: 650 });
    window.localStorage.setItem(KEY, '{hỏng');
    expect(renderHook(() => usePanelSize()).result.current[0]).toBeNull();
    window.localStorage.setItem(KEY, JSON.stringify({ w: 0, h: -5 }));
    expect(renderHook(() => usePanelSize()).result.current[0]).toBeNull();
  });
});
