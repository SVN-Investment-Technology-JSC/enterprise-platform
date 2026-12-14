'use client';

import type { ReportBlock, ReportResult, ReportSourceDescriptor } from '@enterprise-platform/contracts-report';
import { BarChart, DonutChart } from '@enterprise-platform/feature-module-shell';
import { DataGrid, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { useEffect, useMemo, useState } from 'react';
import { reportApi } from './report-api';
import { chartSlices, formatCell, moduleOf, withPageFilters, type PageFilters } from './report-model';

const TONE: Record<NonNullable<ReportBlock['tone']>, string> = {
  default: 'text-slate-900',
  accent: 'text-blue-700',
  good: 'text-emerald-700',
  warn: 'text-amber-700',
  bad: 'text-red-700',
};

type Row = { key: string; values: readonly unknown[] };

export function ReportTable({ result }: { result: ReportResult }) {
  const columns = useMemo<DataGridColumn<Row>[]>(
    () =>
      result.columns.map((column, i) => {
        const numeric = column.type === 'number' || column.type === 'money';
        return {
          key: `${column.key}-${i}`,
          title: column.label,
          align: numeric ? ('right' as const) : undefined,
          width: numeric ? 110 : column.type === 'date' ? 105 : column.type === 'datetime' ? 140 : 170,
          sortValue: (row: Row) => {
            const value = row.values[i];
            return typeof value === 'number' ? value : value === null || value === undefined ? null : String(value);
          },
          render: (row: Row) => formatCell(row.values[i], column),
        };
      }),
    [result.columns],
  );
  const rows = useMemo(() => result.rows.map((values, i) => ({ key: String(i), values })), [result.rows]);
  return <DataGrid columns={columns} rows={rows} rowKey={(r) => r.key} maxHeight="65vh" empty="Không có dữ liệu trong phạm vi và bộ lọc này." />;
}

/**
 * Một khối của báo cáo: hỏi nguồn bằng phiên người xem (kèm bộ lọc chung của trang) rồi vẽ theo kiểu hiển thị.
 * `onResult` báo kết quả lên trên để xuất Excel và hiện phạm vi dữ liệu.
 */
export function ReportBlockView({
  block,
  source,
  page,
  onResult,
  refreshKey,
}: {
  block: ReportBlock;
  source?: ReportSourceDescriptor;
  page: PageFilters;
  onResult?: (id: string, result: ReportResult | undefined) => void;
  refreshKey?: number;
}) {
  const [state, setState] = useState<{ loading: boolean; result?: ReportResult; error?: string }>({ loading: true });
  const query = useMemo(() => withPageFilters(block.query, page, source), [block.query, page, source]);
  const queryKey = JSON.stringify(query);

  useEffect(() => {
    let active = true;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    if (!block.source) {
      setState({ loading: false, error: 'Khối chưa chọn nguồn dữ liệu.' });
      return;
    }
    reportApi
      .run(source ?? { key: block.source, module: moduleOf(block.source) }, query)
      .then((result) => {
        if (!active) return;
        setState({ loading: false, result });
        onResult?.(block.id, result);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setState({ loading: false, error: error instanceof Error ? error.message : 'Không tải được dữ liệu.' });
        onResult?.(block.id, undefined);
      });
    return () => {
      active = false;
    };
  }, [block.source, block.id, queryKey, refreshKey]);

  const { loading, result, error } = state;
  if (block.kind === 'kpi') {
    const value = result?.rows[0]?.[result.columns.length - 1];
    const column = result?.columns[result.columns.length - 1];
    return (
      <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-slate-200 bg-white px-4 py-3">
        <span className={`text-[28px] font-bold leading-tight tabular-nums ${TONE[block.tone ?? 'default']}`}>
          {loading ? '…' : error ? '–' : column ? formatCell(value ?? 0, column) || '0' : '0'}
        </span>
        <span className="text-[13px] text-slate-600">{block.title}</span>
        {error && <span className="text-xs text-red-600">{error}</span>}
      </div>
    );
  }
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-slate-200 bg-white p-3">
      <header className="flex items-center gap-2">
        <h3 className="m-0 text-[15px] font-semibold text-slate-800">{block.title}</h3>
        <span className="flex-1" />
        {result && <span className="text-xs text-slate-500">{result.rows.length} dòng</span>}
      </header>
      {loading && !result ? (
        <p className="m-0 py-6 text-center text-sm text-slate-500">Đang tải…</p>
      ) : error ? (
        <p className="m-0 py-4 text-sm text-red-600">{error}</p>
      ) : result ? (
        <>
          {block.kind === 'table' && <ReportTable result={result} />}
          {block.kind === 'bar' && <BarChart slices={chartSlices(result)} max={12} labelPlacement="top" />}
          {block.kind === 'donut' && <DonutChart slices={chartSlices(result)} />}
          {result.truncated && (
            <p className="m-0 text-xs text-amber-700">Chỉ hiện {result.rows.length} dòng đầu. Thu hẹp kỳ hoặc bộ lọc để xem đủ.</p>
          )}
        </>
      ) : null}
    </section>
  );
}
