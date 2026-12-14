'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, PackagePlus } from 'lucide-react';
import type { PurchaseReceiptOrder, PurchaseReceiptStatus } from '@enterprise-platform/contracts-inventory';
import type { InventoryWorkspace } from '../inventory-api';
import { loadPurchaseReceipts } from '../inventory-api';
import { formatNumber } from '../inventory-labels';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { PurchaseReceiveModal } from './purchase-receive-modal';

const STATUS_LABEL: Record<PurchaseReceiptStatus, string> = {
  OPEN: 'Chưa nhận',
  PARTIAL: 'Nhận một phần',
  RECEIVED: 'Đã nhận đủ',
};

function progressText(order: PurchaseReceiptOrder): string {
  const ordered = order.lines.reduce((sum, line) => sum + line.ordered, 0);
  const received = order.lines.reduce((sum, line) => sum + line.received, 0);
  return `${formatNumber(received)}/${formatNumber(ordered)}`;
}

/**
 * Hồ sơ mua của Quy trình chờ nhập kho (thanh thu gọn như "Nhu cầu cấp phát vật tư"): danh sách hồ sơ còn phải nhập,
 * nút Nhập kho mở hộp thoại nhập theo hồ sơ. Không có hồ sơ nào và không lỗi thì không hiện gì.
 */
export function PurchaseReceiptsPanel({
  workspace,
  canWrite,
  onNotice,
  onReceived,
}: {
  workspace: InventoryWorkspace;
  canWrite: boolean;
  onNotice?: (message: string) => void;
  /** Sau khi nhập xong (tải lại sổ cái, tồn). */
  onReceived?: () => Promise<void> | void;
}) {
  const [orders, setOrders] = useState<PurchaseReceiptOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [receiving, setReceiving] = useState<PurchaseReceiptOrder | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setOrders(await loadPurchaseReceipts());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được hồ sơ mua chờ nhập kho.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const columns: DataColumn<PurchaseReceiptOrder>[] = [
    {
      key: 'code',
      header: 'Hồ sơ mua',
      width: 150,
      sortValue: (row) => row.orderCode,
      render: (row) => <span className="break-words font-semibold text-blue-700">{row.orderCode}</span>,
    },
    {
      key: 'title',
      header: 'Nội dung',
      width: 260,
      sortValue: (row) => row.title,
      render: (row) => <span className="break-words">{row.title}</span>,
    },
    {
      key: 'approval',
      header: 'Duyệt',
      width: 130,
      sortValue: (row) => (row.approvalsComplete ? 1 : 0),
      render: (row) =>
        row.approvalsComplete ? (
          <span className="text-sm font-medium text-emerald-700">Đã duyệt</span>
        ) : (
          <span className="text-sm text-amber-700">Chờ duyệt</span>
        ),
    },
    {
      key: 'progress',
      header: 'Đã nhận',
      width: 150,
      align: 'right',
      sortValue: (row) => row.status,
      render: (row) => (
        <span className="flex flex-col items-end">
          <span className="tabular-nums">{progressText(row)}</span>
          <span className="text-xs text-slate-500">{STATUS_LABEL[row.status]}</span>
        </span>
      ),
    },
    {
      key: 'documents',
      header: 'Phiếu nhập',
      width: 170,
      sortValue: (row) => row.documents.length,
      render: (row) => <span className="break-words text-sm">{row.documents.map((document) => document.code).join(', ') || '—'}</span>,
    },
    {
      key: 'action',
      header: '',
      width: 120,
      sortValue: false,
      render: (row) =>
        canWrite ? (
          <Button type="button" size="sm" disabled={!row.approvalsComplete} onClick={() => setReceiving(row)}>
            <PackagePlus size={14} /> Nhập kho
          </Button>
        ) : null,
    },
  ];

  if (!error && !loading && orders.length === 0) return null;

  return (
    <div className="flex-none">
      {error ? (
        <div role="alert" className="mb-2 flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>{error}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void reload()}>
            Tải lại
          </Button>
        </div>
      ) : null}
      {orders.length > 0 || loading ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-l-4 border-slate-200 border-l-emerald-600 bg-white px-4 py-2.5 text-left shadow-sm hover:bg-slate-50"
            onClick={() => setOpen((value) => !value)}
          >
            <span className="flex min-w-0 items-center gap-2 text-sm font-bold text-slate-900">
              <PackagePlus size={16} className="flex-none text-emerald-600" />
              Hồ sơ mua chờ nhập kho (Quy trình)
              <span className="rounded-full bg-emerald-50 px-2 text-xs font-semibold tabular-nums text-emerald-700">
                {loading ? 'Đang tải…' : `${orders.length} hồ sơ`}
              </span>
            </span>
            <span className="flex flex-none items-center gap-1 text-sm font-medium text-emerald-700">
              {open ? 'Thu gọn' : 'Xem danh sách'}
              {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </span>
          </button>
          {open ? (
            <div className="mt-2 max-h-[40vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white">
              <DataTable<PurchaseReceiptOrder>
                tableId="inventory.purchase-receipts"
                aria-label="Hồ sơ mua chờ nhập kho"
                columns={columns}
                rows={orders}
                rowKey={(row) => row.instanceId}
                empty="Không có hồ sơ mua nào chờ nhập kho."
              />
            </div>
          ) : null}
        </>
      ) : null}
      {receiving ? (
        <PurchaseReceiveModal
          order={receiving}
          workspace={workspace}
          onClose={() => setReceiving(null)}
          onSuccess={(message) => {
            onNotice?.(message);
            void reload();
            void onReceived?.();
          }}
        />
      ) : null}
    </div>
  );
}
