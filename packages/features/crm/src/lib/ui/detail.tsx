'use client';

import { ArrowLeft } from 'lucide-react';
import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import styles from './kit.module.scss';

/**
 * Đầu trang chi tiết: liên kết quay lại danh sách, mã + trạng thái, tên lớn, một hàng thông tin chính (khách hàng,
 * người phụ trách, ngày...) và các nút thao tác bên phải. Nút chính (đổi trạng thái, gửi duyệt) đứng cuối, xanh.
 */
export function DetailHeader({
  backLabel,
  onBack,
  code,
  status,
  eyebrow,
  title,
  meta,
  actions,
}: {
  /** Ví dụ "Báo giá" thì nút ghi "Báo giá" kèm mũi tên quay lại. */
  backLabel: string;
  onBack: () => void;
  code?: string | null;
  status?: ReactNode;
  /** Thêm chữ cạnh mã (loại, phiên bản...). */
  eyebrow?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className={styles.detailHeader}>
      <button type="button" className={styles.backLink} onClick={onBack}>
        <ArrowLeft size={14} /> {backLabel}
      </button>
      <div className={styles.detailTop}>
        <div className={styles.detailIdentity}>
          {code || status || eyebrow ? (
            <div className={styles.detailEyebrow}>
              {code ? <span className={styles.detailCode}>{code}</span> : null}
              {status}
              {eyebrow}
            </div>
          ) : null}
          <h1 className={styles.detailName}>{title}</h1>
          {meta ? <div className={styles.detailMeta}>{meta}</div> : null}
        </div>
        {actions ? <div className={styles.detailActions}>{actions}</div> : null}
      </div>
    </header>
  );
}

/** Một mục trong hàng thông tin dưới tên: biểu tượng nhỏ + chữ. */
export function MetaItem({ icon, children, title }: { icon?: ReactNode; children: ReactNode; title?: string }) {
  return (
    <span className={styles.detailMetaItem} title={title}>
      {icon}
      {children}
    </span>
  );
}

/** Thân trang chi tiết: cột chính (tab, bảng) và cột phải 320px (tóm tắt, người, các bước). Màn hẹp xếp dọc. */
export function DetailLayout({ main, aside }: { main: ReactNode; aside?: ReactNode }) {
  return (
    <div className={aside ? styles.detailBody : `${styles.detailBody} ${styles.detailBodySingle}`}>
      <div className={styles.detailMain}>{main}</div>
      {aside ? <aside className={styles.detailAside}>{aside}</aside> : null}
    </div>
  );
}

export function DetailPage({ children }: { children: ReactNode }) {
  return <div className={styles.detail}>{children}</div>;
}

/** Lưới "nhãn: giá trị" (`columns` cột, mặc định 2). Giá trị trống hiện gạch mờ, không để trắng. */
export function InfoList({ columns = 2, children }: { columns?: 1 | 2 | 3 | 4; children: ReactNode }) {
  return (
    <dl className={styles.infoList} style={{ '--info-cols': columns } as CSSProperties}>
      {children}
    </dl>
  );
}

export function InfoItem({ label, children, wide }: { label: string; children?: ReactNode; wide?: boolean }) {
  const empty = children === null || children === undefined || children === '' || children === false;
  return (
    <div className={wide ? `${styles.infoItem} ${styles.infoItemWide}` : styles.infoItem}>
      <dt className={styles.infoLabel}>{label}</dt>
      <dd className={styles.infoValue}>{empty ? <span className={styles.infoEmpty}>—</span> : children}</dd>
    </div>
  );
}

export interface TabItem<T extends string> {
  readonly id: T;
  readonly label: string;
  /** Số đếm cạnh nhãn (người liên hệ, tài liệu...). */
  readonly count?: number;
  readonly hidden?: boolean;
}

/**
 * Thanh tab gạch chân. Mũi tên trái/phải chuyển tab (chuẩn ARIA tablist). Nội dung tab đặt trong
 * `<div role="tabpanel">` do trang tự dựng.
 */
export function TabBar<T extends string>({
  tabs,
  value,
  onChange,
  'aria-label': ariaLabel,
}: {
  tabs: readonly TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  'aria-label': string;
}) {
  const visible = tabs.filter((tab) => !tab.hidden);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + visible.length) % visible.length;
    refs.current[next]?.focus();
    onChange(visible[next].id);
  };
  return (
    <div className={styles.tabBar} role="tablist" aria-label={ariaLabel}>
      {visible.map((tab, index) => (
        <button
          key={tab.id}
          ref={(node) => {
            refs.current[index] = node;
          }}
          type="button"
          role="tab"
          aria-selected={tab.id === value}
          tabIndex={tab.id === value ? 0 : -1}
          className={tab.id === value ? styles.tabItemActive : styles.tabItem}
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => onKeyDown(event, index)}
        >
          {tab.label}
          {tab.count !== undefined ? <span className={styles.tabCount}>{tab.count}</span> : null}
        </button>
      ))}
    </div>
  );
}
