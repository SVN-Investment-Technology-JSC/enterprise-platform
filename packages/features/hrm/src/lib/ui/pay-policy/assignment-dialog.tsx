'use client';
import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  HRM_PAY_POLICY_PRIORITY_NOTE,
  HRM_PAY_POLICY_SCOPE_LABELS,
  HRM_PAY_POLICY_SCOPE_TYPES,
  type HrmPayItem,
  type HrmPayItemCategory,
  type HrmPayPolicy,
  type HrmPayPolicyAssignment,
  type HrmPayPolicyScopeOptions,
  type HrmPayPolicyScopeType,
  type HrmPayrollEmployeeGroup,
} from '@enterprise-platform/contracts-hrm';
import { SearchableSelect, type SearchableSelectOption } from '@enterprise-platform/shared-ui';
import { payPolicyApi } from '../../hrm-pay-policy-api';
import { draftErrors, firstOfNextMonth, lineToPayload, type LineDraft } from '../../pay-policy-form';
import { Button } from '../button';
import { DatePickerInput } from '../date-picker-input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../dialog';
import { Input } from '../input';
import { InfoNote } from '../settings-kit';
import { toast } from '../toast';
import { useCloseGuard } from '../use-close-guard';
import { PayLinesEditor } from './pay-lines-editor';

/** Lựa chọn đối tượng theo mức áp dụng. */
export function scopeTargetOptions(
  scopeType: HrmPayPolicyScopeType,
  options: HrmPayPolicyScopeOptions | null,
  groups: readonly HrmPayrollEmployeeGroup[],
): SearchableSelectOption[] {
  switch (scopeType) {
    case 'GROUP':
      return groups.filter((g) => g.status === 'ACTIVE').map((g) => ({ value: g.id, label: g.name, description: `${g.members.length} thành viên` }));
    case 'UNIT':
      return (options?.units ?? []).map((u) => ({ value: u.id, label: u.name, description: u.parentName ?? undefined }));
    case 'POSITION':
      return (options?.positions ?? []).map((p) => ({ value: p.id, label: p.name, description: p.unitName ?? undefined }));
    case 'EMPLOYEE':
      return (options?.employees ?? []).map((e) => ({
        value: e.id,
        label: e.name,
        description: [e.code, e.unitName].filter(Boolean).join(' · ') || undefined,
      }));
    default:
      return [];
  }
}

/**
 * Áp dụng chính sách cho ai: chọn đối tượng, chọn chính sách, nhập ngày từ, đến.
 * `exception`: ngoại lệ cho một nhân viên, tạo nhanh một chính sách riêng chỉ gồm các khoản cần ghi đè rồi áp cho người đó.
 */
export function AssignmentDialog({
  assignment,
  exception = false,
  policies,
  items,
  groups,
  scopeOptions,
  onClose,
  onSaved,
  onItemCreated,
}: {
  assignment: HrmPayPolicyAssignment | null;
  exception?: boolean;
  policies: readonly HrmPayPolicy[];
  items: readonly HrmPayItem[];
  groups: readonly HrmPayrollEmployeeGroup[];
  scopeOptions: HrmPayPolicyScopeOptions | null;
  onClose: () => void;
  onSaved: () => void;
  onItemCreated: (item: HrmPayItem) => void;
}) {
  const initial = {
    scopeType: (assignment?.scopeType ?? (exception ? 'EMPLOYEE' : 'COMPANY')) as HrmPayPolicyScopeType,
    scopeRef: assignment?.scopeRef ?? '',
    policyId: assignment?.policyId ?? '',
    effectiveFrom: assignment?.effectiveFrom ?? firstOfNextMonth(),
    effectiveTo: assignment?.effectiveTo ?? '',
    note: assignment?.note ?? '',
  };
  const [form, setForm] = useState(initial);
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [localItems, setLocalItems] = useState<HrmPayItem[]>([...items]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(form) !== JSON.stringify(initial) || lines.length > 0;
  const guard = useCloseGuard({ dirty, busy: saving, onClose });
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));
  const targets = scopeTargetOptions(form.scopeType, scopeOptions, groups);
  const employeeName = targets.find((t) => t.value === form.scopeRef)?.label ?? '';

  async function submit() {
    if (form.scopeType !== 'COMPANY' && !form.scopeRef) return setError(`Chọn ${HRM_PAY_POLICY_SCOPE_LABELS[form.scopeType].toLowerCase()}`);
    if (!form.effectiveFrom) return setError('Chọn ngày bắt đầu');
    if (form.effectiveTo && form.effectiveTo < form.effectiveFrom) return setError('Ngày kết thúc phải từ ngày bắt đầu trở về sau');
    if (exception) {
      if (!lines.length) return setError('Thêm ít nhất một khoản cần ghi đè cho nhân viên này');
      const problems = draftErrors(lines, localItems);
      if (problems.length) return setError(problems.join('; '));
    } else if (!form.policyId) return setError('Chọn chính sách');
    setSaving(true);
    setError('');
    try {
      const dates = { effectiveFrom: form.effectiveFrom, effectiveTo: form.effectiveTo || null, note: form.note.trim() || null };
      if (assignment) await payPolicyApi.updateAssignment(assignment.id, { policyId: form.policyId, ...dates });
      else {
        const policyId = exception
          ? (
              await payPolicyApi.createPolicy({
                name: `Riêng: ${employeeName}`,
                description: 'Ngoại lệ cho một nhân viên; chỉ gồm các khoản ghi đè chính sách chung.',
                effectiveFrom: form.effectiveFrom,
                lines: lines.map(lineToPayload),
              })
            ).id
          : form.policyId;
        await payPolicyApi.assign({
          policyId,
          scopeType: form.scopeType,
          scopeRef: form.scopeType === 'COMPANY' ? null : form.scopeRef,
          ...dates,
        });
      }
      toast.success(exception ? 'Đã tạo ngoại lệ cho nhân viên' : 'Đã lưu phân công chính sách');
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lưu được phân công');
    } finally {
      setSaving(false);
    }
  }

  const createItem = async (name: string, category: HrmPayItemCategory) => {
    const created = await payPolicyApi.createItem({ name, category });
    setLocalItems((prev) => [...prev, created]);
    onItemCreated(created);
    return created;
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : guard.requestClose())}>
      <DialogContent className={`max-h-[92dvh] ${exception ? 'max-w-5xl' : 'max-w-xl'} space-y-4 overflow-y-auto bg-white p-5 @container sm:p-6`}>
        <DialogHeader>
          <DialogTitle>{exception ? 'Ngoại lệ cho một nhân viên' : assignment ? 'Sửa phân công' : 'Áp dụng chính sách'}</DialogTitle>
          <DialogDescription>
            {exception
              ? 'Chỉ khai các khoản khác với chính sách chung; các khoản còn lại vẫn lấy theo chức vụ, phòng ban, nhóm hoặc toàn công ty. Chọn "Không áp dụng" để bỏ một khoản.'
              : HRM_PAY_POLICY_PRIORITY_NOTE}
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-3 text-[14px] @md:grid-cols-2">
          {!exception ? (
            <div>
              <span className="mb-1 block font-semibold text-slate-700">1. Áp dụng cho *</span>
              <SearchableSelect
                height={40}
                value={form.scopeType}
                clearable={false}
                disabled={Boolean(assignment)}
                options={[...HRM_PAY_POLICY_SCOPE_TYPES].reverse().map((s) => ({ value: s, label: HRM_PAY_POLICY_SCOPE_LABELS[s] }))}
                onChange={(v) => setForm((f) => ({ ...f, scopeType: (v || 'COMPANY') as HrmPayPolicyScopeType, scopeRef: '' }))}
              />
            </div>
          ) : null}
          {form.scopeType !== 'COMPANY' ? (
            <div className={exception ? '@md:col-span-2' : ''}>
              <span className="mb-1 block font-semibold text-slate-700">
                {exception ? '1. ' : ''}
                {HRM_PAY_POLICY_SCOPE_LABELS[form.scopeType]} *
              </span>
              <SearchableSelect
                height={40}
                value={form.scopeRef}
                clearable={false}
                disabled={Boolean(assignment)}
                placeholder={`Chọn ${HRM_PAY_POLICY_SCOPE_LABELS[form.scopeType].toLowerCase()}...`}
                emptyText="Không tìm thấy"
                options={targets}
                onChange={(v) => set('scopeRef', v)}
              />
            </div>
          ) : null}
          {!exception ? (
            <div className="@md:col-span-2">
              <span className="mb-1 block font-semibold text-slate-700">2. Chính sách *</span>
              <SearchableSelect
                height={40}
                value={form.policyId}
                clearable={false}
                placeholder="Chọn chính sách..."
                options={policies
                  .filter((p) => p.status === 'ACTIVE' || p.id === form.policyId)
                  .map((p) => ({ value: p.id, label: p.name, description: `${p.itemCount} khoản` }))}
                onChange={(v) => set('policyId', v)}
              />
            </div>
          ) : null}
          <div>
            <span className="mb-1 block font-semibold text-slate-700">{exception ? '2' : '3'}. Từ ngày *</span>
            <DatePickerInput aria-label="Từ ngày" height={40} value={form.effectiveFrom} onChange={(v: string) => set('effectiveFrom', v)} />
          </div>
          <div>
            <span className="mb-1 block font-semibold text-slate-700">Đến ngày</span>
            <DatePickerInput
              aria-label="Đến ngày"
              height={40}
              allowClear
              placeholder="Không thời hạn"
              value={form.effectiveTo}
              onChange={(v: string) => set('effectiveTo', v)}
            />
          </div>
          <label className="block font-semibold text-slate-700 @md:col-span-2">
            Ghi chú
            <Input
              value={form.note}
              onChange={(e) => set('note', e.target.value)}
              placeholder="Không bắt buộc, ví dụ số quyết định"
              className="mt-1 h-10 text-[14px]"
            />
          </label>
        </div>

        {exception ? (
          <div className="space-y-2">
            <p className="text-[14px] font-semibold text-slate-700">3. Khoản ghi đè</p>
            <PayLinesEditor lines={lines} items={localItems} onChange={setLines} onCreateItem={createItem} />
          </div>
        ) : null}

        {error ? (
          <InfoNote tone="red" role="alert">
            {error}
          </InfoNote>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
          <Button size="sm" variant="outline" className="h-9 text-[14px]" onClick={guard.requestClose} disabled={saving}>
            Huỷ
          </Button>
          <Button
            size="sm"
            className="h-9 bg-blue-600 text-[14px] font-semibold text-white hover:bg-blue-700"
            disabled={saving}
            onClick={() => void submit()}
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : exception ? 'Tạo ngoại lệ' : 'Lưu phân công'}
          </Button>
        </div>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}
