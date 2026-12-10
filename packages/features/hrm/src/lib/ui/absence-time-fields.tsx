'use client';

import { DatePickerInput } from './date-picker-input';
import { TimeComboInput } from './time-combo-input';
import { absenceRangeText, absenceShiftMinutes, type AbsenceShiftHours } from '../absence-model';

/**
 * Đơn vắng mặt: ngày vắng, từ giờ, đến giờ. Khoảng vắng phải nằm trong ca của ngày (máy chủ kiểm lại); ca của ngày hiện
 * ngay dưới để người dùng chọn đúng giờ.
 */
export function AbsenceTimeFields({
  date,
  from,
  to,
  shift,
  disabled,
  onChange,
}: {
  date: string;
  from: string;
  to: string;
  shift: AbsenceShiftHours | null;
  disabled?: boolean;
  onChange: (next: { date: string; from: string; to: string }) => void;
}) {
  const shiftText = shift?.start && shift?.end ? `Ca ${shift.start} - ${shift.end}` : '';
  const counted = absenceShiftMinutes(from, to, shift);
  return (
    <section data-testid="absence-time" className="space-y-2">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <span className="block text-xs font-semibold text-slate-800">
            Ngày vắng <span className="text-rose-500">*</span>
          </span>
          <DatePickerInput height={36} value={date} onChange={(value) => onChange({ date: value, from, to })} placeholder="dd/mm/yyyy" />
        </div>
        <div className="space-y-1">
          <span className="block text-xs font-semibold text-slate-800">
            Từ giờ <span className="text-rose-500">*</span>
          </span>
          <TimeComboInput aria-label="Từ giờ" value={from} disabled={disabled} onChange={(value) => onChange({ date, from: value, to })} />
        </div>
        <div className="space-y-1">
          <span className="block text-xs font-semibold text-slate-800">
            Đến giờ <span className="text-rose-500">*</span>
          </span>
          <TimeComboInput aria-label="Đến giờ" value={to} disabled={disabled} onChange={(value) => onChange({ date, from, to: value })} />
        </div>
      </div>
      <p className="text-xs text-slate-500" data-testid="absence-time-note">
        {shiftText ? `${shiftText}. ` : ''}
        {counted > 0 ? `Vắng ${absenceRangeText(from, to)}` : ''}
      </p>
    </section>
  );
}
