'use client';

import { HelpCircle, X } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import styles from './calendar-ui.module.css';

/** Ô nhập có nhãn, gợi ý và lỗi. `children` là một control; nhãn gắn bằng `htmlFor` qua render prop. */
export function Field({
  label,
  error,
  hint,
  help,
  required,
  children,
  className,
}: {
  readonly label: string;
  readonly error?: string;
  readonly hint?: ReactNode;
  /** Giải thích chỉ hiện khi rê chuột/focus dấu ? cạnh nhãn (thay cho đoạn mô tả thường trực). */
  readonly help?: string;
  readonly required?: boolean;
  readonly children: (id: string) => ReactNode;
  readonly className?: string;
}) {
  const id = useId();
  return (
    <div className={`${styles.field} ${className ?? ''}`}>
      <span className={styles.labelRow}>
        <label className={styles.label} htmlFor={id}>
          {label}
          {required ? <span className={styles.required} aria-hidden> *</span> : null}
        </label>
        {help ? <HelpTip text={help} /> : null}
      </span>
      {children(id)}
      {error ? (
        <p className={styles.fieldError} role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className={styles.fieldHint}>{hint}</p>
      ) : null}
    </div>
  );
}

/** Dấu ? nhỏ: nội dung giải thích nằm trong tooltip (rê chuột hoặc focus). */
export function HelpTip({ text }: { readonly text: string }) {
  return (
    <span className={styles.helpIcon} title={text} tabIndex={0} role="img" aria-label={text}>
      <HelpCircle size={15} aria-hidden />
    </span>
  );
}

/** Ô tích có chú thích giải thích (dấu ? khi rê chuột/focus). */
export function CheckRow({
  label,
  checked,
  onChange,
  help,
  disabled,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly help?: string;
  readonly disabled?: boolean;
}) {
  return (
    <label className={`${styles.checkRow} ${disabled ? styles.checkRowDisabled : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
      {help ? <HelpTip text={help} /> : null}
    </label>
  );
}

export function Chip({ label, onRemove, color, title }: { readonly label: string; readonly onRemove?: () => void; readonly color?: string; readonly title?: string }) {
  return (
    <span className={styles.chip} title={title}>
      {color ? <span className={styles.dot} style={{ background: color }} aria-hidden /> : null}
      <span className={styles.chipLabel}>{label}</span>
      {onRemove ? (
        <button type="button" className={styles.chipRemove} aria-label={`Bỏ ${label}`} onClick={onRemove}>
          <X size={12} aria-hidden />
        </button>
      ) : null}
    </span>
  );
}

export function Notice({ kind = 'info', children }: { readonly kind?: 'info' | 'error' | 'warning'; readonly children: ReactNode }) {
  return (
    <div className={`${styles.notice} ${kind === 'error' ? styles.noticeError : kind === 'warning' ? styles.noticeWarning : ''}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

export interface TabDef<T extends string> {
  readonly id: T;
  readonly label: string;
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { readonly tabs: readonly TabDef<T>[]; readonly value: T; readonly onChange: (next: T) => void; readonly label: string }) {
  return (
    <div className={styles.tabs} role="tablist" aria-label={label}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === value}
          className={`${styles.tab} ${tab.id === value ? styles.tabActive : ''}`}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
