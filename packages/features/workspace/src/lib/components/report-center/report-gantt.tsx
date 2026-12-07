'use client';

import type { ReportBlock } from '@enterprise-platform/contracts-workspace';
import styles from './report-center.module.scss';

type GanttBlock = Extract<ReportBlock, { type: 'gantt' }>;

const DAY = 86_400_000;
const TONE: Record<string, { bg: string; solid: string }> = {
  good: { bg: 'var(--ept-success-100, #dcfce7)', solid: 'var(--ept-success-500, #16a34a)' },
  warn: { bg: 'var(--ept-warning-100, #fef3c7)', solid: 'var(--ept-warning-500, #f59e0b)' },
  bad: { bg: 'var(--ept-danger-100, #fee2e2)', solid: 'var(--ept-danger-500, #dc2626)' },
  info: { bg: 'var(--ept-info-100, #dbeafe)', solid: 'var(--ept-info-500, #2563eb)' },
  muted: { bg: 'var(--ept-neutral-100, #f1f5f9)', solid: 'var(--ept-neutral-400, #94a3b8)' },
  default: { bg: 'var(--ept-info-100, #dbeafe)', solid: 'var(--ept-info-500, #2563eb)' },
};

/** Nhãn tháng (hoặc quý khi kỳ dài) dọc trục thời gian. */
export function monthTicks(start: number, end: number): { at: number; label: string }[] {
  const ticks: { at: number; label: string }[] = [];
  const first = new Date(start);
  let year = first.getUTCFullYear();
  let month = first.getUTCMonth();
  const step = (end - start) / (30 * DAY) > 30 ? 3 : 1;
  for (let guard = 0; guard < 200; guard++) {
    const at = Date.UTC(year, month, 1);
    if (at > end) break;
    if (at >= start - 3 * DAY || ticks.length === 0) ticks.push({ at, label: `${String(month + 1).padStart(2, '0')}/${String(year).slice(2)}` });
    month += step;
    if (month > 11) {
      year += Math.floor(month / 12);
      month %= 12;
    }
  }
  return ticks;
}

/** Sơ đồ Gantt tóm tắt: giai đoạn (thanh đậm), việc (thanh màu theo tình trạng, phần đã làm tô đặc), mốc (hình thoi), vạch "Hôm nay". */
export function ReportGantt({ block }: { readonly block: GanttBlock }) {
  if (block.rows.length === 0) {
    return (
      <section className={styles.section} aria-label={block.title ?? 'Sơ đồ Gantt'}>
        {block.title ? <h3 className={styles.sectionTitle}>{block.title}</h3> : null}
        <p className={styles.empty}>Chưa có công việc nào có ngày kế hoạch để vẽ sơ đồ.</p>
      </section>
    );
  }
  const start = Date.parse(block.start);
  const end = Math.max(Date.parse(block.end), start + DAY);
  const pct = (ms: number) => ((Math.min(Math.max(ms, start), end) - start) / (end - start)) * 100;
  const ticks = monthTicks(start, end);
  const today = Date.parse(block.today);
  return (
    <section className={styles.section} aria-label={block.title ?? 'Sơ đồ Gantt'}>
      {block.title ? <h3 className={styles.sectionTitle}>{block.title}</h3> : null}
      <div className={styles.gantt}>
        <div className={styles.ganttInner}>
          <div className={styles.ganttHead}>
            <div>Hạng mục</div>
            <div className={styles.ganttMonths}>
              {ticks.map((tick, index) => {
                const next = ticks[index + 1];
                const left = pct(tick.at);
                const right = next ? pct(next.at) : 100;
                return right - left >= 3 ? (
                  <span key={tick.at} style={{ left: `${left}%`, width: `${right - left}%` }}>
                    {tick.label}
                  </span>
                ) : null;
              })}
            </div>
          </div>
          {block.rows.map((row, index) => {
            const left = pct(Date.parse(row.start));
            const right = Math.max(pct(Date.parse(row.end) + DAY), left + 0.4);
            const tone = TONE[row.tone] ?? TONE['default']!;
            return (
              <div key={`${row.label}-${index}`} className={styles.ganttRow}>
                <div className={`${styles.ganttLabel} ${row.kind === 'phase' ? styles.ganttPhase : styles.ganttTask}`} title={row.label}>
                  {row.label}
                </div>
                <div className={styles.ganttTrack}>
                  {row.kind === 'milestone' ? (
                    <span className={styles.ganttMilestone} style={{ left: `${left}%`, background: tone.solid }} title={`${row.label}`} />
                  ) : row.kind === 'phase' ? (
                    <span className={`${styles.ganttBar} ${styles.ganttPhaseBar}`} style={{ left: `${left}%`, width: `${right - left}%` }}>
                      <i style={{ width: `${Math.max(0, Math.min(100, row.percent))}%` }} />
                    </span>
                  ) : (
                    <span className={styles.ganttBar} style={{ left: `${left}%`, width: `${right - left}%`, background: tone.bg, borderColor: tone.solid }} title={`${row.percent}%`}>
                      <i style={{ width: `${Math.max(0, Math.min(100, row.percent))}%`, background: tone.solid }} />
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          {today >= start && today <= end ? (
            <div className={styles.ganttToday} style={{ left: `calc(260px + (100% - 260px) * ${pct(today) / 100})` }}>
              <span>Hôm nay</span>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
