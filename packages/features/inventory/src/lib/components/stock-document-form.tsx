'use client';

import type {
  Material,
  StockDocument,
  StockDocumentLineDirection,
  StockDocumentType,
  Warehouse,
} from '@enterprise-platform/contracts-inventory';
import { resolveTrackingMode } from '@enterprise-platform/contracts-inventory';
import {
  SearchableSelect,
  VnNumberInput,
  formatDate,
} from '@enterprise-platform/shared-ui';
import { Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  createStockDocument,
  postStockDocument,
  submitStockDocument,
  updateStockDocument,
} from '../inventory-api';
import { ZERO_UNIT_COST_WARNING, formatNumber, isMissingUnitCost } from '../inventory-labels';
import {
  MANUAL_DOCUMENT_TYPES,
  STOCK_DOCUMENT_TYPE_LABEL,
  draftLineToInput,
  draftToCreateRequest,
  emptyLine,
  lineDirection,
  requiresApproval,
  splitLineByLots,
  validateDraft,
  validationMessages,
  type DocumentDraft,
  type DraftLine,
} from '../stock-document.model';
import {
  LotPickerDrawer,
  SerialPickerDrawer,
  errorMessage,
} from './stock-document-parts';
import { FormAlert, FormField, FormGrid, FormSection, ReadonlyField } from './document-form-parts';
import { Button } from '../ui/button';
import { DialogCloseButton } from '../ui/dialog';
import { ENTRY_NUMBER_INPUT_CLASS, EntryCell, EntryRow, EntryTable, type EntryColumn } from '../ui/entry-table';
import { Input } from '../ui/input';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '../ui/sheet';

const DIRECTION_OPTIONS = [
  { value: 'IN', label: 'Tăng tồn' },
  { value: 'OUT', label: 'Giảm tồn' },
];

/**
 * Form chứng từ kho nhiều dòng (T1-28): phần đầu (loại, kho, kho đến khi điều
 * chuyển, ngày, ghi chú, nguồn) và lưới dòng antd. Dòng xuất chọn lô theo FEFO
 * và serial trong Drawer; dòng nhập ghi số lô, hạn dùng, đơn giá. Lưu ra chứng
 * từ Nháp; "Lưu và gửi duyệt" hoặc "Lưu và ghi sổ" tuỳ loại chứng từ.
 */
export function StockDocumentForm({
  open,
  documentId,
  initial,
  warehouses,
  materials,
  creatorName,
  statusLabel,
  onSaved,
  onClose,
}: {
  open: boolean;
  /** Có thì đang sửa chứng từ này (Nháp hoặc Từ chối). */
  documentId?: string;
  initial: DocumentDraft;
  warehouses: readonly Warehouse[];
  materials: readonly Material[];
  /** Tên người lập hiển thị ở "Thông tin chính"; không truyền thì ghi "Bạn". */
  creatorName?: string;
  /** Trạng thái hiển thị; không truyền thì ghi theo việc đang lập mới hay sửa. */
  statusLabel?: string;
  onSaved: (document: StockDocument, message: string) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<DocumentDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string>();
  const [showErrors, setShowErrors] = useState<'save' | 'post' | undefined>();
  const [serialLine, setSerialLine] = useState<string>();
  const [lotLine, setLotLine] = useState<string>();

  const materialByCode = useMemo(
    () => new Map(materials.map((item) => [item.code, item])),
    [materials],
  );
  const materialOptions = useMemo(
    () =>
      materials
        .filter((item) => item.kind !== 'SERVICE' && item.isActive)
        .map((item) => ({
          value: item.code,
          label: `${item.code} - ${item.name}`,
          description:
            resolveTrackingMode(item) === 'SERIAL'
              ? `${item.unit} · theo serial`
              : resolveTrackingMode(item) === 'LOT'
                ? `${item.unit} · theo lô`
                : item.unit,
        })),
    [materials],
  );
  const warehouseOptions = useMemo(
    () =>
      warehouses
        .filter((item) => item.isActive)
        .map((item) => ({
          value: item.code,
          label: `${item.code} - ${item.name}`,
        })),
    [warehouses],
  );
  const typeOptions = useMemo(() => {
    const types = new Set<StockDocumentType>(MANUAL_DOCUMENT_TYPES);
    types.add(initial.docType);
    return [...types].map((type) => ({
      value: type,
      label: STOCK_DOCUMENT_TYPE_LABEL[type],
      description: requiresApproval(type, initial.sourceId)
        ? 'Phải duyệt trước khi ghi sổ'
        : 'Ghi sổ không cần duyệt',
    }));
  }, [initial.docType, initial.sourceId]);

  const editing = Boolean(documentId);
  const lockedSource = Boolean(initial.sourceId);
  const warehouse = warehouses.find(
    (item) => item.code === draft.warehouseCode,
  );
  const validation = validateDraft(draft, materialByCode, {
    forPosting: showErrors === 'post',
  });
  const messages = showErrors ? validationMessages(validation) : [];
  const approval = requiresApproval(draft.docType, draft.sourceId);

  const patch = (next: Partial<DocumentDraft>) =>
    setDraft((current) => ({ ...current, ...next }));
  const patchLine = (key: string, next: Partial<DraftLine>) =>
    setDraft((current) => ({
      ...current,
      lines: current.lines.map((line) =>
        line.key === key ? { ...line, ...next } : line,
      ),
    }));
  const replaceLine = (key: string, replacement: DraftLine[]) =>
    setDraft((current) => ({
      ...current,
      lines: current.lines.flatMap((line) =>
        line.key === key ? replacement : [line],
      ),
    }));

  const save = async (then?: 'submit' | 'post') => {
    setShowErrors(then === 'post' ? 'post' : 'save');
    const check = validateDraft(draft, materialByCode, {
      forPosting: then === 'post',
    });
    if (!check.valid) return;
    setBusy(true);
    setServerError(undefined);
    try {
      let saved = documentId
        ? await updateStockDocument(documentId, {
            warehouseCode: draft.warehouseCode,
            targetWarehouseCode:
              draft.docType === 'TRANSFER'
                ? (draft.targetWarehouseCode ?? '')
                : undefined,
            documentDate: draft.documentDate,
            note: draft.note ?? '',
            lines: draft.lines.map((line) =>
              draftLineToInput(draft.docType, line),
            ),
          })
        : await createStockDocument(draftToCreateRequest(draft));
      let message = `Đã lưu nháp chứng từ ${saved.code}.`;
      if (then === 'submit') {
        saved = await submitStockDocument(saved.id);
        message = `Đã gửi duyệt chứng từ ${saved.code}.`;
      } else if (then === 'post') {
        try {
          saved = (await postStockDocument(saved.id)).document;
          message = `Đã ghi sổ chứng từ ${saved.code}.`;
        } catch (cause) {
          // Nháp đã lưu; báo lỗi ghi sổ để người dùng sửa tiếp trên chứng từ đã có.
          onSaved(
            saved,
            `Đã lưu nháp ${saved.code} nhưng chưa ghi sổ được: ${errorMessage(cause, 'lỗi không rõ')}`,
          );
          return;
        }
      }
      onSaved(saved, message);
    } catch (cause) {
      setServerError(errorMessage(cause, 'Không lưu được chứng từ.'));
    } finally {
      setBusy(false);
    }
  };

  const serialTarget = draft.lines.find((line) => line.key === serialLine);
  const lotTarget = draft.lines.find((line) => line.key === lotLine);

  const adjusting = draft.docType === 'ADJUSTMENT';
  const entryColumns: EntryColumn[] = [
    { key: 'no', header: '#', width: 56, align: 'center' },
    { key: 'material', header: 'Vật tư', width: 240 },
    ...(adjusting ? [{ key: 'direction', header: 'Chiều', width: 110 }] : []),
    { key: 'quantity', header: 'Số lượng', width: 104, align: 'right' as const },
    { key: 'unit', header: 'ĐVT', width: 68 },
    { key: 'unitCost', header: 'Đơn giá', width: 130, align: 'right' as const },
    { key: 'tracking', header: 'Theo dõi', width: 210 },
    { key: 'note', header: 'Ghi chú', width: 150 },
    { key: 'remove', header: null, label: 'Xoá dòng', width: 48, align: 'center' as const },
  ];

  const trackingCell = (line: DraftLine) => {
    const material = materialByCode.get(line.materialCode);
    if (!material) return <span className="text-slate-500">—</span>;
    // Mỗi mặt hàng chỉ có một cách định danh: serial, lô, hoặc theo dõi số lượng thuần.
    const mode = resolveTrackingMode(material);
    if (mode === 'SERIAL') {
      const need = Math.max(Math.trunc(line.quantity) || 0, 0);
      return (
        <Button
          type="button"
          variant="outline"
          className="h-auto whitespace-normal rounded-[0.4rem] border-dashed border-blue-300 bg-blue-50 px-[0.55rem] py-1 text-left text-sm font-normal text-blue-700 hover:bg-blue-100"
          disabled={!draft.warehouseCode || need === 0}
          onClick={() => setSerialLine(line.key)}
        >
          {line.serials.length}/{need} serial
        </Button>
      );
    }
    if (mode !== 'LOT') return <span className="text-slate-500">Không theo dõi</span>;
    if (lineDirection(draft.docType, line.direction) === 'IN') {
      return (
        <div className="grid grid-cols-2 gap-[0.35rem]">
          <Input
            className="h-8 text-sm"
            aria-label="Số lô"
            placeholder="Số lô"
            value={line.lotNo ?? ''}
            onChange={(event) => patchLine(line.key, { lotNo: event.target.value.toUpperCase() })}
          />
          <Input
            className="h-8 text-sm"
            type="date"
            aria-label="Hạn dùng"
            title="Hạn dùng"
            value={line.lotExpiresOn ?? ''}
            onChange={(event) => patchLine(line.key, { lotExpiresOn: event.target.value || undefined })}
          />
        </div>
      );
    }
    return (
      <Button
        type="button"
        variant="outline"
        className="h-auto whitespace-normal rounded-[0.4rem] border-dashed border-blue-300 bg-blue-50 px-[0.55rem] py-1 text-left text-sm font-normal text-blue-700 hover:bg-blue-100"
        disabled={!draft.warehouseCode}
        onClick={() => setLotLine(line.key)}
      >
        {line.lotNo ? `${line.lotNo}${line.lotExpiresOn ? ` · HSD ${formatDate(line.lotExpiresOn)}` : ''}` : 'Chọn lô (FEFO)'}
      </Button>
    );
  };

  const totalQuantity = draft.lines.reduce(
    (sum, line) => sum + (Number(line.quantity) || 0),
    0,
  );

  if (!open) return null;

  return (
    <Sheet
      onEscape={busy ? undefined : onClose}
      onBackdropClick={busy ? undefined : onClose}
    >
      <SheetContent
        className="max-w-[min(1180px,96vw)]"
        aria-label={editing ? 'Sửa chứng từ kho' : 'Lập chứng từ kho'}
      >
        <SheetHeader>
          <SheetTitle>
            {editing ? 'Sửa chứng từ kho' : 'Lập chứng từ kho'}
            <span className="ml-2 font-normal text-slate-500">{STOCK_DOCUMENT_TYPE_LABEL[draft.docType]}</span>
          </SheetTitle>
          <DialogCloseButton onClick={onClose} disabled={busy} />
        </SheetHeader>
        <SheetBody className="flex flex-col gap-3 bg-slate-50">
          <FormSection title="Thông tin chính">
            <FormGrid>
              <FormField label="Loại phiếu">
                <SearchableSelect
                  options={typeOptions}
                  value={draft.docType}
                  disabled={editing}
                  height={36}
                  onChange={(value) => {
                    const docType = value as StockDocumentType;
                    patch({
                      docType,
                      lines: draft.lines.map((line) => ({
                        ...line,
                        direction: undefined,
                        serials: [],
                        lotNo: undefined,
                      })),
                    });
                  }}
                />
              </FormField>
              <FormField label={draft.docType === 'TRANSFER' ? 'Kho nguồn' : 'Kho'}>
                <SearchableSelect
                  options={warehouseOptions}
                  value={draft.warehouseCode}
                  height={36}
                  placeholder="Chọn kho"
                  disabled={lockedSource}
                  onChange={(code) =>
                    patch({
                      warehouseCode: code,
                      lines: draft.lines.map((line) => ({
                        ...line,
                        serials: [],
                        lotNo: undefined,
                      })),
                    })
                  }
                />
              </FormField>
              {draft.docType === 'TRANSFER' ? (
                <FormField label="Kho đích">
                  <SearchableSelect
                    options={warehouseOptions.filter((option) => option.value !== draft.warehouseCode)}
                    value={draft.targetWarehouseCode}
                    height={36}
                    placeholder="Chọn kho đích"
                    onChange={(code) => patch({ targetWarehouseCode: code })}
                  />
                </FormField>
              ) : null}
              <FormField label="Ngày chứng từ">
                <Input
                  className="font-normal"
                  type="date"
                  value={draft.documentDate}
                  onChange={(event) => patch({ documentDate: event.target.value })}
                />
              </FormField>
              <FormField label="Nguồn">
                <Input
                  className="font-normal"
                  value={draft.sourceType ?? ''}
                  placeholder="Ví dụ: đơn mua PO-001, hoặc để trống"
                  disabled={lockedSource || editing}
                  onChange={(event) => patch({ sourceType: event.target.value })}
                />
              </FormField>
              <ReadonlyField label="Người lập">{creatorName ?? 'Bạn'}</ReadonlyField>
              <ReadonlyField label="Trạng thái">{statusLabel ?? (editing ? 'Đang sửa' : 'Mới, chưa lưu')}</ReadonlyField>
            </FormGrid>
            {approval ? (
              <p className="m-0 text-sm text-slate-500">
                Loại phiếu này phải được duyệt trước khi ghi sổ. Người lập tự duyệt được nếu chính sách duyệt chứng từ trong Cài đặt cho phép; không thì cần người khác có quyền duyệt.
              </p>
            ) : null}
          </FormSection>

          <FormSection
            title="Vật tư"
            actions={
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  setDraft((current) => ({
                    ...current,
                    lines: [...current.lines, emptyLine()],
                  }))
                }
              >
                <Plus size={15} /> Thêm dòng
              </Button>
            }
          >
          <EntryTable aria-label="Dòng chứng từ" columns={entryColumns}>
            {draft.lines.map((line, index) => (
              <EntryRow key={line.key} className={showErrors && validation.lines[line.key] ? 'bg-red-50' : undefined}>
                <EntryCell align="center" className="tabular-nums text-slate-500">{index + 1}</EntryCell>
                <EntryCell>
                  <SearchableSelect
                    options={materialOptions}
                    value={line.materialCode}
                    height={32}
                    placeholder="Chọn mặt hàng"
                    disabled={lockedSource && Boolean(line.reservationId)}
                    onChange={(code) =>
                      patchLine(line.key, {
                        materialCode: code,
                        serials: [],
                        lotNo: undefined,
                      })
                    }
                  />
                </EntryCell>
                {adjusting ? (
                  <EntryCell>
                    <SearchableSelect
                      options={DIRECTION_OPTIONS}
                      value={line.direction}
                      height={32}
                      placeholder="Tăng/giảm"
                      onChange={(value) =>
                        patchLine(line.key, {
                          direction: value as StockDocumentLineDirection,
                          serials: [],
                          lotNo: undefined,
                        })
                      }
                    />
                  </EntryCell>
                ) : null}
                <EntryCell align="right">
                  <VnNumberInput
                    maxDecimals={3}
                    className={ENTRY_NUMBER_INPUT_CLASS}
                    style={{ textAlign: 'right' }}
                    aria-label="Số lượng"
                    value={Number.isFinite(line.quantity) ? String(line.quantity) : ''}
                    onChange={(value) => patchLine(line.key, { quantity: Number(value) })}
                  />
                </EntryCell>
                <EntryCell>{materialByCode.get(line.materialCode)?.unit ?? '—'}</EntryCell>
                <EntryCell align="right">
                  {lineDirection(draft.docType, line.direction) === 'IN' ? (
                    <VnNumberInput
                      className={ENTRY_NUMBER_INPUT_CLASS}
                      style={{ textAlign: 'right' }}
                      aria-label="Đơn giá"
                      placeholder="Bình quân"
                      title="Bỏ trống hoặc 0 là nhập theo giá bình quân hiện tại"
                      value={line.unitCost === undefined ? '' : String(line.unitCost)}
                      onChange={(value) => patchLine(line.key, { unitCost: value === '' ? undefined : Number(value) })}
                    />
                  ) : (
                    <span className="text-xs text-slate-500">Giá vốn tính khi ghi sổ</span>
                  )}
                  {lineDirection(draft.docType, line.direction) === 'IN' &&
                  (draft.docType === 'RECEIPT_OTHER' || draft.docType === 'RECEIPT_PURCHASE') &&
                  isMissingUnitCost(line.unitCost) ? (
                    <p role="alert" className="mt-1 text-left text-xs text-amber-700" data-testid="zero-unit-cost-warning">
                      {ZERO_UNIT_COST_WARNING}
                    </p>
                  ) : null}
                </EntryCell>
                <EntryCell>{trackingCell(line)}</EntryCell>
                <EntryCell>
                  <Input
                    className="h-8 text-sm"
                    aria-label="Ghi chú dòng"
                    value={line.note ?? ''}
                    onChange={(event) => patchLine(line.key, { note: event.target.value })}
                  />
                </EntryCell>
                <EntryCell align="center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-slate-400 hover:bg-red-50 hover:text-red-700"
                    aria-label="Xoá dòng"
                    title="Xoá dòng"
                    disabled={draft.lines.length <= 1 || (lockedSource && Boolean(line.reservationId))}
                    onClick={() =>
                      setDraft((current) => ({
                        ...current,
                        lines: current.lines.filter((item) => item.key !== line.key),
                      }))
                    }
                  >
                    <Trash2 size={15} />
                  </Button>
                </EntryCell>
              </EntryRow>
            ))}
          </EntryTable>
          </FormSection>

          <FormSection title="Ghi chú">
            <Input
              className="font-normal"
              aria-label="Ghi chú chứng từ"
              placeholder="Lý do hoặc diễn giải cho chứng từ"
              value={draft.note ?? ''}
              onChange={(event) => patch({ note: event.target.value })}
            />
          </FormSection>

          <FormAlert messages={[...(serverError ? [serverError] : []), ...messages]} />

          {serialTarget ? (
            <SerialPickerDrawer
              open
              materialCode={serialTarget.materialCode}
              materialName={materialByCode.get(serialTarget.materialCode)?.name}
              warehouse={warehouse}
              quantity={serialTarget.quantity}
              value={serialTarget.serials}
              inbound={
                lineDirection(draft.docType, serialTarget.direction) === 'IN'
              }
              onApply={(serials) => {
                patchLine(serialTarget.key, { serials });
                setSerialLine(undefined);
              }}
              onClose={() => setSerialLine(undefined)}
            />
          ) : null}
          {lotTarget ? (
            <LotPickerDrawer
              open
              materialCode={lotTarget.materialCode}
              warehouseCode={draft.warehouseCode}
              quantity={Number(lotTarget.quantity) || 0}
              unit={materialByCode.get(lotTarget.materialCode)?.unit}
              current={lotTarget.lotNo}
              onApply={(allocations) => {
                replaceLine(
                  lotTarget.key,
                  splitLineByLots(lotTarget, allocations),
                );
                setLotLine(undefined);
              }}
              onClose={() => setLotLine(undefined)}
            />
          ) : null}
        </SheetBody>
        <SheetFooter className="[&>div]:w-full">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm tabular-nums text-slate-500">
              {draft.lines.length} dòng · tổng số lượng{' '}
              {formatNumber(totalQuantity)}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
                disabled={busy}
              >
                Hủy
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void save()}
                disabled={busy}
              >
                Lưu nháp
              </Button>
              <Button
                type="button"
                onClick={() => void save(approval ? 'submit' : 'post')}
                disabled={busy}
              >
                {approval ? 'Lưu và gửi duyệt' : 'Lưu và ghi sổ'}
              </Button>
            </div>
          </div>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
