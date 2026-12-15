'use client';

import { useCallback, useEffect, useState } from 'react';

/**
 * Bề rộng (px) của một phần tử, theo dõi khi đổi kích thước. Dùng ref dạng hàm vì phần tử có thể xuất hiện muộn (sau khi tải
 * xong cấu hình). Trình duyệt không có ResizeObserver (hoặc chưa đo) thì `width` là `null`.
 */
export function useElementWidth<T extends HTMLElement>(): { readonly ref: (element: T | null) => void; readonly width: number | null } {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const ref = useCallback((node: T | null) => setElement(node), []);
  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') {
      setWidth(null);
      return undefined;
    }
    const update = () => setWidth(Math.round(element.getBoundingClientRect().width));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return { ref, width };
}
