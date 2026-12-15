import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { keepInViewport, useKeepInViewport } from './use-keep-in-viewport';

const rectOf = (left: number, width: number, top = 0, height = 10): DOMRect =>
  ({ left, right: left + width, width, top, bottom: top + height, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

function setViewport(width: number, height = 800) {
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

/** Phần dịch [ngang, dọc] đang đặt qua thuộc tính `translate`. */
function shiftOf(element: HTMLElement): [number, number] {
  const [x = '0', y = '0'] = (element.style.translate || '').split(' ');
  return [parseFloat(x) || 0, parseFloat(y) || 0];
}

/**
 * Bảng nổi canh dưới nút (nút cao 32px ở `anchorTop`, bảng cách nút 6px) với chiều cao tự nhiên `height`; bị giới hạn
 * `max-height` thì đo theo đó, đã dịch thì đo theo vị trí đã dịch như trình duyệt thật.
 */
function panelUnderButton(anchorTop: number, height: number) {
  const anchor = document.createElement('div');
  anchor.getBoundingClientRect = () => rectOf(100, 120, anchorTop, 32);
  const element = document.createElement('div');
  anchor.appendChild(element);
  element.getBoundingClientRect = () => {
    const [x, y] = shiftOf(element);
    const max = parseFloat(element.style.maxHeight);
    return rectOf(100 + x, 300, anchorTop + 32 + 6 + y, Number.isNaN(max) ? height : Math.min(max, height));
  };
  return element;
}

function panel(left: number, width: number): HTMLElement {
  const element = document.createElement('div');
  element.getBoundingClientRect = () => {
    // Đo theo vị trí đã dịch, như trình duyệt thật.
    const shift = parseFloat(element.style.translate || '0') || 0;
    return rectOf(left + shift, width);
  };
  return element;
}

afterEach(() => {
  cleanup();
  setViewport(1024);
});

describe('keepInViewport', () => {
  it('giữ nguyên khi bảng đã lọt trong khung nhìn', () => {
    setViewport(1280);
    const element = panel(100, 440);
    keepInViewport(element);
    expect(element.style.translate).toBe('');
  });

  it('kéo bảng tràn mép phải vào lại, chừa lề', () => {
    setViewport(1280);
    const element = panel(1100, 440); // phải = 1540
    keepInViewport(element);
    expect(parseFloat(element.style.translate)).toBe(1280 - 8 - 1540);
  });

  it('bảng rộng hơn khung nhìn thì ưu tiên mép trái', () => {
    setViewport(375);
    const element = panel(200, 440);
    keepInViewport(element);
    expect(element.getBoundingClientRect().left).toBe(8);
  });

  it('kéo bảng tràn mép trái sang phải', () => {
    setViewport(1280);
    const element = panel(-60, 300);
    keepInViewport(element);
    expect(element.getBoundingClientRect().left).toBe(8);
  });

  it('đo lại từ đầu mỗi lần (không cộng dồn lần dịch trước)', () => {
    setViewport(1280);
    const element = panel(1100, 440);
    keepInViewport(element);
    setViewport(1600);
    keepInViewport(element);
    expect(element.style.translate).toBe('');
  });
});

describe('keepInViewport theo chiều dọc', () => {
  it('giữ nguyên khi phía dưới đủ chỗ', () => {
    setViewport(1280, 800);
    const element = panelUnderButton(100, 400);
    keepInViewport(element);
    expect(element.style.maxHeight).toBe('');
    expect(element.style.translate).toBe('');
  });

  it('thiếu chỗ phía dưới thì giới hạn chiều cao và cuộn trong bảng', () => {
    setViewport(1280, 800);
    const element = panelUnderButton(400, 600); // đỉnh bảng 438, đáy 1038
    keepInViewport(element);
    expect(element.style.maxHeight).toBe(`${800 - 8 - 438}px`);
    expect(element.style.overflowY).toBe('auto');
    expect(element.style.translate).toBe('');
  });

  it('phía dưới quá chật mà phía trên đủ chỗ thì lật lên trên nút', () => {
    setViewport(1280, 800);
    const element = panelUnderButton(700, 400); // dưới chỉ còn 800-8-738 = 54px
    keepInViewport(element);
    expect(element.style.maxHeight).toBe('');
    const rect = element.getBoundingClientRect();
    expect(rect.bottom).toBe(700 - 6);
    expect(rect.top).toBeGreaterThanOrEqual(8);
  });

  it('lật lên mà phía trên cũng không đủ thì giới hạn chiều cao theo phía trên', () => {
    setViewport(1280, 800);
    const element = panelUnderButton(600, 900); // dưới còn 800-8-638 = 154px, trên 600-6-8 = 586px
    keepInViewport(element);
    expect(element.style.maxHeight).toBe(`${600 - 6 - 8}px`);
    const rect = element.getBoundingClientRect();
    expect(rect.top).toBe(8);
    expect(rect.bottom).toBe(600 - 6);
  });

  it('đo lại từ đầu: cửa sổ cao lên thì gỡ giới hạn và thôi lật', () => {
    setViewport(1280, 800);
    const element = panelUnderButton(700, 400);
    keepInViewport(element);
    setViewport(1280, 1400);
    keepInViewport(element);
    expect(element.style.maxHeight).toBe('');
    expect(element.style.overflowY).toBe('');
    expect(element.style.translate).toBe('');
  });

  it('không xoá max-height do nơi khác đặt khi bảng vốn lọt khung nhìn', () => {
    setViewport(1280, 800);
    const element = panelUnderButton(100, 200);
    element.style.maxHeight = '300px';
    keepInViewport(element);
    expect(element.style.maxHeight).toBe('300px');
  });
});

describe('useKeepInViewport', () => {
  function Host({ open }: { open: boolean }) {
    const box = useRef<HTMLDivElement>(null);
    useKeepInViewport(box, open);
    return (
      <div ref={box}>
        {open ? <div role="dialog" aria-label="Bảng" /> : null}
      </div>
    );
  }

  it('dịch bảng đang mở khi tràn và đo lại lúc đổi cỡ cửa sổ', () => {
    setViewport(1000);
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const shift = parseFloat(this.style.translate || '0') || 0;
      return this.getAttribute('role') === 'dialog' ? rectOf(900 + shift, 440) : original.call(this);
    };
    try {
      const { getByRole } = render(<Host open />);
      const dialog = getByRole('dialog');
      expect(dialog.style.translate).toBe(`${1000 - 8 - 1340}px 0px`);
      setViewport(1400);
      window.dispatchEvent(new Event('resize'));
      expect(dialog.style.translate).toBe('');
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });

  it('đo lại khi cuộn trang, bỏ qua khi cuộn bên trong bảng', () => {
    setViewport(1280, 800);
    let top = 100;
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.getAttribute('role') !== 'dialog') return original.call(this);
      const max = parseFloat(this.style.maxHeight);
      return rectOf(100, 300, top, Number.isNaN(max) ? 400 : Math.min(max, 400));
    };
    try {
      const { getByRole } = render(<Host open />);
      const dialog = getByRole('dialog');
      expect(dialog.style.maxHeight).toBe('');
      top = 600;
      dialog.dispatchEvent(new Event('scroll'));
      expect(dialog.style.maxHeight).toBe('');
      document.dispatchEvent(new Event('scroll'));
      expect(dialog.style.maxHeight).toBe(`${800 - 8 - 600}px`);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });
});
