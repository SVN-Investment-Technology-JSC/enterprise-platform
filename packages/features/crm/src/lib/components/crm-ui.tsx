'use client';

import { useAssistantEmbed } from '@enterprise-platform/feature-module-shell';
import { tenantAntdToken, useTenantThemeVars } from '@enterprise-platform/shared-ui';
import { ConfigProvider } from 'antd';
import viVN from 'antd/locale/vi_VN';
import { useState, type HTMLAttributes, type ReactNode } from 'react';
import styles from '../sales.module.scss';
import { FormDialog, FormDrawer } from '../ui/form-dialog';
import { HelpTip } from '../ui/help-tip';
import { pageCountOf, pageItems } from './pagination.model';

/** Bảng antd theo token của khung sáng (cùng cấu hình với Tài chính). */
export function CrmAntdProvider({ children }: { children: ReactNode }) {
  const themeVars = useTenantThemeVars();
  return (
    <ConfigProvider
      locale={viVN}
      componentSize="small"
      theme={{
        token: tenantAntdToken({ colorPrimary: '#2563eb', colorLink: '#1d4ed8', fontSize: 14, borderRadius: 8 }, themeVars, { family: 'info', step: 500, fontScale: '--fs-body' }),
        components: { Table: { cellPaddingBlockSM: 8, cellPaddingInlineSM: 10 } },
      }}
    >
      {children}
    </ConfigProvider>
  );
}

export interface CrmDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly subtitle?: string;
  readonly submitLabel?: string;
  /** Nhãn nút đóng (mặc định "Huỷ"). */
  readonly cancelLabel?: string;
  /** Hộp chỉ xem (không có ô nhập, nút chính là "Đóng"): đóng được bằng nền và Esc. */
  readonly hideCancel?: boolean;
  readonly submitting?: boolean;
  readonly danger?: boolean;
  readonly wide?: boolean;
  /** Rộng hơn `wide` (tới 1080px) cho hộp có bảng nhiều cột. */
  readonly extraWide?: boolean;
  /** Mở dạng ngăn kéo bên phải (form nhiều trường) thay cho hộp giữa màn hình. */
  readonly drawer?: boolean;
  /** Form đã khác giá trị ban đầu: đóng phải xác nhận, Esc không đóng (ui-design 4.4). */
  readonly dirty?: boolean;
  readonly submitDisabled?: boolean;
  readonly error?: string;
  /** Nội dung chèn trên hàng nút (cảnh báo cần xác nhận...). */
  readonly notice?: ReactNode;
  readonly footerStart?: ReactNode;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
  readonly children: ReactNode;
}

/**
 * Hộp thoại form của CRM, dựng trên `FormDialog` / `FormDrawer` (`ui/form-dialog`): bấm nền không đóng, form đã sửa
 * thì nút Huỷ và X hỏi lại, Esc không đóng. Hộp chỉ xem (`hideCancel`) vẫn đóng bằng nền, Esc.
 */
export function CrmDialog({
  open,
  title,
  subtitle,
  submitLabel = 'Lưu',
  cancelLabel = 'Huỷ',
  hideCancel = false,
  submitting = false,
  danger = false,
  wide = false,
  extraWide = false,
  drawer = false,
  dirty = false,
  submitDisabled,
  error,
  notice,
  footerStart,
  onClose,
  onSubmit,
  children,
}: CrmDialogProps) {
  if (!open) return null;
  if (hideCancel) {
    // Hộp chỉ xem: nút chính ("Đóng", "Đã hiểu") gọi onSubmit; không có nút Huỷ.
    return (
      <FormDialog
        readOnly
        size={extraWide ? 'xl' : wide ? 'lg' : 'md'}
        title={title}
        subtitle={subtitle}
        cancelLabel={submitLabel}
        error={error}
        notice={notice}
        footerStart={footerStart}
        onClose={onSubmit}
      >
        {children}
      </FormDialog>
    );
  }
  const common = {
    title,
    subtitle,
    submitLabel,
    submittingLabel: danger ? 'Đang xử lý…' : 'Đang lưu…',
    cancelLabel,
    submitting,
    submitDisabled,
    danger,
    dirty,
    error,
    notice,
    footerStart,
    onClose,
    onSubmit,
    children,
  };
  return drawer ? <FormDrawer size={wide || extraWide ? 'lg' : 'md'} {...common} /> : <FormDialog size={extraWide ? 'xl' : wide ? 'lg' : 'md'} {...common} />;
}

export function Field({
  label,
  required,
  help,
  hint,
  error,
  wide,
  children,
}: {
  label: string;
  required?: boolean;
  /** Giải thích hiện trong tooltip dấu ? cạnh nhãn. */
  help?: string;
  hint?: string;
  error?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  const embedded = useAssistantEmbed();
  return (
    <label className={wide ? `${styles.field} ${styles.fieldWide}` : styles.field}>
      <span className={styles.fieldLabel}>
        {label}
        {required ? <span className={styles.required}> *</span> : null}
        {help ? <HelpTip text={help} /> : null}
      </span>
      {children}
      {error ? <span className={styles.fieldError}>{error}</span> : hint && !embedded ? <span className={styles.fieldHint}>{hint}</span> : null}
    </label>
  );
}

/**
 * Chân bảng phân trang kiểu trang xem phim, đọc truyện: Trước, các số trang (trang đầu, cuối, quanh trang đang xem,
 * dải ẩn là `…`), Sau, và ô nhập để tới thẳng một trang.
 */
export function ListPager({
  page,
  total,
  pageSize,
  loading,
  noun,
  onChange,
}: {
  page: number;
  total: number;
  pageSize: number;
  loading?: boolean;
  noun: string;
  onChange: (page: number) => void;
}) {
  const pageCount = pageCountOf(total, pageSize);
  const [jump, setJump] = useState('');
  const go = (next: number) => {
    if (next >= 1 && next <= pageCount && next !== page) onChange(next);
  };
  return (
    <nav className={styles.pager} aria-label="Phân trang">
      <span>
        {total} {noun} · {pageCount} trang
      </span>
      <span className={styles.pagerButtons}>
        <button type="button" className={styles.pagerButton} disabled={page <= 1 || loading} aria-label="Trang trước" onClick={() => go(page - 1)}>
          ‹ Trước
        </button>
        {pageItems(page, pageCount).map((item, index) =>
          item === 'gap' ? (
            <span key={`gap-${index}`} className={styles.pagerGap}>
              …
            </span>
          ) : (
            <button
              key={item}
              type="button"
              className={item === page ? styles.pagerCurrent : styles.pagerButton}
              aria-current={item === page ? 'page' : undefined}
              disabled={loading && item !== page}
              onClick={() => go(item)}
            >
              {item}
            </button>
          ),
        )}
        <button type="button" className={styles.pagerButton} disabled={page >= pageCount || loading} aria-label="Trang sau" onClick={() => go(page + 1)}>
          Sau ›
        </button>
        {pageCount > 7 ? (
          <form
            className={styles.pagerJump}
            onSubmit={(event) => {
              event.preventDefault();
              go(Number(jump));
              setJump('');
            }}
          >
            <label>
              Đến trang
              <input
                className={styles.pagerInput}
                inputMode="numeric"
                value={jump}
                placeholder={String(page)}
                aria-label={`Đến trang (1 đến ${pageCount})`}
                onChange={(event) => setJump(event.target.value.replace(/[^\d]/g, '').slice(0, 6))}
              />
            </label>
          </form>
        ) : null}
      </span>
    </nav>
  );
}

const INTERACTIVE = 'button, a, input, select, textarea, label, [role="button"], [role="checkbox"]';

/**
 * Thuộc tính cho hàng bảng bấm vào là mở (thay cho nút Mở/Xem): bấm chuột hoặc Enter. Bấm vào nút, liên kết, ô nhập
 * nằm trong hàng thì để phần tử đó xử lý, không mở hàng.
 */
export function rowOpener(open: () => void): HTMLAttributes<HTMLElement> {
  const fromControl = (event: { target: EventTarget; currentTarget: EventTarget }) => {
    const control = (event.target as Element).closest?.(INTERACTIVE);
    return Boolean(control && control !== event.currentTarget && (event.currentTarget as Element).contains(control));
  };
  return {
    className: styles.clickableRow,
    tabIndex: 0,
    onClick: (event) => {
      if (!fromControl(event)) open();
    },
    onKeyDown: (event) => {
      if (event.key === 'Enter' && !fromControl(event)) {
        event.preventDefault();
        open();
      }
    },
  };
}

/** Nhãn trạng thái dạng chấm màu, không dùng emoji. */
export function StatusPill({ tone, children }: { tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger'; children: ReactNode }) {
  return <span className={`${styles.pill} ${styles[`pill_${tone}`]}`}>{children}</span>;
}

/** Nhãn "Chỉ xem" trên màn chi tiết bản ghi chỉ thấy nhờ phạm vi xem theo nhánh. */
export function ReadOnlyPill() {
  return (
    <span title="Bản ghi của người trong nhánh bạn được xem (Phân quyền → Phạm vi xem). Chỉ xem, không sửa được.">
      <StatusPill tone="neutral">Chỉ xem</StatusPill>
    </span>
  );
}
