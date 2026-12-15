'use client';

import { ChevronDown, Settings2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import tabStyles from './project-tabs.module.scss';
import { useKeepInViewport } from './use-keep-in-viewport';

export interface ProjectTabBarItem {
  readonly id: string;
  readonly label: string;
  /** Số dự án của tab; vắng khi chưa đếm được (danh sách chưa tải, hay thiếu dữ liệu người xem). */
  readonly count?: number;
}

export interface ProjectTabBarProps {
  /** Tab hiện trên thanh, theo thứ tự (gồm cả tab đang xem nếu nó không nằm trong số tab bật). */
  readonly tabs: readonly ProjectTabBarItem[];
  /** Tab có sẵn hoặc tự tạo nhưng đang tắt, liệt kê trong menu "Tab khác". */
  readonly more: readonly ProjectTabBarItem[];
  readonly activeId: string;
  readonly onSelect: (id: string) => void;
  readonly onCustomize: () => void;
}

/**
 * Thanh tab ngang của Danh sách dự án: cuộn ngang khi nhiều tab, kèm số dự án mỗi tab, và menu "Tab khác" (xem nhanh một tab
 * đang tắt, hoặc mở cửa sổ "Tuỳ chỉnh").
 */
export function ProjectTabBar({ tabs, more, activeId, onSelect, onCustomize }: ProjectTabBarProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useKeepInViewport(box, open);
  const activeTab = useRef<HTMLButtonElement>(null);

  // Tab đang xem luôn nằm trong khung nhìn khi thanh phải cuộn.
  useEffect(() => {
    activeTab.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeId]);

  // Bấm ra ngoài hoặc Esc thì đóng menu.
  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', close, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className={tabStyles.bar}>
      <div className={tabStyles.scroll} role="tablist" aria-label="Danh sách dự án">
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          return (
            <button
              key={tab.id}
              ref={active ? activeTab : undefined}
              type="button"
              role="tab"
              aria-selected={active}
              className={active ? tabStyles.tabActive : tabStyles.tab}
              onClick={() => onSelect(tab.id)}
            >
              {tab.label}
              {/* Khoảng trắng chỉ để tên đọc ra "Đang làm 3"; trong ô flex nó không hiện ra. */}
              {tab.count !== undefined ? <> <span className={tabStyles.count}>{tab.count}</span></> : null}
            </button>
          );
        })}
      </div>
      <div ref={box} className={tabStyles.moreBox}>
        <button
          type="button"
          className={tabStyles.moreButton}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          Tab khác
          <ChevronDown size={14} aria-hidden />
        </button>
        {open ? (
          <div className={tabStyles.menu} role="menu" aria-label="Tab khác">
            <div className={tabStyles.menuList}>
              {more.length === 0 ? (
                <p className={tabStyles.menuHint}>Mọi tab đang hiện trên thanh.</p>
              ) : (
                more.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="menuitem"
                    className={tabStyles.menuItem}
                    onClick={() => {
                      setOpen(false);
                      onSelect(tab.id);
                    }}
                  >
                    <span className={tabStyles.menuItemLabel}>{tab.label}</span>
                    {tab.count !== undefined ? <> <span className={tabStyles.count}>{tab.count}</span></> : null}
                  </button>
                ))
              )}
            </div>
            <div className={tabStyles.menuFoot}>
              <button
                type="button"
                role="menuitem"
                className={`${tabStyles.menuItem} ${tabStyles.menuCustomize}`}
                onClick={() => {
                  setOpen(false);
                  onCustomize();
                }}
              >
                <Settings2 size={15} aria-hidden />
                Tuỳ chỉnh
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
