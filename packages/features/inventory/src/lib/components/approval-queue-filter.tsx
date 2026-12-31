'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { ListFilter } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { queueAdvancedCount, queueFilterOptions, type QueueAdvancedFilter, type QueueItem } from '../approval-queue.model';
import { Button } from '../ui/button';
import { useUserLabel } from '../user-names';

const FIELD_LABEL = 'mb-1 block text-[13px] font-semibold text-slate-600';

/**
 * Nút "Bộ lọc" và hộp lọc nâng cao của hàng đợi, theo mẫu màn Duyệt đơn của HRM: Kho, Người lập, Trạng thái, Bước duyệt
 * (chỉ liệt kê giá trị có thật trong danh sách đã tải), kèm "Xoá bộ lọc" và "Xong". Nút hiện số bộ lọc đang bật.
 * Khoảng ngày tạo nằm riêng trên thanh lọc, cạnh nút này.
 */
export function ApprovalQueueFilterPopover({
  items,
  value,
  onChange,
  onClear,
}: {
  /** Danh sách đã tải (chưa lọc) để dựng các lựa chọn. */
  readonly items: readonly QueueItem[];
  readonly value: QueueAdvancedFilter;
  readonly onChange: (next: QueueAdvancedFilter) => void;
  readonly onClear: () => void;
}) {
  const userLabel = useUserLabel();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const options = useMemo(() => queueFilterOptions(items), [items]);
  const count = queueAdvancedCount({ ...value, from: '', to: '' });

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target || wrapRef.current?.contains(target)) return;
      setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Esc chỉ đóng hộp lọc, không đóng hộp thoại phía sau.
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  const patch = (next: Partial<QueueAdvancedFilter>) => onChange({ ...value, ...next });
  const plain = (values: readonly string[]) => values.map((entry) => ({ value: entry, label: entry }));

  return (
    <div ref={wrapRef} className="relative">
      <Button type="button" variant="outline" size="lg" aria-haspopup="dialog" aria-expanded={open} className="shrink-0 rounded-md px-3" onClick={() => setOpen((current) => !current)}>
        <ListFilter size={14} aria-hidden="true" />
        Bộ lọc
        {count ? <span className="flex size-5 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white">{count}</span> : null}
      </Button>
      {open ? (
        <div role="dialog" aria-label="Bộ lọc nâng cao" className="absolute left-0 top-full z-40 mt-1.5 w-[320px] max-w-[calc(100vw-1.5rem)] space-y-2.5 rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
          <div role="group" aria-label="Kho">
            <span className={FIELD_LABEL}>Kho</span>
            <SearchableSelect value={value.warehouse} height={36} clearable placeholder="Tất cả" onChange={(next) => patch({ warehouse: next || '' })} options={plain(options.warehouses)} />
          </div>
          <div role="group" aria-label="Người lập">
            <span className={FIELD_LABEL}>Người lập</span>
            <SearchableSelect
              value={value.creator}
              height={36}
              clearable
              placeholder="Tất cả"
              onChange={(next) => patch({ creator: next || '' })}
              options={options.creators.map((id) => ({ value: id, label: userLabel(id) }))}
            />
          </div>
          <div role="group" aria-label="Trạng thái">
            <span className={FIELD_LABEL}>Trạng thái</span>
            <SearchableSelect value={value.status} height={36} clearable placeholder="Tất cả" onChange={(next) => patch({ status: next || '' })} options={plain(options.statuses)} />
          </div>
          <div role="group" aria-label="Bước duyệt">
            <span className={FIELD_LABEL}>Bước duyệt</span>
            <SearchableSelect value={value.step} height={36} clearable placeholder="Tất cả" onChange={(next) => patch({ step: next || '' })} options={plain(options.steps)} />
          </div>
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button type="button" onClick={onClear} className="text-[13px] font-semibold text-slate-600 hover:text-slate-900 hover:underline">
              Xoá bộ lọc
            </button>
            <Button type="button" onClick={() => setOpen(false)}>
              Xong
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
