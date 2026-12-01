'use client';

import { useEffect, useState } from 'react';

/** Màn hẹp (điện thoại): lưới tháng co lại, bấm ngày mở danh sách thay vì tạo lịch. */
export function useIsNarrow(maxWidth = 640): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(`(max-width: ${maxWidth}px)`);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, [maxWidth]);
  return narrow;
}
