'use client';

import { CRM_TASK_KIND_LABELS, crmTaskSubject, receiptDeepLink, type CrmTask, type CrmTaskKind, type CrmTaskList } from '@enterprise-platform/contracts-crm';
import { formatDateTime } from '@enterprise-platform/shared-ui';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StatusPill } from '../components/crm-ui';
import { errorMessage, getMyTasks } from '../crm-api';
import { useCrm } from '../crm-context';
import { formatPercent } from '../pricing/pricing.model';
import { ProcedureQuoteApproval } from '../quotes/procedure-quote-approval';
import { formatMoney, personName } from '../sales.model';
import styles from '../sales.module.scss';
import {
  ApprovalPanel,
  Card,
  ChipGroup,
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  LoadingState,
  MoneyCell,
  NUMERIC_COLUMN,
  PageHeader,
  PersonChip,
  PrimaryCell,
  TabBar,
  TextCell,
  actionsColumn,
  type DataColumn,
} from '../ui';
import { decideTask } from './task-decision';
import page from './tasks-page.module.scss';
import {
  CRM_BASE_PATH,
  CRM_TASKS_PATH,
  filterTasks,
  openPath,
  procedureHrefOf,
  recordTarget,
  taskAmount,
  taskAmountLabel,
  taskFilterOptions,
  taskHeading,
  taskRowId,
  taskSubLine,
  taskTarget,
  taskTitle,
  type TaskFilter,
  type TaskTarget,
} from './tasks.model';

export interface TaskOpeners {
  /** Mở báo giá trong CRM, `sub` là đoạn sau `#quotes/`. */
  readonly onOpenQuote: (sub: string) => void;
  /** Sang hồ sơ Quy trình (cùng tab); mặc định `location.assign`. */
  readonly onOpenProcedure?: (href: string) => void;
  /** Mở đơn bán (việc vượt hạn mức); mặc định sang `#orders/<id>`. */
  readonly onOpenOrder?: (orderId: string) => void;
  /** Mở hợp đồng (việc duyệt hợp đồng); mặc định sang `#contracts/<id>`. */
  readonly onOpenContract?: (contractId: string) => void;
  /** Mở sổ công nợ của khách (việc điều chỉnh công nợ); mặc định sang `#receivables/<id>`. */
  readonly onOpenReceivables?: (customerId: string) => void;
  /** Mở cơ hội (việc phương án chào thầu); mặc định sang `#opportunities/<id>`. */
  readonly onOpenOpportunity?: (opportunityId: string) => void;
  /** Mở lần thu trong sổ công nợ của khách (lần thu bị trả lại); mặc định sang `#receivables/<khách>?receipt=<id>`. */
  readonly onOpenReceipt?: (customerId: string, receiptId: string) => void;
}

function openTarget(target: TaskTarget, openers: TaskOpeners): void {
  const inCrm = (view: string, id: string) => openPath(`${CRM_BASE_PATH}#${view}/${encodeURIComponent(id)}`);
  switch (target.kind) {
    case 'procedure':
      return (openers.onOpenProcedure ?? openPath)(target.href);
    case 'quote':
      return openers.onOpenQuote(target.sub);
    case 'order':
      return openers.onOpenOrder ? openers.onOpenOrder(target.orderId) : inCrm('orders', target.orderId);
    case 'contract':
      return openers.onOpenContract ? openers.onOpenContract(target.contractId) : inCrm('contracts', target.contractId);
    case 'receivables':
      return openers.onOpenReceivables ? openers.onOpenReceivables(target.customerId) : inCrm('receivables', target.customerId);
    case 'opportunity':
      return openers.onOpenOpportunity ? openers.onOpenOpportunity(target.opportunityId) : inCrm('opportunities', target.opportunityId);
    case 'receipt':
      return openers.onOpenReceipt
        ? openers.onOpenReceipt(target.customerId, target.receiptId)
        : openPath(receiptDeepLink(target.customerId, target.receiptId));
  }
}

/** Mở một việc theo `taskTarget` (qua Quy trình thì sang hồ sơ Quy trình). */
export function openTask(task: CrmTask, openers: TaskOpeners, options: { returnTo?: string; fromTasks?: boolean } = {}): void {
  openTarget(taskTarget(task, options), openers);
}

/** Mở chứng từ của việc trong CRM (nút "Mở", bấm dòng). */
export function openRecord(task: CrmTask, openers: TaskOpeners): void {
  openTarget(recordTarget(task), openers);
}

export type TaskGroup = 'awaiting' | 'mine' | 'waiting';

const GROUP_LABEL: Readonly<Record<TaskGroup, string>> = {
  awaiting: 'Chờ tôi duyệt',
  mine: 'Việc của tôi',
  waiting: 'Đang chờ người khác duyệt',
};

const listOf = (list: CrmTaskList | undefined, group: TaskGroup): readonly CrmTask[] =>
  !list ? [] : group === 'awaiting' ? list.awaitingMe : group === 'mine' ? list.mine : list.waiting;

/**
 * Việc được chỉ tới từ liên kết `#tasks/<id>` (thông báo chờ duyệt): khớp `subjectId` (điều chỉnh công nợ, đơn vượt hạn
 * mức, phương án thầu) hoặc `quoteId`; tìm lần lượt Chờ tôi duyệt, Việc của tôi, Đang chờ người khác duyệt.
 */
export function focusedTask(list: CrmTaskList, raw: string): { readonly group: TaskGroup; readonly rowId: string } | undefined {
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    // Giữ nguyên đoạn hash không giải mã được.
  }
  for (const group of ['awaiting', 'mine', 'waiting'] as const) {
    const task = listOf(list, group).find((item) => item.subjectId === id || (item.quoteId !== '' && item.quoteId === id));
    if (task) return { group, rowId: taskRowId(task) };
  }
  return undefined;
}

/** Tab mở sẵn: Chờ tôi duyệt; tab đó trống thì tab đầu tiên có việc. */
export function initialGroup(list: CrmTaskList): TaskGroup {
  if (list.awaitingMe.length) return 'awaiting';
  if (list.mine.length) return 'mine';
  if (list.waiting.length) return 'waiting';
  return 'awaiting';
}

/** Số việc chờ duyệt hiện mỗi lần (bấm "Hiện thêm" để xem tiếp). */
const AWAITING_STEP = 20;

/**
 * Trang "Việc cần xử lý": một hộp việc chung cho cả CRM, chia ba tab có số đếm.
 *
 * - **Chờ tôi duyệt**: báo giá, PAKD, đơn vượt hạn mức công nợ, điều chỉnh công nợ, phương án chào thầu đang chờ chính
 *   người xem duyệt. Mỗi việc là một khối duyệt gọn (`ApprovalPanel compact`): duyệt hoặc từ chối ngay tại đây với một ô
 *   ý kiến; duyệt qua Quy trình thì có nút "Duyệt trên Quy trình". Duyệt xong việc biến khỏi danh sách, số đếm cập nhật.
 * - **Việc của tôi**: báo giá, PAKD người xem phụ trách bị từ chối; báo giá đã duyệt chờ gửi khách; lần thu người xem ghi
 *   nhận bị Tài chính trả lại cần sửa.
 * - **Đang chờ người khác duyệt**: việc người xem trình hoặc phụ trách đang chờ người khác; quản trị thấy hết.
 *
 * Bộ lọc theo loại việc áp dụng cho tab đang mở. Mỗi việc có nút "Mở" tới chứng từ.
 */
export function TasksPage({
  onLoaded,
  focusId,
  ...openers
}: TaskOpeners & {
  /** Báo số việc cho thanh bên. */
  onLoaded?: (list: CrmTaskList) => void;
  /** Id đối tượng từ liên kết `#tasks/<id>`: mở đúng tab, tô và cuộn tới việc đó. */
  focusId?: string;
}) {
  const { capabilities } = useCrm();
  const [list, setList] = useState<CrmTaskList>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [group, setGroup] = useState<TaskGroup>();
  const [filter, setFilter] = useState<TaskFilter>('ALL');
  const [focus, setFocus] = useState<{ readonly rowId?: string; readonly missing: boolean }>();
  const appliedFocus = useRef<string | undefined>(undefined);

  // Chỉ để báo ra ngoài: đọc qua ref để màn gọi dựng lại hàm cũng không tải lại danh sách.
  const reported = useRef(onLoaded);
  useEffect(() => {
    reported.current = onLoaded;
  }, [onLoaded]);

  const load = useCallback((quiet = false) => {
    if (!quiet) setLoading(true);
    return getMyTasks()
      .then((next) => {
        setList(next);
        setError(undefined);
        setGroup((current) => current ?? initialGroup(next));
        reported.current?.(next);
      })
      .catch((cause) => {
        if (!quiet) setError(errorMessage(cause, 'Không tải được việc cần xử lý.'));
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Mỗi liên kết chỉ áp một lần (lần tải đầu có danh sách): tải lại sau khi duyệt không kéo tab về chỗ cũ.
  useEffect(() => {
    if (!list || !focusId || appliedFocus.current === focusId) return;
    appliedFocus.current = focusId;
    const hit = focusedTask(list, focusId);
    if (hit) {
      setGroup(hit.group);
      setFilter('ALL');
    }
    setFocus({ rowId: hit?.rowId, missing: !hit });
  }, [list, focusId]);

  /** Duyệt hoặc từ chối xong: bỏ việc khỏi danh sách, báo số mới ra ngoài, rồi tải lại lặng lẽ cho khớp máy chủ. */
  const decided = useCallback(
    (task: CrmTask) => {
      const rowId = taskRowId(task);
      setList((current) => (current ? { ...current, awaitingMe: current.awaitingMe.filter((item) => taskRowId(item) !== rowId) } : current));
      void load(true);
    },
    [load],
  );

  const active = group ?? 'awaiting';
  const tasks = listOf(list, active);
  const shown = useMemo(() => filterTasks(tasks, filter), [tasks, filter]);
  const options = useMemo(() => taskFilterOptions(tasks), [tasks]);
  const total = list ? list.awaitingMe.length + list.mine.length + list.waiting.length : undefined;
  const manager = capabilities.isTenantAdmin || capabilities.canManage;
  const tabs = (['awaiting', 'mine', 'waiting'] as const).map((id) => ({
    id,
    label: GROUP_LABEL[id],
    count: list ? listOf(list, id).length : undefined,
  }));

  return (
    <div className={styles.page}>
      <PageHeader
        title="Việc cần xử lý"
        count={total}
        actions={
          <button type="button" className={styles.buttonGhost} disabled={loading} onClick={() => void load()}>
            <RefreshCw size={14} aria-hidden /> Làm mới
          </button>
        }
      />
      <TabBar<TaskGroup>
        aria-label="Nhóm việc"
        tabs={tabs}
        value={active}
        onChange={(next) => {
          setGroup(next);
          setFilter('ALL');
        }}
      />
      <div role="tabpanel" aria-label={GROUP_LABEL[active]}>
        <Card flush aria-label={`Danh sách ${GROUP_LABEL[active].toLocaleLowerCase('vi-VN')}`}>
          <FilterBar aria-label="Lọc theo loại việc" active={filter !== 'ALL'} onReset={() => setFilter('ALL')}>
            <ChipGroup<TaskFilter> aria-label="Loại việc" options={options} value={filter} onChange={setFilter} />
          </FilterBar>
          {focus?.missing && !error ? (
            <p role="status" className={`${styles.muted} ${page.focusMissing}`}>
              Việc trong thông báo không còn chờ xử lý (đã được duyệt, huỷ hoặc bạn không còn quyền xem).
            </p>
          ) : null}
          {error ? (
            <ErrorState message={error} onRetry={() => void load()} compact />
          ) : active === 'awaiting' ? (
            <AwaitingList
              tasks={shown}
              loading={loading && !list}
              filtered={filter !== 'ALL'}
              openers={openers}
              onDecided={decided}
              onStale={() => void load(true)}
              focusRowId={focus?.rowId}
            />
          ) : (
            <TaskTable
              group={active}
              tasks={shown}
              loading={loading}
              openers={openers}
              focusRowId={focus?.rowId}
              emptyText={
                filter !== 'ALL'
                  ? 'Không có việc nào thuộc loại này.'
                  : active === 'mine'
                    ? 'Không có báo giá hay lần thu nào của bạn cần xử lý.'
                    : manager
                      ? 'Không có việc nào đang chờ duyệt.'
                      : 'Không có việc nào bạn trình đang chờ người khác duyệt.'
              }
            />
          )}
        </Card>
      </div>
    </div>
  );
}

/** Danh sách việc chờ tôi duyệt: mỗi việc một khối duyệt gọn, ra quyết định ngay tại chỗ. */
function AwaitingList({
  tasks,
  loading,
  filtered,
  openers,
  onDecided,
  onStale,
  focusRowId,
}: {
  tasks: readonly CrmTask[];
  loading: boolean;
  filtered: boolean;
  openers: TaskOpeners;
  onDecided: (task: CrmTask) => void;
  /** Hồ sơ đã đổi trước khi bấm: tải lại danh sách. */
  onStale: () => void;
  /** Việc chỉ tới từ liên kết: hiện đủ tới việc đó, tô viền và cuộn tới. */
  focusRowId?: string;
}) {
  const [limit, setLimit] = useState(AWAITING_STEP);
  const focusRef = useRef<HTMLLIElement>(null);
  const focusIndex = focusRowId ? tasks.findIndex((task) => taskRowId(task) === focusRowId) : -1;
  useEffect(() => {
    if (focusIndex >= limit) setLimit(focusIndex + 1);
  }, [focusIndex, limit]);
  const focusShown = !loading && focusIndex >= 0 && focusIndex < limit;
  useEffect(() => {
    if (focusShown) focusRef.current?.scrollIntoView?.({ block: 'center' });
  }, [focusShown, focusRowId]);
  if (loading) {
    return (
      <div className={page.tabBody}>
        <LoadingState lines={3} label="Đang tải việc chờ duyệt" />
      </div>
    );
  }
  if (!tasks.length) {
    return <EmptyState compact title={filtered ? 'Không có việc nào thuộc loại này đang chờ bạn duyệt.' : 'Không có việc nào đang chờ bạn duyệt.'} />;
  }
  const rest = tasks.length - limit;
  return (
    <div className={page.tabBody}>
      <ul className={page.list} aria-label="Việc chờ tôi duyệt">
        {tasks.slice(0, limit).map((task) => {
          const focused = taskRowId(task) === focusRowId;
          return (
            <li
              key={taskRowId(task)}
              ref={focused ? focusRef : undefined}
              aria-current={focused ? 'true' : undefined}
              className={focused ? page.focused : undefined}
            >
              <AwaitingItem task={task} openers={openers} onDecided={onDecided} onStale={onStale} />
            </li>
          );
        })}
      </ul>
      {rest > 0 ? (
        <button type="button" className={`${styles.buttonGhost} ${page.more}`} onClick={() => setLimit((value) => value + AWAITING_STEP)}>
          Hiện thêm {Math.min(AWAITING_STEP, rest)} việc (còn {rest})
        </button>
      ) : null}
    </div>
  );
}

/** Một việc chờ tôi duyệt: khối duyệt gọn với số liệu chính, lý do cần duyệt, nút Mở chứng từ. */
function AwaitingItem({
  task,
  openers,
  onDecided,
  onStale,
}: {
  task: CrmTask;
  openers: TaskOpeners;
  onDecided: (task: CrmTask) => void;
  onStale: () => void;
}) {
  const { people } = useCrm();
  const subject = crmTaskSubject(task);
  const amount = taskAmount(task);
  const facts: { label: string; value: string }[] = [];
  if (task.customerName) facts.push({ label: 'Khách hàng', value: task.customerName });
  if (amount !== null) facts.push({ label: taskAmountLabel(task), value: formatMoney(amount) });
  if (task.marginPercent !== null && task.marginPercent !== undefined) facts.push({ label: 'Biên', value: formatPercent(task.marginPercent) });
  if (subject === 'ORDER_CREDIT') {
    if (task.balance !== null && task.balance !== undefined) facts.push({ label: 'Dư nợ', value: formatMoney(task.balance) });
    if (task.creditLimit !== null && task.creditLimit !== undefined) facts.push({ label: 'Hạn mức', value: formatMoney(task.creditLimit) });
  }
  if (subject === 'TENDER_PLAN' && task.submissionDeadline) facts.push({ label: 'Hạn nộp', value: formatDateTime(task.submissionDeadline) });
  const submitter = task.actorName ?? personName(people, task.actorUserId);
  const submitted = [submitter, task.at ? formatDateTime(task.at) : ''].filter(Boolean).join(' · ');
  const decide = (decision: 'approve' | 'reject') => async (comment: string) => {
    await decideTask(task, decision, comment);
    onDecided(task);
  };
  const href = procedureHrefOf(task.approval, CRM_TASKS_PATH);
  const open = (
    <button type="button" className={styles.buttonGhost} onClick={() => openRecord(task, openers)}>
      <ExternalLink size={14} aria-hidden /> Mở
    </button>
  );
  // Báo giá đang chạy ở Quy trình: duyệt ngay tại đây khi Quy trình cho phép.
  if (subject === 'QUOTE' && href && task.approval?.procedureInstanceId) {
    return (
      <ProcedureQuoteApproval
        compact
        instanceId={task.approval.procedureInstanceId}
        procedureHref={href}
        subject={taskHeading(task)}
        submitted={submitted || undefined}
        reasons={task.reasons}
        facts={facts}
        approveLabel="Duyệt báo giá"
        rejectLabel="Từ chối duyệt"
        onDecided={() => onDecided(task)}
        onStale={onStale}
        extra={open}
      />
    );
  }
  return (
    <ApprovalPanel
      compact
      canDecide
      state="pending"
      subject={taskHeading(task)}
      submitted={submitted || undefined}
      reasons={task.reasons}
      facts={facts}
      procedureHref={href}
      rejectLabel={subject === 'ADJUSTMENT' ? 'Huỷ điều chỉnh' : subject === 'TENDER_PLAN' ? 'Trả về sửa' : 'Từ chối'}
      onApprove={decide('approve')}
      onReject={decide('reject')}
      extra={open}
    />
  );
}

/** Màu nhãn Việc: chờ tôi duyệt vàng, đang chờ xanh, đã duyệt xanh lá, bị từ chối đỏ. */
function kindTone(kind: CrmTaskKind): 'info' | 'success' | 'warning' | 'danger' {
  if (kind.endsWith('_APPROVAL')) return 'warning';
  if (kind.endsWith('_PENDING')) return 'info';
  return kind === 'QUOTE_READY_TO_SEND' ? 'success' : 'danger';
}

type TaskRow = CrmTask & { readonly rowId: string };

/**
 * Bảng việc (Việc của tôi, Đang chờ người khác duyệt): cột đầu là tên dễ đọc (mã, phiên bản ở dòng phụ), chỉ các cột
 * cần thiết; sắp xếp mọi cột trên cả danh sách rồi mới chia trang 15 dòng; bấm dòng hoặc "Mở" để mở chứng từ.
 */
function TaskTable({
  group,
  tasks,
  loading,
  emptyText,
  openers,
  focusRowId,
}: {
  group: Exclude<TaskGroup, 'awaiting'>;
  tasks: readonly CrmTask[];
  loading: boolean;
  emptyText: string;
  openers: TaskOpeners;
  /** Việc chỉ tới từ liên kết: tô dòng của nó. */
  focusRowId?: string;
}) {
  const { people } = useCrm();
  const rows = useMemo(() => tasks.map((task): TaskRow => ({ ...task, rowId: taskRowId(task) })), [tasks]);
  const columns = useMemo<DataColumn<TaskRow>[]>(() => {
    const nameOf = (userId: string | null, name: string | null) => name ?? personName(people, userId);
    const personColumn = (title: string): DataColumn<TaskRow> => ({
      title,
      key: 'actor',
      width: 180,
      sortValue: (row) => nameOf(row.actorUserId, row.actorName),
      render: (_: unknown, row) => <PersonChip name={nameOf(row.actorUserId, row.actorName) || undefined} userId={row.actorUserId} emptyText="—" />,
    });
    return [
      {
        title: 'Nội dung',
        key: 'title',
        width: 280,
        sortValue: (row) => taskTitle(row),
        render: (_: unknown, row) => <PrimaryCell title={taskTitle(row)} sub={taskSubLine(row)} />,
      },
      { title: 'Khách hàng', key: 'customer', width: 200, sortValue: (row) => row.customerName, render: (_: unknown, row) => <TextCell value={row.customerName} /> },
      {
        title: 'Việc',
        key: 'kind',
        width: 210,
        sortValue: (row) => CRM_TASK_KIND_LABELS[row.kind],
        render: (_: unknown, row) => <StatusPill tone={kindTone(row.kind)}>{CRM_TASK_KIND_LABELS[row.kind]}</StatusPill>,
      },
      { title: 'Giá trị', key: 'amount', width: 150, ...NUMERIC_COLUMN, sortValue: (row) => taskAmount(row), render: (_: unknown, row) => <MoneyCell value={taskAmount(row)} /> },
      ...(group === 'waiting'
        ? [
            {
              title: 'Đang chờ',
              key: 'waitingOn',
              width: 210,
              sortValue: (row: TaskRow) => row.waitingOn ?? null,
              render: (_: unknown, row: TaskRow) => <TextCell value={row.waitingOn} />,
            },
            personColumn('Người trình'),
          ]
        : [personColumn('Người duyệt')]),
      {
        title: group === 'mine' ? 'Lúc có kết quả' : 'Lúc trình',
        key: 'at',
        width: 150,
        sortValue: (row) => row.at,
        render: (_: unknown, row) => <span className={styles.nowrap}>{formatDateTime(row.at ?? '')}</span>,
      },
      {
        title: group === 'mine' ? 'Lý do' : 'Lý do cần duyệt',
        key: 'reasons',
        width: 240,
        sortValue: (row) => row.reasons[0] ?? null,
        render: (_: unknown, row) => (row.reasons.length ? <ReasonsCell reasons={row.reasons} /> : <TextCell value="" />),
      },
      actionsColumn<TaskRow>(
        (row) => (
          <button type="button" className={styles.buttonGhost} onClick={() => openRecord(row, openers)}>
            Mở
          </button>
        ),
        90,
      ),
    ];
  }, [group, people, openers]);

  return (
    <DataTable<TaskRow>
      tableId={`crm.tasks.${group}`}
      aria-label={`Bảng ${GROUP_LABEL[group].toLocaleLowerCase('vi-VN')}`}
      rowKey="rowId"
      columns={columns}
      rows={rows}
      loading={loading}
      clientSort
      clientPageSize={15}
      activeRowKey={focusRowId}
      onRowClick={(row) => openRecord(row, openers)}
      noun="việc"
      empty={{ title: emptyText }}
    />
  );
}

/** Lý do trong bảng: lý do đầu (tự xuống dòng) và số lý do còn lại; rê chuột xem đủ. */
export function ReasonsCell({ reasons }: { reasons: readonly string[] }) {
  if (!reasons.length) return null;
  const more = reasons.length - 1;
  return (
    <span title={reasons.join('\n')}>
      <span>{reasons[0]}</span>
      {more > 0 ? <span className={styles.muted}> và {more} lý do khác</span> : null}
    </span>
  );
}
