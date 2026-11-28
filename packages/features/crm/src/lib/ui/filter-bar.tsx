'use client';

import { Search, X } from 'lucide-react';
import type { ReactNode } from 'react';
import styles from './kit.module.scss';

/**
 * Thanh lọc đầu bảng: ô tìm, các ô lọc (`SearchableSelect` bọc trong `FilterItem`), nút "Xoá bộ lọc" chỉ hiện khi
 * đang lọc, và vùng bên phải (`end`) cho nút phụ như Xuất Excel. Đặt ngay trong thẻ bảng, trên tiêu đề cột.
 */
export function FilterBar({
  children,
  active,
  onReset,
  end,
  loose,
  'aria-label': ariaLabel = 'Bộ lọc',
}: {
  children?: ReactNode;
  /** Đang có điều kiện lọc nào khác mặc định: hiện nút Xoá bộ lọc. */
  active?: boolean;
  onReset?: () => void;
  end?: ReactNode;
  /** Không viền dưới, không nền (đặt ngoài thẻ bảng). */
  loose?: boolean;
  'aria-label'?: string;
}) {
  return (
    <div className={loose ? `${styles.filterBar} ${styles.filterBarLoose}` : styles.filterBar} role="search" aria-label={ariaLabel}>
      {children}
      {active && onReset ? (
        <button type="button" className={styles.filterReset} onClick={onReset}>
          <X size={14} /> Xoá bộ lọc
        </button>
      ) : null}
      {end ? <div className={styles.filterEnd}>{end}</div> : null}
    </div>
  );
}

/** Ô tìm có kính lúp và nút xoá; gõ là lọc (trang tự trễ 300–350ms trước khi gọi API). */
export function SearchInput({
  value,
  onChange,
  placeholder = 'Tìm…',
  'aria-label': ariaLabel,
  maxLength = 100,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  'aria-label'?: string;
  maxLength?: number;
}) {
  return (
    <div className={styles.filterSearch}>
      <Search size={15} className={styles.filterSearchIcon} aria-hidden />
      <input
        className={styles.filterSearchInput}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && value) {
            event.stopPropagation();
            onChange('');
          }
        }}
      />
      {value ? (
        <button type="button" className={styles.filterSearchClear} aria-label="Xoá ô tìm" onClick={() => onChange('')}>
          <X size={14} />
        </button>
      ) : null}
    </div>
  );
}

/** Ô lọc có độ rộng chuẩn trong `FilterBar`. */
export function FilterItem({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <div className={wide ? styles.filterItemWide : styles.filterItem}>{children}</div>;
}

export interface ChipOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly count?: number;
}

/** Nhóm nút chọn nhanh một giá trị (Tất cả / Đang mở / Quá hạn...), có số đếm nếu biết. */
export function ChipGroup<T extends string>({
  options,
  value,
  onChange,
  'aria-label': ariaLabel,
}: {
  options: readonly ChipOption<T>[];
  value: T;
  onChange: (value: T) => void;
  'aria-label': string;
}) {
  return (
    <div className={styles.chips} role="radiogroup" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          className={option.value === value ? styles.chipActive : styles.chip}
          onClick={() => onChange(option.value)}
        >
          {option.label}
          {option.count !== undefined ? <span className={styles.chipCount}>{option.count}</span> : null}
        </button>
      ))}
    </div>
  );
}
