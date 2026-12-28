import type { ReactNode } from 'react';
import Link from 'next/link';
import styles from './legal-page.module.scss';

/** Ngày cập nhật gần nhất của hai văn bản pháp lý (đổi khi sửa nội dung). */
export const LEGAL_UPDATED = '18/12/2026';

/** Email liên hệ mặc định về dữ liệu cá nhân (Google yêu cầu có địa chỉ liên hệ công khai để Publish ứng dụng OAuth). */
export const LEGAL_CONTACT_EMAIL_DEFAULT = 'lienhe@svndts.com';

/** Email liên hệ về dữ liệu cá nhân; đặt đè bằng `NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`, không đặt thì dùng {@link LEGAL_CONTACT_EMAIL_DEFAULT}. */
export function legalContactEmail(): string {
  const value = process.env['NEXT_PUBLIC_LEGAL_CONTACT_EMAIL']?.trim();
  return value || LEGAL_CONTACT_EMAIL_DEFAULT;
}

/** Khung chung của trang Chính sách riêng tư và Điều khoản sử dụng (trang công khai, không cần đăng nhập). */
export function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className={styles.page}>
      <nav className={styles.nav} aria-label="Văn bản pháp lý">
        <Link href="/">SVN ERP</Link>
        <Link href="/privacy">Chính sách riêng tư</Link>
        <Link href="/terms">Điều khoản sử dụng</Link>
      </nav>
      <article className={styles.sheet}>
        <h1>{title}</h1>
        <p className={styles.meta}>Cập nhật lần cuối: {LEGAL_UPDATED}</p>
        {children}
      </article>
    </main>
  );
}
