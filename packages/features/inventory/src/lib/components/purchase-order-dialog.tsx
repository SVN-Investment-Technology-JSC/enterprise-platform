'use client';

import {
  PURCHASE_PURPOSES,
  PURCHASE_PURPOSE_LABELS,
  type Material,
  type PurchaseOrder,
  type PurchasePurpose,
  type PurchasePurposeRef,
  type Supplier,
} from '@enterprise-platform/contracts-inventory';
import { CloseGuard, SearchableSelect, VnNumberInput, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { createPurchaseOrder, savePurchaseOrder, submitPurchaseOrder } from '../inventory-api';
import { formatNumber } from '../inventory-labels';
import { loadPurposeCandidates, type PurposeCandidate, type PurposeCandidateList, type PurposeSourceType } from '../purchase-purpose-sources';
import {
  draftError,
  draftSubtotal,
  lineAmount,
  requestFromDraft,
  type PurchaseDraftLine,
} from '../purchasing.model';
import { Button } from '../ui/button';
import { Dialog, DialogBody, DialogCloseButton, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';

const NUMBER_INPUT_CLASS =
  'h-9 w-full min-w-0 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-right text-sm tabular-nums outline-none placeholder:text-slate-400 focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-100 disabled:bg-slate-100 disabled:opacity-50';

const PURPOSE_OPTIONS = PURCHASE_PURPOSES.map((value) => ({ value, label: PURCHASE_PURPOSE_LABELS[value] }));

const PURPOSE_HINT: Readonly<Record<string, string>> = {
  STOCK: 'Đơn mua bổ sung tồn kho, không gắn đối tượng nào.',
  PROPOSAL: 'Đề xuất vật tư được gắn theo từng dòng khi tạo đơn từ khối Nhu cầu cần mua.',
  SALES_ORDER: 'Mua để giao cho một đơn hàng bán; chọn trong danh sách đơn bán; đơn mua chỉ lưu mã và diễn giải để tra cứu, chưa liên kết hai chiều.',
  PROJECT: 'Mua cho một dự án; chọn trong danh sách dự án, chỉ lưu mã và tên để tra cứu.',
  CONTRACT: 'Mua cho một hợp đồng bán; chọn trong danh sách hợp đồng, chỉ lưu mã và tên để tra cứu.',
};

/** Các loại "Mua cho" người lập tự nhập mã đối tượng; `STOCK` không cần, `PROPOSAL` lấy từ dòng gắn đề xuất. */
const PURPOSE_NEEDS_CODE: readonly PurchasePurpose[] = ['SALES_ORDER', 'PROJECT', 'CONTRACT'];

const PURPOSE_CODE_LABEL: Readonly<Record<string, string>> = {
  SALES_ORDER: 'Mã đơn hàng bán',
  PROJECT: 'Mã dự án',
  CONTRACT: 'Mã hợp đồng bán',
};

function todayText(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

/**
 * Lập hoặc sửa đơn mua nháp. Mở từ "Nhu cầu cần mua" thì các dòng đã gộp sẵn theo vật tư và gắn với các dòng đề xuất;
 * thủ kho đổi số lượng, thêm hay bỏ vật tư tuỳ ý. Số lượng của dòng mua tự chia cho các dòng đề xuất theo ngày cần sớm nhất.
 */
export function PurchaseOrderDialog({
  order,
  initialLines = [],
  initialSupplierId = '',
  suppliers,
  materials,
  onClose,
  onSaved,
}: {
  /** Có thì đang sửa đơn nháp này. */
  readonly order?: PurchaseOrder;
  readonly initialLines?: readonly PurchaseDraftLine[];
  /** Nhà cung cấp gợi ý (nhà cung cấp gần nhất của các vật tư đã chọn); người lập đổi được. */
  readonly initialSupplierId?: string;
  readonly suppliers: readonly Supplier[];
  readonly materials: readonly Material[];
  readonly onClose: () => void;
  readonly onSaved: (saved: PurchaseOrder) => Promise<void> | void;
}) {
  const [supplierId, setSupplierId] = useState(order?.supplierId ?? initialSupplierId);
  const [orderDate, setOrderDate] = useState(order?.orderDate ?? todayText());
  const [expectedOn, setExpectedOn] = useState(order?.expectedOn ?? '');
  const [note, setNote] = useState(order?.note ?? '');
  const [lines, setLines] = useState<readonly PurchaseDraftLine[]>(initialLines);
  const [purpose, setPurpose] = useState<PurchasePurpose>(order?.purpose ?? (initialLines.some((line) => line.sources.length > 0) ? 'PROPOSAL' : 'STOCK'));
  const savedRef = order?.purposeRefs.find((ref) => ref.type === (order?.purpose ?? ''));
  const [refCode, setRefCode] = useState(savedRef?.code ?? '');
  const [refLabel, setRefLabel] = useState(savedRef?.label ?? '');
  const [addCode, setAddCode] = useState('');
  /** Danh sách đối tượng của loại "Mua cho" đang chọn; `failed` thì rơi về ô nhập tay. */
  const [candidates, setCandidates] = useState<{ type: string; list?: PurposeCandidateList; failed?: boolean }>({ type: '' });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const [touched, setTouched] = useState(false);

  const supplierOptions = useMemo(
    () => suppliers.filter((item) => item.isActive || item.id === order?.supplierId).map((item) => ({ value: item.id, label: `${item.name} (${item.code})` })),
    [suppliers, order?.supplierId],
  );
  const materialOptions = useMemo(
    () => materials.filter((item) => item.kind !== 'SERVICE' && !lines.some((line) => line.materialCode === item.code)).map((item) => ({ value: item.code, label: `${item.code} · ${item.name}` })),
    [materials, lines],
  );

  const change = (key: string, patch: Partial<PurchaseDraftLine>) => {
    setTouched(true);
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };
  const remove = (key: string) => {
    setTouched(true);
    setLines((current) => current.filter((line) => line.key !== key));
  };
  const add = (code: string) => {
    const material = materials.find((item) => item.code === code);
    if (!material) return;
    setTouched(true);
    setLines((current) => [
      ...current,
      { key: material.code, materialCode: material.code, materialName: material.name, unit: material.unit, quantity: '', unitPrice: '', vat: '', note: '', sources: [] },
    ]);
    setAddCode('');
  };

  const needsCode = PURPOSE_NEEDS_CODE.includes(purpose);

  useEffect(() => {
    if (!PURPOSE_NEEDS_CODE.includes(purpose)) return;
    let active = true;
    loadPurposeCandidates(purpose as PurposeSourceType).then(
      (list) => { if (active) setCandidates({ type: purpose, list }); },
      () => { if (active) setCandidates({ type: purpose, failed: true }); },
    );
    return () => { active = false; };
  }, [purpose]);

  const candidateState = candidates.type === purpose ? candidates : undefined;
  const candidateLoading = needsCode && !candidateState;
  const pickerMode = needsCode && Boolean(candidateState?.list);
  const candidateOptions = useMemo(() => {
    const list: readonly PurposeCandidate[] = candidateState?.list?.items ?? [];
    const options = list.map((item) => ({ value: item.code, label: item.label ? `${item.code} · ${item.label}` : item.code }));
    // Đơn đang sửa mà đối tượng đã lưu không còn trong danh sách (quá trần, đổi quyền): vẫn giữ để không mất giá trị.
    if (refCode && !options.some((option) => option.value === refCode)) {
      options.unshift({ value: refCode, label: refLabel ? `${refCode} · ${refLabel}` : refCode });
    }
    return options;
  }, [candidateState, refCode, refLabel]);
  const pickCandidate = (code: string) => {
    const found = candidateState?.list?.items.find((item) => item.code === code);
    setRefCode(code);
    setRefLabel(found?.label ?? (code === refCode ? refLabel : ''));
    setTouched(true);
    setError(undefined);
  };
  const problem = draftError(supplierId, lines) ?? (needsCode && !refCode.trim() ? `Nhập ${(PURPOSE_CODE_LABEL[purpose] ?? 'mã đối tượng').toLowerCase()} mà đơn mua phục vụ.` : undefined);
  const subtotal = draftSubtotal(lines);
  const dirty = touched || supplierId !== (order?.supplierId ?? initialSupplierId) || purpose !== (order?.purpose ?? 'STOCK') || note !== (order?.note ?? '');

  const submit = async () => {
    if (problem) {
      setError(problem);
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      const purposeRefs: PurchasePurposeRef[] = needsCode
        ? [{ type: purpose as PurchasePurposeRef['type'], code: refCode.trim(), ...(refLabel.trim() ? { label: refLabel.trim() } : {}) }]
        : purpose === 'PROPOSAL'
          ? (order?.purposeRefs ?? []).filter((ref) => ref.type === 'PROPOSAL')
          : [];
      const body = requestFromDraft({ supplierId, orderDate, expectedOn, note, purpose, purposeRefs }, lines);
      const saved = order ? await savePurchaseOrder(order.id, body) : await createPurchaseOrder(body);
      // Không có bước Nháp: lưu xong là gửi duyệt ngay (tenant không yêu cầu duyệt thì đơn được duyệt luôn).
      let sent: PurchaseOrder;
      try {
        sent = await submitPurchaseOrder(saved.id);
      } catch (cause) {
        await onSaved(saved);
        setError(`Đã lưu đơn ${saved.code} nhưng chưa gửi duyệt được: ${cause instanceof Error ? cause.message : 'lỗi không xác định'}. Mở đơn để sửa rồi lưu lại.`);
        return;
      }
      toast.success(sent.status === 'APPROVED' ? `Đã tạo đơn mua ${sent.code} và duyệt ngay.` : `Đã tạo đơn mua ${sent.code}, đang chờ cấp trên duyệt.`);
      await onSaved(sent);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được đơn mua.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog onEscape={submitting ? undefined : onClose}>
      <DialogContent className="max-w-[1000px]" aria-label={order ? `Sửa đơn mua ${order.code}` : 'Tạo đơn mua'}>
        <DialogHeader>
          <div>
            <DialogTitle>{order ? `Sửa đơn mua ${order.code}` : 'Tạo đơn mua'}</DialogTitle>
            <p className="m-0 mt-0.5 text-sm text-slate-500">Lưu đơn là gửi cấp trên duyệt; sau khi duyệt thì tạo phiếu nhập kho gắn với đơn.</p>
          </div>
          <CloseGuard dirty={dirty} busy={submitting} onClose={onClose}>
            <DialogCloseButton />
          </CloseGuard>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="flex flex-col gap-1 md:col-span-1">
              <Label>Nhà cung cấp</Label>
              <SearchableSelect options={supplierOptions} value={supplierId} onChange={(value) => { setSupplierId(value); setError(undefined); }} placeholder={suppliers.length ? 'Chọn nhà cung cấp' : 'Chưa có nhà cung cấp, thêm ở tab Nhà cung cấp'} disabled={submitting} />
            </div>
            <div className="flex flex-col gap-1">
              <Label>Ngày đặt</Label>
              <DatePickerInput value={orderDate} onChange={setOrderDate} height={36} />
            </div>
            <div className="flex flex-col gap-1">
              <Label>Dự kiến hàng về</Label>
              <DatePickerInput value={expectedOn} onChange={setExpectedOn} height={36} />
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <div className="flex flex-col gap-1">
              <Label>Mua cho</Label>
              <SearchableSelect options={PURPOSE_OPTIONS} value={purpose} onChange={(value) => { setPurpose((value || 'STOCK') as PurchasePurpose); setTouched(true); setError(undefined); }} clearable={false} disabled={submitting} />
            </div>
            {needsCode ? (
              <>
                {pickerMode ? (
                  <div className="flex flex-col gap-1 md:col-span-2">
                    <Label>{PURPOSE_CODE_LABEL[purpose]}</Label>
                    <SearchableSelect options={candidateOptions} value={refCode} onChange={(value) => pickCandidate(value ?? '')} placeholder="Tìm theo mã hoặc tên" clearable={false} disabled={submitting} />
                  </div>
                ) : (
                  <>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="po-purpose-code">{PURPOSE_CODE_LABEL[purpose]}</Label>
                      <Input id="po-purpose-code" value={refCode} onChange={(event) => { setRefCode(event.target.value); setTouched(true); }} disabled={submitting || candidateLoading} />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="po-purpose-label">Tên hoặc diễn giải (tuỳ chọn)</Label>
                      <Input id="po-purpose-label" value={refLabel} onChange={(event) => { setRefLabel(event.target.value); setTouched(true); }} disabled={submitting || candidateLoading} />
                    </div>
                  </>
                )}
                {candidateLoading ? <p className="m-0 text-xs text-slate-500 md:col-span-3">Đang tải danh sách...</p> : null}
                {candidateState?.failed ? <p className="m-0 text-xs text-amber-700 md:col-span-3">Chưa tải được danh sách (có thể bạn chưa có quyền xem). Nhập tay mã và diễn giải.</p> : null}
                {candidateState?.list?.truncated ? <p className="m-0 text-xs text-slate-500 md:col-span-3">Chỉ liệt kê {candidateState.list.items.length} đối tượng gần nhất; gõ để tìm trong danh sách đó.</p> : null}
                <p className="m-0 text-xs text-slate-500 md:col-span-3">{PURPOSE_HINT[purpose]}</p>
              </>
            ) : (
              <p className="m-0 self-end text-sm text-slate-500 md:col-span-2">
                {PURPOSE_HINT[purpose]}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1">
            <Label>Thêm vật tư</Label>
            <SearchableSelect options={materialOptions} value={addCode} onChange={add} placeholder="Tìm mã hoặc tên vật tư để thêm vào đơn" disabled={submitting} />
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[820px] border-collapse text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-[0.03em] text-slate-500">
                <tr>
                  <th className="px-2.5 py-2 text-left">Vật tư</th>
                  <th className="w-[70px] px-2.5 py-2 text-left">ĐVT</th>
                  <th className="w-[110px] px-2.5 py-2 text-right">Số lượng</th>
                  <th className="w-[130px] px-2.5 py-2 text-right">Đơn giá</th>
                  <th className="w-[80px] px-2.5 py-2 text-right">VAT (%)</th>
                  <th className="w-[130px] px-2.5 py-2 text-right">Thành tiền</th>
                  <th className="w-[44px] px-2.5 py-2" />
                </tr>
              </thead>
              <tbody>
                {lines.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">Chưa có vật tư. Chọn vật tư ở ô phía trên hoặc tạo đơn từ màn Nhu cầu cần mua.</td>
                  </tr>
                ) : (
                  lines.map((line) => (
                    <tr key={line.key} className="border-t border-slate-100 align-top">
                      <td className="px-2.5 py-2">
                        <span className="flex flex-col">
                          <span className="font-mono text-sm font-semibold text-slate-800">{line.materialCode}</span>
                          <span className="break-words text-xs text-slate-500">{line.materialName}</span>
                          {line.sources.length ? (
                            <span className="mt-0.5 text-xs text-sky-700">Phục vụ {line.sources.map((source) => source.proposalCode).join(', ')}</span>
                          ) : null}
                        </span>
                      </td>
                      <td className="px-2.5 py-2 text-slate-600">{line.unit || '—'}</td>
                      <td className="px-2.5 py-2">
                        <VnNumberInput className={NUMBER_INPUT_CLASS} aria-label={`Số lượng ${line.materialCode}`} value={line.quantity} onChange={(quantity) => change(line.key, { quantity })} />
                      </td>
                      <td className="px-2.5 py-2">
                        <VnNumberInput className={NUMBER_INPUT_CLASS} aria-label={`Đơn giá ${line.materialCode}`} placeholder="0" value={line.unitPrice} onChange={(unitPrice) => change(line.key, { unitPrice })} />
                      </td>
                      <td className="px-2.5 py-2">
                        <VnNumberInput className={NUMBER_INPUT_CLASS} aria-label={`VAT ${line.materialCode}`} value={line.vat} onChange={(vat) => change(line.key, { vat })} />
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums font-semibold text-slate-800">{formatNumber(lineAmount(line))}</td>
                      <td className="px-1 py-2 text-center">
                        <Button type="button" variant="ghost" aria-label={`Bỏ ${line.materialCode} khỏi đơn`} onClick={() => remove(line.key)} disabled={submitting}>
                          <Trash2 size={14} />
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr className="border-t border-slate-200 bg-slate-50">
                  <td colSpan={5} className="px-2.5 py-2 text-right text-sm font-semibold text-slate-600">Tổng tiền hàng (chưa VAT)</td>
                  <td className="px-2.5 py-2 text-right tabular-nums font-bold text-slate-900">{formatNumber(subtotal)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="po-note">Ghi chú</Label>
            <Textarea id="po-note" rows={2} value={note} onChange={(event) => { setNote(event.target.value); setTouched(true); }} disabled={submitting} />
          </div>

          {error ? (
            <p role="alert" className="m-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">{error}</p>
          ) : null}
        </DialogBody>
        <DialogFooter className="justify-end">
          <CloseGuard dirty={dirty} busy={submitting} onClose={onClose}>
            <Button type="button" variant="outline" disabled={submitting}>Huỷ</Button>
          </CloseGuard>
          <Button type="button" onClick={submit} disabled={submitting} className="min-w-32">
            {submitting ? 'Đang lưu…' : order ? 'Lưu và gửi duyệt' : 'Tạo đơn và gửi duyệt'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
