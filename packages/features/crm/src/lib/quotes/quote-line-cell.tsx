'use client';

/**
 * Ô của cột thêm nhanh trong bảng dòng hàng (kiểu Excel): gõ trực tiếp, Enter hoặc rời ô là lưu, Enter còn nhảy xuống ô cùng
 * cột ở dòng kế; Shift+Enter xuống dòng trong ô. Ô là văn bản tự do (nhiều dòng, tự giãn); cột cũ kiểu số, tiền (gõ 10000 hiện
 * 10.000), ngày vẫn nhập đúng kiểu. Chỉ xem (báo giá khoá, người chỉ có quyền xem) thì hiện chữ.
 * Nội dung luôn là chữ thuần (React tự thoát ký tự), không dùng `dangerouslySetInnerHTML`.
 */
import { QUOTE_LINE_COLUMN_VALUE_MAX, type QuoteLineCellValue, type QuoteLineColumn } from '@enterprise-platform/contracts-crm';
import { VnNumberInput, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { useEffect, useRef, useState } from 'react';
import { AutoTextarea } from './quote-extra-fields';
import { cellDisplay, cellEditText, parseCellText } from './quote-line-extras.model';
import local from './quote-workspace.module.scss';

/** Lưu một ô; trả câu lỗi (rỗng là đã lưu). */
export type CellCommit = (value: QuoteLineCellValue | null) => Promise<string | undefined>;

/** Nhảy xuống ô cùng cột ở dòng kế (theo thứ tự đang hiện của bảng). */
function focusBelow(input: HTMLElement, columnId: string) {
  const row = input.closest('tr');
  let next = row?.nextElementSibling ?? null;
  while (next) {
    const target = next.querySelector<HTMLElement>(`[data-cell-col="${columnId}"]`);
    if (target) {
      target.focus();
      return;
    }
    next = next.nextElementSibling;
  }
}

export function LineCell({
  column,
  value,
  editable,
  label,
  align = 'left',
  commit,
}: {
  column: QuoteLineColumn;
  value: QuoteLineCellValue | undefined;
  editable: boolean;
  /** Tên đọc màn hình của ô ("Dòng 3, cột Bảo hành"). */
  label: string;
  /** Canh lề của cả cột (số canh phải). */
  align?: 'left' | 'center' | 'right';
  commit: CellCommit;
}) {
  const saved = cellEditText(value);
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  const inFlight = useRef<string | null>(null);

  if (!editable) {
    return <span className={local.preWrap} style={{ display: 'block', textAlign: align }}>{cellDisplay(column, value)}</span>;
  }

  async function save(next: string, moveFrom?: HTMLElement) {
    if (next.trim() === saved.trim()) {
      if (moveFrom) focusBelow(moveFrom, column.id);
      return;
    }
    const parsed = parseCellText(column, next);
    if (!parsed.ok) {
      toast.error(parsed.error);
      setText(saved);
      return;
    }
    // Enter rồi rời ô sinh hai lần lưu cùng giá trị: bỏ lần sau khi lần trước còn chạy.
    if (inFlight.current === next) return;
    inFlight.current = next;
    const failure = await commit(parsed.value).finally(() => {
      inFlight.current = null;
    });
    if (failure) {
      toast.error(failure);
      setText(saved);
    } else if (moveFrom) {
      focusBelow(moveFrom, column.id);
    }
  }

  const common = { 'data-cell-col': column.id, 'aria-label': label };
  if (column.type === 'DATE') {
    return (
      <span className={local.cellDate}>
        <DatePickerInput value={saved || undefined} onChange={(next) => void save(next)} height={28} aria-label={label} />
      </span>
    );
  }
  if (column.type === 'NUMBER' || column.type === 'MONEY') {
    return (
      <VnNumberInput
        {...common}
        className={`${local.cellInput} ${local.cellInputNumeric}`}
        maxDecimals={column.type === 'MONEY' ? 2 : 4}
        allowNegative
        maxLength={30}
        value={text}
        onChange={setText}
        onBlur={() => void save(text)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void save(text, event.currentTarget);
          } else if (event.key === 'Escape') setText(saved);
        }}
      />
    );
  }
  return (
    <AutoTextarea
      {...common}
      className={`${local.cellInput} ${align === 'right' ? local.cellInputNumeric : ''}`}
      value={text}
      maxPx={124}
      maxLength={QUOTE_LINE_COLUMN_VALUE_MAX}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => void save(text)}
      onKeyDown={(event) => {
        // Enter lưu và xuống ô dưới như bảng Excel; Shift+Enter xuống dòng trong ô.
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          void save(text, event.currentTarget);
        } else if (event.key === 'Escape') setText(saved);
      }}
    />
  );
}
