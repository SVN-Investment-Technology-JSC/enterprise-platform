'use client';

import { useEffect, useRef, useState } from 'react';
import { Choice } from './choice';
import { useDebounced } from './use-debounced';

export interface RemoteOption {
  readonly value: string;
  readonly label: string;
  /** Dự án của mục (thư mục dự án), cho nơi dùng suy ra phạm vi mà không phải tải thêm. */
  readonly projectId?: string;
}

export interface RemoteChoiceProps {
  readonly label: string;
  /** Giá trị đang chọn (rỗng là chưa chọn). */
  readonly value: string;
  /** Nhãn của giá trị đang chọn, để ô hiện được khi danh sách tìm chưa chứa nó. */
  readonly selectedLabel?: string;
  readonly emptyOption?: string;
  readonly placeholder?: string;
  readonly required?: boolean;
  readonly disabled?: boolean;
  /** Tìm ở máy chủ theo chữ đang gõ (rỗng: danh sách mặc định). */
  readonly search: (text: string) => Promise<readonly RemoteOption[]>;
  /** Khoá làm mới: đổi thì xoá cache kết quả và tìm lại (vd đổi phạm vi tìm). */
  readonly scopeKey?: string;
  readonly onChange: (option: RemoteOption | undefined) => void;
}

/**
 * Ô chọn mà danh sách quá dài để tải hết (hàng nghìn thư mục, hàng trăm dự án): gõ để tìm ở máy chủ, mỗi lần tối đa vài chục
 * kết quả. Cùng giao diện `Choice` như mọi ô chọn của Workspace.
 */
export function RemoteChoice({
  label,
  value,
  selectedLabel,
  emptyOption,
  placeholder,
  required,
  disabled,
  search,
  scopeKey,
  onChange,
}: RemoteChoiceProps) {
  const [text, setText] = useState('');
  const [results, setResults] = useState<readonly RemoteOption[]>([]);
  const debounced = useDebounced(text, 250);
  const searchRef = useRef(search);
  searchRef.current = search;
  /** Giữ nhãn của mục đã chọn kể cả khi kết quả tìm mới không còn chứa nó. */
  const picked = useRef<RemoteOption | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    searchRef.current(debounced.trim()).then(
      (items) => alive && setResults(items),
      () => alive && setResults([]),
    );
    return () => {
      alive = false;
    };
  }, [debounced, scopeKey]);

  const current =
    value && !results.some((option) => option.value === value)
      ? [{ value, label: picked.current?.value === value ? picked.current.label : (selectedLabel ?? value) }]
      : [];

  return (
    <Choice
      label={label}
      value={value}
      emptyOption={emptyOption}
      placeholder={placeholder}
      required={required}
      disabled={disabled}
      options={[...current, ...results]}
      onSearchChange={setText}
      onChange={(next) => {
        const option = [...current, ...results].find((item) => item.value === next);
        picked.current = option;
        onChange(option && next ? option : undefined);
      }}
    />
  );
}
