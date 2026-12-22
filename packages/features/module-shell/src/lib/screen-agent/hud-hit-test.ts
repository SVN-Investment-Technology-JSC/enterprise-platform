/** Có trên `<html>` thì thanh trạng thái Trợ lý (kể cả thẻ xác nhận) trong suốt với `elementFromPoint`. */
export const HUD_HIT_THROUGH_ATTRIBUTE = 'data-screen-agent-hit-through';

/**
 * Dò phần tử tại một điểm mà không bị thanh trạng thái che: thanh nằm trên đỉnh trang, nếu không nút bên dưới bị coi là
 * vùng cấm và Trợ lý không bấm được. `probe` phải chạy đồng bộ, nhờ vậy người dùng không bao giờ thấy thanh mất tương tác.
 */
export function withHudHitThrough<T>(probe: () => T): T {
  const root = document.documentElement;
  root.setAttribute(HUD_HIT_THROUGH_ATTRIBUTE, '');
  try {
    return probe();
  } finally {
    root.removeAttribute(HUD_HIT_THROUGH_ATTRIBUTE);
  }
}
