'use client';

import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { desktopAssistantLinkUrl } from './desktop-assistant-contract';
import type { DesktopInstallState } from './use-desktop-install';
import styles from './desktop-install-steps.module.css';

type StepStatus = 'done' | 'current' | 'pending';

function Step({ index, status, label, children }: { index: number; status: StepStatus; label: string; children?: ReactNode }) {
  return (
    <li className={`${styles.step} ${styles[status]}`} aria-current={status === 'current' ? 'step' : undefined}>
      <span className={styles.mark} aria-hidden>
        {status === 'done' ? <Check size={13} strokeWidth={3} /> : index}
      </span>
      <div className={styles.body}>
        <span className={styles.label}>
          {label}
          <span className={styles.sr}>{status === 'done' ? ' (đã xong)' : status === 'current' ? ' (đang làm)' : ''}</span>
        </span>
        {children}
      </div>
    </li>
  );
}

/**
 * Ba bước của cài tự động, có trạng thái: ① Đang tải bộ cài ② Mở tệp vừa tải ③ Tự liên kết (trang tự nhận khi máy kết nối). Dùng
 * chung cho lời mời và trang cài đặt. Tên tệp tải về đã mang mã liên kết nên người dùng chỉ cần mở tệp.
 *
 * Chữ tối thiểu: ba dòng ngắn; hướng dẫn khi trình duyệt/Windows chặn tệp gói trong "Bị chặn?"; phương án dự phòng (tải lại, mở trợ
 * lý bằng `svnerp-assistant://`, nhập mã) là vài liên kết trong "Gặp sự cố?", thu gọn mặc định, chỉ để người dùng tự bấm.
 */
export function DesktopInstallSteps({
  state,
  troubleHref,
  guest = false,
}: {
  state: DesktopInstallState;
  troubleHref?: string;
  /** Khách chưa đăng nhập (trang đăng nhập): bộ cài chung, bước 3 là xác nhận trong trình duyệt, không có mã để dự phòng. */
  guest?: boolean;
}) {
  const linked = state.phase === 'linked';
  const waiting = state.phase === 'waiting';
  const third = guest
    ? 'Bấm Đồng ý trên trình duyệt'
    : linked
      ? `Đã liên kết${state.device ? ` máy ${state.device.deviceName}` : ''}`
      : 'Chờ liên kết…';
  return (
    <>
      <ol className={styles.steps} aria-label="Các bước cài trợ lý">
        <Step index={1} status="done" label="Đang tải bộ cài…" />
        <Step index={2} status={linked ? 'done' : 'current'} label="Mở tệp vừa tải">
          {waiting ? (
            <details className={styles.trouble}>
              <summary>Bị chặn?</summary>
              <p className={styles.hint}>Chrome: bấm Giữ. Windows: Thông tin thêm → Vẫn chạy.</p>
            </details>
          ) : null}
        </Step>
        <Step index={3} status={linked ? 'done' : 'pending'} label={third} />
      </ol>
      {waiting ? (
        <details className={styles.trouble}>
          <summary>Gặp sự cố?</summary>
          <p className={styles.troubleLinks}>
            {state.downloadUrl ? (
              <a className={styles.troubleLink} href={state.downloadUrl} download>
                Tải lại bộ cài
              </a>
            ) : null}
            {!guest && state.deviceCode ? (
              <a className={styles.troubleLink} href={desktopAssistantLinkUrl(state.deviceCode)}>
                Mở trợ lý
              </a>
            ) : null}
            {!guest && troubleHref ? (
              <a className={styles.troubleLink} href={troubleHref}>
                Nhập mã
              </a>
            ) : null}
          </p>
        </details>
      ) : null}
    </>
  );
}
