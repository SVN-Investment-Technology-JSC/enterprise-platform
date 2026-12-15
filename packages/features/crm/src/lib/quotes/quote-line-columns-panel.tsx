'use client';

/**
 * Hộp "Cột" của bảng dòng hàng báo giá: nằm ngay trên bảng, đóng khi bấm ra ngoài hoặc Esc. Mỗi thao tác lưu TỨC THÌ vào báo
 * giá (không có nút Lưu, đóng hộp không mất gì):
 * - Cột có sẵn của bảng (Tồn khả dụng, Đơn giá gốc, Nguồn giá, Chiết khấu, Thành tiền, VAT, giá vốn...): bật/tắt theo từng
 *   báo giá (cột tắt cũng không in). Số thứ tự, Mặt hàng, Số lượng luôn hiện.
 * - Cột thêm nhanh: thêm (chỉ cần tên; ô trong bảng là văn bản tự do), đổi tên, ẩn/hiện, đổi thứ tự, xoá, và ô "Lưu dùng
 *   lại" (theo từng tài khoản) để báo giá sau của chính người dùng tự có sẵn cột.
 * Bố cục theo bề rộng của hộp (container query): hẹp thì công cụ của mỗi cột xuống dòng dưới tên cột.
 */
import {
  QUOTE_LINE_COLUMNS_MAX,
  QUOTE_LINE_COLUMN_LABEL_MAX,
  QUOTE_LINE_STANDARD_COLUMNS,
  type QuoteLineColumn,
  type QuoteSavedColumn,
  type SaveQuoteLineColumn,
} from '@enterprise-platform/contracts-crm';
import { toast } from '@enterprise-platform/shared-ui';
import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import styles from '../sales.module.scss';
import { IconAction } from '../ui';
import { checkColumnLabel } from './quote-line-extras.model';
import { foldName } from './use-my-saved-lines';
import local from './quote-workspace.module.scss';

export interface ColumnsPatch {
  readonly lineColumns?: SaveQuoteLineColumn[];
  readonly hiddenLineColumns?: string[];
}

/** Thuộc tính đánh dấu nút mở hộp: bấm nút không tính là "bấm ra ngoài". */
export const COLUMNS_TOGGLE_ATTR = 'data-columns-toggle';

const asSave = (column: QuoteLineColumn): SaveQuoteLineColumn => ({ id: column.id, label: column.label, type: column.type, visible: column.visible });

export function QuoteLineColumnsPanel({
  columns,
  hidden,
  costHidden,
  saved,
  onApply,
  onSaveSaved,
  onClose,
}: {
  columns: readonly QuoteLineColumn[];
  /** Khoá cột có sẵn đang tắt ở báo giá này. */
  hidden: readonly string[];
  /** Người xem không có quyền xem giá vốn: không có cột giá vốn, biên để bật/tắt. */
  costHidden: boolean;
  /** Cột dùng lại của người dùng; `undefined` khi chưa tải được (ô tick bị khoá, có lý do). */
  saved: readonly QuoteSavedColumn[] | undefined;
  /** Lưu ngay vào báo giá; trả câu lỗi, rỗng là xong. */
  onApply: (patch: ColumnsPatch) => Promise<string | undefined>;
  /** Lưu danh sách dùng lại của người dùng; trả câu lỗi, rỗng là xong. */
  onSaveSaved: (next: QuoteSavedColumn[]) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  /** Tên đang sửa dở theo id cột. */
  const [edits, setEdits] = useState<Record<string, string>>({});
  /** Tên cột mới đang gõ (`null`: không có hàng thêm). */
  const [adding, setAdding] = useState<string | null>(null);
  const flushRef = useRef<() => void>(() => undefined);
  // Sự kiện React nổi từ cả cửa sổ xác nhận xoá (dựng ở cổng riêng) lên hộp: đánh dấu để không coi là bấm ra ngoài.
  const insideRef = useRef(false);

  const run = async (patch: ColumnsPatch): Promise<boolean> => {
    const failure = await onApply(patch);
    if (failure) toast.error(failure);
    return !failure;
  };

  const rename = async (column: QuoteLineColumn, text: string) => {
    setEdits(({ [column.id]: _drop, ...rest }) => rest);
    const label = text.replace(/\s+/g, ' ').trim();
    if (label === column.label) return;
    const problem = checkColumnLabel(label, columns, column.id);
    if (problem) return void toast.error(problem);
    const ok = await run({ lineColumns: columns.map((item) => (item.id === column.id ? { ...asSave(item), label } : asSave(item))) });
    // Cột đã tick "Lưu dùng lại" thì bản đã lưu đổi tên theo.
    if (ok && saved?.some((item) => foldName(item.label) === foldName(column.label))) {
      const failure = await onSaveSaved(saved.map((item) => (foldName(item.label) === foldName(column.label) ? { label, type: item.type } : item)));
      if (failure) toast.error(failure);
    }
  };

  const addColumn = async (text: string): Promise<boolean> => {
    const label = text.replace(/\s+/g, ' ').trim();
    if (!label) return false;
    const problem = checkColumnLabel(label, columns);
    if (problem) {
      toast.error(problem);
      return false;
    }
    return run({ lineColumns: [...columns.map(asSave), { label, type: 'TEXT', visible: true }] });
  };

  // Đóng hộp không được làm mất tên đang gõ dở: lưu nốt rồi mới đóng (sự kiện nhấn chuột chạy trước khi ô nhập mất tiêu điểm).
  flushRef.current = () => {
    if (adding?.trim()) void addColumn(adding);
    for (const [id, text] of Object.entries(edits)) {
      const column = columns.find((item) => item.id === id);
      if (column) void rename(column, text);
    }
  };
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (insideRef.current) {
        insideRef.current = false;
        return;
      }
      if (!target || root.current?.contains(target) || target.closest(`[${COLUMNS_TOGGLE_ATTR}]`)) return;
      flushRef.current();
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      flushRef.current();
      onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const toggleStandard = (key: string, show: boolean) =>
    void run({ hiddenLineColumns: show ? hidden.filter((item) => item !== key) : [...hidden, key] });
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= columns.length) return;
    const next = columns.map(asSave);
    [next[index], next[target]] = [next[target], next[index]];
    void run({ lineColumns: next });
  };
  const isSaved = (column: QuoteLineColumn) => Boolean(saved?.some((item) => foldName(item.label) === foldName(column.label)));
  const toggleSaved = async (column: QuoteLineColumn, on: boolean) => {
    if (!saved) return;
    const rest = saved.filter((item) => foldName(item.label) !== foldName(column.label));
    const failure = await onSaveSaved(on ? [...rest, { label: column.label, type: column.type }] : rest);
    if (failure) toast.error(failure);
  };

  const standard = QUOTE_LINE_STANDARD_COLUMNS.filter((column) => !(column.costOnly && costHidden));
  const full = columns.length >= QUOTE_LINE_COLUMNS_MAX;

  return (
    <div className={local.colPanel} ref={root} role="group" aria-label="Cột của bảng dòng hàng" onMouseDown={() => (insideRef.current = true)}>
      <div className={local.colPanelHead}>
        <strong>Cột của bảng dòng hàng</strong>
        <span className={styles.muted}>Thay đổi lưu ngay cho báo giá này.</span>
        <button type="button" className={local.colClose} aria-label="Đóng hộp cột" onClick={() => { flushRef.current(); onClose(); }}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <fieldset className={local.colSection}>
        <legend>Cột có sẵn</legend>
        <div className={local.colChecks}>
          {standard.map((column) => (
            <label key={column.key} className={local.colCheck}>
              <input type="checkbox" checked={!hidden.includes(column.key)} onChange={(event) => toggleStandard(column.key, event.target.checked)} />
              <span>{column.label}</span>
            </label>
          ))}
        </div>
        <p className={styles.muted}>Số thứ tự, Mặt hàng và Số lượng luôn hiện. Cột tắt cũng không in.</p>
      </fieldset>

      <fieldset className={local.colSection}>
        <legend>Cột thêm nhanh</legend>
        {columns.length ? (
          <div className={local.colRows}>
            {columns.map((column, index) => {
              const ticked = isSaved(column);
              const blocked = saved === undefined ? 'Đang tải danh sách đã lưu của bạn' : undefined;
              return (
                <div key={column.id} className={local.colRow}>
                  <input
                    className={`${styles.input} ${local.colName}`}
                    value={edits[column.id] ?? column.label}
                    maxLength={QUOTE_LINE_COLUMN_LABEL_MAX}
                    aria-label={`Tên cột ${index + 1}`}
                    autoComplete="off"
                    onChange={(event) => setEdits((current) => ({ ...current, [column.id]: event.target.value }))}
                    onBlur={(event) => void rename(column, event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                      else if (event.key === 'Escape') {
                        event.stopPropagation();
                        setEdits(({ [column.id]: _drop, ...rest }) => rest);
                      }
                    }}
                  />
                  <div className={local.colTools}>
                    <label className={blocked ? `${local.saveTick} ${local.saveTickBlocked}` : local.saveTick} title={blocked ?? 'Chỉ lưu cho tài khoản của bạn: báo giá sau của bạn tự có cột này'}>
                      <input type="checkbox" aria-label={`Lưu dùng lại cột ${index + 1}`} disabled={Boolean(blocked)} checked={ticked} onChange={(event) => void toggleSaved(column, event.target.checked)} />
                      <span>Lưu dùng lại</span>
                    </label>
                    <span className={local.fieldButtons}>
                      <IconAction
                        label={column.visible ? `Ẩn cột ${index + 1}` : `Hiện cột ${index + 1}`}
                        icon={column.visible ? <Eye size={15} /> : <EyeOff size={15} />}
                        onClick={() => void run({ lineColumns: columns.map((item) => (item.id === column.id ? { ...asSave(item), visible: !item.visible } : asSave(item))) })}
                      />
                      <IconAction label={`Đưa cột ${index + 1} lên`} icon={<ArrowUp size={15} />} disabled={index === 0} onClick={() => move(index, -1)} />
                      <IconAction label={`Đưa cột ${index + 1} xuống`} icon={<ArrowDown size={15} />} disabled={index === columns.length - 1} onClick={() => move(index, 1)} />
                      <IconAction
                        label={`Xoá cột ${column.label}`}
                        icon={<Trash2 size={15} />}
                        danger
                        confirm={{ title: `Xoá cột "${column.label}"?`, description: 'Giá trị đã nhập ở cột này bị xoá.', okText: 'Xoá', onConfirm: () => void run({ lineColumns: columns.filter((item) => item.id !== column.id).map(asSave) }) }}
                      />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className={styles.muted}>Chưa có cột thêm nhanh. Bấm "Thêm cột", gõ tên cột rồi nhập giá trị từng dòng ngay trong bảng.</p>
        )}
        {adding !== null ? (
          <input
            className={`${styles.input} ${local.colName}`}
            value={adding}
            maxLength={QUOTE_LINE_COLUMN_LABEL_MAX}
            placeholder="Tên cột mới, Enter để thêm"
            aria-label="Tên cột mới"
            autoComplete="off"
            ref={(element) => element?.focus()}
            onChange={(event) => setAdding(event.target.value)}
            onBlur={() => {
              const text = adding;
              setAdding(null);
              if (text.trim()) void addColumn(text);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                const text = adding;
                setAdding('');
                if (text.trim()) void addColumn(text);
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                setAdding(null);
              }
            }}
          />
        ) : null}
        <div className={local.fieldFoot}>
          <button type="button" className={styles.buttonGhost} disabled={full} title={`Tối đa ${QUOTE_LINE_COLUMNS_MAX} cột`} onClick={() => setAdding('')}>
            <Plus size={14} aria-hidden="true" /> Thêm cột
          </button>
          <span className={styles.muted}>Lưu dùng lại chỉ áp cho tài khoản của bạn.</span>
        </div>
      </fieldset>
    </div>
  );
}
