'use client';

import { ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './chat.module.scss';
import type { MenuItemSpec } from './conversation-prefs';

const MENU_WIDTH = 232;
const SUBMENU_WIDTH = 216;
const EDGE = 8;

function MenuList({
  items,
  label,
  onPick,
  onBack,
  autoFocus,
  flip,
}: {
  items: readonly MenuItemSpec[];
  label: string;
  onPick: (item: MenuItemSpec) => void;
  /** Có thì đây là menu con: phím ← hoặc Esc quay về mục cha. */
  onBack?: () => void;
  autoFocus?: boolean;
  /** Menu con mở sang trái khi bên phải hết chỗ. */
  flip: boolean;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    if (autoFocus) refs.current[0]?.focus();
  }, [autoFocus]);

  const move = (from: number, step: number) => {
    const total = items.length;
    refs.current[(from + step + total) % total]?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent, index: number, item: MenuItemSpec) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(index, 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(index, -1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      refs.current[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      refs.current[items.length - 1]?.focus();
    } else if (event.key === 'ArrowRight' && item.children) {
      event.preventDefault();
      event.stopPropagation();
      setOpenId(item.id);
    } else if ((event.key === 'ArrowLeft' || event.key === 'Escape') && onBack) {
      event.preventDefault();
      event.stopPropagation();
      onBack();
    }
  };

  return (
    <div className={styles.menuList} role="menu" aria-label={label}>
      {items.map((item, index) => (
        <div key={item.id} className={styles.menuEntry} onMouseLeave={() => item.children && openId === item.id && setOpenId(null)}>
          {item.separatorBefore ? <div className={styles.menuSeparator} role="separator" /> : null}
          <button
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="menuitem"
            className={[styles.menuItem, item.danger ? styles.menuItemDanger : ''].filter(Boolean).join(' ')}
            aria-haspopup={item.children ? 'menu' : undefined}
            aria-expanded={item.children ? openId === item.id : undefined}
            onMouseEnter={() => setOpenId(item.children ? item.id : null)}
            onKeyDown={(event) => onKeyDown(event, index, item)}
            onClick={() => (item.children ? setOpenId(item.id) : onPick(item))}
          >
            <span className={styles.menuItemLabel}>{item.label}</span>
            {item.note ? <small className={styles.menuItemNote}>{item.note}</small> : null}
            {item.children ? <ChevronRight aria-hidden="true" className={styles.menuChevron} /> : null}
          </button>
          {item.children && openId === item.id ? (
            <div data-submenu="true" className={flip ? `${styles.menuSub} ${styles.menuSubFlip}` : styles.menuSub}>
              <MenuList
                items={item.children}
                label={item.label}
                flip={flip}
                autoFocus
                onPick={onPick}
                onBack={() => {
                  setOpenId(null);
                  refs.current[index]?.focus();
                }}
              />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/**
 * Menu chuột phải / nút "…" của một cuộc trò chuyện (kiểu Zalo). Hiện bằng portal tại toạ độ màn hình, tự dịch vào trong khi
 * sát mép; ↑↓ Home End chọn mục, → mở menu con, ← hoặc Esc quay lại / đóng; bấm ra ngoài, cuộn hay đổi cỡ cửa sổ thì đóng.
 */
export function ConversationMenu({
  x,
  y,
  items,
  label,
  onClose,
}: {
  x: number;
  y: number;
  items: readonly MenuItemSpec[];
  label: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);
  const [position, setPosition] = useState({ left: x, top: y });
  const [flip, setFlip] = useState(false);

  useLayoutEffect(() => {
    const node = ref.current;
    const width = node?.offsetWidth ?? MENU_WIDTH;
    const height = node?.offsetHeight ?? 0;
    const left = Math.max(EDGE, Math.min(x, window.innerWidth - width - EDGE));
    const top = Math.max(EDGE, Math.min(y, window.innerHeight - height - EDGE));
    setPosition({ left, top });
    setFlip(left + width + SUBMENU_WIDTH + EDGE > window.innerWidth);
  }, [x, y, items]);

  const close = (restoreFocus: boolean) => {
    onClose();
    if (restoreFocus && previousFocus.current instanceof HTMLElement) previousFocus.current.focus();
  };

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      // Esc trong menu con chỉ đóng menu con (xử lý ở MenuList), không đóng cả menu.
      if (event.key === 'Escape' && (event.target as Element | null)?.closest?.('[data-submenu="true"]')) return;
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
        if (previousFocus.current instanceof HTMLElement) previousFocus.current.focus();
      } else if (event.key === 'Tab') onClose();
    };
    const dismiss = () => onClose();
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('contextmenu', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('contextmenu', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [onClose]);

  const view = (
    <div ref={ref} className={styles.menu} style={{ left: position.left, top: position.top, width: MENU_WIDTH }}>
      <MenuList
        items={items}
        label={label}
        flip={flip}
        autoFocus
        onPick={(item) => {
          close(false);
          item.onSelect?.();
        }}
      />
    </div>
  );
  return typeof document === 'undefined' ? view : createPortal(view, document.body);
}
