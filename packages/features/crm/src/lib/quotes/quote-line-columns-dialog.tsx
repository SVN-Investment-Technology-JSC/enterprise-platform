'use client';

/**
 * Cột thêm nhanh của bảng dòng hàng, làm thẳng trong báo giá (không cần cấu hình trước): thêm cột (tên, kiểu Văn bản, Số,
 * Ngày, Tiền), đổi tên, ẩn hoặc hiện, đổi thứ tự, xoá. Cột chỉ thuộc báo giá này (mang sang phiên bản mới). Ô "Lưu dùng
 * lại" lưu tên và kiểu cột cho các báo giá sau của chính người dùng. Giá trị từng dòng nhập ngay trong bảng.
 */
import {
  QUOTE_LINE_COLUMNS_MAX,
  QUOTE_LINE_COLUMN_LABEL_MAX,
  QUOTE_LINE_COLUMN_TYPES,
  QUOTE_LINE_COLUMN_TYPE_LABELS,
  type QuoteLineColumn,
  type QuoteLineColumnType,
  type QuoteSavedColumn,
  type SaveQuoteLineColumn,
} from '@enterprise-platform/contracts-crm';
import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { CrmDialog } from '../components/crm-ui';
import styles from '../sales.module.scss';
import { IconAction } from '../ui';
import { buildColumnPatch, newColumnRowKey, rowsFromColumns, type ColumnRow } from './quote-line-extras.model';
import local from './quote-workspace.module.scss';

export function QuoteLineColumnsDialog({
  columns,
  saved,
  onClose,
  onSave,
}: {
  columns: readonly QuoteLineColumn[];
  /** Cột dùng lại của người dùng; `undefined` khi chưa tải được (ô tick bị khoá). */
  saved: readonly QuoteSavedColumn[] | undefined;
  onClose: () => void;
  /** Lưu cột vào báo giá (thay toàn bộ) và danh sách dùng lại (nếu đổi); trả câu lỗi, rỗng là xong. */
  onSave: (columns: SaveQuoteLineColumn[], saved: QuoteSavedColumn[] | undefined) => Promise<string | undefined>;
}) {
  const [initial] = useState(() => rowsFromColumns(columns, saved));
  const [rows, setRows] = useState<ColumnRow[]>(initial);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const focusKey = useRef<string | null>(null);

  useEffect(() => {
    const key = focusKey.current;
    if (!key) return;
    focusKey.current = null;
    container.current?.querySelector<HTMLElement>(`[data-col="${key}"]`)?.focus();
  });

  const dirty = JSON.stringify(rows) !== JSON.stringify(initial);
  const patch = (key: string, next: Partial<ColumnRow>) => setRows((current) => current.map((row) => (row.key === key ? { ...row, ...next } : row)));
  const add = () => {
    if (rows.length >= QUOTE_LINE_COLUMNS_MAX) return;
    const key = newColumnRowKey();
    focusKey.current = key;
    setRows((current) => [...current, { key, id: '', label: '', type: 'TEXT', visible: true, save: false }]);
  };
  const move = (index: number, delta: -1 | 1) =>
    setRows((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  async function submit() {
    const built = buildColumnPatch(rows, columns, saved);
    if (!built.ok) return setError(built.error);
    setError(undefined);
    setSaving(true);
    try {
      const failure = await onSave(built.columns, built.saved);
      if (failure) setError(failure);
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmDialog
      open
      wide
      title="Cột của bảng dòng hàng"
      subtitle="Thêm cột ngay trong báo giá, rồi nhập giá trị từng dòng trong bảng. Cột chỉ thuộc báo giá này."
      submitLabel="Lưu cột"
      submitting={saving}
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className={local.colBlock} ref={container}>
        {rows.length ? (
          <div className={local.colRows} role="group" aria-label="Cột thêm nhanh">
            {rows.map((row, index) => (
              <div key={row.key} className={local.colRow}>
                <input
                  className={`${styles.input} ${local.extraInput}`}
                  data-col={row.key}
                  value={row.label}
                  maxLength={QUOTE_LINE_COLUMN_LABEL_MAX}
                  placeholder="Tên cột"
                  aria-label={`Tên cột ${index + 1}`}
                  autoComplete="off"
                  onChange={(event) => patch(row.key, { label: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      if (index === rows.length - 1 && row.label.trim()) add();
                    }
                  }}
                />
                <select
                  className={`${styles.input} ${local.extraType}`}
                  value={row.type}
                  aria-label={`Kiểu cột ${index + 1}`}
                  title={row.id ? 'Đổi kiểu sẽ xoá giá trị đã nhập ở cột này' : undefined}
                  onChange={(event) => patch(row.key, { type: event.target.value as QuoteLineColumnType })}
                >
                  {QUOTE_LINE_COLUMN_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {QUOTE_LINE_COLUMN_TYPE_LABELS[type]}
                    </option>
                  ))}
                </select>
                <span className={local.extraTools}>
                  <input
                    type="checkbox"
                    className={local.extraSave}
                    aria-label={`Lưu dùng lại cột ${index + 1}`}
                    title="Lưu dùng lại: báo giá mới của tôi tự có cột này"
                    disabled={saved === undefined || !row.label.trim()}
                    checked={row.save}
                    onChange={(event) => patch(row.key, { save: event.target.checked })}
                  />
                  <IconAction
                    label={row.visible ? `Ẩn cột ${index + 1}` : `Hiện cột ${index + 1}`}
                    icon={row.visible ? <Eye size={14} /> : <EyeOff size={14} />}
                    onClick={() => patch(row.key, { visible: !row.visible })}
                  />
                  <IconAction label={`Đưa cột ${index + 1} lên`} icon={<ArrowUp size={13} />} disabled={index === 0} onClick={() => move(index, -1)} />
                  <IconAction label={`Đưa cột ${index + 1} xuống`} icon={<ArrowDown size={13} />} disabled={index === rows.length - 1} onClick={() => move(index, 1)} />
                  <IconAction
                    label={`Xoá cột ${row.label.trim() || index + 1}`}
                    icon={<Trash2 size={14} />}
                    danger
                    onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
                  />
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className={styles.muted}>Chưa có cột nào. Bấm "Thêm cột" để thêm.</p>
        )}
        <div className={local.colFoot}>
          <button type="button" className={styles.buttonGhost} onClick={add} disabled={rows.length >= QUOTE_LINE_COLUMNS_MAX} title={`Tối đa ${QUOTE_LINE_COLUMNS_MAX} cột`}>
            <Plus size={14} /> Thêm cột
          </button>
          <span className={styles.muted}>Ô vuông: lưu dùng lại cho báo giá sau của bạn. Xoá cột hoặc đổi kiểu sẽ xoá giá trị đã nhập ở cột đó.</span>
        </div>
      </div>
    </CrmDialog>
  );
}
