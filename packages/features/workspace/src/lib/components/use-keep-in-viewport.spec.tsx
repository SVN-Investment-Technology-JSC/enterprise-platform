import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { keepInViewport, useKeepInViewport } from './use-keep-in-viewport';

const rectOf = (left: number, width: number): DOMRect =>
  ({ left, right: left + width, width, top: 0, bottom: 10, height: 10, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;

function setViewport(width: number) {
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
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
      expect(dialog.style.translate).toBe(`${1000 - 8 - 1340}px 0`);
      setViewport(1400);
      window.dispatchEvent(new Event('resize'));
      expect(dialog.style.translate).toBe('');
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });
});
