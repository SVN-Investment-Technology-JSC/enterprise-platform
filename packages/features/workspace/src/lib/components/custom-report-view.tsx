'use client';

import {
  REPORT_NO_GROUP,
  customReportBlocks,
  reportSections,
  visibleCustomReport,
  type CustomReportBlock,
  type CustomReportDocument,
  type CustomReportFilter,
  type CustomReportParams,
  type ProjectGroup,
  type ProjectSummary,
} from '@enterprise-platform/contracts-workspace';
import { formatDate } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { takeLegacyHiddenColumns } from '../custom-report-columns';
import { customReportFileName, customReportSheets, formatCustomCell } from '../custom-report-export';
import { saveBlob } from '../report-center-model';
import { readHiddenFields, writeHiddenFields } from '../report-hidden-fields';
import { REPORT_PERIOD_LABELS, presetRange, type ReportPeriodPreset } from '../report-period';
import { downloadReportXlsx } from '../report-xlsx';
import { PROJECT_STATUS_LABELS } from '../workspace-labels';
import * as api from '../workspace-api';
import { Choice } from './choice';
import { ReportExportActions } from './report-export-actions';
import styles from './custom-report.module.scss';
import { useDirectory } from './use-directory';

const PRESETS: readonly ReportPeriodPreset[] = ['week', 'month', 'quarter', 'year', 'custom'];
/** Kỳ của DỰ ÁN: thêm "Tất cả" (toàn bộ dự án từ trước đến giờ, không lọc theo thời gian thực hiện). */
type ProjectPeriodPreset = 'all' | Exclude<ReportPeriodPreset, 'week'>;
const PROJECT_PRESETS: readonly ProjectPeriodPreset[] = ['all', 'month', 'quarter', 'year', 'custom'];
const PROJECT_PRESET_LABELS: Record<ProjectPeriodPreset, string> = { ...REPORT_PERIOD_LABELS, all: 'Tất cả' };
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
 * Một thanh chọn kỳ: nhãn, các nút chọn nhanh, và hoặc hai ô ngày (khi "Tuỳ chọn") hoặc khoảng ngày đang chọn. Dùng cho cả hai kỳ của
 * báo cáo (kỳ chính = ngày nhắn tin; kỳ thứ hai = thời gian thực hiện của dự án).
 */
function PeriodControls<T extends string>({
  label,
  presets,
  labelOf,
  preset,
  range,
  custom,
  emptyText,
  onPreset,
  onCustom,
}: {
  readonly label: string;
  readonly presets: readonly T[];
  readonly labelOf: (preset: T) => string;
  readonly preset: T;
  /** Khoảng đang chọn; vắng là "không giới hạn" (ví dụ "Tất cả"). */
  readonly range?: { readonly from: string; readonly to: string };
  readonly custom: { readonly from: string; readonly to: string };
  readonly emptyText?: string;
  readonly onPreset: (preset: T) => void;
  readonly onCustom: (range: { from: string; to: string }) => void;
}) {
  return (
    <>
      <strong className={styles.barLabel}>{label}</strong>
      <div className={styles.period} role="group" aria-label={label}>
        {presets.map((entry) => (
          <button
            key={entry}
            type="button"
            aria-pressed={preset === entry}
            className={preset === entry ? styles.periodActive : undefined}
            onClick={() => onPreset(entry)}
          >
            {labelOf(entry)}
          </button>
        ))}
      </div>
      {preset === 'custom' ? (
        <>
          <label>
            Từ{' '}
            <span style={{ display: 'inline-block', width: 140 }}>
              <DatePickerInput height={32} value={custom.from} onChange={(value) => onCustom({ ...custom, from: value })} />
            </span>
          </label>
          <label>
            Đến{' '}
            <span style={{ display: 'inline-block', width: 140 }}>
              <DatePickerInput height={32} value={custom.to} onChange={(value) => onCustom({ ...custom, to: value })} />
            </span>
          </label>
        </>
      ) : range ? (
        <span>
          {formatDate(range.from)} – {formatDate(range.to)}
        </span>
      ) : (
        <span>{emptyText}</span>
      )}
    </>
  );
}

/**
 * Một báo cáo riêng của công ty: chọn kỳ, tải tài liệu từ server (server tự kẹp phạm vi theo người xem), vẽ khối và xuất Excel
 * từ chính tài liệu đó, PDF và Word từ server. Báo cáo mới của một công ty không phải viết thêm gì ở đây.
 */
export function CustomReportView({
  reportKey,
  filters = [],
  periodLabel = 'Kỳ báo cáo',
  defaultStatus = '',
  canExport = true,
}: {
  readonly reportKey: string;
  readonly filters?: readonly CustomReportFilter[];
  /** Tên thanh kỳ chính (ví dụ "Ngày nhắn tin báo cáo"). */
  readonly periodLabel?: string;
  /** Trạng thái dự án chọn sẵn (khoá, ví dụ `active`); rỗng là mọi trạng thái. */
  readonly defaultStatus?: string;
  /** Được xuất tệp (`workspace.report.export`); tắt thì ẩn nút xuất. */
  readonly canExport?: boolean;
}) {
  const storageKey = `custom:${reportKey}`;
  const directory = useDirectory();
  const [preset, setPreset] = useState<ReportPeriodPreset>('month');
  const [custom, setCustom] = useState(() => presetRange('month'));
  // Kỳ thứ hai (chỉ báo cáo nào khai báo `projectPeriod`): chọn DỰ ÁN theo thời gian thực hiện. Mặc định "Tất cả".
  const [projectPreset, setProjectPreset] = useState<ProjectPeriodPreset>('all');
  const [projectCustom, setProjectCustom] = useState(() => presetRange('year'));
  const [doc, setDoc] = useState<CustomReportDocument>();
  // Phần, trường người dùng đã bỏ (nhớ theo trình duyệt, riêng từng báo cáo). Áp cho cả màn hình lẫn mọi tệp xuất.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => readHiddenFields(storageKey));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [projectId, setProjectId] = useState('');
  const [group, setGroup] = useState('');
  const [status, setStatus] = useState(defaultStatus);
  const [userId, setUserId] = useState('');
  const [latest, setLatest] = useState(false);
  const [projects, setProjects] = useState<readonly ProjectSummary[]>([]);
  const [groups, setGroups] = useState<readonly ProjectGroup[]>([]);
  const uses = (filter: CustomReportFilter) => filters.includes(filter);
  const usesProjectPeriod = filters.includes('projectPeriod');

  // Danh mục cho các ô lọc: chỉ tải thứ báo cáo này dùng. Server chỉ trả dự án người dùng thấy được.
  const needProjects = uses('project');
  const needGroups = uses('projectType');
  useEffect(() => {
    if (needProjects) api.listAllProjects().then(setProjects).catch(() => setProjects([]));
  }, [needProjects]);
  useEffect(() => {
    if (needGroups) api.listProjectGroups().then((list) => setGroups(list.items)).catch(() => setGroups([]));
  }, [needGroups]);

  const changeHidden = useCallback(
    (next: ReadonlySet<string>) => {
      setHidden(next);
      writeHiddenFields(storageKey, next);
    },
    [storageKey],
  );
  const shown = useMemo(() => (doc ? visibleCustomReport(doc, hidden) : undefined), [doc, hidden]);

  const range = preset === 'custom' ? custom : presetRange(preset);
  const projectRange =
    projectPreset === 'all' ? undefined : projectPreset === 'custom' ? projectCustom : presetRange(projectPreset);
  const from = useMemo(() => (range.from ? new Date(`${range.from}T00:00:00`).toISOString() : undefined), [range.from]);
  const to = useMemo(() => (range.to ? new Date(`${range.to}T23:59:59`).toISOString() : undefined), [range.to]);

  const params = useMemo<CustomReportParams>(
    () => ({
      from,
      to,
      ...(usesProjectPeriod && projectRange?.from ? { projectFrom: projectRange.from } : {}),
      ...(usesProjectPeriod && projectRange?.to ? { projectTo: projectRange.to } : {}),
      ...(projectId ? { projectIds: projectId } : {}),
      ...(group ? { groups: group } : {}),
      ...(status ? { statuses: status } : {}),
      ...(userId ? { userId } : {}),
      ...(latest ? { latest: '1' } : {}),
    }),
    [from, to, usesProjectPeriod, projectRange?.from, projectRange?.to, projectId, group, status, userId, latest],
  );

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const loaded = await api.loadCustomReport(reportKey, params);
      // Lựa chọn của nút "Cột hiển thị" trước đây: chuyển một lần sang cách lưu mới.
      const legacy = takeLegacyHiddenColumns(reportKey, loaded);
      if (legacy.size > 0) changeHidden(new Set([...readHiddenFields(storageKey), ...legacy]));
      setDoc(loaded);
      setError(undefined);
    } catch (cause) {
      setDoc(undefined);
      setError((cause as { message?: string })?.message ?? 'Không tải được báo cáo.');
    } finally {
      setLoading(false);
    }
  }, [reportKey, params, storageKey, changeHidden]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return (
    <div>
      <div className={styles.bar}>
        <PeriodControls
          label={periodLabel}
          presets={PRESETS}
          labelOf={(entry) => REPORT_PERIOD_LABELS[entry]}
          preset={preset}
          range={range}
          custom={custom}
          onPreset={(entry) => {
            if (entry === 'custom') setCustom(range);
            setPreset(entry);
          }}
          onCustom={setCustom}
        />
        <span className={styles.spacer} />
        {loading ? <span>Đang tải…</span> : null}
        <button type="button" className={styles.stripButton} aria-label="Tải lại" onClick={() => void reload()}>
          <RefreshCw size={14} />
        </button>
        <ReportExportActions
          className={styles.stripButton}
          hidden={hidden}
          onHidden={changeHidden}
          loadSections={async () => reportSections(customReportBlocks(doc?.blocks ?? []))}
          onExport={async (format) => {
            if (!shown) return;
            // Excel dựng tại chỗ để giữ đúng form mẫu của công ty; PDF, Word do server dựng.
            if (format === 'xlsx') return downloadReportXlsx(customReportFileName(shown), customReportSheets(shown));
            const file = await api.fetchCustomReportFile(reportKey, params, hidden, format);
            saveBlob(file.blob, file.fileName);
          }}
          onError={setError}
          disabled={!doc || loading}
          canExport={canExport}
        />
      </div>
      {uses('projectPeriod') ? (
        <div className={`${styles.bar} ${styles.barSecond}`}>
          <PeriodControls
            label="Dự án thực hiện trong kỳ"
            presets={PROJECT_PRESETS}
            labelOf={(entry) => PROJECT_PRESET_LABELS[entry]}
            preset={projectPreset}
            range={projectRange}
            custom={projectCustom}
            emptyText="Toàn bộ dự án từ trước đến giờ"
            onPreset={(entry) => {
              if (entry === 'custom') setProjectCustom(projectRange ?? presetRange('year'));
              setProjectPreset(entry);
            }}
            onCustom={setProjectCustom}
          />
        </div>
      ) : null}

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

      {doc && shown ? (
        <div className={styles.doc}>
          <div>
            <h2 className={styles.heading}>{doc.title}</h2>
            {doc.subtitle ? <p className={styles.sub}>{doc.subtitle}</p> : null}
          </div>
          {shown.blocks.map((block, index) => (
            <CustomReportBlockView key={index} block={block} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
