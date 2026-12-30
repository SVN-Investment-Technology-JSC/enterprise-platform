'use client';

import type { CrmPerson, OpportunityDetail, OpportunityStagePlan, OpportunityStagePlanItem } from '@enterprise-platform/contracts-crm';
import { formatDateTime, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { CalendarClock, SkipForward, UsersRound } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { ConfirmDecision } from '../ui/confirm-decision';
import { errorMessage, skipStage, updateStageAssignee } from '../crm-api';
import { useCrm } from '../crm-context';
import {
  STAGE_PLAN_STATUS_LABELS,
  canSkipPlanItem,
  isDueOverdue,
  personName,
  stageAssigneeWarning,
  stagePlanTone,
} from '../sales.model';
import styles from '../sales.module.scss';
import {
  Callout,
  Card,
  DataTable,
  DateCell,
  IconAction,
  LoadingState,
  PersonChip,
  PersonSelect,
  PrimaryCell,
  actionsColumn,
  type DataColumn,
} from '../ui';
import view from './opportunities.module.scss';
import { bulkAssignTargets } from './opportunity-view.model';

type PlanRow = OpportunityStagePlanItem & { readonly rowId: string };

const STATUS_ORDER: Readonly<Record<OpportunityStagePlanItem['status'], number>> = { DONE: 0, ACTIVE: 1, PENDING: 2, SKIPPED: 3 };

const isFinished = (item: Pick<OpportunityStagePlanItem, 'status'>) => item.status === 'DONE' || item.status === 'SKIPPED';

/** Ghi chú của một giai đoạn đã bỏ qua: lý do, lúc nào, ai bỏ qua. */
function planNote(item: OpportunityStagePlanItem, people: readonly CrmPerson[]): string {
  if (item.status !== 'SKIPPED') return '';
  return [
    `Lý do bỏ qua: ${item.skippedReason ?? ''}`,
    item.skippedAt ? formatDateTime(item.skippedAt) : '',
    item.skippedBy ? personName(people, item.skippedBy) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Kế hoạch giai đoạn của dự án: người đảm nhận, trạng thái, hạn, ghi chú (cảnh báo thiếu người, lý do bỏ qua). Chủ
 * dự án hoặc quản trị bán hàng đổi người; người đủ điều kiện rời giai đoạn hiện tại bỏ qua được giai đoạn cho phép
 * bỏ qua.
 */
export function StagePlanPanel({
  opportunity,
  plan,
  canEdit,
  canSkip,
  onPlan,
}: {
  opportunity: Pick<OpportunityDetail, 'id' | 'name' | 'stageInfo'>;
  plan: OpportunityStagePlan | undefined;
  canEdit: boolean;
  canSkip: boolean;
  onPlan: (plan: OpportunityStagePlan) => void;
}) {
  const { people, currentUserId } = useCrm();
  const [editing, setEditing] = useState<OpportunityStagePlanItem>();
  const [bulkUser, setBulkUser] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [savingStage, setSavingStage] = useState<string>();
  const [skipping, setSkipping] = useState<OpportunityStagePlanItem>();
  /** Đổi người trên dòng, giao hàng loạt: chờ người dùng đồng ý. */
  const [pendingAssign, setPendingAssign] = useState<{ item: OpportunityStagePlanItem; userId: string }>();
  const [confirmingBulk, setConfirmingBulk] = useState(false);
  const open = opportunity.stageInfo.semantic === 'OPEN';
  const items = plan?.items;
  const rows = useMemo<PlanRow[]>(() => (items ?? []).map((item) => ({ ...item, rowId: item.stage.id })), [items]);
  const missing = rows.filter((item) => stageAssigneeWarning(item) && !isFinished(item));
  const canBulk = canEdit && open;
  const targets = bulkAssignTargets(rows, bulkUser, overwrite);

  /** Đổi người của một giai đoạn ngay trên dòng (giữ nguyên hạn đã đặt). */
  const assignOne = useCallback(
    async (item: OpportunityStagePlanItem, userId: string) => {
      setSavingStage(item.stage.id);
      try {
        onPlan(await updateStageAssignee(opportunity.id, item.stage.id, { assigneeUserId: userId || null }));
        toast.success(userId ? `Đã giao giai đoạn ${item.stage.name}.` : `Đã bỏ người đảm nhận giai đoạn ${item.stage.name}.`);
      } catch (cause) {
        throw new Error(errorMessage(cause, 'Không đổi được người đảm nhận.'));
      } finally {
        setSavingStage(undefined);
      }
    },
    [opportunity.id, onPlan],
  );

  /** Giao một người cho nhiều giai đoạn một lần; giai đoạn nào lỗi thì báo, các giai đoạn khác vẫn giao. */
  async function assignAll() {
    if (!targets.length) return;
    setBulkBusy(true);
    let latest: OpportunityStagePlan | undefined;
    const failed: string[] = [];
    for (const item of targets) {
      try {
        latest = await updateStageAssignee(opportunity.id, item.stage.id, { assigneeUserId: bulkUser });
      } catch {
        failed.push(item.stage.name);
      }
    }
    if (latest) onPlan(latest);
    setBulkBusy(false);
    const done = targets.length - failed.length;
    if (done) toast.success(`Đã giao ${done} giai đoạn cho ${personName(people, bulkUser)}.`);
    if (failed.length) toast.error(`Không giao được: ${failed.join(', ')}.`);
    if (!failed.length) setBulkUser('');
  }

  const columns = useMemo<DataColumn<PlanRow>[]>(() => {
    const canAssign = (item: OpportunityStagePlanItem) => canEdit && open && !isFinished(item);
    const canSkipItem = (item: OpportunityStagePlanItem) => canSkip && canSkipPlanItem(item, open);
    const all: DataColumn<PlanRow>[] = [
      {
        title: 'Giai đoạn',
        key: 'stage',
        dataIndex: ['stage', 'name'],
        width: 200,
        sortValue: (row) => row.sortOrder,
        render: (value: string) => <PrimaryCell title={value} />,
      },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        width: 120,
        sortValue: (row) => STATUS_ORDER[row.status],
        render: (_: unknown, row) => <StatusPill tone={stagePlanTone(row.status)}>{STAGE_PLAN_STATUS_LABELS[row.status]}</StatusPill>,
      },
      {
        title: 'Người đảm nhận',
        dataIndex: 'assigneeUserId',
        width: 230,
        sortValue: (row) => personName(people, row.assigneeUserId),
        // Bấm thẳng vào ô để đổi người (không qua hộp thoại); giai đoạn đã xong, đã bỏ qua thì chỉ xem.
        render: (value: string | null, row) =>
          canAssign(row) ? (
            <PersonSelect
              people={people}
              currentUserId={currentUserId}
              value={value ?? ''}
              placeholder="Chọn người"
              height={32}
              disabled={savingStage === row.stage.id || bulkBusy}
              aria-label={`Người đảm nhận giai đoạn ${row.stage.name}`}
              onChange={(next) => {
                if (next !== (value ?? '')) setPendingAssign({ item: row, userId: next });
              }}
            />
          ) : (
            <PersonChip name={value ? personName(people, value) : undefined} userId={value} />
          ),
      },
      {
        title: 'Hạn',
        dataIndex: 'dueDate',
        width: 120,
        render: (value: string | null, row) => <DateCell value={value} overdue={!isFinished(row) && isDueOverdue(value)} />,
      },
      {
        title: 'Ghi chú',
        key: 'note',
        width: 280,
        sortValue: (row) => (isFinished(row) ? planNote(row, people) : stageAssigneeWarning(row)),
        render: (_: unknown, row) => {
          const warning = isFinished(row) ? '' : stageAssigneeWarning(row);
          if (warning) return <span className={styles.fieldError}>{warning}</span>;
          const note = planNote(row, people);
          return note ? <span className={view.muted}>{note}</span> : null;
        },
      },
    ];
    if (rows.some((row) => canAssign(row) || canSkipItem(row))) {
      all.push(
        actionsColumn<PlanRow>(
          (row) => (
            <>
              {canAssign(row) ? <IconAction label="Đặt hạn hoàn thành" icon={<CalendarClock size={15} />} onClick={() => setEditing(row)} /> : null}
              {canSkipItem(row) ? <IconAction label="Bỏ qua giai đoạn" danger icon={<SkipForward size={15} />} onClick={() => setSkipping(row)} /> : null}
            </>
          ),
          88,
        ),
      );
    }
    return all;
  }, [people, rows, canEdit, canSkip, open, currentUserId, savingStage, bulkBusy, assignOne]);

  return (
    <Card flush title="Kế hoạch giai đoạn" aria-label="Kế hoạch giai đoạn">
      {missing.length ? (
        <div className={view.cardNotice}>
          <Callout tone="warning" role="status">
            {missing.length} giai đoạn chưa có người đảm nhận.
            {canBulk ? ' Dùng "Giao nhanh" để giao một người cho tất cả, hoặc bấm vào ô Người đảm nhận để chọn từng giai đoạn.' : ' Chủ dự án hoặc quản trị bán hàng chọn người cho từng giai đoạn.'}
          </Callout>
        </div>
      ) : null}
      {canBulk && plan ? (
        <div className={view.bulkAssign} role="group" aria-label="Giao nhanh người đảm nhận">
          <span className={view.bulkAssignLabel}>
            <UsersRound size={15} aria-hidden /> Giao nhanh
          </span>
          <div className={view.bulkAssignPerson}>
            <PersonSelect
              people={people}
              currentUserId={currentUserId}
              value={bulkUser}
              placeholder="Chọn một người cho các giai đoạn"
              height={34}
              disabled={bulkBusy}
              aria-label="Người nhận giao nhanh"
              onChange={setBulkUser}
            />
          </div>
          <label className={view.bulkAssignCheck}>
            <input type="checkbox" checked={overwrite} disabled={bulkBusy} onChange={(event) => setOverwrite(event.target.checked)} />
            Ghi đè cả giai đoạn đã có người
          </label>
          <button type="button" className={styles.buttonPrimary} disabled={!targets.length || bulkBusy} onClick={() => setConfirmingBulk(true)}>
            {bulkBusy ? 'Đang giao…' : bulkUser ? `Giao ${targets.length} giai đoạn` : 'Giao'}
          </button>
        </div>
      ) : null}
      {!plan ? (
        <LoadingState lines={3} label="Đang tải kế hoạch giai đoạn" />
      ) : (
        <DataTable<PlanRow>
          tableId="crm.opportunity.stage-plan"
          aria-label="Bảng kế hoạch giai đoạn"
          rowKey="rowId"
          columns={columns}
          rows={rows}
          clientSort
          noun="giai đoạn"
          empty={{ title: 'Chưa có kế hoạch giai đoạn' }}
        />
      )}
      {editing ? (
        <AssigneeDialog
          opportunityId={opportunity.id}
          item={editing}
          onClose={() => setEditing(undefined)}
          onSaved={(next) => {
            onPlan(next);
            setEditing(undefined);
            toast.success('Đã cập nhật người đảm nhận.');
          }}
        />
      ) : null}
      {pendingAssign ? (
        <ConfirmDecision
          title={pendingAssign.userId ? 'Giao giai đoạn?' : 'Bỏ người đảm nhận?'}
          subtitle={pendingAssign.item.stage.name}
          confirmLabel={pendingAssign.userId ? 'Đồng ý giao' : 'Đồng ý bỏ'}
          onClose={() => setPendingAssign(undefined)}
          onConfirm={() => assignOne(pendingAssign.item, pendingAssign.userId)}
        >
          <p className={styles.muted}>
            {pendingAssign.userId
              ? `Giao giai đoạn ${pendingAssign.item.stage.name} cho ${personName(people, pendingAssign.userId)}.`
              : `Giai đoạn ${pendingAssign.item.stage.name} sẽ chưa có người đảm nhận.`}
          </p>
        </ConfirmDecision>
      ) : null}
      {confirmingBulk ? (
        <ConfirmDecision title={`Giao ${targets.length} giai đoạn?`} confirmLabel="Đồng ý giao" onClose={() => setConfirmingBulk(false)} onConfirm={assignAll}>
          <p className={styles.muted}>
            Giao cho {personName(people, bulkUser)}: {targets.map((item) => item.stage.name).join(', ')}.
          </p>
        </ConfirmDecision>
      ) : null}
      {skipping ? (
        <SkipStageDialog
          opportunityId={opportunity.id}
          item={skipping}
          onClose={() => setSkipping(undefined)}
          onSaved={(next) => {
            onPlan(next);
            setSkipping(undefined);
            toast.success('Đã bỏ qua giai đoạn.');
          }}
        />
      ) : null}
    </Card>
  );
}

function AssigneeDialog({
  opportunityId,
  item,
  onClose,
  onSaved,
}: {
  opportunityId: string;
  item: OpportunityStagePlanItem;
  onClose: () => void;
  onSaved: (plan: OpportunityStagePlan) => void;
}) {
  const { people, currentUserId } = useCrm();
  const [assignee, setAssignee] = useState(item.assigneeUserId ?? '');
  const [dueDate, setDueDate] = useState(item.dueDate ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const dirty = assignee !== (item.assigneeUserId ?? '') || dueDate !== (item.dueDate ?? '');
  async function submit() {
    setSubmitting(true);
    setError(undefined);
    try {
      onSaved(await updateStageAssignee(opportunityId, item.stage.id, { assigneeUserId: assignee || null, dueDate: dueDate || null }));
    } catch (cause) {
      setError(errorMessage(cause, 'Không đổi được người đảm nhận.'));
      setSubmitting(false);
    }
  }
  return (
    <CrmDialog open title="Hạn và người đảm nhận" subtitle={item.stage.name} submitting={submitting} dirty={dirty} error={error} onClose={onClose} onSubmit={() => void submit()}>
      <div className={styles.fieldGrid}>
        <Field label="Người đảm nhận" wide>
          <PersonSelect people={people} currentUserId={currentUserId} value={assignee} placeholder="Chọn người đảm nhận" aria-label="Người đảm nhận" onChange={setAssignee} />
        </Field>
        <Field label="Hạn hoàn thành" wide>
          <DatePickerInput value={dueDate || undefined} onChange={setDueDate} height={38} aria-label="Hạn hoàn thành giai đoạn" />
        </Field>
      </div>
    </CrmDialog>
  );
}

function SkipStageDialog({
  opportunityId,
  item,
  onClose,
  onSaved,
}: {
  opportunityId: string;
  item: OpportunityStagePlanItem;
  onClose: () => void;
  onSaved: (plan: OpportunityStagePlan) => void;
}) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  async function submit() {
    if (!reason.trim()) return setError('Vui lòng ghi lý do bỏ qua giai đoạn.');
    setSubmitting(true);
    setError(undefined);
    try {
      onSaved(await skipStage(opportunityId, item.stage.id, { reason: reason.trim() }));
    } catch (cause) {
      setError(errorMessage(cause, 'Không bỏ qua được giai đoạn.'));
      setSubmitting(false);
    }
  }
  return (
    <CrmDialog
      open
      danger
      title={`Bỏ qua giai đoạn ${item.stage.name}`}
      submitLabel="Xác nhận bỏ qua"
      submitting={submitting}
      dirty={reason.trim() !== ''}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field label="Lý do bỏ qua" required>
        <textarea className={styles.textarea} rows={3} value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
      </Field>
    </CrmDialog>
  );
}
