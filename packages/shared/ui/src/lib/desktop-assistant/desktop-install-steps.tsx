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
 * Bốn bước của cài một chạm, có trạng thái: ① Đã tải ② Chạy tệp vừa tải ③ Mở trợ lý để hoàn tất ④ Đã liên kết. Dùng chung cho
 * lời mời và trang cài đặt. Nút ở bước ③ là liên kết `svnerp-assistant://` để chính người dùng bấm.
 */
export function DesktopInstallSteps({ state }: { state: DesktopInstallState }) {
  const linked = state.phase === 'linked';
  const waiting = state.phase === 'waiting';
  return (
    <ol className={styles.steps} aria-label="Các bước cài trợ lý">
      <Step index={1} status="done" label="Đã tải bộ cài" />
      <Step index={2} status={linked ? 'done' : 'current'} label="Chạy tệp vừa tải">
        {waiting ? (
          <p className={styles.note}>
            Nếu Windows hiện &quot;Windows đã bảo vệ máy tính của bạn&quot;: bấm &quot;Thông tin thêm&quot; rồi &quot;Vẫn chạy&quot;. Chỉ hiện ở lần cài đầu.
          </p>
        ) : null}
      </Step>
      <Step index={3} status={linked ? 'done' : 'pending'} label="Mở trợ lý để hoàn tất">
        {waiting && state.deviceCode ? (
          <>
            <a className={styles.open} href={desktopAssistantLinkUrl(state.deviceCode)}>
              Mở trợ lý để hoàn tất
            </a>
            <p className={styles.hint}>Bấm sau khi đã chạy tệp. Trình duyệt hỏi mở &quot;SVN ERP Assistant&quot; thì chọn Mở.</p>
          </>
        ) : null}
      </Step>
      <Step index={4} status={linked ? 'done' : 'pending'} label={linked ? `Đã liên kết${state.device ? ` máy ${state.device.deviceName}` : ''}` : 'Đã liên kết'}>
        {waiting ? <p className={styles.hint}>Trang tự cập nhật ngay khi máy kết nối, bạn không cần tải lại.</p> : null}
      </Step>
    </ol>
  );
}
