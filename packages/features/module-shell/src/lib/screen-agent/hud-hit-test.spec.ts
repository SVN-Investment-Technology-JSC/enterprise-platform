import { HUD_HIT_THROUGH_ATTRIBUTE, withHudHitThrough } from './hud-hit-test';

const isOn = () => document.documentElement.hasAttribute(HUD_HIT_THROUGH_ATTRIBUTE);

describe('withHudHitThrough', () => {
  it('chỉ bật trong lúc dò, gỡ cả khi phép dò ném lỗi', () => {
    expect(withHudHitThrough(isOn)).toBe(true);
    expect(isOn()).toBe(false);
    expect(() =>
      withHudHitThrough(() => {
        throw new Error('dò lỗi');
      }),
    ).toThrow('dò lỗi');
    expect(isOn()).toBe(false);
  });
});
