'use client';

import type {
  Asset,
  AssetCriticality,
  AssetStatus,
  AssetType,
  InstalledMaterial,
  Warehouse,
} from '@enterprise-platform/contracts-inventory';
import { useMemo, useState } from 'react';
import { Check, QrCode, Trash2 } from 'lucide-react';
import {
  ASSET_TYPE_LABEL,
  ASSET_STATUS_LABEL,
  ASSET_CRITICALITY_LABEL,
} from '../inventory-labels';
import { AssetCriticalityBadge, AssetStatusBadge } from './asset-badges';
import { PrintQrDialog } from './print-qr-dialog';
import {
  BulkReturnToStockDialog,
  type BulkReturnItemEntry,
} from './bulk-return-dialog';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { unitColumn } from './movement-cells';
import {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import {
  FilterBar,
  FilterReset,
  FilterSearch,
  FilterSelect,
} from '../ui/filter-bar';

export interface AssetListModalProps {
  assets: readonly Asset[];
  installed?: readonly InstalledMaterial[];
  warehouses?: readonly Warehouse[];
  selectedId?: string;
  busy?: boolean;
  onSelect: (id: string) => void;
  onReturn?: (asset: Asset) => void;
  onBulkReturn?: (entries: BulkReturnItemEntry[]) => Promise<void> | void;
  onClose: () => void;
}

export function AssetListModal({
  assets,
  installed,
  warehouses = [],
  selectedId,
  busy = false,
  onSelect,
  onReturn,
  onBulkReturn,
  onClose,
}: AssetListModalProps) {
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(new Set());
  const [isBulkDialogOpen, setIsBulkDialogOpen] = useState(false);
  const [isPrintingQr, setIsPrintingQr] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [criticalityFilter, setCriticalityFilter] = useState<string>('all');

  // Tra cứu thiết bị cha theo parentId
  const parentMap = useMemo(
    () => new Map(assets.map((a) => [a.id, a])),
    [assets],
  );

  // Tra cứu installed material theo unitId
  const installedByUnit = useMemo(
    () => new Map((installed ?? []).map((line) => [line.unitId, line])),
    [installed],
  );

  // Lọc dữ liệu
  const filteredAssets = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return assets.filter((asset) => {
      if (typeFilter !== 'all' && asset.type !== typeFilter) return false;
      if (statusFilter !== 'all' && asset.status !== statusFilter) return false;
      if (
        criticalityFilter !== 'all' &&
        asset.criticality !== criticalityFilter
      )
        return false;

      if (!q) return true;
      const parent = asset.parentId ? parentMap.get(asset.parentId) : undefined;
      return (
        asset.code.toLowerCase().includes(q) ||
        asset.name.toLowerCase().includes(q) ||
        (asset.serialNumber ?? '').toLowerCase().includes(q) ||
        (asset.manufacturer ?? '').toLowerCase().includes(q) ||
        (parent?.name ?? '').toLowerCase().includes(q) ||
        (parent?.code ?? '').toLowerCase().includes(q)
      );
    });
  }, [
    assets,
    searchTerm,
    typeFilter,
    statusFilter,
    criticalityFilter,
    parentMap,
  ]);

  const handleSelectAndClose = (assetId: string) => {
    onSelect(assetId);
    onClose();
  };

  const isFiltered =
    searchTerm.trim() !== '' ||
    typeFilter !== 'all' ||
    statusFilter !== 'all' ||
    criticalityFilter !== 'all';

  const resetFilters = () => {
    setSearchTerm('');
    setTypeFilter('all');
    setStatusFilter('all');
    setCriticalityFilter('all');
  };

  // Logic chọn Checkbox nhiều thiết bị (toàn bộ danh sách)
  const isAllAssetsChecked =
    filteredAssets.length > 0 &&
    filteredAssets.every((asset) => checkedIds.has(asset.id));
  const isSomeAssetsChecked =
    filteredAssets.some((asset) => checkedIds.has(asset.id)) &&
    !isAllAssetsChecked;

  const handleToggleCheckAll = () => {
    if (isAllAssetsChecked) {
      setCheckedIds(new Set());
    } else {
      setCheckedIds(new Set(filteredAssets.map((a) => a.id)));
    }
  };

  const handleToggleCheckAsset = (assetId: string) => {
    const next = new Set(checkedIds);
    if (next.has(assetId)) {
      next.delete(assetId);
    } else {
      next.add(assetId);
    }
    setCheckedIds(next);
  };

  const handleClearChecked = () => {
    setCheckedIds(new Set());
  };

  const checkedAssets = useMemo(() => {
    return assets.filter((a) => checkedIds.has(a.id));
  }, [assets, checkedIds]);

  const handleConfirmBulkReturn = async (entries: BulkReturnItemEntry[]) => {
    if (entries.length === 0) return;
    if (onBulkReturn) {
      await onBulkReturn(entries);
    } else if (onReturn) {
      for (const entry of entries) {
        onReturn(entry.asset);
      }
    }
    setCheckedIds(new Set());
    setIsBulkDialogOpen(false);
    onClose();
  };

  const typeOptions = [
    { value: 'all', label: 'Tất cả phân loại' },
    ...(Object.keys(ASSET_TYPE_LABEL) as AssetType[]).map((k) => ({
      value: k,
      label: ASSET_TYPE_LABEL[k],
    })),
  ];
  const statusOptions = [
    { value: 'all', label: 'Tất cả tình trạng' },
    ...(Object.keys(ASSET_STATUS_LABEL) as AssetStatus[]).map((k) => ({
      value: k,
      label: ASSET_STATUS_LABEL[k],
    })),
  ];
  const criticalityOptions = [
    { value: 'all', label: 'Tất cả mức độ' },
    ...(Object.keys(ASSET_CRITICALITY_LABEL) as AssetCriticality[]).map(
      (k) => ({
        value: k,
        label: ASSET_CRITICALITY_LABEL[k],
      }),
    ),
  ];

  const columns = useMemo<DataColumn<Asset>[]>(
    () => [
      {
        key: 'select',
        header: (
          <input
            type="checkbox"
            title={
              isAllAssetsChecked
                ? 'Bỏ chọn toàn bộ'
                : `Chọn toàn bộ ${filteredAssets.length} thiết bị`
            }
            aria-label="Chọn toàn bộ thiết bị"
            checked={isAllAssetsChecked}
            ref={(el) => {
              if (el) el.indeterminate = isSomeAssetsChecked;
            }}
            onChange={handleToggleCheckAll}
            className="cursor-pointer"
          />
        ),
        label: 'Chọn',
        width: 48,
        minWidth: 48,
        align: 'center',
        sortValue: false,
        render: (asset) => (
          <span
            className="inline-flex"
            onClick={(event) => event.stopPropagation()}
          >
            <input
              type="checkbox"
              title={`Chọn thiết bị ${asset.name} (${asset.code})`}
              aria-label={`Chọn thiết bị ${asset.code}`}
              checked={checkedIds.has(asset.id)}
              onChange={() => handleToggleCheckAsset(asset.id)}
              className="cursor-pointer"
            />
          </span>
        ),
      },
      {
        key: 'code',
        header: 'Mã thiết bị',
        width: 140,
        minWidth: 100,
        sortValue: (asset) => asset.code,
        render: (asset) => (
          <span className="font-mono text-sm">{asset.code}</span>
        ),
      },
      {
        key: 'name',
        header: 'Tên thiết bị',
        width: 260,
        minWidth: 160,
        sortValue: (asset) => asset.name,
        render: (asset) => (
          <span className="flex flex-col">
            <span
              className={cn(
                'break-words font-semibold',
                asset.id === selectedId ? 'text-blue-700' : 'text-slate-800',
              )}
            >
              {asset.name}
            </span>
            {asset.serialNumber ? (
              <span className="break-words text-xs text-slate-500">
                S/N: {asset.serialNumber}
                {asset.manufacturer ? ` · Hãng: ${asset.manufacturer}` : ''}
              </span>
            ) : null}
          </span>
        ),
      },
      {
        key: 'type',
        header: 'Phân loại',
        width: 120,
        minWidth: 90,
        sortValue: (asset) => ASSET_TYPE_LABEL[asset.type] ?? asset.type,
        render: (asset) => ASSET_TYPE_LABEL[asset.type] ?? asset.type,
      },
      {
        key: 'parent',
        header: 'Vị trí / Thiết bị cha',
        width: 200,
        minWidth: 130,
        sortValue: (asset) =>
          asset.parentId ? (parentMap.get(asset.parentId)?.name ?? '') : '',
        render: (asset) => {
          const parent = asset.parentId
            ? parentMap.get(asset.parentId)
            : undefined;
          return parent ? (
            <span className="break-words">
              ↳ {parent.name}{' '}
              <span className="font-mono text-xs text-slate-500">
                {parent.code}
              </span>
            </span>
          ) : (
            <span className="text-slate-500">Gốc</span>
          );
        },
      },
      {
        key: 'status',
        header: 'Tình trạng',
        width: 150,
        minWidth: 138,
        sortValue: (asset) => ASSET_STATUS_LABEL[asset.status] ?? asset.status,
        render: (asset) => <AssetStatusBadge status={asset.status} />,
      },
      {
        key: 'criticality',
        header: 'Độ quan trọng',
        width: 120,
        minWidth: 96,
        sortValue: (asset) =>
          ASSET_CRITICALITY_LABEL[asset.criticality] ?? asset.criticality,
        render: (asset) => (
          <AssetCriticalityBadge criticality={asset.criticality} />
        ),
      },
      {
        key: 'installed',
        header: 'Linh kiện lắp ráp',
        width: 120,
        minWidth: 96,
        align: 'right',
        sortValue: (asset) => installedByUnit.get(asset.id)?.quantity,
        render: (asset) => {
          const line = installedByUnit.get(asset.id);
          return line ? (
            <span className="tabular-nums">{line.quantity}</span>
          ) : (
            <span className="text-slate-400">—</span>
          );
        },
      },
      unitColumn((asset) => installedByUnit.get(asset.id)?.unit),
      {
        key: 'actions',
        header: 'Thao tác',
        width: 124,
        minWidth: 124,
        align: 'right',
        sortValue: false,
        render: (asset) => (
          <span
            className="inline-flex"
            onClick={(event) => event.stopPropagation()}
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="whitespace-nowrap"
              onClick={() => handleSelectAndClose(asset.id)}
            >
              {asset.id === selectedId ? (
                <>
                  <Check size={12} color="#16a34a" />
                  <span>Đang chọn</span>
                </>
              ) : (
                <span>Chọn xem →</span>
              )}
            </Button>
          </span>
        ),
      },
    ],
    // Hàm chọn dòng đổi theo `checkedIds` và `filteredAssets`; cột dựng lại khi hai thứ đó đổi là đủ.
    [checkedIds, filteredAssets, selectedId, parentMap, installedByUnit],
  );

  return (
    <Dialog onEscape={isBulkDialogOpen || isPrintingQr ? undefined : onClose}>
      <DialogContent
        className="max-h-[90vh] max-w-[1150px]"
        aria-label="Danh mục Thiết bị"
      >
        <DialogHeader>
          <div>
            <DialogTitle>Danh mục Thiết bị (Bảng liệt kê đồng cấp)</DialogTitle>
          </div>
          <DialogCloseButton title="Đóng hộp thoại (Esc)" onClick={onClose} />
        </DialogHeader>

        <FilterBar>
          <FilterSearch
            value={searchTerm}
            placeholder="Tìm theo mã, tên thiết bị, mã sê-ri, nhà sản xuất..."
            aria-label="Tìm thiết bị"
            onChange={setSearchTerm}
          />
          <FilterSelect
            aria-label="Lọc theo phân loại"
            value={typeFilter}
            options={typeOptions}
            onChange={(value) => setTypeFilter(value || 'all')}
          />
          <FilterSelect
            aria-label="Lọc theo tình trạng"
            value={statusFilter}
            options={statusOptions}
            onChange={(value) => setStatusFilter(value || 'all')}
          />
          <FilterSelect
            aria-label="Lọc theo độ quan trọng"
            value={criticalityFilter}
            options={criticalityOptions}
            onChange={(value) => setCriticalityFilter(value || 'all')}
          />
          {isFiltered ? <FilterReset onClick={resetFilters} /> : null}
        </FilterBar>

        {/* Thanh tác vụ hàng loạt (Bulk Action Bar) */}
        {checkedIds.size > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-200 bg-blue-50 px-5 py-2 text-sm">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-blue-800">
                Đã chọn {checkedIds.size} thiết bị
              </span>
              <Button
                type="button"
                variant="link"
                className="h-auto p-0 text-sm text-blue-600"
                onClick={handleClearChecked}
              >
                Bỏ chọn tất cả
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="px-3 font-semibold"
                onClick={() => setIsPrintingQr(true)}
              >
                <QrCode size={14} />
                <span>In mã QR ({checkedIds.size})</span>
              </Button>

              {onBulkReturn || onReturn ? (
                <Button
                  type="button"
                  variant="destructive"
                  className="border-red-300 bg-red-100 px-3 font-semibold hover:bg-red-200"
                  disabled={busy}
                  onClick={() => setIsBulkDialogOpen(true)}
                >
                  <Trash2 size={14} />
                  <span>Gỡ {checkedIds.size} thiết bị đã chọn</span>
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Thân bảng: sắp xếp mọi cột, kéo co giãn cột, phân trang ở chân */}
        <DataTable<Asset>
          tableId="inventory.assets.list-modal"
          aria-label="Danh mục thiết bị"
          className="min-h-0 flex-1"
          columns={columns}
          rows={filteredAssets}
          rowKey={(asset) => asset.id}
          selectedKey={selectedId ?? null}
          onRowClick={(asset) => handleSelectAndClose(asset.id)}
          defaultSort={{ key: 'code', direction: 'asc' }}
          pagination={{ defaultPageSize: 20 }}
          summaryExtra={
            assets.length !== filteredAssets.length
              ? `Tổng ${assets.length} thiết bị`
              : undefined
          }
          empty={
            isFiltered
              ? 'Không tìm thấy thiết bị nào khớp với tiêu chí tìm kiếm/bộ lọc.'
              : 'Chưa có thiết bị nào trong danh sách.'
          }
          footerExtra={
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="rounded-md px-3"
              onClick={onClose}
            >
              Đóng
            </Button>
          }
        />
      </DialogContent>

      {isPrintingQr ? (
        <PrintQrDialog
          items={checkedAssets.map((asset) => ({
            code: asset.code,
            name: asset.name,
            unit: asset.unit,
          }))}
          onClose={() => setIsPrintingQr(false)}
        />
      ) : null}
      {isBulkDialogOpen ? (
        <BulkReturnToStockDialog
          assets={checkedAssets}
          warehouses={warehouses}
          busy={busy}
          onCancel={() => setIsBulkDialogOpen(false)}
          onConfirm={handleConfirmBulkReturn}
        />
      ) : null}
    </Dialog>
  );
}
