'use client';

/**
 * Trường thêm nhanh ngay trong báo giá (kiểu thêm hàng Excel): bấm "Thêm trường" là có thêm một hàng Tên và Giá trị. Mọi
 * trường là văn bản tự do (ô giá trị nhiều dòng, tự giãn tới khoảng 8 dòng rồi cuộn), chỉ thuộc báo giá này, không cần cấu
 * hình trước. Enter xuống dòng trong ô giá trị; Ctrl/⌘+Enter hoặc nút "Thêm trường" thêm hàng mới. Ô "Lưu dùng lại" (theo
 * từng tài khoản) lưu tên và giá trị mặc định cho các báo giá sau của chính người dùng.
 *
 * Đổi thứ tự bằng tay nắm bên trái (kéo thả, hoặc mũi tên khi ở tay nắm), nút lên xuống, hay Alt+mũi tên ở ô Tên.
 *
 * Bố cục theo bề rộng của khối (container query), không theo cửa sổ: đủ rộng thì một hàng [Tay nắm | Tên | Giá trị | Công cụ]; hẹp thì
 * xếp thành thẻ, Tên và Giá trị đầy chiều rộng, công cụ nằm dưới cùng.
 */
import { QUOTE_EXTRA_FIELDS_MAX, QUOTE_EXTRA_FIELD_LABEL_MAX, QUOTE_EXTRA_FIELD_VALUE_MAX } from '@enterprise-platform/contracts-crm';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type TextareaHTMLAttributes } from 'react';
import { listQuoteExtraFieldLabels } from '../crm-api';
import styles from '../sales.module.scss';
import { IconAction } from '../ui';
import { foldExtraLabel, newExtraRow, type ExtraRow } from './quote-form-edit.model';
import { ReorderStatus, RowHandle, useRowReorder } from './use-row-reorder';
import { useMySavedFields, type MySavedFields } from './use-my-saved-fields';
import local from './quote-workspace.module.scss';

/** Ô nhiều dòng tự giãn theo nội dung tới `maxPx` rồi cuộn (không dùng `field-sizing` vì Safari chưa có). */
export function AutoTextarea({ maxPx = 172, value, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { maxPx?: number; value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = 'auto';
    if (element.scrollHeight) element.style.height = `${Math.min(element.scrollHeight + 2, maxPx)}px`;
  }, [value, maxPx]);
  return <textarea ref={ref} rows={1} value={value} {...rest} />;
}

export function ExtraFieldsEditor({
  rows,
  savedFields,
  onChange,
}: {
  rows: readonly ExtraRow[];
  /** Trường người dùng đã lưu dùng lại: có thì mỗi hàng có ô "Lưu dùng lại"; không có thì không hiện ô tick. */
  savedFields?: MySavedFields;
  onChange: (rows: readonly ExtraRow[]) => void;
}) {
  const listId = useId();
  const container = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<{ key: string; part: 'name' | 'value' } | null>(null);
  const [used, setUsed] = useState<readonly string[] | null>(null);
  const loading = useRef(false);

  // Gợi ý tên đã dùng: chỉ tải khi người dùng bắt đầu gõ tên (lần đầu), lỗi thì thôi (vẫn nhập tay được).
  const loadSuggestions = () => {
    if (loading.current) return;
    loading.current = true;
    listQuoteExtraFieldLabels().then(setUsed, () => setUsed([]));
  };

  useLayoutEffect(() => {
    const target = focusAfter.current;
    if (!target) return;
    focusAfter.current = null;
    container.current?.querySelector<HTMLElement>(`[data-extra="${target.part}:${target.key}"]`)?.focus();
  });

  const patch = (key: string, next: Partial<ExtraRow>) => onChange(rows.map((row) => (row.key === key ? { ...row, ...next } : row)));
  const add = () => {
    if (rows.length >= QUOTE_EXTRA_FIELDS_MAX) return;
    const row = newExtraRow();
    focusAfter.current = { key: row.key, part: 'name' };
    onChange([...rows, row]);
  };
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  const reorder = useRowReorder({
    keys: rows.map((row) => row.key),
    disabled: rows.length < 2,
    onReorder: (keys) => {
      const byKey = new Map(rows.map((row) => [row.key, row]));
      onChange(keys.flatMap((key) => byKey.get(key) ?? []));
    },
  });

  const taken = new Set(rows.map((row) => foldExtraLabel(row.label)));
  const options = (used ?? []).filter((name) => !taken.has(foldExtraLabel(name)));

  /** Lý do ô "Lưu dùng lại" bị khoá (chỉ khi thật sự không lưu được). */
  const saveBlocked = (row: ExtraRow): string | undefined =>
    !row.label.trim() ? 'Nhập tên trường trước khi lưu dùng lại' : savedFields?.fields === undefined ? 'Đang tải danh sách đã lưu của bạn' : undefined;

  return (
    <div className={local.extraBlock} ref={container}>
      {rows.length ? (
        <div className={local.fieldRows} role="group" aria-label="Trường thêm nhanh">
          {rows.map((row, index) => {
            const blocked = savedFields ? saveBlocked(row) : undefined;
            return (
              <div key={row.key} data-reorder-row="" className={`${local.fieldRow} ${reorder.rowClass(row.key)}`} {...reorder.rowProps(row.key)}>
                <RowHandle label={`Đổi vị trí trường ${index + 1}`} binding={reorder.handleProps(row.key)} />
                <input
                  className={`${styles.input} ${local.fieldName}`}
                  data-extra={`name:${row.key}`}
                  list={listId}
                  value={row.label}
                  maxLength={QUOTE_EXTRA_FIELD_LABEL_MAX}
                  placeholder="Tên trường"
                  aria-label={`Tên trường ${index + 1}`}
                  autoComplete="off"
                  onFocus={loadSuggestions}
                  onChange={(event) => patch(row.key, { label: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      container.current?.querySelector<HTMLElement>(`[data-extra="value:${row.key}"]`)?.focus();
                    } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                      event.preventDefault();
                      focusAfter.current = { key: row.key, part: 'name' };
                      move(index, event.key === 'ArrowUp' ? -1 : 1);
                    }
                  }}
                />
                <AutoTextarea
                  className={`${styles.textarea} ${local.fieldValue}`}
                  data-extra={`value:${row.key}`}
                  value={row.value}
                  maxLength={QUOTE_EXTRA_FIELD_VALUE_MAX}
                  placeholder="Giá trị (Enter: xuống dòng)"
                  aria-label={`Giá trị ${index + 1}`}
                  onChange={(event) => patch(row.key, { value: event.target.value })}
                  onKeyDown={(event) => {
                    // Enter xuống dòng; Ctrl hoặc ⌘ + Enter thêm hàng mới.
                    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                      event.preventDefault();
                      add();
                    }
                  }}
                />
                <div className={local.fieldTools}>
                  {savedFields ? (
                    <label
                      className={blocked ? `${local.saveTick} ${local.saveTickBlocked}` : local.saveTick}
                      title={blocked ?? 'Chỉ lưu cho tài khoản của bạn: các báo giá sau của bạn tự có sẵn trường này (bỏ tick để gỡ; tick lại sau khi sửa để cập nhật giá trị mặc định)'}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Lưu dùng lại trường ${index + 1}`}
                        disabled={Boolean(blocked)}
                        checked={Boolean(row.label.trim() && savedFields.fields?.some((item) => foldExtraLabel(item.label) === foldExtraLabel(row.label)))}
                        onChange={(event) => void savedFields.toggle(row, event.target.checked)}
                      />
                      <span>Lưu dùng lại</span>
                    </label>
                  ) : null}
                  <span className={local.fieldButtons}>
                    <IconAction label={`Đưa trường ${index + 1} lên`} icon={<ArrowUp size={15} />} disabled={index === 0} onClick={() => move(index, -1)} />
                    <IconAction label={`Đưa trường ${index + 1} xuống`} icon={<ArrowDown size={15} />} disabled={index === rows.length - 1} onClick={() => move(index, 1)} />
                    <IconAction
                      label={`Xoá trường ${row.label.trim() || index + 1}`}
                      icon={<Trash2 size={15} />}
                      danger
                      onClick={() => onChange(rows.filter((item) => item.key !== row.key))}
                    />
                  </span>
                </div>
              </div>
            );
          })}
          <ReorderStatus reorder={reorder} />
        </div>
      ) : null}
      <datalist id={listId}>
        {options.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <div className={local.fieldFoot}>
        <button type="button" className={styles.buttonGhost} onClick={add} disabled={rows.length >= QUOTE_EXTRA_FIELDS_MAX} title={`Thêm trường ngay trong báo giá (tối đa ${QUOTE_EXTRA_FIELDS_MAX})`}>
          <Plus size={14} /> Thêm trường
        </button>
      </div>
    </div>
  );
}

/** Như `ExtraFieldsEditor` kèm ô "Lưu dùng lại" theo từng người (tự tải danh sách đã lưu của người đăng nhập). */
export function SavedExtraFieldsEditor(props: Omit<Parameters<typeof ExtraFieldsEditor>[0], 'savedFields'>) {
  const savedFields = useMySavedFields();
  return <ExtraFieldsEditor {...props} savedFields={savedFields} />;
}
