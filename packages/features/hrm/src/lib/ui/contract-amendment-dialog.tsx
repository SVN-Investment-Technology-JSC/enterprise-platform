'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  HRM_AMENDMENT_CHANGE_KINDS,
  HRM_AMENDMENT_CHANGE_LABELS,
  HRM_CONTRACT_TYPE_LABELS,
  type HrmContractAmendmentContext,
  type HrmEmploymentContract,
} from '@enterprise-platform/contracts-hrm';
import { SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { Undo2, X } from 'lucide-react';
import { hrmFetch } from '../hrm-api';
import {
  type AmendmentFormState,
  amendmentToForm,
  buildAmendmentPayload,
  emptyAmendmentForm,
  toggleKind,
  validateAmendmentForm,
} from '../contract-amendment-form';
import { Button } from './button';
import { DatePickerInput } from './date-picker-input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { Input } from './input';
import { useCloseGuard } from './use-close-guard';

/** Giá trị đại diện cho "Giữ nguyên" (ô chọn không nhận chuỗi rỗng làm lựa chọn). */
const KEEP_CONTRACT_TYPE = '__KEEP__';

const inputCls = 'h-9';
const money = (v: number | null | undefined) => (v == null ? '----' : `${Number(v).toLocaleString('vi-VN')} đ`);

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-[13px]">
      <span className="font-semibold text-slate-700">{label}</span>
      {children}
    </label>
  );
}

/**
 * Lập / sửa phụ lục hợp đồng. Chọn "Thay đổi gì" rồi chỉ nhập phần đó; "Lưu nháp" để ký sau, "Ký phụ lục" để thay đổi có hiệu
 * lực (lương, phụ cấp từ ngày hiệu lực; thời hạn của hợp đồng gốc). Bấm ra ngoài là đóng (hỏi lại nếu đã nhập).
 */
export function ContractAmendmentDialog({
  parent,
  draft,
  today,
  onClose,
  onSubmit,
}: {
  parent: HrmEmploymentContract;
  /** Có: sửa phụ lục nháp này. */
  draft?: HrmEmploymentContract;
  today: string;
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>, sign: boolean) => Promise<void>;
}) {
  const initial = useMemo(() => (draft ? amendmentToForm(draft) : emptyAmendmentForm(today)), [draft, today]);
  const [form, setForm] = useState<AmendmentFormState>(initial);
  const [ctx, setCtx] = useState<HrmContractAmendmentContext | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const patch = (p: Partial<AmendmentFormState>) => setForm((f) => ({ ...f, ...p }));

  useEffect(() => {
    let alive = true;
    hrmFetch<{ data: HrmContractAmendmentContext }>(`/contracts/${parent.id}/amendment-context`)
      .then((r) => alive && setCtx(r.data))
      .catch(() => alive && setCtx(null));
    return () => {
      alive = false;
    };
  }, [parent.id]);

  const guard = useCloseGuard({ dirty: JSON.stringify(form) !== JSON.stringify(initial), busy, onClose });
  const current = ctx?.allowances ?? [];
  const canSalary = ctx?.canSetSalary ?? false;
  const kinds = HRM_AMENDMENT_CHANGE_KINDS.filter((k) => k !== 'SALARY' || canSalary || form.kinds.includes('SALARY'));

  async function submit(sign: boolean) {
    const found = validateAmendmentForm(form, {
      currentAllowances: current,
      parentEffectiveTo: parent.effectiveTo ?? null,
      parentType: parent.contractType,
    });
    setErrors(found);
    if (found.length) return;
    setBusy(true);
    try {
      await onSubmit(buildAmendmentPayload(form, current) as unknown as Record<string, unknown>, sign);
      onClose();
    } catch (e) {
      setErrors([e instanceof Error ? e.message : 'Không lưu được phụ lục']);
    } finally {
      setBusy(false);
    }
  }

  return (
    // Bấm nền: đóng ngay nếu chưa nhập gì, đã nhập thì hỏi lại.
    <Dialog open onOpenChange={(open) => !open && guard.requestClose()}>
      <DialogContent className="max-w-3xl max-h-[92vh] p-0">
        <DialogHeader className="shrink-0 border-b border-slate-200 p-4">
          <DialogTitle className="text-base font-bold">
            {draft ? `Sửa phụ lục ${draft.contractCode}` : `Lập phụ lục · ${parent.contractCode}`}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4 overflow-y-auto p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Số phụ lục">
              <Input
                className={inputCls}
                value={form.contractCode}
                placeholder={ctx?.suggestedCode ? `Tự sinh: ${ctx.suggestedCode}` : 'Để trống để tự sinh'}
                onChange={(e) => patch({ contractCode: e.target.value })}
              />
            </Field>
            <Field label="Ngày ký">
              <DatePickerInput height={36} value={form.signDate} onChange={(v) => patch({ signDate: v })} />
            </Field>
            <Field label="Hiệu lực từ">
              <DatePickerInput height={36} value={form.effectiveFrom} onChange={(v) => patch({ effectiveFrom: v })} />
            </Field>
          </div>

          <div className="space-y-2">
            <span className="text-[13px] font-semibold text-slate-700">Thay đổi gì?</span>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Thay đổi gì">
              {kinds.map((k) => {
                const on = form.kinds.includes(k);
                return (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setForm((f) => toggleKind(f, k))}
                    className={`rounded-full border px-3 py-1 text-[13px] font-semibold ${
                      on ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {HRM_AMENDMENT_CHANGE_LABELS[k]}
                  </button>
                );
              })}
            </div>
          </div>

          {form.kinds.includes('SALARY') && (
            <section className="space-y-3 rounded-lg border border-slate-200 p-3" aria-label="Lương, phụ cấp">
              <Field label={`Lương mới (đ)${ctx?.seesSalary ? ` · đang ${money(ctx.baseSalary)}` : ''}`}>
                <VnNumberInput
                  aria-label="Lương mới"
                  className="h-9 w-full rounded-md border border-slate-200 px-2.5 text-sm"
                  maxDecimals={0}
                  value={form.baseSalary}
                  placeholder="Để trống nếu giữ nguyên"
                  onChange={(v: string) => patch({ baseSalary: v })}
                />
              </Field>
              <AllowanceRows
                current={current}
                items={ctx?.allowanceItems ?? []}
                edits={form.allowanceEdits}
                onEdit={(id, next) =>
                  setForm((f) => {
                    const edits = { ...f.allowanceEdits };
                    if (next) edits[id] = { amount: next.amount ?? edits[id]?.amount ?? '', remove: next.remove ?? false };
                    else delete edits[id];
                    return { ...f, allowanceEdits: edits };
                  })
                }
              />
              <p className="text-[12px] text-slate-500">Khi ký, mức mới là cơ sở tính lương từ ngày hiệu lực; các kỳ trước giữ nguyên.</p>
            </section>
          )}

          {form.kinds.includes('POSITION') && (
            <section className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-2" aria-label="Vị trí">
              <Field label="Chức danh">
                <Input className={inputCls} value={form.positionName} onChange={(e) => patch({ positionName: e.target.value })} />
              </Field>
              <Field label="Đơn vị">
                <Input className={inputCls} value={form.unitName} onChange={(e) => patch({ unitName: e.target.value })} />
              </Field>
              <Field label="Nơi làm việc">
                <Input className={inputCls} value={form.workplace} onChange={(e) => patch({ workplace: e.target.value })} />
              </Field>
              <Field label="Hình thức làm việc">
                <Input className={inputCls} value={form.workForm} placeholder="Toàn thời gian, bán thời gian…" onChange={(e) => patch({ workForm: e.target.value })} />
              </Field>
              <Field label="Thời giờ làm việc">
                <Input className={inputCls} value={form.workingHours} placeholder="08:00–17:00, T2–T6" onChange={(e) => patch({ workingHours: e.target.value })} />
              </Field>
            </section>
          )}

          {form.kinds.includes('TERM') && (
            <section className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-2" aria-label="Thời hạn">
              <Field label={`Loại hợp đồng · đang ${HRM_CONTRACT_TYPE_LABELS[parent.contractType] ?? parent.contractType}`}>
                <SearchableSelect
                  searchInDropdown
                  hideDropdownSearch
                  height={36}
                  options={[
                    { value: KEEP_CONTRACT_TYPE, label: 'Giữ nguyên' },
                    ...['PROBATION', 'DEFINITE', 'INDEFINITE']
                      .filter((t) => t !== parent.contractType)
                      .map((t) => ({ value: t, label: HRM_CONTRACT_TYPE_LABELS[t] ?? t })),
                  ]}
                  value={form.contractType || KEEP_CONTRACT_TYPE}
                  onChange={(value) => {
                    const next = value === KEEP_CONTRACT_TYPE ? '' : value;
                    patch({ contractType: next, ...(next === 'INDEFINITE' ? { effectiveTo: '' } : {}) });
                  }}
                />
              </Field>
              {form.contractType !== 'INDEFINITE' && (
                <Field label={`Hết hạn mới · đang ${parent.effectiveTo ? parent.effectiveTo.slice(0, 10).split('-').reverse().join('/') : 'không thời hạn'}`}>
                  <DatePickerInput height={36} value={form.effectiveTo} onChange={(v) => patch({ effectiveTo: v })} />
                </Field>
              )}
            </section>
          )}

          {form.kinds.includes('OTHER') && (
            <Field label="Điều khoản thay đổi">
              <textarea
                className="h-20 rounded-md border border-slate-200 px-2.5 py-2 text-sm"
                value={form.otherTerms}
                onChange={(e) => patch({ otherTerms: e.target.value })}
              />
            </Field>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Lý do (tuỳ chọn)">
              <Input className={inputCls} value={form.reason} onChange={(e) => patch({ reason: e.target.value })} />
            </Field>
            <Field label="Chứng từ (đường dẫn, tuỳ chọn)">
              <Input className={inputCls} value={form.fileUrl} onChange={(e) => patch({ fileUrl: e.target.value })} />
            </Field>
          </div>

          {errors.length > 0 && (
            <ul className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-700" role="alert">
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-slate-200 p-3">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => guard.requestClose()}>
            Huỷ
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void submit(false)}>
            Lưu nháp
          </Button>
          <Button size="sm" className="bg-blue-700 text-white hover:bg-blue-800" disabled={busy} onClick={() => void submit(true)}>
            Ký phụ lục
          </Button>
        </div>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}

/** Phụ cấp: các khoản đang có với mức hiện tại; chỉ nhập mức mới ở dòng cần đổi, bấm X để bỏ; thêm khoản chưa có. */
function AllowanceRows({
  current,
  items,
  edits,
  onEdit,
}: {
  current: readonly { payItemId: string; name: string; amount: number | null }[];
  items: readonly { id: string; name: string }[];
  edits: AmendmentFormState['allowanceEdits'];
  onEdit: (payItemId: string, next: { amount?: string; remove?: boolean } | null) => void;
}) {
  const added = Object.keys(edits).filter((id) => !current.some((a) => a.payItemId === id));
  const rows = [
    ...current.map((a) => ({ id: a.payItemId, name: a.name, amount: a.amount })),
    ...added.map((id) => ({ id, name: items.find((i) => i.id === id)?.name ?? 'Khoản phụ cấp', amount: null as number | null })),
  ];
  const addOptions = items.filter((i) => !rows.some((r) => r.id === i.id)).map((i) => ({ value: i.id, label: i.name }));
  return (
    <div className="space-y-2" aria-label="Phụ cấp">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold text-slate-700">Phụ cấp</span>
        {addOptions.length > 0 && (
          <div className="w-56">
            <SearchableSelect
              height={32}
              options={addOptions}
              value=""
              placeholder="Thêm khoản phụ cấp"
              onChange={(v: string) => v && onEdit(v, { amount: '' })}
            />
          </div>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="text-[12px] text-slate-500">Chưa có phụ cấp.</p>
      ) : (
        <table className="w-full table-fixed text-left text-[13px]">
          <thead className="text-[12px] text-slate-500">
            <tr>
              <th className="py-1 pr-2">Khoản</th>
              <th className="w-32 py-1 pr-2">Hiện tại</th>
              <th className="w-44 py-1 pr-2">Mức mới (đ)</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const edit = edits[row.id];
              const isNew = !current.some((a) => a.payItemId === row.id);
              return (
                <tr key={row.id} className={`border-t border-slate-100 ${edit?.remove ? 'text-slate-400 line-through' : ''}`}>
                  <td className="py-1 pr-2 font-semibold break-words">{row.name}</td>
                  <td className="py-1 pr-2">{isNew ? 'Chưa có' : money(row.amount)}</td>
                  <td className="py-1 pr-2">
                    {edit?.remove ? (
                      <span className="font-semibold text-red-600 no-underline">Bỏ khoản này</span>
                    ) : (
                      <VnNumberInput
                        aria-label={`Mức mới của ${row.name}`}
                        className="h-8 w-full rounded-md border border-slate-200 px-2 text-sm"
                        maxDecimals={0}
                        value={edit?.amount ?? ''}
                        placeholder={isNew ? 'Nhập số tiền' : 'Giữ nguyên'}
                        onChange={(v: string) => onEdit(row.id, { amount: v })}
                      />
                    )}
                  </td>
                  <td className="py-1 text-right">
                    {edit?.remove || (isNew && edit) ? (
                      <button
                        type="button"
                        aria-label={`Hoàn tác ${row.name}`}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        onClick={() => onEdit(row.id, null)}
                      >
                        {isNew ? <X className="size-4" /> : <Undo2 className="size-4" />}
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Bỏ ${row.name}`}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                        onClick={() => onEdit(row.id, { remove: true })}
                      >
                        <X className="size-4" />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
