'use client';

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { SheetBorderEdge, SheetCell, SheetGrid, SheetImage, SheetRun, SheetSource } from './spreadsheet-preview';
import styles from './sheet-preview.module.css';

const count = new Intl.NumberFormat('vi-VN');
/** Bề rộng cột tiêu đề dòng (1, 2, 3...). */
const ROW_HEAD_WIDTH = 44;

/**
 * Bảng tính chỉ để xem: dựng lại đúng lưới của tệp (ô gộp, căn lề, viền, màu nền và màu chữ, font, cỡ chữ, chiều cao dòng, chữ
 * xuống dòng hay tràn sang ô trống, ảnh nhúng), tab chuyển sheet ở dưới như Excel.
 *
 * Đây là bản sao hình của tệp, không phải bảng dữ liệu nghiệp vụ: không sắp xếp hay kéo cột, vì thứ tự và bề rộng là của tệp. Chữ
 * trong ô ngắt theo dấu cách (không bẻ giữa từ); số và ngày căn phải trừ khi tệp đặt căn khác.
 */
export function SheetPreview({ sheets, zoom = 1 }: { readonly sheets: readonly SheetSource[]; readonly zoom?: number }) {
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

      <div className={styles.sheetPreviewScroll} data-zoom-scroll="">
        {!grid || grid.rows.length === 0 ? (
          <p className={styles.previewNote}>{sheets.length ? 'Sheet này trống.' : 'Tệp không có sheet nào.'}</p>
        ) : (
          <SheetTable grid={grid} label={source?.name ?? ''} zoom={zoom} />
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

function SheetTable({ grid, label, zoom }: { readonly grid: SheetGrid; readonly label: string; readonly zoom: number }) {
  const width = ROW_HEAD_WIDTH + grid.columns.reduce((sum, column) => sum + column.width, 0);
  const canvas = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState<readonly PlacedImage[]>([]);

  // Ảnh nhúng neo theo ô: đo vị trí thật của dòng trong bảng (dòng tự cao theo chữ nên không tính trước được).
  useLayoutEffect(() => {
    const root = canvas.current;
    if (!root || grid.images.length === 0) {
      setPlaced([]);
      return;
    }
    const rows = [...root.querySelectorAll<HTMLTableRowElement>('tbody tr')];
    const columnLeft = (index: number) => ROW_HEAD_WIDTH + grid.columns.slice(0, index).reduce((sum, column) => sum + column.width, 0);
    const rowTop = (index: number) => {
      const element = rows[index];
      return element ? element.offsetTop : undefined;
    };
    setPlaced(grid.images.flatMap((image) => placeImage(image, columnLeft, rowTop)));
  }, [grid]);

  return (
    <div ref={canvas} className={styles.sheetCanvas} style={zoom === 1 ? undefined : { zoom }}>
      <table
        className={grid.showGridLines ? `${styles.sheetTable} ${styles.sheetGrid}` : styles.sheetTable}
        style={{ width }}
        data-zoom-content=""
        aria-label={label}
      >
        <colgroup>
          <col style={{ width: ROW_HEAD_WIDTH }} />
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
            <tr key={row.number} style={{ height: row.height ?? grid.defaultRowHeight }}>
              <th scope="row" className={styles.sheetRowHead}>
                {row.number}
              </th>
              {row.cells.map((cell, index) =>
                cell ? (
                  <td
                    key={index}
                    rowSpan={cell.rowSpan && cell.rowSpan > 1 ? cell.rowSpan : undefined}
                    colSpan={cell.colSpan && cell.colSpan > 1 ? cell.colSpan : undefined}
                    className={cell.wrap ? styles.cellWrap : styles.cellNowrap}
                    style={cellStyle(cell)}
                  >
                    {cellContent(cell)}
                  </td>
                ) : null,
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {placed.map((image, index) => (
        <img key={index} src={image.src} alt="" className={styles.sheetImage} style={{ left: image.left, top: image.top, width: image.width, height: image.height }} />
      ))}
    </div>
  );
}

interface PlacedImage {
  readonly src: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Vị trí và kích thước điểm ảnh của một ảnh trong bảng; null khi không đo được dòng neo. */
export function placeImage(
  image: SheetImage,
  columnLeft: (index: number) => number,
  rowTop: (index: number) => number | undefined,
): PlacedImage[] {
  const top = rowTop(image.row);
  if (top === undefined) return [];
  const left = columnLeft(image.col) + image.colOffset;
  const y = top + image.rowOffset;
  let width = image.width;
  let height = image.height;
  if ((width === undefined || height === undefined) && image.toCol !== undefined && image.toRow !== undefined) {
    const bottom = rowTop(image.toRow);
    if (bottom === undefined) return [];
    width = columnLeft(image.toCol) + (image.toColOffset ?? 0) - left;
    height = bottom + (image.toRowOffset ?? 0) - y;
  }
  if (!width || !height || width <= 0 || height <= 0) return [];
  return [{ src: image.src, left, top: y, width, height }];
}

const edgeCss = (edge: SheetBorderEdge | undefined): string | undefined => (edge ? `${edge.width}px ${edge.style} ${edge.color}` : undefined);

export function cellStyle(cell: SheetCell): CSSProperties | undefined {
  const style = cell.style;
  const css: CSSProperties = {};
  if (cell.align !== 'left') css.textAlign = cell.align;
  if (style?.bold) css.fontWeight = 700;
  if (style?.italic) css.fontStyle = 'italic';
  const decoration = [style?.underline ? 'underline' : '', style?.strike ? 'line-through' : ''].filter(Boolean).join(' ');
  if (decoration) css.textDecoration = decoration;
  if (style?.color) css.color = style.color;
  if (style?.background) css.background = style.background;
  if (style?.verticalAlign) css.verticalAlign = style.verticalAlign;
  if (style?.fontFamily) css.fontFamily = style.fontFamily;
  if (style?.fontSize) css.fontSize = style.fontSize;
  if (cell.indent) {
    if (cell.align === 'right') css.paddingRight = 3 + cell.indent * 9;
    else if (cell.align === 'left') css.paddingLeft = 3 + cell.indent * 9;
  }
  // Cạnh không có viền riêng thì giữ đường lưới mặc định (nếu sheet bật); có viền thì thay bằng viền của tệp.
  const border = cell.border;
  if (border?.top) css.borderTop = edgeCss(border.top);
  if (border?.right) css.borderRight = edgeCss(border.right);
  if (border?.bottom) css.borderBottom = edgeCss(border.bottom);
  if (border?.left) css.borderLeft = edgeCss(border.left);
  return Object.keys(css).length ? css : undefined;
}

function runStyle(run: SheetRun): CSSProperties | undefined {
  const css: CSSProperties = {};
  if (run.bold) css.fontWeight = 700;
  if (run.italic) css.fontStyle = 'italic';
  const decoration = [run.underline ? 'underline' : '', run.strike ? 'line-through' : ''].filter(Boolean).join(' ');
  if (decoration) css.textDecoration = decoration;
  if (run.color) css.color = run.color;
  if (run.fontFamily) css.fontFamily = run.fontFamily;
  if (run.fontSize) css.fontSize = run.fontSize;
  return Object.keys(css).length ? css : undefined;
}

function cellContent(cell: SheetCell): ReactNode {
  if (!cell.runs || cell.runs.length === 0) return cell.text;
  return cell.runs.map((run, index) => (
    <span key={index} style={runStyle(run)}>
      {run.text}
    </span>
  ));
}
