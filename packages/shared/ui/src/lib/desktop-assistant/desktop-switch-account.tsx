'use client';

import type { DesktopSwitch } from './use-desktop-switch';
import styles from './desktop-switch-account.module.css';

/** Chú thích khi rê chuột (không hiện thành đoạn văn): mỗi máy chỉ gắn với một tài khoản. */
export const SWITCH_ACCOUNT_TOOLTIP = 'Mỗi máy nhận thông báo và chat của một tài khoản. Tài khoản cũ sẽ ngừng nhận trên máy này.';

/**
 * Liên kết nhỏ "Đã có trợ lý? Chuyển sang tài khoản này" cho người dùng ở máy ĐÃ có trợ lý của tài khoản khác. Là thẻ `<a>` thật trỏ
 * `svnerp-assistant://link?code=…` (mã xin sẵn, xem `useDesktopSwitch`): bấm là mở app ngay. Trạng thái sau đó chỉ một dòng ngắn.
 */
export function DesktopSwitchLink({ sw, onInstall }: { readonly sw: DesktopSwitch; readonly onInstall: () => void }) {
  if (sw.phase === 'linked') {
    return (
      <p className={styles.success} role="status">
        Đã chuyển sang tài khoản này.
      </p>
    );
  }
  return (
    <div className={styles.entry}>
      <p className={styles.entryLine}>
        Đã có trợ lý?{' '}
        {sw.href ? (
          <a className={styles.link} href={sw.href} title={SWITCH_ACCOUNT_TOOLTIP} onClick={sw.onOpen}>
            Chuyển sang tài khoản này
          </a>
        ) : sw.error ? (
          <button type="button" className={styles.link} onClick={sw.retry}>
            Thử lại
          </button>
        ) : (
          <span className={styles.pending} aria-busy="true">
            Đang chuẩn bị…
          </span>
        )}
      </p>
      {sw.phase === 'waiting' ? (
        <p className={styles.small} role="status">
          {sw.stale ? (
            <>
              Chưa thấy trợ lý?{' '}
              <button type="button" className={styles.link} onClick={onInstall}>
                Cài trợ lý
              </button>
            </>
          ) : (
            'Đang chờ trợ lý…'
          )}
        </p>
      ) : null}
    </div>
  );
}
