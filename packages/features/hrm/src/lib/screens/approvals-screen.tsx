'use client';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { FileText } from 'lucide-react';
import { HRM_ASSISTANT_BRIEFS } from '@enterprise-platform/contracts-hrm';
import { AssistantBrief } from '@enterprise-platform/feature-module-shell';
import { actingAllowsDecision, directActingIndex, directApproverIndex, withDirectApprover, type DirectApproverEntry } from '../direct-approver-view';
import { HrmApiError, hrmFetch, hrmEmployeeOptions } from '../hrm-api';
import { newUuid } from '../hrm-uuid';
import { reviseHrmRequest } from '../hrm-request-revise-api';
import { editApprovedRequest, postApprovalCapability, previewPostApprovalEdit } from '../hrm-post-approval-api';
import { postApprovalKindOf, showEditApproved, versionOfRow } from '../post-approval-edit-model';
import { RequestRevisionDialog } from '../ui/request-revision-dialog';
import {
  approvalKindFromType,
  approvalListPath,
  approvalSourcesFor,
  isPendingStatus,
  splitEmployeeLabel,
} from '../hrm-approval-kinds';
import { formatRequestPeriod } from '../request-time-format';
import { isLeaveGroupFollower, leaveGroupSummary, overtimeGroupSummary } from '../leave-group-view';
import { otPeriodCompact } from '../ot-request-view';
import { HRM_PERMISSIONS_REFRESH_FRESH_EVENT, useHrmPermissions } from '../hrm-permissions';
import { HrmActionDialog, type HrmAction } from '../ui/hrm-action-dialog';
import { revisionKindOf } from '../request-revision-model';
import { useProcedureProgress } from '../ui/procedure-progress-panel';
import { ApprovalDetailPanel } from '../ui/approvals/approval-detail-panel';
import { ApprovalRow } from '../ui/approvals/approval-row';
import { ApprovalFilterBar } from '../ui/approvals/approval-filter-bar';
import { ApprovalDetailModal } from '../ui/approvals/approval-detail-modal';
import { ApprovalStatCards, type ApprovalStatCard } from '../ui/approvals/approval-stat-cards';
import { ApprovalTable } from '../ui/approvals/approval-table';
import { ApprovalFooter } from '../ui/approvals/approval-footer';
import { useIsNarrow, useTableFit } from '../ui/approvals/use-table-fit';
import { useApprovalSummaries } from '../ui/approvals/use-approval-summaries';
import { useDirectApprovals } from '../ui/approvals/use-direct-approvals';
import { useApprovalCounts } from '../ui/approvals/use-approval-counts';
import { progressLabelOf, waitingNotice } from '../ui/approvals/approval-progress';
import { briefItems, groupFirst } from '../ui/approvals/approval-brief';
import { kindCounts, nextSort, sortApprovals, type ApprovalSortKey, type ApprovalSortState } from '../ui/approvals/approval-list-model';
import {
  withDirectRejecter,
  approvalCounts,
  filterApprovals,
  isDone,
  isMine,
  isProcessing,
  normalizeTab,
  pageOf,
  reasonColumns,
  rowKindLabel,
  TAB_LABEL,
  type ActionAbility,
  type ApprovalFilter,
  type Link,
  type Raw,
  type Row,
} from '../ui/approvals/approvals-model';
import {
  approvalErrorMessage,
  procedureActionBody,
  procedureFieldsOf,
  workflowFilterQuery,
  isTerminalProcedureStatus,
  type ProcedureActionKind,
} from '../procedure-progress-view';

/** Mã lỗi 409 của máy chủ khi duyệt lại một đơn mà người dùng đã duyệt phần của mình. */
const ALREADY_APPROVED_CODE = 'HRM_ALREADY_APPROVED_BY_ME';

/** Hàng đơn Trợ lý gom được, theo thứ tự ưu tiên hiện. */
const BRIEF_QUEUES = [
  { brief: HRM_ASSISTANT_BRIEFS.otQueue, kind: 'OT' },
  { brief: HRM_ASSISTANT_BRIEFS.tripQueue, kind: 'BUSINESS_TRIP' },
];

export default function ApprovalsScreen() {
  // useSearchParams cần ranh giới Suspense để trang vẫn prerender được.
  return (
    <Suspense fallback={null}>
      <ApprovalsContent />
    </Suspense>
  );
}

function ApprovalsContent() {
  const searchParams = useSearchParams();
  const kindFromQuery = approvalKindFromType(searchParams?.get('type'));
  // Liên kết cũ ?tab=OVERDUE (và mọi giá trị lạ) rơi về tab mặc định "Chờ tôi duyệt".
  const initialTab = normalizeTab(searchParams?.get('tab'));

  const permissions = useHrmPermissions(),
    permissionKey = permissions.actions.join('|');
  const [rows, setRows] = useState<Row[]>([]),
    [error, setError] = useState(''),
    [panelError, setPanelError] = useState(''),
    [filter, setFilter] = useState<ApprovalFilter>({ tab: initialTab, kind: kindFromQuery, department: '', status: '', search: '', from: '', to: '' }),
    [currentStep, setCurrentStep] = useState(''),
    [sort, setSort] = useState<ApprovalSortState | null>(null),
    [noteDirty, setNoteDirty] = useState(false),
    [autoRevise, setAutoRevise] = useState(false),
    [editingApproved, setEditingApproved] = useState<Row | null>(null),
    [editBlocked, setEditBlocked] = useState<string | null>(null),
    [page, setPage] = useState(1),
    [detailKey, setDetailKey] = useState(''),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [listComplete, setListComplete] = useState(false),
    [selected, setSelected] = useState<string[]>([]),
    [briefGroup, setBriefGroup] = useState<readonly string[]>([]),
    [threadRefresh, setThreadRefresh] = useState(0),
    [countsVersion, setCountsVersion] = useState(0),
    [action, setAction] = useState<HrmAction | null>(null),
    [actingByRequest, setActingByRequest] = useState<ReadonlyMap<string, string>>(new Map());
  const healedCapabilities = useRef(false);
  const patch = (next: Partial<ApprovalFilter>) => {
    setFilter((f) => ({ ...f, ...next }));
    // Nhóm của Trợ lý tick cả đơn ở trang sau: đổi bộ lọc thì bỏ tick, không để duyệt chung đơn đang bị ẩn.
    if (briefGroup.length) setSelected([]);
    setBriefGroup([]);
    setPage(1);
  };
  const [linkedId, setLinkedId] = useState('');
  // Cảnh báo khi người duyệt không có cấp dưới do thiếu "Báo cáo cho"/trưởng đơn vị.
  const [scopeWarning, setScopeWarning] = useState('');
  useEffect(() => {
    let active = true;
    hrmFetch<{ data: { noReportingLine: boolean; message: string | null } }>('/approval-scope')
      .then((res) => {
        if (active) setScopeWarning(res.data.noReportingLine ? (res.data.message ?? '') : '');
      })
      .catch(() => {
        if (active) setScopeWarning('');
      });
    return () => {
      active = false;
    };
  }, []);
  // Bước đã gặp: giữ lại để danh sách chọn không co lại sau khi lọc.
  const [stepOptions, setStepOptions] = useState<string[]>([]);
  // ?type=<loại đơn> từ liên kết ở Bàn làm việc: chọn sẵn bộ lọc loại đơn.
  useEffect(() => {
    if (kindFromQuery) patch({ kind: kindFromQuery });
  }, [kindFromQuery]);
  // ?tab=<nhóm đơn> từ liên kết ngoài module: chọn sẵn tab tương ứng; giá trị lạ hoặc đã bỏ (OVERDUE) rơi về mặc định.
  const tabParam = searchParams?.get('tab') ?? '';
  useEffect(() => {
    if (tabParam) patch({ tab: normalizeTab(tabParam) });
  }, [tabParam]);
  const availableSources = useMemo(
    () => approvalSourcesFor(permissionKey ? permissionKey.split('|') : []),
    [permissionKey],
  );
  const [linkedRequestId, setLinkedRequestId] = useState('');
  // Tin nhắn trong luồng trao đổi cần làm nổi khi mở từ thông báo; chỉ áp cho đúng đơn trong liên kết.
  const [linkedComment, setLinkedComment] = useState<{ requestId: string; commentId: string } | null>(null);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const id = query.get('request');
    if (id) setLinkedRequestId(id);
    const commentId = query.get('comment');
    if (id && commentId) setLinkedComment({ requestId: id, commentId });
  }, []);
  useEffect(() => {
    if (!linkedRequestId) return;
    if (availableSources.length === 0) {
      window.location.replace(`/modules/hrm/requests?request=${encodeURIComponent(linkedRequestId)}`);
      return;
    }
    const row = rows.find((item) => item.id === linkedRequestId);
    if (row) {
      setDetailKey(row.key);
      setLinkedRequestId('');
      const url = new URL(window.location.href);
      url.searchParams.delete('request');
      url.searchParams.delete('comment');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  }, [rows, linkedRequestId, availableSources]);
  useEffect(
    () => setLinkedId(new URLSearchParams(window.location.search).get('workflow') || ''),
    [],
  );
  useEffect(() => {
    if (!linkedId) return;
    const row = rows.find((r) => r.link?.id === linkedId);
    if (row) {
      setDetailKey(row.key);
      setLinkedId('');
      const url = new URL(window.location.href);
      url.searchParams.delete('workflow');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  }, [rows, linkedId]);

  /**
   * Tải trước các đơn đang chờ (nhanh, đủ để hiện việc cần xử lý), rồi tải nốt lịch sử ở nền cho tab Đã xử lý.
   * Danh sách nhân viên và liên kết quy trình chỉ lấy một lần cho cả hai lượt.
   */
  const load = useCallback(async () => {
    const available = availableSources;
    const progressQuery = workflowFilterQuery({ currentStep });
    const [employees, links, reversals, directApprovers] = await Promise.all([
      hrmEmployeeOptions(true).catch(() => []),
      hrmFetch<{ data: Link[] }>('/request-workflows').catch(() => ({ data: [] as Link[] })),
      // Không đọc được thì vẫn hiện danh sách, chỉ thiếu nhãn "Đã hủy phê duyệt".
      Promise.resolve(hrmFetch<{ data: { requestId: string; reason: string }[] }>('/request-reversals')).then(
        (res) => res?.data ?? [],
        () => [] as { requestId: string; reason: string }[],
      ),
      // Đơn chờ duyệt trực tiếp không có liên kết quy trình; lấy tên người duyệt dự kiến để hiện thay nhãn chung.
      hrmFetch<{ data: DirectApproverEntry[] }>('/request-direct-approvers').then(
        (res) => ({ names: directApproverIndex(res?.data), acting: directActingIndex(res?.data) }),
        () => ({ names: new Map<string, string>(), acting: new Map<string, string>() }),
      ),
    ]);
    // Danh sách mới nhất trước: đơn bị hủy phê duyệt nhiều lần lấy lần gần nhất (Map giữ giá trị đặt sau cùng).
    const reversedReasons = new Map([...reversals].reverse().map((r) => [r.requestId, r.reason]));
    const people = new Map(employees.map((e) => [e.value, { ...splitEmployeeLabel(e.label), department: e.department ?? '' }]));
    for (const e of employees) {
      if (e.userId) {
        people.set(e.userId, { ...splitEmployeeLabel(e.label), department: e.department ?? '' });
      }
    }
    // Đơn hủy phê duyệt rồi chạy lại quy trình có nhiều liên kết (mới nhất trước): lấy liên kết mới nhất.
    const linkOf = new Map([...links.data].reverse().map((l) => [`${l.request_kind}:${l.request_id}`, l]));
    const text = (value: unknown) => (typeof value === 'string' && value ? value : '');
    const fetchLists = (pendingOnly: boolean) =>
      Promise.all(
        available.map((s) =>
          hrmFetch<{ data: Raw[] }>(
            // Đổi ca có thêm trạng thái PEER_CONFIRMED nên không lọc phía máy chủ.
            approvalListPath(s, [progressQuery, pendingOnly && s.kind !== 'SHIFT_CHANGE' ? 'status=PENDING' : '']),
          ).then(
            (res) => ({ ok: true as const, data: res.data }),
            (reason: unknown) => ({ ok: false as const, reason }),
          ),
        ),
      );
    const build = (settled: Awaited<ReturnType<typeof fetchLists>>): Row[] => {
      const lists = settled.map((item) => (item.ok ? item.data : []));
      const seenSteps = lists.flatMap((list) => list.map((r) => procedureFieldsOf(r).currentStepName).filter((name): name is string => Boolean(name)));
      if (seenSteps.length)
        setStepOptions((prev) => [...new Set([...prev, ...seenSteps])].sort((a, b) => a.localeCompare(b, 'vi')));
      return lists
        .flatMap((list, i) =>
          // Đơn nhân viên đã rút/hủy không cần người quản lý xử lý: ẩn khỏi bảng (dữ liệu vẫn giữ, chỉ không hiển thị ở đây).
          // Đơn đã duyệt rồi bị huỷ hiệu lực cũng mang trạng thái CANCELLED nhưng là việc của người quản lý nên vẫn hiện.
          list.filter((r) => !isLeaveGroupFollower(r) && (r.status !== 'CANCELLED' || reversedReasons.has(r.id))).map((r): Row => {
            const employeeId = r.employeeId || r.employee_id || '';
            const person = people.get(employeeId);
            const approvedBy = String(r.approvedBy || r.approved_by || '');
            const approver = approvedBy ? people.get(approvedBy) : undefined;
            const approvedByName = approver?.name || text(r.approvedByName) || text(r.approved_by_name) || '';
            // Đơn nghỉ nhiều khoản: hiện đủ các khoản và tổng số ngày; duyệt hay từ chối là áp dụng cho cả nhóm.
            // Mỗi loại đơn chỉ dùng tóm tắt của mình: khoảng làm thêm không có `duration` nên nếu coi như khoản nghỉ sẽ ra "Số lượng nghỉ 0".
            const kind = available[i].kind;
            const group = kind === 'LEAVE' ? leaveGroupSummary(r) : null;
            const otGroup = kind === 'OT' ? overtimeGroupSummary(r) : null;
            const otPeriod = kind === 'OT' ? otPeriodCompact(r) : null;
            return {
              ...withDirectApprover(r, isPendingStatus(String(r.status)), directApprovers.names),
              ...(group ? { duration: group.totalDays, groupCount: group.count } : {}),
              ...(otGroup ? { plannedMinutes: otGroup.totalMinutes } : {}),
              // Đơn đã duyệt rồi bị huỷ hiệu lực: tách khỏi "Đã rút / hủy".
              status: r.status === 'CANCELLED' && reversedReasons.has(r.id) ? 'REVERSED' : r.status,
              reversalReason: reversedReasons.get(r.id),
              key: `${available[i].kind}:${r.id}`,
              source: available[i],
              employeeName: text(r.employee_name) || text(r.employeeName) || person?.name || employeeId || '—',
              employeeCode: text(r.employee_code) || text(r.employeeCode) || person?.code || '',
              department: person?.department ?? '',
              approvedByName,
              created: r.createdAt || r.created_at || '',
              period: group ? group.periods.join('\n') : otPeriod ? otPeriod.lines.join('\n') : formatRequestPeriod(r),
              ...(otPeriod ? { periodTitle: otPeriod.title } : {}),
              ...reasonColumns(available[i].kind, r),
              link: linkOf.get(`${available[i].kind}:${r.id}`),
            };
          }),
        )
        .sort((a, b) => {
          const timeA = Date.parse(a.created) || 0;
          const timeB = Date.parse(b.created) || 0;
          return timeB - timeA;
        });
    };
    const failureOf = (settled: Awaited<ReturnType<typeof fetchLists>>) =>
      // Loại đơn không đọc được (403) bị bỏ qua; lỗi khác được báo sau khi hiển thị phần tải được.
      settled.find((item) => !item.ok && !(item.reason instanceof HrmApiError && item.reason.status === 403));
    setActingByRequest(directApprovers.acting);
    const first = await fetchLists(true);
    setRows(build(first));
    setCountsVersion((n) => n + 1);
    // Máy chủ trả đơn chờ cho người CHƯA có quyền duyệt nghĩa là họ đang được giao riêng (quản lý trực tiếp, QLTT, chức danh duyệt
    // dự phòng...) mà năng lực chưa kịp có: hỏi lại ngay (một lần) để "Chờ tôi duyệt" và nút duyệt hiện đúng, khỏi đợi 2 phút.
    if (
      !healedCapabilities.current &&
      !permissions.can('hrm.request.approve') &&
      !permissions.can('hrm.request.approve.all') &&
      first.some((item) => item.ok && item.data.some((r) => isPendingStatus(String(r.status))))
    ) {
      healedCapabilities.current = true;
      window.dispatchEvent(new Event(HRM_PERMISSIONS_REFRESH_FRESH_EVENT));
    }
    setLoading(false);
    const firstFailure = failureOf(first);
    if (firstFailure && !firstFailure.ok) throw firstFailure.reason;
    const full = await fetchLists(false);
    setRows(build(full));
    setListComplete(true);
    setCountsVersion((n) => n + 1);
    const fullFailure = failureOf(full);
    if (fullFailure && !fullFailure.ok) throw fullFailure.reason;
  }, [availableSources, currentStep]);
  useEffect(() => {
    void load().catch((e) => {
      setLoading(false);
      setError(e.message);
    });
  }, [load]);


  const detail = useMemo(() => rows.find((r) => r.key === detailKey) ?? null, [rows, detailKey]);

  const hasProcedure = (r: Row) => Boolean(r.link) || Boolean(procedureFieldsOf(r).syncStatus || procedureFieldsOf(r).instanceId);
  // Duyệt trực tiếp "tất cả phải duyệt": ai đã duyệt / ai chờ; người đã duyệt phần mình không còn nút duyệt.
  const directApprovals = useDirectApprovals(rows);
  const eligible = (r: Row) =>
    permissions.can(r.source.permission) &&
    isPendingStatus(r.status) &&
    !hasProcedure(r) &&
    !directApprovals.approvedByMe(r.source.kind, r.id) &&
    // Nhân viên đang được điều động (QLTT phụ trách vào ngày của đơn): quản lý cũ vẫn xem được nhưng không có nút duyệt.
    actingAllowsDecision(actingByRequest, r.id, permissions.userId, permissions.can('hrm.request.approve.all'));
  const procedureActionable = (r: Row) =>
    permissions.can(r.source.permission) &&
    isPendingStatus(r.status) &&
    (r.link?.status === 'RUNNING' || procedureFieldsOf(r).syncStatus === 'RUNNING');
  const ability: ActionAbility = { eligible, procedureActionable };
  const instanceIdOf = (r: Row) => procedureFieldsOf(r).instanceId ?? r.link?.instance_id;
  const {
    progress: detailProgress,
    loading: detailProgressLoading,
    refresh: refreshDetailProgress,
  } = useProcedureProgress({
    instanceId: detail ? instanceIdOf(detail) : undefined,
    kind: detail?.source.kind ?? '',
    requestId: detail?.id ?? '',
    open: Boolean(detail),
  });

  /** Ghi ý kiến kèm quyết định vào luồng trao đổi của đơn; không chặn quyết định nếu ghi lỗi. */
  async function recordDecision(r: Row, decision: string, note: string) {
    if (!note.trim()) return;
    try {
      await hrmFetch('/request-comments', {
        method: 'POST',
        body: JSON.stringify({ kind: r.source.kind, requestId: r.id, body: note.trim(), commentKind: 'DECISION', decision }),
      });
    } catch {
      /* quyết định đã có hiệu lực; ý kiến vẫn nằm trong bước xử lý/lý do từ chối */
    }
    setThreadRefresh((n) => n + 1);
  }

  /** Lỗi của một thao tác: hiện trong panel nếu đang mở đúng đơn đó, không thì ở thanh cảnh báo đầu trang. */
  function fail(r: Row, message: string) {
    if (r.key === detailKey) setPanelError(message);
    else setError(message);
  }

  /**
   * Duyệt hoặc từ chối một đơn, từ dòng danh sách hoặc từ panel. Đơn đang chạy quy trình đi qua Procedure Engine
   * (`procedureActionable`), đơn duyệt trực tiếp gọi duyệt / từ chối của loại đơn (`eligible`); quyền vẫn do máy chủ kiểm.
   * Ném `Error` kèm thông báo đã dịch để hộp thoại từ chối hiện lỗi; nơi gọi khác tự bắt.
   */
  async function decide(r: Row, act: Extract<ProcedureActionKind, 'APPROVE' | 'REJECT'>, note: string) {
    const viaProcedure = procedureActionable(r);
    setBusy(true);
    setPanelError('');
    setError('');
    try {
      if (viaProcedure) {
        await hrmFetch(`/requests/${r.source.kind}/${r.id}/actions`, {
          method: 'POST',
          body: JSON.stringify(
            procedureActionBody(act, { comment: note, idempotencyKey: newUuid(), revision: procedureFieldsOf(r).revision ?? r.link?.revision }),
          ),
        });
        await recordDecision(r, act, note);
        await Promise.all([r.key === detailKey ? refreshDetailProgress(true) : Promise.resolve(), load()]);
      } else {
        await transition(r, act === 'APPROVE' ? 'approve' : 'reject', act === 'REJECT' ? { reason: note } : {});
        await recordDecision(r, act, note);
        await load();
      }
    } catch (e) {
      const message = approvalErrorMessage(e, viaProcedure ? 'procedure' : undefined);
      if (e instanceof HrmApiError && e.code === ALREADY_APPROVED_CODE) {
        // Phần của tôi đã được ghi (trang cũ hoặc duyệt từ máy khác): đọc lại để ẩn nút Duyệt và hiện "đang chờ ...".
        directApprovals.refresh();
        void load().catch(() => undefined);
        throw new Error(message);
      }
      fail(r, message);
      // 403/409: tiến độ có thể đã đổi (đã có người xử lý), làm mới để phản ánh.
      if (viaProcedure && r.key === detailKey) void refreshDetailProgress(true);
      throw new Error(message);
    } finally {
      setBusy(false);
    }
  }
  const approveRow = (r: Row, note = '') => decide(r, 'APPROVE', note);
  /** Nút Duyệt trên dòng: lỗi đã hiện ở thanh cảnh báo, không để lọt thành lỗi chưa bắt. */
  const approveFromRow = async (r: Row) => {
    try {
      await approveRow(r);
    } catch {
      /* đã hiển thị */
    }
  };
  /** Từ chối luôn hỏi lý do (bắt buộc) trong hộp thoại; `note` là ý kiến người duyệt đã gõ sẵn ở panel. */
  function askReject(r: Row, note = '') {
    setAction({
      title: `Từ chối đơn của ${r.employeeName}`,
      description: 'Từ chối sẽ kết thúc đơn, người nộp phải tạo đơn mới. Nếu chỉ cần sửa, hãy dùng Chỉnh sửa hoặc nhắn ở mục trao đổi.',
      fields: [{ key: 'reason', label: 'Lý do từ chối', value: note }],
      submit: async (v) => {
        await decide(r, 'REJECT', (v.reason ?? '').trim());
      },
    });
  }

  async function transition(r: Row, target: 'approve' | 'reject', body: unknown = {}) {
    await hrmFetch(`/${r.source.path}/${r.id}/${target}`, { method: 'POST', body: JSON.stringify(body) });
  }
  /** Người duyệt chỉnh sửa đơn; "Lưu và phê duyệt" duyệt luôn và ghi ý kiến kèm như nút Duyệt. Lỗi hiện trong hộp thoại. */
  async function reviseRow(r: Row, fields: Record<string, unknown>, options: { approve: boolean; note: string }) {
    setBusy(true);
    setPanelError('');
    try {
      await reviseHrmRequest(r.source.kind, r.id, fields, {
        approve: options.approve,
        ...(options.note ? { note: options.note } : {}),
      });
      if (options.approve) await recordDecision(r, 'APPROVE', options.note);
      setThreadRefresh((n) => n + 1);
      await Promise.all([hasProcedure(r) ? refreshDetailProgress(true) : Promise.resolve(), load()]);
    } catch (e) {
      // Đơn qua quy trình: chỉnh sửa đã lưu nhưng bước duyệt lỗi; tải lại để thấy nội dung mới.
      if (e instanceof HrmApiError && e.code === 'HRM_REVISED_NOT_APPROVED') void load();
      throw new Error(approvalErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function batch() {
    setBusy(true);
    setError('');
    let done = 0;
    try {
      for (const r of rows.filter((r) => selected.includes(r.key) && eligible(r))) {
        await transition(r, 'approve');
        done++;
      }
      setSelected([]);
      await load();
    } catch (e) {
      setError(`Đã duyệt ${done} đơn; dừng tại lỗi: ${approvalErrorMessage(e)}`);
      await load();
    } finally {
      setBusy(false);
    }
  }
  /** Khoá loại đơn của API (`/requests/:kind/:id/...`). */
  const apiKindOf = (r: Row) => (r.source.kind === 'ATTENDANCE' ? 'correction' : r.source.kind.toLowerCase());
  /** Hoàn duyệt: hoàn tác kết quả đã duyệt, đơn về chờ duyệt. Lý do bắt buộc; máy chủ chặn khi kỳ công / kỳ lương đã chốt. */
  function reverse(r: Row) {
    const kind = apiKindOf(r);
    setAction({
      title: `Hoàn duyệt ${r.source.label.toLowerCase()} của ${r.employeeName}`,
      description:
        'Hoàn duyệt hoàn tác kết quả đã duyệt và đưa đơn về chờ duyệt (cùng mã, giữ lịch sử): công được khôi phục, quỹ phép được trả lại, giờ làm thêm và ngày công tác về như trước khi duyệt; người nộp được báo kèm lý do và người duyệt xử lý lại đơn. Không hoàn duyệt được khi kỳ lương đã chốt, tháng công đã khóa hoặc tạm ứng đã chi.',
      confirmTitle: 'Hoàn duyệt và đưa đơn về chờ duyệt?',
      fields: [{ key: 'reason', label: 'Lý do hoàn duyệt' }],
      submit: async (v) => {
        await hrmFetch(`/requests/${kind}/${r.id}/reverse`, {
          method: 'POST',
          body: JSON.stringify({ reason: v.reason, expectedUpdatedAt: r.updatedAt || r.updated_at }),
        });
        setThreadRefresh((n) => n + 1);
        await load();
      },
    });
  }
  /** Rút lại lượt duyệt của tôi trên đơn còn chờ người duyệt còn lại (để duyệt lại hoặc từ chối). Lý do bắt buộc. */
  function withdrawMine(r: Row) {
    const kind = apiKindOf(r);
    setAction({
      title: `Rút lại duyệt của tôi: đơn của ${r.employeeName}`,
      description:
        'Lượt duyệt của bạn bị xóa, đơn quay về trạng thái bạn chưa duyệt (người duyệt còn lại giữ nguyên lượt của họ). Việc này được ghi vào lịch sử trao đổi của đơn.',
      confirmTitle: 'Rút lại lượt duyệt của bạn?',
      fields: [{ key: 'reason', label: 'Lý do rút lại duyệt' }],
      submit: async (v) => {
        await hrmFetch(`/requests/${kind}/${r.id}/withdraw-approval`, {
          method: 'POST',
          body: JSON.stringify({ reason: v.reason }),
        });
        setThreadRefresh((n) => n + 1);
        directApprovals.refresh();
        await load();
      },
    });
  }

  // Phân tab (Chờ tôi duyệt / Đang xử lý) phụ thuộc quyền, tiến độ duyệt của người dùng (`approvedByMe`, tải sau danh sách) và
  // đơn đang được điều động: các giá trị này đổi thì mọi danh sách và số đếm suy ra từ `ability` phải tính lại, nếu không
  // đơn tôi đã duyệt phần mình vẫn nằm ở "Chờ tôi duyệt" cho tới khi người dùng đổi bộ lọc.
  const abilityKey = [permissionKey, directApprovals.version, actingByRequest] as const;
  // Số trên tab là số dòng của đúng tab đó dưới mọi bộ lọc đang bật (tìm kiếm, phòng ban, ngày công, trạng thái, loại đơn).
  const tabBase = useMemo(() => filterApprovals(rows, { ...filter, tab: 'ALL' }, ability), [rows, filter, ...abilityKey]);
  const localCounts = useMemo(() => approvalCounts(tabBase, ability), [tabBase, ...abilityKey]);
  // Thẻ thống kê: số đơn của từng loại trong TAB đang xem (không theo bộ lọc loại đơn, vì thẻ chính là bộ lọc đó).
  const cardBase = useMemo(() => filterApprovals(rows, { ...filter, tab: 'ALL', kind: '' }, ability), [rows, filter, ...abilityKey]);
  const cardRows = useMemo(
    () => cardBase.filter((r) => (filter.tab === 'MINE' ? isMine(r, ability) : filter.tab === 'PROCESSING' ? isProcessing(r, ability) : filter.tab === 'DONE' ? isDone(r) : true)),
    [cardBase, filter.tab, ...abilityKey],
  );
  const cardByKind = useMemo(() => kindCounts(cardRows), [cardRows]);
  // Số ở bốn tab do máy chủ đếm chỉ để hiện ngay khi danh sách chưa tải xong; khi đã có đủ danh sách và tiến độ duyệt thì
  // đếm từ chính danh sách đang hiển thị để số ở tab luôn bằng số dòng.
  const serverCounts = useApprovalCounts(
    { search: filter.search, department: filter.department, from: filter.from, to: filter.to, currentStep },
    countsVersion,
  );
  const countsReady = listComplete && directApprovals.loaded;
  const counts = countsReady ? localCounts : (serverCounts?.counts ?? localCounts);
  // Người duyệt chỉ hiện ở chi tiết: tóm tắt ai đã duyệt / đang chờ theo lô 100 hồ sơ, không N+1.
  const approvalSummaries = useApprovalSummaries(
    useMemo(() => rows.map((r) => instanceIdOf(r)), [rows]),
    rows,
  );
  const summaryOf = (r: Row) => {
    const id = instanceIdOf(r);
    return (id ? approvalSummaries.get(id) : undefined) ?? withDirectRejecter(r, directApprovals.summaryOf(r.source.kind, r.id));
  };
  const filtered = useMemo(() => filterApprovals(rows, filter, ability), [rows, filter, ...abilityKey]);
  const visible = useMemo(() => groupFirst(sortApprovals(filtered, sort), sort ? [] : briefGroup), [filtered, sort, briefGroup]);
  const narrow = useIsNarrow();
  const { frameRef, areaRef, pageSize, frameHeight } = useTableFit(!narrow);
  const paged = pageOf(visible, page, pageSize);
  const currentPage = Math.min(page, paged.pages);
  const departments = useMemo(() => [...new Set(rows.map((r) => r.department).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi')), [rows]);
  const selectable = paged.items.filter((r) => eligible(r));
  const allSelected = selectable.length > 0 && selectable.every((r) => selected.includes(r.key));
  const selectedRows = rows.filter((r) => selected.includes(r.key) && eligible(r));
  const cards: ApprovalStatCard[] = [
    { id: 'ALL', label: TAB_LABEL[filter.tab], count: cardRows.length },
    ...availableSources.map((s) => ({ id: s.kind, label: s.label, count: cardByKind[s.kind] ?? 0 })),
  ];
  const filtering = Boolean(filter.search || filter.kind || filter.department || filter.status || filter.from || filter.to || currentStep);
  const emptyText =
    filter.tab === 'MINE' && !filtering ? 'Không có đơn nào cần bạn duyệt' : 'Không có đơn nào khớp bộ lọc.';
  const refresh = () => void load().catch((e) => setError(e.message));
  const canEditApproved = (r: Row) =>
    showEditApproved({ status: r.status, kind: r.source.kind, can: (a) => Boolean(permissions.can(a as never)), approvePermission: r.source.permission });
  // Mở hộp "Chỉnh sửa sau duyệt": hỏi máy chủ người dùng có sửa được đơn này không (phạm vi duyệt, công tắc loại đơn, kỳ khoá).
  useEffect(() => {
    if (!editingApproved) {
      setEditBlocked(null);
      return;
    }
    let active = true;
    postApprovalCapability(editingApproved.source.kind, editingApproved.id)
      .then((res) => active && setEditBlocked(res.data.canEdit ? null : (res.data.reason ?? 'Không sửa được đơn này.')))
      .catch((e) => active && setEditBlocked(approvalErrorMessage(e)));
    return () => {
      active = false;
    };
  }, [editingApproved]);
  const canReverse = (r: Row) =>
    r.status === 'APPROVED' && ['LEAVE', 'OT', 'BUSINESS_TRIP', 'ATTENDANCE', 'ADVANCE'].includes(r.source.kind) && permissions.can(r.source.permission);
  const canAct = (r: Row) => eligible(r) || procedureActionable(r);
  /** Tôi đã duyệt phần của mình, đơn còn chờ người khác (không còn Duyệt / Từ chối, chỉ còn rút lại duyệt). */
  const myPartDone = (r: Row) => isPendingStatus(r.status) && directApprovals.approvedByMe(r.source.kind, r.id);
  const canWithdraw = (r: Row) => myPartDone(r);
  /** Tiến độ của dòng ở bảng: "1/2 đã duyệt" và, khi tôi đã duyệt, "Bạn đã duyệt, đang chờ <tên>". */
  const progressOf = (r: Row) => {
    if (!isPendingStatus(r.status)) return null;
    const headline = progressLabelOf(summaryOf(r));
    const mine = myPartDone(r);
    if (!headline && !mine) return null;
    return { headline, note: mine ? waitingNotice(directApprovals.waitingFor(r.source.kind, r.id)) : null };
  };
  const openRow = (r: Row, revise = false) => {
    setDetailKey(r.key);
    setPanelError('');
    setAutoRevise(revise);
  };
  const closeDetail = () => {
    setDetailKey('');
    setPanelError('');
    setAutoRevise(false);
    setNoteDirty(false);
  };
  const detailIndex = detail ? paged.items.findIndex((r) => r.key === detail.key) : -1;
  const neighbour = (step: -1 | 1) => (detailIndex >= 0 ? paged.items[detailIndex + step] : undefined);
  const prevRow = neighbour(-1);
  const nextRow = neighbour(1);
  const toggleSort = (key: ApprovalSortKey) => {
    setSort((current) => nextSort(current, key));
    setPage(1);
  };
  // Một nút Trợ lý: hàng của loại đơn đang lọc, không thì hàng đầu tiên đủ đơn để gom.
  const briefQueues = BRIEF_QUEUES.map((queue) => ({ ...queue, items: briefItems(rows, ability, queue.kind) }));
  const briefQueue =
    briefQueues.find((queue) => queue.kind === filter.kind) ??
    briefQueues.find((queue) => queue.items.length >= queue.brief.minRows) ??
    briefQueues[0];
  /** Nhóm chọn từ Trợ lý: tick các đơn duyệt trực tiếp được và đưa cả nhóm lên đầu danh sách đơn loại đó đang chờ mình. */
  const selectBriefGroup = (ids: readonly string[]) => {
    patch({ tab: 'MINE', kind: briefQueue.kind, department: '', status: '', search: '', from: '', to: '' });
    setSort(null);
    setBriefGroup(ids);
    setSelected(rows.filter((r) => ids.includes(r.id) && eligible(r)).map((r) => r.key));
    frameRef.current?.scrollIntoView?.({ block: 'nearest' });
  };
  const clearSelection = () => setSelected([]);
  /** Từ chối hàng loạt: một lý do bắt buộc áp cho mọi đơn đã chọn (duyệt trực tiếp), dừng ở lỗi đầu tiên. */
  function askRejectSelected() {
    const targets = selectedRows;
    setAction({
      title: `Từ chối ${targets.length} đơn đã chọn`,
      description: 'Từ chối sẽ kết thúc đơn, người nộp phải tạo đơn mới. Lý do dưới đây được gửi cho tất cả các đơn đã chọn.',
      fields: [{ key: 'reason', label: 'Lý do từ chối' }],
      submit: async (v) => {
        const reason = (v.reason ?? '').trim();
        let done = 0;
        try {
          for (const r of targets) {
            await transition(r, 'reject', { reason });
            await recordDecision(r, 'REJECT', reason);
            done++;
          }
          setSelected([]);
        } catch (e) {
          await load();
          throw new Error(`Đã từ chối ${done} đơn; dừng tại lỗi: ${approvalErrorMessage(e)}`);
        }
        await load();
      },
    });
  }
  const actionDialog = action ? <HrmActionDialog action={action} onClose={() => setAction(null)} /> : null;

  return (
    <div className="mx-auto max-w-[1600px] space-y-3 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
            <FileText className="size-5" aria-hidden="true" />
          </span>
          <h1 className="text-[24px] font-extrabold leading-tight tracking-tight text-slate-900">Đơn từ cần xử lý</h1>
        </div>
        <AssistantBrief
          key={briefQueue.brief.key}
          briefKey={briefQueue.brief.key}
          minItems={briefQueue.brief.minRows}
          items={briefQueue.items}
          onSelect={selectBriefGroup}
          onOpen={(id) => {
            const row = rows.find((r) => r.id === id);
            if (row) openRow(row);
          }}
        />
      </div>

      {error && (
        <div role="alert" className="flex items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-[14px] font-semibold text-red-700">
          <span className="min-w-0 break-words">{error}</span>
          <button type="button" onClick={() => setError('')} className="shrink-0 text-[13px] font-semibold underline">
            Đóng
          </button>
        </div>
      )}
      {scopeWarning && (
        <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-[14px] font-semibold text-amber-800">
          {scopeWarning}
        </div>
      )}

      <ApprovalFilterBar
        filter={filter}
        step={currentStep}
        stepOptions={stepOptions}
        departments={departments}
        counts={counts}
        onPatch={patch}
        onStep={setCurrentStep}
        onRefresh={refresh}
      />

      <ApprovalStatCards
        cards={cards}
        activeId={filter.kind || 'ALL'}
        onSelect={(id) => patch({ kind: id === 'ALL' ? '' : id })}
      />

      <section
        ref={frameRef}
        aria-label="Danh sách đơn"
        style={frameHeight ? { height: frameHeight } : undefined}
        className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
      >
        {narrow ? (
          <div ref={areaRef} className="p-2.5">
            {loading ? (
              <div role="status" aria-label="Đang tải danh sách đơn" className="space-y-2.5 py-2">
                <span className="sr-only">Đang tải danh sách đơn...</span>
                {[0, 1, 2].map((i) => (
                  <span key={i} className="block h-20 animate-pulse rounded-2xl bg-slate-100" />
                ))}
              </div>
            ) : paged.items.length === 0 ? (
              <p className="px-4 py-12 text-center text-[16px] font-semibold text-slate-800">{emptyText}</p>
            ) : (
              <ul className="space-y-2.5" aria-label="Danh sách đơn từ">
                {paged.items.map((r) => (
                  <ApprovalRow
                    key={r.key}
                    row={r}
                    active={r.key === detailKey}
                    canAct={canAct(r)}
                    selectable={eligible(r)}
                    selected={selected.includes(r.key)}
                    busy={busy}
                    onOpen={() => openRow(r)}
                    onToggleSelect={(checked) => setSelected((prev) => (checked ? [...prev, r.key] : prev.filter((k) => k !== r.key)))}
                    onApprove={() => approveFromRow(r)}
                    onReject={() => askReject(r)}
                  />
                ))}
              </ul>
            )}
          </div>
        ) : (
          <ApprovalTable
            rows={paged.items}
            loading={loading}
            emptyText={emptyText}
            emptyHint={filtering ? 'Thử bỏ bớt bộ lọc hoặc đổi từ khoá tìm kiếm.' : undefined}
            sort={sort}
            onSort={toggleSort}
            areaRef={areaRef}
            busy={busy}
            selectedKeys={selected}
            isSelectable={eligible}
            allSelected={allSelected}
            anySelectable={selectable.length > 0}
            onToggleAll={(checked) =>
              setSelected((prev) => [
                ...prev.filter((k) => !selectable.some((r) => r.key === k)),
                ...(checked ? selectable.map((r) => r.key) : []),
              ])
            }
            onToggle={(r, checked) => setSelected((prev) => (checked ? [...prev, r.key] : prev.filter((k) => k !== r.key)))}
            canAct={canAct}
            canRevise={(r) => revisionKindOf(r.source.kind) !== null}
            canReverse={canReverse}
            canWithdraw={canWithdraw}
            onWithdraw={withdrawMine}
            progressOf={progressOf}
            canEditApproved={canEditApproved}
            onEditApproved={(r) => setEditingApproved(r)}
            onOpen={(r) => openRow(r)}
            onApprove={approveFromRow}
            onReject={(r) => askReject(r)}
            onRevise={(r) => openRow(r, true)}
            onReverse={reverse}
          />
        )}
        <ApprovalFooter
          selectedCount={selectedRows.length}
          busy={busy}
          rangeText={`Hiển thị ${paged.from}–${paged.to} trên ${visible.length} đơn`}
          page={currentPage}
          pages={paged.pages}
          onPage={(next) => setPage(Math.min(Math.max(1, next), paged.pages))}
          onClearSelection={clearSelection}
          onApproveSelected={batch}
          onRejectSelected={askRejectSelected}
        />
      </section>

      {detail ? (
        <ApprovalDetailModal title={`Đơn của ${detail.employeeName}`} dirty={noteDirty} onClose={closeDetail} nested={actionDialog}>
          <ApprovalDetailPanel
            row={detail}
            progress={detailProgress}
            progressLoading={detailProgressLoading}
            onRefreshProgress={(silent) => void refreshDetailProgress(silent)}
            busy={busy}
            error={panelError}
            canDecide={eligible(detail)}
            canProcedure={procedureActionable(detail) && !isTerminalProcedureStatus(detailProgress?.status)}
            canReverse={canReverse(detail)}
            myPartDone={myPartDone(detail)}
            waitingFor={directApprovals.waitingFor(detail.source.kind, detail.id)}
            onWithdraw={() => withdrawMine(detail)}
            canEditApproved={canEditApproved(detail)}
            onEditApproved={() => setEditingApproved(detail)}
            onApprove={(note) => approveRow(detail, note)}
            onReject={(note) => askReject(detail, note)}
            onRevise={(fields, options) => reviseRow(detail, fields, options)}
            onReverse={() => reverse(detail)}
            onError={setPanelError}
            onPrev={prevRow ? () => openRow(prevRow) : undefined}
            onNext={nextRow ? () => openRow(nextRow) : undefined}
            position={detailIndex >= 0 ? `${paged.from + detailIndex} / ${visible.length}` : undefined}
            onDirtyChange={setNoteDirty}
            autoRevise={autoRevise}
            threadRefresh={threadRefresh}
            directApprovals={summaryOf(detail)}
            highlightCommentId={linkedComment && linkedComment.requestId === detail.id ? linkedComment.commentId : undefined}
          />
        </ApprovalDetailModal>
      ) : (
        actionDialog
      )}
      {editingApproved ? (
        <RequestRevisionDialog
          open
          onOpenChange={(open) => !open && setEditingApproved(null)}
          mode="approved"
          kind={postApprovalKindOf(editingApproved.source.kind) ?? editingApproved.source.kind}
          raw={editingApproved as unknown as Record<string, unknown>}
          title={rowKindLabel(editingApproved)}
          blockedReason={editBlocked}
          onPreview={async (fields, reason) => {
            try {
              return (
                await previewPostApprovalEdit(editingApproved.source.kind, editingApproved.id, {
                  reason,
                  expectedUpdatedAt: versionOfRow(editingApproved as unknown as Record<string, unknown>),
                  changes: fields,
                })
              ).data.items;
            } catch (e) {
              throw new Error(approvalErrorMessage(e));
            }
          }}
          onSubmit={async (fields, options) => {
            try {
              await editApprovedRequest(editingApproved.source.kind, editingApproved.id, {
                reason: options.reason ?? '',
                expectedUpdatedAt: versionOfRow(editingApproved as unknown as Record<string, unknown>),
                changes: fields,
              });
            } catch (e) {
              throw new Error(approvalErrorMessage(e));
            }
            setThreadRefresh((n) => n + 1);
            await load();
          }}
        />
      ) : null}
    </div>
  );
}
