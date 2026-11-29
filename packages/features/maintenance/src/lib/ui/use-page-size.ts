'use client';

import { useCallback, useState } from 'react';

/** Cùng khoá lưu với `DataTable` (`maintenance.table.<tableId>.pageSize`), để bảng tự cắt trang vẫn nhớ số dòng như bảng mặc định. */
const STORAGE_PREFIX = 'maintenance.table.';
export const DEFAULT_PAGE_SIZES = [10, 20, 50, 100] as const;

/**
 * Số dòng mỗi trang cho bảng điều khiển phân trang từ ngoài (`pagination.controlled`): nhớ theo bảng trên máy này,
 * giá trị không nằm trong `options` thì dùng `fallback`.
 */
export function usePersistedPageSize(tableId: string, options: readonly number[] = DEFAULT_PAGE_SIZES, fallback = 20): [number, (next: number) => void] {
  const [size, setSize] = useState<number>(() => {
    if (typeof window === 'undefined') return fallback;
    try {
      const saved = Number(window.localStorage.getItem(`${STORAGE_PREFIX}${tableId}.pageSize`));
      return options.includes(saved) ? saved : fallback;
    } catch {
      return fallback;
    }
  });
  const update = useCallback(
    (next: number) => {
      setSize(next);
      try {
        window.localStorage.setItem(`${STORAGE_PREFIX}${tableId}.pageSize`, String(next));
      } catch {
        // Không nhớ được lựa chọn: vẫn dùng bình thường.
      }
    },
    [tableId],
  );
  return [size, update];
}
