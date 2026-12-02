'use client';

import { useEffect, useRef, useState } from 'react';
import { ROWS_PER_PAGE_FALLBACK, TABLE_HEAD_HEIGHT, rowsPerPage } from './approval-list-model';

const DEBOUNCE_MS = 120;
/** Từ bề rộng này trở xuống bảng chuyển sang thẻ xếp dọc (điện thoại). */
export const NARROW_QUERY = '(max-width: 767px)';
const BOTTOM_GAP = 16;
const MIN_FRAME = 380;

/** Màn hẹp (điện thoại): hiện thẻ thay bảng. Môi trường không có `matchMedia` (kiểm thử) coi là màn rộng. */
export function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return narrow;
}

/**
 * Cho khung bảng vừa khít phần còn lại của màn hình (không cuộn dọc hai tầng) và tự tính số dòng mỗi trang theo chiều
 * cao vùng bảng: đặt `frameRef` lên khung, `areaRef` lên vùng cuộn chứa bảng. Tính lại (có debounce) khi đổi cỡ cửa
 * sổ hoặc cỡ vùng bảng. Chưa đo được (môi trường không có kích thước) thì dùng số dòng mặc định.
 * `enabled` false (màn hẹp): không đặt chiều cao, số dòng mặc định.
 */
export function useTableFit(enabled: boolean) {
  const frameRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const [pageSize, setPageSize] = useState(ROWS_PER_PAGE_FALLBACK);
  const [frameHeight, setFrameHeight] = useState<number | undefined>(undefined);

  useEffect(() => {
    if (!enabled) {
      setFrameHeight(undefined);
      setPageSize(ROWS_PER_PAGE_FALLBACK);
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const measureFrame = () => {
      const frame = frameRef.current;
      if (!frame) return;
      const docTop = frame.getBoundingClientRect().top + window.scrollY;
      setFrameHeight(Math.max(MIN_FRAME, Math.floor(window.innerHeight - docTop - BOTTOM_GAP)));
    };
    const measureRows = () => {
      const area = areaRef.current;
      if (!area) return;
      const head = area.querySelector('thead');
      const headerHeight = head ? head.getBoundingClientRect().height || TABLE_HEAD_HEIGHT : TABLE_HEAD_HEIGHT;
      setPageSize(rowsPerPage({ areaHeight: area.clientHeight, headerHeight }));
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        measureFrame();
        measureRows();
      }, DEBOUNCE_MS);
    };
    measureFrame();
    measureRows();
    window.addEventListener('resize', schedule);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined' && areaRef.current) {
      observer = new ResizeObserver(schedule);
      observer.observe(areaRef.current);
    }
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('resize', schedule);
      observer?.disconnect();
    };
  }, [enabled]);

  return { frameRef, areaRef, pageSize, frameHeight };
}
