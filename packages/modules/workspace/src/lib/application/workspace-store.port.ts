import type { ReportQuery, ReportResult } from '@enterprise-platform/contracts-report';
import type { ReportRunContext, ReportSourceDefinition } from '@enterprise-platform/contracts-report/engine';
import type {
  CalendarEvent,
  ChatChannel,
  ChatEntityType,
  ChatInboxItem,
  ChatInboxProject,
  ChatInboxUnread,
  ChatMessage,
  ChatMessageReaction,
  ChatPinnedMessage,
  ProjectChatFeedPage,
  ProjectChatTimeline,
  ProjectChatFeedQuery,
  ChatTimelineFilter,
  ChatReader,
  Contract,
  ContractStatus,
  DeletedProjectSummary,
  CostEntry,
  Customer,
  CustomerSummary,
  ProjectRequest,
  WorkdayRuleKind,
  CreateProjectRequest,
  CreateSavedFilterRequest,
  CreateTagRequest,
  CreateWorkItemRequest,
  DependencyType,
  DocumentAccessAction,
  DocumentAudience,
  DocumentFolder,
  DocumentFolderNode,
  DocumentFolderRef,
  DocumentLink,
  DocumentLinkEntityType,
  DocumentStatus,
  DocumentSummary,
  DocumentVersion,
  EventParticipant,
  EventType,
  ExternalModuleKey,
  ExternalReference,
  WorkItemProcedureRequest,
  MyWorkDoneRow,
  MyWorkEvent,
  MyWorkExternalCard,
  MyWorkMention,
  OverdueRow,
  ParticipantResponse,
  Project,
  ProjectMember,
  PerformanceRow,
  ProjectProgressRow,
  ReportCount,
  ReportGranularity,
  ReportGroupRow,
  ReportItemKind,
  ReportItemList,
  ReportKpis,
  ReportPreviousKpis,
  ReportTrendBucket,
  ProjectRole,
  ProjectGroup,
  ProjectPermission,
  ProjectStatus,
  ProjectTypeOption,
  SavedFilter,
  SavedFilterView,
  SourceTransport,
  StandaloneTask,
  StandaloneTaskAdjustmentRef,
  StandaloneTaskExecutionType,
  StandaloneTaskHistoryEntry,
  StandaloneTaskRef,
  StandaloneTaskScope,
  Tag,
  TransportMode,
  TransportSourceType,
  UpdateProjectFinanceRequest,
  UpdateProjectRequest,
  UpdateTagRequest,
  UpdateWorkItemCostRequest,
  UpdateWorkItemRequest,
  WorkItem,
  WorkItemCompletionEvidence,
  WorkItemCost,
  WorkItemDependency,
  WorkItemStatus,
  StandaloneTaskChecklistItem,
  StandaloneTaskProgressReport,
  WorkItemChecklistItem,
  WorkItemProgressMethod,
  WorkItemProgressReport,
  WorkItemStatusHistoryEntry,
  WorkloadRow,
  WorkspaceDocument,
  ProjectRequestReversalRequestedPayload,
  ProjectCodeParts,
} from '@enterprise-platform/contracts-workspace';
import type { FinanceInputs } from '../domain/finance.rules.js';

/**
 * Phạm vi xem tài liệu của một người, đã quy ra cờ để tầng lưu trữ lọc ngay trong SQL (không lọc lại ở bộ nhớ).
 *
 * - Tài liệu/thư mục thuộc một dự án: thành viên dự án, hoặc `allProjects` (quản trị tenant, `workspace.project.admin`).
 * - Tài liệu gắn Công việc khác (và thư mục chỉ chứa chúng): người xem được việc đó, hoặc `allTaskDocuments`
 *   (`allProjects` hoặc `workspace.manage`).
 * - Tài liệu/thư mục cấp đơn vị không gắn việc: mọi người có `workspace.document.read`.
 */
export interface DocumentScope {
  readonly viewerUserId: string;
  readonly allProjects: boolean;
  readonly allTaskDocuments: boolean;
}

/** Bộ lọc danh sách tài liệu, dùng chung cho `list` và `listPage`. */
export interface DocumentListQuery {
  readonly projectId?: string;
  readonly folderId?: string;
  readonly status?: DocumentStatus;
  /** Lọc theo phân loại nội bộ/khách hàng; vắng là lấy cả hai. */
  readonly audience?: DocumentAudience;
  readonly search?: string;
  /** Chỉ tài liệu đã gắn vào thực thể này. */
  readonly linkedTo?: {
    readonly entityType: DocumentLinkEntityType;
    readonly entityId: string;
  };
  /** Nhóm loại tệp (`pdf`, `office`, `image`, `archive`, `other`) theo loại nội dung của phiên bản hiện hành. */
  readonly kind?: string;
  /** Chỉ tài liệu do người này tải lên hoặc đang giữ khoá. */
  readonly mineUserId?: string;
  readonly sort?: 'updated' | 'name';
  readonly direction?: 'asc' | 'desc';
  /** Vắng là không lọc theo phạm vi (dùng cho tác vụ nội bộ đã tự kiểm quyền). */
  readonly scope?: DocumentScope;
}

/** Một cấp của cây thư mục. Đúng một trong ba chế độ: gốc (không `parentId`, không `projectId`), con của `parentId`, hoặc thư mục cấp dự án của `projectId`. */
export interface FolderNodeQuery {
  readonly parentId?: string;
  readonly projectId?: string;
  readonly search?: string;
  readonly offset: number;
  readonly limit: number;
}

/** Lý do một công việc đã xong bị mở lại vì việc con vào dưới nó; đi kèm sự kiện `workspace.work-item.reopened`. */
export interface WorkItemReopenNotice {
  /** `child-moved`: việc con được chuyển vào; `child-added`: việc con mới được thêm. */
  readonly trigger: 'child-moved' | 'child-added';
  /** Câu giải thích đầy đủ gửi cho người nhận (đã nói ai làm, vì sao). */
  readonly reason: string;
  readonly childCode: string;
  readonly childTitle: string;
}
import type {
  WorkItemLinkedInstanceDraft,
  WorkItemProcedureRequestDraft,
} from '../domain/workspace-procedure-link.js';

/**
 * Bộ lọc dòng thời gian đã được service kiểm: "nhắc tôi" thành id người xem (`mentionUserId`) để store không phải
 * biết ai đang xem.
 */
export type ProjectTimelineQuery = Omit<ChatTimelineFilter, 'mentionsMe'> & {
  readonly mentionUserId?: string;
  /** Người xem: tin cũ hơn mốc "xoá hội thoại" của riêng họ (kênh công việc) không hiện. Vắng thì không lọc. */
  readonly viewerId?: string;
};

/** Dữ liệu để ghi một dòng "đã xoá công việc" vào nhật ký dự án khi xoá. */
export interface WorkItemDeletionLog {
  readonly projectId: string;
  readonly fromStatus: WorkItemStatus;
  readonly note: string;
  readonly createdBy: string;
}

/**
 * Cổng dữ liệu của Workspace.
 *
 * Interface chia theo namespace con cho từng nhóm nghiệp vụ, đúng như
 * `InventoryStore`. Mọi phương thức nhận `tenantId` làm tham số đầu tiên —
 * store tự phân giải connection pool của đúng tenant từ đó.
 *
 * Token là CHUỖI, không phải Symbol: quy ước của repo dành Symbol cho các
 * port HTTP gọi sang module khác (xem `asset-directory.port.ts` của
 * Maintenance), còn store Postgres của chính module dùng chuỗi.
 */
export const WORKSPACE_STORE = 'WORKSPACE_STORE';

/** Kết quả kiểm tra tenant đã được cài đặt tới đâu. */
export interface WorkspaceSchemaStatus {
  readonly schemaExists: boolean;
  readonly tablesReady: boolean;
}

/** Số liệu tổng hợp của một dự án, tính bằng SQL để không phải tải cả cây. */
export interface ProjectRollup {
  readonly projectId: string;
  readonly totalItems: number;
  readonly closedItems: number;
  readonly overdueItems: number;
}

/** Dữ liệu tối thiểu để tính lại tiến độ, tránh kéo cả bản ghi công việc. */
export interface WorkItemProgressRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly status: WorkItemStatus;
  readonly progressPercent: number;
  /** Tiến độ nhập tay; `null` khi dùng giá trị tự tính. */
  readonly manualPercent?: number | null;
  readonly estimateHours: number | null;
  /** Tỷ trọng người dùng đặt (dự án tính theo `weighted_weight`). */
  readonly weight?: number | null;
  /** Ngày dự kiến `YYYY-MM-DD` (dự án tính theo `weighted_days`). */
  readonly plannedStart?: string | null;
  readonly plannedEnd?: string | null;
  /** Cách tính tiến độ của công việc và cờ chia đều tỷ trọng việc con (cách `child_weight`). */
  readonly method?: WorkItemProgressMethod;
  readonly equalChildWeight?: boolean;
  /** Có điều kiện hoàn thành bắt buộc: không được tự hoàn thành khi việc con xong. */
  readonly requiresConfirmation?: boolean;
  /**
   * Tình trạng hồ sơ Quy trình gắn, suy từ `external_references.cached_status`: `none` không có hồ sơ; `running` còn
   * hồ sơ chưa kết thúc; `completed` mọi hồ sơ đã hoàn tất; `failed` đã kết thúc nhưng có hồ sơ bị từ chối / hủy.
   */
  readonly procedureState?: 'none' | 'running' | 'completed' | 'failed';
}


/** Một dòng ngoại lệ của chuỗi lặp. */
export interface EventException {
  readonly id: string;
  readonly seriesId: string;
  readonly occurrenceDate: string;
  readonly exceptionType: 'cancelled' | 'moved';
  readonly replacementEventId?: string;
}

/** Dữ liệu ghi một sự kiện; phần suy ra được tầng application tính sẵn. */
export interface EventWriteModel {
  readonly projectId?: string | null;
  readonly workItemId?: string | null;
  readonly seriesId?: string | null;
  readonly title: string;
  readonly description?: string | null;
  readonly location?: string | null;
  readonly eventType: EventType;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly allDay: boolean;
  readonly timezone: string;
  readonly recurrenceRule?: string | null;
  readonly recurrenceUntil?: Date | null;
  readonly recurrenceCount?: number | null;
}

/** Sự kiện của một người trong một khoảng; dùng để cảnh báo trùng lịch người. */
export interface ParticipantBusySlot {
  readonly userId: string;
  readonly eventId: string;
  readonly startAt: string;
  readonly endAt: string;
}


/** Một việc đang giao cho tôi, kèm nhãn dự án lấy sẵn bằng JOIN. */
export interface MyWorkAssignedRow {
  readonly item: WorkItem;
  readonly projectCode: string;
  readonly projectName: string;
}

/**
 * Phạm vi báo cáo, dịch từ vai trò sang điều kiện SQL.
 *
 * `tenant` bỏ hàng rào thành viên; `managed` giới hạn ở những dự án người gọi
 * là `owner` hoặc `manager`; `self` là mọi dự án người gọi tham gia, nhưng số
 * liệu bị kẹp về chính họ.
 */
/**
 * Điều kiện báo cáo "tin nhắn Chung của dự án theo dự án". Gốc là TẬP DỰ ÁN (`projectIds`, lọc thêm theo `statuses`): dự án
 * nào thuộc tập đều có mặt, kèm các tin nhắn nằm trong kỳ; dự án không có tin trong kỳ vẫn hiện (một dòng, phần tin để trống).
 * Kỳ (`fromDay`–`toDay`, `YYYY-MM-DD` theo `timezone` của tenant) CHỈ chọn tin nhắn, không chọn dự án.
 */
export interface ProjectChatReportQuery {
  readonly projectIds: readonly string[];
  readonly timezone: string;
  readonly fromDay: string;
  readonly toDay: string;
  /** Trạng thái dự án; rỗng là mọi trạng thái. */
  readonly statuses: readonly string[];
  /**
   * Kỳ thời gian thực hiện của dự án (`YYYY-MM-DD`): chỉ dự án có [bắt đầu, kết thúc] giao với khoảng này (thiếu ngày bắt đầu
   * hay kết thúc coi như mở về phía đó). Vắng cả hai là mọi dự án. Khác với `fromDay`/`toDay` (kỳ chọn TIN NHẮN).
   */
  readonly projectFromDay?: string;
  readonly projectToDay?: string;
  /** Người nhắn; có thì chỉ lấy tin của người đó và CHỈ dự án có tin của họ trong kỳ (không còn dòng trống). */
  readonly senderUserId?: string;
  /** Lấy tối đa chừng này dòng (đã cộng 1 dòng dư để biết có bị cắt không). */
  readonly limit: number;
  /** Mỗi dự án chỉ lấy tin mới nhất trong kỳ. */
  readonly latestOnly?: boolean;
}

/**
 * Một dòng báo cáo: dự án kèm MỘT tin nhắn của kênh "Chung của dự án" (không có tin đã xoá). Dự án không có tin trong kỳ thì các
 * trường của tin (`messageId`, `createdAt`, `senderUserId`) là `null` và `body` rỗng.
 */
export interface ProjectChatReportRow {
  readonly messageId: string | null;
  readonly createdAt: string | null;
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
  readonly projectType: string;
  readonly projectStatus: string;
  /** Giá trị hợp đồng của dự án (VND); chưa nhập thì `null`. */
  readonly contractValue: number | null;
  readonly projectCreatedBy: string | null;
  readonly projectOrgUnitId: string | null;
  readonly senderUserId: string | null;
  readonly body: string;
  readonly hasAttachment: boolean;
}

export interface ReportScopeFilter {
  readonly level: 'self' | 'managed' | 'tenant';
  readonly userId: string;
  /** Lấy cả dự án đã huỷ (mặc định bỏ). Chỉ báo cáo riêng cần xem đủ trạng thái mới bật. */
  readonly includeCancelled?: boolean;
  /** Người gọi tự giới hạn vào vài dự án; rỗng nghĩa là cả phạm vi. */
  readonly projectIds?: readonly string[];
  /** Chỉ dự án thuộc các nhóm này (tên nhóm; chuỗi rỗng là "Chưa phân nhóm"). */
  readonly groups?: readonly string[];
  /** Chỉ dự án gắn ít nhất một trong các nhãn này. */
  readonly tagIds?: readonly string[];
}

/**
 * Tham số chung của các truy vấn phân tích báo cáo. Ngày là `YYYY-MM-DD` theo múi giờ tenant; `timezone` dùng để
 * đổi `created_at` (timestamptz) về ngày địa phương.
 */
export interface ReportAnalyticsQuery {
  readonly projectIds: readonly string[];
  readonly timezone: string;
  readonly fromDay: string;
  readonly toDay: string;
  readonly previousFromDay: string;
  readonly previousToDay: string;
  readonly today: string;
  readonly granularity: ReportGranularity;
  /** Chỉ việc người này phụ trách hoặc cùng làm (bộ lọc người, hoặc mức `self`). */
  readonly userId?: string;
}

/** Danh sách việc khi bấm một con số trên báo cáo. */
export interface ReportItemsQuery {
  readonly projectIds: readonly string[];
  readonly timezone: string;
  readonly kind: ReportItemKind;
  readonly fromDay: string;
  readonly toDay: string;
  readonly today: string;
  readonly weekEnd: string;
  /** Việc người này phụ trách hoặc cùng làm. */
  readonly userId?: string;
  /** Chỉ việc người này phụ trách (bấm từ bảng theo người). */
  readonly assigneeUserId?: string;
  readonly status?: string;
  readonly priority?: string;
  readonly limit: number;
}

/** Khách hàng đã chuẩn hoá ở tầng ứng dụng, sẵn sàng ghi. */
export interface CustomerWriteModel {
  readonly code: string;
  readonly name: string;
  readonly note: string | null;
}

/** Sửa khách hàng: mã không đổi, nên không có mặt. */
export interface CustomerUpdateModel {
  readonly name?: string;
  readonly note?: string | null;
}

/** Số thực thể phụ thuộc vào một khách hàng; dùng để chặn xoá. */
export interface CustomerDependents {
  readonly contractCount: number;
  readonly projectCount: number;
}

/** Hợp đồng đã chuẩn hoá ở tầng ứng dụng, sẵn sàng ghi. */
export interface ContractWriteModel {
  readonly customerId: string;
  readonly code: string;
  readonly name: string;
  readonly status: ContractStatus;
  readonly value: number | null;
  readonly signedDate: string | null;
  readonly note: string | null;
  readonly projectId: string | null;
}

/** Sửa hợp đồng: mã và khách hàng chủ quản không đổi, nên không có mặt. */
export interface ContractUpdateModel {
  readonly name?: string;
  readonly status?: ContractStatus;
  readonly value?: number | null;
  readonly signedDate?: string | null;
  readonly note?: string | null;
  readonly projectId?: string | null;
}

/** Việc giao lẻ đã chuẩn hoá ở tầng ứng dụng, sẵn sàng ghi. */
export interface StandaloneTaskWriteModel {
  readonly title: string;
  readonly description: string | null;
  readonly priority: StandaloneTask['priority'];
  readonly assigneeUserId: string;
  readonly participantUserIds: readonly string[];
  readonly followerUserIds: readonly string[];
  readonly plannedStart: string | null;
  readonly dueDate: string | null;
}

/** Thêm khi tạo: vị trí trong cây và cách thực hiện. */
export interface StandaloneTaskCreateModel extends StandaloneTaskWriteModel {
  readonly parentId: string | null;
  readonly executionType: StandaloneTaskExecutionType;
  readonly procedureDefinitionId: string | null;
  /** Việc điều chỉnh của việc đã huỷ hiệu lực này. */
  readonly adjustmentOfId: string | null;
  /** Người tạo, để module Quy trình mở hồ sơ dưới danh nghĩa họ. */
  readonly requester: {
    readonly displayName: string;
    readonly isTenantAdmin: boolean;
  };
}

/** Kết quả cuối của hồ sơ quy trình, theo sự kiện `procedure.instance.completed`. */
export type StandaloneTaskProcedureOutcome = 'completed' | 'rejected' | 'cancelled';

/** Phần cài đặt liên kết hồ sơ Quy trình mà việc ngoài dự án dùng khi hồ sơ đóng. */
export interface StandaloneProcedureOutcomeRules {
  readonly onCompletedStandalone: 'review_root_done_child' | 'always_review' | 'always_done' | 'none';
  readonly onRejected: 'none' | 'blocked' | 'todo' | 'cancelled';
  readonly onCancelled: 'none' | 'blocked' | 'todo' | 'cancelled';
  /** Khi hồ sơ bắt đầu chạy; vắng thì giữ nguyên trạng thái. */
  readonly onStarted?: 'none' | 'in_progress';
}

/** Số tin chưa đọc của một node, trước khi cuộn lên nhánh cha. */
export interface UnreadRow {
  readonly entityType: ChatEntityType;
  readonly entityId: string;
  readonly unread: number;
}

/**
 * Câu hỏi của hộp thư trao đổi công việc. `allProjects`: người xem thấy mọi dự án (quản trị tenant, quyền xem toàn bộ dự án) nên
 * không cần là thành viên dự án; ngược lại chỉ kênh của dự án mà người xem là thành viên.
 */
export interface ChatInboxQuery {
  /** Mốc phân trang là `nextBefore` của trang trước (ISO, có thể kèm `|id kênh` để không lặp/sót khi trùng giờ). */
  readonly before?: string;
  readonly limit: number;
  readonly allProjects: boolean;
}

/**
 * Thay đổi tuỳ chọn riêng của người dùng cho một kênh (đã kiểm tra ở tầng ứng dụng). Trường vắng là không đổi.
 * `mutedUntil` là ISO (đã kiểm tra: tương lai); `null` là tắt vô thời hạn.
 */
export interface ChatChannelPrefsPatch {
  readonly pinned?: boolean;
  readonly muted?: boolean;
  readonly mutedUntil?: string | null;
  readonly markedUnread?: boolean;
  readonly hidden?: boolean;
  /** Tên gợi nhớ riêng đã chuẩn hoá; null là xoá. */
  readonly alias?: string | null;
}

/**
 * Hộp thư theo SỐ TRANG (`page` từ 1): kênh ghim đứng đầu rồi mới nhất trước, có tìm kiếm (không dấu), lọc nhanh và lọc theo dự án.
 * Số kênh mỗi trang do giao diện đo theo chiều cao khung (`limit`).
 */
export interface ChatInboxPageQuery {
  readonly page: number;
  readonly limit: number;
  readonly allProjects: boolean;
  /** Đã cắt khoảng trắng, chưa bỏ dấu (store tự bỏ dấu); rỗng là không tìm. */
  readonly search: string;
  readonly filter: 'all' | 'unread' | 'mentions';
  readonly projectId?: string;
}

/** Một trang hộp thư gom theo dự án: các kênh của những dự án trong trang (đã sắp: dự án ghim/mới nhất trước), kèm tổng số dự án và kênh khớp. */
export interface ChatInboxGroupsStorePage {
  readonly items: readonly ChatInboxItem[];
  readonly totalProjects: number;
  readonly totalChannels: number;
}

export interface ChatInboxNumberedPage {
  readonly items: readonly ChatInboxItem[];
  readonly total: number;
}

/** Một trang hộp thư từ store; `nextBefore` là mốc cho trang kế (null khi hết). */
export interface ChatInboxStorePage {
  readonly items: readonly ChatInboxItem[];
  readonly hasMore: boolean;
  readonly nextBefore: string | null;
}

/** Lựa chọn phương tiện đã kiểm tra, sẵn sàng ghi. Xe công ty có đủ xe, tài xế và khung giờ. */
export interface SaveSourceTransport {
  readonly sourceType: TransportSourceType;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly requesterUserId: string;
  readonly mode: TransportMode;
  readonly detail?: string | null;
  readonly vehicleId?: string;
  readonly driverId?: string;
  readonly startAt?: string;
  readonly endAt?: string;
  readonly destination?: string | null;
}

/** Một dòng nhật ký hành động nhạy cảm của Workspace. `summary` là tóm tắt trước/sau, nhỏ, không chứa dữ liệu thừa. */
export interface WorkspaceAuditEntry {
  readonly actorUserId: string;
  /** Mã hành động dạng `entity.verb`, ví dụ `project.finance.update`, `project.members.set`, `report.export`. */
  readonly action: string;
  readonly entityType: string;
  readonly entityId?: string;
  readonly summary?: Readonly<Record<string, unknown>>;
}

export interface WorkspaceStore {
  /** Chạy câu hỏi của Báo cáo tuỳ biến trên một nguồn Workspace, trong phạm vi do tầng ứng dụng tính. */
  readonly reportSource: {
    run(tenantId: string, def: ReportSourceDefinition, query: ReportQuery, ctx: ReportRunContext): Promise<ReportResult>;
  };
  readonly diagnostics: {
    schemaStatus(tenantId: string): Promise<WorkspaceSchemaStatus>;
  };

  readonly project: {
    /**
     * Danh sách dự án người dùng được xem.
     *
     * `userId` rỗng nghĩa là quản trị viên tenant: bỏ điều kiện lọc theo
     * thành viên và trả toàn bộ dự án.
     */
    list(
      tenantId: string,
      options: {
        readonly userId?: string;
        /** Cùng `userId`: thấy thêm dự án thuộc nhánh được cấp (xem `projectInBranch`). */
        readonly branch?: { readonly unitIds: readonly string[]; readonly userIds: readonly string[] };
        readonly search?: string;
        readonly status?: ProjectStatus;
        readonly projectType?: string;
        /** `only`: chỉ dự án lưu trữ; `exclude`: bỏ dự án lưu trữ; vắng: mọi dự án. */
        readonly archived?: 'only' | 'exclude';
        readonly page: number;
        readonly pageSize: number;
      },
    ): Promise<{ readonly items: readonly Project[]; readonly total: number }>;
    /** Mọi nhóm trong danh mục, kèm số dự án người gọi thấy được; `userId` rỗng = cả tenant. */
    types(tenantId: string, userId?: string): Promise<readonly ProjectTypeOption[]>;
    /** Không trả dự án đã xoá mềm: mọi đường đọc dự án đi qua đây nên dự án đã xoá là 404. */
    findById(tenantId: string, projectId: string): Promise<Project | undefined>;
    /** Như `findById` nhưng có cả dự án đã xoá mềm; chỉ dành cho xoá / khôi phục / Thùng rác. */
    findByIdIncludingDeleted(tenantId: string, projectId: string): Promise<Project | undefined>;
    findByCode(tenantId: string, code: string): Promise<Project | undefined>;
    /**
     * Xoá mềm dự án ĐÃ HUỶ trong một transaction (khoá dòng, kiểm lại trạng thái, đặt cột xoá, ghi nhật ký, ghi sự
     * kiện thông báo). Dòng và mọi dữ liệu con vẫn nằm trong DB; mã dự án vẫn bị giữ. Ném `ProjectNotFoundError` khi
     * không có / đã xoá, `WorkspaceValidationError` khi chưa huỷ.
     */
    softDelete(
      tenantId: string,
      projectId: string,
      input: { readonly actorUserId: string; readonly reason: string },
    ): Promise<Project>;
    /** Khôi phục dự án đã xoá mềm (giữ nguyên trạng thái "đã huỷ"); ghi nhật ký + sự kiện thông báo. */
    restore(tenantId: string, projectId: string, actorUserId: string): Promise<Project>;
    /** Thùng rác dự án: dự án đã xoá mềm, mới xoá trước. */
    listDeleted(
      tenantId: string,
      options: { readonly search?: string; readonly page: number; readonly pageSize: number },
    ): Promise<{ readonly items: readonly DeletedProjectSummary[]; readonly total: number }>;
    /** Dữ kiện trong Workspace để kiểm điều kiện xoá và nêu hậu quả. */
    deletionFacts(
      tenantId: string,
      projectId: string,
    ): Promise<{
      readonly activeContracts: ReadonlyArray<{ readonly code: string; readonly name: string }>;
      readonly workItemCount: number;
      readonly memberCount: number;
      readonly documentCount: number;
    }>;
    /** `today` là `YYYY-MM-DD` theo múi giờ tenant — mốc để đếm việc quá hạn. */
    rollup(
      tenantId: string,
      projectIds: readonly string[],
      today: string,
    ): Promise<readonly ProjectRollup[]>;
    /**
     * Tạo dự án (kèm nhãn) và ghi người tạo làm `owner` trong cùng một transaction. Có `codeParts` thì mã được cấp
     * ngay trong transaction đó, dưới khoá theo phần đầu mã, nên hai người tạo cùng lúc không nhận trùng số.
     */
    create(
      tenantId: string,
      actorUserId: string,
      input: CreateProjectRequest & { readonly codeParts?: ProjectCodeParts },
    ): Promise<Project>;
    /** Mã dự án hiện có cùng phần đầu và phần cuối (để xem trước số kế tiếp). */
    codesMatching(tenantId: string, parts: ProjectCodeParts): Promise<readonly string[]>;
    update(
      tenantId: string,
      projectId: string,
      input: UpdateProjectRequest,
      /** Người thao tác; dùng để không báo lại cho chính họ khi dự án hoàn thành. */
      actorUserId?: string,
    ): Promise<Project>;
    updateProgress(tenantId: string, projectId: string, percent: number): Promise<void>;
    /** Đưa dự án vào / ra khỏi Lưu trữ mà không đổi trạng thái (đóng hồ sơ thủ công, mở lưu trữ). */
    setArchived(tenantId: string, projectId: string, archived: boolean): Promise<Project>;
    /**
     * Ghi (hoặc bỏ, `null`) `metadata.reportGroupId` của dự án, giữ nguyên các khoá metadata khác; cập nhật
     * `updated_at`. Dự án không có thì ném `ProjectNotFoundError`.
     */
    setReportGroup(tenantId: string, projectId: string, reportGroupId: string | null): Promise<Project>;
    /** Bỏ nhóm báo cáo khỏi mọi dự án đang gán một trong các nhóm này (nhóm vừa bị xoá khỏi danh mục). */
    clearReportGroups(tenantId: string, reportGroupIds: readonly string[]): Promise<void>;
    /**
     * Mã, tên của nhiều dự án một lượt, kèm dự án của các công việc cho trước (một câu SQL mỗi loại, không tính thống kê).
     * Dùng để module khác (Quy trình) hiện tên dự án của hồ sơ; id không có thì bỏ qua.
     */
    /**
     * Dự án chưa lưu trữ để chọn (mọi trạng thái), kèm trạng thái và vai của `userId` trong từng dự án, trong MỘT câu SQL,
     * không tính thống kê. `memberOnly` thì chỉ dự án người đó là thành viên.
     */
    openOptions(
      tenantId: string,
      userId: string,
      memberOnly: boolean,
    ): Promise<
      ReadonlyArray<{
        readonly id: string;
        readonly code: string;
        readonly name: string;
        readonly status: ProjectStatus;
        readonly role?: ProjectRole;
      }>
    >;
    refs(
      tenantId: string,
      projectIds: readonly string[],
      workItemIds: readonly string[],
    ): Promise<{
      readonly projects: ReadonlyArray<{ readonly id: string; readonly code: string; readonly name: string }>;
      readonly workItems: ReadonlyArray<{ readonly id: string; readonly projectId: string }>;
    }>;
  };

  readonly member: {
    list(tenantId: string, projectId: string): Promise<readonly ProjectMember[]>;
    /** Vai trò của một người trong một dự án; rỗng nghĩa là không phải thành viên. */
    roleOf(
      tenantId: string,
      projectId: string,
      userId: string,
    ): Promise<ProjectRole | undefined>;
    /**
     * Vai trò của một người trong nhiều dự án, MỘT câu SQL cho cả lô (danh sách dự án gọi mỗi trang một lần, thay vì
     * `roleOf` từng dự án). Dự án người đó không phải thành viên thì vắng khỏi Map.
     */
    rolesIn(
      tenantId: string,
      userId: string,
      projectIds: readonly string[],
    ): Promise<ReadonlyMap<string, ProjectRole>>;
    replaceAll(
      tenantId: string,
      projectId: string,
      actorUserId: string,
      members: readonly { readonly userId: string; readonly role: ProjectRole }[],
    ): Promise<readonly ProjectMember[]>;
    /**
     * Thêm thành viên mà KHÔNG đụng người đã có: ai đã ở trong dự án (bất kể vai) giữ nguyên vai, nên không bao giờ hạ
     * hay đổi vai (ON CONFLICT DO NOTHING). Trả về những người THỰC SỰ được thêm. Nếu `notice` có mặt thì sự kiện
     * `workspace.project.members-added` ghi cùng transaction (một sự kiện, người nhận là những người được thêm).
     */
    addMissing(
      tenantId: string,
      projectId: string,
      actorUserId: string,
      members: readonly { readonly userId: string; readonly role: ProjectRole }[],
      notice?: { readonly code: string; readonly name: string },
    ): Promise<readonly string[]>;
    /** Số việc chưa đóng mà những người này đang phụ trách trong dự án. */
    openItemCounts(
      tenantId: string,
      projectId: string,
      userIds: readonly string[],
    ): Promise<ReadonlyMap<string, number>>;
  };

  readonly workItem: {
    /** Toàn bộ cây của một dự án, trả phẳng và đã sắp theo depth rồi sortOrder. */
    listByProject(tenantId: string, projectId: string): Promise<readonly WorkItem[]>;
    findById(tenantId: string, workItemId: string): Promise<WorkItem | undefined>;
    /** Dữ liệu rút gọn cho việc cuộn tiến độ. */
    progressRows(tenantId: string, projectId: string): Promise<readonly WorkItemProgressRow[]>;
    /** Số việc con chưa đóng; dùng để chặn đóng node cha còn dở dang. */
    openChildCount(tenantId: string, workItemId: string): Promise<number>;
    /** Số công việc chưa đóng của cả dự án; dùng để chặn đóng hồ sơ dự án còn việc dở. */
    openItemCount(tenantId: string, projectId: string): Promise<number>;
    /**
     * Tên công việc đã dùng, mới nhất trước, không trùng; `userId` rỗng = cả tenant, có thì chỉ việc người đó
     * tạo hoặc được giao. Dùng để gợi ý khi gõ tên công việc mới.
     */
    recentTitles(tenantId: string, userId: string | undefined, limit: number): Promise<readonly string[]>;
    /**
     * Tạo công việc. Mã `CVxxx` do store sinh BÊN TRONG transaction, sau khi
     * khoá theo dự án — sinh ở ngoài rồi truyền vào thì hai người tạo việc cùng
     * lúc sẽ nhận cùng một mã.
     */
    create(
      tenantId: string,
      actorUserId: string,
      input: CreateWorkItemRequest & {
        readonly depth: number;
        readonly sortOrder: number;
        /** Ghi yêu cầu mở hồ sơ và phát sự kiện cho Quy trình, cùng transaction. */
        readonly procedureRequest?: WorkItemProcedureRequestDraft;
        /** Gắn công việc vào hồ sơ đã mở sẵn và báo lại Quy trình, cùng transaction. */
        readonly linkedInstance?: WorkItemLinkedInstanceDraft;
      },
    ): Promise<WorkItem>;
    /** `participantUserIds`/`tagIds` có mặt thì thay toàn bộ danh sách. */
    update(
      tenantId: string,
      workItemId: string,
      input: UpdateWorkItemRequest & {
        /** Khối lượng đã làm: chỉ tầng ứng dụng ghi (qua báo cáo tiến độ), không nhận từ client. */
        readonly quantityDone?: number;
      },
      actorUserId?: string,
    ): Promise<WorkItem>;
    /** Ghi một dòng lịch sử báo cáo tiến độ. Không đổi tiến độ của công việc: việc đó do tầng ứng dụng làm. */
    addProgressReport(
      tenantId: string,
      input: {
        readonly workItemId: string;
        readonly projectId: string;
        readonly reportedBy: string;
        readonly reportedOn: string;
        readonly percent: number;
        readonly quantityDone?: number;
        readonly description?: string;
      },
    ): Promise<WorkItemProgressReport>;
    /** Đầu việc của công việc theo thứ tự. */
    listChecklist(tenantId: string, workItemId: string): Promise<readonly WorkItemChecklistItem[]>;
    /** Thêm đầu việc vào cuối danh sách. */
    addChecklistItems(
      tenantId: string,
      workItemId: string,
      titles: readonly string[],
    ): Promise<readonly WorkItemChecklistItem[]>;
    /** Sửa tên hoặc tích/bỏ tích một đầu việc; `undefined` khi đầu việc không thuộc công việc này. */
    updateChecklistItem(
      tenantId: string,
      workItemId: string,
      itemId: string,
      patch: { readonly title?: string; readonly done?: boolean },
      actorUserId: string,
    ): Promise<WorkItemChecklistItem | undefined>;
    /** Xoá một đầu việc; `false` khi đầu việc không thuộc công việc này. */
    removeChecklistItem(tenantId: string, workItemId: string, itemId: string): Promise<boolean>;
    /** Lịch sử báo cáo tiến độ, mới nhất trước. */
    listProgressReports(tenantId: string, workItemId: string): Promise<readonly WorkItemProgressReport[]>;
    /** Đổi trạng thái, ghi mốc thực tế và nhật ký trong cùng một transaction. */
    changeStatus(
      tenantId: string,
      workItemId: string,
      actorUserId: string,
      next: WorkItemStatus,
      note: string | undefined,
      /** Ngày ghi vào `actual_start`/`actual_end`, theo múi giờ tenant. */
      today: string,
      /** Điều kiện hoàn thành đã xác nhận, ghi vào dòng nhật ký của lần hoàn thành này. */
      completionEvidence?: WorkItemCompletionEvidence,
      /** Việc đang được mở lại vì một việc con vừa vào dưới nó: store phát thông báo cho người liên quan trong cùng transaction. */
      reopenNotice?: WorkItemReopenNotice,
    ): Promise<WorkItem>;
    /**
     * Chỉ cập nhật lý do vướng mắc của việc ĐANG `blocked` (không đổi trạng thái, không ghi nhật ký chuyển trạng thái).
     * `undefined` khi việc không còn ở `blocked` (có người đổi trước).
     */
    updateBlockedReason(
      tenantId: string,
      workItemId: string,
      reason: string,
    ): Promise<WorkItem | undefined>;
    /**
     * Huỷ hiệu lực: chuyển `cancelled` kèm dấu huỷ, ghi nhật ký và phát
     * `workspace.work_item.reversed` trong cùng transaction. Đã huỷ thì trả nguyên.
     */
    reverse(
      tenantId: string,
      workItemId: string,
      input: {
        readonly reversedBy: string;
        readonly reversedByName?: string;
        readonly reason: string;
        readonly adjustmentRequested: boolean;
        readonly today: string;
        readonly instanceId?: string;
      },
    ): Promise<WorkItem>;
    /** Đổi cha và thứ tự; cập nhật `depth` cho cả nhánh con bên dưới. */
    move(
      tenantId: string,
      workItemId: string,
      parentId: string | null,
      sortOrder: number,
      depthDelta: number,
    ): Promise<WorkItem>;
    applyProgress(tenantId: string, updates: ReadonlyMap<string, number>): Promise<void>;
    /**
     * Xoá hẳn công việc và toàn bộ nhánh con (ràng buộc khoá ngoại `parent_id`
     * đổ dây — phụ thuộc, người cùng làm, lịch sử, chi phí đi theo). Khác với
     * "Huỷ" (chuyển trạng thái `cancelled`, mở lại được): đã xoá là mất hẳn.
     *
     * `deletionLog` (nếu có): ghi MỘT dòng vào nhật ký dự án trước khi xoá, với
     * `work_item_id = NULL` nên không bị `ON DELETE CASCADE` cuốn theo — tab Hoạt
     * động vẫn thấy "đã xoá công việc …".
     */
    remove(
      tenantId: string,
      workItemId: string,
      deletionLog?: WorkItemDeletionLog,
    ): Promise<void>;
  };

  readonly tag: {
    list(tenantId: string): Promise<readonly Tag[]>;
    findByIds(tenantId: string, ids: readonly string[]): Promise<readonly Tag[]>;
    create(tenantId: string, actorUserId: string, input: CreateTagRequest): Promise<Tag>;
    update(tenantId: string, tagId: string, input: UpdateTagRequest): Promise<Tag | undefined>;
    /** Xoá hẳn nhãn; nhãn tự gỡ khỏi mọi công việc và dự án (khoá ngoại ON DELETE CASCADE). */
    remove(tenantId: string, tagId: string): Promise<boolean>;
  };

  readonly savedFilter: {
    /** Mẫu của chính người gọi, cộng mẫu được chia sẻ trong dự án `projectId`. */
    list(
      tenantId: string,
      userId: string,
      viewKey: SavedFilterView,
      projectId?: string,
    ): Promise<readonly SavedFilter[]>;
    findById(tenantId: string, filterId: string): Promise<SavedFilter | undefined>;
    /** Trùng tên của cùng người, cùng màn hình thì ghi đè. */
    create(
      tenantId: string,
      actorUserId: string,
      input: CreateSavedFilterRequest,
    ): Promise<SavedFilter>;
    remove(tenantId: string, filterId: string): Promise<void>;
  };

  readonly dependency: {
    listByProject(tenantId: string, projectId: string): Promise<readonly WorkItemDependency[]>;
    listBySuccessor(
      tenantId: string,
      successorId: string,
    ): Promise<readonly WorkItemDependency[]>;
    add(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly projectId: string;
        readonly predecessorId: string;
        readonly successorId: string;
        readonly dependencyType: DependencyType;
        readonly lagDays: number;
      },
    ): Promise<WorkItemDependency>;
    remove(tenantId: string, dependencyId: string): Promise<void>;
  };

  readonly calendar: {
    /**
     * Sự kiện có khả năng rơi vào khoảng `[from, to]`.
     *
     * Chuỗi lặp KHÔNG lọc được bằng `start_at` đơn thuần: một chuỗi bắt đầu
     * từ năm ngoái vẫn có buổi trong tuần này. Vì vậy truy vấn lấy cả sự
     * kiện đơn lẻ giao khoảng lẫn mọi chuỗi chưa kết thúc, rồi tầng domain
     * khai triển và lọc lại.
     */
    listCandidates(
      tenantId: string,
      options: {
        readonly from: Date;
        readonly to: Date;
        readonly projectId?: string;
        readonly userId?: string;
      },
    ): Promise<readonly CalendarEvent[]>;
    findEvent(tenantId: string, eventId: string): Promise<CalendarEvent | undefined>;
    /** Ngoại lệ của nhiều chuỗi cùng lúc; tránh gọi từng chuỗi khi vẽ lưới. */
    listExceptions(
      tenantId: string,
      seriesIds: readonly string[],
    ): Promise<readonly EventException[]>;

    /** Tạo sự kiện và gán người tham dự trong MỘT transaction. */
    createEvent(
      tenantId: string,
      actorUserId: string,
      input: EventWriteModel,
      participantUserIds: readonly string[],
    ): Promise<{
      readonly event: CalendarEvent;
      readonly participants: readonly EventParticipant[];
    }>;
    updateEvent(
      tenantId: string,
      actorUserId: string,
      eventId: string,
      input: Partial<EventWriteModel>,
      participantUserIds: readonly string[] | undefined,
    ): Promise<{
      readonly event: CalendarEvent;
      readonly participants: readonly EventParticipant[];
    }>;
    /** Huỷ là chuyển `cancelled`, không xoá dòng. */
    cancelEvent(tenantId: string, eventId: string): Promise<CalendarEvent>;

    listParticipants(tenantId: string, eventId: string): Promise<readonly EventParticipant[]>;
    respond(
      tenantId: string,
      eventId: string,
      userId: string,
      response: ParticipantResponse,
    ): Promise<EventParticipant>;
    /** Những người này đang bận vào khoảng nào, bỏ qua chính sự kiện đang sửa. */
    busySlots(
      tenantId: string,
      userIds: readonly string[],
      from: Date,
      to: Date,
      excludeEventId?: string,
    ): Promise<readonly ParticipantBusySlot[]>;

    /** Ghi ngoại lệ `cancelled` hoặc `moved` cho một buổi của chuỗi. */
    addException(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly seriesId: string;
        readonly occurrenceDate: string;
        readonly exceptionType: 'cancelled' | 'moved';
        readonly replacementEventId?: string;
      },
    ): Promise<EventException>;
  };

  readonly document: {
    listFolders(tenantId: string, projectId?: string): Promise<readonly DocumentFolder[]>;
    findFolder(tenantId: string, folderId: string): Promise<DocumentFolder | undefined>;
    createFolder(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly projectId?: string | null;
        readonly parentId?: string | null;
        readonly name: string;
        readonly depth: number;
      },
    ): Promise<DocumentFolder>;

    /**
     * Đổi tên và/hoặc chuyển thư mục sang cha mới trong MỘT transaction.
     *
     * `depthDelta` cộng vào `depth` của thư mục và **mọi thư mục con cháu**,
     * vì `depth` là giá trị lưu sẵn. Tầng ứng dụng đã kiểm vòng lặp, phạm vi
     * dự án và giới hạn 5 cấp trước khi gọi.
     */
    updateFolder(
      tenantId: string,
      folderId: string,
      input: {
        readonly name: string;
        readonly parentId: string | null;
        readonly depthDelta: number;
      },
    ): Promise<DocumentFolder>;

    /**
     * Gỡ một thư mục khỏi cây: `is_active = false`, không xoá dòng.
     *
     * Giữ dòng lại thì nhật ký truy cập và tài liệu đã lưu trữ vẫn còn đường
     * dẫn để tra ngược; xoá cứng sẽ để lại một chuỗi id trỏ vào hư không.
     * Các **tham chiếu** trỏ vào thư mục thì bị xoá luôn: tài liệu gốc vẫn ở
     * thư mục gốc của nó, chỉ không còn hiện ở thư mục đã gỡ.
     */
    deactivateFolder(tenantId: string, folderId: string): Promise<void>;

    /** Số tài liệu còn hoạt động trong thư mục, để chặn xoá nhầm. */
    countActiveDocuments(tenantId: string, folderId: string): Promise<number>;

    /**
     * Thư mục cấp đơn vị mà người xem không được thấy: mọi tài liệu trực tiếp trong đó (kể cả đã lưu trữ) đều gắn
     * Công việc khác và người xem không xem được việc nào trong số đó. Thư mục rỗng không nằm trong danh sách.
     */
    hiddenTaskFolderIds(tenantId: string, viewerUserId: string): Promise<readonly string[]>;

    /**
     * Thư mục người xem được thấy, một lượt, cho các nơi cần cả danh sách phẳng (tab Tài liệu của một dự án, hộp chọn).
     *
     * Có `projectId`: thư mục của dự án đó, cộng thư mục cấp đơn vị là tổ tiên của chúng và các thư mục gốc cấp đơn vị
     * (không đổ cả nghìn thư mục "Công việc khác"). Không có: mọi thư mục thấy được. Có kèm tên/mã dự án.
     */
    listVisibleFolders(
      tenantId: string,
      scope: DocumentScope,
      projectId?: string,
    ): Promise<readonly DocumentFolder[]>;
    /** Một thư mục nếu người xem được thấy (luật như cây thư mục), kèm tên/mã dự án. */
    findVisibleFolder(
      tenantId: string,
      scope: DocumentScope,
      folderId: string,
    ): Promise<DocumentFolder | undefined>;
    /** Các nút một cấp của cây (xem `FolderNodeQuery`), đã lọc theo phạm vi, kèm số con/số tài liệu gộp một lượt. */
    listFolderNodes(
      tenantId: string,
      scope: DocumentScope,
      query: FolderNodeQuery,
    ): Promise<{ readonly items: readonly DocumentFolderNode[]; readonly total: number }>;
    /** Tìm thư mục theo tên (hoặc mã/tên dự án) trong phạm vi người xem được thấy. */
    searchFolders(
      tenantId: string,
      scope: DocumentScope,
      query: {
        readonly search?: string;
        readonly projectId?: string;
        /** Chỉ thư mục cấp đơn vị. */
        readonly sharedOnly?: boolean;
        /** Chỉ thư mục có `depth <= maxDepth` (hộp chọn thư mục cha: cây tối đa 5 cấp). */
        readonly maxDepth?: number;
        /** Bỏ thư mục này và mọi con cháu của nó (chuyển thư mục không vào chính nó). */
        readonly excludeBranchOf?: string;
        readonly limit: number;
      },
    ): Promise<readonly DocumentFolder[]>;
    /** Chuỗi từ gốc tới thư mục (gồm chính nó), không lọc phạm vi: người gọi đã kiểm thư mục cuối. */
    folderChains(
      tenantId: string,
      folderIds: readonly string[],
    ): Promise<ReadonlyMap<string, readonly DocumentFolder[]>>;

    list(tenantId: string, options: DocumentListQuery): Promise<readonly DocumentSummary[]>;
    /** Như `list` nhưng một trang (`page`) và kèm tổng số khớp bộ lọc. */
    listPage(
      tenantId: string,
      options: DocumentListQuery,
      page: { readonly offset: number; readonly limit: number },
    ): Promise<{ readonly items: readonly DocumentSummary[]; readonly total: number }>;
    findById(tenantId: string, documentId: string): Promise<WorkspaceDocument | undefined>;
    listVersions(tenantId: string, documentId: string): Promise<readonly DocumentVersion[]>;
    findVersion(tenantId: string, versionId: string): Promise<DocumentVersion | undefined>;
    /**
     * `storage_key` chỉ ra khỏi store ở đúng lời gọi này.
     *
     * Mọi nơi khác nhận `DocumentVersion` đã lược bỏ nó — client chỉ được
     * thấy URL đã ký, không bao giờ thấy khoá thô.
     */
    storageKeyOf(tenantId: string, versionId: string): Promise<string | undefined>;
    /**
     * Ghi `size_bytes` khi trình duyệt báo đã tải lên xong.
     *
     * Chỉ ghi khi cột còn rỗng — gọi lại lần hai trả nguyên phiên bản, không
     * đổi con số đã ghi.
     */
    completeVersion(
      tenantId: string,
      versionId: string,
      sizeBytes: number,
    ): Promise<DocumentVersion | undefined>;

    /**
     * Tạo tài liệu và phiên bản 1 trong MỘT transaction.
     *
     * Khoá ngoại `current_version_id` là DEFERRABLE INITIALLY DEFERRED nên
     * chèn được dòng `documents` trước khi phiên bản tồn tại.
     */
    create(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly folderId: string;
        readonly projectId?: string | null;
        readonly name: string;
        readonly description?: string | null;
        readonly storageKey: string;
        readonly fileName: string;
        readonly contentType: string;
        readonly sizeBytes?: number | null;
        readonly changeNote?: string | null;
      },
    ): Promise<{ readonly document: WorkspaceDocument; readonly version: DocumentVersion }>;

    /** Thêm phiên bản mới và chuyển `current_version_id` sang nó. */
    addVersion(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly documentId: string;
        readonly versionNo: number;
        readonly storageKey: string;
        readonly fileName: string;
        readonly contentType: string;
        readonly sizeBytes?: number | null;
        readonly changeNote: string;
      },
    ): Promise<DocumentVersion>;

    archive(tenantId: string, documentId: string): Promise<WorkspaceDocument>;
    /** `userId` rỗng nghĩa là mở khoá. */
    setLock(
      tenantId: string,
      documentId: string,
      userId: string | null,
    ): Promise<WorkspaceDocument>;

    /** Đổi phân loại nội bộ/khách hàng của một tài liệu. */
    setAudience(
      tenantId: string,
      documentId: string,
      audience: DocumentAudience,
    ): Promise<WorkspaceDocument>;

    listLinks(tenantId: string, documentId: string): Promise<readonly DocumentLink[]>;
    addLink(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly documentId: string;
        readonly entityType: DocumentLinkEntityType;
        readonly entityId: string;
      },
    ): Promise<DocumentLink>;
    removeLink(tenantId: string, linkId: string): Promise<void>;

    /** Tài liệu có một phiên bản trỏ tới tệp này; dùng chống trùng khi nhận tệp từ module khác. */
    findByStorageKey(tenantId: string, storageKey: string): Promise<{ readonly documentId: string } | undefined>;
    /**
     * Tài liệu thuộc về một công việc: gắn với công việc (document_links) hoặc nằm trong thư mục riêng
     * của công việc (`folderId`). Chỉ tài liệu còn hiệu lực.
     */
    idsForWorkItem(tenantId: string, workItemId: string, folderId?: string): Promise<readonly string[]>;
    /**
     * Chuyển tài liệu sang công việc khác: thư mục và dự án mới, liên kết trỏ sang công việc mới. Trùng tên
     * trong thư mục đích thì thêm hậu tố " (2)", " (3)"… Một transaction.
     */
    moveToWorkItem(
      tenantId: string,
      input: {
        readonly documentIds: readonly string[];
        readonly fromWorkItemId: string;
        readonly toWorkItemId: string;
        readonly toProjectId: string;
        readonly toFolderId: string;
        readonly actorUserId: string;
      },
    ): Promise<void>;

    /** Các thư mục tham chiếu tới tài liệu, ngoài thư mục gốc. */
    listFolderRefs(tenantId: string, documentId: string): Promise<readonly DocumentFolderRef[]>;
    /** Thêm tham chiếu; đã có thì trả lại dòng cũ chứ không báo trùng. */
    addFolderRef(
      tenantId: string,
      actorUserId: string,
      input: { readonly documentId: string; readonly folderId: string },
    ): Promise<DocumentFolderRef>;
    removeFolderRef(tenantId: string, refId: string): Promise<void>;

    /** Bảng chỉ ghi thêm; phục vụ yêu cầu kiểm toán. */
    log(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly documentId: string;
        readonly versionId?: string | null;
        readonly action: DocumentAccessAction;
      },
    ): Promise<void>;
  };

  readonly chat: {
    /** Kênh của một node; rỗng nghĩa là chưa ai nhắn gì ở đó. */
    findChannelById(tenantId: string, channelId: string): Promise<ChatChannel | undefined>;
    findChannel(
      tenantId: string,
      entityType: ChatEntityType,
      entityId: string,
    ): Promise<ChatChannel | undefined>;
    /**
     * Lấy kênh, tạo nếu chưa có.
     *
     * Tạo lười: dự án lớn có hàng nghìn node, tạo sẵn kênh cho tất cả sẽ sinh
     * hàng nghìn dòng rỗng. `ON CONFLICT` xử lý hai người cùng gửi tin đầu tiên.
     */
    ensureChannel(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly entityType: ChatEntityType;
        readonly entityId: string;
        readonly projectId: string;
      },
    ): Promise<ChatChannel>;
    /**
     * Một trang tin, cũ → mới. `beforeMessageId` lấy trang liền trước tin đó;
     * vắng thì lấy trang mới nhất. `hasMore` báo còn tin cũ hơn trang này.
     */
    listMessages(
      tenantId: string,
      channelId: string,
      limit: number,
      beforeMessageId?: string,
      /** Chỉ lấy tin SAU mốc này (ISO): mốc "xoá hội thoại" riêng của người xem (`channelClearedAt`). */
      sinceAt?: string,
    ): Promise<{ readonly messages: readonly ChatMessage[]; readonly hasMore: boolean }>;
    /** Mốc "xoá hội thoại" phía `userId` của kênh (ISO), `null` nếu chưa xoá lần nào hoặc tenant chưa có bảng tuỳ chọn. */
    channelClearedAt(tenantId: string, channelId: string, userId: string): Promise<string | null>;
    /**
     * `contextBefore` tin liền trước `untilMessageId`, rồi mọi tin từ nó (gồm cả nó) tới tin mới nhất, cũ → mới.
     * `hasMore` báo còn tin cũ hơn tin đầu danh sách. `undefined` khi tin không thuộc kênh này hoặc phần từ nó
     * tới mới nhất vượt `limit` tin (không dùng được, nơi gọi lấy trang mới nhất như bình thường).
     */
    listMessagesFrom(
      tenantId: string,
      channelId: string,
      untilMessageId: string,
      limit: number,
      contextBefore: number,
      /** Chỉ lấy tin SAU mốc này (ISO), như `listMessages`. */
      sinceAt?: string,
    ): Promise<{ readonly messages: readonly ChatMessage[]; readonly hasMore: boolean } | undefined>;
    /**
     * Một trang trao đổi của các công việc trong dự án: công việc có tin mới nhất trước, rồi công việc
     * chưa có tin. Chỉ đọc: không đánh dấu đã đọc, không gồm chat chung của dự án.
     */
    listProjectFeedPage(
      tenantId: string,
      projectId: string,
      page: number,
      pageSize: number,
      /** `viewerId`: tin cũ hơn mốc "xoá hội thoại" của riêng người xem không hiện, không tính, không tìm thấy. */
      query: ProjectChatFeedQuery & { readonly viewerId?: string },
    ): Promise<ProjectChatFeedPage>;
    /**
     * Một trang tin của mọi kênh trong dự án (công việc và chat chung), cũ → mới. `beforeMessageId` lấy
     * trang liền trước tin đó; vắng thì lấy trang mới nhất. Bỏ tin đã xoá (và dòng trích của tin cha đã xoá); chỉ đọc.
     */
    listProjectTimeline(
      tenantId: string,
      projectId: string,
      limit: number,
      beforeMessageId?: string,
      filter?: ProjectTimelineQuery,
    ): Promise<ProjectChatTimeline>;
    findMessage(tenantId: string, messageId: string): Promise<ChatMessage | undefined>;
    /**
     * Ghi tin và cập nhật `last_message_at` của kênh trong cùng transaction.
     * Cùng transaction đó ghi sự kiện outbox: nhắc tên (nếu có) và tín hiệu
     * realtime cho các thành viên dự án khác.
     */
    sendMessage(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly channelId: string;
        readonly parentId?: string | null;
        readonly body: string;
        readonly mentions: readonly string[];
        /** Tài liệu đầu tiên (cột cũ, giữ cho tương thích ngược). */
        readonly attachmentDocumentId?: string | null;
        readonly attachmentDocumentIds?: readonly string[];
        /** Tin được trích dẫn khi "Trả lời" (cùng kênh, đã kiểm ở service); bỏ qua nếu tenant chưa chạy migration 0045. */
        readonly quotedMessageId?: string | null;
      },
    ): Promise<ChatMessage>;
    /**
     * `newlyMentioned` là những người mới được nhắc so với bản trước: chỉ họ
     * nhận thông báo, người đã được nhắc từ đầu không bị báo lại.
     */
    editMessage(
      tenantId: string,
      actorUserId: string,
      messageId: string,
      body: string,
      mentions: readonly string[],
      newlyMentioned: readonly string[],
    ): Promise<ChatMessage>;
    /** Xoá mềm: dòng ở lại để các trả lời bên dưới không mất ngữ cảnh. */
    softDeleteMessage(
      tenantId: string,
      actorUserId: string,
      messageId: string,
    ): Promise<ChatMessage>;
    /**
     * Đặt (hoặc bỏ, `null`) cảm xúc của người gọi cho một tin (mỗi người một cảm xúc); trả tin đã cập nhật.
     * Ném `ChatFeatureNotReadyError` nếu tenant chưa chạy migration 0045.
     */
    setReaction(
      tenantId: string,
      actorUserId: string,
      message: Pick<ChatMessage, 'id' | 'channelId' | 'createdBy'>,
      reaction: ChatMessageReaction | null,
    ): Promise<ChatMessage>;
    /**
     * Tìm tin trong một kênh theo nội dung, mới → cũ, bỏ tin đã xoá; `beforeMessageId` lấy trang kế, `sinceAt` là mốc
     * "xoá hội thoại" của người xem.
     */
    searchMessages(
      tenantId: string,
      channelId: string,
      query: string,
      limit: number,
      beforeMessageId?: string,
      sinceAt?: string,
    ): Promise<{ readonly messages: readonly ChatMessage[]; readonly hasMore: boolean }>;
    /** Tin đang ghim của một kênh, mới ghim trước (rỗng nếu tenant chưa chạy migration 0045). */
    listPins(tenantId: string, channelId: string): Promise<readonly ChatPinnedMessage[]>;
    /** Ghim một tin; `exists` nếu đã ghim, `full` nếu đủ `max` tin. Ném `ChatFeatureNotReadyError` khi chưa có bảng. */
    pinMessage(
      tenantId: string,
      actorUserId: string,
      message: Pick<ChatMessage, 'id' | 'channelId' | 'createdBy'>,
      max: number,
    ): Promise<'pinned' | 'exists' | 'full'>;
    /** Bỏ ghim một tin; không lỗi nếu tin chưa ghim. */
    unpinMessage(
      tenantId: string,
      actorUserId: string,
      message: Pick<ChatMessage, 'id' | 'channelId' | 'createdBy'>,
    ): Promise<void>;

    /**
     * Số tin chưa đọc của mọi node trong một dự án, trong MỘT truy vấn.
     *
     * Gọi từng node sẽ là hàng trăm lượt đi lại chỉ để tô chấm đỏ.
     */
    unreadByProject(
      tenantId: string,
      projectId: string,
      userId: string,
    ): Promise<readonly UnreadRow[]>;
    /**
     * Hộp thư trao đổi công việc của một người (tab "Công việc" trong khung chat nội bộ): kênh công việc đã có tin mà người đó
     * có liên quan (phụ trách, cùng làm, hoặc được nhắc tên), mới nhất trước, kèm thông tin dự án/công việc và số chưa đọc.
     * MỘT truy vấn cho cả trang. Không gồm kênh chung của dự án, kênh của công việc đã xoá.
     */
    listInbox(tenantId: string, userId: string, query: ChatInboxQuery): Promise<ChatInboxStorePage>;
    /** Dự án có ít nhất một kênh trao đổi đã có tin mà người đó thấy được (ô lọc theo dự án của hộp thư), tên A→Z. */
    listInboxProjects(tenantId: string, userId: string, options: { readonly allProjects: boolean }): Promise<readonly ChatInboxProject[]>;
    /** Cùng tập kênh và cùng luật hiển thị với `listInbox` nhưng phân trang theo số trang, kèm tổng số kênh khớp. */
    listInboxPage(tenantId: string, userId: string, query: ChatInboxPageQuery): Promise<ChatInboxNumberedPage>;
    /** Như `listInboxPage` nhưng gom theo DỰ ÁN trong SQL: `limit`/`page` tính theo dự án, MỘT truy vấn (xem `queryInboxGroupsPaged`). */
    listInboxGroupsPage(tenantId: string, userId: string, query: ChatInboxPageQuery): Promise<ChatInboxGroupsStorePage>;
    /**
     * Một dòng hộp thư theo công việc (kể cả kênh đang ẩn), cùng luật "có liên quan" với `listInbox`; `undefined` khi người đó không có
     * liên quan, không thấy dự án, hoặc kênh chưa có tin nào còn hiện với họ.
     */
    findInboxItem(
      tenantId: string,
      userId: string,
      workItemId: string,
      options: { readonly allProjects: boolean },
    ): Promise<ChatInboxItem | undefined>;
    /** Ghi tuỳ chọn riêng của `userId` cho kênh (ghim, tắt thông báo, chưa đọc, ẩn). Không ảnh hưởng người khác. */
    updateChannelPrefs(
      tenantId: string,
      userId: string,
      channelId: string,
      patch: ChatChannelPrefsPatch,
    ): Promise<void>;
    /** Xoá hội thoại phía mình: đặt mốc xoá + ẩn kênh, bỏ ghim và dấu chưa đọc; tin của người khác không đổi. */
    clearChannelForUser(tenantId: string, userId: string, channelId: string): Promise<void>;
    /** Tài liệu đã được đính kèm vào một tin nhắn nào (kể cả tin đã xoá) chưa; dùng để chỉ cho bỏ tệp chưa gửi. */
    isDocumentAttached(tenantId: string, documentId: string): Promise<boolean>;
    /**
     * Báo cho CHÍNH người này (các tab/thiết bị khác của họ) rằng tuỳ chọn riêng của kênh vừa đổi, qua tín hiệu realtime
     * `workspace.chat.changed` kiểu `prefs` (outbox). Không mang nội dung; người khác không nhận.
     */
    announcePrefsChanged(tenantId: string, userId: string, channelId: string): Promise<void>;
    /**
     * Tổng chưa đọc của hộp thư, cùng tập kênh với `listInbox` nhưng bỏ kênh đang tắt thông báo hoặc đã ẩn/xoá, một truy vấn
     * (gọi mỗi khi có tín hiệu realtime).
     */
    inboxUnread(tenantId: string, userId: string, options: { readonly allProjects: boolean }): Promise<ChatInboxUnread>;
    /**
     * "Đánh dấu đã đọc tất cả" của hộp thư: đọc tới tin mới nhất còn hiện (sau mốc xoá phía mình) ở MỌI kênh của người dùng (kênh công việc và
     * kênh chung của dự án, không phụ thuộc trang hay bộ lọc), kể cả kênh đang tắt thông báo, và gỡ dấu "chưa đọc" đánh tay, bằng các
     * câu lệnh theo lô trong một giao dịch. Chỉ một tín hiệu `prefs` cho chính người đó. Trả số kênh vừa chuyển sang đã đọc.
     */
    markAllRead(tenantId: string, userId: string, options: { readonly allProjects: boolean }): Promise<number>;
    /**
     * Đánh dấu đã đọc TỚI đúng tin `upToMessageId`, không phải tới "bây giờ".
     *
     * Đánh dấu theo giờ máy chủ sẽ nuốt mất tin đến giữa lúc tải luồng và lúc
     * đánh dấu: nó không nằm trong danh sách vừa hiển thị nhưng vẫn bị tính là
     * đã đọc. Mốc chỉ tiến lên, không bao giờ lùi. `announce` ghi thêm tín hiệu
     * `read` cho các thành viên khác (chỉ khi mốc thật sự tiến) để "đã xem" cập
     * nhật ngay; người gửi tự đánh dấu tin của mình thì không cần báo.
     */
    markRead(
      tenantId: string,
      channelId: string,
      userId: string,
      upToMessageId: string,
      options?: { readonly announce?: boolean },
    ): Promise<void>;
    /** Mỗi người đã đọc tới tin nào của kênh. */
    listReaders(tenantId: string, channelId: string): Promise<readonly ChatReader[]>;
  };

  /**
   * Lớp truy vấn tổng hợp cho trang "Công việc của tôi".
   *
   * Không có bảng riêng — mọi thứ đọc thẳng từ dữ liệu đã có. `userId` luôn
   * là danh tính do guard gắn vào request; store không có đường nào nhận id
   * từ client.
   */
  readonly myWork: {
    /** Việc đang mở được giao cho tôi, kèm mã và tên dự án. */
    assignedItems(
      tenantId: string,
      userId: string,
    ): Promise<readonly MyWorkAssignedRow[]>;
    /**
     * Việc đang mở của dự án mà vai trò TÔI giữ có quyền `work_item.view_all_items` nhưng KHÔNG giao cho tôi (không phụ trách,
     * không cùng thực hiện); bỏ nhóm công việc (`phase`, chỉ là vỏ chứa). Trả tối đa `EXTRA_VIEW_LIMIT` dòng, việc sắp đến hạn trước.
     */
    projectViewItems(tenantId: string, userId: string): Promise<readonly MyWorkAssignedRow[]>;
    /** Số việc tôi đã đóng trong khoảng; nuôi ô "hoàn thành tuần này". */
    completedCount(tenantId: string, userId: string, from: Date, to: Date): Promise<number>;
    /**
     * Chính các việc mà `completedCount` đếm (cùng nhật ký, cùng điều kiện), kèm nhãn dự án, mới cập nhật trước; cho tab
     * "xong tuần này". Chỉ việc trong dự án mà tôi còn là thành viên (người đã rời dự án không còn thấy việc của dự án đó).
     */
    completedItems(
      tenantId: string,
      userId: string,
      from: Date,
      to: Date,
    ): Promise<readonly MyWorkAssignedRow[]>;
    /**
     * Việc tôi làm đã xong trong khoảng, trong và ngoài dự án. Khác `completedItems`: tính theo người làm chứ không theo
     * người bấm hoàn thành, nên có việc do quản lý duyệt.
     */
    doneItems(tenantId: string, userId: string, from: Date, to: Date): Promise<readonly MyWorkDoneRow[]>;
    /**
     * Sự kiện **gốc** tôi có mặt mà có thể có buổi rơi vào khoảng, bỏ những
     * lời mời đã từ chối.
     *
     * Trả chuỗi lặp chưa khai triển, như `calendar.listCandidates`: chỉ tầng
     * domain biết một chuỗi bắt đầu từ tháng trước có buổi nào hôm nay không.
     */
    eventsForUser(
      tenantId: string,
      userId: string,
      from: Date,
      to: Date,
    ): Promise<
      readonly { readonly event: CalendarEvent; readonly responseStatus: ParticipantResponse }[]
    >;
    /** Lời mời chưa phản hồi, kể cả sự kiện tương lai xa. */
    pendingInvitations(tenantId: string, userId: string): Promise<readonly MyWorkEvent[]>;
    /** Những lượt nhắc tên tôi gần đây, mới nhất trước. */
    mentions(
      tenantId: string,
      userId: string,
      limit: number,
    ): Promise<readonly MyWorkMention[]>;
    /** Con trỏ sang module khác, gắn trên công việc đang giao cho tôi. */
    externalCards(
      tenantId: string,
      userId: string,
    ): Promise<readonly MyWorkExternalCard[]>;
  };

  /**
   * Báo cáo tổng hợp.
   *
   * Mọi phương thức nhận `scope` và nhúng nó **thẳng vào câu SQL**. Lấy hết
   * dữ liệu về rồi lọc ở tầng ứng dụng vừa chậm vừa dễ sót một nhánh —
   * và một nhánh sót ở đây nghĩa là rò rỉ số liệu sang dự án người dùng
   * không được xem.
   */
  readonly report: {
    /** Những dự án nằm trong phạm vi người gọi được xem. */
    scopedProjectIds(
      tenantId: string,
      scope: ReportScopeFilter,
    ): Promise<readonly string[]>;
    /** `today` là `YYYY-MM-DD` theo múi giờ tenant, như các báo cáo còn lại. */
    myBlock(
      tenantId: string,
      userId: string,
      from: Date,
      to: Date,
      today: string,
    ): Promise<{
      readonly openItems: number;
      readonly overdueItems: number;
      readonly completedInPeriod: number;
    }>;
    projectProgress(
      tenantId: string,
      projectIds: readonly string[],
      today: string,
    ): Promise<readonly ProjectProgressRow[]>;
    /**
     * Tải công việc theo người.
     *
     * `onlySelfUserId` có giá trị thì chỉ trả dòng của chính người đó —
     * `member` và `viewer` không được nhìn khối lượng của đồng nghiệp.
     */
    workload(
      tenantId: string,
      projectIds: readonly string[],
      today: string,
      weekEnd: string,
      onlySelfUserId?: string,
    ): Promise<readonly WorkloadRow[]>;
    overdue(
      tenantId: string,
      projectIds: readonly string[],
      today: string,
      onlySelfUserId: string | undefined,
      limit: number,
    ): Promise<readonly OverdueRow[]>;
    /** Chỉ số kỳ này và kỳ trước, xu hướng, phân bố trạng thái / ưu tiên. */
    analytics(
      tenantId: string,
      query: ReportAnalyticsQuery,
    ): Promise<{
      readonly kpis: ReportKpis;
      readonly previous: Omit<ReportPreviousKpis, 'from' | 'to'>;
      readonly trend: readonly ReportTrendBucket[];
      readonly statusBreakdown: readonly ReportCount[];
      readonly priorityBreakdown: readonly ReportCount[];
    }>;
    /**
     * Tin nhắn kênh "Chung của dự án" trong tập dự án đã qua hàng rào phạm vi, theo ngày nhắn (múi giờ tenant). Xếp theo mã
     * dự án rồi thời điểm nhắn. Chỉ đọc.
     */
    projectChatMessages(tenantId: string, query: ProjectChatReportQuery): Promise<readonly ProjectChatReportRow[]>;
    /** Hiệu suất theo người phụ trách; `userId` có giá trị thì chỉ dòng của người đó. */
    performance(tenantId: string, query: ReportAnalyticsQuery): Promise<readonly PerformanceRow[]>;
    /** Gom theo nhóm dự án và theo nhãn dự án. */
    groups(
      tenantId: string,
      query: ReportAnalyticsQuery,
    ): Promise<{ readonly byGroup: readonly ReportGroupRow[]; readonly byTag: readonly ReportGroupRow[] }>;
    items(tenantId: string, query: ReportItemsQuery): Promise<ReportItemList>;
  };

  /**
   * Con trỏ sang module khác.
   *
   * Chỉ lưu con trỏ và nhãn hiển thị, KHÔNG sao chép nội dung nghiệp vụ của
   * module khác. Gỡ con trỏ là xoá cứng — ngoại lệ hợp lý so với quy ước
   * không xoá cứng, vì dòng này không mang giá trị nghiệp vụ.
   */
  /** Vai trò trong dự án do tenant định nghĩa, dùng chung mọi dự án. */
  readonly roleDefinition: {
    /** Mọi vai, đã sắp theo `sortOrder`, kèm số người đang giữ mỗi vai. */
    list(tenantId: string): Promise<
      readonly {
        readonly key: string;
        readonly name: string;
        readonly permissions: readonly ProjectPermission[];
        readonly isSystem: boolean;
        readonly sortOrder: number;
        readonly memberCount: number;
      }[]
    >;
    create(
      tenantId: string,
      actorUserId: string,
      input: { readonly key: string; readonly name: string; readonly permissions: readonly ProjectPermission[] },
    ): Promise<void>;
    update(
      tenantId: string,
      actorUserId: string,
      key: string,
      input: { readonly name: string; readonly permissions: readonly ProjectPermission[] },
    ): Promise<void>;
    remove(tenantId: string, key: string): Promise<void>;
  };
  /**
   * Danh mục nhóm dự án. Dự án trỏ tới nhóm bằng tên (`projects.project_type`), nên đổi tên hay xoá nhóm
   * phải sửa luôn các dự án thuộc nhóm trong cùng transaction.
   */
  readonly projectGroup: {
    /** Mọi nhóm, sắp theo `sortOrder` rồi tên, kèm số dự án của cả tenant. */
    list(tenantId: string): Promise<readonly ProjectGroup[]>;
    create(tenantId: string, actorUserId: string, name: string, code: string | null): Promise<void>;
    /**
     * Đổi tên nhóm và tên nhóm trên mọi dự án thuộc nhóm. `code` là `undefined` thì giữ mã viết tắt cũ, `null` là
     * bỏ mã.
     */
    rename(
      tenantId: string,
      actorUserId: string,
      id: string,
      name: string,
      code?: string | null,
    ): Promise<void>;
    /** Xoá nhóm; dự án thuộc nhóm về "Chưa phân loại". */
    remove(tenantId: string, id: string): Promise<void>;
  };
  /** Cài đặt dùng chung toàn tenant của Workspace, dạng khoá → giá trị JSON (vd quy tắc mã dự án). */
  readonly settings: {
    get(tenantId: string, key: string): Promise<unknown>;
    set(tenantId: string, key: string, value: unknown, actorUserId: string): Promise<void>;
    /** Những mức ưu tiên trong `priorities` đang được công việc hay việc ngoài dự án dùng. */
    prioritiesInUse(tenantId: string, priorities: readonly string[]): Promise<readonly string[]>;
  };
  /**
   * Nhật ký hành động nhạy cảm (chỉ ghi thêm, bảng `workspace_audit_log`). Tuỳ chọn để các store giả trong test không phải
   * cài; xem `recordWorkspaceAudit`: lỗi ghi nhật ký không làm hỏng thao tác chính.
   */
  readonly audit?: {
    record(tenantId: string, entry: WorkspaceAuditEntry): Promise<void>;
  };
  /**
   * Phương tiện di chuyển của công việc và lịch họp. Xe công ty chỉ được GIỮ ở HRM: lựa chọn và sự kiện
   * `workspace.fleet-booking.*` được ghi trong cùng một transaction, HRM trả lời `confirmed` hoặc `conflicted`.
   */
  readonly fleetTransport: {
    find(
      tenantId: string,
      sourceType: TransportSourceType,
      sourceId: string,
    ): Promise<SourceTransport | undefined>;
    /** Ghi lựa chọn mới; không đổi gì so với bản đang giữ thì không phát lại sự kiện. */
    save(tenantId: string, input: SaveSourceTransport): Promise<SourceTransport>;
    /** Bỏ phương tiện của nguồn (hoặc nguồn bị huỷ, xoá); đang giữ xe thì trả xe. */
    clear(tenantId: string, sourceType: TransportSourceType, sourceId: string): Promise<void>;
  };
  /** Thứ tự ưu tiên tính công, dùng chung toàn tenant. */
  readonly workdayRules: {
    list(tenantId: string): Promise<
      readonly { kind: string; label: string; rank: number | null; units: number; updatedAt: string }[]
    >;
    /** Ghi thứ tự và số công mới trong một transaction. */
    replace(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly order: readonly WorkdayRuleKind[];
        readonly units: Readonly<Record<WorkdayRuleKind, number>>;
        readonly normalUnits: number;
      },
    ): Promise<void>;
  };
  /** Đơn từ module khác gửi kèm dự án; ghi bằng sự kiện, ở đây chỉ đọc. */
  readonly projectRequest: {
    listByProject(tenantId: string, projectId: string): Promise<readonly ProjectRequest[]>;
    findById(tenantId: string, id: string): Promise<ProjectRequest | undefined>;
    /** Ghi yêu cầu huỷ hiệu lực và phát sự kiện cho module nguồn. */
    requestReversal(tenantId: string, input: ProjectRequestReversalRequestedPayload): Promise<void>;
  };
  readonly externalRef: {
    listByEntity(
      tenantId: string,
      entityType: 'project' | 'work_item',
      entityId: string,
    ): Promise<readonly ExternalReference[]>;
    listByProject(tenantId: string, projectId: string): Promise<readonly ExternalReference[]>;
    findById(tenantId: string, referenceId: string): Promise<ExternalReference | undefined>;
    /** Gắn lại cùng một hồ sơ thì cập nhật nhãn, không sinh dòng thứ hai. */
    upsert(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly entityType: 'project' | 'work_item';
        readonly entityId: string;
        readonly projectId: string;
        readonly moduleKey: ExternalModuleKey;
        readonly externalId: string;
        readonly externalCode?: string | null;
        readonly launchUrl: string;
        readonly cachedLabel?: string | null;
        readonly cachedStatus?: string | null;
      },
    ): Promise<ExternalReference>;
    /** Ghi lại nhãn vừa đọc được từ module gốc, kèm mốc `synced_at`. */
    refreshCache(
      tenantId: string,
      updates: readonly {
        readonly id: string;
        readonly cachedLabel?: string | null;
        readonly cachedStatus?: string | null;
      }[],
    ): Promise<void>;
    remove(tenantId: string, referenceId: string): Promise<void>;
    /** Con trỏ tới đúng một hồ sơ của module khác, để xử lý lại sự kiện không sinh việc trùng. */
    findByExternalId(
      tenantId: string,
      moduleKey: ExternalModuleKey,
      externalId: string,
    ): Promise<ExternalReference | undefined>;
    /**
     * Mọi con trỏ tới một hồ sơ, gồm công việc ở các dự án phụ của hồ sơ nhiều dự án (`allocationKey`). Tuỳ chọn để kho giả
     * trong test cũ không phải khai; vắng thì coi như chỉ có `findByExternalId`.
     */
    listByExternalId?(
      tenantId: string,
      moduleKey: ExternalModuleKey,
      externalId: string,
    ): Promise<readonly ExternalReference[]>;
  };

  /** Yêu cầu Quy trình mở hồ sơ cho công việc "Theo quy trình". */
  readonly procedureRequest: {
    listByProject(tenantId: string, projectId: string): Promise<readonly WorkItemProcedureRequest[]>;
    /**
     * Ghi (lại) yêu cầu ở trạng thái chờ và phát sự kiện cho Quy trình, cùng
     * transaction. Việc đang "Thủ công" được chuyển sang "Theo quy trình".
     */
    request(
      tenantId: string,
      actorUserId: string,
      input: WorkItemProcedureRequestDraft & {
        readonly workItemId: string;
        readonly workItemCode: string;
        readonly projectId: string;
        readonly title: string;
      },
    ): Promise<WorkItemProcedureRequest>;
    /** Quy trình đã mở hồ sơ: lưu con trỏ và đánh dấu yêu cầu xong, cùng transaction. */
    markStarted(
      tenantId: string,
      input: {
        readonly workItemId: string;
        readonly instanceId: string;
        readonly instanceCode: string;
        readonly title: string;
        readonly status: string;
      },
    ): Promise<void>;
    markRejected(tenantId: string, workItemId: string, reason: string): Promise<void>;
    /**
     * Công việc không còn gắn hồ sơ nào (hồ sơ bị xoá mà công việc được giữ): trả về "Thủ công" để không còn bị
     * coi là việc chạy theo quy trình. Gọi lại, hoặc việc vốn đã Thủ công, là no-op.
     */
    revertToManual(tenantId: string, workItemId: string): Promise<void>;
    /**
     * Quy trình đã thay hồ sơ cũ bằng hồ sơ mới: bỏ con trỏ hồ sơ cũ, gắn hồ sơ
     * mới và cập nhật yêu cầu, cùng transaction. Chạy lại với cùng hồ sơ mới là
     * no-op.
     */
    replaceStarted(
      tenantId: string,
      input: {
        readonly workItemId: string;
        readonly previousInstanceId: string;
        readonly definitionId: string;
        readonly instanceId: string;
        readonly instanceCode: string;
        readonly title: string;
        readonly status: string;
        readonly actorUserId: string;
      },
    ): Promise<WorkItemProcedureRequest>;
  };

  /** Phát một sự kiện tích hợp qua outbox của Workspace. */
  readonly integration: {
    emit(
      tenantId: string,
      input: {
        readonly type: string;
        readonly aggregateType: string;
        readonly aggregateId: string;
        readonly payload: Record<string, unknown>;
      },
    ): Promise<void>;
  };

  /**
   * Số liệu tài chính thô.
   *
   * Chỉ cộng bằng SQL; các giá trị dẫn xuất (dự kiến, lợi nhuận, biên) do
   * `domain/finance.rules.ts` tính — một chỗ duy nhất có công thức.
   */
  readonly finance: {
    /** Số liệu thô của nhiều dự án cùng lúc; dùng cho cả trang Báo cáo. */
    inputs(
      tenantId: string,
      projectIds: readonly string[],
    ): Promise<ReadonlyMap<string, FinanceInputs>>;
    /** Chỉ giá trị hợp đồng của nhiều dự án (nhẹ hơn `inputs`), cho cột hợp đồng ở danh sách dự án. */
    contractValues(
      tenantId: string,
      projectIds: readonly string[],
    ): Promise<ReadonlyMap<string, number | null>>;
    itemCosts(tenantId: string, projectId: string): Promise<readonly WorkItemCost[]>;
    updateProject(
      tenantId: string,
      projectId: string,
      input: UpdateProjectFinanceRequest,
    ): Promise<void>;
    updateItem(
      tenantId: string,
      workItemId: string,
      input: UpdateWorkItemCostRequest,
    ): Promise<void>;
    /**
     * Ghi một dòng sổ chi phí và cộng vào `work_items.actual_cost` trong CÙNG
     * transaction, sau khi khoá dòng công việc. Tổng bị âm thì từ chối.
     */
    addCostEntry(
      tenantId: string,
      actorUserId: string,
      input: {
        readonly workItemId: string;
        readonly projectId: string;
        readonly amount: number;
        readonly note: string;
      },
    ): Promise<CostEntry>;
    /** Mới nhất trước. Lọc theo công việc hoặc theo cả dự án. */
    listCostEntries(
      tenantId: string,
      filter: { readonly workItemId?: string; readonly projectId?: string },
      limit: number,
    ): Promise<readonly CostEntry[]>;
  };

  /**
   * Công việc ngoài dự án.
   *
   * Store không kiểm quyền — tầng ứng dụng đã làm. Riêng `changeStatus` tự
   * so trạng thái hiện tại với `from` trong transaction, để hai người bấm
   * cùng lúc không đè lên nhau.
   */
  readonly standaloneTask: {
    /** Việc mà `userId` giữ đúng vai trong ngăn `scope`, kèm việc cha nếu có. */
    listForUser(
      tenantId: string,
      userId: string,
      scope: StandaloneTaskScope,
    ): Promise<readonly { readonly task: StandaloneTask; readonly parent?: StandaloneTaskRef }[]>;
    /**
     * Việc do một trong các người này giao, phụ trách hoặc thực hiện (phạm vi xem theo nhánh). Tuỳ chọn: store không có
     * (test) thì ngăn "Trong nhánh" rỗng.
     */
    listForUsers?(
      tenantId: string,
      userIds: readonly string[],
    ): Promise<readonly { readonly task: StandaloneTask; readonly parent?: StandaloneTaskRef }[]>;
    findById(tenantId: string, taskId: string): Promise<StandaloneTask | undefined>;
    /** Việc con trực tiếp, theo thứ tự tạo. */
    children(tenantId: string, taskId: string): Promise<readonly StandaloneTask[]>;
    /** Chính việc này và mọi việc con cháu. */
    subtree(tenantId: string, taskId: string): Promise<readonly StandaloneTask[]>;
    /** Từ việc gốc xuống việc cha trực tiếp; rỗng với việc gốc. */
    ancestors(tenantId: string, taskId: string): Promise<readonly StandaloneTaskRef[]>;
    /** `userId` giữ vai nào đó ở một việc bất kỳ trong cây `rootId`. */
    isTreeMember(tenantId: string, rootId: string, userId: string): Promise<boolean>;
    /**
     * Tạo việc. Có `parentId` thì nối vào cây của việc cha (cùng `root_id`,
     * sâu thêm một cấp); theo quy trình thì phát sự kiện nhờ Quy trình mở hồ sơ.
     */
    create(
      tenantId: string,
      actorUserId: string,
      input: StandaloneTaskCreateModel,
    ): Promise<StandaloneTask>;
    /** Ghi đè các trường nội dung; `progressPercent` chỉ đổi khi có mặt. */
    update(
      tenantId: string,
      taskId: string,
      actorUserId: string,
      input: Partial<StandaloneTaskWriteModel> & {
        readonly progressPercent?: number;
        readonly manualProgressPercent?: number | null;
      },
    ): Promise<StandaloneTask>;
    /** `undefined` khi trạng thái hiện tại đã khác `from` (có người đổi trước). */
    changeStatus(
      tenantId: string,
      taskId: string,
      actorUserId: string,
      from: StandaloneTask['status'],
      next: StandaloneTask['status'],
      note: string | undefined,
      today: string,
    ): Promise<StandaloneTask | undefined>;
    /** Ghi một dòng lịch sử báo cáo tiến độ (không đổi tiến độ của việc: tầng ứng dụng làm). */
    addProgressReport(
      tenantId: string,
      input: {
        readonly taskId: string;
        readonly reportedBy: string;
        readonly reportedOn: string;
        readonly percent: number;
        readonly description?: string;
      },
    ): Promise<StandaloneTaskProgressReport>;
    /** Lịch sử báo cáo tiến độ, mới nhất trước. */
    listProgressReports(tenantId: string, taskId: string): Promise<readonly StandaloneTaskProgressReport[]>;
    /** Đầu việc của việc lẻ theo thứ tự. */
    listChecklist(tenantId: string, taskId: string): Promise<readonly StandaloneTaskChecklistItem[]>;
    /** Thêm đầu việc vào cuối danh sách. */
    addChecklistItems(
      tenantId: string,
      taskId: string,
      titles: readonly string[],
    ): Promise<readonly StandaloneTaskChecklistItem[]>;
    /** Sửa tên hoặc tích/bỏ tích một đầu việc; `undefined` khi đầu việc không thuộc việc này. */
    updateChecklistItem(
      tenantId: string,
      taskId: string,
      itemId: string,
      patch: { readonly title?: string; readonly done?: boolean },
      actorUserId: string,
    ): Promise<StandaloneTaskChecklistItem | undefined>;
    /** Xoá một đầu việc; `false` khi đầu việc không thuộc việc này. */
    removeChecklistItem(tenantId: string, taskId: string, itemId: string): Promise<boolean>;
    /** Như `workItem.updateBlockedReason`: `undefined` khi việc không còn ở `blocked`. */
    updateBlockedReason(
      tenantId: string,
      taskId: string,
      reason: string,
    ): Promise<StandaloneTask | undefined>;
    remove(tenantId: string, taskId: string): Promise<void>;
    history(
      tenantId: string,
      taskId: string,
      limit: number,
    ): Promise<readonly StandaloneTaskHistoryEntry[]>;
    /**
     * Cho trang "Công việc của tôi": việc đang mở mà tôi thực hiện (phụ
     * trách hoặc cùng làm), cộng việc tôi giao đang ở `review`.
     */
    forMyWork(tenantId: string, userId: string): Promise<readonly StandaloneTask[]>;

    /**
     * Huỷ hiệu lực: `status = 'cancelled'` kèm thông tin huỷ, ghi nhật ký, báo
     * người liên quan. `notifyProcedure` thì nhờ Quy trình huỷ hiệu lực hồ sơ
     * đã hoàn tất gắn với việc. Việc đã huỷ hiệu lực thì trả nguyên trạng.
     */
    reverse(
      tenantId: string,
      taskId: string,
      input: {
        readonly reversedBy: string;
        readonly reversedByName?: string;
        readonly reason: string;
        readonly today: string;
        readonly notifyProcedure: boolean;
        readonly adjustmentRequested: boolean;
      },
    ): Promise<StandaloneTask>;
    /** Các việc điều chỉnh của việc này (kể cả đã huỷ), cũ trước. */
    adjustments(tenantId: string, taskId: string): Promise<readonly StandaloneTaskAdjustmentRef[]>;
    /** Việc gắn với hồ sơ quy trình này, nếu có. */
    findByProcedureInstance(
      tenantId: string,
      instanceId: string,
    ): Promise<StandaloneTask | undefined>;

    /* Đồng bộ với hồ sơ quy trình (sự kiện từ module Quy trình). */
    markProcedureStarted(
      tenantId: string,
      taskId: string,
      instanceId: string,
      instanceCode: string,
    ): Promise<void>;
    markProcedureStartRejected(tenantId: string, taskId: string, reason: string): Promise<void>;
    /**
     * Hồ sơ vừa bắt đầu chạy: đưa việc Chưa làm sang Đang làm (theo cài đặt `onStarted`). Việc ở trạng thái
     * khác, hoặc gọi lại, là no-op.
     */
    applyProcedureStarted(
      tenantId: string,
      taskId: string,
      instanceCode: string,
      today: string,
    ): Promise<void>;
    /**
     * Hồ sơ đã đóng. Hoàn tất thì việc gốc tự sang Chờ duyệt, việc con tự
     * Hoàn thành; bị từ chối hay huỷ thì chỉ ghi nhận và báo người liên quan.
     * Gọi lại cho cùng hồ sơ không làm gì thêm.
     */
    applyProcedureOutcome(
      tenantId: string,
      instanceId: string,
      outcome: StandaloneTaskProcedureOutcome,
      instanceCode: string,
      today: string,
      /** Cài đặt liên kết hồ sơ của tenant; vắng thì giữ cách xử lý mặc định. */
      rules?: StandaloneProcedureOutcomeRules,
    ): Promise<void>;
  };

  /**
   * Khách hàng chủ quản của dự án.
   *
   * Store không kiểm quyền — tầng ứng dụng đã làm. Mã khách hàng duy nhất
   * trong tenant (UNIQUE trên cột `code`); hai request cùng mã thì người thua
   * nhận lỗi trùng mã.
   */
  readonly customer: {
    /** Danh sách khách hàng kèm số hợp đồng và số dự án, mới nhất trước. */
    list(
      tenantId: string,
      query?: { readonly search?: string },
    ): Promise<readonly CustomerSummary[]>;
    findById(tenantId: string, customerId: string): Promise<Customer | undefined>;
    findByCode(tenantId: string, code: string): Promise<Customer | undefined>;
    create(
      tenantId: string,
      actorUserId: string,
      input: CustomerWriteModel,
    ): Promise<Customer>;
    update(
      tenantId: string,
      customerId: string,
      input: CustomerUpdateModel,
    ): Promise<Customer>;
    remove(tenantId: string, customerId: string): Promise<void>;
    /** Số hợp đồng và dự án đang trỏ tới khách hàng; dùng để chặn xoá. */
    dependents(tenantId: string, customerId: string): Promise<CustomerDependents>;
  };

  /** Hợp đồng của khách hàng. Mã hợp đồng duy nhất trong tenant. */
  readonly contract: {
    listByCustomer(tenantId: string, customerId: string): Promise<readonly Contract[]>;
    findById(tenantId: string, contractId: string): Promise<Contract | undefined>;
    findByCode(tenantId: string, code: string): Promise<Contract | undefined>;
    create(
      tenantId: string,
      actorUserId: string,
      input: ContractWriteModel,
    ): Promise<Contract>;
    update(
      tenantId: string,
      contractId: string,
      input: ContractUpdateModel,
    ): Promise<Contract>;
    remove(tenantId: string, contractId: string): Promise<void>;
  };

  readonly history: {
    listByWorkItem(
      tenantId: string,
      workItemId: string,
      limit: number,
    ): Promise<readonly WorkItemStatusHistoryEntry[]>;
    listByProject(
      tenantId: string,
      projectId: string,
      limit: number,
    ): Promise<readonly WorkItemStatusHistoryEntry[]>;
  };
}
