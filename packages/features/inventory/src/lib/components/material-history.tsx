'use client';

import type { TransactionType } from '@enterprise-platform/contracts-inventory';
import { useState, useMemo } from 'react';
import { ArrowDownLeft, ArrowUpRight, SlidersHorizontal, Calendar, Layers } from 'lucide-react';
import { formatDateTime, formatNoteDates, formatNumber } from '../inventory-labels';
import type { InventoryLedgerRow } from '../inventory-api';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FilterBar, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';
import { unitColumn } from './movement-cells';

const METRIC_CARD = 'flex flex-col gap-[0.35rem] rounded-[7px] border border-slate-200 bg-white px-[0.85rem] py-[0.65rem]';
const METRIC_NUMBER = 'text-xl font-bold tabular-nums text-slate-900';

/** Nhãn loại bút toán, nói theo việc thủ kho làm chứ không theo tên enum. */
const TYPE_LABEL: Readonly<Record<TransactionType, string>> = {
  IMPORT: 'Nhập kho',
  EXPORT: 'Xuất kho',
  TRANSFER_IN: 'Nhập kho luân chuyển',
  TRANSFER_OUT: 'Xuất kho luân chuyển',
  BORROW: 'Mượn kho',
  RETURN: 'Trả lại kho',
  ADJUST: 'Điều chỉnh kiểm kê',
};

export function MaterialHistory(props: {
  state: InventoryLedgerRow[] | 'loading' | 'error' | undefined;
  unit?: string;
  warehouseCodeById: ReadonlyMap<string, string>;
}) {
  const [filterType, setFilterType] = useState<string>('ALL');
  const [filterWarehouse, setFilterWarehouse] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const rows = useMemo(() => {
    if (!props.state || props.state === 'loading' || props.state === 'error') {
      return [];
    }
    return props.state;
  }, [props.state]);

  // Thống kê nhanh Tổng nhập, Tổng xuất, Tồn ròng phát sinh
  const stats = useMemo(() => {
    let totalIn = 0;
    let totalOut = 0;
    for (const item of rows) {
      if (item.quantity > 0) {
        totalIn += item.quantity;
      } else {
        totalOut += Math.abs(item.quantity);
      }
    }
    return {
      totalIn,
      totalOut,
      net: totalIn - totalOut,
      count: rows.length,
    };
  }, [rows]);

  // Bộ lọc kho duy nhất xuất hiện trong lịch sử
  const warehouseOptions = useMemo(() => {
    const list: { value: string; label: string }[] = [{ value: 'ALL', label: 'Tất cả kho' }];
    const seen = new Set<string>();
    for (const r of rows) {
      const wCode = props.warehouseCodeById.get(r.warehouseId) ?? r.warehouseId;
      if (wCode && !seen.has(wCode)) {
        seen.add(wCode);
        list.push({ value: wCode, label: `Kho ${wCode}` });
      }
    }
    return list;
  }, [rows, props.warehouseCodeById]);

  // Tùy chọn loại giao dịch
  const typeOptions = useMemo(() => [
    { value: 'ALL', label: 'Tất cả giao dịch' },
    { value: 'IN', label: 'Nhập kho (+)' },
    { value: 'OUT', label: 'Xuất kho (−)' },
    { value: 'ADJUST', label: 'Cân kho / Kiểm kê' },
  ], []);

  // Lọc danh sách giao dịch
  const filteredRows = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return rows.filter((entry) => {
      // Lọc theo hướng luân chuyển
      if (filterType === 'IN' && entry.quantity <= 0) return false;
      if (filterType === 'OUT' && entry.quantity >= 0) return false;
      if (filterType === 'ADJUST' && entry.type !== 'ADJUST') return false;

      // Lọc theo kho
      if (filterWarehouse !== 'ALL') {
        const wCode = props.warehouseCodeById.get(entry.warehouseId) ?? entry.warehouseId;
        if (wCode !== filterWarehouse) return false;
      }

      // Lọc theo từ khóa (ghi chú, mã phiếu, sê-ri)
      if (query) {
        const noteMatch = (entry.note ?? '').toLowerCase().includes(query);
        const codeMatch = (entry.transactionCode ?? '').toLowerCase().includes(query);
        const refMatch = (entry.referenceId ?? '').toLowerCase().includes(query);
        const serialMatch = (entry.serialNumber ?? '').toLowerCase().includes(query);
        if (!noteMatch && !codeMatch && !refMatch && !serialMatch) return false;
      }

      return true;
    });
  }, [rows, filterType, filterWarehouse, searchQuery, props.warehouseCodeById]);

  const columns = useMemo<DataColumn<InventoryLedgerRow>[]>(
    () => [
      { key: 'time', header: 'Thời gian', width: 150, minWidth: 120, sortValue: (entry) => entry.createdAt, render: (entry) => formatDateTime(entry.createdAt) },
      { key: 'type', header: 'Loại', width: 160, minWidth: 110, sortValue: (entry) => TYPE_LABEL[entry.type] ?? entry.type, render: (entry) => TYPE_LABEL[entry.type] ?? entry.type },
      {
        key: 'warehouse',
        header: 'Kho',
        width: 100,
        minWidth: 80,
        sortValue: (entry) => props.warehouseCodeById.get(entry.warehouseId) ?? entry.warehouseId,
        render: (entry) => <span className="font-mono text-sm">{props.warehouseCodeById.get(entry.warehouseId) ?? entry.warehouseId}</span>,
      },
      {
        key: 'code',
        header: 'Mã bút toán',
        width: 190,
        minWidth: 130,
        sortValue: (entry) => entry.transactionCode ?? '',
        render: (entry) => <span className="font-mono text-sm text-slate-700">{entry.transactionCode || '—'}</span>,
      },
      {
        key: 'note',
        header: 'Diễn giải',
        width: 280,
        minWidth: 160,
        sortValue: (entry) => entry.note ?? '',
        render: (entry) => (
          <span className="flex flex-col">
            {entry.note ? <span>{formatNoteDates(entry.note)}</span> : null}
            {entry.serialNumber ? <span className="text-xs text-slate-500">Sê-ri: {entry.serialNumber}</span> : null}
            {entry.referenceId ? <span className="text-xs text-slate-500">Mã tham chiếu: {entry.referenceId}</span> : null}
            {!entry.note && !entry.serialNumber && !entry.referenceId ? '—' : null}
          </span>
        ),
      },
      {
        key: 'quantity',
        header: 'Số lượng',
        width: 120,
        minWidth: 90,
        align: 'right',
        sortValue: (entry) => entry.quantity,
        render: (entry) => (
          <span className={cn('font-semibold tabular-nums', entry.quantity > 0 ? 'text-emerald-700' : 'text-red-700')}>
            {entry.quantity > 0 ? '+' : '−'}
            {formatNumber(Math.abs(entry.quantity))}
          </span>
        ),
      },
      unitColumn(() => props.unit),
    ],
    [props.warehouseCodeById, props.unit],
  );

  if (props.state === undefined || props.state === 'loading') {
    return (
      <div className="flex flex-col items-center justify-center gap-[0.6rem] rounded-lg border border-dashed border-slate-300 bg-slate-50 px-6 py-9 text-center">
        <div className="size-6 animate-spin rounded-full border-[2.5px] border-slate-200 border-t-primary" />
        <span>Đang nạp dữ liệu lịch sử xuất nhập...</span>
      </div>
    );
  }

  if (props.state === 'error') {
    return (
      <div className="flex flex-col items-center justify-center gap-[0.6rem] rounded-lg border border-dashed border-red-200 bg-red-50 px-6 py-9 text-center text-sm font-medium text-red-700">
        <span>Không thể truy vấn lịch sử nhập/xuất của vật tư này từ sổ cái.</span>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-[0.6rem] rounded-lg border border-dashed border-slate-300 bg-slate-50 px-6 py-9 text-center">
        <Layers size={36} strokeWidth={1.5} color="#94a3b8" />
        <span className="font-semibold text-slate-600">Chưa có phát sinh giao dịch</span>
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-[0.85rem]">
      {/* 1. THANH TỔNG HỢP NHANH (KPI METRICS) */}
      <div className="grid grid-cols-2 gap-[0.65rem] sm:grid-cols-4">
        <div className={METRIC_CARD}>
          <div className="flex items-center gap-[0.35rem] text-xs font-semibold uppercase tracking-[0.02em] text-slate-500">
            <Calendar size={13} color="#64748b" />
            <span>Tổng phát sinh</span>
          </div>
          <div className="flex items-baseline gap-[0.35rem]">
            <strong className={METRIC_NUMBER}>{formatNumber(stats.count)}</strong> <small className="text-xs font-medium text-slate-500">bút toán</small>
          </div>
        </div>

        <div className={cn(METRIC_CARD, 'border-green-200 bg-green-50')}>
          <div className="flex items-center gap-[0.35rem] text-xs font-semibold uppercase tracking-[0.02em] text-slate-500">
            <ArrowDownLeft size={13} color="#15803d" />
            <span>Tổng nhập vào</span>
          </div>
          <div className="flex items-baseline gap-[0.35rem] text-green-700">
            <strong className={cn(METRIC_NUMBER, 'text-green-700')}>+{formatNumber(stats.totalIn)}</strong> <small className="text-xs font-medium text-slate-500">{props.unit ?? ''}</small>
          </div>
        </div>

        <div className={cn(METRIC_CARD, 'border-red-200 bg-red-50')}>
          <div className="flex items-center gap-[0.35rem] text-xs font-semibold uppercase tracking-[0.02em] text-slate-500">
            <ArrowUpRight size={13} color="#b91c1c" />
            <span>Tổng xuất ra</span>
          </div>
          <div className="flex items-baseline gap-[0.35rem] text-red-700">
            <strong className={cn(METRIC_NUMBER, 'text-red-700')}>−{formatNumber(stats.totalOut)}</strong> <small className="text-xs font-medium text-slate-500">{props.unit ?? ''}</small>
          </div>
        </div>

        <div className={METRIC_CARD}>
          <div className="flex items-center gap-[0.35rem] text-xs font-semibold uppercase tracking-[0.02em] text-slate-500">
            <SlidersHorizontal size={13} color="#2563eb" />
            <span>Biến động ròng</span>
          </div>
          <div className="flex items-baseline gap-[0.35rem]">
            <strong className={cn(METRIC_NUMBER, stats.net >= 0 ? 'text-green-700' : 'text-red-700')}>
              {stats.net > 0 ? `+${formatNumber(stats.net)}` : formatNumber(stats.net)}
            </strong>{' '}
            <small className="text-xs font-medium text-slate-500">{props.unit ?? ''}</small>
          </div>
        </div>
      </div>

      {/* 2. THANH LỌC */}
      <FilterBar className="rounded-lg border">
        <FilterSearch value={searchQuery} onChange={setSearchQuery} placeholder="Tìm theo nội dung, mã phiếu, sê-ri…" aria-label="Tìm trong lịch sử" type="text" />
        <FilterSelect aria-label="Loại giao dịch" value={filterType} options={typeOptions} onChange={(val) => setFilterType(val || 'ALL')} className="w-[190px]" />
        {warehouseOptions.length > 2 ? (
          <FilterSelect aria-label="Kho" value={filterWarehouse} options={warehouseOptions} onChange={(val) => setFilterWarehouse(val || 'ALL')} />
        ) : null}
        {filterType !== 'ALL' || filterWarehouse !== 'ALL' || searchQuery ? (
          <FilterReset
            onClick={() => {
              setFilterType('ALL');
              setFilterWarehouse('ALL');
              setSearchQuery('');
            }}
          />
        ) : null}
      </FilterBar>

      {/* 3. BẢNG GIAO DỊCH */}
      <DataTable<InventoryLedgerRow>
        tableId="inventory.material.ledger-history"
        aria-label="Lịch sử xuất nhập của vật tư"
        columns={columns}
        rows={filteredRows}
        rowKey={(entry) => entry.id}
        pagination={filteredRows.length > 10 ? { defaultPageSize: 10 } : false}
        empty="Không tìm thấy giao dịch nào khớp với điều kiện lọc hiện tại."
      />
    </div>
  );
}
