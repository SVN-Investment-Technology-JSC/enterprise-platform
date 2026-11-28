'use client';

import { Check, Clock, X } from 'lucide-react';
import type { ReactNode } from 'react';
import styles from './kit.module.scss';

export type StepState = 'done' | 'current' | 'pending' | 'rejected' | 'skipped';

export interface StepItem {
  readonly id: string;
  readonly label: string;
  /** Dòng nhỏ dưới nhãn: người phụ trách, hạn, ngày xong. */
  readonly sub?: string;
  readonly state: StepState;
}

/**
 * Thanh các bước ngang (giai đoạn dự án, bước duyệt, tiến độ đơn hàng): bước xong màu xanh lá có dấu tích, bước hiện
 * tại viền xanh dương, bước bị từ chối màu đỏ, bước bỏ qua gạch ngang. Có `onSelect` thì bấm vào bước được.
 */
export function Steps({ steps, onSelect, 'aria-label': ariaLabel }: { steps: readonly StepItem[]; onSelect?: (id: string) => void; 'aria-label': string }) {
  return (
    <ol className={styles.steps} aria-label={ariaLabel} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {steps.map((step, index) => {
        const body = (
          <>
            <span className={styles.stepTrack}>
              <span className={styles.stepDot} aria-hidden>
                {step.state === 'done' ? <Check size={12} strokeWidth={3} /> : step.state === 'rejected' ? <X size={12} strokeWidth={3} /> : index + 1}
              </span>
              {index < steps.length - 1 ? <span className={styles.stepLine} aria-hidden /> : null}
            </span>
            <span className={styles.stepLabel}>{step.label}</span>
            {step.sub ? <span className={styles.stepSub}>{step.sub}</span> : null}
          </>
        );
        return (
          <li key={step.id} className={`${styles.step} ${styles[`step_${step.state}`] ?? ''}`} aria-current={step.state === 'current' ? 'step' : undefined}>
            {onSelect ? (
              <button type="button" className={styles.stepButton} onClick={() => onSelect(step.id)} style={{ display: 'contents' }}>
                {body}
              </button>
            ) : (
              body
            )}
          </li>
        );
      })}
    </ol>
  );
}

export type FlowTone = 'done' | 'current' | 'pending' | 'rejected' | 'warning';

export interface FlowEntry {
  readonly id: string;
  readonly title: ReactNode;
  /** Người, thời điểm ("Nguyễn Văn A · 12/11/2026 09:30"). */
  readonly meta?: ReactNode;
  /** Ý kiến, lý do từ chối. */
  readonly note?: ReactNode;
  readonly tone?: FlowTone;
  readonly icon?: ReactNode;
}

const FLOW_ICON: Record<FlowTone, ReactNode> = {
  done: <Check size={13} strokeWidth={3} />,
  current: <Clock size={13} />,
  pending: <Clock size={13} />,
  rejected: <X size={13} strokeWidth={3} />,
  warning: <Clock size={13} />,
};

/**
 * Dòng thời gian dọc cho luồng duyệt và nhật ký: mỗi mục một chấm (xong / đang chờ / từ chối), tiêu đề, người và
 * thời điểm, ý kiến kèm theo.
 */
export function FlowList({ entries, 'aria-label': ariaLabel }: { entries: readonly FlowEntry[]; 'aria-label': string }) {
  return (
    <ol className={styles.flow} aria-label={ariaLabel}>
      {entries.map((entry) => {
        const tone = entry.tone ?? 'pending';
        return (
          <li key={entry.id} className={`${styles.flowItem} ${styles[`flow_${tone}`] ?? ''}`}>
            <span className={styles.flowDot} aria-hidden>
              {entry.icon ?? FLOW_ICON[tone]}
            </span>
            <div className={styles.flowContent}>
              <span className={styles.flowTitle}>{entry.title}</span>
              {entry.meta ? <span className={styles.flowMeta}>{entry.meta}</span> : null}
              {entry.note ? <div className={styles.flowNote}>{entry.note}</div> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
