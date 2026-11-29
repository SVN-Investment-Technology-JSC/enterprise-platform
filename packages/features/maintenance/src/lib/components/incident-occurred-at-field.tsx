'use client';

import { formatDateTime } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { useId, useMemo } from 'react';
import { FormField } from '../ui/form-dialog';
import { Input } from '../ui/input';
import {
  normalizeTime,
  occurredAtBounds,
  occurredAtToDate,
  type OccurredAtValue,
} from './incident-occurred-at';

/**
 * Ô "Thời điểm xảy ra": ngày (lịch) và giờ (HH:mm). Dùng chung cho form Ghi nhận sự cố ở màn Bảo trì và ở card Trợ lý
 * (cùng `IncidentForm`) để hai nơi không lệch nhau.
 */
export function OccurredAtField({
  value,
  onChange,
  error,
  disabled,
  changed,
  onReset,
}: {
  value: OccurredAtValue;
  onChange: (next: OccurredAtValue) => void;
  error?: string;
  disabled?: boolean;
  /** Đã khác giờ mặc định (lúc mở form): hiện nút "Lấy giờ hiện tại". */
  changed: boolean;
  onReset: () => void;
}) {
  const id = useId();
  const bounds = useMemo(() => occurredAtBounds(), []);
  const at = occurredAtToDate(value);
  return (
    <FormField
      label="Thời điểm xảy ra"
      htmlFor={`${id}-time`}
      required
      error={error}
      hint={
        <>
          {at ? <span>Sự cố xảy ra lúc {formatDateTime(at)}. </span> : null}
          Để nguyên nếu sự cố vừa xảy ra; chọn lại nếu xảy ra trước đó (tối đa 90 ngày).
          {changed ? (
            <>
              {' '}
              <button
                type="button"
                className="cursor-pointer border-0 bg-transparent p-0 text-xs font-medium text-blue-700 hover:underline"
                onClick={onReset}
                disabled={disabled}
              >
                Lấy giờ hiện tại
              </button>
            </>
          ) : null}
        </>
      }
    >
      <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-2">
        <DatePickerInput
          height={36}
          allowClear={false}
          aria-label="Ngày xảy ra sự cố"
          value={value.date}
          min={bounds.min}
          max={bounds.max}
          disabled={disabled}
          onChange={(date) => onChange({ ...value, date })}
        />
        <Input
          id={`${id}-time`}
          className="h-9 rounded-md"
          inputMode="numeric"
          placeholder="HH:mm"
          maxLength={5}
          aria-label="Giờ xảy ra sự cố (HH:mm)"
          aria-invalid={error ? true : undefined}
          value={value.time}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, time: event.target.value })}
          onBlur={() => {
            const fixed = normalizeTime(value.time);
            if (fixed && fixed !== value.time) onChange({ ...value, time: fixed });
          }}
        />
      </div>
    </FormField>
  );
}
