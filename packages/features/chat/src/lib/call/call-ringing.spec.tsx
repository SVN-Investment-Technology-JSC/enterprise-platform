import { renderHook } from '@testing-library/react';
import type { CallController } from './call-controller';
import { PICKUP_MIN_GAP_MS, useRingingPickup } from './call-ringing';

function fake() {
  const pickupRinging = jest.fn(async () => undefined);
  return { controller: { pickupRinging } as unknown as CallController, pickupRinging };
}
const setVisibility = (value: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
  document.dispatchEvent(new Event('visibilitychange'));
};

afterEach(() => setVisibility('visible'));

describe('useRingingPickup', () => {
  it('nhặt ngay khi trang khởi động', () => {
    const { controller, pickupRinging } = fake();
    renderHook(() => useRingingPickup(controller, true, true, () => 0));
    expect(pickupRinging).toHaveBeenCalledTimes(1);
  });

  it('realtime nối lại (connected đổi) thì nhặt lại, nhưng không dồn liên tiếp quá sát', () => {
    const { controller, pickupRinging } = fake();
    let clock = 0;
    const { rerender } = renderHook(({ connected }: { connected: boolean }) => useRingingPickup(controller, true, connected, () => clock), {
      initialProps: { connected: false },
    });
    expect(pickupRinging).toHaveBeenCalledTimes(1);
    clock = 100;
    rerender({ connected: true });
    expect(pickupRinging).toHaveBeenCalledTimes(1);
    clock = PICKUP_MIN_GAP_MS + 200;
    rerender({ connected: false });
    rerender({ connected: true });
    expect(pickupRinging.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('tab hiện lại thì nhặt; tab ẩn thì không', () => {
    const { controller, pickupRinging } = fake();
    let clock = 0;
    renderHook(() => useRingingPickup(controller, true, true, () => clock));
    pickupRinging.mockClear();
    clock = 10_000;
    setVisibility('hidden');
    expect(pickupRinging).not.toHaveBeenCalled();
    setVisibility('visible');
    expect(pickupRinging).toHaveBeenCalledTimes(1);
  });

  it('cửa sổ cuộc gọi riêng (enabled = false) không nhặt gì và không nghe sự kiện hiện lại', () => {
    const { controller, pickupRinging } = fake();
    renderHook(() => useRingingPickup(controller, false, true, () => 0));
    setVisibility('hidden');
    setVisibility('visible');
    expect(pickupRinging).not.toHaveBeenCalled();
  });

  it('gỡ nghe khi trang đóng', () => {
    const { controller, pickupRinging } = fake();
    const { unmount } = renderHook(() => useRingingPickup(controller, true, true, () => Date.now() + Math.random() * 1e9));
    pickupRinging.mockClear();
    unmount();
    setVisibility('hidden');
    setVisibility('visible');
    expect(pickupRinging).not.toHaveBeenCalled();
  });
});
