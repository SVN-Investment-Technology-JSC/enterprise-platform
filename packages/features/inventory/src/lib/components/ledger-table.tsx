'use client';

import type { Material, TransactionType } from '@enterprise-platform/contracts-inventory';
import { Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { InventoryLedgerRow } from '../inventory-api';
import { exportLedgerToExcel } from '../inventory-export';
import {
  TRANSACTION_TYPE_LABEL,
  formatDateTime,
  formatNoteDates,
  formatNumber,
  referenceLabel,
} from '../inventory-labels';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterDateRange, FilterReset, FilterSelect } from '../ui/filter-bar';
import { DateTimeCell, ListHeader, MovementTypeTag, QuantityText, unitColumn } from './movement-cells';

export function LedgerTable({
  rows,
  materialById,
  warehouseById,
}: {
  rows?: readonly InventoryLedgerRow[];
  materialById: ReadonlyMap<string, Material>;
  warehouseById: ReadonlyMap<string, string>;
}) {
  const [type, setType] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const all = rows ?? [];

  const typeOptions = useMemo(
    () => [
      { value: '', label: 'Tất cả loại giao dịch' },
      ...Object.entries(TRANSACTION_TYPE_LABEL).map(([val, lbl]) => ({ value: val, label: lbl })),
    ],
    [],
  );

  const warehouseOptions = useMemo(
    () => [
      { value: '', label: 'Tất cả kho' },
      ...[...warehouseById].map(([id, code]) => ({ value: id, label: code })),
    ],
    [warehouseById],
  );

  const visible = useMemo(
    () =>
      all.filter((entry) => {
        if (type && entry.type !== type) return false;
        if (warehouseId && entry.warehouseId !== warehouseId) return false;
        // Ngày "đến" tính hết cả ngày, nếu không người dùng chọn cùng một ngày
        // cho cả hai ô sẽ không thấy giao dịch nào.
        if (from && entry.createdAt < from) return false;
        if (to && entry.createdAt > `${to}T23:59:59.999Z`) return false;
        return true;
      }),
    [all, type, warehouseId, from, to],
  );

  const filtered = Boolean(type || warehouseId || from || to);

  const handleExport = () => {
    void exportLedgerToExcel({
      rows: visible,
      materialById,
      warehouseById,
    });
  };

  const columns: DataColumn<InventoryLedgerRow>[] = [
    {
      key: 'code',
      header: 'Chứng từ',
      width: 210,
      minWidth: 184,
      sortValue: (entry) => entry.transactionCode,
      render: (entry) => <span className="break-words font-semibold text-blue-700">{entry.transactionCode}</span>,
    },
    {
      key: 'createdAt',
      header: 'Thời gian',
      width: 120,
      minWidth: 108,
      sortValue: (entry) => entry.createdAt,
      render: (entry) => <DateTimeCell value={entry.createdAt} format={formatDateTime} />,
    },
    {
      key: 'type',
      header: 'Loại',
      width: 124,
      minWidth: 112,
      sortValue: (entry) => TRANSACTION_TYPE_LABEL[entry.type as TransactionType] ?? entry.type,
      render: (entry) => (
        <MovementTypeTag label={TRANSACTION_TYPE_LABEL[entry.type as TransactionType] ?? entry.type} direction={entry.quantity < 0 ? 'out' : 'in'} />
      ),
    },
    {
      key: 'material',
      header: 'Vật tư',
      width: 230,
      minWidth: 150,
      sortValue: (entry) => materialById.get(entry.materialId)?.code ?? '',
      render: (entry) => {
        const material = materialById.get(entry.materialId);
        return (
          <span className="flex flex-col">
            <span className="break-words font-medium">
              {material?.code ?? '—'}
              {material?.isActive === false ? (
                <Badge variant="outline" className="ml-1.5 h-auto rounded px-1.5 py-px text-xs font-medium text-slate-500">
                  Ngừng dùng
                </Badge>
              ) : null}
            </span>
            {material?.name ? <span className="break-words text-xs text-slate-500">{material.name}</span> : null}
          </span>
        );
      },
    },
    {
      key: 'warehouse',
      header: 'Kho',
      width: 120,
      minWidth: 84,
      sortValue: (entry) => warehouseById.get(entry.warehouseId) ?? '',
      render: (entry) => warehouseById.get(entry.warehouseId) ?? '—',
    },
    {
      key: 'quantity',
      header: 'Biến động',
      width: 124,
      minWidth: 104,
      align: 'right',
      sortValue: (entry) => entry.quantity,
      render: (entry) => <QuantityText direction={entry.quantity < 0 ? 'out' : 'in'} value={entry.quantity} />,
    },
    unitColumn((entry) => materialById.get(entry.materialId)?.unit),
    {
      key: 'reference',
      header: 'Nguồn',
      width: 220,
      minWidth: 130,
      sortValue: (entry) => referenceLabel(entry.referenceType),
      render: (entry) => (
        <span className="flex flex-col">
          <span className="break-words">{referenceLabel(entry.referenceType)}</span>
          {entry.note ? <span className="break-words text-xs text-slate-500">{formatNoteDates(entry.note)}</span> : null}
        </span>
      ),
    },
  ];

  return (
    <FillCard>
      <ListHeader title="Nhật ký giao dịch" subtitle={`${formatNumber(visible.length)}${filtered ? ` / ${formatNumber(all.length)}` : ''} giao dịch`}>
        <Button type="button" variant="outline" onClick={handleExport}>
          <Download size={15} />
          Xuất Excel
        </Button>
      </ListHeader>

      <FilterBar>
        <FilterSelect aria-label="Loại giao dịch" value={type} options={typeOptions} onChange={setType} />
        <FilterSelect aria-label="Kho" searchable value={warehouseId} options={warehouseOptions} onChange={setWarehouseId} />
        <FilterDateRange fromLabel="Từ ngày" toLabel="Đến ngày" from={from} to={to} onFromChange={setFrom} onToChange={setTo} />
        {filtered ? (
          <FilterReset
            onClick={() => {
              setType('');
              setWarehouseId('');
              setFrom('');
              setTo('');
            }}
          />
        ) : null}
      </FilterBar>

      <DataTable<InventoryLedgerRow>
        tableId="inventory.ledger.table"
        aria-label="Nhật ký giao dịch kho"
        columns={columns}
        rows={visible}
        rowKey={(entry) => entry.id}
        className="min-h-0 flex-1"
        empty={all.length === 0 ? 'Chưa có giao dịch.' : 'Không có giao dịch nào khớp bộ lọc.'}
        pagination={{ defaultPageSize: 20 }}
      />
    </FillCard>
  );
}
