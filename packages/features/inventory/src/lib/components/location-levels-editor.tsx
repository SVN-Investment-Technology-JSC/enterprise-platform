'use client';

import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useState } from 'react';
import { SUGGESTED_LOCATION_LEVELS } from '../storage-location.model';
import { Button } from '../ui/button';
import { EntryCell, EntryEmpty, EntryRow, EntryTable, type EntryColumn } from '../ui/entry-table';
import { Input } from '../ui/input';

const COLUMNS: EntryColumn[] = [
  { key: 'level', header: 'Cấp', width: 80 },
  { key: 'name', header: 'Tên cấp', width: 320 },
  { key: 'actions', header: 'Thao tác', width: 140, align: 'right' },
];

/**
 * Trình soạn tên các cấp vị trí (Khu, Dãy, Kệ, Tầng, Ô...). Khác danh mục chuỗi thông thường ở chỗ THỨ TỰ là
 * ý nghĩa của dữ liệu: cấp đầu là lớn nhất, nên có nút chuyển lên xuống. Không giới hạn số cấp.
 * Đổi tên hay số cấp không đổi vị trí đã nhập, vì mỗi vị trí đã là một chuỗi hoàn chỉnh.
 */
export function LocationLevelsEditor({
  levels,
  disabled,
  onChange,
}: {
  levels: readonly string[];
  disabled?: boolean;
  onChange: (next: string[]) => void;
}) {
  const [draft, setDraft] = useState('');

  const add = () => {
    const value = draft.trim();
    if (!value) return;
    onChange([...levels, value]);
    setDraft('');
  };

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= levels.length) return;
    const next = [...levels];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-3">
      <EntryTable aria-label="Các cấp vị trí kho" columns={COLUMNS} className="max-w-2xl">
        {levels.map((level, index) => (
          <EntryRow key={`${index}-${level}`}>
            <EntryCell className="text-slate-500">Cấp {index + 1}</EntryCell>
            <EntryCell>
              <Input
                className="h-8 text-sm"
                value={level}
                disabled={disabled}
                maxLength={50}
                aria-label={`Tên cấp ${index + 1}`}
                onChange={(event) => onChange(levels.map((item, at) => (at === index ? event.target.value : item)))}
              />
            </EntryCell>
            <EntryCell align="right">
              <div className="flex items-center justify-end gap-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled || index === 0}
                  aria-label={`Chuyển cấp ${index + 1} lên`}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp size={14} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled || index === levels.length - 1}
                  aria-label={`Chuyển cấp ${index + 1} xuống`}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown size={14} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled}
                  aria-label={`Xóa cấp ${index + 1}`}
                  onClick={() => onChange(levels.filter((_, at) => at !== index))}
                >
                  <X size={14} />
                </Button>
              </div>
            </EntryCell>
          </EntryRow>
        ))}
        {levels.length === 0 ? (
          <EntryEmpty colSpan={COLUMNS.length}>Chưa chia cấp: vị trí nhập thành một chuỗi tự do.</EntryEmpty>
        ) : null}
      </EntryTable>

      <div className="flex max-w-md items-center gap-2">
        <Input
          value={draft}
          disabled={disabled}
          maxLength={50}
          placeholder="VD: Khu vực, Dãy, Kệ, Tầng, Ô chứa"
          aria-label="Tên cấp mới"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            // Enter là "thêm cấp", không kích hoạt submit của form Cài đặt bọc ngoài.
            event.preventDefault();
            add();
          }}
        />
        <Button type="button" disabled={disabled || !draft.trim()} onClick={add}>
          Thêm cấp
        </Button>
      </div>

      {levels.length === 0 ? (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => onChange([...SUGGESTED_LOCATION_LEVELS])}
          >
            Dùng mẫu gợi ý ({SUGGESTED_LOCATION_LEVELS.join(' / ')})
          </Button>
        </div>
      ) : null}
    </div>
  );
}
