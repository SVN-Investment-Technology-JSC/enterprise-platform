/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LottieSticker, STICKER_LOOPS } from './lottie-sticker';
import * as loader from './lottie-loader';

jest.mock('./lottie-loader');
const mocked = loader as jest.Mocked<typeof loader>;

function fakeAnimation() {
  const handlers: Record<string, () => void> = {};
  return {
    totalFrames: 100,
    play: jest.fn(),
    stop: jest.fn(),
    destroy: jest.fn(),
    goToAndStop: jest.fn(),
    addEventListener: jest.fn((name: string, callback: () => void) => {
      handlers[name] = callback;
    }),
    handlers,
  };
}

let animation: ReturnType<typeof fakeAnimation>;
let loadAnimation: jest.Mock;
let observers: { callback: IntersectionObserverCallback; disconnect: jest.Mock }[] = [];

function mockMotion(reduced: boolean) {
  window.matchMedia = jest.fn((query: string) => ({ matches: reduced && query.includes('reduce'), media: query, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  animation = fakeAnimation();
  loadAnimation = jest.fn(() => animation);
  mocked.loadStickerJson.mockResolvedValue('{"layers":[1]}');
  mocked.loadLottiePlayer.mockResolvedValue({ loadAnimation } as never);
  mockMotion(false);
  observers = [];
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = jest.fn((callback: IntersectionObserverCallback) => {
    const observer = { callback, observe: jest.fn(), disconnect: jest.fn() };
    observers.push(observer);
    return observer;
  });
});

const root = () => document.querySelector('[data-sticker]') as HTMLElement;
const show = (isIntersecting: boolean) =>
  act(async () => {
    for (const observer of observers) observer.callback([{ isIntersecting } as IntersectionObserverEntry], observer as unknown as IntersectionObserver);
  });

describe('LottieSticker', () => {
  it('hiện emoji tương ứng cho tới khi hoạt ảnh sẵn sàng, rồi phát đúng số lần và dừng ở dáng nghỉ', async () => {
    render(<LottieSticker id="noto-1f600" size={100} />);
    expect(root().textContent).toBe(String.fromCodePoint(0x1f600));
    expect(root().dataset.state).toBe('loading');
    // Chưa vào khung nhìn thì chưa tải gì.
    expect(mocked.loadStickerJson).not.toHaveBeenCalled();
    await show(true);
    await waitFor(() => expect(root().dataset.state).toBe('ready'));
    expect(loadAnimation).toHaveBeenCalledWith(expect.objectContaining({ renderer: 'svg', loop: STICKER_LOOPS - 1, autoplay: false }));
    expect(animation.play).toHaveBeenCalledTimes(1);
    expect(root().textContent).toBe('');
    // Hết số lần phát: về dáng nghỉ.
    animation.handlers.complete?.();
    expect(animation.goToAndStop).toHaveBeenLastCalledWith(0, true);
  });

  it('tải lỗi thì giữ emoji dự phòng, không lỗi', async () => {
    mocked.loadStickerJson.mockResolvedValue(null);
    render(<LottieSticker id="noto-2764_fe0f" size={64} />);
    await show(true);
    await waitFor(() => expect(root().dataset.state).toBe('fallback'));
    expect(root().textContent).toBe(String.fromCodePoint(0x2764, 0xfe0f));
    expect(loadAnimation).not.toHaveBeenCalled();
  });

  it('thư viện lottie lỗi thì cũng dùng emoji dự phòng', async () => {
    mocked.loadLottiePlayer.mockRejectedValue(new Error('chunk'));
    render(<LottieSticker id="noto-1f600" size={64} />);
    await show(true);
    await waitFor(() => expect(root().dataset.state).toBe('fallback'));
  });

  it('tôn trọng prefers-reduced-motion: không phát, đứng ở dáng nghỉ', async () => {
    mockMotion(true);
    render(<LottieSticker id="noto-1f600" size={64} />);
    await show(true);
    await waitFor(() => expect(root().dataset.state).toBe('ready'));
    expect(animation.play).not.toHaveBeenCalled();
    expect(animation.goToAndStop).toHaveBeenCalledWith(0, true);
    fireEvent.click(root());
    expect(animation.play).not.toHaveBeenCalled();
  });

  it('rời khung nhìn thì huỷ hoạt ảnh (luồng tin dài vẫn nhẹ); vào lại thì dựng lại', async () => {
    render(<LottieSticker id="noto-1f600" size={64} />);
    await show(true);
    await waitFor(() => expect(loadAnimation).toHaveBeenCalledTimes(1));
    await show(false);
    expect(animation.destroy).toHaveBeenCalledTimes(1);
    expect(root().dataset.state).toBe('loading');
    animation = fakeAnimation();
    loadAnimation.mockImplementation(() => animation);
    await show(true);
    await waitFor(() => expect(loadAnimation).toHaveBeenCalledTimes(2));
    expect(animation.play).toHaveBeenCalled();
  });

  it('bấm vào để phát lại (chế độ vài lần)', async () => {
    render(<LottieSticker id="noto-1f600" size={64} />);
    await show(true);
    await waitFor(() => expect(root().dataset.state).toBe('ready'));
    animation.play.mockClear();
    fireEvent.click(root());
    expect(animation.goToAndStop).toHaveBeenLastCalledWith(0, true);
    expect(animation.play).toHaveBeenCalledTimes(1);
  });

  it('chế độ rê chuột: chỉ phát khi đang chọn', async () => {
    const view = render(<LottieSticker id="noto-1f600" size={64} mode="hover" />);
    await show(true);
    await waitFor(() => expect(root().dataset.state).toBe('ready'));
    expect(animation.play).not.toHaveBeenCalled();
    view.rerender(<LottieSticker id="noto-1f600" size={64} mode="hover" active />);
    expect(animation.play).toHaveBeenCalledTimes(1);
    view.rerender(<LottieSticker id="noto-1f600" size={64} mode="hover" active={false} />);
    expect(animation.goToAndStop).toHaveBeenLastCalledWith(0, true);
  });

  it('chế độ tĩnh không phát, huỷ khi gỡ', async () => {
    const view = render(<LottieSticker id="noto-1f600" mode="still" />);
    await show(true);
    await waitFor(() => expect(root().dataset.state).toBe('ready'));
    expect(animation.play).not.toHaveBeenCalled();
    view.unmount();
    expect(animation.destroy).toHaveBeenCalled();
    expect(screen.queryByText(String.fromCodePoint(0x1f600))).toBeNull();
  });
});
