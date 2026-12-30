import { createHash } from 'node:crypto';
import type { InstanceReversalGuard } from './instance-reversal-guard.port.js';
import { FinanceNotEntitledError, type FinanceIntegrationResolver } from './finance-integration.port.js';
import {
  InventoryReservationKeyConflictError,
  InventoryReservationShortageError,
  isOpenReservationStatus,
  type InventoryTaskTemplateResolver,
} from './inventory-task-template.port.js';
import {
  PROCEDURE_HISTORY_DEFAULT_LIMIT,
  PROCEDURE_HISTORY_MAX_LIMIT,
  PROCEDURE_INSTANCE_ROWS_MAX,
  type ProcedureInstanceRowsResponse,
  type ProcedureHistoryPage,
  type ProcedureHistoryQuery,
  PROCEDURE_INVENTORY_SOURCE_TYPE,
  PROCEDURE_COMMENT_SUMMARIES,
  PROCEDURE_SYSTEM_ACTOR_ID,
  PROCEDURE_MANAGED_CATEGORY,
  type ProcedureManagedBy,
  type CreateManagedProcedureDefinitionRequest,
  type ProcedureInventoryStockIssuedPayload,
  type ProcedureIssueMaterialOrder,
  type ProcedurePurchaseMaterialOrder,
  procedureApprovalsComplete,
  type CreateProcedureInstanceResponse,
  type ApplyProcedureActionRequest,
  type ProcedureStageDecision,
  type CreateProcedureDefinitionRequest,
  type CreateProcedureDelegationRequest,
  type CreateProcedureInstanceRequest,
  type ProcedureStepMaterial,
  type ProcedureStepMaterialCheck,
  type ProcedureSubtask,
  type ProcedureSubtaskInput,
  type SetProcedureSubtasksRequest,
  type ProcedureDefinition,
  type ProcedureInstance,
  type ProcedureInstanceProgress,
  type ProcedureInstanceStepOverview,
  type ProcedureInstanceStatusEntry,
  type ProcedureInstanceStep,
  type ProcedureApplyAction,
  type ProcedureStartableDefinition,
  type ProcedureWorkspace,
  type ExportProcedureInstancesRequest,
  type ProcedureInstanceExportRow,
  type DeleteProcedureCommentRequest,
  type EditProcedureCommentRequest,
  type PostProcedureCommentRequest,
  type ProcedureInstanceSourceType,
  type ReverseProcedureInstanceRequest,
  type DeleteProcedureInstanceRequest,
  type DeleteProcedureAttachmentRequest,
  type DeleteProcedureAttachmentResponse,
  PROCEDURE_ATTACHMENT_DELETE_REASON_MAX,
  type RelinkProcedureWorkspaceRequest,
  type StartProcedureInstanceRequest,
  type UpdateProcedureDefinitionRequest,
  type ProcedureSourceSummary,
  type ProcedureWorkspaceProjectRef,
  type ProcedureDefinitionBulkActions,
  type ProcedureBulkActionRequest,
  type ProcedureBulkActionResponse,
  type ProcedureBulkActionDone,
  type ProcedureBulkActionSkipped,
  PROCEDURE_BULK_ACTION_MAX,
  PROCEDURE_BULK_DISABLED_MESSAGE,
  definitionAllowsBulkAction,
  procedureBulkPlan,
  type ProcedureDecisionOptions,
  type ProcedureDecisionOptionsRequest,
  type ProcedureDecisionRequest,
  type ProcedureDecisionResult,
  isAttributeEnterableAt,
  validateProcedureSourceSummary,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  canDeleteProcedureInstance,
  evaluateProcedureAttachmentDelete,
  isWorkspaceLinkedInstance,
  type ProcedureDeleteLinkedMode,
  canRelinkProcedureWorkspace,
  deriveProcedureAuthorization,
  historyReadOnlyAuthorization,
  evaluateFinanceStepActor,
  holdsProcedureRole,
  linkedWorkItemId,
  isProcedureParticipant,
  canViewProcedureInstance,
  procedureCommentsOpen,
  canStartWithAssignment,
  matchesProcedureAssignment,
  runtimeStages,
  actorStageSlotIds,
  hasFinishedOwnApproval,
  type ProcedureActor,
} from '../domain/procedure-authorization.js';
import { redactSensitiveForActor } from '../domain/procedure-sensitive.js';
import {
  inlineDecisionOptions,
  requireInlineDecision,
  requireInlineDecisionInstance,
} from '../domain/procedure-inline-decision.js';
import {
  buildApprovalSummary,
  isApproverStage,
  openSlots,
  recordStageDecision,
  requiresAllApprovers,
  stageSlots,
} from '../domain/procedure-approval.js';
import {
  inspectDefinitionForPublish,
  validateDefinitionDraft,
  validateDefinitionForPublish,
} from '../domain/procedure-definition.policy.js';
import {
  describeExemption,
  exceptionApprovalField,
  findBlockedApprovalExceptionChanges,
  snapshotApprovalExceptions,
} from '../domain/procedure-approval-exception.js';
import { ProcedureEngineError } from '../domain/procedure-engine.error.js';
import {
  evaluateFinanceUnpost,
  hasFinanceVoucher,
  isFinanceStep,
  isFinanceStepWaiting,
  normalizeStepIntegrations,
} from '../domain/procedure-finance-step.js';
import {
  allLiveVouchersPosted,
  definitionMaxProjects,
  definitionSplitsByProject,
  extraLinksFor,
  instanceSplitsByProject,
  liveVoucherAmount,
  liveVoucherItems,
  planAllocationChange,
  syncAllocationAmount,
  validateAllocations,
  voucherItemLabel,
} from '../domain/procedure-project-allocations.js';
import {
  missingRequiredAttributes,
  normalizeAttributeDefinitions,
  normalizeAttributeValue,
} from '../domain/procedure-attributes.js';
import { resolveGatewayStepReferences } from '../domain/procedure-flow.policy.js';
import { sanitizeMentions } from '../domain/procedure-mentions.js';
import {
  evaluateProcedureCommentDelete,
  evaluateProcedureCommentEdit,
  withCommentPermissions,
} from '../domain/procedure-comment.js';
import {
  buildInstanceProgress,
  buildInstanceRow,
  buildInstanceStatusEntry,
  buildInstanceStepOverview,
  instanceSequence,
} from '../domain/procedure-progress.js';
import {
  activateStep,
  ensurePath,
  findWithdrawPlan,
  firstInstanceStep,
  instanceAttributeSlots,
  moveToNextStep,
  needsManagerChain,
  recomputeProgress,
  resolveDynamicAssignments,
  restoreDynamicAssignments,
  returnTargetStepIds,
  retireStepReservations,
  returnToStep,
  stepByDefinitionId,
  withdrawApproval,
  type ProcedureFlowContext,
  type ProcedureManagerContext,
} from '../domain/procedure-runtime-flow.js';
import {
  assertLinkedAttributeSources,
  buildLinkedAttributeValues,
  describeLinkedSkips,
  linkedProcedureWarnings,
  linkedStepsNeedManagerChain,
  liveLinkedChildren,
  needsManagerChainIncludingLinked,
  normalizeLinkedOptions,
  withLinkedInstanceAccess,
} from '../domain/procedure-linked.js';
import type { DirectManagerResolver } from './direct-manager.port.js';
import type { InitiatorActorResolver } from './initiator-actor.port.js';
import {
  attributeValueKey,
  buildFlowIndex,
  effectiveLinkedOptions,
  firstFlowStepId,
  PROCEDURE_LINKED_SOURCE_TYPE,
  type ProcedureStepDefinition,
  type ProcedureAttributeValue,
  type ProcedureAttributeValueRecord,
  type FinanceVoucherLinkedPayload,
  type FinanceVoucherPostedPayload,
  type FinanceVoucherCancelledPayload,
  type ProcedureProjectAllocation,
  type ProcedureExtraWorkspaceLink,
  type SaveProcedureProjectAllocationsRequest,
  type ProcedureStepFinanceVoucherItem,
  PROJECT_ALLOCATION_UPDATE_APP_MESSAGE,
  type FinanceVoucherReturnedPayload,
  type FinanceVoucherUnpostedPayload,
  type ProcedureFinanceStepCanActRequest,
  type ProcedureFinanceStepCanActResponse,
  type ProcedureFinanceUnpostCheckResponse,
  type ProcedureFinanceVoucherKind,
  type ProcedureValidationReport,
  type ProcedureGatewayDecision,
  type ProcedureApprovalExceptionCatalog,
  type SaveProcedureAttributeValuesRequest,
} from '@enterprise-platform/contracts-procedure-engine';
import type { SubtaskEvidenceCounter } from './subtask-evidence.port.js';
import type { TenantLimitsGate } from './tenant-limits.port.js';
import {
  PROCEDURE_SETTINGS_KEYS,
  type ProcedureMaterialRequestKind,
  type ProcedureMaterialRequestResult,
  type ProcedureStepMaterialCheckLine,
  type ProcedureSettingsEntry,
  type ProcedureSettingsKey,
  type RequestProcedureMaterialsRequest,
  type RequestProcedureMaterialsResponse,
  type ProcedureSettingsSnapshot,
  type UpdateProcedureSettingsRequest,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  PROCEDURE_SETTINGS_DEFAULTS,
  isProcedureSettingsKey,
  normalizeProcedureSetting,
} from './procedure-settings.js';
import {
  computeSlaDueAt,
  undecomposedTemplateCount,
  undecomposedTemplateMessage,
} from '@enterprise-platform/contracts-procedure-engine';
// Nhật ký cảnh báo của Nest (cùng định dạng log với phần còn lại của API); ngoại lệ cố ý cho một việc duy nhất: ghi log
// khi nhả giữ chỗ vật tư lỗi, không để lỗi bị nuốt im.
// eslint-disable-next-line no-restricted-imports
import { Logger } from '@nestjs/common';
import type { WorkspaceLinkSettingsReader } from './workspace-link-settings.port.js';
import {
  DEFAULT_PROCEDURE_ENGINE_SETTINGS,
  normalizeProcedureEngineSettings,
  type ProcedureEngineSettings,
} from './workspace-link-settings.js';
import {
  REPLACE_REASON_ATTACHMENTS,
  REPLACE_REASON_DISABLED,
  REPLACE_REASON_ENDED,
  replaceableInstanceReason,
} from '../domain/procedure-replace.js';

/** Lý do mặc định khi cài đặt `engineReasonRequired = optional` và người dùng để trống. */
const NO_REASON_GIVEN = 'Không ghi lý do.';
import {
  currentWorkspaceProject,
  standaloneTaskIdempotencyKey,
  workItemIdempotencyKey,
  workItemReplaceIdempotencyKey,
  workspaceInstanceBaseTitle,
  workspaceInstanceTitle,
  workspaceProjectRef,
  type ReplaceWorkItemInstanceOutcome,
  type ReplaceWorkItemInstanceRequest,
  type StandaloneTaskProcedureRequestedPayload,
  type WorkItemProcedureRequestedPayload,
} from '../domain/procedure-workspace-link.js';
import type {
  ProcedureClock,
  ProcedureIdGenerator,
  ProcedureStore,
  ProcedureTenantState,
} from './procedure-store.port.js';

/**
 * Chuẩn hoá cài đặt thao tác hàng loạt của quy trình: chỉ giữ cờ đang bật; không bật gì thì bỏ hẳn trường (vắng =
 * không cho, mặc định an toàn).
 */
/** Cấu hình hồ sơ nối tiếp đã chuẩn hoá của một bước; bỏ khi bước không nối tiếp hoặc cấu hình trùng mặc định. */
function linkedOptionsField(
  value: ProcedureStepDefinition['linkedOptions'],
  linkedDefinitionId: string | undefined,
): Pick<ProcedureStepDefinition, 'linkedOptions'> {
  const linkedOptions = normalizeLinkedOptions(value, linkedDefinitionId);
  return linkedOptions ? { linkedOptions } : {};
}

function normalizeBulkActions(
  value: ProcedureDefinitionBulkActions | null | undefined,
): ProcedureDefinitionBulkActions | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const approve = value.approve === true;
  const reject = value.reject === true;
  if (!approve && !reject) return undefined;
  return { ...(approve ? { approve: true } : {}), ...(reject ? { reject: true } : {}) };
}

function replaceSummary(
  instance: ProcedureInstance,
  previous: ProcedureInstance,
): ReplaceWorkItemInstanceOutcome {
  return {
    ok: true,
    instance: {
      id: instance.id,
      code: instance.code,
      title: instance.title,
      status: instance.status,
      definitionId: instance.definitionId,
    },
    previous: { id: previous.id, code: previous.code },
  };
}

/** JSONB and runtime objects can have different key order for the same snapshot. */
function canonicalSnapshot(value: unknown): string {
  const ordered = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(ordered);
    if (item && typeof item === 'object') return Object.fromEntries(
      Object.entries(item).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,ordered(v)]),
    );
    return item;
  };
  return JSON.stringify(ordered(value));
}

/**
 * Bảng kê vật tư dạng CSV để đính kèm vào đơn kho.
 *
 * Cột số lượng lấy phần THIẾU với đơn mua và phần CẦN với đơn xuất — người nhận
 * đơn mua chỉ quan tâm mua bao nhiêu, không phải tổng nhu cầu.
 *
 * Bọc mọi ô trong dấu nháy và nhân đôi nháy bên trong: tên vật tư tiếng Việt có
 * dấu phẩy là chuyện thường, không bọc thì file lệch cột ngay dòng đầu.
 */
function materialCsv(
  lines: readonly ProcedureStepMaterialCheckLine[],
  kind: ProcedureMaterialRequestKind,
): string {
  const cell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
  const header = ['Mã vật tư', 'Tên vật tư', 'Số lượng', 'Đơn vị', 'Tồn tại thời điểm mở đơn'];
  const rows = lines.map((line) =>
    [
      cell(line.materialCode),
      cell(line.materialName ?? ''),
      cell(kind === 'purchase' ? line.short : line.required),
      cell(line.unit ?? ''),
      cell(line.available),
    ].join(','),
  );
  return [header.map(cell).join(','), ...rows].join('\n');
}

/** Khoá idempotency của hành động tự hoàn thành bước S, suy ra từ khoá khởi tạo. */
function autoCompleteKey(startKey: string): string {
  return `autocomplete:${startKey.trim()}`;
}

/** Nguồn được tự hoàn thành bước S của người khởi tạo (chỉ qua dịch vụ nội bộ). */
export const AUTO_COMPLETE_SOURCE_TYPES: readonly string[] = [
  'hrm_request',
  // Lệnh điều động: hồ sơ mở thay nhân viên được điều động, bước vai S của họ hoàn thành ngay như khi tự gửi.
  'hrm_secondment',
  'finance_voucher',
  'crm_quote',
  'crm_order_credit',
  'crm_tender_plan',
  'crm_business_plan',
  'crm_contract_approval',
  'crm_order_approval',
];
/** Người theo dõi do dịch vụ nội bộ gửi: chỉ nhận mã UUID, bỏ trùng, tối đa 50; không có thì không thêm trường. */
function parseObservers(value: unknown): { observerIds?: string[] } {
  if (!Array.isArray(value)) return {};
  const ids = [
    ...new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().toLowerCase())
        .filter((item) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(item)),
    ),
  ].slice(0, 50);
  return ids.length ? { observerIds: ids } : {};
}

/** Người tạo thật khi dịch vụ nội bộ mở hồ sơ thay người khởi tạo; sai hình dạng thì bỏ qua (không chặn khởi tạo). */
function parseCreatedOnBehalfBy(value: unknown): { userId: string; name: string } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const userId = typeof record['userId'] === 'string' ? record['userId'].trim() : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) return undefined;
  const name = typeof record['name'] === 'string' ? record['name'].trim().slice(0, 160) : '';
  return { userId, name: name || 'Người tạo' };
}

/** Lỗi khi người dùng tự mở hồ sơ mà chưa chọn dự án. */
export const PROJECT_REQUIRED_MESSAGE = 'Hãy chọn dự án cho hồ sơ.';

/** Tuỳ chọn chỉ code phía server truyền khi mở hồ sơ (không đi qua body HTTP). */
export interface ProcedureStartInternalOptions {
  /** Dự án Workspace của công việc mà hồ sơ được mở cho, lấy từ sự kiện của Workspace. */
  readonly workspaceProject?: ProcedureWorkspaceProjectRef;
  /** Miễn luật bắt buộc chọn dự án (lời gọi nội bộ, vd nhập dữ liệu mẫu). */
  readonly projectOptional?: boolean;
}

/**
 * Hồ sơ người dùng tự mở (nguồn `manual` hoặc không ghi nguồn) phải gắn một dự án. Miễn: actor hệ thống (module khác
 * mở qua API nội bộ: HRM, Tài chính, Bán hàng, Bảo trì…), mọi nguồn khác `manual` (đơn HRM, phiếu tài chính, báo giá…,
 * hồ sơ xin vật tư `auto_from_parent`, công việc Workspace vốn đã thuộc một dự án) và lời gọi nội bộ phía server tự
 * đánh dấu `projectOptional`.
 */
function requiresWorkspaceProject(
  actor: Pick<ProcedureActor, 'userId'>,
  sourceType: ProcedureInstanceSourceType | undefined,
  internal: ProcedureStartInternalOptions | undefined,
): boolean {
  if (actor.userId === PROCEDURE_SYSTEM_ACTOR_ID || internal?.projectOptional) return false;
  return !sourceType || sourceType === 'manual';
}

/** Nguồn phải được hỏi trước khi huỷ hiệu lực hồ sơ: module nguồn có thể đã ghi sổ/áp dụng kết quả. */
export const REVERSAL_GUARDED_SOURCE_TYPES: readonly string[] = [
  'hrm_request',
  'finance_voucher',
  'crm_quote',
  'crm_order_credit',
  'crm_business_plan',
];

/**
 * Kiểm và chuẩn hoá thông tin nguồn (D3-31) bằng hàm dùng chung của contracts; sai thì 400 với lỗi đầu tiên
 * (tiếng Việt). Rỗng (`null`, `undefined`, không còn dòng nào) là không có thông tin nguồn.
 */
export function parseSourceSummary(input: unknown): ProcedureSourceSummary | null {
  const result = validateProcedureSourceSummary(input);
  if (!result.ok) {
    throw new ProcedureEngineError('validation', result.errors[0]?.message ?? 'Thông tin nguồn không hợp lệ.');
  }
  return result.summary;
}

/** Yêu cầu khởi tạo của người dùng, kèm thông tin nguồn tuỳ chọn (contracts chưa khai trên `StartProcedureInstanceRequest`). */
export type StartProcedureInstanceInput = StartProcedureInstanceRequest & {
  readonly sourceSummary?: ProcedureSourceSummary | null;
  /**
   * Dịch vụ nội bộ khởi tạo hồ sơ cho người khởi tạo `initiatedBy` theo thao tác của một người khác (vd HCNS tạo lệnh điều
   * động, nhân viên được điều động là người khởi tạo). Chỉ nhận từ actor hệ thống; ghi vào `createdOnBehalfBy` và nhật ký.
   */
  readonly createdOnBehalfBy?: { readonly userId: string; readonly name: string };
};

/** Kết quả tự hoàn thành bước S khi khởi tạo hồ sơ. */
export interface ProcedureAutoCompleteOutcome {
  readonly status: 'completed' | 'skipped';
  readonly warning?: string;
}

/** Số khoá chống lặp thử tối đa cho một dòng vật tư khi các phiếu cũ theo khoá đã đóng. */
const RESERVATION_KEY_ATTEMPTS = 10;

/** Kết quả giữ chỗ vật tư cho cả bước (xem `reserveForStep`). */
interface StepReservationOutcome {
  /** Mã phiếu đã giữ, mỗi dòng vật tư một phiếu; rỗng khi không giữ được. */
  readonly codes: string[];
  /** Phiếu đã tạo nhưng hoàn tác không nhả được (Kho lỗi): phải đưa vào hàng đợi nhả. */
  readonly orphans: string[];
  /** Kho báo thiếu tồn khả dụng. */
  readonly short: boolean;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'lỗi không rõ';
}

/**
 * Chia nhu cầu của một dòng vật tư vào các kho đang có hàng, kho nhiều hàng nhất trước. Trả `undefined` khi tổng tồn
 * từng kho không đủ (Kho vừa đổi giữa hai lần đọc, hoặc đọc theo kho thất bại).
 */
function pickWarehouses(
  materialCode: string,
  quantity: number,
  stock: readonly { warehouseCode: string; available: number }[],
): { materialCode: string; warehouseCode: string; quantityReserved: number }[] | undefined {
  let remaining = Math.round(quantity * 1000) / 1000;
  const items: { materialCode: string; warehouseCode: string; quantityReserved: number }[] = [];
  for (const row of [...stock].sort((a, b) => b.available - a.available)) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, Math.floor(row.available * 1000) / 1000);
    if (take <= 0) continue;
    items.push({ materialCode, warehouseCode: row.warehouseCode, quantityReserved: take });
    remaining = Math.round((remaining - take) * 1000) / 1000;
  }
  return remaining > 0 ? undefined : items;
}

/** Quy trình chạy hồ sơ RCSI: định nghĩa, khởi tạo, xử lý từng bước, uỷ quyền, đầu việc, vật tư. */
/** Nội dung trao đổi: bắt buộc, tối đa 4000 ký tự; trả về bản đã cắt khoảng trắng hai đầu. */
const DECISION_ACTOR_UNKNOWN_MESSAGE = 'Tài khoản đã khoá hoặc không xác định được trong tổ chức.';

function requireDecisionSource(input: ProcedureDecisionOptionsRequest | undefined): ProcedureDecisionOptionsRequest {
  const actorUserId = typeof input?.actorUserId === 'string' ? input.actorUserId.trim() : '';
  const sourceId = typeof input?.sourceId === 'string' ? input.sourceId.trim() : '';
  if (!input || !actorUserId || !sourceId || typeof input.sourceType !== 'string') {
    throw new ProcedureEngineError('validation', 'Cần actorUserId, sourceType và sourceId.');
  }
  return { actorUserId, sourceType: input.sourceType, sourceId };
}

function requireCommentBody(value: string | undefined): string {
  const body = value?.trim();
  if (!body) {
    throw new ProcedureEngineError('validation', 'Nội dung trao đổi không được để trống.');
  }
  if (body.length > 4000) {
    throw new ProcedureEngineError('validation', 'Nội dung trao đổi tối đa 4000 ký tự.');
  }
  return body;
}

export class ProcedureEngineApplication {
  private readonly logger = new Logger(ProcedureEngineApplication.name);

  constructor(
    private readonly store: ProcedureStore,
    private readonly clock: ProcedureClock,
    private readonly ids: ProcedureIdGenerator,
    /** Absent in deployments without the Inventory module; publishing a
     *  definition that sources Role E tasks from Inventory then fails loudly. */
    private readonly inventoryTasks?: InventoryTaskTemplateResolver,
    /** Absent in deployments without object storage; evidence is then not enforced. */
    private readonly attachments?: SubtaskEvidenceCounter,
    /**
     * Chuỗi quản lý từ Core. Vắng mặt thì mọi "quản lý trực tiếp của người khởi
     * tạo" rơi về người dự phòng của quy trình.
     */
    private readonly directManagers?: DirectManagerResolver,
    /**
     * Ngữ cảnh tổ chức của người khởi tạo, để tự hoàn thành bước S cho đơn HRM.
     * Vắng mặt thì chỉ khớp được phân công S theo đúng người dùng.
     */
    private readonly initiatorActors?: InitiatorActorResolver,
    /**
     * Hỏi module nguồn (HRM) trước khi huỷ hiệu lực. Vắng mặt thì hồ sơ đến từ
     * module khác KHÔNG được huỷ — không ai xác nhận được bên kia hoàn tác nổi.
     */
    private readonly reversalGuard?: InstanceReversalGuard,
    /**
     * Hỏi Tài chính lúc công bố quy trình có bước Tài chính. Vắng mặt thì quy trình
     * có bước Tài chính KHÔNG công bố được — không ai xác nhận Tài chính nhận phiếu.
     */
    private readonly financeIntegration?: FinanceIntegrationResolver,
    /**
     * Cài đặt "Công việc gắn quy trình" của tenant, đọc từ Workspace. Vắng mặt (test, InMemory) thì dùng mặc định
     * == hành vi cũ. Gọi NGOÀI `store.transaction`.
     */
    private readonly workspaceLinkSettings?: WorkspaceLinkSettingsReader,
    /**
     * Hạn mức theo gói (số quy trình, số hồ sơ mỗi tháng), hỏi Platform TRƯỚC khi tạo mới. Vắng mặt (test, InMemory)
     * thì không chặn gì == hành vi cũ. Gọi NGOÀI `store.transaction`.
     */
    private readonly tenantLimits?: TenantLimitsGate,
  ) {}

  /** Cài đặt gần nhất đọc được của từng tenant, cho chỗ đồng bộ chỉ cần gợi ý giao diện (`withAuthorization`). */
  private readonly lastLinkSettings = new Map<string, ProcedureEngineSettings>();

  /** Cài đặt engine* hiệu lực của tenant; không bao giờ ném lỗi, lỗi thì mặc định. */
  async getProcedureLinkSettings(tenantId: string): Promise<ProcedureEngineSettings> {
    if (!this.workspaceLinkSettings) return DEFAULT_PROCEDURE_ENGINE_SETTINGS;
    try {
      const settings = normalizeProcedureEngineSettings(await this.workspaceLinkSettings.get(tenantId));
      this.lastLinkSettings.set(tenantId, settings);
      return settings;
    } catch {
      return DEFAULT_PROCEDURE_ENGINE_SETTINGS;
    }
  }

  /** Danh mục ngoại lệ duyệt hiện hành của tenant (rỗng khi chưa cấu hình). */
  private async readApprovalExceptionCatalog(tenantId: string): Promise<ProcedureApprovalExceptionCatalog> {
    const stored = (await this.store.listSettings(tenantId)).find((entry) => entry.key === 'approval.exceptions');
    return stored
      ? normalizeProcedureSetting('approval.exceptions', stored.value)
      : PROCEDURE_SETTINGS_DEFAULTS['approval.exceptions'];
  }

  /**
   * Chặn xoá hoặc tắt ngoại lệ đang được quy trình dùng, nêu tên quy trình. Chặn ở server chứ không chỉ ẩn nút:
   * bản đã công bố giữ bản chụp riêng, nhưng bản nháp và việc công bố lại vẫn trỏ vào danh mục.
   */
  private async requireExceptionsNotInUse(
    tenantId: string,
    next: ProcedureApprovalExceptionCatalog,
  ): Promise<void> {
    const stored = (await this.store.listSettings(tenantId)).find((entry) => entry.key === 'approval.exceptions');
    const current = normalizeProcedureSetting('approval.exceptions', stored?.value);
    const blocked = findBlockedApprovalExceptionChanges((await this.store.read(tenantId)).definitions, next, current);
    const first = blocked[0];
    if (!first) return;
    throw new ProcedureEngineError(
      'conflict',
      `Không xoá hoặc tắt được ngoại lệ “${first.exceptionName}”: đang được quy trình ${first.definitionNames
        .slice(0, 5)
        .map((name) => `“${name}”`)
        .join(', ')} sử dụng. Hãy gỡ ngoại lệ khỏi các quy trình đó trước.`,
    );
  }

  /**
   * Đọc cả cấu hình module. Khoá chưa có dòng trả về mặc định với `version: 0`,
   * nên client vẫn gửi lại được `expectedVersion` ở lần ghi đầu tiên.
   */
  async getSettings(actor: ProcedureActor): Promise<ProcedureSettingsSnapshot> {
    const stored = new Map(
      (await this.store.listSettings(actor.tenantId)).map((entry) => [entry.key, entry]),
    );
    const snapshot = {} as Record<string, ProcedureSettingsEntry<unknown>>;
    for (const key of PROCEDURE_SETTINGS_KEYS) {
      const entry = stored.get(key);
      snapshot[key] = entry
        ? { ...entry, value: normalizeProcedureSetting(key, entry.value) }
        : {
            key,
            value: PROCEDURE_SETTINGS_DEFAULTS[key],
            version: 0,
            updatedAt: new Date(0).toISOString(),
          };
    }
    return snapshot as ProcedureSettingsSnapshot;
  }

  /**
   * Ghi cấu hình.
   *
   * Gác bằng `canDesign` chứ không bằng quyền suy từ method+path như hai module
   * kia: ProcedureAccessGuard chỉ quyết định một lần `module.access` cho cả
   * module, nên tầng application là chỗ duy nhất phân biệt được người thiết kế
   * quy trình với người chỉ thực thi.
   */
  async updateSetting(
    actor: ProcedureActor,
    key: ProcedureSettingsKey,
    input: UpdateProcedureSettingsRequest<unknown>,
  ): Promise<ProcedureSettingsEntry<unknown>> {
    if (!actor.canDesign) {
      throw new ProcedureEngineError('forbidden', 'Bạn không có quyền sửa cấu hình module.');
    }
    if (!isProcedureSettingsKey(key)) {
      throw new ProcedureEngineError('validation', `Khoá cấu hình ${key} không hợp lệ.`);
    }

    // Chuẩn hoá trước khi ghi: bảng là khoá–giá trị nên đây là chỗ duy nhất ngăn
    // một payload lạ nằm nguyên trạng trong database.
    const value = normalizeProcedureSetting(key, input?.value);
    if (key === 'approval.exceptions') {
      await this.requireExceptionsNotInUse(actor.tenantId, value as ProcedureApprovalExceptionCatalog);
    }
    // version 0 nghĩa là "lúc đọc chưa có dòng nào". Vẫn phải gửi xuống SQL chứ
    // không được bỏ qua: không dòng nào mang version 0, nên mệnh đề WHERE sẽ
    // chặn đúng trường hợp hai admin cùng đọc "chưa có" rồi cùng ghi. Chỉ khi
    // client không gửi gì mới là cố ý ghi đè bất chấp.
    const raw = input?.expectedVersion;
    const expected = Number.isInteger(raw) && Number(raw) >= 0 ? Number(raw) : undefined;
    const saved = await this.store.putSetting(
      actor.tenantId,
      key,
      value,
      actor.userId,
      expected,
    );
    if (!saved) {
      throw new ProcedureEngineError(
        'conflict',
        `Cấu hình ${key} đã được người khác sửa; tải lại rồi lưu lại.`,
      );
    }
    return { ...saved, value: normalizeProcedureSetting(key, saved.value) };
  }

  async exportInstances(
    actor: ProcedureActor,
    input: ExportProcedureInstancesRequest,
  ): Promise<ProcedureInstanceExportRow[]> {
    if (actor.canExportInstances !== true) {
      throw new ProcedureEngineError('forbidden', 'Bạn không có quyền xuất danh sách hồ sơ.');
    }
    if (!Array.isArray(input?.instanceIds) || input.instanceIds.some(
      (id) => typeof id !== 'string' || !id.trim(),
    )) {
      throw new ProcedureEngineError('validation', 'Danh sách hồ sơ cần xuất không hợp lệ.');
    }
    if (input.instanceIds.length === 0) return [];

    const ids = new Set(input.instanceIds);
    const { instances } = await this.store.read(actor.tenantId);
    const visible = new Map(instances
      .filter((instance) => ids.has(instance.id) && canViewProcedureInstance(instance, actor))
      .map((instance) => [instance.id, instance]));
    return [...ids].flatMap((id) => {
      const instance = visible.get(id);
      if (!instance) return [];
      const { code, title, definitionName, status, startedAt } = instance;
      return [{ code, title, definitionName, status, startedAt }];
    });
  }

  async getWorkspace(actor: ProcedureActor): Promise<ProcedureWorkspace> {
    const state = await this.store.read(actor.tenantId);

    // A participant sees every work order they are named in — at any step, not
    // only the current one — so an approver at step 4 can watch it approach while
    // it sits at step 2. Origin does not matter: manual and maintenance-generated
    // work orders appear in the same list.
    // Làm nóng cài đặt gắn công việc để cờ `canDelete` của hồ sơ gắn Workspace theo đúng cài đặt (chỉ gợi ý UI).
    if (state.instances.some((instance) => isWorkspaceLinkedInstance(instance))) {
      await this.getProcedureLinkSettings(actor.tenantId);
    }
    const instancesById = new Map(state.instances.map((instance) => [instance.id, instance]));
    const visibleInstances = [...state.instances]
      // Người tham gia, cộng hồ sơ thuộc phạm vi xem theo nhánh (chỉ xem: không có thao tác nào vì không giữ vai).
      .filter((instance) => canViewProcedureInstance(instance, actor))
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
      .map((instance) => withLinkedInstanceAccess(this.withAuthorization(instance, actor), instancesById, actor));

    return {
      tenantId: actor.tenantId,
      actor: { id: actor.userId, name: actor.displayName },
      permissions: {
        canManageDefinitions: actor.canDesign,
        canDeleteDefinitions: actor.canDesign && actor.canDeleteDefinitions === true,
        canPublishDefinitions: actor.canPublish,
        canCreateInstances: actor.canCreateInstances,
        canExportInstances: actor.canExportInstances === true,
        canReadAllInstances: actor.canReadAllInstances === true,
        canReverseInstances: actor.canReverseInstances === true,
        canDeleteInstances: actor.canDeleteInstances === true,
        canReadSensitive: actor.canReadSensitive === true,
        canOverrideActions: actor.isOverride,
      },
      // The process matrix is a design artefact: participants execute work orders
      // but can still select published definitions to initiate or link work orders.
      // Định nghĩa do phân hệ khác quản lý (luồng duyệt của Kinh doanh...) không hiện ở đây: chỉ hồ sơ của chúng hiện.
      definitions: actor.canDesign || actor.canPublish
        ? state.definitions
            .filter((d) => !d.deletedAt && !d.managedBy)
            .sort((left, right) => left.name.localeCompare(right.name, 'vi'))
        : state.definitions
            .filter((d) => d.status === 'published' && !d.deletedAt && !d.managedBy)
            .sort((left, right) => left.name.localeCompare(right.name, 'vi')),
      instances: visibleInstances,
    };
  }

  /**
   * Quy trình đã công bố mà `actor` khởi tạo được, cùng điều kiện như `startInstanceDetailed` khi tự nộp: có quyền
   * tạo hồ sơ, và giữ vai S ở một bước (kể cả "Toàn bộ nhân viên") hoặc có quyền override.
   */
  async listStartableDefinitions(actor: ProcedureActor): Promise<ProcedureStartableDefinition[]> {
    if (!actor.canCreateInstances) return [];
    const state = await this.store.read(actor.tenantId);
    return state.definitions
      .filter((definition) => definition.status === 'published' && !definition.deletedAt && !definition.managedBy)
      .filter(
        (definition) =>
          actor.isOverride ||
          definition.steps.some((step) =>
            step.assignments.some((assignment) => canStartWithAssignment(assignment, actor)),
          ),
      )
      .sort((left, right) => left.name.localeCompare(right.name, 'vi'))
      .map((definition) => ({
        id: definition.id,
        code: definition.code,
        name: definition.name,
        description: definition.description ?? null,
        category: definition.category ?? null,
      }));
  }

  /**
   * Dựng một hồ sơ mới từ định nghĩa, ngay bên trong transaction đang mở.
   *
   * Tách ra để bước nối tiếp tự động dùng lại đúng logic khởi tạo — chép tay
   * lần hai là cách chắc chắn để hai đường đi lệch nhau sau vài lần sửa.
   */
  private buildInstance(
    definition: ProcedureDefinition,
    now: string,
    options: {
      title: string;
      initiatedBy: string;
      initiatedByName: string;
      sourceType?: ProcedureInstanceSourceType;
      sourceId?: string;
      sourceSummary?: ProcedureSourceSummary | null;
      assetCode?: string;
      startDueAt?: string;
      endDueAt?: string;
      isHourlyScheduling?: boolean;
      managerId?: string;
      managerName?: string;
      observerIds?: string[];
      observerNames?: string[];
      initiatorPositionId?: string;
      processAttributeValues?: Record<string, ProcedureAttributeValueRecord>;
      managers?: ProcedureManagerContext;
      idempotencyKey: string;
    },
  ): ProcedureInstance {
    const instanceId = this.ids.next();
    // Mọi bước sinh ra ở trạng thái chờ; bước đầu theo LUỒNG (không phải phần tử
    // đầu mảng) được kích hoạt ngay dưới đây, cùng một đường với lúc đi tiếp.
    const steps: ProcedureInstanceStep[] = definition.steps.map((step) => ({
      id: this.ids.next(),
      definitionStepId: step.id,
      key: step.key,
      order: step.order,
      name: step.name,
      status: 'pending',
      currentRoleStage: runtimeStages(step.assignments)[0] ?? null,
      assignments: structuredClone(step.assignments),
      linkedDefinitionId: step.linkedDefinitionId,
      ...(step.linkedDefinitionId && step.linkedOptions ? { linkedOptions: structuredClone(step.linkedOptions) } : {}),
      slaHours: step.slaHours,
      materials: step.materials?.map((item) => ({ ...item })),
      attributes: step.attributes?.map((item) => structuredClone(item)),
      ...(step.integration ? { integration: structuredClone(step.integration) } : {}),
      ...(step.approvalMode ? { approvalMode: step.approvalMode } : {}),
      // Chụp cấu hình ngoại lệ (bản chụp lúc công bố): sửa danh mục về sau không đổi hồ sơ đang chạy.
      ...(step.exceptionApproval?.enabled ? { exceptionApproval: structuredClone(step.exceptionApproval) } : {}),
    }));

    const instance: ProcedureInstance = {
      id: instanceId,
      code: this.createInstanceCode(now, instanceId),
      title: options.title,
      definitionId: definition.id,
      definitionCode: definition.code,
      definitionName: definition.name,
      definitionVersion: definition.versionNumber,
      status: 'running',
      initiatedBy: options.initiatedBy,
      initiatorPositionId: options.initiatorPositionId,
      // Chụp luật rẽ nhánh cùng lúc với các bước: sửa hay công bố lại quy trình
      // sau đó không được đổi đường đi của hồ sơ đã mở.
      flow: {
        attributes: (definition.attributes ?? []).map((item) => structuredClone(item)),
        gateways: (definition.gateways ?? []).map((item) => structuredClone(item)),
      },
      attributeValues: options.processAttributeValues,
      path: [],
      decisions: [],
      sourceType: options.sourceType ?? 'manual',
      sourceId: options.sourceId,
      ...(options.sourceSummary ? { sourceSummary: options.sourceSummary } : {}),
      assetCode: options.assetCode,
      startDueAt: options.startDueAt,
      endDueAt: options.endDueAt,
      isHourlyScheduling: options.isHourlyScheduling,
      managerId: options.managerId,
      managerName: options.managerName,
      observerIds: options.observerIds,
      observerNames: options.observerNames,
      startedAt: now,
      steps,
      activity: [
        {
          id: this.ids.next(),
          action: 'start',
          actorId: options.initiatedBy,
          actorName: options.initiatedByName,
          summary: `Khởi tạo quy trình “${definition.name}”.`,
          createdAt: now,
          idempotencyKey: options.idempotencyKey,
        },
      ],
    };

    const first = firstInstanceStep(instance);
    if (first) activateStep(instance, first, this.flowContext(now, options.managers));
    recomputeProgress(instance);
    return instance;
  }

  private flowContext(now: string, managers?: ProcedureManagerContext): ProcedureFlowContext {
    return {
      now,
      nextId: () => this.ids.next(),
      managers,
      onStepStarted: (step) => this.startStepClock(step, now),
      onStepExempted: (instance, step, exemptions) => {
        // Chỉ ghi nhật ký; không giao việc, không phát thông báo cho người bị bỏ pha.
        for (const exemption of exemptions) {
          instance.activity.unshift({
            id: this.ids.next(),
            action: 'comment',
            actorId: PROCEDURE_SYSTEM_ACTOR_ID,
            actorName: 'Hệ thống',
            summary: `${describeExemption(exemption)}.`,
            createdAt: now,
            stepInstanceId: step.id,
            idempotencyKey: `exemption:${step.id}:${exemption.assignmentId}:${now}`,
          });
        }
      },
      onStepAutoCompleted: (instance, step, decision) => {
        if (decision) this.recordGatewayDecision(instance, step, decision, now);
      },
    };
  }

  /** Dòng nhật ký hệ thống cho một lần rẽ nhánh. */
  private recordGatewayDecision(
    instance: ProcedureInstance,
    step: ProcedureInstanceStep,
    decision: ProcedureGatewayDecision,
    now: string,
  ): void {
    instance.activity.unshift({
      id: this.ids.next(),
      action: 'comment',
      actorId: PROCEDURE_SYSTEM_ACTOR_ID,
      actorName: 'Hệ thống',
      summary: `Rẽ nhánh “${decision.gatewayName}”: đi nhánh “${decision.chosenBranchLabel}”${
        decision.usedDefault ? ' (mặc định — không nhánh nào khớp điều kiện)' : ''
      }.`,
      createdAt: now,
      stepInstanceId: step.id,
      idempotencyKey: `decision:${decision.id}`,
    });
  }

  /**
   * Hỏi Core chuỗi quản lý của người khởi tạo — NGOÀI transaction, cùng lý do
   * với kiểm tồn: đây là lời gọi mạng.
   *
   * Chỉ hỏi khi hồ sơ thật sự có người duyệt động. Core lỗi thì báo lỗi rõ
   * ràng thay vì âm thầm rơi về người dự phòng — dự phòng dành cho "không có
   * quản lý", không phải cho "không hỏi được".
   */
  private async loadManagers(
    tenantId: string,
    initiatedBy: string,
    initiatorPositionId: string | undefined,
    hasDynamicAssignments: boolean,
  ): Promise<{ managers?: ProcedureManagerContext; initiatorPositionId?: string }> {
    if (!hasDynamicAssignments) return { initiatorPositionId };
    // Hồ sơ do hệ thống mở không có quản lý trực tiếp: đi thẳng người dự phòng.
    if (!this.directManagers || initiatedBy === PROCEDURE_SYSTEM_ACTOR_ID) {
      return { managers: { chain: [] }, initiatorPositionId };
    }
    try {
      const result = await this.directManagers.chain(tenantId, initiatedBy, initiatorPositionId);
      return {
        managers: { chain: result.chain },
        initiatorPositionId: result.initiatorPositionId ?? initiatorPositionId,
      };
    } catch (error) {
      throw new ProcedureEngineError(
        'conflict',
        `Không tra được quản lý trực tiếp từ Sơ đồ tổ chức: ${
          error instanceof Error ? error.message : 'lỗi không rõ'
        }`,
      );
    }
  }

  /**
   * Nạp đầu việc của vai E theo THIẾT BỊ CỦA HỒ SƠ, không theo thiết bị đóng
   * băng lúc công bố.
   *
   * Định nghĩa vẫn giữ nguyên bản đóng băng — đó là hợp đồng của phiên bản đã
   * công bố. Chỉ BẢN SAO trong hồ sơ được thay, nên một quy trình bảo trì dùng
   * chung cho nhiều máy sẽ nạp đúng đầu việc của máy đang làm.
   *
   * Kho hỏng thì giữ nguyên bản đóng băng: thà chạy theo danh sách cũ còn hơn mở
   * work order rỗng đầu việc.
   */
  private applyAssetTaskTemplate(
    instance: ProcedureInstance,
    template: readonly Record<string, unknown>[] | null | undefined,
  ): void {
    const assetCode = instance.assetCode?.trim();
    if (!assetCode || !template?.length) return;

    const resolvedAt = this.clock.now().toISOString();
    for (const step of instance.steps) {
      for (const assignment of step.assignments) {
        if (assignment.role !== 'E' || assignment.eTaskSource !== 'inventory_asset') continue;
        assignment.eTaskConfig = { ...assignment.eTaskConfig, assetCode, taskTemplate: template, resolvedAt };
      }
    }
  }

  /**
   * Bước vừa hoàn tất có gắn quy trình nối tiếp thì mở hồ sơ cho quy trình đó.
   *
   * Chỉ mở khi quy trình nối tiếp đã công bố; nếu nó còn nháp hoặc đã bị gỡ thì
   * ghi một dòng vào nhật ký thay vì làm hỏng bước đang chạy — hồ sơ cha không
   * nên chết chỉ vì một liên kết cấu hình sai.
   *
   * `linkedOptions` của bước quyết định người khởi tạo hồ sơ con ("Hệ thống" như trước, hoặc người khởi tạo hồ sơ cha
   * kèm chức danh và chuỗi quản lý `managers` đã nạp trước transaction) và thuộc tính chép từ hồ sơ cha. Mỗi bước chỉ
   * mở MỘT hồ sơ con (khoá `linked:<cha>:<bước>`): bước bị trả lại rồi xong lần nữa thì giữ hồ sơ con cũ.
   */
  private startLinkedProcedure(
    state: ProcedureTenantState,
    parent: ProcedureInstance,
    step: ProcedureInstanceStep,
    now: string,
    managers?: ProcedureManagerContext,
  ): void {
    if (!step.linkedDefinitionId) return;

    const key = `linked:${parent.id}:${step.id}`;
    const systemNote = (summary: string, suffix: string) =>
      parent.activity.unshift({
        id: this.ids.next(),
        action: 'comment',
        actorId: PROCEDURE_SYSTEM_ACTOR_ID,
        actorName: 'Hệ thống',
        summary,
        createdAt: now,
        stepInstanceId: step.id,
        idempotencyKey: `${key}:${suffix}`,
      });

    const existingId = state.idempotency[key];
    if (existingId) {
      // Bước đã mở hồ sơ con từ lần trước (hồ sơ cha bị trả lại rồi đi lại): giữ hồ sơ con, không mở cái thứ hai.
      const existing = state.instances.find((candidate) => candidate.id === existingId);
      if (existing) {
        systemNote(
          `Bước “${step.name}” xong lần nữa; đã có hồ sơ nối tiếp ${existing.code} nên không mở hồ sơ mới.`,
          `again:${this.ids.next()}`,
        );
      }
      return;
    }

    const linked = state.definitions.find(
      (candidate: ProcedureDefinition) => candidate.id === step.linkedDefinitionId,
    );
    const summary = !linked
      ? 'Quy trình nối tiếp không còn tồn tại nên không mở được hồ sơ tiếp theo.'
      : linked.status !== 'published'
        ? `Quy trình nối tiếp “${linked.name}” chưa công bố nên chưa mở hồ sơ tiếp theo.`
        : '';

    if (!linked || summary) {
      systemNote(summary, 'skipped');
      return;
    }

    const options = effectiveLinkedOptions(step.linkedOptions);
    const inherit = options.initiator === 'parent_initiator' && parent.initiatedBy !== PROCEDURE_SYSTEM_ACTOR_ID;
    const initiatorName = inherit
      ? (parent.activity.find((entry) => entry.action === 'start' && entry.actorId === parent.initiatedBy)?.actorName ??
        parent.activity.find((entry) => entry.action === 'start')?.actorName ??
        'Người khởi tạo')
      : 'Hệ thống';
    const attributes = buildLinkedAttributeValues(parent, linked, step.linkedOptions);

    const child = this.buildInstance(linked, now, {
      title: `${linked.name} — nối tiếp ${parent.code}`,
      initiatedBy: inherit ? parent.initiatedBy : PROCEDURE_SYSTEM_ACTOR_ID,
      initiatedByName: initiatorName,
      sourceType: PROCEDURE_LINKED_SOURCE_TYPE,
      sourceId: parent.id,
      ...(inherit && parent.initiatorPositionId ? { initiatorPositionId: parent.initiatorPositionId } : {}),
      ...(inherit && managers ? { managers } : {}),
      ...(Object.keys(attributes.values).length ? { processAttributeValues: attributes.values } : {}),
      idempotencyKey: key,
    });
    child.linkedFrom = {
      instanceId: parent.id,
      code: parent.code,
      definitionName: parent.definitionName,
      stepName: step.name,
    };
    child.activity.unshift({
      id: this.ids.next(),
      action: 'comment',
      actorId: PROCEDURE_SYSTEM_ACTOR_ID,
      actorName: 'Hệ thống',
      summary: `Nối tiếp từ ${parent.code} – bước “${step.name}”.${
        attributes.copied.length ? ` Đã chép ${attributes.copied.length} thuộc tính: ${attributes.copied.join(', ')}.` : ''
      }`,
      createdAt: now,
      idempotencyKey: `${key}:from`,
    });
    state.instances.push(child);
    state.idempotency[key] = child.id;
    parent.linkedChildren = [
      ...(parent.linkedChildren ?? []),
      { instanceId: child.id, code: child.code, definitionName: linked.name, stepName: step.name },
    ];

    if (options.initiator === 'parent_initiator' && !inherit) {
      systemNote(
        `Hồ sơ ${parent.code} do Hệ thống khởi tạo nên hồ sơ nối tiếp ${child.code} cũng do Hệ thống khởi tạo.`,
        'system-initiator',
      );
    }
    const details = [
      ...(options.initiator === 'parent_initiator' || attributes.copied.length
        ? [`người khởi tạo: ${initiatorName}`, `chép ${attributes.copied.length} thuộc tính`]
        : []),
      ...(attributes.skipped.length ? [`bỏ qua: ${describeLinkedSkips(attributes.skipped)}`] : []),
    ];
    systemNote(
      `Bước “${step.name}” xong nên đã mở hồ sơ ${child.code} theo quy trình “${linked.name}”${
        details.length ? ` (${details.join('; ')})` : ''
      }.`,
      'opened',
    );
  }

  /**
   * Bắt đầu đếm SLA cho một bước. Gọi ở đúng những nơi gán `startedAt`, để một
   * thay đổi máy trạng thái sau này không thể quên mất đồng hồ.
   */
  private startStepClock(step: ProcedureInstanceStep, now: string): void {
    step.slaDueAt = computeSlaDueAt(step.slaHours, now);
  }

  private stopStepClock(step: ProcedureInstanceStep): void {
    step.slaDueAt = undefined;
  }

  async createDefinition(
    actor: ProcedureActor,
    input: CreateProcedureDefinitionRequest,
    managedBy?: ProcedureManagedBy,
  ): Promise<ProcedureDefinition> {
    this.requireDesigner(actor);
    validateDefinitionDraft(input);
    // Chỉ tạo MỚI mới tính vào `procedure_definitions` (sửa, công bố, mở lại bản nháp, lưu trữ không chiếm thêm suất).
    // Định nghĩa do phân hệ khác quản lý không tính: người dùng không tự tạo ra chúng.
    if (!managedBy) await this.tenantLimits?.assertWithinLimit(actor.tenantId, 'procedure_definitions');
    return this.store.transaction(actor.tenantId, (state) => {
      const code = input.code.trim().toUpperCase();
      const taken = state.definitions.find((definition) => definition.code === code);
      if (taken) {
        throw new ProcedureEngineError(
          'conflict',
          taken.deletedAt
            ? `Mã quy trình “${code}” thuộc một quy trình đã xoá (vẫn giữ cho hồ sơ cũ); hãy dùng mã khác.`
            : `Mã quy trình “${code}” đã tồn tại.`,
        );
      }
      const now = this.clock.now().toISOString();
      const definition: ProcedureDefinition = {
        id: this.ids.next(),
        code,
        name: input.name.trim(),
        description: input.description?.trim() || undefined,
        kind: input.kind,
        category: input.category?.trim() || undefined,
        status: 'draft',
        versionNumber: 0,
        steps: [...input.steps]
          .sort((left, right) => left.order - right.order)
          .map((step) => ({
            id: this.ids.next(),
            key: step.key.trim().toUpperCase(),
            order: step.order,
            name: step.name.trim(),
            description: step.description?.trim() || undefined,
            linkedDefinitionId: step.linkedDefinitionId,
            ...linkedOptionsField(step.linkedOptions, step.linkedDefinitionId),
            slaHours: step.slaHours,
            materials: step.materials?.map((item) => ({ ...item })),
            attributes: normalizeAttributeDefinitions(step.attributes, () => this.ids.next()),
            ...(step.integration ? { integration: structuredClone(step.integration) } : {}),
            ...(step.approvalMode ? { approvalMode: step.approvalMode } : {}),
            ...exceptionApprovalField(step.exceptionApproval),
            assignments: step.assignments.map((assignment) => ({
              id: this.ids.next(),
              ...assignment,
              subjectId: assignment.subjectId.trim(),
              subjectLabel: assignment.subjectLabel?.trim() || undefined,
            })),
          })),
        attributes: undefined,
        ...(managedBy ? { managedBy: { ...managedBy } } : {}),
        createdAt: now,
        updatedAt: now,
      };
      const bulkActions = normalizeBulkActions(input.bulkActions);
      if (bulkActions) definition.bulkActions = bulkActions;
      definition.attributes = normalizeAttributeDefinitions(
        input.attributes,
        () => this.ids.next(),
        new Set(definition.steps.map((step) => step.key)),
      );
      assertLinkedAttributeSources(definition.steps, definition.attributes);
      // Bước vừa có id, nên đổi tham chiếu bằng mã bước trong gateway sang id.
      definition.gateways = this.normalizeGateways(input.gateways, definition);
      normalizeStepIntegrations(definition.steps);
      state.definitions.push(definition);
      return definition;
    });
  }

  /** Runs the same domain validation used by create without mutating state. */
  validateDefinitionImport(input: CreateProcedureDefinitionRequest): void {
    validateDefinitionDraft(input);
  }

  /**
   * Ghi đè nội dung một bản nháp. Chỉ bản nháp mới sửa được: bản đã công bố là
   * hợp đồng của các hồ sơ đang chạy, sửa nó sẽ đổi luật giữa chừng.
   */
  /**
   * Đổi nhóm quy trình — chạy được cả khi quy trình ĐÃ CÔNG BỐ.
   *
   * Tách hẳn khỏi `updateDefinition` chứ không nới điều kiện ở đó: đường sửa
   * chung mang theo `steps`, mà nhận `steps` trên bản đã công bố là mở lối sửa
   * lén luật thực thi của những hồ sơ đang chạy. Ở đây chỉ có đúng một trường
   * đi qua, nên không có gì để lén.
   *
   * Nhóm chỉ dùng để phân loại và lọc, không tham gia quyết định ai được làm gì,
   * nên đổi nó không làm hồ sơ đang chạy đổi hành vi. Bắt đưa cả quy trình về
   * nháp rồi công bố lại chỉ để xếp lại một cái nhãn là quá đắt — trong lúc còn
   * nháp thì không mở được hồ sơ mới.
   */
  async setDefinitionCategory(
    actor: ProcedureActor,
    definitionId: string,
    category: string | undefined,
  ): Promise<ProcedureDefinition> {
    this.requireDesigner(actor);
    const value = category?.trim() || undefined;
    return this.store.transaction(actor.tenantId, (state) => {
      const definition = this.requireDefinition(state.definitions, definitionId);
      this.assertNotManaged(definition);
      definition.category = value;
      return definition;
    });
  }

  /**
   * Bật / tắt duyệt và không duyệt hàng loạt của quy trình — chạy được cả khi ĐÃ CÔNG BỐ, cùng lý do với đổi nhóm:
   * chỉ đổi cách người duyệt bấm (từng hồ sơ hay nhiều hồ sơ một lần), không đổi ai được làm gì hay luồng đi. Luật
   * từng hồ sơ (lượt, thông tin bắt buộc, vật tư…) vẫn kiểm đủ ở mỗi hồ sơ. Áp ngay cho cả hồ sơ đang chạy.
   */
  async setDefinitionBulkActions(
    actor: ProcedureActor,
    definitionId: string,
    value: ProcedureDefinitionBulkActions | null | undefined,
  ): Promise<ProcedureDefinition> {
    this.requireDesigner(actor);
    const bulkActions = normalizeBulkActions(value);
    return this.store.transaction(actor.tenantId, (state) => {
      const definition = this.requireDefinition(state.definitions, definitionId);
      this.assertNotManaged(definition);
      if (bulkActions) definition.bulkActions = bulkActions;
      else delete definition.bulkActions;
      definition.updatedAt = this.clock.now().toISOString();
      return definition;
    });
  }

  async updateDefinition(
    actor: ProcedureActor,
    definitionId: string,
    input: UpdateProcedureDefinitionRequest,
  ): Promise<ProcedureDefinition> {
    this.requireDesigner(actor);
    return this.store.transaction(actor.tenantId, (state) => {
      const definition = this.requireDefinition(state.definitions, definitionId);
      this.assertNotManaged(definition);
      if (definition.status !== 'draft') {
        throw new ProcedureEngineError(
          'conflict',
          'Chỉ bản nháp mới sửa được; hãy tạo phiên bản mới cho quy trình đã công bố.',
        );
      }
      const name = input.name?.trim() || definition.name;
      const kind = input.kind ?? definition.kind;
      validateDefinitionDraft({
        code: definition.code,
        name,
        description: input.description,
        kind,
        steps: input.steps,
        attributes: input.attributes,
        gateways: input.gateways,
      });

      definition.name = name;
      definition.description =
        input.description === undefined
          ? definition.description
          : input.description.trim() || undefined;
      definition.kind = kind;
      if (input.category !== undefined) {
        definition.category = input.category.trim() || undefined;
      }
      // Bỏ trống = giữ nguyên, như `attributes`/`gateways`: client cũ không biết trường này thì không làm mất nó.
      if (input.bulkActions !== undefined) {
        const bulkActions = normalizeBulkActions(input.bulkActions);
        if (bulkActions) definition.bulkActions = bulkActions;
        else delete definition.bulkActions;
      }
      // Giữ nguyên id của bước cũ theo mã bước: fixedRollbackStepId mà client
      // gửi lên trỏ tới id đang có, cấp id mới sẽ làm đứt tham chiếu quay-về.
      //
      // Xoá bước được cả khi còn hồ sơ đang chạy: hồ sơ giữ bản chụp bước và luồng
      // lúc khởi tạo, bản chiếu `step_instances.step_id` ghi NULL (migration 0012).
      const idByKey = new Map(definition.steps.map((step) => [step.key, step.id]));
      const keptKeys = new Set(input.steps.map((step) => step.key.trim().toUpperCase()));
      const removedStepIds = new Set(
        definition.steps.filter((step) => !keptKeys.has(step.key)).map((step) => step.id),
      );
      definition.steps = [...input.steps]
        .sort((left, right) => left.order - right.order)
        .map((step) => ({
          id: idByKey.get(step.key.trim().toUpperCase()) ?? this.ids.next(),
          key: step.key.trim().toUpperCase(),
          order: step.order,
          name: step.name.trim(),
          description: step.description?.trim() || undefined,
          linkedDefinitionId: step.linkedDefinitionId,
          ...linkedOptionsField(step.linkedOptions, step.linkedDefinitionId),
          slaHours: step.slaHours,
          materials: step.materials?.map((item) => ({ ...item })),
          attributes: normalizeAttributeDefinitions(step.attributes, () => this.ids.next()),
          ...(step.integration ? { integration: structuredClone(step.integration) } : {}),
          ...(step.approvalMode ? { approvalMode: step.approvalMode } : {}),
          ...exceptionApprovalField(step.exceptionApproval),
          assignments: step.assignments.map((assignment) => ({
            id: this.ids.next(),
            ...assignment,
            subjectId: assignment.subjectId.trim(),
            subjectLabel: assignment.subjectLabel?.trim() || undefined,
            // Bước quay về vừa bị xoá: gỡ tham chiếu, nếu không khoá ngoại
            // `raci_assignments.fixed_rollback_step_id` làm hỏng lần ghi.
            fixedRollbackStepId: removedStepIds.has(assignment.fixedRollbackStepId ?? '')
              ? undefined
              : assignment.fixedRollbackStepId,
          })),
        }));
      normalizeStepIntegrations(definition.steps);
      // Bỏ trống = giữ nguyên: client cũ không gửi hai trường này thì cũng không
      // được làm mất cấu hình rẽ nhánh mỗi lần sửa một ô RCSI.
      // Luôn chuẩn hoá lại (kể cả khi giữ nguyên) để bỏ mã bước nhập của bước vừa xoá.
      definition.attributes = normalizeAttributeDefinitions(
        input.attributes !== undefined ? input.attributes : definition.attributes,
        () => this.ids.next(),
        new Set(definition.steps.map((step) => step.key)),
      );
      assertLinkedAttributeSources(definition.steps, definition.attributes);
      if (input.gateways !== undefined) {
        definition.gateways = this.normalizeGateways(input.gateways, definition);
      } else if (definition.gateways?.length) {
        // Gỡ tham chiếu tới bước vừa bị xoá, để gateway không trỏ vào bước ma.
        const ids = new Set(definition.steps.map((step) => step.id));
        definition.gateways = definition.gateways.map((gateway) => ({
          ...gateway,
          branches: gateway.branches.map((branch) => ({
            ...branch,
            stepIds: branch.stepIds.filter((stepId) => ids.has(stepId)),
          })),
        }));
      }
      definition.updatedAt = this.clock.now().toISOString();
      return definition;
    });
  }

  /**
   * Mở một bản đã công bố trở lại trạng thái nháp để sửa.
   *
   * An toàn với các hồ sơ đang chạy: `startInstance` đã chụp lại các bước vào
   * step_instances, nên hồ sơ đã mở không đọc lại định nghĩa. Cái mất là không
   * mở được hồ sơ mới cho tới khi công bố lại.
   */
  async reviseDefinition(
    actor: ProcedureActor,
    definitionId: string,
  ): Promise<ProcedureDefinition> {
    this.requireDesigner(actor);
    return this.store.transaction(actor.tenantId, (state) => {
      const definition = this.requireDefinition(state.definitions, definitionId);
      this.assertNotManaged(definition);
      if (definition.status === 'draft') {
        throw new ProcedureEngineError('conflict', 'Quy trình này đã là bản nháp rồi.');
      }
      definition.status = 'draft';
      definition.updatedAt = this.clock.now().toISOString();
      return definition;
    });
  }

  async publishDefinition(
    actor: ProcedureActor,
    definitionId: string,
    options: { readonly allowManaged?: boolean } = {},
  ): Promise<ProcedureDefinition> {
    this.requirePublisher(actor);

    // Resolve Inventory task templates before opening the transaction: it is a
    // network call, and holding a DB transaction across it would keep locks for
    // the round trip and make failure recovery inside the transaction impossible.
    const draft = (await this.store.read(actor.tenantId)).definitions.find(
      (candidate) => candidate.id === definitionId,
    );
    if (!draft) {
      throw new ProcedureEngineError('not_found', 'Không tìm thấy quy trình.');
    }
    if (!options.allowManaged) this.assertNotManaged(draft);
    const resolvedTasks = await this.resolveInventoryTaskTemplates(actor.tenantId, draft);
    const resolvedMaterials = await this.resolveStepMaterials(actor.tenantId, draft);
    await this.requireFinanceCapabilities(actor.tenantId, draft);
    // Danh mục ngoại lệ đọc NGOÀI transaction, cùng lý do với Kho ở trên.
    const exceptionCatalog = await this.readApprovalExceptionCatalog(actor.tenantId);

    return this.store.transaction(actor.tenantId, (state) => {
      const definition = this.requireDefinition(
        state.definitions,
        definitionId,
      );
      validateDefinitionForPublish(definition, exceptionCatalog);
      const now = this.clock.now().toISOString();

      // Freeze the snapshot onto the assignments so runtime never re-reads Inventory.
      for (const step of definition.steps) {
        for (const assignment of step.assignments) {
          const resolved = resolvedTasks.get(assignment.id);
          if (resolved) {
            assignment.eTaskConfig = {
              ...assignment.eTaskConfig,
              taskTemplate: resolved,
              resolvedAt: now,
            };
          }
        }
      }

      // Đóng băng tên và đơn vị vật tư, cùng khuôn với taskTemplate ở trên.
      for (const step of definition.steps) {
        if (!step.materials?.length) continue;
        step.materials = step.materials.map((item) => {
          const resolved = resolvedMaterials.get(item.materialCode);
          return resolved
            ? { ...item, materialName: resolved.name, unit: resolved.unit }
            : item;
        });
      }

      // Chụp ngoại lệ (tên, vai, người) lúc công bố, cùng khuôn với tên vật tư ở trên.
      snapshotApprovalExceptions(definition.steps, exceptionCatalog);

      definition.status = 'published';
      definition.versionNumber += 1;
      definition.updatedAt = now;
      definition.publishedAt = now;
      return definition;
    });
  }

  /**
   * Quy trình có bước Tài chính chỉ công bố được khi Tài chính trả lời và nhận đúng
   * loại phiếu. Gọi mạng nên chạy NGOÀI transaction, cùng lý do với Kho ở trên.
   */
  private async requireFinanceCapabilities(tenantId: string, definition: ProcedureDefinition): Promise<void> {
    const kinds = [
      ...new Set(
        definition.steps
          .filter((step) => isFinanceStep(step))
          .map((step) => step.integration?.voucherKind as ProcedureFinanceVoucherKind),
      ),
    ];
    if (!kinds.length) return;
    if (!this.financeIntegration) {
      throw new ProcedureEngineError(
        'conflict',
        'Chưa cấu hình kết nối tới module Tài chính nên không công bố được quy trình có bước Tài chính.',
      );
    }
    let supported: readonly ProcedureFinanceVoucherKind[];
    let splitSupported = false;
    try {
      const capabilities = await this.financeIntegration.capabilities(tenantId);
      supported = capabilities.voucherKinds;
      splitSupported = capabilities.splitByProject === true;
    } catch (error) {
      if (error instanceof FinanceNotEntitledError) {
        throw new ProcedureEngineError(
          'conflict',
          'Phân hệ Tài chính chưa được cấp cho doanh nghiệp nên chưa công bố được quy trình có bước Tài chính. Hãy liên hệ quản trị để kích hoạt phân hệ Tài chính rồi thử lại sau.',
        );
      }
      throw new ProcedureEngineError(
        'conflict',
        'Module Tài chính không phản hồi nên chưa công bố được quy trình có bước Tài chính; thử lại sau.',
      );
    }
    const missing = kinds.filter((kind) => !supported.includes(kind));
    if (missing.length) {
      throw new ProcedureEngineError(
        'validation',
        `Module Tài chính chưa nhận ${missing.map((kind) => (kind === 'PAYMENT' ? 'phiếu chi' : 'phiếu thu')).join(', ')} từ quy trình.`,
      );
    }
    if (definitionSplitsByProject(definition) && !splitSupported) {
      throw new ProcedureEngineError(
        'conflict',
        'Phân hệ Tài chính chưa sẵn sàng tách phiếu theo dự án (cần cập nhật hệ thống và nâng cấp dữ liệu Tài chính). Tắt “Tách phiếu theo dự án” hoặc nhờ quản trị cập nhật rồi công bố lại.',
      );
    }
  }

  /**
   * Tài chính hỏi trước khi ghi sổ / trả hồ sơ: người này có đang phụ trách bước Tài
   * chính của hồ sơ không. Tính theo chức danh, đơn vị HIỆN TẠI của họ (đọc Core) cộng
   * uỷ quyền — đúng luật của mọi bước khác. Không đọc được sơ đồ tổ chức thì ném lỗi
   * để bên gọi từ chối thao tác (fail closed), không đoán.
   */
  async canActOnFinanceStepForService(
    tenantId: string,
    instanceId: string,
    stepInstanceId: string,
    input: ProcedureFinanceStepCanActRequest,
  ): Promise<ProcedureFinanceStepCanActResponse> {
    const userId = typeof input?.userId === 'string' ? input.userId.trim() : '';
    const activation = Number(input?.activation);
    if (!userId || !Number.isInteger(activation) || activation < 1) {
      throw new ProcedureEngineError('validation', 'Cần userId và activation (số nguyên dương).');
    }
    const instance = (await this.store.read(tenantId)).instances.find((candidate) => candidate.id === instanceId);
    if (!instance) throw new ProcedureEngineError('not_found', 'Không tìm thấy phiên quy trình.');
    const actor =
      (this.initiatorActors ? await this.initiatorActors.resolve(tenantId, userId) : null) ?? {
        tenantId,
        userId,
        membershipId: '',
        displayName: userId,
        canDesign: false,
        canPublish: false,
        canCreateInstances: false,
        isOverride: false,
        organizationUnitIds: [],
        positionIds: [],
      };
    return evaluateFinanceStepActor(instance, stepInstanceId, activation, actor);
  }

  /**
   * Tài chính hỏi TRƯỚC khi huỷ ghi sổ phiếu của bước Tài chính (chỉ đọc): hồ sơ có mở lại được về bước đó không (xem
   * `evaluateFinanceUnpost`). Không mở lại được thì Tài chính không đổi gì và báo lý do cho kế toán.
   */
  async checkFinanceUnpostForService(
    tenantId: string,
    instanceId: string,
    stepInstanceId: string,
    activation: number,
  ): Promise<ProcedureFinanceUnpostCheckResponse> {
    if (!Number.isInteger(activation) || activation < 1) {
      throw new ProcedureEngineError('validation', 'Cần activation (số nguyên dương).');
    }
    const instances = (await this.store.read(tenantId)).instances;
    const evaluation = evaluateFinanceUnpost(
      instances,
      instances.find((candidate) => candidate.id === instanceId),
      stepInstanceId,
      activation,
    );
    return evaluation.allowed ? { allowed: true } : { allowed: false, reason: evaluation.reason };
  }

  /** Ngừng nhận hồ sơ mới / lưu trữ bản nháp, nhưng giữ nguyên cấu hình và các hồ sơ đã khởi tạo. */
  async archiveDefinition(
    actor: ProcedureActor,
    definitionId: string,
  ): Promise<ProcedureDefinition> {
    this.requirePublisher(actor);
    return this.store.transaction(actor.tenantId, (state) => {
      const definition = this.requireDefinition(state.definitions, definitionId);
      this.assertNotManaged(definition);
      if (definition.status === 'archived') {
        throw new ProcedureEngineError(
          'conflict',
          'Quy trình này đã ở trạng thái lưu trữ rồi.',
        );
      }
      // Lưu trữ là ngừng hẳn quy trình: hồ sơ đang chạy mà mất quy trình thì
      // không ai sửa/tái kích hoạt được cấu hình của nó nữa.
      const running = state.instances.filter(
        (item) => item.definitionId === definitionId && item.status === 'running',
      );
      if (running.length) {
        throw new ProcedureEngineError(
          'conflict',
          `Không lưu trữ được: còn ${running.length} hồ sơ chưa hoàn thành (${running
            .slice(0, 5)
            .map((item) => item.code)
            .join(', ')}${running.length > 5 ? ', …' : ''}).`,
        );
      }
      definition.status = 'archived';
      definition.updatedAt = this.clock.now().toISOString();
      return definition;
    });
  }

  /** Maps assignment id → task list, for every Role E sourced from Inventory. */
  /**
   * Kiểm mọi mã vật tư khai trên các bước và lấy tên + đơn vị để đóng băng.
   *
   * Gọi trước khi mở transaction, cùng lý do với `resolveInventoryTaskTemplates`:
   * đây là lời gọi mạng, giữ transaction qua nó sẽ khoá bảng suốt vòng đi về.
   */

  /**
   * Kiểm tồn cho danh sách vật tư của một bước.
   *
   * **Phải gọi ngoài transaction** — đây là lời gọi mạng sang Kho, giữ transaction
   * qua nó sẽ khoá bảng suốt vòng đi về (cùng lý do với `resolveStepMaterials`).
   *
   * Kho hỏng thì ném lỗi chứ không âm thầm cho qua: bỏ qua phép kiểm nghĩa là để
   * người ta ra kho lấy đồ không có, tệ hơn là báo lỗi rõ ràng.
   */
  private async checkMaterials(
    tenantId: string,
    materials: readonly ProcedureStepMaterial[] | undefined,
    /**
     * Bước này đang tự giữ chỗ phần vật tư của nó (phiếu giữ chỗ do Quy trình tạo).
     *
     * Giữ chỗ làm tồn khả dụng giảm đúng bằng phần bước đã giữ, nên phải cộng lại, nếu không bước **bị chính phiếu
     * giữ chỗ của mình chặn**: giữ 4/5 rồi kiểm thấy còn 1 nên báo thiếu 3. Giữ chỗ là tất cả-hoặc-không cho cả
     * bước nên phần tự giữ đúng bằng `quantity` của từng dòng.
     */
    holdsOwnReservation = false,
  ): Promise<ProcedureStepMaterialCheck | undefined> {
    if (!materials?.length) return undefined;
    if (!this.inventoryTasks) {
      throw new ProcedureEngineError(
        'conflict',
        'Chưa cấu hình kết nối Kho để kiểm tồn vật tư.',
      );
    }

    const lines: ProcedureStepMaterialCheck['lines'][number][] = [];
    for (const item of materials) {
      let available: number;
      try {
        available = await this.inventoryTasks.readAvailability(tenantId, item.materialCode);
      } catch (error) {
        throw new ProcedureEngineError(
          'conflict',
          `Không tra được tồn kho của “${item.materialCode}”: ${
            error instanceof Error ? error.message : 'lỗi không rõ'
          }`,
        );
      }
      const effective = holdsOwnReservation ? available + item.quantity : available;
      lines.push({
        materialCode: item.materialCode,
        materialName: item.materialName,
        unit: item.unit,
        required: item.quantity,
        available: effective,
        short: Math.max(0, item.quantity - effective),
      });
    }

    return {
      state: lines.some((line) => line.short > 0) ? 'short' : 'ok',
      checkedAt: this.clock.now().toISOString(),
      lines,
    };
  }

  /** Thông báo cho một bước đang thiếu hàng, dùng chung cho mọi chỗ chặn. */
  private shortageMessage(check: ProcedureStepMaterialCheck, stepName: string): string {
    const missing = check.lines
      .filter((line) => line.short > 0)
      .map(
        (line) =>
          `${line.materialName ?? line.materialCode} thiếu ${line.short}${
            line.unit ? ' ' + line.unit : ''
          }`,
      )
      .join('; ');
    return `Bước “${stepName}” chưa đủ vật tư: ${missing}. Bổ sung hàng rồi bấm “Kiểm lại tồn kho”.`;
  }

  /**
   * Chạy lại phép kiểm tồn cho bước hiện tại và lưu kết quả — chính là nút fetch.
   *
   * Ai thấy được hồ sơ thì kiểm được: đây là thao tác chỉ đọc bên Kho, và người
   * đi mua hàng về thường không phải người giữ vai trò của bước.
   */
  /**
   * Xoá đơn (xoá mềm).
   *
   * Người giữ vai A ở bất kỳ bước nào của đơn (kể cả được uỷ quyền vai A) hoặc quản trị can thiệp hồ
   * sơ; chỉ đơn chưa hoàn thành — đơn đã hoàn thành dùng "Huỷ hiệu lực" để không lệch chứng từ đã phát
   * sinh. Đơn đang chạy được huỷ trước trong cùng transaction, nên HRM, Tài chính, việc ngoài dự án dọn
   * theo đúng luồng huỷ sẵn có; rồi đơn được đánh dấu `deletion` và biến mất khỏi mọi màn hình. Diff
   * trạng thái phát `procedure.instance.deleted` để Workspace xoá công việc liên kết.
   *
   * Không xoá dòng nào: lịch sử xử lý, tệp và lý do xoá vẫn nằm trong DB để tra cứu.
   */
  async deleteInstance(
    actor: ProcedureActor,
    instanceId: string,
    input?: DeleteProcedureInstanceRequest,
  ): Promise<void> {
    const snapshot = (await this.store.read(actor.tenantId)).instances;
    const target = snapshot.find((candidate) => candidate.id === instanceId);
    // Cài đặt chỉ áp cho hồ sơ gắn Workspace (đọc ngoài transaction).
    const linked = !!target && isWorkspaceLinkedInstance(target);
    const linkSettings = linked
      ? await this.getProcedureLinkSettings(actor.tenantId)
      : DEFAULT_PROCEDURE_ENGINE_SETTINGS;
    let reason = input?.reason?.trim() ?? '';
    const reasonOptional = linked && linkSettings.engineReasonRequired === 'optional';
    if (!reason && reasonOptional) reason = NO_REASON_GIVEN;
    if (!reasonOptional && reason.length < 3) {
      throw new ProcedureEngineError('validation', 'Cần ghi lý do xoá đơn (ít nhất 3 ký tự).');
    }
    if (reason.length > 1000) {
      throw new ProcedureEngineError('validation', 'Lý do xoá đơn tối đa 1000 ký tự.');
    }
    if (!target || !isProcedureParticipant(target, actor)) {
      throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
    }
    const deleteMode = linkSettings.engineDeleteLinkedWho;
    this.assertDeletable(snapshot, target, actor, deleteMode);

    await this.store.transaction(actor.tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance || instance.deletion) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      // Kiểm lại trong transaction: trạng thái hay hồ sơ xin vật tư có thể vừa đổi.
      this.assertDeletable(state.instances, instance, actor, deleteMode);
      const now = this.clock.now().toISOString();
      if (instance.status === 'running') {
        for (const step of instance.steps) retireStepReservations(instance, step);
        instance.status = 'cancelled';
        instance.completedAt = now;
        const current = instance.steps.find((step) => step.id === instance.currentStepId);
        if (current && current.status !== 'completed') {
          current.status = 'cancelled';
          current.completedAt = now;
        }
      }
      instance.deletion = {
        deletedAt: now,
        deletedBy: actor.userId,
        deletedByName: actor.displayName,
        reason,
      };
      instance.activity.unshift({
        id: this.ids.next(),
        action: 'delete',
        actorId: actor.userId,
        actorName: actor.displayName,
        summary: 'Đã xoá đơn.',
        comment: reason,
        createdAt: now,
      });
      return instance;
    });
    // Nhả giữ chỗ vật tư SAU khi commit: nhả trước mà transaction hỏng thì kho mất chỗ giữ của một đơn
    // vẫn đang chạy. Mã còn trong hàng đợi của hồ sơ nên Kho lỗi cũng không mất dấu.
    await this.flushReservationReleases(actor.tenantId, [instanceId]);
  }

  /**
   * Xoá MỀM một tài liệu đính kèm của hồ sơ (tải nhầm, tải trùng). Quyền: `evaluateProcedureAttachmentDelete`. Dòng tệp
   * (đánh dấu đã xoá) và dòng nhật ký `attachment_delete` của hồ sơ ghi trong CÙNG transaction. Đối tượng trong kho lưu
   * trữ giữ nguyên. Không phát sự kiện: không ai cần được báo về một tệp tải nhầm, và tài liệu đã đưa sang dự án
   * Workspace là bản của dự án, vẫn giữ.
   *
   * Gọi lại với tệp đã xoá không lỗi và không ghi thêm nhật ký (`alreadyDeleted`).
   */
  async deleteAttachment(
    actor: ProcedureActor,
    instanceId: string,
    attachmentId: string,
    input?: DeleteProcedureAttachmentRequest,
  ): Promise<DeleteProcedureAttachmentResponse> {
    const reason = (typeof input?.reason === 'string' ? input.reason : '').trim();
    if (reason.length > PROCEDURE_ATTACHMENT_DELETE_REASON_MAX) {
      throw new ProcedureEngineError(
        'validation',
        `Lý do xoá tài liệu tối đa ${PROCEDURE_ATTACHMENT_DELETE_REASON_MAX} ký tự.`,
      );
    }
    const attachments = this.attachments;
    if (!attachments?.softDeleteAttachment) {
      throw new ProcedureEngineError('conflict', 'Chưa hỗ trợ xoá tài liệu trên hệ thống này.');
    }
    return this.store.transaction(actor.tenantId, async (state, context): Promise<DeleteProcedureAttachmentResponse> => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance || instance.deletion) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      // Cùng thông điệp với danh sách tệp và xem trước.
      if (!isProcedureParticipant(instance, actor)) {
        throw new ProcedureEngineError('forbidden', 'Bạn không có mặt trong hồ sơ này.');
      }
      if (!context.db) throw new ProcedureEngineError('conflict', 'Chưa hỗ trợ xoá tài liệu trên hệ thống này.');
      const removed = await attachments.softDeleteAttachment!({
        instanceId,
        attachmentId,
        deletedBy: actor.userId,
        reason: reason || undefined,
        db: context.db,
        authorize: (attachment) => {
          const verdict = evaluateProcedureAttachmentDelete(instance, actor, attachment);
          if (!verdict.allowed) throw new ProcedureEngineError(verdict.code, verdict.message);
        },
      });
      if (removed.alreadyDeleted) return { attachmentId, alreadyDeleted: true };
      const stepKnown = removed.stepInstanceId && instance.steps.some((step) => step.id === removed.stepInstanceId);
      instance.activity.unshift({
        id: this.ids.next(),
        action: 'attachment_delete',
        actorId: actor.userId,
        actorName: actor.displayName,
        summary: `Đã xoá tài liệu “${removed.fileName}”.`,
        ...(reason ? { comment: reason } : {}),
        createdAt: this.clock.now().toISOString(),
        ...(stepKnown ? { stepInstanceId: removed.stepInstanceId } : {}),
        idempotencyKey: `attachment-delete:${attachmentId}`,
      });
      return { attachmentId, alreadyDeleted: false };
    });
  }

  private assertDeletable(
    instances: readonly ProcedureInstance[],
    target: ProcedureInstance,
    actor: ProcedureActor,
    mode: ProcedureDeleteLinkedMode = 'initiator_approver_admin',
  ): void {
    if (target.status === 'completed' || target.status === 'reversed') {
      throw new ProcedureEngineError(
        'conflict',
        'Đơn đã hoàn thành không xoá được; dùng "Huỷ hiệu lực" nếu cần hoàn tác.',
      );
    }
    if (!canDeleteProcedureInstance(target, actor, mode)) {
      const linkedMode = isWorkspaceLinkedInstance(target) ? mode : 'initiator_approver_admin';
      throw new ProcedureEngineError(
        'forbidden',
        linkedMode === 'admin_only'
          ? 'Chỉ quản trị mới xoá được hồ sơ gắn công việc.'
          : linkedMode === 'approver_admin'
            ? 'Chỉ người phê duyệt (vai A) hoặc quản trị mới xoá được hồ sơ gắn công việc.'
            : target.initiatedBy === actor.userId
              ? 'Đơn đã được tham vấn hoặc duyệt (nút C/A), người submit không xoá được nữa; nhờ người phê duyệt (vai A) hoặc quản trị.'
              : 'Chỉ người phê duyệt (vai A), người submit (khi đơn chưa qua nút C/A) hoặc quản trị mới xoá được đơn.',
      );
    }
    const children = instances.filter(
      (candidate) =>
        candidate.sourceType === 'auto_from_parent' &&
        candidate.sourceId === target.id &&
        !candidate.deletion &&
        (candidate.status === 'running' || candidate.status === 'completed'),
    );
    if (children.length > 0) {
      throw new ProcedureEngineError(
        'conflict',
        `Không xoá được: còn hồ sơ xin vật tư ${children
          .map((child) => child.code)
          .join(', ')} đang chạy hoặc đã xuất kho.`,
      );
    }
    const linked = liveLinkedChildren(instances, target.id);
    if (linked.length > 0) {
      throw new ProcedureEngineError(
        'conflict',
        `Không xoá được: còn hồ sơ nối tiếp ${linked.map((child) => child.code).join(', ')} đang chạy hoặc đã hoàn thành.`,
      );
    }
  }

  /**
   * Đổi công việc liên kết của đơn sang dự án / công việc cha khác.
   *
   * Quy trình chỉ ghi yêu cầu (liên kết về `pending`, nhớ công việc cũ và liên kết cũ) rồi phát
   * `procedure.instance.workspace_relink_requested`. Workspace tự kiểm quyền, tạo công việc mới, chuyển
   * tài liệu, xoá công việc cũ trong một transaction rồi trả `procedure_linked`; từ chối thì liên kết cũ
   * được khôi phục nguyên vẹn (`applyWorkspaceLinkResult`).
   *
   * Hồ sơ mở từ công việc "Theo quy trình" bên Workspace (chưa có `workspaceLink`) đi cùng đường: công việc
   * bị thay là công việc nguồn (`sourceId`); xong thì hồ sơ mang `workspaceLink` trỏ công việc mới.
   *
   * Ai được đổi: `canRelinkProcedureWorkspace` (người tham gia đơn trừ người chỉ xem).
   */
  async relinkWorkspace(
    actor: ProcedureActor,
    instanceId: string,
    input: RelinkProcedureWorkspaceRequest,
  ): Promise<ProcedureInstance> {
    const projectId = input?.projectId?.trim() ?? '';
    const projectCode = input?.projectCode?.trim() ?? '';
    if (!projectId || !projectCode) {
      throw new ProcedureEngineError('validation', 'Hãy chọn dự án mới cho công việc liên kết.');
    }
    const parentId = input.parentId?.trim() || undefined;
    const instance = await this.store.transaction(actor.tenantId, (state) => {
      const target = state.instances.find((candidate) => candidate.id === instanceId);
      if (!target || !isProcedureParticipant(target, actor)) {
        throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      }
      if (!canRelinkProcedureWorkspace(target, actor)) {
        throw new ProcedureEngineError(
          'forbidden',
          target.workspaceLink?.status === 'pending'
            ? 'Đơn đang chờ Workspace xử lý liên kết; thử lại sau ít giây.'
            : target.status === 'reversed'
              ? 'Đơn đã bị huỷ hiệu lực, không đổi được dự án / công việc liên kết.'
              : !linkedWorkItemId(target)
                ? 'Đơn chưa gắn công việc nào bên Workspace để đổi.'
                : 'Người chỉ theo dõi đơn (vai I) không đổi được dự án / công việc liên kết; cần là người tạo đơn, người được giao xử lý, người được uỷ quyền hoặc quản trị.',
        );
      }
      const oldWorkItemId = linkedWorkItemId(target) as string;
      if (parentId && parentId === oldWorkItemId) {
        throw new ProcedureEngineError('validation', 'Công việc cha không được là chính công việc đang liên kết.');
      }
      const now = this.clock.now().toISOString();
      // Chỉ giữ một tầng: liên kết cũ không mang theo "liên kết trước nó".
      const previous = target.workspaceLink ? { ...target.workspaceLink } : undefined;
      if (previous) delete previous.previous;
      target.workspaceLink = {
        status: 'pending',
        projectId,
        projectCode,
        // Hồ sơ mở từ công việc Workspace: tên đã ghép mã dự án / công việc cũ, bỏ đi để ghép mã mới.
        baseTitle: target.workspaceLink?.baseTitle ?? workspaceInstanceBaseTitle(target),
        workItem: { ...(target.workspaceLink?.workItem ?? {}), parentId },
        requestedBy: actor.userId,
        requestedByIsTenantAdmin: actor.isOverride,
        requestedAt: now,
        replacesWorkItemId: oldWorkItemId,
        ...(previous ? { previous } : {}),
      };
      target.activity.unshift({
        id: this.ids.next(),
        action: 'relink',
        actorId: actor.userId,
        actorName: actor.displayName,
        summary: `Đã yêu cầu đổi công việc liên kết sang dự án ${projectCode}.`,
        createdAt: now,
      });
      return target;
    });
    return this.withAuthorization(instance, actor);
  }

  /**
   * Huỷ hiệu lực một hồ sơ đã hoàn thành (chỉ admin).
   *
   * Không mở lại, không sửa: hồ sơ chuyển `reversed`, lịch sử duyệt giữ nguyên
   * và có thêm dòng ai huỷ, vì sao. Diff trạng thái phát
   * `procedure.instance.reversed` để module liên kết (Workspace, HRM) tự hoàn
   * tác. Chặn hẳn khi còn hồ sơ xin vật tư (vật tư có thể đã xuất kho) hoặc
   * module nguồn không cho huỷ (kỳ công/lương đã khoá…).
   */
  async reverseInstance(
    actor: ProcedureActor,
    instanceId: string,
    input: ReverseProcedureInstanceRequest,
  ): Promise<ProcedureInstance> {
    // Cài đặt chỉ áp cho hồ sơ gắn Workspace; hồ sơ nguồn khác: chỉ quản trị, lý do bắt buộc.
    const reversalTarget = (await this.store.read(actor.tenantId)).instances.find(
      (candidate) => candidate.id === instanceId,
    );
    const linked = !!reversalTarget && isWorkspaceLinkedInstance(reversalTarget);
    const linkSettings = linked
      ? await this.getProcedureLinkSettings(actor.tenantId)
      : DEFAULT_PROCEDURE_ENGINE_SETTINGS;
    const canReverse = actor.canReverseInstances === true || (actor.canReverseInstances === undefined && actor.isOverride);
    if (
      !canReverse &&
      !(
        linkSettings.engineReverseWho === 'admin_or_approver' &&
        reversalTarget &&
        holdsProcedureRole(reversalTarget, actor, 'A')
      )
    ) {
      throw new ProcedureEngineError(
        'forbidden',
        linkSettings.engineReverseWho === 'admin_or_approver' && linked
          ? 'Chỉ quản trị hoặc người phê duyệt (vai A) mới huỷ hiệu lực được hồ sơ.'
          : 'Chỉ quản trị mới huỷ hiệu lực được hồ sơ.',
      );
    }
    let reason = input?.reason?.trim() ?? '';
    const reasonOptional = linked && linkSettings.engineReasonRequired === 'optional';
    if (!reason && reasonOptional) reason = NO_REASON_GIVEN;
    if (!reasonOptional && reason.length < 3) {
      throw new ProcedureEngineError('validation', 'Cần ghi lý do huỷ hiệu lực (ít nhất 3 ký tự).');
    }
    if (reason.length > 1000) {
      throw new ProcedureEngineError('validation', 'Lý do huỷ hiệu lực tối đa 1000 ký tự.');
    }

    return this.performReversal(
      actor.tenantId,
      instanceId,
      { userId: actor.userId, displayName: actor.displayName },
      reason,
      input.createAdjustment === true,
    );
  }

  /**
   * Hỏi trước (chỉ đọc) xem hồ sơ có huỷ hiệu lực được không — cho module khác
   * (Workspace) kiểm trước khi tự huỷ công việc gắn hồ sơ, để hai bên không lệch.
   */
  async checkReversalForService(
    tenantId: string,
    instanceId: string,
  ): Promise<{
    allowed: boolean;
    reason?: string;
    status?: ProcedureInstance['status'];
    /** Người đã duyệt hồ sơ — module khác dùng cho quyền "người duyệt đơn". */
    approverUserIds?: string[];
  }> {
    const snapshot = (await this.store.read(tenantId)).instances;
    const target = snapshot.find((candidate) => candidate.id === instanceId);
    if (!target || target.deletion) return { allowed: false, reason: 'Không tìm thấy hồ sơ quy trình.' };
    const approverUserIds = [
      ...new Set(
        target.activity
          .filter((entry) => entry.action === 'approve' && entry.actorId)
          .map((entry) => entry.actorId as string),
      ),
    ];
    if (target.status === 'reversed') return { allowed: true, status: target.status, approverUserIds };
    if (target.status !== 'completed') {
      return {
        allowed: false,
        approverUserIds,
        status: target.status,
        reason:
          target.status === 'running'
            ? `Hồ sơ ${target.code} đang xử lý; cần kết thúc hoặc huỷ hồ sơ bên Quy trình trước.`
            : `Hồ sơ ${target.code} không ở trạng thái hoàn thành.`,
      };
    }
    try {
      this.assertReversible(snapshot, target);
      await this.assertSourceReversible(tenantId, target);
      return { allowed: true, status: target.status, approverUserIds };
    } catch (error) {
      if (error instanceof ProcedureEngineError) {
        return { allowed: false, status: target.status, reason: error.message, approverUserIds };
      }
      throw error;
    }
  }

  /**
   * Workspace đã huỷ hiệu lực công việc gắn hồ sơ → huỷ hiệu lực hồ sơ theo.
   * Idempotent; hồ sơ chưa hoàn thành (đã huỷ, bị từ chối) thì bỏ qua.
   */
  async reverseForService(
    tenantId: string,
    instanceId: string,
    input: {
      readonly reason: string;
      readonly createAdjustment: boolean;
      readonly reversedBy: string;
      readonly reversedByName?: string;
    },
  ): Promise<ProcedureInstance | undefined> {
    const target = (await this.store.read(tenantId)).instances.find(
      (candidate) => candidate.id === instanceId,
    );
    if (!target || target.status !== 'completed') return target;
    return this.performReversal(
      tenantId,
      instanceId,
      { userId: input.reversedBy, displayName: input.reversedByName ?? input.reversedBy },
      input.reason.trim().slice(0, 1000) || 'Huỷ hiệu lực từ Workspace',
      input.createAdjustment,
    );
  }

  private async performReversal(
    tenantId: string,
    instanceId: string,
    by: { readonly userId: string; readonly displayName: string },
    reason: string,
    createAdjustment: boolean,
  ): Promise<ProcedureInstance> {
    const snapshot = (await this.store.read(tenantId)).instances;
    const target = snapshot.find((candidate) => candidate.id === instanceId);
    if (!target) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
    if (target.status === 'reversed') return target;
    // `completed_only` chỉ áp cho hồ sơ gắn Workspace; hồ sơ nguồn khác giữ luật cũ.
    const rejectedAllowed =
      !isWorkspaceLinkedInstance(target) ||
      (await this.getProcedureLinkSettings(tenantId)).engineReverseStatuses === 'completed_or_rejected';
    const reversibleStatusMessage = rejectedAllowed
      ? 'Chỉ huỷ hiệu lực được hồ sơ đã hoàn thành hoặc đã từ chối.'
      : 'Chỉ huỷ hiệu lực được hồ sơ đã hoàn thành.';
    if (target.status !== 'completed' && !(target.status === 'rejected' && rejectedAllowed)) {
      throw new ProcedureEngineError('conflict', reversibleStatusMessage);
    }
    this.assertReversible(snapshot, target);
    // Hỏi module nguồn TRƯỚC khi đổi trạng thái: bên kia từ chối thì bên này
    // không được huỷ, nếu không hai module lệch nhau.
    await this.assertSourceReversible(tenantId, target);

    return this.store.transaction(tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      if (instance.status === 'reversed') return instance;
      if (instance.status !== 'completed' && !(instance.status === 'rejected' && rejectedAllowed)) {
        throw new ProcedureEngineError('conflict', reversibleStatusMessage);
      }
      // Kiểm lại trong transaction: một hồ sơ xin vật tư có thể vừa được mở.
      this.assertReversible(state.instances, instance);
      const now = this.clock.now().toISOString();
      instance.status = 'reversed';
      instance.reversal = {
        reversedAt: now,
        reversedBy: by.userId,
        reversedByName: by.displayName,
        reason,
        adjustmentRequested: createAdjustment,
      };
      instance.activity.unshift({
        id: this.ids.next(),
        action: 'reverse',
        actorId: by.userId,
        actorName: by.displayName,
        summary: createAdjustment
          ? 'Đã huỷ hiệu lực hồ sơ và yêu cầu lập hồ sơ điều chỉnh.'
          : 'Đã huỷ hiệu lực hồ sơ.',
        comment: reason,
        createdAt: now,
      });
      return instance;
    });
  }

  /**
   * Module liên kết phải huỷ được phần của nó: đơn HRM / phiếu nguồn (kỳ công/lương chưa khoá...), và phiếu do
   * bước Tài chính sinh ra (bất kể nguồn mở hồ sơ). Hồ sơ vừa có nguồn vừa có bước Tài chính thì hỏi cả hai.
   */
  private async assertSourceReversible(tenantId: string, target: ProcedureInstance): Promise<void> {
    if (REVERSAL_GUARDED_SOURCE_TYPES.includes(target.sourceType as string) && target.sourceId) {
      const check = this.reversalGuard
        ? await this.reversalGuard.check(tenantId, {
            sourceType: target.sourceType as string,
            sourceId: target.sourceId,
          })
        : { allowed: false, reason: 'Chưa cấu hình kiểm tra với module nguồn.' };
      if (!check.allowed) {
        throw new ProcedureEngineError(
          'conflict',
          `Không huỷ hiệu lực được: ${check.reason ?? 'Module nguồn không cho phép huỷ chứng từ gốc.'}`,
        );
      }
    }
    if (hasFinanceVoucher(target)) {
      const check = this.reversalGuard?.checkFinanceStep
        ? await this.reversalGuard.checkFinanceStep(tenantId, target.id)
        : { allowed: false, reason: 'Chưa cấu hình kiểm tra với Tài chính.' };
      if (!check.allowed) {
        throw new ProcedureEngineError(
          'conflict',
          `Không huỷ hiệu lực được: ${check.reason ?? 'Tài chính không cho phép đảo phiếu của hồ sơ.'}`,
        );
      }
    }
  }

  /** Hồ sơ xin vật tư (con) còn chạy hay đã xong nghĩa là vật tư có thể đã xuất kho. */
  private assertReversible(
    instances: readonly ProcedureInstance[],
    target: ProcedureInstance,
  ): void {
    const children = instances.filter(
      (candidate) =>
        candidate.sourceType === 'auto_from_parent' &&
        candidate.sourceId === target.id &&
        (candidate.status === 'running' || candidate.status === 'completed'),
    );
    if (children.length > 0) {
      throw new ProcedureEngineError(
        'conflict',
        `Không huỷ hiệu lực được: còn hồ sơ xin vật tư ${children
          .map((child) => child.code)
          .join(', ')} đang chạy hoặc đã xuất kho.`,
      );
    }
    const linked = liveLinkedChildren(instances, target.id);
    if (linked.length > 0) {
      throw new ProcedureEngineError(
        'conflict',
        `Không huỷ hiệu lực được: còn hồ sơ nối tiếp ${linked.map((child) => child.code).join(', ')} đang chạy hoặc đã hoàn thành.`,
      );
    }
  }

  /**
   * Xoá một định nghĩa.
   *
   * Quy trình đã lưu trữ được xoá mềm (`deletedAt`): biến mất khỏi giao diện
   * nhưng vẫn nằm trong DB để các hồ sơ cũ còn tham chiếu được. Các trạng thái
   * khác giữ cách cũ: chỉ xoá hẳn khi chưa có hồ sơ nào dùng.
   */
  async deleteDefinition(actor: ProcedureActor, definitionId: string): Promise<void> {
    this.requireDesigner(actor);
    if (actor.canDeleteDefinitions !== true) {
      throw new ProcedureEngineError('forbidden', 'Bạn không có quyền xoá định nghĩa quy trình.');
    }
    await this.store.transaction(actor.tenantId, (draft) => {
      const definition = this.requireDefinition(draft.definitions, definitionId);
      this.assertNotManaged(definition);
      if (definition.status === 'archived') {
        const now = this.clock.now().toISOString();
        definition.deletedAt = now;
        definition.updatedAt = now;
        return;
      }
      const used = draft.instances.filter((item) => item.definitionId === definitionId).length;
      if (used > 0) {
        throw new ProcedureEngineError(
          'conflict',
          `Còn ${used} hồ sơ dùng quy trình này; xoá hoặc huỷ các hồ sơ đó trước.`,
        );
      }
      // Gỡ mọi liên kết "bước nối tiếp" trỏ vào quy trình sắp xoá. Không gỡ thì
      // `steps_linked_definition_id_fkey` vỡ ngay lúc dựng lại bảng chuẩn hoá —
      // và lỗi hiện ra là 500 khó hiểu chứ không phải thông báo nghiệp vụ.
      for (const definition of draft.definitions) {
        for (const step of definition.steps) {
          if (step.linkedDefinitionId !== definitionId) continue;
          step.linkedDefinitionId = undefined;
          delete step.linkedOptions;
        }
      }
      for (const instance of draft.instances) {
        for (const step of instance.steps) {
          if (step.linkedDefinitionId !== definitionId) continue;
          step.linkedDefinitionId = undefined;
          delete step.linkedOptions;
        }
      }

      draft.definitions = draft.definitions.filter((candidate) => candidate.id !== definitionId);
    });
  }

  async recheckStepMaterials(
    actor: ProcedureActor,
    instanceId: string,
  ): Promise<ProcedureInstance> {
    const state = await this.store.read(actor.tenantId);
    const instance = state.instances.find((candidate) => candidate.id === instanceId);
    if (!instance) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
    if (!isProcedureParticipant(instance, actor)) {
      throw new ProcedureEngineError('forbidden', 'Bạn không có mặt trong hồ sơ này.');
    }

    const step = instance.steps.find((candidate) => candidate.id === instance.currentStepId);
    const holding = (step?.materialReservations?.length ?? 0) > 0;
    const check = await this.checkMaterials(actor.tenantId, step?.materials, holding);

    const result = await this.store.transaction(actor.tenantId, (draft) => {
      const target = draft.instances.find((candidate) => candidate.id === instanceId);
      if (!target) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      const current = target.steps.find((candidate) => candidate.id === target.currentStepId);
      if (current) {
        current.materialCheck = check;
        // Thiếu hàng (kể cả đã cộng phần tự giữ) thì phiếu đang giữ không còn đúng với thực tế: nhả để thử giữ lại
        // từ đầu ở lần kiểm sau.
        if (check?.state === 'short') retireStepReservations(target, current);
      }
      return target;
    });
    await this.flushReservationReleases(actor.tenantId, [instanceId]);

    // Đủ hàng mà chưa giữ chỗ thì giữ ngay: người khác có thể lấy mất giữa lúc kiểm xong và lúc ra kho.
    const current = result.steps.find((candidate) => candidate.id === result.currentStepId);
    if (check?.state === 'ok' && current && !(current.materialReservations?.length ?? 0)) {
      const held = await this.holdStepMaterials(actor.tenantId, instanceId, current.id, check);
      if (held) return this.withAuthorization(held, actor);
    }
    return this.withAuthorization(result, actor);
  }

  /** Bước vừa tới (hoặc vừa kích hoạt lại) cần kiểm tồn / giữ chỗ vật tư không. */
  private needsMaterialHold(step: ProcedureInstanceStep, moved: boolean): boolean {
    if (!step.materialCheck) return true;
    if ((step.materialReservations?.length ?? 0) > 0) return false;
    // Đã kiểm đủ hàng nhưng chưa giữ chỗ (Kho từng lỗi, hoặc hồ sơ vừa mở): thử giữ khi hồ sơ vừa chuyển bước.
    return moved && step.materialCheck.state === 'ok' && Boolean(this.inventoryTasks?.reserveMaterials);
  }

  /**
   * Kiểm tồn cho một bước vừa bắt đầu, rồi GIỮ CHỖ THẬT bên Kho nếu đủ hàng, và ghi kết quả vào hồ sơ.
   *
   * Thiếu hàng thì chỉ ghi kết quả kiểm (bước báo thiếu, bị chặn hoàn tất như trước) — không giữ chỗ nửa vời.
   * Kho hỏng hoặc cổng giữ chỗ chưa cấu hình thì bỏ qua phần giữ; phép kiểm chạy lại lúc hoàn thành, và ở đó lỗi mới
   * thực sự chặn.
   *
   * Chạy NGOÀI transaction (lời gọi mạng). Giữ chỗ xong mới ghi mã vào hồ sơ: ghi mã hỏng giữa chừng thì lần sau gọi
   * lại cùng khoá chống lặp, Kho trả đúng phiếu cũ chứ không giữ thêm.
   */
  private async holdStepMaterials(
    tenantId: string,
    instanceId: string,
    stepId: string,
    knownCheck?: ProcedureStepMaterialCheck,
  ): Promise<ProcedureInstance | undefined> {
    const snapshot = (await this.store.read(tenantId)).instances.find(
      (candidate) => candidate.id === instanceId,
    );
    const step = snapshot?.steps.find((candidate) => candidate.id === stepId);
    if (!snapshot || snapshot.status !== 'running' || snapshot.currentStepId !== stepId) return undefined;
    if (!step?.materials?.length) return undefined;
    if ((step.materialReservations?.length ?? 0) > 0) return undefined;

    const check =
      knownCheck ?? (await this.checkMaterials(tenantId, step.materials).catch(() => undefined));
    if (!check) return undefined;

    let reservation: StepReservationOutcome = { codes: [], orphans: [], short: false };
    if (check.state === 'ok') reservation = await this.reserveForStep(tenantId, instanceId, stepId, step.materials);
    // Kho từ chối vì thiếu tồn dù phép kiểm vừa báo đủ (hồ sơ khác vừa giữ trước): ghi lại tồn thật để bước báo thiếu.
    const finalCheck = reservation.short
      ? ((await this.checkMaterials(tenantId, step.materials).catch(() => undefined)) ?? check)
      : check;

    const updated = await this.store.transaction(tenantId, (state) => {
      const target = state.instances.find((candidate) => candidate.id === instanceId);
      if (!target) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      const current = target.steps.find((candidate) => candidate.id === stepId);
      const stillCurrent = target.status === 'running' && target.currentStepId === stepId;
      if (current) {
        current.materialCheck = finalCheck;
        if (stillCurrent && reservation.codes.length > 0 && !(current.materialReservations?.length ?? 0)) {
          current.materialReservations = reservation.codes;
        } else if (reservation.codes.length > 0) {
          // Hồ sơ đã rời bước (hoặc đóng) trong lúc đang giữ: phiếu vừa tạo không còn ai dùng, chuyển sang hàng đợi nhả.
          current.materialReservations = [...(current.materialReservations ?? []), ...reservation.codes];
          retireStepReservations(target, current);
        }
      }
      const queued = [...(target.pendingReservationReleases ?? []), ...reservation.orphans];
      if (queued.length > 0) target.pendingReservationReleases = [...new Set(queued)];
      return target;
    });
    if ((updated.pendingReservationReleases?.length ?? 0) > 0) {
      await this.flushReservationReleases(tenantId, [instanceId]);
      return (
        (await this.store.read(tenantId)).instances.find((candidate) => candidate.id === instanceId) ?? updated
      );
    }
    return updated;
  }

  /**
   * Giữ chỗ vật tư cho một bước trong Kho: MỘT phiếu cho mỗi dòng vật tư, khoá chống lặp
   * `procedure:<hồ sơ>:<bước>:<mã vật tư>`, nguồn tham chiếu là hồ sơ. Dòng cần nhiều hơn một kho chứa thì chia
   * thành nhiều dòng của cùng phiếu (kho nhiều hàng nhất trước).
   *
   * Tất cả-hoặc-không cho cả bước: một dòng hỏng thì nhả các phiếu đã tạo. Phiếu nhả không được (Kho lỗi) trả về
   * `orphans` để bên gọi đưa vào hàng đợi nhả, không để kho kẹt hàng ảo mà không hồ sơ nào biết.
   *
   * Cổng giữ chỗ chưa cấu hình, hoặc Kho lỗi, thì KHÔNG giữ được: trả rỗng (hành vi cũ — chỉ kiểm tồn), có log cảnh báo
   * khi là lỗi thật. Chỉ `short` (Kho báo thiếu tồn) mới biến thành "thiếu vật tư" của bước.
   */
  private async reserveForStep(
    tenantId: string,
    instanceId: string,
    stepId: string,
    materials: readonly ProcedureStepMaterial[],
  ): Promise<StepReservationOutcome> {
    const gateway = this.inventoryTasks;
    const none: StepReservationOutcome = { codes: [], orphans: [], short: false };
    if (!gateway?.reserveMaterials || materials.length === 0) return none;

    const codes: string[] = [];
    const rollback = async (short: boolean): Promise<StepReservationOutcome> => {
      const orphans: string[] = [];
      for (const code of codes) {
        try {
          await gateway.releaseReservation(tenantId, code);
        } catch (error) {
          orphans.push(code);
          this.logger.warn(
            `Không nhả được phiếu giữ chỗ ${code} khi hoàn tác giữ vật tư của hồ sơ ${instanceId}; sẽ thử lại: ${errorText(error)}`,
          );
        }
      }
      return { codes: [], orphans, short };
    };

    for (const item of materials) {
      try {
        const stock = await gateway.readAvailabilityByWarehouse(tenantId, item.materialCode);
        const items = pickWarehouses(item.materialCode, item.quantity, stock);
        if (!items) {
          this.logger.warn(
            `Không chia được ${item.quantity} ${item.materialCode} theo tồn từng kho để giữ chỗ cho hồ sơ ${instanceId}; bước chạy không giữ chỗ.`,
          );
          return await rollback(false);
        }
        codes.push(await this.reserveLine(tenantId, instanceId, stepId, item, items));
      } catch (error) {
        if (error instanceof InventoryReservationShortageError) return await rollback(true);
        this.logger.warn(
          `Không giữ được vật tư ${item.materialCode} cho hồ sơ ${instanceId}, bước ${stepId}: ${errorText(error)}`,
        );
        return await rollback(false);
      }
    }
    return { codes, orphans: [], short: false };
  }

  /**
   * Một dòng vật tư → một phiếu giữ chỗ. Khoá ổn định theo (hồ sơ, bước, mã vật tư) nên gọi lại sau lỗi mạng/ghi hồ
   * sơ hỏng trả đúng phiếu cũ. Bước được kích hoạt lại sau khi bị trả về thì phiếu cũ đã nhả: Kho vẫn trả phiếu đã
   * đóng theo khoá cũ, nên thử tiếp hậu tố `:2`, `:3`… cho tới khi nhận được phiếu còn hiệu lực.
   */
  private async reserveLine(
    tenantId: string,
    instanceId: string,
    stepId: string,
    item: ProcedureStepMaterial,
    items: { materialCode: string; warehouseCode: string; quantityReserved: number }[],
  ): Promise<string> {
    const gateway = this.inventoryTasks;
    if (!gateway?.reserveMaterials) throw new Error('Cổng giữ chỗ vật tư chưa cấu hình.');
    const base = `procedure:${instanceId}:${stepId}:${item.materialCode}`;
    for (let attempt = 1; attempt <= RESERVATION_KEY_ATTEMPTS; attempt += 1) {
      const key = attempt === 1 ? base : `${base}:${attempt}`;
      try {
        const reserved = await gateway.reserveMaterials(tenantId, {
          idempotencyKey: key,
          instanceId,
          notes: `Quy trình giữ vật tư cho bước ${stepId}`,
          items,
        });
        if (isOpenReservationStatus(reserved.status)) return reserved.reservationCode;
      } catch (error) {
        // Cùng khoá nhưng khác nội dung (tồn từng kho đã đổi so với lần giữ trước đã đóng): thử khoá kế tiếp.
        if (!(error instanceof InventoryReservationKeyConflictError)) throw error;
      }
    }
    throw new Error(`Không tạo được phiếu giữ chỗ còn hiệu lực cho ${item.materialCode} sau ${RESERVATION_KEY_ATTEMPTS} lần.`);
  }

  /**
   * Nhả các phiếu giữ chỗ đang chờ nhả của hồ sơ (hoặc mọi hồ sơ của tenant khi bỏ `instanceIds`).
   *
   * Chạy SAU khi transaction đổi trạng thái đã commit. KHÔNG ném lỗi (không được làm hỏng hành động đã thành công)
   * nhưng cũng KHÔNG nuốt im: phiếu nhả lỗi thì ghi log cảnh báo và mã ở lại `pendingReservationReleases` để lần sau
   * thử lại; chỉ phiếu nhả xong mới bị xoá khỏi hàng đợi.
   */
  private async flushReservationReleases(
    tenantId: string,
    instanceIds?: readonly string[],
  ): Promise<void> {
    const gateway = this.inventoryTasks;
    if (!gateway) return;
    try {
      const pending = (await this.store.read(tenantId)).instances.filter(
        (candidate) =>
          (candidate.pendingReservationReleases?.length ?? 0) > 0 &&
          (!instanceIds || instanceIds.includes(candidate.id)),
      );
      for (const instance of pending) {
        const released: string[] = [];
        for (const code of instance.pendingReservationReleases ?? []) {
          try {
            await gateway.releaseReservation(tenantId, code);
            released.push(code);
          } catch (error) {
            this.logger.warn(
              `Không nhả được phiếu giữ chỗ ${code} của hồ sơ ${instance.code}; giữ mã để thử lại: ${errorText(error)}`,
            );
          }
        }
        if (released.length === 0) continue;
        await this.store.transaction(tenantId, (state) => {
          const target = state.instances.find((candidate) => candidate.id === instance.id);
          if (!target) return instance;
          const remaining = (target.pendingReservationReleases ?? []).filter((code) => !released.includes(code));
          target.pendingReservationReleases = remaining.length > 0 ? remaining : undefined;
          return target;
        });
      }
    } catch (error) {
      this.logger.warn(`Không xử lý được hàng đợi nhả giữ chỗ vật tư của tenant ${tenantId}: ${errorText(error)}`);
    }
  }

  /**
   * Quét lại hàng đợi nhả giữ chỗ của cả tenant — dành cho job định kỳ / bộ xử lý sự kiện của Kho, để phiếu nhả lỗi
   * không phải chờ tới lần hồ sơ đó đổi trạng thái. Trả số hồ sơ còn mã chưa nhả được.
   */
  async sweepPendingReservationReleases(tenantId: string): Promise<number> {
    await this.flushReservationReleases(tenantId);
    return (await this.store.read(tenantId)).instances.filter(
      (candidate) => (candidate.pendingReservationReleases?.length ?? 0) > 0,
    ).length;
  }

  private async resolveStepMaterials(
    tenantId: string,
    definition: ProcedureDefinition,
  ): Promise<Map<string, { name: string; unit: string }>> {
    const resolved = new Map<string, { name: string; unit: string }>();
    const codes = new Set<string>();
    for (const step of definition.steps) {
      for (const item of step.materials ?? []) {
        const code = item.materialCode?.trim();
        if (!code) {
          throw new ProcedureEngineError(
            'validation',
            `Bước “${step.name}” có dòng vật tư thiếu mã.`,
          );
        }
        if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
          throw new ProcedureEngineError(
            'validation',
            `Số lượng vật tư “${code}” ở bước “${step.name}” phải là số dương.`,
          );
        }
        codes.add(code);
      }
    }
    if (codes.size === 0) return resolved;

    if (!this.inventoryTasks) {
      throw new ProcedureEngineError(
        'conflict',
        'Chưa cấu hình kết nối Kho để kiểm vật tư của các bước.',
      );
    }

    for (const code of codes) {
      let material: { name: string; unit: string } | null;
      try {
        material = await this.inventoryTasks.resolveMaterial(tenantId, code);
      } catch (error) {
        throw new ProcedureEngineError(
          'conflict',
          `Không tra được vật tư “${code}” từ Kho: ${
            error instanceof Error ? error.message : 'lỗi không rõ'
          }`,
        );
      }
      if (!material) {
        throw new ProcedureEngineError(
          'validation',
          `Không có vật tư mã “${code}” trong Kho; sửa lại trước khi công bố.`,
        );
      }
      resolved.set(code, material);
    }
    return resolved;
  }

  private async resolveInventoryTaskTemplates(
    tenantId: string,
    definition: ProcedureDefinition,
  ): Promise<Map<string, Record<string, unknown>[]>> {
    const resolved = new Map<string, Record<string, unknown>[]>();

    for (const step of definition.steps) {
      for (const assignment of step.assignments) {
        if (assignment.role !== 'E' || assignment.eTaskSource !== 'inventory_asset') continue;

        const assetCode = assignment.eTaskConfig?.assetCode?.trim();
        if (!assetCode) {
          throw new ProcedureEngineError(
            'validation',
            `Vai trò E tại bước “${step.name}” lấy đầu việc từ Inventory nhưng thiếu mã thiết bị.`,
          );
        }
        if (!this.inventoryTasks) {
          throw new ProcedureEngineError(
            'conflict',
            'Chưa cấu hình kết nối Inventory để lấy đầu việc cho vai trò E.',
          );
        }

        let template: Record<string, unknown>[] | null;
        try {
          template = await this.inventoryTasks.resolveAssetTaskTemplate(tenantId, assetCode);
        } catch (error) {
          throw new ProcedureEngineError(
            'conflict',
            `Không lấy được đầu việc từ Inventory cho thiết bị “${assetCode}”: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        if (!template?.length) {
          throw new ProcedureEngineError(
            'validation',
            `Thiết bị “${assetCode}” chưa có danh sách đầu việc để gán cho vai trò E.`,
          );
        }

        resolved.set(assignment.id, template);
      }
    }

    return resolved;
  }

  async startInstance(
    actor: ProcedureActor,
    input: StartProcedureInstanceInput,
    internal?: ProcedureStartInternalOptions,
  ): Promise<ProcedureInstance> {
    return (await this.startInstanceDetailed(actor, input, internal)).instance;
  }

  /**
   * Như `startInstance` nhưng trả thêm kết quả tự hoàn thành bước S. Cờ
   * `autoCompleteInitiatorStep` chỉ dành cho dịch vụ nội bộ (actor hệ thống,
   * `sourceType = 'hrm_request'`); người dùng thường gửi cờ này bị từ chối.
   *
   * `internal` chỉ do code phía server truyền (không đi qua body HTTP): dự án Workspace của công việc mà hồ sơ được mở
   * cho, lấy từ sự kiện của Workspace; `projectOptional` miễn luật bắt buộc chọn dự án.
   *
   * Người dùng tự mở hồ sơ (nguồn `manual` hoặc không ghi nguồn) phải gắn dự án (`workspaceLink`); các nguồn được miễn
   * xem `requiresWorkspaceProject`.
   */
  async startInstanceDetailed(
    actor: ProcedureActor,
    input: StartProcedureInstanceInput,
    internal?: ProcedureStartInternalOptions,
  ): Promise<{ instance: ProcedureInstance; autoComplete?: ProcedureAutoCompleteOutcome }> {
    if (!actor.canCreateInstances) {
      throw new ProcedureEngineError('forbidden', 'Bạn không có quyền khởi tạo hồ sơ quy trình.');
    }
    if (!input.idempotencyKey?.trim()) {
      throw new ProcedureEngineError(
        'validation',
        'Cần idempotency key khi khởi tạo hồ sơ.',
      );
    }
    if (
      input.autoCompleteInitiatorStep &&
      (actor.userId !== PROCEDURE_SYSTEM_ACTOR_ID || !AUTO_COMPLETE_SOURCE_TYPES.includes(input.sourceType as string))
    ) {
      throw new ProcedureEngineError(
        'validation',
        `autoCompleteInitiatorStep chỉ nhận từ dịch vụ nội bộ với sourceType ${AUTO_COMPLETE_SOURCE_TYPES.join(', ')}.`,
      );
    }
    if (!input.title?.trim() || input.title.trim().length > 255) {
      throw new ProcedureEngineError(
        'validation',
        'Tiêu đề hồ sơ là bắt buộc và không vượt quá 255 ký tự.',
      );
    }
    const sourceSummary = parseSourceSummary(input.sourceSummary);
    if (Array.isArray(input.projectAllocations) && !input.projectAllocations.length) {
      throw new ProcedureEngineError('validation', 'Thêm ít nhất một dự án vào bảng phân bổ.');
    }
    // Hồ sơ nhiều dự án: dự án gắn công việc chính là dự án của dòng đầu bảng phân bổ (client không gửi `workspaceLink` riêng).
    const firstAllocation = input.projectAllocations?.[0];
    const requestedLink =
      input.workspaceLink ??
      (firstAllocation?.projectId && firstAllocation.projectCode
        ? { projectId: firstAllocation.projectId, projectCode: firstAllocation.projectCode }
        : undefined);
    const workspaceLink = requestedLink ? this.validateWorkspaceLinkRequest(requestedLink, input.sourceType) : undefined;
    if (!workspaceLink && requiresWorkspaceProject(actor, input.sourceType, internal)) {
      throw new ProcedureEngineError('validation', PROJECT_REQUIRED_MESSAGE);
    }
    const startDueAt = input.startDueAt ? Date.parse(input.startDueAt) : undefined;
    const endDueAt = input.endDueAt ? Date.parse(input.endDueAt) : undefined;
    if (
      (input.startDueAt && Number.isNaN(startDueAt)) ||
      (input.endDueAt && Number.isNaN(endDueAt))
    ) {
      throw new ProcedureEngineError('validation', 'Thời gian kế hoạch không đúng định dạng.');
    }
    if (startDueAt !== undefined && endDueAt !== undefined && endDueAt <= startDueAt) {
      throw new ProcedureEngineError(
        'validation',
        'Thời gian kết thúc phải sau thời gian bắt đầu.',
      );
    }

    // Lên workorder là phát lệnh kiểm tồn ngay cho bước đầu, để người nhận việc
    // thấy thiếu hàng từ lúc mở hồ sơ chứ không phải lúc bấm hoàn thành.
    // Thiếu hàng **không chặn khởi tạo** — hồ sơ vẫn phải mở ra thì mới có chỗ
    // ghi nhận là đang chờ vật tư.
    const startState = await this.store.read(actor.tenantId);
    const startDefinition = startState.definitions.find(
      (candidate) => candidate.id === input.definitionId,
    );
    // Hạn mức hồ sơ mỗi tháng. Gọi lại cùng khoá idempotency (hồ sơ đã có) không tạo thêm nên không bị chặn.
    // Cả người dùng tự mở, tạo hộ, module khác gọi nội bộ (Tài chính, Kho, Bảo trì...) lẫn Workspace đều đi qua đây.
    const replayId = startState.idempotency[`start:${input.idempotencyKey.trim()}`];
    if (!replayId || !startState.instances.some((instance) => instance.id === replayId)) {
      await this.tenantLimits?.assertWithinLimit(actor.tenantId, 'procedure_instances_month');
    }
    // Bước đầu theo luồng, không phải "order === 1": order có thể không bắt đầu
    // từ 1 sau vài lần xoá bước, và bước đầu mảng có thể thuộc một nhánh.
    const firstDefinitionStepId = startDefinition
      ? firstFlowStepId(buildFlowIndex(startDefinition.steps, startDefinition.gateways))
      : null;
    const firstStepMaterials = startDefinition?.steps.find(
      (step) => step.id === firstDefinitionStepId,
    )?.materials;
    // Tạo đơn hộ: người submit (giữ vai S) thành người khởi tạo; người gọi chỉ là người tạo hộ.
    const submitterId = input.submitterUserId?.trim();
    const onBehalfOf =
      submitterId && submitterId !== actor.userId && actor.userId !== PROCEDURE_SYSTEM_ACTOR_ID
        ? submitterId
        : undefined;
    let submitter: ProcedureActor | undefined;
    if (onBehalfOf) {
      if (!actor.canCreateInstances && !actor.isOverride) {
        throw new ProcedureEngineError('forbidden', 'Bạn chưa được quyền tạo đơn.');
      }
      if (actor.canCreateOnBehalf === false && !actor.isOverride) {
        throw new ProcedureEngineError('forbidden', 'Bạn chưa được quyền tạo đơn hộ người khác.');
      }
      try {
        // Tên lấy từ sơ đồ tổ chức, không tin tên trình duyệt gửi lên.
        submitter = (await this.initiatorActors?.resolve(actor.tenantId, onBehalfOf)) ?? undefined;
      } catch (error) {
        throw new ProcedureEngineError(
          'conflict',
          `Không tra được sơ đồ tổ chức để kiểm người submit (${
            error instanceof Error ? error.message : 'lỗi không rõ'
          }); thử lại sau.`,
        );
      }
      if (!submitter) {
        throw new ProcedureEngineError(
          'validation',
          'Không tìm thấy người submit trong sơ đồ tổ chức.',
        );
      }
    }
    const initiatedBy =
      onBehalfOf ??
      (actor.userId === PROCEDURE_SYSTEM_ACTOR_ID && input.initiatedBy ? input.initiatedBy : actor.userId);
    const startManagers = await this.loadManagers(
      actor.tenantId,
      initiatedBy,
      // Tạo hộ: dùng chức danh chính của người submit, không dùng chức danh của người tạo hộ.
      !onBehalfOf && input.initiatorPositionId && actor.positionIds.includes(input.initiatorPositionId)
        ? input.initiatorPositionId
        : undefined,
      !!startDefinition?.steps.some((step) =>
        step.assignments.some((assignment) => assignment.subjectType === 'initiator_manager'),
      ) ||
        // Bước S tự hoàn thành có thể mở ngay hồ sơ nối tiếp kế thừa người khởi tạo.
        (!!input.autoCompleteInitiatorStep &&
          !!startDefinition &&
          linkedStepsNeedManagerChain(startDefinition.steps, startState.definitions)),
    );
    const startCheck = await this.checkMaterials(actor.tenantId, firstStepMaterials).catch(
      // Kho hỏng lúc khởi tạo thì vẫn mở hồ sơ; phép kiểm sẽ chạy lại khi bấm
      // hoàn thành, và ở đó lỗi mới thực sự chặn.
      () => undefined,
    );

    // Ngữ cảnh phân quyền của người khởi tạo (đơn vị, chức danh) để biết họ có
    // khớp phân công S không — hỏi Core NGOÀI transaction vì là lời gọi mạng.
    let autoActor: ProcedureActor | undefined;
    let autoUnavailable: string | undefined;
    if (input.autoCompleteInitiatorStep) {
      if (initiatedBy === PROCEDURE_SYSTEM_ACTOR_ID) {
        autoUnavailable = 'Hồ sơ không có người khởi tạo cụ thể nên không tự hoàn thành bước S.';
      } else {
        let resolved: ProcedureActor | null = null;
        try {
          resolved =
            (await this.initiatorActors?.resolve(
              actor.tenantId,
              initiatedBy,
              input.initiatedByName,
            )) ?? null;
        } catch (error) {
          autoUnavailable = `Không tra được tổ chức của người khởi tạo (${
            error instanceof Error ? error.message : 'lỗi không rõ'
          }); bước S chưa tự hoàn thành.`;
        }
        autoActor = resolved ?? {
          tenantId: actor.tenantId,
          userId: initiatedBy,
          membershipId: initiatedBy,
          displayName: input.initiatedByName || initiatedBy,
          canDesign: false,
          canPublish: false,
          canCreateInstances: false,
          isOverride: false,
          organizationUnitIds: [],
          positionIds: [],
        };
      }
    }

    // Nạp NGOÀI transaction: đây là một lượt gọi HTTP sang Kho, để trong
    // transaction thì mỗi lần mở hồ sơ giữ một connection pg suốt thời gian chờ
    // mạng. Kho hỏng thì rơi về bản đóng băng của định nghĩa.
    const assetCode = input.assetCode?.trim() || undefined;
    const assetTemplate = assetCode
      ? await this.inventoryTasks
          ?.resolveAssetTaskTemplate(actor.tenantId, assetCode)
          .catch(() => undefined)
      : undefined;

    const result = await this.store.transaction(actor.tenantId, (state) => {
      const idempotencyKey = `start:${input.idempotencyKey.trim()}`;
      const existingId = state.idempotency[idempotencyKey];
      if (existingId) {
        const existing = state.instances.find(
          (instance) => instance.id === existingId,
        );
        if (existing) {
          // Gọi lại cùng khoá: không tạo thêm, không hoàn thành lần nữa.
          const done = existing.activity.some(
            (entry) => entry.idempotencyKey === `action:${autoCompleteKey(input.idempotencyKey)}`,
          );
          const replay: ProcedureAutoCompleteOutcome | undefined = input.autoCompleteInitiatorStep
            ? done
              ? { status: 'completed' }
              : { status: 'skipped', warning: 'Hồ sơ đã tồn tại từ lần gọi trước; bước S không được tự hoàn thành.' }
            : undefined;
          return { instance: existing, auto: replay };
        }
      }
      const definition = this.requireDefinition(
        state.definitions,
        input.definitionId,
      );
      if (definition.status !== 'published') {
        throw new ProcedureEngineError(
          'conflict',
          'Quy trình chưa được công bố.',
        );
      }
      if (input.expectedDefinitionSnapshot && canonicalSnapshot(input.expectedDefinitionSnapshot)!==canonicalSnapshot(definition)) {
        throw new ProcedureEngineError('conflict', 'Định nghĩa quy trình đã thay đổi từ lúc gửi đơn; cần đối soát cấu hình trước khi khởi tạo.');
      }
      // Mẫu "Tách phiếu theo dự án": người dùng tự mở phải gửi bảng phân bổ. Ứng dụng cũ không biết bảng này thì nhận câu báo
      // cập nhật ứng dụng thay vì mở ra hồ sơ một dự án sai mẫu.
      let allocations: ProcedureProjectAllocation[] | undefined;
      if (input.projectAllocations?.length) {
        if (!definitionSplitsByProject(definition)) {
          throw new ProcedureEngineError('validation', 'Quy trình này không chia số tiền theo dự án; bỏ bảng phân bổ rồi gửi lại.');
        }
        allocations = validateAllocations(input.projectAllocations, definitionMaxProjects(definition), () => this.ids.next());
        if (workspaceLink && workspaceLink.projectId.toLowerCase() !== allocations[0]?.projectId) {
          throw new ProcedureEngineError('validation', 'Dự án liên quan phải là dự án ở dòng đầu bảng phân bổ.');
        }
      } else if (definitionSplitsByProject(definition) && requiresWorkspaceProject(actor, input.sourceType, internal)) {
        throw new ProcedureEngineError('validation', PROJECT_ALLOCATION_UPDATE_APP_MESSAGE);
      }
      // Vai S: tự nộp thì người tạo phải có. Tạo hộ thì người tạo HOẶC người submit có là đủ — thư ký có
      // vai S nộp hộ cho bất kỳ ai trong tenant, hoặc người không có vai S nộp hộ cho người có vai S.
      const holdsStart = (who: ProcedureActor) =>
        definition.steps.some((step) =>
          step.assignments.some((assignment) => canStartWithAssignment(assignment, who)),
        );
      const canSubmit = holdsStart(actor) || (submitter ? holdsStart(submitter) : false);
      if (!actor.isOverride && !canSubmit) {
        throw new ProcedureEngineError(
          'forbidden',
          submitter
            ? `Cả bạn và ${submitter.displayName} đều chưa được phân vai S để khởi tạo quy trình này.`
            : 'Bạn chưa được phân vai S để khởi tạo quy trình này.',
        );
      }

      const now = this.clock.now().toISOString();
      const processAttributeValues = this.startAttributeValues(
        definition,
        input.processAttributeValues,
        actor.userId,
        now,
      );
      const instance = this.buildInstance(definition, now, {
        title: input.title.trim(),
        initiatedBy,
        initiatedByName: submitter?.displayName || input.initiatedByName || actor.displayName,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        sourceSummary,
        assetCode,
        startDueAt: input.startDueAt,
        endDueAt: input.endDueAt,
        isHourlyScheduling: input.isHourlyScheduling,
        managerId: input.managerId,
        managerName: input.managerName,
        observerIds: input.observerIds,
        observerNames: input.observerNames,
        initiatorPositionId: startManagers.initiatorPositionId,
        processAttributeValues,
        managers: startManagers.managers,
        idempotencyKey,
      });
      // Values and the instance commit together. The next action sees the
      // submitted values; no bridge may patch runtime snapshots after creation.
      this.applyAttributeValues(instance, {...actor,userId:initiatedBy}, input.attributeValues, now);
      if (internal?.workspaceProject) instance.workspaceProject = { ...internal.workspaceProject };
      if (submitter && onBehalfOf) {
        // Người tạo hộ điền và hoàn tất bước đầu thay người submit: uỷ quyền vai S cho đúng bước đó,
        // nhờ vậy họ cũng có mặt trong hồ sơ để theo dõi.
        instance.createdOnBehalfBy = { userId: actor.userId, name: actor.displayName };
        instance.delegations = [
          ...(instance.delegations ?? []),
          {
            id: this.ids.next(),
            ...(instance.currentStepId ? { stepInstanceId: instance.currentStepId } : {}),
            delegatedBy: onBehalfOf,
            delegatedByName: submitter.displayName,
            delegatedTo: actor.userId,
            roles: ['S'],
            reason: 'Tạo đơn hộ',
            createdAt: now,
          },
        ];
        // Ghi vào chính dòng khởi tạo (không thêm dòng "start" thứ hai): nơi đọc nhật ký coi dòng đó là
        // lúc mở đơn và người mở đơn.
        const opened = instance.activity.find((entry) => entry.action === 'start');
        if (opened) opened.summary = `${opened.summary} (do ${actor.displayName} tạo đơn hộ)`;
      } else if (
        actor.userId === PROCEDURE_SYSTEM_ACTOR_ID &&
        input.createdOnBehalfBy?.userId &&
        input.createdOnBehalfBy.userId !== initiatedBy
      ) {
        // Dịch vụ nội bộ mở hồ sơ cho người khởi tạo theo thao tác của người khác (lệnh điều động: HCNS tạo, nhân viên
        // được điều động là người khởi tạo). Chỉ ghi nhận người tạo thật, không uỷ quyền vai S: bước của người khởi tạo
        // vẫn do chính nhân viên xác nhận.
        const by = { userId: input.createdOnBehalfBy.userId, name: input.createdOnBehalfBy.name?.trim() || 'Người tạo' };
        instance.createdOnBehalfBy = by;
        const opened = instance.activity.find((entry) => entry.action === 'start');
        if (opened) opened.summary = `${opened.summary} (do ${by.name} tạo thay)`;
      }
      if (workspaceLink) {
        // Chỉ ghi yêu cầu vào hồ sơ; sự kiện gửi sang Workspace được phát cùng
        // transaction này (xem appendEvents của store).
        instance.workspaceLink = {
          status: 'pending',
          projectId: workspaceLink.projectId,
          projectCode: workspaceLink.projectCode,
          baseTitle: instance.title,
          workItem: workspaceLink.workItem ?? {},
          // Người chọn dự án (người tạo, kể cả khi tạo hộ) là người Workspace kiểm quyền thành viên.
          requestedBy: onBehalfOf ? actor.userId : initiatedBy,
          requestedByIsTenantAdmin: actor.isOverride,
          requestedAt: now,
        };
      }
      if (allocations) {
        instance.projectAllocations = allocations;
        const link = instance.workspaceLink;
        if (link) {
          // Mỗi dự án phụ một công việc "Theo quy trình" trỏ về cùng hồ sơ; sự kiện gửi Workspace phát cùng transaction.
          link.allocationKey = allocations[0]?.key;
          const extras = extraLinksFor(allocations.slice(1), link.requestedBy, link.requestedByIsTenantAdmin === true, now);
          if (extras.length) instance.extraWorkspaceLinks = extras;
        }
        syncAllocationAmount(instance, initiatedBy, now);
      }
      if (input.adjustmentOfInstanceId) {
        // Hồ sơ điều chỉnh: chỉ cho hồ sơ gốc đã bị huỷ hiệu lực, cùng quy trình,
        // và mỗi hồ sơ gốc một hồ sơ điều chỉnh đang còn hiệu lực.
        const original = state.instances.find(
          (candidate) => candidate.id === input.adjustmentOfInstanceId,
        );
        if (!original || original.status !== 'reversed') {
          throw new ProcedureEngineError(
            'conflict',
            'Chỉ lập hồ sơ điều chỉnh cho hồ sơ đã bị huỷ hiệu lực.',
          );
        }
        if (original.definitionId !== definition.id) {
          throw new ProcedureEngineError(
            'validation',
            'Hồ sơ điều chỉnh phải dùng cùng quy trình với hồ sơ gốc.',
          );
        }
        const existing = state.instances.find(
          (candidate) =>
            candidate.adjustmentOf?.instanceId === original.id &&
            !['rejected', 'cancelled', 'reversed'].includes(candidate.status),
        );
        if (existing) {
          throw new ProcedureEngineError(
            'conflict',
            `Hồ sơ ${original.code} đã có hồ sơ điều chỉnh ${existing.code}.`,
          );
        }
        instance.adjustmentOf = { instanceId: original.id, instanceCode: original.code };
        // Hồ sơ gốc gắn công việc dự án: công việc mới nối về công việc cũ.
        const originalWorkItemId =
          original.workspaceLink?.workItemId ??
          (original.sourceType === 'workspace_work_item' ? original.sourceId : undefined);
        if (instance.workspaceLink && originalWorkItemId) {
          instance.workspaceLink.adjustmentOfWorkItemId = originalWorkItemId;
        }
        original.activity.unshift({
          id: this.ids.next(),
          action: 'comment',
          actorId: actor.userId,
          actorName: actor.displayName,
          summary: `Đã lập hồ sơ điều chỉnh ${instance.code}.`,
          createdAt: now,
        });
      }
      const firstStep = instance.steps.find((step) => step.id === instance.currentStepId);
      if (firstStep && startCheck) firstStep.materialCheck = startCheck;
      this.applyAssetTaskTemplate(instance, assetTemplate);

      state.instances.push(instance);
      state.idempotency[idempotencyKey] = instance.id;

      let auto: ProcedureAutoCompleteOutcome | undefined;
      if (input.autoCompleteInitiatorStep) {
        const skipReason = autoUnavailable ?? this.autoCompleteSkipReason(instance, autoActor);
        if (skipReason || !autoActor) {
          auto = { status: 'skipped', warning: skipReason ?? 'Không xác định được người khởi tạo.' };
        } else {
          // Cùng giao dịch với việc tạo hồ sơ: lỗi (thiếu thuộc tính bắt buộc của
          // bước S...) làm hỏng cả hai, không để lại hồ sơ nửa vời.
          this.applyActionInState(
            state,
            autoActor,
            instance.id,
            { action: 'complete', idempotencyKey: autoCompleteKey(input.idempotencyKey) },
            undefined,
            startManagers.managers,
            'Hoàn thành bước S khi gửi đơn (tự động)',
          );
          auto = { status: 'completed' };
        }
      }
      return { instance, auto };
    });

    // Bước hiện tại của hồ sơ vừa mở (bước đầu, hoặc bước mới tới sau khi S tự hoàn thành): kiểm tồn và giữ chỗ vật tư
    // ngay như `applyAction` làm, không đợi ai bấm.
    let finalInstance = result.instance;
    if (finalInstance.status === 'running') {
      const arrived = finalInstance.steps.find((step) => step.id === finalInstance.currentStepId);
      if (arrived?.materials?.length && this.needsMaterialHold(arrived, true)) {
        const refreshed = await this.holdStepMaterials(
          actor.tenantId,
          finalInstance.id,
          arrived.id,
          arrived.materialCheck,
        ).catch((error) => {
          this.logger.warn(`Không giữ được vật tư cho hồ sơ ${finalInstance.code}: ${errorText(error)}`);
          return undefined;
        });
        if (refreshed) finalInstance = refreshed;
      }
    }
    return { instance: this.withAuthorization(finalInstance, actor), autoComplete: result.auto };
  }

  /**
   * Lý do KHÔNG tự hoàn thành bước S (undefined = đủ điều kiện): bước đầu phải
   * chỉ có vai S và người khởi tạo phải khớp phân công S đó.
   */
  private autoCompleteSkipReason(
    instance: ProcedureInstance,
    initiator: ProcedureActor | undefined,
  ): string | undefined {
    const first = instance.steps.find((step) => step.id === instance.currentStepId);
    if (!first) return 'Hồ sơ không có bước đầu.';
    const stages = runtimeStages(first.assignments);
    if (stages.length !== 1 || stages[0] !== 'S') {
      return `Bước đầu “${first.name}” không chỉ có vai S nên đơn dừng chờ người nộp.`;
    }
    if (!initiator) return 'Không xác định được người khởi tạo.';
    if (!deriveProcedureAuthorization(instance, initiator).availableActions.includes('complete')) {
      return `Người khởi tạo không khớp phân công S của bước “${first.name}” nên đơn dừng chờ người nộp.`;
    }
    return undefined;
  }

  /** Giá trị thuộc tính cấp quy trình nhập lúc mở hồ sơ, kiểm theo định nghĩa. */
  private startAttributeValues(
    definition: ProcedureDefinition,
    values: Record<string, ProcedureAttributeValue> | undefined,
    userId: string,
    now: string,
  ): Record<string, ProcedureAttributeValueRecord> | undefined {
    const entries = Object.entries(values ?? {});
    if (!entries.length) return undefined;
    const firstStepId = firstFlowStepId(buildFlowIndex(definition.steps, definition.gateways));
    const firstStepKey = definition.steps.find((step) => step.id === firstStepId)?.key ?? '';
    const records: Record<string, ProcedureAttributeValueRecord> = {};
    for (const [code, raw] of entries) {
      const attribute = (definition.attributes ?? []).find((item) => item.code === code);
      if (!attribute) {
        throw new ProcedureEngineError('validation', `Quy trình không có thuộc tính “${code}”.`);
      }
      if (!isAttributeEnterableAt(attribute, firstStepKey)) {
        throw new ProcedureEngineError(
          'validation',
          `“${attribute.name}” không nhập ở bước đầu nên không nhập được lúc mở hồ sơ.`,
        );
      }
      const value = normalizeAttributeValue(attribute, raw);
      if (value) {
        records[attributeValueKey({ scope: 'process', code })] = { value, enteredBy: userId, enteredAt: now };
      }
    }
    return records;
  }

  /**
   * Định nghĩa đã công bố cho module khác (HRM) đọc qua API nội bộ.
   *
   * Module khác không được đọc bảng của Procedure; đây là hợp đồng đọc duy nhất.
   * Trả bản chụp đang hiệu lực để bên gọi lưu lại và đối chiếu lúc khởi tạo.
   */
  async getPublishedDefinitionForService(
    tenantId: string,
    definitionId: string,
  ): Promise<ProcedureDefinition> {
    const state = await this.store.read(tenantId);
    const definition = state.definitions.find(
      (item) => item.id === definitionId && item.status === 'published',
    );
    if (!definition) {
      throw new ProcedureEngineError(
        'not_found',
        'Quy trình chưa có phiên bản công bố.',
      );
    }
    return structuredClone(definition);
  }

  /** Tiến độ một hồ sơ cho module khác (API nội bộ, xác thực bằng service token). */
  async getInstanceProgressForService(
    tenantId: string,
    instanceId: string,
    actorUserId?: string,
  ): Promise<ProcedureInstanceProgress> {
    const state = await this.store.read(tenantId);
    const instance = state.instances.find((item) => item.id === instanceId);
    if (!instance || instance.deletion) {
      throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ quy trình.');
    }
    // Số tệp minh chứng theo đầu việc (bảng đính kèm riêng); lỗi/không có kho tệp thì bỏ evidenceCount.
    const evidenceCounts = new Map<string, number>();
    if (this.attachments) {
      const counter = this.attachments;
      await Promise.all(
        (instance.subtasks ?? [])
          .filter((subtask) => subtask.status !== 'cancelled')
          .map(async (subtask) => {
            try {
              evidenceCounts.set(subtask.id, await counter.countForSubtask(tenantId, instance.id, subtask.id));
            } catch {
              // Không đếm được thì vắng trường, không làm hỏng API tiến độ.
            }
          }),
      );
    }
    const progress = buildInstanceProgress(instance, evidenceCounts);
    if (!actorUserId?.trim() || !this.initiatorActors) return progress;
    // canAct: người dùng này đang được giao bước hiện tại (có thao tác duyệt/hoàn thành/trả lại).
    // Không xác định được người dùng trong sơ đồ tổ chức thì canAct=false (không đoán).
    const actor = await this.initiatorActors.resolve(tenantId, actorUserId.trim());
    const actions = actor && instance.status === 'running'
      ? deriveProcedureAuthorization(instance, actor).availableActions
      : [];
    return {
      ...progress,
      canAct: actions.some((action) => ['complete', 'approve', 'reject', 'return'].includes(action)),
    };
  }

  /** Các bước đã lọc của một hồ sơ cho Workspace (API nội bộ); không kèm bình luận hay thuộc tính. */
  async getInstanceStepOverviewForService(
    tenantId: string,
    instanceId: string,
  ): Promise<ProcedureInstanceStepOverview> {
    const state = await this.store.read(tenantId);
    const instance = state.instances.find((item) => item.id === instanceId);
    if (!instance || instance.deletion) {
      throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ quy trình.');
    }
    return buildInstanceStepOverview(instance);
  }

  /**
   * Trong các hồ sơ `instanceIds` (tối đa 100), những hồ sơ đang chạy mà người dùng này đang được giao bước hiện tại
   * (có thể duyệt / hoàn thành / từ chối / trả lại). Dùng cùng phép phân quyền với `canAct` nên HRM đưa đúng các đơn
   * người này xử lý được vào danh sách duyệt, kể cả khi họ là người dự phòng chứ không phải quản lý trực tiếp.
   * Không xác định được người dùng trong sơ đồ tổ chức thì trả rỗng (không đoán).
   */
  async getActionableInstanceIdsForService(
    tenantId: string,
    actorUserId: string,
    instanceIds: readonly string[],
  ): Promise<string[]> {
    const ids = [...new Set((instanceIds ?? []).filter((id) => typeof id === 'string' && id.trim()))];
    if (!actorUserId?.trim()) return [];
    if (ids.length > 100) throw new ProcedureEngineError('validation', 'Tối đa 100 mã hồ sơ mỗi lần.');
    if (!ids.length || !this.initiatorActors) return [];
    // Cùng cách dựng người như khi duyệt: người chưa xếp sơ đồ được giao đích danh cũng phải thấy hồ sơ của mình.
    const actor = await this.initiatorActors.resolve(tenantId, actorUserId.trim(), undefined, { includeUnplaced: true });
    if (!actor) return [];
    const wanted = new Set(ids);
    const state = await this.store.read(tenantId);
    return state.instances
      .filter((item) => wanted.has(item.id) && item.status === 'running' && !item.deletion)
      .filter((item) => {
        const auth = deriveProcedureAuthorization(item, actor);
        // Bước S là bước nộp lại đơn của người khởi tạo, không phải việc duyệt/xử lý hồ sơ trong hàng chờ duyệt.
        if (auth.currentRoleStage === 'S') return false;
        return auth.availableActions.some((action) =>
          ['complete', 'approve', 'reject', 'return'].includes(action),
        );
      })
      .map((item) => item.id);
  }

  /** HRM hỏi: người dùng này tham gia (khởi tạo, được giao ở bất kỳ bước nào, được uỷ quyền) hồ sơ nào trong các mã này. */
  async getParticipatingInstanceIdsForService(
    tenantId: string,
    actorUserId: string,
    instanceIds: readonly string[],
  ): Promise<string[]> {
    const ids = [...new Set((instanceIds ?? []).filter((id) => typeof id === 'string' && id.trim()))];
    if (!actorUserId?.trim()) return [];
    if (ids.length > 100) throw new ProcedureEngineError('validation', 'Tối đa 100 mã hồ sơ mỗi lần.');
    if (!ids.length || !this.initiatorActors) return [];
    const actor = await this.initiatorActors.resolve(tenantId, actorUserId.trim());
    if (!actor) return [];
    const wanted = new Set(ids);
    const state = await this.store.read(tenantId);
    return state.instances
      .filter((item) => wanted.has(item.id) && isProcedureParticipant(item, actor))
      .map((item) => item.id);
  }

  /** Đối soát: trạng thái và bước hiện tại của tối đa 100 hồ sơ; id không tồn tại bị bỏ qua. */
  async getInstanceStatusesForService(
    tenantId: string,
    instanceIds: readonly string[],
  ): Promise<ProcedureInstanceStatusEntry[]> {
    const ids = [...new Set((instanceIds ?? []).filter((id) => typeof id === 'string' && id.trim()))];
    if (!ids.length || ids.length > 100) {
      throw new ProcedureEngineError('validation', 'Cần từ 1 đến 100 mã hồ sơ.');
    }
    const wanted = new Set(ids);
    const state = await this.store.read(tenantId);
    return state.instances
      .filter((item) => wanted.has(item.id) && !item.deletion)
      .map(buildInstanceStatusEntry);
  }

  /**
   * Mọi đơn vật tư xuất kho của tenant cho Kho (service token, chỉ đọc). Thủ kho
   * phải xử lý toàn bộ yêu cầu cấp vật tư nên không lọc theo người tham gia như
   * workspace; Kho tự kiểm quyền của người xem. Mới nhất trước.
   */
  async listIssueMaterialOrdersForService(tenantId: string): Promise<ProcedureIssueMaterialOrder[]> {
    return this.listMaterialOrdersForService(tenantId, 'issue');
  }

  /**
   * Mọi đơn mua của tenant cho Kho nhập mua theo hồ sơ (service token, chỉ đọc): cùng dạng đơn xuất, thêm cờ hồ sơ
   * mua đã đủ người duyệt. Đơn xuất không đổi gì (`listIssueMaterialOrdersForService`).
   */
  async listPurchaseMaterialOrdersForService(tenantId: string): Promise<ProcedurePurchaseMaterialOrder[]> {
    const state = await this.store.read(tenantId);
    const byCode = new Map(
      state.instances.filter((item) => !item.deletion).map((item) => [item.code, item] as const),
    );
    return (await this.listMaterialOrdersForService(tenantId, 'purchase', state)).map((order) => {
      const child = order.orderCode ? byCode.get(order.orderCode) : undefined;
      return {
        ...order,
        approvalsComplete: child ? procedureApprovalsComplete(child.status, buildApprovalSummary(child)) : false,
      };
    });
  }

  private async listMaterialOrdersForService(
    tenantId: string,
    kind: 'issue' | 'purchase',
    loaded?: ProcedureTenantState,
  ): Promise<ProcedureIssueMaterialOrder[]> {
    const state = loaded ?? (await this.store.read(tenantId));
    const byCode = new Map(
      state.instances.filter((item) => !item.deletion).map((item) => [item.code, item] as const),
    );
    const items: ProcedureIssueMaterialOrder[] = [];
    for (const parent of state.instances) {
      if (parent.deletion) continue;
      for (const order of parent.materialOrders ?? []) {
        if (order.kind !== kind) continue;
        const child = byCode.get(order.code);
        items.push({
          orderCode: order.code,
          createdAt: order.createdAt,
          lines: order.lines,
          ...(child
            ? { instanceId: child.id, instanceTitle: child.title, instanceStatus: child.status }
            : {}),
          parentInstanceId: parent.id,
          parentCode: parent.code,
          parentTitle: parent.title,
          ...(parent.assetCode ? { assetCode: parent.assetCode } : {}),
        });
      }
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * Kho vừa ghi sổ chứng từ xuất theo yêu cầu cấp vật tư (`inventory.stock.issued`
   * có nguồn là hồ sơ Quy trình): ghi lời báo đã cấp vào hồ sơ yêu cầu và hồ sơ cha
   * đã xin vật tư, để người xin biết hàng đã ra kho. Lời báo của hệ thống nên ghi
   * được cả khi hồ sơ đã kết thúc. Nhận trùng thì bỏ qua theo id chứng từ; chứng từ
   * đảo và chứng từ không trỏ tới hồ sơ Quy trình cũng bỏ qua.
   */
  async applyInventoryStockIssued(tenantId: string, payload: ProcedureInventoryStockIssuedPayload): Promise<void> {
    if (!payload || payload.sourceType !== PROCEDURE_INVENTORY_SOURCE_TYPE || !payload.sourceId) return;
    if (payload.reversesDocumentId || !payload.documentId) return;
    const sourceId = payload.sourceId;
    await this.store.transaction(tenantId, (state) => {
      const key = `inventory:issued:${payload.documentId}`;
      if (state.idempotency[key]) return;
      const child = state.instances.find((item) => item.id === sourceId && !item.deletion);
      if (!child) return;
      const parent =
        child.sourceType === 'auto_from_parent' && child.sourceId
          ? state.instances.find((item) => item.id === child.sourceId && !item.deletion)
          : undefined;
      const now = this.clock.now().toISOString();
      const detail = (payload.lines ?? []).map((line) => `${line.materialCode} ${line.quantity}`).join(', ');
      const summary = `Kho đã cấp vật tư theo yêu cầu ${child.code}: chứng từ ${payload.documentCode}, kho ${payload.warehouseCode}${
        detail ? ` (${detail})` : ''
      }.`;
      state.idempotency[key] = child.id;
      for (const [index, instance] of [child, ...(parent ? [parent] : [])].entries()) {
        instance.activity.unshift({
          id: this.ids.next(),
          action: 'comment',
          actorId: payload.actorUserId ?? PROCEDURE_SYSTEM_ACTOR_ID,
          actorName: 'Kho',
          summary,
          createdAt: now,
          stepInstanceId: instance.currentStepId,
          // actions.idempotency_key là NOT NULL UNIQUE; mỗi hồ sơ một khoá riêng.
          idempotencyKey: `${key}:${index}`,
        });
      }
    });
  }

  /**
   * Dựng và công bố một định nghĩa do phân hệ khác quản lý (service token; ví dụ luồng duyệt của Kinh doanh). Mỗi lần
   * phân hệ nguồn đổi sơ đồ là một định nghĩa MỚI (cùng `source` + `ref`, `version` tăng): hồ sơ đang chạy giữ định nghĩa cũ,
   * hồ sơ mới dùng bản mới. Gọi lại cùng `source`/`ref`/`version` trả lại bản đã có (idempotent). Bản cũ không còn hồ sơ
   * chạy và đã quá một ngày thì lưu trữ cho gọn. Mọi luật công bố vẫn áp như quy trình người dùng tự dựng.
   */
  async createManagedDefinition(
    tenantId: string,
    input: CreateManagedProcedureDefinitionRequest,
  ): Promise<{ id: string; code: string; name: string; version: number }> {
    const source = input?.source?.trim().toLowerCase();
    const ref = input?.ref?.trim();
    if (!source || !/^[a-z][a-z0-9_-]{0,31}$/.test(source)) {
      throw new ProcedureEngineError('validation', 'source không hợp lệ.');
    }
    if (!ref || ref.length > 80) throw new ProcedureEngineError('validation', 'ref là bắt buộc.');
    if (!Number.isInteger(input.version) || input.version < 1) {
      throw new ProcedureEngineError('validation', 'version phải là số nguyên dương.');
    }
    if (!input.definition || typeof input.definition !== 'object') {
      throw new ProcedureEngineError('validation', 'Thiếu nội dung định nghĩa.');
    }
    const systemActor: ProcedureActor = {
      tenantId,
      userId: PROCEDURE_SYSTEM_ACTOR_ID,
      membershipId: PROCEDURE_SYSTEM_ACTOR_ID,
      displayName: `Hệ thống (${source})`,
      canDesign: true,
      canPublish: true,
      canCreateInstances: false,
      isOverride: false,
      organizationUnitIds: [],
      positionIds: [],
    };
    const existing = (await this.store.read(tenantId)).definitions.find(
      (item) => item.managedBy?.source === source && item.managedBy.ref === ref && item.managedBy.version === input.version && !item.deletedAt,
    );
    let definition = existing;
    if (!definition) {
      definition = await this.createDefinition(
        systemActor,
        { ...input.definition, category: PROCEDURE_MANAGED_CATEGORY },
        { source, ref, version: input.version },
      );
    }
    if (definition.status === 'draft') {
      definition = await this.publishDefinition(systemActor, definition.id, { allowManaged: true });
    }
    const created = definition;
    await this.retireSupersededManaged(tenantId, source, ref, created.id).catch((error) => {
      this.logger.warn(`Không lưu trữ được bản cũ của ${source}:${ref}: ${errorText(error)}`);
    });
    return { id: created.id, code: created.code, name: created.name, version: input.version };
  }

  /** Lọc giá trị thuộc tính cấp quy trình theo định nghĩa: bỏ khoá lạ và lựa chọn ngoài danh sách (xem `createInstance`). */
  private async supportedAttributeValues(
    tenantId: string,
    definitionId: string,
    values: Record<string, ProcedureAttributeValue>,
  ): Promise<Record<string, ProcedureAttributeValue>> {
    const definition = (await this.store.read(tenantId)).definitions.find((item) => item.id === definitionId);
    if (!definition) return values;
    const kept: Record<string, ProcedureAttributeValue> = {};
    for (const [key, value] of Object.entries(values)) {
      if (key.startsWith('step:')) {
        kept[key] = value;
        continue;
      }
      const code = key.startsWith('process:') ? key.slice('process:'.length) : key;
      const attribute = (definition.attributes ?? []).find((item) => item.code === code);
      if (!attribute) continue;
      const raw: unknown = value && typeof value === 'object' && 'value' in value ? (value as { value: unknown }).value : value;
      if (attribute.type === 'select' && !attribute.options?.some((option) => option.code === raw)) continue;
      kept[key] = value;
    }
    return kept;
  }

  /** Lưu trữ bản cũ của một định nghĩa do phân hệ khác quản lý: không còn hồ sơ chạy và đã quá một ngày. */
  private async retireSupersededManaged(tenantId: string, source: string, ref: string, keepId: string): Promise<void> {
    const cutoff = this.clock.now().getTime() - 24 * 60 * 60 * 1000;
    await this.store.transaction(tenantId, (state) => {
      for (const definition of state.definitions) {
        if (definition.id === keepId || definition.status !== 'published' || definition.deletedAt) continue;
        if (definition.managedBy?.source !== source || definition.managedBy.ref !== ref) continue;
        if (Date.parse(definition.updatedAt) > cutoff) continue;
        if (state.instances.some((item) => item.definitionId === definition.id && item.status === 'running')) continue;
        definition.status = 'archived';
        definition.updatedAt = this.clock.now().toISOString();
      }
    });
  }

  async createInstance(
    tenantId: string,
    input: CreateProcedureInstanceRequest,
  ): Promise<CreateProcedureInstanceResponse> {
    // External API to create procedure instance from Maintenance or other modules
    // Used as: POST /v1/instances with CreateProcedureInstanceRequest
    if (!input.definitionId?.trim()) {
      throw new ProcedureEngineError(
        'validation',
        'definitionId là bắt buộc.',
      );
    }
    if (!input.idempotencyKey?.trim()) {
      throw new ProcedureEngineError(
        'validation',
        'idempotencyKey là bắt buộc.',
      );
    }
    if (input.autoCompleteInitiatorStep && !AUTO_COMPLETE_SOURCE_TYPES.includes(input.sourceType as string)) {
      throw new ProcedureEngineError(
        'validation',
        `autoCompleteInitiatorStep chỉ nhận khi sourceType là ${AUTO_COMPLETE_SOURCE_TYPES.join(', ')}.`,
      );
    }

    // Nguồn Bán hàng (`crm_*`) gửi giá trị suy ra từ chứng từ: thuộc tính không còn trong định nghĩa, hoặc lựa chọn không có
    // trong danh sách (người phụ trách, nhóm khách chưa được điều kiện nào nhắc tới), được bỏ qua thay vì làm hỏng việc
    // gửi duyệt. Giá trị bị bỏ là giá trị không điều kiện nào dùng tới nên không đổi nhánh được chọn.
    const attributeValues =
      typeof input.sourceType === 'string' && input.sourceType.startsWith('crm_') && input.attributeValues
        ? await this.supportedAttributeValues(tenantId, input.definitionId, input.attributeValues)
        : input.attributeValues;

    // A service, not a person, is starting this. initiated_by is a uuid column,
    // so the provenance goes to sourceType/sourceId rather than into the actor id.
    const systemActor: ProcedureActor = {
      tenantId,
      userId: PROCEDURE_SYSTEM_ACTOR_ID,
      membershipId: PROCEDURE_SYSTEM_ACTOR_ID,
      displayName: `Hệ thống (${input.sourceType ?? 'service'})`,
      // Starts work orders on behalf of another module, but never designs
      // definitions — that stays a human, tenant-admin action.
      canDesign: false,
      canPublish: false,
      canCreateInstances: true,
      isOverride: true,
      organizationUnitIds: [],
      positionIds: [],
    };

    const { instance, autoComplete } = await this.startInstanceDetailed(systemActor, {
      definitionId: input.definitionId,
      title: input.title || `Công việc từ ${input.sourceType || 'API'}`,
      idempotencyKey: `${input.sourceType || 'external'}:${input.idempotencyKey}`,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      sourceSummary: input.sourceSummary,
      assetCode: input.assetCode?.trim() || undefined,
      initiatedBy: input.initiatedBy,
      initiatedByName: input.initiatedByName,
      attributeValues,
      expectedDefinitionSnapshot: input.expectedDefinitionSnapshot,
      autoCompleteInitiatorStep: input.autoCompleteInitiatorStep,
      createdOnBehalfBy: parseCreatedOnBehalfBy(input.createdOnBehalfBy),
      ...parseObservers(input.observerIds),
    });

    const current = instance.steps.find((step) => step.id === instance.currentStepId);
    const assignees = current
      ? [
          ...new Set(
            current.assignments
              .filter((assignment) => !current.currentRoleStage || assignment.role === current.currentRoleStage)
              .map((assignment) => assignment.subjectLabel?.trim())
              .filter((label): label is string => !!label),
          ),
        ]
      : [];
    return {
      id: instance.id,
      code: instance.code,
      status: instance.status,
      currentStepId: current?.id,
      currentStepName: current?.name,
      currentRoleStage: current?.currentRoleStage,
      currentAssigneeName: assignees.length ? assignees.join(', ') : undefined,
      sequence: instanceSequence(instance),
      ...(autoComplete
        ? {
            autoComplete,
            warnings: autoComplete.warning ? [autoComplete.warning] : undefined,
          }
        : {}),
    };
  }

  /**
   * Module nguồn cập nhật thông tin nguồn của hồ sơ khi chứng từ đổi (service token, D3-31). Chỉ là thông tin hiển
   * thị: hồ sơ đã kết thúc vẫn cập nhật được, không ghi nhật ký bước, không đổi luồng. `null` là xoá.
   */
  async updateSourceSummaryForService(
    tenantId: string,
    instanceId: string,
    input: unknown,
  ): Promise<{ readonly id: string; readonly sourceSummary: ProcedureSourceSummary | null }> {
    const sourceSummary = parseSourceSummary(input);
    const current = (await this.store.read(tenantId)).instances.find((candidate) => candidate.id === instanceId);
    if (!current || current.deletion) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
    // Không đổi thì không mở transaction: transaction ghi lại toàn bộ state của tenant.
    if (JSON.stringify(current.sourceSummary ?? null) === JSON.stringify(sourceSummary)) {
      return { id: current.id, sourceSummary };
    }
    return this.store.transaction(tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance || instance.deletion) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      if (sourceSummary) instance.sourceSummary = sourceSummary;
      else delete instance.sourceSummary;
      return { id: instance.id, sourceSummary };
    });
  }

  /**
   * Phân hệ nguồn huỷ hồ sơ khi chứng từ gốc không còn (ví dụ CRM xoá báo giá đang chờ duyệt). Chỉ hồ sơ đang chạy:
   * chuyển Đã huỷ (bước hiện tại cũng huỷ), ghi lịch sử kèm lý do; diff trạng thái phát `procedure.instance.completed`
   * (status `cancelled`) như khi người dùng huỷ. Gọi lại khi đã huỷ thì trả kết quả cũ; hồ sơ đã kết thúc khác thì 409.
   */
  async cancelInstanceForService(
    tenantId: string,
    instanceId: string,
    input: { readonly reason?: unknown; readonly actorUserId?: unknown; readonly actorName?: unknown } | undefined,
  ): Promise<{ readonly id: string; readonly status: ProcedureInstance['status'] }> {
    const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 3) throw new ProcedureEngineError('validation', 'Cần ghi lý do huỷ hồ sơ (ít nhất 3 ký tự).');
    if (reason.length > 1000) throw new ProcedureEngineError('validation', 'Lý do huỷ hồ sơ tối đa 1000 ký tự.');
    const actorId = typeof input?.actorUserId === 'string' && input.actorUserId.trim() ? input.actorUserId.trim() : 'system';
    const actorName = typeof input?.actorName === 'string' && input.actorName.trim() ? input.actorName.trim().slice(0, 200) : 'Phân hệ nguồn';
    const result = await this.store.transaction(tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance || instance.deletion) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      if (instance.status === 'cancelled') return { id: instance.id, status: instance.status };
      if (instance.status !== 'running') throw new ProcedureEngineError('conflict', 'Hồ sơ đã kết thúc, không huỷ được.');
      const now = this.clock.now().toISOString();
      for (const step of instance.steps) retireStepReservations(instance, step);
      instance.status = 'cancelled';
      instance.completedAt = now;
      const current = instance.steps.find((step) => step.id === instance.currentStepId);
      if (current && current.status !== 'completed') {
        current.status = 'cancelled';
        current.completedAt = now;
      }
      instance.activity.unshift({
        id: this.ids.next(),
        action: 'cancel',
        actorId,
        actorName,
        summary: 'Phân hệ nguồn đã huỷ hồ sơ.',
        comment: reason,
        createdAt: now,
      });
      return { id: instance.id, status: instance.status };
    });
    await this.flushReservationReleases(tenantId, [instanceId]);
    return result;
  }

  /**
   * Quản lý trực tiếp của người khởi tạo vừa đổi (lệnh điều động có hiệu lực / đổi ngày / huỷ): hồ sơ đang chạy của người đó mà
   * bước hiện tại là bước "quản lý trực tiếp của người khởi tạo" CHƯA có ai quyết định thì giao lại theo chuỗi quản lý hôm nay.
   * Bước đã qua, bước đã có người duyệt một phần, bước đang theo duyệt ngoại lệ thì giữ nguyên. Trả về id các hồ sơ đã giao lại.
   */
  async refreshInitiatorManagersForService(tenantId: string, userId: string): Promise<{ readonly refreshed: string[] }> {
    const snapshot = await this.store.read(tenantId);
    const waiting = (instance: ProcedureInstance) => {
      if (instance.status !== 'running' || instance.deletion || instance.initiatedBy !== userId) return undefined;
      const step = instance.steps.find((candidate) => candidate.id === instance.currentStepId);
      if (!step?.dynamicAssignments?.length || step.exceptionOriginalAssignments || step.stageDecisions?.length) return undefined;
      if (!['ready', 'active'].includes(step.status)) return undefined;
      return step;
    };
    const candidates = snapshot.instances.filter((instance) => waiting(instance));
    const refreshed: string[] = [];
    for (const candidate of candidates) {
      const managers = (await this.loadManagers(tenantId, userId, candidate.initiatorPositionId, true)).managers;
      if (!managers) continue;
      await this.store.transaction(tenantId, (state) => {
        const instance = state.instances.find((item) => item.id === candidate.id);
        const step = instance ? waiting(instance) : undefined;
        if (!instance || !step) return;
        const before = JSON.stringify(step.assignments.map((item) => [item.subjectType, item.subjectId]));
        const now = this.clock.now().toISOString();
        restoreDynamicAssignments(step);
        resolveDynamicAssignments(instance, step, managers, now);
        const after = step.assignments.map((item) => [item.subjectType, item.subjectId]);
        if (JSON.stringify(after) === before) return;
        const labels = [...new Set(step.assignments.filter((item) => item.role !== 'S').map((item) => item.subjectLabel).filter(Boolean))];
        instance.activity.unshift({
          id: this.ids.next(),
          action: 'manager_refresh',
          actorId: PROCEDURE_SYSTEM_ACTOR_ID,
          actorName: 'Hệ thống',
          summary: `Quản lý trực tiếp của người khởi tạo thay đổi (lệnh điều động): bước "${step.name}" giao lại cho ${
            labels.join(', ') || 'quản lý mới'
          }.`,
          createdAt: now,
        });
        refreshed.push(instance.id);
      });
    }
    return { refreshed };
  }

  /**
   * Hands the caller's claim on a step to someone else.
   *
   * The inherited roles are captured now, from the delegator's own matches: their
   * org units are known at this moment but not when the delegatee later acts.
   */
  async delegate(
    actor: ProcedureActor,
    instanceId: string,
    input: CreateProcedureDelegationRequest,
  ): Promise<ProcedureInstance> {
    if (!input.delegatedTo?.trim()) {
      throw new ProcedureEngineError('validation', 'Cần chọn người được uỷ quyền.');
    }
    if (input.delegatedTo.trim() === actor.userId) {
      throw new ProcedureEngineError('validation', 'Không thể uỷ quyền cho chính mình.');
    }

    const result = await this.store.transaction(actor.tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance) {
        throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      }
      if (instance.status !== 'running') {
        throw new ProcedureEngineError('conflict', 'Hồ sơ không còn chạy.');
      }

      const step = input.stepInstanceId
        ? instance.steps.find((candidate) => candidate.id === input.stepInstanceId)
        : instance.steps.find((candidate) => candidate.id === instance.currentStepId);
      if (!step) {
        throw new ProcedureEngineError('not_found', 'Không tìm thấy bước cần uỷ quyền.');
      }

      // Only what the delegator actually holds can be handed on. An override may
      // delegate on anyone's behalf, so it takes every role present on the step.
      const roles = actor.isOverride
        ? [...new Set(step.assignments.map((assignment) => assignment.role))]
        : [
            ...new Set(
              step.assignments
                .filter((assignment) => matchesProcedureAssignment(assignment, actor))
                .map((assignment) => assignment.role),
            ),
          ];
      if (roles.length === 0) {
        throw new ProcedureEngineError(
          'forbidden',
          'Bạn không giữ vai trò nào ở bước này để uỷ quyền.',
        );
      }

      const now = this.clock.now().toISOString();
      instance.delegations = [
        ...(instance.delegations ?? []),
        {
          id: this.ids.next(),
          stepInstanceId: step.id,
          delegatedBy: actor.userId,
          delegatedByName: actor.displayName,
          delegatedTo: input.delegatedTo.trim(),
          roles,
          reason: input.reason?.trim() || undefined,
          createdAt: now,
        },
      ];

      instance.activity.unshift({
        id: this.ids.next(),
        action: 'comment',
        actorId: actor.userId,
        actorName: actor.displayName,
        summary: `Uỷ quyền vai trò ${roles.join(', ')} tại bước “${step.name}”.`,
        comment: input.reason?.trim() || undefined,
        createdAt: now,
        stepInstanceId: step.id,
        idempotencyKey: `delegate:${instance.id}:${step.id}:${input.delegatedTo.trim()}:${now}`,
      });

      return instance;
    });
    return this.withAuthorization(result, actor);
  }

  /**
   * Replaces the Role E decomposition for the current step.
   *
   * Weights must total exactly 100. This is enforced here rather than at publish
   * because subtasks are runtime entities — at definition time none exist yet.
   */
  /**
   * Vai E chọn THIẾT BỊ cho hồ sơ, ngay lúc chạy.
   *
   * Thiết bị không còn khai lúc thiết kế ma trận: một quy trình bảo trì dùng
   * chung cho cả dãy máy, khai cứng lúc thiết kế thì mọi phiếu sinh ra đều trỏ
   * về đúng một máy. Người trực tiếp làm mới biết hôm nay đang làm máy nào.
   *
   * Chọn xong thì nạp luôn đầu việc của thiết bị đó vào bản sao trong hồ sơ, nên
   * `subtasksFromTemplate` phía sau không cần biết đầu việc đến từ đâu.
   *
   * Phiếu do Bảo trì sinh ra đã mang sẵn `assetCode` nên không phải chọn lại;
   * đổi vẫn được nếu hiện trường khác với kế hoạch.
   */
  async setInstanceAsset(
    actor: ProcedureActor,
    instanceId: string,
    assetCode: string,
  ): Promise<ProcedureInstance> {
    const code = assetCode?.trim();
    if (!code) {
      throw new ProcedureEngineError('validation', 'Cần chọn thiết bị.');
    }

    const snapshot = (await this.store.read(actor.tenantId)).instances.find(
      (candidate) => candidate.id === instanceId,
    );
    if (!snapshot) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
    if (snapshot.status !== 'running') {
      throw new ProcedureEngineError('conflict', 'Hồ sơ không còn chạy.');
    }
    const authorization = deriveProcedureAuthorization(snapshot, actor);
    if (!authorization.canManageSubtasks) {
      throw new ProcedureEngineError(
        'forbidden',
        'Chỉ vai trò E ở bước hiện tại mới chọn được thiết bị.',
      );
    }

    // Đọc NGOÀI transaction: một lượt gọi sang Kho, giữ trong transaction thì
    // connection pg bị treo suốt thời gian chờ mạng.
    const template = await this.inventoryTasks
      ?.resolveAssetTaskTemplate(actor.tenantId, code)
      .catch(() => undefined);

    const result = await this.store.transaction(actor.tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      instance.assetCode = code;
      this.applyAssetTaskTemplate(instance, template);
      return instance;
    });
    return this.withAuthorization(result, actor);
  }

  async setSubtasks(
    actor: ProcedureActor,
    instanceId: string,
    input: SetProcedureSubtasksRequest,
  ): Promise<ProcedureInstance> {
    // Tra tên/đơn vị vật tư NGOÀI transaction: mỗi mã là một lượt gọi sang Kho,
    // để trong transaction thì một lần phân rã mười đầu việc sẽ giữ connection
    // pg suốt mười lượt chờ mạng.
    const materialCatalog = await this.resolveSubtaskMaterials(actor.tenantId, input.items);

    const result = await this.store.transaction(actor.tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      if (instance.status !== 'running') {
        throw new ProcedureEngineError('conflict', 'Hồ sơ không còn chạy.');
      }

      const step = instance.steps.find((candidate) => candidate.id === instance.currentStepId);
      if (!step) this.noCurrentStep();

      const authorization = deriveProcedureAuthorization(instance, actor);
      if (!authorization.canManageSubtasks) {
        throw new ProcedureEngineError(
          'forbidden',
          'Chỉ vai trò E ở bước hiện tại mới được phân rã công việc.',
        );
      }

      const items = input.items?.length
        ? input.items
        : this.subtasksFromTemplate(step);
      if (!items.length) {
        throw new ProcedureEngineError(
          'validation',
          'Cần ít nhất một đầu việc, hoặc thiết bị nguồn phải có sẵn danh sách đầu việc.',
        );
      }

      for (const item of items) {
        if (!item.title?.trim()) {
          throw new ProcedureEngineError('validation', 'Đầu việc phải có tên.');
        }
        if (!Number.isFinite(item.weight) || item.weight <= 0) {
          throw new ProcedureEngineError(
            'validation',
            `Trọng số của “${item.title}” phải là số dương.`,
          );
        }
      }

      // Compare in hundredths to avoid float drift on values like 33.33.
      const total = Math.round(items.reduce((sum, item) => sum + item.weight, 0) * 100);
      if (total !== 10_000) {
        throw new ProcedureEngineError(
          'validation',
          `Tổng trọng số các đầu việc phải bằng 100, hiện là ${total / 100}.`,
        );
      }

      // Chế độ chạy thuộc về bước, không thuộc từng đầu việc. Bỏ trống thì giữ
      // nguyên chế độ đang có, để lần phân rã lại không âm thầm đổi luật.
      if (input.executionMode) {
        if (input.executionMode !== 'parallel' && input.executionMode !== 'sequential') {
          throw new ProcedureEngineError('validation', 'Chế độ chạy đầu việc không hợp lệ.');
        }
        step.subtaskExecutionMode = input.executionMode;
      }

      const now = this.clock.now().toISOString();
      // Subtasks of other steps stay untouched; only this step is redecomposed.
      const others = (instance.subtasks ?? []).filter(
        (subtask) => subtask.stepInstanceId !== step.id,
      );
      instance.subtasks = [
        ...others,
        // Thứ tự trong mảng chính là thứ tự chạy khi bước ở chế độ tuần tự.
        ...items.map((item, index) => ({
          id: this.ids.next(),
          instanceId: instance.id,
          stepInstanceId: step.id,
          title: item.title.trim(),
          order: index + 1,
          assigneeId: item.assigneeId,
          assigneeName: item.assigneeName?.trim() || undefined,
          // Người lưu phân rã: thông báo giao việc dùng để không báo lại cho chính họ.
          assignedById: actor.userId,
          assignedByName: actor.displayName,
          weight: item.weight,
          status: 'open' as const,
          dueAt: item.dueAt,
          createdAt: now,
          materials: item.materials?.length
            ? item.materials.map((line) => {
                const code = line.materialCode.trim();
                const known = materialCatalog.get(code);
                return {
                  materialCode: code,
                  quantity: line.quantity,
                  note: line.note?.trim() || undefined,
                  materialName: known?.name,
                  unit: known?.unit,
                };
              })
            : undefined,
        })),
      ];

      return instance;
    });
    return this.withAuthorization(result, actor);
  }

  /**
   * Mở hồ sơ xin vật tư cho một đầu việc.
   *
   * **Không ghi một dòng nào vào sổ kho.** Số lượng trong kho chỉ đổi khi thủ
   * kho thao tác trong module Kho; ở đây Quy trình chỉ đọc tồn để biết nên mở
   * thủ tục nào, rồi mở đúng thủ tục đó cho người thật đi làm.
   *
   * Đủ thì mở quy trình mượn/xuất, thiếu thì mở quy trình mua. Một đầu việc có
   * thể sinh ra CẢ HAI hồ sơ: vài mã đủ, vài mã thiếu là chuyện thường, và gộp
   * chúng vào một thủ tục sẽ bắt người duyệt mua phải chờ phần đáng lẽ xuất được
   * ngay.
   */
  async requestSubtaskMaterials(
    actor: ProcedureActor,
    instanceId: string,
    input: RequestProcedureMaterialsRequest,
  ): Promise<RequestProcedureMaterialsResponse> {
    const subtaskId = input?.subtaskId?.trim();

    const snapshot = (await this.store.read(actor.tenantId)).instances.find(
      (candidate) => candidate.id === instanceId,
    );
    if (!snapshot) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
    if (snapshot.status !== 'running') {
      throw new ProcedureEngineError('conflict', 'Hồ sơ không còn chạy.');
    }

    const authorization = deriveProcedureAuthorization(snapshot, actor);

    /**
     * Hai đường vào. Xin theo ĐẦU VIỆC là đường của vai E sau khi phân rã; xin
     * theo BƯỚC là đường của mọi vai còn lại, những người không có đầu việc nào
     * nhưng vẫn cần dụng cụ để làm phần việc của mình.
     */
    let wanted: readonly ProcedureStepMaterial[];
    let label: string;
    if (subtaskId) {
      const subtask = (snapshot.subtasks ?? []).find((candidate) => candidate.id === subtaskId);
      if (!subtask) throw new ProcedureEngineError('not_found', 'Không tìm thấy đầu việc.');
      if (!subtask.materials?.length) {
        throw new ProcedureEngineError('validation', 'Đầu việc này chưa khai vật tư nào.');
      }
      const isMine = (authorization.mySubtaskIds ?? []).includes(subtaskId);
      if (!authorization.canManageSubtasks && !isMine) {
        throw new ProcedureEngineError(
          'forbidden',
          'Chỉ người giữ vai ở bước này hoặc người được giao đầu việc mới xin vật tư được.',
        );
      }
      wanted = subtask.materials;
      label = subtask.title;
    } else {
      if (!input?.materials?.length) {
        throw new ProcedureEngineError('validation', 'Cần chọn ít nhất một vật tư.');
      }
      // Xin cho bước thì phải đang GIỮ VAI ở bước đó. `myRoles` rỗng nghĩa là
      // người này chỉ đang xem, không được mở thủ tục nhân danh hồ sơ.
      if (!actor.isOverride && (authorization.myRoles ?? []).length === 0) {
        throw new ProcedureEngineError(
          'forbidden',
          'Chỉ người đang giữ vai ở bước hiện tại mới xin vật tư được.',
        );
      }
      const step = snapshot.steps.find((candidate) => candidate.id === snapshot.currentStepId);
      wanted = await this.resolveRequestedMaterials(actor.tenantId, input.materials);
      label = step?.name ?? 'bước hiện tại';
    }

    // Đọc tồn NGOÀI transaction, và đọc tươi: đây chính là con số quyết định mở
    // thủ tục nào, không được dùng lại bản chụp cũ của bước.
    const check = await this.checkMaterials(actor.tenantId, wanted);
    if (!check) {
      throw new ProcedureEngineError('conflict', 'Không đọc được tồn kho để xin vật tư.');
    }

    const enough = check.lines.filter((line) => line.short <= 0);
    const missing = check.lines.filter((line) => line.short > 0);

    const plans: {
      kind: ProcedureMaterialRequestKind;
      definitionId?: string;
      lines: typeof enough;
    }[] = [];
    if (enough.length) {
      plans.push({ kind: 'issue', definitionId: input.issueDefinitionId?.trim(), lines: enough });
    }
    if (missing.length) {
      plans.push({
        kind: 'purchase',
        definitionId: input.purchaseDefinitionId?.trim(),
        lines: missing,
      });
    }

    const kindLabel: Record<ProcedureMaterialRequestKind, string> = {
      issue: 'mượn/xuất kho',
      purchase: 'mua sắm',
    };
    for (const entry of plans) {
      if (!entry.definitionId) {
        throw new ProcedureEngineError(
          'validation',
          `Cần chọn quy trình ${kindLabel[entry.kind]} để mở hồ sơ.`,
        );
      }
    }

    const result = await this.store.transaction(actor.tenantId, (state) => {
      const parent = state.instances.find((candidate) => candidate.id === instanceId);
      if (!parent) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      const now = this.clock.now().toISOString();
      const opened: ProcedureMaterialRequestResult[] = [];

      for (const entry of plans) {
        const definition = state.definitions.find(
          (candidate) => candidate.id === entry.definitionId,
        );
        if (!definition) {
          throw new ProcedureEngineError(
            'validation',
            `Quy trình ${kindLabel[entry.kind]} đã chọn không còn tồn tại.`,
          );
        }
        if (definition.status !== 'published') {
          throw new ProcedureEngineError(
            'conflict',
            `Quy trình ${kindLabel[entry.kind]} “${definition.name}” chưa công bố nên chưa mở hồ sơ được.`,
          );
        }

        /**
         * Khoá idempotency gắn với CHÍNH LÔ HÀNG đang đặt.
         *
         * Bấm hai lần liên tiếp cùng một bảng kê thì không sinh hai đơn trùng.
         * Nhưng khai thêm vật tư rồi đặt tiếp thì lô hàng khác đi, khoá khác đi,
         * và đơn bổ sung mở được — đó mới là hành vi đúng.
         *
         * Khoá cũ chỉ gắn theo bước và loại thủ tục, nên đơn thứ hai của cùng
         * một bước luôn bị nuốt và trả về đơn cũ, dù người dùng vừa khai thêm.
         */
        const signature = [...entry.lines]
          .map((line) => `${line.materialCode}:${entry.kind === 'purchase' ? line.short : line.required}`)
          .sort()
          .join('|');
        const key = `materials:${parent.id}:${subtaskId ?? parent.currentStepId}:${entry.kind}:${signature}`;
        const existingId = state.idempotency[key];
        const existing = existingId
          ? state.instances.find((candidate) => candidate.id === existingId)
          : undefined;
        if (existing) {
          opened.push({
            kind: entry.kind,
            instanceId: existing.id,
            code: existing.code,
            definitionName: definition.name,
            lines: entry.lines,
          });
          continue;
        }

        const child = this.buildInstance(definition, now, {
          title: `${definition.name} — ${label} (${parent.code})`,
          initiatedBy: actor.userId,
          initiatedByName: actor.displayName,
          sourceType: 'auto_from_parent',
          sourceId: parent.id,
          assetCode: parent.assetCode,
          idempotencyKey: key,
        });
        state.instances.push(child);
        state.idempotency[key] = child.id;

        const detail = entry.lines
          .map(
            (line) =>
              `${line.materialName ?? line.materialCode} ${
                entry.kind === 'purchase' ? line.short : line.required
              }${line.unit ? ` ${line.unit}` : ''}`,
          )
          .join(', ');
        parent.activity.unshift({
          id: this.ids.next(),
          action: 'comment',
          actorId: actor.userId,
          actorName: actor.displayName,
          summary: `Đã mở hồ sơ ${child.code} (${kindLabel[entry.kind]}) cho “${label}”: ${detail}.`,
          createdAt: now,
          stepInstanceId: subtaskId
            ? (snapshot.subtasks ?? []).find((item) => item.id === subtaskId)?.stepInstanceId
            : parent.currentStepId,
          idempotencyKey: `${key}:opened`,
        });

        // Ghi lại đã đặt những gì: lần bấm sau chỉ mở đơn cho phần khai THÊM,
        // không đặt lại toàn bộ. Thiếu nó thì thủ kho nhận nhiều phiếu trùng
        // nhau cho cùng một lô hàng.
        parent.materialOrders = [
          ...(parent.materialOrders ?? []),
          {
            code: child.code,
            kind: entry.kind,
            createdAt: now,
            lines: entry.lines.map((line) => ({
              materialCode: line.materialCode,
              quantity: entry.kind === 'purchase' ? line.short : line.required,
              materialName: line.materialName,
              unit: line.unit,
            })),
          },
        ];

        opened.push({
          kind: entry.kind,
          instanceId: child.id,
          code: child.code,
          definitionName: definition.name,
          lines: entry.lines,
        });
      }

      return { opened, instance: parent };
    });

    /**
     * Gắn bảng kê vật tư vào từng đơn vừa mở.
     *
     * Làm SAU transaction và nuốt lỗi có chủ đích: đơn đã mở rồi, ném ra ở đây
     * sẽ báo cho người dùng là thất bại trong khi hồ sơ vẫn nằm đó. Thiếu tệp
     * đính kèm là phiền, mất dấu một đơn đã mở mới là hỏng.
     */
    for (const entry of result.opened) {
      try {
        await this.attachments?.attachGenerated?.(actor.tenantId, entry.instanceId, {
          fileName: `bang-ke-vat-tu-${entry.code}.csv`,
          contentType: 'text/csv',
          body: materialCsv(entry.lines, entry.kind),
        });
      } catch (error) {
        // Nuốt lỗi nhưng KHÔNG im lặng: một đơn thiếu bảng kê mà không có dấu
        // vết nào thì không ai biết để đi tìm nguyên nhân.
        console.warn(
          `[procedure] không đính kèm được bảng kê cho ${entry.code}:`,
          error instanceof Error ? error.message : error,
        );
      }
    }

    return {
      opened: result.opened,
      instance: this.withAuthorization(result.instance, actor),
    };
  }

  completeSubtask(
    actor: ProcedureActor,
    instanceId: string,
    subtaskId: string,
  ): Promise<ProcedureInstance> {
    return this.setSubtaskStatus(actor, instanceId, subtaskId, 'completed');
  }

  /** Drops a subtask that turned out not to be needed. */
  cancelSubtask(
    actor: ProcedureActor,
    instanceId: string,
    subtaskId: string,
  ): Promise<ProcedureInstance> {
    return this.setSubtaskStatus(actor, instanceId, subtaskId, 'cancelled');
  }

  private async setSubtaskStatus(
    actor: ProcedureActor,
    instanceId: string,
    subtaskId: string,
    status: 'completed' | 'cancelled',
  ): Promise<ProcedureInstance> {
    const result = await this.store.transaction(actor.tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');

      const subtask = (instance.subtasks ?? []).find((candidate) => candidate.id === subtaskId);
      if (!subtask) throw new ProcedureEngineError('not_found', 'Không tìm thấy đầu việc.');

      const authorization = deriveProcedureAuthorization(instance, actor);
      // Người được phân công tự đánh dấu phần việc của mình là xong; huỷ hay sửa
      // phân rã thì vẫn chỉ vai trò E.
      const isMine = subtask.assigneeId === actor.userId;
      const allowed = authorization.canManageSubtasks || (status === 'completed' && isMine);
      if (!allowed) {
        throw new ProcedureEngineError(
          'forbidden',
          isMine
            ? 'Chỉ vai trò E mới được huỷ đầu việc.'
            : 'Chỉ vai trò E ở bước hiện tại, hoặc người được phân công, mới cập nhật được đầu việc.',
        );
      }

      // Bước tuần tự: chặn ở server chứ không chỉ ẩn nút trên giao diện, vì API
      // gọi thẳng vẫn phải tôn trọng thứ tự chủ E đã sắp.
      if (status === 'completed') {
        const blocker = this.firstUnresolvedPredecessor(instance, subtask);
        if (blocker) {
          throw new ProcedureEngineError(
            'conflict',
            `Bước này chạy tuần tự — phải xong “${blocker.title}” trước khi làm “${subtask.title}”.`,
          );
        }
      }

      // Đính kèm bằng chứng KHÔNG còn bắt buộc. Trước đây phải có ít nhất một
      // tệp mới đánh dấu xong được; luật đó bị bỏ theo yêu cầu vận hành. Vẫn
      // đính kèm được bình thường, chỉ là không chặn nữa.

      const now = this.clock.now().toISOString();
      instance.subtasks = (instance.subtasks ?? []).map((candidate) =>
        candidate.id === subtaskId
          ? {
              ...candidate,
              status,
              completedAt: status === 'completed' ? now : undefined,
              // Ai bấm xong: để hồ sơ tiến độ cho module nguồn (Bảo trì) hiện đúng người thực hiện.
              completedById: status === 'completed' ? actor.userId : undefined,
              completedByName: status === 'completed' ? actor.displayName : undefined,
            }
          : candidate,
      );
      return instance;
    });
    return this.withAuthorization(result, actor);
  }

  /**
   * Đầu việc đứng trước còn dang dở, khi bước chạy tuần tự.
   *
   * Trả `undefined` nếu bước chạy song song (mặc định), hoặc mọi đầu việc đứng
   * trước đã `completed`/`cancelled` — huỷ cũng là một cách giải quyết, giống
   * luật ở `requireSubtasksResolved`.
   */
  private firstUnresolvedPredecessor(
    instance: ProcedureInstance,
    subtask: ProcedureSubtask,
  ): ProcedureSubtask | undefined {
    const step = instance.steps.find((candidate) => candidate.id === subtask.stepInstanceId);
    if (step?.subtaskExecutionMode !== 'sequential') return undefined;

    return (instance.subtasks ?? [])
      .filter(
        (candidate) =>
          candidate.stepInstanceId === subtask.stepInstanceId &&
          candidate.order < subtask.order &&
          candidate.status !== 'completed' &&
          candidate.status !== 'cancelled',
      )
      .sort((a, b) => a.order - b.order)[0];
  }

  /**
   * Blocks finishing a step while its decomposition is unfinished.
   *
   * Without this the weights would be decorative: requiring them to total 100
   * only means something if the step cannot close until that 100 is accounted
   * for. Cancelled subtasks count as resolved — dropping work is a deliberate,
   * audited choice, unlike simply leaving it open.
   */
  private requireSubtasksResolved(
    instance: ProcedureInstance,
    step: ProcedureInstanceStep | undefined,
  ): void {
    if (!step) return;
    const pending = (instance.subtasks ?? []).filter(
      (subtask) =>
        subtask.stepInstanceId === step.id &&
        subtask.status !== 'completed' &&
        subtask.status !== 'cancelled',
    );
    if (pending.length === 0) return;

    const remaining = pending.reduce((sum, subtask) => sum + subtask.weight, 0);
    throw new ProcedureEngineError(
      'conflict',
      `Còn ${pending.length} đầu việc chưa xong (${Math.round(remaining * 100) / 100}% khối lượng). ` +
        'Hoàn thành hoặc huỷ các đầu việc đó trước khi kết thúc bước.',
    );
  }

  /**
   * Reads the task list frozen onto the step's Role E assignment at publish.
   *
   * Inventory task templates describe work (key, name, durationMinutes) and carry
   * no weights, so weights are derived here: proportional to duration when known,
   * otherwise an even split. They are computed in hundredths and the rounding
   * remainder is pushed onto the largest item, so the set totals exactly 100 —
   * anything else is rejected by setSubtasks.
   */
  /**
   * Kiểm mã vật tư và chụp lại tên/đơn vị cho các đầu việc sắp lưu.
   *
   * Mã không tồn tại thì CHẶN ngay: một đầu việc trỏ vào mã ma sẽ báo thiếu hàng
   * vĩnh viễn mà không ai hiểu vì sao. Cùng luật với lúc công bố quy trình.
   */
  private async resolveSubtaskMaterials(
    tenantId: string,
    items: readonly ProcedureSubtaskInput[] | undefined,
  ): Promise<Map<string, { name: string; unit: string }>> {
    const resolved = new Map<string, { name: string; unit: string }>();
    const codes = new Set<string>();

    for (const item of items ?? []) {
      const seen = new Set<string>();
      for (const line of item.materials ?? []) {
        const code = line.materialCode?.trim();
        if (!code) {
          throw new ProcedureEngineError('validation', 'Dòng vật tư phải có mã.');
        }
        if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
          throw new ProcedureEngineError(
            'validation',
            `Số lượng của “${code}” phải là số dương.`,
          );
        }
        // Trùng mã trong CÙNG một đầu việc là lỗi nhập liệu, không phải ý đồ:
        // gộp im lặng thì người dùng thấy số lượng khác thứ mình gõ.
        if (seen.has(code)) {
          throw new ProcedureEngineError(
            'validation',
            `Vật tư “${code}” bị khai hai lần trong đầu việc “${item.title}”.`,
          );
        }
        seen.add(code);
        codes.add(code);
      }
    }

    if (codes.size === 0) return resolved;
    if (!this.inventoryTasks) {
      throw new ProcedureEngineError(
        'conflict',
        'Chưa cấu hình kết nối Kho để chọn vật tư cho đầu việc.',
      );
    }

    for (const code of codes) {
      const material = await this.inventoryTasks.resolveMaterial(tenantId, code);
      if (!material) {
        throw new ProcedureEngineError('validation', `Vật tư “${code}” không có trong Kho.`);
      }
      resolved.set(code, material);
    }
    return resolved;
  }

  /**
   * Kiểm và chụp tên/đơn vị cho danh sách vật tư xin theo BƯỚC.
   *
   * Dùng lại đúng luật của `resolveSubtaskMaterials` bằng cách bọc danh sách vào
   * một đầu việc giả — mã ma, số lượng âm và mã trùng đều bị chặn y hệt, nên hai
   * đường xin vật tư không thể lệch luật nhau.
   */
  private async resolveRequestedMaterials(
    tenantId: string,
    materials: readonly ProcedureStepMaterial[],
  ): Promise<ProcedureStepMaterial[]> {
    const catalog = await this.resolveSubtaskMaterials(tenantId, [
      { title: 'Vật tư cho bước', weight: 100, materials },
    ]);
    return materials.map((line) => {
      const code = line.materialCode.trim();
      const known = catalog.get(code);
      return {
        materialCode: code,
        quantity: line.quantity,
        note: line.note?.trim() || undefined,
        materialName: known?.name,
        unit: known?.unit,
      };
    });
  }

  private subtasksFromTemplate(step: ProcedureInstanceStep): ProcedureSubtaskInput[] {
    const template = step.assignments.find((assignment) => assignment.role === 'E')
      ?.eTaskConfig?.taskTemplate;
    if (!template?.length) return [];

    // Templates come from Inventory and are not strongly typed; accept the usual
    // naming for the label rather than forcing one key.
    const entries = template.map((entry) => ({
      title: String(entry.title ?? entry.step ?? entry.name ?? 'Đầu việc'),
      explicit: Number(entry.weight ?? 0),
      duration: Number(entry.durationMinutes ?? entry.minutes ?? 0),
    }));

    if (entries.every((entry) => entry.explicit > 0)) {
      return entries.map((entry) => ({ title: entry.title, weight: entry.explicit }));
    }

    const durationTotal = entries.reduce(
      (sum, entry) => sum + (entry.duration > 0 ? entry.duration : 0),
      0,
    );
    const shares = entries.map((entry) =>
      durationTotal > 0
        ? Math.floor((10_000 * (entry.duration > 0 ? entry.duration : 0)) / durationTotal)
        : Math.floor(10_000 / entries.length),
    );

    const remainder = 10_000 - shares.reduce((sum, share) => sum + share, 0);
    if (remainder !== 0) {
      let largest = 0;
      for (let index = 1; index < shares.length; index += 1) {
        if (shares[index] > shares[largest]) largest = index;
      }
      shares[largest] += remainder;
    }

    return entries.map((entry, index) => ({
      title: entry.title,
      weight: shares[index] / 100,
    }));
  }

  /**
   * Gửi một trao đổi vào hồ sơ.
   *
   * Cố ý KHÔNG đi qua `applyAction`: `availableActions` được UI render thẳng
   * thành hàng nút hành động, nới nó ra để ai cũng bình luận được sẽ mọc nút
   * "trao đổi" cạnh Phê duyệt/Từ chối và làm loãng nghĩa RACI. Quyền nói chuyện
   * và quyền quyết định là hai câu hỏi khác nhau.
   */
  async postComment(
    actor: ProcedureActor,
    instanceId: string,
    input: PostProcedureCommentRequest,
  ): Promise<ProcedureInstance> {
    if (!input.idempotencyKey?.trim()) {
      throw new ProcedureEngineError('validation', 'Cần idempotency key khi gửi trao đổi.');
    }
    const body = requireCommentBody(input.body);

    const result = await this.store.transaction(actor.tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');

      const key = `comment:${input.idempotencyKey.trim()}`;
      if (state.idempotency[key]) return instance;

      if (!isProcedureParticipant(instance, actor)) {
        throw new ProcedureEngineError(
          'forbidden',
          'Chỉ người có mặt trong hồ sơ mới gửi được trao đổi.',
        );
      }
      if (!procedureCommentsOpen(instance.status)) {
        throw new ProcedureEngineError(
          'conflict',
          'Hồ sơ đã huỷ — chỉ đọc lại được lịch sử trao đổi.',
        );
      }

      const now = this.clock.now().toISOString();
      state.idempotency[key] = instance.id;
      instance.activity.unshift({
        id: this.ids.next(),
        action: 'comment',
        actorId: actor.userId,
        actorName: actor.displayName,
        summary: PROCEDURE_COMMENT_SUMMARIES[0] as string,
        comment: body,
        mentions: sanitizeMentions(input.mentions),
        // Chỉ nhận id trỏ tới một trao đổi CÓ THẬT trong chính hồ sơ này. Id lạ
        // bị bỏ đi thay vì chặn gửi: mất phần trích dẫn còn hơn mất cả nội dung
        // người dùng vừa gõ.
        replyToId: instance.activity.some(
          (entry) => entry.id === input.replyToId && entry.action === 'comment',
        )
          ? input.replyToId
          : undefined,
        createdAt: now,
        stepInstanceId: instance.currentStepId,
        // actions.idempotency_key là NOT NULL UNIQUE và được dựng lại từ activity.
        idempotencyKey: key,
      });
      return instance;
    });
    return this.withAuthorization(result, actor);
  }

  /**
   * Sửa một trao đổi của chính mình trong `PROCEDURE_COMMENT_EDIT_WINDOW_MINUTES` phút (xem `evaluateProcedureCommentEdit`). Đổi nội dung
   * và người được nhắc, đánh dấu `editedAt`, giữ nguyên chỗ trong nhật ký và không tạo dòng mới. Nội dung không đổi thì không làm gì.
   * Thông báo nhắc tên chỉ đến người MỚI được nhắc (xem `procedureMentionEvents`).
   */
  async editComment(
    actor: ProcedureActor,
    instanceId: string,
    commentId: string,
    input: EditProcedureCommentRequest,
  ): Promise<ProcedureInstance> {
    const body = requireCommentBody(input?.body);
    const result = await this.store.transaction(actor.tenantId, (state) => {
      const { instance, entry } = this.findCommentFor(state.instances, actor, instanceId, commentId);
      const now = this.clock.now();
      const verdict = evaluateProcedureCommentEdit(instance, actor, entry, now.getTime());
      if (!verdict.allowed) throw new ProcedureEngineError(verdict.code, verdict.message);
      const mentions = sanitizeMentions(input.mentions);
      if (entry.comment === body && JSON.stringify(entry.mentions ?? []) === JSON.stringify(mentions ?? [])) return instance;
      entry.comment = body;
      entry.mentions = mentions;
      entry.editedAt = now.toISOString();
      return instance;
    });
    return this.withAuthorization(result, actor);
  }

  /**
   * Xoá một trao đổi: người viết (bất cứ lúc nào) hoặc quản trị quy trình. Dòng bị GỠ HẲN khỏi `activity` nên biến mất khỏi mọi nơi
   * hiển thị và mọi phản hồi API (tab Trao đổi, nhật ký, đếm, xuất tệp, tóm tắt, thông báo); chỉ còn dấu vết kiểm toán không mang nội dung
   * (`deletedComments`: ai viết, ai xoá, khi nào, lý do) trong state của hồ sơ. Trả lời của trao đổi này thành trao đổi gốc. Gọi lại khi đã
   * xoá thì không làm gì thêm.
   */
  async deleteComment(
    actor: ProcedureActor,
    instanceId: string,
    commentId: string,
    input: DeleteProcedureCommentRequest | undefined,
  ): Promise<ProcedureInstance> {
    const reason = input?.reason?.trim() || undefined;
    if (reason && reason.length > 500) {
      throw new ProcedureEngineError('validation', 'Lý do xoá tối đa 500 ký tự.');
    }
    const result = await this.store.transaction(actor.tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      // Xoá lần hai (gửi lại do mạng): đã xoá thì coi như xong, nhưng vẫn chỉ cho người có quyền biết hồ sơ.
      if (instance.deletedComments?.some((trace) => trace.id === commentId)) {
        if (!isProcedureParticipant(instance, actor)) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
        return instance;
      }
      const { entry } = this.findCommentFor(state.instances, actor, instanceId, commentId);
      const verdict = evaluateProcedureCommentDelete(instance, actor, entry);
      if (!verdict.allowed) throw new ProcedureEngineError(verdict.code, verdict.message);
      instance.activity = instance.activity.filter((candidate) => candidate.id !== commentId);
      instance.deletedComments = [
        {
          id: entry.id,
          actorId: entry.actorId,
          actorName: entry.actorName,
          createdAt: entry.createdAt,
          deletedAt: this.clock.now().toISOString(),
          deletedBy: actor.userId,
          deletedByName: actor.displayName,
          ...(reason ? { reason } : {}),
        },
        ...(instance.deletedComments ?? []),
      ];
      return instance;
    });
    return this.withAuthorization(result, actor);
  }

  /**
   * Tìm trao đổi cần sửa / xoá. Người không viết nó và không có mặt trong hồ sơ nhận 404 như thể hồ sơ không tồn tại; id không phải dòng
   * nhật ký trao đổi cũng là 404 (không lộ dòng nhật ký khác).
   */
  private findCommentFor(
    instances: readonly ProcedureInstance[],
    actor: ProcedureActor,
    instanceId: string,
    commentId: string,
  ) {
    const instance = instances.find((candidate) => candidate.id === instanceId);
    if (!instance) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
    const entry = instance.activity.find((candidate) => candidate.id === commentId && candidate.action === 'comment');
    if (!entry) throw new ProcedureEngineError('not_found', 'Không tìm thấy trao đổi.');
    if (entry.actorId !== actor.userId && !isProcedureParticipant(instance, actor)) {
      throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
    }
    return { instance, entry };
  }

  /**
   * Một hồ sơ mà người gọi là người tham gia, để trình duyệt làm mới ĐÚNG hồ sơ đang mở khi có tin mới
   * (trước đây chỉ có thể nạp lại cả workspace). Người ngoài nhận 404 như thể hồ sơ không tồn tại.
   */
  async getInstance(actor: ProcedureActor, instanceId: string): Promise<ProcedureInstance> {
    const instance = await this.participantInstance(actor, instanceId);
    if (instance.kind === 'history') return this.withHistoryAuthorization(instance.instance);
    if (isWorkspaceLinkedInstance(instance.instance)) await this.getProcedureLinkSettings(actor.tenantId);
    return withLinkedInstanceAccess(this.withAuthorization(instance.instance, actor), instance.instances, actor);
  }

  /**
   * Hồ sơ lịch sử chuyển từ 1Office mà người gọi được xem, theo trang (`GET /v1/history`). Đọc thẳng bằng SQL, không
   * qua state trong bộ nhớ: quản trị can thiệp xem tất cả, người khác xem hồ sơ mình khởi tạo hoặc có tên ở một bước
   * (đúng luật `isProcedureParticipant`). Hồ sơ trả về chỉ đọc.
   */
  async listHistory(
    actor: ProcedureActor,
    query: ProcedureHistoryQuery = {},
    maxLimit = PROCEDURE_HISTORY_MAX_LIMIT,
  ): Promise<ProcedureHistoryPage> {
    const limit = clampInteger(query.limit, PROCEDURE_HISTORY_DEFAULT_LIMIT, 1, maxLimit);
    const offset = clampInteger(query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    if (query.status !== undefined && !['running', 'completed', 'cancelled', 'all'].includes(query.status)) {
      throw new ProcedureEngineError('validation', 'Trạng thái lọc lịch sử không hợp lệ.');
    }
    if (query.sort !== undefined && query.sort !== 'newest' && query.sort !== 'oldest') {
      throw new ProcedureEngineError('validation', 'Cách sắp xếp lịch sử không hợp lệ.');
    }
    const text = query.q?.trim().normalize('NFC') ?? '';
    if (text.length > 200) throw new ProcedureEngineError('validation', 'Chuỗi tìm tối đa 200 ký tự.');
    const empty = { running: 0, completed: 0, cancelled: 0, total: 0 };
    if (!this.store.listHistory) return { items: [], total: 0, offset, limit, counts: empty };
    const rows = await this.store.listHistory(actor.tenantId, {
      // `read_all` đọc cả lịch sử 1Office, như `getWorkspace` và `isProcedureParticipant`.
      participantId: actor.isOverride || actor.canReadAllInstances === true ? undefined : actor.userId,
      status: query.status === 'all' ? undefined : query.status,
      query: text || undefined,
      startedFrom: query.from ? vietnamDayStart(query.from, 'from') : undefined,
      startedBefore: query.to ? vietnamDayStart(query.to, 'to', 1) : undefined,
      sort: query.sort ?? 'newest',
      offset,
      limit,
    });
    return {
      items: rows.items.map((instance) => this.withHistoryAuthorization(instance)),
      total: rows.total,
      offset,
      limit,
      counts: rows.counts,
    };
  }

  /**
   * Tra cứu hồ sơ người gọi được xem, gồm cả lịch sử 1Office, mỗi hồ sơ một dòng (Trợ lý đọc). Không có đơn nhân sự: tên
   * quy trình của đơn có thể là loại nghỉ.
   */
  async listInstanceRows(
    actor: ProcedureActor,
    query: Pick<ProcedureHistoryQuery, 'status' | 'q' | 'from' | 'to'>,
  ): Promise<ProcedureInstanceRowsResponse> {
    const limit = PROCEDURE_INSTANCE_ROWS_MAX;
    const history = await this.listHistory(actor, { ...query, limit }, limit);
    const text = query.q?.trim().normalize('NFC').toLowerCase() ?? '';
    const from = query.from && vietnamDayStart(query.from, 'from');
    const before = query.to && vietnamDayStart(query.to, 'to', 1);
    const matched = (await this.store.read(actor.tenantId)).instances.filter(
      (instance) =>
        instance.sourceType !== 'hrm_request' &&
        canViewProcedureInstance(instance, actor) &&
        matchesInstanceTab(instance.status, query.status) &&
        [instance.code, instance.title, instance.definitionName].some((value) => value.toLowerCase().includes(text)) &&
        (!from || instance.startedAt >= from) &&
        (!before || instance.startedAt < before),
    );
    const now = this.clock.now();
    return {
      items: [...matched, ...history.items]
        .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
        .slice(0, limit)
        .map((instance) => buildInstanceRow(instance, now)),
      total: matched.length + history.total,
    };
  }

  private withHistoryAuthorization(instance: ProcedureInstance): ProcedureInstance {
    return { ...instance, sourceSummary: instance.sourceSummary ?? null, authorization: historyReadOnlyAuthorization() };
  }

  /**
   * Người gọi có được vào phòng thời gian thực của hồ sơ không. Dịch vụ realtime gọi bằng cookie của
   * chính người đó, nên quyền vẫn do module này quyết định theo đúng luật người tham gia của hồ sơ.
   */
  async getChatAccess(
    actor: ProcedureActor,
    instanceId: string,
  ): Promise<{ readonly canComment: boolean }> {
    const found = await this.participantInstance(actor, instanceId);
    // Hồ sơ lịch sử chỉ đọc: vào phòng để xem được, nhưng không gửi trao đổi. Người chỉ xem theo phạm vi nhánh cũng vậy.
    return {
      canComment:
        found.kind === 'engine' &&
        procedureCommentsOpen(found.instance.status) &&
        isProcedureParticipant(found.instance, actor),
    };
  }

  /**
   * Hồ sơ người gọi được xem: trong máy chạy quy trình, không có thì tìm trong lịch sử 1Office (một dòng, đọc theo
   * khoá chính). Mọi lệnh ghi vẫn chỉ tìm trong state nên không bao giờ đụng tới hồ sơ lịch sử.
   */
  private async participantInstance(
    actor: ProcedureActor,
    instanceId: string,
  ): Promise<{ kind: 'engine' | 'history'; instance: ProcedureInstance; instances: readonly ProcedureInstance[] }> {
    const state = await this.store.read(actor.tenantId);
    const instance = state.instances.find((candidate) => candidate.id === instanceId);
    // Lối đọc: người tham gia hoặc hồ sơ thuộc phạm vi xem theo nhánh. Lịch sử 1Office không xét phạm vi nhánh.
    if (instance && canViewProcedureInstance(instance, actor)) return { kind: 'engine', instance, instances: state.instances };
    const history = instance ? undefined : await this.store.readHistoryInstance?.(actor.tenantId, instanceId);
    if (history && isProcedureParticipant(history, actor)) return { kind: 'history', instance: history, instances: [] };
    throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
  }

  async applyAction(
    actor: ProcedureActor,
    instanceId: string,
    input: ApplyProcedureActionRequest,
    /** Điều kiện thêm của bên gọi, kiểm trong cùng transaction với thao tác (duyệt tại phân hệ nguồn). */
    verify?: (state: ProcedureTenantState) => void,
  ): Promise<ProcedureInstance> {
    if (!input.idempotencyKey?.trim()) {
      throw new ProcedureEngineError(
        'validation',
        'Cần idempotency key khi xử lý hồ sơ.',
      );
    }

    // Kiểm tồn trước khi mở transaction: đây là lời gọi mạng sang Kho. Chỉ chạy
    // với hành động kết thúc bước — không ai muốn phép kiểm chạy khi chỉ trả lại
    // hay huỷ hồ sơ.
    let precheck: ProcedureStepMaterialCheck | undefined;
    if (input.action === 'complete' || input.action === 'approve') {
      const snapshot = (await this.store.read(actor.tenantId)).instances.find(
        (candidate) => candidate.id === instanceId,
      );
      const step = snapshot?.steps.find((candidate) => candidate.id === snapshot.currentStepId);
      // Bước đang tự giữ chỗ vật tư của mình thì phần đó phải cộng lại vào tồn khả dụng, nếu không bước bị chính
      // phiếu giữ chỗ của nó chặn.
      precheck = await this.checkMaterials(
        actor.tenantId,
        step?.materials,
        (step?.materialReservations?.length ?? 0) > 0,
      );
    }

    const beforeState = await this.store.read(actor.tenantId);
    const before = beforeState.instances.find((candidate) => candidate.id === instanceId);

    // Hành động có thể kích hoạt một bước mới; bước đó có thể cần "quản lý trực
    // tiếp của người khởi tạo" — hỏi Core trước khi mở transaction. Hồ sơ nối tiếp
    // kế thừa người khởi tạo cũng dùng lại đúng chuỗi này.
    const moves = ['complete', 'approve', 'return'].includes(input.action);
    const { managers } =
      moves && before && needsManagerChainIncludingLinked(before, beforeState.definitions)
        ? await this.loadManagers(actor.tenantId, before.initiatedBy, before.initiatorPositionId, true)
        : { managers: undefined };

    const result = await this.store.transaction(actor.tenantId, (state) => {
      verify?.(state);
      return this.applyActionInState(state, actor, instanceId, input, precheck, managers);
    });

    // Nhả giữ chỗ sau khi transaction đã commit — đây là dọn dẹp, không được làm hỏng một hành động đã thành công.
    // Mã phiếu của bước đã xong / bị trả lại / hồ sơ đóng nằm trong hàng đợi của hồ sơ; Kho lỗi thì ghi log cảnh báo
    // và mã ở lại hàng đợi để lần hồ sơ đổi trạng thái sau thử lại (kể cả lần gọi lặp cùng khoá chống trùng).
    if ((result.pendingReservationReleases?.length ?? 0) > 0) {
      await this.flushReservationReleases(actor.tenantId, [instanceId]);
    }

    // Bước mới vừa bắt đầu thì kiểm tồn và giữ chỗ ngay, không đợi ai bấm.
    // `advance()` chạy trong transaction nên không gọi mạng được; phải làm ở đây,
    // cùng cách `startInstance` xử lý bước đầu. Thiếu chỗ này thì bước giữa nằm
    // ở trạng thái "chưa kiểm" và hàng không được giữ — đúng lúc dễ bị hồ sơ
    // khác lấy mất nhất.
    const arrived =
      result.status === 'running'
        ? result.steps.find((step) => step.id === result.currentStepId)
        : undefined;
    if (arrived?.materials?.length && this.needsMaterialHold(arrived, moves)) {
      const refreshed = await this.holdStepMaterials(actor.tenantId, result.id, arrived.id);
      if (refreshed) return this.withAuthorization(refreshed, actor);
    }

    return this.withAuthorization(result, actor);
  }

  /**
   * Duyệt / không duyệt hàng loạt (trang Tổng quan). Mỗi hồ sơ chạy qua đúng `applyAction` trong transaction riêng
   * (cùng luật, cùng sự kiện / thông báo như bấm từng hồ sơ), với khoá chống trùng `bulk:<khoá lần bấm>:<id hồ sơ>`
   * nên gọi lại cùng khoá không xử lý hai lần. Hồ sơ không xử lý được thì bỏ qua kèm lý do, không chặn các hồ sơ khác:
   * quy trình không bật thao tác này, chưa tới lượt / pha không có thao tác, bước cần nhập hay làm thêm
   * (`procedureBulkPlan`), hoặc `applyAction` từ chối. Hồ sơ người gọi không xem được trả `code: null`.
   */
  async bulkApplyAction(
    actor: ProcedureActor,
    input: ProcedureBulkActionRequest,
  ): Promise<ProcedureBulkActionResponse> {
    const action = input?.action;
    if (action !== 'approve' && action !== 'reject') {
      throw new ProcedureEngineError('validation', 'Thao tác hàng loạt chỉ nhận duyệt hoặc không duyệt.');
    }
    const requestKey = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
    if (!requestKey) {
      throw new ProcedureEngineError('validation', 'Cần idempotency key khi xử lý hàng loạt.');
    }
    if (!Array.isArray(input.instanceIds)) {
      throw new ProcedureEngineError('validation', 'Danh sách hồ sơ không hợp lệ.');
    }
    const ids = [
      ...new Set(
        input.instanceIds
          .filter((id): id is string => typeof id === 'string')
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    ];
    if (!ids.length) throw new ProcedureEngineError('validation', 'Chưa chọn hồ sơ nào.');
    if (ids.length > PROCEDURE_BULK_ACTION_MAX) {
      throw new ProcedureEngineError(
        'validation',
        `Mỗi lần chỉ xử lý được tối đa ${PROCEDURE_BULK_ACTION_MAX} hồ sơ.`,
      );
    }
    const comment = typeof input.comment === 'string' ? input.comment.trim() : '';
    if (action === 'reject' && !comment) {
      throw new ProcedureEngineError('validation', 'Cần nhập lý do không duyệt.');
    }

    // Đọc một lần để chọn hồ sơ; `applyAction` vẫn kiểm lại đầy đủ trong transaction của từng hồ sơ.
    const state = await this.store.read(actor.tenantId);
    if (state.instances.some((instance) => isWorkspaceLinkedInstance(instance))) {
      await this.getProcedureLinkSettings(actor.tenantId);
    }
    const done: ProcedureBulkActionDone[] = [];
    const skipped: ProcedureBulkActionSkipped[] = [];
    for (const id of ids) {
      const instance = state.instances.find((candidate) => candidate.id === id);
      if (!instance || instance.deletion || !isProcedureParticipant(instance, actor)) {
        skipped.push({ id, code: null, reason: 'not_found', message: 'Không tìm thấy hồ sơ.' });
        continue;
      }
      const itemKey = `bulk:${requestKey}:${id}`;
      // Gọi lại cùng khoá: hồ sơ đã xử lý ở lần trước thì báo xong, không xét lại (lúc này đã sang pha khác).
      if (state.idempotency[`action:${itemKey}`] === id) {
        done.push({ id, code: instance.code });
        continue;
      }
      const definition = state.definitions.find((candidate) => candidate.id === instance.definitionId);
      if (!definitionAllowsBulkAction(definition, action)) {
        skipped.push({
          id,
          code: instance.code,
          reason: 'bulk_disabled',
          message: PROCEDURE_BULK_DISABLED_MESSAGE[action],
        });
        continue;
      }
      const plan = procedureBulkPlan(instance, this.withAuthorization(instance, actor).authorization, action);
      if (!plan.ok) {
        skipped.push({ id, code: instance.code, reason: plan.reason, message: plan.message });
        continue;
      }
      try {
        await this.applyAction(actor, id, {
          action: plan.runtimeAction,
          ...(comment ? { comment } : {}),
          idempotencyKey: itemKey,
        });
        done.push({ id, code: instance.code });
      } catch (error) {
        if (!(error instanceof ProcedureEngineError)) {
          console.warn(`[procedure-engine] Xử lý hàng loạt hồ sơ ${instance.code} lỗi hệ thống`, error);
        }
        skipped.push({
          id,
          code: instance.code,
          reason: 'failed',
          message:
            error instanceof ProcedureEngineError
              ? error.message
              : 'Không xử lý được do lỗi hệ thống; hãy thử lại.',
        });
      }
    }
    return { done, skipped };
  }

  /** Phân hệ nguồn hỏi: người dùng này duyệt / từ chối được hồ sơ của chứng từ này tại chỗ không (chỉ đọc). */
  async getDecisionOptionsForService(
    tenantId: string,
    instanceId: string,
    input: ProcedureDecisionOptionsRequest,
  ): Promise<ProcedureDecisionOptions> {
    const { actorUserId, sourceType, sourceId } = requireDecisionSource(input);
    const state = await this.store.read(tenantId);
    const instance = requireInlineDecisionInstance(state.instances, instanceId, sourceType, sourceId);
    const actor = await this.resolveDecisionActor(tenantId, actorUserId);
    if (!actor) {
      return {
        canApprove: false,
        canReject: false,
        stepId: instance.currentStepId ?? null,
        roleStage: null,
        blocker: DECISION_ACTOR_UNKNOWN_MESSAGE,
      };
    }
    return inlineDecisionOptions(instance, actor);
  }

  /**
   * Phân hệ nguồn duyệt / từ chối thay mặt người đang đăng nhập. Đi đúng `applyAction` (phân công, uỷ quyền, lịch sử,
   * sự kiện, thông báo như bấm ở Quy trình); bước, pha và điều kiện vướng được kiểm lại trong chính transaction ghi.
   */
  async applyDecisionForService(
    tenantId: string,
    instanceId: string,
    input: ProcedureDecisionRequest,
  ): Promise<ProcedureDecisionResult> {
    const { actorUserId, sourceType, sourceId } = requireDecisionSource(input);
    const { action, expectedStepId, expectedRoleStage } = input;
    if (action !== 'approve' && action !== 'reject') {
      throw new ProcedureEngineError('validation', 'Chỉ nhận thao tác duyệt hoặc không duyệt.');
    }
    const requestKey = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
    if (!requestKey) throw new ProcedureEngineError('validation', 'Cần idempotency key khi xử lý hồ sơ.');
    if (typeof expectedStepId !== 'string' || !expectedStepId || typeof expectedRoleStage !== 'string' || !expectedRoleStage) {
      throw new ProcedureEngineError('validation', 'Cần bước và pha đang xử lý.');
    }
    const comment = typeof input.comment === 'string' ? input.comment.trim() : '';
    if (action === 'reject' && !comment) throw new ProcedureEngineError('validation', 'Cần nhập lý do không duyệt.');

    requireInlineDecisionInstance((await this.store.read(tenantId)).instances, instanceId, sourceType, sourceId);
    const actor = await this.resolveDecisionActor(tenantId, actorUserId);
    if (!actor) throw new ProcedureEngineError('forbidden', DECISION_ACTOR_UNKNOWN_MESSAGE);

    // Băm để vừa cột khoá (varchar(180)) dù khoá bên gọi dài; gắn người và thao tác nên không dùng lẫn khoá của nhau.
    const digest = createHash('sha256').update(JSON.stringify([actor.userId, action, requestKey])).digest('hex');
    const idempotencyKey = `inline:${sourceType}:${instanceId}:${digest}`;
    const result = await this.applyAction(
      actor,
      instanceId,
      { action, ...(comment ? { comment } : {}), idempotencyKey },
      (state) => {
        const instance = requireInlineDecisionInstance(state.instances, instanceId, sourceType, sourceId);
        // Gọi lại cùng khoá: đã xử lý, hồ sơ có thể đã sang bước khác.
        if (state.idempotency[`action:${idempotencyKey}`] === instanceId) return;
        if (
          instance.status !== 'running' ||
          instance.currentStepId !== expectedStepId ||
          instance.steps.find((step) => step.id === instance.currentStepId)?.currentRoleStage !== expectedRoleStage
        ) {
          throw new ProcedureEngineError('conflict', 'Hồ sơ đã chuyển bước hoặc đã kết thúc; hãy tải lại rồi thử lại.');
        }
        requireInlineDecision(instance, actor, action);
      },
    );
    const running = result.status === 'running';
    return {
      status: result.status,
      currentStepId: running ? (result.currentStepId ?? null) : null,
      currentRoleStage: running
        ? (result.steps.find((step) => step.id === result.currentStepId)?.currentRoleStage ?? null)
        : null,
    };
  }

  /** Người thao tác tại phân hệ nguồn: cả tài khoản đang hoạt động chưa xếp vào sơ đồ; tài khoản khoá trả null. */
  private async resolveDecisionActor(tenantId: string, userId: string): Promise<ProcedureActor | null> {
    if (!this.initiatorActors) return null;
    try {
      return await this.initiatorActors.resolve(tenantId, userId, undefined, { includeUnplaced: true });
    } catch (error) {
      this.logger.warn(`Không dựng được người thao tác từ Sơ đồ tổ chức: ${errorText(error)}`);
      throw new ProcedureEngineError('conflict', 'Không đọc được Sơ đồ tổ chức; hãy thử lại.');
    }
  }

  /**
   * Thân của `applyAction`, chạy trong một transaction do bên gọi mở. Tách ra để
   * `startInstance` tự hoàn thành bước S ngay trong giao dịch tạo hồ sơ mà vẫn
   * dùng đúng một logic (phân quyền, thuộc tính bắt buộc, rẽ nhánh, phân công động).
   */
  private applyActionInState(
    state: ProcedureTenantState,
    actor: ProcedureActor,
    instanceId: string,
    input: ApplyProcedureActionRequest,
    precheck: ProcedureStepMaterialCheck | undefined,
    managers: ProcedureManagerContext | undefined,
    summaryOverride?: string,
  ): ProcedureInstance {
    const instance = state.instances.find(
      (candidate) => candidate.id === instanceId,
    );
    if (!instance) {
      throw new ProcedureEngineError(
        'not_found',
        'Không tìm thấy phiên quy trình.',
      );
    }
    const idempotencyKey = `action:${input.idempotencyKey.trim()}`;
    if (state.idempotency[idempotencyKey] === instance.id) return instance;
    if (instance.status !== 'running') {
      throw new ProcedureEngineError(
        'conflict',
        'Phiên quy trình không còn chạy.',
      );
    }
    const authorization = deriveProcedureAuthorization(instance, actor);
    // Hoàn duyệt không đi qua `availableActions`: người hoàn duyệt không còn giữ pha hiện tại (xem `findWithdrawPlan`).
    if (input.action === 'withdraw') {
      if (!authorization.canWithdraw) {
        throw new ProcedureEngineError(
          'conflict',
          'Không hoàn duyệt được: bạn không phải người vừa duyệt, hoặc bước kế tiếp đã được xử lý.',
        );
      }
    } else if (!authorization.availableActions.includes(input.action)) {
      // Người duyệt đã hết phần việc (đã duyệt xong phần mình, hoặc người khác đã duyệt thay ở chế độ một-trong-số):
      // báo rõ là xung đột trạng thái, không phải thiếu quyền.
      const resolved = this.resolvedApprovalMessage(instance, actor, input.action);
      if (resolved) throw new ProcedureEngineError('conflict', resolved);
      throw new ProcedureEngineError(
        'forbidden',
        'Vai trò RCSI hiện tại không cho phép thực hiện thao tác này.',
      );
    }
    if (input.action === 'comment' && !input.comment?.trim()) {
      throw new ProcedureEngineError(
        'validation',
        'Nội dung trao đổi không được để trống.',
      );
    }

    const current = instance.steps.find((step) => step.id === instance.currentStepId);
    const now = this.clock.now().toISOString();
    // Bước ghi vào nhật ký: mặc định là bước đang xử lý; hoàn duyệt ghi vào bước được mở lại.
    let activityStepId = current?.id;
    let activitySummary = summaryOverride;
    // Hồ sơ mở trước khi có rẽ nhánh chưa có đường đi: dựng một lần ở đây.
    ensurePath(instance);
    // Quyết định của người duyệt ở pha R/C/A hiện tại (ai duyệt / từ chối / trả lại suất nào). Tính trước khi đổi trạng
    // thái; ghi vào bước ngay trước khi chuyển pha, trong cùng transaction (khoá hàng của state) nên hai người bấm
    // cùng lúc được xử lý lần lượt: người sau thấy quyết định của người trước.
    const stageDecision = current ? this.stageDecisionFor(instance, current, actor, input.action, now) : undefined;
    // Nhập thuộc tính cùng lúc với hành động: ghi trước để rẽ nhánh phía dưới
    // đánh giá đúng trên giá trị vừa nhập, trong cùng một transaction.
    this.applyAttributeValues(instance, actor, input.attributeValues, now);

    switch (input.action) {
      case 'comment':
        break;
      case 'cancel':
        instance.status = 'cancelled';
        instance.completedAt = now;
        if (current) {
          current.status = 'cancelled';
          current.completedAt = now;
        }
        break;
      case 'reject':
        if (!current) this.noCurrentStep();
        if (stageDecision) recordStageDecision(current, stageDecision);
        current.status = 'rejected';
        current.completedAt = now;
        instance.status = 'rejected';
        instance.completedAt = now;
        break;
      case 'return':
        if (!current) this.noCurrentStep();
        if (stageDecision) recordStageDecision(current, stageDecision);
        this.returnToPreviousStep(instance, current, now, input.returnToStepId, managers);
        break;
      case 'withdraw': {
        const plan = findWithdrawPlan(instance, actor.userId);
        if (!plan) this.noCurrentStep();
        withdrawApproval(
          instance,
          plan,
          this.flowContext(now, managers),
          (step) => this.resetStepWork(instance, step),
          (step) => this.stopStepClock(step),
        );
        activityStepId = plan.stepId;
        activitySummary = `Đã hoàn duyệt, quay lại xử lý bước “${plan.stepName}”.`;
        break;
      }
      case 'complete':
      case 'approve':
        if (!current) this.noCurrentStep();
        if (precheck) {
          // Lưu kết quả kể cả khi đủ hàng, để giao diện hiện được lần kiểm gần nhất.
          current.materialCheck = precheck;
          if (precheck.state === 'short') {
            throw new ProcedureEngineError(
              'conflict',
              this.shortageMessage(precheck, current.name),
            );
          }
        }
        this.requireSubtasksResolved(instance, current);
        {
          // Bước có đầu việc mẫu của thiết bị mà chưa từng "Lưu phân rã" thì không kết thúc được; quản trị override
          // đi qua được nhưng việc bỏ qua phải nằm trong lịch sử hoạt động.
          const undecomposed = undecomposedTemplateCount(instance, current);
          if (undecomposed > 0) {
            if (!actor.isOverride) {
              throw new ProcedureEngineError('conflict', undecomposedTemplateMessage(current.name, undecomposed));
            }
            activitySummary = `${activitySummary ?? this.actionSummary(input.action)} Quản trị bỏ qua phân rã: bước “${current.name}” có ${undecomposed} đầu việc mẫu của thiết bị nhưng chưa phân rã.`;
          }
        }
        if (this.isLastStage(current)) this.requireAttributesFilled(instance, current);
        if (stageDecision) recordStageDecision(current, stageDecision);
        {
          // Pha "tất cả phải duyệt" còn người chưa duyệt: ghi lượt duyệt, hồ sơ đứng yên ở pha này.
          const stage = current.currentRoleStage;
          const waiting = stage && requiresAllApprovers(current, stage) ? openSlots(current, stage) : [];
          if (stage && waiting.length) {
            const total = stageSlots(current, stage).length;
            activitySummary = `${activitySummary ? `${activitySummary} ` : ''}Đã duyệt phần của mình (${total - waiting.length}/${total}); chờ ${waiting
              .map((slot) => slot.label)
              .join(', ')} duyệt.`;
            break;
          }
        }
        // Chuyển pha trong cùng bước thì vẫn giữ vật tư; chỉ khi bước thật sự rời vị trí hiện tại (xem vòng lặp
        // `retireStepReservations` sau câu lệnh switch) mã phiếu mới chuyển sang hàng đợi nhả.
        this.advance(instance, current, now, state, managers);
        break;
    }

    // Bước không còn là bước đang chạy của hồ sơ đang chạy thì thôi giữ vật tư (xong, từ chối, huỷ, hoàn duyệt…).
    for (const step of instance.steps) {
      if ((step.materialReservations?.length ?? 0) > 0 && !(instance.status === 'running' && step.id === instance.currentStepId)) {
        retireStepReservations(instance, step);
      }
    }

    recomputeProgress(instance);
    instance.activity.unshift({
      id: this.ids.next(),
      action: input.action,
      actorId: actor.userId,
      actorName: actor.displayName,
      summary: activitySummary ?? this.actionSummary(input.action),
      comment: input.comment?.trim() || undefined,
      createdAt: now,
      stepInstanceId: activityStepId,
      idempotencyKey,
    });
    state.idempotency[idempotencyKey] = instance.id;
    return instance;
  }

  /**
   * Quyết định của người này ở pha R/C/A hiện tại: suất họ giữ và kết quả. Không phải pha R/C/A hoặc không phải
   * duyệt / hoàn thành / từ chối / trả lại thì không ghi. Ở pha "tất cả phải duyệt", người giữ suất nhận các suất của
   * mình còn chờ; quản trị can thiệp không giữ suất (hoặc đã duyệt xong suất của mình) thì duyệt thay mọi suất còn chờ.
   */
  private stageDecisionFor(
    instance: ProcedureInstance,
    current: ProcedureInstanceStep,
    actor: ProcedureActor,
    action: ApplyProcedureActionRequest['action'],
    now: string,
  ): ProcedureStageDecision | undefined {
    const role = current.currentRoleStage;
    if (!isApproverStage(role)) return undefined;
    const decision =
      action === 'approve' || action === 'complete'
        ? 'approved'
        : action === 'reject'
          ? 'rejected'
          : action === 'return'
            ? 'returned'
            : undefined;
    if (!decision) return undefined;
    const mine = actorStageSlotIds(instance, current, role, actor);
    let slotIds = mine;
    let override = false;
    if (decision === 'approved') {
      const open = new Set(openSlots(current, role).map((slot) => slot.id));
      slotIds = mine.filter((id) => open.has(id));
      if (!slotIds.length && actor.isOverride) {
        // Quản trị duyệt thay: chế độ tất cả → mọi suất còn chờ; một-trong-số → không gắn suất nào.
        slotIds = requiresAllApprovers(current, role) ? [...open] : [];
        override = true;
      } else if (!slotIds.length && requiresAllApprovers(current, role)) {
        throw new ProcedureEngineError('conflict', 'Bạn đã duyệt phần của mình ở bước này; đang chờ những người duyệt còn lại.');
      }
    } else if (!mine.length && actor.isOverride) {
      override = true;
    }
    return {
      role,
      slotIds,
      decision,
      userId: actor.userId,
      userName: actor.displayName,
      at: now,
      ...(override ? { override: true } : {}),
    };
  }

  /**
   * Thông điệp khi người duyệt bấm mà không còn thao tác: đã duyệt xong phần mình ở pha "tất cả phải duyệt", hoặc người
   * khác đã duyệt pha / bước người này được giao (chế độ một-trong-số). Undefined khi không thuộc hai trường hợp đó.
   */
  private resolvedApprovalMessage(
    instance: ProcedureInstance,
    actor: ProcedureActor,
    action: ApplyProcedureActionRequest['action'],
  ): string | undefined {
    if (!['approve', 'complete', 'reject', 'return'].includes(action)) return undefined;
    if (hasFinishedOwnApproval(instance, actor)) {
      return 'Bạn đã duyệt phần của mình ở bước này; đang chờ những người duyệt còn lại.';
    }
    const current = instance.steps.find((step) => step.id === instance.currentStepId);
    const stages = current ? runtimeStages(current.assignments) : [];
    const currentIndex = current?.currentRoleStage ? stages.indexOf(current.currentRoleStage) : -1;
    for (const step of [...instance.steps].sort((left, right) => right.order - left.order)) {
      const decisions = [...(step.stageDecisions ?? [])].reverse();
      for (const decision of decisions) {
        if (decision.decision !== 'approved' || decision.userId === actor.userId) continue;
        const passed =
          step.status === 'completed' ||
          (step.id === current?.id && stages.indexOf(decision.role) < currentIndex);
        if (!passed) continue;
        if (!actorStageSlotIds(instance, step, decision.role, actor).length) continue;
        return `Bước “${step.name}” đã được ${decision.userName} duyệt; bạn không cần duyệt nữa.`;
      }
    }
    return undefined;
  }

  private isLastStage(step: ProcedureInstanceStep): boolean {
    const stages = runtimeStages(step.assignments);
    return !step.currentRoleStage || stages.indexOf(step.currentRoleStage) === stages.length - 1;
  }

  /**
   * Hoàn tất pha hiện tại. Còn pha sau trong cùng bước thì chuyển pha (S→R→E→C→A,
   * không đổi); hết pha thì rời bước — đi tiếp theo LUỒNG: rẽ nhánh nếu có
   * gateway đứng sau, hợp nhánh nếu là bước cuối của nhánh.
   */
  private advance(
    instance: ProcedureInstance,
    current: ProcedureInstanceStep,
    now: string,
    state?: ProcedureTenantState,
    managers?: ProcedureManagerContext,
  ): void {
    const stages = runtimeStages(current.assignments);
    const stageIndex = current.currentRoleStage
      ? stages.indexOf(current.currentRoleStage)
      : -1;
    const nextStage = stages[stageIndex + 1];
    if (nextStage) {
      current.currentRoleStage = nextStage;
      current.status =
        nextStage === 'C' || nextStage === 'A' ? 'ready' : 'active';
      return;
    }

    current.status = 'completed';
    current.completedAt = now;
    if (state) this.startLinkedProcedure(state, instance, current, now, managers);
    const decision = moveToNextStep(instance, current, this.flowContext(now, managers));
    if (decision) this.recordGatewayDecision(instance, current, decision, now);
  }

  /**
   * Trả hồ sơ về một bước đã đi qua.
   *
   * Bước đích phải nằm trên ĐƯỜNG ĐÃ ĐI: khi có nhánh, "bước đứng trước theo
   * thứ tự" có thể là bước của nhánh không đi. C có điểm quay về cố định từ lúc
   * thiết kế (ý nghĩa của C(x)) nên không được tự chọn nơi khác; A chọn được bất
   * kỳ bước nào đã đi qua; không chọn thì về bước liền trước trên đường đi.
   */
  private returnToPreviousStep(
    instance: ProcedureInstance,
    current: ProcedureInstanceStep,
    now: string,
    requestedStepId?: string,
    managers?: ProcedureManagerContext,
  ): void {
    const targets = returnTargetStepIds(instance);
    if (!targets.length) {
      throw new ProcedureEngineError('validation', 'Không có bước trước để trả lại.');
    }
    const fixed =
      current.currentRoleStage === 'C' &&
      current.assignments.some((assignment) => assignment.role === 'C' && assignment.fixedRollbackStepId);

    let targetId: string;
    if (requestedStepId) {
      if (fixed && !targets.includes(requestedStepId)) {
        throw new ProcedureEngineError(
          'validation',
          'Bước này đã cấu hình sẵn điểm quay về nên không chọn bước khác được.',
        );
      }
      if (!instance.steps.some((step) => step.id === requestedStepId)) {
        throw new ProcedureEngineError('not_found', 'Không tìm thấy bước muốn trả về.');
      }
      if (!targets.includes(requestedStepId)) {
        throw new ProcedureEngineError(
          'validation',
          'Chỉ trả về được một bước đã đi qua trước bước hiện tại.',
        );
      }
      targetId = requestedStepId;
    } else {
      targetId = targets[targets.length - 1] as string;
    }

    returnToStep(
      instance,
      targetId,
      this.flowContext(now, managers),
      (step) => this.resetStepWork(instance, step),
      (step) => this.stopStepClock(step),
    );
    // Làm lại là cam kết mới: bước được trả về nhận trọn khung SLA mới (đặt trong
    // activateStep), thay vì giữ hạn cũ và đỏ vĩnh viễn.
  }

  /**
   * Xoá dấu vết thực thi của một bước sắp phải làm lại.
   *
   * Không dọn subtask thì `requireSubtasksResolved` thấy chúng vẫn 'completed'
   * và cho duyệt lại ngay — việc bị trả về được thông qua mà không ai làm lại.
   * Kết quả kiểm tồn và đặt giữ chỗ vật tư cũng phải bỏ, vì chúng nói về lần
   * thực hiện trước.
   */
  private resetStepWork(instance: ProcedureInstance, step: ProcedureInstanceStep): void {
    step.materialCheck = undefined;
    retireStepReservations(instance, step);
    if (!instance.subtasks?.length) return;
    instance.subtasks = instance.subtasks.filter(
      (subtask) => subtask.stepInstanceId !== step.id,
    );
  }

  /**
   * Người gọi huỷ hiệu lực được hồ sơ này không: cùng luật với `reverseInstance` (quyền `procedure.instance.reverse`; hồ sơ
   * gắn Workspace và cài đặt `engineReverseWho = admin_or_approver` thì người giữ vai A cũng được), để giao diện hiện nút
   * theo từng hồ sơ thay vì đoán từ quyền override.
   */
  private canReverseInstance(instance: ProcedureInstance, actor: ProcedureActor): boolean {
    if (actor.canReverseInstances === true || (actor.canReverseInstances === undefined && actor.isOverride)) return true;
    return (
      isWorkspaceLinkedInstance(instance) &&
      this.lastLinkSettings.get(actor.tenantId)?.engineReverseWho === 'admin_or_approver' &&
      holdsProcedureRole(instance, actor, 'A')
    );
  }

  private withAuthorization(
    instance: ProcedureInstance,
    actor: ProcedureActor,
  ): ProcedureInstance {
    // Dấu vết trao đổi đã xoá chỉ nằm trong state; cờ sửa/xoá của từng trao đổi tính theo người xem trên bản sao.
    const { deletedComments: _auditTrail, ...visible } = redactSensitiveForActor(instance, actor);
    return {
      ...visible,
      activity: withCommentPermissions(instance, actor, this.clock.now().getTime()),
      sourceSummary: instance.sourceSummary ?? null,
      authorization: {
        ...deriveProcedureAuthorization(
          instance,
          actor,
          this.lastLinkSettings.get(actor.tenantId)?.engineDeleteLinkedWho,
        ),
        canReverse: this.canReverseInstance(instance, actor),
      },
    };
  }

  private normalizeGateways(
    gateways: ProcedureDefinition['gateways'],
    definition: ProcedureDefinition,
  ): ProcedureDefinition['gateways'] {
    const resolved = resolveGatewayStepReferences(gateways, definition.steps, () => this.ids.next());
    return resolved?.length ? resolved : undefined;
  }

  /**
   * Kiểm tra trước khi công bố, không đổi gì: trả đủ lỗi và cảnh báo để màn
   * thiết kế liệt kê một lần, thay vì người dùng sửa từng lỗi một qua nút Công bố.
   */
  async inspectDefinition(
    actor: ProcedureActor,
    definitionId: string,
  ): Promise<ProcedureValidationReport> {
    this.requireDesigner(actor);
    const state = await this.store.read(actor.tenantId);
    const definition = this.requireDefinition(state.definitions, definitionId);
    const report = inspectDefinitionForPublish(
      { ...definition, status: 'draft' },
      await this.readApprovalExceptionCatalog(actor.tenantId),
    );
    return { ...report, warnings: [...report.warnings, ...linkedProcedureWarnings(definition, state.definitions)] };
  }

  /**
   * Ghi giá trị thuộc tính vào hồ sơ đang mở.
   *
   * Kiểu luôn lấy từ định nghĩa đã chụp trong hồ sơ, không tin kiểu client gửi.
   * Chỉ ghi được khoá nằm trong `editableAttributeKeys` của người gọi — cùng một
   * danh sách UI dùng để mở ô nhập.
   */
  private applyAttributeValues(
    instance: ProcedureInstance,
    actor: ProcedureActor,
    values: Record<string, unknown> | undefined,
    now: string,
  ): string[] {
    const entries = Object.entries(values ?? {});
    if (!entries.length) return [];
    const editable = new Set(deriveProcedureAuthorization(instance, actor).editableAttributeKeys ?? []);
    const slots = new Map(instanceAttributeSlots(instance).map((slot) => [slot.key, slot]));
    const changed: string[] = [];
    const next: Record<string, ProcedureAttributeValueRecord> = { ...(instance.attributeValues ?? {}) };
    for (const [key, raw] of entries) {
      const slot = slots.get(key);
      if (!slot) {
        throw new ProcedureEngineError('validation', `Thuộc tính “${key}” không có trong hồ sơ.`);
      }
      if (!editable.has(key)) {
        throw new ProcedureEngineError(
          'forbidden',
          `Bạn không được nhập “${slot.definition.name}” ở thời điểm này.`,
        );
      }
      const value = normalizeAttributeValue(slot.definition, raw);
      if (value) {
        next[key] = { value, enteredBy: actor.userId, enteredAt: now };
      } else {
        delete next[key];
      }
      changed.push(slot.definition.name);
    }
    instance.attributeValues = next;
    return changed;
  }

  async saveAttributeValues(
    actor: ProcedureActor,
    instanceId: string,
    input: SaveProcedureAttributeValuesRequest,
  ): Promise<ProcedureInstance> {
    if (!input?.idempotencyKey?.trim()) {
      throw new ProcedureEngineError('validation', 'Cần idempotency key khi lưu thuộc tính.');
    }
    const result = await this.store.transaction(actor.tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      const key = `attributes:${input.idempotencyKey.trim()}`;
      if (state.idempotency[key] === instance.id) return instance;
      if (instance.status !== 'running') {
        throw new ProcedureEngineError('conflict', 'Hồ sơ không còn chạy.');
      }
      const now = this.clock.now().toISOString();
      const changed = this.applyAttributeValues(instance, actor, input.values, now);
      // Hồ sơ nhiều dự án: số tiền hồ sơ luôn bằng tổng bảng phân bổ, kể cả khi client gửi kèm ô số tiền.
      syncAllocationAmount(instance, actor.userId, now);
      if (changed.length) {
        instance.activity.unshift({
          id: this.ids.next(),
          action: 'comment',
          actorId: actor.userId,
          actorName: actor.displayName,
          summary: `Cập nhật thông tin: ${changed.join(', ')}.`,
          createdAt: now,
          stepInstanceId: instance.currentStepId,
          idempotencyKey: key,
        });
      }
      state.idempotency[key] = instance.id;
      return instance;
    });
    return this.withAuthorization(result, actor);
  }

  /**
   * Chặn rời bước khi còn thuộc tính bắt buộc chưa nhập.
   *
   * Kiểm ở pha CUỐI của bước (chờ chốt Q11): các pha trước có thể nhập dần.
   * Thuộc tính bắt buộc cấp quy trình kiểm khi rời bước đầu — bước của người
   * khởi tạo — để mọi điểm rẽ nhánh phía sau đều có giá trị để đánh giá.
   */
  private requireAttributesFilled(instance: ProcedureInstance, step: ProcedureInstanceStep): void {
    const valueOf = (key: string) => instance.attributeValues?.[key]?.value;
    const missing = missingRequiredAttributes(step.attributes, (definition) =>
      valueOf(attributeValueKey({ scope: 'step', stepId: step.definitionStepId, code: definition.code })),
    );
    const isFirst = firstFlowStepId(
      buildFlowIndex(
        instance.steps.map((item) => ({ id: item.definitionStepId, order: item.order })),
        instance.flow?.gateways,
      ),
    ) === step.definitionStepId;
    // Thuộc tính cấp quy trình có chọn bước nhập thì kiểm khi rời bước nhập của nó;
    // không chọn thì kiểm khi rời bước đầu như trước.
    const dueHere = (instance.flow?.attributes ?? []).filter((definition) =>
      definition.entryStepKeys?.length ? definition.entryStepKeys.includes(step.key) : isFirst,
    );
    missing.push(
      ...missingRequiredAttributes(dueHere, (definition) =>
        valueOf(attributeValueKey({ scope: 'process', code: definition.code })),
      ),
    );
    if (missing.length) {
      throw new ProcedureEngineError(
        'validation',
        `Cần nhập ${missing.map((item) => `“${item.name}”`).join(', ')} trước khi hoàn tất bước “${step.name}”.`,
      );
    }
  }

  /** Kiểm yêu cầu gắn dự án lúc mở hồ sơ; Workspace mới là nơi kiểm quyền với dự án. */
  private validateWorkspaceLinkRequest(
    link: NonNullable<StartProcedureInstanceRequest['workspaceLink']>,
    sourceType: ProcedureInstanceSourceType | undefined,
  ): NonNullable<StartProcedureInstanceRequest['workspaceLink']> {
    if (sourceType && sourceType !== 'manual') {
      throw new ProcedureEngineError('validation', 'Chỉ hồ sơ mở thủ công mới gắn được dự án.');
    }
    const projectId = link.projectId?.trim();
    const projectCode = link.projectCode?.trim();
    if (!projectId || !/^[0-9a-f-]{36}$/i.test(projectId) || !projectCode) {
      throw new ProcedureEngineError('validation', 'Dự án liên quan không hợp lệ.');
    }
    const item = link.workItem ?? {};
    if (item.estimateHours !== undefined && !(Number(item.estimateHours) > 0)) {
      throw new ProcedureEngineError('validation', 'Giờ ước lượng phải lớn hơn 0.');
    }
    if (item.estimatedCost !== undefined && !(Number(item.estimatedCost) >= 0)) {
      throw new ProcedureEngineError('validation', 'Chi phí dự toán không được là số âm.');
    }
    return { projectId, projectCode, workItem: { ...item } };
  }

  /** Mở hồ sơ cho một công việc dự án "Theo quy trình" bên Workspace, khi nhận sự kiện. */
  async startForWorkspaceWorkItem(
    tenantId: string,
    request: WorkItemProcedureRequestedPayload,
  ): Promise<{ ok: true; instance: ProcedureInstance } | { ok: false; reason: string }> {
    return this.startForWorkspaceSource(tenantId, request, {
      definitionId: request.definitionId,
      title: workspaceInstanceTitle(request.projectCode, request.workItemCode, request.title),
      idempotencyKey: workItemIdempotencyKey(request.workItemId, request.requestId),
      sourceType: 'workspace_work_item',
      sourceId: request.workItemId,
      workspaceProject: workspaceProjectRef(request),
    });
  }

  /**
   * Mở hồ sơ cho một việc ngoài dự án "Theo quy trình", cùng luật với công
   * việc dự án: chạy dưới danh nghĩa người giao việc, kiểm vai S như khi họ tự
   * bấm. Tên hồ sơ là `[mã việc]-[tên]`, ví dụ `GV012-Soạn báo giá`.
   */
  async startForWorkspaceStandaloneTask(
    tenantId: string,
    request: StandaloneTaskProcedureRequestedPayload,
  ): Promise<{ ok: true; instance: ProcedureInstance } | { ok: false; reason: string }> {
    return this.startForWorkspaceSource(tenantId, request, {
      definitionId: request.definitionId,
      title: workspaceInstanceTitle('', request.taskCode, request.title),
      idempotencyKey: standaloneTaskIdempotencyKey(request.taskId),
      sourceType: 'workspace_standalone_task',
      sourceId: request.taskId,
    });
  }

  /**
   * Mở hồ sơ thay cho một người dùng Workspace, khi nhận sự kiện.
   *
   * Tra tổ chức của người yêu cầu để kiểm vai S như khi họ tự bấm mở hồ sơ.
   * Quản trị tenant (Workspace đã xác thực) được bỏ qua vai S như ở giao diện.
   * Lỗi nghiệp vụ trả về lý do để báo lại Workspace; lỗi hạ tầng ném ra để sự
   * kiện được xử lý lại.
   */
  private async startForWorkspaceSource(
    tenantId: string,
    requester: {
      readonly requestedBy: string;
      readonly requestedByName?: string;
      readonly requestedByIsTenantAdmin: boolean;
    },
    start: {
      readonly definitionId: string;
      readonly title: string;
      readonly idempotencyKey: string;
      readonly sourceType: 'workspace_work_item' | 'workspace_standalone_task';
      readonly sourceId: string;
      readonly workspaceProject?: ProcedureWorkspaceProjectRef;
    },
  ): Promise<{ ok: true; instance: ProcedureInstance } | { ok: false; reason: string }> {
    const requesterActor = await this.workspaceRequesterActor(tenantId, requester);
    if ('reason' in requesterActor) return { ok: false, reason: requesterActor.reason };
    const actor = requesterActor.actor;
    try {
      const { instance } = await this.startInstanceDetailed(
        actor,
        {
          definitionId: start.definitionId,
          title: start.title,
          idempotencyKey: start.idempotencyKey,
          sourceType: start.sourceType,
          sourceId: start.sourceId,
          initiatedByName: requester.requestedByName,
        },
        start.workspaceProject ? { workspaceProject: start.workspaceProject } : undefined,
      );
      return { ok: true, instance };
    } catch (error) {
      if (error instanceof ProcedureEngineError) return { ok: false, reason: error.message };
      throw error;
    }
  }

  /**
   * Người dùng Workspace làm actor của Quy trình: tra tổ chức để khớp vai S/A; quản trị tenant (Workspace
   * đã xác thực) bỏ qua vai như ở giao diện.
   */
  private async workspaceRequesterActor(
    tenantId: string,
    requester: {
      readonly requestedBy: string;
      readonly requestedByName?: string;
      readonly requestedByIsTenantAdmin: boolean;
    },
    settings?: ProcedureEngineSettings,
  ): Promise<{ actor: ProcedureActor } | { reason: string }> {
    const resolved = await this.initiatorActors?.resolve(
      tenantId,
      requester.requestedBy,
      requester.requestedByName,
    );
    // `allow_if_role_matches`: không chặn sớm người chưa có trong sơ đồ tổ chức; vai S của quy trình quyết định.
    const blockUnresolved =
      (settings ?? (await this.getProcedureLinkSettings(tenantId))).engineStartWithoutOrgChart === 'block';
    if (!resolved && !requester.requestedByIsTenantAdmin && blockUnresolved) {
      return {
        reason: 'Người tạo công việc chưa có trong sơ đồ tổ chức nên không khớp được vai S của quy trình.',
      };
    }
    return {
      actor: {
        ...(resolved ?? {
          tenantId,
          userId: requester.requestedBy,
          membershipId: requester.requestedBy,
          displayName: requester.requestedByName || requester.requestedBy,
          canDesign: false,
          canPublish: false,
          organizationUnitIds: [],
          positionIds: [],
        }),
        canCreateInstances: true,
        isOverride: requester.requestedByIsTenantAdmin,
      } as ProcedureActor,
    };
  }

  /**
   * "Đổi quy trình" cho công việc Workspace: trong MỘT transaction xoá mềm hồ sơ cũ (đánh dấu
   * `replacedByInstanceId` để không phát `procedure.instance.deleted`, công việc được giữ) và mở hồ sơ
   * mới của quy trình khác cho cùng công việc. Hồ sơ mới phát `started_for_work_item` như mọi hồ sơ
   * mở cho công việc.
   *
   * Luật nghiệp vụ nằm ở đây (Workspace chỉ chuyển tiếp): hồ sơ cũ thuộc công việc, đang chạy, còn
   * nguyên vẹn (`replaceableInstanceReason`, chưa có tệp đính kèm), quy trình mới khác quy trình cũ,
   * người yêu cầu là người tạo hồ sơ / giữ vai A / quản trị và giữ vai S của quy trình mới (quản trị bỏ
   * qua). Lỗi nghiệp vụ trả `{ ok: false, reason }`; lỗi hạ tầng ném ra. Gọi lại cùng hồ sơ cũ trả đúng
   * hồ sơ mới đã tạo, không mở thêm.
   */
  async replaceWorkspaceWorkItemInstance(
    tenantId: string,
    workItemId: string,
    request: ReplaceWorkItemInstanceRequest,
  ): Promise<ReplaceWorkItemInstanceOutcome> {
    const expectedId = request.expectedInstanceId?.trim();
    const definitionId = request.definitionId?.trim();
    if (!workItemId?.trim() || !expectedId || !definitionId) {
      return { ok: false, reason: 'Thiếu công việc, hồ sơ hiện tại hoặc quy trình mới.' };
    }
    const settings = await this.getProcedureLinkSettings(tenantId);
    if (settings.engineChangeEligibility === 'never') return { ok: false, reason: REPLACE_REASON_DISABLED };
    const requesterActor = await this.workspaceRequesterActor(tenantId, request, settings);
    if ('reason' in requesterActor) return { ok: false, reason: requesterActor.reason };
    const actor = requesterActor.actor;
    const replaceKey = workItemReplaceIdempotencyKey(workItemId, expectedId);
    const title = workspaceInstanceTitle(request.projectCode, request.workItemCode, request.workItemTitle);
    try {
      const newDefinition = (await this.store.read(tenantId)).definitions.find(
        (candidate) => candidate.id === definitionId && !candidate.deletedAt,
      );
      const firstStepId = newDefinition
        ? firstFlowStepId(buildFlowIndex(newDefinition.steps, newDefinition.gateways))
        : null;
      const startManagers = await this.loadManagers(
        tenantId,
        actor.userId,
        undefined,
        !!newDefinition?.steps.some((step) =>
          step.assignments.some((assignment) => assignment.subjectType === 'initiator_manager'),
        ),
      );
      const startCheck = await this.checkMaterials(
        tenantId,
        newDefinition?.steps.find((step) => step.id === firstStepId)?.materials,
      ).catch(() => undefined);
      // Tệp đính kèm nằm ở bảng riêng, đếm NGOÀI transaction (như các lời gọi hạ tầng khác).
      const attachmentCount =
        settings.engineChangeEligibility === 'untouched'
          ? ((await this.attachments?.countForInstance?.(tenantId, expectedId)) ?? 0)
          : 0;

      const outcome = await this.store.transaction(tenantId, (state): ReplaceWorkItemInstanceOutcome => {
        const key = `start:${replaceKey}`;
        const old = state.instances.find((candidate) => candidate.id === expectedId);
        const existing = state.idempotency[key]
          ? state.instances.find((candidate) => candidate.id === state.idempotency[key])
          : undefined;
        if (existing && old) {
          if (existing.definitionId !== definitionId) {
            throw new ProcedureEngineError(
              'conflict',
              `Công việc vừa được người khác đổi sang hồ sơ ${existing.code}; hãy tải lại rồi chọn lại.`,
            );
          }
          return replaceSummary(existing, old);
        }

        if (!old) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ hiện tại của công việc.');
        // Đối chiếu với công việc ĐANG gắn hồ sơ (sau "Đổi công việc liên kết" hoặc hồ sơ mở tay gắn dự án), không
        // phải công việc gốc lúc mở hồ sơ: id công việc cũ đã bị thay thì bị từ chối.
        if (old.workspaceLink?.status === 'pending') {
          throw new ProcedureEngineError(
            'conflict',
            'Hồ sơ đang chờ Workspace đổi công việc liên kết; hãy tải lại sau khi đổi xong rồi thử lại.',
          );
        }
        if (linkedWorkItemId(old) !== workItemId) {
          throw new ProcedureEngineError('conflict', 'Hồ sơ này không thuộc công việc đang đổi quy trình.');
        }
        if (old.deletion || old.status !== 'running' || old.reversal) {
          throw new ProcedureEngineError(
            'conflict',
            replaceableInstanceReason(old, settings.engineChangeEligibility, workItemId) ?? REPLACE_REASON_ENDED,
          );
        }
        if (old.definitionId === definitionId) {
          throw new ProcedureEngineError('validation', 'Quy trình mới trùng với quy trình của hồ sơ hiện tại.');
        }
        const changeWho = settings.engineChangeWho;
        const mayChange =
          actor.isOverride ||
          (changeWho === 'creator_approver_admin' && old.initiatedBy === actor.userId) ||
          (changeWho !== 'admin_only' && holdsProcedureRole(old, actor, 'A'));
        if (!mayChange) {
          throw new ProcedureEngineError(
            'forbidden',
            changeWho === 'admin_only'
              ? 'Chỉ quản trị mới đổi được quy trình.'
              : changeWho === 'approver_admin'
                ? 'Chỉ người phê duyệt (vai A) hoặc quản trị mới đổi được quy trình.'
                : 'Chỉ người tạo hồ sơ, người phê duyệt (vai A) hoặc quản trị mới đổi được quy trình.',
          );
        }
        const untouched = replaceableInstanceReason(old, settings.engineChangeEligibility, workItemId);
        if (untouched) throw new ProcedureEngineError('conflict', untouched);
        if (attachmentCount > 0) throw new ProcedureEngineError('conflict', REPLACE_REASON_ATTACHMENTS);

        const definition = this.requireDefinition(state.definitions, definitionId);
        if (definition.status !== 'published') {
          throw new ProcedureEngineError('conflict', 'Quy trình mới chưa được công bố.');
        }
        if (
          !actor.isOverride &&
          !definition.steps.some((step) =>
            step.assignments.some((assignment) => canStartWithAssignment(assignment, actor)),
          )
        ) {
          throw new ProcedureEngineError('forbidden', 'Bạn chưa được phân vai S để khởi tạo quy trình này.');
        }

        const now = this.clock.now().toISOString();
        const instance = this.buildInstance(definition, now, {
          title,
          initiatedBy: actor.userId,
          initiatedByName: request.requestedByName || actor.displayName,
          sourceType: 'workspace_work_item',
          sourceId: workItemId,
          initiatorPositionId: startManagers.initiatorPositionId,
          managers: startManagers.managers,
          idempotencyKey: key,
        });
        const firstStep = instance.steps.find((step) => step.id === instance.currentStepId);
        if (firstStep && startCheck) firstStep.materialCheck = startCheck;
        // Cùng công việc nên cùng dự án: hồ sơ mới giữ dự án của hồ sơ cũ. Liên kết đã gắn (đổi công việc / mở tay
        // gắn dự án) là dự án hiện tại của công việc, nên được ưu tiên hơn dự án chụp lúc mở hồ sơ.
        const project = currentWorkspaceProject(old);
        if (project) instance.workspaceProject = project;
        state.instances.push(instance);
        state.idempotency[key] = instance.id;

        const reason = `Đổi quy trình sang ${definition.name} (${definition.code})`;
        old.status = 'cancelled';
        old.completedAt = now;
        const current = old.steps.find((step) => step.id === old.currentStepId);
        if (current && current.status !== 'completed') {
          current.status = 'cancelled';
          current.completedAt = now;
        }
        if (settings.engineChangeOldInstanceFate === 'cancel_keep') {
          // Giữ hồ sơ cũ để tra cứu: Đã huỷ, không xoá mềm, ghi hồ sơ thay thế.
          old.replacedByInstanceId = instance.id;
          old.activity.unshift({
            id: this.ids.next(),
            action: 'cancel',
            actorId: actor.userId,
            actorName: actor.displayName,
            summary: 'Đã huỷ hồ sơ do đổi quy trình.',
            comment: `${reason}; hồ sơ mới ${instance.code}.`,
            createdAt: now,
          });
        } else {
          old.deletion = {
            deletedAt: now,
            deletedBy: actor.userId,
            deletedByName: actor.displayName,
            reason,
            replacedByInstanceId: instance.id,
          };
          old.activity.unshift({
            id: this.ids.next(),
            action: 'delete',
            actorId: actor.userId,
            actorName: actor.displayName,
            summary: 'Đã xoá hồ sơ do đổi quy trình.',
            comment: `${reason}; hồ sơ mới ${instance.code}.`,
            createdAt: now,
          });
        }
        return replaceSummary(instance, old);
      });
      // Hồ sơ mới có bước đầu cần vật tư: giữ chỗ ngay (gọi lại cùng khoá thì Kho trả phiếu cũ, không giữ thêm).
      if (outcome.ok) {
        const created = (await this.store.read(tenantId)).instances.find(
          (candidate) => candidate.id === outcome.instance.id,
        );
        const first = created?.steps.find((step) => step.id === created.currentStepId);
        if (created?.status === 'running' && first?.materials?.length && this.needsMaterialHold(first, true)) {
          await this.holdStepMaterials(tenantId, created.id, first.id, first.materialCheck).catch((error) =>
            this.logger.warn(`Không giữ được vật tư cho hồ sơ ${created.code}: ${errorText(error)}`),
          );
        }
      }
      return outcome;
    } catch (error) {
      if (error instanceof ProcedureEngineError) return { ok: false, reason: error.message };
      throw error;
    }
  }

  /**
   * Nhận kết quả Workspace tạo công việc cho hồ sơ gắn dự án.
   *
   * Thành công thì gắn mã công việc vào tên hồ sơ (`EVN-CV013-…`); bị từ chối
   * thì ghi lý do, hồ sơ vẫn chạy bình thường. Gọi lại nhiều lần cho cùng kết
   * quả không đổi gì thêm.
   */
  async applyWorkspaceLinkResult(
    tenantId: string,
    result:
      | {
          instanceId: string;
          linked: { workItemId: string; workItemCode: string; projectCode: string; projectName?: string };
          allocationKey?: string;
        }
      | { instanceId: string; rejected: string; allocationKey?: string },
  ): Promise<void> {
    const now = this.clock.now().toISOString();
    await this.store.transaction(tenantId, (state) => {
      const instance = state.instances.find((item) => item.id === result.instanceId);
      const link = instance?.workspaceLink;
      if (!instance || !link) return;
      // Hồ sơ nhiều dự án: kết quả của công việc ở một dự án phụ ghi vào đúng liên kết của dòng đó.
      const extraIndex =
        result.allocationKey && result.allocationKey !== link.allocationKey
          ? (instance.extraWorkspaceLinks ?? []).findIndex((item) => item.allocationKey === result.allocationKey)
          : -1;
      if (result.allocationKey && result.allocationKey !== link.allocationKey) {
        const extra = instance.extraWorkspaceLinks?.[extraIndex];
        if (!extra || !instance.extraWorkspaceLinks) return;
        if ('linked' in result) {
          if (extra.status === 'linked' && extra.workItemId === result.linked.workItemId) return;
          instance.extraWorkspaceLinks[extraIndex] = {
            ...extra,
            status: 'linked',
            workItemId: result.linked.workItemId,
            workItemCode: result.linked.workItemCode,
            ...(result.linked.projectName?.trim() ? { projectName: result.linked.projectName.trim() } : {}),
            error: undefined,
            resolvedAt: now,
          };
        } else if (extra.status !== 'linked') {
          instance.extraWorkspaceLinks[extraIndex] = { ...extra, status: 'rejected', error: result.rejected, resolvedAt: now };
        }
        return;
      }
      if ('linked' in result) {
        if (link.status === 'linked' && link.workItemId === result.linked.workItemId) return;
        const settled = { ...link };
        delete settled.previous;
        delete settled.replacesWorkItemId;
        instance.workspaceLink = {
          ...settled,
          status: 'linked',
          workItemId: result.linked.workItemId,
          workItemCode: result.linked.workItemCode,
          // Tên dự án Workspace báo kèm, để màn hồ sơ hiện hồ sơ thuộc dự án nào; sự kiện cũ không có thì giữ tên đã có.
          ...(result.linked.projectName?.trim() ? { projectName: result.linked.projectName.trim() } : {}),
          error: undefined,
          resolvedAt: now,
        };
        instance.title = workspaceInstanceTitle(
          result.linked.projectCode || link.projectCode,
          result.linked.workItemCode,
          link.baseTitle,
        );
        return;
      }
      if (link.status === 'linked') return;
      if (link.replacesWorkItemId) {
        // Đổi công việc liên kết bị từ chối: giữ nguyên liên kết cũ, ghi lý do vào nhật ký.
        instance.workspaceLink = link.previous;
        instance.activity.unshift({
          id: this.ids.next(),
          action: 'relink',
          actorId: link.requestedBy,
          actorName: 'Workspace',
          summary: 'Không đổi được công việc liên kết; giữ nguyên liên kết cũ.',
          comment: result.rejected,
          createdAt: now,
        });
        return;
      }
      instance.workspaceLink = { ...link, status: 'rejected', error: result.rejected, resolvedAt: now };
    });
  }

  /* ------------------------- Kết quả từ Tài chính ------------------------- */

  /**
   * Tìm bước Tài chính mà sự kiện của Tài chính nhắm tới. Trả `undefined` (bỏ qua
   * sự kiện) khi hồ sơ đã kết thúc, bước không còn là bước hiện tại, không còn
   * chờ, hoặc sự kiện thuộc một lần kích hoạt cũ: kết quả muộn không được đụng
   * tới lần xử lý mới của bước.
   */
  private waitingFinanceStep(
    state: ProcedureTenantState,
    payload: { readonly instanceId: string; readonly stepInstanceId: string; readonly activation: number },
  ): { instance: ProcedureInstance; step: ProcedureInstanceStep } | undefined {
    const instance = state.instances.find((candidate) => candidate.id === payload?.instanceId);
    if (!instance || instance.status !== 'running' || instance.currentStepId !== payload.stepInstanceId) return undefined;
    const step = instance.steps.find((candidate) => candidate.id === payload.stepInstanceId);
    if (!step || !isFinanceStepWaiting(step) || step.financeVoucher?.activation !== payload.activation) return undefined;
    return { instance, step };
  }

  /** Tài chính đã tạo/cập nhật phiếu nháp cho bước: ghi mã phiếu để hồ sơ hiển thị. */
  async applyFinanceVoucherLinked(tenantId: string, payload: FinanceVoucherLinkedPayload): Promise<void> {
    const now = this.clock.now().toISOString();
    await this.store.transaction(tenantId, (state) => {
      const target = this.waitingFinanceStep(state, payload);
      const voucher = target?.step.financeVoucher;
      if (!target || !voucher || voucher.state === 'returned') return;
      if (payload.allocationKey && voucher.vouchers?.length) {
        // Hồ sơ nhiều dự án: cập nhật đúng phiếu của dòng; phần đơn lẻ giữ phiếu dòng đầu và tổng tiền cho ứng dụng cũ.
        const vouchers = voucher.vouchers.map((item) =>
          item.allocationKey === payload.allocationKey && item.state !== 'posted' && item.state !== 'cancelled'
            ? { ...item, state: 'linked' as const, voucherId: payload.voucherId, code: payload.code, amount: Number(payload.amount), updatedAt: now }
            : item,
        );
        target.step.financeVoucher = { ...voucher, ...splitSummary(vouchers), state: 'linked', vouchers, updatedAt: now };
        return;
      }
      target.step.financeVoucher = {
        ...voucher,
        state: 'linked',
        voucherId: payload.voucherId,
        code: payload.code,
        amount: Number(payload.amount),
        updatedAt: now,
      };
    });
  }

  /**
   * Phiếu đã ghi sổ: đóng bước Tài chính với người thực hiện là người ghi sổ rồi đi
   * tiếp theo luồng. Tiền đã ghi sổ nên kết quả luôn được áp; người ghi sổ không
   * còn phụ trách bước (đổi chức danh giữa chừng...) chỉ để lại cảnh báo trong nhật ký.
   */
  async applyFinanceVoucherPosted(tenantId: string, payload: FinanceVoucherPostedPayload): Promise<void> {
    const snapshotState = await this.store.read(tenantId);
    const snapshot = snapshotState.instances.find((candidate) => candidate.id === payload?.instanceId);
    if (!snapshot) return;
    // Bước Tài chính xong có thể mở hồ sơ nối tiếp kế thừa người khởi tạo: nạp chuỗi quản lý cho cả hồ sơ đó.
    const managers = needsManagerChainIncludingLinked(snapshot, snapshotState.definitions)
      ? (await this.loadManagers(tenantId, snapshot.initiatedBy, snapshot.initiatorPositionId, true)).managers
      : undefined;
    const permissionWarning = await this.financePosterWarning(tenantId, snapshot, payload);

    await this.store.transaction(tenantId, (state) => {
      const split = Boolean(payload.allocationKey);
      // Phiếu của hồ sơ nhiều dự án: khoá theo từng dòng (một bước có N lần ghi sổ).
      const idempotencyKey = split
        ? `finance:posted:${payload.stepInstanceId}:${payload.activation}:${payload.allocationKey}`
        : `finance:posted:${payload.stepInstanceId}:${payload.activation}`;
      if (state.idempotency[idempotencyKey]) return;
      const target = this.waitingFinanceStep(state, payload);
      if (!target) return;
      const { instance, step } = target;
      const now = this.clock.now().toISOString();
      const actorName = payload.postedByName?.trim() || 'Kế toán';
      const current = step.financeVoucher as NonNullable<ProcedureInstanceStep['financeVoucher']>;
      if (split && current.vouchers?.length) {
        const vouchers: ProcedureStepFinanceVoucherItem[] = current.vouchers.map((item) =>
          item.allocationKey === payload.allocationKey
            ? {
                ...item,
                state: 'posted',
                voucherId: payload.voucherId,
                code: payload.code,
                amount: Number(payload.amount),
                postedAt: payload.postedAt,
                postedBy: payload.postedBy,
                ...(payload.postedByName ? { postedByName: payload.postedByName } : {}),
                updatedAt: now,
              }
            : item,
        );
        step.financeVoucher = { ...current, ...splitSummary(vouchers), vouchers, updatedAt: now };
        const label = voucherItemLabel(vouchers, payload.allocationKey as string, payload.code);
        state.idempotency[idempotencyKey] = instance.id;
        // Tài chính báo lại phiếu đã ghi sổ từ trước (hồ sơ bị trả về rồi quay lại): không ghi thêm nhật ký.
        const already = current.vouchers.find((item) => item.allocationKey === payload.allocationKey);
        const repeated = already?.state === 'posted' && already.voucherId === payload.voucherId && already.postedAt === payload.postedAt;
        if (!allLiveVouchersPosted(vouchers)) {
          if (repeated) return;
          // Còn phiếu chưa ghi sổ: bước vẫn chờ, chỉ ghi nhật ký.
          instance.activity.unshift({
            id: this.ids.next(),
            action: 'comment',
            actorId: payload.postedBy,
            actorName,
            summary: `Đã ghi sổ ${label} bởi ${actorName}; còn ${liveVoucherItems(vouchers).filter((item) => item.state !== 'posted').length} phiếu chờ ghi sổ.`,
            createdAt: now,
            stepInstanceId: step.id,
            idempotencyKey,
          });
          return;
        }
        this.closeSplitFinanceStep(state, instance, step, now, managers, {
          actorId: payload.postedBy,
          actorName,
          summary: `Đã ghi sổ ${label} bởi ${actorName}; đủ ${liveVoucherItems(vouchers).length} phiếu của hồ sơ.`,
          idempotencyKey,
          warning: permissionWarning,
        });
        return;
      }
      ensurePath(instance);
      step.financeVoucher = {
        ...(step.financeVoucher as NonNullable<ProcedureInstanceStep['financeVoucher']>),
        state: 'posted',
        voucherId: payload.voucherId,
        code: payload.code,
        amount: Number(payload.amount),
        postedAt: payload.postedAt,
        postedBy: payload.postedBy,
        postedByName: payload.postedByName,
        updatedAt: now,
      };
      // Bước Tài chính chỉ có vai R (và I theo dõi), nhưng vẫn đi hết các pha còn lại
      // cho chắc: bước phải rời vị trí hiện tại sau khi tiền đã ghi sổ.
      for (let guard = 0; guard < 6 && step.status !== 'completed' && instance.currentStepId === step.id; guard += 1) {
        this.advance(instance, step, now, state, managers);
      }
      recomputeProgress(instance);
      if (permissionWarning) {
        instance.activity.unshift({
          id: this.ids.next(),
          action: 'comment',
          actorId: PROCEDURE_SYSTEM_ACTOR_ID,
          actorName: 'Hệ thống',
          summary: permissionWarning,
          createdAt: now,
          stepInstanceId: step.id,
          idempotencyKey: `${idempotencyKey}:warning`,
        });
      }
      instance.activity.unshift({
        id: this.ids.next(),
        action: 'complete',
        actorId: payload.postedBy,
        actorName,
        summary: `Đã ghi sổ ${payload.code} bởi ${actorName}.`,
        createdAt: now,
        stepInstanceId: step.id,
        idempotencyKey,
      });
      state.idempotency[idempotencyKey] = instance.id;
    });
  }

  /** Kế toán trả hồ sơ về: trả về bước đã cấu hình (mặc định bước liền trước), kèm lý do. */
  async applyFinanceVoucherReturned(tenantId: string, payload: FinanceVoucherReturnedPayload): Promise<void> {
    const snapshot = (await this.store.read(tenantId)).instances.find((candidate) => candidate.id === payload?.instanceId);
    if (!snapshot) return;
    const managers = needsManagerChain(snapshot)
      ? (await this.loadManagers(tenantId, snapshot.initiatedBy, snapshot.initiatorPositionId, true)).managers
      : undefined;

    await this.store.transaction(tenantId, (state) => {
      const idempotencyKey = `finance:returned:${payload.stepInstanceId}:${payload.activation}`;
      if (state.idempotency[idempotencyKey]) return;
      const target = this.waitingFinanceStep(state, payload);
      if (!target) return;
      const { instance, step } = target;
      const now = this.clock.now().toISOString();
      const reason = payload.reason?.trim() || 'Không ghi lý do.';
      const actorName = payload.actorName?.trim() || 'Kế toán';
      ensurePath(instance);
      step.financeVoucher = {
        ...(step.financeVoucher as NonNullable<ProcedureInstanceStep['financeVoucher']>),
        state: 'returned',
        voucherId: payload.voucherId,
        returnedReason: reason,
        updatedAt: now,
      };
      // Bước đích cấu hình theo id bước định nghĩa; không còn nằm trên đường đã đi
      // (nhánh khác) thì về bước liền trước như mọi lần trả về khác.
      const targets = returnTargetStepIds(instance);
      const configured = step.integration?.returnToStepId
        ? stepByDefinitionId(instance, step.integration.returnToStepId)?.id
        : undefined;
      this.returnToPreviousStep(
        instance,
        step,
        now,
        configured && targets.includes(configured) ? configured : undefined,
        managers,
      );
      recomputeProgress(instance);
      instance.activity.unshift({
        id: this.ids.next(),
        action: 'return',
        actorId: payload.actorId,
        actorName,
        summary: `Kế toán trả hồ sơ về từ bước ${step.name}.`,
        comment: reason,
        createdAt: now,
        stepInstanceId: step.id,
        idempotencyKey,
      });
      state.idempotency[idempotencyKey] = instance.id;
    });
  }

  /**
   * Tài chính đã HUỶ GHI SỔ phiếu của bước: hồ sơ (đã hoàn thành, hoặc đã đi tiếp một bước chưa ai đụng tới) mở lại về bước Tài chính
   * cho tới khi phiếu được ghi sổ lại. Tái dùng đường Hoàn duyệt (`withdrawApproval`): đoạn đường tới bước kế và quyết định rẽ
   * nhánh sau bước này hết hiệu lực nhưng không xoá dấu vết, đồng hồ SLA của bước chạy lại. Tài chính đã giữ sẵn phiếu nháp ở lần
   * kích hoạt `newActivation`, nên bước nhận luôn lần này (trạng thái `linked`, không phát yêu cầu tạo phiếu mới) để lần ghi sổ lại
   * không bị khoá idempotency của lần cũ chặn.
   *
   * Sự kiện không còn khớp (lần kích hoạt cũ, hồ sơ đã đổi) thì bỏ qua; nếu bước vẫn đúng là bước đã ghi sổ nhưng hồ sơ không còn mở
   * lại được (vd. bước sau đã được xử lý trong lúc chờ) thì để lại cảnh báo trong nhật ký vì hai bên đang lệch nhau.
   */
  async applyFinanceVoucherUnposted(tenantId: string, payload: FinanceVoucherUnpostedPayload): Promise<void> {
    const snapshot = (await this.store.read(tenantId)).instances.find((candidate) => candidate.id === payload?.instanceId);
    if (!snapshot) return;
    const managers = needsManagerChain(snapshot)
      ? (await this.loadManagers(tenantId, snapshot.initiatedBy, snapshot.initiatorPositionId, true)).managers
      : undefined;

    await this.store.transaction(tenantId, (state) => {
      const idempotencyKey = payload.allocationKey
        ? `finance:unposted:${payload.stepInstanceId}:${payload.activation}:${payload.allocationKey}`
        : `finance:unposted:${payload.stepInstanceId}:${payload.activation}`;
      if (state.idempotency[idempotencyKey]) return;
      const instance = state.instances.find((candidate) => candidate.id === payload.instanceId);
      if (!instance) return;
      const evaluation = evaluateFinanceUnpost(state.instances, instance, payload.stepInstanceId, payload.activation);
      if (evaluation.allowed && !evaluation.plan) {
        // Hồ sơ nhiều dự án còn ở bước Tài chính: phiếu này về chờ ghi sổ, bước sang lần kích hoạt mới cùng Tài chính.
        const { step } = evaluation;
        const now = this.clock.now().toISOString();
        const actorName = payload.actorName?.trim() || 'Kế toán';
        const current = step.financeVoucher as NonNullable<ProcedureInstanceStep['financeVoucher']>;
        const vouchers = (current.vouchers ?? []).map((item) =>
          item.allocationKey === payload.allocationKey
            ? (() => {
                const { postedAt: _at, postedBy: _by, postedByName: _name, ...rest } = item;
                return { ...rest, state: 'linked' as const, voucherId: payload.voucherId, code: payload.code, updatedAt: now };
              })()
            : item,
        );
        step.financeVoucher = { ...current, ...splitSummary(vouchers), activation: payload.newActivation, state: 'linked', vouchers, updatedAt: now };
        instance.activity.unshift({
          id: this.ids.next(),
          action: 'comment',
          actorId: payload.actorId,
          actorName,
          summary: `${actorName} đã huỷ ghi sổ ${voucherItemLabel(vouchers, payload.allocationKey ?? '', payload.code)}; phiếu về chờ ghi sổ.`,
          comment: payload.reason?.trim() || undefined,
          createdAt: now,
          stepInstanceId: step.id,
          idempotencyKey,
        });
        state.idempotency[idempotencyKey] = instance.id;
        return;
      }
      const now = this.clock.now().toISOString();
      const actorName = payload.actorName?.trim() || 'Kế toán';
      if (!evaluation.allowed) {
        // Chỉ cảnh báo khi đúng là bước đã ghi sổ ở lần đó: sự kiện muộn của lần cũ thì im lặng bỏ qua.
        const posted = instance.steps.find((candidate) => candidate.id === payload.stepInstanceId)?.financeVoucher;
        if (posted?.state === 'posted' && posted.activation === payload.activation) {
          instance.activity.unshift({
            id: this.ids.next(),
            action: 'comment',
            actorId: PROCEDURE_SYSTEM_ACTOR_ID,
            actorName: 'Hệ thống',
            summary: `Cảnh báo: ${actorName} đã huỷ ghi sổ ${payload.code} nhưng hồ sơ không mở lại được: ${evaluation.reason}`,
            createdAt: now,
            stepInstanceId: payload.stepInstanceId,
            idempotencyKey: `${idempotencyKey}:warning`,
          });
          // Giao lại sự kiện không thêm cảnh báo thứ hai.
          state.idempotency[idempotencyKey] = instance.id;
        }
        return;
      }
      const { plan, step } = evaluation;
      ensurePath(instance);
      withdrawApproval(
        instance,
        plan,
        this.flowContext(now, managers),
        (target) => this.resetStepWork(instance, target),
        (target) => this.stopStepClock(target),
      );
      // Hồ sơ đã hoàn thành thì quay lại đang chạy; đang chạy thì đã nằm ở bước Tài chính nhờ `withdrawApproval`.
      instance.status = 'running';
      instance.completedAt = undefined;
      instance.currentStepId = step.id;
      step.stageDecisions = undefined;
      const voucher = step.financeVoucher as NonNullable<ProcedureInstanceStep['financeVoucher']>;
      // Hồ sơ nhiều dự án: chỉ phiếu bị huỷ ghi sổ về chờ, các phiếu khác giữ trạng thái (đã ghi sổ vẫn là đã ghi sổ).
      const vouchers = payload.allocationKey && voucher.vouchers?.length
        ? voucher.vouchers.map((item) =>
            item.allocationKey === payload.allocationKey
              ? (() => {
                  const { postedAt: _at, postedBy: _by, postedByName: _name, ...rest } = item;
                  return { ...rest, state: 'linked' as const, voucherId: payload.voucherId, code: payload.code, updatedAt: now };
                })()
              : item,
          )
        : undefined;
      step.financeVoucher = {
        activation: payload.newActivation,
        state: 'linked',
        requestedAt: voucher.requestedAt,
        voucherId: payload.voucherId,
        code: payload.code,
        ...(voucher.amount !== undefined ? { amount: voucher.amount } : {}),
        ...(vouchers ? { ...splitSummary(vouchers), vouchers } : {}),
        updatedAt: now,
      };
      recomputeProgress(instance);
      // `withdraw` (không phải `return`): đây là rút lại chính thao tác ghi sổ. Dòng này đứng cuối nhật ký nên người nào cũng
      // không còn kế hoạch Hoàn duyệt (`findWithdrawPlan` chỉ xét `complete`/`approve`), và người tạo hồ sơ không bị báo "đã xử lý
      // bước" vì hồ sơ vừa từ hoàn thành về đang chạy.
      instance.activity.unshift({
        id: this.ids.next(),
        action: 'withdraw',
        actorId: payload.actorId,
        actorName,
        summary: `${actorName} đã huỷ ghi sổ ${payload.code}; hồ sơ quay lại bước “${step.name}” chờ ghi sổ.`,
        comment: payload.reason?.trim() || undefined,
        createdAt: now,
        stepInstanceId: step.id,
        idempotencyKey,
      });
      state.idempotency[idempotencyKey] = instance.id;
    });
  }

  /**
   * Tài chính đã HUỶ RIÊNG một phiếu của hồ sơ nhiều dự án: chỉ phiếu đó hết hiệu lực, hồ sơ và phiếu khác giữ nguyên. Bước đang
   * chờ thì xét lại: mọi phiếu còn hiệu lực đã ghi sổ → đóng bước; không còn phiếu hiệu lực nào → trả hồ sơ về như kế toán trả về
   * (đúng hành vi huỷ phiếu đơn: hồ sơ được duyệt lại thì có phiếu mới). Sự kiện của lần kích hoạt khác bị bỏ qua.
   */
  async applyFinanceVoucherCancelled(tenantId: string, payload: FinanceVoucherCancelledPayload): Promise<void> {
    const read = await this.store.read(tenantId);
    const snapshot = read.instances.find((candidate) => candidate.id === payload?.instanceId);
    if (!snapshot || !payload.allocationKey) return;
    const managers = needsManagerChainIncludingLinked(snapshot, read.definitions)
      ? (await this.loadManagers(tenantId, snapshot.initiatedBy, snapshot.initiatorPositionId, true)).managers
      : undefined;

    await this.store.transaction(tenantId, (state) => {
      const idempotencyKey = `finance:cancelled:${payload.stepInstanceId}:${payload.activation}:${payload.allocationKey}:${payload.voucherId}`;
      if (state.idempotency[idempotencyKey]) return;
      const instance = state.instances.find((candidate) => candidate.id === payload.instanceId);
      const step = instance?.steps.find((candidate) => candidate.id === payload.stepInstanceId);
      const current = step?.financeVoucher;
      if (!instance || !step || !current?.vouchers?.length || current.activation !== payload.activation) return;
      if (!current.vouchers.some((item) => item.allocationKey === payload.allocationKey)) return;
      const now = this.clock.now().toISOString();
      const actorName = payload.actorName?.trim() || 'Kế toán';
      const vouchers = current.vouchers.map((item) =>
        item.allocationKey === payload.allocationKey
          ? {
              ...item,
              state: 'cancelled' as const,
              code: payload.code || item.code,
              cancelledReason: payload.reason?.trim() || 'Kế toán huỷ phiếu',
              ...(payload.wasPosted ? { wasPosted: true } : {}),
              updatedAt: now,
            }
          : item,
      );
      step.financeVoucher = { ...current, ...splitSummary(vouchers), vouchers, updatedAt: now };
      state.idempotency[idempotencyKey] = instance.id;
      const label = voucherItemLabel(vouchers, payload.allocationKey, payload.code);
      const waiting = instance.status === 'running' && instance.currentStepId === step.id && isFinanceStepWaiting(step);
      if (waiting && allLiveVouchersPosted(vouchers)) {
        this.closeSplitFinanceStep(state, instance, step, now, managers, {
          actorId: payload.actorId,
          actorName,
          summary: `${actorName} đã huỷ ${label}; các phiếu còn lại đã ghi sổ đủ nên bước Tài chính đóng.`,
          comment: payload.reason,
          idempotencyKey,
        });
        return;
      }
      if (waiting && !liveVoucherItems(vouchers).length) {
        // Không còn phiếu nào hiệu lực: như huỷ phiếu đơn, hồ sơ về bước đã cấu hình để duyệt lại.
        ensurePath(instance);
        step.financeVoucher = { ...step.financeVoucher, state: 'returned', returnedReason: payload.reason, updatedAt: now };
        const targets = returnTargetStepIds(instance);
        const configured = step.integration?.returnToStepId ? stepByDefinitionId(instance, step.integration.returnToStepId)?.id : undefined;
        this.returnToPreviousStep(instance, step, now, configured && targets.includes(configured) ? configured : undefined, managers);
        recomputeProgress(instance);
        instance.activity.unshift({
          id: this.ids.next(),
          action: 'return',
          actorId: payload.actorId,
          actorName,
          summary: `${actorName} đã huỷ ${label}; mọi phiếu của hồ sơ đã bị huỷ nên hồ sơ được trả về từ bước ${step.name}.`,
          comment: payload.reason,
          createdAt: now,
          stepInstanceId: step.id,
          idempotencyKey,
        });
        return;
      }
      instance.activity.unshift({
        id: this.ids.next(),
        action: 'comment',
        actorId: payload.actorId,
        actorName,
        summary: `${actorName} đã huỷ ${label}; hồ sơ và các phiếu khác giữ nguyên.`,
        comment: payload.reason,
        createdAt: now,
        stepInstanceId: step.id,
        idempotencyKey,
      });
    });
  }

  /** Đóng bước Tài chính tách phiếu khi mọi phiếu còn hiệu lực đã ghi sổ, rồi đi tiếp theo luồng (như ghi sổ phiếu đơn). */
  private closeSplitFinanceStep(
    state: ProcedureTenantState,
    instance: ProcedureInstance,
    step: ProcedureInstanceStep,
    now: string,
    managers: ProcedureManagerContext | undefined,
    entry: { actorId: string; actorName: string; summary: string; idempotencyKey: string; comment?: string; warning?: string },
  ): void {
    ensurePath(instance);
    const current = step.financeVoucher as NonNullable<ProcedureInstanceStep['financeVoucher']>;
    const posted = (current.vouchers ?? []).filter((item) => item.state === 'posted');
    const last = posted.reduce<ProcedureStepFinanceVoucherItem | undefined>(
      (latest, item) => (!latest || (item.postedAt ?? '') > (latest.postedAt ?? '') ? item : latest),
      undefined,
    );
    step.financeVoucher = {
      ...current,
      state: 'posted',
      ...(last?.postedAt ? { postedAt: last.postedAt } : {}),
      ...(last?.postedBy ? { postedBy: last.postedBy } : {}),
      ...(last?.postedByName ? { postedByName: last.postedByName } : {}),
      updatedAt: now,
    };
    for (let guard = 0; guard < 6 && step.status !== 'completed' && instance.currentStepId === step.id; guard += 1) {
      this.advance(instance, step, now, state, managers);
    }
    recomputeProgress(instance);
    if (entry.warning) {
      instance.activity.unshift({
        id: this.ids.next(),
        action: 'comment',
        actorId: PROCEDURE_SYSTEM_ACTOR_ID,
        actorName: 'Hệ thống',
        summary: entry.warning,
        createdAt: now,
        stepInstanceId: step.id,
        idempotencyKey: `${entry.idempotencyKey}:warning`,
      });
    }
    instance.activity.unshift({
      id: this.ids.next(),
      action: 'complete',
      actorId: entry.actorId,
      actorName: entry.actorName,
      summary: entry.summary,
      ...(entry.comment?.trim() ? { comment: entry.comment.trim() } : {}),
      createdAt: now,
      stepInstanceId: step.id,
      idempotencyKey: entry.idempotencyKey,
    });
  }

  /**
   * Sửa bảng phân bổ của hồ sơ nhiều dự án khi hồ sơ còn ở trước bước Tài chính (kể cả khi kế toán đã trả hồ sơ về). Người được
   * sửa: người đang xử lý bước hiện tại (hoặc quản trị). Dòng mới → thêm công việc ở dự án đó; dòng bỏ → gỡ công việc của dòng (sự
   * kiện gửi Workspace cùng transaction). Số tiền hồ sơ tự bằng tổng. Phiếu nháp bên Tài chính cập nhật khi hồ sơ tới lại bước
   * Tài chính.
   */
  async saveProjectAllocations(
    actor: ProcedureActor,
    instanceId: string,
    input: SaveProcedureProjectAllocationsRequest,
  ): Promise<ProcedureInstance> {
    if (!input?.idempotencyKey?.trim()) {
      throw new ProcedureEngineError('validation', 'Cần idempotency key khi lưu bảng phân bổ.');
    }
    const result = await this.store.transaction(actor.tenantId, (state) => {
      const instance = state.instances.find((candidate) => candidate.id === instanceId);
      if (!instance || instance.deletion || !isProcedureParticipant(instance, actor)) {
        throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
      }
      const key = `allocations:${input.idempotencyKey.trim()}`;
      if (state.idempotency[key] === instance.id) return instance;
      if (!instanceSplitsByProject(instance)) {
        throw new ProcedureEngineError('validation', 'Hồ sơ này không chia số tiền theo dự án.');
      }
      if (instance.status !== 'running') throw new ProcedureEngineError('conflict', 'Hồ sơ không còn chạy.');
      const current = instance.steps.find((step) => step.id === instance.currentStepId);
      if (!current || isFinanceStep(current) || current.status === 'completed') {
        throw new ProcedureEngineError(
          'conflict',
          'Hồ sơ đang ở bước Tài chính hoặc đã qua; chỉ sửa được bảng phân bổ khi hồ sơ ở bước trước (hoặc bị kế toán trả về).',
        );
      }
      const actions = deriveProcedureAuthorization(instance, actor).availableActions;
      if (!actor.isOverride && !actions.some((action) => action === 'complete' || action === 'approve')) {
        throw new ProcedureEngineError('forbidden', 'Chỉ người đang xử lý bước hiện tại mới sửa được bảng phân bổ.');
      }
      const maxProjects = definitionMaxProjects(instance);
      const change = planAllocationChange(instance, input.allocations, maxProjects, () => this.ids.next());
      const now = this.clock.now().toISOString();
      instance.projectAllocations = change.allocations;
      const link = instance.workspaceLink;
      if (link) {
        if (!link.allocationKey) link.allocationKey = change.allocations[0]?.key;
        const extras = [...(instance.extraWorkspaceLinks ?? [])];
        for (const row of change.removed) {
          const index = extras.findIndex((item) => item.allocationKey === row.key && !item.removedAt);
          if (index >= 0) extras[index] = { ...(extras[index] as ProcedureExtraWorkspaceLink), removedAt: now, removedBy: actor.userId };
        }
        extras.push(
          ...extraLinksFor(change.added.filter((row) => row.key !== link.allocationKey), actor.userId, actor.isOverride, now),
        );
        instance.extraWorkspaceLinks = extras.length ? extras : undefined;
      }
      syncAllocationAmount(instance, actor.userId, now);
      const parts = [
        change.added.length ? `thêm ${change.added.map((row) => row.projectCode).join(', ')}` : '',
        change.removed.length ? `bỏ ${change.removed.map((row) => row.projectCode).join(', ')}` : '',
        change.changed.length ? `sửa ${change.changed.map((row) => row.projectCode).join(', ')}` : '',
      ].filter(Boolean);
      if (parts.length) {
        instance.activity.unshift({
          id: this.ids.next(),
          action: 'comment',
          actorId: actor.userId,
          actorName: actor.displayName,
          summary: `Cập nhật phân bổ theo dự án: ${parts.join('; ')}.`,
          createdAt: now,
          stepInstanceId: instance.currentStepId,
          idempotencyKey: key,
        });
      }
      state.idempotency[key] = instance.id;
      return instance;
    });
    return this.withAuthorization(result, actor);
  }

  /**
   * Kiểm lại người ghi sổ bằng đúng luật `can-act`, trước khi mở transaction (hỏi Core).
   * Trả về câu cảnh báo khi không khớp hoặc không xác minh được; `undefined` khi hợp lệ.
   */
  private async financePosterWarning(
    tenantId: string,
    instance: ProcedureInstance,
    payload: FinanceVoucherPostedPayload,
  ): Promise<string | undefined> {
    const name = payload.postedByName?.trim() || payload.postedBy;
    let actor: ProcedureActor | null = null;
    try {
      actor = this.initiatorActors ? await this.initiatorActors.resolve(tenantId, payload.postedBy) : null;
    } catch {
      return `Cảnh báo: chưa xác minh được ${name} có phụ trách bước Tài chính lúc ghi sổ ${payload.code} (không đọc được sơ đồ tổ chức).`;
    }
    const check = evaluateFinanceStepActor(
      instance,
      payload.stepInstanceId,
      payload.activation,
      actor ?? {
        tenantId,
        userId: payload.postedBy,
        membershipId: '',
        displayName: name,
        canDesign: false,
        canPublish: false,
        canCreateInstances: false,
        isOverride: false,
        organizationUnitIds: [],
        positionIds: [],
      },
    );
    return check.allowed
      ? undefined
      : `Cảnh báo: ${name} ghi sổ ${payload.code} nhưng không phụ trách bước Tài chính lúc nhận kết quả (${check.reason ?? 'không khớp phân công'}).`;
  }

  /** Định nghĩa do phân hệ khác quản lý không sửa được ở Quy trình (chỉ phân hệ nguồn tạo bản mới). */
  private assertNotManaged(definition: ProcedureDefinition): void {
    if (definition.managedBy) {
      throw new ProcedureEngineError(
        'conflict',
        'Quy trình này do phân hệ khác quản lý (ví dụ Quy trình duyệt của Kinh doanh); hãy chỉnh ở phân hệ đó.',
      );
    }
  }

  private requireDefinition(
    definitions: ProcedureDefinition[],
    definitionId: string,
  ): ProcedureDefinition {
    const definition = definitions.find(
      (candidate) => candidate.id === definitionId && !candidate.deletedAt,
    );
    if (!definition) {
      throw new ProcedureEngineError('not_found', 'Không tìm thấy quy trình.');
    }
    return definition;
  }

  private requireDesigner(actor: ProcedureActor): void {
    if (!actor.canDesign) {
      throw new ProcedureEngineError(
        'forbidden',
        'Bạn không có quyền thiết kế hoặc công bố quy trình.',
      );
    }
  }

  private requirePublisher(actor: ProcedureActor): void {
    if (!actor.canPublish) {
      throw new ProcedureEngineError('forbidden', 'Bạn không có quyền công bố hoặc lưu trữ quy trình.');
    }
  }

  private noCurrentStep(): never {
    throw new ProcedureEngineError('conflict', 'Không có bước đang xử lý.');
  }

  private createInstanceCode(now: string, id: string): string {
    return `PR-${now.slice(0, 10).replaceAll('-', '')}-${id.slice(0, 6).toUpperCase()}`;
  }

  private actionSummary(action: ProcedureApplyAction): string {
    const labels: Record<ProcedureApplyAction, string> = {
      withdraw: 'Đã hoàn duyệt, quay lại xử lý bước vừa duyệt.',
      approve: 'Đã phê duyệt pha xử lý hiện tại.',
      reject: 'Đã từ chối phiên quy trình.',
      return: 'Đã trả hồ sơ về bước trước.',
      complete: 'Đã hoàn tất pha xử lý hiện tại.',
      cancel: 'Đã hủy phiên quy trình.',
      comment: 'Đã thêm trao đổi vào hồ sơ.',
    };
    return labels[action];
  }
}

/** Hồ sơ thuộc tab `tab`; `cancelled` gồm mọi hồ sơ dừng giữa chừng (từ chối, huỷ, huỷ hiệu lực). */
function matchesInstanceTab(status: ProcedureInstance['status'], tab: ProcedureHistoryQuery['status'] = 'all'): boolean {
  if (tab === 'cancelled') return status !== 'running' && status !== 'completed';
  return tab === 'all' || status === tab;
}

/** Số nguyên trong [min, max]; thiếu hay không phải số thì lấy `fallback`. */
function clampInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  const number = Number(value);
  if (value === undefined || !Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

/** `YYYY-MM-DD` (giờ Việt Nam) → mốc đầu ngày (cộng `plusDays`) dạng ISO; sai dạng thì báo lỗi nhập. */
function vietnamDayStart(day: string, field: 'from' | 'to', plusDays = 0): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const time = match ? Date.parse(`${day}T00:00:00+07:00`) : Number.NaN;
  if (!match || Number.isNaN(time) || new Date(time + 7 * 3_600_000).toISOString().slice(0, 10) !== day) {
    throw new ProcedureEngineError('validation', `Ngày ${field === 'from' ? 'bắt đầu' : 'kết thúc'} không hợp lệ.`);
  }
  return new Date(time + plusDays * 86_400_000).toISOString();
}

/**
 * Phần đơn lẻ của tiến trình phiếu cho ứng dụng cũ khi bước tách phiếu theo dự án: phiếu của dòng đầu còn hiệu lực và tổng tiền
 * các phiếu còn hiệu lực.
 */
function splitSummary(vouchers: readonly ProcedureStepFinanceVoucherItem[]): { voucherId?: string; code?: string; amount: number } {
  const first = liveVoucherItems(vouchers).find((item) => item.voucherId) ?? vouchers.find((item) => item.voucherId);
  return {
    ...(first?.voucherId ? { voucherId: first.voucherId } : {}),
    ...(first?.code ? { code: first.code } : {}),
    amount: liveVoucherAmount(vouchers),
  };
}
