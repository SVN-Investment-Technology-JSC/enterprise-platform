'use client';

/**
 * Trường thêm nhanh ngay trong báo giá (kiểu thêm hàng Excel): bấm "Thêm trường" (hoặc Enter ở ô giá trị của dòng cuối)
 * là có thêm một dòng Tên và Giá trị. Trường chỉ thuộc báo giá này, không cần cấu hình trước. Gõ tên thì gợi ý các tên
 * đã dùng ở báo giá khác và tên trường cấu hình sẵn; gõ đúng tên trường cấu hình sẵn thì giá trị chuyển vào trường đó.
 */
import {
  QUOTE_EXTRA_FIELDS_MAX,
  QUOTE_EXTRA_FIELD_LABEL_MAX,
  QUOTE_EXTRA_FIELD_TYPES,
  QUOTE_EXTRA_FIELD_TYPE_LABELS,
  QUOTE_EXTRA_FIELD_VALUE_MAX,
  type CustomFieldDefinition,
  type QuoteExtraFieldType,
} from '@enterprise-platform/contracts-crm';
import { VnNumberInput, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { listQuoteExtraFieldLabels } from '../crm-api';
import styles from '../sales.module.scss';
import { IconAction } from '../ui';
import {
  definitionNamed,
  foldExtraLabel,
  newExtraRow,
  type CustomFieldTexts,
  type ExtraRow,
} from './quote-form-edit.model';
import { useMySavedFields, type MySavedFields } from './use-my-saved-fields';
import local from './quote-workspace.module.scss';

export interface ExtraFieldsChange {
  readonly extra?: readonly ExtraRow[];
  readonly custom?: CustomFieldTexts;
}

export function ExtraFieldsEditor({
  rows,
  definitions,
  custom,
  savedFields,
  onChange,
}: {
  rows: readonly ExtraRow[];
  /** Trường cấu hình sẵn: gợi ý tên, và nhận giá trị khi tên trùng. */
  definitions: readonly CustomFieldDefinition[];
  custom: CustomFieldTexts;
  /** Trường người dùng đã lưu dùng lại: có thì mỗi hàng có ô tick "Lưu dùng lại"; không có thì không hiện ô tick. */
  savedFields?: MySavedFields;
  onChange: (next: ExtraFieldsChange) => void;
}) {
  const listId = useId();
  const container = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<{ key: string; part: 'name' | 'value' } | null>(
    null,
  );
  const [used, setUsed] = useState<readonly string[] | null>(null);
  const loading = useRef(false);

  // Gợi ý tên đã dùng: chỉ tải khi người dùng bắt đầu gõ tên (lần đầu), lỗi thì thôi (vẫn nhập tay được).
  const loadSuggestions = () => {
    if (loading.current) return;
    loading.current = true;
    listQuoteExtraFieldLabels().then(setUsed, () => setUsed([]));
  };

  useEffect(() => {
    const target = focusAfter.current;
    if (!target) return;
    focusAfter.current = null;
    container.current
      ?.querySelector<HTMLElement>(
        `[data-extra="${target.part}:${target.key}"]`,
      )
      ?.focus();
  });

  const patch = (key: string, next: Partial<ExtraRow>) =>
    onChange({
      extra: rows.map((row) => (row.key === key ? { ...row, ...next } : row)),
    });
  const add = () => {
    if (rows.length >= QUOTE_EXTRA_FIELDS_MAX) return;
    const row = newExtraRow();
    focusAfter.current = { key: row.key, part: 'name' };
    onChange({ extra: [...rows, row] });
  };
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    [next[index], next[target]] = [next[target], next[index]];
    onChange({ extra: next });
  };

  /** Tên trùng trường cấu hình sẵn: chuyển giá trị sang trường đó, bỏ dòng này. */
  const settle = (row: ExtraRow): boolean => {
    if (row.id) return false;
    const definition = definitionNamed(definitions, row.label);
    if (!definition) return false;
    const value = row.value.trim();
    const filled = (custom[definition.id] ?? '').trim();
    onChange({
      extra: rows.filter((item) => item.key !== row.key),
      ...(value && !filled
        ? { custom: { ...custom, [definition.id]: value } }
        : {}),
    });
    toast.info(
      `"${definition.name}" là trường có sẵn của báo giá, nhập ở ô đó.`,
    );
    return true;
  };

  const suggestions = [
    ...(used ?? []),
    ...definitions.filter((field) => field.active).map((field) => field.name),
  ];
  const taken = new Set(
    rows.map((row) => row.label.trim().toLocaleLowerCase('vi')),
  );
  const options = [...new Set(suggestions)].filter(
    (name) => !taken.has(name.toLocaleLowerCase('vi')),
  );

  const onValueEnter = (index: number) => {
    const next = rows[index + 1];
    if (next) {
      container.current
        ?.querySelector<HTMLElement>(`[data-extra="name:${next.key}"]`)
        ?.focus();
    } else if (rows[index].label.trim()) add();
  };

  return (
    <div className={local.extraBlock} ref={container}>
      {rows.length ? (
        <div
          className={local.extraRows}
          role="group"
          aria-label="Trường thêm nhanh"
        >
          {rows.map((row, index) => (
            <div key={row.key} className={local.extraRow}>
              <input
                className={`${styles.input} ${local.extraInput}`}
                data-extra={`name:${row.key}`}
                list={listId}
                value={row.label}
                maxLength={QUOTE_EXTRA_FIELD_LABEL_MAX}
                placeholder="Tên trường"
                aria-label={`Tên trường ${index + 1}`}
                autoComplete="off"
                onFocus={loadSuggestions}
                onChange={(event) =>
                  patch(row.key, { label: event.target.value })
                }
                onBlur={() => void settle(row)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    if (!settle(row))
                      container.current
                        ?.querySelector<HTMLElement>(
                          `[data-extra="value:${row.key}"]`,
                        )
                        ?.focus();
                  } else if (
                    event.altKey &&
                    (event.key === 'ArrowUp' || event.key === 'ArrowDown')
                  ) {
                    event.preventDefault();
                    focusAfter.current = { key: row.key, part: 'name' };
                    move(index, event.key === 'ArrowUp' ? -1 : 1);
                  }
                }}
              />
              <span className={local.extraValue}>
                {row.type === 'DATE' ? (
                  <DatePickerInput
                    value={row.value || undefined}
                    onChange={(value) => patch(row.key, { value })}
                    height={32}
                    aria-label={`Giá trị ${index + 1}`}
                  />
                ) : row.type === 'NUMBER' ? (
                  <VnNumberInput
                    className={`${styles.input} ${local.extraInput}`}
                    data-extra={`value:${row.key}`}
                    maxDecimals={4}
                    allowNegative
                    maxLength={30}
                    value={row.value}
                    placeholder="Giá trị"
                    aria-label={`Giá trị ${index + 1}`}
                    onChange={(value) => patch(row.key, { value })}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        onValueEnter(index);
                      }
                    }}
                  />
                ) : (
                  <textarea
                    className={`${styles.textarea} ${local.extraText}`}
                    data-extra={`value:${row.key}`}
                    rows={1}
                    value={row.value}
                    maxLength={QUOTE_EXTRA_FIELD_VALUE_MAX}
                    placeholder="Giá trị (Shift+Enter: xuống dòng)"
                    aria-label={`Giá trị ${index + 1}`}
                    onChange={(event) =>
                      patch(row.key, { value: event.target.value })
                    }
                    onKeyDown={(event) => {
                      // Enter: sang dòng kế (hoặc thêm dòng mới) như bảng Excel; Shift+Enter: xuống dòng trong giá trị.
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault();
                        onValueEnter(index);
                      }
                    }}
                  />
                )}
              </span>
              <select
                className={`${styles.input} ${local.extraType}`}
                value={row.type}
                aria-label={`Kiểu trường ${index + 1}`}
                onChange={(event) =>
                  patch(row.key, {
                    type: event.target.value as QuoteExtraFieldType,
                    value: '',
                  })
                }
              >
                {QUOTE_EXTRA_FIELD_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {QUOTE_EXTRA_FIELD_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
              <span className={local.extraTools}>
                {savedFields ? (
                  <input
                    type="checkbox"
                    className={local.extraSave}
                    aria-label={`Lưu dùng lại trường ${index + 1}`}
                    title="Lưu cho báo giá sau của tôi (bỏ tick để gỡ; tick lại sau khi sửa để cập nhật giá trị mặc định)"
                    disabled={savedFields.fields === undefined || !row.label.trim()}
                    checked={Boolean(
                      row.label.trim() &&
                        savedFields.fields?.some(
                          (item) =>
                            foldExtraLabel(item.label) ===
                            foldExtraLabel(row.label),
                        ),
                    )}
                    onChange={(event) =>
                      void savedFields.toggle(row, event.target.checked)
                    }
                  />
                ) : null}
                <IconAction
                  label={`Đưa trường ${index + 1} lên`}
                  icon={<ArrowUp size={13} />}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                />
                <IconAction
                  label={`Đưa trường ${index + 1} xuống`}
                  icon={<ArrowDown size={13} />}
                  disabled={index === rows.length - 1}
                  onClick={() => move(index, 1)}
                />
                <IconAction
                  label={`Xoá trường ${row.label.trim() || index + 1}`}
                  icon={<Trash2 size={14} />}
                  danger
                  onClick={() =>
                    onChange({
                      extra: rows.filter((item) => item.key !== row.key),
                    })
                  }
                />
              </span>
            </div>
          ))}
        </div>
      ) : null}
      <datalist id={listId}>
        {options.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <div>
        <button
          type="button"
          className={styles.buttonGhost}
          onClick={add}
          disabled={rows.length >= QUOTE_EXTRA_FIELDS_MAX}
          title={`Thêm trường ngay trong báo giá (tối đa ${QUOTE_EXTRA_FIELDS_MAX})`}
        >
          <Plus size={14} /> Thêm trường
        </button>
      </div>
    </div>
  );
}

/** Như `ExtraFieldsEditor` kèm ô tick "Lưu dùng lại" theo từng người (tự tải danh sách đã lưu của người đăng nhập). */
export function SavedExtraFieldsEditor(props: Omit<Parameters<typeof ExtraFieldsEditor>[0], 'savedFields'>) {
  const savedFields = useMySavedFields();
  return <ExtraFieldsEditor {...props} savedFields={savedFields} />;
}
