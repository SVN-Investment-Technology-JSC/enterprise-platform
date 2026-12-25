'use client';

import { ConversationMenu, type MenuItemSpec } from '@enterprise-platform/feature-chat';
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';

/**
 * Thanh đầu khung chat khách co theo bề rộng KHUNG (không theo màn hình): khung từ mức này trở xuống (điện thoại, khung chat nổi hẹp, trợ lý 800px có khung chat
 * ~500px) chỉ giữ ảnh + tên + nút chính + "⋯", các nút phụ vào menu "⋯" để tên khách / công ty không bị cắt. Khung rộng hơn (vd. khung nổi của web 1280, ~584px)
 * giữ nguyên đủ nút như cũ.
 */
export const TIGHT_HEADER_PX = 560;

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * Đo bề rộng phần tử gắn `ref` (ResizeObserver): `true` khi ≤ `max`. Chưa đo được (máy chủ, môi trường không có ResizeObserver) thì `false` — giữ bố cục rộng.
 */
export function useTightFrame<T extends HTMLElement>(max = TIGHT_HEADER_PX): [(element: T | null) => void, boolean] {
  const [element, setElement] = useState<T | null>(null);
  const [tight, setTight] = useState(false);
  useIsoLayoutEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      if (width > 0) setTight(width <= max);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, max]);
  return [setElement, tight];
}

/** Nhãn chung của nút "⋯" ở đầu khung chat khách (giữ cố định để phím đọc màn hình và test tìm được). */
export const HEADER_MORE_LABEL = 'Thêm thao tác hội thoại';

/**
 * Menu "⋯" neo dưới nút được bấm (menu chung của ERP: đóng khi bấm ra ngoài / Esc, có menu con). `toggle(nút, mục)` mở (lấy mục lúc mở) / đóng; `menu` đặt vào cây.
 */
export function useHeaderMenu(): { readonly open: boolean; readonly toggle: (anchor: Element | null | undefined, items: readonly MenuItemSpec[]) => void; readonly menu: ReactNode } {
  const [state, setState] = useState<{ x: number; y: number; items: readonly MenuItemSpec[] } | null>(null);
  const toggle = (anchor: Element | null | undefined, items: readonly MenuItemSpec[]) => {
    if (state || items.length === 0) {
      setState(null);
      return;
    }
    const rect = anchor?.getBoundingClientRect();
    setState({ x: (rect?.right ?? 0) - 4, y: (rect?.bottom ?? 0) + 2, items });
  };
  const menu = state ? <ConversationMenu x={state.x} y={state.y} label={HEADER_MORE_LABEL} items={state.items} onClose={() => setState(null)} /> : null;
  return { open: state !== null, toggle, menu };
}
