import type { ReactNode } from 'react';
import { ErpProviders } from '@/app/_components/erp-providers';

/** Khu vực ERP ngoài khung công ty/nền tảng: dùng chung provider của ERP (cổng khách thì không). */
export default function Layout({ children }: { children: ReactNode }) {
  return <ErpProviders>{children}</ErpProviders>;
}
