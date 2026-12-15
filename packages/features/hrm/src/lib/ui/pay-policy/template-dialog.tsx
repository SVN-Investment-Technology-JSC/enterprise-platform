'use client';
import { useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import {
  HRM_PAY_POLICY_TEMPLATE_LEGAL_NOTE,
  HRM_PAY_POLICY_TEMPLATE_SUGGESTION,
  type HrmPayPolicyTemplateResult,
} from '@enterprise-platform/contracts-hrm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { payPolicyApi } from '../../hrm-pay-policy-api';
import { firstOfNextMonth, type BracketDraft, type TierDraft } from '../../pay-policy-form';
import { StepsInput, TiersInput } from './pay-lines-editor';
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

function Plain({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint?: string }) {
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
      {hint ? <span className="mt-0.5 block text-[12px] font-normal text-slate-400">{hint}</span> : null}
    </label>
  );
}

const vn = (v: string) => new Intl.NumberFormat('vi-VN').format(Number(v) || 0);
/** Số tiền rút gọn cho dòng tóm tắt: 15.500.000 → 15,5tr; 20.000 → 20k. */
const vnShort = (v: string) => {
  const n = Number(v) || 0;
  if (n >= 1_000_000) return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(n / 1_000_000)}tr`;
  if (n >= 1_000) return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(n / 1_000)}k`;
  return String(n);
};

/**
 * Một nhóm của mẫu: một dòng tóm tắt (đã điền sẵn mức gợi ý) và nút "Sửa" để mở chi tiết. Nhóm có công tắc thì tắt là
 * không tạo khoản đó. Giữ hộp thoại gọn: phần lớn người dùng chỉ đọc tóm tắt rồi bấm Tạo.
 */
function Section({
  title,
  summary,
  on,
  onToggle,
  children,
}: {
  title: string;
  summary: string;
  on?: boolean;
  onToggle?: (v: boolean) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const enabled = on !== false;
  return (
    <div className="px-3 py-2.5">
      <div className="flex items-center gap-3">
        {onToggle ? <SettingsSwitch label={title} checked={enabled} onChange={onToggle} /> : null}
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-slate-800">{title}</p>
          <p className={`truncate text-[12px] ${enabled ? 'text-slate-500' : 'text-slate-400 line-through'}`} title={summary}>
            {enabled ? summary : 'Không tạo khoản này'}
          </p>
        </div>
        {enabled ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="shrink-0 rounded-md px-2 py-1 text-[12px] font-semibold text-blue-700 hover:bg-blue-50"
          >
            {open ? 'Thu gọn' : 'Sửa'}
          </button>
        ) : null}
      </div>
      {open && enabled ? <div className="mt-3">{children}</div> : null}
    </div>
  );
}

/** Tiêu đề nhóm có công tắc bật/tắt cả nhóm (tắt thì không tạo khoản). */
function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <span className="flex items-center gap-2 text-[13px] font-semibold text-slate-700">
      <SettingsSwitch label={label} checked={checked} onChange={onChange} />
      {label}
    </span>
  );
}

/**
 * "Tạo nhanh từ mẫu" (đủ logic bảng lương 1Office): Lương theo công, cơm ca theo ngày đi làm, chuyên cần (tuỳ chọn), tăng ca
 * theo loại ngày 150/200/300%, phạt đi muộn theo khung phút và phạt quên chấm công tăng dần theo lần, BHXH/BHYT/BHTN tách
 * riêng có trần, thuế TNCN lũy tiến (miễn phần tăng ca trả cao hơn); một chính sách áp cho Toàn công ty. Mọi số sửa được.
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
    mealByWorkDay: s.mealBasis === 'MEAL_DAYS',
    otWeekday: str(s.otRates?.weekday),
    otRestDay: str(s.otRates?.restDay),
    otHoliday: str(s.otRates?.holiday),
    lateOn: Boolean(s.latePenaltyTiers?.length),
    lateTiers: (s.latePenaltyTiers ?? []).map((t) => ({ from: str(t.fromMinutes), to: str(t.toMinutes), amounts: t.amounts.map(str) })) as TierDraft[],
    punchOn: Boolean(s.missingPunchAmounts?.length),
    punchAmounts: (s.missingPunchAmounts ?? []).map(str),
    splitInsurance: Boolean(s.insuranceSplit),
    social: str(s.insuranceSplit?.social),
    health: str(s.insuranceSplit?.health),
    unemployment: str(s.insuranceSplit?.unemployment),
    otPremiumExempt: s.otPremiumExempt === true,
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
        mealBasis: form.mealByWorkDay ? 'MEAL_DAYS' : 'WORKDAY_UNITS',
        otRates: { weekday: num(form.otWeekday) ?? 150, restDay: num(form.otRestDay) ?? 200, holiday: num(form.otHoliday) ?? 300 },
        latePenaltyTiers: form.lateOn
          ? form.lateTiers.map((t) => ({ fromMinutes: num(t.from) ?? 0, toMinutes: num(t.to), amounts: t.amounts.map((a) => num(a) ?? 0) }))
          : null,
        missingPunchAmounts: form.punchOn ? form.punchAmounts.map((a) => num(a) ?? 0) : null,
        insuranceSplit: form.splitInsurance
          ? { social: num(form.social) ?? 0, health: num(form.health) ?? 0, unemployment: num(form.unemployment) ?? 0 }
          : null,
        otPremiumExempt: form.otPremiumExempt,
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
            Bảng lương chuẩn: lương theo công, cơm ca, tăng ca theo loại ngày, phạt đi muộn / quên chấm công, bảo hiểm, thuế TNCN; gom
            vào một chính sách. Thưởng / phạt từ quyết định khen thưởng, kỷ luật tự vào lương. Tắt nhóm nào thì không tạo khoản
            đó. Sửa được mọi thứ sau khi tạo.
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

        <div className="divide-y divide-slate-100 rounded-lg border border-slate-200" data-testid="template-sections">
          <Section
            title="Cơm ca, chuyên cần"
            summary={[
              Number(form.lunchPerWorkday) > 0
                ? `Cơm ca ${vn(form.lunchPerWorkday)} đ/${form.mealByWorkDay ? 'ngày đi làm' : 'công'}`
                : 'Không có cơm ca',
              Number(form.diligenceAmount) > 0 ? `Chuyên cần ${vn(form.diligenceAmount)} đ` : 'Không có chuyên cần',
            ].join(' · ')}
          >
            <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
              <Money label="Cơm ca mỗi ngày" value={form.lunchPerWorkday} onChange={set('lunchPerWorkday')} hint="Để 0 nếu không có" />
              <div className="flex items-end pb-2">
                <Toggle label="Chỉ tính ngày đi làm (trừ nghỉ phép, công tác)" checked={form.mealByWorkDay} onChange={set('mealByWorkDay')} />
              </div>
              <Money label="Chuyên cần mỗi tháng" value={form.diligenceAmount} onChange={set('diligenceAmount')} hint="Để 0 nếu không dùng" />
              <Plain label="Chuyên cần: đi muộn tối đa (lần)" value={form.diligenceMaxLateTimes} onChange={set('diligenceMaxLateTimes')} />
              <Plain
                label="Chuyên cần: nghỉ không lương tối đa (ngày)"
                value={form.diligenceMaxUnpaidLeaveDays}
                onChange={set('diligenceMaxUnpaidLeaveDays')}
              />
            </div>
          </Section>

          <Section title="Tăng ca" summary={`Ngày thường ${form.otWeekday}% · nghỉ tuần ${form.otRestDay}% · lễ ${form.otHoliday}%`}>
            <div className="grid grid-cols-3 gap-3">
              <Plain label="Ngày thường (%)" value={form.otWeekday} onChange={set('otWeekday')} />
              <Plain label="Nghỉ tuần (%)" value={form.otRestDay} onChange={set('otRestDay')} />
              <Plain label="Lễ, Tết (%)" value={form.otHoliday} onChange={set('otHoliday')} />
            </div>
          </Section>

          <Section
            title="Phạt đi muộn"
            on={form.lateOn}
            onToggle={set('lateOn')}
            summary={form.lateTiers.map((t) => `${Number(t.from) + 1}–${t.to || '∞'} phút: ${t.amounts.map(vnShort).join('→')}`).join(' · ')}
          >
            <TiersInput label="Khung phút đi muộn" tiers={form.lateTiers} disabled={false} onChange={set('lateTiers')} />
            <p className="mt-2 text-[12px] text-slate-400">
              Mức tăng dần theo số lần trong tháng. Vị trí không phạt (vd Bảo vệ): phân công riêng cho vị trí đó, khoản phạt chọn
              "Không áp dụng".
            </p>
          </Section>

          <Section
            title="Phạt quên chấm công"
            on={form.punchOn}
            onToggle={set('punchOn')}
            summary={`Lần 1→: ${form.punchAmounts.map(vnShort).join('→')}`}
          >
            <StepsInput label="Quên chấm công" values={form.punchAmounts} disabled={false} onChange={set('punchAmounts')} />
          </Section>

          <Section
            title="Bảo hiểm"
            summary={`${
              form.splitInsurance ? `BHXH ${form.social}% · BHYT ${form.health}% · BHTN ${form.unemployment}%` : `${form.insurancePercent}% gộp`
            }${form.insuranceCap ? ` · trần ${vn(form.insuranceCap)} đ` : ''}`}
          >
            <div className="space-y-3">
              <Toggle label="Tách BHXH, BHYT, BHTN thành 3 khoản" checked={form.splitInsurance} onChange={set('splitInsurance')} />
              {form.splitInsurance ? (
                <div className="grid grid-cols-3 gap-3">
                  <Plain label="BHXH (%)" value={form.social} onChange={set('social')} />
                  <Plain label="BHYT (%)" value={form.health} onChange={set('health')} />
                  <Plain label="BHTN (%)" value={form.unemployment} onChange={set('unemployment')} />
                </div>
              ) : (
                <Plain label="BHXH, BHYT, BHTN người lao động (%)" value={form.insurancePercent} onChange={set('insurancePercent')} />
              )}
              <Money label="Mức đóng tối đa" value={form.insuranceCap} onChange={set('insuranceCap')} hint="Bỏ trống nếu không có trần" />
            </div>
          </Section>

          <Section
            title="Thuế TNCN"
            summary={`Giảm trừ ${vnShort(form.personalDeduction)} + ${vnShort(form.dependentDeduction)}/người phụ thuộc · ${form.brackets.length} bậc${
              form.otPremiumExempt ? ' · miễn phần tăng ca' : ''
            }`}
          >
            <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
              <Money label="Giảm trừ bản thân mỗi tháng" value={form.personalDeduction} onChange={set('personalDeduction')} />
              <Money label="Giảm trừ mỗi người phụ thuộc" value={form.dependentDeduction} onChange={set('dependentDeduction')} />
              <div className="@md:col-span-2">
                <Toggle label="Không tính thuế phần tăng ca trả cao hơn giờ thường" checked={form.otPremiumExempt} onChange={set('otPremiumExempt')} />
              </div>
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
            </div>
          </Section>
        </div>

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
