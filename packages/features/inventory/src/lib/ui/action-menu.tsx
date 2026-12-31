'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { buttonVariants } from './button';
import { cn } from './cn';

export interface ActionMenuItem {
  readonly key: string;
  readonly label: string;
  /** Dòng mô tả ngắn dưới tên thao tác. */
  readonly description?: string;
  readonly onSelect: () => void;
  /** Ẩn mục (thiếu quyền hoặc không áp dụng). */
  readonly hidden?: boolean;
  /** Vạch ngăn phía trên mục này (tách nhóm thao tác). */
  readonly separated?: boolean;
}

/**
 * Nút xổ xuống một danh sách thao tác (kiểu "Tạo đơn mới" của HRM). Danh sách đặt theo toạ độ của nút nên không bị bảng
 * có thanh cuộn cắt; đóng khi bấm ra ngoài, nhấn Escape hoặc chọn một mục. Không có mục nào hiện thì không vẽ nút.
 */
export function ActionMenu({
  items,
  label,
  trigger,
  buttonClassName,
}: {
  readonly items: readonly ActionMenuItem[];
  /** Tên truy cập của nút mở menu. */
  readonly label: string;
  readonly trigger: ReactNode;
  readonly buttonClassName?: string;
}) {
  const visible = items.filter((item) => !item.hidden);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState<{ top: number; right: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (rect) setBox({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
    };
    place();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!buttonRef.current?.contains(target) && !listRef.current?.contains(target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  if (visible.length === 0) return null;
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(buttonVariants({ size: 'lg' }), 'whitespace-nowrap', buttonClassName)}
      >
        {trigger}
      </button>
      {open && box ? (
        <ul
          ref={listRef}
          role="menu"
          aria-label={label}
          style={{ position: 'fixed', top: box.top, right: box.right, zIndex: 10000 }}
          className="min-w-[240px] rounded-lg border border-slate-200 bg-white py-1 shadow-lg"
        >
          {visible.map((item) => (
            <li key={item.key} role="none" className={cn(item.separated && 'mt-1 border-t border-slate-100 pt-1')}>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
                className="flex w-full flex-col items-start px-3 py-1.5 text-left hover:bg-slate-50"
              >
                <span className="text-sm font-medium text-slate-800">{item.label}</span>
                {item.description ? <span className="text-xs text-slate-500">{item.description}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
