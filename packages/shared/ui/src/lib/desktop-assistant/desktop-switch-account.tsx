'use client';

import { desktopAssistantLinkUrl } from './desktop-assistant-contract';
import type { DesktopInstallState } from './use-desktop-install';
import styles from './desktop-switch-account.module.css';

/** Câu giải thích dùng chung: mỗi máy chỉ gắn với MỘT tài khoản. */
export const SWITCH_ACCOUNT_EXPLAIN =
  'Trợ lý chỉ nhận thông báo và chat của MỘT tài khoản trên mỗi máy. Chuyển sang tài khoản này thì tài khoản cũ ngừng nhận trên máy này.';

/**
 * Dòng phụ ở dưới nút "Đồng ý cài trợ lý": máy này đã có trợ lý (đang dùng tài khoản khác) thì chuyển nó sang tài khoản đang đăng nhập.
 * Bấm thì xin mã một lần (không tải bộ cài); phần tiếp theo do `DesktopSwitchProgress` hiện. Web không biết máy này đã có trợ lý hay
 * chưa nên không bao giờ tự hỏi lúc đăng nhập, chỉ hiện dòng này cho người dùng tự chọn.
 */
export function DesktopSwitchEntry({ onSwitch, busy = false }: { readonly onSwitch: () => void; readonly busy?: boolean }) {
  return (
    <div className={styles.entry}>
      <p className={styles.entryLine}>
        Máy này đã có trợ lý?{' '}
        <button type="button" className={styles.linkButton} disabled={busy} onClick={onSwitch}>
          Chuyển trợ lý sang tài khoản này
        </button>
      </p>
      <p className={styles.small}>{SWITCH_ACCOUNT_EXPLAIN}</p>
    </div>
  );
}

/**
 * Tiến trình chuyển trợ lý: nút "Mở trợ lý để chuyển" là liên kết `svnerp-assistant://link?code=` để NGƯỜI DÙNG tự bấm (web không tự
 * mở, tránh hộp thoại lặp). Thấy máy mới trong danh sách của tài khoản này thì báo đã chuyển. Quá 20 giây chưa thấy gì thì gợi ý cài.
 */
export function DesktopSwitchProgress({ state, onInstall }: { readonly state: DesktopInstallState; readonly onInstall: () => void }) {
  if (state.phase === 'linked') {
    return (
      <p className={styles.success} role="status">
        Trợ lý đã chuyển sang tài khoản này.
      </p>
    );
  }
  return (
    <div className={styles.progress} aria-label="Chuyển trợ lý sang tài khoản này">
      {state.deviceCode ? (
        <a className={styles.open} href={desktopAssistantLinkUrl(state.deviceCode)}>
          Mở trợ lý để chuyển
        </a>
      ) : null}
      <p className={styles.waiting} role="status">
        Đang chờ trợ lý xác nhận. Trình duyệt hỏi mở &quot;SVN ERP Assistant&quot; thì chọn Mở.
      </p>
      {state.stale ? (
        <p className={styles.hint} role="status">
          Chưa thấy trợ lý trên máy này.{' '}
          <button type="button" className={styles.linkButton} onClick={onInstall}>
            Bấm Cài trợ lý
          </button>{' '}
          nếu máy chưa có.
        </p>
      ) : null}
      <p className={styles.small}>{SWITCH_ACCOUNT_EXPLAIN}</p>
    </div>
  );
}
