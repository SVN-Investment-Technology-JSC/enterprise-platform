import { act, render } from '@testing-library/react';
import { useRef, type MutableRefObject } from 'react';
import { useStickToBottom } from './stick-to-bottom';

/**
 * Góp ý 30/12 (anh Hoàng): bấm vào ô soạn trên điện thoại, bàn phím trượt lên thì không thấy tin. Đang ở cuối mà bấm ô soạn: bám cuối suốt lúc
 * bàn phím trượt (khung tin thấp dần); đang đọc tin cũ thì không kéo giật xuống.
 */
function Harness({ bottom, onReady }: { bottom: boolean; onReady: (el: HTMLDivElement, atBottom: MutableRefObject<boolean>) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(bottom);
  useStickToBottom(scroller, atBottom);
  return (
    <div>
      <div
        ref={(el) => {
          (scroller as MutableRefObject<HTMLDivElement | null>).current = el;
          if (el) onReady(el, atBottom);
        }}
      >
        <p>tin</p>
      </div>
      <textarea aria-label="Nội dung tin nhắn" />
    </div>
  );
}

/** jsdom không tính cỡ: giả chiều cao nội dung và khung (khung thấp dần như khi bàn phím trượt lên). */
function fakeBox(el: HTMLElement, sizes: { scroll: number; client: () => number }) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => sizes.scroll });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: sizes.client });
}

describe('useStickToBottom: bàn phím ảo', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('đang ở cuối, bấm ô soạn: khung thấp dần trong lúc bàn phím trượt vẫn kéo về cuối', () => {
    let el!: HTMLDivElement;
    let client = 600;
    const view = render(<Harness bottom onReady={(node) => (el = node)} />);
    fakeBox(el, { scroll: 2000, client: () => client });
    el.scrollTop = 1400; // đang ở cuối (2000 - 600)
    act(() => {
      view.getByLabelText('Nội dung tin nhắn').focus();
    });
    // Bàn phím trượt: khung còn 450 rồi 300.
    client = 450;
    act(() => jest.advanceTimersByTime(130));
    expect(el.scrollTop).toBe(2000);
    el.scrollTop = 1550; // trình duyệt kẹp lại theo khung mới
    client = 300;
    act(() => jest.advanceTimersByTime(800));
    expect(el.scrollTop).toBe(2000);
  });

  it('đang đọc tin cũ, bấm ô soạn: không kéo giật xuống', () => {
    let el!: HTMLDivElement;
    const view = render(<Harness bottom={false} onReady={(node) => (el = node)} />);
    fakeBox(el, { scroll: 2000, client: () => 300 });
    el.scrollTop = 200;
    act(() => {
      view.getByLabelText('Nội dung tin nhắn').focus();
    });
    act(() => jest.advanceTimersByTime(1000));
    expect(el.scrollTop).toBe(200);
  });

  it('khung nhìn thấy được đổi cỡ (visualViewport) khi đang ở cuối: kéo về cuối', () => {
    const listeners: Record<string, () => void> = {};
    const fakeViewport = { addEventListener: (type: string, fn: () => void) => (listeners[type] = fn), removeEventListener: jest.fn() };
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeViewport });
    try {
      let el!: HTMLDivElement;
      render(<Harness bottom onReady={(node) => (el = node)} />);
      fakeBox(el, { scroll: 1500, client: () => 400 });
      el.scrollTop = 900;
      act(() => listeners['resize']?.());
      expect(el.scrollTop).toBe(1500);
    } finally {
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined });
    }
  });
});
