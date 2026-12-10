'use client';

import type {
  CalendarOccurrence,
  ChatEntityType,
  CreateEventRequest,
  CreateProjectRequest,
  CreateWorkItemRequest,
  DocumentFolder,
  DocumentSummary,
  ExternalReference,
  ProjectMember,
  ProjectSummary,
  RecurrenceScope,
  UpdateEventRequest,
  UpdateProjectRequest,
  UpdateWorkItemRequest,
  WorkItem,
  WorkItemDependency,
  WorkItemStatusHistoryEntry,
  WorkItemProcedureRequest,
} from '@enterprise-platform/contracts-workspace';
import { WORK_ITEM_STATUS_TRANSITIONS } from '@enterprise-platform/contracts-workspace';
import { WORKSPACE_ASSISTANT_ACTIONS } from '@enterprise-platform/contracts-workspace';
import { useAssistantSaved } from '@enterprise-platform/feature-module-shell';
import { toast } from '@enterprise-platform/shared-ui';
import { ArchiveRestore, MessageSquare, MoreHorizontal, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  loadInstance,
  loadStartableProcedures,
  PROCEDURE_LAUNCH_URL,
  type ProcedureInstanceView,
  type ProcedureOption,
} from '../procedure-api';
import type { OverviewTab } from '../overview-tabs';
import { procedureProgressToWrite } from '../procedure-progress-pull';
import { branchOf, parentCandidateOptions, reopenChainForMove } from '../project-tree.model';
import { grantedProjectPermissions, projectAccess, projectLifecycleActions } from '../project-access';
import { createProjectWorkItem, saveProjectEdit, updateProjectWorkItem } from '../project-writes';
import * as api from '../workspace-api';
import { canCloneWorkItem, cloneItemSummary, cloneProjectSummary } from '../clone-model';
import { PROJECT_STATUS_LABELS } from '../workspace-labels';
import styles from '../workspace.module.scss';
import { ErrorToast } from './error-toast';
import { CancelProjectDialog } from './cancel-project-dialog';
import { CloneProjectDialog, CloneWorkItemDialog } from './clone-dialogs';
import { DeleteProjectDialog } from './delete-project-dialog';
import { BlockedReasonNotice } from './blocked-reason-dialog';
import { Confirm } from './confirm-box';
import { initialTasksWarning } from '../project-created';
import { DeleteWorkItemDialog } from './delete-work-item-dialog';
import { ReverseWorkItemDialog } from './reverse-work-item-dialog';
import { ChatDrawer } from './chat-drawer';
import { DocumentPanel } from './document-panel';
import { EventForm } from './event-form';
import { MembersDialog } from './members-dialog';
import { BusinessTripDialog } from './business-trip-dialog';
import { MoveDialog } from './move-dialog';
import { NodeHeader } from './node-header';
import { ProcedureRetryDialog } from './procedure-retry-dialog';
import { ProjectForm } from './project-form';
import { ProjectHeader } from './project-header';
import { ContextMenu, type ContextAction, type SelectedNode } from './project-tree';
import { Tooltip } from './tooltip';
import { useFillViewportHeight } from './use-fill-viewport';
import { TabActivity } from './tab-activity';
import { invalidateChatFeed } from '../chat-feed-store';
import { TabChats } from './tab-chats';
import { TabCalendar } from './tab-calendar';
import { TabFinance } from './tab-finance';
import { TabRequests } from './tab-requests';
import { RelatedObjectsPanel, TabRelated } from './tab-related';
import { useRelatedObjectKinds } from './use-related-object-kinds';
import { finishProjectCreate } from '../related-objects-link';
import { TabOverview } from './tab-overview';
import { TabWork } from './tab-work';
import type { PatchItem, QuickItemAccess } from './project-quick-work-item';
import { useProgressReport } from './use-progress-report';
import { useProjectChatWrite, useProjectUnread } from './use-project-chat';
import { useWorkItemStatusActions, workItemQuickAction } from './use-work-item-status-actions';
import { useDirectory } from './use-directory';
import { ChildItems, WorkItemDialog } from './work-item-dialog';
import { ChecklistPanel } from './checklist-panel';
import { ProcedureStepsPanel } from './procedure-steps-panel';
import { canEditChecklist, canShowChecklist } from '../checklist-access';
import { WorkItemForm } from './work-item-form';
import { procedureChangeBlockReason } from '../procedure-change';
import { changeProcedureGateReason, startProcedureGateReason } from '../procedure-link-gate';
import { loadProcedureLinkSettings, useProcedureLinkSettings } from '../use-procedure-link-settings';
import { pendingProcedureOf, type PendingProcedure } from '../procedure-pending';

/**
 * Các tab của dự án. Chi tiết một công việc không còn là tab: bấm một dòng
 * trong bảng WBS thì mở hộp chi tiết của công việc đó.
 */
type TabId =
  | 'work-items'
  | 'calendar'
  | 'documents'
  | 'finance'
  | 'requests'
  | 'related'
  | 'activity'
  | 'chats';

const TABS: readonly { id: TabId; label: string }[] = [
  { id: 'work-items', label: 'Công việc' },
  { id: 'calendar', label: 'Lịch' },
  { id: 'documents', label: 'Tài liệu' },
  { id: 'finance', label: 'Tài chính' },
  { id: 'requests', label: 'Đơn từ' },
  { id: 'related', label: 'Liên quan' },
  { id: 'activity', label: 'Hoạt động' },
];

/** Trao đổi công việc có nút riêng, tách khỏi dãy tab, nhưng vẫn là một màn của trang (`?tab=chats`). */
const CHATS_TAB: TabId = 'chats';

const TAB_IDS: readonly TabId[] = [...TABS.map((entry) => entry.id), CHATS_TAB];
const PROJECT_ACTION_KEYS = [
  WORKSPACE_ASSISTANT_ACTIONS.createWorkItem.key,
  WORKSPACE_ASSISTANT_ACTIONS.createWorkItems.key,
  WORKSPACE_ASSISTANT_ACTIONS.createEvent.key,
];

/**
 * Công việc đang mở (`?item=`) và tab (`?tab=`) nằm trên đường dẫn: tải lại
 * trang vẫn về đúng chỗ, và nút Back của trình duyệt đóng hộp chi tiết hay
 * về việc trước đó thay vì rời trang.
 */
function readUrlNode(): { item?: string; tab: TabId } {
  const params = new URLSearchParams(window.location.search);
  // Đường dẫn cũ `?tab=vouchers` (tab Thu chi đã gộp vào Tài chính) mở thẳng tab Tài chính.
  const rawTab = params.get('tab');
  const tab = (rawTab === 'vouchers' ? 'finance' : rawTab) as TabId | null;
  return {
    item: params.get('item') ?? undefined,
    tab: tab && TAB_IDS.includes(tab) ? tab : 'work-items',
  };
}

/** Dấu trên mỗi mục lịch sử do trang này đẩy vào khi mở một công việc. */
interface ItemHistoryState {
  readonly workspaceItem: string;
  /** Công việc đang mở trước đó, nếu đi từ việc này sang việc khác. */
  readonly from?: string;
  /** Số lần mở liên tiếp tính từ lúc chưa mở việc nào. */
  readonly depth: number;
}

function itemHistoryState(): ItemHistoryState | undefined {
  const state = window.history.state as Partial<ItemHistoryState> | null;
  return state?.workspaceItem ? (state as ItemHistoryState) : undefined;
}

/** Chi tiết của dự án đang mở; gom lại để một lần tải nạp đủ mọi tab. */
interface ProjectDetail {
  readonly project: ProjectSummary;
  readonly items: readonly WorkItem[];
  readonly members: readonly ProjectMember[];
  readonly activity: readonly WorkItemStatusHistoryEntry[];
  readonly dependencies: readonly WorkItemDependency[];
  readonly externalRefs: readonly ExternalReference[];
  /** Không đọc được module gốc; nhãn đang hiện là bản cache có thể cũ. */
  readonly externalDegraded: boolean;
  /** Yêu cầu mở hồ sơ của các công việc "Theo quy trình". */
  readonly procedureRequests: readonly WorkItemProcedureRequest[];
}

export interface ProjectsViewProps {
  readonly notificationTarget?: string;
  /** Được xoá tài liệu và thư mục; mặc định tắt, chỉ quản trị tenant có. */
  readonly canDelete?: boolean;
  readonly canCancelProjects?: boolean;
  /** Dự án đang mở vừa bị xoá (ẩn khỏi hệ thống): trang cha đưa về danh sách dự án. */
  readonly onProjectGone?: () => void;
  readonly canReverseWorkItems?: boolean;
  /**
   * Được ghi tài liệu (quyền tenant `workspace.document.write`). Tắt thì tab Tài liệu và phần tài liệu của công việc
   * chỉ đọc: server vẫn từ chối mọi thao tác ghi, nút ẩn đi để khỏi bấm rồi mới báo lỗi. Mặc định bật.
   */
  readonly canWriteDocuments?: boolean;
  /**
   * Báo dự án đang mở, để thanh bên tô sáng đúng dòng dự án đó. `project` có
   * mặt khi chi tiết đã tải: thanh bên dùng nó để giữ dòng của dự án đang mở
   * dù dự án đó không nằm trong vài dự án đầu.
   */
  readonly onOpenProjectChange?: (
    projectId: string | undefined,
    project?: ProjectSummary,
  ) => void;
  /**
   * Mở một dự án. Trang cha đổi `?project=` trên đường dẫn; trang này đọc lại
   * từ đó, nên nút Back của trình duyệt cũng đi đúng.
   */
  readonly onOpenProject?: (projectId: string) => void;
  /**
   * Chỗ nút thao tác ở đầu trang (cạnh breadcrumb), nơi trang này đặt nút
   * Trao đổi và "⋯" của dự án đang mở.
   */
  readonly actionsSlot?: HTMLElement | null;
  /** Công tắc "Dự án | Khách hàng" của khu vực, đặt vào góc thẻ dự án (xem `ProjectHeader`). */
  readonly viewSwitch?: ReactNode;
  /**
   * Mục đang xem của khu vực Dự án khi đã mở một dự án: "projects" (các tab của dự án) hoặc "customers" (khách hàng của
   * dự án, nội dung do `areaContent` đưa vào). Trang này LUÔN giữ nguyên (không dựng lại) khi đổi qua lại hai mục, nên
   * thẻ dự án đứng yên và chi tiết dự án không tải lại: đổi mục chỉ đổi phần bên dưới thẻ, không giật bố cục.
   */
  readonly area?: 'projects' | 'customers';
  /** Nội dung hiện dưới thẻ dự án khi `area` là "customers". */
  readonly areaContent?: ReactNode;
  /** Đã tạo, sửa hay huỷ dự án: trang cha nạp lại danh sách trên thanh bên. */
  readonly onProjectsChanged?: () => void;
  /** Tăng lên mỗi lần bấm lại dự án đang mở trên thanh bên: về tab Công việc. */
  readonly focusProjectRequest?: number;
  /**
   * Tăng lên một mỗi lần nút "+" ở mục Dự án trên thanh bên được bấm: mở hộp
   * tạo dự án. Dùng bộ đếm chứ không dùng hash, để bấm lần hai vẫn mở lại.
   */
  readonly createProjectRequest?: number;
  /** Đã mở hộp tạo dự án theo yêu cầu trên; trang cha đặt bộ đếm về 0. */
  readonly onCreateProjectHandled?: () => void;
}

export function ProjectsView({
  canDelete = false,
  canCancelProjects = false,
  canReverseWorkItems = false,
  canWriteDocuments = true,
  notificationTarget,
  onOpenProjectChange,
  createProjectRequest = 0,
  onCreateProjectHandled,
  onOpenProject,
  actionsSlot,
  viewSwitch,
  area = 'projects',
  areaContent,
  onProjectsChanged,
  onProjectGone,
  focusProjectRequest = 0,
}: ProjectsViewProps = {}) {
  const directory = useDirectory();
  const [projects, setProjects] = useState<readonly ProjectSummary[]>([]);
  /** Đã nạp xong danh sách dự án lần đầu (để biết "chưa có dự án nào" là thật). */
  const [listLoaded, setListLoaded] = useState(false);
  /** Dự án ghi trên đường dẫn (`?project=`). */
  const [urlProject, setUrlProject] = useState<string>();
  // Đường dẫn không chỉ dự án nào thì mở sẵn dự án đầu tiên: trang Dự án luôn
  // là trang của một dự án, không có trang danh sách riêng.
  const openId = urlProject ?? projects[0]?.id;
  const [detail, setDetail] = useState<ProjectDetail>();
  /** Dự án, hoặc công việc đang mở trong hộp chi tiết. */
  const [selected, setSelected] = useState<SelectedNode>({ kind: 'project' });
  const [tab, setTab] = useState<TabId>('work-items');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const [projectForm, setProjectForm] = useState<{ open: boolean; edit?: ProjectSummary }>({
    open: false,
  });
  const [itemForm, setItemForm] = useState<{
    open: boolean;
    edit?: WorkItem;
    parent?: WorkItem;
    /** Công việc điều chỉnh cho công việc đã huỷ hiệu lực. */
    adjustmentOf?: WorkItem;
  }>({ open: false });
  const [eventForm, setEventForm] = useState<{
    open: boolean;
    occurrence?: CalendarOccurrence;
    date?: string;
  }>({ open: false });
  // Lưới lịch tự tải theo khoảng đang xem, nên nó cần một tín hiệu riêng để
  // tải lại sau khi ghi; `refreshDetail` không chạm tới nó.
  const [calendarToken, setCalendarToken] = useState(0);
  const areaPane = useRef<HTMLDivElement>(null);
  // Mục Khách hàng của dự án chiếm đúng phần cao còn lại và cuộn BÊN TRONG, nên đổi qua lại với mục Dự án không làm trang
  // bật / tắt thanh cuộn (thanh cuộn xuất hiện làm cả khối rộng hẹp khác nhau 15px, thấy rõ là giật).
  useFillViewportHeight(areaPane, undefined, area + (detail ? ':loaded' : ':loading'));
  const [chatOpen, setChatOpen] = useState(false);
  /** Tin cần cuộn tới khi mở khung trao đổi từ thông báo nhắc tên; bỏ khi đóng khung để lần mở sau không nhảy lại. */
  const [chatFocusMessageId, setChatFocusMessageId] = useState<string>();
  /**
   * Trao đổi của công việc là một tab trong hộp chi tiết (không còn là ngăn kéo). Lệnh "Mở trao đổi" hay link thông báo
   * mở thẳng tab đó (`itemTabRequest`); `itemChatFocus` là tin cần làm nổi bật, chỉ áp cho đúng công việc đó.
   */
  const [itemTabRequest, setItemTabRequest] = useState<{ itemId: string; tab: OverviewTab }>();
  const clearItemTabRequest = useCallback(() => setItemTabRequest(undefined), []);
  const [itemChatFocus, setItemChatFocus] = useState<{ itemId: string; messageId?: string }>();
  /** Tăng lên khi form sửa vừa gắn hay gỡ đối tượng liên quan, để các danh sách Liên quan đang mở tải lại. */
  const [relatedToken, setRelatedToken] = useState(0);
  // Chỗ trên hàng tab dành cho công tắc và thanh lọc của tab Trao đổi (null cho tới khi hàng đó được dựng).
  const [chatToolsSlot, setChatToolsSlot] = useState<HTMLElement | null>(null);
  const [me, setMe] = useState('');
  const [projectDocuments, setProjectDocuments] = useState<readonly DocumentSummary[]>([]);
  /** Loại hồ sơ gắn được ở tab Liên quan; rỗng khi công ty không dùng module nào cung cấp hồ sơ. */
  const relatedKinds = useRelatedObjectKinds();
  /** Số đối tượng liên quan của dự án đang mở, cho con số cạnh tên tab; `undefined` khi chưa biết. */
  const [relatedCount, setRelatedCount] = useState<number>();
  /** Thư mục tài liệu của dự án, để khung trao đổi tải tệp mới lên được. */
  const [projectFolders, setProjectFolders] = useState<readonly DocumentFolder[]>([]);
  const [startableProcedures, setStartableProcedures] = useState<readonly ProcedureOption[]>([]);
  /** Cài đặt "Công việc gắn quy trình": quyết định nút Tạo / Đổi quy trình mờ hay sáng theo trạng thái công việc. */
  const procedureLinkSettings = useProcedureLinkSettings();
  /** Hồ sơ quy trình của công việc đang chọn, đã đọc tiến độ từ module Quy trình. */
  const [procedureView, setProcedureView] = useState<ProcedureInstanceView>();
  const [retryFor, setRetryFor] = useState<WorkItem>();
  const [cancelling, setCancelling] = useState<ProjectSummary>();
  /** Dự án / công việc đang mở hộp thoại nhân bản. */
  const [cloningProject, setCloningProject] = useState<ProjectSummary>();
  const [cloningItem, setCloningItem] = useState<WorkItem>();
  const [deletingProject, setDeletingProject] = useState<ProjectSummary>();
  const [deletingItem, setDeletingItem] = useState<WorkItem>();
  const [reversingItem, setReversingItem] = useState<WorkItem>();
  const [membersOpen, setMembersOpen] = useState(false);
  /** Mục công tác đang xem chi tiết (từ tab Lịch). */
  const [tripView, setTripView] = useState<CalendarOccurrence>();
  const [moving, setMoving] = useState<WorkItem>();
  /**
   * Menu lệnh đang mở: của dự án (nút "⋯" đầu trang), hay của một công việc
   * (chuột phải trên bảng WBS, nút "⋯" trong hộp chi tiết).
   */
  const [menu, setMenu] = useState<{ x: number; y: number; node: SelectedNode }>();

  // Đường dẫn là nguồn duy nhất của dự án đang mở: thanh bên và link thông
  // báo đều chỉ đổi `?project=`.
  useEffect(() => {
    const sync = () =>
      setUrlProject(new URLSearchParams(window.location.search).get('project') ?? undefined);
    sync();
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  /** Dự án đã áp `?item=`/`?tab=` từ đường dẫn; trước đó không ghi đè đường dẫn. */
  const restoredFor = useRef<string | undefined>(undefined);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  /** Ghi việc đang mở và tab lên đường dẫn. `push` tạo một mục lịch sử mới. */
  const writeUrl = useCallback(
    (item: string | undefined, nextTab: TabId, push?: ItemHistoryState) => {
      const url = new URL(window.location.href);
      if (item) url.searchParams.set('item', item);
      else url.searchParams.delete('item');
      if (nextTab === 'work-items') url.searchParams.delete('tab');
      else url.searchParams.set('tab', nextTab);
      if (push) window.history.pushState(push, '', url);
      else if (url.href !== window.location.href) {
        window.history.replaceState(window.history.state, '', url);
      }
    },
    [],
  );

  /** Mở một công việc như một bước điều hướng: Back sẽ quay lại chỗ trước. */
  const goToItem = useCallback(
    (workItemId: string) => {
      const current = selectedRef.current;
      if (current.kind === 'work-item' && current.id === workItemId) return;
      const from = current.kind === 'work-item' ? current.id : undefined;
      writeUrl(workItemId, tab, {
        workspaceItem: workItemId,
        from,
        depth: (from ? (itemHistoryState()?.depth ?? 0) : 0) + 1,
      });
      setSelected({ kind: 'work-item', id: workItemId });
    },
    [tab, writeUrl],
  );

  /**
   * Đóng hộp chi tiết. Hộp mở bằng `goToItem` thì lùi lịch sử về trước lần mở
   * đầu, để Back sau đó không mở lại đúng hộp vừa đóng.
   */
  const closeItem = useCallback(() => {
    const depth = itemHistoryState()?.depth ?? 0;
    if (depth > 0) window.history.go(-depth);
    else setSelected({ kind: 'project' });
  }, []);

  // Back/Forward trong cùng dự án: đọc lại việc và tab từ đường dẫn. Đổi dự
  // án thì để khối khôi phục bên dưới làm, sau khi chi tiết dự án mới tải xong.
  useEffect(() => {
    const onPop = () => {
      const project = new URLSearchParams(window.location.search).get('project') ?? undefined;
      if (project && project !== restoredFor.current) return;
      const { item, tab: nextTab } = readUrlNode();
      setSelected(item ? { kind: 'work-item', id: item } : { kind: 'project' });
      setTab(nextTab);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const openProject = useCallback(
    (projectId: string) => {
      if (onOpenProject) onOpenProject(projectId);
      else setUrlProject(projectId);
    },
    [onOpenProject],
  );

  // Bản tóm tắt gửi kèm: chi tiết vừa tải nếu có, không thì dòng của dự án
  // đó trong bảng — đủ để thanh bên dựng dòng cho dự án đang mở.
  useEffect(() => {
    const summary =
      detail?.project.id === openId
        ? detail?.project
        : projects.find((project) => project.id === openId);
    onOpenProjectChange?.(openId, summary);
  }, [openId, detail, projects, onOpenProjectChange]);

  // Bấm lại dự án đang mở trên thanh bên: đóng hộp chi tiết, về tab Công
  // việc. Chỉ phản ứng với lần bấm mới, không phải giá trị có sẵn lúc dựng.
  const seenFocus = useRef(focusProjectRequest);
  useEffect(() => {
    if (focusProjectRequest === seenFocus.current) return;
    seenFocus.current = focusProjectRequest;
    setSelected({ kind: 'project' });
    setTab('work-items');
  }, [focusProjectRequest]);

  // Nút "+" ở mục Dự án trên thanh bên mở thẳng hộp tạo dự án.
  // Báo lại ngay để quay lại trang này sau đó không tự mở hộp lần nữa.
  useEffect(() => {
    if (createProjectRequest <= 0) return;
    setProjectForm({ open: true });
    onCreateProjectHandled?.();
  }, [createProjectRequest, onCreateProjectHandled]);

  /**
   * Đích của đường dẫn đã được áp dụng chưa.
   *
   * Hash giữ nguyên sau khi mở, còn chi tiết dự án tải lại sau mỗi thao tác;
   * không đánh dấu thì mỗi lần tải lại lại kéo người dùng về đúng node đó.
   */
  const appliedTarget = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!notificationTarget || appliedTarget.current === notificationTarget) return;
    if (!detail || detail.project.id !== openId) return;
    const [kind, first, second, third] = notificationTarget.split('/');
    // `#projects/project/{id}`: mở dự án ở tab Công việc.
    if (kind === 'project') {
      appliedTarget.current = notificationTarget;
      setSelected({ kind: 'project' });
      setTab('work-items');
    }
    // `#projects/work-item/{id}`: mở thẳng hộp chi tiết của công việc đó.
    if (kind === 'work-item' && first && detail.items.some((item) => item.id === first)) {
      appliedTarget.current = notificationTarget;
      setSelected({ kind: 'work-item', id: first });
    }
    // `#projects/chat/{work_item|project}/{id}[/{messageId}]`: mở node rồi mở luôn khung trao đổi, kèm cuộn tới tin.
    if (kind === 'chat' && first && second) {
      appliedTarget.current = notificationTarget;
      let messageId: string | undefined;
      try {
        messageId = third ? decodeURIComponent(third) : undefined;
      } catch {
        messageId = undefined;
      }
      if (first === 'work_item' && detail.items.some((item) => item.id === second)) {
        setSelected({ kind: 'work-item', id: second });
        setItemChatFocus({ itemId: second, messageId });
        setItemTabRequest({ itemId: second, tab: 'chat' });
      } else {
        setChatFocusMessageId(messageId);
        setSelected({ kind: 'project' });
        setChatOpen(true);
      }
    }
  }, [notificationTarget, detail, openId]);

  useEffect(() => {
    const [kind, targetId] = notificationTarget?.split('/') ?? [];
    if (kind !== 'calendar' || !targetId) return;
    let active = true;
    void api.getEvent(targetId).then(({ event }) => {
      if (!active) return;
      const requestedStart = new URLSearchParams(window.location.search).get('occurrence');
      const start = requestedStart && Number.isFinite(Date.parse(requestedStart)) ? new Date(requestedStart) : new Date(event.startAt);
      const end = new Date(start.getTime() + Date.parse(event.endAt) - Date.parse(event.startAt));
      const occurrenceDate = new Intl.DateTimeFormat('sv-SE', { timeZone: event.timezone }).format(start);
      setTab('calendar');
      setEventForm({ open: true, occurrence: {
        ...event, eventId: event.id, occurrenceDate, startAt: start.toISOString(), endAt: end.toISOString(),
        isException: false, isRecurring: Boolean(event.recurrenceRule),
      } });
    }).catch((cause) => { if (active) setError((cause as Error).message); });
    return () => { active = false; };
  }, [notificationTarget]);

  const message = (cause: unknown, fallback: string) =>
    (cause as { message?: string })?.message ?? fallback;

  /**
   * Trang đầu của danh sách dự án: chỉ để biết dự án nào mở sẵn khi đường dẫn
   * không chỉ dự án nào. Danh sách để chọn nằm ở mục Dự án trên thanh bên.
   */
  const refreshList = useCallback(async () => {
    try {
      const page = await api.listProjects({ pageSize: api.PROJECT_PAGE_SIZE });
      setProjects(page.items);
      setError(undefined);
    } catch (cause) {
      setError(message(cause, 'Không tải được danh sách dự án.'));
    } finally {
      setListLoaded(true);
    }
  }, []);

  /**
   * Số thứ tự của lần tải chi tiết gần nhất.
   *
   * Nhiều lần tải có thể chạy chồng nhau (ghi chi phí hai lần liền, đồng bộ
   * tiến độ quy trình...). Lần gọi trước mà trả về SAU sẽ ghi đè số mới bằng
   * số cũ: sổ chi phí đã có dòng mới nhưng thẻ tổng vẫn hiện giá trị trước.
   * Chỉ nhận kết quả của lần gọi mới nhất.
   */
  const detailSeq = useRef(0);

  const refreshDetail = useCallback(async (projectId: string) => {
    const seq = ++detailSeq.current;
    setLoading(true);
    try {
      const [project, tree, members, activity, dependencies, external] = await Promise.all([
        api.getProject(projectId),
        api.listWorkItems(projectId),
        api.listMembers(projectId),
        api.listProjectActivity(projectId),
        api.listProjectDependencies(projectId),
        // Con trỏ sang module khác là phụ trợ: hỏng thì coi như rỗng và
        // đánh dấu degraded, không được kéo đổ cả màn Dự án.
        api
          .listProjectExternalReferences(projectId)
          .catch(() => ({ items: [] as ExternalReference[], degraded: true })),
      ]);
      if (seq !== detailSeq.current) return;
      setDetail({
        project,
        items: tree.items,
        members: members.items,
        activity: activity.items,
        dependencies: dependencies.items,
        externalRefs: external.items,
        externalDegraded: external.degraded,
        procedureRequests: tree.procedureRequests ?? [],
      });
      setError(undefined);
    } catch (cause) {
      if (seq !== detailSeq.current) return;
      setDetail(undefined);
      setError(message(cause, 'Không tải được dữ liệu dự án.'));
    } finally {
      if (seq === detailSeq.current) setLoading(false);
    }
  }, []);

  /** Tin chưa đọc của dự án đang mở (chấm đỏ trên cây, số trên nút Trao đổi) — xem `useProjectUnread`. */
  const { unread, refresh: refreshUnread } = useProjectUnread(openId);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  useEffect(() => {
    void api.loadCurrentUserId().then(setMe);
  }, []);

  useEffect(() => {
    setSelected({ kind: 'project' });
    if (!openId) {
      // Về bảng Tất cả dự án: bỏ chi tiết cũ, để lần mở dự án khác không
      // thoáng hiện khối đầu của dự án trước.
      setDetail(undefined);
      setChatOpen(false);
      setChatFocusMessageId(undefined);
      return;
    }
    void refreshDetail(openId);
  }, [openId, refreshDetail]);

  // Card Trợ lý vừa tạo cuộc họp hay công việc: tải lại lịch, hoặc cây công việc của dự án đang mở.
  useAssistantSaved(PROJECT_ACTION_KEYS, (record) => {
    if (record.key === WORKSPACE_ASSISTANT_ACTIONS.createEvent.key) setCalendarToken((token) => token + 1);
    else if (openId) void refreshDetail(openId);
  });

  // Danh sách tài liệu của dự án, để Drawer chat đính kèm được. Chỉ CHỌN từ
  // những gì đã có trong dự án — không tải tệp mới lên từ khung chat.
  useEffect(() => {
    if (!openId) {
      setProjectDocuments([]);
      return;
    }
    api
      .listDocuments({ projectId: openId })
      .then((response) => setProjectDocuments(response.items))
      .catch(() => setProjectDocuments([]));
    api
      .listFolders(openId)
      .then((response) => setProjectFolders(response.items.filter((folder) => folder.isActive)))
      .catch(() => setProjectFolders([]));
  }, [openId, calendarToken]);

  // Con số cạnh tên tab có khi tab Liên quan đã tải (`onCount`). Chỉ hỏi trước khi công ty không còn module nào
  // cung cấp hồ sơ, để biết có ẩn tab được không; khi đó server không phải gọi sang module nào nên lời gọi rẻ.
  // Có module thì không hỏi trước: mỗi lần mở dự án mà đọc sang module khác là quá nặng cho một con số.
  const relatedProbe = relatedKinds.loaded && relatedKinds.kinds.length === 0;
  useEffect(() => {
    setRelatedCount(undefined);
    if (!openId || !relatedProbe) return;
    let alive = true;
    api
      .listProjectRelatedObjects(openId)
      .then((result) => alive && setRelatedCount(result.items.length))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [openId, relatedProbe]);

  /**
   * Quy trình người dùng khởi tạo được, lọc theo vai S.
   *
   * Nạp một lần cho cả trang: danh sách này đổi rất chậm và không phụ thuộc
   * công việc đang chọn.
   */
  useEffect(() => {
    if (!me || !directory.loaded) return;
    const nodes = directory.find(me)?.orgNodeIds ?? [];
    void loadStartableProcedures(me, nodes).then(setStartableProcedures);
  }, [me, directory]);

  const selectedItem = useMemo(
    () =>
      selected.kind === 'work-item'
        ? detail?.items.find((item) => item.id === selected.id)
        : undefined,
    [selected, detail],
  );

  /** Con trỏ sang hồ sơ quy trình của công việc đang chọn, nếu có. */
  const procedureRef = useMemo(
    () =>
      selectedItem
        ? (detail?.externalRefs ?? []).find(
            (ref) =>
              ref.moduleKey === 'procedure-engine' &&
              ref.entityType === 'work_item' &&
              ref.entityId === selectedItem.id,
          )
        : undefined,
    [detail, selectedItem],
  );



  /**
   * Công việc chạy theo quy trình mà CHƯA có con trỏ sang Quy trình.
   *
   * Đó là dấu vết của bước 4 hoặc 5 thất bại: công việc đã tạo, hồ sơ quy
   * trình thì chưa. Cây hiện badge "Chưa mở được quy trình" cho đúng những
   * việc này, kèm lệnh Thử lại trên menu chuột phải.
   */
  const pendingProcedure = useMemo(() => {
    const linked = new Set(
      (detail?.externalRefs ?? [])
        .filter((ref) => ref.moduleKey === 'procedure-engine')
        .map((ref) => ref.entityId),
    );
    const requests = new Map(
      (detail?.procedureRequests ?? []).map((request) => [request.workItemId, request]),
    );
    return new Map<string, PendingProcedure>(
      (detail?.items ?? [])
        .filter(
          (item) =>
            item.executionType === 'procedure' &&
            item.status !== 'cancelled' &&
            !linked.has(item.id),
        )
        .map((item) => [item.id, pendingProcedureOf(requests.get(item.id))]),
    );
  }, [detail]);

  // Quy trình mở hồ sơ qua sự kiện (vài giây): còn yêu cầu đang chờ thì nạp
  // lại định kỳ để badge tự chuyển thành liên kết hồ sơ.
  const waitingForProcedure = [...pendingProcedure.values()].some(
    (entry) => entry.status === 'pending',
  );
  useEffect(() => {
    if (!waitingForProcedure || !openId) return;
    const timer = setTimeout(() => void refreshDetail(openId), 2000);
    return () => clearTimeout(timer);
  }, [waitingForProcedure, openId, detail, refreshDetail]);

  // Hồ sơ vừa mở xong (yêu cầu đang chờ chuyển thành có liên kết): báo bằng thông báo nhỏ, vì hộp tạo quy trình đã đóng
  // từ lúc gửi yêu cầu và người dùng không còn nhìn vào nút nữa.
  const previouslyWaiting = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const waiting = new Set(
      [...pendingProcedure].filter(([, entry]) => entry.status === 'pending').map(([id]) => id),
    );
    for (const id of previouslyWaiting.current) {
      if (waiting.has(id)) continue;
      const ref = detail?.externalRefs.find((entry) => entry.moduleKey === 'procedure-engine' && entry.entityId === id);
      if (!ref) continue;
      const item = detail?.items.find((entry) => entry.id === id);
      toast.success(`Đã mở hồ sơ quy trình ${ref.externalCode ?? ''} cho ${item?.code ?? 'công việc'}.`.replace('  ', ' '));
    }
    previouslyWaiting.current = waiting;
  }, [pendingProcedure, detail]);

  /** Đổi hồ sơ mở nhầm sang quy trình khác; lỗi ném lại để hộp thoại hiện ngay tại chỗ. */
  const changeProcedure = async (item: WorkItem, definitionId: string) => {
    const result = await api.changeWorkItemProcedure(item.id, definitionId);
    if (openId) await refreshDetail(openId);
    const code = result.instanceId ? (await loadInstance(result.instanceId))?.code : undefined;
    toast.success(code ? `Đã đổi sang hồ sơ ${code}.` : 'Đã đổi quy trình.');
  };

  /**
   * Gửi (lại) yêu cầu mở hồ sơ cho công việc "Theo quy trình".
   *
   * Workspace chỉ ghi yêu cầu và phát sự kiện; Quy trình tự kiểm quyền, mở hồ
   * sơ `EVN-CV013-…` rồi báo về. Không gọi sang API của Quy trình.
   */
  const startProcedure = async (item: WorkItem, definitionId: string) => {
    try {
      await api.requestWorkItemProcedure(item.id, definitionId);
    } catch (cause) {
      setError(`Không gửi được yêu cầu mở quy trình cho ${item.code}: ${message(cause, 'lỗi không rõ')}.`);
    } finally {
      if (openId) await refreshDetail(openId);
    }
  };


  /**
   * Tab Liên quan ẩn khi chắc chắn vô ích: công ty không dùng module nào cung cấp hồ sơ gắn được VÀ dự án không còn
   * liên kết cũ nào (liên kết tới module đã thu hồi vẫn phải xem được).
   */
  const relatedHidden = relatedKinds.loaded && relatedKinds.kinds.length === 0 && relatedCount === 0;

  /**
   * Tab Tài chính chỉ có mặt khi server đã gửi số liệu xuống.
   *
   * Dựa vào sự có mặt của `project.finance` thay vì tự suy từ vai trò: server
   * là nơi quyết định, và với `member` hay `viewer` trường đó vắng hẳn khỏi
   * payload. Tab bị gỡ khỏi thanh — không làm mờ, không để một tab trống.
   */
  const visibleTabs = useMemo(
    () =>
      TABS.filter(
        (entry) =>
          (entry.id !== 'finance' || Boolean(detail?.project.finance)) &&
          (entry.id !== 'related' || !relatedHidden),
      ),
    [detail, relatedHidden],
  );

  // Đang đứng ở tab Tài chính mà chuyển sang dự án không được xem tài chính
  // thì lùi về Tổng quan, thay vì để một vùng nội dung trống.
  useEffect(() => {
    if (tab === 'finance' && detail && !detail.project.finance) setTab('work-items');
  }, [tab, detail]);

  useEffect(() => {
    if (tab === 'related' && relatedHidden) setTab('work-items');
  }, [tab, relatedHidden]);

  // Chi tiết dự án vừa tải: áp việc và tab ghi trên đường dẫn (tải lại trang,
  // Back sang dự án khác, link được chia sẻ).
  useEffect(() => {
    if (!detail || detail.project.id !== openId || restoredFor.current === openId) return;
    restoredFor.current = openId;
    const { item, tab: urlTab } = readUrlNode();
    if (item && detail.items.some((entry) => entry.id === item)) {
      setSelected({ kind: 'work-item', id: item });
    }
    setTab(urlTab);
  }, [detail, openId]);

  // Mọi thay đổi khác (đổi tab, đóng hộp, thông báo mở việc) chỉ thay đường
  // dẫn hiện tại, không thêm mục lịch sử.
  useEffect(() => {
    if (!openId || restoredFor.current !== openId) return;
    writeUrl(selected.kind === 'work-item' ? selected.id : undefined, tab);
  }, [selected, tab, openId, writeUrl]);

  // Node đang chọn có thể biến mất sau khi tải lại (bị xoá, hoặc bộ lọc đổi).
  // Không lùi về gốc thì các tab sẽ hiển thị dữ liệu của một node không còn.
  useEffect(() => {
    if (selected.kind === 'work-item' && detail && !selectedItem) {
      setSelected({ kind: 'project' });
    }
  }, [selected, detail, selectedItem]);

  // Quyền theo vai trò do tenant cấu hình (xem `projectAccess`). `myRole` rỗng chỉ xảy ra với quản trị viên tenant: người
  // không phải thành viên và không phải quản trị đã nhận 403 ngay ở lời gọi chi tiết. Dự án đã lưu trữ chỉ xem: không còn
  // quyền ghi nào, nên mọi nút chức năng bên dưới tự ẩn; việc duy nhất còn lại là "Mở lưu trữ", dành cho người có quyền
  // đổi trạng thái dự án.
  const grantedPermissions = useMemo(
    () => grantedProjectPermissions(detail?.project.myPermissions, detail?.project.myRole),
    [detail?.project.myPermissions, detail?.project.myRole],
  );
  const {
    archived,
    canUnarchive,
    canWrite,
    canManage,
    canCancelItem,
    canDeleteItem,
    canChangeStatus: canChangeProjectStatus,
    canManageMembers,
    canOwn,
    canCancel: serverCanCancel,
  } = projectAccess(detail?.project, grantedPermissions);
  // Huỷ / xoá dự án: cờ do server tính; server cũ chưa trả thì kết hợp thẩm quyền chủ nhiệm với quyền huỷ dự án của tenant.
  const canCancelProject = serverCanCancel ?? (canOwn && canCancelProjects);
  // Xoá hẳn công việc trong dự án do VAI trong dự án quyết định (`work_item.delete`: mặc định chủ nhiệm, tenant bật thêm cho
  // vai khác như Quản lý) — không cần cờ riêng ở cấp tenant, và quản trị tenant không đi tắt nếu không giữ vai đó.
  // Nhóm báo cáo: chủ nhiệm, vai có quyền cập nhật toàn bộ dự án (mặc định quản lý) và quản trị đổi được, kể cả dự án đã
  // lưu trữ. Thành viên thường và người xem không đổi (server kiểm lại).
  const canChangeReportGroup = Boolean(detail) && grantedPermissions.has('project.update_all');

  /**
   * Kéo tiến độ của hồ sơ quy trình về công việc, mỗi lần mở công việc đó.
   *
   * Module Quy trình không bắn sự kiện sang đây, nên Workspace phải tự hỏi —
   * bằng **chính phiên của người đang xem**, đúng như mọi lời gọi liên module
   * khác trong mã nguồn này. Ghi đè chỉ áp cho **việc lá**: việc có con lấy
   * tiến độ bằng cách cuộn từ con lên, hai nguồn ghi vào một chỗ sẽ đá nhau.
   */
  useEffect(() => {
    if (!selectedItem || !procedureRef) {
      setProcedureView(undefined);
      return;
    }
    let alive = true;
    void loadInstance(procedureRef.externalId).then(async (instance) => {
      if (!alive || !instance) return;
      setProcedureView(instance);
      const hasChildren = (detail?.items ?? []).some((item) => item.parentId === selectedItem.id);
      if (hasChildren || !canWrite) return;
      // Cài đặt "Công việc gắn quy trình" của tenant quyết định có ghi không (bản nhớ dùng chung với các nút Quy trình).
      const pullSettings = await loadProcedureLinkSettings();
      if (!alive) return;
      const nextProgress = procedureProgressToWrite(selectedItem, instance.progressPercent, pullSettings);
      if (nextProgress === undefined) return;
      try {
        await api.updateWorkItem(selectedItem.id, {
          progressPercent: nextProgress,
        });
        if (openId) await refreshDetail(openId);
      } catch {
        // Không ghi được thì thôi: số của hồ sơ vẫn hiện ngay cạnh nút Quy
        // trình, người dùng không mất thông tin.
      }
    });
    return () => {
      alive = false;
    };
  }, [selectedItem, procedureRef, detail, canWrite, openId, refreshDetail]);
  /** Quyền nhắn tin (dự án lưu trữ theo Cấu hình chung) — xem `useProjectChatWrite`. */
  const { canWrite: chatCanWrite, readOnlyNote: chatReadOnlyNote } = useProjectChatWrite({
    archived,
    canWrite,
    granted: grantedPermissions,
  });

  /**
   * Tin chưa đọc của CHÍNH luồng chat cấp dự án. Nút Trao đổi ở đầu trang mở đúng luồng này, nên số trên
   * nút phải mất khi mở nó; tin chưa đọc ở các công việc bên dưới đã có chấm đỏ riêng trên cây node.
   */
  const projectChatUnread = (openId ? unread?.byNode[openId] : undefined) ?? 0;
  /** Tin chưa đọc của node đang chọn, để đánh số lên nút Trao đổi. */
  const nodeUnread =
    selected.kind === 'project' ? projectChatUnread : (unread?.rolledUp[selected.id] ?? 0);

  /* --------------------------------------------------- Menu chuột phải */

  /** Dự án đã lưu trữ chỉ xem: menu chỉ còn mở trao đổi và tải lại, các lệnh ghi bị ẩn hẳn. */
  const actionsFor = (node: SelectedNode): ContextAction[] => {
    const all = allActionsFor(node);
    // Nhân bản dự án đọc từ dự án lưu trữ rồi tạo dự án MỚI nên vẫn dùng được; các lệnh ghi lên dự án này thì ẩn.
    return archived
      ? all.filter((action) => action.id === 'open-chat' || action.id === 'refresh' || action.id === 'clone-project')
      : all;
  };

  const allActionsFor = (node: SelectedNode): ContextAction[] => {
    if (node.kind === 'project') {
      return [
        { id: 'add-root-item', label: 'Thêm công việc cấp gốc', disabled: !canWrite },
        { id: 'edit-project', label: 'Sửa thông tin dự án', disabled: !canManage },
        { id: 'clone-project', label: 'Nhân bản dự án…' },
        { id: 'open-chat', label: 'Mở trao đổi', separatorBefore: true },
        { id: 'refresh', label: 'Tải lại' },
        ...projectLifecycleActions(canCancelProject, detail?.project.status),
      ];
    }

    const item = detail?.items.find((candidate) => candidate.id === node.id);
    const atMaxDepth = (item?.depth ?? 0) >= 9;
    return [
      {
        id: 'add-child',
        label: 'Thêm công việc con',
        // Cây tối đa 10 cấp; cấp 9 là sâu nhất nên không còn chỗ cho con.
        disabled: !canWrite || atMaxDepth || Boolean(item?.reversal),
      },
      { id: 'add-sibling', label: 'Thêm công việc ngang cấp', disabled: !canWrite },
      // Việc đã huỷ (kể cả huỷ hiệu lực) không nhân bản được: ẩn hẳn.
      ...(item && canCloneWorkItem(item)
        ? [{ id: 'clone-item', label: 'Nhân bản công việc…', disabled: !canWrite }]
        : []),
      {
        id: 'edit-item',
        label: 'Sửa công việc',
        disabled: !canWrite || Boolean(item?.reversal),
        separatorBefore: true,
      },
      { id: 'move-to', label: 'Di chuyển…', disabled: !canManage },
      { id: 'move-to-root', label: 'Đưa lên cấp gốc', disabled: !canManage || !item?.parentId },
      ...(item && pendingProcedure.has(item.id)
        ? [
            {
              id: 'retry-procedure',
              label: 'Thử mở lại quy trình',
              disabled: !canWrite,
              separatorBefore: true,
            },
          ]
        : []),
      { id: 'open-chat', label: 'Mở trao đổi', separatorBefore: true },
      { id: 'refresh', label: 'Tải lại' },
      {
        id: 'cancel-item',
        label: 'Huỷ công việc',
        danger: true,
        // Chỉ khi luật chuyển trạng thái cho phép: việc đã xong không huỷ được
        // (server từ chối) — việc xong mà sai thì dùng "Huỷ hiệu lực".
        disabled:
          !canWrite ||
          !canCancelItem ||
          !item ||
          !WORK_ITEM_STATUS_TRANSITIONS[item.status].includes('cancelled'),
        separatorBefore: true,
      },
      {
        // Xoá hẳn (cả nhánh con) — không hoàn tác, nên chỉ vai có quyền "Có
        // thể xoá công việc" (mặc định chủ nhiệm); quản trị tenant cũng phải giữ
        // vai đó. Khác "Huỷ công việc" ở trên (đổi trạng thái, mở lại được).
        id: 'delete-item',
        label: 'Xoá công việc',
        danger: true,
        disabled: !canDeleteItem || !item,
      },
      // Việc đã hoàn thành không mở lại; chủ nhiệm hoặc quản trị huỷ hiệu lực.
      ...(canReverseWorkItems && item?.status === 'done' && canOwn
        ? [{ id: 'reverse-item', label: 'Huỷ hiệu lực…', danger: true }]
        : []),
      ...(item?.reversal &&
      canWrite &&
      !(detail?.items ?? []).some(
        (candidate) => candidate.adjustmentOfId === item.id && candidate.status !== 'cancelled',
      )
        ? [{ id: 'adjust-item', label: 'Lập công việc điều chỉnh' }]
        : []),
    ];
  };

  const run = async (operation: () => Promise<unknown>, fallback: string): Promise<void> => {
    await attempt(operation, fallback);
  };

  /** Như `run`, kèm kết quả: thao tác thành công hay không. */
  const attempt = async (
    operation: () => Promise<unknown>,
    fallback: string,
    /** Báo lỗi bằng toast thay vì banner đầu trang (banner đẩy cả trang xuống). */
    errorAsToast = false,
  ): Promise<boolean> => {
    try {
      await operation();
      if (openId) await refreshDetail(openId);
      await refreshList();
      onProjectsChanged?.();
      setError(undefined);
      return true;
    } catch (cause) {
      if (errorAsToast) toast.error(message(cause, fallback));
      else setError(message(cause, fallback));
      return false;
    }
  };

  /**
   * Đổi trạng thái công việc (Bắt đầu, Hoàn tác, Hoàn thành, Vướng mắc, Huỷ) kèm các hộp xác nhận — dùng chung với khung
   * xem nhanh dự án ở trang danh sách (xem `useWorkItemStatusActions`).
   */
  const statusActions = useWorkItemStatusActions({
    items: detail?.items ?? [],
    canCancel: canCancelItem,
    reload: async () => {
      if (openId) await refreshDetail(openId);
    },
    onTotalsChanged: async () => {
      await refreshList();
      onProjectsChanged?.();
      setError(undefined);
    },
    onError: setError,
  });
  const { changeStatusWithToast, promptBlockedReason, changeStatus: changeItemStatus } = statusActions;

  /** Quyền của người xem, cho các chip sửa nhanh (trạng thái, ưu tiên) ngay trên bảng công việc. */
  const itemAccess = useMemo<QuickItemAccess>(
    () => ({ me, canWrite, canManage, canCancel: canCancelItem, archived }),
    [me, canWrite, canManage, canCancelItem, archived],
  );
  /** Sửa nhanh một trường của công việc (vd. mức ưu tiên) rồi tải lại chi tiết dự án; lỗi báo bằng thông báo. */
  const patchWorkItem = useCallback<PatchItem>(
    async (item, body, fallback) => {
      try {
        await api.updateWorkItem(item.id, body);
        if (openId) await refreshDetail(openId);
      } catch (cause) {
        toast.error((cause as { message?: string })?.message ?? fallback);
      }
    },
    [openId, refreshDetail],
  );

  /**
   * Nút nhanh trên đầu trang công việc cho người thực hiện (phụ trách hoặc cùng làm): bắt đầu khi chưa
   * làm, hoàn thành khi đang làm / chờ duyệt. Việc đã huỷ hiệu lực hay không phải của mình thì không hiện.
   */
  const quickActionFor = (item: WorkItem) =>
    workItemQuickAction(item, { userId: me, archived, canWrite, canManage }, statusActions);

  const onAction = (actionId: string, node: SelectedNode) => {
    const item =
      node.kind === 'work-item'
        ? detail?.items.find((candidate) => candidate.id === node.id)
        : undefined;

    switch (actionId) {
      case 'refresh':
        if (openId) void refreshDetail(openId);
        return;
      case 'open-chat':
        // Công việc: mở hộp chi tiết ở tab Trao đổi; dự án: ngăn kéo như cũ.
        if (node.kind === 'work-item') {
          setSelected(node);
          setItemTabRequest({ itemId: node.id, tab: 'chat' });
        } else {
          setSelected({ kind: 'project' });
          setChatOpen(true);
        }
        return;
      case 'retry-procedure': {
        if (!item) return;
        // Bị từ chối vì đổi vai S hay quy trình chưa công bố… thì hỏi lại để
        // người dùng chọn quy trình khác; chưa từng gửi cũng hỏi.
        const remembered =
          pendingProcedure.get(item.id)?.status === 'pending'
            ? detail?.procedureRequests.find((request) => request.workItemId === item.id)?.definitionId
            : undefined;
        if (remembered) void startProcedure(item, remembered);
        else setRetryFor(item);
        return;
      }
      case 'add-root-item':
        setItemForm({ open: true });
        return;
      case 'add-child':
        setItemForm({ open: true, parent: item });
        return;
      case 'add-sibling':
        setItemForm({
          open: true,
          parent: item?.parentId
            ? detail?.items.find((candidate) => candidate.id === item.parentId)
            : undefined,
        });
        return;
      case 'edit-project':
        setProjectForm({ open: true, edit: detail?.project });
        return;
      case 'clone-project':
        if (detail) setCloningProject(detail.project);
        return;
      case 'clone-item':
        if (item) setCloningItem(item);
        return;
      case 'edit-item':
        setItemForm({ open: true, edit: item });
        return;
      case 'start':
        if (item) void changeStatusWithToast(item, 'in_progress', 'Không đổi được trạng thái.');
        return;
      case 'complete':
        // Hỏi xác nhận (và điều kiện hoàn thành nếu có) — xem CompleteWorkItemDialog.
        if (item) statusActions.requestComplete(item);
        return;
      case 'cancel-item':
        // Hỏi lại kèm lý do — xem CancelWorkItemDialog.
        if (item) statusActions.requestCancel(item);
        return;
      case 'delete-item':
        // Xoá hẳn: hỏi lại trước — xem DeleteWorkItemDialog.
        if (item) setDeletingItem(item);
        return;
      case 'reverse-item':
        if (item) setReversingItem(item);
        return;
      case 'adjust-item':
        if (item) setItemForm({ open: true, adjustmentOf: item });
        return;
      case 'move-to':
        if (item) setMoving(item);
        return;
      case 'move-to-root':
        if (item) void run(() => api.moveWorkItem(item.id, { parentId: null }), 'Không di chuyển được công việc.');
        return;
      case 'cancel-project':
        // Hỏi lại trước khi huỷ — xem CancelProjectDialog.
        if (detail) setCancelling(detail.project);
        return;
      case 'delete-project':
        // Lý do + gõ mã dự án + điều kiện chặn — xem DeleteProjectDialog.
        if (detail) setDeletingProject(detail.project);
        return;
      default:
        return;
    }
  };

  /* ------------------------------------------------------------ Render */

  // Các hàm truyền cho bảng công việc phải ổn định giữa các lần vẽ: `TabWork` được bọc
  // `memo`, nên chỉ khi chúng ổn định thì bật/tắt ngăn Trao đổi mới không vẽ lại cả
  // bảng 600+ dòng (từng gây giật ~150–400ms mỗi lần bấm nút Trao đổi).
  const openItem = useCallback((item: WorkItem) => goToItem(item.id), [goToItem]);
  const openItemForm = useCallback(() => setItemForm({ open: true }), []);
  const openItemMenu = useCallback(
    (item: WorkItem, at: { x: number; y: number }) =>
      setMenu({ ...at, node: { kind: 'work-item', id: item.id } }),
    [],
  );
  const openProjectId = detail?.project.id;
  /**
   * Cập nhật tiến độ một việc (`null`: về tự động) qua luồng báo cáo tiến độ: dưới 100% lưu ngay, 100% mở hộp báo cáo,
   * server đổi trạng thái theo con số. Nạp lại chi tiết dự án sau đó để số và trạng thái trên màn khớp.
   */
  const reloadAfterProgress = useCallback(async () => {
    if (openProjectId) await refreshDetail(openProjectId);
  }, [openProjectId, refreshDetail]);
  const {
    setProgress: setItemProgress,
    reportQuantity,
    dialog: progressDialog,
  } = useProgressReport(reloadAfterProgress);
  /** Con số nhỏ cạnh tên tab, như bản thiết kế: số công việc, số tài liệu. */
  const tabCount = (id: TabId) =>
    id === 'work-items'
      ? detail?.items.length
      : id === 'documents'
        ? projectDocuments.length
        : id === 'related'
          ? relatedCount
          : undefined;

  return (
    <div className={styles.projectPage}>
      {/* Trao đổi và "⋯" của dự án nằm ở đầu trang, cạnh breadcrumb. */}
      {actionsSlot && detail
        ? createPortal(
            <>
              {/* Tạm ẩn nút Trao đổi: chat chung của dự án đã nằm ở cột phải của tab "Theo thời gian".
              <button
                type="button"
                className={styles.buttonGhost}
                aria-label={
                  projectChatUnread > 0
                    ? `Trao đổi, ${projectChatUnread} tin chưa đọc`
                    : 'Trao đổi'
                }
                onClick={() => {
                  setSelected({ kind: 'project' });
                  setChatOpen(true);
                }}
              >
                <MessageSquare size={15} /> Trao đổi
                {projectChatUnread > 0 ? (
                  <span className={styles.countBadge}>{projectChatUnread}</span>
                ) : null}
              </button>
              */}
              <Tooltip content="Thao tác với dự án">
                <button
                  type="button"
                  className={styles.buttonGhost}
                  aria-label="Thao tác với dự án"
                  onClick={(event) => {
                    const box = event.currentTarget.getBoundingClientRect();
                    setMenu({ x: box.right - 220, y: box.bottom + 4, node: { kind: 'project' } });
                  }}
                >
                  <MoreHorizontal size={15} />
                </button>
              </Tooltip>
            </>,
            actionsSlot,
          )
        : null}

      {menu && detail ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          actions={actionsFor(menu.node)}
          onClose={() => setMenu(undefined)}
          onPick={(actionId) => {
            const { node } = menu;
            setMenu(undefined);
            onAction(actionId, node);
          }}
        />
      ) : null}

      <ErrorToast message={error} />

      {listLoaded && !openId ? (
        <div className={styles.emptyState}>
          <p>Chưa có dự án nào trong phạm vi của bạn.</p>
          <button
            type="button"
            className={styles.buttonPrimary}
            onClick={() => setProjectForm({ open: true })}
          >
            <Plus size={14} /> Tạo dự án mới
          </button>
        </div>
      ) : null}

      {openId && !detail && loading ? <p className={styles.muted}>Đang tải dự án…</p> : null}

      {detail ? (
        <>
          <ProjectHeader
            project={detail.project}
            members={detail.members}
            documentCount={projectDocuments.length}
            onOpenMembers={() => setMembersOpen(true)}
            canChangeStatus={canChangeProjectStatus}
            canChangeReportGroup={canChangeReportGroup}
            onChangeReportGroup={async (reportGroupId) => {
              await attempt(
                () => api.setProjectReportGroup(detail.project.id, { reportGroupId }),
                'Không đổi được nhóm báo cáo.',
                true,
              );
            }}
            viewSwitch={viewSwitch}
            onChangeStatus={async (status) => {
              const changed = await attempt(
                () => api.updateProject(detail.project.id, { status }),
                'Không đổi được trạng thái dự án.',
                true,
              );
              if (changed) {
                toast.success(
                  `Dự án ${detail.project.name} đã chuyển sang trạng thái ${PROJECT_STATUS_LABELS[status]}.`,
                );
              }
            }}
          />

          {archived ? (
            <div className={styles.archivedBanner} role="status">
              <span className={styles.archivedBannerText}>
                <strong>Dự án đã lưu trữ, chỉ xem.</strong>{' '}
                {canUnarchive
                  ? 'Mở lưu trữ để chỉnh sửa công việc, tài liệu và lịch của dự án.'
                  : 'Cần người có quyền đổi trạng thái dự án mở lưu trữ trước khi chỉnh sửa.'}
              </span>
              {canUnarchive ? (
                <Confirm
                  title="Bạn có chắc chắn muốn mở lưu trữ dự án này?"
                  description={'Dự án về lại danh sách đang làm và chỉnh sửa được. Dự án đang "Hoàn thành" về "Đang chạy" hoặc giữ nguyên trạng thái, theo Cấu hình chung.'}
                  okText="Mở lưu trữ"
                  onConfirm={() =>
                    run(() => api.unarchiveProject(detail.project.id), 'Không mở được lưu trữ dự án.')
                  }
                >
                  <button type="button" className={styles.buttonGhost}>
                    <ArchiveRestore size={14} aria-hidden="true" /> Mở lưu trữ
                  </button>
                </Confirm>
              ) : null}
            </div>
          ) : null}

          {area === 'customers' ? (
            <div ref={areaPane} className={styles.areaPane}>
              {areaContent}
            </div>
          ) : (
            <>
              <div className={styles.tabRow}>
              <div className={styles.tabBar} role="tablist" aria-label="Mục của dự án">
                {visibleTabs.map((entry) => {
                  const count = tabCount(entry.id);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      role="tab"
                      aria-selected={tab === entry.id}
                      className={tab === entry.id ? styles.tabActive : styles.tab}
                      onClick={() => setTab(entry.id)}
                    >
                      {entry.label}
                      {count ? <span className={styles.tabCount}>{count}</span> : null}
                    </button>
                  );
                })}
              </div>
                <button
                  type="button"
                  className={tab === CHATS_TAB ? styles.tabSideActive : styles.tabSide}
                  aria-pressed={tab === CHATS_TAB}
                  onClick={() => setTab(CHATS_TAB)}
                >
                  <MessageSquare size={16} aria-hidden />
                  Trao đổi công việc
                </button>
              {/* Công tắc cách xem và thanh lọc của Trao đổi nằm ngay trên hàng tab, không tốn thêm hàng. */}
              {tab === CHATS_TAB ? <div ref={setChatToolsSlot} className={styles.tabRowTools} /> : null}
              </div>

              {tab === 'work-items' ? (
                <TabWork
                  projectId={detail.project.id}
                  items={detail.items}
                  dependencies={detail.dependencies}
                  externalRefs={detail.externalRefs}
                  pendingProcedure={pendingProcedure}
                  unread={unread?.rolledUp}
                  canWrite={canWrite}
                  currentUserId={me}
                  onOpen={openItem}
                  onAddRoot={openItemForm}
                  onMenu={openItemMenu}
                  onChangeStatus={changeItemStatus}
                  access={itemAccess}
                  onPatchItem={patchWorkItem}
                  onSetProgress={setItemProgress}
                  onReportQuantity={reportQuantity}
                />
              ) : null}
              {tab === 'calendar' ? (
                <TabCalendar
                  projectId={detail.project.id}
                  items={detail.items}
                  canWrite={canWrite}
                  reloadToken={calendarToken}
                  onCreate={(date) => setEventForm({ open: true, date })}
                  onOpenEvent={(occurrence) => {
                    // Lịch công tác dựng từ đơn ở HRM: chỉ xem, bấm vào mở hộp chi tiết đơn thay vì hộp sửa sự kiện.
                    if (occurrence.businessTrip) {
                      setTripView(occurrence);
                      return;
                    }
                    setEventForm({ open: true, occurrence });
                  }}
                  onOpenWorkItem={goToItem}
                />
              ) : null}
              {tab === 'documents' ? (
                <DocumentPanel
                  projectId={detail.project.id}
                  canWrite={canWrite && canWriteDocuments}
                  canDelete={canDelete && !archived}
                  currentUserId={me}
                  compact
                  workItems={detail.items}
                />
              ) : null}
              {tab === 'finance' && detail.project.finance ? (
                <TabFinance
                  projectId={detail.project.id}
                  initial={detail.project.finance}
                  onChanged={() => void refreshDetail(detail.project.id)}
                />
              ) : null}
              {tab === 'requests' ? (
                <TabRequests
                  canReverseWorkItems={canReverseWorkItems && !archived}
                  projectId={detail.project.id}
                  projectCode={detail.project.code}
                  currentUserId={me}
                />
              ) : null}
              {tab === 'related' ? (
                <TabRelated
                  key={detail.project.id}
                  projectId={detail.project.id}
                  items={detail.items}
                  kinds={relatedKinds.kinds}
                  onCount={setRelatedCount}
                  reloadToken={relatedToken}
                />
              ) : null}
              {tab === 'activity' ? (
                <TabActivity
                  entries={detail.activity}
                  items={detail.items}
                  onOpen={openItem}
                  created={{ by: detail.project.createdBy, at: detail.project.createdAt }}
                />
              ) : null}
              {tab === CHATS_TAB ? (
                <TabChats
                  projectId={detail.project.id}
                  items={detail.items}
                  members={detail.members}
                  documents={projectDocuments}
                  folders={projectFolders}
                  canUpload={!archived}
                  onDocumentUploaded={() => setCalendarToken((token) => token + 1)}
                  onOpen={openItem}
                  currentUserId={me}
                  toolbarSlot={chatToolsSlot}
                />
              ) : null}
            </>
          )}
        </>
      ) : null}

      {detail && selectedItem ? (
        <WorkItemDialog
          item={selectedItem}
          // Đường dẫn bấm được (dự án › nhóm › việc) đã nằm ngay dưới, trong
          // khối đầu công việc; dải đầu chỉ cần nói đây là hộp nào.
          heading={`Chi tiết công việc · ${selectedItem.code}`}
          escapeBlocked={chatOpen || Boolean(menu)}
          onClose={closeItem}
          back={(() => {
            const from = itemHistoryState()?.from;
            const previous = from ? detail.items.find((item) => item.id === from) : undefined;
            return previous
              ? { label: previous.code, onBack: () => window.history.back() }
              : undefined;
          })()}
          aside={
            <section className={styles.panel}>
              <h3>Lịch sử hoạt động</h3>
              <TabActivity
                entries={detail.activity}
                items={detail.items}
                selected={selectedItem}
                onOpen={openItem}
              />
            </section>
          }
        >
          {/* Khối đầu co lại và tự cuộn khi màn thấp, để thẻ tab (Trao đổi...) bên dưới luôn vừa khung hộp. */}
          <div className={styles.itemDialogTop}>
            <NodeHeader
              project={detail.project}
              items={detail.items}
              selected={selectedItem}
              onSelect={(node) => (node.kind === 'work-item' ? goToItem(node.id) : closeItem())}
              // Việc đã huỷ hiệu lực là hồ sơ đóng: không sửa, không thêm con.
              canEdit={canWrite && !selectedItem.reversal}
              // Cây tối đa 10 cấp; cấp 9 là sâu nhất nên không còn chỗ cho con.
              canWrite={canWrite && selectedItem.depth < 9 && !selectedItem.reversal}
              procedureState={pendingProcedure.get(selectedItem.id)}
              onEdit={() => onAction('edit-item', selected)}
              onSetProgress={(next) => setItemProgress(selectedItem, next)}
              onReportQuantity={() => reportQuantity(selectedItem)}
              onAddChild={() => onAction('add-child', selected)}
              unread={nodeUnread}
              onMore={(at) => setMenu({ ...at, node: selected })}
              quickAction={quickActionFor(selectedItem)}
              startableProcedures={startableProcedures}
              procedureLink={
                procedureRef
                  ? {
                      code: procedureRef.externalCode ?? procedureView?.code ?? '',
                      launchUrl: procedureRef.launchUrl ?? PROCEDURE_LAUNCH_URL,
                      status: procedureView?.status,
                      progressPercent: procedureView?.progressPercent,
                      doneSteps: procedureView?.doneSteps,
                      totalSteps: procedureView?.totalSteps,
                    }
                  : undefined
              }
              onStartProcedure={async (definitionId) => {
                await startProcedure(selectedItem, definitionId);
              }}
              procedureDefinitionId={
                detail.procedureRequests.find((request) => request.workItemId === selectedItem.id)?.definitionId
              }
              procedureStartBlockReason={startProcedureGateReason(procedureLinkSettings, selectedItem.status)}
              procedureChangeBlockReason={
                changeProcedureGateReason(procedureLinkSettings, selectedItem.status) ??
                procedureChangeBlockReason(
                  procedureView && procedureView.id === procedureRef?.externalId ? procedureView : undefined,
                )
              }
              onChangeProcedure={(definitionId) => changeProcedure(selectedItem, definitionId)}
            />
            {selectedItem.status === 'blocked' && !selectedItem.reversal ? (
              <BlockedReasonNotice
                reason={selectedItem.blockedReason}
                onEdit={canWrite ? () => promptBlockedReason(selectedItem) : undefined}
              />
            ) : null}
            <ChildItems
              items={detail.items}
              parent={selectedItem}
              canAdd={canWrite && selectedItem.depth < 9 && !selectedItem.reversal}
              onOpen={openItem}
              onAdd={() => onAction('add-child', selected)}
            />
            {canShowChecklist(selectedItem, detail.items) ? (
              <ChecklistPanel
                item={selectedItem}
                canEdit={canEditChecklist({ item: selectedItem, userId: me, canWrite, canManage })}
                userId={me}
                onChanged={reloadAfterProgress}
              />
            ) : null}
          </div>
          <TabOverview
            // Mở việc khác thì tab phụ về mặc định.
            key={selectedItem.id}
            project={detail.project}
            items={detail.items}
            members={detail.members}
            selected={selectedItem}
            externalRefs={detail.externalRefs}
            externalDegraded={detail.externalDegraded}
            procedurePending={pendingProcedure.get(selectedItem.id)}
            canManageMembers={canManageMembers}
            onManageMembers={() => setMembersOpen(true)}
            canEditProgress={canWrite && !selectedItem.reversal}
            onReportQuantity={reportQuantity}
            dependencies={detail.dependencies}
            // Việc đã huỷ hiệu lực là hồ sơ đóng: không nối thêm phụ thuộc.
            canEditDependencies={canManage && !selectedItem.reversal}
            // Ném lỗi ra để khung Phụ thuộc tự hiện ngay dưới hàng nhập.
            onAddDependency={async (successorId, input) => {
              await api.addDependency(successorId, input);
              await refreshDetail(detail.project.id);
            }}
            onRemoveDependency={async (successorId, dependencyId) => {
              await api.removeDependency(successorId, dependencyId);
              await refreshDetail(detail.project.id);
            }}
            canUnlinkRefs={canWrite}
            onUnlinkRef={(workItemId, referenceId) =>
              run(() => api.unlinkWorkItem(workItemId, referenceId), 'Không gỡ được liên kết.')
            }
            // Các bước hồ sơ quy trình nằm trong mục "Hồ sơ liên kết" của tab Chi tiết.
            procedureSteps={
              procedureRef ? (
                <ProcedureStepsPanel
                  flat
                  kind="work-item"
                  id={selectedItem.id}
                  version={`${selectedItem.updatedAt}|${procedureView?.status ?? ''}|${procedureRef.externalId}`}
                />
              ) : null
            }
            // Tài liệu đã gắn vào công việc này, đặt thành một tab.
            renderDocuments={(onCount) => (
              <DocumentPanel
                projectId={detail.project.id}
                linkedTo={{ entityType: 'work_item', entityId: selectedItem.id }}
                canWrite={canWrite && canWriteDocuments}
                canDelete={canDelete && !archived}
                currentUserId={me}
                compact
                workItems={detail.items}
                onCount={onCount}
              />
            )}
            // Đối tượng liên quan của riêng công việc này, cạnh tab Tài liệu.
            renderRelated={
              relatedHidden
                ? undefined
                : (onCount) => (
                    <RelatedObjectsPanel
                      target={{ type: 'work_item', id: selectedItem.id }}
                      items={detail.items}
                      kinds={relatedKinds.kinds}
                      onCount={onCount}
                      reloadToken={relatedToken}
                    />
                  )
            }
            // Trao đổi của công việc: một tab riêng, chỉ dựng khi tab đang mở.
            chatUnread={unread?.byNode[selectedItem.id] ?? 0}
            tabRequest={itemTabRequest?.itemId === selectedItem.id ? itemTabRequest.tab : undefined}
            onTabRequestHandled={clearItemTabRequest}
            renderChat={() => (
              <ChatDrawer
                key={selectedItem.id}
                inline
                open
                entityType="work_item"
                entityId={selectedItem.id}
                title={`${selectedItem.code} · ${selectedItem.title}`}
                members={detail.members}
                canWrite={chatCanWrite}
                canUpload={!archived}
                readOnlyNote={chatReadOnlyNote}
                documents={projectDocuments}
                folders={projectFolders}
                projectId={openId}
                onDocumentUploaded={() => setCalendarToken((token) => token + 1)}
                currentUserId={me}
                focusMessageId={itemChatFocus?.itemId === selectedItem.id ? itemChatFocus.messageId : undefined}
                onClose={() => undefined}
                onChanged={() => {
                  if (!openId) return;
                  void refreshUnread();
                  invalidateChatFeed(openId, [selectedItem.id]);
                }}
              />
            )}
          />
        </WorkItemDialog>
      ) : null}

      {/* Trao đổi là ngăn kéo trượt từ cạnh phải, không chiếm một cột cố định. */}
      <ChatDrawer
        // Chỉ còn cho luồng chat cấp dự án; trao đổi của công việc nằm trong hộp chi tiết.
        open={chatOpen && Boolean(detail) && selected.kind === 'project'}
        entityType={(selected.kind === 'project' ? 'project' : 'work_item') as ChatEntityType}
        entityId={selected.kind === 'project' ? (detail?.project.id ?? '') : selected.id}
        title={
          selectedItem
            ? `${selectedItem.code} · ${selectedItem.title}`
            : detail
              ? `${detail.project.code} · ${detail.project.name}`
              : ''
        }
        members={detail?.members ?? []}
        canWrite={chatCanWrite}
        canUpload={!archived}
        readOnlyNote={chatReadOnlyNote}
        documents={projectDocuments}
        folders={projectFolders}
        projectId={openId}
        onDocumentUploaded={() => setCalendarToken((token) => token + 1)}
        currentUserId={me}
        focusMessageId={chatFocusMessageId}
        onClose={() => {
          setChatOpen(false);
          setChatFocusMessageId(undefined);
        }}
        onChanged={() => {
          if (!openId) return;
          void refreshUnread();
          // Tín hiệu realtime không gửi cho chính người nhắn, nên màn "Trao đổi công việc" phải được báo tại chỗ.
          invalidateChatFeed(openId, selected.kind === 'work-item' ? [selected.id] : []);
        }}
      />

      <ProjectForm
        open={projectForm.open}
        project={projectForm.edit}
        onClose={() => setProjectForm({ open: false })}
        onRelatedChanged={() => setRelatedToken((token) => token + 1)}
        // Người tạo tự thành chủ nhiệm, nên luôn được đặt giá trị hợp đồng.
        financeEnabled={projectForm.edit ? Boolean(detail?.project.finance) : true}
        onCreate={async (input: CreateProjectRequest, contractValue, members, relatedObjects, reportGroupId) => {
          const created = await api.createProject(input);
          const warning = initialTasksWarning(created);
          if (warning) setError(warning);
          // Số tiền, thành viên và đối tượng liên quan đi đường riêng; liên kết hỏng chỉ cảnh báo, dự án vẫn giữ.
          const warnings = await finishProjectCreate(created, { contractValue, members, relatedObjects, reportGroupId });
          for (const text of warnings) toast.warning(text);
          await refreshList();
          onProjectsChanged?.();
          openProject(created.id);
        }}
        onUpdate={async (input: UpdateProjectRequest, contractValue) => {
          if (!detail) return;
          await saveProjectEdit(detail.project.id, input, contractValue);
          await refreshDetail(detail.project.id);
          await refreshList();
          onProjectsChanged?.();
        }}
      />

      <WorkItemForm
        open={itemForm.open}
        item={itemForm.edit}
        parent={itemForm.parent}
        onRelatedChanged={() => setRelatedToken((token) => token + 1)}
        parentItem={
          itemForm.edit?.parentId ? (detail?.items ?? []).find((candidate) => candidate.id === itemForm.edit?.parentId) : undefined
        }
        parentOptions={parentCandidateOptions(detail?.items ?? [])}
        defaultParentId={itemForm.parent?.id}
        members={detail?.members ?? []}
        currentUserId={me}
        canAssignOthers={canManage}
        adjustmentOf={itemForm.adjustmentOf}
        onClose={() => setItemForm({ open: false })}
        onCreate={async (
          input: Omit<CreateWorkItemRequest, 'projectId'>,
          procedureDefinitionId?: string,
          addMemberUserIds?: string[],
        ) => {
          if (!detail) return;
          // Người ngoài dự án được thêm vào dự án trước; "Theo quy trình" gửi kèm quy trình — xem `createProjectWorkItem`.
          const created = await createProjectWorkItem(detail.project.id, input, procedureDefinitionId, addMemberUserIds);
          await refreshDetail(detail.project.id);
          return created;
        }}
        onUpdate={async (input: UpdateWorkItemRequest, addMemberUserIds?: string[]) => {
          if (!itemForm.edit || !detail) return;
          // Người phụ trách mới ngoài dự án: thêm vào dự án trước, như khi tạo công việc.
          await updateProjectWorkItem(detail.project.id, itemForm.edit.id, input, addMemberUserIds);
          await refreshDetail(detail.project.id);
        }}
      />

      <EventForm
        open={eventForm.open}
        occurrence={eventForm.occurrence}
        defaultDate={eventForm.date}
        currentUserId={me}
        // `myRole` rỗng chỉ xảy ra với quản trị viên tenant — xem `projectAccess`.
        isTenantAdmin={Boolean(detail) && !detail?.project.myRole}
        memberUserIds={detail?.members.map((member) => member.userId)}
        loadDetail={api.getEvent}
        onClose={() => setEventForm({ open: false })}
        onRespond={async (response) => {
          if (!eventForm.occurrence) return;
          await api.respondToEvent(eventForm.occurrence.eventId, { responseStatus: response });
          setCalendarToken((current) => current + 1);
        }}
        onCreate={async (input: Omit<CreateEventRequest, 'projectId'>) => {
          if (!detail) return [];
          // Đang đứng ở một công việc thì sự kiện mới gắn luôn vào việc đó,
          // để nó hiện trong lịch của nhánh đang xem.
          const result = await api.createEvent({
            ...input,
            projectId: detail.project.id,
            workItemId: input.workItemId ?? selectedItem?.id,
          });
          setCalendarToken((current) => current + 1);
          return [...result.warnings];
        }}
        onUpdate={async (input: UpdateEventRequest) => {
          if (!eventForm.occurrence) return [];
          const result = await api.updateEvent(eventForm.occurrence.eventId, input);
          setCalendarToken((current) => current + 1);
          return [...result.warnings];
        }}
        onCancelEvent={async (scope: RecurrenceScope, occurrenceDate?: string) => {
          if (!eventForm.occurrence) return;
          await api.cancelEvent(eventForm.occurrence.eventId, scope, occurrenceDate);
          setCalendarToken((current) => current + 1);
        }}
      />

      <MoveDialog
        item={moving}
        items={detail?.items ?? []}
        onClose={() => setMoving(undefined)}
        onMove={async (parentId, reopenParent) => {
          if (!moving) return;
          const reopened = reopenChainForMove(detail?.items ?? [], moving, parentId);
          // Lỗi ném ra để hộp thoại tự hiện.
          await api.moveWorkItem(moving.id, { parentId, reopenParent: reopenParent || undefined });
          if (reopened.length > 0) {
            toast.success(
              `Đã chuyển ${moving.code} và mở lại ${reopened.map((node) => node.code).join(', ')} về "Đang làm"; tiến độ được tính lại và người thực hiện đã được thông báo.`,
            );
          } else {
            toast.success(`Đã chuyển ${moving.code}.`);
          }
          if (openId) await refreshDetail(openId);
        }}
      />

      <BusinessTripDialog occurrence={tripView} onClose={() => setTripView(undefined)} />

      <MembersDialog
        open={membersOpen && Boolean(detail)}
        members={detail?.members ?? []}
        canTransferOwner={canOwn}
        onClose={() => setMembersOpen(false)}
        onSave={async (members) => {
          if (!detail) return;
          await api.setMembers(detail.project.id, { members });
          await refreshDetail(detail.project.id);
        }}
      />

      {/* Hoàn thành, Vướng mắc, Huỷ công việc — xem `useWorkItemStatusActions`. */}
      {statusActions.dialogs}
      {progressDialog}

      <DeleteWorkItemDialog
        item={deletingItem}
        descendants={
          deletingItem
            ? branchOf(detail?.items ?? [], deletingItem.id).size - 1
            : 0
        }
        onClose={() => setDeletingItem(undefined)}
        onConfirm={async (item) => {
          // Lỗi ném ra để hộp thoại tự hiện.
          await api.deleteWorkItem(item.id);
          // Đang đứng trong nhánh vừa xoá thì về lại chính dự án, kẻo trỏ vào
          // node không còn tồn tại.
          if (
            selected.kind === 'work-item' &&
            branchOf(detail?.items ?? [], item.id).has(selected.id)
          ) {
            setSelected({ kind: 'project' });
          }
          setDeletingItem(undefined);
          if (openId) await refreshDetail(openId);
          await refreshList();
          onProjectsChanged?.();
        }}
      />

      <ReverseWorkItemDialog
        item={reversingItem}
        dependents={
          reversingItem
            ? (detail?.dependencies ?? [])
                .filter(
                  (edge) => edge.predecessorId === reversingItem.id && edge.dependencyType === 'FS',
                )
                .flatMap(
                  (edge) =>
                    detail?.items.find(
                      (candidate) =>
                        candidate.id === edge.successorId && candidate.status !== 'cancelled',
                    ) ?? [],
                )
            : []
        }
        linkedInstanceCode={
          reversingItem
            ? (detail?.externalRefs ?? []).find(
                (ref) =>
                  ref.entityType === 'work_item' &&
                  ref.entityId === reversingItem.id &&
                  ref.moduleKey === 'procedure-engine',
              )?.externalCode
            : undefined
        }
        onClose={() => setReversingItem(undefined)}
        onConfirm={async (item, reason, createAdjustment) => {
          const linked = (detail?.externalRefs ?? []).some(
            (ref) =>
              ref.entityType === 'work_item' &&
              ref.entityId === item.id &&
              ref.moduleKey === 'procedure-engine',
          );
          const reversed = await api.reverseWorkItem(item.id, { reason, createAdjustment });
          setReversingItem(undefined);
          if (openId) await refreshDetail(openId);
          // Việc thủ công: mở ngay form điều chỉnh điền sẵn. Việc theo quy
          // trình: người giữ vai S nhận thông báo lập hồ sơ mới bên Quy trình.
          if (createAdjustment && !linked) setItemForm({ open: true, adjustmentOf: reversed });
        }}
      />

      <CloneProjectDialog
        project={cloningProject}
        onClose={() => setCloningProject(undefined)}
        onConfirm={async (project, body) => {
          const result = await api.cloneProject(project.id, body);
          setCloningProject(undefined);
          const summary = cloneProjectSummary(result);
          if (summary.warning) toast.warning(summary.text);
          else toast.success(summary.text);
          await refreshList();
          onProjectsChanged?.();
          openProject(result.project.id);
        }}
      />

      <CloneWorkItemDialog
        item={cloningItem}
        onClose={() => setCloningItem(undefined)}
        onConfirm={async (item, body) => {
          const result = await api.cloneWorkItem(item.id, body);
          setCloningItem(undefined);
          const summary = cloneItemSummary(result);
          if (summary.warning) toast.warning(summary.text);
          else toast.success(summary.text);
          if (openId) await refreshDetail(openId);
          await refreshList();
          onProjectsChanged?.();
          goToItem(result.item.id);
        }}
      />

      <CancelProjectDialog
        project={cancelling}
        onClose={() => setCancelling(undefined)}
        onConfirm={async (project) => {
          setCancelling(undefined);
          await run(() => api.cancelProject(project.id), 'Không huỷ được dự án.');
        }}
      />

      <DeleteProjectDialog
        project={deletingProject}
        loadCheck={api.getProjectDeleteCheck}
        onClose={() => setDeletingProject(undefined)}
        onConfirm={async (project, body) => {
          await api.deleteProject(project.id, body);
          setDeletingProject(undefined);
          toast.success(`Đã xoá dự án ${project.code}. Quản trị có thể khôi phục từ Thùng rác dự án.`);
          await refreshList();
          onProjectsChanged?.();
          // Dự án đã ẩn: không tải lại chi tiết (sẽ 404), về danh sách dự án.
          onProjectGone?.();
        }}
      />

      <ProcedureRetryDialog
        item={retryFor}
        onClose={() => setRetryFor(undefined)}
        onPick={async (definitionId) => {
          if (!retryFor) return;
          const target = retryFor;
          setRetryFor(undefined);
          await startProcedure(target, definitionId);
        }}
      />
    </div>
  );
}
