/** Vị trí nút chat do người dùng kéo thả, nhớ theo trình duyệt. Chỉ là tiện ích cá nhân nên mọi lỗi lưu trữ đều bỏ qua. */
export interface LauncherPosition {
  readonly left: number;
  readonly top: number;
}

export const LAUNCHER_POSITION_KEY = 'ep.chat.launcher.position.v1';
/** Cách mép màn hình tối thiểu khi kéo, để nút không bị dính sát hay trượt ra ngoài. */
export const LAUNCHER_MARGIN = 8;
/** Kéo ít hơn ngưỡng này (px) vẫn tính là bấm, không phải kéo. */
export const LAUNCHER_DRAG_THRESHOLD = 5;

export function clampLauncherPosition(position: LauncherPosition, size: { width: number; height: number }, viewport: { width: number; height: number }): LauncherPosition {
  const maxLeft = Math.max(LAUNCHER_MARGIN, viewport.width - size.width - LAUNCHER_MARGIN);
  const maxTop = Math.max(LAUNCHER_MARGIN, viewport.height - size.height - LAUNCHER_MARGIN);
  return {
    left: Math.min(Math.max(position.left, LAUNCHER_MARGIN), maxLeft),
    top: Math.min(Math.max(position.top, LAUNCHER_MARGIN), maxTop),
  };
}

export function readLauncherPosition(): LauncherPosition | null {
  try {
    const raw = window.localStorage.getItem(LAUNCHER_POSITION_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<LauncherPosition>;
    return Number.isFinite(value.left) && Number.isFinite(value.top) ? { left: value.left as number, top: value.top as number } : null;
  } catch {
    return null;
  }
}

export function writeLauncherPosition(position: LauncherPosition | null): void {
  try {
    if (position) window.localStorage.setItem(LAUNCHER_POSITION_KEY, JSON.stringify(position));
    else window.localStorage.removeItem(LAUNCHER_POSITION_KEY);
  } catch {
    /* Bộ nhớ trình duyệt bị chặn: nút quay về vị trí mặc định ở lần tải sau. */
  }
}
