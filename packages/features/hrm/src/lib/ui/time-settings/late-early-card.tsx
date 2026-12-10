'use client';
/**
 * Hạn mức số lần đi trễ + về sớm mỗi tháng (cộng chung). Để trống là không giới hạn. Chỉ cung cấp số lần vượt cho công thức
 * và chính sách lương; số tiền phạt do công ty tự đặt ở cấu hình lương. Việc lưu nằm ở màn hình cha.
 */
import { useId, useState } from 'react';
import { Button } from '../button';
import { Input } from '../input';
import { SettingsField } from '../settings-kit';
import type { LateEarlySettings } from './time-settings-model';

export function LateEarlyCard({
  value,
  canConfigure,
  busy,
  onSave,
}: {
  value: LateEarlySettings;
  canConfigure: boolean;
  busy: boolean;
  onSave: (next: { allowedPerMonth: number | null; effectiveFrom: string; reason: string }) => void;
}) {
  const uid = useId();
  const [allowed, setAllowed] = useState(value.allowedPerMonth === null ? '' : String(value.allowedPerMonth));
  const [effectiveFrom, setEffectiveFrom] = useState(new Date().toLocaleDateString('en-CA').slice(0, 8) + '01');
  const [reason, setReason] = useState('');
  const parsed = allowed.trim() === '' ? null : Number(allowed);
  const valid = parsed === null || (Number.isInteger(parsed) && parsed >= 0 && parsed <= 1000);
  const dirty = parsed !== value.allowedPerMonth;
  return (
    <section aria-label="Hạn mức đi trễ về sớm" className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 @xl:p-5">
      <h2 className="text-base font-bold tracking-tight text-slate-900">Hạn mức đi trễ, về sớm mỗi tháng</h2>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <SettingsField label="Số lần được phép (trễ + sớm)" htmlFor={`${uid}-n`} hint="Để trống là không giới hạn." className="w-56">
          <Input id={`${uid}-n`} type="number" min={0} max={1000} className="h-9 text-xs" disabled={!canConfigure || busy} value={allowed} onChange={(e) => setAllowed(e.target.value)} />
        </SettingsField>
        <SettingsField label="Có hiệu lực từ" htmlFor={`${uid}-d`} className="w-44">
          <Input id={`${uid}-d`} type="date" className="h-9 text-xs" disabled={!canConfigure || busy} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
        </SettingsField>
        <SettingsField label="Lý do thay đổi" htmlFor={`${uid}-r`} className="w-64">
          <Input id={`${uid}-r`} className="h-9 text-xs" disabled={!canConfigure || busy} value={reason} onChange={(e) => setReason(e.target.value)} />
        </SettingsField>
        <Button
          type="button"
          disabled={!canConfigure || busy || !dirty || !valid || !effectiveFrom || reason.trim().length < 2}
          onClick={() => onSave({ allowedPerMonth: parsed, effectiveFrom, reason: reason.trim() })}
          className="h-9 px-4 text-xs font-semibold"
        >
          {busy ? 'Đang lưu…' : 'Lưu hạn mức'}
        </Button>
      </div>
    </section>
  );
}
