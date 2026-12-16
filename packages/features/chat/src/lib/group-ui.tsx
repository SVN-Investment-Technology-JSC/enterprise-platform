'use client';

import { X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import styles from './chat.module.scss';
import info from './group-info.module.scss';

/** Esc đóng hộp (bắt ở pha capture để không lọt xuống khung chat). */
export function useDialogEscape(onClose: () => void, enabled = true): void {
  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [enabled, onClose]);
}

/** Khung hộp thoại của "Thông tin hội thoại": phủ cả màn hình, bấm ra ngoài hoặc Esc thì đóng. */
export function DialogFrame({
  labelId,
  title,
  subtitle,
  onClose,
  children,
  foot,
  closeOnOutside = true,
}: {
  labelId: string;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  foot?: ReactNode;
  closeOnOutside?: boolean;
}) {
  useDialogEscape(onClose);
  const view = (
    <div
      className={`${styles.overlay} ${styles.overlayFloating}`}
      onMouseDown={(event) => closeOnOutside && event.target === event.currentTarget && onClose()}
    >
      <div className={`${styles.dialog} ${info.dialogMid}`} role="dialog" aria-modal="true" aria-labelledby={labelId}>
        <div className={styles.dialogHead}>
          <div className={styles.dialogHeadInfo}>
            <h3 id={labelId}>{title}</h3>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className={styles.iconButton} aria-label="Đóng" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <div className={styles.dialogBody}>{children}</div>
        {foot ? <div className={styles.dialogFoot}>{foot}</div> : null}
      </div>
    </div>
  );
  return typeof document === 'undefined' ? view : createPortal(view, document.body);
}

/** Công tắc bật/tắt (cùng kiểu cài đặt chat). */
export function Switch({ checked, label, disabled, onChange }: { checked: boolean; label: string; disabled?: boolean; onChange: (next: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={styles.switch} onClick={() => onChange(!checked)} />
  );
}
