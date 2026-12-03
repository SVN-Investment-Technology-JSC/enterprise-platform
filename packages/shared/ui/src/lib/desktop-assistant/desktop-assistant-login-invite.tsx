'use client';

import { BellRing, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { checkInstallerAvailable, DesktopAssistantApiError } from './desktop-assistant-api';
import { DESKTOP_INSTALLER_PATH } from './desktop-assistant-contract';
import { DesktopInstallSteps } from './desktop-install-steps';
import {
  declineInvite,
  GUEST_INVITE_ID,
  INVITE_DECLINE_DAYS,
  INVITE_SNOOZE_DAYS,
  inviteSuppressed,
  isBrowserLinked,
  isWindowsDesktop,
  markInviteShown,
  readInviteState,
  snoozeInvite,
} from './assistant-invite-model';
import { downloadFromUrl } from '../download-file';
import styles from './desktop-assistant-invite.module.css';

/** Chờ chút rồi mới hiện, để thẻ không giành chú ý với form lúc trang vừa tải. */
const SHOW_DELAY_MS = 800;
/** Dòng "đã ghi nhớ" sau khi chọn "Để sau" / "Không cần" tự tắt sau chừng này. */
const NOTE_CLOSE_MS = 10_000;

type Phase = 'idle' | 'starting' | 'waiting' | 'error';

/**
 * Lời mời cài trợ lý ở trang đăng nhập doanh nghiệp (chưa biết người dùng là ai). Chỉ hiện trên máy tính Windows, ngoài khung nhúng.
 * Nằm dưới form (không nổi) nên không che form đăng nhập ở mọi độ rộng.
 *
 * Bấm "Đồng ý cài trợ lý": hỏi trước đường tải bộ cài CHUNG (HEAD `…/desktop/installer`, không có mã) để báo lỗi thân thiện, rồi tải.
 * Chạy tệp xong, trợ lý tự mở trang xác nhận trong trình duyệt; người dùng đăng nhập (nếu được hỏi) và bấm "Đồng ý" ở đó. Chưa đăng
 * nhập nên KHÔNG có bước dò thiết bị.
 *
 * Lựa chọn nhớ theo trình duyệt (id 'guest'): "Để sau" ẩn 3 ngày, "Không cần" ẩn 7 ngày, không bấm gì thì 24 giờ sau mới hiện lại, đã
 * bấm "Đồng ý cài" thì ẩn 7 ngày. Không hiện nếu trình duyệt này đã có người liên kết trợ lý (cờ xấp xỉ, xem `markBrowserLinked`).
 */
export function DesktopAssistantLoginInvite({
  userAgent,
  delayMs = SHOW_DELAY_MS,
  startDownload,
}: {
  /** Chỉ để kiểm thử; mặc định lấy từ trình duyệt. */
  readonly userAgent?: string;
  readonly delayMs?: number;
  /** Chỉ để kiểm thử; mặc định tải bằng thẻ `<a download>` ẩn. */
  readonly startDownload?: (url: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string>();
  const [dismissed, setDismissed] = useState<'later' | 'declined'>();

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (window.self !== window.top) return undefined;
    if (!isWindowsDesktop(userAgent ?? window.navigator.userAgent)) return undefined;
    if (isBrowserLinked()) return undefined;
    if (inviteSuppressed(readInviteState(GUEST_INVITE_ID), Date.now())) return undefined;
    const timer = window.setTimeout(() => {
      markInviteShown(GUEST_INVITE_ID, Date.now());
      setVisible(true);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [userAgent, delayMs]);

  useEffect(() => {
    if (!dismissed) return undefined;
    const timer = window.setTimeout(() => setDismissed(undefined), NOTE_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [dismissed]);

  async function install() {
    setPhase('starting');
    setError(undefined);
    try {
      await checkInstallerAvailable(DESKTOP_INSTALLER_PATH, { anonymous: true });
    } catch (cause) {
      setPhase('error');
      setError(cause instanceof DesktopAssistantApiError ? cause.message : 'Không bắt đầu được việc tải bộ cài. Vui lòng thử lại.');
      return;
    }
    (startDownload ?? ((url: string) => downloadFromUrl(url)))(DESKTOP_INSTALLER_PATH);
    // Đã đồng ý cài: không nhắc lại ngay ở các lần tải trang sau.
    declineInvite(GUEST_INVITE_ID, Date.now());
    setPhase('waiting');
  }

  if (dismissed && !visible) {
    return (
      <div className={`${styles.card} ${styles.inline}`} role="status">
        <div className={styles.head}>
          <span className={styles.icon} aria-hidden>
            <BellRing size={18} />
          </span>
          <div className={styles.headText}>
            <p className={styles.text}>
              Nếu chưa cài, sẽ hỏi lại sau {dismissed === 'declined' ? INVITE_DECLINE_DAYS : INVITE_SNOOZE_DAYS} ngày. Muốn cài ngay: đăng
              nhập rồi vào Tài khoản → Trợ lý thông báo cho Windows.
            </p>
          </div>
          <button type="button" className={styles.close} aria-label="Đóng" onClick={() => setDismissed(undefined)}>
            <X size={16} aria-hidden />
          </button>
        </div>
      </div>
    );
  }
  if (!visible) return null;

  const close = () => {
    setPhase('idle');
    setVisible(false);
  };

  return (
    <aside className={`${styles.card} ${styles.inline}`} aria-label="Lời mời cài trợ lý thông báo">
      <div className={styles.head}>
        <span className={styles.icon} aria-hidden>
          <BellRing size={18} />
        </span>
        <div className={styles.headText}>
          <p className={styles.title}>{phase === 'idle' ? 'Cài trợ lý thông báo cho Windows' : 'Cài trợ lý thông báo'}</p>
          {phase === 'idle' ? (
            <p className={styles.text}>
              Khi bạn không mở trình duyệt hay ERP, trợ lý vẫn báo ngay trên màn hình Windows: việc được giao, hồ sơ chờ duyệt, tin nhắn
              chat và chat công việc. Bấm vào thông báo là mở đúng nội dung.
            </p>
          ) : null}
        </div>
        {phase !== 'idle' ? (
          <button type="button" className={styles.close} aria-label="Đóng" onClick={close}>
            <X size={16} aria-hidden />
          </button>
        ) : null}
      </div>

      {phase === 'idle' ? (
        <div className={styles.actions}>
          <button type="button" className={styles.primary} onClick={() => void install()}>
            Đồng ý cài trợ lý
          </button>
          <button
            type="button"
            className={styles.secondary}
            onClick={() => {
              snoozeInvite(GUEST_INVITE_ID, Date.now());
              setVisible(false);
              setDismissed('later');
            }}
          >
            Để sau
          </button>
          <button
            type="button"
            className={styles.secondary}
            onClick={() => {
              declineInvite(GUEST_INVITE_ID, Date.now());
              setVisible(false);
              setDismissed('declined');
            }}
          >
            Không cần
          </button>
        </div>
      ) : phase === 'starting' ? (
        <p className={styles.status} role="status">
          Đang chuẩn bị bộ cài...
        </p>
      ) : phase === 'error' ? (
        <>
          <p className={styles.error} role="alert">
            {error}
          </p>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={() => void install()}>
              Thử lại
            </button>
            <button type="button" className={styles.secondary} onClick={close}>
              Đóng
            </button>
          </div>
        </>
      ) : (
        <DesktopInstallSteps guest state={{ phase: 'waiting', downloadUrl: DESKTOP_INSTALLER_PATH }} />
      )}
    </aside>
  );
}
