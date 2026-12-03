'use client';

import { BellRing, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { checkInstallerAvailable, DesktopAssistantApiError } from './desktop-assistant-api';
import { DESKTOP_ASSISTANT_PAGE, DESKTOP_INSTALLER_PATH } from './desktop-assistant-contract';
import { DesktopInstallSteps } from './desktop-install-steps';
import {
  GUEST_INVITE_ID,
  INVITE_SNOOZE_DAYS,
  inviteSuppressed,
  dropLegacyLinkedFlag,
  readDeviceMark,
  isWindowsDesktop,
  markInstallStarted,
  readInviteState,
  snoozeInvite,
} from './assistant-invite-model';
import { downloadFromUrl } from '../download-file';
import styles from './desktop-assistant-invite.module.css';

/** Chờ chút rồi mới hiện, để thẻ không giành chú ý với form lúc trang vừa tải. */
const SHOW_DELAY_MS = 800;
/** Dòng "đã ghi nhớ" sau khi chọn "Để sau" tự tắt sau chừng này. */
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
 * Chỉ hiện khi trình duyệt KHÔNG có dấu máy (máy này chưa có trợ lý). "Để sau" ẩn 2 ngày (theo trình duyệt, id 'guest'); bỏ qua không
 * bấm thì lần sau vẫn hiện; đã bấm cài thì không nhắc chồng 30 phút.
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
  const [dismissed, setDismissed] = useState<'later'>();

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (window.self !== window.top) return undefined;
    if (!isWindowsDesktop(userAgent ?? window.navigator.userAgent)) return undefined;
    dropLegacyLinkedFlag();
    // Máy này đã có trợ lý (dấu máy): không mời cài; sau khi đăng nhập, thẻ của người đã đăng nhập lo việc chuyển tài khoản nếu cần.
    if (readDeviceMark()) return undefined;
    // Đang trong luồng liên kết (trợ lý vừa cài mở trang xác nhận, cần đăng nhập trước): đừng mời cài lại.
    if (new URLSearchParams(window.location.search).get('next')?.startsWith(DESKTOP_ASSISTANT_PAGE)) return undefined;
    if (inviteSuppressed(readInviteState(GUEST_INVITE_ID), Date.now())) return undefined;
    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [userAgent, delayMs]);

  useEffect(() => {
    if (!dismissed) return undefined;
    const timer = window.setTimeout(() => setDismissed(undefined), NOTE_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [dismissed]);

  const preparing = useRef(false);
  async function install() {
    // Bấm lần nữa trong lúc đang chuẩn bị: bỏ qua, không gửi thêm lượt kiểm tra hay tải.
    if (preparing.current) return;
    preparing.current = true;
    setPhase('starting');
    setError(undefined);
    try {
      await checkInstallerAvailable(DESKTOP_INSTALLER_PATH, { anonymous: true });
    } catch (cause) {
      // Bước kiểm trước chỉ để báo lỗi thân thiện: bị huỷ hay mất mạng (status 0) thì vẫn cho tải thẳng.
      if (!(cause instanceof DesktopAssistantApiError) || cause.status !== 0) {
        preparing.current = false;
        setPhase('error');
        setError(cause instanceof DesktopAssistantApiError ? cause.message : 'Không bắt đầu được việc tải bộ cài. Vui lòng thử lại.');
        return;
      }
    }
    preparing.current = false;
    (startDownload ?? ((url: string) => downloadFromUrl(url)))(DESKTOP_INSTALLER_PATH);
    // Không tính là ẩn 2 ngày: chỉ ẩn ngắn trong lúc cài; trình duyệt vẫn chưa có trợ lý liên kết thì sau đó mời lại.
    markInstallStarted(GUEST_INVITE_ID, Date.now());
    setPhase('waiting');
  }

  if (dismissed && !visible) {
    return (
      <div className={`${styles.card} ${styles.inline}`} role="status">
        <div className={styles.head}>
          <p className={`${styles.text} ${styles.headText}`}>Sẽ hỏi lại sau {INVITE_SNOOZE_DAYS} ngày.</p>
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
    <aside className={`${styles.card} ${styles.inline}`} aria-label="Lời mời cài trợ lý">
      <div className={styles.head}>
        <span className={styles.icon} aria-hidden>
          <BellRing size={18} />
        </span>
        <div className={styles.headText}>
          <p className={styles.title}>Trợ lý desktop ERP</p>
          {phase === 'idle' ? <p className={styles.text}>Chat và nhận thông báo ngay trên màn hình, không cần mở trình duyệt.</p> : null}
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
            Cài trợ lý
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
        </div>
      ) : phase === 'starting' ? (
        <p className={styles.status} role="status">
          Đang chuẩn bị…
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
