'use client';

import { isMailAddress, splitMailAddresses, type MailContactSuggestion } from '@enterprise-platform/contracts-mail';
import { X } from 'lucide-react';
import { useEffect, useState, type KeyboardEvent } from 'react';

/** Nguồn nhỏ bên cạnh mỗi gợi ý. */
export const SOURCE_LABEL: Record<MailContactSuggestion['source'], string> = { history: 'Đã liên hệ', directory: 'Nhân sự', group: 'Nhóm', contact: 'Danh bạ', crm: 'CRM' };

export interface RecipientInputProps {
  readonly label: string;
  readonly value: readonly string[];
  readonly onChange: (next: string[]) => void;
  /** Gợi ý địa chỉ (từ thư đã gửi/nhận, danh bạ). */
  readonly suggestions?: readonly string[];
  /** Tra gợi ý từ máy chủ (thư đã gửi, danh bạ nhân sự, nhóm người nhận). */
  readonly lookup?: (text: string) => Promise<readonly MailContactSuggestion[]>;
  readonly autoFocus?: boolean;
}

/** Ô nhập người nhận dạng thẻ: Enter, dấu phẩy, chấm phẩy hoặc rời ô để chốt; địa chỉ sai hiện đỏ. */
export function RecipientInput({ label, value, onChange, suggestions = [], lookup, autoFocus }: RecipientInputProps) {
  const [text, setText] = useState('');
  const [remote, setRemote] = useState<readonly MailContactSuggestion[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!lookup || text.trim().length < 1) {
      setRemote([]);
      return;
    }
    let cancelled = false;
    const handle = window.setTimeout(() => {
      void lookup(text.trim())
        .then((list) => !cancelled && setRemote(list))
        .catch(() => !cancelled && setRemote([]));
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [lookup, text]);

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

  const local: MailContactSuggestion[] = text.trim().length >= 1 ? suggestions.filter((item) => item.toLowerCase().includes(text.trim().toLowerCase()) && !value.includes(item)).slice(0, 5).map((address) => ({ name: '', address, source: 'history' as const })) : [];
  const options = [...remote, ...local.filter((item) => !remote.some((entry) => entry.address.toLowerCase() === item.address.toLowerCase()))].filter((item) => !value.includes(item.address)).slice(0, 10);

  return (
    <div className="relative flex items-start gap-2 border-b border-slate-100 px-2 py-1">
      <span className="w-14 shrink-0 whitespace-nowrap pt-1.5 text-[12px] text-slate-500">{label}</span>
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
          aria-label={label}
          autoFocus={autoFocus}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKey}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => { commit(text); setOpen(false); }, 150)}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData('text');
            if (/[,;\n]/.test(pasted)) {
              event.preventDefault();
              commit(pasted);
            }
          }}
          className="h-7 min-w-16 flex-1 bg-transparent text-[13px] outline-none"
        />
        {open && options.length ? (
          <ul role="listbox" aria-label={`Gợi ý ${label}`} className="absolute left-16 top-full z-40 max-h-60 w-80 max-w-[90vw] overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-lg">
            {options.map((item) => (
              <li key={`${item.source}:${item.address}`}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="flex w-full cursor-pointer flex-col px-3 py-1 text-left hover:bg-slate-100"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => commit(item.address)}
                >
                  <span className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate text-[13px] text-slate-800">{item.name || item.address}</span>
                    <span className="shrink-0 rounded bg-slate-100 px-1 text-[10px] text-slate-500" data-source={item.source}>{SOURCE_LABEL[item.source]}</span>
                  </span>
                  {item.name ? <span className="truncate text-[11px] text-slate-500">{item.address}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
