'use client';

import { formatDate } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { useMemo, useState } from 'react';
import { Button } from '../ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { cn } from '../utils';
import { localToday } from './matrix-draft';
import { describeFirstDue, describeRepeat, quickStartDates, type CycleSpec } from './matrix-start-date';

/** Một chu kỳ đang được bật cùng ngày này (nhãn để phân biệt khi có nhiều chu kỳ dùng chung một ngày). */
export interface StartDateCycle {
  readonly label: string;
  readonly cycle: CycleSpec;
}

/** Nút chọn nhanh: ba ngày hay dùng, mỗi nút kèm ngày cụ thể để người dùng biết bấm vào ra ngày nào. */
function QuickPicks({ today, value, disabled, onPick }: { today: string; value: string; disabled?: boolean; onPick: (iso: string) => void }) {
  return (
    <div role="group" aria-label="Chọn nhanh ngày đến hạn đầu tiên" className="flex flex-wrap gap-1.5">
      {quickStartDates(today).map((entry) => (
        <Button
          key={entry.id}
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          aria-pressed={value === entry.value}
          className={cn('rounded-md', value === entry.value && 'border-blue-300 bg-blue-50 text-blue-800')}
          onClick={() => onPick(entry.value)}
        >
          {entry.label}
          <span className="text-xs font-normal text-slate-500">{formatDate(entry.value).slice(0, 5)}</span>
        </Button>
      ))}
    </div>
  );
}

/** Xem trước đầy đủ: phiếu đầu tiên khi nào, các kỳ sau rơi vào ngày nào, và những điều cần lưu ý. */
export function StartDatePreview({ value, cycles, today }: { value: string; cycles: readonly StartDateCycle[]; today: string }) {
  const headline = describeFirstDue(value, today, cycles.length === 1 ? cycles[0].cycle : undefined);
  const described = cycles.map((entry) => ({ entry, text: describeRepeat(value, entry.cycle, today) }));
  const several = cycles.length > 1;
  if (!headline) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="start-date-preview">
      <p className="m-0 text-sm font-medium text-slate-800">{headline}</p>
      {described.map(({ entry, text }) =>
        text ? (
          <p key={entry.label} className="m-0 text-xs text-slate-500">
            {several ? <strong className="font-semibold text-slate-700">{entry.label}: </strong> : null}
            {text.repeat}
          </p>
        ) : null,
      )}
      {described.flatMap(({ entry, text }) =>
        (text?.warnings ?? []).map((warning) => (
          <p key={`${entry.label}:${warning.long}`} role="note" className={cn('m-0 rounded px-2 py-1 text-xs font-medium', warning.tone === 'info' ? 'bg-slate-100 text-slate-700' : 'bg-amber-50 text-amber-800')}>
            {several ? `${entry.label}: ` : ''}
            {warning.long}
          </p>
        )),
      )}
    </div>
  );
}

/**
 * Ô chọn "Ngày đến hạn đầu tiên" của chu kỳ: ô ngày, nút chọn nhanh và xem trước ngay bên dưới.
 *  - `full`: dùng trong hộp thoại, có chỗ cho xem trước đầy đủ.
 *  - `cell`: dùng trong ô của bảng, chỉ một dòng tóm tắt và cảnh báo; chọn nhanh và xem trước đầy đủ nằm trong
 *    cửa sổ nhỏ mở từ nút "Chọn nhanh".
 * Ngày để trống (khi `emptyMeansToday`) nghĩa là lấy hôm nay, đúng cách nhập Excel.
 */
export function StartDateField({
  value,
  onChange,
  cycles,
  variant,
  disabled,
  ariaLabel,
  emptyMeansToday = false,
  today: todayProp,
  height,
  allowClear = false,
}: {
  readonly value: string;
  readonly onChange: (iso: string) => void;
  readonly cycles: readonly StartDateCycle[];
  readonly variant: 'full' | 'cell';
  readonly disabled?: boolean;
  readonly ariaLabel: string;
  readonly emptyMeansToday?: boolean;
  readonly today?: string;
  readonly height?: number;
  readonly allowClear?: boolean;
}) {
  const today = useMemo(() => todayProp ?? localToday(), [todayProp]);
  const effective = value || (emptyMeansToday ? today : '');
  const [quickOpen, setQuickOpen] = useState(false);
  const picker = (
    <DatePickerInput
      value={value}
      disabled={disabled}
      height={height ?? (variant === 'cell' ? 30 : 36)}
      allowClear={allowClear}
      aria-label={ariaLabel}
      onChange={onChange}
    />
  );

  if (variant === 'full') {
    return (
      <div className="flex flex-col gap-2">
        {picker}
        <QuickPicks today={today} value={effective} disabled={disabled} onPick={onChange} />
        <StartDatePreview value={effective} cycles={cycles} today={today} />
      </div>
    );
  }

  const several = cycles.length > 1;
  const described = cycles.map((entry) => ({ entry, text: effective ? describeRepeat(effective, entry.cycle, today) : undefined }));
  return (
    <div className="flex w-full flex-col items-stretch gap-1 text-left" role="group" aria-label={ariaLabel}>
      {picker}
      {emptyMeansToday && !value ? <span className="text-xs text-slate-500">Bỏ trống: lấy hôm nay ({formatDate(today)})</span> : null}
      {described.map(({ entry, text }) =>
        text ? (
          <span key={entry.label} className="break-words text-xs text-slate-500">
            {several ? `${entry.label}: ` : ''}
            {text.brief}
          </span>
        ) : null,
      )}
      {described.flatMap(({ entry, text }) =>
        (text?.warnings ?? []).map((warning) => (
          <span key={`${entry.label}:${warning.long}`} className={cn('break-words rounded px-1.5 py-1 text-xs font-medium', warning.tone === 'info' ? 'bg-slate-100 text-slate-700' : 'bg-amber-50 text-amber-800')}>
            {several ? `${entry.label}: ` : ''}
            {warning.short}
          </span>
        )),
      )}
      <Popover open={quickOpen} onOpenChange={setQuickOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              disabled={disabled}
              className="w-fit cursor-pointer border-0 bg-transparent p-0 text-xs font-medium text-blue-700 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            />
          }
        >
          Chọn nhanh, xem trước
        </PopoverTrigger>
        <PopoverContent className="flex w-80 flex-col gap-3">
          <QuickPicks
            today={today}
            value={effective}
            disabled={disabled}
            onPick={(iso) => {
              onChange(iso);
              setQuickOpen(false);
            }}
          />
          <StartDatePreview value={effective} cycles={cycles} today={today} />
        </PopoverContent>
      </Popover>
    </div>
  );
}
