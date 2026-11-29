'use client';

import type { Material, SerialStockState, SerialTracking, Warehouse } from '@enterprise-platform/contracts-inventory';
import { toast } from '@enterprise-platform/shared-ui';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { deleteSerial, loadAllSerials } from '../inventory-api';
import { QUALITY_STATUS_LABEL, SERIAL_STOCK_STATE_LABEL } from '../inventory-labels';
import { useInventoryPermissions } from '../inventory-permissions';
import { fold } from '../trade-items.model';
import { SerialDeclareDialog } from './serial-declare-dialog';
import { SerialLifecycleDrawer } from './serial-lifecycle-drawer';
import { QualityBadge, SerialStateBadge } from './stock-state-badges';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';

const NOT_IN_LEDGER = 'NONE';

/**
 * Quản lý serial toàn kho: một bảng phẳng, mỗi dòng một serial (bấm dòng để mở drawer vòng đời). Hỗ trợ tìm theo số
 * serial, mã/tên vật tư, lọc vật tư và vị trí sổ kho, sắp xếp mọi cột, và khai báo mới.
 */
export function SerialHub({
  materials,
  warehouses,
  statuses,
  usageStates,
}: {
  materials: readonly Material[];
  warehouses: readonly Warehouse[];
  statuses: readonly string[];
  usageStates: readonly string[];
}) {
  const { canManage } = useInventoryPermissions();
  const [rows, setRows] = useState<SerialTracking[]>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState('');
  const [materialFilter, setMaterialFilter] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const [declaring, setDeclaring] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();

  const reload = useCallback(async () => {
    try {
      setRows(await loadAllSerials());
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không đọc được danh sách serial.');
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const materialByCode = useMemo(() => new Map(materials.map((m) => [m.code, m])), [materials]);
  const warehouseCodeById = useMemo(() => new Map(warehouses.map((w) => [w.id, w.code])), [warehouses]);

  const filtered = useMemo(() => {
    const needle = fold(query.trim());
    return (rows ?? []).filter((row) => {
      if (materialFilter && row.materialCode !== materialFilter) return false;
      if (stateFilter === NOT_IN_LEDGER ? row.stockState : stateFilter && row.stockState !== stateFilter) return false;
      if (!needle) return true;
      const name = materialByCode.get(row.materialCode ?? '')?.name ?? '';
      return [row.serialNumber, row.materialCode ?? '', name].some((value) => fold(value).includes(needle));
    });
  }, [rows, query, materialFilter, stateFilter, materialByCode]);

  const selected = rows?.find((row) => row.id === selectedId);

  const materialOptions = useMemo(() => {
    const codes = [...new Set((rows ?? []).map((row) => row.materialCode).filter(Boolean) as string[])].sort();
    return [
      { value: '', label: 'Mọi vật tư' },
      ...codes.map((code) => ({ value: code, label: `${code} · ${materialByCode.get(code)?.name ?? ''}` })),
    ];
  }, [rows, materialByCode]);

  const stateOptions = useMemo(
    () => [
      { value: '', label: 'Mọi vị trí theo sổ kho' },
      ...(Object.keys(SERIAL_STOCK_STATE_LABEL) as SerialStockState[]).map((state) => ({ value: state, label: SERIAL_STOCK_STATE_LABEL[state] })),
      { value: NOT_IN_LEDGER, label: 'Chưa vào kho' },
    ],
    [],
  );

  const columns = useMemo<DataColumn<SerialTracking>[]>(
    () => [
      {
        key: 'serial',
        header: 'Số serial',
        width: 210,
        minWidth: 140,
        sortValue: (row) => row.serialNumber,
        render: (row) => <span className="font-mono text-sm font-semibold text-slate-800">{row.serialNumber}</span>,
      },
      {
        key: 'materialCode',
        header: 'Mã vật tư',
        width: 150,
        minWidth: 110,
        sortValue: (row) => row.materialCode ?? '',
        render: (row) => <span className="font-mono text-sm text-slate-700">{row.materialCode || '—'}</span>,
      },
      {
        key: 'materialName',
        header: 'Tên vật tư',
        width: 320,
        minWidth: 170,
        sortValue: (row) => materialByCode.get(row.materialCode ?? '')?.name ?? '',
        render: (row) => materialByCode.get(row.materialCode ?? '')?.name || '—',
      },
      {
        key: 'stock',
        header: 'Theo sổ kho',
        width: 190,
        minWidth: 140,
        sortValue: (row) => (row.stockState ? SERIAL_STOCK_STATE_LABEL[row.stockState] : 'Chưa vào kho'),
        render: (row) => (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <SerialStateBadge state={row.stockState} />
            {row.currentWarehouseId ? <span className="font-mono text-xs text-slate-500">{warehouseCodeById.get(row.currentWarehouseId) ?? ''}</span> : null}
          </span>
        ),
      },
      {
        key: 'quality',
        header: 'Chất lượng',
        width: 140,
        minWidth: 124,
        sortValue: (row) => QUALITY_STATUS_LABEL[row.qualityStatus ?? 'PASSED'],
        render: (row) => <QualityBadge status={row.qualityStatus ?? 'PASSED'} />,
      },
    ],
    [materialByCode, warehouseCodeById],
  );

  const filtering = Boolean(query.trim() || materialFilter || stateFilter);
  const resetFilters = () => {
    setQuery('');
    setMaterialFilter('');
    setStateFilter('');
  };

  const remove = async (row: SerialTracking) => {
    try {
      await deleteSerial(row.materialCode as string, row.serialNumber);
      toast.success(`Đã xoá serial ${row.serialNumber}.`);
      setSelectedId(undefined);
      await reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Không xoá được serial.');
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <FillCard>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-3 pb-3">
          <h2 className="m-0 text-base font-bold text-slate-900">Serial toàn kho</h2>
          {canManage ? (
            <Button type="button" className="whitespace-nowrap" onClick={() => setDeclaring(true)}>
              <Plus size={14} className="mr-1.5 -mt-px" />
              Khai báo serial
            </Button>
          ) : null}
        </div>
        <FilterBar className="border-t">
          <FilterSearch value={query} onChange={setQuery} placeholder="Tìm serial, mã hoặc tên vật tư…" aria-label="Tìm serial" />
          <FilterSelect aria-label="Vật tư" value={materialFilter} options={materialOptions} onChange={setMaterialFilter} searchable className="w-[260px]" />
          <FilterSelect aria-label="Theo sổ kho" value={stateFilter} options={stateOptions} onChange={setStateFilter} className="w-[210px]" />
          {filtering ? <FilterReset onClick={resetFilters} /> : null}
        </FilterBar>

        {error ? (
          <p role="alert" className="m-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
            {error}
          </p>
        ) : null}

        <DataTable<SerialTracking>
          tableId="inventory.serials.all"
          aria-label="Danh sách serial"
          columns={columns}
          rows={filtered}
          rowKey={(row) => row.id}
          onRowClick={(row) => setSelectedId(row.id)}
          selectedKey={selectedId ?? null}
          loading={!rows && !error}
          className="min-h-0 flex-1"
          defaultSort={{ key: 'materialCode', direction: 'asc' }}
          pagination={{ defaultPageSize: 20 }}
          empty={
            rows && rows.length === 0
              ? 'Chưa có serial nào. Bấm "Khai báo serial" hoặc nhập kho kèm serial.'
              : 'Không có serial khớp bộ lọc.'
          }
        />
      </FillCard>

      {declaring ? (
        <SerialDeclareDialog
          materials={materials}
          statuses={statuses}
          usageStates={usageStates}
          initialMaterialCode={materialFilter || undefined}
          onCancel={() => setDeclaring(false)}
          onDone={({ added, requested }) => {
            setDeclaring(false);
            if (added < requested) toast.warning(`Đã thêm ${added}/${requested}: số còn lại đã có sẵn.`);
            else toast.success(`Đã khai ${added} serial.`);
            void reload();
          }}
        />
      ) : null}
      {selected ? (
        <SerialLifecycleDrawer
          serialNumber={selected.serialNumber}
          materialCode={selected.materialCode as string}
          materialName={materialByCode.get(selected.materialCode ?? '')?.name}
          serial={selected}
          canManage={canManage}
          warehouseCodeById={warehouseCodeById}
          onClose={() => setSelectedId(undefined)}
          onChanged={() => void reload()}
          onDelete={(row) => void remove(row)}
        />
      ) : null}
    </section>
  );
}
