import type { ReactNode } from 'react';
import { ErpProviders } from '@/app/_components/erp-providers';

/** Khu vực ERP ngoài khung công ty (trang nhận lời mời ERP Connect bằng tài khoản ERP): dùng chung provider của ERP. */
export default function Layout({ children }: { children: ReactNode }) {
  return <ErpProviders>{children}</ErpProviders>;
}
