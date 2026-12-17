import type { ReactNode } from 'react';
import Link from 'next/link';
import styles from './legal-page.module.scss';

/** Ngày cập nhật gần nhất của hai văn bản pháp lý (đổi khi sửa nội dung). */
export const LEGAL_UPDATED = '18/12/2026';

/** Email liên hệ về dữ liệu cá nhân; đặt bằng `NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`, không đặt thì không hiện dòng email. */
export function legalContactEmail(): string | undefined {
  const value = process.env['NEXT_PUBLIC_LEGAL_CONTACT_EMAIL']?.trim();
  return value ? value : undefined;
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
