'use client';

import {
  STANDALONE_TASK_SCOPES,
  STANDALONE_TASK_SYSTEM_ACTOR_ID,
  WORK_ITEM_STATUSES,
  type CreateStandaloneTaskRequest,
  type StandaloneTask,
  type StandaloneTaskDetail,
  type StandaloneTaskListItem,
  type StandaloneTaskRef,
  type StandaloneTaskRole,
  type StandaloneTaskListScope,
  type StandaloneTaskScope,
  type WorkItemStatus,
  WORKSPACE_ASSISTANT_ACTIONS,
} from '@enterprise-platform/contracts-workspace';
import { useAssistantSaved } from '@enterprise-platform/feature-module-shell';
import { returnPathFor, toast } from '@enterprise-platform/shared-ui';
import { RETURN_AFTER_TOAST_MS, toastStatusChanged } from '../status-toast';
import {
  ChevronRight,
  ExternalLink,
  GitBranch,
  History,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  User,
  Workflow,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PROCEDURE_LAUNCH_URL } from '../procedure-api';
import { sentTiming } from '../report-period';
import * as api from '../workspace-api';
import {
  PRIORITY_LABELS,
  PRIORITY_TONE,
  STANDALONE_TASK_PROCEDURE_STATUS_LABELS,
  STANDALONE_TASK_ROLE_LABELS,
  STANDALONE_TASK_SCOPE_LABELS,
  WORK_ITEM_STATUS_LABELS,
  formatDate,
  formatDateTime,
  standaloneTaskStatusLabel,
  standaloneTaskStatusTone,
} from '../workspace-labels';
import styles from '../workspace.module.scss';
import { ErrorToast } from './error-toast';
import { BlockedReasonNotice, useBlockedReasonPrompt } from './blocked-reason-dialog';
import { Choice } from './choice';
import { ReverseStandaloneTaskDialog } from './reverse-standalone-task-dialog';
import { StandaloneTaskDocuments } from './standalone-task-documents';
import { StandaloneTaskForm } from './standalone-task-form';
import { useDirectory, type DirectoryView } from './use-directory';
import { useFillViewportHeight } from './use-fill-viewport';
import { Tooltip } from './tooltip';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';
import { Confirm } from './confirm-box';
import { ProgressCell } from './inline-cells';
import { ProgressHistoryPanel } from './progress-history-panel';
import { ChecklistPanel, STANDALONE_TASK_CHECKLIST_API } from './checklist-panel';
import { ProcedureStepsPanel } from './procedure-steps-panel';
import {
  STANDALONE_CHECKLIST_READONLY_NOTE,
  canEditStandaloneChecklist,
  canShowStandaloneChecklist,
} from '../checklist-access';
import { STANDALONE_PROGRESS_ADAPTER, useProgressReport } from './use-progress-report';
import { FieldChangeList } from './tab-activity';

const CLOSED: readonly WorkItemStatus[] = ['done', 'cancelled'];

/** Cách xếp danh sách bên trái; chạy cùng lúc với tìm kiếm và bộ lọc trạng thái. */
type TaskSort = 'updated' | 'name' | 'code' | 'due';

const SORT_OPTIONS: readonly { value: TaskSort; label: string }[] = [
  { value: 'updated', label: 'Cập nhật gần nhất' },
  { value: 'name', label: 'Theo tên' },
  { value: 'code', label: 'Theo mã' },
  { value: 'due', label: 'Theo hạn (gấp trước)' },
];

const TASK_SORTS: Record<TaskSort, (a: StandaloneTask, b: StandaloneTask) => number> = {
  updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  name: (a, b) => a.title.localeCompare(b.title, 'vi'),
  code: (a, b) => a.code.localeCompare(b.code, 'vi', { numeric: true }),
  // Chưa đặt hạn xuống cuối.
  due: (a, b) => (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31'),
};
const STANDALONE_TASK_ACTION_KEYS = [WORKSPACE_ASSISTANT_ACTIONS.createStandaloneTask.key];

/** Bộ lọc trạng thái: mặc định chỉ việc đang mở. */
const STATUS_FILTERS = [
  { value: 'open', label: 'Đang mở' },
  ...WORK_ITEM_STATUSES.map((status) => ({ value: status, label: WORK_ITEM_STATUS_LABELS[status] })),
  { value: 'reversed', label: 'Đã huỷ hiệu lực' },
];

/** Bộ lọc trạng thái; "Đã huỷ" không gồm việc huỷ hiệu lực (có lựa chọn riêng). */
function matchesStatus(task: StandaloneTask, filter: string): boolean {
  if (!filter) return true;
  if (filter === 'open') return !CLOSED.includes(task.status);
  if (filter === 'reversed') return Boolean(task.reversal);
  if (filter === 'cancelled') return task.status === 'cancelled' && !task.reversal;
  return task.status === filter;
}

export interface StandaloneTasksViewProps {
  /** Việc đang mở bên cột phải, lấy từ hash `#tasks/<id>` (link trong thông báo). */
  readonly focusTaskId?: string;
  readonly onFocusChange: (taskId: string | undefined) => void;
  /** Tăng mỗi lần bấm "Giao việc" ở đầu trang. */
  readonly createRequest: number;
  readonly onCreateHandled: () => void;
}

/**
 * Trang "Công việc ngoài dự án".
 *
 * Master-detail hai cột, mỗi cột tự cuộn: bên trái là danh sách theo ba ngăn
 * (Giao cho tôi / Tôi giao / Tôi theo dõi), bên phải là chi tiết việc đang
 * chọn cùng các nút chuyển trạng thái hợp lệ với vai của người xem. Server trả
 * sẵn `allowedStatuses`, nên giao diện không tự suy quyền.
 */
export function StandaloneTasksView({
  focusTaskId,
  onFocusChange,
  createRequest,
  onCreateHandled,
}: StandaloneTasksViewProps) {
  const directory = useDirectory();
  const [scope, setScope] = useState<StandaloneTaskListScope>('assigned_to_me');
  /** Có phạm vi xem theo nhánh (máy chủ báo): hiện ngăn "Trong nhánh" (chỉ xem). */
  const [branchAvailable, setBranchAvailable] = useState(false);
  const [items, setItems] = useState<readonly StandaloneTaskListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [statusFilter, setStatusFilter] = useState('open');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<TaskSort>('updated');

  const [detail, setDetail] = useState<StandaloneTaskDetail>();
  const [detailError, setDetailError] = useState<string>();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<StandaloneTask>();
  /** Đang thêm việc con cho việc này. */
  const [childParent, setChildParent] = useState<StandaloneTaskRef>();
  /** Đang lập việc điều chỉnh cho việc đã huỷ hiệu lực này. */
  const [adjustmentOf, setAdjustmentOf] = useState<StandaloneTask>();
  /** Việc đang hỏi "Huỷ hiệu lực?". */
  const [reverseTarget, setReverseTarget] = useState<StandaloneTask>();
  const [historyOpen, setHistoryOpen] = useState(false);

  const reloadList = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.listStandaloneTasks(scope);
      setItems(result.items);
      setBranchAvailable(Boolean(result.branchAvailable));
      setError(undefined);
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không tải được danh sách công việc.');
    } finally {
      setLoading(false);
    }
  }, [scope]);

  useEffect(() => {
    void reloadList();
  }, [reloadList]);

  // Card Trợ lý vừa giao việc ngoài dự án: tải lại ngăn đang xem.
  useAssistantSaved(STANDALONE_TASK_ACTION_KEYS, () => void reloadList());

  /** Ids đang có ở cột trái, để biết việc vừa mở (từ link thông báo) có nằm trong ngăn hiện tại không. */
  const listedIds = useRef(new Set<string>());
  listedIds.current = new Set(items.map((item) => item.task.id));

  const loadDetail = useCallback(async (taskId: string) => {
    try {
      const next = await api.getStandaloneTask(taskId);
      setDetail(next);
      setDetailError(undefined);
      // Mở từ link thông báo: chuyển cột trái sang ngăn chứa việc đó. Người chỉ
      // xem qua cây không có ngăn nào chứa việc này, giữ nguyên ngăn đang xem.
      if (!listedIds.current.has(taskId) && next.myRole !== 'viewer') {
        setScope(scopeOfRole(next.myRole));
      }
    } catch (cause) {
      setDetail(undefined);
      setDetailError((cause as { message?: string })?.message ?? 'Không tải được công việc.');
    }
  }, []);

  useEffect(() => {
    setHistoryOpen(false);
    if (focusTaskId) void loadDetail(focusTaskId);
    else {
      setDetail(undefined);
      setDetailError(undefined);
    }
  }, [focusTaskId, loadDetail]);

  // Hồ sơ quy trình đang được mở bên module Quy trình: hỏi lại sau mỗi 3 giây
  // cho tới khi có kết quả (đã mở hoặc không mở được).
  const pendingProcedure =
    detail?.task.procedure?.status === 'pending' ? detail.task.id : undefined;
  useEffect(() => {
    if (!pendingProcedure) return;
    const timer = setInterval(() => {
      void api
        .getStandaloneTask(pendingProcedure)
        .then(setDetail)
        .catch(() => undefined);
    }, 3000);
    return () => clearInterval(timer);
  }, [pendingProcedure]);

  // Nút "Giao việc" ở đầu trang.
  useEffect(() => {
    if (createRequest === 0) return;
    setEditing(undefined);
    setChildParent(undefined);
    setAdjustmentOf(undefined);
    setFormOpen(true);
    onCreateHandled();
  }, [createRequest, onCreateHandled]);

  /** Sau mỗi lần ghi: cập nhật cột phải bằng phản hồi, nạp lại cột trái. */
  const applyDetail = useCallback(
    (next: StandaloneTaskDetail) => {
      setDetail(next);
      void reloadList();
    },
    [reloadList],
  );

  const visible = useMemo(() => {
    const needle = fold(search.trim());
    return items
      .filter(({ task }) => {
        if (!matchesStatus(task, statusFilter)) return false;
        return !needle || fold(`${task.code} ${task.title}`).includes(needle);
      })
      .sort((a, b) => TASK_SORTS[sortKey](a.task, b.task));
  }, [items, statusFilter, search, sortKey]);

  const submitForm = async (input: CreateStandaloneTaskRequest) => {
    if (editing) {
      applyDetail(await api.updateStandaloneTask(editing.id, input));
    } else if (adjustmentOf) {
      // Việc điều chỉnh là việc gốc mới, nằm ở ngăn "Tôi giao".
      const created = await api.createStandaloneTask(input);
      if (scope !== 'assigned_by_me') setScope('assigned_by_me');
      else void reloadList();
      onFocusChange(created.task.id);
    } else if (childParent) {
      // Thêm việc con: ở lại việc cha để thấy danh sách việc con cập nhật.
      await api.createStandaloneTask(input);
      applyDetail(await api.getStandaloneTask(childParent.id));
    } else {
      const created = await api.createStandaloneTask(input);
      // Việc vừa giao nằm ở ngăn "Tôi giao".
      if (scope !== 'assigned_by_me') setScope('assigned_by_me');
      else void reloadList();
      onFocusChange(created.task.id);
    }
    setFormOpen(false);
  };

  // Hai cột chiếm đúng phần cao còn lại của màn hình (thay cho con số tính cứng trong SCSS).
  const splitRef = useRef<HTMLDivElement>(null);
  useFillViewportHeight(splitRef);

  return (
    <div ref={splitRef} className={styles.taskSplit}>
      <section className={styles.taskListPane} aria-label="Danh sách công việc khác">
        <div className={styles.taskListHead}>
          <Tabs
            value={scope}
            onValueChange={(value) => setScope(value as StandaloneTaskListScope)}
            className="min-w-0 flex-1"
          >
            <TabsList aria-label="Nhóm công việc" className="gap-x-0.5 rounded-lg border-b-0 bg-secondary p-0.5">
              {[...STANDALONE_TASK_SCOPES, ...(branchAvailable ? (['branch'] as const) : [])].map((value) => (
                <TabsTrigger
                  key={value}
                  value={value}
                  className="mb-0 h-8 flex-1 justify-center rounded-md border-b-0 px-2 text-sm data-active:bg-background data-active:shadow-sm"
                >
                  {STANDALONE_TASK_SCOPE_LABELS[value]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <Tooltip content="Tải lại">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Tải lại"
              onClick={() => void reloadList()}
            >
              <RefreshCw size={15} />
            </Button>
          </Tooltip>
        </div>

        <div className={styles.taskListFilters}>
          <label className={styles.taskSearch}>
            <Search size={14} aria-hidden />
            <Input
              className="h-7 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
              value={search}
              placeholder="Tìm theo mã hoặc tên"
              aria-label="Tìm công việc"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <Choice
            label="Trạng thái"
            selectOnly
            value={statusFilter}
            emptyOption="Mọi trạng thái"
            options={STATUS_FILTERS}
            onChange={setStatusFilter}
          />
          <Choice
            label="Sắp xếp"
            selectOnly
            value={sortKey}
            options={SORT_OPTIONS}
            onChange={(value) => setSortKey((value || 'updated') as TaskSort)}
          />
        </div>

        <ErrorToast message={error} />

        <ul className={styles.taskList}>
          {visible.map(({ task, parent }) => (
            <TaskRow
              key={task.id}
              task={task}
              parent={parent}
              scope={scope}
              directory={directory}
              active={task.id === focusTaskId}
              onSelect={() => onFocusChange(task.id)}
            />
          ))}
        </ul>
        {!loading && visible.length === 0 ? (
          <p className={styles.emptyRow}>
            {items.length === 0 ? emptyText(scope) : 'Không có việc nào khớp bộ lọc.'}
          </p>
        ) : null}
        {loading && items.length === 0 ? <p className={styles.emptyRow}>Đang tải…</p> : null}
      </section>

      <section className={styles.taskDetailPane} aria-label="Chi tiết công việc">
        {detail ? (
          <TaskDetail
            detail={detail}
            directory={directory}
            onChanged={applyDetail}
            onEdit={() => {
              setEditing(detail.task);
              setChildParent(undefined);
              setAdjustmentOf(undefined);
              setFormOpen(true);
            }}
            onReverse={() => setReverseTarget(detail.task)}
            onCreateAdjustment={() => {
              setEditing(undefined);
              setChildParent(undefined);
              setAdjustmentOf(detail.task);
              setFormOpen(true);
            }}
            onAddChild={() => {
              setEditing(undefined);
              setAdjustmentOf(undefined);
              setChildParent({
                id: detail.task.id,
                code: detail.task.code,
                title: detail.task.title,
              });
              setFormOpen(true);
            }}
            onOpenTask={(taskId) => onFocusChange(taskId)}
            onDeleted={() => {
              setDetail(undefined);
              // Xoá việc con thì quay về việc cha; xoá việc gốc thì đóng cột phải.
              onFocusChange(detail.task.parentId);
              void reloadList();
            }}
            onShowHistory={() => setHistoryOpen(true)}
          />
        ) : detailError ? (
          <p role="alert" className={styles.alert}>
            {detailError}
          </p>
        ) : (
          <div className={styles.emptyState}>
            <p>Chọn một công việc bên trái để xem chi tiết.</p>
          </div>
        )}
      </section>

      {detail && historyOpen ? (
        <HistoryDrawer detail={detail} directory={directory} onClose={() => setHistoryOpen(false)} />
      ) : null}

      <ReverseStandaloneTaskDialog
        task={reverseTarget}
        onClose={() => setReverseTarget(undefined)}
        onConfirm={async (task, reason, createAdjustment) => {
          const reversed = await api.reverseStandaloneTask(task.id, { reason, createAdjustment });
          setReverseTarget(undefined);
          applyDetail(reversed);
          if (createAdjustment) {
            setEditing(undefined);
            setChildParent(undefined);
            setAdjustmentOf(reversed.task);
            setFormOpen(true);
          }
        }}
      />

      <StandaloneTaskForm
        open={formOpen}
        task={editing}
        parent={childParent}
        adjustmentOf={adjustmentOf}
        onClose={() => setFormOpen(false)}
        onSubmit={submitForm}
      />
    </div>
  );
}

function scopeOfRole(role: StandaloneTaskRole): StandaloneTaskScope {
  if (role === 'assigner') return 'assigned_by_me';
  if (role === 'follower') return 'following';
  return 'assigned_to_me';
}

function emptyText(scope: StandaloneTaskListScope): string {
  if (scope === 'branch') return 'Chưa có việc nào của nhân sự trong nhánh bạn được xem.';
  if (scope === 'assigned_by_me') return 'Bạn chưa giao việc nào. Bấm "Giao việc" để bắt đầu.';
  if (scope === 'following') return 'Bạn chưa theo dõi việc nào.';
  return 'Chưa ai giao công việc khác cho bạn.';
}

/** Bỏ dấu để gõ "bao gia" vẫn ra "Báo giá". */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

function isOverdue(task: StandaloneTask): boolean {
  if (!task.dueDate || CLOSED.includes(task.status)) return false;
  const today = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const key = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  return task.dueDate < key;
}

function StatusPill({ task }: { task: Pick<StandaloneTask, 'status' | 'reversal'> }) {
  const tone = standaloneTaskStatusTone(task);
  return (
    <span className={styles.pill} style={{ background: tone.bg, color: tone.fg }}>
      {standaloneTaskStatusLabel(task)}
    </span>
  );
}

function TaskRow({
  task,
  parent,
  scope,
  directory,
  active,
  onSelect,
}: {
  task: StandaloneTask;
  parent?: StandaloneTaskRef;
  scope: StandaloneTaskListScope;
  directory: DirectoryView;
  active: boolean;
  onSelect: () => void;
}) {
  const priority = PRIORITY_TONE[task.priority];
  // "Tôi giao" cần biết ai đang làm; hai ngăn còn lại cần biết ai giao. Vai của người này nằm ở tooltip, không lặp
  // chữ "Phụ trách:" / "Người giao:" ở mọi dòng.
  // Ngăn "Trong nhánh" cũng cần biết ai đang làm (người quản lý theo dõi nhân sự trong nhánh).
  const assignedByMe = scope === 'assigned_by_me' || scope === 'branch';
  const person = directory.nameOf(assignedByMe ? task.assigneeUserId : task.createdBy);
  return (
    <li>
      <button
        type="button"
        className={active ? `${styles.taskRow} ${styles.taskRowActive}` : styles.taskRow}
        aria-current={active ? 'true' : undefined}
        onClick={onSelect}
      >
        <span className={styles.treeCode}>{task.code}</span>
        <Tooltip content={task.title} side="top" align="start">
          <span className={styles.taskRowTitle}>{task.title}</span>
        </Tooltip>
        <span className={styles.taskRowMeta}>
          <StatusPill task={task} />
          <span className={styles.pill} style={{ background: priority.bg, color: priority.fg }}>
            {PRIORITY_LABELS[task.priority]}
          </span>
          {task.dueDate ? (
            <span className={isOverdue(task) ? styles.textDanger : styles.muted}>
              Hạn {formatDate(task.dueDate)}
            </span>
          ) : null}
          {task.executionType === 'procedure' ? (
            <Tooltip content="Theo quy trình">
              <span className={styles.muted}>
                <Workflow size={12} aria-hidden /> Quy trình
              </span>
            </Tooltip>
          ) : null}
          {task.childCount > 0 ? (
            <Tooltip content="Việc con đã xong / tổng số">
              <span className={styles.muted}>
                <GitBranch size={12} aria-hidden /> {task.childCount - task.openChildCount}/
                {task.childCount}
              </span>
            </Tooltip>
          ) : null}
        </span>
        <Tooltip content={assignedByMe ? 'Người phụ trách' : 'Người giao'} side="bottom" align="start">
          <span className={styles.taskRowPerson}>
            <User size={12} aria-hidden />
            {parent ? `Thuộc ${parent.code} · ` : ''}
            {person}
          </span>
        </Tooltip>
      </button>
    </li>
  );
}

/** Nhãn nút cho một bước chuyển, theo ngữ cảnh thay vì "Chuyển sang …" chung chung. */
function transitionLabel(from: WorkItemStatus, to: WorkItemStatus, isAssigner: boolean): string {
  if (to === 'done') return isAssigner && from === 'review' ? 'Duyệt hoàn thành' : 'Hoàn thành';
  if (to === 'review') return 'Gửi duyệt';
  if (to === 'blocked') return 'Báo vướng mắc';
  if (to === 'cancelled') return 'Huỷ việc';
  if (to === 'in_progress') {
    if (from === 'todo') return 'Bắt đầu làm';
    if (from === 'review') return isAssigner ? 'Trả lại' : 'Rút lại';
    if (from === 'done') return 'Mở lại';
    return 'Tiếp tục làm';
  }
  return from === 'cancelled' ? 'Mở lại' : 'Về Chưa làm';
}

function TaskDetail({
  detail,
  directory,
  onChanged,
  onEdit,
  onReverse,
  onCreateAdjustment,
  onAddChild,
  onOpenTask,
  onDeleted,
  onShowHistory,
}: {
  detail: StandaloneTaskDetail;
  directory: DirectoryView;
  onChanged: (next: StandaloneTaskDetail) => void;
  onEdit: () => void;
  onReverse: () => void;
  onCreateAdjustment: () => void;
  onAddChild: () => void;
  onOpenTask: (taskId: string) => void;
  onDeleted: () => void;
  onShowHistory: () => void;
}) {
  const {
    task,
    myRole,
    allowedStatuses,
    history,
    ancestors,
    children,
    canAddChild,
    canReverse,
    canCreateAdjustment,
    adjustmentOf,
    adjustments,
  } = detail;
  const isAssigner = myRole === 'assigner';
  const isExecutor = myRole === 'assignee' || myRole === 'participant';
  const open = !CLOSED.includes(task.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const blockedPrompt = useBlockedReasonPrompt();
  /** Người đang đăng nhập (để dòng vừa tích hiện ngay "Hoàn thành bởi") và số đầu việc của checklist (`undefined` khi chưa nạp). */
  const [me, setMe] = useState('');
  const [checklistCount, setChecklistCount] = useState<number>();
  /** Tiến độ của việc lá đi qua luồng báo cáo tiến độ: dưới 100% lưu ngay, 100% mở hộp báo cáo, server đổi trạng thái theo số. */
  const progress = useProgressReport<StandaloneTaskDetail>((next) => onChanged(next), STANDALONE_PROGRESS_ADAPTER);

  useEffect(() => {
    setError(undefined);
    setChecklistCount(undefined);
  }, [task.id]);

  useEffect(() => {
    void api.loadCurrentUserId().then(setMe, () => undefined);
  }, []);

  /** Việc lá đã có đầu việc thì tiến độ tự tính theo đầu việc; server từ chối báo phần trăm tay. */
  const progressFromChecklist = task.childCount === 0 && (checklistCount ?? 0) > 0;

  /**
   * Báo vướng mắc (hoặc sửa lý do khi việc đã vướng mắc) luôn qua hộp ghi lý do: server từ chối nếu thiếu `note`.
   * Lỗi ném ra để hộp tự hiện, không đi qua `attempt` (vốn nuốt lỗi vào banner).
   */
  const promptBlocked = () =>
    blockedPrompt.ask(task, async (reason) => {
      const next = await api.changeStandaloneTaskStatus(task.id, { status: 'blocked', note: reason });
      onChanged(next);
    });

  const run = async (operation: () => Promise<StandaloneTaskDetail | void>): Promise<void> => {
    await attempt(operation);
  };

  /** Như `run`, kèm kết quả: thao tác thành công hay không. */
  const attempt = async (operation: () => Promise<StandaloneTaskDetail | void>): Promise<boolean> => {
    setBusy(true);
    setError(undefined);
    try {
      const next = await operation();
      if (next) onChanged(next);
      return true;
    } catch (cause) {
      const text = (cause as { message?: string })?.message ?? 'Không thực hiện được thao tác.';
      setError(text);
      toast.error(text);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const move = (status: WorkItemStatus, note?: string) =>
    attempt(() => api.changeStandaloneTaskStatus(task.id, { status, note })).then((done) => {
      if (done) toastStatusChanged(task.status, status, task.code);
      // Mở việc từ trang chủ (`?returnTo=`): nộp kết quả hay duyệt xong thì tự quay về, sau một nhịp để kịp đọc toast.
      const back = done && (status === 'done' || status === 'review') ? returnPathFor(task.id) : undefined;
      if (back) setTimeout(() => window.location.assign(back), RETURN_AFTER_TOAST_MS);
    });

  /** Chỉ các dòng đổi trạng thái; nhật ký còn có dòng sửa trường xen giữa. */
  const statusHistory = history.filter((entry) => entry.toStatus);
  /** Lần trả lại gần nhất, để người thực hiện thấy ngay cần sửa gì. */
  const lastReturn =
    task.status === 'in_progress'
      ? statusHistory.find((entry) => entry.fromStatus === 'review' && entry.toStatus === 'in_progress')
      : undefined;
  const lastReturnIsLatest = lastReturn && statusHistory[0]?.id === lastReturn.id;
  /** Việc vào Chờ duyệt do hồ sơ quy trình hoàn tất, không phải người thực hiện gửi. */
  const byProcedure =
    task.status === 'review' &&
    statusHistory[0]?.toStatus === 'review' &&
    statusHistory[0]?.createdBy === STANDALONE_TASK_SYSTEM_ACTOR_ID;
  /** Đang chờ người xem duyệt: kết quả lên đầu, cạnh nút duyệt, và được đối chiếu với yêu cầu. */
  const reviewing = task.status === 'review' && isAssigner;
  const progressHistory = (
    <ProgressHistoryPanel
      item={{ id: task.id, progressPercent: task.progressPercent, status: task.status, updatedAt: task.updatedAt }}
      subject={task.title}
      request={
        reviewing && task.description
          ? { at: task.createdAt, by: directory.nameOf(task.createdBy), text: task.description }
          : undefined
      }
      load={api.listStandaloneTaskProgressReports}
    />
  );

  return (
    <div className={styles.taskDetail}>
      {ancestors.length > 0 ? (
        <nav className={styles.taskBreadcrumb} aria-label="Việc cha">
          {ancestors.map((ancestor) => (
            <span key={ancestor.id}>
              <Button type="button" variant="link" size="xs" onClick={() => onOpenTask(ancestor.id)}>
                {ancestor.code} · {ancestor.title}
              </Button>
              <ChevronRight size={13} aria-hidden />
            </span>
          ))}
        </nav>
      ) : null}
      <header className={styles.documentHead}>
        <div className={styles.documentHeadText}>
          <h3>
            <span className={styles.treeCode}>{task.code}</span>
            {task.title}
          </h3>
          <p className={styles.muted}>
            Vai của bạn: {STANDALONE_TASK_ROLE_LABELS[myRole]}
            {task.parentId ? ' · Việc con không cần duyệt' : ''}
          </p>
        </div>
        <div className={styles.documentActions}>
          <Tooltip content="Nhật ký">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Nhật ký"
              onClick={onShowHistory}
            >
              <History size={15} />
            </Button>
          </Tooltip>
          {isAssigner ? (
            <Tooltip content="Sửa">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Sửa"
                onClick={onEdit}
              >
                <Pencil size={15} />
              </Button>
            </Tooltip>
          ) : null}
          {isAssigner && !task.reversal && (task.status === 'todo' || task.status === 'cancelled') ? (
            <Confirm
              title="Bạn có chắc chắn muốn xoá công việc này?"
              description={
                task.childCount > 0
                  ? `Công việc cùng ${task.childCount} việc con và nhật ký bị xoá hẳn, không hoàn tác được.`
                  : 'Công việc và nhật ký bị xoá hẳn, không hoàn tác được.'
              }
              okText="Xoá"
              okType="danger"
              onConfirm={() =>
                run(async () => {
                  await api.deleteStandaloneTask(task.id);
                  onDeleted();
                })
              }
            >
              <span className={styles.tooltipAnchor}>
                <Tooltip content="Xoá">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Xoá"
                    className="hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 size={15} />
                  </Button>
                </Tooltip>
              </span>
            </Confirm>
          ) : null}
        </div>
      </header>

      <div className={styles.taskStatusBar}>
        <StatusPill task={task} />
        {allowedStatuses.map((next) => {
          const label = transitionLabel(task.status, next, isAssigner);
          const returning = isAssigner && task.status === 'review' && next === 'in_progress';
          if (returning || next === 'cancelled') {
            return (
              <Confirm
                key={next}
                title={returning ? 'Bạn có chắc chắn muốn trả lại công việc?' : 'Bạn có chắc chắn muốn huỷ công việc?'}
                description={
                  returning
                    ? 'Công việc quay về Đang làm; người thực hiện nhận thông báo kèm lý do.'
                    : 'Công việc chuyển sang Đã huỷ; mở lại được sau.'
                }
                okText={returning ? 'Trả lại' : 'Huỷ việc'}
                okType={returning ? 'warning' : 'danger'}
                reasonRequired
                reasonLabel={returning ? 'Lý do trả lại' : 'Lý do huỷ'}
                reasonPlaceholder="Ghi rõ để người thực hiện hiểu"
                onConfirm={(reason) => move(next, reason)}
              >
                <Button
                  type="button"
                  variant={next === 'cancelled' ? 'destructive' : 'outline'}
                  disabled={busy}
                >
                  {label}
                </Button>
              </Confirm>
            );
          }
          const primary = next === 'done' || next === 'review';
          return (
            <Button
              key={next}
              type="button"
              variant={primary ? 'default' : 'outline'}
              disabled={busy}
              onClick={() => (next === 'blocked' ? promptBlocked() : void move(next))}
            >
              {label}
            </Button>
          );
        })}
        {canReverse ? (
          <Button type="button" variant="destructive" disabled={busy} onClick={onReverse}>
            Huỷ hiệu lực
          </Button>
        ) : null}
      </div>

      {task.status === 'blocked' && !task.reversal ? (
        <BlockedReasonNotice
          reason={task.blockedReason}
          onEdit={open && allowedStatuses.length > 0 ? promptBlocked : undefined}
        />
      ) : null}
      {blockedPrompt.dialog}
      {progress.dialog}

      {task.reversal ? (
        <div className={styles.alert}>
          Đã huỷ hiệu lực lúc {formatDateTime(task.reversal.reversedAt)} bởi{' '}
          {task.reversal.reversedByName ?? directory.nameOf(task.reversal.reversedBy)}:{' '}
          {task.reversal.reason}
          {adjustments.length > 0 ? (
            <>
              {' · Công việc điều chỉnh: '}
              {adjustments.map((adjustment, index) => (
                <span key={adjustment.id}>
                  {index > 0 ? ', ' : ''}
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    className="h-auto px-0"
                    onClick={() => onOpenTask(adjustment.id)}
                  >
                    {adjustment.code}
                  </Button>
                  {adjustment.status === 'cancelled' ? ' (đã huỷ)' : ''}
                </span>
              ))}
            </>
          ) : task.reversal.adjustmentRequested ? (
            ' · Cần lập công việc điều chỉnh.'
          ) : null}
          {canCreateAdjustment ? (
            <>
              {' '}
              <Button type="button" variant="outline" size="sm" onClick={onCreateAdjustment}>
                <Plus size={13} /> Lập công việc điều chỉnh
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      {adjustmentOf ? (
        <p className={styles.notice}>
          Công việc điều chỉnh cho{' '}
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto px-0"
            onClick={() => onOpenTask(adjustmentOf.id)}
          >
            {adjustmentOf.code} · {adjustmentOf.title}
          </Button>{' '}
          (đã huỷ hiệu lực).
        </p>
      ) : null}

      {task.status === 'review' && isExecutor ? (
        <p className={styles.notice}>
          {byProcedure ? 'Hồ sơ quy trình đã hoàn tất. ' : ''}Đang chờ{' '}
          {directory.nameOf(task.createdBy)} duyệt. Bạn có thể rút lại để làm tiếp.
        </p>
      ) : null}
      {task.status === 'review' && isAssigner && (byProcedure || task.assigneeUserId !== task.createdBy) ? (
        <p className={styles.notice}>
          {byProcedure
            ? `Hồ sơ quy trình ${task.procedure?.instanceCode ?? ''} đã hoàn tất nên công việc tự chuyển sang Chờ duyệt.`
            : `${directory.nameOf(task.assigneeUserId)} đã gửi kết quả${sentTiming(task.statusChangedAt, task.dueDate)}.`}{' '}
          Hãy duyệt hoàn thành hoặc trả lại kèm lý do.
        </p>
      ) : null}
      {task.openChildCount > 0 && open ? (
        <p className={styles.notice}>
          Còn {task.openChildCount} việc con chưa xong. Công việc chỉ{' '}
          {task.parentId ? 'hoàn thành' : 'gửi duyệt'} được khi mọi việc con đã xong hoặc đã huỷ.
        </p>
      ) : null}
      {lastReturn && lastReturnIsLatest && lastReturn.note ? (
        <p className={styles.alert}>
          Bị trả lại ({formatDateTime(lastReturn.createdAt)}): {lastReturn.note}
        </p>
      ) : null}
      <ErrorToast message={error} />

      {reviewing ? progressHistory : null}

      <section className={styles.panel} aria-label="Thông tin công việc">
      <h3>Thông tin</h3>
      <dl className={styles.definitionList}>
        <dt>Người giao</dt>
        <dd>{directory.nameOf(task.createdBy)}</dd>
        <dt>Người phụ trách</dt>
        <dd>{directory.nameOf(task.assigneeUserId)}</dd>
        <dt>Người cùng thực hiện</dt>
        <dd>{namesOf(task.participantUserIds, directory)}</dd>
        <dt>Người theo dõi</dt>
        <dd>{namesOf(task.followerUserIds, directory)}</dd>
        <dt>Mức ưu tiên</dt>
        <dd>{PRIORITY_LABELS[task.priority]}</dd>
        <dt>Ngày bắt đầu</dt>
        <dd>{formatDate(task.plannedStart) || '—'}</dd>
        <dt>Hạn hoàn thành</dt>
        <dd className={isOverdue(task) ? styles.textDanger : undefined}>
          {formatDate(task.dueDate) || '—'}
        </dd>
        <dt>Thực tế</dt>
        <dd>
          {task.actualStart ? formatDate(task.actualStart) : '—'}
          {task.actualEnd ? ` → ${formatDate(task.actualEnd)}` : ''}
        </dd>
        <dt>Tiến độ</dt>
        <dd>
          {open && (isAssigner || isExecutor) ? (
            <ProgressCell
              label={`Tiến độ của ${task.code}`}
              value={task.progressPercent}
              manual={Boolean(task.progressManual)}
              auto={task.autoProgressPercent}
              disabled={busy || task.status === 'done' || task.status === 'cancelled' || progressFromChecklist}
              lockedReason={
                task.status === 'done'
                  ? 'Công việc đã hoàn thành; mở lại để đổi tiến độ.'
                  : progressFromChecklist
                    ? 'Tiến độ tự tính theo đầu việc; hãy tích đầu việc ở mục Checklist tiến độ.'
                    : undefined
              }
              onCommit={(next) =>
                // Việc có việc con vẫn nhập tay được để ưu tiên hơn số tự tính; việc lá đi qua luồng báo cáo.
                next === null || task.childCount > 0
                  ? run(() => api.updateStandaloneTask(task.id, { manualProgressPercent: next }))
                  : progress.setProgress(task, next)
              }
            />
          ) : (
            <span className={styles.progressCell}>
              <span className={styles.progressTrack}>
                <span className={styles.progressFill} style={{ width: `${task.progressPercent}%` }} />
              </span>
              {task.progressPercent}%
            </span>
          )}
        </dd>
        <dt>Giao lúc</dt>
        <dd>{formatDateTime(task.createdAt)}</dd>
      </dl>
      {task.childCount > 0 && task.progressManual ? (
        <p className={`${styles.muted} mt-2.5`}>
          {`Đang dùng tiến độ nhập tay; tự tính từ các việc con là ${task.autoProgressPercent ?? 0}%.`}
        </p>
      ) : null}
      </section>

      <section className={styles.panel} aria-label="Mô tả công việc">
        <h3>Mô tả</h3>
        {task.description ? (
          <p className={styles.description}>{task.description}</p>
        ) : (
          <p className={`${styles.description} ${styles.muted}`}>Không có mô tả.</p>
        )}
      </section>

      <StandaloneTaskDocuments key={task.id} taskId={task.id} directory={directory} />

      {task.procedure && (task.executionType === 'procedure' || task.procedure.instanceId) ? (
        <section className={styles.panel}>
          {task.executionType === 'procedure' ? (
            <ProcedurePanel procedure={task.procedure} isChild={Boolean(task.parentId)} />
          ) : null}
          {task.procedure.instanceId ? (
            <ProcedureStepsPanel
              flat
              key={task.id}
              kind="standalone-task"
              id={task.id}
              version={`${task.updatedAt}|${task.status}|${task.procedure.instanceId}`}
            />
          ) : null}
        </section>
      ) : null}

      {canShowStandaloneChecklist(task, checklistCount) ? (
        <ChecklistPanel
          item={task}
          canEdit={canEditStandaloneChecklist(myRole)}
          userId={me || undefined}
          checklistApi={STANDALONE_TASK_CHECKLIST_API}
          alwaysTracked
          cannotEditReason={STANDALONE_CHECKLIST_READONLY_NOTE}
          onCountChange={setChecklistCount}
          onChanged={async () => {
            // Tích đầu việc đổi tiến độ và có thể đổi trạng thái: nạp lại việc như các thao tác ghi khác.
            onChanged(await api.getStandaloneTask(task.id));
          }}
        />
      ) : null}

      {reviewing ? null : progressHistory}

      <section className={styles.panel} aria-label="Việc con">
        <div className={`${styles.panelHeadRow} mb-2.5 flex items-center gap-2 [&>h3]:mb-0`}>
          <h3>
            <GitBranch size={14} aria-hidden /> Việc con
            {task.childCount > 0 ? (
              <span className={styles.countPill}>
                {task.childCount - task.openChildCount}/{task.childCount}
              </span>
            ) : null}
          </h3>
          {canAddChild ? (
            <Button type="button" variant="outline" size="sm" onClick={onAddChild}>
              <Plus size={13} /> Thêm việc con
            </Button>
          ) : null}
        </div>
        {children.length === 0 ? (
          <p className={styles.muted}>Chưa có việc con.</p>
        ) : (
          <ul className={styles.taskChildList}>
            {children.map((child) => (
              <li key={child.id}>
                <button type="button" className={styles.cellTitleButton} onClick={() => onOpenTask(child.id)}>
                  <span className={styles.treeCode}>{child.code}</span>
                  <span className={styles.workTitle}>{child.title}</span>
                </button>
                <span className={styles.taskChildMeta}>
                  <StatusPill task={child} />
                  <span className={styles.muted}>{directory.nameOf(child.assigneeUserId)}</span>
                  <span className={styles.muted}>{child.progressPercent}%</span>
                  {child.dueDate ? (
                    <span className={isOverdue(child) ? styles.textDanger : styles.muted}>
                      Hạn {formatDate(child.dueDate)}
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Hồ sơ quy trình gắn với việc: trạng thái, mã hồ sơ và đường mở sang module Quy trình. */
function ProcedurePanel({
  procedure,
  isChild,
}: {
  procedure: NonNullable<StandaloneTask['procedure']>;
  isChild: boolean;
}) {
  const failed =
    procedure.status === 'start_rejected' ||
    procedure.status === 'rejected' ||
    procedure.status === 'cancelled';
  return (
    <div className={failed ? styles.alert : styles.notice}>
      <Workflow size={14} aria-hidden /> <b>{STANDALONE_TASK_PROCEDURE_STATUS_LABELS[procedure.status]}</b>
      {procedure.instanceCode ? <> · Hồ sơ {procedure.instanceCode}</> : null}
      {procedure.status === 'pending' ? ' · Module Quy trình đang mở hồ sơ, vui lòng chờ.' : null}
      {procedure.status === 'started'
        ? isChild
          ? ' · Hồ sơ hoàn tất thì việc con tự Hoàn thành.'
          : ' · Hồ sơ hoàn tất thì công việc tự chuyển sang Chờ duyệt.'
        : null}
      {procedure.error ? ` · ${procedure.error}` : null}
      {failed ? ' · Có thể xử lý công việc bằng tay.' : null}
      {procedure.instanceId ? (
        <>
          {' '}
          <a href={PROCEDURE_LAUNCH_URL} target="_blank" rel="noopener noreferrer">
            Xem hồ sơ <ExternalLink size={12} aria-hidden />
          </a>
        </>
      ) : null}
    </div>
  );
}

function namesOf(userIds: readonly string[], directory: DirectoryView): string {
  return userIds.length ? userIds.map((userId) => directory.nameOf(userId)).join(', ') : '—';
}

/** Nhật ký đổi trạng thái và sửa thông tin, mở trong ngăn kéo bên phải. */
function HistoryDrawer({
  detail,
  directory,
  onClose,
}: {
  detail: StandaloneTaskDetail;
  directory: DirectoryView;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <>
    {/* Lớp mờ phía sau ngăn kéo: bấm ra ngoài thì đóng (cùng kiểu ngăn Trao đổi). */}
    <div className={styles.drawerBackdrop} onClick={onClose} aria-hidden="true" />
    <aside className={styles.drawer} role="complementary" aria-label="Nhật ký công việc">
      <header className={styles.drawerHead}>
        <div>
          <h3>Nhật ký</h3>
          <p>
            {detail.task.code} · {detail.task.title}
          </p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Đóng" onClick={onClose}>
          <X size={16} />
        </Button>
      </header>
      <div className={styles.drawerBody}>
        {detail.history.length === 0 ? (
          <p className={styles.muted}>Chưa có thay đổi nào.</p>
        ) : (
          <ul className={`${styles.memberList} ${styles.stackedList}`}>
            {detail.history.map((entry) => (
              <li key={entry.id}>
                {entry.toStatus ? (
                  <span className={styles.memberName}>
                    {entry.fromStatus
                      ? `${WORK_ITEM_STATUS_LABELS[entry.fromStatus]} → ${WORK_ITEM_STATUS_LABELS[entry.toStatus]}`
                      : 'Giao việc'}
                    {entry.note ? ` · ${entry.note}` : ''}
                  </span>
                ) : (
                  <>
                    <span className={styles.memberName}>Sửa thông tin</span>
                    <span className={styles.changeList}>
                      <FieldChangeList changes={entry.changes ?? []} />
                    </span>
                  </>
                )}
                <span className={styles.memberRole}>
                  {entry.createdBy === STANDALONE_TASK_SYSTEM_ACTOR_ID
                    ? 'Hệ thống (theo hồ sơ quy trình)'
                    : directory.nameOf(entry.createdBy)}{' '}
                  · {formatDateTime(entry.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
    </>
  );
}
