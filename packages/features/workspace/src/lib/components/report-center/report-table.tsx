'use client';

import type { ReportBlock, ReportColumn, ReportRow, ReportTone } from '@enterprise-platform/contracts-workspace';
import { useMemo, useState } from 'react';
import { explicitTableStyle, useColumnOrder, useColumnWidths } from '../../column-order';
import { alignOf, cellTone, formatCellText, rawCell } from '../../report-center-format';
import { sortReportRows, type SortDirection } from '../../report-center-model';
import { Pager, usePaged } from '../pager';
import { ReorderableTh, ResetColumnLayoutButton } from '../reorderable-th';
import styles from './report-center.module.scss';

type TableBlock = Extract<ReportBlock, { type: 'table' }>;

const PAGE_SIZE = 20;
const PILL: Record<ReportTone, string> = {
  default: '',
  good: styles.pillGood ?? '',
  warn: styles.pillWarn ?? '',
  bad: styles.pillBad ?? '',
  info: styles.pillInfo ?? '',
  muted: styles.pillMuted ?? '',
};

/** Ô số, tiền, ngày hay mã ngắn không xuống dòng giữa chừng; ô chữ dài thì xuống dòng. */
function cellClass(column: ReportColumn, align: 'left' | 'right' | 'center'): string | undefined {
  const keepTogether = column.format !== undefined && column.format !== 'text' ? true : !column.wrap && (column.width ?? 99) <= 16;
  return [align === 'right' ? styles.right : align === 'center' ? styles.center : '', keepTogether ? styles.nowrap : ''].filter(Boolean).join(' ') || undefined;
}

function ReportCell({ row, column, barMax }: { row: ReportRow; column: ReportColumn; barMax: number }) {
  const cell = row[column.key];
  const raw = rawCell(cell);
  const tone = cellTone(cell);
  const text = formatCellText(cell, column);
  if (text === '') return <span aria-hidden="true" />;
  if (column.bar && typeof raw === 'number') {
    const width = Math.max(0, Math.min(100, (raw / barMax) * 100));
    return (
      <div className={styles.barCell}>
        <span>{text}</span>
        <div className={styles.barTrack} aria-hidden="true">
          <i style={{ width: `${width}%` }} />
        </div>
      </div>
    );
  }
  // Ô có màu nghĩa mà là chữ (trạng thái, mức độ) thì hiện dạng nhãn màu; ô số có màu chỉ tô chữ.
  if (tone && tone !== 'default' && typeof raw === 'string') return <span className={`${styles.pill} ${PILL[tone]}`}>{text}</span>;
  if (tone && tone !== 'default') return <span className={`${styles.pill} ${PILL[tone]}`}>{text}</span>;
  return <>{text}</>;
}

/**
 * Bảng của tài liệu báo cáo: sắp xếp theo mọi cột (bấm tiêu đề), kéo mép tiêu đề để co giãn cột (nhớ theo người dùng), ô tự xuống
 * dòng để hiện đủ chữ, phân trang, dòng tổng cố định ở cuối.
 */
export function ReportTable({ block, tableKey }: { readonly block: TableBlock; readonly tableKey: string }) {
  const ids = useMemo(() => block.columns.map((column) => column.key), [block.columns]);
  const columns = useColumnOrder(tableKey, undefined, ids);
  const sizing = useColumnWidths(tableKey, undefined, ids);
  const [sort, setSort] = useState<{ key: string; direction: SortDirection }>();

  const sorted = useMemo(() => {
    const column = sort ? block.columns.find((entry) => entry.key === sort.key) : undefined;
    return sort && column ? sortReportRows(block.rows, column, sort.direction) : block.rows;
  }, [block.rows, block.columns, sort]);
  const paged = usePaged(sorted, PAGE_SIZE);

  const barMax = useMemo(() => {
    const result = new Map<string, number>();
    for (const column of block.columns) {
      if (!column.bar) continue;
      const values = block.rows.map((row) => rawCell(row[column.key])).filter((value): value is number => typeof value === 'number');
      result.set(column.key, column.format === 'percent' ? 100 : Math.max(1, ...values));
    }
    return result;
  }, [block.columns, block.rows]);

  const style = explicitTableStyle(columns.order, sizing.widths);
  const byKey = new Map(block.columns.map((column) => [column.key, column]));

  return (
    <section className={styles.section} aria-label={block.title ?? 'Bảng'}>
      {block.title ? <h3 className={styles.sectionTitle}>{block.title}</h3> : null}
      <div className={styles.tableCard}>
        {sizing.customized ? (
          <div className={styles.tableTools}>
            <ResetColumnLayoutButton order={columns} sizing={sizing} />
          </div>
        ) : null}
        {block.rows.length === 0 ? (
          <p className={styles.empty}>{block.emptyText ?? 'Không có dữ liệu trong phạm vi và kỳ đã chọn.'}</p>
        ) : (
          <div className={styles.tableScroll}>
            <table className={styles.table} style={style}>
              <thead>
                <tr>
                  {columns.order.map((id) => {
                    const column = byKey.get(id);
                    if (!column) return null;
                    return (
                      <ReorderableTh
                        key={id}
                        tableKey={tableKey}
                        id={id}
                        order={columns.order}
                        onMove={columns.move}
                        sizing={sizing}
                        label={column.label}
                        className={alignOf(column) === 'right' ? styles.right : alignOf(column) === 'center' ? styles.center : undefined}
                        sortDirection={sort?.key === id ? sort.direction : undefined}
                        onSort={() => setSort((current) => (current?.key === id ? (current.direction === 'asc' ? { key: id, direction: 'desc' } : undefined) : { key: id, direction: 'asc' }))}
                      >
                        {column.label}
                      </ReorderableTh>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {paged.rows.map((row, index) => (
                  <tr key={index}>
                    {columns.order.map((id) => {
                      const column = byKey.get(id);
                      if (!column) return null;
                      const align = alignOf(column);
                      return (
                        <td key={id} className={cellClass(column, align)}>
                          <ReportCell row={row} column={column} barMax={barMax.get(column.key) ?? 100} />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
              {block.totals ? (
                <tfoot>
                  <tr>
                    {columns.order.map((id) => {
                      const column = byKey.get(id);
                      if (!column) return null;
                      const align = alignOf(column);
                      return (
                        <td key={id} className={cellClass(column, align)}>
                          {formatCellText(block.totals?.[column.key], column)}
                        </td>
                      );
                    })}
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
        )}
        <Pager page={paged.page} pages={paged.pages} total={paged.total} pageSize={paged.pageSize} onPage={paged.setPage} />
        {block.note ? <p className={styles.note}>{block.note}</p> : null}
      </div>
    </section>
  );
}
