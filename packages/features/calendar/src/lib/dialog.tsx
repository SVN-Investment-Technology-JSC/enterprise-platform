'use client';

import { useBeforeUnloadGuard } from '@enterprise-platform/shared-ui';
import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import styles from './calendar-ui.module.css';

/**
 * Hộp thoại nhập liệu của Lịch biểu. Bấm ra ngoài hoặc nhấn ESC là đóng ngay; chỉ khi đã nhập dở (`dirty`) mới hỏi lại
 * "Đóng và bỏ thay đổi?". Đang gửi (`busy`) thì không đóng được. Trên màn hẹp chiếm toàn màn hình.
 */

const CloseContext = createContext<() => void>(() => undefined);

/** Hàm đóng đi qua cùng luồng hỏi lại: nút Huỷ trong chân form dùng hàm này. */
export const useDialogClose = (): (() => void) => useContext(CloseContext);

export function Dialog({
  title,
  subtitle,
  onClose,
  dirty = false,
  busy = false,
  size = 'md',
  sheet = false,
  children,
  footer,
}: {
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly onClose: () => void;
  readonly dirty?: boolean;
  readonly busy?: boolean;
  readonly size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Trên điện thoại hiện như ngăn kéo từ dưới lên (nội dung chỉ xem) thay vì chiếm cả màn hình. */
  readonly sheet?: boolean;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}) {
  const [confirming, setConfirming] = useState(false);
  const titleId = useId();
  const pressedOnBackdrop = useRef(false);
  useBeforeUnloadGuard(dirty && !busy);

  const requestClose = useCallback(() => {
    if (busy) return;
    if (dirty) setConfirming(true);
    else onClose();
  }, [busy, dirty, onClose]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('[data-calendar-layer="popover"]')) return;
      event.stopPropagation();
      if (confirming) setConfirming(false);
      else requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirming, requestClose]);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      className={`${styles.overlay} ${sheet ? styles.overlaySheet : ''}`}
      onMouseDown={(event) => {
        pressedOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && pressedOnBackdrop.current) requestClose();
        pressedOnBackdrop.current = false;
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`${styles.dialog} ${size === 'xl' ? styles.dialogXl : size === 'lg' ? styles.dialogLg : size === 'sm' ? styles.dialogSm : ''} ${sheet ? styles.dialogSheet : ''}`}
      >
        <CloseContext.Provider value={requestClose}>
          <header className={styles.dialogHead}>
            <div className={styles.dialogTitleBox}>
              <h2 id={titleId} className={styles.dialogTitle}>
                {title}
              </h2>
              {subtitle ? <p className={styles.dialogSubtitle}>{subtitle}</p> : null}
            </div>
            <button type="button" className={styles.closeBtn} aria-label="Đóng" onClick={requestClose} disabled={busy}>
              <X size={18} aria-hidden />
            </button>
          </header>
          <div className={styles.dialogBody}>{children}</div>
          {footer ? <footer className={styles.dialogFoot}>{footer}</footer> : null}
          {confirming ? (
            <div className={styles.confirmLayer} role="alertdialog" aria-label="Xác nhận đóng">
              <div className={styles.confirmBox}>
                <strong>Đóng và bỏ thay đổi?</strong>
                <p>Thông tin vừa nhập chưa được lưu và sẽ bị mất.</p>
                <div className={styles.confirmActions}>
                  <button type="button" className={styles.btnGhost} autoFocus onClick={() => setConfirming(false)}>
                    Tiếp tục nhập
                  </button>
                  <button type="button" className={styles.btnDanger} onClick={onClose}>
                    Đóng và bỏ
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </CloseContext.Provider>
      </div>
    </div>,
    document.body,
  );
}

/** Ngăn trượt từ phải cho nội dung chỉ xem (chi tiết lịch): bấm ra ngoài, ESC hoặc nút đóng là đóng. */
export function Drawer({ title, onClose, children, actions }: { readonly title: ReactNode; readonly onClose: () => void; readonly children: ReactNode; readonly actions?: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[data-calendar-layer="popover"]')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className={styles.drawerOverlay} onClick={(event) => event.target === event.currentTarget && onClose()}>
      <aside role="dialog" aria-modal="true" aria-label="Chi tiết lịch" className={styles.drawer}>
        <header className={styles.drawerHead}>
          <div className={styles.drawerTitle}>{title}</div>
          <button type="button" className={styles.closeBtn} aria-label="Đóng" onClick={onClose}>
            <X size={18} aria-hidden />
          </button>
        </header>
        <div className={styles.drawerBody}>{children}</div>
        {actions ? <footer className={styles.drawerFoot}>{actions}</footer> : null}
      </aside>
    </div>,
    document.body,
  );
}
