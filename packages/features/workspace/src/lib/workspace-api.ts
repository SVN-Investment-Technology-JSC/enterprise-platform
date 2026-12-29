import type {
  DeleteProjectRequest,
  DeletedProjectSummary,
  ProjectDeletionCheck,
  AddDependencyRequest,
  AddFolderRefRequest,
  AutoProjectUnit,
  AutoProjectUnitsPreview,
  AutoProjectUser,
  CalendarEvent,
  CalendarRangeResponse,
  ChangeWorkItemStatusRequest,
  ReportWorkItemProgressRequest,
  StandaloneTaskChecklistItem,
  StandaloneTaskProgressReport,
  WorkItemChecklistItem,
  WorkItemProgressReport,
  ChangeStandaloneTaskStatusRequest,
  CreateStandaloneTaskRequest,
  ReverseStandaloneTaskRequest,
  StandaloneTaskDetail,
  StandaloneTaskList,
  StandaloneTaskListScope,
  UpdateStandaloneTaskRequest,
  ReverseWorkItemRequest,
  ReverseProjectRequestRequest,
  ProjectRequest,
  ChatEntityType,
  ChatMessage,
  ChatMessageLocation,
  ChatThread,
  ProjectChatFeedPage,
  ProjectChatFeedQuery,
  ProjectChatThread,
  ChatTimelineFilter,
  ProjectChatTimeline,
  ReplyChatMessageRequest,
  CompleteUploadRequest,
  Contract,
  CostEntry,
  CostEntryList,
  CreateContractRequest,
  CreateCostEntryRequest,
  CreateCustomerRequest,
  CrmCustomerSearchResult,
  Customer,
  CustomerSummary,
  UpdateContractRequest,
  UpdateCustomerRequest,
  CreateDocumentRequest,
  CreateDocumentResponse,
  CreateEventRequest,
  CreateExternalReferenceRequest,
  CreateFolderRequest,
  EnsureFolderPathRequest,
  CloneProjectRequest,
  CloneProjectResult,
  CloneWorkItemRequest,
  CloneWorkItemResult,
  CreateProjectRequest,
  CreateProjectFromProposalRequest,
  ProjectFromProposalResponse,
  ProjectProposal,
  ProjectProposalErrorCode,
  ProjectProposalInput,
  CreateSavedFilterRequest,
  CreateTagRequest,
  UpdateTagRequest,
  CreateVersionRequest,
  CreateWorkItemRequest,
  DocumentAudience,
  DocumentBrowsePage,
  DocumentDetail,
  DocumentFolder,
  DocumentFolderHit,
  DocumentFolderNodePage,
  DocumentFolderRef,
  DocumentLink,
  DocumentSummary,
  DirectoryResponse,
  DocumentVersion,
  DownloadTicket,
  EventMutationResponse,
  EventParticipant,
  ExternalReference,
  ExternalReferenceList,
  LinkDocumentRequest,
  MoveWorkItemRequest,
  MyWorkFilter,
  MyWorkItemsPage,
  MyWorkOverview,
  MyWorkProjectLoad,
  MyWorkSearch,
  MyWorkSortKey,
  MyWorkStandalonePage,
  MyWorkSummary,
  Paged,
  Project,
  ProjectFinance,
  ProjectMember,
  ProjectSummary,
  ProjectArchiveSettings,
  ProjectCreatedResponse,
  ProjectCodePreview,
  ProjectCodeSettings,
  SaveWorkspaceLabelSettingsRequest,
  CustomReportDocument,
  ReportCenterCatalog,
  ReportCenterParams,
  ReportCenterSettingsView,
  ReportDocument,
  ReportExportFormat,
  ReportSection,
  SaveReportCenterSettingsRequest,
  CustomReportListItem,
  CustomReportParams,
  CustomReportSettingsView,
  SaveCustomReportSettingsRequest,
  WorkspaceLabelSettingsView,
  ProjectTypeOption,
  RecurrenceScope,
  ReportBundle,
  ReportItemKind,
  ReportItemList,
  RespondToEventRequest,
  SavedFilter,
  SavedFilterView,
  SendChatMessageRequest,
  SendChatMessageResponse,
  SetProjectMembersRequest,
  Tag,
  UnreadSummary,
  UpdateChatMessageRequest,
  UpdateEventRequest,
  UpdateFolderRequest,
  UpdateProjectFinanceRequest,
  UpdateProjectRequest,
  UpdateWorkItemCostRequest,
  UpdateWorkItemRequest,
  UploadTicket,
  WorkItem,
  WorkItemDependency,
  WorkItemStatusHistoryEntry,
  WorkItemTree,
  WorkItemProcedureRequest,
  WorkItemProcedureSteps,
  WorkspaceDocument,
  ProjectRequestList,
  UpdateWorkdayRulesRequest,
  WorkdayRuleSet,
  ProjectRoleList,
  SaveProjectRoleRequest,
  ProjectGroupList,
  ProjectReportGroupList,
  ProjectProposalSettings,
  ProjectProposalSettingsResponse,
  SaveProjectReportGroupsRequest,
  SetProjectReportGroupRequest,
  SaveProjectArchiveSettingsRequest,
  SaveProjectCodeRuleRequest,
  SaveProjectGroupRequest,
  SourceTransport,
  TransportSourceType,
  CreateRelatedObjectRequest,
  RelatedObject,
  RelatedObjectCandidateList,
  RelatedObjectKindList,
  RelatedObjectList,
  RelatedObjectCreateForm,
  RelatedObjectCreatePreview,
  RelatedObjectPreview,
  RelatedObjectRecordCreateRequest,
} from '@enterprise-platform/contracts-workspace';
import {
  MY_WORK_SEARCH_MAX_LENGTH,
  PROJECT_TABS_SETTING_KEY,
  WORKSPACE_ASSISTANT_OUTLINES,
  type ProjectTabConfig,
  type WorkspaceUserSettingResponse,
} from '@enterprise-platform/contracts-workspace';
import { askAssistantOutline, type AssistantOutlineReply } from '@enterprise-platform/feature-module-shell';
import { authFetch } from '@enterprise-platform/shared-ui';

const API = '/api/workspace/v1';

/**
 * Gặp 401 (làm mới phiên đã thất bại) thì mặc định đưa về trang đăng nhập (`/`). Cửa sổ của trợ lý máy tính tắt việc này: app tự xin
 * phiên mới khi nhận `session-expired`, không để cửa sổ nhỏ nhảy sang trang đăng nhập. Mặc định bật như cũ.
 */
let redirectOnUnauthenticated = true;
export function setRedirectOnUnauthenticated(enabled: boolean): void {
  redirectOnUnauthenticated = enabled;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // `authFetch` của shared-ui tự gắn cookie phiên và `x-csrf-token`, và tự làm
  // mới phiên một lần khi gặp 401 rồi phát lại request — nên ở đây không tự
  // đọc cookie hay tự chuyển hướng sớm nữa.
  const response = await authFetch(`${API}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  // Làm mới phiên vẫn không cứu được thì mới đưa về trang đăng nhập.
  if (response.status === 401) {
    if (redirectOnUnauthenticated) window.location.assign('/');
    throw new Error('unauthenticated');
  }
  // 204 không có body; gọi .json() sẽ ném lỗi parse.
  if (response.status === 204) return undefined as T;

  const body = await response.json();
  // Thân lỗi đã có `code` và `message` tiếng Việt, ném nguyên để màn hình
  // hiển thị thẳng, không cần dịch lại.
  if (!response.ok) throw body;
  return body as T;
}

export interface WorkspaceStatus {
  readonly tenantId: string;
  readonly schemaExists: boolean;
  readonly tablesReady: boolean;
  /** Quyền của người đang đăng nhập; chỉ dùng để ẩn hiện, server vẫn kiểm lại. */
  readonly capabilities?: {
    readonly isTenantAdmin: boolean;
    readonly canManage: boolean;
    readonly canWriteTasks: boolean;
    readonly canCancelProjects?: boolean;
    readonly canDeleteWorkItems?: boolean;
    readonly canReverseWorkItems?: boolean;
    readonly canWriteDocuments: boolean;
    readonly canDeleteDocuments: boolean;
    readonly canReadDocuments?: boolean;
    readonly canReadFinance?: boolean;
    readonly canWriteFinance?: boolean;
    readonly canExportReports?: boolean;
    readonly canCreateProjects?: boolean;
    readonly canWriteCustomers?: boolean;
    readonly canDeleteCustomers?: boolean;
    /** Giữ `workspace.project.admin`: thấy mọi dự án; được mở Thùng rác dự án và khôi phục dự án. */
    readonly canAdminProjects?: boolean;
    /** Tenant bật Bán hàng: khách hàng do Bán hàng quản lý (D1). Vắng (server cũ) là không. */
    readonly customersManagedByCrm?: boolean;
  };
}

/** Mức độ sẵn sàng của module cho tenant đang đăng nhập. */
export const loadWorkspaceStatus = () =>
  request<WorkspaceStatus>('/status', { cache: 'no-store' });

/**
 * Đường về Tenant Portal, dùng cho nút "← Trang chủ" trên thanh dọc.
 *
 * Portal đã bỏ tiền tố `/t/{slug}`: mỗi tenant có host riêng nên trang ứng
 * dụng nằm thẳng ở `/applications`.
 */
export async function loadTenantHomePath(): Promise<string> {
  try {
    const response = await authFetch('/api/auth/v1/me');
    if (!response.ok) return '/';
    return '/applications';
  } catch {
    return '/';
  }
}

/* =========================================================================
   DỰ ÁN VÀ CÔNG VIỆC (P1)
   ========================================================================= */

/** Danh sách dự án người dùng được xem. */
export const listProjects = (params: {
  search?: string;
  status?: string;
  projectType?: string;
  /** `exclude`: bỏ dự án lưu trữ; `only`: chỉ dự án lưu trữ; vắng: mọi dự án. */
  archived?: 'exclude' | 'only';
  page?: number;
  pageSize?: number;
} = {}) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const suffix = query.toString() ? `?${query}` : '';
  return request<Paged<ProjectSummary>>(`/projects${suffix}`, { cache: 'no-store' });
};

/** Một trang dự án "thường" (trang chi tiết lấy trang đầu để biết dự án nào mở sẵn). */
export const PROJECT_PAGE_SIZE = 60;

/** Trần số dòng mỗi trang của `GET /projects`, khớp `MAX_PAGE_SIZE` ở server (module workspace). */
export const PROJECT_LIST_MAX_PAGE_SIZE = 500;

/**
 * Cỡ trang khi gom ĐỦ danh sách dự án: 1000 dự án = 4 lượt gọi (trang đầu, rồi 3 trang song song) thay vì 17 lượt nối
 * đuôi nhau như với trang 60 dòng. Không lấy hẳn trần 500 để trang đầu về sớm (hiện dần được ngay).
 */
export const PROJECT_BULK_PAGE_SIZE = 250;

/** Số trang tải cùng lúc sau trang đầu: đủ nhanh mà không dồn cả pool kết nối DB của tenant (10) vào một người. */
export const PROJECT_PAGE_CONCURRENCY = 4;

export interface ListAllProjectsOptions {
  /**
   * Gọi mỗi khi về thêm một trang, với các dự án đã có theo đúng thứ tự trang (trang chưa về thì bỏ qua) và tổng số.
   * Để màn hình hiện dần, không phải chờ trang cuối.
   */
  readonly onProgress?: (items: readonly ProjectSummary[], total: number) => void;
  /** Huỷ: không gọi thêm trang nào, promise bị từ chối với `AbortError`. */
  readonly signal?: AbortSignal;
  readonly pageSize?: number;
  readonly concurrency?: number;
}

const abortError = () => {
  const error = new Error('Đã huỷ tải danh sách dự án.');
  error.name = 'AbortError';
  return error;
};

/**
 * Mọi dự án người dùng thấy được, gom qua từng trang.
 *
 * Trang đầu cho biết tổng số; các trang còn lại tải SONG SONG (tối đa `concurrency` lượt cùng lúc) rồi ghép lại đúng thứ
 * tự trang, bỏ dòng trùng (dự án vừa tạo đẩy dòng sang trang sau giữa hai lượt gọi). Một trang lỗi thì cả lần gom lỗi
 * (không trả danh sách thiếu mà tưởng là đủ) và không gọi thêm trang nào. Có trần số trang để một tenant cực lớn không
 * làm treo trang. Cỡ trang thật lấy theo server trả về: server cũ còn trần 60 thì tự chia trang theo 60.
 */
export async function listAllProjects(
  maxPages = 20,
  filter: { projectType?: string; archived?: 'exclude' | 'only' } = {},
  options: ListAllProjectsOptions = {},
): Promise<ProjectSummary[]> {
  const { onProgress, signal } = options;
  const requested = Math.min(
    Math.max(Math.trunc(options.pageSize ?? PROJECT_BULK_PAGE_SIZE) || 1, 1),
    PROJECT_LIST_MAX_PAGE_SIZE,
  );
  const concurrency = Math.max(Math.trunc(options.concurrency ?? PROJECT_PAGE_CONCURRENCY) || 1, 1);
  if (signal?.aborted) throw abortError();

  const first = await listProjects({ ...filter, page: 1, pageSize: requested });
  if (signal?.aborted) throw abortError();
  const pageSize = first.pageSize > 0 ? first.pageSize : requested;
  const lastPage = Math.min(Math.max(maxPages, 1), Math.max(Math.ceil(first.total / pageSize), 1));
  const pages: (readonly ProjectSummary[] | undefined)[] = [first.items];

  const collect = () => {
    const seen = new Set<string>();
    const items: ProjectSummary[] = [];
    for (const page of pages) {
      for (const project of page ?? []) {
        if (seen.has(project.id)) continue;
        seen.add(project.id);
        items.push(project);
      }
    }
    return items;
  };

  if (lastPage > 1) {
    onProgress?.(collect(), first.total);
    let next = 2;
    let failed = false;
    const worker = async () => {
      while (!failed && next <= lastPage) {
        if (signal?.aborted) throw abortError();
        const page = next;
        next += 1;
        try {
          pages[page - 1] = (await listProjects({ ...filter, page, pageSize })).items;
        } catch (cause) {
          failed = true;
          throw cause;
        }
        if (signal?.aborted) throw abortError();
        if (!failed) onProgress?.(collect(), first.total);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, lastPage - 1) }, worker));
  }
  return collect();
}

/** Cài đặt đóng hồ sơ: tự đóng khi mọi công việc đã xong (Có / Không). */
export const loadProjectArchiveSettings = () =>
  request<ProjectArchiveSettings>('/project-archive-settings', { cache: 'no-store' });

export const saveProjectArchiveSettings = (body: SaveProjectArchiveSettingsRequest) =>
  request<ProjectArchiveSettings>('/project-archive-settings', { method: 'PUT', body: JSON.stringify(body) });

/** Xem trước người sẽ được tự thêm theo cấu hình đang soạn (chưa lưu). Chỉ quản trị. */
export const previewAutoProjectUnits = (units: readonly AutoProjectUnit[], users: readonly AutoProjectUser[] = []) =>
  request<AutoProjectUnitsPreview>('/project-auto-units/preview', {
    method: 'POST',
    body: JSON.stringify({ units, users }),
  });

/** Đóng hồ sơ thủ công: dự án vào Lưu trữ, giữ nguyên trạng thái. */
export const archiveProject = (id: string) =>
  request<ProjectSummary>(`/projects/${id}/archive`, { method: 'POST' });

/** Mở lưu trữ: dự án về danh sách đang làm; dự án đã Hoàn thành thì về "Đang chạy". */
export const unarchiveProject = (id: string) =>
  request<ProjectSummary>(`/projects/${id}/unarchive`, { method: 'POST' });

/** Loại dự án đang dùng, kèm số dự án mỗi loại. */
export const listProjectTypes = () =>
  request<{ items: ProjectTypeOption[] }>('/project-types', { cache: 'no-store' });

/** Nhãn của cả tenant, gồm cả nhãn đã ngừng dùng (`isActive: false`). */
export const listTags = () => request<{ items: Tag[] }>('/tags', { cache: 'no-store' });

export const createTag = (body: CreateTagRequest) =>
  request<Tag>('/tags', { method: 'POST', body: JSON.stringify(body) });

/** Đổi tên, màu hay ẩn nhãn; chỉ quản trị viên. */
export const updateTag = (id: string, body: UpdateTagRequest) =>
  request<Tag>(`/tags/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

/** Xoá hẳn nhãn, gỡ khỏi mọi công việc và dự án; chỉ quản trị viên. */
export const removeTag = (id: string) => request<void>(`/tags/${id}`, { method: 'DELETE' });

/** Tên công việc đã dùng (mới nhất trước), gợi ý khi gõ tên công việc mới. */
export const listWorkItemTitles = () =>
  request<{ items: string[] }>('/work-item-titles', { cache: 'no-store' });

/** Mẫu lọc của tôi, cộng mẫu được chia sẻ trong dự án `projectId`. */
export const listSavedFilters = (view: SavedFilterView, projectId?: string) => {
  const query = new URLSearchParams({ view });
  if (projectId) query.set('projectId', projectId);
  return request<{ items: SavedFilter[] }>(`/saved-filters?${query}`, { cache: 'no-store' });
};

/** Lưu trùng tên với mẫu cũ của mình thì ghi đè mẫu đó. */
export const saveFilter = (body: CreateSavedFilterRequest) =>
  request<SavedFilter>('/saved-filters', { method: 'POST', body: JSON.stringify(body) });

export const removeSavedFilter = (id: string) =>
  request<void>(`/saved-filters/${id}`, { method: 'DELETE' });

export const getProject = (id: string) =>
  request<ProjectSummary>(`/projects/${id}`, { cache: 'no-store' });

export const createProject = (body: CreateProjectRequest) =>
  request<ProjectCreatedResponse>('/projects', { method: 'POST', body: JSON.stringify(body) });

/* ------------------------------------------------------------------ Tạo dự án từ hợp đồng */

const CONTRACT_OUTLINE_KEY = WORKSPACE_ASSISTANT_OUTLINES.project.key;
const SKIPPED_ERRORS: Readonly<Record<string, ProjectProposalErrorCode>> = {
  type: 'CONTRACT_FORMAT_UNSUPPORTED',
  size: 'CONTRACT_TOO_LARGE',
  long: 'CONTRACT_TOO_LONG',
  private: 'CONTRACT_PRIVATE',
  empty: 'CONTRACT_EMPTY',
};

/**
 * Nhờ Trợ lý đọc hợp đồng rồi lấy BẢN NHÁP khung dự án (máy chủ không ghi gì). `file` là tệp tải lên, `crmDocumentId` là tệp đính kèm
 * của hợp đồng Kinh doanh; vắng cả hai thì chỉ đọc dữ liệu hợp đồng Kinh doanh. Có thể mất vài phút; `signal` để người dùng huỷ chờ.
 */
export async function proposeProjectFromContract(
  source: { readonly file?: File; readonly crmContractId?: string; readonly crmDocumentId?: string },
  signal?: AbortSignal,
): Promise<ProjectProposal> {
  const { crmContractId, crmDocumentId } = source;
  const query = crmContractId ? `?crmContractId=${encodeURIComponent(crmContractId)}` : '';
  const input = await request<ProjectProposalInput>(`/project-proposals/input${query}`, { cache: 'no-store', signal });
  const file = source.file ?? (crmDocumentId ? `/api/crm/v1/documents/${encodeURIComponent(crmDocumentId)}/download` : undefined);
  const reading = await new Promise<AssistantOutlineReply>((resolve, reject) => {
    const stop = askAssistantOutline(CONTRACT_OUTLINE_KEY, { file, input }, resolve);
    const cancel = () => {
      stop();
      reject(new DOMException('aborted', 'AbortError'));
    };
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
  });
  if (reading.status !== 'ready') {
    throw { code: (reading.status === 'skipped' && SKIPPED_ERRORS[reading.reason]) || 'ASSISTANT_UNAVAILABLE' };
  }
  return request<ProjectProposal>('/project-proposals', { method: 'POST', body: JSON.stringify({ reading, crmContractId }), signal });
}

/** Tạo dự án, cây công việc và gắn hợp đồng từ bản nháp đã sửa. */
export const createProjectFromProposal = (body: CreateProjectFromProposalRequest) =>
  request<ProjectFromProposalResponse>('/projects/from-proposal', { method: 'POST', body: JSON.stringify(body) });

/** Hợp đồng Kinh doanh rút gọn cho hộp thoại tạo dự án (đọc bằng phiên của người dùng). */
export interface CrmContractBrief {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly customerName: string;
  readonly status: string;
}

/** Tệp đính kèm của hợp đồng Kinh doanh (phiên bản hiện hành). */
export interface CrmContractFile {
  readonly id: string;
  readonly name: string;
  readonly fileName: string;
  readonly sizeBytes: number | null;
}

async function crmGet<T>(path: string): Promise<T> {
  const response = await authFetch(`/api/crm/v1${path}`, { cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw body;
  return body as T;
}

export async function loadCrmContractBrief(id: string): Promise<CrmContractBrief> {
  const body = await crmGet<Partial<CrmContractBrief>>(`/contracts/${encodeURIComponent(id)}`);
  return {
    id: String(body.id ?? id),
    code: String(body.code ?? ''),
    title: String(body.title ?? ''),
    customerName: String(body.customerName ?? ''),
    status: String(body.status ?? ''),
  };
}

/** Chỉ tệp Word, PDF đã có phiên bản tải lên xong. */
export async function listCrmContractFiles(contractId: string): Promise<CrmContractFile[]> {
  const params = new URLSearchParams({ entityType: 'contract', entityId: contractId });
  const body = await crmGet<unknown>(`/documents?${params.toString()}`);
  const items = Array.isArray(body) ? body : Array.isArray((body as { items?: unknown })?.items) ? (body as { items: unknown[] }).items : [];
  return items.flatMap((entry) => {
    const doc = entry as { id?: unknown; name?: unknown; fileName?: unknown; sizeBytes?: unknown; currentVersionNo?: unknown };
    if (typeof doc.id !== 'string' || typeof doc.fileName !== 'string' || !doc.currentVersionNo) return [];
    if (!/\.(docx|doc|pdf)$/i.test(doc.fileName)) return [];
    return [{ id: doc.id, name: typeof doc.name === 'string' ? doc.name : doc.fileName, fileName: doc.fileName, sizeBytes: typeof doc.sizeBytes === 'number' ? doc.sizeBytes : null }];
  });
}

/** Nhân bản dự án (kể cả đã lưu trữ): thông tin chung, cây công việc và thành viên; xem `CloneProjectRequest`. */
export const cloneProject = (id: string, body: CloneProjectRequest) =>
  request<CloneProjectResult>(`/projects/${id}/clone`, { method: 'POST', body: JSON.stringify(body) });

export const updateProject = (id: string, body: UpdateProjectRequest) =>
  request<Project>(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

export const cancelProject = (id: string) =>
  request<Project>(`/projects/${id}`, { method: 'DELETE' });

/** Điều kiện xoá dự án đã huỷ: lý do chặn, cảnh báo, hậu quả. Server cũ (chưa có API) trả 404. */
export const getProjectDeleteCheck = (id: string) =>
  request<ProjectDeletionCheck>(`/projects/${id}/delete-check`, { cache: 'no-store' });

/** Xoá mềm dự án ĐÃ HUỶ (kèm lý do và mã xác nhận). Khôi phục được ở Thùng rác dự án. */
export const deleteProject = (id: string, body: DeleteProjectRequest) =>
  request<Project>(`/projects/${id}/delete`, { method: 'POST', body: JSON.stringify(body) });

/** Khôi phục dự án đã xoá mềm (quản trị). */
export const restoreProject = (id: string) =>
  request<Project>(`/projects/${id}/restore`, { method: 'POST' });

/** Thùng rác dự án (quản trị): dự án đã xoá mềm, mới xoá trước. */
export const listDeletedProjects = (params: { search?: string; page?: number; pageSize?: number } = {}) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const suffix = query.toString() ? `?${query}` : '';
  return request<Paged<DeletedProjectSummary>>(`/projects/trash${suffix}`, { cache: 'no-store' });
};

export const listMembers = (id: string) =>
  request<{ items: ProjectMember[] }>(`/projects/${id}/members`, { cache: 'no-store' });

export const setMembers = (id: string, body: SetProjectMembersRequest) =>
  request<{ items: ProjectMember[] }>(`/projects/${id}/members`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });

/** Toàn bộ cây WBS, trả phẳng kèm `parentId` và `depth`. */
export const listWorkItems = (projectId: string) =>
  request<WorkItemTree>(`/projects/${projectId}/work-items`, { cache: 'no-store' });

export const listProjectActivity = (projectId: string) =>
  request<{ items: WorkItemStatusHistoryEntry[] }>(`/projects/${projectId}/activity`, {
    cache: 'no-store',
  });

export const createWorkItem = (body: CreateWorkItemRequest) =>
  request<WorkItem>('/work-items', { method: 'POST', body: JSON.stringify(body) });

/** Nhân bản một công việc (kèm việc con) ngay dưới cùng cha; xem `CloneWorkItemRequest`. */
export const cloneWorkItem = (id: string, body: CloneWorkItemRequest) =>
  request<CloneWorkItemResult>(`/work-items/${id}/clone`, { method: 'POST', body: JSON.stringify(body) });

export const getWorkItem = (id: string) =>
  request<WorkItem>(`/work-items/${id}`, { cache: 'no-store' });

export const updateWorkItem = (id: string, body: UpdateWorkItemRequest) =>
  request<WorkItem>(`/work-items/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

/** Báo cáo tiến độ: server ghi lịch sử và đưa tiến độ, trạng thái của việc về khớp con số báo. */
export const reportWorkItemProgress = (id: string, body: ReportWorkItemProgressRequest) =>
  request<WorkItem>(`/work-items/${id}/progress-reports`, { method: 'POST', body: JSON.stringify(body) });

/** Đầu việc của công việc tính tiến độ theo đầu việc; mọi thao tác trả danh sách mới nhất. */
export const listWorkItemChecklist = (id: string) =>
  request<{ items: WorkItemChecklistItem[] }>(`/work-items/${id}/checklist`, { cache: 'no-store' });

export const addWorkItemChecklist = (id: string, titles: readonly string[]) =>
  request<{ items: WorkItemChecklistItem[] }>(`/work-items/${id}/checklist`, {
    method: 'POST',
    body: JSON.stringify({ titles }),
  });

export const updateWorkItemChecklistItem = (id: string, itemId: string, body: { title?: string; done?: boolean }) =>
  request<{ items: WorkItemChecklistItem[] }>(`/work-items/${id}/checklist/${itemId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const removeWorkItemChecklistItem = (id: string, itemId: string) =>
  request<{ items: WorkItemChecklistItem[] }>(`/work-items/${id}/checklist/${itemId}`, { method: 'DELETE' });

/** Báo cáo tiến độ Công việc khác: cùng chuẩn với việc trong dự án; trả chi tiết việc sau khi báo. */
export const reportStandaloneTaskProgress = (id: string, body: ReportWorkItemProgressRequest) =>
  request<StandaloneTaskDetail>(`/standalone-tasks/${id}/progress-reports`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const listStandaloneTaskProgressReports = (id: string) =>
  request<{ items: StandaloneTaskProgressReport[] }>(`/standalone-tasks/${id}/progress-reports`, {
    cache: 'no-store',
  });

export const listStandaloneTaskChecklist = (id: string) =>
  request<{ items: StandaloneTaskChecklistItem[] }>(`/standalone-tasks/${id}/checklist`, { cache: 'no-store' });

export const addStandaloneTaskChecklist = (id: string, titles: readonly string[]) =>
  request<{ items: StandaloneTaskChecklistItem[] }>(`/standalone-tasks/${id}/checklist`, {
    method: 'POST',
    body: JSON.stringify({ titles }),
  });

export const updateStandaloneTaskChecklistItem = (
  id: string,
  itemId: string,
  body: { title?: string; done?: boolean },
) =>
  request<{ items: StandaloneTaskChecklistItem[] }>(`/standalone-tasks/${id}/checklist/${itemId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const removeStandaloneTaskChecklistItem = (id: string, itemId: string) =>
  request<{ items: StandaloneTaskChecklistItem[] }>(`/standalone-tasks/${id}/checklist/${itemId}`, { method: 'DELETE' });

export const listWorkItemProgressReports = (id: string) =>
  request<{ items: WorkItemProgressReport[] }>(`/work-items/${id}/progress-reports`, { cache: 'no-store' });

export const changeWorkItemStatus = (id: string, body: ChangeWorkItemStatusRequest) =>
  request<WorkItem>(`/work-items/${id}/status`, { method: 'PATCH', body: JSON.stringify(body) });

/** Huỷ hiệu lực đơn từ đã duyệt: Workspace gửi yêu cầu sang module nguồn. */
export const reverseProjectRequest = (id: string, body: ReverseProjectRequestRequest) =>
  request<ProjectRequest>(`/project-requests/${id}/reverse`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

/** Huỷ hiệu lực công việc đã hoàn thành (chủ nhiệm dự án hoặc quản trị). */
export const reverseWorkItem = (id: string, body: ReverseWorkItemRequest) =>
  request<WorkItem>(`/work-items/${id}/reverse`, { method: 'POST', body: JSON.stringify(body) });

export const moveWorkItem = (id: string, body: MoveWorkItemRequest) =>
  request<WorkItem>(`/work-items/${id}/move`, { method: 'POST', body: JSON.stringify(body) });

/**
 * Xoá hẳn công việc (và cả nhánh con) — chỉ chủ nhiệm dự án. Khác với "Huỷ"
 * (đổi trạng thái sang Đã huỷ, mở lại được) ở `changeWorkItemStatus`.
 */
export const deleteWorkItem = (id: string) =>
  request<void>(`/work-items/${id}`, { method: 'DELETE' });

export const listDependencies = (id: string) =>
  request<{ items: WorkItemDependency[] }>(`/work-items/${id}/dependencies`, {
    cache: 'no-store',
  });

export const addDependency = (id: string, body: AddDependencyRequest) =>
  request<WorkItemDependency>(`/work-items/${id}/dependencies`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const removeDependency = (id: string, dependencyId: string) =>
  request<void>(`/work-items/${id}/dependencies/${dependencyId}`, { method: 'DELETE' });

/* =========================================================================
   KHÁCH HÀNG & HỢP ĐỒNG

   Khách hàng là chủ quản của dự án; mỗi khách hàng có nhiều hợp đồng. Dự án
   trỏ tới khách hàng qua `customerId` (xem `createProject`/`updateProject` —
   trường này đã nằm trong kiểu yêu cầu nên tự đi theo thân gửi lên).
   ========================================================================= */

/** Danh sách khách hàng; `query` lọc theo mã hoặc tên. */
export const listCustomers = (query?: string) => {
  const suffix = query ? `?query=${encodeURIComponent(query)}` : '';
  return request<CustomerSummary[]>(`/customers${suffix}`, { cache: 'no-store' });
};

/** Một khách hàng kèm toàn bộ hợp đồng của họ. */
export const getCustomer = (id: string) =>
  request<{ customer: Customer; contracts: Contract[] }>(`/customers/${id}`, {
    cache: 'no-store',
  });

export const createCustomer = (body: CreateCustomerRequest) =>
  request<Customer>('/customers', { method: 'POST', body: JSON.stringify(body) });

export const updateCustomer = (id: string, body: UpdateCustomerRequest) =>
  request<Customer>(`/customers/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

/** Chỉ xoá được khi khách hàng chưa có hợp đồng và dự án; server từ chối nếu còn. */
export const deleteCustomer = (id: string) =>
  request<void>(`/customers/${id}`, { method: 'DELETE' });

/**
 * Khách hàng ở Bán hàng để chọn cho dự án (D1). `enabled = false` khi tenant
 * không bật Bán hàng: dùng danh mục khách hàng Workspace như cũ.
 */
export const searchCrmCustomers = (search?: string) => {
  const suffix = search ? `?search=${encodeURIComponent(search)}` : '';
  return request<CrmCustomerSearchResult>(`/crm-customers${suffix}`, { cache: 'no-store' });
};

/** Chọn một khách Bán hàng: Workspace tạo hoặc gắn bản sao rồi trả bản sao để dự án trỏ tới. */
export const linkCrmCustomer = (crmCustomerId: string) =>
  request<Customer>(`/crm-customers/${encodeURIComponent(crmCustomerId)}/link`, {
    method: 'POST',
    body: JSON.stringify({}),
  });

export const listCustomerContracts = (id: string) =>
  request<Contract[]>(`/customers/${id}/contracts`, { cache: 'no-store' });

export const createContract = (body: CreateContractRequest) =>
  request<Contract>('/contracts', { method: 'POST', body: JSON.stringify(body) });

export const updateContract = (id: string, body: UpdateContractRequest) =>
  request<Contract>(`/contracts/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

export const deleteContract = (id: string) =>
  request<void>(`/contracts/${id}`, { method: 'DELETE' });

/* =========================================================================
   LỊCH BIỂU (P2)
   ========================================================================= */

/** Lịch trong một khoảng; `projectId` rỗng nghĩa là lịch của chính tôi. */
export const loadCalendar = (params: { from: string; to: string; projectId?: string }) => {
  const query = new URLSearchParams({ from: params.from, to: params.to });
  if (params.projectId) query.set('projectId', params.projectId);
  return request<CalendarRangeResponse>(`/calendar?${query}`, { cache: 'no-store' });
};

export const getEvent = (id: string) =>
  request<EventMutationResponse>(`/calendar/events/${id}`, { cache: 'no-store' });

export const createEvent = (body: CreateEventRequest) =>
  request<EventMutationResponse>('/calendar/events', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updateEvent = (id: string, body: UpdateEventRequest) =>
  request<EventMutationResponse>(`/calendar/events/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

/** `scope = 'single'` cần `occurrenceDate`: buổi nào của chuỗi bị huỷ. */
export const cancelEvent = (
  id: string,
  scope: RecurrenceScope = 'all',
  occurrenceDate?: string,
) => {
  const query = new URLSearchParams({ scope });
  if (occurrenceDate) query.set('occurrenceDate', occurrenceDate);
  return request<CalendarEvent>(`/calendar/events/${id}?${query}`, { method: 'DELETE' });
};

/** Danh bạ người trong tổ chức — tên, email, đơn vị. Không có quyền đi kèm. */
export const loadDirectory = () =>
  request<DirectoryResponse>('/directory', { cache: 'no-store' });

export const respondToEvent = (id: string, body: RespondToEventRequest) =>
  request<EventParticipant>(`/calendar/events/${id}/respond`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

/** Toàn bộ phụ thuộc của dự án; Gantt cần cả đồ thị trong một lời gọi. */
export const listProjectDependencies = (projectId: string) =>
  request<{ items: WorkItemDependency[] }>(`/projects/${projectId}/dependencies`, {
    cache: 'no-store',
  });

/* =========================================================================
   CHAT (P4)
   ========================================================================= */

/** Luồng tin của một node; node chưa ai nhắn vẫn trả luồng rỗng. */
/** `before` = id tin cũ nhất đang có, để lấy trang liền trước nó. */
export const loadChatThread = (
  entityType: ChatEntityType,
  entityId: string,
  before?: string,
  /** Id tin cần xem: lấy một lượt từ tin đó tới tin mới nhất (thay vì trang mới nhất). Bỏ qua khi có `before`. */
  until?: string,
) => {
  const params = new URLSearchParams();
  if (before) params.set('before', before);
  else if (until) params.set('until', until);
  const query = params.toString();
  return request<ChatThread>(`/chat/${entityType}/${entityId}${query ? `?${query}` : ''}`, { cache: 'no-store' });
};

/** Tin nhắn nằm ở node nào, để mở đúng việc hoặc dự án từ link thông báo nhắc tên. */
export const getChatMessageLocation = (messageId: string) =>
  request<ChatMessageLocation>(`/chat/messages/${encodeURIComponent(messageId)}/location`, { cache: 'no-store' });

export const sendChatMessage = (body: SendChatMessageRequest) =>
  request<SendChatMessageResponse>('/chat/messages', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const editChatMessage = (id: string, body: UpdateChatMessageRequest) =>
  request<ChatMessage>(`/chat/messages/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

export const deleteChatMessage = (id: string) =>
  request<ChatMessage>(`/chat/messages/${id}`, { method: 'DELETE' });

/**
 * Một trang danh sách công việc của dự án kèm tóm tắt trao đổi, chỉ để đọc: không đánh dấu đã đọc.
 * `page` bắt đầu từ 1; `pageSize` là một trong `CHAT_FEED_PAGE_SIZES`; `query` là từ khoá và bộ lọc.
 */
export const loadProjectChatFeed = (
  projectId: string,
  page: number,
  pageSize: number,
  query: ProjectChatFeedQuery = {},
) => {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (query.search) params.set('q', query.search);
  if (query.onlyWithChat) params.set('hasChat', '1');
  return request<ProjectChatFeedPage>(`/projects/${projectId}/chat-feed?${params}`, { cache: 'no-store' });
};

/**
 * Trao đổi của một công việc, chỉ để đọc: không đánh dấu đã đọc. Không có `before` thì là các tin mới nhất;
 * có `before` (id tin cũ nhất đang có) thì là trang liền trước nó.
 */
export const loadProjectChatThread = (projectId: string, workItemId: string, before?: string) =>
  request<ProjectChatThread>(
    `/projects/${projectId}/chat-feed/${workItemId}${before ? `?before=${encodeURIComponent(before)}` : ''}`,
    { cache: 'no-store' },
  );

/**
 * Tin của mọi công việc trong dự án xếp chung theo giờ, chỉ để đọc: không đánh dấu đã đọc. Không có `before`
 * thì là các tin mới nhất; có `before` (id tin cũ nhất đang có) thì là trang liền trước nó.
 */
export const loadProjectChatTimeline = (projectId: string, before?: string, filter: ChatTimelineFilter = {}) => {
  const params = new URLSearchParams();
  if (before) params.set('before', before);
  if (filter.q) params.set('q', filter.q);
  if (filter.authors?.length) params.set('authors', filter.authors.join(','));
  if (filter.nodes?.length) params.set('nodes', filter.nodes.join(','));
  if (filter.mentionsMe) params.set('mentionsMe', '1');
  if (filter.hasAttachment) params.set('hasAttachment', '1');
  if (filter.from) params.set('from', filter.from);
  if (filter.to) params.set('to', filter.to);
  const query = params.toString();
  return request<ProjectChatTimeline>(`/projects/${projectId}/chat-timeline${query ? `?${query}` : ''}`, {
    cache: 'no-store',
  });
};

/** Trả lời một tin; câu trả lời nằm trong kênh của chính tin đó. */
export const replyChatMessage = (messageId: string, body: ReplyChatMessageRequest) =>
  request<SendChatMessageResponse>(`/chat/messages/${messageId}/reply`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

/** Số tin chưa đọc của cả cây, một lời gọi cho mọi node. */
export const loadUnread = (projectId: string) =>
  request<UnreadSummary>(`/projects/${projectId}/unread`, { cache: 'no-store' });

/**
 * Id của người đang đăng nhập.
 *
 * Chat cần biết tin nào là của mình để canh phải và cho phép sửa, xoá. Guard
 * đã gắn danh tính vào mỗi request phía server, nhưng giao diện vẫn phải tự
 * hỏi một lần — không có endpoint nào của Workspace trả về nó.
 */
export async function loadCurrentUserId(): Promise<string> {
  try {
    const response = await authFetch('/api/auth/v1/me');
    if (!response.ok) return '';
    const principal = (await response.json()) as { userId?: string; id?: string };
    return principal.userId ?? principal.id ?? '';
  } catch {
    return '';
  }
}

/* =========================================================================
   TÀI LIỆU (P5)
   ========================================================================= */

export const listFolders = (projectId?: string) => {
  const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
  return request<{ items: DocumentFolder[] }>(`/folders${query}`, { cache: 'no-store' });
};

/**
 * Gỡ một thư mục rỗng khỏi cây. Thư mục dự án: thành viên dự án; kho cấp đơn
 * vị: cần quyền xoá, mặc định chỉ quản trị tenant.
 */
export const removeFolder = (id: string) =>
  request<void>(`/folders/${id}`, { method: 'DELETE' });

export const createFolder = (body: CreateFolderRequest) =>
  request<DocumentFolder>('/folders', { method: 'POST', body: JSON.stringify(body) });

/** Đổi tên hoặc chuyển thư mục; `parentId: null` là đưa về gốc. */
export const updateFolder = (id: string, body: UpdateFolderRequest) =>
  request<DocumentFolder>(`/folders/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

/**
 * Dọn sẵn `<thư mục gốc>/<dự án>/<công việc>` rồi trả về thư mục lá.
 *
 * Người dùng chỉ chọn thư mục gốc; các cấp còn lại server tự tạo nếu thiếu và
 * dùng lại nếu đã có.
 */
export const ensureFolderPath = (body: EnsureFolderPathRequest) =>
  request<DocumentFolder>('/folders/ensure-path', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const listDocuments = (params: {
  projectId?: string;
  folderId?: string;
  status?: string;
  audience?: DocumentAudience;
  search?: string;
  linkedType?: string;
  linkedId?: string;
  kind?: string;
  mine?: boolean;
  sort?: 'updated' | 'name';
  dir?: 'asc' | 'desc';
  /** Có `limit` thì server trả một trang (kèm `total`); không có thì trả toàn bộ trong phạm vi. */
  offset?: number;
  limit?: number;
} = {}) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '' && value !== false) query.set(key, String(value));
  }
  const suffix = query.toString() ? `?${query}` : '';
  return request<{ items: DocumentSummary[]; total?: number; offset?: number; limit?: number }>(
    `/documents${suffix}`,
    { cache: 'no-store' },
  );
};

const queryOf = (params: Record<string, string | number | boolean | undefined>) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '' && value !== false) query.set(key, String(value));
  }
  return query.toString() ? `?${query}` : '';
};

/** Cây thư mục theo cấp: gốc (không tham số), con của `parentId`, hoặc thư mục cấp dự án của `projectId`. */
export const listFolderTree = (params: {
  parentId?: string;
  projectId?: string;
  search?: string;
  offset?: number;
  limit?: number;
} = {}) =>
  request<DocumentFolderNodePage>(`/folders/tree${queryOf(params)}`, { cache: 'no-store' });

/** Tìm thư mục theo tên kèm đường dẫn: ô lọc của cây và hộp chọn thư mục. */
export const searchFolders = (params: {
  search?: string;
  projectId?: string;
  sharedOnly?: boolean;
  maxDepth?: number;
  excludeBranchOf?: string;
  limit?: number;
} = {}) =>
  request<{ items: DocumentFolderHit[] }>(`/folders/search${queryOf(params)}`, { cache: 'no-store' });

/** Một trang của vị trí đang mở (thư mục con rồi tài liệu), hoặc danh sách phẳng khi có tìm/lọc. */
export const browseDocuments = (params: {
  parentId?: string;
  projectId?: string;
  search?: string;
  kind?: string;
  mine?: boolean;
  audience?: DocumentAudience;
  linkedType?: string;
  linkedId?: string;
  sort?: 'updated' | 'name';
  dir?: 'asc' | 'desc';
  offset?: number;
  limit?: number;
} = {}) =>
  request<DocumentBrowsePage>(`/documents/browse${queryOf(params)}`, { cache: 'no-store' });

export const getDocument = (id: string) =>
  request<DocumentDetail>(`/documents/${id}`, { cache: 'no-store' });

/** Chặng 1: ghi siêu dữ liệu, nhận URL ký trước. */
export const createDocument = (body: CreateDocumentRequest) =>
  request<CreateDocumentResponse>('/documents', { method: 'POST', body: JSON.stringify(body) });

export const createDocumentVersion = (id: string, body: CreateVersionRequest) =>
  request<UploadTicket>(`/documents/${id}/versions`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

/** Chặng 3: báo đã `PUT` xong, để phiên bản thôi hiện "Chưa tải lên xong". */
export const completeUpload = (id: string, versionId: string, body: CompleteUploadRequest) =>
  request<DocumentVersion>(`/documents/${id}/versions/${versionId}/complete`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

/**
 * `preview`: URL mở ngay trong trình duyệt, nhật ký ghi là "xem". `pdf`: bản PDF do máy chủ chuyển từ tệp Office đời cũ (.doc, .xls,
 * .ppt...); chưa bật chuyển đổi hoặc chuyển lỗi thì ném lỗi tiếng Việt của máy chủ.
 */
export const getDownloadTicket = (
  id: string,
  versionId?: string,
  mode: 'download' | 'preview' | 'pdf' = 'download',
) => {
  const query = new URLSearchParams();
  if (versionId) query.set('versionId', versionId);
  if (mode === 'preview' || mode === 'pdf') query.set('mode', mode);
  const suffix = query.toString() ? `?${query}` : '';
  return request<DownloadTicket>(`/documents/${id}/download${suffix}`, { cache: 'no-store' });
};

export const lockDocument = (id: string) =>
  request<WorkspaceDocument>(`/documents/${id}/lock`, { method: 'POST' });

export const unlockDocument = (id: string) =>
  request<WorkspaceDocument>(`/documents/${id}/unlock`, { method: 'POST' });

export const archiveDocument = (id: string) =>
  request<WorkspaceDocument>(`/documents/${id}`, { method: 'DELETE' });

/** Đổi phân loại nội bộ/khách hàng của tài liệu. */
export const setDocumentAudience = (id: string, audience: DocumentAudience) =>
  request<WorkspaceDocument>(`/documents/${id}/audience`, {
    method: 'PATCH',
    body: JSON.stringify({ audience }),
  });

export const linkDocument = (id: string, body: LinkDocumentRequest) =>
  request<DocumentLink>(`/documents/${id}/links`, { method: 'POST', body: JSON.stringify(body) });

export const unlinkDocument = (id: string, linkId: string) =>
  request<void>(`/documents/${id}/links/${linkId}`, { method: 'DELETE' });

/** Cho tài liệu hiện thêm ở một thư mục khác, không nhân bản tệp. */
export const addFolderRef = (id: string, body: AddFolderRefRequest) =>
  request<DocumentFolderRef>(`/documents/${id}/folder-refs`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const removeFolderRef = (id: string, refId: string) =>
  request<void>(`/documents/${id}/folder-refs/${refId}`, { method: 'DELETE' });

/**
 * Chặng 2: đẩy tệp thẳng lên kho lưu trữ.
 *
 * KHÔNG đi qua API server và KHÔNG kèm cookie phiên — URL đã ký tự mang
 * quyền, gửi thêm cookie sang một host khác chỉ làm rò rỉ phiên.
 */
export async function uploadToStorage(
  uploadUrl: string,
  file: File,
  contentType: string,
): Promise<void> {
  const response = await fetch(uploadUrl, {
    method: 'PUT',
    body: file,
    headers: { 'content-type': contentType },
  });
  if (!response.ok) {
    throw { code: 'UPLOAD_FAILED', message: `Tải tệp lên thất bại (${response.status}).` };
  }
}

/* =========================================================================
   CÔNG VIỆC CỦA TÔI (P6)
   ========================================================================= */

/**
 * Tổng hợp của riêng người đang đăng nhập.
 *
 * Cố ý không nhận tham số nào: danh tính do guard xác định ở phía server.
 * Truyền `userId` lên cũng vô nghĩa vì không endpoint nào đọc tới nó.
 */
export const loadMyWork = () => request<MyWorkSummary>('/my-work', { cache: 'no-store' });

/** Bộ lọc và cách xếp thành chuỗi truy vấn; giá trị rỗng thì bỏ qua. */
const myWorkParams = (
  filter: Pick<MyWorkFilter, 'status' | 'priority' | 'focus'>,
  sort: MyWorkSortKey,
  search?: MyWorkSearch,
) => {
  const params = new URLSearchParams();
  if (filter.status) params.set('status', filter.status);
  if (filter.priority) params.set('priority', filter.priority);
  if (filter.focus) params.set('focus', filter.focus);
  params.set('sort', sort);
  appendMyWorkSearch(params, search);
  return params;
};

/** Điều kiện tìm thành chuỗi truy vấn: q, fields (csv), personIds (csv); chữ tìm rỗng thì bỏ qua. */
const appendMyWorkSearch = (params: URLSearchParams, search?: MyWorkSearch) => {
  const q = search?.q?.trim().slice(0, MY_WORK_SEARCH_MAX_LENGTH);
  if (!search || !q) return;
  params.set('q', q);
  if (search.fields && search.fields.length > 0) params.set('fields', search.fields.join(','));
  if (search.personIds && search.personIds.length > 0) params.set('personIds', search.personIds.slice(0, 200).join(','));
};

/** "Công việc của tôi" theo trang: số liệu, nhóm dự án (chỉ số tổng hợp), nhắc tên, thẻ module khác. */
export const loadMyWorkOverview = (filter: MyWorkFilter, sort: MyWorkSortKey, search: MyWorkSearch | undefined = filter.search) => {
  const params = myWorkParams(filter, sort, search);
  if (filter.projectId) params.set('projectId', filter.projectId);
  return request<MyWorkOverview>(`/my-work/overview?${params}`, { cache: 'no-store' });
};

/** Số việc còn mở của tôi theo dự án (rút gọn), cho các tab vai trò ở danh sách dự án. */
export const loadMyWorkProjectLoad = () =>
  request<MyWorkProjectLoad>('/my-work/project-load', { cache: 'no-store' });

/**
 * Tab Danh sách dự án đã tuỳ chỉnh của CHÍNH người đang đăng nhập (kho tuỳ chọn riêng của người dùng, theo người dùng sang
 * máy / trình duyệt / app khác). `value` rỗng khi chưa lưu lần nào.
 */
export const loadProjectTabSetting = () =>
  request<WorkspaceUserSettingResponse<ProjectTabConfig>>(`/me/settings/${PROJECT_TABS_SETTING_KEY}`, { cache: 'no-store' });

export const saveProjectTabSetting = (value: ProjectTabConfig) =>
  request<WorkspaceUserSettingResponse<ProjectTabConfig>>(`/me/settings/${PROJECT_TABS_SETTING_KEY}`, {
    method: 'PUT',
    body: JSON.stringify({ value }),
  });

/** Một trang dòng việc của MỘT dự án (page tính từ 1). */
export const loadMyWorkGroupItems = (
  projectId: string,
  filter: Pick<MyWorkFilter, 'status' | 'priority' | 'focus'>,
  sort: MyWorkSortKey,
  page: number,
  pageSize: number,
  search?: MyWorkSearch,
) => {
  const params = myWorkParams(filter, sort, search);
  params.set('page', String(page));
  params.set('pageSize', String(pageSize));
  return request<MyWorkItemsPage>(`/my-work/projects/${projectId}/items?${params}`, { cache: 'no-store' });
};

/** Một trang việc ngoài dự án của tôi. */
export const loadMyWorkStandalonePage = (
  sort: MyWorkSortKey,
  page: number,
  pageSize: number,
  search?: MyWorkSearch,
  focus?: MyWorkFilter['focus'],
) => {
  const params = new URLSearchParams({ sort, page: String(page), pageSize: String(pageSize) });
  if (focus) params.set('focus', focus);
  appendMyWorkSearch(params, search);
  return request<MyWorkStandalonePage>(`/my-work/standalone?${params}`, { cache: 'no-store' });
};

/* Công việc ngoài dự án */

export const listStandaloneTasks = (scope: StandaloneTaskListScope) =>
  request<StandaloneTaskList>(`/standalone-tasks?scope=${scope}`, { cache: 'no-store' });

export const getStandaloneTask = (id: string) =>
  request<StandaloneTaskDetail>(`/standalone-tasks/${id}`, { cache: 'no-store' });

/** Tài liệu đã gắn vào việc; tải xuống và xem trước dùng `getDownloadTicket` như tài liệu thường. */
export const listStandaloneTaskDocuments = (id: string) =>
  request<{ items: DocumentSummary[] }>(`/standalone-tasks/${id}/documents`, { cache: 'no-store' });

export const createStandaloneTask = (body: CreateStandaloneTaskRequest) =>
  request<StandaloneTaskDetail>('/standalone-tasks', {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const updateStandaloneTask = (id: string, body: UpdateStandaloneTaskRequest) =>
  request<StandaloneTaskDetail>(`/standalone-tasks/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const changeStandaloneTaskStatus = (id: string, body: ChangeStandaloneTaskStatusRequest) =>
  request<StandaloneTaskDetail>(`/standalone-tasks/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

/** Huỷ hiệu lực việc ngoài dự án đã hoàn thành (người giao). */
export const reverseStandaloneTask = (id: string, body: ReverseStandaloneTaskRequest) =>
  request<StandaloneTaskDetail>(`/standalone-tasks/${id}/reverse`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const deleteStandaloneTask = (id: string) =>
  request<void>(`/standalone-tasks/${id}`, { method: 'DELETE' });

/**
 * Người đang đăng nhập có phải quản trị viên tenant không.
 *
 * Chỉ dùng để hiện dải giải thích trên trang "Công việc của tôi" — màn đó
 * luôn lọc theo chính người dùng, kể cả với quản trị viên, nên cần nói rõ
 * kẻo họ tưởng dữ liệu bị lọc sai. **Không** dùng cho bất kỳ quyết định
 * phân quyền nào: quyền do server xác định.
 */
export async function loadIsTenantAdmin(): Promise<boolean> {
  try {
    const response = await authFetch('/api/auth/v1/me');
    if (!response.ok) return false;
    const principal = (await response.json()) as { roles?: string[]; systemRole?: string };
    return (
      principal.systemRole === 'tenant-admin' ||
      (principal.roles ?? []).includes('tenant-admin')
    );
  } catch {
    return false;
  }
}

/* =========================================================================
   BÁO CÁO (P7)
   ========================================================================= */

/**
 * Ba báo cáo cộng khối "Của tôi".
 *
 * `projectIds` chỉ **thu hẹp** phạm vi mà server đã suy từ vai trò, không mở
 * rộng nó. Lọc một dự án không tham gia sẽ nhận `403`.
 */
/** Tham số chung của báo cáo: kỳ và các bộ lọc. */
export interface ReportParams {
  from?: string;
  to?: string;
  projectIds?: readonly string[];
  /** Tên nhóm dự án; `REPORT_NO_GROUP` là "Chưa phân nhóm". */
  groups?: readonly string[];
  tagIds?: readonly string[];
  /** Người phụ trách hoặc cùng làm. */
  userId?: string;
}

const reportQuery = (params: ReportParams) => {
  const query = new URLSearchParams();
  if (params.from) query.set('from', params.from);
  if (params.to) query.set('to', params.to);
  if (params.projectIds?.length) query.set('projectIds', params.projectIds.join(','));
  if (params.groups?.length) query.set('groups', params.groups.join(','));
  if (params.tagIds?.length) query.set('tagIds', params.tagIds.join(','));
  if (params.userId) query.set('userId', params.userId);
  return query;
};

/** Các phần, trường của báo cáo chuẩn để chọn nội dung xuất. */
export const loadStandardReportSections = async (params: ReportParams) =>
  (await request<{ sections: readonly ReportSection[] }>(`/report-files/standard/sections?${reportQuery(params)}`, { cache: 'no-store' })).sections;

/** Tệp báo cáo chuẩn, cùng kỳ và bộ lọc với màn hình; `hidden` là các phần, trường không đưa vào tệp. */
export const fetchStandardReportFile = (params: ReportParams, hidden: ReadonlySet<string>, format: ReportExportFormat) => {
  const query = reportQuery(params);
  return fetchReportFile(`/report-files/standard/export?${withExportOptions(query, hidden, format)}`, format);
};

export const loadReports = (params: ReportParams = {}) => {
  const query = reportQuery(params);
  const suffix = query.toString() ? `?${query}` : '';
  return request<ReportBundle>(`/reports${suffix}`, { cache: 'no-store' });
};

/** Danh sách việc đứng sau một con số trên báo cáo. */
export const loadReportItems = (
  params: ReportParams & {
    kind: ReportItemKind;
    assigneeUserId?: string;
    status?: string;
    priority?: string;
  },
) => {
  const query = reportQuery(params);
  query.set('kind', params.kind);
  if (params.assigneeUserId) query.set('assigneeUserId', params.assigneeUserId);
  if (params.status) query.set('status', params.status);
  if (params.priority) query.set('priority', params.priority);
  return request<ReportItemList>(`/reports/items?${query}`, { cache: 'no-store' });
};

/* =========================================================================
   LIÊN MODULE (P8)
   ========================================================================= */

/** Mọi con trỏ của dự án; cây dùng để hiện badge "Chưa mở được quy trình". */
export const listProjectExternalReferences = (projectId: string) =>
  request<ExternalReferenceList>(`/projects/${projectId}/external-references`, {
    cache: 'no-store',
  });

export const listWorkItemLinks = (workItemId: string) =>
  request<ExternalReferenceList>(`/work-items/${workItemId}/links`, { cache: 'no-store' });

/** Các bước hồ sơ quy trình gắn với công việc trong dự án (Workspace đọc phía server). */
export const getWorkItemProcedureSteps = (id: string) =>
  request<WorkItemProcedureSteps>(`/work-items/${id}/procedure-steps`, { cache: 'no-store' });

/** Các bước hồ sơ quy trình gắn với công việc độc lập. */
export const getStandaloneTaskProcedureSteps = (id: string) =>
  request<WorkItemProcedureSteps>(`/standalone-tasks/${id}/procedure-steps`, { cache: 'no-store' });

/** Bước 5: lưu con trỏ vừa nhận từ module khác. Lặp lại được. */
export const linkWorkItem = (workItemId: string, body: CreateExternalReferenceRequest) =>
  request<ExternalReference>(`/work-items/${workItemId}/links`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

/**
 * Gửi (lại) yêu cầu mở hồ sơ quy trình cho công việc. Workspace chỉ ghi yêu
 * cầu và phát sự kiện; module Quy trình tự mở hồ sơ rồi báo về.
 */
export const requestWorkItemProcedure = (workItemId: string, definitionId: string) =>
  request<WorkItemProcedureRequest>(`/work-items/${workItemId}/procedure-request`, {
    method: 'POST',
    body: JSON.stringify({ definitionId }),
  });

/** Đổi hồ sơ quy trình đã mở nhầm sang quy trình khác; công việc giữ nguyên. */
export const changeWorkItemProcedure = (id: string, definitionId: string) =>
  request<WorkItemProcedureRequest>(`/work-items/${id}/procedure/change`, {
    method: 'POST',
    body: JSON.stringify({ definitionId }),
  });

export const unlinkWorkItem = (workItemId: string, referenceId: string) =>
  request<void>(`/work-items/${workItemId}/links/${referenceId}`, { method: 'DELETE' });

/* =========================================================================
   ĐỐI TƯỢNG LIÊN QUAN

   Người dùng gắn dự án hay công việc với hồ sơ ở module khác (báo giá, hợp
   đồng...). Workspace chỉ lưu con trỏ và nhãn ngắn; thông tin đầy đủ đọc từ
   module gốc mỗi lần xem. Module công ty không dùng thì danh sách loại không
   có nó: giao diện phải chạy được với danh sách loại rỗng.
   ========================================================================= */

/** Loại hồ sơ người dùng gắn được, gom từ các module công ty đang dùng mà người này vào được. */
export const listRelatedObjectKinds = () =>
  request<RelatedObjectKindList>('/related-objects/kinds', { cache: 'no-store' });

/**
 * Tìm hồ sơ của một loại để chọn; `q` rỗng thì module gốc trả các hồ sơ gần đây. `filters`: lọc của ô tham chiếu trong
 * form tạo nhanh (gửi thành `f.<tham số>`), module gốc chỉ đọc tham số nó biết.
 */
export const searchRelatedObjects = (kind: string, q = '', filters?: Readonly<Record<string, string>>) => {
  const params = new URLSearchParams({ kind, q: q.trim() });
  for (const [param, value] of Object.entries(filters ?? {})) params.set(`f.${param}`, value);
  return request<RelatedObjectCandidateList>(`/related-objects/search?${params}`, { cache: 'no-store' });
};

/** Liên kết của dự án, gồm cả liên kết gắn ở từng công việc. */
export const listProjectRelatedObjects = (projectId: string) =>
  request<RelatedObjectList>(`/projects/${projectId}/related-objects`, { cache: 'no-store' });

export const listWorkItemRelatedObjects = (workItemId: string) =>
  request<RelatedObjectList>(`/work-items/${workItemId}/related-objects`, { cache: 'no-store' });

export const addProjectRelatedObject = (projectId: string, body: CreateRelatedObjectRequest) =>
  request<RelatedObject>(`/projects/${projectId}/related-objects`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const addWorkItemRelatedObject = (workItemId: string, body: CreateRelatedObjectRequest) =>
  request<RelatedObject>(`/work-items/${workItemId}/related-objects`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

/** Gỡ liên kết; hồ sơ gốc ở module kia không đổi. */
export const removeRelatedObject = (id: string) =>
  request<void>(`/related-objects/${encodeURIComponent(id)}`, { method: 'DELETE' });

/** Form tạo nhanh do module gốc mô tả (chỉ loại có `create`). Không có quyền tạo thì lỗi mang câu của module gốc. */
export const getRelatedObjectCreateForm = (kind: string) =>
  request<RelatedObjectCreateForm>(`/related-objects/create-form?${new URLSearchParams({ kind })}`, {
    cache: 'no-store',
  });

/** Bản xem trước theo giá trị một ô có `preview` của form tạo nhanh (ví dụ dòng hàng sẽ nhận từ báo giá). */
export const getRelatedObjectCreatePreview = (kind: string, field: string, value: string) =>
  request<RelatedObjectCreatePreview>(`/related-objects/create-preview?${new URLSearchParams({ kind, field, value })}`, {
    cache: 'no-store',
  });

/**
 * Tạo hồ sơ ở module gốc dưới phiên người dùng; hồ sơ chưa gắn vào đâu. Lỗi 409 `RELATED_OBJECT_CONFIRM_REQUIRED` kèm
 * `warnings`: gửi lại với `confirm: true` sau khi người dùng xác nhận.
 */
export const createRelatedObjectRecord = (kind: string, body: RelatedObjectRecordCreateRequest) =>
  request<RelatedObjectPreview>(`/related-objects/create?${new URLSearchParams({ kind })}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

/* =========================================================================
   TÀI CHÍNH (P9)
   ========================================================================= */

/** `member` và `viewer` gọi thẳng sẽ nhận `403 FINANCE_FORBIDDEN`. */
export const getProjectFinance = (projectId: string) =>
  request<ProjectFinance>(`/projects/${projectId}/finance`, { cache: 'no-store' });

export const updateProjectFinance = (projectId: string, body: UpdateProjectFinanceRequest) =>
  request<ProjectFinance>(`/projects/${projectId}/finance`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

/** Endpoint riêng cho chi phí; `PATCH /work-items/:id` không nhận số tiền. */
export const updateWorkItemCost = (workItemId: string, body: UpdateWorkItemCostRequest) =>
  request<ProjectFinance>(`/work-items/${workItemId}/costs`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

/**
 * Ghi một dòng sổ chi phí thực tế. Chỉ ghi thêm — nhập sai thì ghi một dòng âm
 * kèm lý do. Trả về cả số liệu dự án đã tính lại để tab khỏi gọi thêm.
 */
export const addCostEntry = (workItemId: string, body: CreateCostEntryRequest) =>
  request<{ entry: CostEntry; finance: ProjectFinance }>(`/work-items/${workItemId}/cost-entries`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const listWorkItemCostEntries = (workItemId: string) =>
  request<CostEntryList>(`/work-items/${workItemId}/cost-entries`, { cache: 'no-store' });

/** Thứ tự ưu tiên tính công, dùng chung toàn tenant. */
export const getWorkdayRules = () =>
  request<WorkdayRuleSet>('/workday-rules', { cache: 'no-store' });

export const updateWorkdayRules = (body: UpdateWorkdayRulesRequest) =>
  request<WorkdayRuleSet>('/workday-rules', { method: 'PUT', body: JSON.stringify(body) });

/** Vai trò trong dự án (dùng chung toàn tenant) và quyền của từng vai. */
export const listProjectRoles = () =>
  request<ProjectRoleList>('/project-roles', { cache: 'no-store' });

export const createProjectRole = (body: SaveProjectRoleRequest) =>
  request<ProjectRoleList>('/project-roles', { method: 'POST', body: JSON.stringify(body) });

export const updateProjectRole = (key: string, body: SaveProjectRoleRequest) =>
  request<ProjectRoleList>(`/project-roles/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });

export const deleteProjectRole = (key: string) =>
  request<ProjectRoleList>(`/project-roles/${encodeURIComponent(key)}`, { method: 'DELETE' });

/** Danh mục nhóm dự án (dùng chung toàn tenant). */
export const listProjectGroups = () =>
  request<ProjectGroupList>('/project-groups', { cache: 'no-store' });

/** Quy tắc sinh mã dự án (Cài đặt > Mã dự án). */
export const loadProjectCodeRule = () =>
  request<ProjectCodeSettings>('/project-code-rule', { cache: 'no-store' });

export const saveProjectCodeRule = (body: SaveProjectCodeRuleRequest) =>
  request<ProjectCodeSettings>('/project-code-rule', { method: 'PUT', body: JSON.stringify(body) });

/** Tên, màu, thứ tự của trạng thái và mức ưu tiên (Cài đặt > Trạng thái và ưu tiên). */
export const loadLabelSettings = () =>
  request<WorkspaceLabelSettingsView>('/label-settings', { cache: 'no-store' });

export const saveLabelSettings = (body: SaveWorkspaceLabelSettingsRequest) =>
  request<WorkspaceLabelSettingsView>('/label-settings', { method: 'PUT', body: JSON.stringify(body) });

/** Báo cáo riêng của công ty (đã bật cho tenant và người dùng được xem); nội dung từng báo cáo do server dựng. */
export const loadCustomReports = async () =>
  (await request<{ items: readonly CustomReportListItem[] }>('/custom-reports', { cache: 'no-store' })).items;

const customReportQuery = (params: CustomReportParams) => {
  const query = new URLSearchParams();
  if (params.from) query.set('from', params.from);
  if (params.to) query.set('to', params.to);
  if (params.projectIds) query.set('projectIds', params.projectIds);
  if (params.groups) query.set('groups', params.groups);
  if (params.statuses) query.set('statuses', params.statuses);
  if (params.latest) query.set('latest', params.latest);
  if (params.projectFrom) query.set('projectFrom', params.projectFrom);
  if (params.projectTo) query.set('projectTo', params.projectTo);
  if (params.userId) query.set('userId', params.userId);
  return query;
};

/** Tệp PDF, Word của báo cáo riêng (Excel dựng ở trình duyệt theo form mẫu của công ty). */
export const fetchCustomReportFile = (key: string, params: CustomReportParams, hidden: ReadonlySet<string>, format: ReportExportFormat) =>
  fetchReportFile(`/report-files/custom/${encodeURIComponent(key)}/export?${withExportOptions(customReportQuery(params), hidden, format)}`, format);

export const loadCustomReport = (key: string, params: CustomReportParams = {}) => {
  const query = customReportQuery(params);
  const suffix = query.toString() ? `?${query}` : '';
  return request<CustomReportDocument>(`/custom-reports/${encodeURIComponent(key)}${suffix}`, { cache: 'no-store' });
};

export const loadCustomReportSettings = () =>
  request<CustomReportSettingsView>('/custom-report-settings', { cache: 'no-store' });

export const saveCustomReportSettings = (body: SaveCustomReportSettingsRequest) =>
  request<CustomReportSettingsView>('/custom-report-settings', { method: 'PUT', body: JSON.stringify(body) });

/* =========================================================================
   Trung tâm báo cáo (thư viện báo cáo dựng sẵn, xem và xuất Excel / PDF / CSV)
   ========================================================================= */

/** Chuỗi truy vấn của một báo cáo; bỏ tham số rỗng. Dùng chung cho xem và xuất để hai nơi luôn cùng điều kiện. */
export function reportCenterQuery(params: ReportCenterParams, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries({ ...params, ...extra })) {
    if (typeof value === 'string' && value !== '') query.set(name, value);
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

export const loadReportCenterCatalog = () => request<ReportCenterCatalog>('/report-center/catalog', { cache: 'no-store' });

export const loadReportCenterReport = (key: string, params: ReportCenterParams = {}) =>
  request<ReportDocument>(`/report-center/reports/${encodeURIComponent(key)}${reportCenterQuery(params)}`, { cache: 'no-store' });

export const loadReportCenterSettings = () => request<ReportCenterSettingsView>('/report-center/settings', { cache: 'no-store' });

export const saveReportCenterSettings = (body: SaveReportCenterSettingsRequest) =>
  request<ReportCenterSettingsView>('/report-center/settings', { method: 'PUT', body: JSON.stringify(body) });

/** Tải tệp báo cáo (xlsx, pdf, docx, csv) từ server: trả nội dung và tên tệp do server đặt (`Content-Disposition`). */
export const fetchReportCenterFile = (key: string, params: ReportCenterParams, format: ReportExportFormat) =>
  fetchReportFile(`/report-center/reports/${encodeURIComponent(key)}/export${reportCenterQuery(params, { format })}`, format);

function withExportOptions(query: URLSearchParams, hidden: ReadonlySet<string>, format: ReportExportFormat): URLSearchParams {
  if (hidden.size > 0) query.set('hide', [...hidden].join(','));
  query.set('format', format);
  return query;
}

async function fetchReportFile(path: string, format: ReportExportFormat): Promise<{ readonly blob: Blob; readonly fileName: string }> {
  const response = await authFetch(`${API}${path}`, { cache: 'no-store' });
  if (response.status === 401) {
    if (redirectOnUnauthenticated) window.location.assign('/');
    throw new Error('unauthenticated');
  }
  if (!response.ok) {
    // Lỗi nghiệp vụ vẫn là JSON tiếng Việt; ném nguyên để màn hình hiện thẳng.
    throw await response.json().catch(() => ({ message: 'Không xuất được báo cáo.' }));
  }
  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  return { blob: await response.blob(), fileName: match?.[1] ?? `BaoCao.${format}` };
}

/** Mã dự kiến của dự án sắp tạo trong nhóm `projectType`; số thật được cấp khi lưu. */
export const previewProjectCode = (projectType?: string) =>
  request<ProjectCodePreview>(
    `/project-code-preview${projectType ? `?projectType=${encodeURIComponent(projectType)}` : ''}`,
    { cache: 'no-store' },
  );

export const createProjectGroup = (body: SaveProjectGroupRequest) =>
  request<ProjectGroupList>('/project-groups', { method: 'POST', body: JSON.stringify(body) });

export const renameProjectGroup = (id: string, body: SaveProjectGroupRequest) =>
  request<ProjectGroupList>(`/project-groups/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });

export const deleteProjectGroup = (id: string) =>
  request<ProjectGroupList>(`/project-groups/${encodeURIComponent(id)}`, { method: 'DELETE' });

/** Danh mục nhóm báo cáo (Cài đặt > Nhóm báo cáo); ai dùng Workspace cũng đọc được. */
export const listProjectReportGroups = () =>
  request<ProjectReportGroupList>('/project-report-groups', { cache: 'no-store' });

/** Thay cả danh sách nhóm báo cáo (quản trị tenant). */
export const saveProjectReportGroups = (body: SaveProjectReportGroupsRequest) =>
  request<ProjectReportGroupList>('/project-report-groups', { method: 'PUT', body: JSON.stringify(body) });

/** Cài đặt "Tạo dự án từ hợp đồng" của tenant; chưa lưu thì máy chủ trả mặc định. */
export const getProjectProposalSettings = () =>
  request<ProjectProposalSettingsResponse>('/project-proposal-settings', { cache: 'no-store' });

/** Lưu cài đặt "Tạo dự án từ hợp đồng" (người có quyền quản lý). */
export const saveProjectProposalSettings = (body: ProjectProposalSettings) =>
  request<ProjectProposalSettingsResponse>('/project-proposal-settings', { method: 'PUT', body: JSON.stringify(body) });

/** Gán hay bỏ nhóm báo cáo của một dự án; trả dự án sau khi lưu. */
export const setProjectReportGroup = (projectId: string, body: SetProjectReportGroupRequest) =>
  request<Project>(`/projects/${encodeURIComponent(projectId)}/report-group`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });

/** Tab "Đơn từ": đơn module khác gửi kèm dự án (chỉ đọc). */
export const listProjectRequests = (projectId: string) =>
  request<ProjectRequestList>(`/projects/${projectId}/requests`, { cache: 'no-store' });

export const listProjectCostEntries = (projectId: string) =>
  request<CostEntryList>(`/projects/${projectId}/cost-entries`, { cache: 'no-store' });

/** Phương tiện hiện có của một công việc hoặc lịch họp (`data: null` nếu chưa chọn). */
export const getSourceTransport = (sourceType: TransportSourceType, sourceId: string) =>
  request<{ data: SourceTransport | null }>(`/fleet/transports/${sourceType}/${sourceId}`, {
    cache: 'no-store',
  });
