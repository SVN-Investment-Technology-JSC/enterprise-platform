'use client';

import { DOCUMENT_PAGE_SIZE_DEFAULT } from '@enterprise-platform/contracts-workspace';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useState } from 'react';
import styles from '../workspace.module.scss';
import { Choice } from './choice';
import { Tooltip } from './tooltip';

/** Cỡ trang chọn được (mặc định 50, trần của máy chủ 200). */
export const DOCUMENT_PAGE_SIZES = [25, 50, 100, 200] as const;
const STORAGE_KEY = 'workspace.documents.pageSize';

/** Cỡ trang nhớ theo trình duyệt (người dùng chọn 25 thì lần sau vẫn 25). */
export function useStoredPageSize(): [number, (size: number) => void] {
  const [size, setSize] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem(STORAGE_KEY));
      if ((DOCUMENT_PAGE_SIZES as readonly number[]).includes(saved)) return saved;
    } catch {
      // localStorage có thể bị chặn; dùng mặc định.
    }
    return DOCUMENT_PAGE_SIZE_DEFAULT;
  });
  return [
    size,
    (next) => {
      setSize(next);
      try {
        window.localStorage.setItem(STORAGE_KEY, String(next));
      } catch {
        // bỏ qua nếu không ghi được.
      }
    },
  ];
}

export interface DocumentPagerProps {
  readonly total: number;
  readonly offset: number;
  readonly pageSize: number;
  readonly loading?: boolean;
  /** Trang (bắt đầu từ 1). */
  readonly onPage: (page: number) => void;
  readonly onPageSize: (size: number) => void;
}

/**
 * Thanh phân trang gọn ở đáy khung bảng: "51–100 / 2.503", cỡ trang, đầu/trước/sau/cuối. Đứng ngoài vùng cuộn của bảng nên
 * luôn thấy, dù danh sách dài bao nhiêu.
 */
export function DocumentPager({ total, offset, pageSize, loading, onPage, onPageSize }: DocumentPagerProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pages, Math.floor(offset / pageSize) + 1);
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(total, offset + pageSize);
  const button = (label: string, target: number, disabled: boolean, icon: React.ReactNode) => (
    <Tooltip content={label}>
      <button
        type="button"
        className={styles.pagerButton}
        aria-label={label}
        disabled={disabled || loading}
        onClick={() => onPage(target)}
      >
        {icon}
      </button>
    </Tooltip>
  );
  return (
    <nav className={styles.documentPager} aria-label="Phân trang tài liệu">
      <span className={styles.muted} aria-live="polite">
        {from.toLocaleString('vi-VN')}–{to.toLocaleString('vi-VN')} / {total.toLocaleString('vi-VN')}
      </span>
      <span className={styles.documentPagerSize}>
        <span className={styles.muted}>Mỗi trang</span>
        <Choice
          label="Số dòng mỗi trang"
          selectOnly
          height={30}
          value={String(pageSize)}
          options={DOCUMENT_PAGE_SIZES.map((size) => ({ value: String(size), label: String(size) }))}
          onChange={(value) => onPageSize(Number(value) || DOCUMENT_PAGE_SIZE_DEFAULT)}
        />
      </span>
      {button('Trang đầu', 1, page <= 1, <ChevronsLeft size={15} />)}
      {button('Trang trước', page - 1, page <= 1, <ChevronLeft size={15} />)}
      <span className={styles.pagerPage}>
        {page}/{pages}
      </span>
      {button('Trang sau', page + 1, page >= pages, <ChevronRight size={15} />)}
      {button('Trang cuối', pages, page >= pages, <ChevronsRight size={15} />)}
    </nav>
  );
}
