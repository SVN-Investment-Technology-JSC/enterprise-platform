'use client';

import {
  REPORT_NO_GROUP,
  type CustomReportBlock,
  type CustomReportDocument,
  type CustomReportFilter,
  type ProjectGroup,
  type ProjectSummary,
} from '@enterprise-platform/contracts-workspace';
import { formatDate } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Download, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { customReportFileName, customReportSheets, formatCustomCell } from '../custom-report-export';
import { REPORT_PERIOD_LABELS, presetRange, type ReportPeriodPreset } from '../report-period';
import { downloadReportXlsx } from '../report-xlsx';
import { PROJECT_STATUS_LABELS } from '../workspace-labels';
import * as api from '../workspace-api';
import { Choice } from './choice';
import styles from './custom-report.module.scss';
import { useDirectory } from './use-directory';

const PRESETS: readonly ReportPeriodPreset[] = ['week', 'month', 'quarter', 'year', 'custom'];
const SERIES_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#64748b'];

const TONE_CLASS = { good: styles.toneGood, warn: styles.toneWarn, bad: styles.toneBad, default: '' } as const;

/** Vẽ một khối của tài liệu báo cáo; mọi báo cáo riêng đều dùng chung bộ này. */
export function CustomReportBlockView({ block }: { readonly block: CustomReportBlock }) {
  if (block.type === 'kpis') {
    return (
      <section aria-label={block.title ?? 'Số liệu chính'}>
        {block.title ? <h3 className={styles.heading}>{block.title}</h3> : null}
        <div className={styles.kpis}>
          {block.items.map((item) => (
            <div key={item.label} className={`${styles.kpi} ${TONE_CLASS[item.tone ?? 'default']}`}>
              <span>{item.label}</span>
              <strong>{item.value}</strong>
              {item.hint ? <small>{item.hint}</small> : null}
            </div>
          ))}
        </div>
      </section>
    );
  }
  if (block.type === 'table') {
    const alignOf = (align?: string) => (align === 'right' ? styles.right : align === 'center' ? styles.center : undefined);
    return (
      <section className={styles.panel} aria-label={block.title ?? 'Bảng'}>
        {block.title ? <h3>{block.title}</h3> : null}
        {block.rows.length === 0 ? (
          <p className={styles.empty}>Không có dữ liệu.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  {block.columns.map((column) => (
                    <th key={column.key} className={alignOf(column.align)}>
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, index) => (
                  <tr key={index}>
                    {block.columns.map((column) => (
                      <td key={column.key} className={`${alignOf(column.align) ?? ''} ${column.wrap ? styles.wrapCell : ''}`.trim() || undefined}>
                        {String(formatCustomCell(row[column.key] ?? null, column.format))}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {block.note ? <p className={styles.note}>{block.note}</p> : null}
      </section>
    );
  }
  if (block.type === 'bars') {
    const max = Math.max(1, ...block.series.flatMap((series) => series.values));
    return (
      <section className={styles.panel} aria-label={block.title ?? 'Biểu đồ'}>
        {block.title ? <h3>{block.title}</h3> : null}
        {block.series.length > 1 ? (
          <div className={styles.legend}>
            {block.series.map((series, index) => (
              <span key={series.name}>
                <i style={{ background: SERIES_COLORS[index % SERIES_COLORS.length] }} />
                {series.name}
              </span>
            ))}
          </div>
        ) : null}
        <div className={styles.bars}>
          {block.labels.map((label, index) => (
            <div key={label} className={styles.barRow}>
              <span>{label}</span>
              <div className={styles.barTracks}>
                {block.series.map((series, seriesIndex) => {
                  const value = series.values[index] ?? 0;
                  return (
                    <div key={series.name} className={styles.barTrack}>
                      <i
                        style={{ width: `${(value / max) * 100}%`, background: SERIES_COLORS[seriesIndex % SERIES_COLORS.length] }}
                      />
                      <span>{new Intl.NumberFormat('vi-VN').format(value)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }
  return (
    <section className={styles.panel}>
      {block.title ? <h3>{block.title}</h3> : null}
      <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{block.text}</p>
    </section>
  );
}

/**
 * Một báo cáo riêng của công ty: chọn kỳ, tải tài liệu từ server (server tự kẹp phạm vi theo người xem), vẽ khối và xuất Excel
 * từ chính tài liệu đó. Báo cáo mới của một công ty không phải viết thêm gì ở đây.
 */
export function CustomReportView({ reportKey, filters = [] }: { readonly reportKey: string; readonly filters?: readonly CustomReportFilter[] }) {
  const directory = useDirectory();
  const [preset, setPreset] = useState<ReportPeriodPreset>('month');
  const [custom, setCustom] = useState(() => presetRange('month'));
  const [doc, setDoc] = useState<CustomReportDocument>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [projectId, setProjectId] = useState('');
  const [group, setGroup] = useState('');
  const [status, setStatus] = useState('');
  const [userId, setUserId] = useState('');
  const [latest, setLatest] = useState(false);
  const [projects, setProjects] = useState<readonly ProjectSummary[]>([]);
  const [groups, setGroups] = useState<readonly ProjectGroup[]>([]);
  const uses = (filter: CustomReportFilter) => filters.includes(filter);

  // Danh mục cho các ô lọc: chỉ tải thứ báo cáo này dùng. Server chỉ trả dự án người dùng thấy được.
  const needProjects = uses('project');
  const needGroups = uses('projectType');
  useEffect(() => {
    if (needProjects) api.listAllProjects().then(setProjects).catch(() => setProjects([]));
  }, [needProjects]);
  useEffect(() => {
    if (needGroups) api.listProjectGroups().then((list) => setGroups(list.items)).catch(() => setGroups([]));
  }, [needGroups]);

  const range = preset === 'custom' ? custom : presetRange(preset);
  const from = useMemo(() => (range.from ? new Date(`${range.from}T00:00:00`).toISOString() : undefined), [range.from]);
  const to = useMemo(() => (range.to ? new Date(`${range.to}T23:59:59`).toISOString() : undefined), [range.to]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setDoc(
        await api.loadCustomReport(reportKey, {
          from,
          to,
          ...(projectId ? { projectIds: projectId } : {}),
          ...(group ? { groups: group } : {}),
          ...(status ? { statuses: status } : {}),
          ...(userId ? { userId } : {}),
          ...(latest ? { latest: '1' } : {}),
        }),
      );
      setError(undefined);
    } catch (cause) {
      setDoc(undefined);
      setError((cause as { message?: string })?.message ?? 'Không tải được báo cáo.');
    } finally {
      setLoading(false);
    }
  }, [reportKey, from, to, projectId, group, status, userId, latest]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return (
    <div>
      <div className={styles.bar}>
        <div className={styles.period} role="group" aria-label="Kỳ báo cáo">
          {PRESETS.map((entry) => (
            <button
              key={entry}
              type="button"
              aria-pressed={preset === entry}
              className={preset === entry ? styles.periodActive : undefined}
              onClick={() => {
                if (entry === 'custom') setCustom(range);
                setPreset(entry);
              }}
            >
              {REPORT_PERIOD_LABELS[entry]}
            </button>
          ))}
        </div>
        {preset === 'custom' ? (
          <>
            <label>
              Từ{' '}
              <span style={{ display: 'inline-block', width: 140 }}>
                <DatePickerInput height={32} value={custom.from} onChange={(value) => setCustom((current) => ({ ...current, from: value }))} />
              </span>
            </label>
            <label>
              Đến{' '}
              <span style={{ display: 'inline-block', width: 140 }}>
                <DatePickerInput height={32} value={custom.to} onChange={(value) => setCustom((current) => ({ ...current, to: value }))} />
              </span>
            </label>
          </>
        ) : (
          <span>
            {formatDate(range.from)} – {formatDate(range.to)}
          </span>
        )}
        <span className={styles.spacer} />
        {loading ? <span>Đang tải…</span> : null}
        <button type="button" className={styles.stripButton} aria-label="Tải lại" onClick={() => void reload()}>
          <RefreshCw size={14} />
        </button>
        <button
          type="button"
          className={styles.stripButton}
          disabled={!doc}
          onClick={() => doc && downloadReportXlsx(customReportFileName(doc), customReportSheets(doc))}
        >
          <Download size={14} /> Xuất Excel
        </button>
      </div>

      {filters.length > 0 ? (
        <div className={styles.filters}>
          {uses('project') && projects.length > 0 ? (
            <Choice
              label="Lọc theo dự án"
              value={projectId}
              emptyOption="Tất cả dự án"
              options={projects.map((project) => ({ value: project.id, label: `${project.code} · ${project.name}` }))}
              onChange={setProjectId}
            />
          ) : null}
          {uses('projectType') ? (
            <Choice
              label="Lọc theo phân loại dự án"
              value={group}
              emptyOption="Mọi phân loại dự án"
              options={[
                ...groups.map((entry) => ({ value: entry.name, label: entry.name })),
                { value: REPORT_NO_GROUP, label: 'Chưa phân loại' },
              ]}
              onChange={setGroup}
            />
          ) : null}
          {uses('projectStatus') ? (
            <Choice
              label="Lọc theo trạng thái dự án"
              value={status}
              emptyOption="Mọi trạng thái"
              options={Object.entries(PROJECT_STATUS_LABELS).map(([value, label]) => ({ value, label }))}
              onChange={setStatus}
            />
          ) : null}
          {uses('person') ? (
            <Choice
              label="Lọc theo nhân viên báo cáo"
              value={userId}
              emptyOption="Mọi nhân viên"
              options={directory.people.map((person) => ({
                value: person.userId,
                label: person.displayName,
                description: [person.positionName, person.unitNames.join(', ')].filter(Boolean).join(' · '),
              }))}
              onChange={setUserId}
            />
          ) : null}
          {uses('latestOnly') ? (
            <label className={styles.check}>
              <input type="checkbox" checked={latest} onChange={(event) => setLatest(event.target.checked)} />
              Mỗi dự án chỉ lấy báo cáo mới nhất trong kỳ
            </label>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className={styles.note}>
          {error}
        </p>
      ) : null}

      {doc ? (
        <div className={styles.doc}>
          <div>
            <h2 className={styles.heading}>{doc.title}</h2>
            {doc.subtitle ? <p className={styles.sub}>{doc.subtitle}</p> : null}
          </div>
          {doc.blocks.map((block, index) => (
            <CustomReportBlockView key={index} block={block} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
