'use client';

import { BellRing, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { listDesktopDevices } from './desktop-assistant-api';
import { DESKTOP_ASSISTANT_PAGE } from './desktop-assistant-contract';
import { DesktopInstallSteps } from './desktop-install-steps';
import { DesktopSwitchEntry, DesktopSwitchProgress } from './desktop-switch-account';
import {
  inviteSuppressed,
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
/** Dòng "đã ghi nhớ" sau khi chọn "Để sau" tự tắt sau chừng này. */
const NOTE_CLOSE_MS = 10_000;

/**
 * Lời mời cài Trợ lý SVN ERP cho Windows (chat và thông báo). Hiện ở góc phải dưới khi người dùng dùng web trên máy tính Windows và chưa
 * liên kết máy nào. Gắn một lần ở khung dùng chung của các phân hệ.
 *
 * Bấm "Đồng ý cài trợ lý" là lần đồng ý duy nhất: xin mã một lần, bắt đầu tải bộ cài, rồi thẻ chuyển sang các bước có trạng thái
 * (cài một chạm, xem `useDesktopInstall`).
 *
 * Thẻ chỉ hỏi "cài không": "Đồng ý cài trợ lý" hoặc "Để sau". "Để sau" hay bỏ qua không bấm thì hỏi lại sau 2 ngày.
 *
 * Không hiện (và không báo lỗi) khi: không phải Windows, đang trong khung nhúng, đang ở trang cài trợ lý, còn trong 2 ngày chờ,
 * đã có máy liên kết, hoặc không hỏi được danh sách máy (máy chủ chưa hỗ trợ).
 */
export function DesktopAssistantInvite({
  userId,
  userAgent,
  delayMs = CHECK_DELAY_MS,
  install: installOptions,
}: {
  /** Id người dùng đang đăng nhập; vắng thì không hiện (chưa biết là ai, hoặc không phải người dùng công ty). */
  readonly userId?: string;
  /** Chỉ để kiểm thử; mặc định lấy từ trình duyệt. */
  readonly userAgent?: string;
  readonly delayMs?: number;
  /** Chỉ để kiểm thử luồng cài (chu kỳ hỏi, cách tải). */
  readonly install?: DesktopInstallOptions;
}) {
  const [visible, setVisible] = useState(false);
  const [dismissed, setDismissed] = useState<'later'>();
  const { state, start, startSwitch, reset } = useDesktopInstall(installOptions);

  useEffect(() => {
    setVisible(false);
    if (!userId || typeof window === 'undefined') return undefined;
    if (window.self !== window.top) return undefined;
    if (window.location.pathname.startsWith(DESKTOP_ASSISTANT_PAGE)) return undefined;
    if (!isWindowsDesktop(userAgent ?? window.navigator.userAgent)) return undefined;
    if (inviteSuppressed(readInviteState(userId), Date.now())) return undefined;
    const cached = readSessionDevices(userId);
    if (cached === true || cached === 'unavailable') return undefined;

    let active = true;
    const timer = window.setTimeout(() => {
      if (cached === false) {
        markInviteShown(userId, Date.now());
        setVisible(true);
        return;
      }
      listDesktopDevices()
        .then((devices) => {
          writeSessionDevices(userId, devices.length > 0);
          // Cờ toàn trình duyệt cho thẻ ở trang đăng nhập (xấp xỉ, xem `markBrowserLinked`); hết máy thì gỡ cờ.
          markBrowserLinked(devices.length > 0);
          if (active && devices.length === 0) {
            markInviteShown(userId, Date.now());
            setVisible(true);
          }
        })
        .catch(() => writeSessionDevices(userId, 'unavailable'));
    }, delayMs);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [userId, userAgent, delayMs]);

  // Đã liên kết xong: nhớ để không mời lại, rồi tự đóng thẻ.
  useEffect(() => {
    if (state.phase !== 'linked' || !userId) return undefined;
    writeSessionDevices(userId, true);
    markBrowserLinked(true);
    const timer = window.setTimeout(() => setVisible(false), LINKED_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [state.phase, userId]);

  // Sau "Để sau": một dòng ngắn nói rõ khi nào hỏi lại và cài ngay ở đâu.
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
          <span className={styles.icon} aria-hidden>
            <BellRing size={18} />
          </span>
          <div className={styles.headText}>
            <p className={styles.text}>
              Sẽ hỏi lại sau {INVITE_SNOOZE_DAYS} ngày. Muốn cài ngay:{' '}
              <a className={styles.link} href={DESKTOP_ASSISTANT_PAGE}>
                Tài khoản → Trợ lý SVN ERP
              </a>
              .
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

  const installing = state.phase !== 'idle';
  const close = () => {
    reset();
    setVisible(false);
  };

  return (
    <aside className={styles.card} aria-label="Lời mời cài trợ lý thông báo">
      <div className={styles.head}>
        <span className={styles.icon} aria-hidden>
          <BellRing size={18} />
        </span>
        <div className={styles.headText}>
          <p className={styles.title}>
            {state.mode === 'switch'
              ? state.phase === 'linked'
                ? 'Đã chuyển trợ lý'
                : 'Chuyển Trợ lý SVN ERP sang tài khoản này'
              : state.phase === 'linked'
                ? 'Đã liên kết trợ lý'
                : installing
                  ? 'Cài Trợ lý SVN ERP'
                  : 'Cài Trợ lý SVN ERP cho Windows'}
          </p>
          {!installing ? (
            <p className={styles.text}>
              Trợ lý là một biểu tượng nổi trên màn hình Windows: bấm vào để chat nội bộ và chat công việc (đầy đủ như web: tệp, ảnh,
              đính kèm) và xem thông báo hệ thống, không cần mở trình duyệt.{' '}
              <a className={styles.link} href={DESKTOP_ASSISTANT_PAGE}>
                Tìm hiểu thêm
              </a>
            </p>
          ) : null}
        </div>
        {installing ? (
          <button type="button" className={styles.close} aria-label="Đóng" onClick={close}>
            <X size={16} aria-hidden />
          </button>
        ) : null}
      </div>

      {!installing ? (
        <>
        <div className={styles.actions}>
          <button type="button" className={styles.primary} onClick={() => void start()}>
            Đồng ý cài trợ lý
          </button>
          <button
            type="button"
            className={styles.secondary}
            onClick={() => {
              snoozeInvite(userId, Date.now());
              setVisible(false);
              setDismissed('later');
            }}
          >
            Để sau
          </button>
        </div>
        <DesktopSwitchEntry onSwitch={() => void startSwitch()} />
        </>
      ) : state.phase === 'starting' ? (
        <p className={styles.status} role="status">
          {state.mode === 'switch' ? 'Đang chuẩn bị chuyển trợ lý...' : 'Đang chuẩn bị bộ cài...'}
        </p>
      ) : state.phase === 'error' || state.phase === 'expired' ? (
        <>
          <p className={styles.error} role="alert">
            {state.phase === 'expired'
              ? 'Đã quá 15 phút mà trợ lý chưa liên kết. Bấm "Thử lại" để lấy mã mới.'
              : (state.error ?? 'Không bắt đầu được việc cài đặt.')}
          </p>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={() => void (state.mode === 'switch' ? startSwitch() : start())}>
              Thử lại
            </button>
            <button type="button" className={styles.secondary} onClick={close}>
              Đóng
            </button>
          </div>
        </>
      ) : state.mode === 'switch' ? (
        <DesktopSwitchProgress state={state} onInstall={() => void start()} />
      ) : (
        <>
          <DesktopInstallSteps state={state} troubleHref={DESKTOP_ASSISTANT_PAGE} />
          <a className={styles.link} href={DESKTOP_ASSISTANT_PAGE}>
            Xem hướng dẫn đầy đủ
          </a>
        </>
      )}
    </aside>
  );
}
