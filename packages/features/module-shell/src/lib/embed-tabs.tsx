'use client';

import { useEffect, useRef } from 'react';
import type { ModuleNavItem } from './module-shell.types';
import styles from './embed-tabs.module.css';

/**
 * Thanh chuyển màn nằm ngang cho khu nhúng trong trợ lý máy tính (Công văn...): trang nhúng không có thanh bên điều hướng, nên các mục của
 * `nav` hiện thành một dải tab cuộn ngang ở đầu khung. Mục `hidden` không hiện; mục thuộc menu cha vẫn hiện (phẳng). Tab đang chọn tự cuộn
 * vào vùng nhìn thấy. Khung hẹp (khoảng 360px) vẫn dùng được: chữ một dòng, dải cuộn ngang thay vì ngắt dòng.
 */
export function EmbedTabs<TViewId extends string>({
  nav,
  view,
  onChange,
  label,
}: {
  readonly nav: readonly ModuleNavItem<TViewId>[];
  readonly view: TViewId;
  readonly onChange: (next: TViewId) => void;
  readonly label: string;
}) {
  const items = nav.filter((item) => !item.hidden);
  const active = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [view]);
  if (items.length < 2) return null;
  return (
    <nav className={styles['bar']} aria-label={label}>
      <div className={styles['scroll']} role="tablist" aria-orientation="horizontal">
        {items.map((item) => {
          const selected = item.id === view;
          return (
            <button
              key={item.id}
              ref={selected ? active : undefined}
              type="button"
              role="tab"
              aria-selected={selected}
              className={`${styles['tab']} ${selected ? styles['tabActive'] : ''}`}
              onClick={() => onChange(item.id)}
            >
              <span className={styles['label']}>{item.label}</span>
              {item.badge !== undefined && item.badge !== 0 ? <span className={styles['badge']}>{item.badge}</span> : null}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
