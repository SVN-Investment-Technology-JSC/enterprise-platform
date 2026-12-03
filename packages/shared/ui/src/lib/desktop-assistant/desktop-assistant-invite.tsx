'use client';

import { BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import { listDesktopDevices } from './desktop-assistant-api';
import { DESKTOP_ASSISTANT_PAGE } from './desktop-assistant-contract';
import {
  inviteSuppressed,
  isWindowsDesktop,
  neverInvite,
  readInviteState,
  readSessionDevices,
  snoozeInvite,
  writeSessionDevices,
} from './assistant-invite-model';
import styles from './desktop-assistant-invite.module.css';

/** Chờ chút rồi mới hỏi danh sách máy, để việc này không tranh băng thông với lúc trang đang tải. */
const CHECK_DELAY_MS = 2_500;

/**
 * Lời mời cài trợ lý thông báo cho Windows. Hiện ở góc phải dưới khi người dùng dùng web trên máy tính Windows và chưa
 * liên kết máy nào. Gắn một lần ở khung dùng chung của các phân hệ.
 *
 * Không hiện (và không báo lỗi) khi: không phải Windows, đang trong khung nhúng, đang ở trang cài trợ lý, đã chọn "Để sau"
 * (14 ngày) hay "Không hỏi lại", đã có máy liên kết, hoặc không hỏi được danh sách máy (máy chủ chưa hỗ trợ). Chỉ hỏi máy chủ
 * một lần mỗi phiên trình duyệt.
 */
export function DesktopAssistantInvite({
  userId,
  userAgent,
  delayMs = CHECK_DELAY_MS,
}: {
  /** Id người dùng đang đăng nhập; vắng thì không hiện (chưa biết là ai, hoặc không phải người dùng công ty). */
  readonly userId?: string;
  /** Chỉ để kiểm thử; mặc định lấy từ trình duyệt. */
  readonly userAgent?: string;
  readonly delayMs?: number;
}) {
  const [visible, setVisible] = useState(false);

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
        setVisible(true);
        return;
      }
      listDesktopDevices()
        .then((devices) => {
          writeSessionDevices(userId, devices.length > 0);
          if (active && devices.length === 0) setVisible(true);
        })
        .catch(() => writeSessionDevices(userId, 'unavailable'));
    }, delayMs);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [userId, userAgent, delayMs]);

  if (!visible || !userId) return null;
  return (
    <aside className={styles.card} aria-label="Lời mời cài trợ lý thông báo">
      <div className={styles.head}>
        <span className={styles.icon} aria-hidden>
          <BellRing size={18} />
        </span>
        <div>
          <p className={styles.title}>Cài trợ lý thông báo cho Windows</p>
          <p className={styles.text}>
            Nhận thông báo công việc, quy trình, chat ngay cả khi bạn không mở ERP. Bấm vào thông báo là mở đúng nội dung.
          </p>
        </div>
      </div>
      <div className={styles.actions}>
        <a className={styles.primary} href={DESKTOP_ASSISTANT_PAGE}>
          Cài đặt
        </a>
        <button
          type="button"
          className={styles.secondary}
          onClick={() => {
            snoozeInvite(userId, Date.now());
            setVisible(false);
          }}
        >
          Để sau
        </button>
        <button
          type="button"
          className={styles.secondary}
          onClick={() => {
            neverInvite(userId);
            setVisible(false);
          }}
        >
          Không hỏi lại
        </button>
      </div>
    </aside>
  );
}
