'use client';

import { FileSpreadsheet, Upload, X } from 'lucide-react';
import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { cn } from '../ui/cn';

/**
 * Ô kéo thả tệp: kéo tệp vào hoặc bấm để chọn. Chỉ nhận một tệp; việc kiểm tra nội dung tệp do nơi dùng làm
 * (`onFile`), ô này chỉ giữ giao diện, trạng thái kéo và tệp đang chọn.
 */
export function ImportFileDropzone({
  accept,
  fileName,
  hint,
  disabled,
  ariaLabel,
  onFile,
  onClear,
}: {
  /** Giá trị cho thuộc tính accept của ô chọn tệp, ví dụ ".xlsx,.xls,.csv". */
  accept: string;
  /** Tên tệp đang chọn; có thì ô hiện tệp thay vì lời mời kéo thả. */
  fileName?: string;
  /** Dòng nhỏ dưới lời mời, ví dụ giới hạn loại và dung lượng. */
  hint: string;
  disabled?: boolean;
  ariaLabel: string;
  onFile: (file: File) => void;
  onClear?: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const open = () => {
    if (!disabled) inputRef.current?.click();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
    }
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    const file = event.dataTransfer.files?.[0];
    if (file) onFile(file);
  };

  return (
    <div>
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-label={`Vùng kéo thả: ${ariaLabel}`}
        aria-disabled={disabled || undefined}
        onClick={open}
        onKeyDown={onKeyDown}
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn(
          'flex min-h-[180px] cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-8 text-center outline-none transition-colors',
          'focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-100',
          dragging ? 'border-blue-500 bg-blue-50' : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50',
          disabled && 'cursor-not-allowed opacity-50',
        )}
      >
        <span className="flex h-12 w-12 items-center justify-center rounded-full border border-slate-100 bg-white text-slate-600 shadow-sm">
          {fileName ? <FileSpreadsheet size={22} aria-hidden="true" /> : <Upload size={22} aria-hidden="true" />}
        </span>
        {fileName ? (
          <>
            <span className="max-w-full truncate text-sm font-semibold text-slate-900" title={fileName}>
              {fileName}
            </span>
            <span className="text-xs text-slate-500">Kéo tệp khác vào đây hoặc bấm để đổi tệp</span>
          </>
        ) : (
          <>
            <span className="text-sm text-slate-600">Kéo thả tệp vào đây, hoặc bấm để chọn tệp</span>
            <span className="text-xs text-slate-400">{hint}</span>
          </>
        )}
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          tabIndex={-1}
          className="hidden"
          aria-label={ariaLabel}
          disabled={disabled}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Cho phép chọn lại đúng tệp vừa chọn (sau khi sửa tệp) bằng cách xoá giá trị cũ.
            event.target.value = '';
            if (file) onFile(file);
          }}
        />
      </div>
      {fileName && onClear ? (
        <button
          type="button"
          onClick={onClear}
          disabled={disabled}
          className="mt-2 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"
        >
          <X size={12} aria-hidden="true" />
          Bỏ tệp này
        </button>
      ) : null}
    </div>
  );
}
