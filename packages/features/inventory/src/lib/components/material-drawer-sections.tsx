'use client';

import type { Material, MaterialInventory, Warehouse } from '@enterprise-platform/contracts-inventory';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { loadMaterialHistory, type InventoryLedgerRow } from '../inventory-api';
import { TRANSACTION_TYPE_LABEL, formatDateTime, formatNumber } from '../inventory-labels';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { UnitTag, unitColumn } from './movement-cells';
import { useUserLabel } from '../user-names';

/** Dòng tồn của một mặt hàng; `materialCode` có khi dòng tồn đã được ghép mã ở màn Kho. */
export type StockRow = MaterialInventory & { warehouseCode?: string; materialCode?: string };

/** Một trường "nhãn nhỏ phía trên, giá trị bên dưới" của drawer chi tiết. */
export function DrawerField({
  label,
  hint,
  children,
}: {
  label: string;
  /** Lời giải thích hiện khi rê chuột vào nhãn. */
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs font-bold text-slate-500" title={hint}>
        {label}
      </span>
      <span className="text-sm text-slate-900 [overflow-wrap:anywhere]">{children || '—'}</span>
    </div>
  );
}

export function DrawerSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-[10px] border border-slate-200 bg-white px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <h3 className="m-0 mb-[0.85rem] border-b border-slate-100 pb-[0.6rem] text-sm font-bold text-slate-700">{title}</h3>
      {children}
    </section>
  );
}

/** Tồn của một mặt hàng theo từng kho, kèm tổng. Dịch vụ không quản lý tồn nên không có. */
export function MaterialStockSection({
  material,
  stock,
  warehouses,
}: {
  material: Pick<Material, 'id' | 'code' | 'unit' | 'kind'>;
  stock: readonly StockRow[];
  warehouses: readonly Warehouse[];
}) {
  const rows = useMemo(
    () => stock.filter((row) => row.materialId === material.id || row.materialCode === material.code),
    [stock, material.id, material.code],
  );
  const warehouseName = (id: string) => warehouses.find((warehouse) => warehouse.id === id)?.name ?? '—';

  if (material.kind === 'SERVICE') {
    return <p className="m-0 py-8 text-center text-slate-500">Dịch vụ không quản lý tồn kho.</p>;
  }
  if (rows.length === 0) return <p className="m-0 py-8 text-center text-slate-500">Chưa có tồn ở kho nào.</p>;

  const total = rows.reduce((sum, row) => sum + row.quantity, 0);
  const available = rows.reduce((sum, row) => sum + row.available, 0);
  const columns: DataColumn<StockRow>[] = [
    { key: 'warehouse', header: 'Kho', width: 200, minWidth: 110, sortValue: (row) => warehouseName(row.warehouseId), render: (row) => warehouseName(row.warehouseId) },
    {
      key: 'quantity',
      header: 'Tồn thực tế',
      width: 130,
      minWidth: 100,
      align: 'right',
      sortValue: (row) => row.quantity,
      render: (row) => <span className="tabular-nums">{formatNumber(row.quantity)}</span>,
    },
    { key: 'reserved', header: 'Đã giữ', width: 100, minWidth: 80, align: 'right', sortValue: (row) => row.quantityReserved, render: (row) => <span className="tabular-nums">{formatNumber(row.quantityReserved)}</span> },
    {
      key: 'available',
      header: 'Khả dụng',
      width: 110,
      minWidth: 90,
      align: 'right',
      sortValue: (row) => row.available,
      render: (row) => <span className={cn('font-semibold tabular-nums', row.available > 0 ? 'text-emerald-700' : row.available < 0 ? 'text-red-700' : 'text-slate-500')}>{formatNumber(row.available)}</span>,
    },
    unitColumn(() => material.unit),
  ];

  return (
    <div className="flex flex-col">
      <DataTable<StockRow>
        tableId="inventory.material.stock-by-warehouse"
        aria-label={`Tồn theo kho của ${material.code}`}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        pagination={false}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-slate-200 bg-slate-50 px-2.5 py-2 text-sm text-slate-700">
        <strong>Tổng</strong>
        <span className="tabular-nums">
          Tồn thực tế <strong>{formatNumber(total)}</strong> · Khả dụng <strong>{formatNumber(available)}</strong>
          <UnitTag unit={material.unit ? `ĐVT: ${material.unit}` : undefined} className="ml-2" />
        </span>
      </div>
    </div>
  );
}

/**
 * Lịch sử nhập, xuất, điều chuyển của một mã (100 dòng gần nhất).
 * Dịch vụ không có tồn nên không có lịch sử và không gọi API.
 */
export function MaterialHistorySection({
  material,
  warehouses,
  warehouseId,
}: {
  material: Pick<Material, 'code' | 'unit' | 'kind'>;
  warehouses: readonly Warehouse[];
  /** Chỉ hiện phát sinh của kho này; bỏ trống là mọi kho. */
  warehouseId?: string;
}) {
  const [history, setHistory] = useState<InventoryLedgerRow[] | 'loading' | 'error'>('loading');
  const userName = useUserLabel();
  const isService = material.kind === 'SERVICE';

  useEffect(() => {
    if (isService) {
      setHistory([]);
      return;
    }
    let cancelled = false;
    setHistory('loading');
    loadMaterialHistory(material.code, 100)
      .then((rows) => {
        if (!cancelled) setHistory(rows);
      })
      .catch(() => {
        if (!cancelled) setHistory('error');
      });
    return () => {
      cancelled = true;
    };
  }, [material.code, isService]);

  const warehouseName = (id: string) => warehouses.find((warehouse) => warehouse.id === id)?.name ?? '—';

  if (isService) {
    return <p className="m-0 py-8 text-center text-slate-500">Dịch vụ không quản lý tồn kho nên không có lịch sử xuất nhập.</p>;
  }
  if (history === 'loading') return <p className="m-0 py-8 text-center text-slate-500">Đang tải lịch sử…</p>;
  if (history === 'error') {
    return (
      <p className="m-0 py-8 text-center text-slate-500" role="alert">
        Không tải được lịch sử xuất nhập.
      </p>
    );
  }
  const rows = warehouseId ? history.filter((row) => row.warehouseId === warehouseId) : history;
  if (rows.length === 0) return <p className="m-0 py-8 text-center text-slate-500">Chưa có phát sinh nhập hoặc xuất.</p>;

  const columns: DataColumn<InventoryLedgerRow>[] = [
    { key: 'time', header: 'Thời gian', width: 150, minWidth: 100, sortValue: (row) => row.createdAt, render: (row) => formatDateTime(row.createdAt) },
    { key: 'type', header: 'Loại', width: 110, minWidth: 74, sortValue: (row) => TRANSACTION_TYPE_LABEL[row.type] ?? row.type, render: (row) => TRANSACTION_TYPE_LABEL[row.type] ?? row.type },
    {
      key: 'quantity',
      header: 'Số lượng',
      width: 120,
      minWidth: 108,
      align: 'right',
      sortValue: (row) => row.quantity,
      render: (row) => (
        <span className={cn('font-semibold tabular-nums', row.quantity > 0 ? 'text-emerald-700' : row.quantity < 0 ? 'text-red-700' : 'text-slate-500')}>
          {row.quantity > 0 ? '+' : ''}
          {formatNumber(row.quantity)}
        </span>
      ),
    },
    unitColumn(() => material.unit),
    // Đã lọc theo một kho thì cột Kho thừa.
    ...(warehouseId ? [] : [{ key: 'warehouse', header: 'Kho', width: 140, minWidth: 80, sortValue: (row: InventoryLedgerRow) => warehouseName(row.warehouseId), render: (row: InventoryLedgerRow) => warehouseName(row.warehouseId) }]),
    {
      key: 'code',
      header: 'Số phiếu',
      width: 190,
      minWidth: 114,
      sortValue: (row) => row.transactionCode,
      render: (row) => (
        <span className="flex flex-col">
          {/* Số phiếu là mã giao dịch hệ thống sinh; số hóa đơn nhập tay (nếu có) nằm dòng dưới. */}
          <span>{row.transactionCode}</span>
          {row.documentNumber ? <span className="text-xs text-slate-500">Hóa đơn: {row.documentNumber}</span> : null}
        </span>
      ),
    },
    {
      key: 'by',
      header: 'Người thực hiện',
      width: 140,
      minWidth: 90,
      sortValue: (row) => userName(row.createdBy),
      render: (row) => <span title={row.createdBy}>{userName(row.createdBy)}</span>,
    },
  ];

  return (
    <DataTable<InventoryLedgerRow>
      tableId="inventory.material.history"
      aria-label={`Lịch sử xuất nhập của ${material.code}`}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      pagination={rows.length > 10 ? { defaultPageSize: 10 } : false}
    />
  );
}
