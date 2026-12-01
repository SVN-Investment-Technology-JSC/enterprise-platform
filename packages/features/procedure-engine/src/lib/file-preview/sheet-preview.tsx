'use client';

import { useMemo, useState, type CSSProperties } from 'react';
import type { SheetCell, SheetGrid, SheetSource } from './spreadsheet-preview';
import styles from './file-preview.module.scss';

const count = new Intl.NumberFormat('vi-VN');

/**
 * Bảng tính chỉ để xem: dựng lại đúng lưới của tệp (ô gộp, căn lề, chữ đậm,
 * màu nền), tab chuyển sheet ở dưới như Excel.
 *
 * Đây là bản sao hình của tệp, không phải bảng dữ liệu nghiệp vụ: không sắp
 * xếp hay kéo cột, vì thứ tự và bề rộng là của tệp. Chữ trong ô luôn xuống
 * dòng, không cắt bằng "…"; số và ngày căn phải trừ khi tệp đặt căn khác.
 */
export function SheetPreview({ sheets }: { readonly sheets: readonly SheetSource[] }) {
  const [active, setActive] = useState(0);
  const source = sheets[active];
  const grid = useMemo<SheetGrid | undefined>(() => source?.build(), [source]);

  return (
    <div className={styles.sheetPreview}>
      {grid && (grid.truncatedRows || grid.truncatedColumns) ? (
        <p className={styles.sheetPreviewNote} role="note">
          Chỉ hiển thị {count.format(grid.rows.length)} dòng × {count.format(grid.columns.length)} cột đầu (sheet có{' '}
          {count.format(grid.totalRows)} dòng × {count.format(grid.totalColumns)} cột), tải xuống để xem đầy đủ.
        </p>
      ) : null}

      <div className={styles.sheetPreviewScroll}>
        {!grid || grid.rows.length === 0 ? (
          <p className={styles.previewNote}>{sheets.length ? 'Sheet này trống.' : 'Tệp không có sheet nào.'}</p>
        ) : (
          <SheetTable grid={grid} label={source?.name ?? ''} />
        )}
      </div>

      {sheets.length > 1 ? (
        <div className={styles.sheetTabs} role="tablist" aria-label="Các sheet">
          {sheets.map((sheet, index) => (
            <button
              key={`${index}-${sheet.name}`}
              type="button"
              role="tab"
              aria-selected={index === active}
              className={index === active ? styles.sheetTabActive : styles.sheetTab}
              onClick={() => setActive(index)}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SheetTable({ grid, label }: { readonly grid: SheetGrid; readonly label: string }) {
  const width = 44 + grid.columns.reduce((sum, column) => sum + column.width, 0);
  return (
    <table className={styles.sheetTable} style={{ width }} aria-label={label}>
      <colgroup>
        <col style={{ width: 44 }} />
        {grid.columns.map((column) => (
          <col key={column.letter} style={{ width: column.width }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          <th className={styles.sheetCorner} aria-hidden="true" />
          {grid.columns.map((column) => (
            <th key={column.letter} scope="col" className={styles.sheetColumnHead}>
              {column.letter}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {grid.rows.map((row) => (
          <tr key={row.number}>
            <th scope="row" className={styles.sheetRowHead}>
              {row.number}
            </th>
            {row.cells.map((cell, index) =>
              cell ? (
                <td
                  key={index}
                  rowSpan={cell.rowSpan && cell.rowSpan > 1 ? cell.rowSpan : undefined}
                  colSpan={cell.colSpan && cell.colSpan > 1 ? cell.colSpan : undefined}
                  style={cellStyle(cell)}
                >
                  {cell.text}
                </td>
              ) : null,
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function cellStyle(cell: SheetCell): CSSProperties | undefined {
  const style = cell.style;
  const css: CSSProperties = {};
  if (cell.align !== 'left') css.textAlign = cell.align;
  if (style?.bold) css.fontWeight = 600;
  if (style?.italic) css.fontStyle = 'italic';
  const decoration = [style?.underline ? 'underline' : '', style?.strike ? 'line-through' : ''].filter(Boolean).join(' ');
  if (decoration) css.textDecoration = decoration;
  if (style?.color) css.color = style.color;
  if (style?.background) css.background = style.background;
  if (style?.verticalAlign) css.verticalAlign = style.verticalAlign;
  return Object.keys(css).length ? css : undefined;
}
