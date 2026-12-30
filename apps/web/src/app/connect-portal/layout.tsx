import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

/**
 * Cổng khách hàng ERP Connect. Chỉ được phục vụ trên host cổng khách (CONNECT_PORTAL_HOST), xem `proxy.ts`: trên host ERP đường dẫn này trả 404. Cookie phiên khách
 * chỉ thuộc host này nên tách hẳn khỏi cookie ERP.
 */
export const metadata: Metadata = {
  title: 'ERP Connect',
  description: 'Trao đổi trực tiếp với doanh nghiệp bạn làm việc cùng',
  manifest: '/manifest.webmanifest',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#ffffff', interactiveWidget: 'resizes-content' };

export default function ConnectPortalLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
