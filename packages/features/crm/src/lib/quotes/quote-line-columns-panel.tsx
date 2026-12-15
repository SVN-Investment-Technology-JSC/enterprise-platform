'use client';

/**
 * Hộp "Cột" của bảng dòng hàng báo giá: MỘT danh sách gồm mọi cột (cột chuẩn của bảng và cột thêm nhanh) theo đúng thứ tự
 * hiển thị ở bảng, bản xem trước, in, PDF, Word. Nằm ngay trên bảng, đóng khi bấm ra ngoài hoặc Esc; mọi thao tác lưu TỨC THÌ
 * vào báo giá này (không có nút Lưu):
 * - Kéo tay nắm ⋮⋮ hoặc bấm ↑ ↓ để đổi vị trí; ô tick bật/tắt hiển thị (STT, Mặt hàng, Số lượng kéo được nhưng không tắt được).
 * - Cột thêm nhanh: đặt tên, chèn sau cột chọn (mặc định cuối bảng), đổi tên, xoá; "Lưu dùng lại" đưa cột vào bố cục mặc định.
 * - "Lưu làm mặc định của tôi": thứ tự, cột bật/tắt và các cột thêm nhanh đã tick thành bố cục mặc định của chính tài khoản này
 *   (báo giá mới tự áp). "Khôi phục mặc định": thứ tự và ẩn hiện gốc cho báo giá này.
 * Bố cục theo bề rộng của hộp (container query): hẹp thì công cụ của mỗi hàng xuống dòng dưới tên cột.
 */
import {
  QUOTE_LINE_COLUMNS_MAX,
  QUOTE_LINE_COLUMN_LABEL_MAX,
  type QuoteLineColumn,
  type QuoteSavedColumn,
  type QuoteSavedLayoutItem,
  type SaveQuoteLineColumn,
} from '@enterprise-platform/contracts-crm';
import { toast } from '@enterprise-platform/shared-ui';
import { ArrowDown, ArrowUp, CircleHelp, GripVertical, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import styles from '../sales.module.scss';
import { IconAction } from '../ui';
import { buildSavedLayout, checkColumnLabel, columnRows, moveBefore, moveToken, newColumnId } from './quote-line-extras.model';
import { foldName } from './use-my-saved-lines';
import local from './quote-workspace.module.scss';

export interface ColumnsPatch {
  readonly lineColumns?: SaveQuoteLineColumn[];
  readonly hiddenLineColumns?: string[];
  /** `null`: thứ tự mặc định. */
  readonly lineColumnOrder?: string[] | null;
}

/** Thuộc tính đánh dấu nút mở hộp: bấm nút không tính là "bấm ra ngoài". */
export const COLUMNS_TOGGLE_ATTR = 'data-columns-toggle';

const END = '__end';
const asSave = (column: QuoteLineColumn): SaveQuoteLineColumn => ({ id: column.id, label: column.label, type: column.type, visible: column.visible });

export function QuoteLineColumnsPanel({
  order,
  columns,
  hidden,
  costHidden,
  savedLayout,
  legacySaved,
  onApply,
  onSaveLayout,
  onClose,
}: {
  /** Thứ tự đầy đủ của mọi cột (`QuoteFormData.lineColumnOrder`). */
  order: readonly string[];
  columns: readonly QuoteLineColumn[];
  /** Khoá cột chuẩn đang tắt ở báo giá này. */
  hidden: readonly string[];
  /** Người xem không có quyền xem giá vốn: không có hàng giá vốn, biên. */
  costHidden: boolean;
  /** Bố cục mặc định đã lưu của người dùng; `undefined` khi chưa tải được (nút lưu và ô tick bị khoá, có lý do). */
  savedLayout: readonly QuoteSavedLayoutItem[] | undefined;
  /** Cột "Lưu dùng lại" kiểu cũ (chưa có bố cục): coi là đã tick. */
  legacySaved: readonly QuoteSavedColumn[] | undefined;
  /** Lưu ngay vào báo giá; trả câu lỗi, rỗng là xong. */
  onApply: (patch: ColumnsPatch) => Promise<string | undefined>;
  /** Lưu (hoặc bỏ, khi rỗng) bố cục mặc định của người dùng; trả câu lỗi, rỗng là xong. */
  onSaveLayout: (items: QuoteSavedLayoutItem[]) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  /** Tên đang sửa dở theo id cột. */
  const [edits, setEdits] = useState<Record<string, string>>({});
  /** Tên cột mới đang gõ (`null`: không có hàng thêm) và cột để chèn sau. */
  const [adding, setAdding] = useState<string | null>(null);
  const [after, setAfter] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const flushRef = useRef<() => void>(() => undefined);
  // Sự kiện React nổi từ cả cửa sổ xác nhận xoá (dựng ở cổng riêng) lên hộp: đánh dấu để không coi là bấm ra ngoài.
  const insideRef = useRef(false);

  const rows = useMemo(() => columnRows(order, columns, hidden, costHidden), [order, columns, hidden, costHidden]);
  const shown = rows.map((row) => row.token);
  const hasSaved = Boolean(savedLayout?.length);
  const tickedNames = useMemo(
    () => new Set((savedLayout?.length ? savedLayout.flatMap((item) => (item.kind === 'col' ? [foldName(item.label)] : [])) : (legacySaved ?? []).map((item) => foldName(item.label)))),
    [savedLayout, legacySaved],
  );
  const loaded = savedLayout !== undefined && legacySaved !== undefined;

  const run = async (patch: ColumnsPatch): Promise<boolean> => {
    const failure = await onApply(patch);
    if (failure) toast.error(failure);
    return !failure;
  };
  const saveLayout = async (names: ReadonlySet<string>, cols: readonly QuoteLineColumn[] = columns, notice?: string) => {
    const failure = await onSaveLayout(buildSavedLayout(order, cols, hidden, names));
    if (failure) toast.error(failure);
    else if (notice) toast.success(notice);
  };

  const rename = async (column: QuoteLineColumn, text: string) => {
    setEdits(({ [column.id]: _drop, ...rest }) => rest);
    const label = text.replace(/\s+/g, ' ').trim();
    if (label === column.label) return;
    const problem = checkColumnLabel(label, columns, column.id);
    if (problem) return void toast.error(problem);
    const ok = await run({ lineColumns: columns.map((item) => (item.id === column.id ? { ...asSave(item), label } : asSave(item))) });
    // Cột đã tick thì bố cục đã lưu đổi tên theo.
    if (ok && tickedNames.has(foldName(column.label))) {
      const names = new Set([...tickedNames].filter((name) => name !== foldName(column.label)).concat(foldName(label)));
      await saveLayout(names, columns.map((item) => (item.id === column.id ? { ...item, label } : item)));
    }
  };

  const addColumn = async (text: string, afterToken: string | null): Promise<boolean> => {
    const label = text.replace(/\s+/g, ' ').trim();
    if (!label) return false;
    const problem = checkColumnLabel(label, columns);
    if (problem) {
      toast.error(problem);
      return false;
    }
    const id = newColumnId();
    // Cột mới chèn ngay sau cột đã chọn (mặc định cuối bảng) và kéo đi chỗ khác được.
    const nextOrder = afterToken ? moveBefore(order, id, null, afterToken) : [...order, id];
    return run({ lineColumns: [...columns.map(asSave), { id, label, type: 'TEXT', visible: true }], lineColumnOrder: nextOrder });
  };

  // Đóng hộp không được làm mất tên đang gõ dở: lưu nốt rồi mới đóng (sự kiện nhấn chuột chạy trước khi ô nhập mất tiêu điểm).
  flushRef.current = () => {
    if (adding?.trim()) void addColumn(adding, after);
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

  const setVisible = (row: (typeof rows)[number], visible: boolean) => {
    if (row.fixed) return;
    if (row.kind === 'col' && row.column) {
      void run({ lineColumns: columns.map((item) => (item.id === row.id ? { ...asSave(item), visible } : asSave(item))) });
    } else {
      void run({ hiddenLineColumns: visible ? hidden.filter((key) => key !== row.id) : [...hidden, row.id] });
    }
  };
  const move = (token: string, delta: -1 | 1) => void run({ lineColumnOrder: moveToken(order, shown, token, delta) });
  const drop = (target: string | null) => {
    const token = dragging;
    setDragging(null);
    setOver(null);
    if (!token || token === target) return;
    void run({ lineColumnOrder: moveBefore(order, token, target) });
  };
  const toggleTick = (column: QuoteLineColumn, on: boolean) => {
    const names = new Set(tickedNames);
    if (on) names.add(foldName(column.label));
    else names.delete(foldName(column.label));
    void saveLayout(names);
  };
  const reset = () =>
    void run({ hiddenLineColumns: [], lineColumnOrder: null, lineColumns: columns.map((column) => ({ ...asSave(column), visible: true })) }).then((ok) => ok && toast.success('Đã khôi phục bố cục mặc định.'));

  const full = columns.length >= QUOTE_LINE_COLUMNS_MAX;
  const blockedSave = !loaded ? 'Đang tải bố cục đã lưu của bạn' : undefined;
  const afterValue = after && shown.includes(after) ? after : END;

  return (
    <div className={local.colPanel} ref={root} role="group" aria-label="Cột của bảng dòng hàng" onMouseDown={() => (insideRef.current = true)}>
      <div className={local.colPanelHead}>
        <strong>Cột của bảng dòng hàng</strong>
        <span
          className={local.colHelp}
          tabIndex={0}
          role="img"
          aria-label="Giải thích"
          title="Danh sách theo đúng thứ tự hiển thị ở bảng, xem trước, in, PDF, Word của báo giá này. Mọi thay đổi lưu ngay. Lưu làm mặc định: bố cục (thứ tự, cột bật/tắt, cột thêm nhanh đã tick Lưu dùng lại) chỉ cho tài khoản của bạn, báo giá mới tự áp."
        >
          <CircleHelp size={15} aria-hidden="true" />
        </span>
        <button type="button" className={local.colClose} aria-label="Đóng hộp cột" onClick={() => { flushRef.current(); onClose(); }}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className={local.colRows} role="list" onDragOver={(event) => dragging && event.preventDefault()}>
        {rows.map((row, index) => {
          const ticked = row.kind === 'col' && tickedNames.has(foldName(row.label));
          const classes = [local.colRow, selected === row.token ? local.colRowSelected : '', over === row.token && dragging ? local.colRowOver : ''].filter(Boolean).join(' ');
          return (
            <div
              key={row.token}
              role="listitem"
              className={classes}
              onMouseDown={() => setSelected(row.token)}
              onFocus={() => setSelected(row.token)}
              onDragOver={(event) => {
                if (!dragging) return;
                event.preventDefault();
                setOver(row.token);
              }}
              onDrop={(event) => {
                event.preventDefault();
                drop(row.token);
              }}
            >
              <div className={local.colMain}>
                <span
                  className={local.colGrip}
                  draggable
                  role="button"
                  tabIndex={-1}
                  aria-label={`Kéo cột ${row.label} để đổi vị trí`}
                  title="Kéo để đổi vị trí"
                  onDragStart={(event) => {
                    setDragging(row.token);
                    try {
                      event.dataTransfer.setData('text/plain', row.token);
                      event.dataTransfer.effectAllowed = 'move';
                    } catch {
                      // một số trình duyệt không cho ghi dữ liệu kéo
                    }
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setOver(null);
                  }}
                >
                  <GripVertical size={16} aria-hidden="true" />
                </span>
                <label className={local.colShow} title={row.fixed ? 'Cột bắt buộc, luôn hiện' : undefined}>
                  <input type="checkbox" aria-label={`Hiện cột ${row.label}`} checked={row.visible} disabled={row.fixed} onChange={(event) => setVisible(row, event.target.checked)} />
                </label>
                {row.kind === 'col' && row.column ? (
                  <input
                    className={`${styles.input} ${local.colName}`}
                    value={edits[row.id] ?? row.label}
                    maxLength={QUOTE_LINE_COLUMN_LABEL_MAX}
                    aria-label={`Tên cột ${row.label}`}
                    autoComplete="off"
                    onChange={(event) => setEdits((current) => ({ ...current, [row.id]: event.target.value }))}
                    onBlur={(event) => row.column && void rename(row.column, event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                      else if (event.key === 'Escape') {
                        event.stopPropagation();
                        setEdits(({ [row.id]: _drop, ...rest }) => rest);
                      }
                    }}
                  />
                ) : (
                  <span className={local.colLabel}>{row.label}</span>
                )}
              </div>
              <div className={local.colTools}>
                {row.kind === 'col' && row.column ? (
                  <label
                    className={blockedSave ? `${local.saveTick} ${local.saveTickBlocked}` : local.saveTick}
                    title={blockedSave ?? 'Đưa cột này vào bố cục mặc định của bạn (chỉ tài khoản của bạn), báo giá mới tự có'}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Lưu dùng lại cột ${row.label}`}
                      disabled={Boolean(blockedSave)}
                      checked={ticked}
                      onChange={(event) => row.column && toggleTick(row.column, event.target.checked)}
                    />
                    <span>Lưu dùng lại</span>
                  </label>
                ) : null}
                <span className={local.fieldButtons}>
                  <IconAction label={`Đưa cột ${row.label} lên`} icon={<ArrowUp size={15} />} disabled={index === 0} onClick={() => move(row.token, -1)} />
                  <IconAction label={`Đưa cột ${row.label} xuống`} icon={<ArrowDown size={15} />} disabled={index === rows.length - 1} onClick={() => move(row.token, 1)} />
                  {row.kind === 'col' && row.column ? (
                    <IconAction
                      label={`Xoá cột ${row.label}`}
                      icon={<Trash2 size={15} />}
                      danger
                      confirm={{
                        title: `Xoá cột "${row.label}"?`,
                        description: 'Giá trị đã nhập ở cột này bị xoá.',
                        okText: 'Xoá',
                        onConfirm: () => void run({ lineColumns: columns.filter((item) => item.id !== row.id).map(asSave) }),
                      }}
                    />
                  ) : null}
                </span>
              </div>
            </div>
          );
        })}
        {dragging ? (
          <div className={`${local.colDropEnd} ${over === END ? local.colRowOver : ''}`} onDragOver={(event) => { event.preventDefault(); setOver(END); }} onDrop={(event) => { event.preventDefault(); drop(null); }}>
            Thả vào đây để đưa xuống cuối
          </div>
        ) : null}
      </div>

      {adding !== null ? (
        <div className={local.colAdd}>
          <input
            className={`${styles.input} ${local.colName}`}
            value={adding}
            maxLength={QUOTE_LINE_COLUMN_LABEL_MAX}
            placeholder="Tên cột mới"
            aria-label="Tên cột mới"
            autoComplete="off"
            ref={(element) => element?.focus()}
            onChange={(event) => setAdding(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                const text = adding;
                setAdding('');
                if (text.trim()) void addColumn(text, afterValue === END ? null : afterValue);
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                setAdding(null);
              }
            }}
          />
          <label className={local.colAfter}>
            <span>Chèn sau</span>
            <select className={styles.input} aria-label="Chèn sau cột" value={afterValue} onChange={(event) => setAfter(event.target.value === END ? null : event.target.value)}>
              <option value={END}>Cuối bảng</option>
              {rows.map((row) => (
                <option key={row.token} value={row.token}>
                  {row.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={styles.buttonPrimary}
            onClick={() => {
              const text = adding;
              setAdding(null);
              if (text.trim()) void addColumn(text, afterValue === END ? null : afterValue);
            }}
          >
            Thêm
          </button>
        </div>
      ) : null}

      <div className={local.colFoot}>
        <button
          type="button"
          className={styles.buttonGhost}
          disabled={full}
          title={`Cột thêm nhanh tối đa ${QUOTE_LINE_COLUMNS_MAX}; chèn sau cột đang chọn`}
          onClick={() => {
            setAfter(selected);
            setAdding('');
          }}
        >
          <Plus size={14} aria-hidden="true" /> Thêm cột
        </button>
        <span className={local.colFootGap} />
        <button type="button" className={styles.buttonGhost} onClick={reset}>
          Khôi phục mặc định
        </button>
        <button
          type="button"
          className={styles.buttonGhost}
          disabled={Boolean(blockedSave)}
          title={blockedSave ?? 'Lưu thứ tự, cột bật/tắt và các cột thêm nhanh đã tick làm mặc định của tài khoản bạn'}
          onClick={() => void saveLayout(tickedNames, columns, 'Đã lưu bố cục làm mặc định của bạn.')}
        >
          Lưu làm mặc định của tôi
        </button>
        {hasSaved ? (
          <button type="button" className={styles.linkButton} title="Báo giá mới sẽ dùng bố cục gốc" onClick={() => void onSaveLayout([]).then((failure) => (failure ? toast.error(failure) : toast.success('Đã bỏ bố cục mặc định của bạn.')))}>
            Bỏ bố cục đã lưu
          </button>
        ) : null}
      </div>
    </div>
  );
}
