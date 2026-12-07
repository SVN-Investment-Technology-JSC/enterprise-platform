'use client';

import type { ReportBlock, ReportTone } from '@enterprise-platform/contracts-workspace';
import { formatDecimal, formatInteger, formatMoneyCompact, formatReportValue } from '../../report-center-format';
import styles from './report-center.module.scss';

type ChartBlock = Extract<ReportBlock, { type: 'chart' }>;

const PALETTE = ['#2563eb', '#0ea5e9', '#7c3aed', '#0d9488', '#db2777', '#ea580c', '#65a30d', '#64748b'];
const TONE_COLORS: Readonly<Record<ReportTone, string>> = {
  default: '#2563eb',
  good: 'var(--ept-success-500, #16a34a)',
  warn: 'var(--ept-warning-500, #f59e0b)',
  bad: 'var(--ept-danger-500, #dc2626)',
  info: 'var(--ept-info-500, #2563eb)',
  muted: 'var(--ept-neutral-400, #94a3b8)',
};

/** Màu của một điểm: màu nghĩa của điểm, rồi của chuỗi, rồi bảng màu. */
export function chartColor(series: { tone?: ReportTone; pointTones?: readonly (ReportTone | undefined)[] }, point: number, seriesIndex: number): string {
  const tone = series.pointTones?.[point] ?? series.tone;
  return tone && tone !== 'default' ? TONE_COLORS[tone] : (PALETTE[(series.pointTones ? point : seriesIndex) % PALETTE.length] ?? '#2563eb');
}

const axisText = (value: number, format: ChartBlock['format']): string =>
  format === 'money' ? formatMoneyCompact(value) : format === 'percent' ? `${formatDecimal(value, 0)}%` : Number.isInteger(value) ? formatInteger(value) : formatDecimal(value, 1);

/** Thang chia đẹp: bội của 1, 2, 2,5, 5 × 10^n, tối đa ~5 vạch. */
export function niceScale(max: number): { max: number; step: number } {
  if (max <= 0) return { max: 1, step: 0.25 };
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = [1, 2, 2.5, 5, 10].find((candidate) => candidate * power >= rough) ?? 10;
  const step = unit * power;
  return { max: Math.ceil(max / step) * step, step };
}

function Legend({ block }: { block: ChartBlock }) {
  if (block.series.length < 2) return null;
  return (
    <div className={styles.legend}>
      {block.series.map((series, index) => (
        <span key={series.name}>
          <i style={{ background: chartColor(series, 0, index) }} />
          {series.name}
        </span>
      ))}
    </div>
  );
}

function PieChart({ block }: { block: ChartBlock }) {
  const series = block.series[0];
  const values = series?.values ?? [];
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (!series || total <= 0) return <p className={styles.empty}>Không có dữ liệu.</p>;
  const radius = 80;
  let angle = -Math.PI / 2;
  const slices = values.map((value, index) => {
    const sweep = (Math.max(0, value) / total) * Math.PI * 2;
    const start = angle;
    angle += sweep;
    if (sweep <= 0) return undefined;
    const color = chartColor(series, index, 0);
    if (sweep >= Math.PI * 2 - 1e-6) return <circle key={index} cx={100} cy={100} r={radius} fill={color} />;
    const x1 = 100 + radius * Math.cos(start);
    const y1 = 100 + radius * Math.sin(start);
    const x2 = 100 + radius * Math.cos(start + sweep);
    const y2 = 100 + radius * Math.sin(start + sweep);
    return <path key={index} d={`M 100 100 L ${x1} ${y1} A ${radius} ${radius} 0 ${sweep > Math.PI ? 1 : 0} 1 ${x2} ${y2} Z`} fill={color} />;
  });
  return (
    <div className={styles.pieWrap}>
      <svg viewBox="0 0 200 200" className={styles.svg} role="img" aria-label={block.title ?? 'Biểu đồ tròn'}>
        {slices}
        <circle cx={100} cy={100} r={radius * 0.52} fill="var(--ep-surface, #fff)" />
        <text x={100} y={98} textAnchor="middle" fontSize={16} fontWeight={700} fill="currentColor">
          {formatReportValue(total, block.format ?? 'number')}
        </text>
        <text x={100} y={114} textAnchor="middle" fontSize={9} fill="var(--ept-neutral-500, #64748b)">
          Tổng
        </text>
      </svg>
      <ul className={styles.pieLegend}>
        {block.labels.map((label, index) => (
          <li key={label}>
            <i style={{ background: chartColor(series, index, 0) }} />
            <span>{label}</span>
            <em>
              {formatReportValue(values[index] ?? 0, block.format ?? 'number')} ({formatDecimal(((values[index] ?? 0) / total) * 100, 1)}%)
            </em>
          </li>
        ))}
      </ul>
    </div>
  );
}

function HBarChart({ block }: { block: ChartBlock }) {
  const max = niceScale(Math.max(...block.series.flatMap((series) => series.values), 0)).max;
  return (
    <div className={styles.hbars}>
      {block.series.length > 1 ? <Legend block={block} /> : null}
      {block.labels.map((label, row) => (
        <div key={`${label}-${row}`} className={styles.hbarRow}>
          <span>{label}</span>
          <div className={styles.hbarTracks}>
            {block.series.map((series, seriesIndex) => {
              const value = series.values[row] ?? 0;
              return (
                <div key={series.name} className={styles.hbarTrack}>
                  <b style={{ width: `${Math.max(0, Math.min(1, value / max)) * 100}%`, background: chartColor(series, row, seriesIndex) }} />
                  <em>{formatReportValue(value, block.format ?? 'number')}</em>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Cột đứng (nhóm hoặc chồng) và đường: vẽ bằng SVG co giãn theo bề ngang khung. */
function PlotChart({ block }: { block: ChartBlock }) {
  const width = 760;
  const height = 250;
  const left = 56;
  const top = 12;
  const plotW = width - left - 10;
  const plotH = height - top - 44;
  const stacked = block.kind === 'stacked';
  const maxValue = stacked
    ? Math.max(...block.labels.map((_, index) => block.series.reduce((sum, series) => sum + (series.values[index] ?? 0), 0)), 0)
    : Math.max(...block.series.flatMap((series) => series.values), 0);
  const scale = niceScale(maxValue);
  const ticks: number[] = [];
  for (let tick = 0; tick <= scale.max + scale.step / 2; tick += scale.step) ticks.push(tick);
  const group = plotW / Math.max(1, block.labels.length);
  const groupBars = Math.min(group * 0.72, 56 * (stacked ? 1 : block.series.length));
  const barW = stacked ? groupBars : groupBars / block.series.length;
  const y = (value: number) => top + plotH - (value / scale.max) * plotH;
  return (
    <>
      <Legend block={block} />
      <svg viewBox={`0 0 ${width} ${height}`} className={styles.svg} role="img" aria-label={block.title ?? 'Biểu đồ'}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={left} x2={left + plotW} y1={y(tick)} y2={y(tick)} stroke="var(--ept-neutral-200, #e2e8f0)" strokeWidth={tick === 0 ? 1.2 : 0.6} />
            <text x={left - 6} y={y(tick) + 3} textAnchor="end" fontSize={10} fill="var(--ept-neutral-500, #64748b)">
              {axisText(tick, block.format)}
            </text>
          </g>
        ))}
        {block.kind === 'line'
          ? block.series.map((series, seriesIndex) => {
              const color = chartColor(series, 0, seriesIndex);
              const points = block.labels.map((_, index) => [left + index * group + group / 2, y(series.values[index] ?? 0)] as const);
              return (
                <g key={series.name}>
                  <polyline fill="none" stroke={color} strokeWidth={2.2} strokeLinejoin="round" points={points.map(([px, py]) => `${px},${py}`).join(' ')} />
                  {points.map(([px, py], index) => (
                    <circle key={index} cx={px} cy={py} r={3} fill={color} />
                  ))}
                </g>
              );
            })
          : block.labels.map((label, index) => {
              const x0 = left + index * group + (group - groupBars) / 2;
              let acc = 0;
              return (
                <g key={`${label}-${index}`}>
                  {block.series.map((series, seriesIndex) => {
                    const value = series.values[index] ?? 0;
                    const barX = stacked ? x0 : x0 + seriesIndex * barW;
                    const base = stacked ? acc : 0;
                    acc += value;
                    const h = (value / scale.max) * plotH;
                    return (
                      <g key={series.name}>
                        {h > 0 ? <rect x={barX + 0.5} y={y(base + value)} width={Math.max(1, barW - 1)} height={h} rx={1.5} fill={chartColor(series, index, seriesIndex)} /> : null}
                        {!stacked && barW >= 16 && value > 0 ? (
                          <text x={barX + barW / 2} y={y(value) - 4} textAnchor="middle" fontSize={9} fill="var(--ept-neutral-600, #475569)">
                            {axisText(value, block.format)}
                          </text>
                        ) : null}
                      </g>
                    );
                  })}
                </g>
              );
            })}
        {block.labels.map((label, index) => (
          <text key={`${label}-${index}`} x={left + index * group + group / 2} y={top + plotH + 16} textAnchor="middle" fontSize={10} fill="currentColor">
            {label.length > Math.max(8, Math.floor(group / 6)) ? `${label.slice(0, Math.max(7, Math.floor(group / 6) - 1))}…` : label}
            <title>{label}</title>
          </text>
        ))}
      </svg>
    </>
  );
}

export function ReportChart({ block }: { readonly block: ChartBlock }) {
  const empty = block.labels.length === 0 || block.series.length === 0;
  return (
    <section className={styles.section} aria-label={block.title ?? 'Biểu đồ'}>
      {block.title ? <h3 className={styles.sectionTitle}>{block.title}</h3> : null}
      <div className={styles.chartCard}>
        {empty ? <p className={styles.empty}>Không có dữ liệu.</p> : block.kind === 'pie' ? <PieChart block={block} /> : block.kind === 'hbar' ? <HBarChart block={block} /> : <PlotChart block={block} />}
      </div>
    </section>
  );
}
