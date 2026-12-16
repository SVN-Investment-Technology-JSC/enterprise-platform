import type { ReactNode } from 'react';
import { BrandSlotProvider, TitleTooltips, ContextMenuRoot } from '@enterprise-platform/shared-ui';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/sonner';
import { StoreProvider } from '@/store/store-provider';
import { ScopedTenantTheme } from './scoped-tenant-theme';

/**
 * Các provider của ứng dụng ERP (thương hiệu, giao diện công ty, store, tooltip, toast, menu chuột phải). Mỗi khu vực ERP bọc chúng ở layout của mình; cổng khách
 * (`/connect-portal`) KHÔNG dùng, nên trang khách không nạp store, giao diện công ty hay bất kỳ trạng thái ERP nào (xem docs/svn-connect.md).
 */
export function ErpProviders({ children }: { children: ReactNode }) {
  return (
    <>
      <BrandSlotProvider>
        <ScopedTenantTheme />
        <StoreProvider>
          <TooltipProvider>{children}</TooltipProvider>
          <Toaster duration={5000} />
        </StoreProvider>
      </BrandSlotProvider>
      <TitleTooltips />
      <ContextMenuRoot />
    </>
  );
}
