'use client';

import { isMailAddress, splitMailAddresses } from '@enterprise-platform/contracts-mail';
import { X } from 'lucide-react';
import { useId, useState, type KeyboardEvent } from 'react';

export interface RecipientInputProps {
  readonly label: string;
  readonly value: readonly string[];
  readonly onChange: (next: string[]) => void;
  /** Gợi ý địa chỉ (từ thư đã gửi/nhận, danh bạ). */
  readonly suggestions?: readonly string[];
  readonly autoFocus?: boolean;
}

/** Ô nhập người nhận dạng thẻ: Enter, dấu phẩy, chấm phẩy hoặc rời ô để chốt; địa chỉ sai hiện đỏ. */
export function RecipientInput({ label, value, onChange, suggestions = [], autoFocus }: RecipientInputProps) {
  const [text, setText] = useState('');
  const listId = useId();

  const commit = (raw: string) => {
    const parts = splitMailAddresses(raw);
    if (!parts.length) {
      setText('');
      return;
    }
    const known = new Set(value.map((item) => item.toLowerCase()));
    onChange([...value, ...parts.filter((item) => !known.has(item.toLowerCase()))]);
    setText('');
  };

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',' || event.key === ';') {
      if (text.trim()) {
        event.preventDefault();
        commit(text);
      }
    } else if (event.key === 'Backspace' && !text && value.length) {
      onChange(value.slice(0, -1));
    }
  };

  const options = text.trim().length >= 1 ? suggestions.filter((item) => item.toLowerCase().includes(text.trim().toLowerCase()) && !value.includes(item)).slice(0, 8) : [];

  return (
    <div className="flex items-start gap-2 border-b border-slate-100 px-2 py-1">
      <span className="w-10 shrink-0 pt-1.5 text-[12px] text-slate-500">{label}</span>
      <div className="flex min-h-8 flex-1 flex-wrap items-center gap-1">
        {value.map((item) => (
          <span
            key={item}
            className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[12px] ${isMailAddress(item) ? 'border-slate-300 bg-slate-100 text-slate-800' : 'border-red-300 bg-red-50 text-red-700'}`}
          >
            <span className="truncate">{item}</span>
            <button type="button" aria-label={`Bỏ ${item}`} className="cursor-pointer text-slate-500 hover:text-slate-900" onClick={() => onChange(value.filter((entry) => entry !== item))}>
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          value={text}
          list={options.length ? listId : undefined}
          aria-label={label}
          autoFocus={autoFocus}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKey}
          onBlur={() => commit(text)}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData('text');
            if (/[,;\n]/.test(pasted)) {
              event.preventDefault();
              commit(pasted);
            }
          }}
          className="h-7 min-w-32 flex-1 bg-transparent text-[13px] outline-none"
        />
        {options.length ? (
          <datalist id={listId}>
            {options.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        ) : null}
      </div>
    </div>
  );
}
