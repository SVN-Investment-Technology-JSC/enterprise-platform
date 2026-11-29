'use client';

import type { QualityStatus, SerialStockState } from '@enterprise-platform/contracts-inventory';
import { QUALITY_STATUS_BADGE, QUALITY_STATUS_LABEL, SERIAL_STOCK_STATE_LABEL } from '../inventory-labels';
import { Badge } from '../ui/badge';

/** Nhãn chất lượng của lô và serial (Đạt, Cách ly, Lỗi, Chờ kiểm định): cùng một kiểu ở mọi bảng của Kho. */
export function QualityBadge({ status = 'PASSED' }: { readonly status?: QualityStatus }) {
  const badge = QUALITY_STATUS_BADGE[status];
  return (
    <Badge
      className="h-auto max-w-full gap-[0.35rem] whitespace-normal px-[0.55rem] py-[0.15rem] text-left font-bold tracking-[0.02em]"
      style={{ background: badge.bg, color: badge.text, border: `1px solid ${badge.border}` }}
    >
      <span className="inline-block size-1.5 shrink-0 rounded-full" style={{ background: badge.text }} />
      {QUALITY_STATUS_LABEL[status]}
    </Badge>
  );
}

const STATE_STYLE: Readonly<Record<SerialStockState | 'NONE', { bg: string; text: string; border: string }>> = {
  IN_STOCK: { bg: '#f0fdf4', text: '#15803d', border: '#bbf7d0' },
  ISSUED: { bg: '#f1f5f9', text: '#475569', border: '#e2e8f0' },
  IN_TRANSIT: { bg: '#fffbeb', text: '#b45309', border: '#fde68a' },
  SCRAPPED: { bg: '#fef2f2', text: '#b91c1c', border: '#fecaca' },
  NONE: { bg: '#f8fafc', text: '#64748b', border: '#e2e8f0' },
};

/** Nhãn vị trí theo sổ kho của serial (Trong kho, Đã xuất, Đang chuyển, Đã huỷ, Chưa vào kho), cùng kiểu với nhãn chất lượng. */
export function SerialStateBadge({ state }: { readonly state?: SerialStockState }) {
  const style = STATE_STYLE[state ?? 'NONE'];
  return (
    <Badge
      className="h-auto max-w-full gap-[0.35rem] whitespace-normal px-[0.55rem] py-[0.15rem] text-left font-bold tracking-[0.02em]"
      style={{ background: style.bg, color: style.text, border: `1px solid ${style.border}` }}
    >
      <span className="inline-block size-1.5 shrink-0 rounded-full" style={{ background: style.text }} />
      {state ? SERIAL_STOCK_STATE_LABEL[state] : 'Chưa vào kho'}
    </Badge>
  );
}
