'use client';

import { KindIcon, kindVisual } from './approval-kind';

export interface ApprovalStatCard {
  /** `ALL` cho thẻ tổng (nhãn là tên tab đang xem), còn lại là khoá loại đơn (LEAVE, OT...). */
  id: string;
  label: string;
  count: number;
}

/**
 * Hàng thẻ thống kê (bấm được): tổng đơn của tab đang xem và số đơn của tab đó theo từng loại đơn hệ thống đang dùng. Bấm thẻ lọc
 * nhanh theo loại; thẻ đang chọn được tô nhạt. Mỗi thẻ có vòng tròn biểu tượng màu nhạt riêng.
 */
export function ApprovalStatCards({
  cards,
  activeId,
  onSelect,
}: {
  cards: readonly ApprovalStatCard[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div role="group" aria-label="Thống kê đơn theo loại" className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-[repeat(auto-fit,minmax(150px,1fr))]">
      {cards.map((c) => {
        const visual = kindVisual(c.id);
        const on = c.id === activeId;
        return (
          <button
            key={c.id}
            type="button"
            aria-pressed={on}
            data-testid={`stat-card-${c.id}`}
            onClick={() => onSelect(c.id)}
            className={`flex min-w-0 items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${
              on ? visual.active : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
            }`}
          >
            <span className={`flex size-9 shrink-0 items-center justify-center rounded-full ${visual.circle}`}>
              <KindIcon kind={c.id} className="size-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-[20px] font-extrabold leading-6 text-slate-900">{c.count}</span>
              <span className="block break-words text-[13px] leading-tight text-slate-600">{c.label}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
