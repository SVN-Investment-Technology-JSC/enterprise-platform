'use client';
/**
 * Hạn mức đi trễ + về sớm mỗi tháng và ngưỡng tính vắng nửa ca. Để trống là không giới hạn / tắt. Việc lưu nằm ở màn hình cha.
 */
import { useId, useState } from 'react';
import { Button } from '../button';
import { Input } from '../input';
import { SettingsField } from '../settings-kit';
import type { LateEarlySettings } from './time-settings-model';

const text = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));
const parse = (value: string): number | null => (value.trim() === '' ? null : Number(value));
const validCount = (n: number | null, max: number) => n === null || (Number.isInteger(n) && n >= 0 && n <= max);

export function LateEarlyCard({
  value,
  canConfigure,
  busy,
  onSave,
}: {
  value: LateEarlySettings;
  canConfigure: boolean;
  busy: boolean;
  onSave: (next: {
    allowedPerMonth: number | null;
    lateAsHalfDayAfterMinutes: number | null;
    earlyAsHalfDayAfterMinutes: number | null;
    effectiveFrom: string;
    reason: string;
  }) => void;
}) {
  const uid = useId();
  const [allowed, setAllowed] = useState(text(value.allowedPerMonth));
  const [lateHalf, setLateHalf] = useState(text(value.lateAsHalfDayAfterMinutes));
  const [earlyHalf, setEarlyHalf] = useState(text(value.earlyAsHalfDayAfterMinutes));
  const [effectiveFrom, setEffectiveFrom] = useState(new Date().toLocaleDateString('en-CA').slice(0, 8) + '01');
  const [reason, setReason] = useState('');
  const a = parse(allowed);
  const l = parse(lateHalf);
  const e = parse(earlyHalf);
  const valid = validCount(a, 1000) && validCount(l, 600) && validCount(e, 600);
  const dirty = a !== value.allowedPerMonth || l !== (value.lateAsHalfDayAfterMinutes ?? null) || e !== (value.earlyAsHalfDayAfterMinutes ?? null);
  const field = (id: string, label: string, v: string, set: (x: string) => void, type = 'number', className = 'w-48') => (
    <SettingsField label={label} htmlFor={`${uid}-${id}`} className={className}>
      <Input id={`${uid}-${id}`} type={type} min={type === 'number' ? 0 : undefined} className="h-9 text-xs" disabled={!canConfigure || busy} value={v} onChange={(ev) => set(ev.target.value)} />
    </SettingsField>
  );
  return (
    <section aria-label="Hạn mức đi trễ về sớm" className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 @xl:p-5">
      <h2 className="text-base font-bold tracking-tight text-slate-900">Đi trễ, về sớm</h2>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        {field('n', 'Số lần được phép mỗi tháng', allowed, setAllowed)}
        {field('l', 'Trễ quá (phút) tính vắng nửa ca', lateHalf, setLateHalf)}
        {field('e', 'Sớm quá (phút) tính vắng nửa ca', earlyHalf, setEarlyHalf)}
        {field('d', 'Có hiệu lực từ', effectiveFrom, setEffectiveFrom, 'date', 'w-44')}
        {field('r', 'Lý do thay đổi', reason, setReason, 'text', 'w-64')}
        <Button
          type="button"
          disabled={!canConfigure || busy || !dirty || !valid || !effectiveFrom || reason.trim().length < 2}
          onClick={() => onSave({ allowedPerMonth: a, lateAsHalfDayAfterMinutes: l, earlyAsHalfDayAfterMinutes: e, effectiveFrom, reason: reason.trim() })}
          className="h-9 px-4 text-xs font-semibold"
        >
          {busy ? 'Đang lưu…' : 'Lưu'}
        </Button>
      </div>
    </section>
  );
}
