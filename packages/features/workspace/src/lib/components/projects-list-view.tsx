'use client';

import {
  type CreateProjectRequest,
  type CustomerSummary,
  type ProjectMember,
  type ProjectRole,
  type ProjectStatus,
  type ProjectSummary,
  type ProjectTypeOption,
  type Tag,
  type UpdateProjectRequest,
} from '@enterprise-platform/contracts-workspace';
import { Building2, ChevronDown, ChevronRight, Download, FolderInput, ListFilter, RefreshCw, Search, Tag as TagIcon, MoreHorizontal, TextWrap, Trash2, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { explicitTableStyle, useColumnOrder, useColumnWidths } from '../column-order';
import { ReorderableTh, ResetColumnLayoutButton } from './reorderable-th';
import {
  PROJECT_SEARCH_FIELDS,
  PROJECT_SEARCH_LABELS,
  PROJECT_SEARCH_MAX_LENGTH,
  projectSearchScore,
  type ProjectSearchField,
} from '../project-search.model';
import {
  DEFAULT_PROJECT_TAB_ID,
  countProjectTabs,
  filterByProjectTab,
  projectTabLabel,
  tabReady,
  viewerUnitIds,
  type ProjectTabContext,
} from '../project-list-tabs';
import {
  compareByColumn,
  compareNewestFirst,
  nextColumnSort,
  type ProjectColumnSort,
  type ProjectSortColumn,
} from '../project-column-sort';
import { NO_CREATED_RANGE, matchCreatedRange, type CreatedRange } from '../project-created-range';
import { ProjectCreatedRangeButton } from './project-created-range-button';
import { earliestStartDate, isProjectOverdue, nextEndDate } from '../project-dates';
import { finishProjectCreate } from '../related-objects-link';
import type { PendingRelatedObject } from '../related-objects.model';
import {
  clearReturnedProject,
  markProjectOpened,
  peekReturnedProject,
  readProjectListMemory,
  writeProjectListMemory,
} from '../project-list-memory';
import { initialTasksWarning } from '../project-created';
import type { ProjectListScope } from '../project-list-memory';
import { readProjectListCache, writeProjectListCache } from '../project-list-cache';
import {
  DEFAULT_PROJECT_EXPORT_KEYS,
  PROJECT_EXPORT_COLUMNS,
  buildProjectExportRows,
  needsMembers,
  projectExportFileName,
  selectedExportColumns,
  type ProjectExportLookups,
} from '../project-export';
import { downloadProjectReportXlsx, downloadProjectsXlsx } from '../project-export-xlsx';
import { buildProjectReportSheet, projectReportFileName } from '../project-report-export';
import { useProjectCellWrap } from '../project-cell-wrap';
import { mergeUpdated } from '../merge-updated';
import { toast } from '@enterprise-platform/shared-ui';
import * as api from '../workspace-api';
import { cloneProjectSummary } from '../clone-model';
import { formatVnd } from '../money';
import {
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_TONE,
  formatDate,
  formatDateTime,
  formatTimestampDate,
  projectStatusKeys,
} from '../workspace-labels';
import styles from '../workspace.module.scss';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { ErrorToast } from './error-toast';
import { Choice } from './choice';
import { ChipButton, ChipSelect, GroupCounts } from './inline-cells';
import { ProjectProgressBar } from './project-progress-bar';
import { CloneProjectDialog } from './clone-dialogs';
import { Dialog, Field } from './dialog';
import { ProjectForm } from './project-form';
import {
  ProjectFromContractDialog,
  readStoredProposalDraft,
  type StoredProposalDraft,
} from './project-from-contract-dialog';
import { ProjectCreateMenu } from './project-create-menu';
import { ContextMenu } from './project-tree';
import { TagPicker } from './tag-picker';
import { tagColor, useTags } from './use-tags';
import { ConfirmBox } from './confirm-box';
import { ProjectTrashDialog } from './project-trash-dialog';
import { Tooltip } from './tooltip';
import { ProjectTabBar } from './project-tab-bar';
import { ProjectTabsDialog } from './project-tabs-dialog';
import { useMyProjectLoad } from './use-my-project-load';
import { useProjectTabConfig } from './use-project-tab-config';
import { withDescendantUnits } from '../org-units';
import { useDirectory } from './use-directory';
import { useFillViewportHeight } from './use-fill-viewport';
import { ProjectQuickPanel } from './project-quick-panel';
import quickStyles from './project-quick-panel.module.scss';
import { useQuickProject } from './use-quick-project';
import { useKeepInViewport } from './use-keep-in-viewport';

const messageOf = (cause: unknown, fallback: string): string =>
  (cause as { message?: string })?.message ?? fallback;

/** Lời báo thành công theo trường vừa sửa ngay trên bảng; `code` là mã dự án để biết dòng nào. */
function savedProjectText(patch: UpdateProjectRequest, code?: string): string {
  const subject = code ? ` dự án ${code}` : ' dự án';
  if (patch.status !== undefined) return `Đã đổi trạng thái${subject} sang "${PROJECT_STATUS_LABELS[patch.status]}".`;
  if (patch.projectType !== undefined) return `Đã đổi nhóm${subject}.`;
  if (patch.customerId !== undefined) return `Đã cập nhật khách hàng${subject}.`;
  return `Đã lưu thay đổi${subject}.`;
}

/** Dấu "Vừa xem" ở dòng dự án vừa quay về còn hiện chừng này (ms). */
const RETURNED_MARK_MS = 8000;

/** Tên nhóm cho dự án chưa gắn nhóm. */
const UNCLASSIFIED = 'Chưa phân loại';

/** Khoá của "nhóm" duy nhất trong tab Tất cả (danh sách phẳng, không có hàng nhóm). */
const FLAT_GROUP = '';

/** Danh sách tab Tất cả tải đủ chưa quá chừng này (ms) thì xuất Excel dùng luôn, không tải lại. */
const EXPORT_REUSE_MS = 60_000;

/** Nhóm (hay danh sách phẳng) tới chừng này dòng thì dựng hết một lần. */
const ROW_RENDER_ALL = 300;
/** Nhóm lớn hơn: dựng chừng này dòng, cuộn tới cuối thì dựng thêm chừng ấy. Lọc, sắp xếp, chọn vẫn trên toàn bộ dữ liệu. */
const ROW_BATCH = 200;

/**
 * Danh sách luôn tải đủ mọi dự án người dùng thấy được (đang làm lẫn lưu trữ) rồi lọc theo tab ở trình duyệt, để số dự án
 * của mọi tab (kể cả tab đang không xem) tính đúng từ cùng một dữ liệu mà không gọi thêm API đếm.
 */
const DATA_SCOPE: ProjectListScope = 'all';

/** Dự án đã đóng hoặc huỷ thì không còn đóng hồ sơ được nữa. */
const CLOSED_PROJECT_STATUSES: readonly ProjectStatus[] = ['completed', 'cancelled'];


/** Số dự án đã lưu trữ trong danh sách, ghi kèm bản lưu tạm. */
const archivedCountOf = (items: readonly ProjectSummary[]) => items.filter((project) => project.archivedAt).length;

/** Cột bấm tiêu đề để sắp xếp được (ô chọn và nút "⋯" thì không). */
const SORTABLE_COLUMNS: ReadonlySet<string> = new Set([
  'project',
  'customer',
  'tags',
  'status',
  'startDate',
  'endDate',
  'progress',
  'createdAt',
]);

/** Các cột của bảng, theo thứ tự mặc định. */
type ProjectColumn =
  | 'select'
  | 'index'
  | 'project'
  | 'group'
  | 'customer'
  | 'contractValue'
  | 'tags'
  | 'status'
  | 'startDate'
  | 'endDate'
  | 'progress'
  | 'createdAt'
  | 'actions';

const PROJECT_COLUMNS: readonly ProjectColumn[] = [
  'select',
  'index',
  'project',
  'group',
  'customer',
  'contractValue',
  'tags',
  'status',
  'startDate',
  'endDate',
  'progress',
  'createdAt',
  'actions',
];

/** Ô chọn và cột tên dự án luôn đứng đầu, không kéo được. */
const PROJECT_PINNED: readonly ProjectColumn[] = ['select', 'index', 'project'];

/**
 * Bề rộng mặc định của các cột cố định (khớp `.projectsCol*` trong workspace.module.scss). Cột "Dự án" không có bề rộng: bảng bố
 * cục cố định nên nó nhận phần còn lại; vì vậy bề ngang tối thiểu của bảng phải bằng tổng các cột ĐANG HIỆN cộng chỗ cho tên dự án.
 * Trước đây đặt cứng 1380px: khi tìm kiếm (thêm cột "Nhóm dự án") hay có cột giá trị hợp đồng, tổng các cột cố định vượt 1380px,
 * màn hẹp (MacBook) thì cột "Dự án" còn 0px, tên dự án tràn đè sang các cột bên cạnh.
 */
const PROJECT_FIXED_COL_WIDTH: Partial<Record<ProjectColumn, number>> = {
  select: 40,
  index: 52,
  group: 156,
  customer: 164,
  contractValue: 168,
  tags: 180,
  status: 164,
  startDate: 112,
  endDate: 112,
  progress: 140,
  createdAt: 112,
  actions: 44,
};

/** Chỗ tối thiểu cho tên dự án (bảng rộng hơn khung thì khung cuộn ngang). */
export const PROJECT_NAME_MIN_WIDTH = 280;
/** Cột "Dự án" đã kéo độ rộng không hẹp hơn mức này. */
const PROJECT_NAME_FLOOR = 200;

/** Bề ngang tối thiểu của bảng theo các cột đang hiện. */
export function projectsTableMinWidth(order: readonly string[]): number {
  return order.reduce((sum, id) => sum + (PROJECT_FIXED_COL_WIDTH[id as ProjectColumn] ?? 0), 0) + PROJECT_NAME_MIN_WIDTH;
}

/**
 * Độ rộng cột đã kéo (lưu theo trình duyệt): cột "Dự án" không nhỏ hơn mức đọc được. Bản lưu cũ có thể đã chụp cột này lúc nó bị
 * ép còn vài chục px (lỗi ở trên), kéo theo lỗi mãi.
 */
export function projectColumnWidths(widths: Readonly<Record<string, number>> | undefined): Record<string, number> | undefined {
  if (!widths || widths.project === undefined || widths.project >= PROJECT_NAME_FLOOR) return widths ? { ...widths } : undefined;
  return { ...widths, project: PROJECT_NAME_FLOOR };
}

/** Cột còn giữ khi danh sách chia đôi màn hình với khung xem nhanh; các cột phụ ẩn bớt (xem trong khung). */
const SPLIT_COLUMNS: ReadonlySet<ProjectColumn> = new Set<ProjectColumn>([
  'select',
  'index',
  'project',
  'status',
  'endDate',
  'progress',
]);

/**
 * Bấm vào điều khiển trong dòng (nút, ô chọn, chip, liên kết...) thì làm việc của điều khiển đó, không chọn dòng để xem
 * nhanh.
 */
/**
 * Địa chỉ trang chi tiết của một dự án (`?project=`), giữ nguyên đường dẫn hiện tại; bỏ khung xem nhanh và các tham số của dự án khác.
 * Luôn kèm `#projects`: thiếu thì trang mở ở tab mới rơi về mục mặc định thay vì trang Dự án (xem `useHashView`).
 */
export function projectPageUrl(projectId: string, current: string = window.location.href): string {
  const url = new URL(current);
  url.searchParams.set('project', projectId);
  for (const key of ['quick', 'item', 'tab']) url.searchParams.delete(key);
  url.hash = 'projects';
  return url.href;
}

/** Mở một dự án ở tab trình duyệt mới (bấm nút giữa chuột hoặc Ctrl/Cmd + bấm), danh sách hiện tại giữ nguyên. */
function openProjectInNewTab(projectId: string): void {
  window.open(projectPageUrl(projectId), '_blank', 'noopener');
}

/** Bấm nút giữa chuột (cuộn) trên dòng: chặn chế độ tự cuộn của trình duyệt để nút giữa dùng được như mở tab mới. */
const suppressMiddleAutoscroll = (event: { button: number; preventDefault: () => void }) => {
  if (event.button === 1) event.preventDefault();
};

function fromRowControl(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(
      target.closest(
        'button, a, input, textarea, select, label, [role="button"], [role="group"], [role="listbox"], [role="option"], [role="menu"], [contenteditable="true"]',
      ),
    )
  );
}

const PROJECT_COLUMN_LABELS: Record<ProjectColumn, string> = {
  select: 'Chọn',
  index: 'STT',
  project: 'Dự án',
  group: 'Nhóm dự án',
  customer: 'Khách hàng',
  contractValue: 'Giá trị HĐ (trước VAT)',
  tags: 'Nhãn',
  status: 'Trạng thái',
  startDate: 'Bắt đầu',
  endDate: 'Kết thúc',
  progress: '% hoàn thành',
  createdAt: 'Ngày tạo',
  actions: 'Thao tác',
};

const PROJECT_COL_CLASS: Record<ProjectColumn, string | undefined> = {
  select: styles.projectsColCheck,
  index: styles.projectsColIndex,
  project: undefined,
  group: styles.projectsColGroup,
  customer: styles.projectsColCustomer,
  contractValue: styles.projectsColContract,
  tags: styles.projectsColTags,
  status: styles.projectsColStatus,
  startDate: styles.projectsColDate,
  endDate: styles.projectsColDate,
  progress: styles.projectsColProgress,
  createdAt: styles.projectsColDate,
  actions: styles.projectsColActions,
};

/** Hai kiểu xuất: chọn trường (mẫu 1office) và báo cáo doanh thu theo lĩnh vực (nhóm báo cáo). */
type ExportMode = 'fields' | 'report';

const EXPORT_MODE_LABELS: Record<ExportMode, string> = {
  fields: 'Danh sách dự án (chọn trường)',
  report: 'Báo cáo doanh thu theo lĩnh vực (nhóm báo cáo)',
};

/** `?fromCrmContract=<id>#projects`: mở hộp thoại tạo dự án từ hợp đồng Kinh doanh (nút ở chi tiết hợp đồng). */
export const FROM_CRM_CONTRACT_PARAM = 'fromCrmContract';
/** `?fromProposalDraft=1#projects`: mở bản nháp mang sang từ card Trợ lý (sessionStorage). */
export const FROM_PROPOSAL_DRAFT_PARAM = 'fromProposalDraft';

/** Sửa trên bảng một dự án: `fallback` là thông báo khi server không trả lý do. Lỗi đã báo bằng toast, không ném ra. */
type PatchProject = (projectId: string, patch: UpdateProjectRequest, fallback: string) => Promise<void>;

export interface ProjectsListViewProps {
  /** Mở trang chi tiết của một dự án (đặt `?project=` rồi hiện ProjectsView). */
  readonly onOpenProject: (projectId: string) => void;
  /** Tăng lên mỗi lần bấm "+" ở mục Dự án trên thanh bên: mở hộp tạo dự án. */
  readonly createProjectRequest?: number;
  /** Đã mở hộp tạo dự án theo yêu cầu trên; trang cha đặt bộ đếm về 0. */
  readonly onCreateProjectHandled?: () => void;
  /** Đã tạo, đổi nhóm hay đóng hồ sơ dự án: trang cha nạp lại thanh bên. */
  readonly onProjectsChanged?: () => void;
  /** Chỗ ở dòng tiêu đề khu vực Dự án để đặt nút Tải lại, Chuyển nhóm, Tạo dự án. */
  readonly actionsSlot?: HTMLElement | null;
  /** Mở trang chi tiết dự án ngay tại một công việc (từ khung xem nhanh); vắng thì mở trang dự án. */
  readonly onOpenWorkItem?: (projectId: string, workItemId: string) => void;
  /** Được ghi tài liệu ở khung xem nhanh (quyền tenant `workspace.document.write`). Mặc định bật. */
  readonly canWriteDocuments?: boolean;
  /** Được xoá tài liệu và thư mục ở khung xem nhanh; mặc định tắt, chỉ quản trị tenant có. */
  readonly canDeleteDocuments?: boolean;
  /** Quản trị: có nút Thùng rác dự án (dự án đã huỷ rồi xoá, khôi phục được). */
  readonly canViewProjectTrash?: boolean;
  /** Được tạo dự án (`workspace.project.create` và quyền ghi). Mặc định bật; tắt thì ẩn nút "Tạo dự án". Server kiểm lại. */
  readonly canCreateProjects?: boolean;
  /** Có nút "Tạo từ hợp đồng" (được tạo dự án, công ty bật Trợ lý). Mặc định tắt. Server kiểm lại. */
  readonly canProposeFromContract?: boolean;
  /** Tenant bật Bán hàng: hộp thoại tạo từ hợp đồng chọn khách ở Bán hàng. */
  readonly customersManagedByCrm?: boolean;
  /** Được tạo hợp đồng Workspace (lưu hợp đồng khi tạo dự án từ tệp). */
  readonly canWriteCustomers?: boolean;
  /**
   * Id người đang đăng nhập: khoá bộ nhớ đệm danh sách (mở lại trang thì hiện ngay bản trước của đúng người này rồi làm
   * mới ngầm). Vắng thì không dùng bộ nhớ đệm.
   */
  readonly currentUserId?: string;
}

/**
 * Trang danh sách "Dự án".
 *
 * Bố cục theo trang "Công việc của tôi": dòng tóm tắt kèm nút thao tác, thanh
 * lọc (trạng thái, nhóm, nhãn, khách hàng), rồi MỘT bảng gom theo nhóm
 * dự án — nhóm thu gọn được, cuộn dọc độc lập. Chọn nhiều dòng để chuyển nhóm;
 * chuột phải trên một dòng (hay trên các dòng đang chọn) để chuyển nhóm, gắn
 * nhãn; đóng hồ sơ từng dự án qua hộp xác nhận.
 *
 * Bấm một dòng (kể cả bấm tên dự án) thì mở khung xem nhanh dự án bên cạnh (`?quick=`), vẫn ở trang danh sách; bấm đúp
 * dòng hay tên dự án, hoặc nút "Mở toàn trang" của khung thì trang cha chuyển sang ProjectsView chi tiết như trước.
 */
export function ProjectsListView({
  onOpenProject: openProjectPage,
  createProjectRequest = 0,
  onCreateProjectHandled,
  onProjectsChanged,
  actionsSlot,
  onOpenWorkItem,
  canWriteDocuments = true,
  canDeleteDocuments = false,
  canViewProjectTrash = false,
  canCreateProjects = true,
  canProposeFromContract = false,
  customersManagedByCrm = false,
  canWriteCustomers = true,
  currentUserId,
}: ProjectsListViewProps) {
  // Trang này bị gỡ khỏi cây giao diện khi mở một dự án: lấy lại nhóm đang mở, tab, bộ lọc, cách sắp xếp của lần trước
  // và dự án vừa mở (để đánh dấu khi quay lại). Xem project-list-memory.
  const [memory] = useState(readProjectListMemory);
  const [returnedId, setReturnedId] = useState<string | undefined>(peekReturnedProject);
  // Đã lấy dấu "vừa xem": xoá khỏi trí nhớ để lần vào trang sau không đánh dấu lại.
  useEffect(() => clearReturnedProject(), []);
  const onOpenProject = useCallback(
    (projectId: string) => {
      markProjectOpened(projectId);
      openProjectPage(projectId);
    },
    [openProjectPage],
  );
  /** Bản đã lưu của lần trước (cùng người, cùng tab) lúc vào trang: hiện ngay, làm mới ngầm. */
  const [initialCache] = useState(() => readProjectListCache(currentUserId, DATA_SCOPE));
  const [projects, setProjects] = useState<readonly ProjectSummary[]>(() => initialCache?.items ?? []);
  /** Tab mà `projects` đang thuộc về (đã tải xong, hay lấy từ bộ nhớ đệm); khác tab đang chọn là chưa có gì để hiện. */
  const dataScope = useRef<ProjectListScope | undefined>(initialCache ? DATA_SCOPE : undefined);
  /** `projects` là bản tải đủ từ server (không phải bản cũ từ bộ nhớ đệm, không phải đang về dần). */
  const [fresh, setFresh] = useState(false);
  /** Đang tải nhiều trang: đã có bao nhiêu / tổng số, để hiện "đang tải 250/1000". */
  const [progress, setProgress] = useState<{ readonly loaded: number; readonly total: number }>();
  /** Số thứ tự lần tải gần nhất: lần tải cũ (đổi tab nhanh, bấm Tải lại liên tục) về sau không ghi đè lần mới. */
  const loadSeq = useRef(0);
  /** Lúc tải đủ lần gần nhất (ms), để biết danh sách trên màn hình còn đủ mới để xuất thẳng hay không. */
  const loadedAt = useRef(0);
  const userRef = useRef(currentUserId);
  userRef.current = currentUserId;
  /** Bản mới nhất của danh sách cho các hàm cần đọc mà không muốn đổi danh tính mỗi lần danh sách đổi. */
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  /** Dự án đang mở trong khung xem nhanh (`?quick=`), bề rộng khung và màn hẹp hay rộng. */
  const quick = useQuickProject();
  /** Màn rộng có khung xem nhanh: danh sách co lại, chỉ giữ cột chính. */
  const splitActive = Boolean(quick.projectId) && !quick.narrow;
  const [customers, setCustomers] = useState<readonly CustomerSummary[]>([]);
  const [types, setTypes] = useState<readonly ProjectTypeOption[]>([]);
  const [loaded, setLoaded] = useState(Boolean(initialCache));
  const [error, setError] = useState<string>();
  /**
   * Tab đang xem. Bộ tab (có sẵn và tự tạo, bật tắt, thứ tự) là tuỳ chỉnh của từng người dùng; mỗi tab là một cặp (vai trò của
   * người xem) x (nhóm trạng thái), xem project-list-tabs. "Đang làm" và "Lưu trữ" gom theo nhóm dự án như trước đây, các
   * tab còn lại (kể cả "Tất cả") là danh sách phẳng.
   */
  const [tabId, setTabId] = useState<string>(memory.tabId ?? memory.scope);
  const tabConfig = useProjectTabConfig(currentUserId);
  const [tabsOpen, setTabsOpen] = useState(false);
  /** Tab đang xem; không còn tồn tại (vd tab tự tạo vừa xoá) thì về "Đang làm". */
  const activeTab =
    tabConfig.tabs.find((tab) => tab.id === tabId) ??
    tabConfig.tabs.find((tab) => tab.id === DEFAULT_PROJECT_TAB_ID) ??
    (tabConfig.tabs[0] as (typeof tabConfig.tabs)[number]);
  const flatList = !activeTab.grouped;
  /** Dạng cũ của tab cho trí nhớ trang: hai tab gom nhóm giữ nguyên tên, mọi tab phẳng ghi là "all". */
  const scope: ProjectListScope = activeTab.id === 'active' || activeTab.id === 'archived' ? activeTab.id : 'all';

  const [statusFilter, setStatusFilter] = useState(memory.statusFilter);
  const [typeFilter, setTypeFilter] = useState(memory.typeFilter);
  const [tagFilter, setTagFilter] = useState(memory.tagFilter);
  const [customerFilter, setCustomerFilter] = useState(memory.customerFilter);
  /** Ô tìm kiếm: `searchDraft` là chữ đang gõ (hiện ngay), vào bộ lọc sau 300ms hoặc khi bấm Enter; `searchFields` là các trường "Tìm theo". */
  const [searchDraft, setSearchDraft] = useState(memory.search.q);
  const [searchQuery, setSearchQuery] = useState(memory.search.q);
  const [searchFields, setSearchFields] = useState<readonly ProjectSearchField[]>(memory.search.fields);
  const [searchPanelOpen, setSearchPanelOpen] = useState(false);
  const searchBox = useRef<HTMLDivElement>(null);
  useKeepInViewport(searchBox, searchPanelOpen);
  useEffect(() => {
    if (searchDraft === searchQuery) return undefined;
    const timer = window.setTimeout(() => setSearchQuery(searchDraft), 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft, searchQuery]);
  useEffect(() => {
    if (!searchPanelOpen) return undefined;
    const close = (event: MouseEvent) => {
      if (!searchBox.current?.contains(event.target as Node)) setSearchPanelOpen(false);
    };
    document.addEventListener('mousedown', close, true);
    return () => document.removeEventListener('mousedown', close, true);
  }, [searchPanelOpen]);
  const toggleSearchField = (field: ProjectSearchField) => {
    const has = searchFields.includes(field);
    if (has && searchFields.length === 1) return;
    setSearchFields(PROJECT_SEARCH_FIELDS.filter((value) => (value === field ? !has : searchFields.includes(value))));
  };
  const clearSearch = () => {
    setSearchDraft('');
    setSearchQuery('');
  };
  /** Lọc nhanh theo ngày tạo (nút "Ngày tạo"); chạy chồng lên các bộ lọc khác. */
  const [createdRange, setCreatedRange] = useState<CreatedRange>(memory.createdRange ?? NO_CREATED_RANGE);
  const directory = useDirectory();
  const hasFilter = Boolean(statusFilter || typeFilter || tagFilter || customerFilter);
  const facets = [statusFilter, typeFilter, tagFilter, customerFilter].filter(Boolean).length;
  const tags = useTags();
  // Chưa có id người dùng sẵn trong trang này nên thứ tự cột lưu chung cho trình duyệt.
  const columnOrder = useColumnOrder('projects-list', undefined, PROJECT_COLUMNS, PROJECT_PINNED);
  const { move } = columnOrder;
  // Cột "Nhóm dự án" chỉ có ở tab Tất cả (danh sách phẳng, không có hàng nhóm); hai tab kia đã gom theo nhóm rồi.
  // Cột "Giá trị hợp đồng" chỉ hiện khi người xem được xem tài chính ít nhất một dự án trong danh sách (server chỉ trả
  // `contractValue` cho dự án đó).
  const showContract = useMemo(() => projects.some((project) => project.contractValue !== undefined), [projects]);
  // Mảng cột ổn định giữa các lần dựng (useColumnOrder trả mảng mới mỗi lần nên khoá theo chuỗi): mọi dòng (memo) nhận
  // nó làm prop.
  const orderKey = columnOrder.order.join('|');
  const order = useMemo(
    () =>
      (orderKey.split('|') as ProjectColumn[]).filter(
        (id) =>
          (id !== 'group' || flatList) &&
          (id !== 'contractValue' || showContract) &&
          (!splitActive || SPLIT_COLUMNS.has(id)),
      ),
    [orderKey, flatList, showContract, splitActive],
  );
  const sizing = useColumnWidths('projects-list', undefined, PROJECT_COLUMNS);
  const columnWidths = useMemo(() => projectColumnWidths(sizing.widths), [sizing.widths]);
  const tableSizeStyle = explicitTableStyle(order, columnWidths);
  // Chưa kéo cột: bề ngang tối thiểu theo các cột đang hiện (khung chia đôi với xem nhanh giữ kiểu gọn riêng).
  const tableStyle = tableSizeStyle ?? (splitActive ? undefined : { minWidth: projectsTableMinWidth(order) });
  /** Chữ dài xuống dòng (mặc định) hay gọn một dòng; lưu theo trình duyệt. */
  const [cellWrap, setCellWrap] = useProjectCellWrap();
  const wrapCells = cellWrap === 'wrap';

  /** Nhóm dự án đang mở; mới vào trang thì mọi nhóm thu gọn. */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(memory.expanded));
  /** Sắp xếp theo cột đang bấm trên tiêu đề; chưa bấm là dự án tạo mới nhất lên đầu. */
  const [columnSort, setColumnSort] = useState<ProjectColumnSort | undefined>(memory.columnSort);

  // Nhớ mọi thao tác trên danh sách để quay lại từ một dự án vẫn thấy đúng như đã để.
  useEffect(() => {
    writeProjectListMemory({
      scope,
      tabId: activeTab.id,
      expanded: [...expanded],
      statusFilter,
      typeFilter,
      tagFilter,
      customerFilter,
      columnSort,
      projectFilter: memory.projectFilter,
      search: { q: searchQuery, fields: searchFields },
      createdRange,
    });
  }, [scope, activeTab.id, expanded, statusFilter, typeFilter, tagFilter, customerFilter, columnSort, memory.projectFilter, searchQuery, searchFields, createdRange]);
  /** Dự án đang được lưu sau khi sửa trên bảng: khoá ô của dòng đó cho tới khi xong. */
  const [savingProject, setSavingProject] = useState<string>();
  const toggleGroup = (type: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });

  /** Ids đang được chọn để chuyển nhóm. */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** Dự án mà hộp "Chuyển nhóm" / "Gắn nhãn" đang thao tác; rỗng là hộp đóng. */
  const [moveIds, setMoveIds] = useState<readonly string[]>([]);
  const [trashOpen, setTrashOpen] = useState(false);
  /** Dự án đang chờ xác nhận đóng hồ sơ hoặc mở lưu trữ (từ menu "⋯"). */
  const [archiveAsk, setArchiveAsk] = useState<{ id: string; mode: 'close' | 'restore' }>();
  /** Dự án đang mở hộp thoại nhân bản (menu chuột phải, một dự án mỗi lần). */
  const [cloningProject, setCloningProject] = useState<ProjectSummary>();
  const [tagIds, setTagIds] = useState<readonly string[]>([]);
  /** Menu chuột phải: vị trí và các dự án nó áp dụng. */
  const [menu, setMenu] = useState<{ x: number; y: number; ids: string[] }>();
  const [createOpen, setCreateOpen] = useState(false);
  // "Tạo từ hợp đồng": mở từ nút, từ `?fromCrmContract=` (Kinh doanh) hoặc `?fromProposalDraft=1` (card Trợ lý).
  const [fromContract, setFromContract] = useState<{ crmContractId?: string; draft?: StoredProposalDraft }>();
  /** Menu "Export" (vị trí dưới nút), hộp chọn trường và việc xuất đang chạy. */
  const [exportMenu, setExportMenu] = useState<{ x: number; y: number }>();
  const [exportPickOpen, setExportPickOpen] = useState(false);
  const [exportKeys, setExportKeys] = useState<readonly string[]>(DEFAULT_PROJECT_EXPORT_KEYS);
  const [exporting, setExporting] = useState(false);
  /** Kiểu xuất trong hộp Export: danh sách dự án theo mẫu 1office, hay báo cáo doanh thu theo lĩnh vực. */
  const [exportMode, setExportMode] = useState<ExportMode>('fields');
  const [panelOpen, setPanelOpen] = useState(false);
  const panelBox = useRef<HTMLDivElement>(null);
  useKeepInViewport(panelBox, panelOpen);
  const frame = useRef<HTMLDivElement>(null);
  // Thẻ danh sách chiếm đúng phần cao còn lại và cuộn bên trong, nên trang không bị cuộn thêm.
  useFillViewportHeight(frame, undefined, activeTab.id);

  // Bấm ra ngoài bảng lọc thì đóng; bấm vào danh sách xổ của ô chọn (nằm trong bảng) thì không.
  useEffect(() => {
    if (!panelOpen) return undefined;
    const close = (event: MouseEvent) => {
      if (!panelBox.current?.contains(event.target as Node)) setPanelOpen(false);
    };
    document.addEventListener('mousedown', close, true);
    return () => document.removeEventListener('mousedown', close, true);
  }, [panelOpen]);

  // Vừa biết người dùng là ai: hiện ngay bản đã lưu của họ (nếu còn), lần tải bên dưới làm mới sau. Đặt TRƯỚC effect tải để
  // chạy trước nó trong cùng một lượt.
  useEffect(() => {
    if (dataScope.current === DATA_SCOPE) return;
    const cached = readProjectListCache(currentUserId, DATA_SCOPE);
    if (!cached) return;
    dataScope.current = DATA_SCOPE;
    setProjects(cached.items);
    setFresh(false);
    setLoaded(true);
  }, [currentUserId]);

  /** Số lần tải đủ từ server; đổi thì số việc được giao của tôi (các tab vai trò) cũng được hỏi lại. */
  const [loadTick, setLoadTick] = useState(0);

  /**
   * Tải (lại) toàn bộ danh sách dự án. Đang có dữ liệu (bản cũ hay trước lần sửa) thì giữ nguyên trên màn hình tới khi tải
   * đủ rồi thay một lượt; chưa có gì thì hiện dần từng trang. Các trang tải song song (listAllProjects).
   */
  const reload = useCallback(async () => {
    const seq = ++loadSeq.current;
    const isLatest = () => seq === loadSeq.current;
    if (dataScope.current !== DATA_SCOPE) {
      // Chưa có gì để hiện: bắt đầu từ trống, các trang về tới đâu hiện tới đó.
      setProjects([]);
      setLoaded(false);
    }
    setFresh(false);
    try {
      const [items, customerList, typeList] = await Promise.all([
        api.listAllProjects(
          20,
          {},
          {
            onProgress: (partial, total) => {
              if (!isLatest()) return;
              setProgress({ loaded: partial.length, total });
              // Hỏi lại lúc trang về: bản đã lưu có thể vừa được hiện giữa chừng (biết người dùng muộn), khi đó giữ nguyên
              // bản đủ đó thay vì thay bằng vài trang đầu.
              if (dataScope.current !== DATA_SCOPE) {
                setProjects(partial);
                setLoaded(true);
              }
            },
          },
        ),
        api.listCustomers(),
        api.listProjectTypes(),
      ]);
      if (!isLatest()) return;
      dataScope.current = DATA_SCOPE;
      loadedAt.current = Date.now();
      setProjects(items);
      setFresh(true);
      setCustomers(customerList);
      setTypes(typeList.items);
      setError(undefined);
      setLoadTick((value) => value + 1);
      writeProjectListCache(userRef.current, DATA_SCOPE, items, archivedCountOf(items));
    } catch (cause) {
      if (!isLatest()) return;
      setError(messageOf(cause, 'Không tải được danh sách dự án.'));
    } finally {
      if (isLatest()) {
        setLoaded(true);
        setProgress(undefined);
      }
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Sửa ngay trên bảng / khung xem nhanh đổi dòng tại chỗ: cập nhật bản trong bộ nhớ (không ghi sessionStorage mỗi lần),
  // để quay lại trang thấy đúng bản vừa sửa. Chỉ khi đang giữ bản tải đủ của chính tab này.
  useEffect(() => {
    if (!fresh || dataScope.current !== DATA_SCOPE) return;
    writeProjectListCache(currentUserId, DATA_SCOPE, projects, archivedCountOf(projects), { persist: false });
  }, [fresh, currentUserId, projects]);

  /**
   * Mọi dự án người dùng xem được (cả đang làm lẫn lưu trữ) cho việc xuất: đang ở tab Tất cả và vừa tải đủ (trong
   * `EXPORT_REUSE_MS`) thì dùng luôn danh sách trên màn hình (đã gồm các sửa tại chỗ), khỏi tải lại cả nghìn dòng.
   */
  const everyProject = useCallback(
    async (): Promise<readonly ProjectSummary[]> =>
      fresh && dataScope.current === DATA_SCOPE && Date.now() - loadedAt.current < EXPORT_REUSE_MS
        ? projectsRef.current
        : api.listAllProjects(20, {}),
    [fresh],
  );

  // Mở hộp thoại tạo từ hợp đồng theo tham số đường dẫn rồi xoá tham số để tải lại trang không mở lại.
  useEffect(() => {
    if (!canProposeFromContract) return;
    const url = new URL(window.location.href);
    const crmContractId = url.searchParams.get(FROM_CRM_CONTRACT_PARAM) ?? undefined;
    const fromDraft = url.searchParams.get(FROM_PROPOSAL_DRAFT_PARAM) === '1';
    if (!crmContractId && !fromDraft) return;
    url.searchParams.delete(FROM_CRM_CONTRACT_PARAM);
    url.searchParams.delete(FROM_PROPOSAL_DRAFT_PARAM);
    window.history.replaceState(window.history.state, '', url.toString());
    const draft = fromDraft ? readStoredProposalDraft() : undefined;
    if (fromDraft && !draft) {
      toast.warning('Bản nháp đã hết hạn hoặc không còn. Vui lòng đọc lại hợp đồng.');
      return;
    }
    setFromContract({ crmContractId, draft });
  }, [canProposeFromContract]);

  // Nút "+" ở mục Dự án trên thanh bên mở thẳng hộp tạo dự án; báo lại ngay để
  // quay lại trang này sau đó không tự mở hộp lần nữa.
  useEffect(() => {
    if (createProjectRequest <= 0) return;
    setCreateOpen(true);
    onCreateProjectHandled?.();
  }, [createProjectRequest, onCreateProjectHandled]);

  /**
   * Xuất MỌI dự án người dùng xem được (cả đang làm lẫn lưu trữ, không theo bộ lọc hay tab đang mở) ra Excel theo các cột
   * đã chọn. Dữ liệu là đúng thứ danh sách dự án đã trả cho người này, nên không mở thêm quyền nào; thành viên chỉ nạp khi
   * có cột cần đến, mỗi lần vài dự án để không dồn máy chủ.
   */
  /** Tra tên (người, phòng ban, khách hàng, nhãn) cho các ô của tệp xuất, từ dữ liệu trang đã nạp sẵn. */
  const exportLookups = (members: ReadonlyMap<string, readonly ProjectMember[]>): ProjectExportLookups => {
    const orgName = new Map(directory.orgNodes.map((node) => [node.id, node.name]));
    return {
      personName: directory.nameOf,
      orgUnitName: (id) => (id ? (orgName.get(id) ?? '') : ''),
      customerName: (id) => customerOf(id)?.name ?? '',
      tagName: (tagId) => tags.find(tagId)?.name ?? '',
      membersOf: (projectId) => members.get(projectId),
    };
  };

  /**
   * Báo cáo doanh thu theo lĩnh vực: cùng tập dự án như cách xuất danh sách ở dưới (mọi dự án người này xem được), mỗi
   * dự án đưa giá trị hợp đồng vào cột nhóm báo cáo của nó. Giá trị hợp đồng chỉ có khi được xem tài chính; không có
   * thì vẫn xuất, các ô số để trống.
   */
  const runReportExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const [everything, catalog] = await Promise.all([everyProject(), api.listProjectReportGroups()]);
      const report = buildProjectReportSheet(everything, catalog.items, exportLookups(new Map()));
      await downloadProjectReportXlsx(projectReportFileName(), report);
      toast.success(`Đã xuất báo cáo doanh thu theo lĩnh vực: ${report.projectCount} dự án.`);
    } catch (cause) {
      toast.error(messageOf(cause, 'Không xuất được báo cáo doanh thu theo lĩnh vực.'));
    } finally {
      setExporting(false);
    }
  };

  const runExport = async (keys: readonly string[]) => {
    const columns = selectedExportColumns(keys);
    if (columns.length === 0 || exporting) return;
    setExporting(true);
    try {
      const everything = await everyProject();
      const members = new Map<string, readonly ProjectMember[]>();
      let memberFailures = 0;
      if (needsMembers(columns)) {
        let next = 0;
        const worker = async () => {
          while (next < everything.length) {
            const project = everything[next++] as ProjectSummary;
            try {
              members.set(project.id, (await api.listMembers(project.id)).items);
            } catch {
              memberFailures += 1;
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(6, everything.length) }, worker));
      }
      const { headers, rows } = buildProjectExportRows(everything, columns, exportLookups(members));
      await downloadProjectsXlsx(projectExportFileName(rows.length), headers, rows);
      toast.success(`Đã xuất ${rows.length} dự án.`);
      if (memberFailures > 0) {
        toast.error(`${memberFailures} dự án không nạp được danh sách người tham gia; các ô đó để trống.`);
      }
    } catch (cause) {
      toast.error(messageOf(cause, 'Không xuất được danh sách dự án.'));
    } finally {
      setExporting(false);
    }
  };

  /** Khách hàng theo id, để cột Khách hàng khỏi gọi thêm API từng dòng. */
  const customerOf = useMemo(() => {
    const byId = new Map(customers.map((customer) => [customer.id, customer]));
    return (id?: string) => (id ? byId.get(id) : undefined);
  }, [customers]);

  /** Tra tên khách hàng, người, nhãn cho ô tìm kiếm. */
  const searchContext = useMemo(
    () => ({
      customerName: (id: string | undefined) => customerOf(id)?.name ?? '',
      personName: (id: string) => directory.nameOf(id),
      tagName: (id: string) => tags.find(id)?.name ?? '',
    }),
    [customerOf, directory, tags],
  );

  /** Dữ liệu về người xem để xét vai trò: id, đơn vị trong danh bạ, số việc còn mở được giao theo dự án. */
  const viewer = currentUserId ? directory.find(currentUserId) : undefined;
  const workLoad = useMyProjectLoad(currentUserId, loadTick);
  const tabContext = useMemo<ProjectTabContext>(
    () => ({
      userId: currentUserId,
      unitIds: viewerUnitIds(directory.orgNodes, viewer?.orgNodeIds, directory.loaded),
      load: workLoad,
      // Điều kiện "Phòng ban phụ trách" của tab tự tạo gồm cả đơn vị con, như tab "Phòng ban bạn".
      expandUnits: (ids) => withDescendantUnits(directory.orgNodes, ids),
    }),
    [currentUserId, directory.orgNodes, directory.loaded, viewer?.orgNodeIds, workLoad],
  );
  /** Số dự án của mọi tab, một lượt trên danh sách đã tải. Đang tải dở (hiện dần từng trang) thì chưa hiện số. */
  const tabCounts = useMemo(
    () => countProjectTabs(tabConfig.tabs, projects, tabContext),
    [tabConfig.tabs, projects, tabContext],
  );
  const countsReady = loaded && !(progress && progress.loaded < progress.total);
  /** Dự án thuộc tab đang xem. */
  const inTab = useMemo(
    () => filterByProjectTab(projects, activeTab, tabContext),
    [projects, activeTab, tabContext],
  );
  /** Tab phụ thuộc vào dữ liệu người xem chưa về (danh bạ, việc được giao): chưa kết luận "không có dự án". */
  const tabPending = !tabReady(activeTab.role, tabContext);
  const barItem = (tab: (typeof tabConfig.tabs)[number]) => ({
    id: tab.id,
    label: projectTabLabel(tab, PROJECT_STATUS_LABELS),
    count: countsReady ? tabCounts.get(tab.id) : undefined,
  });
  const selectTab = (id: string) => {
    setTabId(id);
    setSelected(new Set());
  };

  // Điểm liên quan với ô tìm (0 = không khớp); đang tìm mà chưa chọn sắp theo cột thì dự án liên quan nhất lên đầu mỗi nhóm.
  const { visible, searchRank } = useMemo(() => {
    const today = new Date();
    const rank = new Map<string, number>();
    const rows = inTab.filter((project) => {
      if (statusFilter && project.status !== statusFilter) return false;
      if (typeFilter && (project.projectType ?? '') !== typeFilter) return false;
      if (tagFilter && !(project.tagIds ?? []).includes(tagFilter)) return false;
      if (customerFilter && (project.customerId ?? '') !== customerFilter) return false;
      if (!matchCreatedRange(project.createdAt, createdRange, today)) return false;
      const score = projectSearchScore(project, { q: searchQuery, fields: searchFields }, searchContext);
      rank.set(project.id, score);
      return score > 0;
    });
    return { visible: rows, searchRank: searchQuery.trim() ? rank : undefined };
  }, [inTab, statusFilter, typeFilter, tagFilter, customerFilter, createdRange, searchQuery, searchFields, searchContext]);

  // Quay về từ một dự án: mở nhóm chứa nó (nếu người dùng đã thu gọn) rồi đưa dòng đó vào giữa khung nhìn. Dấu "Vừa xem"
  // tự tắt sau một lúc hoặc khi người dùng bấm vào đâu đó.
  useEffect(() => {
    if (!returnedId || !loaded) return undefined;
    const project = projects.find((entry) => entry.id === returnedId);
    if (!project) {
      // Dự án không còn trong danh sách này (đã lưu trữ, bị xoá, hay khác tab): thôi đánh dấu. Đang về dần từng trang
      // thì chờ tải đủ, dự án có thể nằm ở trang sau.
      if (fresh) setReturnedId(undefined);
      return undefined;
    }
    const group = project.projectType?.trim() || UNCLASSIFIED;
    setExpanded((current) => (current.has(group) ? current : new Set(current).add(group)));
    const frame = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document
          .querySelector(`[data-project-row="${CSS.escape(returnedId)}"]`)
          ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }),
    );
    const timer = window.setTimeout(() => setReturnedId(undefined), RETURNED_MARK_MS);
    const clear = () => setReturnedId(undefined);
    document.addEventListener('pointerdown', clear, { once: true });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', clear);
    };
  }, [returnedId, loaded, projects, fresh]);

  /** Gom dòng theo nhóm dự án; dự án chưa có nhóm rơi vào "Chưa phân loại". */
  const groups = useMemo(() => {
    const byType = new Map<string, ProjectSummary[]>();
    for (const project of visible) {
      // Tab "Tất cả" là một danh sách phẳng: mọi dự án vào cùng một nhóm không tên (GroupRows không vẽ hàng nhóm).
      const key = flatList ? FLAT_GROUP : project.projectType?.trim() || UNCLASSIFIED;
      const bucket = byType.get(key);
      if (bucket) bucket.push(project);
      else byType.set(key, [project]);
    }
    // Sắp xếp theo cột chỉ đổi thứ tự dòng trong từng nhóm; thứ tự các nhóm giữ nguyên.
    const statuses = projectStatusKeys();
    const lookups = {
      customerName: (project: ProjectSummary) => customerOf(project.customerId)?.name ?? '',
      tagNames: (project: ProjectSummary) =>
        (project.tagIds ?? []).map((tagId) => tags.find(tagId)?.name ?? '').filter(Boolean),
      statusRank: (status: string) => {
        const rank = statuses.indexOf(status as ProjectStatus);
        return rank < 0 ? statuses.length : rank;
      },
    };
    for (const rows of byType.values()) {
      rows.sort(
        (a, b) =>
          (columnSort ? compareByColumn(columnSort, lookups, a, b) : searchRank ? (searchRank.get(b.id) ?? 0) - (searchRank.get(a.id) ?? 0) : 0) ||
          compareNewestFirst(a, b),
      );
    }
    return [...byType.entries()].sort(([a], [b]) => {
      // "Chưa phân loại" xuống cuối; còn lại xếp theo chữ cái tiếng Việt.
      if (a === UNCLASSIFIED) return 1;
      if (b === UNCLASSIFIED) return -1;
      return a.localeCompare(b, 'vi');
    });
  }, [visible, flatList, columnSort, customerOf, tags, searchRank]);

  /** Số dự án đang chạy / đã hoàn thành trong phần đang hiện, cho dòng tóm tắt. */
  const { activeCount, completedCount } = useMemo(() => {
    let active = 0;
    let completed = 0;
    for (const project of visible) {
      if (project.status === 'active') active += 1;
      else if (project.status === 'completed') completed += 1;
    }
    return { activeCount: active, completedCount: completed };
  }, [visible]);

  const toggleOne = useCallback(
    (id: string) =>
      setSelected((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    [],
  );

  const setMany = (ids: readonly string[], on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const allVisibleSelected = visible.length > 0 && visible.every((project) => selected.has(project.id));
  const someVisibleSelected = !allVisibleSelected && visible.some((project) => selected.has(project.id));
  const toggleAll = () =>
    setSelected(allVisibleSelected ? new Set() : new Set(visible.map((project) => project.id)));

  /* -------------------------------------------------------------- Thao tác */

  /** Sửa một trường của dự án ngay trên bảng rồi thay dòng đó bằng bản server trả về. */
  const patchProject = useCallback<PatchProject>(
    (projectId, patch, fallback) => {
      setSavingProject(projectId);
      const code = projectsRef.current.find((project) => project.id === projectId)?.code;
      return api
        .updateProject(projectId, patch)
        .then((updated) => {
          setProjects((current) =>
            current.map((project) => (project.id === updated.id ? mergeUpdated(project, updated, patch) : project)),
          );
          // Báo bằng toast: banner trên đầu bảng đẩy cả bảng xuống mỗi lần sửa.
          toast.success(savedProjectText(patch, code));
          // Đổi nhóm làm thanh bên đổi theo.
          if (patch.projectType !== undefined) onProjectsChanged?.();
          // Hoàn thành có thể tự đóng hồ sơ (vào Lưu trữ): tải lại để dự án rời đúng danh sách.
          if (patch.status !== undefined) void reload();
        })
        .catch((cause) => {
          toast.error(messageOf(cause, fallback));
        })
        .finally(() => setSavingProject(undefined));
    },
    [onProjectsChanged, reload],
  );

  const closeProject = useCallback(
    async (projectId: string) => {
      try {
        // Đóng hồ sơ chỉ đưa vào Lưu trữ, không đổi trạng thái dự án.
        await api.archiveProject(projectId);
        setError(undefined);
        toast.success('Đã đóng hồ sơ; dự án đã chuyển vào Lưu trữ, trạng thái giữ nguyên.');
        await reload();
        onProjectsChanged?.();
      } catch (cause) {
        // Server chặn khi dự án còn công việc chưa đóng: nói rõ cho người dùng.
        toast.error(messageOf(cause, 'Không đóng được hồ sơ dự án.'));
      }
    },
    [reload, onProjectsChanged],
  );

  /** Mở lưu trữ: dự án rời danh sách lưu trữ và chỉnh sửa được; trạng thái Hoàn thành về Đang chạy hoặc giữ nguyên theo cài đặt. */
  const unarchive = useCallback(
    async (projectId: string) => {
      try {
        const project = await api.unarchiveProject(projectId);
        setError(undefined);
        toast.success(`Đã mở lưu trữ ${project.code}; dự án về lại danh sách đang làm.`);
        await reload();
        onProjectsChanged?.();
      } catch (cause) {
        toast.error(messageOf(cause, 'Không mở được lưu trữ dự án.'));
      }
    },
    [reload, onProjectsChanged],
  );

  const moveGroup = useCallback(
    async (projectType: string) => {
      const next = projectType.trim() || null;
      // Ném lỗi ra để hộp thoại tự hiện; dừng ở dòng đầu hỏng.
      for (const id of moveIds) {
        await api.updateProject(id, { projectType: next } as UpdateProjectRequest);
      }
      setSelected(new Set());
      setMoveIds([]);
      await reload();
      onProjectsChanged?.();
    },
    [moveIds, reload, onProjectsChanged],
  );

  /**
   * Lưu nhãn: một dự án thì thay đúng bộ nhãn đã chọn; nhiều dự án thì THÊM
   * nhãn đã chọn vào nhãn sẵn có của từng dự án, không xoá nhãn riêng của ai.
   */
  const saveTags = useCallback(
    async (chosen: readonly string[]) => {
      const single = tagIds.length === 1;
      for (const id of tagIds) {
        const current = projects.find((project) => project.id === id)?.tagIds ?? [];
        const next = single ? [...chosen] : [...new Set([...current, ...chosen])];
        await api.updateProject(id, { tagIds: next });
      }
      setTagIds([]);
      await reload();
    },
    [tagIds, projects, reload],
  );

  /** Chuột phải trên dòng đang nằm trong vùng chọn nhiều thì áp cho cả vùng chọn. */
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const openMenu = useCallback((projectId: string, at: { x: number; y: number }) => {
    const chosen = selectedRef.current;
    const ids = chosen.has(projectId) && chosen.size > 1 ? [...chosen] : [projectId];
    setMenu({ ...at, ids });
  }, []);
  const editTagsOf = useCallback((id: string) => setTagIds([id]), []);

  const menuProject = menu && menu.ids.length === 1 ? projects.find((project) => project.id === menu.ids[0]) : undefined;

  /* --------------------------------------------------------- Khung xem nhanh */

  const { projectId: quickId, select: selectQuick, close: closeQuick } = quick;
  /** Thứ tự các dòng dự án đang hiện (bỏ nhóm đang thu gọn), để phím mũi tên chuyển sang dự án kề bên. */
  const navigableIds = useMemo(
    () =>
      groups.flatMap(([type, rows]) =>
        flatList || expanded.has(type) ? rows.map((project) => project.id) : [],
      ),
    [groups, flatList, expanded],
  );
  const navigableRef = useRef(navigableIds);
  navigableRef.current = navigableIds;

  // Khung đang mở: mũi tên lên / xuống chuyển sang dự án trên / dưới trong danh sách, khung đổi theo. Bỏ qua khi đang gõ,
  // đang mở menu / hộp thoại / danh sách xổ, hay khi focus nằm trong khung (bảng và ô chọn trong khung dùng phím riêng).
  useEffect(() => {
    if (!quickId) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || event.defaultPrevented) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target instanceof Element ? event.target : undefined;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [data-quick-panel], [role="listbox"], [role="menu"], [role="dialog"]')) {
        return;
      }
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [aria-modal="true"]')) return;
      const ids = navigableRef.current;
      const at = ids.indexOf(quickId);
      const next = at < 0 ? ids[0] : ids[at + (event.key === 'ArrowDown' ? 1 : -1)];
      if (!next || next === quickId) return;
      event.preventDefault();
      selectQuick(next);
      [...document.querySelectorAll('[data-project-row]')]
        .find((row) => row.getAttribute('data-project-row') === next)
        ?.scrollIntoView?.({ block: 'nearest' });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [quickId, selectQuick]);

  /** Khung vừa tải lại chi tiết sau một thao tác: thay dòng của dự án đó (tiến độ, trạng thái, nhóm...) cho khớp. */
  const onQuickProjectUpdated = useCallback((fresh: ProjectSummary) => {
    // Bảng chỉ cần giá trị hợp đồng (`contractValue`), không giữ cả khối tài chính của chi tiết.
    const { finance, ...rest } = fresh;
    setProjects((current) =>
      current.map((project) =>
        project.id === fresh.id
          ? { ...project, ...rest, ...(finance ? { contractValue: finance.contractValue } : {}) }
          : project,
      ),
    );
  }, []);

  const changeQuickStatus = useCallback(
    (projectId: string, status: ProjectStatus) =>
      patchProject(projectId, { status }, 'Không đổi được trạng thái dự án.'),
    [patchProject],
  );

  const quickProject = quickId ? projects.find((project) => project.id === quickId) : undefined;
  const quickCustomer = quickProject ? customerOf(quickProject.customerId) : undefined;

  const handleCreate = useCallback(
    async (
      input: CreateProjectRequest,
      contractValue?: number | null,
      members?: ReadonlyArray<{ readonly userId: string; readonly role: ProjectRole }>,
      relatedObjects?: readonly PendingRelatedObject[],
      reportGroupId?: string,
    ) => {
      const created = await api.createProject(input);
      const warning = initialTasksWarning(created);
      if (warning) toast.warning(warning);
      // Số tiền, thành viên, đối tượng liên quan và nhóm báo cáo đi đường riêng, cùng cách như trong ProjectsView.
      const warnings = await finishProjectCreate(created, { contractValue, members, relatedObjects, reportGroupId });
      for (const text of warnings) toast.warning(text);
      await reload();
      onProjectsChanged?.();
      onOpenProject(created.id);
    },
    [reload, onProjectsChanged, onOpenProject],
  );

  /* ------------------------------------------------------------- Render */

  const statusOptions = projectStatusKeys().map((status) => ({
    value: status,
    label: PROJECT_STATUS_LABELS[status],
  }));
  const typeOptions = types.map((type) => ({
    value: type.name,
    label: `${type.name} (${type.count})`,
  }));
  const tagOptions = tags.tags
    .filter((tag) => tag.isActive)
    .map((tag) => ({ value: tag.id, label: tag.name }));
  const customerOptions = customers.map((customer) => ({
    value: customer.id,
    label: `${customer.code} · ${customer.name}`,
  }));
  // Lựa chọn cho điều kiện "thuộc" của tab tự tạo (Tuỳ chỉnh tab).
  const conditionOptions = {
    status: statusOptions,
    type: types.map((type) => ({ value: type.name, label: type.name })),
    tag: tagOptions,
    customer: customerOptions,
    unit: directory.orgNodes.filter((node) => node.kind === 'unit').map((node) => ({ value: node.id, label: node.name })),
    person: directory.people.map((person) => ({ value: person.userId, label: person.displayName })),
  };
  // Ô khách hàng trên bảng hiện mã cho gọn; tên đầy đủ nằm ở dòng phụ để vẫn gõ tên mà tìm được.
  const customerCellOptions = useMemo(
    () =>
      customers.map((customer) => ({
        value: customer.id,
        label: customer.code,
        description: customer.name,
      })),
    [customers],
  );

  return (
    <div className={styles.tabBody}>
      {(() => {
        // Nút thao tác nằm ở dòng tiêu đề khu vực Dự án (trang cha đưa chỗ đặt); thiếu chỗ thì để ngay đầu trang.
        const actions = (
          <>
            <Tooltip content="Tải lại">
              <button type="button" className={styles.iconButton} aria-label="Tải lại" onClick={() => void reload()}>
                <RefreshCw size={15} />
              </button>
            </Tooltip>
            <Tooltip
              content={
                selected.size === 0
                  ? 'Chọn dự án trong bảng để chuyển nhóm.'
                  : undefined
              }
            >
              <span className={styles.tooltipAnchor}>
                <button
                  type="button"
                  className={styles.buttonGhost}
                  disabled={selected.size === 0}
                  onClick={() => setMoveIds([...selected])}
                >
                  <FolderInput size={15} /> Chuyển nhóm
                  {selected.size > 0 ? <span className={styles.countBadge}>{selected.size}</span> : null}
                </button>
              </span>
            </Tooltip>
            <button
              type="button"
              className={styles.buttonGhost}
              aria-haspopup="menu"
              aria-expanded={Boolean(exportMenu)}
              disabled={exporting}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                setExportMenu({ x: box.left, y: box.bottom + 4 });
              }}
            >
              <Download size={15} /> {exporting ? 'Đang xuất…' : 'Export'}
            </button>
            {canViewProjectTrash ? (
              <button type="button" className={styles.buttonGhost} onClick={() => setTrashOpen(true)}>
                <Trash2 size={15} /> Thùng rác
              </button>
            ) : null}
            {canCreateProjects ? (
              <ProjectCreateMenu
                onManual={() => setCreateOpen(true)}
                onFromContract={canProposeFromContract ? () => setFromContract({}) : undefined}
              />
            ) : null}
          </>
        );
        return actionsSlot ? (
          createPortal(actions, actionsSlot)
        ) : (
          <div className={styles.pageHeadEnd}>{actions}</div>
        );
      })()}

      <div className={quickStyles.split}>
        <div ref={frame} className={`${styles.ledgerCard} ${quickStyles.listPane}`}>
          <header className={styles.ledgerHead}>
            <div className={styles.reqHeadLeft}>
              <div className={styles.timelinePanelBox}>
                <div className={styles.mwSearchBox} role="search">
                  <Search size={14} aria-hidden className={styles.mwSearchIcon} />
                  <Input
                    type="text"
                    value={searchDraft}
                    maxLength={PROJECT_SEARCH_MAX_LENGTH}
                    placeholder="Tìm theo mã, tên, mô tả, khách hàng, người…"
                    aria-label="Tìm dự án"
                    className="pl-8 pr-7"
                    onChange={(event) => setSearchDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        setSearchQuery(searchDraft);
                      } else if (event.key === 'Escape') {
                        clearSearch();
                      }
                    }}
                  />
                  {searchDraft ? (
                    <button type="button" className={styles.mwSearchClear} aria-label="Xoá tìm kiếm" onClick={clearSearch}>
                      <X size={13} aria-hidden />
                    </button>
                  ) : null}
                </div>
              </div>
              <div ref={searchBox} className={styles.timelinePanelBox}>
                <button
                  type="button"
                  className={
                    searchFields.length < PROJECT_SEARCH_FIELDS.length || searchPanelOpen
                      ? styles.timelineToggleOn
                      : styles.timelineToggle
                  }
                  aria-haspopup="dialog"
                  aria-expanded={searchPanelOpen}
                  onClick={() => setSearchPanelOpen((value) => !value)}
                >
                  Tìm theo
                  {searchFields.length < PROJECT_SEARCH_FIELDS.length ? (
                    <span className={styles.countBadge}>{searchFields.length}</span>
                  ) : null}
                </button>
                {searchPanelOpen ? (
                  <div
                    className={`${styles.timelinePanel} ${styles.timelinePanelLeft} ${styles.mwSearchPanel}`}
                    role="dialog"
                    aria-label="Chọn trường để tìm"
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.stopPropagation();
                        setSearchPanelOpen(false);
                      }
                    }}
                  >
                    {PROJECT_SEARCH_FIELDS.map((field) => (
                      <label key={field} className={styles.mwSearchField}>
                        <Checkbox
                          checked={searchFields.includes(field)}
                          disabled={searchFields.length === 1 && searchFields.includes(field)}
                          onCheckedChange={() => toggleSearchField(field)}
                        />
                        {PROJECT_SEARCH_LABELS[field]}
                      </label>
                    ))}
                  </div>
                ) : null}
              </div>
              <div ref={panelBox} className={styles.timelinePanelBox}>
                <button
                  type="button"
                  className={facets > 0 || panelOpen ? styles.timelineToggleOn : styles.timelineToggle}
                  aria-haspopup="dialog"
                  aria-expanded={panelOpen}
                  onClick={() => setPanelOpen((value) => !value)}
                >
                  <ListFilter size={13} aria-hidden />
                  Bộ lọc
                  {facets > 0 ? <span className={styles.countBadge}>{facets}</span> : null}
                </button>
                {panelOpen ? (
                  <div
                    className={`${styles.timelinePanel} ${styles.timelinePanelLeft} ${styles.reqPanel}`}
                    role="dialog"
                    aria-label="Bộ lọc dự án"
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.stopPropagation();
                        setPanelOpen(false);
                      }
                    }}
                  >
                    <div className={styles.reqPanelGrid}>
                      <div className={styles.filterField}>
                        <span className={styles.filterLabel}>Trạng thái</span>
                        <Choice
                          label="Trạng thái"
                          selectOnly
                          value={statusFilter}
                          emptyOption="Tất cả"
                          options={statusOptions}
                          onChange={setStatusFilter}
                        />
                      </div>
                      <div className={styles.filterField}>
                        <span className={styles.filterLabel}>Nhóm dự án</span>
                        <Choice
                          label="Nhóm dự án"
                          selectOnly
                          value={typeFilter}
                          emptyOption="Tất cả"
                          options={typeOptions}
                          onChange={setTypeFilter}
                        />
                      </div>
                      <div className={styles.filterField}>
                        <span className={styles.filterLabel}>Nhãn</span>
                        <Choice
                          label="Nhãn"
                          selectOnly
                          value={tagFilter}
                          emptyOption="Tất cả"
                          options={tagOptions}
                          onChange={setTagFilter}
                        />
                      </div>
                      <div className={styles.filterField}>
                        <span className={styles.filterLabel}>Khách hàng</span>
                        <Choice
                          label="Khách hàng"
                          selectOnly
                          value={customerFilter}
                          emptyOption="Tất cả"
                          options={customerOptions}
                          onChange={setCustomerFilter}
                        />
                      </div>
                    </div>
                    <div className={styles.reqPanelFoot}>
                      {hasFilter ? (
                        <button
                          type="button"
                          className={styles.linkButton}
                          onClick={() => {
                            setStatusFilter('');
                            setTypeFilter('');
                            setTagFilter('');
                            setCustomerFilter('');
                          }}
                        >
                          Xoá lọc
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
              <ProjectCreatedRangeButton value={createdRange} onChange={setCreatedRange} />
              <ProjectTabBar
                tabs={tabConfig.tabs.filter((tab) => tab.enabled || tab.id === activeTab.id).map(barItem)}
                more={tabConfig.tabs.filter((tab) => !tab.enabled && tab.id !== activeTab.id).map(barItem)}
                activeId={activeTab.id}
                onSelect={selectTab}
                onCustomize={() => setTabsOpen(true)}
              />
              <button
                type="button"
                className={wrapCells ? styles.timelineToggleOn : styles.timelineToggle}
                aria-pressed={wrapCells}
                onClick={() => setCellWrap(wrapCells ? 'compact' : 'wrap')}
              >
                <TextWrap size={13} aria-hidden />
                {wrapCells ? 'Xuống dòng' : 'Gọn một dòng'}
              </button>
              <ResetColumnLayoutButton order={columnOrder} sizing={sizing} />
              <span className={styles.reqCount}>
                {!loaded ? 'Đang tải…' : `${visible.length} dự án`}
                {loaded && progress && progress.loaded < progress.total
                  ? ` · đang tải ${progress.loaded}/${progress.total}`
                  : loaded && !fresh && !error
                    ? ' · đang làm mới…'
                    : ''}
                {selected.size > 0 ? ` · đã chọn ${selected.size}` : ''}
              </span>
            </div>
            <div className={styles.pageMeta}>
              <span>
                Đang chạy <b>{loaded ? activeCount : '—'}</b>
              </span>
              <span>
                Hoàn thành <b className={styles.textSuccess}>{loaded ? completedCount : '—'}</b>
              </span>
            </div>
          </header>

          <ErrorToast message={error} />

          <div className={styles.ledgerScroll}>
            <table
              className={`${styles.table} ${styles.ledgerTable} ${styles.treeTable} ${styles.projectsTable}${wrapCells ? ` ${styles.projectsWrap}` : ''}${sizing.customized ? ` ${styles.columnsResized}` : ''}${splitActive ? ` ${quickStyles.compactTable}` : ''}`}
              style={tableStyle}
            >
              {/* Chiều rộng cột cố định: mở hay thu một nhóm không làm các cột dịch chỗ. */}
              <colgroup>
                {order.map((id) => (
                  <col
                    key={id}
                    className={PROJECT_COL_CLASS[id]}
                    style={tableSizeStyle && columnWidths ? { width: columnWidths[id] } : undefined}
                  />
                ))}
              </colgroup>
              <thead>
                <tr>
                  {order.map((id) => (
                    <ReorderableTh
                      key={id}
                      tableKey="projects-list"
                      id={id}
                      order={order}
                      pinned={PROJECT_PINNED}
                      onMove={move}
                      sizing={sizing}
                      label={PROJECT_COLUMN_LABELS[id]}
                      className={id === 'progress' || id === 'contractValue' ? styles.numeric : undefined}
                      sortDirection={columnSort?.column === id ? columnSort.direction : undefined}
                      onSort={
                        SORTABLE_COLUMNS.has(id)
                          ? () => setColumnSort((current) => nextColumnSort(current, id as ProjectSortColumn))
                          : undefined
                      }
                    >
                      {id === 'select' ? (
                        <input
                          type="checkbox"
                          aria-label="Chọn tất cả"
                          ref={(element) => {
                            if (element) element.indeterminate = someVisibleSelected;
                          }}
                          checked={allVisibleSelected}
                          onChange={toggleAll}
                        />
                      ) : id === 'actions' ? null : (
                        PROJECT_COLUMN_LABELS[id]
                      )}
                    </ReorderableTh>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups.map(([type, rows]) => (
                  <GroupRows
                    key={type}
                    type={type}
                    rows={rows}
                    flat={flatList}
                    collapsed={flatList ? false : !expanded.has(type)}
                    onToggleGroup={() => toggleGroup(type)}
                    selected={selected}
                    returnedId={returnedId}
                    onSelectMany={setMany}
                    savingId={savingProject}
                    customerOf={customerOf}
                    customerOptions={customerCellOptions}
                    onPatch={patchProject}
                    onEditTags={editTagsOf}
                    tagOf={tags.find}
                    onToggle={toggleOne}
                    onMenu={openMenu}
                    onOpen={onOpenProject}
                    quickId={quickId}
                    onQuick={selectQuick}
                    order={order}
                    wrap={wrapCells}
                  />
                ))}
              </tbody>
            </table>
            {loaded && visible.length === 0 ? (
              <p className={styles.emptyRow}>
                {tabPending
                  ? 'Đang xác định dự án của bạn…'
                  : inTab.length > 0
                    ? 'Không có dự án nào khớp bộ lọc.'
                    : projects.length > 0
                      ? 'Không có dự án nào trong tab này.'
                      : 'Chưa có dự án nào.'}
              </p>
            ) : null}
            {!loaded ? <p className={styles.emptyRow}>Đang tải…</p> : null}
          </div>
        </div>

        {quickId ? (
          <ProjectQuickPanel
            projectId={quickId}
            summary={quickProject}
            customer={quickCustomer ? { code: quickCustomer.code, name: quickCustomer.name } : undefined}
            width={quick.width}
            narrow={quick.narrow}
            onResize={quick.setWidth}
            onClose={closeQuick}
            onOpenFull={onOpenProject}
            onOpenWorkItem={
              onOpenWorkItem
                ? (projectId, workItemId) => {
                    markProjectOpened(projectId);
                    onOpenWorkItem(projectId, workItemId);
                  }
                : undefined
            }
            onChangeStatus={changeQuickStatus}
            onProjectUpdated={onQuickProjectUpdated}
            canWriteDocuments={canWriteDocuments}
            canDeleteDocuments={canDeleteDocuments}
          />
        ) : null}
      </div>

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          actions={[
            ...(menu.ids.length === 1 ? [{ id: 'open', label: 'Mở dự án' }] : []),
            {
              id: 'move',
              label: menu.ids.length > 1 ? `Chuyển nhóm ${menu.ids.length} dự án…` : 'Chuyển nhóm…',
              separatorBefore: menu.ids.length === 1,
            },
            {
              id: 'tags',
              label: menu.ids.length > 1 ? `Gắn nhãn ${menu.ids.length} dự án…` : 'Gắn nhãn…',
            },
            // Nhân bản chỉ làm với một dự án mỗi lần; dự án lưu trữ cũng nhân bản được (tạo dự án mới).
            ...(menuProject ? [{ id: 'clone', label: 'Nhân bản dự án…' }] : []),
            // Đóng hồ sơ / mở lưu trữ chỉ làm với một dự án mỗi lần.
            ...(menuProject
              ? [
                  menuProject.archivedAt
                    ? { id: 'restore', label: 'Mở lưu trữ…', separatorBefore: true }
                    : !CLOSED_PROJECT_STATUSES.includes(menuProject.status)
                      ? { id: 'close', label: 'Đóng hồ sơ…', separatorBefore: true }
                      : undefined,
                ].filter((action): action is { id: string; label: string; separatorBefore: boolean } => Boolean(action))
              : []),
          ]}
          onClose={() => setMenu(undefined)}
          onPick={(actionId) => {
            const ids = menu.ids;
            setMenu(undefined);
            if (actionId === 'open') onOpenProject(ids[0] as string);
            if (actionId === 'move') setMoveIds(ids);
            if (actionId === 'tags') setTagIds(ids);
            if (actionId === 'clone') setCloningProject(projects.find((project) => project.id === ids[0]));
            if (actionId === 'close' || actionId === 'restore') {
              setArchiveAsk({ id: ids[0] as string, mode: actionId });
            }
          }}
        />
      ) : null}

      {exportMenu ? (
        <ContextMenu
          x={exportMenu.x}
          y={exportMenu.y}
          actions={[
            { id: 'all', label: 'Xuất tất cả' },
            { id: 'pick', label: 'Chọn trường để export' },
            { id: 'report', label: 'Xuất theo nhóm báo cáo', separatorBefore: true },
          ]}
          onClose={() => setExportMenu(undefined)}
          onPick={(actionId) => {
            setExportMenu(undefined);
            if (actionId === 'all') void runExport(DEFAULT_PROJECT_EXPORT_KEYS);
            if (actionId === 'pick' || actionId === 'report') {
              setExportMode(actionId === 'report' ? 'report' : 'fields');
              setExportPickOpen(true);
            }
          }}
        />
      ) : null}

      <Dialog
        open={exportPickOpen}
        title={exportMode === 'report' ? 'Xuất theo nhóm báo cáo' : 'Chọn trường để export'}
        submitLabel="Export"
        submitDisabled={exportMode === 'fields' && exportKeys.length === 0}
        guardDiscard={false}
        onClose={() => setExportPickOpen(false)}
        onSubmit={() => {
          setExportPickOpen(false);
          void (exportMode === 'report' ? runReportExport() : runExport(exportKeys));
        }}
      >
        <div className={`${styles.segmented} ${styles.exportModeTabs}`} role="tablist" aria-label="Kiểu xuất">
          {(['fields', 'report'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={exportMode === mode}
              className={exportMode === mode ? styles.segmentActive : styles.segment}
              onClick={() => setExportMode(mode)}
            >
              {EXPORT_MODE_LABELS[mode]}
            </button>
          ))}
        </div>
        {exportMode === 'report' && !showContract ? (
          <div className={styles.exportReportNote}>
            <p className={styles.exportReportHint}>Bạn không xem được giá trị hợp đồng nên các cột số sẽ trống.</p>
          </div>
        ) : null}
        {exportMode === 'fields' ? (
          <>
            <div className={styles.exportFieldActions}>
              <button type="button" className={styles.linkButton} onClick={() => setExportKeys(DEFAULT_PROJECT_EXPORT_KEYS)}>
                Chọn tất cả
              </button>
              <button type="button" className={styles.linkButton} onClick={() => setExportKeys([])}>
                Bỏ chọn tất cả
              </button>
            </div>
            <div className={styles.exportFieldGrid}>
              {PROJECT_EXPORT_COLUMNS.map((column) => (
                <label key={column.key} className={styles.columnPickerItem}>
                  <input
                    type="checkbox"
                    checked={exportKeys.includes(column.key)}
                    onChange={(event) =>
                      setExportKeys((current) =>
                        event.target.checked
                          ? [...current, column.key]
                          : current.filter((key) => key !== column.key),
                      )
                    }
                  />
                  <span>{column.label}</span>
                </label>
              ))}
            </div>
          </>
        ) : null}
      </Dialog>

      <ProjectTabsDialog
        open={tabsOpen}
        tabs={tabConfig.tabs}
        counts={countsReady ? tabCounts : new Map()}
        statusLabels={PROJECT_STATUS_LABELS}
        conditionOptions={conditionOptions}
        onSave={(next) => {
          tabConfig.save(next);
          setTabsOpen(false);
        }}
        onAdd={(next, addedId) => {
          // Thêm tab là lưu và ghim luôn: tab mới hiện trên thanh, được chọn ngay (như 1Office).
          tabConfig.save(next);
          selectTab(addedId);
          setTabsOpen(false);
        }}
        onCommit={(next) => tabConfig.save(next)}
        onClose={() => setTabsOpen(false)}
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
          await reload();
          onProjectsChanged?.();
          onOpenProject(result.project.id);
        }}
      />

      <ConfirmBox
        open={Boolean(archiveAsk)}
        title={
          archiveAsk?.mode === 'restore'
            ? 'Bạn có chắc chắn muốn mở lưu trữ dự án này?'
            : 'Bạn có chắc chắn muốn đóng hồ sơ dự án này?'
        }
        message={
          archiveAsk?.mode === 'restore'
            ? 'Dự án về lại danh sách đang làm và chỉnh sửa được. Dự án đang "Hoàn thành" về "Đang chạy" hoặc giữ nguyên trạng thái, theo Cấu hình chung.'
            : 'Dự án vào Lưu trữ, trạng thái giữ nguyên. Đóng được cả khi còn công việc chưa xong; mở lại bằng Mở lưu trữ.'
        }
        confirmLabel={archiveAsk?.mode === 'restore' ? 'Mở lưu trữ' : 'Đóng hồ sơ'}
        tone={archiveAsk?.mode === 'restore' ? 'primary' : 'warning'}
        onConfirm={() => {
          const ask = archiveAsk;
          setArchiveAsk(undefined);
          if (!ask) return;
          void (ask.mode === 'restore' ? unarchive(ask.id) : closeProject(ask.id));
        }}
        onCancel={() => setArchiveAsk(undefined)}
      />

      {canViewProjectTrash ? (
        <ProjectTrashDialog
          open={trashOpen}
          onClose={() => setTrashOpen(false)}
          onRestored={() => {
            void reload();
            onProjectsChanged?.();
          }}
        />
      ) : null}

      <MoveGroupDialog
        open={moveIds.length > 0}
        count={moveIds.length}
        initial={
          moveIds.length === 1
            ? (projects.find((project) => project.id === moveIds[0])?.projectType ?? '')
            : ''
        }
        types={types}
        onClose={() => setMoveIds([])}
        onMove={moveGroup}
      />

      <ProjectTagsDialog
        open={tagIds.length > 0}
        projects={projects.filter((project) => tagIds.includes(project.id))}
        onClose={() => setTagIds([])}
        onSave={saveTags}
      />

      <ProjectForm
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        // Người tạo tự thành chủ nhiệm, nên luôn được đặt giá trị hợp đồng.
        financeEnabled
        onCreate={handleCreate}
        // Không mở chi tiết từ danh sách nên không có nhánh sửa ở đây.
        onUpdate={async () => undefined}
      />

      {canProposeFromContract ? (
        <ProjectFromContractDialog
          open={Boolean(fromContract)}
          crmContractId={fromContract?.crmContractId}
          initialDraft={fromContract?.draft}
          customersManagedByCrm={customersManagedByCrm}
          canWriteCustomers={canWriteCustomers}
          onClose={() => setFromContract(undefined)}
          onCreated={() => {
            void reload();
            onProjectsChanged?.();
          }}
          onOpenProject={(created) => {
            setFromContract(undefined);
            onOpenProject(created.id);
          }}
        />
      ) : null}
    </div>
  );
}

/* ========================================================================= */

/** Một nhóm dự án: dòng tiêu đề nhóm rồi các dòng dự án của nhóm. */
/**
 * Hàng chip tự vừa bề rộng ô: hiện được bao nhiêu chip thì hiện, phần còn lại gộp thành "+N" (luôn hiện ít nhất một
 * chip). Đo bằng một bản ẩn của toàn bộ chip nên đổi độ rộng cột là tính lại ngay.
 */
function FitChips({
  chips,
  more,
  measureKey,
  wrapAll = false,
}: {
  chips: readonly ReactNode[];
  more: (hidden: number) => ReactNode;
  /** Đổi khi nội dung chip đổi (vd ghép tên các nhãn), để đo lại. */
  measureKey: string;
  /** Chế độ xuống dòng: hiện đủ mọi chip, xuống dòng khi hết chỗ, không đo. */
  wrapAll?: boolean;
}) {
  const wrap = useRef<HTMLSpanElement>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(chips.length);
  useLayoutEffect(() => {
    const wrapEl = wrap.current;
    const meterEl = meter.current;
    if (!wrapEl || !meterEl) return;
    const GAP = 4;
    const compute = () => {
      const widths = [...meterEl.querySelectorAll<HTMLElement>('[data-fit-chip]')].map(
        (el) => el.getBoundingClientRect().width,
      );
      const moreWidth = meterEl.querySelector<HTMLElement>('[data-fit-more]')?.getBoundingClientRect().width ?? 0;
      const available = wrapEl.clientWidth;
      let used = 0;
      let count = 0;
      for (let index = 0; index < widths.length; index += 1) {
        const next = used + (index > 0 ? GAP : 0) + widths[index];
        const reserve = index < widths.length - 1 ? GAP + moreWidth : 0;
        if (next + reserve > available) break;
        used = next;
        count = index + 1;
      }
      setVisible(Math.max(1, count));
    };
    compute();
    const observer = new ResizeObserver(compute);
    observer.observe(wrapEl);
    return () => observer.disconnect();
  }, [chips.length, measureKey, wrapAll]);

  if (wrapAll) return <span className={styles.chipGroup}>{chips}</span>;
  const shown = Math.min(visible, chips.length);
  const hidden = chips.length - shown;
  return (
    <span ref={wrap} className={styles.fitChips}>
      <span className={styles.chipGroup}>
        {chips.slice(0, shown)}
        {hidden > 0 ? more(hidden) : null}
      </span>
      {/* Bản ẩn để đo độ rộng tự nhiên của từng chip và của nhãn "+N" rộng nhất. */}
      <span ref={meter} className={styles.fitChipsMeter} aria-hidden {...({ inert: '' } as object)}>
        {chips.map((chip, index) => (
          <span key={index} data-fit-chip>
            {chip}
          </span>
        ))}
        <span data-fit-more>{more(chips.length - 1)}</span>
      </span>
    </span>
  );
}

function GroupRows({
  type,
  rows,
  collapsed,
  onToggleGroup,
  selected,
  returnedId,
  onSelectMany,
  savingId,
  customerOf,
  customerOptions,
  onPatch,
  onEditTags,
  tagOf,
  onToggle,
  onMenu,
  onOpen,
  quickId,
  onQuick,
  order,
  flat = false,
  wrap = false,
}: {
  /** Tab Tất cả: không vẽ hàng nhóm; tên nhóm dự án có cột riêng. */
  flat?: boolean;
  /** Chữ dài xuống dòng: hiện thêm tên khách hàng dưới mã, hiện đủ mọi nhãn (không gộp "+N"). */
  wrap?: boolean;
  /** Thứ tự cột hiện tại; mọi ô của dòng nhóm và dòng dự án theo đúng thứ tự này. */
  order: readonly ProjectColumn[];
  type: string;
  rows: readonly ProjectSummary[];
  collapsed: boolean;
  onToggleGroup: () => void;
  selected: ReadonlySet<string>;
  /** Dự án người dùng vừa quay về từ trang chi tiết: dòng của nó được đánh dấu "Vừa xem". */
  returnedId?: string;
  /** Chọn hoặc bỏ chọn cả nhóm một lượt. */
  onSelectMany: (ids: readonly string[], on: boolean) => void;
  savingId?: string;
  customerOf: (id?: string) => CustomerSummary | undefined;
  customerOptions: readonly { value: string; label: string; description: string }[];
  onPatch: PatchProject;
  onEditTags: (id: string) => void;
  tagOf: (tagId: string) => Tag | undefined;
  onToggle: (id: string) => void;
  onMenu: (id: string, at: { x: number; y: number }) => void;
  onOpen: (id: string) => void;
  /** Dự án đang mở trong khung xem nhanh: dòng của nó được tô nhẹ. */
  quickId?: string;
  /** Bấm vào dòng (ngoài các nút và ô chọn): mở khung xem nhanh, không rời trang danh sách. */
  onQuick: (id: string) => void;
}) {
  const today = new Date().toLocaleDateString('en-CA');
  /** Nhóm lớn dựng dần theo lô khi cuộn; nhóm nhỏ (hay môi trường không có IntersectionObserver) dựng hết. */
  const [limit, setLimit] = useState(ROW_BATCH);
  const renderAll = rows.length <= ROW_RENDER_ALL || typeof IntersectionObserver === 'undefined';
  // Dòng đang xem nhanh / vừa quay về luôn được dựng (phím mũi tên, quay lại từ dự án), kể cả khi nằm sau lô đang hiện.
  const mustShow = Math.max(
    quickId ? rows.findIndex((project) => project.id === quickId) : -1,
    returnedId ? rows.findIndex((project) => project.id === returnedId) : -1,
  );
  const shown = renderAll
    ? rows.length
    : Math.min(rows.length, Math.max(limit, Math.ceil((mustShow + 1) / ROW_BATCH) * ROW_BATCH));
  const countOf = (test: (project: ProjectSummary) => boolean) => rows.filter(test).length;
  const counts = {
    // Trễ hạn: đã qua ngày kết thúc mà chưa hoàn thành hay huỷ.
    overdue: countOf((project) => isProjectOverdue(project, today, CLOSED_PROJECT_STATUSES)),
    notStarted: countOf((project) => project.status === 'planning'),
    active: countOf((project) => project.status === 'active' || project.status === 'on_hold'),
    finished: countOf((project) => project.status === 'completed'),
  };
  // Hàng nhóm là hàng TÓM TẮT: mỗi ô ứng đúng tiêu đề cột, nên thu gọn nhóm vẫn đọc được số liệu của nó.
  const customerCount = new Set(rows.map((project) => project.customerId).filter(Boolean)).size;
  const tagCount = new Set(rows.flatMap((project) => project.tagIds ?? [])).size;
  const nextEnd = nextEndDate(rows, CLOSED_PROJECT_STATUSES);
  const earliestStart = earliestStartDate(rows);
  const newestCreated = rows.reduce<string | undefined>(
    (newest, project) => (project.createdAt && (!newest || project.createdAt > newest) ? project.createdAt : newest),
    undefined,
  );
  const progress = rows.length
    ? Math.round(rows.reduce((sum, project) => sum + (project.progressPercent ?? 0), 0) / rows.length)
    : 0;
  // Tổng giá trị hợp đồng của nhóm; không dự án nào có số (hay người xem không được xem tài chính) thì không có tổng.
  const contractValues = rows.flatMap((project) => (typeof project.contractValue === 'number' ? [project.contractValue] : []));
  const contractTotal = contractValues.length > 0 ? contractValues.reduce((sum, value) => sum + value, 0) : undefined;
  const allSelected = rows.length > 0 && rows.every((project) => selected.has(project.id));
  // Chọn một phần dự án trong nhóm: ô nhóm ở trạng thái nửa vời; chọn đủ mới đánh dấu đầy.
  const someSelected = !allSelected && rows.some((project) => selected.has(project.id));
  const groupCells: Record<ProjectColumn, ReactNode> = {
    select: (
        <td>
          <input
            type="checkbox"
            aria-label={`Chọn cả nhóm ${type}`}
            ref={(element) => {
              if (element) element.indeterminate = someSelected;
            }}
            checked={allSelected}
            onChange={() => onSelectMany(rows.map((project) => project.id), !allSelected)}
          />
        </td>
    ),
    index: <td />,
    project: (
        <th scope="row">
          <div className={styles.workCell}>
            <button type="button" className={styles.groupToggle} aria-expanded={!collapsed} onClick={onToggleGroup}>
              {collapsed ? <ChevronRight size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
              <Tooltip content={type}>
                <span className={styles.workTitle}>
                  {type}
                  <span className={styles.groupSummaryMuted}> · {rows.length} dự án</span>
                </span>
              </Tooltip>
            </button>
          </div>
        </th>
    ),
    group: <td />,
    contractValue: (
        <td className={styles.numeric}>
          {contractTotal === undefined ? (
            <span className={styles.groupSummaryMuted}>—</span>
          ) : (
            <Tooltip content={`Tổng giá trị hợp đồng (trước VAT) của ${rows.length} dự án trong nhóm`}>
              <span className={styles.groupSummaryText}>{formatVnd(contractTotal)}</span>
            </Tooltip>
          )}
        </td>
    ),
    customer: (
        <td>
          {customerCount > 0 ? (
            <span className={styles.groupSummaryText}>{customerCount} khách hàng</span>
          ) : (
            <span className={styles.groupSummaryMuted}>—</span>
          )}
        </td>
    ),
    tags: (
        <td>
          {tagCount > 0 ? (
            <span className={styles.groupSummaryText}>{tagCount} nhãn</span>
          ) : (
            <span className={styles.groupSummaryMuted}>—</span>
          )}
        </td>
    ),
    status: (
        <td>
          <GroupCounts counts={counts} unit="dự án" />
        </td>
    ),
    startDate: (
        <td>
          {earliestStart ? (
            <Tooltip content="Ngày bắt đầu sớm nhất trong nhóm">
              <span className={styles.groupSummaryText}>{formatDate(earliestStart)}</span>
            </Tooltip>
          ) : (
            <span className={styles.groupSummaryMuted}>—</span>
          )}
        </td>
    ),
    endDate: (
        <td>
          {counts.overdue > 0 ? (
            <span className={styles.groupOverdue}>Trễ hạn {counts.overdue}</span>
          ) : nextEnd ? (
            <Tooltip content="Hạn kết thúc gần nhất trong nhóm">
              <span className={styles.groupSummaryText}>{formatDate(nextEnd)}</span>
            </Tooltip>
          ) : (
            <span className={styles.groupSummaryMuted}>—</span>
          )}
        </td>
    ),
    progress: (
        <td>
          <Tooltip content={`Tiến độ trung bình của ${rows.length} dự án`}>
            <span className={styles.progressCell}>
              <span className={styles.progressTrack} aria-label={`Tiến độ trung bình ${progress}%`}>
                <span className={styles.progressFill} style={{ width: `${progress}%` }} />
              </span>
              <b>{progress}%</b>
            </span>
          </Tooltip>
        </td>
    ),
    createdAt: (
        <td>
          {newestCreated ? (
            <Tooltip content="Ngày tạo dự án mới nhất trong nhóm">
              <span className={styles.groupSummaryText}>{formatTimestampDate(newestCreated)}</span>
            </Tooltip>
          ) : (
            <span className={styles.groupSummaryMuted}>—</span>
          )}
        </td>
    ),
    actions: <td />,
  };
  return (
    <>
      {flat ? null : (
        <tr className={styles.groupRow}>
          {order.map((id) => (
            <Fragment key={id}>{groupCells[id]}</Fragment>
          ))}
        </tr>
      )}
      {collapsed
        ? null
        : rows.slice(0, shown).map((project, rowIndex) => (
            <ProjectRow
              key={project.id}
              project={project}
              rowIndex={rowIndex}
              checked={selected.has(project.id)}
              busy={savingId === project.id}
              returned={returnedId === project.id}
              active={quickId === project.id}
              customer={customerOf(project.customerId)}
              customerOptions={customerOptions}
              onPatch={onPatch}
              onEditTags={onEditTags}
              tagOf={tagOf}
              onToggle={onToggle}
              onMenu={onMenu}
              onOpen={onOpen}
              onQuick={onQuick}
              order={order}
              flat={flat}
              wrap={wrap}
              today={today}
            />
          ))}
      {!collapsed && shown < rows.length ? (
        <MoreRows
          colSpan={order.length}
          hidden={rows.length - shown}
          onMore={() => setLimit((current) => Math.max(current, shown) + ROW_BATCH)}
        />
      ) : null}
    </>
  );
}

interface ProjectRowProps {
  readonly project: ProjectSummary;
  /** Số thứ tự trong nhóm (cột STT), tính từ 0. */
  readonly rowIndex: number;
  readonly checked: boolean;
  /** Dòng đang lưu sau khi sửa trên bảng: khoá các ô sửa được. */
  readonly busy: boolean;
  /** Dự án vừa quay về từ trang chi tiết: đánh dấu "Vừa xem". */
  readonly returned: boolean;
  /** Dự án đang mở ở khung xem nhanh. */
  readonly active: boolean;
  readonly customer?: CustomerSummary;
  readonly customerOptions: readonly { value: string; label: string; description: string }[];
  readonly onPatch: PatchProject;
  readonly onEditTags: (id: string) => void;
  readonly tagOf: (tagId: string) => Tag | undefined;
  readonly onToggle: (id: string) => void;
  readonly onMenu: (id: string, at: { x: number; y: number }) => void;
  readonly onOpen: (id: string) => void;
  readonly onQuick: (id: string) => void;
  readonly order: readonly ProjectColumn[];
  readonly flat: boolean;
  readonly wrap: boolean;
  /** Hôm nay dạng `YYYY-MM-DD`, để tô ngày kết thúc đã quá hạn. */
  readonly today: string;
}

/**
 * Một dòng dự án. `memo`: tick một ô, mở khung xem nhanh hay lưu một dòng chỉ dựng lại đúng những dòng đổi, không cả nghìn
 * dòng (mọi prop là giá trị hoặc hàm ổn định từ trang cha).
 */
const ProjectRow = memo(function ProjectRow({
  project,
  rowIndex,
  checked,
  busy,
  returned,
  active,
  customer,
  customerOptions,
  onPatch,
  onEditTags,
  tagOf,
  onToggle,
  onMenu,
  onOpen,
  onQuick,
  order,
  flat,
  wrap,
  today,
}: ProjectRowProps) {
  const rowRef = useRef<HTMLTableRowElement>(null);
  // Dòng vừa thành dòng đang xem nhanh (bấm, phím mũi tên, hay vừa được dựng thêm để lộ ra): đưa vào khung nhìn nếu đang
  // khuất; dòng đang thấy thì `nearest` không cuộn gì.
  useEffect(() => {
    if (active) rowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);
  // Server vẫn kiểm quyền; ở đây chỉ khoá ô để người không có quyền khỏi bấm rồi nhận lỗi.
  // Dự án đã lưu trữ chỉ xem: muốn sửa phải mở lưu trữ (nút ở cuối dòng) trước.
  // Quyền quyết định CẤU TRÚC dòng (ô nhãn, nút); đang lưu (`busy`) chỉ khoá điều khiển, để dòng không đổi hình
  // và các cột không bị xê dịch.
  const canEdit = !project.archivedAt && Boolean(project.myPermissions?.includes('project.update_all'));
  const canEditStatus = !project.archivedAt && Boolean(project.myPermissions?.includes('project.update_status'));
  const statusChoices = projectStatusKeys()
    // Huỷ dự án đi qua hộp riêng (kèm lý do) ở trang chi tiết.
    .filter((status) => status !== 'cancelled' || project.status === 'cancelled')
    .map((status) => ({
      value: status,
      label: PROJECT_STATUS_LABELS[status],
      tone: PROJECT_STATUS_TONE[status],
    }));
  const cells: Record<ProjectColumn, ReactNode> = {
    select: (
      <td>
        <input
          type="checkbox"
          aria-label={`Chọn ${project.code}`}
          checked={checked}
          onChange={() => onToggle(project.id)}
        />
      </td>
    ),
    index: <td className={`${styles.numeric} ${styles.muted}`}>{rowIndex + 1}</td>,
    project: (
      <td>
        <div className={flat ? styles.workCell : `${styles.workCell} ${styles.workChild}`}>
          {flat ? null : <span className={styles.workIndent} aria-hidden />}
          <button
            type="button"
            className={styles.cellTitleButton}
            title="Bấm để xem nhanh, bấm đúp để mở trang dự án, bấm nút giữa chuột để mở tab mới"
            onClick={(event) => (event.ctrlKey || event.metaKey ? openProjectInNewTab(project.id) : onQuick(project.id))}
            onDoubleClick={() => onOpen(project.id)}
            onMouseDown={suppressMiddleAutoscroll}
            onAuxClick={(event) => {
              if (event.button !== 1) return;
              event.stopPropagation();
              openProjectInNewTab(project.id);
            }}
          >
            {/* Chỉ hiện tên dự án (mã ít ai nhớ, chiếm chỗ); mã vẫn tìm được và hiện khi rê chuột. */}
            <Tooltip content={`${project.name} · ${project.code}`}>
              <span className={styles.workTitle}>{project.name}</span>
            </Tooltip>
            {returned ? <span className={styles.returnedBadge}>Vừa xem</span> : null}
          </button>
        </div>
      </td>
    ),
    group: (
      <td>
        {project.projectType?.trim() ? (
          <Tooltip content={project.projectType.trim()}>
            <span className={styles.projectGroupCell}>{project.projectType.trim()}</span>
          </Tooltip>
        ) : (
          <span className={styles.muted}>—</span>
        )}
      </td>
    ),
    contractValue: (
      <td className={styles.numeric}>
        {typeof project.contractValue === 'number' ? formatVnd(project.contractValue) : (
          <span className={styles.muted}>—</span>
        )}
      </td>
    ),
    customer: (
      <td className={customer || !canEdit ? styles.inlineCell : `${styles.inlineCell} ${styles.emptyEdit}`}>
        {!customer && !canEdit ? (
          <span className={styles.muted}>—</span>
        ) : (
          <>
            {customer ? null : <span className={styles.emptyDash}>—</span>}
            {/* Chỉ hiện mã cho gọn; tên khách hàng hiện khi rê chuột vào mã (tooltip của chip, `title`). */}
            <ChipSelect
              label={`Khách hàng của ${project.code}`}
              title={customer?.name ?? 'Chưa gắn khách hàng'}
              value={project.customerId ?? ''}
              emptyLabel="Chọn khách hàng"
              options={customerOptions}
              lead={<Building2 size={13} aria-hidden />}
              maxWidth={150}
              disabled={!canEdit || busy}
              onChange={(value) =>
                onPatch(project.id, { customerId: value || null }, 'Không đổi được khách hàng.')
              }
            />
          </>
        )}
      </td>
    ),
    tags: (
      <td
        className={
          project.tagIds?.length || !canEdit ? styles.inlineCell : `${styles.inlineCell} ${styles.emptyEdit}`
        }
      >
        {project.tagIds?.length ? (
          <FitChips
            measureKey={project.tagIds.map((tagId) => tagOf(tagId)?.name ?? '').join('|')}
            wrapAll={wrap}
            chips={project.tagIds.flatMap((tagId) => {
              const tag = tagOf(tagId);
              if (!tag) return [];
              const color = tagColor(tag);
              return [
                <ChipButton
                  key={tagId}
                  tone={{ bg: `${color}14`, fg: color }}
                  title={`${tag.name}${canEdit ? ' · bấm để sửa nhãn' : ''}`}
                  onClick={canEdit && !busy ? () => onEditTags(project.id) : undefined}
                >
                  <span className={styles.chipDot} />
                  {/* Nhãn dài thì cắt gọn bằng "…" trong một dòng (chip luôn cao đều); rê chuột xem tên đầy đủ. */}
                  <span className={styles.chipText}>{tag.name}</span>
                </ChipButton>,
              ];
            })}
            more={(hidden) => (
              <Tooltip
                content={(project.tagIds ?? [])
                  .map((tagId) => tagOf(tagId)?.name)
                  .filter(Boolean)
                  .join(' · ')}
              >
                <span className={styles.chipMore}>+{hidden}</span>
              </Tooltip>
            )}
          />
        ) : canEdit ? (
          <>
            <span className={styles.emptyDash}>—</span>
            <ChipButton dashed label={`Gắn nhãn cho ${project.code}`} onClick={() => onEditTags(project.id)}>
              <TagIcon size={13} aria-hidden /> Gắn nhãn
            </ChipButton>
          </>
        ) : (
          <span className={styles.muted}>—</span>
        )}
      </td>
    ),
    status: (
      <td className={styles.inlineCell}>
        <ChipSelect
          label={`Trạng thái của ${project.code}`}
          value={project.status}
          options={statusChoices}
          dot
          disabled={!canEditStatus || busy}
          onChange={(status) =>
            onPatch(project.id, { status: status as ProjectStatus }, 'Không đổi được trạng thái dự án.')
          }
        />
      </td>
    ),
    startDate: (
      <td className={styles.nowrap}>
        {project.startDate ? formatDate(project.startDate) : <span className={styles.muted}>—</span>}
      </td>
    ),
    endDate: (
      <td className={styles.nowrap}>
        {project.endDate ? (
          isProjectOverdue(project, today, CLOSED_PROJECT_STATUSES) ? (
            <Tooltip content="Đã quá hạn kết thúc">
              <span className={styles.groupOverdue}>{formatDate(project.endDate)}</span>
            </Tooltip>
          ) : (
            formatDate(project.endDate)
          )
        ) : (
          <span className={styles.muted}>—</span>
        )}
      </td>
    ),
    progress: (
      <td>
        <ProjectProgressBar project={project} />
      </td>
    ),
    createdAt: (
      <td className={styles.nowrap}>
        {project.createdAt ? (
          <Tooltip content={`Tạo lúc ${formatDateTime(project.createdAt)}`}>
            <span>{formatTimestampDate(project.createdAt)}</span>
          </Tooltip>
        ) : (
          <span className={styles.muted}>—</span>
        )}
      </td>
    ),
    actions: (
      <td>
        <button
          type="button"
          className={styles.rowKebab}
          aria-label={`Thao tác với ${project.code}`}
          aria-haspopup="menu"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            onMenu(project.id, { x: box.left, y: box.bottom + 4 });
          }}
        >
          <MoreHorizontal size={16} aria-hidden />
        </button>
      </td>
    ),
  };
  return (
    <tr
      ref={rowRef}
      data-project-row={project.id}
      className={[
        quickStyles.quickRow,
        checked ? styles.rowSelected : '',
        returned ? styles.rowReturned : '',
        active ? quickStyles.rowActive : '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-current={active ? 'true' : undefined}
      onClick={(event) => {
        if (fromRowControl(event.target)) return;
        if (event.ctrlKey || event.metaKey) openProjectInNewTab(project.id);
        else onQuick(project.id);
      }}
      onMouseDown={(event) => {
        if (!fromRowControl(event.target)) suppressMiddleAutoscroll(event);
      }}
      onAuxClick={(event) => {
        if (event.button === 1 && !fromRowControl(event.target)) openProjectInNewTab(project.id);
      }}
      onDoubleClick={(event) => {
        if (!fromRowControl(event.target)) onOpen(project.id);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(project.id, { x: event.clientX, y: event.clientY });
      }}
    >
      {order.map((id) => (
        <Fragment key={id}>{cells[id]}</Fragment>
      ))}
    </tr>
  );
});

/**
 * Hàng cuối của nhóm còn dòng chưa dựng: tự dựng thêm khi cuộn tới gần (IntersectionObserver trên khung cuộn của bảng),
 * kèm nút bấm cho trình duyệt / công cụ không cuộn.
 */
function MoreRows({ colSpan, hidden, onMore }: { colSpan: number; hidden: number; onMore: () => void }) {
  const cell = useRef<HTMLTableCellElement>(null);
  const more = useRef(onMore);
  more.current = onMore;
  useEffect(() => {
    const element = cell.current;
    if (!element || typeof IntersectionObserver === 'undefined') return undefined;
    const root = element.closest(`.${styles.ledgerScroll}`);
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) more.current();
      },
      { root, rootMargin: '600px 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [hidden]);
  return (
    <tr>
      <td ref={cell} colSpan={colSpan} className={styles.emptyRow}>
        <button type="button" className={styles.linkButton} onClick={onMore}>
          Hiện thêm {Math.min(hidden, ROW_BATCH)} dự án (còn {hidden})
        </button>
      </td>
    </tr>
  );
}

/* ========================================================================= */

/** Hộp thoại chọn nhóm đích cho các dự án đang chọn. */
function MoveGroupDialog({
  open,
  count,
  initial,
  types,
  onClose,
  onMove,
}: {
  open: boolean;
  count: number;
  /** Nhóm hiện tại khi chỉ chuyển một dự án; rỗng khi nhiều dự án. */
  initial: string;
  types: readonly ProjectTypeOption[];
  onClose: () => void;
  onMove: (projectType: string) => Promise<void>;
}) {
  const [target, setTarget] = useState('');
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTarget(initial);
    setError(undefined);
    setSubmitting(false);
  }, [open, initial]);

  const submit = async () => {
    setError(undefined);
    setSubmitting(true);
    try {
      await onMove(target);
    } catch (cause) {
      setError(messageOf(cause, 'Không chuyển nhóm được.'));
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="Chuyển nhóm dự án"
      subtitle={`Đổi nhóm cho ${count} dự án đang chọn.`}
      submitLabel="Chuyển nhóm"
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field label="Nhóm đích">
        <Choice
          label="Nhóm đích"
          value={target}
          emptyOption="Chưa phân loại"
          options={types.map((type) => ({ value: type.name, label: type.name }))}
          onChange={setTarget}
        />
      </Field>
    </Dialog>
  );
}

/* ========================================================================= */

/** Hộp thoại gắn nhãn cho một hay nhiều dự án (mở từ menu chuột phải). */
function ProjectTagsDialog({
  open,
  projects,
  onClose,
  onSave,
}: {
  open: boolean;
  projects: readonly ProjectSummary[];
  onClose: () => void;
  onSave: (tagIds: readonly string[]) => Promise<void>;
}) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const single = projects.length === 1 ? projects[0] : undefined;

  useEffect(() => {
    if (!open) return;
    // Một dự án: sửa thẳng bộ nhãn hiện có. Nhiều dự án: chọn nhãn để thêm vào.
    setChosen(single ? [...(single.tagIds ?? [])] : []);
    setError(undefined);
    setSubmitting(false);
  }, [open, single]);

  const submit = async () => {
    setError(undefined);
    setSubmitting(true);
    try {
      await onSave(chosen);
    } catch (cause) {
      setError(messageOf(cause, 'Không lưu được nhãn.'));
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="Gắn nhãn dự án"
      subtitle={
        single
          ? `${single.code} · ${single.name}`
          : `${projects.length} dự án đang chọn · nhãn sẵn có được giữ`
      }
      submitLabel="Lưu"
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field label="Nhãn" hint="Gõ tên mới rồi Enter để tạo nhãn.">
        <TagPicker selected={chosen} onChange={setChosen} />
      </Field>
    </Dialog>
  );
}
