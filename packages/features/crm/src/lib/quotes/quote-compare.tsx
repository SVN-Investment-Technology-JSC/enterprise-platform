'use client';

import {
  QUOTE_STATUS_LABELS,
  type QuoteComparison,
  type QuoteDetail,
  type QuoteLineDifference,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { ArrowRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { StatusPill } from '../components/crm-ui';
import { compareQuote, errorMessage } from '../crm-api';
import { formatPercent } from '../pricing/pricing.model';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import { Callout, Card, DataTable, EmptyState, NUMERIC_COLUMN, type DataColumn } from '../ui';
import { signed } from './quote.model';
import local from './quote-workspace.module.scss';

const CHANGE_LABELS: Readonly<Record<QuoteLineDifference['change'], string>> = {
  ADDED: 'Thêm',
  REMOVED: 'Bỏ',
  CHANGED: 'Đổi',
};
const CHANGE_TONE: Readonly<Record<QuoteLineDifference['change'], 'success' | 'danger' | 'warning'>> = {
  ADDED: 'success',
  REMOVED: 'danger',
  CHANGED: 'warning',
};

type Side = QuoteLineDifference['from'];

/** Dòng so sánh kèm khoá duy nhất cho bảng (mặt hàng, đơn vị, loại thay đổi). */
type CompareRow = QuoteLineDifference & { readonly key: string };

/** Một ô "trước → sau", tô đậm khi trường đó đổi. */
function cell(row: QuoteLineDifference, field: keyof NonNullable<Side>, format: (value: number) => string) {
  const before = row.from?.[field];
  const after = row.to?.[field];
  const changed = row.change !== 'CHANGED' || row.fields.includes(field);
  const text =
    row.change === 'ADDED'
      ? format(after ?? 0)
      : row.change === 'REMOVED'
        ? format(before ?? 0)
        : changed
          ? `${format(before ?? 0)} → ${format(after ?? 0)}`
          : format(after ?? 0);
  return changed ? <strong className={local.num}>{text}</strong> : <span className={`${styles.muted} ${local.num}`}>{text}</span>;
}

/**
 * So sánh hai phiên bản báo giá (T3-16, TC-QUO-07): chọn hai phiên bản, tô các
 * dòng khác nhau (thêm, bỏ, đổi số lượng, đơn giá, chiết khấu...) và chênh
 * lệch tổng. Khác biệt do server tính (`GET /quotes/:id/compare`).
 */
export function QuoteCompare({ detail }: { detail: QuoteDetail }) {
  const versions = [...detail.versions].sort((left, right) => left.versionNo - right.versionNo);
  const [from, setFrom] = useState(String(versions[Math.max(0, versions.length - 2)]?.versionNo ?? 1));
  const [to, setTo] = useState(String(detail.currentVersion));
  const [result, setResult] = useState<QuoteComparison>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!from || !to || from === to) {
      setResult(undefined);
      return;
    }
    let active = true;
    compareQuote(detail.id, Number(from), Number(to))
      .then((value) => {
        if (!active) return;
        setResult(value);
        setError(undefined);
      })
      .catch((cause) => active && setError(errorMessage(cause, 'Không so sánh được hai phiên bản.')));
    return () => {
      active = false;
    };
  }, [detail.id, from, to]);

  const options = versions.map((entry) => ({
    value: String(entry.versionNo),
    label: `Phiên bản ${entry.versionNo}`,
    description: QUOTE_STATUS_LABELS[entry.status],
  }));
  const quantity = (value: number) => value.toLocaleString('vi-VN', { maximumFractionDigits: 3 });
  const rows = useMemo<CompareRow[]>(
    () => (result?.lines ?? []).map((row) => ({ ...row, key: `${row.materialId}|${row.unit}|${row.change}` })),
    [result],
  );
  const columns: DataColumn<CompareRow>[] = [
    {
      title: 'Thay đổi',
      dataIndex: 'change',
      width: 110,
      render: (value: QuoteLineDifference['change']) => <StatusPill tone={CHANGE_TONE[value]}>{CHANGE_LABELS[value]}</StatusPill>,
    },
    {
      title: 'Mặt hàng',
      key: 'material',
      width: 260,
      sortValue: (row) => row.materialName,
      render: (_: unknown, row) => (
        <span>
          <span className={styles.mono}>{row.materialCode}</span> {row.materialName} ({row.unit})
        </span>
      ),
    },
    { title: 'Số lượng', key: 'quantity', width: 150, ...NUMERIC_COLUMN, sortValue: (row) => row.to?.quantity ?? row.from?.quantity, render: (_: unknown, row) => cell(row, 'quantity', quantity) },
    {
      title: 'Đơn giá sau CK',
      key: 'unitPrice',
      width: 200,
      ...NUMERIC_COLUMN,
      sortValue: (row) => row.to?.unitPrice ?? row.from?.unitPrice,
      render: (_: unknown, row) => cell(row, 'unitPrice', formatMoney),
    },
    {
      title: 'Chiết khấu',
      key: 'discount',
      width: 150,
      ...NUMERIC_COLUMN,
      sortValue: (row) => row.to?.discountPercent ?? row.from?.discountPercent,
      render: (_: unknown, row) => cell(row, 'discountPercent', formatPercent),
    },
    {
      title: 'Thành tiền',
      key: 'amount',
      width: 200,
      ...NUMERIC_COLUMN,
      sortValue: (row) => row.to?.lineAmount ?? row.from?.lineAmount,
      render: (_: unknown, row) => cell(row, 'lineAmount', formatMoney),
    },
  ];

  return (
    <Card
      aria-label="So sánh phiên bản"
      title="So sánh phiên bản"
      subtitle="Dòng thêm, bỏ, đổi số lượng, đơn giá, chiết khấu giữa hai phiên bản; số đổi in đậm."
      extra={
        <span className={local.compareSelect}>
          <SearchableSelect options={options} value={from} height={32} name="Phiên bản gốc" onChange={setFrom} />
          <ArrowRight size={15} aria-hidden="true" />
          <SearchableSelect options={options} value={to} height={32} name="Phiên bản so với" onChange={setTo} />
        </span>
      }
    >
      {error ? <Callout tone="danger">{error}</Callout> : null}
      {from === to ? <EmptyState compact title="Chọn hai phiên bản khác nhau" /> : null}
      {result ? (
        <>
          <DataTable<CompareRow>
            tableId="crm.quote.compare"
            aria-label="Khác nhau giữa hai phiên bản"
            rowKey="key"
            columns={columns}
            rows={rows}
            clientSort
            noun="dòng khác nhau"
            empty={{ title: 'Hai phiên bản có cùng dòng hàng' }}
          />
          <dl className={local.totals} aria-label="Chênh lệch tổng">
            <div className={local.totalsRow}>
              <dt>Chênh lệch tiền hàng sau CK</dt>
              <dd>{signed(result.totalsDelta.netAmount, formatMoney)}</dd>
            </div>
            <div className={local.totalsRow}>
              <dt>Chênh lệch VAT</dt>
              <dd>{signed(result.totalsDelta.vatAmount, formatMoney)}</dd>
            </div>
            <div className={`${local.totalsRow} ${local.totalsGrand}`}>
              <dt>Chênh lệch tổng cộng</dt>
              <dd>{signed(result.totalsDelta.totalAmount, formatMoney)}</dd>
            </div>
            <div className={local.totalsRow}>
              <dt>Chênh lệch lợi nhuận ước tính</dt>
              <dd>{signed(result.totalsDelta.profit, formatMoney)}</dd>
            </div>
          </dl>
        </>
      ) : null}
    </Card>
  );
}
