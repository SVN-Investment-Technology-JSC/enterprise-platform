import { useLayoutEffect, type RefObject } from 'react';

/** Chừa lề này giữa bảng nổi và mép khung nhìn. */
const VIEWPORT_MARGIN = 8;

/**
 * Dịch ngang một bảng nổi (đang canh theo nút mở nó) cho lọt hẳn trong khung nhìn. Dùng thuộc tính `translate` nên không
 * đụng tới `left`/`right`/`transform` của lớp CSS. Bảng rộng hơn khung nhìn thì ưu tiên mép trái (đọc được từ đầu).
 */
export function keepInViewport(element: HTMLElement, margin = VIEWPORT_MARGIN): void {
  element.style.translate = '';
  const rect = element.getBoundingClientRect();
  const viewport = document.documentElement.clientWidth;
  let shift = 0;
  if (rect.right > viewport - margin) shift = viewport - margin - rect.right;
  if (rect.left + shift < margin) shift = margin - rect.left;
  if (Math.abs(shift) >= 0.5) element.style.translate = `${Math.round(shift)}px 0`;
}

/** Bảng nổi là con trực tiếp của ô chứa nút mở nó (`dialog` cho bảng lọc, `menu` cho danh sách chọn). */
const PANEL_SELECTOR = ':scope > [role="dialog"], :scope > [role="menu"]';

/**
 * Giữ bảng nổi (bộ lọc, menu, chọn cột…) trong khung nhìn ở mọi bề rộng cửa sổ: đo lúc mở và đo lại khi đổi cỡ cửa sổ.
 * `box` là ô chứa nút và bảng nổi (bảng canh theo ô này); `active` là cờ đang mở (bảng chỉ có trong DOM khi mở).
 */
export function useKeepInViewport(box: RefObject<HTMLElement | null>, active: boolean): void {
  useLayoutEffect(() => {
    const element = active ? box.current?.querySelector<HTMLElement>(PANEL_SELECTOR) : null;
    if (!element) return undefined;
    const fit = () => keepInViewport(element);
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [box, active]);
}
