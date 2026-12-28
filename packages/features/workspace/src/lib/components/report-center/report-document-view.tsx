'use client';

import { visibleReportBlocks, type ReportBlock, type ReportDocument, type ReportKpi, type ReportTone } from '@enterprise-platform/contracts-workspace';
import { formatDateTime, formatMoneyCompact, formatReportValue } from '../../report-center-format';
import { ReportChart } from './report-chart';
import { ReportGantt } from './report-gantt';
import styles from './report-center.module.scss';
import { ReportTable } from './report-table';

const TONE_CLASS: Record<ReportTone, string> = {
  default: '',
  good: styles.toneGood ?? '',
  warn: styles.toneWarn ?? '',
  bad: styles.toneBad ?? '',
  info: '',
  muted: styles.toneMuted ?? '',
};

/** Chữ của thẻ chỉ số: tiền hiện gọn (21,1 tỷ), chữ nguyên văn. */
export function kpiText(item: ReportKpi): string {
  if (typeof item.value === 'number') return item.format === 'money' ? `${formatMoneyCompact(item.value)} đ` : formatReportValue(item.value, item.format ?? 'number');
  return item.value ?? '—';
}

function Kpis({ block }: { block: Extract<ReportBlock, { type: 'kpis' }> }) {
  return (
    <section className={styles.section} aria-label={block.title ?? 'Chỉ số chính'}>
      {block.title ? <h3 className={styles.sectionTitle}>{block.title}</h3> : null}
      <div className={styles.kpis}>
        {block.items.map((item) => (
          <div key={item.label} className={`${styles.kpi} ${TONE_CLASS[item.tone ?? 'default']}`}>
            <span>{item.label}</span>
            <strong title={typeof item.value === 'number' && item.format === 'money' ? `${formatReportValue(item.value, 'money')} đ` : undefined}>{kpiText(item)}</strong>
            {item.hint ? <small>{item.hint}</small> : null}
          </div>
        ))}
      </div>
    </section>
  );
}

function Block({ block, index, reportKey }: { block: ReportBlock; index: number; reportKey: string }) {
  switch (block.type) {
    case 'kpis':
      return <Kpis block={block} />;
    case 'facts':
      return (
        <section className={styles.section} aria-label={block.title ?? 'Thông tin chung'}>
          {block.title ? <h3 className={styles.sectionTitle}>{block.title}</h3> : null}
          <dl className={styles.facts}>
            {block.items.map((item) => (
              <div key={item.label}>
                <dt>{item.label}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      );
    case 'table':
      return <ReportTable block={block} tableKey={`report-center:${reportKey}:${index}`} />;
    case 'chart':
      return <ReportChart block={block} />;
    case 'gantt':
      return <ReportGantt block={block} />;
    case 'text':
      return (
        <section className={styles.section} aria-label={block.title ?? 'Ghi chú'}>
          {block.title ? <h3 className={styles.sectionTitle}>{block.title}</h3> : null}
          <p className={styles.textBlock}>{block.text}</p>
        </section>
      );
  }
}

const NONE: ReadonlySet<string> = new Set();

/** Vẽ một tài liệu báo cáo (xem trước): cùng nội dung với tệp Excel / PDF vì cùng một nguồn từ server. `hidden`: phần, trường đã bỏ. */
export function ReportDocumentView({ doc, hidden = NONE }: { readonly doc: ReportDocument; readonly hidden?: ReadonlySet<string> }) {
  // Hai biểu đồ liền nhau được xếp cạnh nhau trên màn rộng.
  const rendered: React.ReactNode[] = [];
  // `index` là vị trí gốc: bỏ bớt phần không làm lẫn độ rộng cột đã nhớ của từng bảng.
  const visible = visibleReportBlocks(doc.blocks, hidden);
  for (let position = 0; position < visible.length; position++) {
    const { index, block } = visible[position] as (typeof visible)[number];
    const following = visible[position + 1];
    const next = following?.block;
    if (following && block.type === 'chart' && block.kind !== 'bar' && block.kind !== 'line' && block.kind !== 'stacked' && next?.type === 'chart' && next.kind !== 'bar' && next.kind !== 'line' && next.kind !== 'stacked') {
      rendered.push(
        <div key={index} className={styles.chartRow}>
          <Block block={block} index={index} reportKey={doc.key} />
          <Block block={next} index={following.index} reportKey={doc.key} />
        </div>,
      );
      position += 1;
    } else {
      rendered.push(<Block key={index} block={block} index={index} reportKey={doc.key} />);
    }
  }
  return (
    <article className={styles.doc} aria-label={doc.title}>
      <header className={styles.docHead}>
        {doc.header.company ? <p>{doc.header.company}</p> : null}
        <h2>{doc.title}</h2>
        {doc.subtitle ? <p>{doc.subtitle}</p> : null}
        <dl className={styles.meta}>
          {doc.header.periodText ? (
            <div>
              <dt>Kỳ báo cáo</dt>
              <dd>{doc.header.periodText}</dd>
            </div>
          ) : null}
          <div>
            <dt>Phạm vi</dt>
            <dd>{doc.header.scopeText}</dd>
          </div>
          {doc.header.filters.map((filter) => (
            <div key={filter.label}>
              <dt>{filter.label}</dt>
              <dd>{filter.value}</dd>
            </div>
          ))}
          <div>
            <dt>Người xuất</dt>
            <dd>{doc.header.generatedBy}</dd>
          </div>
          <div>
            <dt>Ngày giờ</dt>
            <dd>{formatDateTime(doc.header.generatedAt)}</dd>
          </div>
        </dl>
      </header>
      {doc.notices.map((notice) => (
        <p key={notice} className={styles.notice} role="note">
          {notice}
        </p>
      ))}
      {rendered}
    </article>
  );
}
