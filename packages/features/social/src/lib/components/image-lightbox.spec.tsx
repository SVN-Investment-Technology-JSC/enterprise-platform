/**
 * @jest-environment jsdom
 */
/// <reference lib="dom" />
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ImageLightbox, SingleImageLightbox, type LightboxImage } from './image-lightbox';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const img = (n: number): LightboxImage => ({ key: `k${n}`, url: `https://f.test/${n}.jpg`, alt: `anh${n}.jpg`, fileName: `anh${n}.jpg` });

let host: HTMLDivElement;
let root: Root;
let openSpy: jest.SpyInstance;

function Harness({ images }: { readonly images: readonly LightboxImage[] }) {
  const [index, setIndex] = useState<number>();
  return createElement(
    'div',
    null,
    createElement('button', { type: 'button', id: 'opener', onClick: () => setIndex(0) }, 'Mở'),
    index !== undefined
      ? images.length === 1
        ? createElement(SingleImageLightbox, { image: images[0], onClose: () => setIndex(undefined) })
        : createElement(ImageLightbox, { images, index, onIndex: setIndex, onClose: () => setIndex(undefined) })
      : null,
  );
}

const dialog = () => document.body.querySelector('[role="dialog"]');
const key = (k: string) => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
const click = (el: Element | null) => act(() => void (el as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true })));

function mount(images: readonly LightboxImage[]) {
  act(() => root.render(createElement(Harness, { images })));
  const opener = host.querySelector('#opener') as HTMLButtonElement;
  opener.focus();
  click(opener);
  return opener;
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  openSpy = jest.spyOn(window, 'open').mockImplementation(() => null);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  openSpy.mockRestore();
});

describe('ImageLightbox', () => {
  it('mở modal trong trang, không window.open, khoá cuộn nền', () => {
    mount([img(1)]);
    expect(dialog()).not.toBeNull();
    expect(document.body.style.overflow).toBe('hidden');
    expect(openSpy).not.toHaveBeenCalled();
    expect(dialog()?.querySelector('img')?.getAttribute('src')).toBe('https://f.test/1.jpg');
  });

  it('Esc đóng, trả focus và mở lại cuộn nền', () => {
    const opener = mount([img(1)]);
    key('Escape');
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).not.toBe('hidden');
  });

  it('nút X và bấm nền đóng; bấm ảnh thì không đóng', () => {
    mount([img(1)]);
    act(() => void dialog()?.querySelector('img')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(dialog()).not.toBeNull();
    click(dialog()?.querySelector('[aria-label="Đóng"]') ?? null);
    expect(dialog()).toBeNull();
    click(host.querySelector('#opener'));
    act(() => void dialog()?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(dialog()).toBeNull();
  });

  it('một ảnh: không có mũi tên, số trang; ←/→ không làm gì', () => {
    mount([img(1)]);
    expect(dialog()?.querySelector('[aria-label="Ảnh sau"]')).toBeNull();
    expect(dialog()?.textContent).not.toMatch(/\d\/\d/);
    key('ArrowRight');
    expect(dialog()?.querySelector('img')?.getAttribute('src')).toBe('https://f.test/1.jpg');
  });

  it('nhiều ảnh: nút và phím chuyển ảnh, vòng tròn, hiện số trang', () => {
    mount([img(1), img(2), img(3)]);
    expect(dialog()?.textContent).toContain('1/3');
    click(dialog()?.querySelector('[aria-label="Ảnh sau"]') ?? null);
    expect(dialog()?.textContent).toContain('2/3');
    key('ArrowRight');
    key('ArrowRight');
    expect(dialog()?.textContent).toContain('1/3');
    key('ArrowLeft');
    expect(dialog()?.textContent).toContain('3/3');
    expect(dialog()?.querySelector('img')?.getAttribute('src')).toBe('https://f.test/3.jpg');
  });

  it('có nút mở tab mới và tải xuống; Tab giữ focus trong hộp', () => {
    mount([img(1), img(2)]);
    const links = dialog()?.querySelectorAll('a');
    expect(links?.[0].getAttribute('target')).toBe('_blank');
    expect(links?.[1].hasAttribute('download')).toBe(true);
    const close = dialog()?.querySelector('[aria-label="Đóng"]') as HTMLElement;
    expect(document.activeElement).toBe(close);
    (dialog()?.querySelector('[aria-label="Ảnh sau"]') as HTMLElement).focus();
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => void document.dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(dialog()?.querySelector('a'));
  });
});
