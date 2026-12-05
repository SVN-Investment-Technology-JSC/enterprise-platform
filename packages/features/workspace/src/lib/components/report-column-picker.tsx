'use client';

import { Columns3 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ColumnChoice } from '../custom-report-columns';
import styles from './custom-report.module.scss';

/**
 * Hộp chọn cột hiển thị của một báo cáo: bấm nút để mở danh sách, tick/bỏ tick từng cột. Cột tắt biến mất khỏi bảng và khỏi tệp Excel.
 * Luôn giữ ít nhất một cột (ô cuối cùng bị khoá). Bấm ra ngoài hoặc Esc thì đóng.
 */
export function ReportColumnPicker({
  choices,
  hidden,
  onChange,
}: {
  readonly choices: readonly ColumnChoice[];
  readonly hidden: ReadonlySet<string>;
  readonly onChange: (hidden: Set<string>) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const visible = choices.filter((choice) => !hidden.has(choice.key));
  const toggle = (key: string) => {
    const next = new Set(hidden);
    if (next.has(key)) next.delete(key);
    else if (visible.length > 1) next.add(key);
    onChange(next);
  };

  return (
    <div ref={box} className={styles.columnPicker}>
      <button
        type="button"
        className={styles.stripButton}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Columns3 size={14} /> Cột hiển thị ({visible.length}/{choices.length})
      </button>
      {open ? (
        <div className={styles.columnMenu} role="dialog" aria-label="Chọn cột hiển thị">
          <div className={styles.columnList}>
            {choices.map((choice) => {
              const checked = !hidden.has(choice.key);
              return (
                <label key={choice.key} className={styles.check}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={checked && visible.length <= 1}
                    onChange={() => toggle(choice.key)}
                  />
                  {choice.label}
                </label>
              );
            })}
          </div>
          <div className={styles.columnActions}>
            <button type="button" disabled={hidden.size === 0} onClick={() => onChange(new Set())}>
              Hiện tất cả
            </button>
            <button type="button" onClick={() => setOpen(false)}>
              Xong
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
