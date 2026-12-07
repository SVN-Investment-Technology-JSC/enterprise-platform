'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  buildContactItems,
  hasContactInfo,
  NO_CONTACT_TEXT,
  supportContextTitle,
  type SupportContactInfo,
  type SupportContext,
} from './support-contact';
import styles from './support-contact-dialog.module.css';

/** Khối thông tin liên hệ dùng chung (hộp thoại và trang Gói & hạn mức). `contact === undefined` là đang tải. */
export function SupportContactPanel({ contact }: { contact: SupportContactInfo | null | undefined }) {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  if (contact === undefined) return <p className={styles.empty}>Đang tải thông tin liên hệ...</p>;
  if (!hasContactInfo(contact)) return <p className={styles.empty}>{NO_CONTACT_TEXT}</p>;

  const items = buildContactItems(contact);
  const name = contact?.displayName?.trim();
  const note = contact?.message?.trim();

  async function copy(kind: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(null), 1500);
    } catch {
      // Trình duyệt chặn clipboard: người dùng vẫn bôi đen chép tay được.
    }
  }

  return (
    <>
      {name ? <p className={styles.name}>{name}</p> : null}
      {note ? <p className={styles.note}>{note}</p> : null}
      {items.length > 0 ? (
        <ul className={styles.list}>
          {items.map((item) => (
            <li key={item.kind} className={styles.item}>
              <span className={styles.itemLabel}>{item.label}</span>
              {item.href ? (
                <a
                  className={styles.itemValue}
                  href={item.href}
                  {...(item.kind === 'website' || item.kind === 'zalo' ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                >
                  {item.value}
                </a>
              ) : (
                <span className={`${styles.itemValue} ${styles.itemText}`}>{item.value}</span>
              )}
              {item.copyable ? (
                <button type="button" className={styles.copy} onClick={() => void copy(item.kind, item.value)} aria-label={`Sao chép ${item.label}`}>
                  {copied === item.kind ? 'Đã chép' : 'Sao chép'}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

export interface SupportContactDialogProps {
  readonly open: boolean;
  readonly context: SupportContext;
  readonly message?: string | null;
  readonly contact: SupportContactInfo | null | undefined;
  /** Có thì hiện nút mở trang Gói & hạn mức (chỉ quản trị tenant). */
  readonly onOpenPlan?: () => void;
  readonly onClose: () => void;
}

/** Hộp thoại "Liên hệ quản trị": đóng khi bấm ra ngoài, bấm Esc hoặc nút Đóng. */
export function SupportContactDialog({ open, context, message, contact, onOpenPlan, onClose }: SupportContactDialogProps) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !mounted) return null;
  const reason = message?.trim();
  return createPortal(
    <div
      className={styles.overlay}
      data-testid="support-contact-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="support-contact-title">
        <div className={styles.header}>
          <h2 id="support-contact-title" className={styles.title}>
            {supportContextTitle(context)}
          </h2>
          <p className={styles.subtitle}>Liên hệ quản trị</p>
        </div>
        <div className={styles.body}>
          {reason ? <p className={`${styles.reason} ${context === 'trial_expired' ? styles.reasonNeutral : ''}`}>{reason}</p> : null}
          <SupportContactPanel contact={contact} />
        </div>
        <div className={styles.footer}>
          {onOpenPlan ? (
            <button type="button" className={styles.button} onClick={onOpenPlan}>
              Xem gói & hạn mức
            </button>
          ) : null}
          <button type="button" className={`${styles.button} ${styles.primary}`} onClick={onClose} autoFocus>
            Đóng
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
