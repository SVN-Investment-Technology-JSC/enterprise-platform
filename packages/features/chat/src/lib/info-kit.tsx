'use client';

import { ChevronDown, Film, X } from 'lucide-react';
import { useId, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import styles from './chat.module.scss';
import info from './group-info.module.scss';

/**
 * Khối giao diện của cột "Thông tin hội thoại" (chat nội bộ) cho nơi khác dựng cột thông tin cùng kiểu, ví dụ Khách hàng (ERP Connect):
 * khung + đầu cột, phần đầu (ảnh, tên, dòng phụ, nút nhanh dạng chip), mục thu gọn, bảng trường (nhãn: giá trị), dòng có biểu tượng,
 * lưới ảnh/video và vùng nút nguy hiểm. Dùng chung CSS với `ConversationInfoPanel` để hai bên luôn giống nhau.
 */
export function ChatInfoPanel({ title = 'Thông tin hội thoại', label, className, onClose, children }: {
  readonly title?: string;
  readonly label?: string;
  readonly className?: string;
  readonly onClose?: () => void;
  readonly children: ReactNode;
}) {
  return (
    <aside className={className ? `${styles.infoPanel} ${className}` : styles.infoPanel} aria-label={label ?? title}>
      <div className={styles.infoHeader}>
        <strong>{title}</strong>
        {onClose ? (
          <button type="button" className={styles.iconButton} aria-label={`Đóng ${title.toLowerCase()}`} title="Đóng" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <div className={styles.infoScroll}>{children}</div>
    </aside>
  );
}

export function ChatInfoHero({ avatar, title, subtitle, children }: { readonly avatar: ReactNode; readonly title: ReactNode; readonly subtitle?: ReactNode; readonly children?: ReactNode }) {
  return (
    <div className={styles.infoHero}>
      {avatar}
      <strong className={styles.infoTitle}>{title}</strong>
      {subtitle ? <span className={styles.infoSubtitle}>{subtitle}</span> : null}
      {children}
    </div>
  );
}

/** Hàng nút nhanh dạng chip dưới tên (như "Đổi tên", "Đổi ảnh" của nhóm). */
export function ChatInfoChips({ children }: { readonly children: ReactNode }) {
  return <div className={styles.infoHeroActions}>{children}</div>;
}

export function ChatInfoChip({ icon, children, title, disabled, onClick }: { readonly icon?: ReactNode; readonly children: ReactNode; readonly title?: string; readonly disabled?: boolean; readonly onClick: () => void }) {
  return (
    <button type="button" className={styles.infoChip} title={title} disabled={disabled} onClick={onClick}>
      {icon}
      {children}
    </button>
  );
}

/**
 * Hàng nút nhanh dạng TRÒN dưới tên (cùng kiểu `InfoQuickActions` của chat nội bộ: Tắt thông báo, Ghim, Tạo nhóm...): biểu tượng trong vòng tròn, chữ nhỏ bên dưới
 * (tối đa 2 dòng, dài hơn thì cắt "…"), các ô rộng đều nhau và tự chia cột theo bề rộng cột thông tin (hẹp thì xuống hàng).
 */
export function ChatInfoQuickRow({ label = 'Thao tác nhanh', children }: { readonly label?: string; readonly children: ReactNode }) {
  return (
    <div className={info.quickRow} role="group" aria-label={label}>
      {children}
    </div>
  );
}

export function ChatInfoQuick({ icon, children, title, pressed, disabled, onClick }: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
  readonly title?: string;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button type="button" className={info.quick} title={title} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      <span className={info.quickIcon} aria-hidden="true">
        {icon}
      </span>
      <span className={info.quickLabel}>{children}</span>
    </button>
  );
}

/** Mục thu gọn được (mặc định mở). */
export function ChatInfoSection({ title, defaultOpen = true, action, children }: { readonly title: string; readonly defaultOpen?: boolean; readonly action?: ReactNode; readonly children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <section className={styles.infoSection} aria-labelledby={`${id}-title`}>
      <div className={styles.infoSectionHead}>
        <button type="button" id={`${id}-title`} className={styles.infoSectionToggle} aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen((value) => !value)}>
          {title}
          <ChevronDown aria-hidden="true" className={open ? styles.chevronOpen : styles.chevron} />
        </button>
      </div>
      {open ? (
        <div id={`${id}-body`} className={styles.infoSectionBody}>
          {children}
          {action}
        </div>
      ) : null}
    </section>
  );
}

/** Bảng "nhãn: giá trị" trong một mục. */
export function ChatInfoFields({ children }: { readonly children: ReactNode }) {
  return <dl className={styles.infoFields}>{children}</dl>;
}

export function ChatInfoField({ label, children }: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

export function ChatInfoNotice({ children, alert }: { readonly children: ReactNode; readonly alert?: boolean }) {
  return (
    <p className={styles.infoNotice} role={alert ? 'alert' : undefined}>
      {children}
    </p>
  );
}

/** Dòng có biểu tượng (tệp, liên kết, mục mở hộp thoại...): là nút khi có `onClick`, liên kết khi có `href`. */
export function ChatInfoRow({ icon, title, meta, trailing, href, onClick, onContextMenu }: {
  readonly icon?: ReactNode;
  readonly title: ReactNode;
  readonly meta?: ReactNode;
  readonly trailing?: ReactNode;
  readonly href?: string;
  readonly onClick?: () => void;
  /** Menu chuột phải của dòng (ví dụ "Xem tin nhắn gốc" ở tệp/link đã chia sẻ). */
  readonly onContextMenu?: (event: ReactMouseEvent<Element>) => void;
}) {
  const body = (
    <>
      {icon ? (
        <span className={styles.sharedRowIcon} aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className={styles.sharedRowText}>
        <span className={styles.sharedRowTitle}>{title}</span>
        {meta ? <span className={styles.sharedRowMeta}>{meta}</span> : null}
      </span>
      {trailing}
    </>
  );
  if (href) {
    return (
      <a className={styles.sharedRow} href={href} target="_blank" rel="noopener noreferrer" onContextMenu={onContextMenu}>
        {body}
      </a>
    );
  }
  if (onClick) {
    return (
      <button type="button" className={styles.sharedRow} onClick={onClick} onContextMenu={onContextMenu}>
        {body}
      </button>
    );
  }
  return <div className={styles.sharedRow} onContextMenu={onContextMenu}>{body}</div>;
}

export function ChatInfoList({ children }: { readonly children: ReactNode }) {
  return <div className={styles.sharedList}>{children}</div>;
}

/** Lưới ô vuông ảnh/video (như mục Ảnh/Video). */
export function ChatInfoMediaGrid({ children }: { readonly children: ReactNode }) {
  return <div className={styles.mediaGrid}>{children}</div>;
}

export function ChatInfoMediaCell({ label, url, video, onClick, onContextMenu }: {
  readonly label: string;
  readonly url?: string;
  readonly video?: boolean;
  readonly onClick: () => void;
  readonly onContextMenu?: (event: ReactMouseEvent<Element>) => void;
}) {
  return (
    <button type="button" className={styles.mediaCell} onClick={onClick} onContextMenu={onContextMenu} aria-label={label} title={label}>
      {video ? <span className={styles.mediaVideo} aria-hidden="true"><Film /></span> : url ? <img src={url} alt="" loading="lazy" draggable={false} /> : null}
    </button>
  );
}

/** Nút "Xem thêm"/"Xem tất cả" ở cuối mục. */
export function ChatInfoMore({ children, onClick }: { readonly children: ReactNode; readonly onClick: () => void }) {
  return (
    <button type="button" className={styles.infoViewAll} onClick={onClick}>
      {children}
    </button>
  );
}

export function ChatInfoDangerZone({ children }: { readonly children: ReactNode }) {
  return <div className={styles.infoDangerZone}>{children}</div>;
}

export function ChatInfoDangerButton({ icon, children, onClick }: { readonly icon?: ReactNode; readonly children: ReactNode; readonly onClick: () => void }) {
  return (
    <button type="button" className={styles.infoDangerButton} onClick={onClick}>
      {icon}
      {children}
    </button>
  );
}
