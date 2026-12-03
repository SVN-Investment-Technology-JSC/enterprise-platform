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
 * Phương án dự phòng (tải lại, mở trợ lý bằng `svnerp-assistant://`) nằm trong mục "Gặp sự cố?"; mục này chỉ là liên kết để
 * chính người dùng bấm, không bao giờ tự chạy. Phần nhập mã (userCode) ở trang cài đặt, nên khung nhỏ chỉ dẫn tới đó.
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
  return (
    <>
      <ol className={styles.steps} aria-label="Các bước cài trợ lý">
        <Step index={1} status="done" label="Đang tải bộ cài">
          {waiting ? (
            <p className={styles.hint}>
              Nếu trình duyệt hỏi có giữ tệp không (Chrome hay chặn tệp .exe), bấm &quot;Giữ&quot;.
            </p>
          ) : null}
        </Step>
        <Step index={2} status={linked ? 'done' : 'current'} label="Mở tệp vừa tải">
          {waiting ? (
            <p className={styles.note}>
              Mở tệp trong thanh tải xuống của trình duyệt. Nếu Windows hiện &quot;Windows đã bảo vệ PC của bạn&quot;: bấm &quot;Thông tin thêm&quot; rồi
              &quot;Vẫn chạy&quot;. Chỉ hiện ở lần cài đầu.
            </p>
          ) : null}
        </Step>
        {guest ? (
          <Step index={3} status="pending" label="Xác nhận trong trình duyệt">
            {waiting ? (
              <p className={styles.hint}>
                Trợ lý sẽ tự mở trang xác nhận trong trình duyệt. Đăng nhập (nếu được hỏi) rồi bấm &quot;Đồng ý&quot;.
              </p>
            ) : null}
          </Step>
        ) : (
          <Step
            index={3}
            status={linked ? 'done' : 'pending'}
            label={linked ? `Đã liên kết${state.device ? ` máy ${state.device.deviceName}` : ''}` : 'Tự liên kết'}
          >
            {waiting ? <p className={styles.hint}>Trợ lý tự liên kết với tài khoản của bạn. Trang tự cập nhật ngay khi máy kết nối, không cần tải lại.</p> : null}
          </Step>
        )}
      </ol>
      {waiting ? (
        <details className={styles.trouble}>
          <summary>Gặp sự cố?</summary>
          <ul className={styles.troubleList}>
            {state.downloadUrl ? (
              <li>
                Không thấy tệp tải về?{' '}
                <a className={styles.troubleLink} href={state.downloadUrl} download>
                  Tải lại bộ cài
                </a>
                .
              </li>
            ) : null}
            {guest ? (
              <li>Trang xác nhận không tự mở? Mở trợ lý ở khay hệ thống (cạnh đồng hồ) rồi chọn &quot;Liên kết tài khoản&quot;.</li>
            ) : null}
            {!guest && state.deviceCode ? (
              <li>
                Đã chạy trợ lý mà chưa tự liên kết?{' '}
                <a className={styles.troubleLink} href={desktopAssistantLinkUrl(state.deviceCode)}>
                  Mở trợ lý để hoàn tất
                </a>
                .
              </li>
            ) : null}
            {guest ? null : (
            <li>
              Trợ lý hiện một mã dạng WXYZ-2345?{' '}
              {troubleHref ? (
                <a className={styles.troubleLink} href={troubleHref}>
                  Nhập mã ở trang cài đặt
                </a>
              ) : (
                'Nhập mã ở phần "Liên kết máy với tài khoản" ngay trên trang này'
              )}
              .
            </li>
            )}
          </ul>
        </details>
      ) : null}
    </>
  );
}
