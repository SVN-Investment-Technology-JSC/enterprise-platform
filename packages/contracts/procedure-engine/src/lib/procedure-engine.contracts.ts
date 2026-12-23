import type { ProcedureProjectAllocation, ProcedureProjectAllocationInput } from './procedure-project-allocation.js';
import type {
  ProcedureApprovalMode,
  ProcedureApprovalSummary,
  ProcedureStageDecision,
  ProcedureStepApprover,
} from './procedure-approval-mode.js';
import type { ProcedureLinkedInstanceRef, ProcedureLinkedOptions } from './procedure-linked.js';
import type { ProcedureSourceSummary } from './procedure-source-summary.js';
import type {
  ProcedureAssignmentResolution,
  ProcedureAttributeDefinition,
  ProcedureAttributeValue,
  ProcedureAttributeValueRecord,
  ProcedureFlowSnapshot,
  ProcedureGatewayDecision,
  ProcedureGatewayDefinition,
  ProcedurePathEntry,
  ProcedureProgress,
} from './procedure-flow.types.js';
import type { ProcedureStepFinanceVoucher, ProcedureStepIntegration } from './procedure-finance-step.js';
import type { ProcedureSlaState } from './procedure-sla.js';

export const PROCEDURE_KINDS = [
  'process',
  'maintenance_linked',
  'maintenance_direct',
] as const;

export type ProcedureKind = (typeof PROCEDURE_KINDS)[number];

export const PROCEDURE_DEFINITION_STATUSES = [
  'draft',
  'published',
  'archived',
] as const;

export type ProcedureDefinitionStatus =
  (typeof PROCEDURE_DEFINITION_STATUSES)[number];

export const PROCEDURE_RACI_ROLES = ['R', 'A', 'C', 'S', 'I', 'E'] as const;

export type ProcedureRaciRole = (typeof PROCEDURE_RACI_ROLES)[number];

export const PROCEDURE_STAGE_ORDER: ProcedureRaciRole[] = [
  'S',
  'R',
  'E',
  'C',
  'A',
];

export const PROCEDURE_RUNTIME_ACTIONS = [
  'approve',
  'reject',
  'return',
  'complete',
  'cancel',
  'comment',
] as const;

export type ProcedureRuntimeAction = (typeof PROCEDURE_RUNTIME_ACTIONS)[number];

/**
 * Hành động gửi lên `POST instances/:id/actions`: các hành động của người đang giữ pha (`ProcedureRuntimeAction`) cộng
 * `withdraw` (hoàn duyệt) của người VỪA duyệt xong. `withdraw` không nằm trong `availableActions`: người hoàn duyệt không
 * còn giữ pha hiện tại, và hồ sơ không được đếm là "đang chờ họ xử lý" (xem `ProcedureRuntimeAuthorization.canWithdraw`).
 */
export type ProcedureApplyAction = ProcedureRuntimeAction | 'withdraw';

/**
 * `initiator_manager` là chủ thể động: không trỏ vào ai cố định mà được phân giải
 * thành chức danh cụ thể lúc bước được kích hoạt, theo quan hệ "Báo cáo cho"
 * tính từ chức danh của người khởi tạo.
 */
export type ProcedureSubjectType =
  | 'organization_unit'
  | 'position'
  | 'user'
  | 'initiator_manager'
  /**
   * "Toàn bộ nhân viên": mọi thành viên của tenant. Chỉ hợp lệ với vai S (ai cũng được
   * khởi tạo hồ sơ); không trỏ vào id cụ thể nên dùng PROCEDURE_EVERYONE_SUBJECT_ID.
   */
  | 'everyone';

/** subjectId quy ước của chủ thể `everyone` (không lưu xuống cột subject_id). */
export const PROCEDURE_EVERYONE_SUBJECT_ID = 'everyone';

/** Chủ thể cố định dùng làm dự phòng khi leo hết chuỗi quản lý mà vẫn không có ai. */
export interface ProcedureManagerFallback {
  readonly subjectType: 'organization_unit' | 'position' | 'user';
  readonly subjectId: string;
  readonly subjectLabel?: string;
}

export const E_TASK_SOURCES = [
  'task_list',
  'equipment_template',
  'manual',
  'inventory_asset',
  'inventory_material',
] as const;

export type ETaskSource = (typeof E_TASK_SOURCES)[number];

/**
 * Configuration for a Role E assignment, stored in raci_assignments.e_task_config.
 *
 * `taskTemplate` is resolved once at publish time and then frozen: a published
 * version must keep executing the same task list even if the source asset is
 * edited later, so it is never re-read at runtime.
 *
 * Ngoại lệ duy nhất là BẢN SAO trong hồ sơ: khi hồ sơ mang `assetCode` riêng
 * (work order mở cho một thiết bị cụ thể), bản sao đó được nạp lại theo đúng
 * thiết bị đang làm. Định nghĩa vẫn giữ nguyên bản đóng băng, nên một quy trình
 * bảo trì dùng chung cho cả dãy máy không còn chạy theo đầu việc của mỗi máy
 * đầu tiên được gõ vào lúc thiết kế.
 */
export interface ProcedureETaskConfig {
  /** Source asset code when eTaskSource is 'inventory_asset'. */
  readonly assetCode?: string;
  /** Source material code when eTaskSource is 'inventory_material'. */
  readonly materialCode?: string;
  /** Snapshot taken at publish; absent while the definition is still a draft. */
  readonly taskTemplate?: readonly Record<string, unknown>[];
  readonly resolvedAt?: string;
}

export interface ProcedureRaciAssignment {
  id: string;
  role: ProcedureRaciRole;
  subjectType: ProcedureSubjectType;
  subjectId: string;
  subjectLabel?: string;
  fixedRollbackStepId?: string;
  eTaskSource?: ETaskSource;
  eTaskConfig?: ProcedureETaskConfig;
  /** Chỉ với `initiator_manager`; bắt buộc lúc công bố. */
  managerFallback?: ProcedureManagerFallback;
  /**
   * Chỉ có ở assignment do hệ thống sinh khi phân giải `initiator_manager`: đây là bản của NGƯỜI DỰ PHÒNG, đi kèm
   * assignment của quản lý trực tiếp (có id là giá trị trường này). Bị loại bỏ khi bước được phân giải lại.
   */
  fallbackOfAssignmentId?: string;
}

/**
 * Vật tư/dụng cụ mà một bước cần để làm được.
 *
 * `materialName` và `unit` được chụp lại **lúc công bố**, cùng khuôn với
 * `eTaskConfig.taskTemplate`: hồ sơ đang chạy không được đổi nội dung khi Kho
 * sửa danh mục. Còn số tồn thì ngược lại — luôn đọc mới lúc chạy.
 */
export interface ProcedureStepMaterial {
  readonly materialCode: string;
  readonly quantity: number;
  readonly note?: string;
  /** Chụp lúc công bố; vắng mặt khi quy trình còn là bản nháp. */
  readonly materialName?: string;
  readonly unit?: string;
}

/**
 * Kết quả kiểm tồn của một bước.
 *
 * Cố ý **không** thêm giá trị mới vào `ProcedureInstanceStepStatus`: enum đó điều
 * khiển máy trạng thái `advance()`, thêm một giá trị buộc mọi nhánh switch phải
 * sửa và rất dễ sinh lỗi câm. Bước thiếu hàng vẫn ở `active`, chỉ bị chặn hoàn
 * tất và hiện cảnh báo.
 */
/** Một dòng đối chiếu cần–có; `short` là phần thiếu, 0 nghĩa là đủ. */
export interface ProcedureStepMaterialCheckLine {
  readonly materialCode: string;
  readonly materialName?: string;
  readonly unit?: string;
  readonly required: number;
  readonly available: number;
  readonly short: number;
}

export interface ProcedureStepMaterialCheck {
  readonly state: 'ok' | 'short';
  readonly checkedAt: string;
  readonly lines: readonly ProcedureStepMaterialCheckLine[];
}

export interface ProcedureStepDefinition {
  id: string;
  key: string;
  order: number;
  name: string;
  description?: string;
  linkedDefinitionId?: string;
  /** Cấu hình hồ sơ nối tiếp (người khởi tạo, chép thuộc tính); vắng = "Hệ thống", không chép (hành vi cũ). */
  linkedOptions?: ProcedureLinkedOptions;
  /** Vật tư bước này cần; thiếu hàng thì bước bị chặn hoàn tất. */
  materials?: ProcedureStepMaterial[];
  /** Cam kết thời gian hoàn thành bước, tính bằng giờ. Bỏ trống = bước không có SLA. */
  slaHours?: number;
  /** Trường dữ liệu người thực hiện bước nhập khi chạy hồ sơ. */
  attributes?: ProcedureAttributeDefinition[];
  /** Bước tích hợp (ví dụ bước Tài chính): việc làm thật nằm ở module khác. */
  integration?: ProcedureStepIntegration;
  /**
   * Cách hoàn thành pha R/C/A khi pha có từ 2 người duyệt (xem `ProcedureApprovalMode`). Bỏ trống = `any`, đúng hành vi
   * của các quy trình tạo trước khi có tuỳ chọn này.
   */
  approvalMode?: ProcedureApprovalMode;
  /**
   * Duyệt ngoại lệ: admin chọn sẵn ở ma trận các ngoại lệ áp cho bước này; lúc chạy người dùng không chọn gì.
   * Vắng mặt hoặc `enabled = false` = tắt, hồ sơ chạy như trước.
   */
  exceptionApproval?: ProcedureStepExceptionApproval;
  assignments: ProcedureRaciAssignment[];
}

export interface ProcedureDefinition {
  id: string;
  code: string;
  name: string;
  description?: string;
  kind: ProcedureKind;
  /**
   * Mã nhóm, lấy từ danh mục nhóm trong cấu hình module.
   *
   * Là chuỗi tự do chứ không phải union: admin thêm/xoá nhóm được nên không thể
   * đóng cứng danh sách trong code. Bản nháp phải có nhóm mới công bố được;
   * những bản đã công bố từ trước đợt này thì không có, và vẫn hợp lệ.
   */
  category?: string;
  status: ProcedureDefinitionStatus;
  versionNumber: number;
  steps: ProcedureStepDefinition[];
  /** Thuộc tính cấp quy trình, dùng chung cho mọi bước. */
  attributes?: ProcedureAttributeDefinition[];
  /** Điểm rẽ nhánh. Vắng mặt hoặc rỗng = quy trình tuyến tính. */
  gateways?: ProcedureGatewayDefinition[];
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
  /**
   * Xoá mềm một quy trình đã lưu trữ: không còn hiện trên giao diện nhưng vẫn
   * giữ trong DB, vì các hồ sơ cũ còn tham chiếu tới nó.
   */
  deletedAt?: string;
  /**
   * Định nghĩa do một phân hệ khác dựng và quản lý (ví dụ luồng duyệt của Kinh doanh): ẩn khỏi danh sách quy trình và
   * danh sách mở hồ sơ, không sửa, công bố lại hay xoá được ở module Quy trình; chỉ phân hệ nguồn tạo bản mới qua API
   * nội bộ. Hồ sơ đang chạy vẫn dùng bản chụp của chính nó.
   */
  managedBy?: ProcedureManagedBy;
  /**
   * Cho phép duyệt / không duyệt (huỷ) HÀNG LOẠT hồ sơ của quy trình này ở trang Tổng quan. Vắng hoặc `false` = không
   * cho (mặc định an toàn). Đọc trực tiếp từ quy trình lúc xử lý (không chụp vào hồ sơ), như nhóm quy trình: đây là
   * cách xử lý, không phải luật của luồng, nên bật/tắt áp ngay cho cả hồ sơ đang chạy.
   */
  bulkActions?: ProcedureDefinitionBulkActions;
}

/** Phân hệ nguồn quản lý một định nghĩa (xem `ProcedureDefinition.managedBy`). */
export interface ProcedureManagedBy {
  /** Phân hệ nguồn, ví dụ `crm`. */
  source: string;
  /** Mã đối tượng nguồn (luồng duyệt) mà định nghĩa này thuộc về. */
  ref: string;
  /** Phiên bản của đối tượng nguồn đã biên dịch ra định nghĩa này. */
  version: number;
}

/** Nhóm cố định của định nghĩa do phân hệ khác quản lý (qua được luật "phải có nhóm" lúc công bố). */
export const PROCEDURE_MANAGED_CATEGORY = 'managed';

/** Yêu cầu dựng và công bố một định nghĩa do phân hệ khác quản lý (`POST internal/managed-definitions`). */
export interface CreateManagedProcedureDefinitionRequest {
  readonly source: string;
  readonly ref: string;
  readonly version: number;
  readonly definition: CreateProcedureDefinitionRequest;
}

/** Thao tác hàng loạt một quy trình cho phép; mỗi cờ vắng = không cho. */
export interface ProcedureDefinitionBulkActions {
  /** Duyệt / hoàn tất hàng loạt. */
  approve?: boolean;
  /** Không duyệt, huỷ hồ sơ hàng loạt (bắt buộc lý do). */
  reject?: boolean;
}

export type ProcedureInstanceStatus =
  | 'running'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  /**
   * Hồ sơ đã hoàn thành nhưng bị admin huỷ hiệu lực. Lịch sử duyệt giữ nguyên;
   * kết quả của nó không còn được tính, và các module liên kết tự hoàn tác.
   */
  | 'reversed';

/** Ai, khi nào, vì sao huỷ hiệu lực một hồ sơ đã hoàn thành. */
export interface ProcedureInstanceReversal {
  reversedAt: string;
  reversedBy: string;
  reversedByName?: string;
  reason: string;
  /** Có yêu cầu người giữ vai S lập hồ sơ điều chỉnh hay không. */
  adjustmentRequested: boolean;
}

export interface ProcedureInstanceDeletion {
  deletedAt: string;
  deletedBy: string;
  deletedByName?: string;
  reason: string;
  /**
   * Có khi hồ sơ bị xoá vì "Đổi quy trình" của công việc Workspace: id hồ sơ thay thế. Công việc được
   * giữ nguyên nên không phát `procedure.instance.deleted`.
   */
  replacedByInstanceId?: string;
}

export interface DeleteProcedureInstanceRequest {
  reason: string;
}

/** Đổi công việc liên kết: tạo công việc mới trong dự án (và công việc cha) đã chọn, bỏ công việc cũ. */
export interface RelinkProcedureWorkspaceRequest {
  projectId: string;
  projectCode: string;
  /** Công việc cha trong dự án mới; bỏ trống là gốc dự án. */
  parentId?: string;
}

export type ProcedureInstanceStepStatus =
  | 'pending'
  | 'active'
  | 'ready'
  | 'completed'
  | 'returned'
  | 'rejected'
  | 'cancelled'
  /** Bước thuộc nhánh không được chọn. Trả về qua điểm rẽ nhánh thì về lại 'pending'. */
  | 'skipped';

export interface ProcedureInstanceStep {
  id: string;
  definitionStepId: string;
  key: string;
  order: number;
  name: string;
  status: ProcedureInstanceStepStatus;
  currentRoleStage: ProcedureRaciRole | null;
  assignments: ProcedureRaciAssignment[];
  /** Quy trình mở tiếp khi bước này xong; chép từ định nghĩa lúc khởi tạo. */
  linkedDefinitionId?: string;
  /** Cấu hình hồ sơ nối tiếp; chép từ định nghĩa lúc khởi tạo để sửa quy trình về sau không đổi hồ sơ đang chạy. */
  linkedOptions?: ProcedureLinkedOptions;
  startedAt?: string;
  completedAt?: string;
  /** Chép lại từ định nghĩa lúc khởi tạo, để hồ sơ đang chạy không đổi luật giữa chừng. */
  slaHours?: number;
  /** Hạn tuyệt đối, tính khi bước bắt đầu. Xoá khi bước bị trả về. */
  slaDueAt?: string;
  /** Cách chạy đầu việc E(x) của bước này. Bỏ trống = 'parallel'. */
  subtaskExecutionMode?: ProcedureSubtaskExecutionMode;
  /** Chép từ định nghĩa lúc khởi tạo, cùng cách làm với slaHours. */
  materials?: ProcedureStepMaterial[];
  /** Kết quả lần kiểm tồn gần nhất; chưa kiểm thì vắng mặt. */
  materialCheck?: ProcedureStepMaterialCheck;
  /**
   * Mã phiếu giữ chỗ đang giữ vật tư cho bước này.
   *
   * Giữ chỗ khi bước đủ hàng, nhả khi bước xong / hồ sơ đóng / bước bị trả lại.
   * Không nhả thì kho kẹt hàng ảo vĩnh viễn, nên mọi lối ra đều phải gọi nhả.
   */
  materialReservations?: string[];
  /** Chụp từ định nghĩa lúc khởi tạo. */
  attributes?: ProcedureAttributeDefinition[];
  /**
   * Chụp từ định nghĩa lúc khởi tạo. Bước có cấu hình này chờ module ngoài: không
   * ai hoàn thành được bằng tay, bước đóng khi module đó báo kết quả.
   */
  integration?: ProcedureStepIntegration;
  /** Tiến trình phiếu của bước Tài chính; chỉ có khi `integration.module = 'finance'`. */
  financeVoucher?: ProcedureStepFinanceVoucher;
  /**
   * Bản gốc của các assignment động trước khi phân giải. Giữ lại để khi bước bị
   * trả về thì lần kích hoạt sau phân giải lại theo tổ chức lúc đó.
   */
  dynamicAssignments?: ProcedureRaciAssignment[];
  /** Log phân giải người duyệt động, một mục cho mỗi lần kích hoạt. */
  resolutions?: ProcedureAssignmentResolution[];
  /** Chép từ định nghĩa lúc khởi tạo (bỏ trống = `any`), để hồ sơ đang chạy không đổi luật giữa chừng. */
  approvalMode?: ProcedureApprovalMode;
  /**
   * Quyết định của từng người duyệt (duyệt / từ chối / trả lại) ở lần kích hoạt hiện tại của bước, theo pha. Xoá khi bước
   * được kích hoạt lại. Hồ sơ cũ chưa có trường này: hiển thị dựng lại từ nhật ký.
   */
  stageDecisions?: ProcedureStageDecision[];
  /**
   * Chụp từ định nghĩa lúc khởi tạo: bước này dùng duyệt ngoại lệ nào (bản chụp lúc công bố). Vắng mặt = không dùng.
   */
  exceptionApproval?: ProcedureStepExceptionApproval;
  /**
   * Các pha đã bị bỏ qua theo ngoại lệ ở lần kích hoạt gần nhất. Assignment tương ứng đã được chuyển khỏi `assignments`
   * nên pha đó không còn chạy; bản gốc của chúng nằm trong `exceptionOriginalAssignments` để phục hồi khi bước bị trả về.
   */
  exemptions?: ProcedureStepExemption[];
  /** Bản gốc `assignments` trước khi áp ngoại lệ; dùng để phục hồi khi bước kích hoạt lại. */
  exceptionOriginalAssignments?: ProcedureRaciAssignment[];
}

/** Vai được phép cấu hình trong ngoại lệ: người thực hiện (R), người duyệt (A), người được hỏi ý kiến (C). */
export type ProcedureApprovalExceptionRole = 'R' | 'A' | 'C';

export const PROCEDURE_APPROVAL_EXCEPTION_ROLES: readonly ProcedureApprovalExceptionRole[] = [
  'R',
  'A',
  'C',
];

export interface ProcedureApprovalExceptionSubject {
  readonly subjectType: 'user' | 'position';
  readonly subjectId: string;
  readonly subjectLabel: string;
}

/** Một ngoại lệ trong danh mục `approval.exceptions`. `id` ổn định, không đổi khi đổi tên. */
export interface ProcedureApprovalException {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly role: ProcedureApprovalExceptionRole;
  readonly subject: ProcedureApprovalExceptionSubject;
  readonly isActive: boolean;
  readonly sortOrder: number;
}

export interface ProcedureApprovalExceptionCatalog {
  readonly items: readonly ProcedureApprovalException[];
}

/** Bản chụp một ngoại lệ lúc công bố, để hồ sơ đang chạy không đổi khi admin sửa danh mục. */
export interface ProcedureResolvedApprovalException {
  readonly id: string;
  readonly name: string;
  readonly role: ProcedureApprovalExceptionRole;
  readonly subject: ProcedureApprovalExceptionSubject;
}

export interface ProcedureStepExceptionApproval {
  readonly enabled: boolean;
  readonly exceptionIds: readonly string[];
  /** Chụp lúc công bố; vắng mặt khi quy trình còn là bản nháp. */
  readonly resolved?: readonly ProcedureResolvedApprovalException[];
}

/** Một pha đã bị bỏ qua theo ngoại lệ. */
export interface ProcedureStepExemption {
  readonly exceptionId: string;
  readonly name: string;
  /** Id của assignment đã được chuyển khỏi `assignments`. */
  readonly assignmentId: string;
  readonly role: ProcedureApprovalExceptionRole;
  readonly subject: ProcedureApprovalExceptionSubject;
}

/**
 * Một lần đã mở đơn vật tư từ hồ sơ này.
 *
 * Lưu lại để biết phần nào ĐÃ đặt: lần sau chỉ mở đơn cho phần vật tư khai
 * THÊM, chứ không đặt lại từ đầu. Không có nó thì mỗi lần bấm là một đơn trùng
 * toàn bộ, và thủ kho nhận ba phiếu cho cùng một lô hàng.
 *
 * Đọc ngược từ nhật ký cũng ra, nhưng nhật ký là chuỗi đã định dạng cho người
 * đọc — phân tích lại chuỗi đó là mời gọi lỗi ngay lần đầu ai sửa câu chữ.
 */
export interface ProcedureMaterialOrder {
  /** Mã hồ sơ đã mở. */
  readonly code: string;
  readonly kind: ProcedureMaterialRequestKind;
  readonly createdAt: string;
  readonly lines: readonly ProcedureStepMaterial[];
}

export interface ProcedureActivity {
  id: string;
  /**
   * `attachment_delete`: xoá (mềm) một tài liệu đính kèm; `summary` ghi tên tệp, `comment` là lý do (nếu có). Không đổi
   * trạng thái bước nào.
   */
  /** `manager_refresh`: hệ thống giao lại bước "quản lý trực tiếp" vì quản lý của người khởi tạo đổi (lệnh điều động). */
  action: ProcedureApplyAction | 'start' | 'publish' | 'reverse' | 'delete' | 'relink' | 'attachment_delete' | 'manager_refresh';
  actorId: string;
  actorName: string;
  summary: string;
  comment?: string;
  createdAt: string;
  /** Người được nhắc tên trong nội dung. Chỉ để tô đậm khi hiển thị — không gửi thông báo. */
  mentions?: string[];
  /**
   * Id của trao đổi mà mục này trả lời.
   *
   * Lưu id chứ không nhúng bản trích vào nội dung: nhúng thì phần trích thành
   * văn bản tự do, sửa được và không bao giờ khớp lại nếu bản gốc đổi. Bản gốc
   * bị xoá thì client tự xử lý bằng cách hiện "trao đổi đã bị gỡ".
   */
  replyToId?: string;
  /** Lần sửa gần nhất của trao đổi (chỉ người viết, trong `PROCEDURE_COMMENT_EDIT_WINDOW_MINUTES` phút); giao diện hiện "đã sửa". */
  editedAt?: string;
  /**
   * Chỉ trong phản hồi API, tính theo người xem (không lưu): người xem sửa / xoá được trao đổi này không. Chỉ có ở trao đổi do
   * người dùng gửi (`isProcedureUserComment`).
   */
  canEdit?: boolean;
  canDelete?: boolean;
  /** Step the action was taken on; absent for instance-level events. */
  stepInstanceId?: string;
  /**
   * Key of the request that produced this entry. Carried so the audit row in
   * procedure_schema.actions can be rebuilt with its original key.
   */
  idempotencyKey?: string;
}

/**
 * One person handing their claim on a step to another.
 *
 * `roles` is captured at delegation time from the delegator's own matches. The
 * delegator's org units are known then but not later, so resolving the inherited
 * roles lazily would be impossible.
 */
export interface ProcedureDelegation {
  id: string;
  /** Limits the delegation to one step; absent means the whole instance. */
  stepInstanceId?: string;
  delegatedBy: string;
  delegatedByName: string;
  delegatedTo: string;
  roles: ProcedureRaciRole[];
  reason?: string;
  createdAt: string;
}

export interface CreateProcedureDelegationRequest {
  delegatedTo: string;
  stepInstanceId?: string;
  reason?: string;
}

export interface ProcedureRuntimeAuthorization {
  myRoles: ProcedureRaciRole[];
  currentRoleStage: ProcedureRaciRole | null;
  availableActions: ProcedureRuntimeAction[];
  canManageSubtasks: boolean;
  isOverride: boolean;
  /** True when the actor's roles come from a delegation rather than an assignment. */
  isDelegated?: boolean;
  /**
   * True when the actor holds the role only because the assigned unit has no
   * head and responsibility rose to theirs. Worth surfacing: they are acting for
   * another unit, not their own.
   */
  isEscalated?: boolean;
  /**
   * Đầu việc E(x) mà chính người này được phân công. Người thực hiện không giữ
   * vai trò RACI nào, nên nếu không có danh sách này họ sẽ không biết phần việc
   * nào là của mình.
   */
  mySubtaskIds?: readonly string[];
  /**
   * Được đọc dòng trao đổi và danh sách tệp của hồ sơ. Đúng bằng "có mặt trong
   * hồ sơ" — rộng hơn quyền hành động, vì vai trò I hay người nhận đầu việc E(x)
   * vẫn phải theo dõi được.
   */
  canReadFeed?: boolean;
  /** Được gửi trao đổi mới. Hồ sơ đã đóng thì chỉ đọc. */
  canComment?: boolean;
  /** Khoá thuộc tính người này được nhập ngay lúc này (xem `attributeValues`). */
  editableAttributeKeys?: string[];
  /** Id bước (step instance) trên đường đã đi mà người này được chọn để trả về. */
  returnTargetStepIds?: string[];
  /**
   * Được hoàn duyệt: thao tác xử lý gần nhất của hồ sơ là chính người này vừa hoàn tất/duyệt, và bước (hay pha) kế
   * tiếp chưa ai xử lý. Hoàn duyệt đưa hồ sơ về lại chỗ người này để làm lại.
   */
  canWithdraw?: boolean;
  /** Tên bước sẽ được mở lại khi hoàn duyệt, để nút hiện rõ "quay lại bước nào". Chỉ có khi `canWithdraw`. */
  withdrawStepName?: string;
  /**
   * Id bước (step instance) sẽ được mở lại khi hoàn duyệt: bước vừa xong (hoàn duyệt cả bước) hoặc chính bước hiện tại
   * (chỉ lùi một pha). Giao diện đặt nút Hoàn duyệt ngay trên dòng bước này. Chỉ có khi `canWithdraw`.
   */
  withdrawStepId?: string;
  /**
   * Phần của người này ở BƯỚC hiện tại (không chỉ pha hiện tại), cho danh sách "Hồ sơ cần bạn xử lý": mọi người cùng
   * làm một bước đều thấy hồ sơ tới khi bước xong. Tính theo vai R, E, C, A ở bước hiện tại (kể cả được uỷ quyền) và
   * đầu việc E(x) được giao; vai S (người nộp) và I (chỉ theo dõi) không tính.
   *  - `act`: tới lượt người này (giữ vai của pha hiện tại, hoặc còn đầu việc chưa xong).
   *  - `upcoming`: vai của người này ở pha sau trong cùng bước, chưa tới lượt.
   *  - `done`: phần của người này trong bước đã xong, đang chờ pha sau.
   * Vắng khi người này không có phần việc ở bước hiện tại hoặc hồ sơ không còn chạy. Chỉ để hiển thị: quyền thao tác
   * vẫn là `availableActions`.
   */
  currentStepPart?: 'act' | 'upcoming' | 'done';
  /**
   * Được xoá đơn (chỉ khi đơn chưa hoàn thành): người giữ vai A ở bất kỳ bước nào (kể cả được uỷ quyền
   * vai A), quản trị can thiệp hồ sơ, hoặc người submit khi chưa có nút C/A nào pass.
   */
  canDelete?: boolean;
  /**
   * Được huỷ hiệu lực hồ sơ này (server tính theo `procedure.instance.reverse` và, với hồ sơ gắn Workspace theo cài đặt
   * `engineReverseWho`, vai A). Giao diện hiện nút "Huỷ hiệu lực" theo cờ này, không theo quyền override.
   */
  canReverse?: boolean;
  /** Được đổi công việc liên kết trong dự án Workspace; cùng người được xoá đơn. */
  canRelinkWorkspace?: boolean;
  /** Được bổ sung tài liệu: người tham gia đơn trừ người chỉ có vai I (người xem). */
  canSupplement?: boolean;
}

/** Số phút sau khi gửi mà người viết còn sửa được trao đổi của mình (xoá thì không giới hạn). */
export const PROCEDURE_COMMENT_EDIT_WINDOW_MINUTES = 15;

/** Tóm tắt của dòng nhật ký do người dùng gửi trao đổi (đường `comments` và đường `actions` cũ). */
export const PROCEDURE_COMMENT_SUMMARIES: readonly string[] = ['Đã gửi trao đổi.', 'Đã thêm trao đổi vào hồ sơ.'];

/**
 * Dòng nhật ký có action `comment` còn dùng để ghi các thông tin hệ thống (rẽ nhánh, uỷ quyền, cảnh báo...). Chỉ dòng do người dùng
 * gửi trao đổi mới sửa / xoá được: không phải người hệ thống, có nội dung và tóm tắt đúng của lúc gửi.
 */
export function isProcedureUserComment(entry: Pick<ProcedureActivity, 'action' | 'actorId' | 'summary' | 'comment'>): boolean {
  return (
    entry.action === 'comment' &&
    entry.actorId !== PROCEDURE_SYSTEM_ACTOR_ID &&
    Boolean(entry.comment) &&
    PROCEDURE_COMMENT_SUMMARIES.includes(entry.summary)
  );
}

/** Sửa nội dung một trao đổi của chính mình trong cửa sổ `PROCEDURE_COMMENT_EDIT_WINDOW_MINUTES` phút. */
export interface EditProcedureCommentRequest {
  readonly body: string;
  /** Id người được nhắc tên theo nội dung mới; chỉ người MỚI được nhắc nhận thông báo. */
  readonly mentions?: readonly string[];
}

/** Xoá một trao đổi: người viết (bất cứ lúc nào) hoặc quản trị quy trình. Trao đổi biến mất khỏi mọi phản hồi API. */
export interface DeleteProcedureCommentRequest {
  /** Lý do (tuỳ chọn, tối đa 500 ký tự) lưu ở dấu vết kiểm toán, không hiện ra giao diện. */
  readonly reason?: string;
}

/**
 * Dấu vết kiểm toán của trao đổi đã xoá, lưu trong state của hồ sơ. KHÔNG mang nội dung và không bao giờ có trong phản hồi API
 * (`withAuthorization` bỏ trường `deletedComments`).
 */
export interface ProcedureDeletedComment {
  id: string;
  actorId: string;
  actorName: string;
  createdAt: string;
  deletedAt: string;
  deletedBy: string;
  deletedByName: string;
  reason?: string;
}

export interface PostProcedureCommentRequest {
  readonly body: string;
  readonly idempotencyKey: string;
  /** Id người được nhắc tên; client tự phân giải từ nội dung. */
  readonly mentions?: readonly string[];
  /** Trả lời một trao đổi đã có. Id không tồn tại thì bị bỏ qua, không chặn gửi. */
  readonly replyToId?: string;
}

export interface ProcedureInstance {
  id: string;
  code: string;
  title: string;
  definitionId: string;
  definitionCode: string;
  definitionName: string;
  definitionVersion: number;
  status: ProcedureInstanceStatus;
  currentStepId?: string;
  initiatedBy: string;
  /** Where this instance came from; 'manual' when a user started it directly. */
  sourceType?: ProcedureInstanceSourceType;
  /** Id of the originating record, e.g. a maintenance occurrence. */
  sourceId?: string;
  /** Tóm tắt chứng từ gốc cho người duyệt (nhãn - giá trị, đường dẫn về chứng từ); rỗng khi nguồn không gửi. */
  sourceSummary?: ProcedureSourceSummary | null;
  /** Liên kết với một công việc trong dự án Workspace, nếu hồ sơ được mở kèm dự án. */
  workspaceLink?: ProcedureWorkspaceLink;
  /**
   * Hồ sơ nhiều dự án (mẫu bật "Tách phiếu theo dự án"): bảng phân bổ số tiền theo dự án, mỗi dòng một phiếu ở bước Tài
   * chính và một công việc ở dự án đó. Vắng ở hồ sơ một dự án.
   */
  projectAllocations?: ProcedureProjectAllocation[];
  /**
   * Hồ sơ nhiều dự án: liên kết công việc ở các dự án TỪ DÒNG THỨ HAI trở đi (dự án của dòng đầu vẫn là `workspaceLink`,
   * để mọi chỗ đọc một liên kết giữ nguyên). Mỗi phần tử ứng với một dòng phân bổ theo `allocationKey`.
   */
  extraWorkspaceLinks?: ProcedureExtraWorkspaceLink[];
  /**
   * Dự án Workspace của công việc mà hồ sơ được mở cho (`sourceType = 'workspace_work_item'`), chụp từ sự kiện của
   * Workspace lúc mở hồ sơ. Hồ sơ gắn dự án từ phía Quy trình đọc dự án ở `workspaceLink`. Vắng ở hồ sơ cũ.
   */
  workspaceProject?: ProcedureWorkspaceProjectRef;
  /** Người tạo đơn hộ cho người khởi tạo (`initiatedBy`); vắng là người khởi tạo tự tạo. */
  createdOnBehalfBy?: { userId: string; name: string };
  /** Hồ sơ cha đã mở hồ sơ này qua "Quy trình nối tiếp" (`sourceType = 'linked_procedure'`). */
  linkedFrom?: ProcedureLinkedInstanceRef;
  /** Các hồ sơ nối tiếp hồ sơ này đã mở, theo thứ tự mở. */
  linkedChildren?: ProcedureLinkedInstanceRef[];
  /** Thiết bị hồ sơ gắn vào; đầu việc của vai E được nạp theo thiết bị này. */
  assetCode?: string;
  /** Thời gian bắt đầu và kết thúc theo kế hoạch (Thông tin chung) */
  startDueAt?: string;
  endDueAt?: string;
  isHourlyScheduling?: boolean;
  managerId?: string;
  managerName?: string;
  observerIds?: string[];
  observerNames?: string[];
  startedAt: string;
  completedAt?: string;
  /** Có khi hồ sơ bị huỷ hiệu lực (`status = 'reversed'`). */
  reversal?: ProcedureInstanceReversal;
  /**
   * Có khi đơn đã bị xoá (xoá mềm). Đơn bị ẩn khỏi mọi màn hình và lời gọi của module khác; dữ liệu
   * và lịch sử xử lý vẫn giữ để tra cứu.
   */
  deletion?: ProcedureInstanceDeletion;
  /**
   * Có khi hồ sơ bị thay bằng hồ sơ khác do "Đổi quy trình" nhưng được giữ lại để tra cứu (cài đặt
   * `engineChangeOldInstanceFate = cancel_keep`): hồ sơ ở trạng thái Đã huỷ, không bị xoá mềm.
   */
  replacedByInstanceId?: string;
  /** Hồ sơ này là hồ sơ điều chỉnh của một hồ sơ đã bị huỷ hiệu lực. */
  adjustmentOf?: { instanceId: string; instanceCode: string };
  steps: ProcedureInstanceStep[];
  activity: ProcedureActivity[];
  /** Dấu vết các trao đổi đã xoá (chỉ trong state, không có trong phản hồi API). */
  deletedComments?: ProcedureDeletedComment[];
  delegations?: ProcedureDelegation[];
  /** Role E decomposition of the current step's work. */
  subtasks?: ProcedureSubtask[];
  /** Các đơn vật tư đã mở từ hồ sơ này; dùng để chỉ đặt THÊM phần khai mới. */
  materialOrders?: ProcedureMaterialOrder[];
  /**
   * Mã phiếu giữ chỗ vật tư của Kho cần nhả nhưng CHƯA nhả được (bước xong / huỷ / bị trả lại mà Kho lỗi).
   * Giữ lại để thử lại ở lần hồ sơ đổi trạng thái sau hoặc khi quét định kỳ; nhả xong mới xoá khỏi danh sách.
   */
  pendingReservationReleases?: string[];
  /** Luật rẽ nhánh và thuộc tính quy trình, chụp lúc khởi tạo. Vắng mặt ở hồ sơ cũ = tuyến tính. */
  flow?: ProcedureFlowSnapshot;
  /** Chức danh của người khởi tạo lúc mở hồ sơ — gốc để tìm quản lý trực tiếp. */
  initiatorPositionId?: string;
  /** Khoá: 'process:<code>' hoặc 'step:<definitionStepId>:<code>'. */
  attributeValues?: Record<string, ProcedureAttributeValueRecord>;
  /** Server đã che số tiền (thuộc tính "Số tiền", số tiền phiếu Tài chính) vì người xem thiếu `procedure.instance.read_sensitive`. */
  sensitiveRedacted?: boolean;
  /** Đường đi thực tế; đoạn đã bị trả về qua vẫn nằm đây, đánh dấu supersededAt. */
  path?: ProcedurePathEntry[];
  decisions?: ProcedureGatewayDecision[];
  /** Server tính trên đường đi thực tế; client chỉ hiển thị. */
  progress?: ProcedureProgress;
  authorization?: ProcedureRuntimeAuthorization;
}

export interface ExportProcedureInstancesRequest {
  readonly instanceIds: readonly string[];
}

export type ProcedureInstanceExportRow = Pick<
  ProcedureInstance,
  'code' | 'title' | 'definitionName' | 'status' | 'startedAt'
>;

export interface ProcedureWorkspacePermissions {
  canManageDefinitions: boolean;
  canDeleteDefinitions?: boolean;
  canExportInstances?: boolean;
  canReadAllInstances?: boolean;
  canReverseInstances?: boolean;
  canDeleteInstances?: boolean;
  canReadSensitive?: boolean;
  canPublishDefinitions: boolean;
  canCreateInstances: boolean;
  canOverrideActions: boolean;
}

/**
 * Một quy trình người gọi khởi tạo được: đã công bố, người gọi có quyền tạo hồ sơ và giữ vai S ở một bước (hoặc có
 * quyền override). Trả bởi `GET /v1/definitions/startable`, ví dụ để Trợ lý liệt kê quy trình của công ty.
 */
export interface ProcedureStartableDefinition {
  id: string;
  code: string;
  name: string;
  description: string | null;
  category: string | null;
}

export interface ProcedureStartableDefinitionsResponse {
  data: ProcedureStartableDefinition[];
}

export interface ProcedureWorkspace {
  tenantId: string;
  actor: {
    id: string;
    name: string;
  };
  permissions: ProcedureWorkspacePermissions;
  definitions: ProcedureDefinition[];
  instances: ProcedureInstance[];
}

export interface CreateProcedureRaciAssignmentInput {
  role: ProcedureRaciRole;
  subjectType: ProcedureSubjectType;
  subjectId: string;
  subjectLabel?: string;
  fixedRollbackStepId?: string;
  eTaskSource?: ETaskSource;
  eTaskConfig?: ProcedureETaskConfig;
  managerFallback?: ProcedureManagerFallback;
}

export interface CreateProcedureStepInput {
  key: string;
  order: number;
  name: string;
  description?: string;
  linkedDefinitionId?: string;
  /** Cấu hình hồ sơ nối tiếp; chỉ có nghĩa khi có `linkedDefinitionId` (không có thì server bỏ). */
  linkedOptions?: ProcedureLinkedOptions;
  slaHours?: number;
  /** Vật tư bước cần; tên và đơn vị sẽ được server điền lúc công bố. */
  materials?: ProcedureStepMaterial[];
  attributes?: ProcedureAttributeDefinition[];
  /** Bước tích hợp; `returnToStepId` được phép ghi mã bước khi bước đích chưa có id. */
  integration?: ProcedureStepIntegration;
  /** Cách duyệt khi pha có từ 2 người duyệt; bỏ trống = `any` (một người duyệt là đủ). */
  approvalMode?: ProcedureApprovalMode;
  /** Duyệt ngoại lệ của bước; server chuẩn hoá và chỉ chụp `resolved` lúc công bố. */
  exceptionApproval?: ProcedureStepExceptionApproval;
  assignments: CreateProcedureRaciAssignmentInput[];
}

export interface CreateProcedureDefinitionRequest {
  code: string;
  name: string;
  description?: string;
  kind: ProcedureKind;
  /** Mã nhóm; có thể để trống lúc tạo nháp, nhưng phải có trước khi công bố. */
  category?: string;
  steps: CreateProcedureStepInput[];
  attributes?: ProcedureAttributeDefinition[];
  /**
   * Lúc TẠO MỚI bước chưa có id, nên gateway được phép tham chiếu bước bằng
   * `key`; server đổi sang id khi lưu.
   */
  gateways?: ProcedureGatewayDefinition[];
  /** Thao tác hàng loạt được phép; vắng = không cho. */
  bulkActions?: ProcedureDefinitionBulkActions;
}

/**
 * Thay toàn bộ nội dung một bản nháp. Ma trận RCSI lưu theo kiểu thay-cả-bản-nháp
 * thay vì vá từng ô, để mọi ràng buộc (1 C/bước, E phải có C…) luôn được kiểm
 * trên trạng thái đầy đủ chứ không trên một ô rời rạc.
 */
export interface UpdateProcedureDefinitionRequest {
  name?: string;
  description?: string;
  kind?: ProcedureKind;
  category?: string;
  steps: CreateProcedureStepInput[];
  /** Bỏ trống = giữ nguyên; client cũ không biết trường này thì không làm mất nó. */
  attributes?: ProcedureAttributeDefinition[];
  /**
   * Bỏ trống = giữ nguyên; `[]` = xoá hết điểm rẽ nhánh. Tham chiếu bước bằng id
   * hoặc bằng `key` (cho bước vừa thêm, chưa có id).
   */
  gateways?: ProcedureGatewayDefinition[];
  /** Bỏ trống = giữ nguyên. Đổi được cả trên quy trình đã công bố qua `PATCH definitions/:id/bulk-actions`. */
  bulkActions?: ProcedureDefinitionBulkActions;
}

export interface StartProcedureInstanceRequest {
  definitionId: string;
  title: string;
  /** Thiết bị hồ sơ gắn vào, khi người mở chọn một thiết bị cụ thể. */
  assetCode?: string;
  /** Thời gian bắt đầu và kết thúc theo kế hoạch (Thông tin chung) */
  startDueAt?: string;
  endDueAt?: string;
  isHourlyScheduling?: boolean;
  managerId?: string;
  managerName?: string;
  observerIds?: string[];
  observerNames?: string[];
  /** Giá trị thuộc tính cấp quy trình, nhập ngay lúc mở hồ sơ. Khoá là mã thuộc tính. */
  processAttributeValues?: Record<string, ProcedureAttributeValue>;
  /** Tóm tắt chứng từ gốc cho người duyệt; kiểm bằng `validateProcedureSourceSummary`. */
  sourceSummary?: ProcedureSourceSummary | null;
  /** Initial process/current-step values, using canonical process:/step: keys. */
  attributeValues?: Record<string, ProcedureAttributeValue>;
  /** Reject stale queued submissions rather than silently changing their flow. */
  expectedDefinitionSnapshot?: ProcedureDefinition;
  /** Chức danh người mở chọn khi họ kiêm nhiều chức danh; bỏ trống = chức danh chính. */
  initiatorPositionId?: string;
  idempotencyKey: string;
  /** Set by service callers; a user-started instance is 'manual'. */
  sourceType?: ProcedureInstanceSourceType;
  sourceId?: string;
  initiatedBy?: string;
  initiatedByName?: string;
  /**
   * Người submit: người nộp đơn, phải giữ vai S của quy trình. Vắng hoặc trùng người gọi là tự nộp; khác
   * người gọi là tạo đơn hộ — người submit thành người khởi tạo của hồ sơ, người gọi không cần vai S.
   */
  submitterUserId?: string;
  submitterName?: string;
  /** Chỉ dịch vụ nội bộ (sourceType của HRM, Tài chính hoặc Bán hàng): xem CreateProcedureInstanceRequest. */
  autoCompleteInitiatorStep?: boolean;
  /**
   * Gắn hồ sơ vào một dự án Workspace: hồ sơ mở ngay, còn công việc tương ứng
   * do Workspace tự tạo khi nhận sự kiện, rồi báo mã công việc về.
   */
  workspaceLink?: {
    projectId: string;
    projectCode: string;
    workItem?: ProcedureWorkspaceWorkItemDraft;
  };
  /**
   * Mẫu bật "Tách phiếu theo dự án": bảng phân bổ (bắt buộc khi người dùng tự mở). Dòng đầu là dự án của `workspaceLink`
   * (vắng `workspaceLink` thì server tự gắn theo dòng đầu); mỗi dòng sau có công việc riêng ở dự án đó.
   */
  projectAllocations?: ProcedureProjectAllocationInput[];
  /** Mở hồ sơ điều chỉnh cho một hồ sơ đã bị huỷ hiệu lực. */
  adjustmentOfInstanceId?: string;
}

/** Huỷ hiệu lực một hồ sơ đã hoàn thành (chỉ admin). */
export interface ReverseProcedureInstanceRequest {
  reason: string;
  /** Báo người giữ vai S lập hồ sơ điều chỉnh, form điền sẵn từ hồ sơ này. */
  createAdjustment: boolean;
}

/** Phát khi một hồ sơ đã hoàn thành bị huỷ hiệu lực; module liên kết tự hoàn tác. */
export const PROCEDURE_INSTANCE_REVERSED = 'procedure.instance.reversed';
/**
 * Phát khi hồ sơ ĐÃ HOÀN THÀNH được mở lại về đang chạy (hiện chỉ do huỷ ghi sổ phiếu ở bước Tài chính). Module liên kết (Workspace)
 * tự đưa phần việc của mình về "chưa xong" tương ứng.
 */
export const PROCEDURE_INSTANCE_REOPENED = 'procedure.instance.reopened';
/** Phát khi admin yêu cầu lập hồ sơ điều chỉnh; gửi tới người giữ vai S. */
export const PROCEDURE_INSTANCE_ADJUSTMENT_REQUESTED = 'procedure.instance.adjustment_requested';

export interface ProcedureInstanceReopenedPayload {
  instanceId: string;
  instanceCode: string;
  title: string;
  definitionId: string;
  sourceType?: ProcedureInstanceSourceType;
  sourceId?: string;
  /** Công việc Workspace liên kết, nếu có. */
  workItemId?: string;
  projectId?: string;
  reason: string;
  reopenedBy: string;
  reopenedByName?: string;
}

/**
 * Phát khi một trao đổi (bình luận) của hồ sơ bị xoá: thông báo "bạn được nhắc" đã phát vì trao đổi đó cũng biến mất.
 * Chỉ mang định danh, không mang nội dung.
 */
export const PROCEDURE_COMMENT_DELETED = 'procedure.comment.deleted';

export interface ProcedureCommentDeletedPayload {
  /** Id trao đổi đã xoá (cũng là `mentionId` của thông báo nhắc tên). */
  commentId: string;
  instanceId: string;
  deletedBy: string;
}

export interface ProcedureInstanceReversedPayload {
  instanceId: string;
  instanceCode: string;
  title: string;
  definitionId: string;
  sourceType?: ProcedureInstanceSourceType;
  sourceId?: string;
  /** Công việc Workspace liên kết, nếu có. */
  workItemId?: string;
  projectId?: string;
  reason: string;
  reversedBy: string;
  reversedByName?: string;
  adjustmentRequested: boolean;
}

export interface ApplyProcedureActionRequest {
  action: ProcedureApplyAction;
  comment?: string;
  idempotencyKey: string;
  /**
   * Bước muốn trả về, chỉ dùng với hành động `return`.
   *
   * Vai trò A là người phê duyệt cuối nên được chọn đúng bước cần làm lại. Vai
   * trò C thì không: điểm quay về của C đã được cấu hình từ lúc thiết kế
   * (`fixedRollbackStepId`), đó chính là ý nghĩa của ký hiệu C(x).
   */
  returnToStepId?: string;
  /**
   * Giá trị thuộc tính nhập cùng lúc với hành động — ghi và đánh giá rẽ nhánh
   * trong cùng một transaction. Khoá theo `ProcedureInstance.attributeValues`.
   */
  attributeValues?: Record<string, ProcedureAttributeValue>;
}

export interface SaveProcedureAttributeValuesRequest {
  readonly values: Record<string, ProcedureAttributeValue>;
  readonly idempotencyKey: string;
}

export interface ProcedureAttachment {
  readonly id: string;
  readonly instanceId: string;
  readonly stepInstanceId?: string;
  /** Đính kèm là bằng chứng của một đầu việc E(x) cụ thể. */
  readonly subtaskId?: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
  readonly uploadedBy: string;
  readonly createdAt: string;
  readonly downloadUrl?: string;
  /**
   * Nguồn của tệp, để hiện thẻ: tải lên ở một bước (`stepInstanceId` cho biết bước nào), bổ sung ngoài
   * bước, hay do hệ thống sinh (bảng kê…).
   */
  readonly origin?: 'step' | 'supplement' | 'system';
  /**
   * Người đang xem được phép xoá tệp này (cùng luật với `POST .../attachments/:attachmentId/delete`). Chỉ có ở
   * danh sách tệp; vắng nghĩa là không xoá được (kể cả khi tenant chưa nâng cấp để hỗ trợ xoá).
   */
  readonly canDelete?: boolean;
}

/** Lý do xoá tài liệu: tuỳ chọn, tối đa chừng này ký tự. */
export const PROCEDURE_ATTACHMENT_DELETE_REASON_MAX = 500;

export interface DeleteProcedureAttachmentRequest {
  /** Vì sao xoá (VD: tải nhầm tệp, tải trùng). Tuỳ chọn, tối đa `PROCEDURE_ATTACHMENT_DELETE_REASON_MAX` ký tự. */
  readonly reason?: string;
}

export interface DeleteProcedureAttachmentResponse {
  readonly attachmentId: string;
  /** Tệp đã được xoá từ trước (bấm trùng, hai người cùng xoá): không ghi thêm nhật ký. */
  readonly alreadyDeleted: boolean;
}

/**
 * Định dạng tệp đính kèm được phép (AC-ATT-08).
 *
 * Kiểm cả đuôi tên tệp lẫn content-type và bắt hai thứ phải khớp nhau. Lưu ý
 * `sizeBytes` là do client khai và KHÔNG kiểm chứng được ở đây: URL ký trước chỉ
 * ghim Bucket/Key/ContentType, không ghim độ dài. Giới hạn 50MB vì vậy là rào
 * thiện chí, không phải rào an ninh.
 */
export const PROCEDURE_ATTACHMENT_TYPES: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  // Bảng kê vật tư do hệ thống sinh ra khi mở đơn kho; mở thẳng bằng Excel.
  csv: 'text/csv',
};

export const PROCEDURE_ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;

export interface CreateProcedureAttachmentRequest {
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes?: number;
  readonly stepInstanceId?: string;
  readonly subtaskId?: string;
  /**
   * Tài liệu bổ sung: không gắn vào bước đang chạy, hiện thẻ "Bổ sung". Người tham gia đơn (trừ người
   * chỉ có vai I) bổ sung được kể cả khi không có phần việc ở bước hiện tại.
   */
  readonly supplement?: boolean;
}

export interface CreateProcedureAttachmentResponse {
  readonly attachment: ProcedureAttachment;
  readonly uploadUrl: string;
  readonly expiresInSeconds: number;
}

/**
 * Cách chạy các đầu việc do vai trò E phân rã.
 *
 * `parallel` — ai làm trước cũng được, đây là hành vi mặc định và là hành vi duy
 * nhất tồn tại trước 19/08, nên hồ sơ đang chạy không đổi cách hoạt động.
 * `sequential` — chủ E xếp thứ tự, đầu việc thứ N chỉ mở khi N−1 đã xong.
 */
export type ProcedureSubtaskExecutionMode = 'parallel' | 'sequential';

export interface ProcedureSubtask {
  readonly id: string;
  readonly instanceId: string;
  readonly stepInstanceId?: string;
  readonly title: string;
  /** Vị trí trong chuỗi, bắt đầu từ 1. Chỉ có nghĩa khi bước chạy tuần tự. */
  readonly order: number;
  /** Người trong đơn vị được vai trò E phân công thực hiện đầu việc này. */
  readonly assigneeId?: string;
  /** Tên chụp lại lúc gán, để hiển thị không phải tra lại Core. */
  readonly assigneeName?: string;
  readonly weight: number;
  readonly status: 'open' | 'in_progress' | 'completed' | 'cancelled';
  readonly dueAt?: string;
  readonly createdAt: string;
  readonly completedAt?: string;
  /** Người đánh dấu xong đầu việc (chụp lúc bấm xong); vắng ở đầu việc xong trước khi có trường này. */
  readonly completedById?: string;
  readonly completedByName?: string;
  /**
   * Người lưu phân rã tạo ra đầu việc này (chụp lúc lưu). Để thông báo "bạn được giao đầu việc" không báo lại cho chính
   * người giao khi họ tự nhận việc; vắng ở đầu việc tạo trước khi có trường này.
   */
  readonly assignedById?: string;
  readonly assignedByName?: string;
  /**
   * Vật tư cần cho riêng đầu việc này.
   *
   * Khác `ProcedureStepMaterial` ở chỗ chọn LÚC CHẠY chứ không lúc thiết kế:
   * người giữ vai E khi phân rã công việc mới biết từng đầu việc cần gì. Cùng
   * hình dạng nên tái dùng luôn kiểu, kể cả luật đóng băng `materialName`/`unit`.
   */
  readonly materials?: readonly ProcedureStepMaterial[];
}

export interface ProcedureSubtaskInput {
  readonly title: string;
  /** Share of the step's work, in percent. The set must total 100. */
  readonly weight: number;
  readonly assigneeId?: string;
  readonly assigneeName?: string;
  readonly dueAt?: string;
  /**
   * Chỉ cần `materialCode` và `quantity`; tên và đơn vị được tra từ Kho lúc lưu
   * chứ không tin theo client — client cũ có thể gửi tên đã lỗi thời.
   */
  readonly materials?: readonly ProcedureStepMaterial[];
}

/**
 * Xin vật tư.
 *
 * Hai đường vào, dùng đúng một đường mỗi lần:
 *  - `subtaskId`: vai E xin cho một đầu việc đã phân rã, vật tư lấy từ đầu việc.
 *  - `materials`: chủ vai BẤT KỲ xin cho bước hiện tại của mình, không cần có
 *    đầu việc nào — vai R, C, A cũng cần dụng cụ để làm phần việc của họ.
 *
 * Người bấm luôn tự chọn quy trình mượn/xuất và mua. Cố ý KHÔNG lấy từ cấu hình
 * tenant: mỗi lần xin là một tình huống khác nhau, và một mặc định đặt sẵn sẽ
 * âm thầm mở nhầm thủ tục khi tình huống đổi.
 *
 * Vẫn KHÔNG có trường chọn "mượn hay mua": quyết định đó thuộc về tồn kho thật
 * tại thời điểm bấm nên server tự tính.
 */
export interface RequestProcedureMaterialsRequest {
  readonly subtaskId?: string;
  readonly materials?: readonly ProcedureStepMaterial[];
  readonly issueDefinitionId?: string;
  readonly purchaseDefinitionId?: string;
}

export type ProcedureMaterialRequestKind = 'issue' | 'purchase';

/**
 * Một hồ sơ vừa được mở để xin vật tư.
 *
 * `lines` chụp lại con số tại thời điểm bấm — đây là cơ sở để người duyệt sau đó
 * hiểu vì sao hồ sơ này được mở, kể cả khi tồn đã đổi.
 */
export interface ProcedureMaterialRequestResult {
  readonly kind: ProcedureMaterialRequestKind;
  readonly instanceId: string;
  readonly code: string;
  readonly definitionName: string;
  readonly lines: readonly ProcedureStepMaterialCheckLine[];
}

export interface RequestProcedureMaterialsResponse {
  readonly opened: readonly ProcedureMaterialRequestResult[];
  /** Hồ sơ cha sau khi đã ghi nhật ký, để client vẽ lại ngay. */
  readonly instance: ProcedureInstance;
}

export interface SetProcedureSubtasksRequest {
  /** Omit to seed from the frozen taskTemplate on the step's Role E assignment. */
  readonly items?: readonly ProcedureSubtaskInput[];
  /** Bỏ trống giữ nguyên chế độ đang có của bước; lần đầu phân rã mặc định 'parallel'. */
  readonly executionMode?: ProcedureSubtaskExecutionMode;
}

export type ProcedureInstanceSourceType =
  | 'hrm_request'
  /** Phiếu thu/chi/chuyển tiền của module Tài chính; sourceId là id lần gửi duyệt. */
  | 'finance_voucher'
  | 'manual'
  | 'maintenance_occurrence'
  /** Hồ sơ xin vật tư (Kho) mở từ một hồ sơ; sourceId là id hồ sơ cha. Hồ sơ nối tiếp mở trước đợt `linked_procedure` cũng mang giá trị này. */
  | 'auto_from_parent'
  /** Mở bởi "Quy trình nối tiếp" khi một bước của hồ sơ cha xong; sourceId là id hồ sơ cha. */
  | 'linked_procedure'
  /** Mở theo yêu cầu của một công việc "Theo quy trình" bên Workspace. */
  | 'workspace_work_item'
  /** Mở theo yêu cầu của một việc ngoài dự án "Theo quy trình" bên Workspace. */
  | 'workspace_standalone_task'
  /** Duyệt phiên bản báo giá vượt ngưỡng của Bán hàng; sourceId là id lần gửi duyệt (`crm_schema.procedure_links`). */
  | 'crm_quote'
  /** Duyệt đơn bán vượt hạn mức công nợ của Bán hàng; sourceId là id lần gửi duyệt. */
  | 'crm_order_credit'
  /** Duyệt hợp đồng bán theo Quy trình duyệt của Kinh doanh; sourceId là id lần gửi duyệt (`crm_schema.procedure_links`). */
  | 'crm_contract_approval'
  /** Duyệt đơn bán theo Quy trình duyệt của Kinh doanh; sourceId là id lần gửi duyệt. */
  | 'crm_order_approval'
  /** Duyệt phương án chào thầu của Bán hàng; sourceId là id vòng duyệt (`crm_schema.tender_plan_rounds`). */
  | 'crm_tender_plan'
  /** Duyệt phương án kinh doanh (PAKD) trình riêng của Bán hàng; sourceId là id lần gửi duyệt (CRM phase 3, D3-30). */
  | 'crm_business_plan'
  /** Hồ sơ lịch sử chuyển từ 1Office: chỉ xem, nằm ngoài máy chạy quy trình (xem `PROCEDURE_HISTORY_SOURCE_TYPE`). */
  | 'oneoffice_history'
  /** Lệnh điều động nhân viên của HRM; sourceId là id lệnh. Người khởi tạo là nhân viên được điều động. */
  | 'hrm_secondment';

/**
 * Các trường của công việc sẽ được Workspace tạo khi hồ sơ gắn một dự án.
 *
 * Quy trình chỉ chuyển nguyên các trường này sang Workspace qua sự kiện; nó
 * không kiểm, không ghi gì vào dữ liệu của Workspace.
 */
export interface ProcedureWorkspaceWorkItemDraft {
  itemType?: 'task' | 'milestone';
  description?: string;
  priority?: 'low' | 'normal' | 'high' | 'urgent';
  assigneeUserId?: string;
  plannedStart?: string;
  plannedEnd?: string;
  estimateHours?: number;
  estimatedCost?: number;
  /** Công việc cha trong dự án; bỏ trống nghĩa là đặt ở gốc dự án. */
  parentId?: string;
}

/**
 * Liên kết hồ sơ ↔ công việc trong một dự án Workspace.
 *
 * `pending`: đã gửi yêu cầu, chờ Workspace tạo công việc. `linked`: Workspace
 * đã tạo và trả mã công việc; tên hồ sơ đã gắn mã. `rejected`: Workspace từ
 * chối (thiếu quyền, dự án đóng…), hồ sơ vẫn chạy bình thường.
 */
/** Dự án Workspace mà hồ sơ thuộc về, chụp lúc mở hồ sơ (tên dự án đổi sau đó không cập nhật theo). */
export interface ProcedureWorkspaceProjectRef {
  projectId: string;
  projectCode: string;
  /** Vắng khi Workspace bản cũ chưa gửi tên. */
  projectName?: string;
}

/**
 * Liên kết công việc ở một dự án phụ của hồ sơ nhiều dự án. Workspace tạo công việc "Theo quy trình" trỏ về CÙNG hồ sơ
 * và báo lại kèm `allocationKey`. `removed` khi dòng phân bổ bị bỏ: đã yêu cầu Workspace gỡ công việc, giữ lại để tra cứu.
 */
export interface ProcedureExtraWorkspaceLink {
  allocationKey: string;
  status: 'pending' | 'linked' | 'rejected';
  projectId: string;
  projectCode: string;
  projectName?: string;
  requestedBy: string;
  requestedByIsTenantAdmin?: boolean;
  requestedAt: string;
  workItemId?: string;
  workItemCode?: string;
  error?: string;
  resolvedAt?: string;
  removedAt?: string;
  removedBy?: string;
}

export interface ProcedureWorkspaceLink {
  /** Hồ sơ nhiều dự án: dòng phân bổ ứng với liên kết này (dòng đầu). */
  allocationKey?: string;
  status: 'pending' | 'linked' | 'rejected';
  projectId: string;
  projectCode: string;
  /** Tên dự án, do Workspace báo về khi tạo xong công việc (`procedure_linked`); vắng khi đang chờ hay ở hồ sơ cũ. */
  projectName?: string;
  /** Tên người dùng nhập — cũng là tên công việc bên Workspace. */
  baseTitle: string;
  workItem: ProcedureWorkspaceWorkItemDraft;
  requestedBy: string;
  /** Người yêu cầu là quản trị tenant lúc mở hồ sơ; Workspace bỏ qua kiểm thành viên dự án. */
  requestedByIsTenantAdmin?: boolean;
  requestedAt: string;
  workItemId?: string;
  workItemCode?: string;
  error?: string;
  resolvedAt?: string;
  /** Hồ sơ điều chỉnh: công việc mới là công việc điều chỉnh của công việc đã huỷ hiệu lực này. */
  adjustmentOfWorkItemId?: string;
  /**
   * Đang đổi công việc liên kết: công việc cũ sẽ bị Workspace xoá sau khi tạo công việc mới (tài liệu
   * chuyển sang công việc mới). Vắng là liên kết lần đầu.
   */
  replacesWorkItemId?: string;
  /** Liên kết trước khi đổi; Workspace từ chối thì khôi phục lại đúng liên kết này. */
  previous?: Omit<ProcedureWorkspaceLink, 'previous'>;
}

/**
 * Actor recorded as initiator when a service, not a person, starts an instance.
 * instances.initiated_by is a uuid column, so service callers need a real id.
 */
export const PROCEDURE_SYSTEM_ACTOR_ID = '00000000-0000-4000-8000-000000000001';

/**
 * Hồ sơ lịch sử chuyển từ 1Office (`instances.source_type`). Chỉ để xem: máy chạy quy trình không bao giờ nạp, ghi,
 * so sánh hay ghi lại chúng (state trong bộ nhớ, `runtime_state`, ghi lại toàn bộ khi đổi quy trình). Danh sách đọc
 * thẳng bằng SQL có phân trang (`GET /v1/history`), chi tiết đọc một dòng snapshot.
 */
export const PROCEDURE_HISTORY_SOURCE_TYPE = 'oneoffice_history';

/** Nhóm (`definitions.category`) của các quy trình chỉ dùng để giữ hồ sơ lịch sử; cũng nằm ngoài máy chạy quy trình. */
export const PROCEDURE_HISTORY_DEFINITION_CATEGORY = 'oneoffice_history';

/** Hồ sơ lịch sử chỉ xem (chuyển từ 1Office). */
export function isProcedureHistoryInstance(instance: Pick<ProcedureInstance, 'sourceType'>): boolean {
  return instance.sourceType === PROCEDURE_HISTORY_SOURCE_TYPE;
}

/** Hồ sơ lịch sử còn đang xử lý ở 1Office lúc chuyển: chỉ xem trên ERP, người dùng xử lý tiếp bên 1Office. */
export function isProcedureHistoryOpen(instance: Pick<ProcedureInstance, 'sourceType' | 'status'>): boolean {
  return isProcedureHistoryInstance(instance) && instance.status === 'running';
}

/**
 * Tab của danh sách lịch sử. `running` là hồ sơ còn đang xử lý ở 1Office lúc chuyển: vẫn chỉ xem, vẫn nằm ngoài máy
 * chạy quy trình và ngoài nhắc hạn (`isProcedureHistoryOpen`).
 */
export type ProcedureHistoryStatusFilter = 'running' | 'completed' | 'cancelled' | 'all';

/** Truy vấn `GET /v1/history`. Thiếu thì: tab `all`, mới nhất trước, trang đầu 20 dòng. */
export interface ProcedureHistoryQuery {
  readonly status?: ProcedureHistoryStatusFilter;
  /** Tìm theo mã, tên hồ sơ, tên quy trình. */
  readonly q?: string;
  /** Ngày mở hồ sơ, `YYYY-MM-DD` theo giờ Việt Nam, gồm cả hai đầu. */
  readonly from?: string;
  readonly to?: string;
  readonly sort?: 'newest' | 'oldest';
  readonly offset?: number;
  /** Tối đa `PROCEDURE_HISTORY_MAX_LIMIT`. */
  readonly limit?: number;
}

export const PROCEDURE_HISTORY_DEFAULT_LIMIT = 20;
export const PROCEDURE_HISTORY_MAX_LIMIT = 100;

/** Số hồ sơ lịch sử người gọi được xem, theo tab; không tính bộ lọc tìm kiếm / ngày (như số đếm các tab). */
export interface ProcedureHistoryCounts {
  /** Còn đang xử lý ở 1Office. */
  readonly running: number;
  readonly completed: number;
  readonly cancelled: number;
  readonly total: number;
}

export interface ProcedureHistoryPage {
  /** Hồ sơ đầy đủ (bước, nhật ký) kèm `authorization` chỉ đọc. */
  readonly items: ProcedureInstance[];
  /** Số dòng khớp truy vấn (để phân trang). */
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly counts: ProcedureHistoryCounts;
}

/** Một dòng của `GET v1/instances`: hồ sơ người gọi được xem, gồm cả hồ sơ lịch sử. */
export interface ProcedureInstanceRow {
  readonly code: string;
  readonly title: string;
  readonly definitionName: string;
  readonly status: ProcedureInstanceStatus;
  readonly initiatorName: string;
  readonly startedAt: string;
  readonly completedAt?: string;
  /** Các ô dưới đây chỉ có khi hồ sơ đang chạy. */
  readonly currentStepName?: string;
  readonly currentAssigneeName?: string;
  /** Từ khi nào hồ sơ nằm ở bước hiện tại. */
  readonly stepStartedAt?: string;
  readonly stepDueAt?: string;
  readonly sla?: ProcedureSlaState;
}

/** Phản hồi của `GET v1/instances`, mới nhất trước, tối đa `PROCEDURE_INSTANCE_ROWS_MAX` dòng. */
export interface ProcedureInstanceRowsResponse {
  readonly items: readonly ProcedureInstanceRow[];
  /** Số hồ sơ khớp truy vấn. */
  readonly total: number;
}

export const PROCEDURE_INSTANCE_ROWS_MAX = 500;

export interface CreateProcedureInstanceRequest {
  readonly definitionId: string;
  readonly attributeValues?: Record<string, ProcedureAttributeValue>;
  readonly expectedDefinitionSnapshot?: ProcedureDefinition;
  readonly title?: string;
  /** Người theo dõi: nhận thông báo kết quả hồ sơ, không có vai xử lý. */
  readonly observerIds?: readonly string[];
  readonly sourceType?: ProcedureInstanceSourceType;
  readonly sourceId?: string;
  /** Tóm tắt chứng từ gốc cho người duyệt; kiểm bằng `validateProcedureSourceSummary`. */
  readonly sourceSummary?: ProcedureSourceSummary | null;
  /**
   * Thiết bị mà hồ sơ này gắn vào, lấy từ Kho.
   *
   * Bắt buộc phải mang theo, không suy ra từ định nghĩa: mã thiết bị trong
   * `eTaskConfig` được đóng băng lúc CÔNG BỐ, nên mọi work order sinh từ một quy
   * trình đều trỏ về đúng một thiết bị. Có trường này thì phiếu bảo trì cho máy
   * T2 mới nạp được đầu việc của T2 thay vì của T1.
   */
  readonly assetCode?: string;
  readonly idempotencyKey?: string;
  readonly initiatedBy?: string;
  readonly initiatedByName?: string;
  /**
   * Tự hoàn thành bước S của người khởi tạo ngay trong giao dịch tạo hồ sơ.
   * Chỉ nhận khi `sourceType` là 'hrm_request', 'hrm_secondment', 'finance_voucher' hoặc nguồn Bán hàng (`crm_*`) và gọi bằng service token. Không đủ
   * điều kiện (bước đầu không chỉ có vai S, người khởi tạo không khớp phân công S)
   * thì bỏ qua, hồ sơ nằm ở bước đầu và kết quả có cảnh báo.
   */
  readonly autoCompleteInitiatorStep?: boolean;
  /**
   * Người tạo thật khi dịch vụ mở hồ sơ thay người khởi tạo `initiatedBy` (vd HCNS tạo lệnh điều động, nhân viên được
   * điều động là người khởi tạo). Ghi vào `createdOnBehalfBy` của hồ sơ và nhật ký; không uỷ quyền vai S.
   */
  readonly createdOnBehalfBy?: { readonly userId: string; readonly name: string };
}

export interface CreateProcedureInstanceResponse {
  readonly id: string;
  readonly code: string;
  readonly status?: string;
  readonly currentStepId?: string;
  readonly currentStepName?: string;
  readonly currentRoleStage?: ProcedureRaciRole | null;
  /** Tên người/đơn vị/chức danh đang được giao ở pha hiện tại (nếu có). */
  readonly currentAssigneeName?: string;
  /** Số thứ tự tiến độ của hồ sơ (cùng nghĩa với sequence của step_changed). */
  readonly sequence?: number;
  /** Kết quả tự hoàn thành bước S; vắng mặt khi không yêu cầu. */
  readonly autoComplete?: {
    readonly status: 'completed' | 'skipped';
    readonly warning?: string;
  };
  readonly warnings?: readonly string[];
}

/** Tiến độ một hồ sơ, trả cho module khác qua API nội bộ (không đọc DB của Procedure). */
export interface ProcedureInstanceProgress {
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly status: ProcedureInstance['status'];
  readonly currentStepId?: string;
  readonly currentStepName?: string;
  /** Nhãn người/đơn vị/chức danh đang được giao ở pha hiện tại. */
  readonly currentAssigneeName?: string;
  readonly completedAt?: string;
  /** Có khi bên gọi truyền actorUserId: người này đang được giao bước hiện tại (duyệt/hoàn thành/trả lại). */
  readonly canAct?: boolean;
  readonly steps: readonly {
    readonly id: string;
    readonly name: string;
    readonly status: ProcedureInstanceStepStatus;
    readonly order: number;
    readonly currentRoleStage: ProcedureRaciRole | null;
    readonly slaHours?: number;
    readonly slaDueAt?: string;
    readonly completedAt?: string;
    readonly roleTitle: string;
    /** Người/chức danh phụ trách pha hiện tại (bước đang chạy) hoặc đã được phân công; vắng khi chưa phân công. */
    readonly assigneeLabel?: string;
    /** Người thật đã duyệt/hoàn thành bước (từ nhật ký); chỉ có ở bước đã xong. */
    readonly completedByName?: string;
    /** Chế độ nhiều người duyệt của bước (bỏ trống = `any`). */
    readonly approvalMode?: ProcedureApprovalMode;
    /** Từng người duyệt của các pha R/C/A trong bước và trạng thái của họ; vắng khi bước không có ai duyệt. */
    readonly approvers?: readonly ProcedureStepApprover[];
  }[];
  readonly activity: ProcedureInstance['activity'];
  /**
   * Đầu việc (checklist) của hồ sơ, gồm cả đầu việc đã huỷ (status 'cancelled'; bên đếm tiến độ tự loại khỏi mẫu số);
   * vắng khi hồ sơ không có đầu việc.
   */
  readonly subtasks?: readonly ProcedureInstanceProgressSubtask[];
  /**
   * Có khi bước hiện tại (hoặc một bước chưa xong) có vai E với `taskTemplate` n mẫu mà hồ sơ chưa có đầu việc nào cho
   * bước đó (người E chưa lưu phân rã). Vắng khi không có.
   */
  readonly plannedTasks?: { readonly stepName: string; readonly count: number };
  /** Có khi hồ sơ bị từ chối hoặc huỷ: lý do là bình luận của hành động đó. */
  readonly rejection?: ProcedureInstanceRejection;
  /** Số bước đã xong / tổng (cùng nghĩa `ProcedureProgress` của hồ sơ). */
  readonly progress?: ProcedureProgress;
}

/** Một đầu việc trong `ProcedureInstanceProgress`. */
export interface ProcedureInstanceProgressSubtask {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
  readonly doneAt?: string;
  readonly doneByName?: string;
  /** Trạng thái đầu việc (ProcedureSubtask.status); 'cancelled' = đã huỷ. */
  readonly status?: ProcedureSubtask['status'];
  readonly assigneeId?: string;
  readonly assigneeName?: string;
  /** Khối lượng đầu việc, % của bước. */
  readonly weight?: number;
  readonly dueAt?: string;
  /** Tên bước chứa đầu việc. */
  readonly stepName?: string;
  /** Người lưu phân rã (giao việc), nếu có. */
  readonly assignedByName?: string;
  /** Số tệp minh chứng đính kèm của đầu việc; vắng khi không đếm được. */
  readonly evidenceCount?: number;
}

/** Nguyên nhân hồ sơ bị từ chối hoặc huỷ (lấy từ nhật ký hồ sơ). */
export interface ProcedureInstanceRejection {
  readonly reason: string;
  readonly byName?: string;
  readonly at?: string;
  readonly stepName?: string;
}

/**
 * Payload sự kiện `procedure.instance.completed` (hồ sơ rời trạng thái running, đúng một lần).
 * `reason`, `actorName`, `finalStepName` là trường thêm: `reason` chỉ có khi từ chối/huỷ.
 */
export interface ProcedureInstanceCompletedPayload {
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly title: string;
  readonly status: 'completed' | 'rejected' | 'cancelled';
  readonly requesterUserId?: string;
  readonly recipientUserIds: readonly string[];
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly completedAt?: string;
  readonly actorId?: string;
  readonly replacedByInstanceId?: string;
  /** Nội dung bình luận bắt buộc của hành động từ chối hoặc huỷ; vắng khi hồ sơ hoàn thành. */
  readonly reason?: string;
  /** Tên người thực hiện hành động kết thúc. */
  readonly actorName?: string;
  /** Bước bị từ chối/huỷ, hoặc bước cuối khi hoàn thành. */
  readonly finalStepName?: string;
}

/** Một bước trong `ProcedureInstanceStepOverview`: chỉ trường để vẽ đường đi, không có thuộc tính hay bình luận. */
export interface ProcedureInstanceStepOverviewStep {
  readonly id: string;
  readonly name: string;
  readonly order: number;
  readonly status: ProcedureInstanceStepStatus;
  readonly roleStage: ProcedureRaciRole | null;
  /** Người/chức danh/đơn vị phụ trách (xem `stepRoleTitle`). */
  readonly assigneeLabel: string;
  readonly slaHours?: number;
  readonly slaDueAt?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
}

/** Một dòng nhật ký đã lọc: không bình luận, lý do, mã người dùng hay khoá idempotency. */
export interface ProcedureInstanceStepOverviewEvent {
  readonly id: string;
  readonly action: string;
  readonly actorName: string;
  readonly createdAt: string;
  readonly stepId?: string;
}

/** Một nhánh của điểm rẽ trong overview; `stepIds` là id bước của hồ sơ (không phải id bước định nghĩa). Không có điều kiện. */
export interface ProcedureInstanceStepOverviewBranch {
  readonly id: string;
  readonly label: string;
  readonly isDefault: boolean;
  readonly stepIds: readonly string[];
}

/** Điểm rẽ nhánh trong overview; không có điều kiện, giá trị thuộc tính hay kết quả đánh giá. */
export interface ProcedureInstanceStepOverviewGateway {
  readonly id: string;
  readonly name: string;
  /** Id bước của hồ sơ mà điểm rẽ đứng ngay sau. */
  readonly afterStepId: string;
  /** Nhánh đã chọn (quyết định mới nhất chưa bị thay thế); vắng khi chưa tới điểm rẽ. */
  readonly chosenBranchId?: string;
  readonly branches: readonly ProcedureInstanceStepOverviewBranch[];
}

/**
 * Các bước của một hồ sơ, đã lược bỏ phần nhạy cảm, trả cho Workspace qua API nội bộ để vẽ
 * đường đi trong công việc. Workspace tự quyết ai được xem; DTO này không chứa dữ liệu hồ sơ.
 */
export interface ProcedureInstanceStepOverview {
  readonly instanceId: string;
  readonly instanceCode: string;
  /** Định nghĩa mà hồ sơ chạy theo; nguồn (Bán hàng) dùng để biết luồng duyệt nào sinh ra hồ sơ. */
  readonly definitionId?: string;
  readonly definitionName?: string;
  readonly status: ProcedureInstance['status'];
  readonly currentStepId?: string;
  readonly completedAt?: string;
  readonly progress: { readonly completed: number; readonly total: number };
  readonly steps: readonly ProcedureInstanceStepOverviewStep[];
  /** Các điểm rẽ nhánh của hồ sơ; vắng khi hồ sơ đi một đường. */
  readonly gateways?: readonly ProcedureInstanceStepOverviewGateway[];
  /** Mới nhất trước, tối đa 50 dòng. */
  readonly events: readonly ProcedureInstanceStepOverviewEvent[];
}

/** Một chủ thể đang được chờ ở bước hiện tại của hồ sơ. */
export interface ProcedureCurrentAssignee {
  readonly subjectType: ProcedureSubjectType;
  readonly subjectId: string;
  readonly label?: string;
}

/** Một dòng đối soát: trạng thái và bước hiện tại của hồ sơ. */
export interface ProcedureInstanceStatusEntry {
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly status: ProcedureInstance['status'];
  readonly currentStepId?: string;
  readonly currentStepName?: string;
  readonly currentAssigneeName?: string;
  /**
   * Chủ thể đang được chờ ở bước hiện tại. `currentAssigneeName` chỉ là nhãn đã cấu hình (có thể là tên chức danh, đơn
   * vị); nguồn dùng trường này để đổi ra người thật. Vắng khi không có ai đang chờ.
   */
  readonly currentAssignees?: readonly ProcedureCurrentAssignee[];
  readonly completedAt?: string;
  /** Người thực hiện hành động gần nhất (nhật ký mới nhất). */
  readonly lastActorId?: string;
  /** Số thứ tự tăng dần theo hồ sơ, cùng nghĩa với `sequence` của sự kiện step_changed. */
  readonly sequence: number;
  /** Người duyệt của các bước và trạng thái từng người (cho cột "Người duyệt" ở danh sách đơn). */
  readonly approvalSummary?: ProcedureApprovalSummary;
}

/** Payload sự kiện `procedure.instance.step_changed`. */
export interface ProcedureInstanceStepChangedPayload {
  readonly instanceId: string;
  readonly instanceCode: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly stepId?: string;
  readonly stepName?: string;
  readonly assignees: readonly string[];
  readonly status: ProcedureInstance['status'];
  readonly sequence: number;
  readonly occurredAt: string;
}

export interface ProcedureApiError {
  statusCode: number;
  message: string | string[];
  error?: string;
}

export const PROCEDURE_PERMISSIONS = [
  'procedure.access',
  'procedure.definition.view',
  'procedure.definition.manage',
  'procedure.definition.publish',
  'procedure.instance.view',
  'procedure.instance.create',
  'procedure.instance.action',
  'procedure.execution.manage',
  'procedure.execution.submit',
  'procedure.request.create',
  'procedure.request.triage',
] as const;

export type ProcedurePermission = (typeof PROCEDURE_PERMISSIONS)[number];

// ---------------------------------------------------------------- Cấu hình module

/**
 * Khoá cấu hình của module Quy trình.
 *
 * Union đóng, cùng lý do với Kho và Bảo trì: bảng lưu là khoá–giá trị nên đây
 * là lớp chặn duy nhất giữ nó không trôi thành kho dữ liệu tự do.
 */
export const PROCEDURE_SETTINGS_KEYS = [
  'dashboard.cards',
  'catalog.group',
  'approval.exceptions',
] as const;

export type ProcedureSettingsKey = (typeof PROCEDURE_SETTINGS_KEYS)[number];

/** Danh sách id thẻ dashboard admin đã chọn. Thứ tự trong mảng là thứ tự hiển thị. */
export interface ProcedureDashboardCardSelection {
  readonly cardIds: readonly string[];
}

export interface ProcedureGroupOption {
  readonly code: string;
  readonly label: string;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

/**
 * Danh mục nhóm quy trình.
 *
 * `autoAssignEnabled` là công tắc cho việc tự gán nhóm; tắt đi thì admin tự
 * chọn nhóm cho từng quy trình.
 */
export interface ProcedureGroupCatalog {
  readonly options: readonly ProcedureGroupOption[];
  readonly autoAssignEnabled: boolean;
}

export interface ProcedureSettings {
  readonly 'dashboard.cards': ProcedureDashboardCardSelection;
  readonly 'catalog.group': ProcedureGroupCatalog;
  readonly 'approval.exceptions': ProcedureApprovalExceptionCatalog;
}

export interface ProcedureSettingsEntry<TValue> {
  readonly key: string;
  readonly value: TValue;
  readonly version: number;
  readonly updatedAt: string;
  readonly updatedBy?: string;
}

/** Đọc cả module: mọi khoá đều có mặt, khoá thiếu dòng được điền mặc định. */
export type ProcedureSettingsSnapshot = {
  readonly [K in ProcedureSettingsKey]: ProcedureSettingsEntry<
    ProcedureSettings[K]
  >;
};

export interface UpdateProcedureSettingsRequest<TValue> {
  readonly value: TValue;
  /** Version đã đọc; lệch thì trả 409. Bỏ trống là ghi đè bất chấp. */
  readonly expectedVersion?: number;
}
