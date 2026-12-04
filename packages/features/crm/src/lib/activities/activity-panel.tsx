'use client';

import {
  ACTIVITY_STATUS_LABELS,
  ACTIVITY_TYPE_LABELS,
  CRM_ASSISTANT_ACTIONS,
  CRM_LIST_PAGE_SIZE,
  type Activity,
  type ActivityStatus,
  type ActivityType,
} from '@enterprise-platform/contracts-crm';
import { useAssistantSaved } from '@enterprise-platform/feature-module-shell';
import { formatDateTime, toast } from '@enterprise-platform/shared-ui';
import { DateTimePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { CalendarClock, CheckCircle2, ClipboardList, Mail, Pencil, Phone, Plus, Users } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { SaleTargetFields } from '../components/sale-target-fields';
import { usePagedList } from '../components/use-paged-list';
import { createActivity, errorMessage, getActivity, listActivities, updateActivity } from '../crm-api';
import { useCanWrite, useCrm } from '../crm-context';
import { isOverdue, personName } from '../sales.model';
import styles from '../sales.module.scss';
import {
  Card,
  ChipGroup,
  DataTable,
  DateCell,
  FilterBar,
  FilterItem,
  FormDialog,
  FormSection,
  IconAction,
  InfoItem,
  InfoList,
  PersonChip,
  PersonSelect,
  PrimaryCell,
  TextCell,
  actionsColumn,
  toSortParam,
  type ChipOption,
  type DataColumn,
  type SortState,
} from '../ui';
import local from './activities.module.scss';
import {
  DUE_PRESET_LABELS,
  activityEmptyTitle,
  activityTableId,
  availableDuePresets,
  dueAtPreset,
  type ActivityScope,
  type ActivityStatusFilter,
} from './activity.model';

export type { ActivityScope } from './activity.model';

const STATUS_TONE: Record<ActivityStatus, 'info' | 'success' | 'neutral'> = {
  OPEN: 'info',
  DONE: 'success',
  CANCELLED: 'neutral',
};

const TYPE_ICON: Record<ActivityType, ReactNode> = {
  CALL: <Phone size={14} />,
  EMAIL: <Mail size={14} />,
  MEETING: <Users size={14} />,
  TASK: <ClipboardList size={14} />,
};

const STATUS_CHIPS: readonly ChipOption<ActivityStatusFilter>[] = [
  { value: '', label: 'Tất cả' },
  { value: 'OPEN', label: ACTIVITY_STATUS_LABELS.OPEN },
  { value: 'DONE', label: ACTIVITY_STATUS_LABELS.DONE },
  { value: 'CANCELLED', label: ACTIVITY_STATUS_LABELS.CANCELLED },
];

const TYPE_CHIPS: readonly ChipOption<ActivityType>[] = (Object.keys(ACTIVITY_TYPE_LABELS) as ActivityType[]).map((value) => ({
  value,
  label: ACTIVITY_TYPE_LABELS[value],
}));

const EDIT_STATUS_CHIPS: readonly ChipOption<ActivityStatus>[] = (Object.keys(ACTIVITY_STATUS_LABELS) as ActivityStatus[]).map((value) => ({
  value,
  label: ACTIVITY_STATUS_LABELS[value],
}));

function ActivityStatusPill({ activity }: { activity: Activity }) {
  return isOverdue(activity) ? (
    <StatusPill tone="danger">Quá hạn</StatusPill>
  ) : (
    <StatusPill tone={STATUS_TONE[activity.status]}>{ACTIVITY_STATUS_LABELS[activity.status]}</StatusPill>
  );
}

function TypeLabel({ type }: { type: ActivityType }) {
  return (
    <span className={local.type}>
      <span className={local.typeIcon} aria-hidden>
        {TYPE_ICON[type]}
      </span>
      {ACTIVITY_TYPE_LABELS[type]}
    </span>
  );
}

/**
 * Hoạt động gắn khách hàng hoặc dự án bán hàng: lọc trạng thái bằng chip, sắp xếp mọi cột ở server, thêm, sửa,
 * hoàn tất kèm kết quả. Dùng ở tab Hoạt động của khách, ngăn chi tiết dự án và trang "Hoạt động".
 */
export function ActivityPanel({
  scope,
  focusId,
  showTarget = false,
  defaultStatus = '',
  assigneeFilter = false,
  onTotalChange,
  onLayerChange,
}: {
  scope: ActivityScope;
  /** Mở sẵn hoạt động này (từ thông báo nhắc hạn). */
  focusId?: string;
  /** Hiện cột khách hàng, dự án bán hàng (trang Hoạt động). */
  showTarget?: boolean;
  /** Lọc trạng thái lúc mở, ví dụ `OPEN` ở trang Hoạt động. */
  defaultStatus?: ActivityStatus | '';
  /** Hiện ô lọc người được giao trong thanh lọc (trang Hoạt động). */
  assigneeFilter?: boolean;
  /** Báo tổng số dòng sau lọc (đếm trên tab, đầu trang). */
  onTotalChange?: (total: number) => void;
  /** Báo đang mở hộp con (thêm, sửa, hoàn tất, xem): khung cha dùng để không đóng theo phím Esc của hộp con. */
  onLayerChange?: (open: boolean) => void;
}) {
  const { people, currentUserId } = useCrm();
  const canWrite = useCanWrite();
  const [status, setStatus] = useState<ActivityStatusFilter>(defaultStatus);
  const [assigneeUserId, setAssigneeUserId] = useState('');
  const [sort, setSort] = useState<SortState>();
  const [pageSize, setPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const [editing, setEditing] = useState<Activity | 'new' | null>(null);
  const [viewing, setViewing] = useState<Activity | null>(null);
  const [completing, setCompleting] = useState<Activity | null>(null);
  const [handledFocus, setHandledFocus] = useState<string>();

  const effectiveScope: ActivityScope = assigneeFilter && assigneeUserId ? { ...scope, assigneeUserId } : scope;
  const query = { ...effectiveScope, status: status || undefined, sort: toSortParam(sort) };
  const list = usePagedList(JSON.stringify({ ...query, pageSize }), pageSize, (page) => listActivities({ ...query, page, limit: pageSize }));
  useAssistantSaved([CRM_ASSISTANT_ACTIONS.createActivity.key], list.reload);

  const loaded = !list.loading || list.items.length > 0;
  useEffect(() => {
    if (loaded && !list.error) onTotalChange?.(list.total);
  }, [loaded, list.total, list.error, onTotalChange]);

  const layerOpen = Boolean(editing || completing || viewing);
  useEffect(() => {
    onLayerChange?.(layerOpen);
  }, [layerOpen, onLayerChange]);

  // Mở hoạt động được trỏ tới từ thông báo (một lần cho mỗi id).
  useEffect(() => {
    if (!focusId || handledFocus === focusId) return;
    setHandledFocus(focusId);
    getActivity(focusId)
      .then((activity) => (canWrite ? setEditing(activity) : setViewing(activity)))
      .catch((cause) => toast.error(errorMessage(cause, 'Không mở được hoạt động.')));
  }, [focusId, handledFocus, canWrite]);

  const columns = useMemo<DataColumn<Activity>[]>(
    () => [
      { title: 'Loại', dataIndex: 'type', width: 130, render: (value: ActivityType) => <TypeLabel type={value} /> },
      {
        title: 'Tiêu đề',
        dataIndex: 'subject',
        width: 300,
        render: (value: string, row) => <PrimaryCell title={value} sub={row.description ? shorten(row.description, 140) : undefined} />,
      },
      ...(showTarget
        ? [
            {
              title: 'Khách hàng / dự án bán hàng',
              dataIndex: 'customerName',
              width: 260,
              render: (value: string | null, row: Activity) =>
                value || row.opportunityName ? (
                  <PrimaryCell title={value ?? row.opportunityName} sub={value ? (row.opportunityName ?? undefined) : undefined} />
                ) : (
                  <TextCell value={null} />
                ),
            } satisfies DataColumn<Activity>,
          ]
        : []),
      {
        title: 'Người được giao',
        dataIndex: 'assigneeUserId',
        width: 190,
        render: (value: string) => <PersonChip name={value ? personName(people, value) : undefined} userId={value} />,
      },
      { title: 'Hạn', dataIndex: 'dueAt', width: 150, render: (value: string | null, row) => <DateCell value={value} withTime overdue={isOverdue(row)} /> },
      { title: 'Trạng thái', dataIndex: 'status', width: 130, render: (_: ActivityStatus, row) => <ActivityStatusPill activity={row} /> },
      { title: 'Kết quả', dataIndex: 'result', width: 260, render: (value: string | null) => <TextCell value={value ? shorten(value, 200) : null} /> },
      { title: 'Hoàn tất lúc', dataIndex: 'completedAt', width: 150, render: (value: string | null) => <DateCell value={value} withTime /> },
      ...(canWrite
        ? [
            actionsColumn<Activity>(
              (row) => (
                <>
                  {row.status === 'OPEN' ? <IconAction label="Hoàn tất" icon={<CheckCircle2 size={16} />} onClick={() => setCompleting(row)} /> : null}
                  <IconAction label="Sửa" icon={<Pencil size={15} />} onClick={() => setEditing(row)} />
                </>
              ),
              84,
            ),
          ]
        : []),
    ],
    [people, canWrite, showTarget],
  );

  const canCreate = canWrite && Boolean(scope.customerId || scope.opportunityId);
  const filtered = status !== defaultStatus || Boolean(assigneeUserId);
  const resetFilters = () => {
    setStatus(defaultStatus);
    setAssigneeUserId('');
  };

  return (
    <Card flush aria-label="Hoạt động">
      <FilterBar
        active={filtered}
        onReset={resetFilters}
        end={
          canCreate ? (
            <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
              <Plus size={15} /> Thêm hoạt động
            </button>
          ) : null
        }
      >
        <ChipGroup aria-label="Lọc theo trạng thái" options={STATUS_CHIPS} value={status} onChange={setStatus} />
        {assigneeFilter ? (
          <FilterItem wide>
            <PersonSelect people={people} currentUserId={currentUserId} value={assigneeUserId} placeholder="Mọi người được giao" onChange={setAssigneeUserId} />
          </FilterItem>
        ) : null}
      </FilterBar>
      <DataTable<Activity>
        tableId={activityTableId(scope)}
        aria-label="Bảng hoạt động"
        rowKey="id"
        columns={columns}
        rows={list.items}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        sort={sort}
        onSortChange={setSort}
        onRowClick={(row) => (canWrite ? setEditing(row) : setViewing(row))}
        noun="hoạt động"
        empty={{
          title: activityEmptyTitle(status, Boolean(assigneeUserId)),
          description: canCreate && !filtered ? 'Ghi lại cuộc gọi, buổi gặp, email hay việc cần làm để cả nhóm cùng theo dõi.' : undefined,
          icon: <CalendarClock size={22} />,
          action: filtered ? (
            <button type="button" className={styles.buttonGhost} onClick={resetFilters}>
              Xoá bộ lọc
            </button>
          ) : canCreate ? (
            <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
              <Plus size={15} /> Thêm hoạt động
            </button>
          ) : undefined,
        }}
        pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange: setPageSize }}
      />
      {editing ? (
        <ActivityFormDialog
          activity={editing === 'new' ? undefined : editing}
          scope={scope}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
      {completing ? (
        <CompleteActivityDialog
          activity={completing}
          onClose={() => setCompleting(null)}
          onSaved={() => {
            setCompleting(null);
            list.reload();
          }}
        />
      ) : null}
      {viewing ? <ActivityViewDialog activity={viewing} onClose={() => setViewing(null)} /> : null}
    </Card>
  );
}

function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/** Nhóm ô không bọc `<label>` (chip, nút hạn nhanh): bấm vào nhãn không vô tình chọn chip đầu. */
function FieldGroup({ label, required, wide, children }: { label: string; required?: boolean; wide?: boolean; children: ReactNode }) {
  return (
    <div className={wide ? `${styles.field} ${styles.fieldWide}` : styles.field} role="group" aria-label={label}>
      <span className={styles.fieldLabel}>
        {label}
        {required ? <span className={styles.required}> *</span> : null}
      </span>
      {children}
    </div>
  );
}

interface ActivityFormValues {
  type: ActivityType;
  subject: string;
  description: string;
  assigneeUserId: string;
  dueAt: string;
  status: ActivityStatus;
  result: string;
  /** Chỉ nhập khi nơi mở form chưa gắn khách hay dự án nào. */
  customerId: string;
  opportunityId: string;
}

export function ActivityFormDialog({
  activity,
  scope,
  draft,
  onClose,
  onSaved,
}: {
  activity?: Activity;
  scope: ActivityScope;
  /** Bản nháp Trợ lý gửi vào form đang mở: chỉ ghi đè các ô có trong đó. */
  draft?: Readonly<Record<string, string>>;
  onClose: () => void;
  onSaved: (saved: Activity) => void;
}) {
  const { people, currentUserId } = useCrm();
  const [initial] = useState<ActivityFormValues>(() => ({
    type: activity?.type ?? 'CALL',
    subject: activity?.subject ?? '',
    description: activity?.description ?? '',
    assigneeUserId: activity?.assigneeUserId ?? '',
    dueAt: activity?.dueAt ?? '',
    status: activity?.status ?? 'OPEN',
    result: activity?.result ?? '',
    customerId: '',
    opportunityId: '',
  }));
  const [form, setForm] = useState(initial);
  const [submitting, setSubmitting] = useState(false);
  const [subjectError, setSubjectError] = useState<string>();
  const [error, setError] = useState<string>();
  const set = <K extends keyof ActivityFormValues>(key: K, value: ActivityFormValues[K]) => setForm((current) => ({ ...current, [key]: value }));
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const presets = useMemo(() => availableDuePresets(), []);
  useEffect(() => {
    if (draft) setForm((current) => ({ ...current, ...draft }));
  }, [draft]);
  const opportunityId = scope.opportunityId ?? form.opportunityId;
  const customerId = scope.customerId ?? form.customerId;

  async function submit() {
    if (!form.subject.trim()) {
      setSubjectError('Vui lòng nhập tiêu đề hoạt động.');
      return;
    }
    setSubjectError(undefined);
    setSubmitting(true);
    setError(undefined);
    try {
      let saved: Activity;
      if (activity) {
        saved = await updateActivity(activity.id, {
          version: activity.version,
          type: form.type,
          subject: form.subject.trim(),
          description: form.description.trim() || null,
          assigneeUserId: form.assigneeUserId || activity.assigneeUserId,
          dueAt: form.dueAt || null,
          status: form.status,
          result: form.result.trim() || null,
        });
      } else {
        saved = await createActivity({
          type: form.type,
          subject: form.subject.trim(),
          description: form.description.trim() || null,
          customerId: opportunityId ? null : customerId || null,
          opportunityId: opportunityId || null,
          assigneeUserId: form.assigneeUserId || null,
          dueAt: form.dueAt || null,
        });
      }
      toast.success('Đã lưu hoạt động.');
      onSaved(saved);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được hoạt động.'));
    } finally {
      setSubmitting(false);
    }
  }

  const target = activity ? [activity.customerName, activity.opportunityName].filter(Boolean).join(' · ') : undefined;

  return (
    <CrmDialog
      open
      wide
      title={activity ? 'Sửa hoạt động' : 'Thêm hoạt động'}
      subtitle={target || undefined}
      submitting={submitting}
      dirty={dirty}
      error={error}
      footerStart={<span className={styles.fieldHint}>Ctrl + Enter để lưu nhanh</span>}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection>
        {activity || scope.customerId || scope.opportunityId ? null : (
          <SaleTargetFields
            customerId={form.customerId}
            opportunityId={form.opportunityId}
            onCustomerChange={(value) => set('customerId', value)}
            onOpportunityChange={(value) => set('opportunityId', value)}
          />
        )}
        <FieldGroup label="Loại" required wide>
          <ChipGroup aria-label="Loại hoạt động" options={TYPE_CHIPS} value={form.type} onChange={(value) => set('type', value)} />
        </FieldGroup>
        <Field label="Tiêu đề" required wide error={subjectError}>
          <input
            className={styles.input}
            value={form.subject}
            maxLength={300}
            placeholder="Ví dụ: Gọi xác nhận nhu cầu vật tư quý 1"
            onChange={(event) => {
              set('subject', event.target.value);
              if (subjectError && event.target.value.trim()) setSubjectError(undefined);
            }}
          />
        </Field>
        <Field label="Người được giao" hint={activity ? undefined : 'Để trống thì giao cho bạn'}>
          <PersonSelect
            people={people}
            currentUserId={currentUserId}
            value={form.assigneeUserId}
            clearable={!activity}
            onChange={(value) => set('assigneeUserId', value)}
          />
        </Field>
        <FieldGroup label="Hạn">
          <DateTimePickerInput value={form.dueAt || undefined} onChange={(value) => set('dueAt', value)} height={38} aria-label="Hạn" />
          <span className={local.presets}>
            {presets.map((preset) => (
              <button key={preset} type="button" className={local.preset} onClick={() => set('dueAt', dueAtPreset(preset))}>
                {DUE_PRESET_LABELS[preset]}
              </button>
            ))}
          </span>
        </FieldGroup>
        {activity ? (
          <FieldGroup label="Trạng thái" wide>
            <ChipGroup aria-label="Trạng thái hoạt động" options={EDIT_STATUS_CHIPS} value={form.status} onChange={(value) => set('status', value)} />
          </FieldGroup>
        ) : null}
        <Field label="Mô tả" wide>
          <textarea className={styles.textarea} rows={3} value={form.description} maxLength={4000} onChange={(event) => set('description', event.target.value)} />
        </Field>
        {activity ? (
          <Field label="Kết quả" wide>
            <textarea className={styles.textarea} rows={3} value={form.result} maxLength={4000} onChange={(event) => set('result', event.target.value)} />
          </Field>
        ) : null}
      </FormSection>
    </CrmDialog>
  );
}

function CompleteActivityDialog({ activity, onClose, onSaved }: { activity: Activity; onClose: () => void; onSaved: () => void }) {
  const [result, setResult] = useState(activity.result ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  async function submit() {
    setSubmitting(true);
    try {
      await updateActivity(activity.id, { version: activity.version, status: 'DONE', result: result.trim() || null });
      toast.success('Đã hoàn tất hoạt động.');
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được kết quả.'));
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <CrmDialog
      open
      title="Hoàn tất hoạt động"
      subtitle={activity.subject}
      submitLabel="Hoàn tất"
      submitting={submitting}
      dirty={result !== (activity.result ?? '')}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field label="Kết quả" hint="Khách nói gì, đã thống nhất gì, bước tiếp theo là gì.">
        <textarea className={styles.textarea} rows={5} value={result} maxLength={4000} onChange={(event) => setResult(event.target.value)} />
      </Field>
    </CrmDialog>
  );
}

/** Xem hoạt động (người chỉ có quyền đọc). */
function ActivityViewDialog({ activity, onClose }: { activity: Activity; onClose: () => void }) {
  const { people } = useCrm();
  return (
    <FormDialog readOnly size="lg" title={activity.subject} subtitle={ACTIVITY_TYPE_LABELS[activity.type]} onClose={onClose}>
      <InfoList columns={2}>
        <InfoItem label="Trạng thái">
          <ActivityStatusPill activity={activity} />
        </InfoItem>
        <InfoItem label="Người được giao">
          <PersonChip name={personName(people, activity.assigneeUserId) || undefined} userId={activity.assigneeUserId} />
        </InfoItem>
        <InfoItem label="Khách hàng">{activity.customerName}</InfoItem>
        <InfoItem label="Dự án bán hàng">{activity.opportunityName}</InfoItem>
        <InfoItem label="Hạn">{activity.dueAt ? formatDateTime(activity.dueAt) : null}</InfoItem>
        <InfoItem label="Hoàn tất lúc">{activity.completedAt ? formatDateTime(activity.completedAt) : null}</InfoItem>
        <InfoItem label="Mô tả" wide>
          {activity.description ? <span className={local.multiline}>{activity.description}</span> : null}
        </InfoItem>
        <InfoItem label="Kết quả" wide>
          {activity.result ? <span className={local.multiline}>{activity.result}</span> : null}
        </InfoItem>
      </InfoList>
    </FormDialog>
  );
}
