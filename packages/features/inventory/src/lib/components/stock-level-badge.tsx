'use client';

import { STOCK_LEVEL_STATUS_LABEL, type StockLevelStatus } from '@enterprise-platform/contracts-inventory';
import { Badge } from '../ui/badge';

const TONE: Readonly<Record<StockLevelStatus, { bg: string; text: string; border: string }>> = {
  OK: { bg: '#f0fdf4', text: '#15803d', border: '#bbf7d0' },
  NEAR_MIN: { bg: '#fffbeb', text: '#b45309', border: '#fde68a' },
  BELOW_MIN: { bg: '#fff1f2', text: '#be123c', border: '#fecdd3' },
  OUT: { bg: '#fef2f2', text: '#b91c1c', border: '#fecaca' },
  NO_NORM: { bg: '#f8fafc', text: '#64748b', border: '#e2e8f0' },
};

/** Nhãn trạng thái tồn so với định mức (Đủ, Sắp hết, Dưới tối thiểu, Hết hàng, Chưa đặt định mức), cùng kiểu nhãn của Kho. */
export function StockLevelBadge({ status }: { readonly status: StockLevelStatus }) {
  const tone = TONE[status];
  return (
    <Badge
      className="h-auto max-w-full gap-[0.35rem] whitespace-normal px-[0.55rem] py-[0.15rem] text-left font-bold tracking-[0.02em]"
      style={{ background: tone.bg, color: tone.text, border: `1px solid ${tone.border}` }}
    >
      <span className="inline-block size-1.5 shrink-0 rounded-full" style={{ background: tone.text }} />
      {STOCK_LEVEL_STATUS_LABEL[status]}
    </Badge>
  );
}
