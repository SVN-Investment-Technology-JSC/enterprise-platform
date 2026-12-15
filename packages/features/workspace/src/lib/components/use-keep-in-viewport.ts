import { useLayoutEffect, type RefObject } from 'react';

/** Chừa lề này giữa bảng nổi và mép khung nhìn. */
const VIEWPORT_MARGIN = 8;

/**
 * Phía dưới còn ít nhất chừng này (hoặc đủ cả bảng) thì giữ bảng mở xuống, chỉ giới hạn chiều cao và cuộn trong bảng;
 * ít hơn thì bảng thấp quá khó dùng, nên lật lên trên nút nếu phía trên rộng hơn.
 */
const MIN_USABLE_HEIGHT = 240;

/** Đánh dấu bảng đang bị giới hạn chiều cao bởi hàm này (để lần đo sau gỡ đúng phần mình đặt, không đụng style khác). */
const CLAMP_FLAG = 'keepInViewportClamp';

function resetVertical(element: HTMLElement): void {
  if (element.dataset[CLAMP_FLAG] === undefined) return;
  element.style.maxHeight = '';
  element.style.overflowY = '';
  delete element.dataset[CLAMP_FLAG];
}

function clampHeight(element: HTMLElement, height: number): void {
  element.style.maxHeight = `${Math.max(0, Math.floor(height))}px`;
  element.style.overflowY = 'auto';
  element.dataset[CLAMP_FLAG] = '';
}

/**
 * Đưa một bảng nổi (đang canh theo nút mở nó) lọt hẳn trong khung nhìn.
 * - Chiều ngang: dịch trái/phải; bảng rộng hơn khung nhìn thì ưu tiên mép trái (đọc được từ đầu).
 * - Chiều dọc (bảng mở xuống dưới nút): thiếu chỗ phía dưới thì giới hạn chiều cao và cuộn trong bảng; phía dưới quá chật
 *   (dưới 240px) mà phía trên rộng hơn thì lật lên trên nút (vẫn giới hạn chiều cao nếu phía trên cũng không đủ).
 * Dùng thuộc tính `translate`, `max-height`, `overflow-y` riêng nên không đụng tới `left`/`top`/`transform` của lớp CSS. Mỗi lần
 * gọi đo lại từ vị trí gốc (không cộng dồn lần trước) và giữ nguyên vị trí cuộn bên trong bảng.
 */
export function keepInViewport(element: HTMLElement, margin = VIEWPORT_MARGIN): void {
  const scrollTop = element.scrollTop;
  element.style.translate = '';
  resetVertical(element);
  const rect = element.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight || window.innerHeight;

  let shiftX = 0;
  if (rect.right > viewportWidth - margin) shiftX = viewportWidth - margin - rect.right;
  if (rect.left + shiftX < margin) shiftX = margin - rect.left;

  let shiftY = 0;
  const bottomLimit = viewportHeight - margin;
  const anchor = element.parentElement?.getBoundingClientRect();
  // Chỉ xử lý bảng mở xuống dưới nút (đỉnh bảng không ở trên nút); bảng tự mở lên trên đã có chỗ của nó.
  const opensDown = !anchor || rect.top >= anchor.top;
  if (opensDown && viewportHeight > 0 && rect.bottom > bottomLimit) {
    const spaceBelow = bottomLimit - rect.top;
    const gap = anchor ? Math.max(0, rect.top - anchor.bottom) : 0;
    const spaceAbove = anchor ? anchor.top - gap - margin : 0;
    if (spaceBelow >= Math.min(rect.height, MIN_USABLE_HEIGHT) || spaceBelow >= spaceAbove) {
      clampHeight(element, spaceBelow);
    } else {
      const height = Math.min(rect.height, spaceAbove);
      if (height < rect.height) clampHeight(element, height);
      shiftY = anchor ? anchor.top - gap - height - rect.top : 0;
    }
  }

  if (Math.abs(shiftX) >= 0.5 || Math.abs(shiftY) >= 0.5) {
    element.style.translate = `${Math.round(shiftX)}px ${Math.round(shiftY)}px`;
  }
  if (scrollTop) element.scrollTop = scrollTop;
}

/** Bảng nổi là con trực tiếp của ô chứa nút mở nó (`dialog` cho bảng lọc, `menu` cho danh sách chọn). */
const PANEL_SELECTOR = ':scope > [role="dialog"], :scope > [role="menu"]';

/**
 * Giữ bảng nổi (bộ lọc, menu, chọn cột…) trong khung nhìn ở mọi cỡ cửa sổ: đo lúc mở, đo lại khi đổi cỡ cửa sổ và khi cuộn
 * trang hoặc khung chứa (cuộn bên trong chính bảng thì bỏ qua).
 * `box` là ô chứa nút và bảng nổi (bảng canh theo ô này); `active` là cờ đang mở (bảng chỉ có trong DOM khi mở).
 */
export function useKeepInViewport(box: RefObject<HTMLElement | null>, active: boolean): void {
  useLayoutEffect(() => {
    const element = active ? box.current?.querySelector<HTMLElement>(PANEL_SELECTOR) : null;
    if (!element) return undefined;
    const fit = () => keepInViewport(element);
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && element.contains(event.target)) return;
      fit();
    };
    fit();
    window.addEventListener('resize', fit);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener('resize', fit);
      window.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, [box, active]);
}
