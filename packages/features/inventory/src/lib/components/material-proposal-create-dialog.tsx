'use client';

import type { CreateWarehouseMaterialProposalLine, MaterialProposal } from '@enterprise-platform/contracts-inventory';
import { SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { createMaterialProposal, submitMaterialProposal, updateMaterialProposal, type InventoryWorkspace } from '../inventory-api';
import { formatNumber } from '../inventory-labels';
import { newLineKey, todayIso } from '../stock-document.model';
import { Button } from '../ui/button';
import { DialogCloseButton } from '../ui/dialog';
import { ENTRY_NUMBER_INPUT_CLASS, EntryCell, EntryRow, EntryTable, type EntryColumn } from '../ui/entry-table';
import { Input } from '../ui/input';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '../ui/sheet';
import { FormAlert, FormField, FormGrid, FormSection, ReadonlyField } from './document-form-parts';
import { errorMessage } from './stock-document-parts';

interface ProposalDraftLine {
  readonly key: string;
  readonly materialCode: string;
  readonly quantity: number;
  /** Kho và ngày cần hàng gốc của dòng khi sửa đề xuất; ô chung ở "Thông tin chính" nếu có chọn thì ghi đè. */
  readonly warehouseCode?: string;
  readonly neededOn?: string;
}

const COLUMNS: EntryColumn[] = [
  { key: 'no', header: '#', width: 56, align: 'center' },
  { key: 'material', header: 'Vật tư', width: 320 },
  { key: 'quantity', header: 'Số lượng', width: 120, align: 'right' },
  { key: 'unit', header: 'ĐVT', width: 80 },
  { key: 'remove', header: null, label: 'Xoá dòng', width: 48, align: 'center' },
];

/** Giá trị chung của mọi dòng (để điền sẵn ô chung khi sửa); dòng khác nhau hoặc chưa có thì để trống. */
function commonValue(values: readonly (string | null)[] | undefined): string {
  const first = values?.[0];
  return first && values?.every((value) => value === first) ? first : '';
}

function emptyLine(): ProposalDraftLine {
  return { key: newLineKey(), materialCode: '', quantity: 1 };
}

/** Kiểm tra form đề xuất; trả các câu lỗi tiếng Việt (rỗng là hợp lệ). */
export function validateProposalDraft(lines: readonly ProposalDraftLine[], materialCodes: ReadonlySet<string>): string[] {
  const errors: string[] = [];
  const filled = lines.filter((line) => line.materialCode);
  if (filled.length === 0) errors.push('Chọn ít nhất một vật tư.');
  lines.forEach((line, index) => {
    if (!line.materialCode) return;
    if (!materialCodes.has(line.materialCode)) errors.push(`Dòng ${index + 1}: Vật tư không còn dùng được.`);
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) errors.push(`Dòng ${index + 1}: Số lượng phải lớn hơn 0.`);
  });
  const codes = filled.map((line) => line.materialCode);
  if (new Set(codes).size !== codes.length) errors.push('Mỗi vật tư chỉ nên có một dòng; gộp các dòng trùng lại.');
  return errors;
}

/**
 * Form tạo đề xuất vật tư do người dùng chủ động lập (nguồn `inventory_manual`). Đề xuất từ đơn bán do CRM tự sinh nên
 * không tạo ở đây. Cùng khung với form chứng từ kho: "Thông tin chính", "Vật tư", "Ghi chú", hàng nút cuối.
 *
 * Truyền `proposal` (đề xuất Bị từ chối do Kho lập) thì vào chế độ chỉnh sửa: nạp sẵn nội dung, lưu bằng PATCH, và có
 * thêm nút "Lưu và gửi duyệt" để gửi lại ngay.
 */
export function MaterialProposalCreateDialog({
  workspace,
  creatorName,
  proposal,
  onClose,
  onCreated,
}: {
  readonly workspace: Pick<InventoryWorkspace, 'materials' | 'warehouses'>;
  readonly creatorName?: string;
  /** Có giá trị là chế độ chỉnh sửa đề xuất này. */
  readonly proposal?: MaterialProposal;
  readonly onClose: () => void;
  /** Gọi sau khi tạo hoặc sửa xong (chế độ sửa: gửi lại bản đã lưu, và đã gửi duyệt nếu bấm "Lưu và gửi duyệt"). */
  readonly onCreated: (proposal: MaterialProposal) => void;
}) {
  const { materials, warehouses } = workspace;
  const editing = Boolean(proposal);
  const [warehouseCode, setWarehouseCode] = useState(() => commonValue(proposal?.lines.map((line) => line.warehouseCode)));
  const [neededOn, setNeededOn] = useState(() => commonValue(proposal?.lines.map((line) => line.neededOn)));
  const [note, setNote] = useState(proposal?.note ?? '');
  const [lines, setLines] = useState<readonly ProposalDraftLine[]>(() =>
    proposal && proposal.lines.length > 0
      ? proposal.lines.map((line) => ({
          key: newLineKey(),
          materialCode: line.materialCode,
          quantity: line.quantity,
          ...(line.warehouseCode ? { warehouseCode: line.warehouseCode } : {}),
          ...(line.neededOn ? { neededOn: line.neededOn } : {}),
        }))
      : [emptyLine()],
  );
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string>();
  const [showErrors, setShowErrors] = useState(false);

  const usable = useMemo(() => materials.filter((item) => item.kind !== 'SERVICE' && item.isActive), [materials]);
  const materialByCode = useMemo(() => new Map(materials.map((item) => [item.code, item])), [materials]);
  const materialOptions = useMemo(
    () => usable.map((item) => ({ value: item.code, label: `${item.code} - ${item.name}`, description: item.unit })),
    [usable],
  );
  const warehouseOptions = useMemo(
    () => warehouses.filter((item) => item.isActive).map((item) => ({ value: item.code, label: `${item.code} - ${item.name}` })),
    [warehouses],
  );
  const usableCodes = useMemo(() => new Set(usable.map((item) => item.code)), [usable]);
  const errors = showErrors ? validateProposalDraft(lines, usableCodes) : [];
  const totalQuantity = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);

  const patchLine = (key: string, next: Partial<ProposalDraftLine>) =>
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...next } : line)));

  const submit = async (andSend = false) => {
    setShowErrors(true);
    if (validateProposalDraft(lines, usableCodes).length > 0) return;
    setBusy(true);
    setServerError(undefined);
    try {
      const body: CreateWarehouseMaterialProposalLine[] = lines
        .filter((line) => line.materialCode)
        .map((line) => {
          const warehouse = warehouseCode || line.warehouseCode;
          const needed = neededOn || line.neededOn;
          return { materialCode: line.materialCode, quantity: line.quantity, ...(warehouse ? { warehouseCode: warehouse } : {}), ...(needed ? { neededOn: needed } : {}) };
        });
      const content = { ...(note.trim() ? { note: note.trim() } : {}), lines: body };
      let saved = proposal ? await updateMaterialProposal(proposal.id, content) : await createMaterialProposal(content);
      if (proposal && andSend) saved = await submitMaterialProposal(proposal.id);
      onCreated(saved);
      onClose();
    } catch (cause) {
      setServerError(errorMessage(cause, editing ? 'Không lưu được đề xuất vật tư.' : 'Không tạo được đề xuất vật tư.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet onEscape={busy ? undefined : onClose} onBackdropClick={busy ? undefined : onClose}>
      <SheetContent className="max-w-[min(960px,96vw)]" aria-label={proposal ? `Sửa đề xuất vật tư ${proposal.code}` : 'Lập đề xuất vật tư'}>
        <SheetHeader>
          <SheetTitle>
            {proposal ? `Sửa đề xuất vật tư ${proposal.code}` : 'Lập đề xuất vật tư'}
            <span className="ml-2 font-normal text-slate-500">{proposal ? 'Bị từ chối' : 'Tự lập'}</span>
          </SheetTitle>
          <DialogCloseButton onClick={onClose} disabled={busy} />
        </SheetHeader>
        <SheetBody className="flex flex-col gap-3 bg-slate-50">
          <FormSection title="Thông tin chính">
            <FormGrid>
              <ReadonlyField label="Loại phiếu">Đề xuất vật tư</ReadonlyField>
              <FormField label="Kho cần hàng">
                <SearchableSelect options={warehouseOptions} value={warehouseCode} height={36} placeholder="Chọn kho (không bắt buộc)" onChange={setWarehouseCode} />
              </FormField>
              <FormField label="Cần trước ngày">
                <Input className="font-normal" type="date" min={todayIso()} value={neededOn} onChange={(event) => setNeededOn(event.target.value)} />
              </FormField>
              <ReadonlyField label="Nguồn">{proposal?.sourceType === 'inventory_issue_request' ? 'Phiếu yêu cầu xuất' : 'Thủ kho tự lập'}</ReadonlyField>
              <ReadonlyField label="Người lập">{creatorName ?? 'Bạn'}</ReadonlyField>
              <ReadonlyField label="Trạng thái">{proposal ? 'Bị từ chối, đang sửa' : 'Mới, chưa lưu'}</ReadonlyField>
            </FormGrid>
            <p className="m-0 text-sm text-slate-500">
              Đề xuất từ đơn bán do Bán hàng tự sinh nên không lập ở đây. Đề xuất tự lập đi qua bước duyệt theo cài đặt đề xuất trong Cài đặt.
            </p>
          </FormSection>

          <FormSection
            title="Vật tư"
            actions={
              <Button type="button" variant="outline" onClick={() => setLines((current) => [...current, emptyLine()])}>
                <Plus size={15} /> Thêm dòng
              </Button>
            }
          >
            <EntryTable aria-label="Dòng vật tư đề xuất" columns={COLUMNS}>
              {lines.map((line, index) => (
                <EntryRow key={line.key}>
                  <EntryCell align="center" className="tabular-nums text-slate-500">{index + 1}</EntryCell>
                  <EntryCell>
                    <SearchableSelect options={materialOptions} value={line.materialCode} height={32} placeholder="Chọn vật tư" onChange={(code) => patchLine(line.key, { materialCode: code })} />
                  </EntryCell>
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
                  <EntryCell align="center">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="text-slate-400 hover:bg-red-50 hover:text-red-700"
                      aria-label="Xoá dòng"
                      title="Xoá dòng"
                      disabled={lines.length <= 1}
                      onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}
                    >
                      <Trash2 size={15} />
                    </Button>
                  </EntryCell>
                </EntryRow>
              ))}
            </EntryTable>
          </FormSection>

          <FormSection title="Ghi chú">
            <Input className="font-normal" aria-label="Lý do đề xuất" placeholder="Lý do hoặc diễn giải cho đề xuất" value={note} onChange={(event) => setNote(event.target.value)} />
          </FormSection>

          <FormAlert messages={[...(serverError ? [serverError] : []), ...errors]} />
        </SheetBody>
        <SheetFooter className="[&>div]:w-full">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm tabular-nums text-slate-500">
              {lines.length} dòng · tổng số lượng {formatNumber(totalQuantity)}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                Hủy
              </Button>
              {editing ? (
                <>
                  <Button type="button" variant="outline" onClick={() => void submit(false)} disabled={busy}>
                    Lưu
                  </Button>
                  <Button type="button" onClick={() => void submit(true)} disabled={busy}>
                    Lưu và gửi duyệt
                  </Button>
                </>
              ) : (
                <Button type="button" onClick={() => void submit()} disabled={busy}>
                  Tạo đề xuất
                </Button>
              )}
            </div>
          </div>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
