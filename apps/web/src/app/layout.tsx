import './global.css';
import { Be_Vietnam_Pro } from 'next/font/google';
import { cn } from '@/lib/utils';

/**
 * Font chung của hệ thống: Be Vietnam Pro (thiết kế riêng cho tiếng Việt, dấu thoáng và rõ ở cỡ nhỏ), cùng font với mọi
 * phân hệ. Tải cùng ứng dụng qua `next/font` và đưa ra biến `--font-sans`.
 */
const fontSans = Be_Vietnam_Pro({
  subsets: ['vietnamese', 'latin', 'latin-ext'],
  weight: ['300', '400', '500', '600', '700', '800'],
  variable: '--font-sans',
  display: 'swap',
});

export const metadata = {
  title: 'SVN ERP',
  description: 'Multi-tenant modular SaaS platform',
  icons: {
    icon: '/favicon.ico',
    apple: '/apple-touch-icon.png',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="vi" className={cn('font-sans', fontSans.variable)}>
      {/* Chỉ khung HTML và font: provider của ERP nằm ở layout từng khu vực ERP (`_components/erp-providers`), cổng khách không nạp chúng. */}
      <body className={fontSans.className}>{children}</body>
    </html>
  );
}
