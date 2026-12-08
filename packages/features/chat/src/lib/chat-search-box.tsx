'use client';

import { Search, X } from 'lucide-react';
import { useRef } from 'react';
import styles from './chat.module.scss';

/**
 * Ô tìm dùng chung của cổng chat: có nút X xoá hết (hiện khi có chữ, trả focus về ô) và Esc cũng xoá; ô trống thì Esc đi tiếp
 * (cùng quy ước với ô tìm của trợ lý máy tính).
 */
export function ChatSearchBox({
  value,
  onChange,
  placeholder,
  label,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly label: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <label className={styles.search} data-chat-search="">
      <Search aria-hidden="true" />
      <input
        ref={input}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && value) {
            event.preventDefault();
            event.stopPropagation();
            onChange('');
          }
        }}
        placeholder={placeholder}
        aria-label={label}
      />
      {value ? (
        <button
          type="button"
          className={styles.pickerSearchClear}
          aria-label="Xoá tìm kiếm"
          title="Xoá tìm kiếm"
          onClick={(event) => {
            event.preventDefault();
            onChange('');
            input.current?.focus();
          }}
        >
          <X aria-hidden="true" />
        </button>
      ) : null}
    </label>
  );
}
