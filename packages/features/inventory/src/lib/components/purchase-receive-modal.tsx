'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, PackagePlus } from 'lucide-react';
import { CloseGuard, SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { resolveTrackingMode, type PurchaseReceiptOrder } from '@enterprise-platform/contracts-inventory';
import type { InventoryWorkspace } from '../inventory-api';
import { receivePurchase } from '../inventory-api';
import { formatNumber, getUnitQuantityConfig } from '../inventory-labels';
import { SupplierField } from '../supplier-input';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { ENTRY_NUMBER_INPUT_CLASS, EntryCell, EntryRow, EntryTable, type EntryColumn } from '../ui/entry-table';
import { Textarea } from '../ui/textarea';
import { Dialog, DialogBody, DialogCloseButton, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { parseSerialText } from './batch-requisition-modal';

const COLUMNS: EntryColumn[] = [
  { key: 'material', header: 'Vật tư', width: 200 },
  { key: 'remaining', header: 'Còn phải nhập', width: 110, align: 'right' },
  { key: 'quantity', header: 'Nhập lần này', width: 120, align: 'right' },
  { key: 'unitCost', header: 'Đơn giá', width: 140, align: 'right' },
  { key: 'tracking', header: 'Serial / lô', width: 220 },
];

interface LineState {
  materialCode: string;
  materialName: string;
  unit: string;
  remaining: number;
  quantity: number;
  unitCost: number;
  serialText: string;
  lotNo: string;
  expiresOn: string;
}

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function newReceiptKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
}

/**
 * Nhập mua theo hồ sơ mua của Quy trình: chọn kho, nhà cung cấp, số hoá đơn; mỗi dòng nhập số lượng lần này (mặc định
 * số còn phải nhập) và đơn giá theo hoá đơn. Một lần xác nhận là một phiếu nhập mua ghi sổ ngay; nhận nhiều đợt thì
 * mở lại hồ sơ.
 */
export function PurchaseReceiveModal({
  order,
  workspace,
  onClose,
  onSuccess,
}: {
  order: PurchaseReceiptOrder;
  workspace: InventoryWorkspace;
  onClose: () => void;
  onSuccess: (message: string) => void;
}) {
  const materials = useMemo(() => new Map(workspace.materials.map((material) => [material.code, material])), [workspace.materials]);
  const [warehouseCode, setWarehouseCode] = useState(workspace.warehouses[0]?.code ?? '');
  const [documentDate, setDocumentDate] = useState(today());
  const [supplierName, setSupplierName] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [note, setNote] = useState('');
  // Khoá chống lặp giữ nguyên trong một lần mở hộp thoại: bấm lại hay mạng lỗi gửi lại không nhập hai lần.
  const [receiptKey] = useState(newReceiptKey);
  const [lines, setLines] = useState<LineState[]>(() =>
    order.lines
      .filter((line) => line.remaining > 0)
      .map((line) => ({
        materialCode: line.materialCode,
        materialName: line.materialName ?? materials.get(line.materialCode)?.name ?? '',
        unit: line.unit ?? materials.get(line.materialCode)?.unit ?? '',
        remaining: line.remaining,
        quantity: line.remaining,
        unitCost: 0,
        serialText: '',
        lotNo: '',
        expiresOn: '',
      })),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patch = (index: number, next: Partial<LineState>) =>
    setLines((current) => current.map((line, at) => (at === index ? { ...line, ...next } : line)));

  const statuses = lines.map((line) => {
    const mode = resolveTrackingMode(materials.get(line.materialCode));
    const serialCount = parseSerialText(line.serialText).length;
    const over = line.quantity > line.remaining;
    const serialsMissing = mode === 'SERIAL' && line.quantity > 0 && serialCount !== line.quantity;
    const lotMissing = mode === 'LOT' && line.quantity > 0 && !line.lotNo.trim();
    return { mode, serialCount, over, serialsMissing, lotMissing };
  });
  const active = lines.filter((line) => line.quantity > 0);
  const invalid =
    !order.approvalsComplete ||
    !warehouseCode ||
    !supplierName.trim() ||
    active.length === 0 ||
    statuses.some((status, index) => lines[index].quantity > 0 && (status.over || status.serialsMissing || status.lotMissing));
  const total = active.reduce((sum, line) => sum + line.quantity * line.unitCost, 0);

  const snapshot = JSON.stringify([warehouseCode, documentDate, supplierName, invoiceNumber, note, lines]);
  const [initialSnapshot] = useState(snapshot);
  const dirty = snapshot !== initialSnapshot;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (invalid || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await receivePurchase(order.orderCode, {
        instanceId: order.instanceId,
        receiptKey,
        warehouseCode,
        documentDate: documentDate || undefined,
        supplierName: supplierName.trim(),
        invoiceNumber: invoiceNumber.trim() || undefined,
        note: note.trim() || undefined,
        lines: lines.flatMap((line, index) => {
          if (line.quantity <= 0) return [];
          const mode = statuses[index].mode;
          const serials = parseSerialText(line.serialText);
          return [
            {
              materialCode: line.materialCode,
              quantity: line.quantity,
              unitCost: line.unitCost,
              ...(mode === 'SERIAL' && serials.length ? { serials } : {}),
              ...(mode === 'LOT' && line.lotNo.trim()
                ? { lot: { lotNo: line.lotNo.trim().toUpperCase(), ...(line.expiresOn ? { expiresOn: line.expiresOn } : {}) } }
                : {}),
            },
          ];
        }),
      });
      onSuccess(
        result.replayed
          ? `Lần nhập này đã ghi trước đó (phiếu ${result.document.code}); không nhập thêm.`
          : `Đã nhập kho theo hồ sơ mua ${order.orderCode} (phiếu ${result.document.code}).`,
      );
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không nhập kho được theo hồ sơ mua.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog onEscape={!submitting && !dirty ? onClose : undefined}>
      <DialogContent className="max-w-212" aria-label="Nhập kho theo hồ sơ mua">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <div className="flex items-center justify-center rounded-lg bg-emerald-50 p-2 text-emerald-600">
              <PackagePlus size={20} strokeWidth={2.2} />
            </div>
            <div>
              <DialogTitle>Nhập kho theo hồ sơ mua {order.orderCode}</DialogTitle>
              <p className="m-0 mt-0.5 text-sm text-slate-500">{order.title}</p>
            </div>
          </div>
          <CloseGuard dirty={dirty} busy={submitting} onClose={onClose}>
            <DialogCloseButton />
          </CloseGuard>
        </DialogHeader>
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <DialogBody className="flex flex-col gap-4">
            {error ? (
              <div role="alert" className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                <AlertTriangle size={16} />
                <span>{error}</span>
              </div>
            ) : null}
            {!order.approvalsComplete ? (
              <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
                <AlertTriangle size={16} />
                <span>Hồ sơ {order.orderCode} chưa được duyệt xong ở Quy trình nên chưa nhập kho được.</span>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Label className="flex flex-col gap-1 text-sm text-slate-700">
                Kho nhập
                <SearchableSelect
                  height={32}
                  value={warehouseCode}
                  onChange={setWarehouseCode}
                  clearable={false}
                  options={workspace.warehouses.map((warehouse) => ({ value: warehouse.code, label: `${warehouse.code} — ${warehouse.name}` }))}
                />
              </Label>
              <Label className="flex flex-col gap-1 text-sm text-slate-700">
                Ngày chứng từ
                <Input type="date" value={documentDate} onChange={(event) => setDocumentDate(event.target.value)} className="h-8 text-sm" />
              </Label>
              <div className="flex flex-col gap-1 text-sm text-slate-700">
                <span>Nhà cung cấp</span>
                <SupplierField value={supplierName} onChange={setSupplierName} maxLength={255} height={32} placeholder="Tên nhà cung cấp…" />
              </div>
              <Label className="flex flex-col gap-1 text-sm text-slate-700">
                Số hoá đơn
                <Input value={invoiceNumber} maxLength={100} onChange={(event) => setInvoiceNumber(event.target.value)} className="h-8 text-sm" />
              </Label>
            </div>

            <EntryTable columns={COLUMNS} aria-label="Dòng vật tư nhập theo hồ sơ mua">
              {lines.map((line, index) => {
                const status = statuses[index];
                const decimals = getUnitQuantityConfig(line.unit).step === '1' ? 0 : 2;
                return (
                  <EntryRow key={line.materialCode} className={cn(status.over && 'bg-rose-50')}>
                    <EntryCell>
                      <div className="break-all font-mono text-sm font-semibold text-slate-800">{line.materialCode}</div>
                      <div className="text-slate-800">{line.materialName}</div>
                    </EntryCell>
                    <EntryCell align="right" className="tabular-nums">
                      {formatNumber(line.remaining)} {line.unit}
                    </EntryCell>
                    <EntryCell align="right">
                      <VnNumberInput
                        maxDecimals={decimals}
                        aria-label={`Số lượng nhập của ${line.materialCode}`}
                        value={String(line.quantity)}
                        onChange={(value) => patch(index, { quantity: Number(value) || 0 })}
                        className={cn(ENTRY_NUMBER_INPUT_CLASS, 'font-semibold', status.over && 'border-red-500')}
                        style={{ textAlign: 'right' }}
                      />
                      {status.over ? <div className="mt-0.5 text-xs text-red-700">Vượt số còn phải nhập</div> : null}
                    </EntryCell>
                    <EntryCell align="right">
                      <VnNumberInput
                        maxDecimals={0}
                        aria-label={`Đơn giá của ${line.materialCode}`}
                        value={String(line.unitCost)}
                        onChange={(value) => patch(index, { unitCost: Number(value) || 0 })}
                        className={ENTRY_NUMBER_INPUT_CLASS}
                        style={{ textAlign: 'right' }}
                      />
                    </EntryCell>
                    <EntryCell>
                      {status.mode === 'SERIAL' ? (
                        <>
                          <Input
                            value={line.serialText}
                            onChange={(event) => patch(index, { serialText: event.target.value })}
                            placeholder="Serial, cách nhau bằng dấu phẩy"
                            aria-label={`Serial nhập của ${line.materialCode}`}
                            className={cn('h-8 text-sm', status.serialsMissing && 'border-red-500')}
                          />
                          <div className={cn('mt-0.5 text-xs', status.serialsMissing ? 'text-red-700' : 'text-slate-500')}>
                            Đã nhập {status.serialCount}/{formatNumber(line.quantity)} serial
                          </div>
                        </>
                      ) : status.mode === 'LOT' ? (
                        <div className="flex flex-col gap-1">
                          <Input
                            value={line.lotNo}
                            onChange={(event) => patch(index, { lotNo: event.target.value })}
                            placeholder="Số lô"
                            aria-label={`Số lô của ${line.materialCode}`}
                            className={cn('h-8 text-sm', status.lotMissing && 'border-red-500')}
                          />
                          <Input
                            type="date"
                            value={line.expiresOn}
                            onChange={(event) => patch(index, { expiresOn: event.target.value })}
                            aria-label={`Hạn dùng của ${line.materialCode}`}
                            className="h-8 text-sm"
                          />
                        </div>
                      ) : (
                        <span className="text-xs text-slate-500">Không theo dõi serial, lô</span>
                      )}
                    </EntryCell>
                  </EntryRow>
                );
              })}
            </EntryTable>

            <Label className="flex flex-col gap-1 text-sm text-slate-700">
              Ghi chú
              <Textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} className="text-sm" />
            </Label>
          </DialogBody>
          <DialogFooter className="justify-between">
            <div className="flex items-center gap-1.5 text-sm text-slate-500">
              <CheckCircle2 size={15} className="text-emerald-600" />
              <span>
                {active.length} dòng, giá trị {formatNumber(total)} đ. Phiếu ghi sổ ngay, không qua duyệt kho lần nữa.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <CloseGuard dirty={dirty} busy={submitting} onClose={onClose}>
                <Button type="button" variant="outline" disabled={submitting}>
                  Huỷ
                </Button>
              </CloseGuard>
              <Button type="submit" disabled={invalid || submitting} className="min-w-40">
                {submitting ? 'Đang nhập kho…' : 'Xác nhận nhập kho'}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
