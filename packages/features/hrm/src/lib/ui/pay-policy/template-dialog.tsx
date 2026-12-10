'use client';
import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  HRM_PAY_POLICY_TEMPLATE_LEGAL_NOTE,
  HRM_PAY_POLICY_TEMPLATE_SUGGESTION,
  type HrmPayPolicyTemplateResult,
} from '@enterprise-platform/contracts-hrm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { payPolicyApi } from '../../hrm-pay-policy-api';
import { firstOfNextMonth, type BracketDraft } from '../../pay-policy-form';
import { Button } from '../button';
import { DatePickerInput } from '../date-picker-input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../dialog';
import { Input } from '../input';
import { InfoNote, SettingsSwitch } from '../settings-kit';
import { toast } from '../toast';
import { useCloseGuard } from '../use-close-guard';

const s = HRM_PAY_POLICY_TEMPLATE_SUGGESTION;
const str = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));
const num = (v: string) => (v.trim() === '' ? null : Number(v));
const moneyClass =
  'mt-1 h-10 w-full rounded-md border border-slate-300 px-3 font-mono text-[14px] outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15';

function Money({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  return (
    <label className="block text-[13px] font-semibold text-slate-700">
      {label}
      <VnNumberInput aria-label={label} value={value} onChange={onChange} maxDecimals={0} className={moneyClass} />
      {hint ? <span className="mt-0.5 block text-[12px] font-normal text-slate-400">{hint}</span> : null}
    </label>
  );
}

function Plain({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="block text-[13px] font-semibold text-slate-700">
      {label}
      <Input
        aria-label={label}
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(',', '.').replace(/[^0-9.]/g, ''))}
        className="mt-1 h-10 text-[14px]"
      />
    </label>
  );
}

/**
 * "Tạo nhanh từ mẫu": Lương theo công, Phụ cấp ăn trưa theo ngày công, Chuyên cần, Tăng ca, BHXH-BHYT-BHTN có trần,
 * Thuế TNCN lũy tiến; một chính sách "Chính sách chung" áp cho Toàn công ty. Mọi số đều sửa được trước khi tạo.
 */
export function TemplateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (result: HrmPayPolicyTemplateResult) => void }) {
  const initial = {
    effectiveFrom: firstOfNextMonth(),
    policyName: s.policyName ?? 'Chính sách chung',
    lunchPerWorkday: str(s.lunchPerWorkday),
    diligenceAmount: str(s.diligenceAmount),
    diligenceMaxLateTimes: str(s.diligenceMaxLateTimes),
    diligenceMaxUnpaidLeaveDays: str(s.diligenceMaxUnpaidLeaveDays),
    insurancePercent: str(s.insurancePercent),
    insuranceCap: str(s.insuranceCap),
    personalDeduction: str(s.personalDeduction),
    dependentDeduction: str(s.dependentDeduction),
    brackets: s.brackets.map((b) => ({ upTo: str(b.upTo), percent: str(b.percent) })) as BracketDraft[],
    assignCompany: s.assignCompany !== false,
  };
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const guard = useCloseGuard({ dirty: JSON.stringify(form) !== JSON.stringify(initial), busy: saving, onClose });
  const set = <K extends keyof typeof form>(key: K) => (value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));

  async function submit() {
    setSaving(true);
    setError('');
    try {
      const result = await payPolicyApi.fromTemplate({
        effectiveFrom: form.effectiveFrom,
        policyName: form.policyName.trim() || 'Chính sách chung',
        lunchPerWorkday: num(form.lunchPerWorkday) ?? 0,
        diligenceAmount: num(form.diligenceAmount) ?? 0,
        diligenceMaxLateTimes: num(form.diligenceMaxLateTimes) ?? 0,
        diligenceMaxUnpaidLeaveDays: num(form.diligenceMaxUnpaidLeaveDays) ?? 0,
        insurancePercent: num(form.insurancePercent) ?? 0,
        insuranceCap: num(form.insuranceCap),
        personalDeduction: num(form.personalDeduction) ?? 0,
        dependentDeduction: num(form.dependentDeduction) ?? 0,
        brackets: form.brackets.map((b, i, all) => ({ upTo: i === all.length - 1 ? null : num(b.upTo), percent: num(b.percent) ?? 0 })),
        assignCompany: form.assignCompany,
      });
      toast.success(`Đã tạo "${result.policy.name}" với ${result.items.length} khoản`);
      onCreated(result);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không tạo được chính sách từ mẫu');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : guard.requestClose())}>
      <DialogContent className="max-h-[92dvh] max-w-3xl space-y-4 overflow-y-auto bg-white p-5 @container sm:p-6">
        <DialogHeader>
          <DialogTitle>Tạo nhanh từ mẫu</DialogTitle>
          <DialogDescription>
            Tạo 6 khoản: Lương theo công, Phụ cấp ăn trưa theo ngày công, Chuyên cần, Tăng ca, BHXH-BHYT-BHTN người lao động, Thuế
            TNCN lũy tiến; gom vào một chính sách. Sửa được mọi thứ sau khi tạo.
          </DialogDescription>
        </DialogHeader>

        <InfoNote tone="amber">{HRM_PAY_POLICY_TEMPLATE_LEGAL_NOTE}</InfoNote>

        <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
          <label className="block text-[13px] font-semibold text-slate-700">
            Tên chính sách
            <Input value={form.policyName} onChange={(e) => set('policyName')(e.target.value)} className="mt-1 h-10 text-[14px]" />
          </label>
          <div>
            <span className="mb-1 block text-[13px] font-semibold text-slate-700">Áp dụng từ ngày</span>
            <DatePickerInput aria-label="Áp dụng từ ngày" height={40} value={form.effectiveFrom} onChange={set('effectiveFrom')} />
          </div>
        </div>

        <fieldset className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 p-3 @md:grid-cols-2">
          <legend className="px-1 text-[13px] font-bold text-slate-800">Phụ cấp và chuyên cần</legend>
          <Money label="Phụ cấp ăn trưa mỗi ngày công" value={form.lunchPerWorkday} onChange={set('lunchPerWorkday')} />
          <Money label="Chuyên cần mỗi tháng" value={form.diligenceAmount} onChange={set('diligenceAmount')} />
          <Plain label="Chuyên cần: đi muộn tối đa (lần)" value={form.diligenceMaxLateTimes} onChange={set('diligenceMaxLateTimes')} />
          <Plain
            label="Chuyên cần: nghỉ không lương tối đa (ngày)"
            value={form.diligenceMaxUnpaidLeaveDays}
            onChange={set('diligenceMaxUnpaidLeaveDays')}
          />
        </fieldset>

        <fieldset className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 p-3 @md:grid-cols-2">
          <legend className="px-1 text-[13px] font-bold text-slate-800">Bảo hiểm và thuế</legend>
          <Plain label="BHXH, BHYT, BHTN người lao động (%)" value={form.insurancePercent} onChange={set('insurancePercent')} />
          <Money label="Mức đóng bảo hiểm tối đa" value={form.insuranceCap} onChange={set('insuranceCap')} hint="Bỏ trống nếu không có trần" />
          <Money label="Giảm trừ bản thân mỗi tháng" value={form.personalDeduction} onChange={set('personalDeduction')} />
          <Money label="Giảm trừ mỗi người phụ thuộc" value={form.dependentDeduction} onChange={set('dependentDeduction')} />
          <div className="space-y-1.5 @md:col-span-2" role="group" aria-label="Biểu thuế lũy tiến">
            <span className="block text-[13px] font-semibold text-slate-700">Biểu thuế lũy tiến (thu nhập tính thuế mỗi tháng)</span>
            {form.brackets.map((b, i) => {
              const last = i === form.brackets.length - 1;
              const update = (patch: Partial<BracketDraft>) =>
                set('brackets')(form.brackets.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              return (
                <div key={i} className="flex items-center gap-2 text-[13px] text-slate-600">
                  <span className="w-14 shrink-0">Bậc {i + 1}</span>
                  {last ? (
                    <span className="flex h-9 flex-1 items-center rounded-md bg-slate-50 px-3">phần còn lại</span>
                  ) : (
                    <VnNumberInput
                      aria-label={`Đến (bậc ${i + 1})`}
                      value={b.upTo}
                      maxDecimals={0}
                      onChange={(v) => update({ upTo: v })}
                      className="h-9 flex-1 rounded-md border border-slate-300 px-3 font-mono text-[14px] outline-none focus:border-blue-600"
                    />
                  )}
                  <Input
                    aria-label={`Thuế suất bậc ${i + 1} (%)`}
                    inputMode="decimal"
                    value={b.percent}
                    onChange={(e) => update({ percent: e.target.value.replace(',', '.').replace(/[^0-9.]/g, '') })}
                    className="h-9 w-20 text-[14px]"
                  />
                  <span>%</span>
                </div>
              );
            })}
          </div>
        </fieldset>

        <span className="flex items-center gap-2 text-[13px] text-slate-700">
          <SettingsSwitch label="Áp dụng cho toàn công ty" checked={form.assignCompany} onChange={set('assignCompany')} />
          Áp dụng ngay cho toàn công ty từ ngày trên
        </span>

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
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : 'Tạo từ mẫu'}
          </Button>
        </div>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}
