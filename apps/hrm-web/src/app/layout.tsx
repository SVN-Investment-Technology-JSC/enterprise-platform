import './global.css';
import { Be_Vietnam_Pro } from 'next/font/google';
import { HrmShell, Toaster } from '@enterprise-platform/feature-hrm';
import { BrandSlotProvider, TenantTheme, Toaster as RealtimeToaster, TitleTooltips, ContextMenuRoot } from '@enterprise-platform/shared-ui';

/**
 * Font chung của hệ thống: Be Vietnam Pro (thiết kế riêng cho tiếng Việt, dấu thoáng và rõ ở cỡ nhỏ). Tải cùng ứng dụng
 * qua `next/font` (tự lưu trữ lúc build, không gọi CDN khi chạy) và đưa ra biến `--font-sans`; `global.css` và các SCSS
 * module dùng biến này, nên đổi font chỉ cần sửa ở đây.
 */
const fontSans = Be_Vietnam_Pro({
  subsets: ['vietnamese', 'latin', 'latin-ext'],
  weight: ['300', '400', '500', '600', '700', '800'],
  variable: '--font-sans',
  display: 'swap',
});

export const metadata = {
  title: 'Nhân sự & Công · SVN ERP',
  description: 'Quản lý nhân sự, chấm công, ca làm việc và đơn từ phê duyệt.',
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
    <html lang="vi" className={fontSans.variable}>
      <body>
        <BrandSlotProvider>
          <TenantTheme />
          <Toaster>
            <HrmShell>{children}</HrmShell>
          </Toaster>
        </BrandSlotProvider>
        <RealtimeToaster duration={5000} />
        <TitleTooltips />
        <ContextMenuRoot />
      </body>
    </html>
  );
}
