'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RotateCw, TriangleAlert } from 'lucide-react';
import type { StockDocument } from '@enterprise-platform/contracts-inventory';
import { loadStockDocuments, type InventoryWorkspace } from '../inventory-api';
import { formatNumber } from '../inventory-labels';
import { materialDemandRows, type MaterialDemandRow } from '../inventory-overview.model';
import { ISSUE_REQUEST_TYPES } from '../stock-document.model';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';

/** Cột bảng nhu cầu vật tư so với tồn; dùng chung cho Tổng quan và nhóm "Cần xử lý" của Kho hàng. */
export const MATERIAL_DEMAND_COLUMNS: DataColumn<MaterialDemandRow>[] = [
  {
    key: 'material',
    header: 'Vật tư',
    width: 230,
    minWidth: 150,
    sortValue: (row) => row.materialCode,
    render: (row) => (
      <span className="flex flex-col">
        <span className="break-words text-sm font-semibold text-slate-800">{row.materialCode}</span>
        <span className="break-words text-xs text-slate-500">{row.materialName}</span>
      </span>
    ),
  },
  { key: 'unit', header: 'ĐVT', width: 76, minWidth: 72, sortValue: (row) => row.unit, render: (row) => <span className="text-slate-600">{row.unit || '—'}</span> },
  { key: 'demand', header: 'Nhu cầu', width: 100, minWidth: 84, align: 'right', sortValue: (row) => row.demand, render: (row) => <span className="font-bold tabular-nums text-slate-900">{formatNumber(row.demand)}</span> },
  { key: 'requests', header: 'Số phiếu', width: 90, minWidth: 76, align: 'right', sortValue: (row) => row.requestCount, render: (row) => <span className="tabular-nums text-slate-700">{formatNumber(row.requestCount)}</span> },
  { key: 'onHand', header: 'Tồn thực tế', width: 110, minWidth: 90, align: 'right', sortValue: (row) => row.onHand, render: (row) => <span className="tabular-nums text-slate-700">{formatNumber(row.onHand)}</span> },
  { key: 'available', header: 'Khả dụng', width: 100, minWidth: 84, align: 'right', sortValue: (row) => row.available, render: (row) => <span className="tabular-nums text-slate-700">{formatNumber(row.available)}</span> },
  {
    key: 'shortage',
    header: 'Thiếu',
    width: 90,
    minWidth: 76,
    align: 'right',
    sortValue: (row) => row.shortage,
    render: (row) => (row.shortage > 0 ? <span className="font-bold tabular-nums text-red-700">{formatNumber(row.shortage)}</span> : <span className="text-emerald-700">Đủ</span>),
  },
];

/**
 * Nhu cầu vật tư - thiếu hụt tồn kho: cộng số cần của mọi phiếu yêu cầu xuất đang chờ theo vật tư, đặt cạnh tồn
 * hiện có để thủ kho thấy ngay vật tư nào không đủ cho tất cả phiếu.
 */
export function MaterialDemandPanel({ workspace }: { readonly workspace: InventoryWorkspace }) {
  const [requests, setRequests] = useState<readonly StockDocument[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const result = await loadStockDocuments({ docTypes: [...ISSUE_REQUEST_TYPES], status: 'DRAFT', limit: 200 });
      setRequests(result.items);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Không tải được các phiếu yêu cầu xuất đang chờ.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => materialDemandRows(requests, workspace.stock, workspace.materials), [requests, workspace.stock, workspace.materials]);
  const short = rows.filter((row) => row.shortage > 0).length;

  return (
    <FillCard>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <div className="flex flex-col">
          <h2 className="m-0 text-base font-bold text-slate-900">Nhu cầu vật tư và tồn kho</h2>
          <span className="text-sm text-slate-500">
            {loading
              ? 'Đang tải…'
              : rows.length === 0
                ? 'Không có phiếu yêu cầu xuất nào đang chờ'
                : short > 0
                  ? `${rows.length} vật tư đang được yêu cầu, ${short} vật tư không đủ tồn`
                  : `${rows.length} vật tư đang được yêu cầu, tồn đủ cho mọi phiếu`}
          </span>
        </div>
        <Button type="button" variant="ghost" onClick={() => void load()} disabled={loading}>
          <RotateCw size={14} className={loading ? 'animate-spin' : undefined} />
          Làm mới
        </Button>
      </div>
      {error ? (
        <div role="alert" className="m-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          <span className="flex items-center gap-2"><TriangleAlert size={16} /> {error}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void load()}>Thử lại</Button>
        </div>
      ) : null}
      <DataTable<MaterialDemandRow>
        tableId="inventory.stock.demand"
        aria-label="Nhu cầu vật tư và tồn kho"
        columns={MATERIAL_DEMAND_COLUMNS}
        rows={rows}
        rowKey={(row) => row.materialId}
        loading={loading}
        className="min-h-0 flex-1"
        pagination={{ defaultPageSize: 20 }}
        empty="Chưa có yêu cầu xuất nào đang chờ."
      />
    </FillCard>
  );
}
