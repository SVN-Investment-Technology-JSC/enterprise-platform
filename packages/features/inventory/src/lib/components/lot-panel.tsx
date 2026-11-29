'use client';
import { useInventoryPermissions } from '../inventory-permissions';

import {
  QUALITY_STATUSES,
  type Lot,
  type QualityStatus,
  type Warehouse,
} from '@enterprise-platform/contracts-inventory';
import { useCallback, useEffect, useState } from 'react';
import { Layers, ShieldCheck } from 'lucide-react';
import { SearchableSelect, formatDate, CloseGuard } from '@enterprise-platform/shared-ui';
import { changeLotQuality, loadLots } from '../inventory-api';
import { QUALITY_STATUS_LABEL, formatNumber } from '../inventory-labels';
import { QualityBadge } from './stock-state-badges';
import { cn } from '../ui/cn';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { unitColumn } from './movement-cells';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Dialog, DialogBody, DialogCloseButton, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';

const QUALITY_OPTIONS = QUALITY_STATUSES.map((status) => ({
  value: status,
  label: QUALITY_STATUS_LABEL[status],
}));

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Lô của một mặt hàng, đọc từ server (T1-18). Lô sinh ra khi nhập kho có khai lô
 * và cộng trừ theo phiếu xuất, chuyển; ở đây chỉ xem tồn từng kho và đổi trạng
 * thái chất lượng (cần quyền `inventory.quality.write`, bắt buộc ghi lý do).
 */
export function LotPanel({
  materialCode,
  materialName,
  unit,
  busy,
}: {
  materialCode: string;
  materialName?: string;
  unit?: string;
  /** Giữ cho nơi gọi cũ; tồn theo kho nay lấy từ chính lô. */
  warehouses?: readonly Warehouse[];
  busy?: boolean;
}) {
  const { canWriteQuality } = useInventoryPermissions();
  const [lots, setLots] = useState<Lot[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<Lot>();
  const [nextStatus, setNextStatus] = useState<QualityStatus>('PASSED');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();

  const reload = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      setLots(await loadLots(materialCode));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Không tải được danh sách lô.');
    } finally {
      setLoading(false);
    }
  }, [materialCode]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const openQualityDialog = (lot: Lot) => {
    setEditing(lot);
    setNextStatus(lot.qualityStatus === 'PASSED' ? 'QUARANTINE' : 'PASSED');
    setReason('');
    setSaveError(undefined);
  };

  const qualityDirty =
    editing !== undefined &&
    (reason.trim() !== '' || nextStatus !== (editing.qualityStatus === 'PASSED' ? 'QUARANTINE' : 'PASSED'));

  const saveQuality = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editing || !reason.trim()) return;
    setSaving(true);
    setSaveError(undefined);
    try {
      await changeLotQuality(editing.id, { qualityStatus: nextStatus, reason: reason.trim() });
      setEditing(undefined);
      await reload();
    } catch (failure) {
      setSaveError(failure instanceof Error ? failure.message : 'Không đổi được trạng thái chất lượng.');
    } finally {
      setSaving(false);
    }
  };

  const today = todayIso();
  const activeBalances = (lot: Lot) => lot.balances.filter((balance) => balance.quantity > 0);
  const columns: DataColumn<Lot>[] = [
    {
      key: 'lotNo',
      header: 'Số lô',
      width: 150,
      minWidth: 110,
      sortValue: (lot) => lot.lotNo,
      render: (lot) => <span className="font-mono text-sm font-semibold text-slate-800">{lot.lotNo}</span>,
    },
    {
      key: 'expiresOn',
      header: 'Hạn dùng',
      width: 140,
      minWidth: 110,
      sortValue: (lot) => lot.expiresOn ?? '9999-12-31',
      render: (lot) =>
        lot.expiresOn ? (
          <span className={cn(lot.expiresOn < today && 'font-semibold text-red-700')}>
            {formatDate(lot.expiresOn)}
            {lot.expiresOn < today ? ' (hết hạn)' : ''}
          </span>
        ) : (
          'Không thời hạn'
        ),
    },
    {
      key: 'manufacturedOn',
      header: 'Ngày sản xuất',
      width: 130,
      minWidth: 110,
      sortValue: (lot) => lot.manufacturedOn ?? '',
      render: (lot) => formatDate(lot.manufacturedOn, '—'),
    },
    {
      key: 'qualityStatus',
      header: 'Chất lượng',
      width: 140,
      minWidth: 124,
      sortValue: (lot) => QUALITY_STATUS_LABEL[lot.qualityStatus],
      render: (lot) => <QualityBadge status={lot.qualityStatus} />,
    },
    {
      key: 'balances',
      header: 'Tồn theo kho',
      width: 220,
      minWidth: 150,
      sortValue: (lot) => activeBalances(lot).reduce((sum, balance) => sum + balance.quantity, 0),
      render: (lot) =>
        activeBalances(lot).length === 0 ? (
          <span className="text-slate-500">Đã xuất hết</span>
        ) : (
          <div className="flex flex-col gap-0.5">
            {activeBalances(lot).map((balance) => (
              <span key={balance.warehouseId}>
                <span className="font-mono">{balance.warehouseCode}</span>: <strong className="tabular-nums">{formatNumber(balance.quantity)}</strong>
                {balance.available !== balance.quantity ? ` (khả dụng ${formatNumber(balance.available)})` : ''}
              </span>
            ))}
          </div>
        ),
    },
    unitColumn(() => unit),
    {
      key: 'supplier',
      header: 'Nhà cung cấp, CO/CQ',
      width: 200,
      minWidth: 130,
      sortValue: (lot) => [lot.supplier, lot.certificateNo].filter(Boolean).join(' · '),
      render: (lot) => [lot.supplier, lot.certificateNo].filter(Boolean).join(' · ') || '—',
    },
    {
      key: 'actions',
      header: 'Thao tác',
      width: 150,
      minWidth: 140,
      align: 'right',
      sortValue: false,
      render: (lot) =>
        canWriteQuality ? (
          <Button type="button" variant="outline" disabled={busy} onClick={() => openQualityDialog(lot)}>
            Đổi chất lượng
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
        <div className="flex items-center gap-2">
          <Layers size={16} className="text-primary" />
          <h4 className="m-0 text-sm font-bold text-slate-900">
            Lô hàng và hạn dùng
          </h4>
        </div>
      </div>

      {error ? <p className="m-0 py-8 text-center text-slate-500">{error}</p> : null}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <DataTable<Lot>
          tableId="inventory.material.lots"
          aria-label={`Lô của ${materialCode}`}
          columns={columns}
          rows={lots}
          rowKey={(lot) => lot.id}
          loading={loading}
          pagination={lots.length > 20 ? { defaultPageSize: 20 } : false}
          empty="Chưa có lô nào cho vật tư này."
        />
      </div>

      {editing ? (
        <Dialog onEscape={!saving && !qualityDirty ? () => setEditing(undefined) : undefined}>
          <DialogContent className="max-w-[480px]" aria-label={`Đổi trạng thái chất lượng lô ${editing.lotNo}`}>
            <DialogHeader>
              <div>
                <DialogTitle>Đổi trạng thái chất lượng lô {editing.lotNo}</DialogTitle>
                <DialogDescription>
                  {materialName ?? materialCode} ({materialCode}) · đang {QUALITY_STATUS_LABEL[editing.qualityStatus]}
                </DialogDescription>
              </div>
              <CloseGuard dirty={qualityDirty} busy={saving} onClose={() => setEditing(undefined)}>
                <DialogCloseButton />
              </CloseGuard>
            </DialogHeader>
            <form onSubmit={saveQuality} className="flex min-h-0 flex-col">
              <DialogBody className="flex flex-col gap-3.5">
              <div className="flex flex-col gap-1">
                <Label>Trạng thái mới</Label>
                <SearchableSelect
                  options={QUALITY_OPTIONS.filter((option) => option.value !== editing.qualityStatus)}
                  value={nextStatus}
                  onChange={(value) => setNextStatus(value as QualityStatus)}
                  clearable={false}
                  placeholder="Chọn trạng thái chất lượng"
                  emptyText="Không có trạng thái phù hợp"
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label required>Lý do</Label>
                <Textarea
                  required
                  rows={3}
                  value={reason}
                  placeholder="VD: Bao bì rách, chờ kiểm định lại"
                  onChange={(event) => setReason(event.target.value)}
                />
              </div>
              {nextStatus !== 'PASSED' ? (
                <p className="m-0 text-sm text-amber-700">
                  Toàn bộ tồn của lô ở mọi kho sẽ không tính vào tồn khả dụng cho đến khi lô về trạng thái Đạt.
                </p>
              ) : null}
              {saveError ? <p className="m-0 text-sm text-red-700">{saveError}</p> : null}
              </DialogBody>
              <DialogFooter>
                <CloseGuard dirty={qualityDirty} busy={saving} onClose={() => setEditing(undefined)}>
                  <Button type="button" variant="outline">
                    Huỷ
                  </Button>
                </CloseGuard>
                <Button type="submit" disabled={saving || !reason.trim()}>
                  <ShieldCheck size={14} />
                  <span>{saving ? 'Đang lưu…' : 'Lưu trạng thái'}</span>
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
