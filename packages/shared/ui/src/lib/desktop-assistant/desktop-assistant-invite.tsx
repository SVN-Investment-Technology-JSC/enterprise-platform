'use client';

import { BellRing, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { listDesktopDevices } from './desktop-assistant-api';
import { DESKTOP_ASSISTANT_PAGE } from './desktop-assistant-contract';
import { DesktopInstallSteps } from './desktop-install-steps';
import { DesktopSwitchLink } from './desktop-switch-account';
import { useDesktopLinkCode } from './use-desktop-link-code';
import { useDesktopSwitch, type DesktopSwitchOptions } from './use-desktop-switch';
import {
  clearInviteSuppression,
  inviteSuppressed,
  isBrowserLinked,
  markInstallStarted,
  recordHadDevice,
  isWindowsDesktop,
  markBrowserLinked,
  markInviteShown,
  INVITE_SNOOZE_DAYS,
  readInviteState,
  readSessionDevices,
  snoozeInvite,
  writeSessionDevices,
} from './assistant-invite-model';
import { useDesktopInstall, type DesktopInstallOptions } from './use-desktop-install';
import styles from './desktop-assistant-invite.module.css';

/** Chờ chút rồi mới hỏi danh sách máy, để việc này không tranh băng thông với lúc trang đang tải. */
const CHECK_DELAY_MS = 2_500;
/** Báo "Đã liên kết" xong thì tự đóng thẻ sau chừng này. */
const LINKED_CLOSE_MS = 7_000;
/** Chuyển tài khoản xong thì tự đóng thẻ sau chừng này. */
const SWITCH_CLOSE_MS = 3_000;
/** Dòng "đã ghi nhớ" sau khi chọn "Để sau" tự tắt sau chừng này. */
const NOTE_CLOSE_MS = 10_000;

/**
 * Lời mời cài Trợ lý desktop ERP (chat và thông báo). Hiện ở góc phải dưới khi người dùng dùng web trên máy tính Windows và chưa
 * liên kết máy nào. Gắn một lần ở khung dùng chung của các phân hệ.
 *
 * Bấm "Cài trợ lý" là lần đồng ý duy nhất: xin mã một lần, bắt đầu tải bộ cài, rồi thẻ chuyển sang các bước có trạng thái (xem
 * `useDesktopInstall`). Liên kết nhỏ "Đã có trợ lý? Chuyển sang tài khoản này" mở thẳng app bằng mã xin sẵn (xem `useDesktopSwitch`).
 * "Để sau" hay bỏ qua không bấm thì hỏi lại sau 2 ngày. Chữ tối thiểu: tiêu đề, một dòng, hai nút, một liên kết.
 *
 * Không hiện (và không báo lỗi) khi: không phải Windows, đang trong khung nhúng, đang ở trang cài trợ lý, còn trong 2 ngày chờ,
 * đã có máy liên kết, hoặc không hỏi được danh sách máy (máy chủ chưa hỗ trợ).
 */
export function DesktopAssistantInvite({
  userId,
  userAgent,
  delayMs = CHECK_DELAY_MS,
  install: installOptions,
  switchOptions,
}: {
  /** Id người dùng đang đăng nhập; vắng thì không hiện (chưa biết là ai, hoặc không phải người dùng công ty). */
  readonly userId?: string;
  /** Chỉ để kiểm thử; mặc định lấy từ trình duyệt. */
  readonly userAgent?: string;
  readonly delayMs?: number;
  /** Chỉ để kiểm thử luồng cài (chu kỳ hỏi, cách tải). */
  readonly install?: DesktopInstallOptions;
  /** Chỉ để kiểm thử luồng chuyển (chu kỳ hỏi). */
  readonly switchOptions?: DesktopSwitchOptions;
}) {
  const [visible, setVisible] = useState(false);
  const [dismissed, setDismissed] = useState<'later'>();
  // MỘT mã cho cả thẻ: xin sẵn khi thẻ hiện; nút Cài (tải bộ cài mang mã) và liên kết chuyển tài khoản dùng chung mã này.
  const linkCode = useDesktopLinkCode({ prefetch: visible });
  const { state, start, reset } = useDesktopInstall({ ...installOptions, linkCode });
  const sw = useDesktopSwitch(linkCode, switchOptions);

  useEffect(() => {
    setVisible(false);
    if (!userId || typeof window === 'undefined') return undefined;
    if (window.self !== window.top) return undefined;
    if (window.location.pathname.startsWith(DESKTOP_ASSISTANT_PAGE)) return undefined;
    if (!isWindowsDesktop(userAgent ?? window.navigator.userAgent)) return undefined;
    const stored = readInviteState(userId);
    const suppressed = inviteSuppressed(stored, Date.now());
    // Đã từng có máy (cờ của trình duyệt hoặc lần hỏi trước của tài khoản này): phải hỏi lại KỂ CẢ khi thẻ đang trong thời gian ẩn, để
    // biết máy vừa bị gỡ hết thì mời lại ngay.
    const hadDevice = isBrowserLinked() || stored.hadDevice === true;
    if (suppressed && !hadDevice) return undefined;
    const cached = readSessionDevices(userId);
    if (cached === true || cached === 'unavailable') return undefined;
    if (cached === false && suppressed) return undefined;

    let active = true;
    const show = () => {
      if (!active) return;
      markInviteShown(userId, Date.now());
      setVisible(true);
    };
    const timer = window.setTimeout(() => {
      if (cached === false) {
        show();
        return;
      }
      listDesktopDevices()
        .then((devices) => {
          const has = devices.length > 0;
          writeSessionDevices(userId, has);
          // Cờ toàn trình duyệt cho thẻ ở trang đăng nhập (xấp xỉ, xem `markBrowserLinked`); hết máy thì gỡ cờ.
          markBrowserLinked(has);
          recordHadDevice(userId, has);
          if (has) return;
          if (hadDevice) {
            // Vừa gỡ hết máy: bỏ mọi mốc ẩn và mời lại ngay (một lần: `hadDevice` đã về false).
            clearInviteSuppression(userId);
            show();
            return;
          }
          if (!suppressed) show();
        })
        .catch(() => writeSessionDevices(userId, 'unavailable'));
    }, delayMs);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [userId, userAgent, delayMs]);

  // Đã liên kết (cài hoặc chuyển) xong: nhớ để không mời lại, rồi tự đóng thẻ (chuyển: 3 giây).
  const linkedBy = state.phase === 'linked' ? 'install' : sw.phase === 'linked' ? 'switch' : undefined;
  useEffect(() => {
    if (!linkedBy || !userId) return undefined;
    writeSessionDevices(userId, true);
    markBrowserLinked(true);
    recordHadDevice(userId, true);
    const timer = window.setTimeout(() => setVisible(false), linkedBy === 'switch' ? SWITCH_CLOSE_MS : LINKED_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [linkedBy, userId]);

  useEffect(() => {
    if (!dismissed) return undefined;
    const timer = window.setTimeout(() => setDismissed(undefined), NOTE_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [dismissed]);

  if (!userId) return null;
  if (dismissed && !visible) {
    return (
      <div className={styles.card} role="status">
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

  const installing = state.phase !== 'idle';
  const close = () => {
    reset();
    sw.reset();
    setVisible(false);
  };

  return (
    <aside className={styles.card} aria-label="Lời mời cài trợ lý">
      <div className={styles.head}>
        <span className={styles.icon} aria-hidden>
          <BellRing size={18} />
        </span>
        <div className={styles.headText}>
          <p className={styles.title}>Trợ lý desktop ERP</p>
          {!installing ? <p className={styles.text}>Chat và nhận thông báo ngay trên màn hình, không cần mở trình duyệt.</p> : null}
        </div>
        <button type="button" className={styles.close} aria-label="Đóng" onClick={close}>
          <X size={16} aria-hidden />
        </button>
      </div>

      {!installing ? (
        <>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              onClick={() => {
                // Không tính là ẩn 2 ngày: chỉ ẩn ngắn trong lúc cài; chưa có máy thì sau đó mời lại.
                markInstallStarted(userId, Date.now());
                void start();
              }}
            >
              Cài trợ lý
            </button>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => {
                snoozeInvite(userId, Date.now());
                sw.reset();
                setVisible(false);
                setDismissed('later');
              }}
            >
              Để sau
            </button>
          </div>
          <DesktopSwitchLink
            sw={sw}
            onInstall={() => {
              markInstallStarted(userId, Date.now());
              void start();
            }}
          />
        </>
      ) : state.phase === 'starting' ? (
        <p className={styles.status} role="status">
          Đang chuẩn bị…
        </p>
      ) : state.phase === 'error' || state.phase === 'expired' ? (
        <>
          <p className={styles.error} role="alert">
            {state.phase === 'expired' ? 'Mã đã hết hạn.' : (state.error ?? 'Không cài được.')}
          </p>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={() => void start()}>
              Thử lại
            </button>
          </div>
        </>
      ) : (
        <DesktopInstallSteps state={state} troubleHref={DESKTOP_ASSISTANT_PAGE} />
      )}
    </aside>
  );
}
