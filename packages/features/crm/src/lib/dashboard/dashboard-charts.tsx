'use client';

import {
  type DashboardStageRow,
  type DashboardTrend,
  type DashboardTrendBucket,
} from '@enterprise-platform/contracts-crm';
import { useState } from 'react';
import { bucketLabel, chartTicks, formatAxisMoney, formatCount, formatDay, formatVndCompact, showBucketLabel } from './dashboard.model';
import styles from './dashboard.module.scss';

/** Màu cột doanh thu và cột số đơn (mỗi biểu đồ một chuỗi, tên chuỗi ghi ngay trên biểu đồ). */
const REVENUE_COLOR = '#2563eb';
const ORDERS_COLOR = '#0d9488';
/** Bề ngang cột nhãn trục dọc (px), trùng `.yAxis` trong scss. */
const Y_AXIS_WIDTH = 56;

/** Màu thanh theo thứ tự dòng: nhạt tới đậm theo độ gần chốt (luồng tuỳ biến có số giai đoạn bất kỳ). */
const STAGE_SHADES = ['#bfdbfe', '#93c5fd', '#60a5fa', '#3b82f6', '#1d4ed8'] as const;

export function stageShade(index: number, count: number): string {
  if (count <= 1) return STAGE_SHADES[3];
  return STAGE_SHADES[Math.round((index / (count - 1)) * (STAGE_SHADES.length - 1))];
}

function bucketRange(bucket: DashboardTrendBucket): string {
  return bucket.start === bucket.end ? formatDay(bucket.start) : `${formatDay(bucket.start)} – ${formatDay(bucket.end)}`;
}

const FULL_MONEY = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 });

/** Một biểu đồ cột: trục dọc chia vạch tròn số, lưới mờ, nhãn trục ngang thưa bớt; mỗi cột là một nút (rê, Tab, bấm). */
function ColumnChart({
  buckets,
  granularity,
  value,
  color,
  height,
  integer,
  formatTick,
  label,
  hovered,
  onHover,
  onPick,
  showAxisLabels,
}: {
  buckets: readonly DashboardTrendBucket[];
  granularity: DashboardTrend['granularity'];
  value: (bucket: DashboardTrendBucket) => number;
  color: string;
  height: number;
  integer?: boolean;
  formatTick: (value: number) => string;
  label: string;
  hovered: number | null;
  onHover: (index: number | null) => void;
  onPick?: () => void;
  showAxisLabels: boolean;
}) {
  const ticks = chartTicks(Math.max(0, ...buckets.map(value)), height > 120 ? 4 : 2, integer);
  const top = ticks[ticks.length - 1] || 1;
  return (
    <div className={styles.columnChart}>
      <div className={styles.plot} style={{ height }}>
        <div className={styles.yAxis} aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick} style={{ bottom: `${(tick / top) * 100}%` }}>
              {formatTick(tick)}
            </span>
          ))}
        </div>
        <div className={styles.plotArea} role="group" aria-label={label} onMouseLeave={() => onHover(null)}>
          {ticks.map((tick) => (
            <span key={tick} className={tick === 0 ? styles.baseline : styles.gridLine} style={{ bottom: `${(tick / top) * 100}%` }} aria-hidden="true" />
          ))}
          <div className={styles.columns}>
            {buckets.map((bucket, index) => {
              const amount = Math.max(0, value(bucket));
              return (
                <button
                  key={bucket.start}
                  type="button"
                  className={hovered === index ? `${styles.column} ${styles.columnActive}` : styles.column}
                  aria-label={`${bucketRange(bucket)}: doanh thu ${FULL_MONEY.format(bucket.revenue)} ₫, ${formatCount(bucket.orders)} đơn bán mới`}
                  onMouseEnter={() => onHover(index)}
                  onFocus={() => onHover(index)}
                  onBlur={() => onHover(null)}
                  onClick={onPick}
                >
                  <span className={styles.columnBar} style={{ height: `${(amount / top) * 100}%`, minHeight: amount > 0 ? 2 : 0, background: color }} />
                </button>
              );
            })}
          </div>
        </div>
      </div>
      {showAxisLabels ? (
        <div className={styles.xAxis} aria-hidden="true">
          {buckets.map((bucket, index) => (
            <span key={bucket.start}>{showBucketLabel(index, buckets.length) ? bucketLabel(bucket.start, granularity) : ''}</span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Doanh thu (biểu đồ lớn) và số đơn bán mới (biểu đồ nhỏ bên dưới, cùng trục thời gian). Hai số đo khác thang nên vẽ
 * thành hai biểu đồ xếp chồng thay vì một biểu đồ hai trục dọc. Rê chuột hoặc Tab tới một mốc để xem số đầy đủ của cả
 * hai; bấm để mở trang chi tiết.
 */
export function RevenueTrendChart({ trend, onPick }: { readonly trend: DashboardTrend; readonly onPick?: () => void }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const buckets = trend.buckets;
  const active = hovered === null ? null : buckets[hovered];
  const ratio = hovered === null ? 0 : (hovered + 0.5) / Math.max(1, buckets.length);
  const tipClass = ratio < 0.18 ? `${styles.tooltip} ${styles.tooltipStart}` : ratio > 0.82 ? `${styles.tooltip} ${styles.tooltipEnd}` : styles.tooltip;
  const common = { buckets, granularity: trend.granularity, hovered, onHover: setHovered, onPick };
  return (
    <div className={styles.trend}>
      <div className={styles.seriesHead}>
        <i style={{ background: REVENUE_COLOR }} aria-hidden="true" /> Doanh thu chưa VAT
      </div>
      <ColumnChart
        {...common}
        label="Biểu đồ doanh thu"
        value={(bucket) => bucket.revenue}
        color={REVENUE_COLOR}
        height={190}
        formatTick={formatAxisMoney}
        showAxisLabels={false}
      />
      <div className={styles.seriesHead}>
        <i style={{ background: ORDERS_COLOR }} aria-hidden="true" /> Đơn bán mới
      </div>
      <ColumnChart
        {...common}
        label="Biểu đồ số đơn bán mới"
        value={(bucket) => bucket.orders}
        color={ORDERS_COLOR}
        height={64}
        integer
        formatTick={formatCount}
        showAxisLabels
      />
      {active ? (
        <div className={tipClass} style={{ left: `calc(${Y_AXIS_WIDTH}px + (100% - ${Y_AXIS_WIDTH}px) * ${ratio.toFixed(4)})` }} aria-hidden="true">
          <strong>{bucketRange(active)}</strong>
          <span>
            <i style={{ background: REVENUE_COLOR }} /> Doanh thu <b>{FULL_MONEY.format(active.revenue)} ₫</b>
          </span>
          <span>
            <i style={{ background: ORDERS_COLOR }} /> Đơn bán mới <b>{formatCount(active.orders)}</b>
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** Dự án bán hàng đang mở theo giai đoạn: thanh theo giá trị, kèm số dự án và giá trị theo xác suất. Bấm để mở danh sách. */
export function PipelineBars({ rows, onPick }: { readonly rows: readonly DashboardStageRow[]; readonly onPick: () => void }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul className={styles.barList}>
      {rows.map((row, index) => (
        <li key={row.stage}>
          <button
            type="button"
            onClick={onPick}
            aria-label={`${row.name}: ${formatCount(row.count)} dự án bán hàng, giá trị ${FULL_MONEY.format(row.value)} ₫, theo xác suất ${FULL_MONEY.format(row.weightedValue)} ₫`}
          >
            <span className={styles.barHead}>
              <span className={styles.barName}>{row.name}</span>
              <span className={styles.barCount}>{formatCount(row.count)} dự án</span>
              <strong className={styles.barValue}>{formatVndCompact(row.value)}</strong>
            </span>
            <span className={styles.barTrack} aria-hidden="true">
              <span style={{ width: `${(row.value / max) * 100}%`, background: stageShade(index, rows.length) }} />
            </span>
            <span className={styles.barSub}>Theo xác suất {formatVndCompact(row.weightedValue)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
