'use client';

import { AlertTriangle, CheckCircle2, Info, Inbox, OctagonAlert, RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';
import styles from './kit.module.scss';

function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}

/**
 * Đầu trang danh sách: tiêu đề, số bản ghi, một câu mô tả ngắn và các nút chính bên phải. Mỗi trang chỉ có một
 * nút chính (xanh); các nút còn lại dùng kiểu viền.
 */
export function PageHeader({
  title,
  count,
  description,
  actions,
}: {
  title: ReactNode;
  /** Tổng số bản ghi (sau lọc); rỗng khi chưa tải. */
  count?: number;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className={styles.pageHeader}>
      <div className={styles.pageHeading}>
        <div className={styles.pageTitleRow}>
          <h1 className={styles.pageTitle}>{title}</h1>
          {count !== undefined ? <span className={styles.pageCount}>{count.toLocaleString('vi-VN')}</span> : null}
        </div>
        {description ? <p className={styles.pageDescription}>{description}</p> : null}
      </div>
      {actions ? <div className={styles.pageActions}>{actions}</div> : null}
    </header>
  );
}

/** Thẻ nội dung: đầu thẻ (tiêu đề, mô tả, nút bên phải) và thân. `flush` bỏ lề thân cho bảng tràn sát mép. */
export function Card({
  title,
  subtitle,
  icon,
  extra,
  flush,
  className,
  id,
  'aria-label': ariaLabel,
  children,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  extra?: ReactNode;
  flush?: boolean;
  className?: string;
  id?: string;
  'aria-label'?: string;
  children?: ReactNode;
}) {
  const hasHead = Boolean(title || extra);
  return (
    <section id={id} className={cx(styles.card, className)} aria-label={ariaLabel ?? (typeof title === 'string' ? title : undefined)}>
      {hasHead ? (
        <div className={styles.cardHead}>
          <div className={styles.cardHeadText}>
            {title ? (
              <h2 className={styles.cardTitle}>
                {icon}
                {title}
              </h2>
            ) : null}
            {subtitle ? <p className={styles.cardSubtitle}>{subtitle}</p> : null}
          </div>
          {extra ? <div className={styles.cardExtra}>{extra}</div> : null}
        </div>
      ) : null}
      {children !== undefined && children !== null ? <div className={cx(styles.cardBody, flush && styles.cardBodyFlush)}>{children}</div> : null}
    </section>
  );
}

/** Khi danh sách trống: biểu tượng, câu ngắn nói vì sao trống, và (nếu có) nút tạo mới hoặc xoá bộ lọc. */
export function EmptyState({
  title,
  description,
  icon,
  action,
  compact,
}: {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={cx(styles.state, compact && styles.stateCompact)}>
      <span className={styles.stateIcon} aria-hidden>
        {icon ?? <Inbox size={22} />}
      </span>
      <p className={styles.stateTitle}>{title}</p>
      {description ? <p className={styles.stateText}>{description}</p> : null}
      {action ? <div className={styles.stateActions}>{action}</div> : null}
    </div>
  );
}

/** Khung đang tải (các dòng mờ chạy sáng) thay cho chữ "Đang tải…". */
export function LoadingState({ lines = 4, label = 'Đang tải' }: { lines?: number; label?: string }) {
  return (
    <div className={styles.skeleton} role="status" aria-label={label} aria-busy="true">
      {Array.from({ length: lines }, (_, index) => (
        <span key={index} className={styles.skeletonLine} style={{ width: `${[92, 76, 84, 60, 88, 70][index % 6]}%` }} />
      ))}
    </div>
  );
}

/** Lỗi tải dữ liệu: câu lỗi và nút Thử lại; không thay cả trang bằng chữ đỏ. */
export function ErrorState({ message, onRetry, compact }: { message: string; onRetry?: () => void; compact?: boolean }) {
  return (
    <div className={cx(styles.state, compact && styles.stateCompact)} role="alert">
      <span className={cx(styles.stateIcon, styles.stateIconDanger)} aria-hidden>
        <OctagonAlert size={22} />
      </span>
      <p className={styles.stateTitle}>Không tải được dữ liệu</p>
      <p className={styles.stateText}>{message}</p>
      {onRetry ? (
        <div className={styles.stateActions}>
          <button type="button" className={styles.filterReset} onClick={onRetry}>
            <RotateCw size={14} /> Thử lại
          </button>
        </div>
      ) : null}
    </div>
  );
}

export type CalloutTone = 'info' | 'success' | 'warning' | 'danger';

const CALLOUT_ICON: Record<CalloutTone, ReactNode> = {
  info: <Info size={16} />,
  success: <CheckCircle2 size={16} />,
  warning: <AlertTriangle size={16} />,
  danger: <OctagonAlert size={16} />,
};

/** Thông báo trong trang (chờ duyệt, cảnh báo vượt hạn mức...): biểu tượng, tiêu đề, nội dung, nút bên phải. */
export function Callout({
  tone = 'info',
  title,
  children,
  actions,
  role,
  'aria-label': ariaLabel,
}: {
  tone?: CalloutTone;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  role?: 'alert' | 'status' | 'note';
  'aria-label'?: string;
}) {
  return (
    <div className={cx(styles.callout, styles[`callout_${tone}`])} role={role} aria-label={ariaLabel}>
      <span aria-hidden>{CALLOUT_ICON[tone]}</span>
      <div className={styles.calloutBody}>
        {title ? <span className={styles.calloutTitle}>{title}</span> : null}
        {children}
      </div>
      {actions ? <div className={styles.calloutActions}>{actions}</div> : null}
    </div>
  );
}

export type StatTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

/** Một ô chỉ số. Có `onClick` thì là nút (bấm để lọc danh sách theo chỉ số đó). */
export function Stat({
  label,
  value,
  hint,
  tone = 'neutral',
  title,
  onClick,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: StatTone;
  /** Gợi ý khi rê chuột (số đầy đủ khi `value` đã rút gọn). */
  title?: string;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className={styles.statLabel}>{label}</span>
      <span className={styles.statValue} title={title}>
        {value}
      </span>
      {hint ? <span className={styles.statHint}>{hint}</span> : null}
    </>
  );
  const className = cx(styles.stat, tone !== 'neutral' && styles[`stat_${tone}`]);
  return onClick ? (
    <button type="button" className={className} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className={className}>{body}</div>
  );
}

export function StatGrid({ children, 'aria-label': ariaLabel }: { children: ReactNode; 'aria-label'?: string }) {
  return (
    <div className={styles.stats} aria-label={ariaLabel}>
      {children}
    </div>
  );
}
