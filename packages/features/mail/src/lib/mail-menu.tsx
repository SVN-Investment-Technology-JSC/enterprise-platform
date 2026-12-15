'use client';

import { ChevronRight, MoreHorizontal } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import styles from './mail.module.css';

export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly onClick?: () => void;
  readonly disabled?: boolean;
  readonly danger?: boolean;
  /** Vạch phân cách phía trên mục này. */
  readonly separator?: boolean;
  readonly hidden?: boolean;
  /** Phím tắt hiện bên phải (chỉ để nhắc). */
  readonly shortcut?: string;
  /** Ô màu nhỏ phía trước nhãn (danh mục). */
  readonly swatch?: string;
  /** Đánh dấu đang chọn. */
  readonly checked?: boolean;
  /** Menu con (Danh mục, Di chuyển...). */
  readonly children?: readonly MenuItem[];
}

const itemClass = 'flex w-full cursor-pointer items-center gap-2 whitespace-nowrap px-3 py-1.5 text-left text-[13px] outline-none hover:bg-slate-100 focus:bg-slate-100 disabled:cursor-default disabled:opacity-40';

export interface Box {
  readonly left: number;
  readonly top: number;
}

/**
 * Đặt menu theo toạ độ con trỏ: sát mép phải thì lật sang trái con trỏ, sát mép dưới thì lật lên trên, và luôn kẹp trong khung nhìn
 * (chừa `margin`). Hàm thuần để kiểm thử.
 */
export function placeMenu(x: number, y: number, width: number, height: number, viewportWidth: number, viewportHeight: number, margin = 4): Box {
  let left = x + width + margin > viewportWidth ? x - width : x;
  let top = y + height + margin > viewportHeight ? y - height : y;
  left = Math.max(margin, Math.min(left, viewportWidth - width - margin));
  top = Math.max(margin, Math.min(top, viewportHeight - height - margin));
  return { left, top };
}

/** Menu con mở sang phải; hết chỗ thì mở sang trái. */
export function submenuSide(parentRight: number, parentLeft: number, width: number, viewportWidth: number, margin = 4): 'right' | 'left' {
  return parentRight + width + margin <= viewportWidth || parentLeft - width - margin < 0 ? 'right' : 'left';
}

function Row({ item, close, onOpenSub, subOpen, side }: { item: MenuItem; close: () => void; onOpenSub: (id: string | null) => void; subOpen: boolean; side: 'right' | 'left' }) {
  const hasChildren = !!item.children?.length;
  return (
    <li className={`relative ${item.separator ? 'mt-1 border-t border-slate-200 pt-1' : ''}`} onMouseEnter={() => onOpenSub(hasChildren ? item.id : null)}>
      <button
        type="button"
        role="menuitem"
        aria-haspopup={hasChildren ? 'menu' : undefined}
        aria-expanded={hasChildren ? subOpen : undefined}
        disabled={item.disabled}
        data-menu-item={item.id}
        className={`${itemClass} ${item.danger ? 'text-red-700' : 'text-slate-800'}`}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' && hasChildren) {
            event.preventDefault();
            onOpenSub(item.id);
          }
        }}
        onClick={() => {
          if (hasChildren) return onOpenSub(item.id);
          close();
          item.onClick?.();
        }}
      >
        {item.swatch ? <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: item.swatch }} /> : item.icon ? <span className="shrink-0 text-slate-500">{item.icon}</span> : <span className="w-[14px] shrink-0" />}
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.checked ? <span aria-hidden>✓</span> : null}
        {item.shortcut ? <span className="ml-3 shrink-0 text-[11px] text-slate-400">{item.shortcut}</span> : null}
        {hasChildren ? <ChevronRight size={13} className="shrink-0 text-slate-400" /> : null}
      </button>
      {hasChildren && subOpen ? (
        <div className={`${styles.scroll} absolute top-0 z-10 max-h-[60dvh] w-72 rounded-md border border-slate-200 bg-white py-1 shadow-xl ${side === 'right' ? 'left-full' : 'right-full'}`}>
          <MenuList items={item.children!} close={close} />
        </div>
      ) : null}
    </li>
  );
}

function MenuList({ items, close, label }: { items: readonly MenuItem[]; close: () => void; label?: string }) {
  const [sub, setSub] = useState<string | null>(null);
  const ref = useRef<HTMLUListElement>(null);
  const [side, setSide] = useState<'right' | 'left'>('right');
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (box) setSide(submenuSide(box.right, box.left, 288, window.innerWidth));
  }, []);
  return (
    <ul
      ref={ref}
      role="menu"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'ArrowLeft') return;
        if (event.key === 'ArrowLeft') {
          if (sub) {
            event.preventDefault();
            setSub(null);
          }
          return;
        }
        // Chỉ di chuyển trong chính danh sách này (không xuống menu con).
        const buttons = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>(':scope > li > button:not(:disabled)'));
        const index = buttons.findIndex((button) => button === document.activeElement);
        const next = buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length];
        if (next) {
          event.preventDefault();
          next.focus();
        }
      }}
    >
      {items
        .filter((item) => !item.hidden)
        .map((item) => (
          <Row key={item.id} item={item} close={close} onOpenSub={setSub} subOpen={sub === item.id} side={side} />
        ))}
    </ul>
  );
}

/** Nút "…" mở menu thả xuống; bấm ra ngoài hoặc Esc là đóng. */
export function MoreMenu({ items, label = 'Thêm', icon, disabled }: { items: readonly MenuItem[]; label?: string; icon?: ReactNode; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative shrink-0">
      <button type="button" title={label} aria-label={label} aria-expanded={open} disabled={disabled} className="grid h-7 w-7 cursor-pointer place-items-center rounded text-slate-600 hover:bg-slate-200 disabled:cursor-default disabled:opacity-40" onClick={() => setOpen((value) => !value)}>
        {icon ?? <MoreHorizontal size={16} />}
      </button>
      {open ? (
        <div className={`${styles.scroll} absolute right-0 top-8 z-30 max-h-[70dvh] w-56 rounded-md border border-slate-200 bg-white py-1 shadow-lg`}>
          <MenuList items={items} close={() => setOpen(false)} />
        </div>
      ) : null}
    </div>
  );
}

/** Menu chuột phải (hoặc nhấn giữ trên cảm ứng): đặt theo con trỏ, lật khi sát mép, mũi tên/Enter/Esc, đóng khi bấm ra ngoài. */
export function ContextMenu({ x, y, items, onClose, label = 'Menu' }: { x: number; y: number; items: readonly MenuItem[]; onClose: () => void; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<Box>({ left: x, top: y });
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (box) setPosition(placeMenu(x, y, box.width, box.height, window.innerWidth, window.innerHeight));
    ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [x, y]);
  useEffect(() => {
    const down = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const key = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('mousedown', down);
    document.addEventListener('touchstart', down);
    document.addEventListener('keydown', key);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('touchstart', down);
      document.removeEventListener('keydown', key);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);
  return (
    <div ref={ref} style={position} className="fixed z-[80] w-64 rounded-md border border-slate-200 bg-white py-1 shadow-xl" onContextMenu={(event) => event.preventDefault()}>
      <MenuList items={items} close={onClose} label={label} />
    </div>
  );
}
