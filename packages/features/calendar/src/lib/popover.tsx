'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import styles from './calendar-ui.module.css';

/**
 * Bảng nổi bám theo nút bấm (bộ lọc, chọn người). Vẽ bằng portal với `position: fixed` nên không bị cắt bởi hộp thoại
 * hay vùng cuộn; bấm ra ngoài hoặc ESC là đóng. Trên màn hẹp thành tấm trượt từ đáy.
 */
export function PopoverButton({
  label,
  buttonClassName,
  panelClassName,
  width = 320,
  align = 'start',
  placement = 'anchor',
  ariaLabel,
  children,
}: {
  readonly label: ReactNode;
  readonly buttonClassName?: string;
  readonly panelClassName?: string;
  readonly width?: number;
  readonly align?: 'start' | 'end';
  /** `center`: bảng lớn giữa màn hình có nền mờ (chọn người trong hộp thoại); `anchor`: bám nút (mặc định). */
  readonly placement?: 'anchor' | 'center';
  readonly ariaLabel?: string;
  readonly children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({});
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  const place = useCallback(() => {
    const anchor = buttonRef.current?.getBoundingClientRect();
    if (!anchor) return;
    const margin = 8;
    if (placement === 'center') {
      const centerWidth = Math.min(width, window.innerWidth - 24);
      const centerHeight = Math.min(Math.round(window.innerHeight * 0.84), 760, window.innerHeight - 24);
      setStyle({
        width: centerWidth,
        height: centerHeight,
        left: Math.round((window.innerWidth - centerWidth) / 2),
        top: Math.round((window.innerHeight - centerHeight) / 2),
      });
      return;
    }
    const panelWidth = Math.min(width, window.innerWidth - margin * 2);
    const left = align === 'end' ? anchor.right - panelWidth : anchor.left;
    const below = window.innerHeight - anchor.bottom - margin;
    const above = anchor.top - margin;
    const upward = below < 280 && above > below;
    setStyle({
      width: panelWidth,
      left: Math.min(Math.max(left, margin), window.innerWidth - panelWidth - margin),
      ...(upward ? { bottom: window.innerHeight - anchor.top + 4 } : { top: anchor.bottom + 4 }),
      maxHeight: Math.max(upward ? above : below, 220) - 4,
    });
  }, [align, placement, width]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, place]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={buttonClassName}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((current) => !current)}
      >
        {label}
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <>
              {placement === 'center' ? <div className={styles.popoverBackdrop} data-calendar-layer="popover" aria-hidden="true" /> : null}
              <div ref={panelRef} data-calendar-layer="popover" role="dialog" className={`${styles.popover} ${panelClassName ?? ''}`} style={style}>
                {children(close)}
              </div>
            </>,
            document.body,
          )
        : null}
    </>
  );
}
