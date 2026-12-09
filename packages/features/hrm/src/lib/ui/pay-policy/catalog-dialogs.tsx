'use client';
import { useState } from 'react';
import { ChevronDown, Loader2, Trash2 } from 'lucide-react';
import {
  HRM_PAY_ITEM_CATEGORIES,
  HRM_PAY_ITEM_CATEGORY_LABELS,
  type HrmPayItem,
  type HrmPayItemCategory,
  type HrmPayPolicyScopeOptions,
  type HrmPayrollEmployeeGroup,
} from '@enterprise-platform/contracts-hrm';
import { Popconfirm, SearchableSelect } from '@enterprise-platform/shared-ui';
import { payPolicyApi } from '../../hrm-pay-policy-api';
import { firstOfNextMonth, viDate } from '../../pay-policy-form';
import { Button } from '../button';
import { DatePickerInput } from '../date-picker-input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../dialog';
import { Input } from '../input';
import { InfoNote, SettingsSwitch } from '../settings-kit';
import { toast } from '../toast';
import { useCloseGuard } from '../use-close-guard';

const EARNING_LIKE = ['EARNING', 'ALLOWANCE', 'OVERTIME'];

/** Tạo hoặc sửa một khoản lương: tên, loại; chịu thuế, đóng bảo hiểm và ngừng dùng nằm trong "Nâng cao". */
export function PayItemDialog({
  item,
  onClose,
  onSaved,
}: {
  item: HrmPayItem | null;
  onClose: () => void;
  onSaved: (item: HrmPayItem) => void;
}) {
  const initial = {
    name: item?.name ?? '',
    category: (item?.category ?? 'ALLOWANCE') as HrmPayItemCategory,
    taxable: item?.taxable ?? true,
    insurable: item?.insurable ?? false,
    active: item?.status !== 'INACTIVE',
  };
  const [form, setForm] = useState(initial);
  const [advanced, setAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const guard = useCloseGuard({ dirty: JSON.stringify(form) !== JSON.stringify(initial), busy: saving, onClose });

  async function submit() {
    if (!form.name.trim()) return setError('Nhập tên khoản');
    setSaving(true);
    setError('');
    try {
      const saved = item
        ? await payPolicyApi.updateItem(item.id, {
            name: form.name.trim(),
            taxable: form.taxable,
            insurable: form.insurable,
            status: form.active ? 'ACTIVE' : 'INACTIVE',
          })
        : await payPolicyApi.createItem({
            name: form.name.trim(),
            category: form.category,
            taxable: form.taxable,
            insurable: form.insurable,
          });
      toast.success('Đã lưu khoản lương');
      onSaved(saved);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lưu được khoản lương');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : guard.requestClose())}>
      <DialogContent className="max-w-md space-y-4 bg-white p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle>{item ? 'Sửa khoản lương' : 'Thêm khoản lương'}</DialogTitle>
          <DialogDescription>Khoản là tên một dòng trên phiếu lương; cách tính chọn trong từng chính sách.</DialogDescription>
        </DialogHeader>
        <label className="block text-[14px] font-semibold text-slate-700">
          Tên khoản *
          <Input
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            placeholder="Ví dụ: Phụ cấp xăng xe"
            className="mt-1 h-10 text-[14px]"
          />
        </label>
        <div className="text-[14px]">
          <span className="mb-1 block font-semibold text-slate-700">Loại *</span>
          <SearchableSelect
            height={40}
            value={form.category}
            clearable={false}
            disabled={Boolean(item)}
            options={HRM_PAY_ITEM_CATEGORIES.map((c) => ({ value: c, label: HRM_PAY_ITEM_CATEGORY_LABELS[c] }))}
            onChange={(v) => {
              const category = (v || 'ALLOWANCE') as HrmPayItemCategory;
              setForm((f) => ({ ...f, category, taxable: EARNING_LIKE.includes(category) }));
            }}
          />
          {item ? <span className="mt-1 block text-[12px] text-slate-400">Không đổi loại của khoản đã tạo.</span> : null}
        </div>
        <div className="rounded-lg border border-slate-200">
          <button
            type="button"
            aria-expanded={advanced}
            onClick={() => setAdvanced((v) => !v)}
            className="flex w-full items-center justify-between px-3 py-2 text-left text-[13px] font-semibold text-slate-600 hover:bg-slate-50"
          >
            <span>Nâng cao</span>
            <ChevronDown aria-hidden="true" className={`size-4 transition-transform ${advanced ? 'rotate-180' : ''}`} />
          </button>
          {advanced ? (
            <div className="space-y-2 border-t border-slate-200 p-3 text-[13px] text-slate-700">
              <span className="flex items-center gap-2">
                <SettingsSwitch label="Chịu thuế TNCN" checked={form.taxable} onChange={(v) => setForm((f) => ({ ...f, taxable: v }))} />
                Chịu thuế TNCN
              </span>
              <span className="flex items-center gap-2">
                <SettingsSwitch label="Đóng bảo hiểm" checked={form.insurable} onChange={(v) => setForm((f) => ({ ...f, insurable: v }))} />
                Đóng bảo hiểm
              </span>
              {item ? (
                <span className="flex items-center gap-2">
                  <SettingsSwitch label="Đang dùng" checked={form.active} onChange={(v) => setForm((f) => ({ ...f, active: v }))} />
                  {form.active ? 'Đang dùng' : 'Ngừng dùng (ẩn khỏi danh sách chọn)'}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        {error ? (
          <InfoNote tone="red" role="alert">
            {error}
          </InfoNote>
        ) : null}
        <div className="flex justify-end gap-2 border-t pt-3">
          <Button size="sm" variant="outline" className="h-9" onClick={guard.requestClose} disabled={saving}>
            Huỷ
          </Button>
          <Button size="sm" className="h-9 bg-blue-600 font-semibold text-white hover:bg-blue-700" disabled={saving} onClick={() => void submit()}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : 'Lưu'}
          </Button>
        </div>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}

/** Nhóm nhân viên: tên, mô tả và thành viên theo thời gian (thêm, kết thúc, bỏ). */
export function GroupDialog({
  group,
  canManage,
  scopeOptions,
  onClose,
  onSaved,
}: {
  group: HrmPayrollEmployeeGroup | null;
  canManage: boolean;
  scopeOptions: HrmPayPolicyScopeOptions | null;
  onClose: () => void;
  onSaved: (group: HrmPayrollEmployeeGroup) => void;
}) {
  const [current, setCurrent] = useState(group);
  const [name, setName] = useState(group?.name ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [member, setMember] = useState({ employeeId: '', effectiveFrom: firstOfNextMonth(), effectiveTo: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty = canManage && (name !== (group?.name ?? '') || description !== (group?.description ?? '') || Boolean(member.employeeId));
  const guard = useCloseGuard({ dirty, busy, onClose });
  const run = async (work: () => Promise<HrmPayrollEmployeeGroup>, message: string) => {
    setBusy(true);
    setError('');
    try {
      const saved = await work();
      setCurrent(saved);
      onSaved(saved);
      toast.success(message);
      return saved;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lưu được nhóm');
      return null;
    } finally {
      setBusy(false);
    }
  };
  const employeeOptions = (scopeOptions?.employees ?? []).map((e) => ({
    value: e.id,
    label: e.name,
    description: [e.code, e.unitName].filter(Boolean).join(' · ') || undefined,
  }));

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : guard.requestClose())}>
      <DialogContent className="max-h-[92dvh] max-w-2xl space-y-4 overflow-y-auto bg-white p-5 @container sm:p-6">
        <DialogHeader>
          <DialogTitle>{current ? current.name : 'Thêm nhóm nhân viên'}</DialogTitle>
          <DialogDescription>Nhóm dùng để áp chính sách cho một tập người không theo phòng ban, ví dụ lái xe, ca đêm.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 text-[14px] @md:grid-cols-2">
          <label className="block font-semibold text-slate-700">
            Tên nhóm *
            <Input value={name} disabled={!canManage} onChange={(e) => setName(e.target.value)} className="mt-1 h-10 text-[14px]" />
          </label>
          <label className="block font-semibold text-slate-700">
            Mô tả
            <Input value={description} disabled={!canManage} onChange={(e) => setDescription(e.target.value)} className="mt-1 h-10 text-[14px]" />
          </label>
        </div>
        {canManage ? (
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="outline"
              className="h-9"
              disabled={busy || !name.trim()}
              onClick={() =>
                void run(
                  () =>
                    current
                      ? payPolicyApi.updateGroup(current.id, { name: name.trim(), description: description.trim() || null })
                      : payPolicyApi.createGroup({ name: name.trim(), description: description.trim() || null }),
                  current ? 'Đã lưu nhóm' : 'Đã tạo nhóm; thêm thành viên bên dưới',
                )
              }
            >
              {current ? 'Lưu tên, mô tả' : 'Tạo nhóm'}
            </Button>
          </div>
        ) : null}

        {current ? (
          <div className="space-y-2">
            <p className="text-[14px] font-bold text-slate-800">Thành viên ({current.members.length})</p>
            {current.members.length === 0 ? <p className="text-[13px] text-slate-500">Chưa có thành viên.</p> : null}
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {current.members.map((m) => (
                <li key={`${m.employeeId}-${m.effectiveFrom}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[13px]">
                  <span>
                    <span className="font-semibold text-slate-800">{m.fullName ?? 'Nhân viên'}</span>
                    <span className="ml-2 text-slate-500">
                      {viDate(m.effectiveFrom)} → {viDate(m.effectiveTo)}
                    </span>
                  </span>
                  {canManage ? (
                    <span className="flex items-center gap-1.5">
                      {m.effectiveTo === null ? (
                        <Popconfirm
                          title="Kết thúc từ hôm nay?"
                          description="Người này rời nhóm từ ngày mai; các tháng trước giữ nguyên."
                          okText="Kết thúc"
                          onConfirm={() =>
                            void run(
                              () =>
                                payPolicyApi.updateMember(current.id, {
                                  employeeId: m.employeeId,
                                  effectiveFrom: m.effectiveFrom,
                                  effectiveTo: new Date().toLocaleDateString('en-CA'),
                                }),
                              'Đã kết thúc thành viên',
                            )
                          }
                        >
                          <Button size="sm" variant="outline" className="h-7 text-[12px]" disabled={busy}>
                            Kết thúc
                          </Button>
                        </Popconfirm>
                      ) : null}
                      <Popconfirm
                        title="Bỏ khỏi nhóm?"
                        description="Xoá lần là thành viên này. Bị chặn nếu đã dùng cho kỳ lương đã chốt."
                        okText="Bỏ"
                        okType="danger"
                        onConfirm={() =>
                          void run(() => payPolicyApi.removeMember(current.id, m.employeeId, m.effectiveFrom), 'Đã bỏ khỏi nhóm')
                        }
                      >
                        <button type="button" aria-label={`Bỏ ${m.fullName ?? ''} khỏi nhóm`} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600">
                          <Trash2 className="size-4" />
                        </button>
                      </Popconfirm>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            {canManage ? (
              <div className="grid grid-cols-1 items-end gap-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-[13px] @lg:grid-cols-[1.6fr_1fr_1fr_auto]">
                <div>
                  <span className="mb-1 block font-semibold text-slate-700">Thêm nhân viên</span>
                  <SearchableSelect
                    height={36}
                    value={member.employeeId}
                    placeholder="Chọn nhân viên..."
                    options={employeeOptions}
                    onChange={(v) => setMember((m) => ({ ...m, employeeId: v }))}
                  />
                </div>
                <div>
                  <span className="mb-1 block font-semibold text-slate-700">Từ ngày</span>
                  <DatePickerInput aria-label="Thành viên từ ngày" height={36} value={member.effectiveFrom} onChange={(v: string) => setMember((m) => ({ ...m, effectiveFrom: v }))} />
                </div>
                <div>
                  <span className="mb-1 block font-semibold text-slate-700">Đến ngày</span>
                  <DatePickerInput
                    aria-label="Thành viên đến ngày"
                    height={36}
                    allowClear
                    placeholder="Không thời hạn"
                    value={member.effectiveTo}
                    onChange={(v: string) => setMember((m) => ({ ...m, effectiveTo: v }))}
                  />
                </div>
                <Button
                  size="sm"
                  className="h-9 bg-blue-600 text-white hover:bg-blue-700"
                  disabled={busy || !member.employeeId || !member.effectiveFrom}
                  onClick={() =>
                    void run(
                      () =>
                        payPolicyApi.addMember(current.id, {
                          employeeId: member.employeeId,
                          effectiveFrom: member.effectiveFrom,
                          effectiveTo: member.effectiveTo || null,
                        }),
                      'Đã thêm thành viên',
                    ).then((saved) => saved && setMember((m) => ({ ...m, employeeId: '' })))
                  }
                >
                  Thêm
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <InfoNote tone="red" role="alert">
            {error}
          </InfoNote>
        ) : null}
        <div className="flex justify-end border-t pt-3">
          <Button size="sm" variant="outline" className="h-9" onClick={guard.requestClose} disabled={busy}>
            Đóng
          </Button>
        </div>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}
