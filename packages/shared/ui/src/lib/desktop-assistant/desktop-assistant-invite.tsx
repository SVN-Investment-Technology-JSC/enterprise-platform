'use client';

import { BellRing, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getDesktopDeviceStatus } from './desktop-assistant-api';
import { DESKTOP_ASSISTANT_PAGE } from './desktop-assistant-contract';
import { DesktopInstallSteps } from './desktop-install-steps';
import { DesktopSwitchLink } from './desktop-switch-account';
import { useDesktopLinkCode } from './use-desktop-link-code';
import { useDesktopSwitch, type DesktopSwitchOptions } from './use-desktop-switch';
import {
  clearDeviceMark,
  dropLegacyLinkedFlag,
  inviteClosedThisSession,
  inviteSuppressed,
  INVITE_SNOOZE_DAYS,
  isWindowsDesktop,
  markInstallStarted,
  markInviteClosed,
  readDeviceCheck,
  readDeviceMark,
  readInviteState,
  snoozeInvite,
  writeDeviceCheck,
} from './assistant-invite-model';
import { useDesktopInstall, type DesktopInstallOptions } from './use-desktop-install';
import { applyAssistantPushRule } from './assistant-push-guard';
import styles from './desktop-assistant-invite.module.css';

/** Chờ một chút sau khi trang tải để thẻ không chen với lúc trang đang dựng (vẫn là "nhắc ngay" với người dùng). */
const CHECK_DELAY_MS = 800;
/** Báo "Đã liên kết" xong thì tự đóng thẻ sau chừng này. */
const LINKED_CLOSE_MS = 7_000;
/** Chuyển tài khoản xong thì tự đóng thẻ sau chừng này. */
const SWITCH_CLOSE_MS = 3_000;
/** Dòng "đã ghi nhớ" sau khi chọn "Để sau" tự tắt sau chừng này. */
const NOTE_CLOSE_MS = 10_000;

/** Thẻ đang nhắc gì: cài trợ lý cho máy này, hay chuyển trợ lý của máy này sang tài khoản đang đăng nhập. */
export type InviteMode = 'install' | 'switch';

/**
 * Lời mời của Trợ lý desktop ERP, ở góc phải dưới mọi phân hệ, cho người đã đăng nhập trên máy tính Windows. Nhắc theo MÁY (dấu máy của
 * trình duyệt, xem `assistant-invite-model`), ngay khi vào trang:
 * - không có dấu máy (máy này chưa có trợ lý, kể cả khi tài khoản có máy ở nơi khác) → dạng cài: "Cài trợ lý" / "Để sau" + liên kết nhỏ
 *   "Đã có trợ lý? Chuyển sang tài khoản này";
 * - có dấu máy → hỏi máy chủ máy đó thuộc ai (nhớ 5 phút): của mình thì thôi; của người khác → dạng chuyển: "Chuyển sang tài khoản
 *   này" / "Để sau"; đã gỡ → xoá dấu, dạng cài. Hỏi lỗi thì không nhắc (không đoán).
 * "Để sau" ẩn 2 ngày theo người dùng; đóng bằng X thì thôi trong phiên tab; đang cài/chuyển (30 phút) thì không nhắc chồng. Nút cài và
 * liên kết chuyển dùng chung MỘT mã (`useDesktopLinkCode`).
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
  const [mode, setMode] = useState<InviteMode>();
  const [dismissed, setDismissed] = useState<'later'>();
  const visible = mode !== undefined;
  const linkCode = useDesktopLinkCode({ prefetch: visible });
  const { state, start, reset } = useDesktopInstall({ ...installOptions, linkCode });
  const sw = useDesktopSwitch(linkCode, switchOptions);

  useEffect(() => {
    setMode(undefined);
    if (!userId || typeof window === 'undefined') return undefined;
    if (window.self !== window.top) return undefined;
    if (!isWindowsDesktop(userAgent ?? window.navigator.userAgent)) return undefined;
    dropLegacyLinkedFlag();
    // Việc kiểm máy này (và quy tắc Web Push đi kèm) chạy cả khi thẻ không được phép hiện (đang "Để sau", đã đóng, đang ở trang trợ lý).
    const promptAllowed =
      !window.location.pathname.startsWith(DESKTOP_ASSISTANT_PAGE) &&
      !inviteSuppressed(readInviteState(userId), Date.now()) &&
      !inviteClosedThisSession(userId);

    let active = true;
    /** Máy này đối với người dùng: chưa có trợ lý / trợ lý của mình / của người khác / không biết (hỏi lỗi). */
    const check = async (): Promise<'none' | 'mine' | 'other' | 'unknown'> => {
      const mark = readDeviceMark();
      if (!mark) {
        void applyAssistantPushRule(userId, 'none');
        return 'none';
      }
      const cached = readDeviceCheck(userId, mark.deviceId);
      if (cached === 'mine' || cached === 'other') return cached;
      if (cached === 'unavailable') return 'unknown';
      try {
        const status = await getDesktopDeviceStatus(mark.deviceId);
        void applyAssistantPushRule(userId, status);
        if (status === 'gone') {
          // Trợ lý của máy này đã bị gỡ: coi như máy chưa cài.
          clearDeviceMark();
          return 'none';
        }
        writeDeviceCheck(userId, mark.deviceId, status);
        return status;
      } catch {
        writeDeviceCheck(userId, mark.deviceId, 'unavailable');
        return 'unknown';
      }
    };
    const timer = window.setTimeout(() => {
      void check().then((result) => {
        if (!active || !promptAllowed) return;
        // Hỏi lỗi thì không nhắc (không đoán); máy có trợ lý của mình thì thôi.
        if (result === 'none') setMode('install');
        else if (result === 'other') setMode('switch');
      });
    }, delayMs);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [userId, userAgent, delayMs]);

  // Cài hoặc chuyển xong (hook đã ghi dấu máy): tự đóng thẻ (chuyển: 3 giây).
  const linkedBy = state.phase === 'linked' ? 'install' : sw.phase === 'linked' ? 'switch' : undefined;
  useEffect(() => {
    if (!linkedBy) return undefined;
    // Trợ lý trên máy này giờ là của người này: thôi Web Push để không báo trùng.
    if (userId) void applyAssistantPushRule(userId, 'mine');
    const timer = window.setTimeout(() => setMode(undefined), linkedBy === 'switch' ? SWITCH_CLOSE_MS : LINKED_CLOSE_MS);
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
    markInviteClosed(userId);
    reset();
    sw.reset();
    setMode(undefined);
  };
  const later = () => {
    snoozeInvite(userId, Date.now());
    reset();
    sw.reset();
    setMode(undefined);
    setDismissed('later');
  };
  const beginInstall = () => {
    markInstallStarted(userId, Date.now());
    void start();
  };
  const openSwitch = () => {
    markInstallStarted(userId, Date.now());
    sw.onOpen();
  };
  const laterButton = (
    <button type="button" className={styles.secondary} onClick={later}>
      Để sau
    </button>
  );

  return (
    <aside className={styles.card} aria-label={mode === 'switch' ? 'Chuyển trợ lý sang tài khoản này' : 'Lời mời cài trợ lý'}>
      <div className={styles.head}>
        <span className={styles.icon} aria-hidden>
          <BellRing size={18} />
        </span>
        <div className={styles.headText}>
          <p className={styles.title}>
            {mode === 'switch' && !installing ? 'Trợ lý trên máy này đang dùng tài khoản khác.' : 'Cài trợ lý cho máy này'}
          </p>
          {mode === 'install' && !installing ? (
            <p className={styles.text}>Chat và nhận thông báo ngay trên màn hình, không cần mở trình duyệt.</p>
          ) : null}
        </div>
        <button type="button" className={styles.close} aria-label="Đóng" onClick={close}>
          <X size={16} aria-hidden />
        </button>
      </div>

      {installing ? (
        state.phase === 'starting' ? (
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
        )
      ) : mode === 'switch' ? (
        sw.phase === 'linked' ? (
          <p className={styles.status} role="status">
            Đã chuyển sang tài khoản này.
          </p>
        ) : (
          <>
            <div className={styles.actions}>
              {sw.href ? (
                <a className={styles.primary} href={sw.href} onClick={openSwitch}>
                  Chuyển sang tài khoản này
                </a>
              ) : sw.error ? (
                <button type="button" className={styles.primary} onClick={sw.retry}>
                  Thử lại
                </button>
              ) : (
                <button type="button" className={styles.primary} disabled aria-busy="true">
                  Đang chuẩn bị…
                </button>
              )}
              {laterButton}
            </div>
            {sw.phase === 'waiting' ? (
              <p className={styles.status} role="status">
                {sw.stale ? (
                  <>
                    Chưa thấy trợ lý?{' '}
                    <button type="button" className={styles.inlineLink} onClick={beginInstall}>
                      Cài trợ lý
                    </button>
                  </>
                ) : (
                  'Đang chờ trợ lý…'
                )}
              </p>
            ) : null}
          </>
        )
      ) : (
        <>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={beginInstall}>
              Cài trợ lý
            </button>
            {laterButton}
          </div>
          <DesktopSwitchLink sw={{ ...sw, onOpen: openSwitch }} onInstall={beginInstall} />
        </>
      )}
    </aside>
  );
}
