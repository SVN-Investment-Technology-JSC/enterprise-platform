import {
  LAUNCHER_MARGIN,
  LAUNCHER_POSITION_KEY,
  clampLauncherPosition,
  readLauncherPosition,
  writeLauncherPosition,
} from './launcher-position';

const size = { width: 54, height: 54 };
const viewport = { width: 1000, height: 700 };

describe('vị trí nút chat', () => {
  beforeEach(() => window.localStorage.clear());

  it('giữ nút trong màn hình, cách mép tối thiểu', () => {
    expect(clampLauncherPosition({ left: -50, top: -9 }, size, viewport)).toEqual({ left: LAUNCHER_MARGIN, top: LAUNCHER_MARGIN });
    expect(clampLauncherPosition({ left: 5000, top: 5000 }, size, viewport)).toEqual({ left: 1000 - 54 - LAUNCHER_MARGIN, top: 700 - 54 - LAUNCHER_MARGIN });
    expect(clampLauncherPosition({ left: 300, top: 200 }, size, viewport)).toEqual({ left: 300, top: 200 });
  });

  it('màn quá nhỏ vẫn không trả toạ độ âm', () => {
    expect(clampLauncherPosition({ left: 100, top: 100 }, size, { width: 40, height: 40 })).toEqual({ left: LAUNCHER_MARGIN, top: LAUNCHER_MARGIN });
  });

  it('lưu, đọc lại và xoá về mặc định', () => {
    expect(readLauncherPosition()).toBeNull();
    writeLauncherPosition({ left: 120, top: 80 });
    expect(readLauncherPosition()).toEqual({ left: 120, top: 80 });
    writeLauncherPosition(null);
    expect(readLauncherPosition()).toBeNull();
  });

  it('bỏ qua dữ liệu hỏng', () => {
    window.localStorage.setItem(LAUNCHER_POSITION_KEY, '{"left":"x"}');
    expect(readLauncherPosition()).toBeNull();
    window.localStorage.setItem(LAUNCHER_POSITION_KEY, 'không phải json');
    expect(readLauncherPosition()).toBeNull();
  });
});
