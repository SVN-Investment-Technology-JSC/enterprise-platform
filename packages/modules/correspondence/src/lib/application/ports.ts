import type {
  ApproverRule,
  AssignmentRole,
  AssignmentStatus,
  AttachmentDownloadMode,
  AttachmentDownloadTicket,
  AttachmentKind,
  CatalogItem,
  CatalogKind,
  CorrespondenceSettings,
  DeliveryStatus,
  EnvelopeStatus,
  LetterDirection,
  LetterDirective,
  LetterCondition,
  LetterHistoryAction,
  LetterStage,
  LetterStepDecision,
  LetterStepStatus,
  Register,
  ReturnTarget,
  RevokeKind,
  SentAs,
  StepMode,
  StepType,
  Workflow,
  WorkflowStep,
} from '@enterprise-platform/contracts-correspondence';
import type {
  SharedFilingDocumentRequest,
  SharedFilingDocumentResponse,
  SharedFilingFolderUpdateRequest,
  SharedFilingVersionRequest,
  SharedFilingVersionResponse,
} from '@enterprise-platform/contracts-shared';
import type { OrganizationSnapshot } from '../domain/organization.js';

/** Người gọi API, guard dựng từ quyết định truy cập của Platform. */
export interface CorrespondenceActor {
  readonly tenantId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly isTenantAdmin: boolean;
  readonly canRegister: boolean;
  readonly canCreateOutgoing: boolean;
  readonly canPublish: boolean;
  readonly canArchive: boolean;
  readonly canDeleteLetter?: boolean;
  readonly canRevokeLetter?: boolean;
  readonly canExportLedger?: boolean;
  readonly canMentionConfidential?: boolean;
  /** Có quyền lãnh đạo: nằm trong nhóm "lãnh đạo" để người trình chọn. */
  readonly canDirect: boolean;
  readonly canReadAll: boolean;
  readonly canReadConfidential: boolean;
  readonly canReadReports: boolean;
  readonly canConfigure: boolean;
  readonly canManageDelegations?: boolean;
  /** Quản trị văn thư (`correspondence.manage`): chỉ định người làm văn thư, hạ độ mật, tắt "mật chỉ người liên quan". */
  readonly canManage?: boolean;
}

/* ---------------------------------------------------------------- bản ghi */

export interface LetterRecord {
  readonly id: string;
  readonly direction: LetterDirection;
  readonly year: number;
  readonly seq: number;
  /** Số đến (công văn đến) hay số dự thảo (công văn đi). */
  readonly incomingNo: string;
  readonly receivedOn: string;
  readonly senderOrg: string;
  readonly senderRef?: string;
  readonly senderDate?: string;
  readonly subject: string;
  readonly kind: string;
  readonly urgency: string;
  readonly confidentiality: string;
  readonly dueOn?: string;
  readonly stage: LetterStage;
  readonly workflowId?: string;
  readonly workflowName?: string;
  /** Ghi chú khi văn thư giao phòng ban (công văn đến). */
  readonly instruction?: string;
  readonly authorUserId?: string;
  readonly authorUnitId?: string;
  readonly authorUnitName?: string;
  readonly relatedLetterId?: string;
  readonly completionNote?: string;
  readonly outgoingNo?: string;
  readonly publishedOn?: string;
  readonly recipient?: string;
  readonly deliveryMethod?: string;
  readonly deliveryStatus?: DeliveryStatus;
  readonly deliveryNote?: string;
  readonly deliveredOn?: string;
  readonly archiveCode?: string;
  readonly archivedOn?: string;
  readonly cancelReason?: string;
  /** Đề nghị huỷ công văn đã ban hành / hoàn tất. */
  readonly revokeKind?: RevokeKind;
  readonly revokeReason?: string;
  readonly revokeRequestedBy?: string;
  readonly revokeRequestedAt?: string;
  readonly revokeApproverIds?: readonly string[];
  /** Phân loại sơ bộ lúc tiếp nhận. */
  readonly envelopeStatus?: EnvelopeStatus;
  readonly sealed?: boolean;
  readonly pageCount?: number;
  readonly copyCount?: number;
  readonly addressedTo?: string;
  readonly addressedUserId?: string;
  /** Bút phê của bước chỉ đạo gần nhất (tên người lấy lúc đọc). */
  readonly directive?: Omit<LetterDirective, 'byName'>;
  /** Người làm ô cuối theo cấu hình quy trình (trống là văn thư). */
  readonly closerIds?: readonly string[];
  /** Sổ đăng ký (đến: lúc vào sổ; đi: lúc ban hành); tên sổ chỉ đọc. */
  readonly registerId?: string;
  readonly registerName?: string;
  /** Công văn đi: người ký, chức vụ người ký. */
  readonly signerUserId?: string;
  readonly signerName?: string;
  readonly signerTitle?: string;
  /** Thư riêng gửi đích danh: chuyển thẳng người nhận, không vào quy trình. */
  readonly personal?: boolean;
  /** Công văn đi: gửi với danh nghĩa cá nhân người soạn hay cả phòng ban. */
  readonly sentAs?: SentAs;
  /** Quy trình chọn riêng cho công văn; trống là tự chọn. */
  readonly chosenWorkflowId?: string;
  /** Xoá mềm: công văn đã huỷ được xoá khỏi Văn thư. */
  readonly deletedAt?: string;
  readonly deletedBy?: string;
  readonly sharedFolderId?: string;
  readonly receivedBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StepRecord {
  readonly id: string;
  readonly seq: number;
  readonly name: string;
  /** Phòng ban xử lý, văn thư kiểm tra hay duyệt. */
  readonly kind: StepType;
  /** Luật người duyệt; chỉ bước duyệt có. */
  readonly approver?: ApproverRule;
  /** Bước chỉ đạo (bút phê). */
  readonly directs?: boolean;
  readonly rejectTo?: ReturnTarget;
  readonly dueDays?: number;
  readonly status: LetterStepStatus;
  /** Khi nào bước xong; trống là mặc định của loại bước. */
  readonly mode?: StepMode;
  readonly chosenUserId?: string;
  readonly assigneeUserIds: readonly string[];
  /** Bước "tất cả cùng duyệt": người phải duyệt (không tính người được ủy quyền), người đã duyệt. */
  readonly requiredUserIds?: readonly string[];
  readonly approvedBy?: readonly string[];
  /** Bước phòng ban xử lý: phòng ban cố định, khoá chọn lại. */
  readonly units?: readonly { readonly unitId: string; readonly role: AssignmentRole }[];
  readonly lockUnits?: boolean;
  readonly activatedAt?: string;
  readonly actedBy?: string;
  readonly actedAt?: string;
  readonly decision?: LetterStepDecision;
  readonly note?: string;
}

export interface AssignmentRecord {
  readonly id: string;
  readonly letterId: string;
  readonly unitId: string;
  readonly unitName: string;
  readonly role: AssignmentRole;
  readonly round: number;
  readonly status: AssignmentStatus;
  readonly handlerUserId?: string;
  readonly responseNote?: string;
  readonly submittedBy?: string;
  readonly submittedAt?: string;
  readonly revisionReason?: string;
}

export interface AttachmentRecord {
  readonly id: string;
  readonly letterId: string;
  readonly kind: AttachmentKind;
  readonly assignmentId?: string;
  readonly sharedDocumentId: string;
  readonly sharedVersionId: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
  readonly versionNo: number;
  readonly uploadedBy: string;
  readonly createdAt: string;
}

export interface HistoryRecord {
  readonly id: string;
  readonly action: LetterHistoryAction;
  readonly summary: string;
  readonly note?: string;
  readonly actorUserId?: string;
  readonly at: string;
}

export interface CommentRecord {
  readonly id: string;
  readonly stage: LetterStage;
  readonly stepName?: string;
  readonly body: string;
  readonly mentionedUserIds: readonly string[];
  readonly authorId: string;
  readonly at: string;
}

/** Một dòng danh sách: công văn kèm bước, phòng ban và người được nhắc tên (để tính quyền xem). */
export interface LetterListRow extends LetterRecord {
  readonly steps: readonly (Pick<StepRecord, 'seq' | 'name' | 'kind' | 'status' | 'assigneeUserIds' | 'actedBy' | 'rejectTo' | 'approvedBy' | 'mode'> & {
    /** Bước văn thư kiểm tra giao người riêng (không phải người làm văn thư). */
    readonly ownActors?: boolean;
  })[];
  readonly assignments: readonly Pick<AssignmentRecord, 'unitId' | 'unitName' | 'role' | 'status' | 'submittedBy' | 'handlerUserId' | 'submittedAt'>[];
  /** Có công văn đi (chưa huỷ) trả lời công văn này. */
  readonly replied?: boolean;
  readonly mentionedUserIds: readonly string[];
}

export interface LetterListFilter {
  /**
   * Bỏ trống là mọi công văn. Có thì chỉ công văn người này liên quan, cộng công văn
   * không mật (`readAll`) và công văn mật (`readConfidential`) nếu được phép.
   */
  readonly visibleTo?: {
    readonly userId: string;
    readonly unitIds: readonly string[];
    readonly readAll: boolean;
    readonly readConfidential: boolean;
  };
  readonly direction?: LetterDirection;
  readonly stages?: readonly LetterStage[];
  readonly year?: number;
  readonly search?: string;
  readonly registerId?: string;
  /** Ngày vào sổ từ, đến (tính cả hai đầu). */
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly kind?: string;
  readonly limit: number;
}

/* ---------------------------------------------------------------- ghi */

export type LetterPatch = Partial<
  Omit<LetterRecord, 'id' | 'direction' | 'year' | 'seq' | 'incomingNo' | 'registerName' | 'receivedBy' | 'createdAt' | 'updatedAt'>
>;

export interface LetterInsert {
  readonly direction: LetterDirection;
  readonly receivedOn: string;
  readonly senderOrg: string;
  readonly senderRef?: string;
  readonly senderDate?: string;
  readonly subject: string;
  readonly kind: string;
  readonly urgency: string;
  readonly confidentiality: string;
  readonly dueOn?: string;
  readonly stage: LetterStage;
  readonly authorUserId?: string;
  readonly authorUnitId?: string;
  readonly authorUnitName?: string;
  readonly relatedLetterId?: string;
  readonly recipient?: string;
  readonly sentAs?: SentAs;
  readonly chosenWorkflowId?: string;
  readonly receivedBy: string;
}

export interface OutboxEvent {
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface HistoryInsert {
  readonly action: LetterHistoryAction;
  readonly summary: string;
  readonly note?: string;
  readonly actorUserId?: string;
}

export interface StepUpdate {
  readonly status?: LetterStepStatus;
  readonly chosenUserId?: string | null;
  readonly assigneeUserIds?: readonly string[];
  readonly requiredUserIds?: readonly string[];
  readonly approvedBy?: readonly string[];
  readonly activate?: boolean;
  readonly actedBy?: string | null;
  readonly decision?: LetterStepDecision | null;
  readonly note?: string | null;
}

/**
 * Một lượt ghi trên một công văn, trong một transaction và đã khoá dòng công văn
 * (`SELECT … FOR UPDATE`), nên hai người bấm cùng lúc không cùng chuyển bước.
 */
export interface LetterTransaction {
  readonly letter: LetterRecord;
  readonly steps: readonly StepRecord[];
  readonly assignments: readonly AssignmentRecord[];
  readonly mentionedUserIds: readonly string[];
  update(patch: LetterPatch): Promise<LetterRecord>;
  nextNumber(kind: 'outgoing' | 'archive', year: number): Promise<number>;
  /** Số đi của một sổ đăng ký; ghi `registerId` cùng số đi ở lần `update` có `outgoingNo`. */
  nextRegisterNumber(registerId: string, year: number): Promise<number>;
  /** Thay toàn bộ bước của công văn bằng các bước chép từ quy trình. */
  replaceSteps(steps: readonly WorkflowStep[]): Promise<void>;
  updateStep(stepId: string, update: StepUpdate): Promise<void>;
  /** Thêm phòng ban mới hay đưa phòng ban đã có về chờ ở lượt mới; ghi người xử lý nếu có. */
  assign(
    units: readonly { readonly unitId: string; readonly unitName: string; readonly handlerUserId?: string; readonly role?: AssignmentRole }[],
  ): Promise<void>;
  /** Bỏ phòng ban khỏi công văn (văn thư giao lại không còn chọn phòng đó). */
  removeAssignments(assignmentIds: readonly string[]): Promise<void>;
  setHandler(assignmentId: string, handlerUserId: string | null): Promise<void>;
  submitAssignment(assignmentId: string, input: { readonly note: string; readonly userId: string }): Promise<void>;
  reopenAssignments(assignmentIds: readonly string[], reason: string): Promise<void>;
  addAttachment(
    input: Omit<AttachmentRecord, 'id' | 'letterId' | 'createdAt' | 'sizeBytes' | 'versionNo'>,
  ): Promise<AttachmentRecord>;
  /** Tệp chuyển sang phiên bản mới, chưa tải lên xong (dung lượng về trống), người tải là người tải phiên bản này. */
  setAttachmentVersion(
    attachmentId: string,
    input: {
      readonly sharedVersionId: string;
      readonly versionNo: number;
      readonly fileName: string;
      readonly contentType: string;
      readonly uploadedBy: string;
    },
  ): Promise<void>;
  removeAttachment(attachmentId: string): Promise<void>;
  addComment(input: Omit<CommentRecord, 'id' | 'at'>): Promise<CommentRecord>;
  history(entry: HistoryInsert): Promise<void>;
  outbox(event: OutboxEvent): Promise<void>;
}

export interface CatalogUpsert {
  readonly kind: CatalogKind;
  readonly code: string;
  readonly name: string;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly defaultDueDays: number | null;
  readonly workflowId: string | null;
  readonly outgoingWorkflowId: string | null;
  readonly defaultUnitIds: readonly string[];
  readonly highlight: boolean;
  readonly restricted: boolean;
  readonly abbreviation: string | null;
  readonly numberFormat: string | null;
}

export interface WorkflowDeletion {
  readonly deleted: boolean;
  /** Tên loại văn bản đang gắn quy trình. */
  readonly types: readonly string[];
  /** Số công văn (chưa xoá) chạy hay chọn riêng quy trình, vài số đầu, và tổng số. */
  readonly letters: readonly string[];
  readonly letterCount: number;
}

export interface RegisterUpsert {
  readonly direction: LetterDirection;
  readonly name: string;
  readonly numberFormat: string;
  readonly confidential: boolean;
  readonly letterTypes: readonly string[];
  readonly isDefault: boolean;
  readonly isActive: boolean;
  readonly sortOrder: number;
}

/**
 * Cấp số khi vào sổ: số dự thảo của công văn đi (bộ đếm chung, hậu tố), hay số của một sổ đăng ký
 * (bộ đếm của sổ, `format` dựng số hiển thị từ số thứ tự).
 */
export type LetterNumbering =
  | { readonly counter: 'draft'; readonly suffix: string }
  | { readonly registerId: string; readonly format: (seq: number) => string };

export interface WorkflowUpsert {
  readonly name: string;
  readonly description: string | null;
  readonly direction: LetterDirection;
  readonly isActive: boolean;
  readonly isDefault: boolean;
  readonly startName: string | null;
  readonly endName: string | null;
  readonly autoStart: boolean;
  readonly endActor: ApproverRule | null;
  readonly autoEnd: boolean;
  readonly archive: boolean;
  readonly steps: readonly WorkflowStep[];
  readonly conditions: LetterCondition | null;
}

/** Một dòng nhật ký cấu hình / xuất sổ: ai làm gì, tóm tắt và chi tiết trước/sau. */
export interface ConfigAuditEntry {
  readonly userId: string;
  /** `settings.clerks`, `settings.delegations`, `settings.restricted_view`, `settings`, `catalog`, `workflow`, `register`, `ledger.export`... */
  readonly kind: string;
  readonly summary: string;
  readonly details?: Record<string, unknown>;
}

export interface CorrespondenceStore {
  tablesReady(tenantId: string): Promise<boolean>;

  settings(tenantId: string): Promise<CorrespondenceSettings>;
  saveSettings(tenantId: string, userId: string, settings: CorrespondenceSettings): Promise<void>;
  /**
   * Nhật ký thay đổi cấu hình và xuất sổ (chỉ ghi thêm, bảng `config_audit`). Lỗi ghi không làm hỏng thao tác chính
   * (bên gọi nuốt lỗi và cảnh báo); store chưa có bảng thì bỏ qua.
   */
  recordAudit(tenantId: string, entry: ConfigAuditEntry): Promise<void>;

  catalog(tenantId: string): Promise<CatalogItem[]>;
  saveCatalogItem(tenantId: string, userId: string, id: string | undefined, input: CatalogUpsert): Promise<CatalogItem>;
  deleteCatalogItem(tenantId: string, id: string): Promise<boolean>;

  workflows(tenantId: string): Promise<Workflow[]>;
  /** Đặt `isDefault` thì bỏ cờ mặc định ở quy trình khác cùng luồng, cùng transaction. */
  saveWorkflow(tenantId: string, userId: string, id: string | undefined, input: WorkflowUpsert): Promise<Workflow>;
  /**
   * Xoá quy trình chưa có gì dùng: loại văn bản đang gắn, công văn (chưa xoá) chạy hay chọn riêng quy trình này
   * thì không xoá, trả về những thứ đang dùng. Công văn đã xoá không chặn (giữ tên quy trình đã chạy).
   */
  deleteWorkflow(tenantId: string, id: string): Promise<WorkflowDeletion>;

  registers(tenantId: string): Promise<Register[]>;
  /** Đặt `isDefault` thì bỏ cờ mặc định ở sổ khác cùng luồng, cùng transaction. */
  saveRegister(tenantId: string, userId: string, id: string | undefined, input: RegisterUpsert): Promise<Register>;
  /** Chỉ xoá được sổ chưa có công văn nào. */
  deleteRegister(tenantId: string, id: string): Promise<boolean>;

  /**
   * Vào sổ một công văn: cấp số theo bộ đếm của luồng (`incoming`: số đến, `draft`: số dự
   * thảo công văn đi) rồi ghi dòng, một transaction.
   */
  createLetter(
    tenantId: string,
    input: LetterInsert,
    numbering: LetterNumbering,
    after: (tx: LetterTransaction) => Promise<void>,
  ): Promise<LetterRecord>;

  withLetter<T>(tenantId: string, letterId: string, work: (tx: LetterTransaction) => Promise<T>): Promise<T>;

  findLetter(tenantId: string, letterId: string): Promise<LetterRecord | undefined>;
  listLetters(tenantId: string, filter: LetterListFilter): Promise<LetterListRow[]>;
  countArchived(tenantId: string, visibleTo?: LetterListFilter['visibleTo']): Promise<number>;
  steps(tenantId: string, letterId: string): Promise<StepRecord[]>;
  assignments(tenantId: string, letterId: string): Promise<AssignmentRecord[]>;
  attachments(tenantId: string, letterId: string): Promise<AttachmentRecord[]>;
  findAttachment(tenantId: string, attachmentId: string): Promise<AttachmentRecord | undefined>;
  /** Tệp của nhiều công văn một lượt (cây lưu trữ), kèm tên phòng ban gửi tệp kết quả. */
  attachmentsOf(tenantId: string, letterIds: readonly string[]): Promise<(AttachmentRecord & { readonly unitName?: string })[]>;
  completeAttachment(tenantId: string, attachmentId: string, sizeBytes: number): Promise<void>;
  comments(tenantId: string, letterId: string): Promise<CommentRecord[]>;
  history(tenantId: string, letterId: string): Promise<HistoryRecord[]>;

  userNames(tenantId: string, userIds: readonly string[]): Promise<Map<string, string>>;
  people(tenantId: string): Promise<{ userId: string; name: string }[]>;
  leaders(tenantId: string): Promise<{ userId: string; name: string }[]>;
}

export const CORRESPONDENCE_STORE = Symbol('CORRESPONDENCE_STORE');

/* --------------------------------------------------------------- kho tệp */

export interface FileStore {
  create(tenantId: string, input: Omit<SharedFilingDocumentRequest, 'module'>): Promise<SharedFilingDocumentResponse>;
  addVersion(
    tenantId: string,
    documentId: string,
    input: Omit<SharedFilingVersionRequest, 'module'>,
  ): Promise<SharedFilingVersionResponse>;
  complete(tenantId: string, documentId: string, versionId: string, sizeBytes: number): Promise<void>;
  download(tenantId: string, documentId: string, userId: string, mode: AttachmentDownloadMode): Promise<AttachmentDownloadTicket>;
  trash(tenantId: string, documentId: string, userId: string): Promise<void>;
  updateFolder(tenantId: string, folderId: string, input: Omit<SharedFilingFolderUpdateRequest, 'module'>): Promise<void>;
}

export const FILE_STORE = Symbol('CORRESPONDENCE_FILE_STORE');

export class FileStoreMissingError extends Error {
  constructor() {
    super('Shared filing resource not found.');
    Object.setPrototypeOf(this, FileStoreMissingError.prototype);
  }
}

/* --------------------------------------------------------------- tổ chức */

export interface OrganizationReader {
  snapshot(tenantId: string): Promise<OrganizationSnapshot>;
}

export const ORGANIZATION_READER = Symbol('CORRESPONDENCE_ORGANIZATION_READER');
