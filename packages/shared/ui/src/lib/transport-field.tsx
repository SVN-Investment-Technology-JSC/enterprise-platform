'use client';

import { type ReactNode } from 'react';
import { SearchableSelect, type SearchableSelectOption } from './searchable-select';
import styles from './transport-field.module.css';

/**
 * Khối "Phương tiện di chuyển" dùng chung cho đơn công tác, công việc, lịch họp và phiếu sự cố.
 * Chỉ ghi nhận phương tiện ngoài do nhân sự tự sắp xếp (taxi, máy bay, xe cá nhân...). Xe công ty và tài xế không chọn ở
 * đây nữa: điều xe làm trong Lịch (tab Điều xe), nên không còn danh sách xe, tài xế hay khoảng bận trong khối này.
 */
export type TransportMode = 'EXTERNAL';

export interface TransportFieldValue {
  readonly mode: TransportMode | '';
  /** Phương tiện ngoài: taxi hoặc xe ngoài, máy bay, xe cá nhân... */
  readonly detail: string;
}

export const EMPTY_TRANSPORT: TransportFieldValue = { mode: '', detail: '' };

export const DEFAULT_EXTERNAL_TRANSPORTS: readonly string[] = [
  'Taxi hoặc xe ngoài',
  'Máy bay',
  'Xe cá nhân',
  'Phương tiện khác',
];

const MODE_OPTIONS: SearchableSelectOption[] = [{ value: 'EXTERNAL', label: 'Phương tiện ngoài (tự sắp xếp)' }];

const pad = (n: number) => String(n).padStart(2, '0');

/** ISO -> giá trị của `<input type="datetime-local">` theo giờ máy người dùng. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Giá trị `<input type="datetime-local">` -> ISO; rỗng khi chưa nhập đủ. */
export function fromLocalInput(value: string): string {
  const d = new Date(value);
  return value && Number.isFinite(d.getTime()) ? d.toISOString() : '';
}

/** Thông báo lỗi khi chưa đủ điều kiện gửi; null nếu hợp lệ (hoặc chưa chọn phương tiện). */
export function transportError(value: TransportFieldValue): string | null {
  if (value.mode === 'EXTERNAL' && !value.detail.trim()) return 'Chọn loại phương tiện ngoài.';
  return null;
}

/** Khối gửi lên API; null khi chưa chọn phương tiện. */
export function toTransportPayload(value: TransportFieldValue): { mode: TransportMode; detail: string } | null {
  if (value.mode === 'EXTERNAL') return { mode: 'EXTERNAL', detail: value.detail.trim() };
  return null;
}

export interface TransportFieldProps {
  readonly value: TransportFieldValue;
  readonly onChange: (next: TransportFieldValue) => void;
  readonly error?: string | null;
  readonly externalOptions?: readonly string[];
  readonly disabled?: boolean;
  readonly idPrefix?: string;
  /** Chiều cao các ô chọn (px), khớp với các ô khác trong form; mặc định 38 như SearchableSelect. */
  readonly selectHeight?: number;
  /** Dòng ghi chú dưới khối. */
  readonly note?: ReactNode;
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      {children}
    </div>
  );
}

export function TransportField({
  value,
  onChange,
  error = null,
  externalOptions = DEFAULT_EXTERNAL_TRANSPORTS,
  disabled = false,
  idPrefix = 'transport',
  selectHeight = 38,
  note,
}: TransportFieldProps) {
  const problem = transportError(value);
  return (
    <div className={styles.root} data-testid="transport-field">
      <Field id={`${idPrefix}-mode`} label="Phương tiện di chuyển">
        <SearchableSelect
          height={selectHeight}
          options={MODE_OPTIONS}
          value={value.mode}
          placeholder="Không cần phương tiện"
          disabled={disabled}
          clearable
          onChange={(mode) => onChange({ ...EMPTY_TRANSPORT, mode: mode as TransportMode | '' })}
        />
      </Field>

      {value.mode === 'EXTERNAL' ? (
        <Field id={`${idPrefix}-detail`} label="Loại phương tiện">
          <SearchableSelect
            height={selectHeight}
            options={externalOptions.map((option) => ({ value: option, label: option }))}
            value={value.detail}
            placeholder="Chọn loại phương tiện"
            disabled={disabled}
            clearable={false}
            onChange={(detail) => onChange({ ...value, detail })}
          />
        </Field>
      ) : null}

      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : value.mode && problem ? (
        <p role="status" className={styles.hint}>
          {problem}
        </p>
      ) : null}
      {value.mode && note ? <p className={styles.hint}>{note}</p> : null}
    </div>
  );
}
