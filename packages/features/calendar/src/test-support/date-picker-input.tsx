/**
 * Bản thay thế dùng riêng cho test (jest ánh xạ '@enterprise-platform/shared-ui/date-picker' về file này). Ant Design
 * DatePicker/TimePicker cần matchMedia và ResizeObserver mà jsdom không có, nên test dùng ô nhập văn bản có cùng props và
 * cùng giá trị vào/ra (yyyy-mm-dd, HH:mm, yyyy-mm) với bản thật trong shared-ui.
 */
import type { ChangeEvent } from 'react';

interface BaseProps {
  readonly value?: string;
  readonly onChange?: (value: string) => void;
  readonly disabled?: boolean;
  readonly id?: string;
  readonly 'aria-label'?: string;
  readonly height?: number;
  readonly allowClear?: boolean;
  readonly min?: string;
  readonly max?: string;
  readonly placeholder?: string;
  readonly className?: string;
  readonly required?: boolean;
  readonly name?: string;
}

function TextInput({ value, onChange, disabled, id, 'aria-label': ariaLabel, placeholder }: BaseProps) {
  return (
    <input
      id={id}
      aria-label={ariaLabel}
      placeholder={placeholder}
      disabled={disabled}
      value={value ?? ''}
      onChange={(event: ChangeEvent<HTMLInputElement>) => onChange?.(event.target.value)}
    />
  );
}

export const DatePickerInput = TextInput;
export const MonthPickerInput = TextInput;
export const TimePickerInput = TextInput;
export const DateTimePickerInput = TextInput;
