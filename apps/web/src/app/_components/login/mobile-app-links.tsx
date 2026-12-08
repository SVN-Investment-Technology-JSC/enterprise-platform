import styles from './login-screen.module.css';

/** Liên kết tải app di động chính thức (cùng gói `com.savina.enterprise.platform` với liên kết mở app trong `lib/app-links.ts`). */
export const APP_STORE_URL = 'https://apps.apple.com/app/svn-erp/id6833822060';
export const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=com.savina.enterprise.platform';

/** Biểu tượng Google Play: tam giác bốn màu, vẽ bằng bốn mảnh. */
function PlayMark() {
  return (
    <svg viewBox="0 0 24 24" width={26} height={26} aria-hidden focusable="false">
      <path d="M3.6 1.9 13.2 12 3.6 22.1c-.3-.3-.4-.7-.4-1.1V3c0-.4.1-.8.4-1.1Z" fill="#00a0ff" />
      <path d="m17.2 8.1-4 3.9 4 3.9 4.2-2.4c.6-.4.6-1.7 0-2.1L17.2 8.1Z" fill="#ffd400" />
      <path d="M3.6 1.9c.3-.3.8-.3 1.3-.1l12.3 6.3-4 3.9L3.6 1.9Z" fill="#00e57a" />
      <path d="m13.2 12 4 3.9-12.3 6.3c-.5.2-1 .2-1.3-.1L13.2 12Z" fill="#ff3a44" />
    </svg>
  );
}

/** Biểu tượng Apple (quả táo cắn dở). */
function AppleMark() {
  return (
    <svg viewBox="0 0 24 24" width={26} height={26} aria-hidden focusable="false" fill="currentColor">
      <path d="M12.15 6.9c-.95 0-2.42-1.08-3.96-1.04-2.04.03-3.91 1.18-4.96 3.01-2.12 3.68-.55 9.1 1.52 12.09 1.01 1.45 2.2 3.09 3.79 3.04 1.52-.07 2.09-.99 3.94-.99 1.83 0 2.35.99 3.96.95 1.64-.03 2.68-1.48 3.68-2.95 1.16-1.69 1.64-3.33 1.66-3.42-.04-.01-3.18-1.22-3.22-4.86-.03-3.04 2.48-4.49 2.6-4.56-1.43-2.09-3.62-2.32-4.39-2.38-2-.16-3.68 1.09-4.61 1.09ZM15.53 3.83c.84-1.01 1.4-2.43 1.25-3.83-1.21.05-2.66.8-3.53 1.82-.78.9-1.45 2.34-1.27 3.71 1.34.1 2.72-.69 3.55-1.7Z" />
    </svg>
  );
}

/**
 * Hai nút tải app di động dưới nút Đăng nhập. Mở liên kết cửa hàng ở tab mới. Là nút tự vẽ (chữ + biểu tượng), không dùng ảnh huy
 * hiệu chính thức của Apple và Google.
 */
export function MobileAppLinks() {
  return (
    <div className={styles['mobileApps']}>
      <p className={styles['mobileAppsTitle']}>Cài đặt ứng dụng trên điện thoại</p>
      <div className={styles['mobileAppsRow']}>
        <a
          className={styles['storeLink']}
          href={GOOGLE_PLAY_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Tải ứng dụng trên Google Play (Android)"
        >
          <PlayMark />
          <span className={styles['storeText']}>
            <span className={styles['storeSmall']}>GET IT ON</span>
            <span className={styles['storeName']}>Google Play</span>
          </span>
        </a>
        <a
          className={styles['storeLink']}
          href={APP_STORE_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Tải ứng dụng trên App Store (iPhone)"
        >
          <AppleMark />
          <span className={styles['storeText']}>
            <span className={styles['storeSmall']}>Download on the</span>
            <span className={styles['storeName']}>App Store</span>
          </span>
        </a>
      </div>
    </div>
  );
}
