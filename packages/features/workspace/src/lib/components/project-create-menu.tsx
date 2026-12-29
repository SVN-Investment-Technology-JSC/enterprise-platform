'use client';

import { ChevronLeft, FileText, PencilLine, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import styles from '../workspace.module.scss';
import { useKeepInViewport } from './use-keep-in-viewport';

/**
 * Mở khi rê chuột vào (hoặc focus, bấm), đóng trễ một nhịp khi con trỏ rời cả nút lẫn menu để kịp đi từ nút xuống menu.
 * Dùng chung cho nút "Tạo dự án" (trang Dự án) và "Tạo mới" (Việc của tôi).
 */
export function useHoverMenu() {
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = undefined;
    }
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpen(false), 160);
  };
  useEffect(() => cancelClose, []);
  return {
    open,
    setOpen,
    hoverProps: {
      onMouseEnter: () => {
        cancelClose();
        setOpen(true);
      },
      onMouseLeave: scheduleClose,
    },
  };
}

/** Hai cách tạo dự án; nhãn dùng chung cho trang Dự án và menu con ở Việc của tôi. */
export function ProjectCreateChoices({ onManual, onFromContract }: { onManual: () => void; onFromContract: () => void }) {
  return (
    <>
      <button type="button" role="menuitem" className={styles.createMenuItem} onClick={onManual}>
        <PencilLine size={14} aria-hidden /> Tạo thủ công
      </button>
      <button type="button" role="menuitem" className={styles.createMenuItem} onClick={onFromContract}>
        <FileText size={14} aria-hidden /> Tạo từ hợp đồng (AI)
      </button>
    </>
  );
}

/**
 * Nút "Tạo dự án" của trang Dự án. Có `onFromContract` (tính năng bật, có quyền) thì rê chuột mở menu "Tạo thủ công" /
 * "Tạo từ hợp đồng (AI)"; không có thì bấm mở thẳng form thủ công như trước.
 */
export function ProjectCreateMenu({ onManual, onFromContract }: { onManual: () => void; onFromContract?: () => void }) {
  const { open, setOpen, hoverProps } = useHoverMenu();
  const box = useRef<HTMLDivElement>(null);
  useKeepInViewport(box, open);

  if (!onFromContract) {
    return (
      <button type="button" className={styles.buttonPrimary} onClick={onManual}>
        <Plus size={15} /> Tạo dự án
      </button>
    );
  }
  const pick = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  return (
    <div ref={box} className={styles.createMenu} {...hoverProps}>
      <button
        type="button"
        className={styles.buttonPrimary}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        onFocus={() => setOpen(true)}
      >
        <Plus size={15} /> Tạo dự án
      </button>
      {open ? (
        <div className={styles.createMenuList} role="menu" aria-label="Cách tạo dự án">
          <ProjectCreateChoices onManual={pick(onManual)} onFromContract={pick(onFromContract)} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Mục "Dự án mới" trong menu "Tạo mới" (Việc của tôi): rê chuột, focus hoặc bấm thì mở menu con hai cách tạo, bên trái mục.
 */
export function ProjectCreateSubmenu({ onManual, onFromContract }: { onManual: () => void; onFromContract: () => void }) {
  const { open, setOpen, hoverProps } = useHoverMenu();
  return (
    <div className={styles.createSubmenuHost} {...hoverProps}>
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        className={`${styles.createMenuItem} ${styles.createMenuItemParent}`}
        onClick={() => setOpen((current) => !current)}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <ChevronLeft size={14} aria-hidden /> Dự án mới
      </button>
      {open ? (
        <div className={`${styles.createMenuList} ${styles.createSubmenu}`} role="menu" aria-label="Cách tạo dự án">
          <ProjectCreateChoices onManual={onManual} onFromContract={onFromContract} />
        </div>
      ) : null}
    </div>
  );
}
