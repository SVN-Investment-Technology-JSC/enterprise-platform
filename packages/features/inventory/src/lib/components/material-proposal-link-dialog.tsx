'use client';

import type { MaterialProposal, PurchaseReceiptOrder } from '@enterprise-platform/contracts-inventory';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { Link2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { linkMaterialProposalPurchase, loadPurchaseReceipts } from '../inventory-api';
import { formatNumber } from '../inventory-labels';
import { Button } from '../ui/button';
import { Dialog, DialogBody, DialogCloseButton, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';

/** Hồ sơ mua còn nhập được và có ít nhất một vật tư của đề xuất; hồ sơ đã gắn vào đề xuất này thì bỏ. */
export function candidatePurchases(proposal: MaterialProposal, orders: readonly PurchaseReceiptOrder[]): PurchaseReceiptOrder[] {
  const wanted = new Set(proposal.lines.map((line) => line.materialCode));
  const linked = new Set(proposal.purchases.map((purchase) => purchase.instanceId.toLowerCase()));
  return orders.filter(
    (order) => !linked.has(order.instanceId.toLowerCase()) && order.status !== 'RECEIVED' && order.lines.some((line) => wanted.has(line.materialCode)),
  );
}

/**
 * Gắn hồ sơ mua của Quy trình vào đề xuất vật tư. Chỉ liệt kê hồ sơ có vật tư của đề xuất; server kiểm lại (hồ sơ đã gắn vào
 * đề xuất khác, đã đóng...) và báo lỗi bằng tiếng Việt.
 */
export function MaterialProposalLinkDialog({
  proposal,
  onClose,
  onLinked,
}: {
  readonly proposal: MaterialProposal;
  readonly onClose: () => void;
  readonly onLinked: () => Promise<void> | void;
}) {
  const [orders, setOrders] = useState<PurchaseReceiptOrder[]>();
  const [loadError, setLoadError] = useState<string>();
  const [selected, setSelected] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadPurchaseReceipts()
      .then((items) => !cancelled && setOrders(items))
      .catch((cause) => !cancelled && setLoadError(cause instanceof Error ? cause.message : 'Không đọc được danh sách hồ sơ mua.'));
    return () => {
      cancelled = true;
    };
  }, []);

  const candidates = useMemo(() => (orders ? candidatePurchases(proposal, orders) : []), [orders, proposal]);
  const options = useMemo(
    () => candidates.map((order) => ({ value: order.instanceId, label: `${order.orderCode} · ${order.title}` })),
    [candidates],
  );
  const chosen = candidates.find((order) => order.instanceId === selected);
  const wanted = new Set(proposal.lines.map((line) => line.materialCode));

  const submit = async () => {
    if (!chosen) return;
    setSubmitting(true);
    try {
      await linkMaterialProposalPurchase(proposal.id, { instanceId: chosen.instanceId, orderCode: chosen.orderCode });
      toast.success(`Đã gắn hồ sơ mua ${chosen.orderCode} vào ${proposal.code}.`);
      await onLinked();
      onClose();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Không gắn được hồ sơ mua.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog onEscape={submitting ? undefined : onClose}>
      <DialogContent className="max-w-160" aria-label="Gắn hồ sơ mua vào đề xuất vật tư">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <div className="flex items-center justify-center rounded-lg bg-sky-50 p-2 text-sky-600">
              <Link2 size={20} strokeWidth={2.2} />
            </div>
            <div>
              <DialogTitle>Gắn hồ sơ mua vào {proposal.code}</DialogTitle>
              <p className="m-0 mt-0.5 text-sm text-slate-500">Hồ sơ mua của Quy trình có vật tư thiếu của đề xuất này.</p>
            </div>
          </div>
          <DialogCloseButton onClick={onClose} disabled={submitting} />
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          {loadError ? (
            <p role="alert" className="m-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
              {loadError}
            </p>
          ) : null}
          <div className="flex flex-col gap-1">
            <span className="text-xs text-slate-500">Hồ sơ mua</span>
            <SearchableSelect
              options={options}
              value={selected}
              onChange={setSelected}
              placeholder={orders ? (options.length ? 'Chọn hồ sơ mua' : 'Chưa có hồ sơ mua nào có vật tư của đề xuất') : 'Đang tải hồ sơ mua…'}
              disabled={!orders || submitting}
            />
          </div>
          {chosen ? (
            <ul className="m-0 flex list-none flex-col gap-1 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              {chosen.lines
                .filter((line) => wanted.has(line.materialCode))
                .map((line) => (
                  <li key={line.materialCode} className="flex flex-wrap justify-between gap-x-3">
                    <span>
                      <span className="font-mono text-slate-700">{line.materialCode}</span>
                      {line.materialName ? <span className="text-slate-600"> · {line.materialName}</span> : null}
                    </span>
                    <span className="text-slate-600">
                      Đặt {formatNumber(line.ordered)} · Đã nhập {formatNumber(line.received)}
                    </span>
                  </li>
                ))}
            </ul>
          ) : null}
        </DialogBody>
        <DialogFooter className="justify-end">
          <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
            Huỷ
          </Button>
          <Button type="button" onClick={submit} disabled={!chosen || submitting} className="min-w-32">
            {submitting ? 'Đang gắn…' : 'Gắn hồ sơ mua'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
