'use client';

import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Bề rộng thật của một phần tử (ResizeObserver); chưa đo được thì `fallback`. */
export function useElementWidth(ref: RefObject<HTMLElement | null>, fallback = 1200): number {
  const [width, setWidth] = useState(fallback);
  useIsoLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Chưa có bố cục thật (0px, ví dụ trong jsdom) thì giữ giá trị dự phòng.
    const update = () => {
      const measured = Math.round(element.getBoundingClientRect().width);
      if (measured > 0) setWidth(measured);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return node;
  }
  return null;
}

/**
 * Đặt chiều cao phần tử = phần còn lại của cửa sổ tính từ mép trên của nó, trừ phần đệm dưới của vùng cuộn chứa nó, để khung Mail vừa đúng
 * một màn hình dưới thanh của shell. Vùng cuộn ngoài bị khoá (overflow hidden, cuộn về 0 nếu có gì kéo nó) suốt thời gian màn Mail còn mở:
 * trong Mail chỉ các vùng bên trong cuộn, trang ngoài không bao giờ trôi (ví dụ khi trình soạn hay hộp thoại focus).
 */
export function useFillHeight(ref: RefObject<HTMLElement | null>, min = 420): void {
  useIsoLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const holder = scrollParent(element);
    const previous = holder?.style.overflowY ?? '';
    if (holder) holder.style.overflowY = 'hidden';
    const pin = () => {
      if (holder && holder.scrollTop !== 0) holder.scrollTop = 0;
      if (document.scrollingElement && document.scrollingElement.scrollTop !== 0) document.scrollingElement.scrollTop = 0;
    };
    const apply = () => {
      pin();
      const top = element.getBoundingClientRect().top;
      const bottomPad = holder ? Number.parseFloat(getComputedStyle(holder).paddingBottom) || 0 : 0;
      element.style.height = `${Math.max(min, Math.floor(window.innerHeight - top - bottomPad - 1))}px`;
    };
    apply();
    window.addEventListener('resize', apply);
    holder?.addEventListener('scroll', pin);
    window.addEventListener('scroll', pin);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(apply);
    // Phần tử phía trên (đường dẫn, tiêu đề) đổi cao thì mép trên đổi: quan sát cả vùng chứa và body.
    if (observer) {
      if (element.parentElement) observer.observe(element.parentElement);
      observer.observe(document.body);
    }
    return () => {
      window.removeEventListener('resize', apply);
      window.removeEventListener('scroll', pin);
      holder?.removeEventListener('scroll', pin);
      observer?.disconnect();
      if (holder) holder.style.overflowY = previous;
    };
  }, [ref, min]);
}
