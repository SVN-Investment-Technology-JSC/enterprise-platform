'use client';

import type { ReportCenterCatalogItem, ReportParamKey } from '@enterprise-platform/contracts-workspace';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  CENTER_PERIOD_LABELS,
  DEFAULT_PERIOD,
  centerPeriodRange,
  type CenterPeriodPreset,
  type ReportFormState,
} from '../../report-center-model';
import { PROJECT_STATUS_LABELS, WORK_ITEM_STATUS_LABELS } from '../../workspace-labels';
import * as api from '../../workspace-api';
import { formatDay } from '../../report-center-format';
import { Choice } from '../choice';
import { useDirectory } from '../use-directory';
import styles from './report-center.module.scss';

interface Option {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

/** Chọn nhiều giá trị: các mục đã chọn là chip có nút bỏ, ô chọn bên dưới thêm từng mục (gõ để lọc). */
function MultiPick({
  label,
  placeholder,
  options,
  value,
  onChange,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly options: readonly Option[];
  readonly value: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
}) {
  const chosen = new Set(value);
  const labelOf = (id: string) => options.find((option) => option.value === id)?.label ?? id;
  return (
    <div className={`${styles.field} ${styles.fieldWide}`}>
      <span className={styles.fieldLabel}>{label}</span>
      <Choice
        label={`${label}: thêm`}
        value=""
        placeholder={placeholder}
        options={options.filter((option) => !chosen.has(option.value))}
        onChange={(next) => next && onChange([...value, next])}
      />
      {value.length > 0 ? (
        <div className={styles.chips}>
          {value.map((id) => (
            <span key={id} className={styles.chip}>
              <span title={labelOf(id)}>{labelOf(id)}</span>
              <button type="button" aria-label={`Bỏ ${labelOf(id)}`} onClick={() => onChange(value.filter((entry) => entry !== id))}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function PeriodField({
  reportKey,
  form,
  onChange,
}: {
  readonly reportKey: ReportCenterCatalogItem['key'];
  readonly form: ReportFormState;
  readonly onChange: (patch: Partial<ReportFormState>) => void;
}) {
  const presets: CenterPeriodPreset[] = [
    ...(DEFAULT_PERIOD[reportKey] === 'all' ? (['all'] as const) : []),
    'week',
    'month',
    'lastMonth',
    'quarter',
    'year',
    'custom',
  ];
  const range = form.preset === 'all' ? undefined : form.preset === 'custom' ? { from: form.customFrom, to: form.customTo } : centerPeriodRange(form.preset);
  return (
    <div className={styles.field}>
      <span className={styles.fieldLabel}>Kỳ báo cáo</span>
      <div className={styles.period} role="group" aria-label="Kỳ báo cáo">
        {presets.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={form.preset === preset}
            className={form.preset === preset ? styles.periodActive : undefined}
            onClick={() => {
              if (preset === 'custom' && form.preset !== 'custom' && range) onChange({ preset, customFrom: range.from, customTo: range.to });
              else onChange({ preset });
            }}
          >
            {CENTER_PERIOD_LABELS[preset]}
          </button>
        ))}
      </div>
      {form.preset === 'custom' ? (
        <div className={styles.dates}>
          <span style={{ width: 150 }}>
            <DatePickerInput height={34} value={form.customFrom} onChange={(value) => onChange({ customFrom: value })} />
          </span>
          <span>đến</span>
          <span style={{ width: 150 }}>
            <DatePickerInput height={34} value={form.customTo} onChange={(value) => onChange({ customTo: value })} />
          </span>
        </div>
      ) : range ? (
        <p className={styles.hint}>
          {formatDay(range.from)} – {formatDay(range.to)}
        </p>
      ) : (
        <p className={styles.hint}>Không giới hạn theo kỳ</p>
      )}
    </div>
  );
}

const GRANULARITY_OPTIONS: Option[] = [
  { value: 'month', label: 'Theo tháng' },
  { value: 'quarter', label: 'Theo quý' },
  { value: 'year', label: 'Theo năm' },
];

/**
 * Form tham số của một báo cáo: chỉ vẽ những ô mà báo cáo khai báo (`params`). Danh mục cho các ô (dự án, phòng ban, người, khách hàng,
 * phân loại) lấy từ API hiện có, nên chỉ chứa thứ người xem được thấy; phạm vi dữ liệu thật vẫn do server kẹp.
 */
export function ReportParamsForm({
  item,
  form,
  onChange,
}: {
  readonly item: ReportCenterCatalogItem;
  readonly form: ReportFormState;
  readonly onChange: (patch: Partial<ReportFormState>) => void;
}) {
  const uses = (param: ReportParamKey) => item.params.includes(param);
  const directory = useDirectory();
  const [projects, setProjects] = useState<readonly Option[]>([]);
  const [groups, setGroups] = useState<readonly Option[]>([]);
  const [customers, setCustomers] = useState<readonly Option[]>([]);

  const needProjects = uses('project') || uses('projects');
  useEffect(() => {
    if (!needProjects) return;
    let alive = true;
    api
      .listAllProjects()
      .then((list) => alive && setProjects(list.map((project) => ({ value: project.id, label: `${project.code} · ${project.name}` }))))
      .catch(() => alive && setProjects([]));
    return () => {
      alive = false;
    };
  }, [needProjects]);
  const needGroups = uses('projectType');
  useEffect(() => {
    if (!needGroups) return;
    let alive = true;
    api
      .listProjectGroups()
      .then((list) => alive && setGroups(list.items.map((group) => ({ value: group.name, label: group.name }))))
      .catch(() => alive && setGroups([]));
    return () => {
      alive = false;
    };
  }, [needGroups]);
  const needCustomers = uses('customer');
  useEffect(() => {
    if (!needCustomers) return;
    let alive = true;
    api
      .listCustomers()
      .then((list) => alive && setCustomers(list.map((customer) => ({ value: customer.id, label: customer.name }))))
      .catch(() => alive && setCustomers([]));
    return () => {
      alive = false;
    };
  }, [needCustomers]);

  const units = useMemo<Option[]>(() => directory.orgNodes.filter((node) => node.kind === 'unit').map((node) => ({ value: node.id, label: node.name })), [directory.orgNodes]);
  const people = useMemo<Option[]>(
    () => directory.people.map((person) => ({ value: person.userId, label: person.displayName, description: [person.positionName, person.unitNames.join(', ')].filter(Boolean).join(' · ') })),
    [directory.people],
  );
  const projectStatuses = useMemo<Option[]>(() => Object.entries(PROJECT_STATUS_LABELS).filter(([value]) => value !== 'cancelled').map(([value, label]) => ({ value, label })), []);
  const taskStatuses = useMemo<Option[]>(() => Object.entries(WORK_ITEM_STATUS_LABELS).map(([value, label]) => ({ value, label })), []);

  return (
    <form className={styles.form} aria-label="Tham số báo cáo" onSubmit={(event) => event.preventDefault()}>
      {uses('period') ? <PeriodField reportKey={item.key} form={form} onChange={onChange} /> : null}
      {uses('granularity') ? (
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Gộp số liệu</span>
          <Choice label="Gộp số liệu" value={form.granularity} options={GRANULARITY_OPTIONS} selectOnly onChange={(value) => onChange({ granularity: value })} />
        </div>
      ) : null}
      {uses('project') ? (
        <div className={`${styles.field} ${styles.fieldWide}`}>
          <span className={styles.fieldLabel}>Dự án{item.required.includes('project') ? ' (bắt buộc)' : ''}</span>
          <Choice label="Chọn dự án" value={form.projectId} placeholder="Chọn dự án cần báo cáo" options={projects} onChange={(value) => onChange({ projectId: value })} />
        </div>
      ) : null}
      {uses('projects') ? <MultiPick label="Dự án" placeholder="Thêm dự án (để trống là tất cả)" options={projects} value={form.projectIds} onChange={(next) => onChange({ projectIds: next })} /> : null}
      {uses('unit') ? <MultiPick label="Phòng ban" placeholder="Thêm phòng ban (để trống là tất cả)" options={units} value={form.unitIds} onChange={(next) => onChange({ unitIds: next })} /> : null}
      {uses('person') ? (
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Người</span>
          <Choice label="Chọn người" value={form.userId} emptyOption="Tất cả mọi người" options={people} onChange={(value) => onChange({ userId: value })} />
        </div>
      ) : null}
      {uses('projectStatus') ? <MultiPick label="Trạng thái dự án" placeholder="Thêm trạng thái (để trống là tất cả)" options={projectStatuses} value={form.statuses} onChange={(next) => onChange({ statuses: next })} /> : null}
      {uses('taskStatus') ? <MultiPick label="Trạng thái công việc" placeholder="Thêm trạng thái (để trống là tất cả)" options={taskStatuses} value={form.taskStatuses} onChange={(next) => onChange({ taskStatuses: next })} /> : null}
      {uses('projectType') ? <MultiPick label="Phân loại dự án" placeholder="Thêm phân loại (để trống là tất cả)" options={groups} value={form.groups} onChange={(next) => onChange({ groups: next })} /> : null}
      {uses('customer') ? <MultiPick label="Khách hàng" placeholder="Thêm khách hàng (để trống là tất cả)" options={customers} value={form.customerIds} onChange={(next) => onChange({ customerIds: next })} /> : null}
      {item.params.length === 0 ? <p className={styles.hint}>Báo cáo này không cần chọn tham số.</p> : null}
    </form>
  );
}
