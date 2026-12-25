'use client';

import * as sharedUi from '@enterprise-platform/shared-ui';
import type { LucideIcon } from 'lucide-react';

/**
 * Icon của phần Khách hàng (ERP Connect) vẽ theo VỊ TRÍ icon của hệ thống (`connect.*`, nhóm "ERP Connect" trong trang quản lý icon): quản trị gán icon riêng
 * cho vị trí thì hiện icon đó, chưa gán thì hiện icon Lucide mặc định (y như trước). Không có khung icon thương hiệu (kiểm thử giả `shared-ui`) thì vẽ icon mặc định.
 */
export function ConnectIcon({ slot, icon: Icon, size = 16, className }: { readonly slot: string; readonly icon: LucideIcon; readonly size?: number; readonly className?: string }) {
  const AppIcon = (sharedUi as Partial<typeof sharedUi>).AppIcon;
  if (!AppIcon) return <Icon size={size} className={className} aria-hidden="true" />;
  return <AppIcon slot={slot} fallback={Icon} size={size} className={className} />;
}

/** Vị trí icon của thẻ ERP theo tên icon máy chủ gửi (`ConnectCardIcon`). */
export const CARD_ICON_SLOTS: Readonly<Record<string, string>> = {
  package: 'connect.card.order',
  'file-text': 'connect.card.contract',
  receipt: 'connect.card.payment-term',
  wrench: 'connect.card.warranty',
  gift: 'connect.card.promotion',
  'bar-chart-3': 'connect.card.receivable',
  folder: 'connect.card.project',
  'check-circle': 'connect.card.task',
  'check-circle-2': 'connect.card.task',
  headphones: 'connect.card.incident',
  headset: 'connect.card.incident',
};
