import type { ReportQuery, ReportResult } from '@enterprise-platform/contracts-report';
import { runReportQuery, type Queryable as ReportQueryable, type ReportRunContext, type ReportSourceDefinition } from '@enterprise-platform/contracts-report/engine';
import {
  PostgresPoolRegistry,
  TenantDatabaseRegistry,
  inTransaction,
  schemaFlags,
  schemaReady,
} from '@enterprise-platform/adapter-database';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import {
  MESSAGE_FIELDS,
  blindSearchCondition,
  collectSearchMatches,
  containsInsensitive,
  messageCipher,
  sealOutboxEnvelopeFor,
  type MessageCipher,
} from '@enterprise-platform/contracts-integration/message-crypto';
import { createFleetTransportStore } from './postgres-fleet-transport.js';
import type {
  WorkItemProcedureRequest,
  CalendarEvent,
  ChatChannel,
  ChatEntityType,
  ChatInboxItem,
  ChatInboxProject,
  ChatInboxUnread,
  ProjectChatFeedPage,
  ProjectChatTimeline,
  ProjectChatFeedQuery,
  ChatMessage,
  ChatMessageQuote,
  ChatMessageReaction,
  ChatPinnedMessage,
  ChatReactionSummary,
  ChatReader,
  Contract,
  ContractStatus,
  CostEntry,
  Customer,
  CustomerSummary,
  ProjectRequest,
  ProjectRequestStatus,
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
  MyWorkDoneRow,
  MyWorkEvent,
  MyWorkExternalCard,
  MyWorkMention,
  OverdueRow,
  ParticipantResponse,
  PerformanceRow,
  Project,
  ProjectProgressMethod,
  ProjectMember,
  ProjectProgressRow,
  ProjectRole,
  ProjectCodeParts,
  ProjectGroup,
  ProjectPermission,
  ProjectStatus,
  ReportGroupRow,
  ReportItemKind,
  ReportItemList,
  SavedFilter,
  SavedFilterView,
  StandaloneTask,
  StandaloneTaskAdjustmentRef,
  StandaloneTaskHistoryEntry,
  StandaloneTaskProcedureStatus,
  StandaloneTaskRef,
  StandaloneTaskScope,
  Tag,
  UpdateProjectFinanceRequest,
  UpdateProjectRequest,
  UpdateTagRequest,
  UpdateWorkItemCostRequest,
  UpdateWorkItemRequest,
  WorkItem,
  WorkItemCost,
  WorkItemDependency,
  WorkItemPriority,
  WorkItemStatus,
  WorkItemFieldChange,
  StandaloneTaskFieldChange,
  StandaloneTaskChecklistItem,
  StandaloneTaskProgressReport,
  WorkItemChecklistItem,
  WorkItemProgressMethod,
  WorkItemProgressReport,
  WorkItemStatusHistoryEntry,
  WorkItemCompletionEvidence,
  WorkItemCompletionInput,
  WorkItemCompletionPolicy,
  WorkloadRow,
  WorkspaceDocument,
  ProjectRequestReversalRequestedPayload,
} from '@enterprise-platform/contracts-workspace';
import {
  CHAT_MENTION_ALL_ID,
  CLOSED_WORK_ITEM_STATUSES,
  DEFAULT_PROJECT_PROGRESS_METHOD,
  LEGACY_PROJECT_PROGRESS_METHOD,
  formatProjectCode,
  CHAT_TIMELINE_PROJECT_NODE,
  nextProjectCodeNumber,
  STANDALONE_TASK_SYSTEM_ACTOR_ID,
  WORKSPACE_CHAT_MESSAGE_DELETED_EVENT,
  WORKSPACE_PROJECT_REQUEST_REVERSAL_REQUESTED,
} from '@enterprise-platform/contracts-workspace';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

/** Pool hay client trong transaction: hai thứ cùng có `query`. */
type Queryable = Pick<PoolClient, 'query'>;
import type { FinanceInputs } from '../domain/finance.rules.js';
import { expectedProgress } from '../domain/progress.rules.js';
import { timezoneOf, todayKey } from '../domain/tenant-time.js';
import { standaloneTaskChanges, workItemChanges } from '../domain/work-item-changes.js';
import {
  procedureLaunchUrl,
  resolveLaunchUrl,
  STANDALONE_TASK_PROCEDURE_REQUESTED,
  STANDALONE_TASK_REVERSED,
  WORK_ITEM_PROCEDURE_LINKED,
  WORK_ITEM_REVERSED,
  WORK_ITEM_PROCEDURE_REQUESTED,
  type WorkItemLinkedInstanceDraft,
  type WorkItemProcedureRequestDraft,
} from '../domain/workspace-procedure-link.js';
import {
  ChatFeatureNotReadyError,
  ChatMessageNotFoundError,
  ContractCodeConflictError,
  ContractNotFoundError,
  CustomerCodeConflictError,
  CustomerNotFoundError,
  DocumentNotFoundError,
  EventNotFoundError,
  FolderNotFoundError,
  NameConflictError,
  ProjectCodeConflictError,
  ProjectNotFoundError,
  StandaloneTaskNotFoundError,
  WorkItemNotFoundError,
  WorkspaceValidationError,
} from '../domain/workspace.error.js';
import type {
  ContractUpdateModel,
  ContractWriteModel,
  CustomerDependents,
  CustomerUpdateModel,
  CustomerWriteModel,
  EventException,
  EventWriteModel,
  MyWorkAssignedRow,
  ParticipantBusySlot,
  ProjectRollup,
  StandaloneProcedureOutcomeRules,
  ReportAnalyticsQuery,
  ReportItemsQuery,
  ProjectChatReportQuery,
  ProjectChatReportRow,
  ReportScopeFilter,
  StandaloneTaskCreateModel,
  StandaloneTaskProcedureOutcome,
  StandaloneTaskWriteModel,
  ChatChannelPrefsPatch,
  DocumentListQuery,
  DocumentScope,
  FolderNodeQuery,
  ChatInboxGroupsStorePage,
  ChatInboxNumberedPage,
  ChatInboxPageQuery,
  ChatInboxQuery,
  ChatInboxStorePage,
  UnreadRow,
  WorkItemDeletionLog,
  ProjectTimelineQuery,
  WorkItemProgressRow,
  WorkItemReopenNotice,
  WorkspaceAuditEntry,
  WorkspaceSchemaStatus,
  WorkspaceStore,
} from '../application/workspace-store.port.js';

type Row = QueryResultRow & Record<string, unknown>;

/** Cột (AAD) thân tin chat công việc/dự án; mã hoá khi lưu như chat nội bộ (docs/ma-hoa-tin-nhan.md). */
const CHAT_BODY_FIELD = MESSAGE_FIELDS.workspaceChatBody;

/** Giải mã TẠI CHỖ các cột thân tin của các dòng vừa đọc (bản rõ cũ giữ nguyên, chuỗi rỗng giữ nguyên). Trả lại chính mảng đó. */
function openChatBodies(cipher: MessageCipher, rows: Row[], columns: readonly string[] = ['body']): Row[] {
  for (const row of rows) {
    for (const column of columns) {
      const value = row[column];
      if (typeof value === 'string' && value !== '') row[column] = cipher.open(CHAT_BODY_FIELD, value);
    }
  }
  return rows;
}

/** Thân tin để GHI: bản mã (khi tenant bật mã hoá) và HMAC tìm kiếm (null khi không mã hoá hoặc tin rỗng). */
function sealChatBody(cipher: MessageCipher, body: string): { body: string; tokens: string[] | null } {
  return { body: cipher.seal(CHAT_BODY_FIELD, body), tokens: body ? cipher.searchTokens(CHAT_BODY_FIELD, body) : null };
}

/**
 * Điều kiện "thân tin khớp câu tìm" cho tin có thể đã mã hoá: tin mã hoá lọc theo HMAC (`search_tokens`), tin bản rõ cũ vẫn ILIKE như cũ.
 * `likeParam` là tham số `%q%` đã có; `nextParam` là số `$n` trống đầu tiên cho mảng HMAC.
 */
function chatBodyMatch(cipher: MessageCipher, alias: string, query: string, likeParam: string, nextParam: number): { sql: string; params: unknown[] } {
  return blindSearchCondition({
    cipher,
    field: CHAT_BODY_FIELD,
    query,
    accentSensitive: true,
    tokensColumn: `${alias}.search_tokens`,
    bodyColumn: `${alias}.body`,
    plainPredicate: `${alias}.body ILIKE ${likeParam}`,
    nextParam,
  });
}

const str = (value: unknown) => String(value);
const opt = (value: unknown) => (value == null ? undefined : String(value));
const num = (value: unknown) => Number(value ?? 0);
const optNum = (value: unknown) => (value == null ? undefined : Number(value));
const iso = (value: unknown) =>
  value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
/** Cột `date` của Postgres về client thành Date; chỉ giữ phần ngày. */
/**
 * Cột DATE: `pg` dựng Date lúc 00:00 giờ ĐỊA PHƯƠNG của server, nên đọc lại
 * bằng thành phần địa phương. `toISOString()` đổi sang UTC và lùi một ngày khi
 * server chạy múi giờ dương (VD Asia/Ho_Chi_Minh).
 */
const day = (value: unknown) => {
  if (value == null) return undefined;
  if (!(value instanceof Date)) return String(value).slice(0, 10);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
};

/** Ngày đọc thẳng thành chuỗi trong SQL, không qua Date của Node (lệch múi giờ). */
const PROJECT_REQUEST_COLUMNS = `r.id, r.project_id, r.code, r.source_module, r.source_kind, r.source_id,
       r.request_type_label, r.requester_user_id, r.requester_name,
       to_char(r.from_date, 'YYYY-MM-DD') AS from_date, to_char(r.to_date, 'YYYY-MM-DD') AS to_date,
       r.status, r.procedure_instance_id, r.procedure_instance_code, r.launch_url,
       r.submitted_at, r.status_changed_at, r.linked_via_kind, via.code AS linked_via_code,
       r.status_note, r.reversal_requested_at, r.reversal_requested_by, r.reversal_requested_name,
       r.reversal_reason, r.adjustment_requested, r.reversal_error, r.details`;

/** Chi tiết đơn lưu dạng JSONB; bỏ mọi phần tử sai hình dạng thay vì làm hỏng cả danh sách đơn. */
function mapRequestDetails(value: unknown): ProjectRequest['details'] {
  if (!Array.isArray(value)) return undefined;
  const items = value.flatMap((entry) => {
    const item = (entry ?? {}) as { label?: unknown; value?: unknown };
    return typeof item.label === 'string' && typeof item.value === 'string' && item.label && item.value
      ? [{ label: item.label, value: item.value }]
      : [];
  });
  return items.length > 0 ? items : undefined;
}

function mapProjectRequest(row: Row): ProjectRequest {
  return {
    id: str(row.id),
    projectId: str(row.project_id),
    code: str(row.code),
    sourceModule: str(row.source_module),
    sourceKind: str(row.source_kind),
    sourceId: str(row.source_id),
    requestTypeLabel: str(row.request_type_label),
    requesterUserId: str(row.requester_user_id),
    requesterName: opt(row.requester_name),
    fromDate: opt(row.from_date),
    toDate: opt(row.to_date),
    status: str(row.status) as ProjectRequestStatus,
    procedureInstanceId: opt(row.procedure_instance_id),
    procedureInstanceCode: opt(row.procedure_instance_code),
    launchUrl: row.launch_url == null ? undefined : resolveLaunchUrl('procedure-engine', opt(row.procedure_instance_id), str(row.launch_url)),
    submittedAt: iso(row.submitted_at),
    statusChangedAt: row.status_changed_at == null ? undefined : iso(row.status_changed_at),
    linkedViaKind: opt(row.linked_via_kind),
    linkedViaCode: opt(row.linked_via_code),
    statusNote: opt(row.status_note),
    reversalRequest: row.reversal_requested_at
      ? {
          requestedAt: iso(row.reversal_requested_at),
          requestedBy: opt(row.reversal_requested_by),
          requestedByName: opt(row.reversal_requested_name),
          reason: str(row.reversal_reason),
          adjustmentRequested: row.adjustment_requested === true,
          error: opt(row.reversal_error),
        }
      : undefined,
    details: mapRequestDetails(row.details),
  };
}

const PROJECT_COLUMNS = `id, code, name, description, status, owner_user_id, org_unit_id,
       customer_ref, customer_id, project_type, start_date, end_date, progress_percent, metadata,
       created_by, created_at, updated_at, archived_at, progress_method,
       deleted_at, deleted_by, delete_reason`;

/** Tiến độ hiển thị (nhập tay nếu có, không thì tự tính) kèm giá trị tự tính, cho công việc. */
function progressFields(row: Row) {
  const auto = num(row.progress_percent);
  const manual = row.manual_progress_percent == null ? undefined : num(row.manual_progress_percent);
  return {
    progressPercent: manual ?? auto,
    autoProgressPercent: auto,
    progressManual: manual !== undefined,
  };
}

function mapProject(row: Row): Project {
  return {
    id: str(row.id),
    code: str(row.code),
    name: str(row.name),
    description: opt(row.description),
    status: str(row.status) as ProjectStatus,
    ownerUserId: str(row.owner_user_id),
    orgUnitId: opt(row.org_unit_id),
    customerRef: opt(row.customer_ref),
    customerId: opt(row.customer_id),
    projectType: opt(row.project_type),
    archivedAt: row.archived_at ? iso(row.archived_at) : undefined,
    deletedAt: row.deleted_at ? iso(row.deleted_at) : undefined,
    deletedBy: opt(row.deleted_by),
    deleteReason: opt(row.delete_reason),
    startDate: day(row.start_date),
    endDate: day(row.end_date),
    progressPercent: num(row.progress_percent),
    progressMethod: (row.progress_method ?? LEGACY_PROJECT_PROGRESS_METHOD) as ProjectProgressMethod,
    expectedProgressPercent: expectedProgress(
      day(row.start_date),
      day(row.end_date),
      todayKey(timezoneOf('')),
    ),
    metadata: (row.metadata ?? {}) as Record<string, unknown>,
    reportGroupId: reportGroupIdOf(row.metadata),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/** Nhóm báo cáo của dự án, lưu trong `metadata.reportGroupId`; vắng hay sai kiểu là chưa phân nhóm. */
export function reportGroupIdOf(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const value = (metadata as Record<string, unknown>)['reportGroupId'];
  return typeof value === 'string' && value ? value : null;
}

const STANDALONE_REPORT_COLUMNS = `id, task_id, to_char(reported_on, 'YYYY-MM-DD') AS reported_on, reported_by,
       percent, description, created_at`;

function mapStandaloneReport(row: Row): StandaloneTaskProgressReport {
  return {
    id: str(row.id),
    taskId: str(row.task_id),
    reportedOn: str(row.reported_on),
    reportedBy: str(row.reported_by),
    percent: num(row.percent),
    description: opt(row.description),
    createdAt: iso(row.created_at),
  };
}

const CHECKLIST_COLUMNS = `id, work_item_id, title, done, done_at, done_by, sort_order`;

function mapChecklistItem(row: Row): WorkItemChecklistItem {
  return {
    id: str(row.id),
    workItemId: str(row.work_item_id),
    title: str(row.title),
    done: row.done === true,
    doneAt: row.done_at ? iso(row.done_at) : undefined,
    doneBy: opt(row.done_by),
    sortOrder: num(row.sort_order),
  };
}

const STANDALONE_CHECKLIST_COLUMNS = `id, task_id, title, done, done_at, done_by, sort_order`;

function mapStandaloneChecklistItem(row: Row): StandaloneTaskChecklistItem {
  return {
    id: str(row.id),
    taskId: str(row.task_id),
    title: str(row.title),
    done: row.done === true,
    doneAt: row.done_at ? iso(row.done_at) : undefined,
    doneBy: opt(row.done_by),
    sortOrder: num(row.sort_order),
  };
}

const PROGRESS_REPORT_COLUMNS = `id, work_item_id, to_char(reported_on, 'YYYY-MM-DD') AS reported_on, reported_by,
       percent, quantity_done, description, created_at`;

function mapProgressReport(row: Row): WorkItemProgressReport {
  return {
    id: str(row.id),
    workItemId: str(row.work_item_id),
    reportedOn: str(row.reported_on),
    reportedBy: str(row.reported_by),
    percent: num(row.percent),
    quantityDone: optNum(row.quantity_done),
    description: opt(row.description),
    createdAt: iso(row.created_at),
  };
}

const CUSTOMER_COLUMNS = `id, code, name, note, created_by, created_at, updated_at, crm_customer_id`;

function mapCustomer(row: Row): Customer {
  return {
    id: str(row.id),
    code: str(row.code),
    name: str(row.name),
    note: opt(row.note),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    crmCustomerId: opt(row.crm_customer_id),
  };
}

function mapCustomerSummary(row: Row): CustomerSummary {
  return {
    ...mapCustomer(row),
    contractCount: num(row.contract_count),
    projectCount: num(row.project_count),
  };
}

const CONTRACT_COLUMNS = `id, customer_id, code, name, status, value, signed_date, note,
       project_id, created_by, created_at, updated_at`;

function mapContract(row: Row): Contract {
  return {
    id: str(row.id),
    customerId: str(row.customer_id),
    code: str(row.code),
    name: str(row.name),
    status: str(row.status) as ContractStatus,
    value: optNum(row.value),
    signedDate: day(row.signed_date),
    note: opt(row.note),
    projectId: opt(row.project_id),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

const WORK_ITEM_COLUMNS = `id, project_id, parent_id, code, title, description, item_type,
       execution_type, status, priority, assignee_user_id, planned_start, planned_end,
       actual_start, actual_end, estimate_hours, progress_percent, sort_order, depth,
       created_by, created_at, updated_at, reversed_at, reversed_by, reversed_by_name,
       reversal_reason, adjustment_requested, adjustment_of_id, status_changed_at,
       manual_progress_percent, reopen_policy, blocked_reason, weight,
       progress_method, quantity_target, quantity_unit, quantity_done, equal_child_weight`;

/**
 * Gắn tiền tố bảng cho từng cột của một hằng `*_COLUMNS`.
 *
 * Các hằng này viết nhiều dòng, nên phải tách theo dấu phẩy KÈM mọi khoảng
 * trắng. Tách theo `', '` thì cột đầu mỗi dòng không được gắn tiền tố, và
 * `created_by` — có ở cả `work_items` lẫn `projects` — thành mơ hồ khi JOIN.
 */
export function qualified(columns: string, alias: string): string {
  return columns
    .split(/,\s*/)
    .map((column) => column.trim())
    .filter(Boolean)
    .map((column) => `${alias}.${column}`)
    .join(', ');
}

function mapWorkItem(row: Row): WorkItem {
  return {
    id: str(row.id),
    projectId: str(row.project_id),
    parentId: opt(row.parent_id),
    code: str(row.code),
    title: str(row.title),
    description: opt(row.description),
    itemType: str(row.item_type) as WorkItem['itemType'],
    executionType: str(row.execution_type) as WorkItem['executionType'],
    status: str(row.status) as WorkItemStatus,
    priority: str(row.priority) as WorkItem['priority'],
    assigneeUserId: opt(row.assignee_user_id),
    plannedStart: day(row.planned_start),
    plannedEnd: day(row.planned_end),
    actualStart: day(row.actual_start),
    actualEnd: day(row.actual_end),
    estimateHours: optNum(row.estimate_hours),
    weight: optNum(row.weight),
    progressMethod: (row.progress_method ?? 'manual') as WorkItemProgressMethod,
    quantityTarget: optNum(row.quantity_target),
    quantityUnit: opt(row.quantity_unit),
    quantityDone: num(row.quantity_done),
    equalChildWeight: row.equal_child_weight !== false,
    expectedProgressPercent: expectedProgress(
      day(row.planned_start),
      day(row.planned_end),
      todayKey(timezoneOf('')),
    ),
    ...progressFields(row),
    sortOrder: num(row.sort_order),
    depth: num(row.depth),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    statusChangedAt: row.status_changed_at ? iso(row.status_changed_at) : undefined,
    reversal: row.reversed_at
      ? {
          reversedAt: iso(row.reversed_at),
          reversedBy: opt(row.reversed_by),
          reversedByName: opt(row.reversed_by_name),
          reason: str(row.reversal_reason),
          adjustmentRequested: row.adjustment_requested === true,
        }
      : undefined,
    adjustmentOfId: opt(row.adjustment_of_id),
    reopenPolicy: (opt(row.reopen_policy) as WorkItem['reopenPolicy']) ?? 'assignee',
    // Lý do chỉ có nghĩa khi đang vướng mắc: bản app cũ đổi trạng thái mà không xoá cột, nên không tin cột khi trạng thái đã khác.
    blockedReason: row.status === 'blocked' ? opt(row.blocked_reason) : undefined,
  };
}

function mapDependency(row: Row): WorkItemDependency {
  return {
    id: str(row.id),
    projectId: str(row.project_id),
    predecessorId: str(row.predecessor_id),
    successorId: str(row.successor_id),
    dependencyType: str(row.dependency_type) as DependencyType,
    lagDays: num(row.lag_days),
    createdAt: iso(row.created_at),
  };
}

function mapHistory(row: Row): WorkItemStatusHistoryEntry {
  return {
    id: str(row.id),
    workItemId: opt(row.work_item_id),
    fromStatus: opt(row.from_status) as WorkItemStatus | undefined,
    toStatus: opt(row.to_status) as WorkItemStatus | undefined,
    ...(row.changes ? { changes: row.changes as WorkItemFieldChange[] } : {}),
    ...(row.completion_evidence
      ? { completionEvidence: row.completion_evidence as WorkItemCompletionEvidence }
      : {}),
    note: opt(row.note),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
  };
}


const EVENT_COLUMNS = `id, series_id, project_id, work_item_id, title, description, location,
       event_type, start_at, end_at, all_day, timezone, recurrence_rule, recurrence_until,
       recurrence_count, org_unit_id, status, organizer_user_id, created_by, created_at, updated_at`;

function mapEvent(row: Row): CalendarEvent {
  return {
    id: str(row.id),
    seriesId: opt(row.series_id),
    projectId: opt(row.project_id),
    workItemId: opt(row.work_item_id),
    title: str(row.title),
    description: opt(row.description),
    location: opt(row.location),
    eventType: str(row.event_type) as EventType,
    startAt: iso(row.start_at),
    endAt: iso(row.end_at),
    allDay: Boolean(row.all_day),
    timezone: str(row.timezone),
    recurrenceRule: opt(row.recurrence_rule),
    recurrenceUntil: row.recurrence_until == null ? undefined : iso(row.recurrence_until),
    recurrenceCount: optNum(row.recurrence_count),
    orgUnitId: opt(row.org_unit_id),
    status: str(row.status) as CalendarEvent['status'],
    organizerUserId: str(row.organizer_user_id),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapParticipant(row: Row): EventParticipant {
  return {
    id: str(row.id),
    eventId: str(row.event_id),
    userId: str(row.user_id),
    responseStatus: str(row.response_status) as ParticipantResponse,
    isOrganizer: Boolean(row.is_organizer),
    respondedAt: row.responded_at == null ? undefined : iso(row.responded_at),
  };
}

function mapCostEntry(row: Row): CostEntry {
  return {
    id: str(row.id),
    workItemId: str(row.work_item_id),
    projectId: str(row.project_id),
    amount: num(row.amount),
    note: str(row.note),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
    workItemCode: str(row.code),
    workItemTitle: str(row.title),
  };
}

function mapException(row: Row): EventException {
  return {
    id: str(row.id),
    seriesId: str(row.series_id),
    occurrenceDate: day(row.occurrence_date) as string,
    exceptionType: str(row.exception_type) as 'cancelled' | 'moved',
    replacementEventId: opt(row.replacement_event_id),
  };
}


const FOLDER_COLUMNS = `id, project_id, parent_id, name, depth, is_active, created_by, created_at`;

function mapFolder(row: Row): DocumentFolder {
  return {
    id: str(row.id),
    projectId: opt(row.project_id),
    parentId: opt(row.parent_id),
    name: str(row.name),
    depth: num(row.depth),
    isActive: Boolean(row.is_active),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
    projectCode: opt(row.project_code),
    projectName: opt(row.project_name),
  };
}

const DOCUMENT_COLUMNS = `id, folder_id, project_id, name, description, current_version_id,
       status, audience, locked_by_user_id, locked_at, created_by, created_at, updated_at`;

function mapDocument(row: Row): WorkspaceDocument {
  return {
    id: str(row.id),
    folderId: str(row.folder_id),
    projectId: opt(row.project_id),
    name: str(row.name),
    description: opt(row.description),
    currentVersionId: opt(row.current_version_id),
    status: str(row.status) as DocumentStatus,
    // Tài liệu cũ không có cột thì đọc ra `internal`; cột có DEFAULT nên mặc
    // định này gần như chỉ dùng cho dữ liệu giả trong test.
    audience: (opt(row.audience) ?? 'internal') as DocumentAudience,
    lockedByUserId: opt(row.locked_by_user_id),
    lockedAt: row.locked_at == null ? undefined : iso(row.locked_at),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/**
 * Cột `storage_key` CỐ Ý không có mặt.
 *
 * Khoá object không bao giờ được rời khỏi server dưới dạng thô; client chỉ
 * nhận URL đã ký. Chỉ `storageKeyOf` đọc cột đó, và nó trả về một chuỗi trần
 * chứ không phải một `DocumentVersion`.
 */
const VERSION_COLUMNS = `id, document_id, version_no, file_name, content_type, size_bytes,
       checksum, change_note, uploaded_by, created_at`;

function mapVersion(row: Row): DocumentVersion {
  return {
    id: str(row.id),
    documentId: str(row.document_id),
    versionNo: num(row.version_no),
    fileName: str(row.file_name),
    contentType: str(row.content_type),
    // `bigint` của Postgres về client thành chuỗi; `optNum` đổi lại thành số.
    sizeBytes: optNum(row.size_bytes),
    checksum: opt(row.checksum),
    changeNote: opt(row.change_note),
    uploadedBy: str(row.uploaded_by),
    createdAt: iso(row.created_at),
  };
}

function mapLink(row: Row): DocumentLink {
  return {
    id: str(row.id),
    documentId: str(row.document_id),
    entityType: str(row.entity_type) as DocumentLinkEntityType,
    entityId: str(row.entity_id),
    createdAt: iso(row.created_at),
  };
}

const FOLDER_REF_COLUMNS = `id, document_id, folder_id, created_by, created_at`;

function mapFolderRef(row: Row): DocumentFolderRef {
  return {
    id: str(row.id),
    documentId: str(row.document_id),
    folderId: str(row.folder_id),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
  };
}

const EXTERNAL_REF_COLUMNS = `id, entity_type, entity_id, project_id, module_key, external_id,
       external_code, launch_url, cached_label, cached_status, synced_at, created_at, allocation_key`;

function mapExternalRef(row: Row): ExternalReference {
  return {
    id: str(row.id),
    entityType: str(row.entity_type) as ExternalReference['entityType'],
    entityId: str(row.entity_id),
    projectId: str(row.project_id),
    moduleKey: str(row.module_key) as ExternalModuleKey,
    externalId: str(row.external_id),
    externalCode: opt(row.external_code),
    launchUrl: resolveLaunchUrl(str(row.module_key), opt(row.external_id), str(row.launch_url)),
    cachedLabel: opt(row.cached_label),
    cachedStatus: opt(row.cached_status),
    syncedAt: row.synced_at == null ? undefined : iso(row.synced_at),
    createdAt: iso(row.created_at),
    ...(opt(row.allocation_key) ? { allocationKey: opt(row.allocation_key) } : {}),
  };
}
const CHANNEL_COLUMNS = `id, entity_type, entity_id, project_id, last_message_at`;

function mapMyWorkEvent(row: Row): MyWorkEvent {
  return {
    eventId: str(row.id),
    title: str(row.title),
    startAt: iso(row.start_at),
    endAt: iso(row.end_at),
    allDay: Boolean(row.all_day),
    location: opt(row.location),
    responseStatus: str(row.response_status) as ParticipantResponse,
    projectId: opt(row.project_id),
  };
}

function mapChannel(row: Row): ChatChannel {
  return {
    id: str(row.id),
    entityType: str(row.entity_type) as ChatEntityType,
    entityId: str(row.entity_id),
    projectId: str(row.project_id),
    lastMessageAt: row.last_message_at == null ? undefined : iso(row.last_message_at),
  };
}

/** Độ dài tối đa của tin cuối trong hộp thư trao đổi công việc. */
const INBOX_PREVIEW_LENGTH = 300;

/**
 * Kênh thuộc hộp thư trao đổi công việc của người dùng `$1` (`$2`: thấy mọi dự án): kênh công việc đã có tin, công việc còn tồn tại, người
 * đó là người phụ trách, người cùng làm (đúng nhóm nhận thông báo tin nhắn công việc) hoặc được nhắc tên trong một tin chưa xoá của kênh;
 * và là thành viên dự án (trừ khi thấy mọi dự án). Không gồm kênh chung của dự án.
 */
/**
 * Bảng tuỳ chọn riêng của người dùng cho kênh (`chat_channel_prefs`). Tenant chưa chạy migration 0044 thì thay bằng bảng rỗng cùng
 * cột để hộp thư vẫn chạy (mọi kênh ở trạng thái mặc định), thay vì lỗi 500.
 */
const CHAT_PREFS_TABLE = 'workspace_schema.chat_channel_prefs';
const CHAT_PREFS_EMPTY = `(SELECT NULL::uuid AS channel_id, NULL::uuid AS user_id, NULL::timestamptz AS pinned_at,
       false AS muted, NULL::timestamptz AS muted_until, false AS marked_unread,
       NULL::timestamptz AS hidden_at, NULL::timestamptz AS cleared_at WHERE false)`;

/** Đang tắt thông báo: đã tắt VÀ (vô thời hạn hoặc chưa tới hạn). Hết hạn thì tự bật lại, không cần tác vụ nền. */
const PREFS_MUTED_ACTIVE_SQL = `(COALESCE(pr.muted, false) AND (pr.muted_until IS NULL OR pr.muted_until > now()))`;

const INBOX_FROM_SQL = (prefsSource: string): string => `
  FROM workspace_schema.chat_channels c
  LEFT JOIN workspace_schema.work_items w ON w.id = c.entity_id AND c.entity_type = 'work_item'
  JOIN workspace_schema.projects p ON p.id = c.project_id AND p.deleted_at IS NULL
  LEFT JOIN ${prefsSource} pr ON pr.channel_id = c.id AND pr.user_id = $1`;
// Phạm vi "liên quan": ĐÃ LÀ THÀNH VIÊN DỰ ÁN thì thấy chat của MỌI công việc trong dự án đó (không chỉ việc mình phụ trách, cùng
// thực hiện hay được nhắc tên); người có quyền xem mọi dự án (`$2`) thấy mọi dự án. Người ngoài dự án không thấy gì.
const INBOX_WHERE_SQL = `
 WHERE c.entity_type IN ('work_item', 'project')
   AND (c.entity_type = 'project' OR w.id IS NOT NULL)
   AND c.last_message_at IS NOT NULL
   AND ($2::boolean OR EXISTS (
         SELECT 1 FROM workspace_schema.project_members pm
          WHERE pm.project_id = c.project_id AND pm.user_id = $1))`;
/**
 * Kênh người dùng chưa ẩn/xoá: còn ít nhất một tin chưa xoá MỚI hơn cả mốc ẩn lẫn mốc xoá phía mình. Có tin mới thì kênh hiện lại,
 * và nó chỉ gồm tin sau mốc xoá.
 */
const INBOX_NOT_HIDDEN_SQL = `
   AND EXISTS (SELECT 1 FROM workspace_schema.chat_messages hm
                WHERE hm.channel_id = c.id AND hm.is_deleted = false
                  AND hm.created_at > COALESCE(pr.hidden_at, '-infinity'::timestamptz)
                  AND hm.created_at > COALESCE(pr.cleared_at, '-infinity'::timestamptz))`;

/** Gọi `run(prefsSource)` với bảng tuỳ chọn thật; chưa có bảng (42P01) thì chạy lại với bảng rỗng. */
async function withChatPrefs<T>(run: (prefsSource: string) => Promise<T>): Promise<T> {
  try {
    return await run(CHAT_PREFS_TABLE);
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== '42P01') throw error;
    return run(CHAT_PREFS_EMPTY);
  }
}

/**
 * Mốc "xoá hội thoại" phía mình của kênh `channelExpr` đối với người `userParam` (ví dụ `$2`); chưa xoá thì `-infinity`. Tin cũ hơn mốc
 * này không hiện và không tính chưa đọc với riêng người đó. Dùng trong `withChatPrefs` để chịu được bảng tuỳ chọn chưa có.
 */
const clearedSinceSql = (prefsSource: string, channelExpr: string, userParam: string): string =>
  `COALESCE((SELECT cp.cleared_at FROM ${prefsSource} cp WHERE cp.channel_id = ${channelExpr} AND cp.user_id = ${userParam}::uuid), '-infinity'::timestamptz)`;

/** Số kênh ghim tối đa hiện ở trang đầu hộp thư (ghim thêm vẫn lưu, chỉ không hiện quá số này). */
const MAX_PINNED_INBOX = 50;

interface InboxQueryOptions {
  readonly allProjects: boolean;
  /** `only`: chỉ kênh đã ghim (mới ghim trước); `exclude`: chỉ kênh chưa ghim; `any`: cả hai. */
  readonly pin: 'only' | 'exclude' | 'any';
  readonly limit: number;
  readonly before?: string;
  /** Chỉ một công việc, và bỏ điều kiện ẩn/xoá (để trả lại tuỳ chọn vừa ghi cho kênh đang ẩn). */
  readonly workItemId?: string;
  readonly includeHidden?: boolean;
}

/** Một dòng kết quả truy vấn hộp thư → `ChatInboxItem`. */
function mapInboxRow(row: Row): ChatInboxItem {
  return {
    channelId: str(row.channel_id),
    // Kênh trao đổi CHUNG của dự án (`kind: 'project'`): `workItemId` là id dự án (cùng tham số cho các route :workItemId).
    kind: row.kind === 'project' ? 'project' : 'work_item',
    workItemId: str(row.work_item_id),
    workItemCode: str(row.work_item_code),
    workItemTitle: row.kind === 'project' ? 'Trao đổi chung' : str(row.work_item_title),
    projectId: str(row.project_id),
    projectCode: str(row.project_code),
    projectName: str(row.project_name),
    lastMessage: {
      id: str(row.last_id),
      senderId: str(row.last_by),
      body: str(row.last_body).slice(0, INBOX_PREVIEW_LENGTH),
      isDeleted: false,
      hasAttachment: Boolean(row.last_attachment),
      createdAt: iso(row.last_created),
      mentionsMe: Boolean(row.last_mentions_me),
    },
    lastMessageAt: iso(row.last_created),
    unread: num(row.unread),
    unreadMentions: num(row.mentions),
    muted: Boolean(row.muted_active),
    mutedUntil: row.muted_until == null ? null : iso(row.muted_until),
    pinnedAt: row.pinned_at == null ? null : iso(row.pinned_at),
    markedUnread: Boolean(row.marked_unread),
    alias: row.alias == null || row.alias === '' ? null : str(row.alias),
  };
}

/**
 * Các dòng hộp thư kèm tuỳ chọn riêng của người dùng (ghim, tắt thông báo, chưa đọc), MỘT truy vấn (tự lùi về không có tuỳ chọn khi bảng
 * `chat_channel_prefs` chưa có). Trang kênh có liên quan chọn trước (CTE) theo tin CÒN HIỆN mới nhất của kênh (tin đã xoá và tin cũ hơn
 * mốc xoá phía mình không tính), rồi mới đếm chưa đọc cho đúng các kênh của trang: không N+1.
 */
async function queryInboxItems(
  pool: Pool,
  userId: string,
  options: InboxQueryOptions,
): Promise<{ item: ChatInboxItem; cursorAt: string }[]> {
  const params: unknown[] = [userId, options.allProjects];
  const conditions: string[] = [];
  // Mốc phân trang: `thời điểm` hoặc `thời điểm|id kênh` (so cặp (thời điểm tin cuối, id kênh) để kênh trùng giờ không lặp/sót).
  if (options.before) {
    const [at, channelId] = options.before.split('|');
    params.push(at);
    if (channelId) {
      params.push(channelId);
      conditions.push('AND (lm.created_at, c.id) < ($3::timestamptz, $4::uuid)');
    } else conditions.push('AND lm.created_at < $3::timestamptz');
  }
  if (options.workItemId) {
    params.push(options.workItemId);
    conditions.push(`AND c.entity_id = $${params.length}::uuid`);
  }
  if (options.pin === 'only') conditions.push('AND pr.pinned_at IS NOT NULL');
  if (options.pin === 'exclude') conditions.push('AND pr.pinned_at IS NULL');
  if (!options.includeHidden) {
    conditions.push("AND lm.created_at > COALESCE(pr.hidden_at, '-infinity'::timestamptz)");
  }
  params.push(options.limit);
  const limitParam = `$${params.length}`;
  const order =
    options.pin === 'only'
      ? 'ORDER BY pr.pinned_at DESC, lm.created_at DESC, c.id DESC'
      : 'ORDER BY lm.created_at DESC, c.id DESC';
  const outerOrder =
    options.pin === 'only'
      ? 'ORDER BY pg.pinned_at DESC, pg.last_created DESC, pg.channel_id DESC'
      : 'ORDER BY pg.pinned_at DESC NULLS LAST, pg.last_created DESC, pg.channel_id DESC';
  const result = await withChatPrefs((prefsSource) =>
    pool.query<Row>(
      `WITH page AS (
         SELECT c.id AS channel_id, c.entity_id AS work_item_id, c.project_id,
                c.entity_type AS kind, COALESCE(w.code, '') AS work_item_code, COALESCE(w.title, '') AS work_item_title,
                p.code AS project_code, p.name AS project_name,
                lm.id AS last_id, lm.created_by AS last_by, lm.body AS last_body, lm.created_at AS last_created,
                (lm.attachment_document_id IS NOT NULL OR COALESCE(cardinality(lm.attachment_document_ids), 0) > 0) AS last_attachment,
                (lm.mentions @> ARRAY[$1]::uuid[] OR lm.mentions @> ARRAY['00000000-0000-0000-0000-000000000000']::uuid[]) AS last_mentions_me,
                pr.pinned_at, pr.cleared_at, COALESCE(pr.marked_unread, false) AS marked_unread,
                to_jsonb(pr)->>'alias' AS alias,
                ${PREFS_MUTED_ACTIVE_SQL} AS muted_active,
                CASE WHEN ${PREFS_MUTED_ACTIVE_SQL} THEN pr.muted_until END AS muted_until
           ${INBOX_FROM_SQL(prefsSource)}
           JOIN LATERAL (
                  SELECT m.id, m.created_by, m.body, m.created_at, m.attachment_document_id, m.attachment_document_ids, m.mentions
                    FROM workspace_schema.chat_messages m
                   WHERE m.channel_id = c.id AND m.is_deleted = false
                     AND m.created_at > COALESCE(pr.cleared_at, '-infinity'::timestamptz)
                   ORDER BY m.created_at DESC, m.id DESC
                   LIMIT 1) lm ON true
           ${INBOX_WHERE_SQL}
           ${conditions.join('\n           ')}
          ${order}
          LIMIT ${limitParam}
       )
       SELECT pg.*,
              to_char(pg.last_created AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
              u.unread, u.mentions
         FROM page pg
         LEFT JOIN workspace_schema.chat_reads r ON r.channel_id = pg.channel_id AND r.user_id = $1
         CROSS JOIN LATERAL (
                SELECT COUNT(*)::int AS unread,
                       COUNT(*) FILTER (WHERE m.mentions @> ARRAY[$1]::uuid[]
                                           OR m.mentions @> ARRAY['00000000-0000-0000-0000-000000000000']::uuid[])::int AS mentions
                  FROM workspace_schema.chat_messages m
                 WHERE m.channel_id = pg.channel_id
                   AND m.is_deleted = false
                   AND m.created_by <> $1
                   AND m.created_at > COALESCE(pg.cleared_at, '-infinity'::timestamptz)
                   AND m.created_at > COALESCE(r.last_read_at, '-infinity'::timestamptz)) u
        ${outerOrder}`,
      params,
    ),
  );
  openChatBodies(await messageCipher(pool), result.rows, ['last_body']);
  return result.rows.map((row) => ({ cursorAt: str(row.cursor_at), item: mapInboxRow(row) }));
}

/** Chữ có dấu tiếng Việt (thường) và chữ không dấu tương ứng, để tìm không dấu ngay trong SQL bằng `translate`. */
const FOLD_FROM = 'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'.normalize('NFC');
const FOLD_TO = [...FOLD_FROM].map((ch) => (ch === 'đ' ? 'd' : ch.normalize('NFD').replace(/[̀-ͯ]/g, ''))).join('');

/** Bỏ dấu và chữ hoa của từ khoá tìm kiếm, cùng cách với `translate(lower(...))` trong truy vấn. */
export function foldInboxSearch(text: string): string {
  return text.toLowerCase().normalize('NFC').replace(/đ/g, 'd').normalize('NFD').replace(/[̀-ͯ]/g, '');
}

interface InboxPagedOptions {
  readonly allProjects: boolean;
  readonly limit: number;
  readonly offset: number;
  readonly search: string;
  readonly filter: 'all' | 'unread' | 'mentions';
  readonly projectId?: string;
}

function inboxBaseBuilder(
  userId: string,
  options: Pick<InboxPagedOptions, 'allProjects' | 'search' | 'filter' | 'projectId'>,
): { readonly params: unknown[]; readonly base: (prefsSource: string) => string; readonly add: (value: unknown) => string } {
  const params: unknown[] = [userId, options.allProjects];
  const add = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };
  const ZERO = "'00000000-0000-0000-0000-000000000000'";
  const unreadMessage = (extra: string): string => `EXISTS (
        SELECT 1 FROM workspace_schema.chat_messages m
         WHERE m.channel_id = c.id AND m.is_deleted = false AND m.created_by <> $1
           AND m.created_at > COALESCE(pr.cleared_at, '-infinity'::timestamptz)
           AND m.created_at > COALESCE(r.last_read_at, '-infinity'::timestamptz)${extra})`;
  const conditions: string[] = ["AND lm.created_at > COALESCE(pr.hidden_at, '-infinity'::timestamptz)"];
  if (options.projectId) conditions.push(`AND c.project_id = ${add(options.projectId)}::uuid`);
  if (options.search) {
    const needle = add(foldInboxSearch(options.search));
    const from = add(FOLD_FROM);
    const to = add(FOLD_TO);
    conditions.push(`AND position(${needle} in translate(lower(concat_ws(' ', to_jsonb(pr)->>'alias', w.code, w.title, p.code, p.name,
              CASE WHEN c.entity_type = 'project' THEN 'trao doi chung' END)), ${from}, ${to})) > 0`);
  }
  if (options.filter === 'unread') conditions.push(`AND (COALESCE(pr.marked_unread, false) OR ${unreadMessage('')})`);
  if (options.filter === 'mentions') {
    conditions.push(
      `AND ${unreadMessage(`
           AND (m.mentions @> ARRAY[$1]::uuid[] OR m.mentions @> ARRAY[${ZERO}]::uuid[])`)}`,
    );
  }
  const base = (prefsSource: string): string => `base AS (
         SELECT c.id AS channel_id, c.entity_id AS work_item_id, c.project_id,
                c.entity_type AS kind, COALESCE(w.code, '') AS work_item_code, COALESCE(w.title, '') AS work_item_title,
                p.code AS project_code, p.name AS project_name,
                lm.id AS last_id, lm.created_by AS last_by, lm.body AS last_body, lm.created_at AS last_created,
                (lm.attachment_document_id IS NOT NULL OR COALESCE(cardinality(lm.attachment_document_ids), 0) > 0) AS last_attachment,
                (lm.mentions @> ARRAY[$1]::uuid[] OR lm.mentions @> ARRAY['00000000-0000-0000-0000-000000000000']::uuid[]) AS last_mentions_me,
                pr.pinned_at, pr.cleared_at, COALESCE(pr.marked_unread, false) AS marked_unread,
                to_jsonb(pr)->>'alias' AS alias, r.last_read_at,
                ${PREFS_MUTED_ACTIVE_SQL} AS muted_active,
                CASE WHEN ${PREFS_MUTED_ACTIVE_SQL} THEN pr.muted_until END AS muted_until
           ${INBOX_FROM_SQL(prefsSource)}
           LEFT JOIN workspace_schema.chat_reads r ON r.channel_id = c.id AND r.user_id = $1
           JOIN LATERAL (
                  SELECT m.id, m.created_by, m.body, m.created_at, m.attachment_document_id, m.attachment_document_ids, m.mentions
                    FROM workspace_schema.chat_messages m
                   WHERE m.channel_id = c.id AND m.is_deleted = false
                     AND m.created_at > COALESCE(pr.cleared_at, '-infinity'::timestamptz)
                   ORDER BY m.created_at DESC, m.id DESC
                   LIMIT 1) lm ON true
           ${INBOX_WHERE_SQL}
           ${conditions.join('\n           ')}
       )`;
  return { params, base, add };
}

/**
 * Hộp thư theo số trang: cùng tập kênh, cùng luật ẩn/xoá phía mình và cùng cách đếm chưa đọc như `queryInboxItems`, nhưng sắp theo
 * (ghim trước, tin cuối mới nhất) với `LIMIT/OFFSET`, kèm tìm kiếm không dấu, lọc chưa đọc / có nhắc tên và lọc theo dự án. Tổng số kênh khớp
 * lấy bằng hàm cửa sổ trong cùng truy vấn (một lượt quét); trang trống vì quá cuối thì đếm riêng.
 */
async function queryInboxPaged(pool: Pool, userId: string, options: InboxPagedOptions): Promise<{ items: ChatInboxItem[]; total: number }> {
  const { params, base, add } = inboxBaseBuilder(userId, options);
  const countParams = [...params];
  const limitParam = add(options.limit);
  const offsetParam = add(options.offset);
  const ZERO = "'00000000-0000-0000-0000-000000000000'";
  const result = await withChatPrefs((prefsSource) =>
    pool.query<Row>(
      `WITH ${base(prefsSource)},
       page AS (
         SELECT b.*, COUNT(*) OVER()::int AS total_count FROM base b
          ORDER BY b.pinned_at DESC NULLS LAST, b.last_created DESC, b.channel_id DESC
          LIMIT ${limitParam} OFFSET ${offsetParam}
       )
       SELECT pg.*, u.unread, u.mentions
         FROM page pg
         CROSS JOIN LATERAL (
                SELECT COUNT(*)::int AS unread,
                       COUNT(*) FILTER (WHERE m.mentions @> ARRAY[$1]::uuid[]
                                           OR m.mentions @> ARRAY[${ZERO}]::uuid[])::int AS mentions
                  FROM workspace_schema.chat_messages m
                 WHERE m.channel_id = pg.channel_id AND m.is_deleted = false AND m.created_by <> $1
                   AND m.created_at > COALESCE(pg.cleared_at, '-infinity'::timestamptz)
                   AND m.created_at > COALESCE(pg.last_read_at, '-infinity'::timestamptz)) u
        ORDER BY pg.pinned_at DESC NULLS LAST, pg.last_created DESC, pg.channel_id DESC`,
      params,
    ),
  );
  openChatBodies(await messageCipher(pool), result.rows, ['last_body']);
  if (result.rows.length > 0) return { items: result.rows.map(mapInboxRow), total: num(result.rows[0]?.total_count) };
  if (options.offset === 0) return { items: [], total: 0 };
  // Trang quá cuối: đếm riêng để người gọi lùi về trang cuối.
  const counted = await withChatPrefs((prefsSource) =>
    pool.query<Row>(`WITH ${base(prefsSource)} SELECT COUNT(*)::int AS n FROM base`, countParams),
  );
  return { items: [], total: num(counted.rows[0]?.n) };
}

/**
 * Hộp thư GOM THEO DỰ ÁN trong MỘT truy vấn: cùng tập kênh/luật ẩn-xoá/lọc/tìm kiếm với `queryInboxPaged`, nhóm theo dự án NGAY TRONG SQL
 * (ghim mới nhất trước, rồi tin mới nhất), phân trang theo DỰ ÁN (`LIMIT/OFFSET` trên nhóm) và chỉ đếm chưa đọc cho các kênh của các dự án
 * trong trang (không quét cả hộp thư rồi gom ở ứng dụng như trước). Trả các kênh của những dự án trong trang, tổng số dự án và tổng số kênh khớp.
 */
async function queryInboxGroupsPaged(
  pool: Pool,
  userId: string,
  options: InboxPagedOptions,
): Promise<{ items: ChatInboxItem[]; totalProjects: number; totalChannels: number }> {
  const { params, base, add } = inboxBaseBuilder(userId, options);
  const countParams = [...params];
  const limitParam = add(options.limit);
  const offsetParam = add(options.offset);
  const ZERO = "'00000000-0000-0000-0000-000000000000'";
  const result = await withChatPrefs((prefsSource) =>
    pool.query<Row>(
      `WITH ${base(prefsSource)},
       grp AS (
         SELECT b.project_id, MAX(b.pinned_at) AS pinned_at, MAX(b.last_created) AS last_created
           FROM base b GROUP BY b.project_id
       ),
       page AS (
         SELECT g.*, COUNT(*) OVER()::int AS total_projects FROM grp g
          ORDER BY g.pinned_at DESC NULLS LAST, g.last_created DESC, g.project_id DESC
          LIMIT ${limitParam} OFFSET ${offsetParam}
       )
       SELECT b.*, u.unread, u.mentions, pg.total_projects, (SELECT COUNT(*)::int FROM base) AS total_channels
         FROM page pg
         JOIN base b ON b.project_id = pg.project_id
         CROSS JOIN LATERAL (
                SELECT COUNT(*)::int AS unread,
                       COUNT(*) FILTER (WHERE m.mentions @> ARRAY[$1]::uuid[]
                                           OR m.mentions @> ARRAY[${ZERO}]::uuid[])::int AS mentions
                  FROM workspace_schema.chat_messages m
                 WHERE m.channel_id = b.channel_id AND m.is_deleted = false AND m.created_by <> $1
                   AND m.created_at > COALESCE(b.cleared_at, '-infinity'::timestamptz)
                   AND m.created_at > COALESCE(b.last_read_at, '-infinity'::timestamptz)) u
        ORDER BY pg.pinned_at DESC NULLS LAST, pg.last_created DESC, pg.project_id DESC,
                 b.pinned_at DESC NULLS LAST, b.last_created DESC, b.channel_id DESC`,
      params,
    ),
  );
  openChatBodies(await messageCipher(pool), result.rows, ['last_body']);
  const first = result.rows[0];
  if (first) return { items: result.rows.map(mapInboxRow), totalProjects: num(first.total_projects), totalChannels: num(first.total_channels) };
  if (options.offset === 0) return { items: [], totalProjects: 0, totalChannels: 0 };
  // Trang quá cuối: đếm riêng để người gọi lùi về trang cuối.
  const counted = await withChatPrefs((prefsSource) =>
    pool.query<Row>(
      `WITH ${base(prefsSource)} SELECT COUNT(DISTINCT project_id)::int AS projects, COUNT(*)::int AS channels FROM base`,
      countParams,
    ),
  );
  return { items: [], totalProjects: num(counted.rows[0]?.projects), totalChannels: num(counted.rows[0]?.channels) };
}

const MESSAGE_COLUMNS = `id, channel_id, parent_id, body, mentions, attachment_document_id, attachment_document_ids,
       is_edited, is_deleted, created_by, created_at, updated_at`;

function mapMessage(row: Row): ChatMessage {
  return {
    id: str(row.id),
    channelId: str(row.channel_id),
    parentId: opt(row.parent_id),
    body: str(row.body),
    // `uuid[]` của Postgres về client thành mảng JS; phòng trường hợp NULL.
    mentions: Array.isArray(row.mentions) ? row.mentions.map(String) : [],
    attachmentDocumentId: opt(row.attachment_document_id),
    // Tin cũ chưa chép sang mảng (hoặc cột mới NULL) thì dùng cột cũ.
    attachmentDocumentIds:
      Array.isArray(row.attachment_document_ids) && row.attachment_document_ids.length > 0
        ? row.attachment_document_ids.map(String)
        : row.attachment_document_id == null
          ? []
          : [str(row.attachment_document_id)],
    isEdited: Boolean(row.is_edited),
    isDeleted: Boolean(row.is_deleted),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/** Độ dài tối đa của dòng trích tin được trả lời. */
const QUOTE_EXCERPT_LENGTH = 160;
const CHAT_REACTIONS_TABLE = 'workspace_schema.chat_message_reactions';
const CHAT_PINS_TABLE = 'workspace_schema.chat_pinned_messages';

/** Bảng/cột của migration 0045 chưa có (tenant chưa chạy): bỏ qua trích dẫn, cảm xúc, ghim thay vì lỗi 500. */
function isMissingChatParitySchema(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === '42P01' || code === '42703';
}

function quoteExcerpt(body: string): string {
  return body.replace(/\s+/g, ' ').trim().slice(0, QUOTE_EXCERPT_LENGTH);
}

/**
 * Gắn dòng trích (tin được trả lời) và cảm xúc vào danh sách tin, bằng hai truy vấn cho cả danh sách. Tin đã xoá giữ nguyên
 * (không cảm xúc, không trích). Chạy trên pool (không trong transaction) để lỗi "chưa có bảng" không làm hỏng giao dịch nào;
 * thiếu migration 0045 thì mọi tin có `replyTo: null` và `reactions: []`.
 */
async function decorateMessages(db: Queryable, messages: readonly ChatMessage[]): Promise<ChatMessage[]> {
  const live = messages.filter((message) => !message.isDeleted);
  if (live.length === 0) return [...messages];
  const ids = live.map((message) => message.id);
  const quotes = new Map<string, ChatMessageQuote>();
  const reactions = new Map<string, ChatReactionSummary[]>();
  try {
    const result = await db.query<Row>(
      `SELECT m.id, q.id AS quote_id, q.created_by AS quote_by, q.body AS quote_body, q.is_deleted AS quote_deleted,
              (q.attachment_document_id IS NOT NULL OR COALESCE(cardinality(q.attachment_document_ids), 0) > 0) AS quote_attachment
         FROM workspace_schema.chat_messages m
         JOIN workspace_schema.chat_messages q ON q.id = m.quoted_message_id
        WHERE m.id = ANY($1::uuid[])`,
      [ids],
    );
    openChatBodies(await messageCipher(db), result.rows, ['quote_body']);
    for (const row of result.rows) {
      const deleted = Boolean(row.quote_deleted);
      quotes.set(str(row.id), {
        id: str(row.quote_id),
        createdBy: str(row.quote_by),
        excerpt: deleted ? '' : quoteExcerpt(str(row.quote_body)),
        isDeleted: deleted,
        hasAttachment: !deleted && Boolean(row.quote_attachment),
      });
    }
  } catch (error) {
    if (!isMissingChatParitySchema(error)) throw error;
  }
  try {
    const result = await db.query<Row>(
      `SELECT message_id, reaction, array_agg(user_id ORDER BY created_at, user_id) AS user_ids
         FROM ${CHAT_REACTIONS_TABLE}
        WHERE message_id = ANY($1::uuid[])
        GROUP BY message_id, reaction
        ORDER BY min(created_at)`,
      [ids],
    );
    for (const row of result.rows) {
      const list = reactions.get(str(row.message_id)) ?? [];
      list.push({
        reaction: str(row.reaction) as ChatMessageReaction,
        userIds: Array.isArray(row.user_ids) ? row.user_ids.map(String) : [],
      });
      reactions.set(str(row.message_id), list);
    }
  } catch (error) {
    if (!isMissingChatParitySchema(error)) throw error;
  }
  return messages.map((message) =>
    message.isDeleted ? message : { ...message, replyTo: quotes.get(message.id) ?? null, reactions: reactions.get(message.id) ?? [] },
  );
}

/**
 * Tenant đã có đủ bảng/cột của migration 0045 chưa (kiểm bằng catalog, không làm hỏng transaction). Nhớ theo DB
 * (`schemaFlags`): đủ cả bốn thì nhớ mãi, thiếu thì hỏi lại sau ít giây.
 */
async function chatParityReady(
  db: Queryable,
): Promise<{ readonly reactions: boolean; readonly pins: boolean; readonly quotes: boolean; readonly searchTokens: boolean }> {
  const row = await schemaFlags<Row>(
    db,
    `SELECT to_regclass('${CHAT_REACTIONS_TABLE}') IS NOT NULL AS reactions,
            to_regclass('${CHAT_PINS_TABLE}') IS NOT NULL AS pins,
            EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'workspace_schema' AND table_name = 'chat_messages'
                       AND column_name = 'quoted_message_id') AS quotes,
            EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'workspace_schema' AND table_name = 'chat_messages'
                       AND column_name = 'search_tokens') AS search_tokens`,
  );
  return { reactions: Boolean(row?.reactions), pins: Boolean(row?.pins), quotes: Boolean(row?.quotes), searchTokens: Boolean(row?.search_tokens) };
}
/**
 * Dựng mệnh đề SET cho UPDATE từ những trường thật sự được gửi lên.
 *
 * `undefined` nghĩa là không đụng tới cột; `null` nghĩa là xoá giá trị. Phân
 * biệt hai thứ đó là lý do không thể dùng một câu UPDATE cố định.
 */
function buildSet(
  input: Record<string, unknown>,
  columns: Readonly<Record<string, string>>,
  startIndex: number,
): { clause: string; values: unknown[] } {
  const parts: string[] = [];
  const values: unknown[] = [];
  for (const [field, column] of Object.entries(columns)) {
    if (!(field in input)) continue;
    const value = input[field];
    if (value === undefined) continue;
    values.push(value);
    parts.push(`${column} = $${startIndex + values.length - 1}`);
  }
  return { clause: parts.join(', '), values };
}

/**
 * Hiện thực cổng dữ liệu bằng PostgreSQL, truy vấn thô bằng `pg`.
 *
 * Không dùng ORM — đúng như `PostgresInventoryStore`. Connection pool được
 * phân giải theo tenant: `references` giữ thông tin database do guard đăng ký
 * sau access-decision, `pools` là LRU cache pool có giới hạn.
 */
export class PostgresWorkspaceStore implements WorkspaceStore {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
  ) {}

  private poolFor(tenantId: string): Promise<Pool> {
    return this.pools.forTenant(this.references.require(tenantId));
  }

  readonly diagnostics = {
    schemaStatus: async (tenantId: string): Promise<WorkspaceSchemaStatus> => {
      const pool = await this.poolFor(tenantId);
      // `to_regclass` trả NULL thay vì ném lỗi khi đối tượng chưa tồn tại,
      // nên kiểm tra được cả schema lẫn bảng mà không cần try/catch.
      const result = await pool.query<{ schema_exists: boolean; tables_ready: boolean }>(
        `SELECT EXISTS (
                  SELECT 1 FROM information_schema.schemata WHERE schema_name = 'workspace_schema'
                ) AS schema_exists,
                to_regclass('workspace_schema.projects') IS NOT NULL AS tables_ready`,
      );
      const row = result.rows[0];
      return {
        schemaExists: row?.schema_exists ?? false,
        tablesReady: row?.tables_ready ?? false,
      };
    },
  };

  readonly reportSource = {
    run: async (tenantId: string, def: ReportSourceDefinition, query: ReportQuery, ctx: ReportRunContext): Promise<ReportResult> =>
      runReportQuery((await this.poolFor(tenantId)) as unknown as ReportQueryable, def, query, ctx),
  };

  readonly project = {
    list: async (
      tenantId: string,
      options: {
        userId?: string;
        branch?: { readonly unitIds: readonly string[]; readonly userIds: readonly string[] };
        search?: string;
        status?: ProjectStatus;
        projectType?: string;
        archived?: 'only' | 'exclude';
        page: number;
        pageSize: number;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      // Dự án đã xoá mềm không bao giờ hiện ở danh sách (chỉ Thùng rác dự án đọc chúng).
      const where: string[] = ['p.deleted_at IS NULL'];
      if (options.archived === 'only') where.push('p.archived_at IS NOT NULL');
      if (options.archived === 'exclude') where.push('p.archived_at IS NULL');
      const values: unknown[] = [];

      // userId rỗng = quản trị viên tenant: bỏ hàng rào thành viên.
      if (options.userId) {
        values.push(options.userId);
        const member = `EXISTS (SELECT 1 FROM workspace_schema.project_members m
                             WHERE m.project_id = p.id AND m.user_id = $${values.length})`;
        if (options.branch) {
          // Phạm vi xem theo nhánh: đơn vị phụ trách trong nhánh; dự án chưa gắn đơn vị thì xét chủ nhiệm.
          values.push(options.branch.unitIds, options.branch.userIds);
          where.push(`(${member} OR p.org_unit_id = ANY($${values.length - 1}::uuid[])
                       OR (p.org_unit_id IS NULL AND p.owner_user_id = ANY($${values.length}::uuid[])))`);
        } else where.push(member);
      }
      if (options.search) {
        values.push(`%${options.search.trim()}%`);
        where.push(`(p.code ILIKE $${values.length} OR p.name ILIKE $${values.length})`);
      }
      if (options.status) {
        values.push(options.status);
        where.push(`p.status = $${values.length}`);
      }
      if (options.projectType) {
        values.push(options.projectType);
        where.push(`p.project_type = $${values.length}`);
      }
      const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

      // LIMIT và OFFSET đi qua tham số, không nội suy chuỗi: tầng application
      // đã kẹp giá trị, nhưng store không được phụ thuộc vào điều đó.
      const limit = Math.max(Math.trunc(options.pageSize) || 1, 1);
      const offset = (Math.max(Math.trunc(options.page) || 1, 1) - 1) * limit;
      // Tổng đếm bằng hàm cửa sổ ngay trong câu lấy trang: bớt một lượt đi-về DB mỗi trang. `p.id` phá thế hoà
      // khi nhiều dự án cùng `created_at` (nhập lô): thiếu nó, OFFSET có thể trả trùng / sót dòng giữa các trang.
      const rows = await pool.query<Row>(
        `SELECT ${PROJECT_COLUMNS}, COUNT(*) OVER () AS total_count
           FROM workspace_schema.projects p ${clause}
          ORDER BY p.created_at DESC, p.id DESC
          LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, limit, offset],
      );
      let total = Number(rows.rows[0]?.total_count ?? 0);
      if (rows.rows.length === 0 && offset > 0) {
        // Trang vượt quá cuối danh sách: không còn dòng nào mang tổng, đếm riêng.
        const totalResult = await pool.query<{ total: string }>(
          `SELECT COUNT(*)::text AS total FROM workspace_schema.projects p ${clause}`,
          values,
        );
        total = Number(totalResult.rows[0]?.total ?? 0);
      }
      return {
        items: await withProjectTags(pool, rows.rows.map(mapProject)),
        total,
      };
    },

    types: async (tenantId: string, userId?: string) => {
      const pool = await this.poolFor(tenantId);
      // Lấy từ danh mục nhóm, kể cả nhóm chưa có dự án. Đếm trên đúng những dự
      // án người gọi thấy được: quản trị viên tenant (userId rỗng) thấy hết,
      // người khác chỉ dự án mình là thành viên.
      const result = await pool.query<Row>(
        `SELECT g.name, COUNT(p.id)::text AS count
           FROM workspace_schema.project_groups g
           LEFT JOIN workspace_schema.projects p
             ON p.project_type = g.name
            AND p.deleted_at IS NULL
            AND ($1::uuid IS NULL OR EXISTS (
                  SELECT 1 FROM workspace_schema.project_members m
                   WHERE m.project_id = p.id AND m.user_id = $1::uuid))
          GROUP BY g.id, g.name, g.sort_order
          ORDER BY g.sort_order, lower(g.name)`,
        [userId ?? null],
      );
      return result.rows.map((row) => ({ name: str(row.name), count: num(row.count) }));
    },

    findById: async (tenantId: string, projectId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${PROJECT_COLUMNS} FROM workspace_schema.projects WHERE id = $1 AND deleted_at IS NULL`,
        [projectId],
      );
      const row = result.rows[0];
      return row ? (await withProjectTags(pool, [mapProject(row)]))[0] : undefined;
    },

    findByIdIncludingDeleted: async (tenantId: string, projectId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${PROJECT_COLUMNS} FROM workspace_schema.projects WHERE id = $1`,
        [projectId],
      );
      const row = result.rows[0];
      return row ? (await withProjectTags(pool, [mapProject(row)]))[0] : undefined;
    },

    softDelete: async (
      tenantId: string,
      projectId: string,
      input: { actorUserId: string; reason: string },
    ): Promise<Project> => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        // Khoá dòng rồi kiểm lại: hai người xoá cùng lúc, hoặc dự án vừa được mở lại, không được lọt qua.
        const locked = await client.query<Row>(
          `SELECT status, deleted_at FROM workspace_schema.projects WHERE id = $1 FOR UPDATE`,
          [projectId],
        );
        const current = locked.rows[0];
        if (!current || current.deleted_at) throw new ProjectNotFoundError(projectId);
        if (str(current.status) !== 'cancelled') {
          throw new WorkspaceValidationError('Chỉ xoá được dự án đã huỷ. Hãy huỷ dự án trước.');
        }
        const updated = await client.query<Row>(
          `UPDATE workspace_schema.projects
              SET deleted_at = now(), deleted_by = $2, delete_reason = $3, updated_at = now()
            WHERE id = $1
            RETURNING ${PROJECT_COLUMNS}`,
          [projectId, input.actorUserId, input.reason],
        );
        const [project] = await withProjectTags(client, [mapProject(updated.rows[0] as Row)]);
        await client.query(
          `INSERT INTO workspace_schema.project_deletion_log
             (project_id, project_code, project_name, action, reason, actor_id)
           VALUES ($1, $2, $3, 'delete', $4, $5)`,
          [projectId, project.code, project.name, input.reason, input.actorUserId],
        );
        await writeOutbox(client, tenantId, {
          type: 'workspace.project.deleted',
          aggregateType: 'workspace-project',
          aggregateId: project.id,
          payload: {
            projectId: project.id,
            code: project.code,
            name: project.name,
            reason: input.reason,
            // Chủ nhiệm và mọi thành viên, mỗi người một thông báo (người thao tác bị bỏ khi phân giải người nhận).
            recipientUserIds: [
              ...new Set([project.ownerUserId, ...(await projectMemberIds(client, project.id))]),
            ],
            actorUserId: input.actorUserId,
          },
        });
        return project;
      });
    },

    restore: async (tenantId: string, projectId: string, actorUserId: string): Promise<Project> => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const updated = await client.query<Row>(
          `UPDATE workspace_schema.projects
              SET deleted_at = NULL, deleted_by = NULL, delete_reason = NULL, updated_at = now()
            WHERE id = $1 AND deleted_at IS NOT NULL
            RETURNING ${PROJECT_COLUMNS}`,
          [projectId],
        );
        if (!updated.rows[0]) throw new ProjectNotFoundError(projectId);
        const [project] = await withProjectTags(client, [mapProject(updated.rows[0])]);
        await client.query(
          `INSERT INTO workspace_schema.project_deletion_log
             (project_id, project_code, project_name, action, actor_id)
           VALUES ($1, $2, $3, 'restore', $4)`,
          [projectId, project.code, project.name, actorUserId],
        );
        await writeOutbox(client, tenantId, {
          type: 'workspace.project.restored',
          aggregateType: 'workspace-project',
          aggregateId: project.id,
          payload: {
            projectId: project.id,
            code: project.code,
            name: project.name,
            recipientUserIds: [
              ...new Set([project.ownerUserId, ...(await projectMemberIds(client, project.id))]),
            ],
            actorUserId,
          },
        });
        return project;
      });
    },

    listDeleted: async (
      tenantId: string,
      options: { search?: string; page: number; pageSize: number },
    ) => {
      const pool = await this.poolFor(tenantId);
      const values: unknown[] = [];
      const where = ['p.deleted_at IS NOT NULL'];
      if (options.search) {
        values.push(`%${options.search.trim()}%`);
        where.push(`(p.code ILIKE $${values.length} OR p.name ILIKE $${values.length})`);
      }
      const limit = Math.max(Math.trunc(options.pageSize) || 1, 1);
      const offset = (Math.max(Math.trunc(options.page) || 1, 1) - 1) * limit;
      const rows = await pool.query<Row>(
        `SELECT ${PROJECT_COLUMNS}, COUNT(*) OVER () AS total_count,
                (SELECT COUNT(*) FROM workspace_schema.work_items w WHERE w.project_id = p.id)::text AS total_items
           FROM workspace_schema.projects p
          WHERE ${where.join(' AND ')}
          ORDER BY p.deleted_at DESC, p.id DESC
          LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, limit, offset],
      );
      let total = Number(rows.rows[0]?.total_count ?? 0);
      if (rows.rows.length === 0 && offset > 0) {
        const count = await pool.query<{ total: string }>(
          `SELECT COUNT(*)::text AS total FROM workspace_schema.projects p WHERE ${where.join(' AND ')}`,
          values,
        );
        total = Number(count.rows[0]?.total ?? 0);
      }
      const projects = await withProjectTags(pool, rows.rows.map(mapProject));
      return {
        items: projects.map((project, index) => ({
          ...project,
          deletedAt: project.deletedAt as string,
          deletedBy: project.deletedBy ?? '',
          deleteReason: project.deleteReason ?? '',
          totalItems: num(rows.rows[index]?.total_items),
        })),
        total,
      };
    },

    deletionFacts: async (tenantId: string, projectId: string) => {
      const pool = await this.poolFor(tenantId);
      const contracts = await pool.query<Row>(
        `SELECT code, name FROM workspace_schema.contracts
          WHERE project_id = $1 AND status = 'active' ORDER BY code`,
        [projectId],
      );
      const counts = await pool.query<Row>(
        `SELECT (SELECT COUNT(*) FROM workspace_schema.work_items WHERE project_id = $1)::text AS items,
                (SELECT COUNT(*) FROM workspace_schema.project_members WHERE project_id = $1)::text AS members,
                (SELECT COUNT(*) FROM workspace_schema.documents WHERE project_id = $1)::text AS documents`,
        [projectId],
      );
      return {
        activeContracts: contracts.rows.map((row) => ({ code: str(row.code), name: str(row.name) })),
        workItemCount: num(counts.rows[0]?.items),
        memberCount: num(counts.rows[0]?.members),
        documentCount: num(counts.rows[0]?.documents),
      };
    },

    findByCode: async (tenantId: string, code: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${PROJECT_COLUMNS} FROM workspace_schema.projects WHERE code = $1`,
        [code],
      );
      const row = result.rows[0];
      return row ? mapProject(row) : undefined;
    },

    rollup: async (
      tenantId: string,
      projectIds: readonly string[],
      today: string,
    ): Promise<ProjectRollup[]> => {
      if (projectIds.length === 0) return [];
      const pool = await this.poolFor(tenantId);
      // Đếm bằng SQL thay vì tải cả cây về rồi cộng ở tầng ứng dụng.
      // Việc đóng muộn không tính là quá hạn, nên điều kiện quá hạn gồm cả
      // ràng buộc trạng thái còn mở.
      const result = await pool.query<Row>(
        `SELECT project_id,
                COUNT(*)::text AS total_items,
                COUNT(*) FILTER (WHERE status IN ('done','cancelled'))::text AS closed_items,
                COUNT(*) FILTER (
                  WHERE status NOT IN ('done','cancelled')
                    AND planned_end IS NOT NULL
                    AND planned_end < $2::date
                )::text AS overdue_items
           FROM workspace_schema.work_items
          WHERE project_id = ANY($1::uuid[])
          GROUP BY project_id`,
        [projectIds, today],
      );
      return result.rows.map((row) => ({
        projectId: str(row.project_id),
        totalItems: num(row.total_items),
        closedItems: num(row.closed_items),
        overdueItems: num(row.overdue_items),
      }));
    },

    create: async (
      tenantId: string,
      actorUserId: string,
      input: CreateProjectRequest & { readonly codeParts?: ProjectCodeParts },
    ) => {
      const pool = await this.poolFor(tenantId);
      // Dự án và dòng owner phải cùng một transaction: một dự án không có
      // owner thì không ai sửa hay huỷ được nó nữa.
      return inTransaction(pool, async (client) => {
        let code = String(input.code ?? '');
        if (input.codeParts) {
          // Cấp số dưới khoá theo phần đầu mã (khoá tự nhả khi transaction kết thúc): hai người tạo cùng lúc
          // xếp hàng ở đây, người sau đọc thấy mã người trước vừa ghi.
          const parts = input.codeParts;
          await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
            `workspace.project-code:${parts.prefix}|${parts.suffix}`,
          ]);
          const existing = await client.query<Row>(
            `SELECT code FROM workspace_schema.projects WHERE code LIKE $1`,
            [`${escapeLike(parts.prefix)}%${escapeLike(parts.suffix)}`],
          );
          code = formatProjectCode(parts, nextProjectCodeNumber(parts, existing.rows.map((row) => str(row.code))));
        }
        // Hai request cùng mã đều qua được bước kiểm ở tầng ứng dụng; khi đó
        // chính UNIQUE chặn lại và người thua nhận 409 như bình thường.
        const created = await onUniqueViolation(
          () =>
            client.query<Row>(
              `INSERT INTO workspace_schema.projects
                 (code, name, description, org_unit_id, customer_ref, customer_id,
                  start_date, end_date, owner_user_id, created_by, project_type, progress_method)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11)
               RETURNING ${PROJECT_COLUMNS}`,
              [
                code,
                input.name,
                input.description ?? null,
                input.orgUnitId ?? null,
                input.customerRef ?? null,
                input.customerId ?? null,
                input.startDate ?? null,
                input.endDate ?? null,
                actorUserId,
                input.projectType ?? null,
                input.progressMethod ?? DEFAULT_PROJECT_PROGRESS_METHOD,
              ],
            ),
          () => new ProjectCodeConflictError(code),
        );
        const inserted = mapProject(created.rows[0] as Row);
        await client.query(
          `INSERT INTO workspace_schema.project_members (project_id, user_id, role, created_by)
           VALUES ($1, $2, 'owner', $2)`,
          [inserted.id, actorUserId],
        );
        await replaceEntityTags(client, 'project', inserted.id, input.tagIds ?? [], actorUserId);
        const project: Project = { ...inserted, tagIds: [...new Set(input.tagIds ?? [])] };
        await writeOutbox(client, tenantId, {
          type: 'workspace.project.created',
          aggregateType: 'workspace-project',
          aggregateId: project.id,
          payload: {
            projectId: project.id,
            code: project.code,
            name: project.name,
            ownerUserId: project.ownerUserId,
          },
        });
        return project;
      });
    },


    codesMatching: async (tenantId: string, parts: ProjectCodeParts): Promise<string[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT code FROM workspace_schema.projects WHERE code LIKE $1`,
        [`${escapeLike(parts.prefix)}%${escapeLike(parts.suffix)}`],
      );
      return result.rows.map((row) => str(row.code));
    },
    update: async (
      tenantId: string,
      projectId: string,
      input: UpdateProjectRequest,
      actorUserId?: string,
    ) => {
      const pool = await this.poolFor(tenantId);
      const { clause, values } = buildSet(
        input as Record<string, unknown>,
        {
          name: 'name',
          description: 'description',
          status: 'status',
          ownerUserId: 'owner_user_id',
          orgUnitId: 'org_unit_id',
          customerRef: 'customer_ref',
          customerId: 'customer_id',
          projectType: 'project_type',
          startDate: 'start_date',
          endDate: 'end_date',
          progressMethod: 'progress_method',
        },
        1,
      );
      if (!clause) {
        const current = await this.project.findById(tenantId, projectId);
        if (!current) throw new ProjectNotFoundError(projectId);
        if (input.tagIds === undefined) return current;
        const tagIds = input.tagIds;
        await inTransaction(pool, (client) =>
          replaceEntityTags(client, 'project', projectId, tagIds, actorUserId ?? current.ownerUserId),
        );
        return (await this.project.findById(tenantId, projectId)) ?? current;
      }
      // Transaction vì sự kiện `completed` phải ghi cùng lúc với đổi trạng
      // thái: ghi sau là một cửa sổ mà trạng thái đã đổi nhưng không ai được
      // báo, và không có gì bù lại được.
      return inTransaction(pool, async (client) => {
        const before = await client.query<{ status: string }>(
          `SELECT status FROM workspace_schema.projects WHERE id = $1 FOR UPDATE`,
          [projectId],
        );
        const previous = before.rows[0]?.status;
        if (!previous) throw new ProjectNotFoundError(projectId);

        const result = await client.query<Row>(
          `UPDATE workspace_schema.projects
              SET ${clause}, updated_at = now()
            WHERE id = $${values.length + 1}
            RETURNING ${PROJECT_COLUMNS}`,
          [...values, projectId],
        );
        if (input.status !== undefined) {
          // Hoàn thành thì tự lưu trữ (giữ mốc cũ nếu đã lưu trữ); trạng thái khác thì không lưu trữ.
          // Câu riêng vì trong SET, cột `status` vẫn là giá trị trước khi cập nhật.
          const archived = await client.query<Row>(
            `UPDATE workspace_schema.projects
                SET archived_at = CASE WHEN status = 'completed' THEN COALESCE(archived_at, now()) END
              WHERE id = $1
              RETURNING ${PROJECT_COLUMNS}`,
            [projectId],
          );
          result.rows[0] = archived.rows[0] as Row;
        }
        if (input.tagIds !== undefined) {
          await replaceEntityTags(
            client,
            'project',
            projectId,
            input.tagIds,
            actorUserId ?? str(result.rows[0]?.owner_user_id),
          );
        }
        const [project] = await withProjectTags(client, [mapProject(result.rows[0] as Row)]);

        // Chỉ phát khi thật sự CHUYỂN sang completed; lưu lại một dự án đã
        // hoàn thành không được sinh sự kiện lần thứ hai.
        if (project.status === 'completed' && previous !== 'completed') {
          await writeOutbox(client, tenantId, {
            type: 'workspace.project.completed',
            aggregateType: 'workspace-project',
            aggregateId: project.id,
            payload: {
              projectId: project.id,
              code: project.code,
              name: project.name,
              // Mọi thành viên dự án đều cần biết dự án đã xong; người thao tác thì không.
              recipientUserIds: await projectMemberIds(client, project.id),
              actorUserId: actorUserId ?? null,
            },
          });
        } else if (project.status !== previous) {
          // Các trạng thái còn lại (lập kế hoạch, đang chạy, tạm dừng, huỷ) dùng một sự kiện chung. Hoàn thành đã có
          // `completed` riêng nên không phát thêm, kẻo thành viên nhận hai thông báo cho một lần chuyển.
          await writeOutbox(client, tenantId, {
            type: 'workspace.project.status-changed',
            aggregateType: 'workspace-project',
            aggregateId: project.id,
            payload: {
              projectId: project.id,
              code: project.code,
              name: project.name,
              fromStatus: previous,
              toStatus: project.status,
              recipientUserIds: await projectMemberIds(client, project.id),
              actorUserId: actorUserId ?? null,
            },
          });
        }
        return project;
      });
    },

    setArchived: async (tenantId: string, projectId: string, archived: boolean): Promise<Project> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `UPDATE workspace_schema.projects
            SET archived_at = CASE WHEN $2::boolean THEN COALESCE(archived_at, now()) END,
                updated_at = now()
          WHERE id = $1
          RETURNING ${PROJECT_COLUMNS}`,
        [projectId, archived],
      );
      if (!result.rows[0]) throw new ProjectNotFoundError(projectId);
      const [project] = await withProjectTags(pool, [mapProject(result.rows[0])]);
      return project as Project;
    },

    setReportGroup: async (
      tenantId: string,
      projectId: string,
      reportGroupId: string | null,
    ): Promise<Project> => {
      const pool = await this.poolFor(tenantId);
      // Chỉ chạm đúng khoá `reportGroupId`; metadata không phải object (dữ liệu cũ hỏng) thì coi như rỗng.
      const result = await pool.query<Row>(
        `UPDATE workspace_schema.projects
            SET metadata = CASE
                  WHEN $2::text IS NULL THEN
                    (CASE WHEN jsonb_typeof(metadata) = 'object' THEN metadata ELSE '{}'::jsonb END) - 'reportGroupId'
                  ELSE jsonb_set(
                    CASE WHEN jsonb_typeof(metadata) = 'object' THEN metadata ELSE '{}'::jsonb END,
                    '{reportGroupId}',
                    to_jsonb($2::text)
                  )
                END,
                updated_at = now()
          WHERE id = $1
          RETURNING ${PROJECT_COLUMNS}`,
        [projectId, reportGroupId],
      );
      if (!result.rows[0]) throw new ProjectNotFoundError(projectId);
      const [project] = await withProjectTags(pool, [mapProject(result.rows[0])]);
      return project as Project;
    },

    clearReportGroups: async (tenantId: string, reportGroupIds: readonly string[]) => {
      if (reportGroupIds.length === 0) return;
      const pool = await this.poolFor(tenantId);
      await pool.query(
        `UPDATE workspace_schema.projects
            SET metadata = metadata - 'reportGroupId', updated_at = now()
          WHERE jsonb_typeof(metadata) = 'object'
            AND metadata->>'reportGroupId' = ANY($1::text[])`,
        [reportGroupIds],
      );
    },

    openOptions: async (tenantId: string, userId: string, memberOnly: boolean) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        // Chỉ dự án đang thực hiện (`SELECTABLE_PROJECT_STATUSES`): hoàn thành, huỷ, tạm dừng... không hiện trong ô chọn.
        `SELECT p.id, p.code, p.name, p.status, m.role
           FROM workspace_schema.projects p
           LEFT JOIN workspace_schema.project_members m ON m.project_id = p.id AND m.user_id = $1
          WHERE p.archived_at IS NULL AND p.deleted_at IS NULL AND p.status = 'active'
            AND ($2::boolean = false OR m.user_id IS NOT NULL)
          ORDER BY p.code`,
        [userId, memberOnly],
      );
      return result.rows.map((row) => ({
        id: str(row.id),
        code: str(row.code),
        name: str(row.name),
        status: str(row.status) as ProjectStatus,
        ...(row.role ? { role: row.role as ProjectRole } : {}),
      }));
    },

    refs: async (tenantId: string, projectIds: readonly string[], workItemIds: readonly string[]) => {
      const pool = await this.poolFor(tenantId);
      const workItems =
        workItemIds.length === 0
          ? []
          : (
              await pool.query<Row>(
                `SELECT id, project_id FROM workspace_schema.work_items WHERE id = ANY($1::uuid[])`,
                [workItemIds],
              )
            ).rows.map((row) => ({ id: str(row.id), projectId: str(row.project_id) }));
      const wanted = [...new Set([...projectIds, ...workItems.map((item) => item.projectId)])];
      const projects =
        wanted.length === 0
          ? []
          : (
              await pool.query<Row>(
                `SELECT id, code, name FROM workspace_schema.projects WHERE id = ANY($1::uuid[])`,
                [wanted],
              )
            ).rows.map((row) => ({ id: str(row.id), code: str(row.code), name: str(row.name) }));
      return { projects, workItems };
    },

    updateProgress: async (tenantId: string, projectId: string, percent: number) => {
      const pool = await this.poolFor(tenantId);
      await pool.query(
        `UPDATE workspace_schema.projects
            SET progress_percent = $2, updated_at = now()
          WHERE id = $1 AND progress_percent <> $2`,
        [projectId, percent],
      );
    },
  };

  readonly customer = {
    list: async (
      tenantId: string,
      query?: { search?: string },
    ): Promise<CustomerSummary[]> => {
      const pool = await this.poolFor(tenantId);
      const values: unknown[] = [];
      let clause = '';
      if (query?.search) {
        values.push(`%${query.search.trim()}%`);
        clause = `WHERE (c.code ILIKE $1 OR c.name ILIKE $1)`;
      }
      const result = await pool.query<Row>(
        `SELECT c.id, c.code, c.name, c.note, c.created_by, c.created_at, c.updated_at, c.crm_customer_id,
                (SELECT COUNT(*) FROM workspace_schema.contracts ct
                  WHERE ct.customer_id = c.id)::text AS contract_count,
                (SELECT COUNT(*) FROM workspace_schema.projects p
                  WHERE p.customer_id = c.id AND p.deleted_at IS NULL)::text AS project_count
           FROM workspace_schema.customers c
           ${clause}
          ORDER BY c.created_at DESC`,
        values,
      );
      return result.rows.map(mapCustomerSummary);
    },

    findById: async (tenantId: string, customerId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${CUSTOMER_COLUMNS} FROM workspace_schema.customers WHERE id = $1`,
        [customerId],
      );
      const row = result.rows[0];
      return row ? mapCustomer(row) : undefined;
    },

    findByCode: async (tenantId: string, code: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${CUSTOMER_COLUMNS} FROM workspace_schema.customers WHERE code = $1`,
        [code],
      );
      const row = result.rows[0];
      return row ? mapCustomer(row) : undefined;
    },

    create: async (tenantId: string, actorUserId: string, input: CustomerWriteModel) => {
      const pool = await this.poolFor(tenantId);
      // Kiểm tra trước ở tầng ứng dụng; UNIQUE là chốt chặn khi hai request
      // cùng mã vào đúng lúc, người thua nhận 409.
      const result = await onUniqueViolation(
        () =>
          pool.query<Row>(
            `INSERT INTO workspace_schema.customers (code, name, note, created_by)
             VALUES ($1, $2, $3, $4)
             RETURNING ${CUSTOMER_COLUMNS}`,
            [input.code, input.name, input.note, actorUserId],
          ),
        () => new CustomerCodeConflictError(input.code),
      );
      return mapCustomer(result.rows[0] as Row);
    },

    update: async (tenantId: string, customerId: string, input: CustomerUpdateModel) => {
      const pool = await this.poolFor(tenantId);
      const { clause, values } = buildSet(
        input as Record<string, unknown>,
        { name: 'name', note: 'note' },
        1,
      );
      if (!clause) {
        const current = await this.customer.findById(tenantId, customerId);
        if (!current) throw new CustomerNotFoundError();
        return current;
      }
      const result = await pool.query<Row>(
        `UPDATE workspace_schema.customers
            SET ${clause}, updated_at = now()
          WHERE id = $${values.length + 1}
          RETURNING ${CUSTOMER_COLUMNS}`,
        [...values, customerId],
      );
      const row = result.rows[0];
      if (!row) throw new CustomerNotFoundError();
      return mapCustomer(row);
    },

    remove: async (tenantId: string, customerId: string) => {
      const pool = await this.poolFor(tenantId);
      await pool.query(`DELETE FROM workspace_schema.customers WHERE id = $1`, [customerId]);
    },

    dependents: async (tenantId: string, customerId: string): Promise<CustomerDependents> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT (SELECT COUNT(*) FROM workspace_schema.contracts
                  WHERE customer_id = $1)::text AS contract_count,
                (SELECT COUNT(*) FROM workspace_schema.projects
                  WHERE customer_id = $1)::text AS project_count`,
        [customerId],
      );
      const row = result.rows[0];
      return {
        contractCount: num(row?.contract_count),
        projectCount: num(row?.project_count),
      };
    },
  };

  readonly contract = {
    listByCustomer: async (tenantId: string, customerId: string): Promise<Contract[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${CONTRACT_COLUMNS} FROM workspace_schema.contracts
          WHERE customer_id = $1
          ORDER BY created_at DESC`,
        [customerId],
      );
      return result.rows.map(mapContract);
    },

    findById: async (tenantId: string, contractId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${CONTRACT_COLUMNS} FROM workspace_schema.contracts WHERE id = $1`,
        [contractId],
      );
      const row = result.rows[0];
      return row ? mapContract(row) : undefined;
    },

    findByCode: async (tenantId: string, code: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${CONTRACT_COLUMNS} FROM workspace_schema.contracts WHERE code = $1`,
        [code],
      );
      const row = result.rows[0];
      return row ? mapContract(row) : undefined;
    },

    create: async (tenantId: string, actorUserId: string, input: ContractWriteModel) => {
      const pool = await this.poolFor(tenantId);
      const result = await onUniqueViolation(
        () =>
          pool.query<Row>(
            `INSERT INTO workspace_schema.contracts
               (customer_id, code, name, status, value, signed_date, note, project_id, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING ${CONTRACT_COLUMNS}`,
            [
              input.customerId,
              input.code,
              input.name,
              input.status,
              input.value,
              input.signedDate,
              input.note,
              input.projectId,
              actorUserId,
            ],
          ),
        () => new ContractCodeConflictError(input.code),
      );
      return mapContract(result.rows[0] as Row);
    },

    update: async (tenantId: string, contractId: string, input: ContractUpdateModel) => {
      const pool = await this.poolFor(tenantId);
      const { clause, values } = buildSet(
        input as Record<string, unknown>,
        {
          name: 'name',
          status: 'status',
          value: 'value',
          signedDate: 'signed_date',
          note: 'note',
          projectId: 'project_id',
        },
        1,
      );
      if (!clause) {
        const current = await this.contract.findById(tenantId, contractId);
        if (!current) throw new ContractNotFoundError();
        return current;
      }
      const result = await pool.query<Row>(
        `UPDATE workspace_schema.contracts
            SET ${clause}, updated_at = now()
          WHERE id = $${values.length + 1}
          RETURNING ${CONTRACT_COLUMNS}`,
        [...values, contractId],
      );
      const row = result.rows[0];
      if (!row) throw new ContractNotFoundError();
      return mapContract(row);
    },

    remove: async (tenantId: string, contractId: string) => {
      const pool = await this.poolFor(tenantId);
      await pool.query(`DELETE FROM workspace_schema.contracts WHERE id = $1`, [contractId]);
    },
  };

  readonly member = {
    list: async (tenantId: string, projectId: string): Promise<ProjectMember[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, project_id, user_id, role, joined_at
           FROM workspace_schema.project_members
          WHERE project_id = $1
          ORDER BY joined_at`,
        [projectId],
      );
      return result.rows.map((row) => ({
        id: str(row.id),
        projectId: str(row.project_id),
        userId: str(row.user_id),
        role: str(row.role) as ProjectRole,
        joinedAt: iso(row.joined_at),
      }));
    },

    roleOf: async (tenantId: string, projectId: string, userId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<{ role: string }>(
        `SELECT role FROM workspace_schema.project_members
          WHERE project_id = $1 AND user_id = $2`,
        [projectId, userId],
      );
      const row = result.rows[0];
      return row ? (row.role as ProjectRole) : undefined;
    },

    rolesIn: async (tenantId: string, userId: string, projectIds: readonly string[]) => {
      if (projectIds.length === 0) return new Map<string, ProjectRole>();
      const pool = await this.poolFor(tenantId);
      // Đi theo UNIQUE (project_id, user_id) / idx_project_members_user; một lượt cho cả trang danh sách.
      const result = await pool.query<{ project_id: string; role: string }>(
        `SELECT project_id, role FROM workspace_schema.project_members
          WHERE user_id = $1 AND project_id = ANY($2::uuid[])`,
        [userId, projectIds],
      );
      return new Map(result.rows.map((row) => [str(row.project_id), row.role as ProjectRole]));
    },

    replaceAll: async (
      tenantId: string,
      projectId: string,
      actorUserId: string,
      members: readonly { userId: string; role: ProjectRole }[],
    ) => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        const keep = members.map((member) => member.userId);
        await client.query(
          `DELETE FROM workspace_schema.project_members
            WHERE project_id = $1 AND NOT (user_id = ANY($2::uuid[]))`,
          [projectId, keep],
        );
        for (const member of members) {
          await client.query(
            `INSERT INTO workspace_schema.project_members (project_id, user_id, role, created_by)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (project_id, user_id)
             DO UPDATE SET role = EXCLUDED.role, updated_at = now()`,
            [projectId, member.userId, member.role, actorUserId],
          );
        }
        // Chủ nhiệm dự án là cột trên bảng projects, giữ đồng bộ với bảng
        // thành viên để hai nơi không nói khác nhau.
        const owner = members.find((member) => member.role === 'owner');
        if (owner) {
          await client.query(
            `UPDATE workspace_schema.projects
                SET owner_user_id = $2, updated_at = now()
              WHERE id = $1 AND owner_user_id <> $2`,
            [projectId, owner.userId],
          );
        }
      });
      return this.member.list(tenantId, projectId);
    },

    addMissing: async (
      tenantId: string,
      projectId: string,
      actorUserId: string,
      members: readonly { userId: string; role: ProjectRole }[],
      notice?: { code: string; name: string },
    ) => {
      if (members.length === 0) return [];
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const added: string[] = [];
        for (const member of members) {
          // DO NOTHING: người đã là chủ nhiệm / thành viên giữ nguyên vai, không bao giờ bị hạ.
          const result = await client.query(
            `INSERT INTO workspace_schema.project_members (project_id, user_id, role, created_by)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (project_id, user_id) DO NOTHING
             RETURNING user_id`,
            [projectId, member.userId, member.role, actorUserId],
          );
          if (result.rowCount) added.push(member.userId);
        }
        if (notice && added.length > 0) {
          await writeOutbox(client, tenantId, {
            type: 'workspace.project.members-added',
            aggregateType: 'workspace-project',
            aggregateId: projectId,
            payload: {
              projectId,
              code: notice.code,
              name: notice.name,
              actorUserId,
              recipientUserIds: added,
            },
          });
        }
        return added;
      });
    },

    openItemCounts: async (
      tenantId: string,
      projectId: string,
      userIds: readonly string[],
    ): Promise<ReadonlyMap<string, number>> => {
      if (userIds.length === 0) return new Map();
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT assignee_user_id, COUNT(*)::text AS open_items
           FROM workspace_schema.work_items
          WHERE project_id = $1
            AND assignee_user_id = ANY($2::uuid[])
            AND status NOT IN ('done','cancelled')
          GROUP BY assignee_user_id`,
        [projectId, userIds],
      );
      return new Map(result.rows.map((row) => [str(row.assignee_user_id), num(row.open_items)]));
    },
  };

  readonly workItem = {
    listByProject: async (tenantId: string, projectId: string): Promise<WorkItem[]> => {
      const pool = await this.poolFor(tenantId);
      // Trả phẳng, đã sắp sẵn; client dựng cây. Cây 10 cấp lồng nhau dưới
      // dạng JSON sẽ phình nhanh và khó cập nhật một node lẻ.
      const result = await pool.query<Row>(
        `SELECT ${WORK_ITEM_COLUMNS} FROM workspace_schema.work_items
          WHERE project_id = $1
          ORDER BY depth, sort_order, created_at`,
        [projectId],
      );
      return withExtras(pool, result.rows.map(mapWorkItem));
    },

    findById: async (tenantId: string, workItemId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${WORK_ITEM_COLUMNS} FROM workspace_schema.work_items
          WHERE id = $1 AND ${notInDeletedProject('work_items.project_id')}`,
        [workItemId],
      );
      const row = result.rows[0];
      return row ? (await withExtras(pool, [mapWorkItem(row)]))[0] : undefined;
    },

    progressRows: async (tenantId: string, projectId: string): Promise<WorkItemProgressRow[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, parent_id, status, progress_percent, manual_progress_percent, estimate_hours,
                weight, planned_start, planned_end, progress_method, equal_child_weight,
                (completion_rule <> 'none' AND EXISTS (
                   SELECT 1 FROM workspace_schema.work_item_completion_conditions c
                    WHERE c.work_item_id = work_items.id)) AS requires_confirmation,
                -- Tình trạng hồ sơ gắn: căn cứ cached_status do sự kiện hồ sơ kết thúc ghi, chỉ dùng cho luật chờ hồ sơ của cha.
                CASE
                  WHEN NOT EXISTS (SELECT 1 FROM workspace_schema.external_references r
                                WHERE r.entity_type = 'work_item' AND r.entity_id = work_items.id
                                  AND r.module_key = 'procedure-engine') THEN 'none'
                  WHEN EXISTS (SELECT 1 FROM workspace_schema.external_references r
                                WHERE r.entity_type = 'work_item' AND r.entity_id = work_items.id
                                  AND r.module_key = 'procedure-engine'
                                  AND COALESCE(r.cached_status, '') NOT IN ('completed', 'rejected', 'cancelled')) THEN 'running'
                  WHEN EXISTS (SELECT 1 FROM workspace_schema.external_references r
                                WHERE r.entity_type = 'work_item' AND r.entity_id = work_items.id
                                  AND r.module_key = 'procedure-engine'
                                  AND r.cached_status IN ('rejected', 'cancelled')) THEN 'failed'
                  ELSE 'completed'
                END AS procedure_state
            FROM workspace_schema.work_items WHERE project_id = $1`,
        [projectId],
      );
      return result.rows.map((row) => ({
        requiresConfirmation: row.requires_confirmation === true,
        procedureState: str(row.procedure_state) as WorkItemProgressRow['procedureState'],
        id: str(row.id),
        parentId: row.parent_id == null ? null : str(row.parent_id),
        status: str(row.status) as WorkItemStatus,
        progressPercent: num(row.progress_percent),
        manualPercent: row.manual_progress_percent == null ? null : num(row.manual_progress_percent),
        estimateHours: row.estimate_hours == null ? null : Number(row.estimate_hours),
        weight: row.weight == null ? null : Number(row.weight),
        plannedStart: day(row.planned_start) ?? null,
        plannedEnd: day(row.planned_end) ?? null,
        method: (row.progress_method ?? 'manual') as WorkItemProgressMethod,
        equalChildWeight: row.equal_child_weight !== false,
      }));
    },

    addProgressReport: async (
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
    ): Promise<WorkItemProgressReport> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `INSERT INTO workspace_schema.work_item_progress_reports
           (work_item_id, project_id, reported_on, reported_by, percent, description, quantity_done)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${PROGRESS_REPORT_COLUMNS}`,
        [
          input.workItemId,
          input.projectId,
          input.reportedOn,
          input.reportedBy,
          input.percent,
          input.description ?? null,
          input.quantityDone ?? null,
        ],
      );
      return mapProgressReport(result.rows[0] as Row);
    },

    listChecklist: async (tenantId: string, workItemId: string): Promise<WorkItemChecklistItem[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${CHECKLIST_COLUMNS} FROM workspace_schema.work_item_checklist_items
          WHERE work_item_id = $1 ORDER BY sort_order, created_at, id`,
        [workItemId],
      );
      return result.rows.map(mapChecklistItem);
    },

    addChecklistItems: async (
      tenantId: string,
      workItemId: string,
      titles: readonly string[],
    ): Promise<WorkItemChecklistItem[]> => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const next = await client.query<Row>(
          `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next
             FROM workspace_schema.work_item_checklist_items WHERE work_item_id = $1`,
          [workItemId],
        );
        const start = num(next.rows[0]?.next);
        const created: WorkItemChecklistItem[] = [];
        for (const [index, title] of titles.entries()) {
          const result = await client.query<Row>(
            `INSERT INTO workspace_schema.work_item_checklist_items (work_item_id, title, sort_order)
             VALUES ($1, $2, $3) RETURNING ${CHECKLIST_COLUMNS}`,
            [workItemId, title, start + index],
          );
          created.push(mapChecklistItem(result.rows[0] as Row));
        }
        return created;
      });
    },

    updateChecklistItem: async (
      tenantId: string,
      workItemId: string,
      itemId: string,
      patch: { readonly title?: string; readonly done?: boolean },
      actorUserId: string,
    ): Promise<WorkItemChecklistItem | undefined> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `UPDATE workspace_schema.work_item_checklist_items
            SET title   = COALESCE($3, title),
                done    = COALESCE($4, done),
                done_at = CASE WHEN $4::boolean IS NULL THEN done_at
                               WHEN $4::boolean THEN COALESCE(done_at, now()) ELSE NULL END,
                done_by = CASE WHEN $4::boolean IS NULL THEN done_by
                               WHEN $4::boolean THEN COALESCE(done_by, $5::uuid) ELSE NULL END
          WHERE id = $2 AND work_item_id = $1
          RETURNING ${CHECKLIST_COLUMNS}`,
        [workItemId, itemId, patch.title ?? null, patch.done ?? null, actorUserId],
      );
      return result.rows[0] ? mapChecklistItem(result.rows[0]) : undefined;
    },

    removeChecklistItem: async (tenantId: string, workItemId: string, itemId: string): Promise<boolean> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query(
        `DELETE FROM workspace_schema.work_item_checklist_items WHERE id = $2 AND work_item_id = $1`,
        [workItemId, itemId],
      );
      return (result.rowCount ?? 0) > 0;
    },

    listProgressReports: async (tenantId: string, workItemId: string): Promise<WorkItemProgressReport[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${PROGRESS_REPORT_COLUMNS}
           FROM workspace_schema.work_item_progress_reports
          WHERE work_item_id = $1
          ORDER BY created_at DESC, id DESC`,
        [workItemId],
      );
      return result.rows.map(mapProgressReport);
    },

    openChildCount: async (tenantId: string, workItemId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<{ open_children: string }>(
        `SELECT COUNT(*)::text AS open_children FROM workspace_schema.work_items
          WHERE parent_id = $1 AND status NOT IN ('done','cancelled')`,
        [workItemId],
      );
      return num(result.rows[0]?.open_children);
    },

    openItemCount: async (tenantId: string, projectId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<{ open_items: string }>(
        `SELECT COUNT(*)::text AS open_items FROM workspace_schema.work_items
          WHERE project_id = $1 AND status NOT IN ('done','cancelled')`,
        [projectId],
      );
      return num(result.rows[0]?.open_items);
    },

    recentTitles: async (tenantId: string, userId: string | undefined, limit: number) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT w.title
           FROM workspace_schema.work_items w
          WHERE ($1::uuid IS NULL OR w.created_by = $1::uuid OR w.assignee_user_id = $1::uuid)
            AND ${notInDeletedProject('w.project_id')}
          GROUP BY w.title
          ORDER BY max(w.created_at) DESC
          LIMIT $2`,
        [userId ?? null, limit],
      );
      return result.rows.map((row) => str(row.title));
    },

    create: async (
      tenantId: string,
      actorUserId: string,
      input: CreateWorkItemRequest & {
        depth: number;
        sortOrder: number;
        procedureRequest?: WorkItemProcedureRequestDraft;
        linkedInstance?: WorkItemLinkedInstanceDraft;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        // Hai người tạo việc cùng lúc trong một dự án sẽ cùng đọc được MAX và
        // cùng sinh một mã. Khoá tư vấn theo dự án buộc hai lượt xếp hàng, và
        // lượt sau đọc MAX sau khi lượt trước đã ghi. Khoá tự nhả khi
        // transaction kết thúc.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          `workspace-work-item-code:${input.projectId}`,
        ]);
        const next = await client.query<{ next: string }>(
          `SELECT COALESCE(MAX(NULLIF(regexp_replace(code, '\\D', '', 'g'), '')::int), 0) + 1 AS next
             FROM workspace_schema.work_items WHERE project_id = $1`,
          [input.projectId],
        );
        // Mã mới không có gạch nối (`CV013`). Mã cũ `CV-012` giữ nguyên: số
        // tiếp theo đọc từ phần chữ số nên hai kiểu mã cùng tồn tại được.
        const code = `CV${String(num(next.rows[0]?.next) || 1).padStart(3, '0')}`;

        const created = await client.query<Row>(
          `INSERT INTO workspace_schema.work_items
             (project_id, parent_id, code, title, description, item_type, execution_type,
              priority, assignee_user_id, planned_start, planned_end, estimate_hours,
              sort_order, depth, created_by, adjustment_of_id, reopen_policy, weight,
              progress_method, quantity_target, quantity_unit, equal_child_weight)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
           RETURNING ${WORK_ITEM_COLUMNS}`,
          [
            input.projectId,
            input.parentId ?? null,
            code,
            input.title,
            input.description ?? null,
            input.itemType ?? 'task',
            input.executionType ?? 'manual',
            input.priority ?? 'normal',
            input.assigneeUserId ?? null,
            input.plannedStart ?? null,
            input.plannedEnd ?? null,
            input.estimateHours ?? null,
            input.sortOrder,
            input.depth,
            actorUserId,
            input.adjustmentOfId ?? null,
            input.reopenPolicy ?? 'assignee',
            input.weight ?? null,
            input.progressMethod ?? 'manual',
            input.quantityTarget ?? null,
            input.quantityUnit ?? null,
            input.equalChildWeight ?? true,
          ],
        );
        const item = mapWorkItem(created.rows[0] as Row);
        await replaceWorkItemParticipants(
          client,
          item.id,
          input.participantUserIds ?? [],
          actorUserId,
        );
        await replaceTags(client, item.id, input.tagIds ?? [], actorUserId);
        if (input.completion) await writeCompletion(client, item.id, input.completion, actorUserId);
        for (const [index, title] of (input.checklistTitles ?? []).entries()) {
          await client.query(
            `INSERT INTO workspace_schema.work_item_checklist_items (work_item_id, title, sort_order)
             VALUES ($1, $2, $3)`,
            [item.id, title, index],
          );
        }
        // Dòng nhật ký đầu tiên có from_status rỗng, đánh dấu lúc khởi tạo.
        await client.query(
          `INSERT INTO workspace_schema.work_item_status_history
             (work_item_id, project_id, from_status, to_status, created_by)
           VALUES ($1, $2, NULL, $3, $4)`,
          [item.id, item.projectId, item.status, actorUserId],
        );
        if (item.assigneeUserId) {
          await writeOutbox(client, tenantId, assignedEvent(item, undefined));
        }
        if (input.procedureRequest && input.procedureDefinitionId) {
          await writeProcedureRequest(client, tenantId, actorUserId, {
            ...input.procedureRequest,
            definitionId: input.procedureDefinitionId,
            workItemId: item.id,
            workItemCode: item.code,
            projectId: item.projectId,
            title: item.title,
          });
        }
        if (input.linkedInstance) {
          const linked = input.linkedInstance;
          await writeExternalRef(client, actorUserId, {
            entityType: 'work_item',
            entityId: item.id,
            projectId: item.projectId,
            moduleKey: 'procedure-engine',
            externalId: linked.instanceId,
            externalCode: linked.instanceCode,
            launchUrl: procedureLaunchUrl(linked.instanceId),
            cachedLabel: null,
            cachedStatus: linked.instanceStatus,
          });
          if (linked.allocationKey) {
            // Công việc ở dự án phụ của hồ sơ nhiều dự án: đánh dấu để "công việc chính của hồ sơ" vẫn là một.
            await client.query(
              `UPDATE workspace_schema.external_references SET allocation_key = $1
                WHERE entity_type = 'work_item' AND entity_id = $2 AND module_key = 'procedure-engine' AND external_id = $3`,
              [linked.allocationKey, item.id, linked.instanceId],
            );
          }
          await writeOutbox(client, tenantId, {
            type: WORK_ITEM_PROCEDURE_LINKED,
            aggregateType: 'workspace-work-item',
            aggregateId: item.id,
            payload: {
              instanceId: linked.instanceId,
              ...(linked.allocationKey ? { allocationKey: linked.allocationKey } : {}),
              workItemId: item.id,
              workItemCode: item.code,
              projectId: item.projectId,
              projectCode: linked.projectCode,
              ...(linked.projectName ? { projectName: linked.projectName } : {}),
            },
          });
        }
        return (await withExtras(client, [item]))[0] as WorkItem;
      });
    },

    update: async (
      tenantId: string,
      workItemId: string,
      input: UpdateWorkItemRequest & { readonly quantityDone?: number },
      actorUserId?: string,
    ) => {
      const pool = await this.poolFor(tenantId);
      const { clause, values } = buildSet(
        input as Record<string, unknown>,
        {
          progressMethod: 'progress_method',
          quantityTarget: 'quantity_target',
          quantityUnit: 'quantity_unit',
          quantityDone: 'quantity_done',
          equalChildWeight: 'equal_child_weight',
          title: 'title',
          description: 'description',
          priority: 'priority',
          assigneeUserId: 'assignee_user_id',
          plannedStart: 'planned_start',
          plannedEnd: 'planned_end',
          estimateHours: 'estimate_hours',
          weight: 'weight',
          progressPercent: 'progress_percent',
          manualProgressPercent: 'manual_progress_percent',
          reopenPolicy: 'reopen_policy',
        },
        1,
      );
      const listsChanged =
        input.participantUserIds !== undefined ||
        input.tagIds !== undefined ||
        input.completion !== undefined;
      if (!clause && !listsChanged) {
        const current = await this.workItem.findById(tenantId, workItemId);
        if (!current) throw new WorkItemNotFoundError(workItemId);
        return current;
      }
      return inTransaction(pool, async (client) => {
        const before = await client.query<Row>(
          `SELECT ${WORK_ITEM_COLUMNS} FROM workspace_schema.work_items WHERE id = $1 FOR UPDATE`,
          [workItemId],
        );
        if (!before.rows[0]) throw new WorkItemNotFoundError(workItemId);
        const [previous] = await withExtras(client, [mapWorkItem(before.rows[0])]);
        const previousAssignee = previous?.assigneeUserId;

        // Chỉ đổi danh sách người hay nhãn thì vẫn chạm `updated_at`.
        const result = await client.query<Row>(
          `UPDATE workspace_schema.work_items
              SET ${clause ? `${clause}, ` : ''}updated_at = now()
            WHERE id = $${values.length + 1}
            RETURNING ${WORK_ITEM_COLUMNS}`,
          [...values, workItemId],
        );
        const actor = actorUserId ?? str(result.rows[0]?.created_by);
        if (input.participantUserIds !== undefined) {
          await replaceWorkItemParticipants(client, workItemId, input.participantUserIds, actor);
        }
        if (input.tagIds !== undefined) {
          await replaceTags(client, workItemId, input.tagIds, actor);
        }
        if (input.completion !== undefined) {
          await writeCompletion(client, workItemId, input.completion, actor);
        }
        const [item] = await withExtras(client, [mapWorkItem(result.rows[0] as Row)]);
        if (!item) throw new WorkItemNotFoundError(workItemId);

        const changes = previous ? workItemChanges(previous, item) : [];
        if (changes.length > 0) {
          await client.query(
            `INSERT INTO workspace_schema.work_item_change_log (work_item_id, project_id, changes, created_by)
             VALUES ($1, $2, $3::jsonb, $4)`,
            [item.id, item.projectId, JSON.stringify(changes), actor],
          );
        }

        // Chỉ phát khi người phụ trách thật sự đổi sang một người khác. Gỡ
        // người phụ trách (về rỗng) không phải "giao việc", nên không phát.
        if (item.assigneeUserId && item.assigneeUserId !== previousAssignee) {
          await writeOutbox(client, tenantId, assignedEvent(item, previousAssignee));
        }
        return item;
      });
    },

    changeStatus: async (
      tenantId: string,
      workItemId: string,
      actorUserId: string,
      next: WorkItemStatus,
      note: string | undefined,
      today: string,
      completionEvidence?: WorkItemCompletionEvidence,
      reopenNotice?: WorkItemReopenNotice,
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const before = await client.query<Row>(
          `SELECT status FROM workspace_schema.work_items WHERE id = $1 FOR UPDATE`,
          [workItemId],
        );
        const current = before.rows[0];
        if (!current) throw new WorkItemNotFoundError(workItemId);

        const updated = await client.query<Row>(
          `UPDATE workspace_schema.work_items
              -- Tham số 2 ép về varchar ở MỌI chỗ dùng: Postgres suy kiểu tham
              -- số theo từng lần xuất hiện, và phép gán vào cột (varchar) cạnh
              -- phép so với chuỗi hằng (text) là lỗi 42P08.
              SET status = $2::varchar,
                  -- Mốc bắt đầu chỉ ghi lần đầu vào in_progress; mốc kết thúc
                  -- ghi khi đóng và xoá đi nếu việc được mở lại.
                  actual_start = CASE WHEN $2::varchar = 'in_progress' AND actual_start IS NULL
                                      THEN $3::date ELSE actual_start END,
                  actual_end   = CASE WHEN $2::varchar IN ('done','cancelled') THEN $3::date ELSE NULL END,
                  -- Hoàn thành là 100%; về Chưa làm là 0%; hoàn tác việc đã xong (done -> việc đang mở) thì về 0% chứ không giữ
                  -- 100% của lần hoàn thành. Việc có con được tính lại từ con ở bước cuộn tiến độ sau đó.
                  -- Chờ duyệt cũng là 100% (người làm đã xong, chờ xác nhận) và rời Chờ duyệt về Đang làm thì về 0% như hoàn
                  -- tác; tầng ứng dụng khôi phục lại số của báo cáo gần nhất nếu có (xem restoreProgress).
                  progress_percent = CASE WHEN $2::varchar IN ('done', 'review') THEN 100
                                          WHEN $2::varchar = 'todo' THEN 0
                                          WHEN $4::varchar IN ('done', 'review') AND $2::varchar <> 'cancelled' THEN 0
                                          ELSE progress_percent END,
                  -- Hoàn thành, Chờ duyệt, về Chưa làm hoặc mở lại: bỏ tiến độ nhập tay để không còn hiện con số cũ.
                  manual_progress_percent = CASE WHEN $2::varchar IN ('done', 'review', 'todo') THEN NULL
                                                 WHEN $4::varchar IN ('done', 'review') AND $2::varchar <> 'cancelled' THEN NULL
                                                 ELSE manual_progress_percent END,
                  -- Lý do vướng mắc chỉ sống cùng trạng thái Vướng mắc: vào thì ghi, rời đi thì xoá.
                  blocked_reason = CASE WHEN $2::varchar = 'blocked' THEN $5::text ELSE NULL END,
                  updated_at = now()
            WHERE id = $1
            RETURNING ${WORK_ITEM_COLUMNS}`,
          [workItemId, next, today, str(current.status), next === 'blocked' ? (note ?? null) : null],
        );
        const item = mapWorkItem(updated.rows[0] as Row);

        await client.query(
          `INSERT INTO workspace_schema.work_item_status_history
             (work_item_id, project_id, from_status, to_status, note, created_by, completion_evidence)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
          [
            item.id,
            item.projectId,
            str(current.status),
            next,
            note ?? null,
            actorUserId,
            completionEvidence ? JSON.stringify(completionEvidence) : null,
          ],
        );

        // Mở lại rồi đóng lần nữa vẫn phát lại — mỗi lần hoàn thành là một sự
        // thật nghiệp vụ riêng, bên tiêu thụ tự quyết có bỏ trùng hay không.
        if (next === 'done' && str(current.status) !== 'done') {
          await writeOutbox(client, tenantId, {
            type: 'workspace.work-item.completed',
            aggregateType: 'workspace-work-item',
            aggregateId: item.id,
            payload: {
              workItemId: item.id,
              projectId: item.projectId,
              code: item.code,
              title: item.title,
              completedBy: actorUserId,
              // Người giao việc và người thực hiện cần biết việc đã xong; người bấm hoàn thành thì không.
              recipientUserIds: [
                ...new Set(
                  [item.createdBy, item.assigneeUserId].filter(
                    (userId): userId is string => Boolean(userId),
                  ),
                ),
              ],
              actorUserId,
            },
          });
        }
        // Việc bị huỷ không còn ai phải làm: thông báo "bạn có công việc mới" của việc đó được dọn khỏi chuông (notification-worker).
        // Không có người nhận: đây là sự kiện đóng việc, không tạo thông báo mới.
        if (next === 'cancelled' && str(current.status) !== 'cancelled') {
          await writeOutbox(client, tenantId, {
            type: 'workspace.work-item.cancelled',
            aggregateType: 'workspace-work-item',
            aggregateId: item.id,
            payload: {
              workItemId: item.id,
              projectId: item.projectId,
              code: item.code,
              title: item.title,
              actorUserId,
            },
          });
        }
        const result = (await withExtras(client, [item]))[0] as WorkItem;
        // Việc đã xong bị mở lại vì có việc con vào dưới: báo người giao, người phụ trách và người cùng thực hiện để họ
        // biết việc quay về "Đang làm" và vì sao (người thao tác đọc được thông báo qua toast, nên bị bỏ ở bước giải người nhận).
        if (reopenNotice && str(current.status) === 'done' && next !== 'done' && next !== 'cancelled') {
          const recipientUserIds = [
            ...new Set(
              [result.createdBy, result.assigneeUserId, ...(result.participantUserIds ?? [])].filter(
                (userId): userId is string => Boolean(userId),
              ),
            ),
          ];
          if (recipientUserIds.length > 0) {
            await writeOutbox(client, tenantId, {
              type: 'workspace.work-item.reopened',
              aggregateType: 'workspace-work-item',
              aggregateId: result.id,
              payload: {
                workItemId: result.id,
                projectId: result.projectId,
                code: result.code,
                title: result.title,
                trigger: reopenNotice.trigger,
                reason: reopenNotice.reason,
                childCode: reopenNotice.childCode,
                childTitle: reopenNotice.childTitle,
                recipientUserIds,
                actorUserId,
              },
            });
          }
        }
        return result;
      });
    },

    updateBlockedReason: async (tenantId: string, workItemId: string, reason: string) => {
      const pool = await this.poolFor(tenantId);
      // Chỉ ghi khi việc VẪN đang Vướng mắc: có người vừa chuyển trạng thái khác thì không đè lý do lên việc đã gỡ.
      const updated = await pool.query<Row>(
        `UPDATE workspace_schema.work_items
            SET blocked_reason = $2::text, updated_at = now()
          WHERE id = $1 AND status = 'blocked'
          RETURNING ${WORK_ITEM_COLUMNS}`,
        [workItemId, reason],
      );
      const row = updated.rows[0];
      if (!row) return undefined;
      return (await withExtras(pool, [mapWorkItem(row)]))[0] as WorkItem;
    },

    reverse: async (
      tenantId: string,
      workItemId: string,
      input: {
        readonly reversedBy: string;
        readonly reversedByName?: string;
        readonly reason: string;
        readonly adjustmentRequested: boolean;
        readonly today: string;
        /** Hồ sơ gắn công việc, khi người dùng huỷ: Quy trình huỷ hiệu lực hồ sơ theo. */
        readonly instanceId?: string;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const before = await client.query<Row>(
          `SELECT status, reversed_at FROM workspace_schema.work_items WHERE id = $1 FOR UPDATE`,
          [workItemId],
        );
        const current = before.rows[0];
        if (!current) throw new WorkItemNotFoundError(workItemId);
        if (current.reversed_at) {
          const found = await client.query<Row>(
            `SELECT ${WORK_ITEM_COLUMNS} FROM workspace_schema.work_items WHERE id = $1`,
            [workItemId],
          );
          return (await withExtras(client, [mapWorkItem(found.rows[0] as Row)]))[0] as WorkItem;
        }
        const updated = await client.query<Row>(
          `UPDATE workspace_schema.work_items
              SET status = 'cancelled',
                  actual_end = COALESCE(actual_end, $2::date),
                  reversed_at = now(),
                  reversed_by = $3,
                  reversed_by_name = $4,
                  reversal_reason = $5,
                  adjustment_requested = $6,
                  blocked_reason = NULL,
                  updated_at = now()
            WHERE id = $1
            RETURNING ${WORK_ITEM_COLUMNS}`,
          [
            workItemId,
            input.today,
            input.reversedBy,
            input.reversedByName ?? null,
            input.reason,
            input.adjustmentRequested,
          ],
        );
        const item = (await withExtras(client, [mapWorkItem(updated.rows[0] as Row)]))[0] as WorkItem;
        await client.query(
          `INSERT INTO workspace_schema.work_item_status_history
             (work_item_id, project_id, from_status, to_status, note, created_by)
           VALUES ($1, $2, $3, 'cancelled', $4, $5)`,
          [item.id, item.projectId, str(current.status), `Huỷ hiệu lực: ${input.reason}`, input.reversedBy],
        );
        // Người giao, người phụ trách và người cùng làm cần biết việc đã bị huỷ hiệu lực.
        const recipientUserIds = [
          ...new Set(
            [item.createdBy, item.assigneeUserId, ...(item.participantUserIds ?? [])].filter(
              (userId): userId is string => Boolean(userId),
            ),
          ),
        ];
        const payload = {
          workItemId: item.id,
          workItemCode: item.code,
          title: item.title,
          projectId: item.projectId,
          reason: input.reason,
          createAdjustment: input.adjustmentRequested,
          reversedBy: input.reversedBy,
          reversedByName: input.reversedByName,
          recipientUserIds,
          actorUserId: input.reversedBy,
          ...(input.instanceId ? { instanceId: input.instanceId } : {}),
        };
        await writeOutbox(client, tenantId, {
          // Huỷ theo Quy trình không kèm `instanceId`: Quy trình bỏ qua, chỉ
          // còn thông báo cho người liên quan — không vòng ngược lại.
          type: WORK_ITEM_REVERSED,
          aggregateType: 'workspace-work-item',
          aggregateId: item.id,
          payload,
        });
        return item;
      });
    },

    move: async (
      tenantId: string,
      workItemId: string,
      parentId: string | null,
      sortOrder: number,
      depthDelta: number,
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const moved = await client.query<Row>(
          `UPDATE workspace_schema.work_items
              SET parent_id = $2, sort_order = $3, depth = depth + $4, updated_at = now()
            WHERE id = $1
            RETURNING ${WORK_ITEM_COLUMNS}`,
          [workItemId, parentId, sortOrder, depthDelta],
        );
        const row = moved.rows[0];
        if (!row) throw new WorkItemNotFoundError(workItemId);

        // Cả nhánh con đi theo, nên depth của chúng phải dịch cùng một lượng.
        if (depthDelta !== 0) {
          await client.query(
            `WITH RECURSIVE branch AS (
               SELECT id FROM workspace_schema.work_items WHERE parent_id = $1
               UNION ALL
               SELECT child.id
                 FROM workspace_schema.work_items child
                 JOIN branch ON child.parent_id = branch.id
             )
             UPDATE workspace_schema.work_items
                SET depth = depth + $2, updated_at = now()
              WHERE id IN (SELECT id FROM branch)`,
            [workItemId, depthDelta],
          );
        }
        return (await withExtras(client, [mapWorkItem(row)]))[0] as WorkItem;
      });
    },

    applyProgress: async (tenantId: string, updates: ReadonlyMap<string, number>) => {
      if (updates.size === 0) return;
      const pool = await this.poolFor(tenantId);
      const ids = [...updates.keys()];
      const values = ids.map((id) => updates.get(id) as number);
      // Một câu UPDATE dùng unnest thay vì N câu riêng lẻ: cây lớn có thể có
      // hàng trăm node cha cần cập nhật sau một lần đổi trạng thái.
      await pool.query(
        `UPDATE workspace_schema.work_items AS w
            SET progress_percent = v.percent, updated_at = now()
           FROM (SELECT unnest($1::uuid[]) AS id, unnest($2::int[]) AS percent) AS v
          WHERE w.id = v.id AND w.progress_percent <> v.percent`,
        [ids, values],
      );
    },

    remove: async (tenantId: string, workItemId: string, deletionLog?: WorkItemDeletionLog) => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        // Ghi vết "đã xoá" TRƯỚC khi xoá, với work_item_id = NULL để không bị
        // ON DELETE CASCADE cuốn theo — tab Hoạt động của dự án vẫn thấy.
        if (deletionLog) {
          await client.query(
            `INSERT INTO workspace_schema.work_item_status_history
               (work_item_id, project_id, from_status, to_status, note, created_by)
             VALUES (NULL, $1, $2, 'cancelled', $3, $4)`,
            [deletionLog.projectId, deletionLog.fromStatus, deletionLog.note, deletionLog.createdBy],
          );
        }
        // `adjustment_of_id` không đổ dây theo khoá ngoại: gỡ liên kết của những
        // công việc điều chỉnh trỏ vào nhánh sắp xoá, nếu không câu DELETE bị
        // chặn. Công việc con đã có `ON DELETE CASCADE` theo `parent_id`.
        await client.query(
          `WITH RECURSIVE subtree AS (
             SELECT id FROM workspace_schema.work_items WHERE id = $1
             UNION ALL
             SELECT child.id
               FROM workspace_schema.work_items child
               JOIN subtree ON child.parent_id = subtree.id
           )
           UPDATE workspace_schema.work_items
              SET adjustment_of_id = NULL, updated_at = now()
            WHERE adjustment_of_id IN (SELECT id FROM subtree)`,
          [workItemId],
        );
        const result = await client.query(
          `DELETE FROM workspace_schema.work_items WHERE id = $1`,
          [workItemId],
        );
        if (result.rowCount === 0) throw new WorkItemNotFoundError(workItemId);
      });
    },
  };

  readonly tag = {
    list: async (tenantId: string): Promise<Tag[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, name, color, is_active FROM workspace_schema.tags ORDER BY lower(name)`,
      );
      return result.rows.map(mapTag);
    },

    findByIds: async (tenantId: string, ids: readonly string[]): Promise<Tag[]> => {
      if (ids.length === 0) return [];
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, name, color, is_active FROM workspace_schema.tags WHERE id = ANY($1::uuid[])`,
        [ids],
      );
      return result.rows.map(mapTag);
    },

    create: async (tenantId: string, actorUserId: string, input: CreateTagRequest) => {
      const pool = await this.poolFor(tenantId);
      const result = await onUniqueViolation(
        () =>
          pool.query<Row>(
            `INSERT INTO workspace_schema.tags (name, color, created_by)
             VALUES ($1, $2, $3)
             RETURNING id, name, color, is_active`,
            [input.name, input.color ?? null, actorUserId],
          ),
        () => new NameConflictError(`Nhãn "${input.name}" đã có.`),
      );
      return mapTag(result.rows[0] as Row);
    },

    update: async (tenantId: string, tagId: string, input: UpdateTagRequest) => {
      const pool = await this.poolFor(tenantId);
      const { clause, values } = buildSet(
        input as Record<string, unknown>,
        { name: 'name', color: 'color', isActive: 'is_active' },
        1,
      );
      if (!clause) {
        const current = await pool.query<Row>(
          `SELECT id, name, color, is_active FROM workspace_schema.tags WHERE id = $1`,
          [tagId],
        );
        return current.rows[0] ? mapTag(current.rows[0]) : undefined;
      }
      const result = await onUniqueViolation(
        () =>
          pool.query<Row>(
            `UPDATE workspace_schema.tags SET ${clause}, updated_at = now()
              WHERE id = $${values.length + 1}
              RETURNING id, name, color, is_active`,
            [...values, tagId],
          ),
        () => new NameConflictError(`Nhãn "${String(input.name)}" đã có.`),
      );
      return result.rows[0] ? mapTag(result.rows[0]) : undefined;
    },
    remove: async (tenantId: string, tagId: string): Promise<boolean> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query(`DELETE FROM workspace_schema.tags WHERE id = $1`, [tagId]);
      return (result.rowCount ?? 0) > 0;
    },
  };

  readonly savedFilter = {
    /** Mẫu lọc của chính người gọi, cộng mẫu được chia sẻ trong dự án đang xem. */
    list: async (
      tenantId: string,
      userId: string,
      viewKey: SavedFilterView,
      projectId?: string,
    ): Promise<SavedFilter[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${SAVED_FILTER_COLUMNS} FROM workspace_schema.saved_filters
          WHERE view_key = $2
            AND (owner_user_id = $1
                 OR (is_shared AND $3::uuid IS NOT NULL AND project_id = $3::uuid))
            AND ($3::uuid IS NULL OR project_id IS NULL OR project_id = $3::uuid)
          ORDER BY lower(name)`,
        [userId, viewKey, projectId ?? null],
      );
      return result.rows.map(mapSavedFilter);
    },

    findById: async (tenantId: string, filterId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${SAVED_FILTER_COLUMNS} FROM workspace_schema.saved_filters WHERE id = $1`,
        [filterId],
      );
      return result.rows[0] ? mapSavedFilter(result.rows[0]) : undefined;
    },

    create: async (tenantId: string, actorUserId: string, input: CreateSavedFilterRequest) => {
      const pool = await this.poolFor(tenantId);
      // Lưu lại đúng tên cũ thì ghi đè: người dùng bấm "Lưu" lần hai để cập
      // nhật mẫu, không phải đi xoá rồi tạo lại.
      const result = await pool.query<Row>(
        `INSERT INTO workspace_schema.saved_filters
           (owner_user_id, view_key, name, filter_json, is_shared, project_id, created_by)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $1)
         ON CONFLICT (owner_user_id, view_key, name) DO UPDATE
           SET filter_json = EXCLUDED.filter_json, is_shared = EXCLUDED.is_shared,
               project_id = EXCLUDED.project_id, updated_at = now()
         RETURNING ${SAVED_FILTER_COLUMNS}`,
        [
          actorUserId,
          input.viewKey,
          input.name,
          JSON.stringify(input.filter ?? {}),
          Boolean(input.isShared),
          input.projectId ?? null,
        ],
      );
      return mapSavedFilter(result.rows[0] as Row);
    },

    remove: async (tenantId: string, filterId: string) => {
      const pool = await this.poolFor(tenantId);
      await pool.query(`DELETE FROM workspace_schema.saved_filters WHERE id = $1`, [filterId]);
    },
  };

  readonly dependency = {
    listByProject: async (tenantId: string, projectId: string): Promise<WorkItemDependency[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, project_id, predecessor_id, successor_id, dependency_type, lag_days, created_at
           FROM workspace_schema.work_item_dependencies WHERE project_id = $1`,
        [projectId],
      );
      return result.rows.map(mapDependency);
    },

    listBySuccessor: async (tenantId: string, successorId: string): Promise<WorkItemDependency[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, project_id, predecessor_id, successor_id, dependency_type, lag_days, created_at
           FROM workspace_schema.work_item_dependencies WHERE successor_id = $1`,
        [successorId],
      );
      return result.rows.map(mapDependency);
    },

    add: async (
      tenantId: string,
      actorUserId: string,
      input: {
        projectId: string;
        predecessorId: string;
        successorId: string;
        dependencyType: DependencyType;
        lagDays: number;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `INSERT INTO workspace_schema.work_item_dependencies
           (project_id, predecessor_id, successor_id, dependency_type, lag_days, created_by)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, project_id, predecessor_id, successor_id, dependency_type, lag_days, created_at`,
        [
          input.projectId,
          input.predecessorId,
          input.successorId,
          input.dependencyType,
          input.lagDays,
          actorUserId,
        ],
      );
      return mapDependency(result.rows[0] as Row);
    },

    remove: async (tenantId: string, dependencyId: string) => {
      const pool = await this.poolFor(tenantId);
      await pool.query(`DELETE FROM workspace_schema.work_item_dependencies WHERE id = $1`, [
        dependencyId,
      ]);
    },
  };


  readonly calendar = {
    listCandidates: async (
      tenantId: string,
      options: {
        from: Date;
        to: Date;
        projectId?: string;
        userId?: string;
      },
    ): Promise<CalendarEvent[]> => {
      const pool = await this.poolFor(tenantId);
      const values: unknown[] = [options.from, options.to];
      const where: string[] = [
        `e.status = 'scheduled'`,
        notInDeletedProject('e.project_id'),
        // Sự kiện đơn lẻ giao khoảng, HOẶC bất kỳ chuỗi nào chưa kết thúc
        // trước khoảng. Không lọc chặt hơn được: một chuỗi bắt đầu từ năm
        // ngoái vẫn có buổi rơi vào tuần này, và chỉ tầng domain mới biết.
        `(
           (e.recurrence_rule IS NULL AND e.start_at <= $2 AND e.end_at >= $1)
           OR (e.recurrence_rule IS NOT NULL
               AND e.start_at <= $2
               AND (e.recurrence_until IS NULL OR e.recurrence_until >= $1))
         )`,
      ];

      if (options.projectId) {
        values.push(options.projectId);
        where.push(`e.project_id = $${values.length}`);
      }
      if (options.userId) {
        values.push(options.userId);
        where.push(`(e.organizer_user_id = $${values.length}
                     OR EXISTS (SELECT 1 FROM workspace_schema.calendar_event_participants p
                                 WHERE p.event_id = e.id AND p.user_id = $${values.length}))`);
      }

      const result = await pool.query<Row>(
        `SELECT ${EVENT_COLUMNS} FROM workspace_schema.calendar_events e
          WHERE ${where.join(' AND ')}
          ORDER BY e.start_at`,
        values,
      );
      return result.rows.map(mapEvent);
    },

    findEvent: async (tenantId: string, eventId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${EVENT_COLUMNS} FROM workspace_schema.calendar_events
          WHERE id = $1 AND ${notInDeletedProject('calendar_events.project_id')}`,
        [eventId],
      );
      const row = result.rows[0];
      return row ? mapEvent(row) : undefined;
    },

    listExceptions: async (
      tenantId: string,
      seriesIds: readonly string[],
    ): Promise<EventException[]> => {
      if (seriesIds.length === 0) return [];
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, series_id, occurrence_date, exception_type, replacement_event_id
           FROM workspace_schema.calendar_event_exceptions
          WHERE series_id = ANY($1::uuid[])`,
        [seriesIds],
      );
      return result.rows.map(mapException);
    },

    createEvent: async (
      tenantId: string,
      actorUserId: string,
      input: EventWriteModel,
      participantUserIds: readonly string[],
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const created = await client.query<Row>(
          `INSERT INTO workspace_schema.calendar_events
             (series_id, project_id, work_item_id, title, description, location, event_type,
              start_at, end_at, all_day, timezone, recurrence_rule, recurrence_until,
              recurrence_count, organizer_user_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)
           RETURNING ${EVENT_COLUMNS}`,
          [
            input.seriesId ?? null,
            input.projectId ?? null,
            input.workItemId ?? null,
            input.title,
            input.description ?? null,
            input.location ?? null,
            input.eventType,
            input.startAt,
            input.endAt,
            input.allDay,
            input.timezone,
            input.recurrenceRule ?? null,
            input.recurrenceUntil ?? null,
            input.recurrenceCount ?? null,
            actorUserId,
          ],
        );
        const event = mapEvent(created.rows[0] as Row);

        // Chuỗi lặp cần `series_id` trỏ về chính nó, để buổi tách ra làm
        // ngoại lệ sau này có chỗ bám. Đặt sau INSERT vì id do CSDL sinh.
        if (input.recurrenceRule && !input.seriesId) {
          await client.query(
            `UPDATE workspace_schema.calendar_events SET series_id = id WHERE id = $1`,
            [event.id],
          );
        }

        await replaceParticipants(client, event.id, event.organizerUserId, participantUserIds, actorUserId);

        const participants = await readParticipants(client, event.id);
        await writeOutbox(client, tenantId, {
          type: 'workspace.calendar-event.scheduled',
          aggregateType: 'workspace-calendar-event',
          aggregateId: event.id,
          payload: {
            eventId: event.id,
            projectId: event.projectId,
            title: event.title,
            startAt: event.startAt,
            endAt: event.endAt,
            recurring: Boolean(event.recurrenceRule),
            organizerUserId: event.organizerUserId,
            participantUserIds: participants.map((participant) => participant.userId),
          },
        });

        return {
          event: input.recurrenceRule && !input.seriesId ? { ...event, seriesId: event.id } : event,
          participants: await readParticipants(client, event.id),
        };
      });
    },

    updateEvent: async (
      tenantId: string,
      actorUserId: string,
      eventId: string,
      input: Partial<EventWriteModel>,
      participantUserIds: readonly string[] | undefined,
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const { clause, values } = buildSet(
          input as Record<string, unknown>,
          {
            title: 'title',
            description: 'description',
            location: 'location',
            eventType: 'event_type',
            startAt: 'start_at',
            endAt: 'end_at',
            allDay: 'all_day',
            timezone: 'timezone',
            recurrenceRule: 'recurrence_rule',
            recurrenceUntil: 'recurrence_until',
            recurrenceCount: 'recurrence_count',
          },
          1,
        );

        const updated = clause
          ? await client.query<Row>(
              `UPDATE workspace_schema.calendar_events
                  SET ${clause}, updated_at = now()
                WHERE id = $${values.length + 1}
                RETURNING ${EVENT_COLUMNS}`,
              [...values, eventId],
            )
          : await client.query<Row>(
              `SELECT ${EVENT_COLUMNS} FROM workspace_schema.calendar_events WHERE id = $1`,
              [eventId],
            );

        const row = updated.rows[0];
        if (!row) throw new EventNotFoundError(eventId);
        const event = mapEvent(row);

        if (participantUserIds) {
          await replaceParticipants(client, event.id, event.organizerUserId, participantUserIds, actorUserId);
        }

        return {
          event,
          participants: await readParticipants(client, event.id),
        };
      });
    },

    cancelEvent: async (tenantId: string, eventId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `UPDATE workspace_schema.calendar_events
            SET status = 'cancelled', updated_at = now()
          WHERE id = $1
          RETURNING ${EVENT_COLUMNS}`,
        [eventId],
      );
      const row = result.rows[0];
      if (!row) throw new EventNotFoundError(eventId);
      return mapEvent(row);
    },

    listParticipants: async (tenantId: string, eventId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, event_id, user_id, response_status, is_organizer, responded_at
           FROM workspace_schema.calendar_event_participants
          WHERE event_id = $1
          ORDER BY is_organizer DESC, created_at`,
        [eventId],
      );
      return result.rows.map(mapParticipant);
    },

    respond: async (
      tenantId: string,
      eventId: string,
      userId: string,
      response: ParticipantResponse,
    ) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `UPDATE workspace_schema.calendar_event_participants
            SET response_status = $3, responded_at = now(), updated_at = now()
          WHERE event_id = $1 AND user_id = $2
          RETURNING id, event_id, user_id, response_status, is_organizer, responded_at`,
        [eventId, userId, response],
      );
      const row = result.rows[0];
      if (!row) throw new EventNotFoundError(eventId);
      return mapParticipant(row);
    },

    busySlots: async (
      tenantId: string,
      userIds: readonly string[],
      from: Date,
      to: Date,
      excludeEventId?: string,
    ): Promise<ParticipantBusySlot[]> => {
      if (userIds.length === 0) return [];
      const pool = await this.poolFor(tenantId);
      // Người đã từ chối lời mời thì không tính là bận.
      const result = await pool.query<Row>(
        `SELECT p.user_id, e.id AS event_id, e.start_at, e.end_at
           FROM workspace_schema.calendar_event_participants p
           JOIN workspace_schema.calendar_events e ON e.id = p.event_id
          WHERE p.user_id = ANY($1::uuid[])
            AND p.response_status <> 'declined'
            AND e.status = 'scheduled'
            AND ${notInDeletedProject('e.project_id')}
            AND e.start_at <= $3 AND e.end_at >= $2
            AND ($4::uuid IS NULL OR e.id <> $4)`,
        [userIds, from, to, excludeEventId ?? null],
      );
      return result.rows.map((row) => ({
        userId: str(row.user_id),
        eventId: str(row.event_id),
        startAt: iso(row.start_at),
        endAt: iso(row.end_at),
      }));
    },

    addException: async (
      tenantId: string,
      actorUserId: string,
      input: {
        seriesId: string;
        occurrenceDate: string;
        exceptionType: 'cancelled' | 'moved';
        replacementEventId?: string;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `INSERT INTO workspace_schema.calendar_event_exceptions
           (series_id, occurrence_date, exception_type, replacement_event_id, created_by)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (series_id, occurrence_date)
         DO UPDATE SET exception_type = EXCLUDED.exception_type,
                       replacement_event_id = EXCLUDED.replacement_event_id,
                       updated_at = now()
         RETURNING id, series_id, occurrence_date, exception_type, replacement_event_id`,
        [
          input.seriesId,
          input.occurrenceDate,
          input.exceptionType,
          input.replacementEventId ?? null,
          actorUserId,
        ],
      );
      return mapException(result.rows[0] as Row);
    },
  };


  readonly document = {
    listFolders: async (tenantId: string, projectId?: string): Promise<DocumentFolder[]> => {
      const pool = await this.poolFor(tenantId);
      // `projectId` rỗng: trả cả thư mục cấp đơn vị lẫn thư mục dự án, dùng
      // cho trang Tài liệu chung. Có `projectId`: thư mục của dự án đó cộng
      // thư mục cấp đơn vị, vì cấp đơn vị dùng chung cho mọi dự án.
      const result = await pool.query<Row>(
        `SELECT ${FOLDER_COLUMNS} FROM workspace_schema.document_folders
          WHERE is_active
            AND ${notInDeletedProject('document_folders.project_id')}
            AND ($1::uuid IS NULL OR project_id = $1 OR project_id IS NULL)
          ORDER BY depth, name`,
        [projectId ?? null],
      );
      return result.rows.map(mapFolder);
    },

    findFolder: async (tenantId: string, folderId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${FOLDER_COLUMNS} FROM workspace_schema.document_folders
          WHERE id = $1 AND ${notInDeletedProject('document_folders.project_id')}`,
        [folderId],
      );
      const row = result.rows[0];
      return row ? mapFolder(row) : undefined;
    },

    updateFolder: async (
      tenantId: string,
      folderId: string,
      input: { name: string; parentId: string | null; depthDelta: number },
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        if (input.depthDelta !== 0) {
          // `depth` lưu sẵn trên từng dòng, nên cả nhánh con cháu dịch theo.
          await client.query(
            `WITH RECURSIVE branch AS (
               SELECT id FROM workspace_schema.document_folders WHERE id = $1
               UNION ALL
               SELECT f.id FROM workspace_schema.document_folders f
                 JOIN branch b ON f.parent_id = b.id
             )
             UPDATE workspace_schema.document_folders
                SET depth = depth + $2, updated_at = now()
              WHERE id IN (SELECT id FROM branch)`,
            [folderId, input.depthDelta],
          );
        }
        const result = await onUniqueViolation(
          () =>
            client.query<Row>(
              `UPDATE workspace_schema.document_folders
                  SET name = $2, parent_id = $3, updated_at = now()
                WHERE id = $1
                RETURNING ${FOLDER_COLUMNS}`,
              [folderId, input.name, input.parentId],
            ),
          () => new NameConflictError(`Đã có thư mục "${input.name}" ở cùng cấp.`),
        );
        const row = result.rows[0];
        if (!row) throw new FolderNotFoundError(folderId);
        return mapFolder(row);
      });
    },

    deactivateFolder: async (tenantId: string, folderId: string) => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        await client.query(
          `UPDATE workspace_schema.document_folders SET is_active = false WHERE id = $1`,
          [folderId],
        );
        await client.query(
          `DELETE FROM workspace_schema.document_folder_refs WHERE folder_id = $1`,
          [folderId],
        );
      });
    },

    countActiveDocuments: async (tenantId: string, folderId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM workspace_schema.documents
          WHERE folder_id = $1 AND status = 'active'`,
        [folderId],
      );
      return Number(result.rows[0]?.count ?? '0');
    },

    hiddenTaskFolderIds: async (tenantId: string, viewerUserId: string) => {
      const pool = await this.poolFor(tenantId);
      // Có tài liệu, và không tài liệu nào người xem được thấy (tài liệu không gắn việc thì ai cũng thấy).
      const result = await pool.query<{ id: string }>(
        `SELECT f.id FROM workspace_schema.document_folders f
          WHERE f.project_id IS NULL AND f.is_active
            AND EXISTS (SELECT 1 FROM workspace_schema.documents d WHERE d.folder_id = f.id)
            AND NOT EXISTS (SELECT 1 FROM workspace_schema.documents d
                             WHERE d.folder_id = f.id AND ${taskDocumentVisibleSql('d', '$1::uuid')})`,
        [viewerUserId],
      );
      return result.rows.map((row) => str(row.id));
    },

    createFolder: async (
      tenantId: string,
      actorUserId: string,
      input: {
        projectId?: string | null;
        parentId?: string | null;
        name: string;
        depth: number;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      const result = await onUniqueViolation(
        () =>
          pool.query<Row>(
            `INSERT INTO workspace_schema.document_folders
               (project_id, parent_id, name, depth, created_by)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING ${FOLDER_COLUMNS}`,
            [input.projectId ?? null, input.parentId ?? null, input.name, input.depth, actorUserId],
          ),
        () => new NameConflictError(`Đã có thư mục "${input.name}" ở cùng cấp.`),
      );
      return mapFolder(result.rows[0] as Row);
    },

    listVisibleFolders: async (
      tenantId: string,
      scope: DocumentScope,
      projectId?: string,
    ): Promise<DocumentFolder[]> => {
      const pool = await this.poolFor(tenantId);
      const values: unknown[] = [];
      const visible = documentScopeSql(scope, (value) => {
        values.push(value);
        return `$${values.length}::uuid`;
      });
      let where = `${visible.folder('f')} AND ${visible.container('f')}`;
      if (projectId) {
        values.push(projectId);
        const p = `$${values.length}::uuid`;
        // Thư mục của dự án, tổ tiên cấp đơn vị của chúng, và các thư mục gốc cấp đơn vị (chỗ chọn kho gốc khi tải lên).
        where += ` AND (f.project_id = ${p}
                    OR (f.project_id IS NULL AND (f.parent_id IS NULL
                         OR f.id IN (WITH RECURSIVE up AS (
                                       SELECT pf.parent_id AS id FROM workspace_schema.document_folders pf
                                        WHERE pf.project_id = ${p} AND pf.is_active
                                       UNION
                                       SELECT g.parent_id FROM workspace_schema.document_folders g JOIN up ON g.id = up.id)
                                     SELECT id FROM up WHERE id IS NOT NULL))))`;
      }
      const result = await readQuery<Row>(pool, 
        `${withSql(visible.ctes)}
         SELECT ${qualified(FOLDER_COLUMNS, 'f')}, p.code AS project_code, p.name AS project_name
           FROM workspace_schema.document_folders f
           LEFT JOIN workspace_schema.projects p ON p.id = f.project_id
          WHERE ${where}
          ORDER BY f.depth, f.name`,
        values,
      );
      return result.rows.map(mapFolder);
    },

    findVisibleFolder: async (tenantId: string, scope: DocumentScope, folderId: string) => {
      const pool = await this.poolFor(tenantId);
      const values: unknown[] = [folderId];
      const visible = documentScopeSql(scope, (value) => {
        values.push(value);
        return `$${values.length}::uuid`;
      });
      const result = await readQuery<Row>(pool, 
        `${withSql(visible.ctes)}
         SELECT ${qualified(FOLDER_COLUMNS, 'f')}, p.code AS project_code, p.name AS project_name
           FROM workspace_schema.document_folders f
           LEFT JOIN workspace_schema.projects p ON p.id = f.project_id
          WHERE f.id = $1 AND ${visible.folder('f')} AND ${visible.container('f')}`,
        values,
      );
      const row = result.rows[0];
      return row ? mapFolder(row) : undefined;
    },

    listFolderNodes: async (tenantId: string, scope: DocumentScope, query: FolderNodeQuery) => {
      const pool = await this.poolFor(tenantId);
      const search = likePattern(query.search);
      const offset = Math.max(0, Math.trunc(query.offset));
      const limit = Math.max(1, Math.trunc(query.limit));

      // --- Thư mục thật (con của một thư mục, thư mục cấp dự án của một dự án, hoặc gốc kho đơn vị).
      const folderPage = async (
        mode: 'children' | 'tops' | 'roots',
        skip: number,
        take: number,
        countOnly = false,
      ): Promise<{ rows: Row[]; total: number }> => {
        const values: unknown[] = [];
        const bind = (value: unknown, cast = '') => {
          values.push(value);
          return `$${values.length}${cast}`;
        };
        const visible = documentScopeSql(scope, (value) => bind(value, '::uuid'));
        let where = visible.folder('f');
        if (mode === 'children') where += ` AND f.parent_id = ${bind(query.parentId, '::uuid')}`;
        else if (mode === 'tops') where += ` AND f.project_id = ${bind(query.projectId, '::uuid')} AND ${PROJECT_LEVEL_SQL('f')}`;
        else where += ` AND f.parent_id IS NULL AND f.project_id IS NULL`;
        if (search) where += ` AND f.name ILIKE ${bind(search)}`;
        // Thư mục cấp đơn vị chỉ còn con bị ẩn thì ẩn luôn (không lộ tên "GV…" qua cha); cha rỗng thật vẫn hiện.
        if (!scope.allTaskDocuments) where += ` AND ${visible.container('f')}`;
        const head = `${withSql(visible.ctes)}`;
        const totalResult = await readQuery<{ count: string }>(pool, 
          `${head} SELECT count(*)::text AS count FROM workspace_schema.document_folders f WHERE ${where}`,
          values,
        );
        const total = Number(totalResult.rows[0]?.count ?? '0');
        if (countOnly || take <= 0 || skip >= total) return { rows: [], total };
        const skipParam = bind(skip);
        const takeParam = bind(take);
        const rows = await readQuery<Row>(pool, 
          `${head}
           SELECT ${qualified(FOLDER_COLUMNS, 'f')}, p.code AS project_code, p.name AS project_name
             FROM workspace_schema.document_folders f
             LEFT JOIN workspace_schema.projects p ON p.id = f.project_id
            WHERE ${where}
            ORDER BY f.name, f.id
           OFFSET ${skipParam} LIMIT ${takeParam}`,
          values,
        );
        return { rows: rows.rows, total };
      };

      // --- Nhóm dự án (chỉ ở gốc): mỗi dự án có thư mục cấp dự án người xem được thấy.
      const projectGroups = async (skip: number, take: number, countOnly = false) => {
        const values: unknown[] = [];
        const bind = (value: unknown, cast = '') => {
          values.push(value);
          return `$${values.length}${cast}`;
        };
        const visible = documentScopeSql(scope, (value) => bind(value, '::uuid'));
        let filter = '';
        if (search) {
          const pattern = bind(search);
          filter = `WHERE p.code ILIKE ${pattern} OR p.name ILIKE ${pattern} OR (p.code || ' · ' || p.name) ILIKE ${pattern}`;
        }
        const groups = `${withSql([
          ...visible.ctes,
          `groups AS MATERIALIZED (
             SELECT f.project_id, count(*) AS tops, (array_agg(f.id ORDER BY f.name))[1] AS first_id
               FROM workspace_schema.document_folders f
              WHERE f.project_id IS NOT NULL AND ${PROJECT_LEVEL_SQL('f')} AND ${visible.folder('f')}
              GROUP BY f.project_id)`,
        ])}`;
        const from = `FROM groups g JOIN workspace_schema.projects p ON p.id = g.project_id ${filter}`;
        const totalResult = await readQuery<{ count: string }>(pool, 
          `${groups} SELECT count(*)::text AS count ${from}`,
          values,
        );
        const total = Number(totalResult.rows[0]?.count ?? '0');
        if (countOnly || take <= 0 || skip >= total) return { rows: [] as Row[], total };
        const skipParam = bind(skip);
        const takeParam = bind(take);
        const rows = await readQuery<Row>(pool, 
          `${groups}
           SELECT g.project_id, g.tops, g.first_id, p.code AS project_code, p.name AS project_name
             ${from}
            ORDER BY p.code, p.id
           OFFSET ${skipParam} LIMIT ${takeParam}`,
          values,
        );
        return { rows: rows.rows, total };
      };

      let folderRows: Row[] = [];
      let groupRows: Row[] = [];
      let total = 0;
      if (query.parentId) {
        const result = await folderPage('children', offset, limit);
        folderRows = result.rows;
        total = result.total;
      } else if (query.projectId) {
        const result = await folderPage('tops', offset, limit);
        folderRows = result.rows;
        total = result.total;
      } else {
        // Gốc: thư mục gốc kho đơn vị trước, rồi các nhóm dự án; trang cắt trên dãy ghép.
        const sharedCount = (await folderPage('roots', 0, 0, true)).total;
        const shared = await folderPage('roots', Math.min(offset, sharedCount), Math.max(0, Math.min(limit, sharedCount - offset)));
        folderRows = shared.rows;
        const groupSkip = Math.max(0, offset - sharedCount);
        const groupTake = limit - folderRows.length;
        const groups = await projectGroups(groupSkip, groupTake);
        groupRows = groups.rows;
        total = sharedCount + groups.total;
      }

      // --- Đếm gộp cho cả trang: một truy vấn số thư mục con, một truy vấn số tài liệu (không đếm từng nút).
      const folderIds = folderRows.map((row) => str(row.id));
      const projectIds = groupRows.map((row) => str(row.project_id));
      const [childCounts, docCounts, projectDocCounts] = await Promise.all([
        folderIds.length === 0
          ? new Map<string, number>()
          : (async () => {
              const values: unknown[] = [folderIds];
              const visible = documentScopeSql(scope, (value) => {
                values.push(value);
                return `$${values.length}::uuid`;
              });
              const result = await readQuery<Row>(pool, 
                `${withSql(visible.ctes)}
                 SELECT c.parent_id, count(*)::int AS n FROM workspace_schema.document_folders c
                  WHERE c.parent_id = ANY($1::uuid[]) AND ${visible.folder('c')}
                  GROUP BY c.parent_id`,
                values,
              );
              return new Map(result.rows.map((row) => [str(row.parent_id), num(row.n)]));
            })(),
        folderIds.length === 0
          ? new Map<string, number>()
          : (async () => {
              const values: unknown[] = [folderIds];
              const visible = documentScopeSql(scope, (value) => {
                values.push(value);
                return `$${values.length}::uuid`;
              });
              const result = await readQuery<Row>(pool, 
                `${withSql(visible.ctes)}
                 SELECT x.folder_id, count(*)::int AS n FROM (
                   SELECT d.id, d.folder_id FROM workspace_schema.documents d
                    WHERE d.folder_id = ANY($1::uuid[]) AND d.status = 'active' AND ${visible.document('d')}
                   UNION ALL
                   SELECT d.id, r.folder_id FROM workspace_schema.document_folder_refs r
                     JOIN workspace_schema.documents d ON d.id = r.document_id
                    WHERE r.folder_id = ANY($1::uuid[]) AND d.status = 'active' AND ${visible.document('d')}
                 ) x GROUP BY x.folder_id`,
                values,
              );
              return new Map(result.rows.map((row) => [str(row.folder_id), num(row.n)]));
            })(),
        projectIds.length === 0
          ? new Map<string, number>()
          : (async () => {
              const result = await readQuery<Row>(pool, 
                `SELECT d.project_id, count(*)::int AS n FROM workspace_schema.documents d
                  WHERE d.project_id = ANY($1::uuid[]) AND d.status = 'active'
                  GROUP BY d.project_id`,
                [projectIds],
              );
              return new Map(result.rows.map((row) => [str(row.project_id), num(row.n)]));
            })(),
      ]);

      const folders: DocumentFolderNode[] = folderRows.map((row) => {
        const folder = mapFolder(row);
        return {
          kind: 'folder',
          id: folder.id,
          name: folder.name,
          projectId: folder.projectId,
          projectCode: folder.projectCode,
          projectName: folder.projectName,
          parentId: folder.parentId,
          depth: folder.depth,
          childCount: childCounts.get(folder.id) ?? 0,
          documentCount: docCounts.get(folder.id) ?? 0,
        };
      });
      const groups: DocumentFolderNode[] = groupRows.map((row) => {
        const tops = num(row.tops);
        const code = str(row.project_code);
        const name = str(row.project_name);
        return {
          kind: 'project',
          id: str(row.project_id),
          name: `${code} · ${name}`,
          projectId: str(row.project_id),
          projectCode: code,
          projectName: name,
          depth: 0,
          childCount: tops,
          documentCount: projectDocCounts.get(str(row.project_id)) ?? 0,
          onlyFolderId: tops === 1 ? str(row.first_id) : undefined,
        };
      });
      return { items: [...folders, ...groups], total };
    },

    searchFolders: async (
      tenantId: string,
      scope: DocumentScope,
      query: {
        search?: string;
        projectId?: string;
        sharedOnly?: boolean;
        maxDepth?: number;
        excludeBranchOf?: string;
        limit: number;
      },
    ): Promise<DocumentFolder[]> => {
      const pool = await this.poolFor(tenantId);
      const values: unknown[] = [];
      const bind = (value: unknown, cast = '') => {
        values.push(value);
        return `$${values.length}${cast}`;
      };
      const visible = documentScopeSql(scope, (value) => bind(value, '::uuid'));
      let where = `${visible.folder('f')} AND ${visible.container('f')}`;
      const search = likePattern(query.search);
      if (search) {
        const pattern = bind(search);
        where += ` AND (f.name ILIKE ${pattern} OR p.code ILIKE ${pattern} OR p.name ILIKE ${pattern})`;
      }
      if (query.sharedOnly) where += ` AND f.project_id IS NULL`;
      if (query.projectId) {
        const p = bind(query.projectId, '::uuid');
        where += ` AND (f.project_id = ${p} OR f.project_id IS NULL)`;
      }
      if (query.maxDepth !== undefined) where += ` AND f.depth <= ${bind(query.maxDepth)}`;
      if (query.excludeBranchOf) {
        where += ` AND f.id NOT IN (WITH RECURSIVE branch AS (
                      SELECT id FROM workspace_schema.document_folders WHERE id = ${bind(query.excludeBranchOf, '::uuid')}
                      UNION SELECT c.id FROM workspace_schema.document_folders c JOIN branch b ON c.parent_id = b.id)
                    SELECT id FROM branch)`;
      }
      const result = await readQuery<Row>(pool, 
        `${withSql(visible.ctes)}
         SELECT ${qualified(FOLDER_COLUMNS, 'f')}, p.code AS project_code, p.name AS project_name
           FROM workspace_schema.document_folders f
           LEFT JOIN workspace_schema.projects p ON p.id = f.project_id
          WHERE ${where}
          ORDER BY f.depth, f.name, f.id
          LIMIT ${bind(Math.max(1, Math.trunc(query.limit)))}`,
        values,
      );
      return result.rows.map(mapFolder);
    },

    folderChains: async (tenantId: string, folderIds: readonly string[]) => {
      const chains = new Map<string, DocumentFolder[]>();
      if (folderIds.length === 0) return chains;
      const pool = await this.poolFor(tenantId);
      // Đi ngược lên từ mọi thư mục cần tìm: cây tối đa 5 cấp nên tập tổ tiên rất nhỏ.
      const result = await readQuery<Row>(pool, 
        `WITH RECURSIVE up AS (
           SELECT ${qualified(FOLDER_COLUMNS, 'f')} FROM workspace_schema.document_folders f WHERE f.id = ANY($1::uuid[])
           UNION
           SELECT ${qualified(FOLDER_COLUMNS, 'g')} FROM workspace_schema.document_folders g JOIN up ON g.id = up.parent_id
         )
         SELECT up.*, p.code AS project_code, p.name AS project_name
           FROM up LEFT JOIN workspace_schema.projects p ON p.id = up.project_id`,
        [folderIds],
      );
      const byId = new Map(result.rows.map((row) => [str(row.id), mapFolder(row)]));
      for (const id of folderIds) {
        const chain: DocumentFolder[] = [];
        const seen = new Set<string>();
        for (let cursor = byId.get(id); cursor && !seen.has(cursor.id); cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined) {
          seen.add(cursor.id);
          chain.unshift(cursor);
        }
        chains.set(id, chain);
      }
      return chains;
    },

    list: async (tenantId: string, options: DocumentListQuery): Promise<DocumentSummary[]> => {
      return (await documentPage(this.poolFor(tenantId), options)).items;
    },

    listPage: async (
      tenantId: string,
      options: DocumentListQuery,
      page: { offset: number; limit: number },
    ) => documentPage(this.poolFor(tenantId), options, page),

    findById: async (tenantId: string, documentId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${DOCUMENT_COLUMNS} FROM workspace_schema.documents
          WHERE id = $1 AND ${notInDeletedProject('documents.project_id')}`,
        [documentId],
      );
      const row = result.rows[0];
      return row ? mapDocument(row) : undefined;
    },

    listVersions: async (tenantId: string, documentId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${VERSION_COLUMNS} FROM workspace_schema.document_versions
          WHERE document_id = $1
          ORDER BY version_no DESC`,
        [documentId],
      );
      return result.rows.map(mapVersion);
    },

    findVersion: async (tenantId: string, versionId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${VERSION_COLUMNS} FROM workspace_schema.document_versions WHERE id = $1`,
        [versionId],
      );
      const row = result.rows[0];
      return row ? mapVersion(row) : undefined;
    },

    storageKeyOf: async (tenantId: string, versionId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<{ storage_key: string }>(
        `SELECT storage_key FROM workspace_schema.document_versions WHERE id = $1`,
        [versionId],
      );
      return result.rows[0]?.storage_key;
    },

    completeVersion: async (tenantId: string, versionId: string, sizeBytes: number) => {
      const pool = await this.poolFor(tenantId);
      // `size_bytes IS NULL` làm lệnh này lặp lại được: bấm lại sau khi mạng
      // chập chờn không ghi đè con số đã có.
      await pool.query(
        `UPDATE workspace_schema.document_versions
            SET size_bytes = $2
          WHERE id = $1 AND size_bytes IS NULL`,
        [versionId, sizeBytes],
      );
      const result = await pool.query<Row>(
        `SELECT ${VERSION_COLUMNS} FROM workspace_schema.document_versions WHERE id = $1`,
        [versionId],
      );
      const row = result.rows[0];
      return row ? mapVersion(row) : undefined;
    },

    create: async (
      tenantId: string,
      actorUserId: string,
      input: {
        folderId: string;
        projectId?: string | null;
        name: string;
        description?: string | null;
        storageKey: string;
        fileName: string;
        contentType: string;
        sizeBytes?: number | null;
        changeNote?: string | null;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const created = await onUniqueViolation(
          () =>
            client.query<Row>(
              `INSERT INTO workspace_schema.documents
                 (folder_id, project_id, name, description, created_by)
               VALUES ($1, $2, $3, $4, $5)
               RETURNING ${DOCUMENT_COLUMNS}`,
              [
                input.folderId,
                input.projectId ?? null,
                input.name,
                input.description ?? null,
                actorUserId,
              ],
            ),
          () => new NameConflictError(`Thư mục này đã có tài liệu tên "${input.name}".`),
        );
        const document = mapDocument(created.rows[0] as Row);

        const version = await client.query<Row>(
          `INSERT INTO workspace_schema.document_versions
             (document_id, version_no, storage_key, file_name, content_type, size_bytes,
              change_note, uploaded_by)
           VALUES ($1, 1, $2, $3, $4, $5, $6, $7)
           RETURNING ${VERSION_COLUMNS}`,
          [
            document.id,
            input.storageKey,
            input.fileName,
            input.contentType,
            input.sizeBytes ?? null,
            input.changeNote ?? null,
            actorUserId,
          ],
        );
        const first = mapVersion(version.rows[0] as Row);

        // Khoá ngoại `current_version_id` là DEFERRABLE INITIALLY DEFERRED,
        // nên gán được ngay ở đây dù nó vừa mới tồn tại trong transaction.
        await client.query(
          `UPDATE workspace_schema.documents SET current_version_id = $2 WHERE id = $1`,
          [document.id, first.id],
        );

        // Tài liệu phát hành chỉ ghi vào kho lưu trữ của dự án: không phát sự kiện, không có thông báo cho ai.
        return { document: { ...document, currentVersionId: first.id }, version: first };
      });
    },

    addVersion: async (
      tenantId: string,
      actorUserId: string,
      input: {
        documentId: string;
        versionNo: number;
        storageKey: string;
        fileName: string;
        contentType: string;
        sizeBytes?: number | null;
        changeNote: string;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const created = await client.query<Row>(
          `INSERT INTO workspace_schema.document_versions
             (document_id, version_no, storage_key, file_name, content_type, size_bytes,
              change_note, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING ${VERSION_COLUMNS}`,
          [
            input.documentId,
            input.versionNo,
            input.storageKey,
            input.fileName,
            input.contentType,
            input.sizeBytes ?? null,
            input.changeNote,
            actorUserId,
          ],
        );
        const version = mapVersion(created.rows[0] as Row);
        await client.query(
          `UPDATE workspace_schema.documents
              SET current_version_id = $2, updated_at = now()
            WHERE id = $1`,
          [input.documentId, version.id],
        );
        // Phiên bản mới cũng chỉ ghi vào kho lưu trữ của dự án, không phát thông báo.
        return version;
      });
    },

    archive: async (tenantId: string, documentId: string) => {
      const pool = await this.poolFor(tenantId);
      // Không xoá cứng, và cũng không xoá tệp vật lý: adapter storage chỉ có
      // `createUploadUrl` và `createDownloadUrl`, không có API xoá object.
      const result = await pool.query<Row>(
        `UPDATE workspace_schema.documents
            SET status = 'archived', locked_by_user_id = NULL, locked_at = NULL,
                updated_at = now()
          WHERE id = $1
          RETURNING ${DOCUMENT_COLUMNS}`,
        [documentId],
      );
      const row = result.rows[0];
      if (!row) throw new DocumentNotFoundError(documentId);
      return mapDocument(row);
    },

    setLock: async (tenantId: string, documentId: string, userId: string | null) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `UPDATE workspace_schema.documents
            SET locked_by_user_id = $2,
                locked_at = CASE WHEN $2::uuid IS NULL THEN NULL ELSE now() END,
                updated_at = now()
          WHERE id = $1
          RETURNING ${DOCUMENT_COLUMNS}`,
        [documentId, userId],
      );
      const row = result.rows[0];
      if (!row) throw new DocumentNotFoundError(documentId);
      return mapDocument(row);
    },

    setAudience: async (tenantId: string, documentId: string, audience: DocumentAudience) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `UPDATE workspace_schema.documents
            SET audience = $2, updated_at = now()
          WHERE id = $1
          RETURNING ${DOCUMENT_COLUMNS}`,
        [documentId, audience],
      );
      const row = result.rows[0];
      if (!row) throw new DocumentNotFoundError(documentId);
      return mapDocument(row);
    },

    listLinks: async (tenantId: string, documentId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, document_id, entity_type, entity_id, created_at
           FROM workspace_schema.document_links WHERE document_id = $1`,
        [documentId],
      );
      return result.rows.map(mapLink);
    },

    addLink: async (
      tenantId: string,
      actorUserId: string,
      input: {
        documentId: string;
        entityType: DocumentLinkEntityType;
        entityId: string;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `INSERT INTO workspace_schema.document_links
           (document_id, entity_type, entity_id, created_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (document_id, entity_type, entity_id)
         DO UPDATE SET updated_at = now()
         RETURNING id, document_id, entity_type, entity_id, created_at`,
        [input.documentId, input.entityType, input.entityId, actorUserId],
      );
      return mapLink(result.rows[0] as Row);
    },

    findByStorageKey: async (tenantId: string, storageKey: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT document_id FROM workspace_schema.document_versions WHERE storage_key = $1 LIMIT 1`,
        [storageKey],
      );
      const row = result.rows[0];
      return row ? { documentId: str(row.document_id) } : undefined;
    },

    idsForWorkItem: async (tenantId: string, workItemId: string, folderId?: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT d.id FROM workspace_schema.documents d
          WHERE d.status <> 'archived'
            AND (d.folder_id = $2::uuid
                 OR EXISTS (SELECT 1 FROM workspace_schema.document_links l
                             WHERE l.document_id = d.id AND l.entity_type = 'work_item'
                               AND l.entity_id = $1))`,
        [workItemId, folderId ?? null],
      );
      return result.rows.map((row) => str(row.id));
    },

    moveToWorkItem: async (
      tenantId: string,
      input: {
        readonly documentIds: readonly string[];
        readonly fromWorkItemId: string;
        readonly toWorkItemId: string;
        readonly toProjectId: string;
        readonly toFolderId: string;
        readonly actorUserId: string;
      },
    ) => {
      if (input.documentIds.length === 0) return;
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        for (const documentId of input.documentIds) {
          const current = await client.query<Row>(
            `SELECT name FROM workspace_schema.documents WHERE id = $1 FOR UPDATE`,
            [documentId],
          );
          const name = current.rows[0] ? str(current.rows[0].name) : undefined;
          if (name === undefined) continue;
          // Tên trùng trong thư mục đích: thêm hậu tố, tách phần đuôi tệp để giữ ".pdf"…
          const dot = name.lastIndexOf('.');
          const stem = dot > 0 ? name.slice(0, dot) : name;
          const ext = dot > 0 ? name.slice(dot) : '';
          let candidate = name;
          for (let attempt = 2; ; attempt++) {
            const clash = await client.query(
              `SELECT 1 FROM workspace_schema.documents
                WHERE folder_id = $1 AND name = $2 AND id <> $3`,
              [input.toFolderId, candidate, documentId],
            );
            if (clash.rowCount === 0) break;
            candidate = `${stem} (${attempt})${ext}`;
          }
          await client.query(
            `UPDATE workspace_schema.documents
                SET folder_id = $2, project_id = $3, name = $4, updated_at = now()
              WHERE id = $1`,
            [documentId, input.toFolderId, input.toProjectId, candidate],
          );
        }
        // Liên kết công việc: bỏ liên kết trùng (nếu tài liệu đã gắn cả hai) rồi trỏ phần còn lại sang
        // công việc mới; tài liệu chỉ nằm trong thư mục cũ thì gắn mới.
        await client.query(
          `DELETE FROM workspace_schema.document_links
            WHERE entity_type = 'work_item' AND entity_id = $1
              AND document_id = ANY($3::uuid[])
              AND EXISTS (SELECT 1 FROM workspace_schema.document_links n
                           WHERE n.document_id = document_links.document_id
                             AND n.entity_type = 'work_item' AND n.entity_id = $2)`,
          [input.fromWorkItemId, input.toWorkItemId, [...input.documentIds]],
        );
        await client.query(
          `UPDATE workspace_schema.document_links SET entity_id = $2, updated_at = now()
            WHERE entity_type = 'work_item' AND entity_id = $1 AND document_id = ANY($3::uuid[])`,
          [input.fromWorkItemId, input.toWorkItemId, [...input.documentIds]],
        );
        await client.query(
          `INSERT INTO workspace_schema.document_links (document_id, entity_type, entity_id, created_by)
           SELECT unnest($1::uuid[]), 'work_item', $2, $3
           ON CONFLICT (document_id, entity_type, entity_id) DO NOTHING`,
          [[...input.documentIds], input.toWorkItemId, input.actorUserId],
        );
      });
    },

    removeLink: async (tenantId: string, linkId: string) => {
      const pool = await this.poolFor(tenantId);
      await pool.query(`DELETE FROM workspace_schema.document_links WHERE id = $1`, [linkId]);
    },

    listFolderRefs: async (tenantId: string, documentId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${qualified(FOLDER_REF_COLUMNS, 'r')}
           FROM workspace_schema.document_folder_refs r
           JOIN workspace_schema.document_folders f ON f.id = r.folder_id
          WHERE r.document_id = $1 AND f.is_active
          ORDER BY r.created_at`,
        [documentId],
      );
      return result.rows.map(mapFolderRef);
    },

    addFolderRef: async (
      tenantId: string,
      actorUserId: string,
      input: { documentId: string; folderId: string },
    ) => {
      const pool = await this.poolFor(tenantId);
      // `DO UPDATE` vô hại để RETURNING trả cả dòng đã có, không phải đọc lại.
      const result = await pool.query<Row>(
        `INSERT INTO workspace_schema.document_folder_refs (document_id, folder_id, created_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (document_id, folder_id)
         DO UPDATE SET folder_id = EXCLUDED.folder_id
         RETURNING ${FOLDER_REF_COLUMNS}`,
        [input.documentId, input.folderId, actorUserId],
      );
      return mapFolderRef(result.rows[0] as Row);
    },

    removeFolderRef: async (tenantId: string, refId: string) => {
      const pool = await this.poolFor(tenantId);
      await pool.query(`DELETE FROM workspace_schema.document_folder_refs WHERE id = $1`, [
        refId,
      ]);
    },

    log: async (
      tenantId: string,
      actorUserId: string,
      input: {
        documentId: string;
        versionId?: string | null;
        action: DocumentAccessAction;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      await pool.query(
        `INSERT INTO workspace_schema.document_access_logs
           (document_id, version_id, action, created_by)
         VALUES ($1, $2, $3, $4)`,
        [input.documentId, input.versionId ?? null, input.action, actorUserId],
      );
    },
  };
  readonly chat = {
    findChannelById: async (tenantId: string, channelId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${CHANNEL_COLUMNS} FROM workspace_schema.chat_channels WHERE id = $1`,
        [channelId],
      );
      const row = result.rows[0];
      return row ? mapChannel(row) : undefined;
    },

    findChannel: async (tenantId: string, entityType: ChatEntityType, entityId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${CHANNEL_COLUMNS} FROM workspace_schema.chat_channels
          WHERE entity_type = $1 AND entity_id = $2`,
        [entityType, entityId],
      );
      const row = result.rows[0];
      return row ? mapChannel(row) : undefined;
    },

    ensureChannel: async (
      tenantId: string,
      actorUserId: string,
      input: { entityType: ChatEntityType; entityId: string; projectId: string },
    ) => {
      const pool = await this.poolFor(tenantId);
      // `DO UPDATE` thay vì `DO NOTHING`: `DO NOTHING` không trả dòng nào khi
      // đụng khoá, nên hai người cùng gửi tin đầu tiên sẽ có một người nhận
      // kết quả rỗng.
      const result = await pool.query<Row>(
        `INSERT INTO workspace_schema.chat_channels (entity_type, entity_id, project_id, created_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (entity_type, entity_id)
         DO UPDATE SET updated_at = workspace_schema.chat_channels.updated_at
         RETURNING ${CHANNEL_COLUMNS}`,
        [input.entityType, input.entityId, input.projectId, actorUserId],
      );
      return mapChannel(result.rows[0] as Row);
    },

    listMessages: async (
      tenantId: string,
      channelId: string,
      limit: number,
      beforeMessageId?: string,
      sinceAt?: string,
    ) => {
      const pool = await this.poolFor(tenantId);
      // Lấy N tin mới nhất (hoặc N tin liền trước `beforeMessageId`) rồi đảo
      // lại: Drawer đọc từ trên xuống theo thời gian, nhưng phần cần cắt bỏ là
      // phần cũ nhất. Mốc là id tin chứ không phải thời điểm, vì JS chỉ giữ mili
      // giây còn cột có micro giây; so cặp (created_at, id) để không lặp hay sót
      // tin trùng thời điểm. Lấy dư một dòng để biết còn trang cũ hơn hay không. Tin đã xoá không bao giờ được trả ra:
      // cũng không tính vào số tin của trang nên `hasMore` đúng trên các tin còn lại. Dòng xoá mềm vẫn ở trong bảng
      // (để các trả lời không mất theo), mốc `before` vẫn có thể trỏ vào nó.
      const result = await pool.query<Row>(
        `SELECT ${MESSAGE_COLUMNS} FROM workspace_schema.chat_messages
          WHERE channel_id = $1
            AND is_deleted = false
            AND ($4::timestamptz IS NULL OR created_at > $4::timestamptz)
            AND ($3::uuid IS NULL OR (created_at, id) < (
                  SELECT created_at, id FROM workspace_schema.chat_messages
                   WHERE id = $3 AND channel_id = $1))
          ORDER BY created_at DESC, id DESC
          LIMIT $2`,
        [channelId, limit + 1, beforeMessageId ?? null, sinceAt ?? null],
      );
      const hasMore = result.rows.length > limit;
      openChatBodies(await messageCipher(pool), result.rows);
      const messages = await decorateMessages(pool, result.rows.slice(0, limit).map(mapMessage).reverse());
      return { messages, hasMore };
    },

    channelClearedAt: async (tenantId: string, channelId: string, userId: string): Promise<string | null> => {
      const pool = await this.poolFor(tenantId);
      try {
        const result = await pool.query<Row>(
          `SELECT to_char(cleared_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cleared_at
             FROM ${CHAT_PREFS_TABLE} WHERE channel_id = $1 AND user_id = $2`,
          [channelId, userId],
        );
        const value = result.rows[0]?.cleared_at;
        return value == null ? null : str(value);
      } catch (error) {
        if ((error as { code?: string } | null)?.code === '42P01') return null;
        throw error;
      }
    },

    listMessagesFrom: async (
      tenantId: string,
      channelId: string,
      untilMessageId: string,
      limit: number,
      contextBefore: number,
      sinceAt?: string,
    ) => {
      const pool = await this.poolFor(tenantId);
      // Truy vấn thứ nhất lấy từ tin đích tới tin mới nhất, so cặp (created_at, id) như `listMessages`. Tin không
      // thuộc kênh thì mốc là NULL, phép so cho 0 dòng. Lấy dư một dòng để biết có vượt trần hay không.
      const result = await pool.query<Row>(
        `SELECT ${MESSAGE_COLUMNS} FROM workspace_schema.chat_messages
          WHERE channel_id = $1
            AND is_deleted = false
            AND ($4::timestamptz IS NULL OR created_at > $4::timestamptz)
            AND (created_at, id) >= (
                  SELECT created_at, id FROM workspace_schema.chat_messages
                   WHERE id = $3 AND channel_id = $1)
          ORDER BY created_at DESC, id DESC
          LIMIT $2`,
        [channelId, limit + 1, untilMessageId, sinceAt ?? null],
      );
      if (result.rows.length === 0 || result.rows.length > limit) return undefined;
      // Truy vấn thứ hai: vài tin ngay trước tin đích làm ngữ cảnh. Lấy dư một dòng để biết còn tin cũ hơn nữa không.
      const context = await pool.query<Row>(
        `SELECT ${MESSAGE_COLUMNS} FROM workspace_schema.chat_messages
          WHERE channel_id = $1
            AND is_deleted = false
            AND ($4::timestamptz IS NULL OR created_at > $4::timestamptz)
            AND (created_at, id) < (
                  SELECT created_at, id FROM workspace_schema.chat_messages
                   WHERE id = $3 AND channel_id = $1)
          ORDER BY created_at DESC, id DESC
          LIMIT $2`,
        [channelId, contextBefore + 1, untilMessageId, sinceAt ?? null],
      );
      const cipher = await messageCipher(pool);
      openChatBodies(cipher, result.rows);
      openChatBodies(cipher, context.rows);
      return {
        messages: await decorateMessages(
          pool,
          [...context.rows.slice(0, contextBefore).reverse(), ...[...result.rows].reverse()].map(mapMessage),
        ),
        hasMore: context.rows.length > contextBefore,
      };
    },

    listProjectFeedPage: async (
      tenantId: string,
      projectId: string,
      page: number,
      pageSize: number,
      query: ProjectChatFeedQuery & { readonly viewerId?: string },
    ): Promise<ProjectChatFeedPage> => {
      const pool = await this.poolFor(tenantId);
      const cipher = await messageCipher(pool);
      // Mọi kênh đều lưu `project_id` và mỗi công việc (ở mọi cấp) có kênh riêng, nên không cần đệ quy.
      // Xếp theo tin mới nhất giảm dần, công việc chưa có tin xuống cuối theo thứ tự tạo. Tin xem trước và
      // tổng số tin lấy cùng một lượt: `DISTINCT ON` giữ tin mới nhất của mỗi công việc, cửa sổ đếm cả nhóm.
      // Có `viewerId` thì tin cũ hơn mốc "xoá hội thoại" của riêng người xem không hiện, không tính và không tìm thấy.
      const [total, rows] = await withChatPrefs((prefsSource) => {
        const conditions = ['w.project_id = $1'];
        const params: unknown[] = [projectId];
        let viewerParam: string | undefined;
        if (query.viewerId) {
          params.push(query.viewerId);
          viewerParam = `$${params.length}`;
        }
        const clearedFor = (channelExpr: string, messageAlias: string): string =>
          viewerParam ? `AND ${messageAlias}.created_at > ${clearedSinceSql(prefsSource, channelExpr, viewerParam)}` : '';
        if (query.search) {
          // Tìm theo mã, tiêu đề hoặc nội dung tin chưa thu hồi; `%`, `_` và `\` người dùng gõ được coi là chữ thường.
          // Tin đã mã hoá: khớp theo HMAC tiền tố từ (không lọc lại sau khi giải mã ở đây, xem docs/ma-hoa-tin-nhan.md).
          params.push(`%${escapeLike(query.search)}%`);
          const like = `$${params.length}`;
          const match = chatBodyMatch(cipher, 'sm', query.search, like, params.length + 1);
          params.push(...match.params);
          conditions.push(`(w.code ILIKE ${like} OR w.title ILIKE ${like} OR EXISTS (
            SELECT 1 FROM workspace_schema.chat_channels sc
              JOIN workspace_schema.chat_messages sm ON sm.channel_id = sc.id AND sm.is_deleted = false ${clearedFor('sc.id', 'sm')}
             WHERE sc.entity_type = 'work_item' AND sc.entity_id = w.id AND ${match.sql}))`);
        }
        if (query.onlyWithChat) conditions.push('l.message_count IS NOT NULL');
        const from = `WITH latest AS (
             SELECT DISTINCT ON (c.entity_id)
                    c.entity_id AS work_item_id, m.created_at, m.body, m.created_by,
                    count(*) OVER (PARTITION BY c.entity_id)::int AS message_count
               FROM workspace_schema.chat_channels c
               JOIN workspace_schema.chat_messages m ON m.channel_id = c.id AND m.is_deleted = false ${clearedFor('c.id', 'm')}
              WHERE c.project_id = $1 AND c.entity_type = 'work_item'
              ORDER BY c.entity_id, m.created_at DESC, m.id DESC)
           SELECT %COLUMNS%
             FROM workspace_schema.work_items w
             LEFT JOIN latest l ON l.work_item_id = w.id
            WHERE ${conditions.join(' AND ')}`;
        return Promise.all([
          pool.query<Row>(from.replace('%COLUMNS%', 'count(*)::int AS total'), params),
          pool.query<Row>(
            `${from.replace(
              '%COLUMNS%',
              'w.id, l.created_at AS latest_at, l.body AS latest_body, l.created_by AS latest_by, COALESCE(l.message_count, 0) AS message_count',
            )}
            ORDER BY l.created_at DESC NULLS LAST, w.created_at, w.id
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, pageSize, (page - 1) * pageSize],
          ),
        ]);
      });
      openChatBodies(cipher, rows.rows, ['latest_body']);
      return {
        items: rows.rows.map((row) => ({
          workItemId: str(row.id),
          latestAt: row.latest_at == null ? undefined : iso(row.latest_at),
          latestBy: opt(row.latest_by),
          latestBody: row.latest_body == null ? undefined : str(row.latest_body).slice(0, 160),
          messageCount: num(row.message_count),
        })),
        total: num(total.rows[0]?.total),
        page,
        pageSize,
      };
    },

    listProjectTimeline: async (
      tenantId: string,
      projectId: string,
      limit: number,
      beforeMessageId?: string,
      filter: ProjectTimelineQuery = {},
    ): Promise<ProjectChatTimeline> => {
      const pool = await this.poolFor(tenantId);
      const cipher = await messageCipher(pool);
      // Bộ lọc cộng dồn (VÀ), mỗi giá trị đi qua tham số SQL. Mốc `before` độc lập với bộ lọc: nó chỉ là vị trí
      // (created_at, id) trong dòng thời gian, nên phân trang vẫn đúng dù tin mốc không khớp bộ lọc.
      // `$4` là mốc nội bộ khi đọc ứng viên tìm kiếm theo lô (tin đã mã hoá: lọc theo HMAC rồi giải mã, lọc lại như ILIKE cũ).
      const values: unknown[] = [projectId, limit + 1, beforeMessageId ?? null, null];
      const conditions: string[] = [];
      const bind = (value: unknown) => `$${values.push(value)}`;
      if (filter.q) {
        const like = bind(`%${escapeLike(filter.q)}%`);
        const match = chatBodyMatch(cipher, 'm', filter.q, like, values.length + 1);
        values.push(...match.params);
        conditions.push(match.sql);
      }
      if (filter.authors?.length) conditions.push(`m.created_by = ANY(${bind(filter.authors)}::uuid[])`);
      if (filter.nodes?.length) {
        // Chọn nhiều node: chat chung (`project`) và/hoặc các công việc, khớp một trong số đó.
        const workIds = filter.nodes.filter((node) => node !== CHAT_TIMELINE_PROJECT_NODE);
        const parts: string[] = [];
        if (workIds.length < filter.nodes.length) parts.push(`c.entity_type = 'project'`);
        if (workIds.length > 0) {
          parts.push(`(c.entity_type = 'work_item' AND c.entity_id = ANY(${bind(workIds)}::uuid[]))`);
        }
        conditions.push(`(${parts.join(' OR ')})`);
      }
      if (filter.mentionUserId) conditions.push(`${bind(filter.mentionUserId)}::uuid = ANY(m.mentions)`);
      if (filter.hasAttachment) conditions.push('m.attachment_document_id IS NOT NULL');
      if (filter.from) conditions.push(`m.created_at >= ${bind(filter.from)}::timestamptz`);
      if (filter.to) conditions.push(`m.created_at < ${bind(filter.to)}::timestamptz`);
      const extra = conditions.map((condition) => `AND ${condition}`).join('\n            ');
      // Có `viewerId` thì tin cũ hơn mốc "xoá hội thoại" của riêng người xem (kênh công việc) không hiện.
      const viewerParam = filter.viewerId ? bind(filter.viewerId) : undefined;
      const clearedFor = (prefsSource: string): string =>
        viewerParam ? `AND m.created_at > ${clearedSinceSql(prefsSource, 'm.channel_id', viewerParam)}` : '';
      // Mọi kênh đều lưu `project_id`, nên một lượt nối kênh → tin là đủ, không cần đệ quy theo cây công việc.
      // Mốc phân trang là cặp (created_at, id) của tin `before` (cùng dự án), như `listMessages`. Lấy dư một dòng
      // để biết còn trang cũ hơn; tin gốc của câu trả lời lấy cùng lượt để dựng dòng trích.
      const runTimeline = (prefsSource: string) => pool.query<Row>(
        `SELECT m.id, m.channel_id, m.parent_id, m.body, m.mentions, m.attachment_document_id,
                m.attachment_document_ids, m.is_edited, m.is_deleted, m.created_by, m.created_at, m.updated_at,
                c.entity_type, c.entity_id,
                p.created_by AS parent_by, p.body AS parent_body, p.is_deleted AS parent_deleted
           FROM workspace_schema.chat_messages m
           JOIN workspace_schema.chat_channels c ON c.id = m.channel_id
           LEFT JOIN workspace_schema.chat_messages p ON p.id = m.parent_id
          WHERE c.project_id = $1
            AND m.is_deleted = false
            AND ($3::uuid IS NULL OR (m.created_at, m.id) < (
                  SELECT bm.created_at, bm.id
                    FROM workspace_schema.chat_messages bm
                    JOIN workspace_schema.chat_channels bc ON bc.id = bm.channel_id
                   WHERE bm.id = $3 AND bc.project_id = $1))
            AND ($4::uuid IS NULL OR (m.created_at, m.id) < (
                  SELECT am.created_at, am.id FROM workspace_schema.chat_messages am WHERE am.id = $4))
            ${clearedFor(prefsSource)}
            ${extra}
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT $2`,
        values,
      );
      const fetchRows = async (): Promise<Row[]> =>
        openChatBodies(cipher, (viewerParam ? await withChatPrefs(runTimeline) : await runTimeline(CHAT_PREFS_TABLE)).rows, ['body', 'parent_body']);
      let pageRows: Row[];
      let hasMore: boolean;
      if (filter.q) {
        const q = filter.q;
        const found = await collectSearchMatches<Row>(
          async (after, size) => {
            values[1] = size;
            values[3] = after ? str(after.id) : null;
            return fetchRows();
          },
          (row) => containsInsensitive(str(row.body), q),
          limit,
        );
        pageRows = found.rows;
        hasMore = found.hasMore;
      } else {
        const rows = await fetchRows();
        hasMore = rows.length > limit;
        pageRows = rows.slice(0, limit);
      }
      const items = pageRows
        .map((row) => ({
          message: mapMessage(row),
          entityType: str(row.entity_type) as ChatEntityType,
          entityId: str(row.entity_id),
          // Tin cha đã xoá thì bỏ dòng trích: tin trả lời vẫn hiện bình thường.
          parent: row.parent_id == null || row.parent_deleted
            ? undefined
            : {
                id: str(row.parent_id),
                createdBy: str(row.parent_by),
                body: str(row.parent_body).slice(0, 160),
                isDeleted: false,
              },
        }))
        .reverse();
      return { items, hasMore };
    },

    findMessage: async (tenantId: string, messageId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${MESSAGE_COLUMNS} FROM workspace_schema.chat_messages WHERE id = $1`,
        [messageId],
      );
      const row = openChatBodies(await messageCipher(pool), result.rows)[0];
      return row ? mapMessage(row) : undefined;
    },

    sendMessage: async (
      tenantId: string,
      actorUserId: string,
      input: {
        channelId: string;
        parentId?: string | null;
        body: string;
        mentions: readonly string[];
        attachmentDocumentId?: string | null;
        attachmentDocumentIds?: readonly string[];
        /** Tin được trích dẫn khi "Trả lời"; bỏ qua (không lỗi) nếu tenant chưa chạy migration 0045. */
        quotedMessageId?: string | null;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      const quotedMessageId = input.quotedMessageId && (await chatParityReady(pool)).quotes ? input.quotedMessageId : null;
      // Cột cũ luôn là tài liệu đầu tiên: bản app cũ và bộ lọc "có đính kèm" vẫn đúng.
      const attachmentIds = input.attachmentDocumentIds ?? (input.attachmentDocumentId ? [input.attachmentDocumentId] : []);
      const cipher = await messageCipher(pool);
      const sealed = sealChatBody(cipher, input.body);
      return inTransaction(pool, async (client) => {
        // Cột HMAC chỉ ghi khi mã hoá (cột có từ migration workspace 0055).
        const created = await client.query<Row>(
          `INSERT INTO workspace_schema.chat_messages
             (channel_id, parent_id, body, mentions, attachment_document_id, attachment_document_ids, created_by${cipher.encrypting ? ', search_tokens' : ''})
           VALUES ($1, $2, $3, $4::uuid[], $5, $6::uuid[], $7${cipher.encrypting ? ', $8::bigint[]' : ''})
           RETURNING ${MESSAGE_COLUMNS}`,
          [
            input.channelId,
            input.parentId ?? null,
            sealed.body,
            input.mentions,
            attachmentIds[0] ?? null,
            attachmentIds,
            actorUserId,
            ...(cipher.encrypting ? [sealed.tokens] : []),
          ],
        );
        const message = mapMessage({ ...(created.rows[0] as Row), body: input.body });
        if (quotedMessageId) {
          await client.query(`UPDATE workspace_schema.chat_messages SET quoted_message_id = $2 WHERE id = $1`, [message.id, quotedMessageId]);
        }
        // `last_message_at` phải đổi cùng lúc với tin, nếu không danh sách
        // kênh sẽ sắp sai khi một trong hai câu lệnh hỏng.
        await client.query(
          `UPDATE workspace_schema.chat_channels
              SET last_message_at = $2, updated_at = now()
            WHERE id = $1`,
          [input.channelId, message.createdAt],
        );
        await writeMentionNotice(client, tenantId, message);
        await writeChatSignal(client, tenantId, message, actorUserId, 'created');
        await writeChatMessageNotice(client, tenantId, message, actorUserId);
        return message;
      }).then(async (message) => (await decorateMessages(pool, [message]))[0] as ChatMessage);
    },

    editMessage: async (
      tenantId: string,
      actorUserId: string,
      messageId: string,
      body: string,
      mentions: readonly string[],
      newlyMentioned: readonly string[],
    ) => {
      const pool = await this.poolFor(tenantId);
      const cipher = await messageCipher(pool);
      const sealed = sealChatBody(cipher, body);
      return inTransaction(pool, async (client) => {
        const result = await client.query<Row>(
          `UPDATE workspace_schema.chat_messages
              SET body = $2, mentions = $3::uuid[], is_edited = true, updated_at = now()${cipher.encrypting ? ', search_tokens = $4::bigint[]' : ''}
            WHERE id = $1
            RETURNING ${MESSAGE_COLUMNS}`,
          [messageId, sealed.body, mentions, ...(cipher.encrypting ? [sealed.tokens] : [])],
        );
        const row = result.rows[0];
        if (!row) throw new ChatMessageNotFoundError(messageId);
        const message = mapMessage({ ...row, body });
        // Chỉ người mới được nhắc mới nhận thông báo; người đã được nhắc từ
        // bản trước không bị báo lại mỗi lần sửa.
        await writeMentionNotice(client, tenantId, { ...message, mentions: newlyMentioned });
        await writeChatSignal(client, tenantId, message, actorUserId, 'edited');
        return message;
      }).then(async (message) => (await decorateMessages(pool, [message]))[0] as ChatMessage);
    },

    softDeleteMessage: async (tenantId: string, actorUserId: string, messageId: string) => {
      const pool = await this.poolFor(tenantId);
      // Chưa chạy migration 0045 thì chưa có cột trích dẫn, bảng cảm xúc và bảng ghim: bỏ qua các phần đó.
      const parity = await chatParityReady(pool);
      return inTransaction(pool, async (client) => {
        // "Xoá là xoá luôn": nội dung, nhắc tên, danh sách tài liệu đính kèm và dòng trích của tin bị xoá THẬT khỏi CSDL, cùng cảm xúc và ghim
        // của nó; chỉ giữ lại cái vỏ (để thứ tự và các tin trả lời không đứt). Tin khác từng trích dẫn tin này vẫn hiện "đã xoá".
        const result = await client.query<Row>(
          `UPDATE workspace_schema.chat_messages
              SET is_deleted = true, body = '', mentions = '{}',
                  attachment_document_id = NULL, attachment_document_ids = '{}'${parity.quotes ? ', quoted_message_id = NULL' : ''}${parity.searchTokens ? ', search_tokens = NULL' : ''},
                  updated_at = now()
            WHERE id = $1
            RETURNING ${MESSAGE_COLUMNS}`,
          [messageId],
        );
        const row = result.rows[0];
        if (!row) throw new ChatMessageNotFoundError(messageId);
        if (parity.reactions) await client.query(`DELETE FROM ${CHAT_REACTIONS_TABLE} WHERE message_id = $1`, [messageId]);
        if (parity.pins) await client.query(`DELETE FROM ${CHAT_PINS_TABLE} WHERE message_id = $1`, [messageId]);
        const message = mapMessage(row);
        await writeChatSignal(client, tenantId, message, actorUserId, 'deleted');
        // Người nhận thông báo đẩy của tin (thành viên dự án): để worker thay thông báo cũ còn trên máy bằng chữ trung tính.
        const related = await relatedChatUsers(client, message.channelId, actorUserId);
        const channelRow = await client.query<Row>(`SELECT entity_id FROM workspace_schema.chat_channels WHERE id = $1`, [message.channelId]);
        // Thông báo đẩy gom theo luồng: chỉ thay thông báo trên máy khi tin bị xoá là tin mới nhất còn lại của luồng.
        const newer = await client.query<Row>(
          `SELECT 1 FROM workspace_schema.chat_messages WHERE channel_id = $1 AND id <> $2 AND NOT is_deleted AND created_at > $3 LIMIT 1`,
          [message.channelId, message.id, message.createdAt],
        );
        await writeOutbox(
          client,
          tenantId,
          chatMessageDeletedEvent(message, actorUserId, related.userIds, str(channelRow.rows[0]?.entity_id), newer.rows.length === 0),
        );
        return message;
      });
    },

    /**
     * Đặt (hoặc bỏ, `null`) cảm xúc của `actorUserId` cho một tin; mỗi người một cảm xúc. Phát tín hiệu `edited` cho các
     * thành viên khác tải lại luồng (không thêm loại tín hiệu mới nên không phải deploy dịch vụ realtime cùng lúc).
     * Ném `ChatFeatureNotReadyError` nếu tenant chưa chạy migration 0045.
     */
    setReaction: async (
      tenantId: string,
      actorUserId: string,
      message: Pick<ChatMessage, 'id' | 'channelId' | 'createdBy'>,
      reaction: ChatMessageReaction | null,
    ): Promise<ChatMessage> => {
      const pool = await this.poolFor(tenantId);
      if (!(await chatParityReady(pool)).reactions) throw new ChatFeatureNotReadyError();
      await inTransaction(pool, async (client) => {
        if (reaction === null) {
          await client.query(`DELETE FROM ${CHAT_REACTIONS_TABLE} WHERE message_id = $1 AND user_id = $2`, [message.id, actorUserId]);
        } else {
          await client.query(
            `INSERT INTO ${CHAT_REACTIONS_TABLE} (message_id, user_id, reaction) VALUES ($1, $2, $3)
             ON CONFLICT (message_id, user_id) DO UPDATE SET reaction = EXCLUDED.reaction, created_at = now()`,
            [message.id, actorUserId, reaction],
          );
        }
        await writeChatSignal(client, tenantId, message, actorUserId, 'edited');
      });
      const result = await pool.query<Row>(`SELECT ${MESSAGE_COLUMNS} FROM workspace_schema.chat_messages WHERE id = $1`, [message.id]);
      const row = openChatBodies(await messageCipher(pool), result.rows)[0];
      if (!row) throw new ChatMessageNotFoundError(message.id);
      return (await decorateMessages(pool, [mapMessage(row)]))[0] as ChatMessage;
    },

    /**
     * Tìm tin trong MỘT kênh theo nội dung (không phân biệt hoa thường; `%`, `_`, `\` là chữ thường), mới → cũ, bỏ tin đã xoá và tin
     * trước mốc `sinceAt` ("xoá hội thoại" của người xem). `beforeMessageId` lấy trang kế (các tin cũ hơn tin đó).
     */
    searchMessages: async (
      tenantId: string,
      channelId: string,
      query: string,
      limit: number,
      beforeMessageId?: string,
      sinceAt?: string,
    ) => {
      const pool = await this.poolFor(tenantId);
      const cipher = await messageCipher(pool);
      // Tin đã mã hoá: ứng viên theo HMAC tiền tố từ, đọc theo lô, giải mã rồi lọc lại như ILIKE cũ; tin bản rõ cũ vẫn ILIKE.
      const match = chatBodyMatch(cipher, 'm', query, '$2', 7);
      const found = await collectSearchMatches<Row>(
        async (after, size) =>
          openChatBodies(
            cipher,
            (
              await pool.query<Row>(
                `SELECT ${MESSAGE_COLUMNS.split(',').map((column) => `m.${column.trim()}`).join(', ')}
                   FROM workspace_schema.chat_messages m
                  WHERE m.channel_id = $1
                    AND m.is_deleted = false
                    AND ${match.sql}
                    AND ($5::timestamptz IS NULL OR m.created_at > $5::timestamptz)
                    AND ($4::uuid IS NULL OR (m.created_at, m.id) < (
                          SELECT b.created_at, b.id FROM workspace_schema.chat_messages b
                           WHERE b.id = $4 AND b.channel_id = $1))
                    AND ($6::uuid IS NULL OR (m.created_at, m.id) < (
                          SELECT b.created_at, b.id FROM workspace_schema.chat_messages b
                           WHERE b.id = $6 AND b.channel_id = $1))
                  ORDER BY m.created_at DESC, m.id DESC
                  LIMIT $3`,
                [channelId, `%${escapeLike(query)}%`, size, beforeMessageId ?? null, sinceAt ?? null, after ? str(after.id) : null, ...match.params],
              )
            ).rows,
          ),
        (row) => containsInsensitive(str(row.body), query),
        limit,
      );
      return {
        messages: await decorateMessages(pool, found.rows.map(mapMessage)),
        hasMore: found.hasMore,
      };
    },

    /** Các tin đang ghim của một kênh (mới ghim trước); bỏ tin đã xoá. Chưa có bảng thì rỗng. */
    listPins: async (tenantId: string, channelId: string): Promise<ChatPinnedMessage[]> => {
      const pool = await this.poolFor(tenantId);
      let rows: Row[];
      try {
        const result = await pool.query<Row>(
          `SELECT ${MESSAGE_COLUMNS.split(',').map((column) => `m.${column.trim()}`).join(', ')},
                  p.pinned_by, p.pinned_at
             FROM ${CHAT_PINS_TABLE} p
             JOIN workspace_schema.chat_messages m ON m.id = p.message_id
            WHERE p.channel_id = $1 AND m.is_deleted = false
            ORDER BY p.pinned_at DESC, m.id DESC`,
          [channelId],
        );
        rows = result.rows;
      } catch (error) {
        if (isMissingChatParitySchema(error)) return [];
        throw error;
      }
      openChatBodies(await messageCipher(pool), rows);
      const messages = await decorateMessages(pool, rows.map(mapMessage));
      return rows.map((row, index) => ({
        message: messages[index] as ChatMessage,
        pinnedBy: str(row.pinned_by),
        pinnedAt: iso(row.pinned_at),
      }));
    },

    /**
     * Ghim một tin vào đầu luồng. Khoá dòng kênh để hai người cùng ghim không vượt `max`. Trả `exists` nếu tin đã ghim
     * sẵn, `full` nếu đã đủ `max` tin ghim. Phát tín hiệu `edited` cho các thành viên khác tải lại.
     */
    pinMessage: async (
      tenantId: string,
      actorUserId: string,
      message: Pick<ChatMessage, 'id' | 'channelId' | 'createdBy'>,
      max: number,
    ): Promise<'pinned' | 'exists' | 'full'> => {
      const pool = await this.poolFor(tenantId);
      if (!(await chatParityReady(pool)).pins) throw new ChatFeatureNotReadyError();
      return inTransaction(pool, async (client) => {
        await client.query(`SELECT 1 FROM workspace_schema.chat_channels WHERE id = $1 FOR UPDATE`, [message.channelId]);
        const existing = await client.query<Row>(`SELECT 1 FROM ${CHAT_PINS_TABLE} WHERE message_id = $1`, [message.id]);
        if (existing.rows.length > 0) return 'exists' as const;
        const count = await client.query<Row>(
          `SELECT count(*)::int AS n FROM ${CHAT_PINS_TABLE} p
             JOIN workspace_schema.chat_messages m ON m.id = p.message_id
            WHERE p.channel_id = $1 AND m.is_deleted = false`,
          [message.channelId],
        );
        if (Number(count.rows[0]?.n ?? 0) >= max) return 'full' as const;
        await client.query(`INSERT INTO ${CHAT_PINS_TABLE} (message_id, channel_id, pinned_by) VALUES ($1, $2, $3)`, [
          message.id,
          message.channelId,
          actorUserId,
        ]);
        await writeChatSignal(client, tenantId, message, actorUserId, 'edited');
        return 'pinned' as const;
      });
    },

    /** Bỏ ghim một tin (không báo lỗi nếu chưa ghim). */
    unpinMessage: async (
      tenantId: string,
      actorUserId: string,
      message: Pick<ChatMessage, 'id' | 'channelId' | 'createdBy'>,
    ): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      if (!(await chatParityReady(pool)).pins) return;
      await inTransaction(pool, async (client) => {
        const removed = await client.query(`DELETE FROM ${CHAT_PINS_TABLE} WHERE message_id = $1`, [message.id]);
        if ((removed.rowCount ?? 0) > 0) await writeChatSignal(client, tenantId, message, actorUserId, 'edited');
      });
    },

    unreadByProject: async (
      tenantId: string,
      projectId: string,
      userId: string,
    ): Promise<UnreadRow[]> => {
      const pool = await this.poolFor(tenantId);
      // Một truy vấn cho cả cây. Chưa có dòng `chat_reads` nghĩa là chưa đọc
      // gì, nên `COALESCE` về mốc xa nhất để mọi tin đều tính là chưa đọc.
      // Tin của chính mình không tính — vừa gõ xong đã thấy chấm đỏ là vô lý.
      // Tin cũ hơn mốc "xoá hội thoại" của chính người này không tính chưa đọc.
      const result = await withChatPrefs((prefsSource) =>
        pool.query<Row>(
          `SELECT c.entity_type, c.entity_id, COUNT(m.id)::text AS unread
             FROM workspace_schema.chat_channels c
             LEFT JOIN workspace_schema.chat_reads r
                    ON r.channel_id = c.id AND r.user_id = $2
             LEFT JOIN workspace_schema.chat_messages m
                    ON m.channel_id = c.id
                   AND m.is_deleted = false
                   AND m.created_by <> $2
                   AND m.created_at > COALESCE(r.last_read_at, '-infinity'::timestamptz)
                   AND m.created_at > ${clearedSinceSql(prefsSource, 'c.id', '$2')}
            WHERE c.project_id = $1
            GROUP BY c.entity_type, c.entity_id
           HAVING COUNT(m.id) > 0`,
          [projectId, userId],
        ),
      );
      return result.rows.map((row) => ({
        entityType: str(row.entity_type) as ChatEntityType,
        entityId: str(row.entity_id),
        unread: num(row.unread),
      }));
    },

    listInbox: async (tenantId: string, userId: string, query: ChatInboxQuery): Promise<ChatInboxStorePage> => {
      const pool = await this.poolFor(tenantId);
      try {
        // Kênh đã ghim luôn ở đầu và nằm hết ở trang đầu (không tính vào `limit`, tối đa 50); các trang sau chỉ có kênh chưa ghim,
        // nên mốc phân trang (theo tin cuối) vẫn đúng.
        const pinned = query.before
          ? []
          : await queryInboxItems(pool, userId, { allProjects: query.allProjects, pin: 'only', limit: MAX_PINNED_INBOX });
        const rest = await queryInboxItems(pool, userId, {
          allProjects: query.allProjects,
          pin: 'exclude',
          limit: query.limit + 1,
          before: query.before,
        });
        const hasMore = rest.length > query.limit;
        const rows = rest.slice(0, query.limit);
        const last = rows[rows.length - 1];
        return {
          items: [...pinned.map((row) => row.item), ...rows.map((row) => row.item)],
          hasMore,
          nextBefore: hasMore && last ? `${last.cursorAt}|${last.item.channelId}` : null,
        };
      } catch (error) {
        // Tenant chưa chạy migration chat: hộp thư rỗng, không phải lỗi 500.
        if ((error as { code?: string } | null)?.code === '42P01') return { items: [], hasMore: false, nextBefore: null };
        throw error;
      }
    },

    listInboxProjects: async (tenantId: string, userId: string, options: { readonly allProjects: boolean }): Promise<readonly ChatInboxProject[]> => {
      const pool = await this.poolFor(tenantId);
      try {
        const result = await pool.query<Row>(
          `SELECT p.id, p.code, p.name
             FROM workspace_schema.projects p
            WHERE p.deleted_at IS NULL
              AND EXISTS (SELECT 1 FROM workspace_schema.chat_channels c
                           WHERE c.project_id = p.id AND c.entity_type IN ('work_item', 'project') AND c.last_message_at IS NOT NULL)
              AND ($2::boolean OR EXISTS (SELECT 1 FROM workspace_schema.project_members pm WHERE pm.project_id = p.id AND pm.user_id = $1))
            ORDER BY p.name, p.id
            LIMIT 500`,
          [userId, options.allProjects],
        );
        return result.rows.map((row) => ({ id: str(row.id), code: str(row.code), name: str(row.name) }));
      } catch (error) {
        if ((error as { code?: string } | null)?.code === '42P01') return [];
        throw error;
      }
    },

    listInboxPage: async (tenantId: string, userId: string, query: ChatInboxPageQuery): Promise<ChatInboxNumberedPage> => {
      const pool = await this.poolFor(tenantId);
      try {
        return await queryInboxPaged(pool, userId, {
          allProjects: query.allProjects,
          limit: query.limit,
          offset: (query.page - 1) * query.limit,
          search: query.search,
          filter: query.filter,
          projectId: query.projectId,
        });
      } catch (error) {
        // Tenant chưa chạy migration chat: hộp thư rỗng, không phải lỗi 500.
        if ((error as { code?: string } | null)?.code === '42P01') return { items: [], total: 0 };
        throw error;
      }
    },

    listInboxGroupsPage: async (tenantId: string, userId: string, query: ChatInboxPageQuery): Promise<ChatInboxGroupsStorePage> => {
      const pool = await this.poolFor(tenantId);
      try {
        return await queryInboxGroupsPaged(pool, userId, {
          allProjects: query.allProjects,
          limit: query.limit,
          offset: (query.page - 1) * query.limit,
          search: query.search,
          filter: query.filter,
          projectId: query.projectId,
        });
      } catch (error) {
        if ((error as { code?: string } | null)?.code === '42P01') return { items: [], totalProjects: 0, totalChannels: 0 };
        throw error;
      }
    },

    findInboxItem: async (
      tenantId: string,
      userId: string,
      workItemId: string,
      options: { readonly allProjects: boolean },
    ): Promise<ChatInboxItem | undefined> => {
      const pool = await this.poolFor(tenantId);
      try {
        const rows = await queryInboxItems(pool, userId, {
          allProjects: options.allProjects,
          pin: 'any',
          limit: 1,
          workItemId,
          includeHidden: true,
        });
        return rows[0]?.item;
      } catch (error) {
        if ((error as { code?: string } | null)?.code === '42P01') return undefined;
        throw error;
      }
    },

    updateChannelPrefs: async (
      tenantId: string,
      userId: string,
      channelId: string,
      patch: ChatChannelPrefsPatch,
    ): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        const existing = await client.query<Row>(
          `SELECT pinned_at, muted, muted_until, marked_unread, hidden_at
             FROM ${CHAT_PREFS_TABLE} WHERE channel_id = $1 AND user_id = $2 FOR UPDATE`,
          [channelId, userId],
        );
        const row = existing.rows[0];
        // Ghim giữ nguyên thời điểm cũ nếu đã ghim (bấm ghim lại không nhảy lên đầu); bỏ ghim xoá mốc.
        const pinnedNow = row?.pinned_at != null;
        const pinnedAt =
          patch.pinned === undefined ? (row?.pinned_at ?? null) : patch.pinned ? (pinnedNow ? row?.pinned_at : new Date()) : null;
        let muted = Boolean(row?.muted);
        let mutedUntil: Date | null = row?.muted_until == null ? null : new Date(iso(row.muted_until));
        if (patch.muted === false) {
          muted = false;
          mutedUntil = null;
        } else {
          if (patch.muted === true) {
            muted = true;
            mutedUntil = null;
          }
          if (patch.mutedUntil !== undefined) {
            mutedUntil = patch.mutedUntil === null ? null : new Date(patch.mutedUntil);
            if (patch.mutedUntil !== null) muted = true;
          }
        }
        const markedUnread = patch.markedUnread === undefined ? Boolean(row?.marked_unread) : patch.markedUnread;
        const hiddenAt =
          patch.hidden === undefined ? (row?.hidden_at ?? null) : patch.hidden ? new Date() : null;
        await client.query(
          `INSERT INTO ${CHAT_PREFS_TABLE}
             (channel_id, user_id, pinned_at, muted, muted_until, marked_unread, hidden_at)
           VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7::boolean THEN clock_timestamp() ELSE $8::timestamptz END)
           ON CONFLICT (channel_id, user_id) DO UPDATE
              SET pinned_at = EXCLUDED.pinned_at, muted = EXCLUDED.muted, muted_until = EXCLUDED.muted_until,
                  marked_unread = EXCLUDED.marked_unread, hidden_at = EXCLUDED.hidden_at, updated_at = now()`,
          [
            channelId,
            userId,
            pinnedAt,
            muted,
            mutedUntil,
            markedUnread,
            patch.hidden === true,
            patch.hidden === true ? null : hiddenAt,
          ],
        );
        // Tên gợi nhớ ở câu riêng: cột `alias` (migration 0046) có thể chưa có, khi đó báo 503 thay vì 500.
        if (patch.alias !== undefined) {
          try {
            await client.query(`UPDATE ${CHAT_PREFS_TABLE} SET alias = $3, updated_at = now() WHERE channel_id = $1 AND user_id = $2`, [
              channelId,
              userId,
              patch.alias,
            ]);
          } catch (error) {
            if ((error as { code?: string } | null)?.code === '42703') throw new ChatFeatureNotReadyError();
            throw error;
          }
        }
      });
    },

    clearChannelForUser: async (tenantId: string, userId: string, channelId: string): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      // Xoá phía mình: mốc xoá = mốc ẩn = bây giờ; bỏ ghim và dấu chưa đọc. Giữ tuỳ chọn tắt thông báo của người dùng.
      await pool.query(
        `INSERT INTO ${CHAT_PREFS_TABLE} (channel_id, user_id, hidden_at, cleared_at, pinned_at, marked_unread)
         VALUES ($1, $2, clock_timestamp(), clock_timestamp(), NULL, false)
         ON CONFLICT (channel_id, user_id) DO UPDATE
            SET hidden_at = clock_timestamp(), cleared_at = clock_timestamp(),
                pinned_at = NULL, marked_unread = false, updated_at = now()`,
        [channelId, userId],
      );
    },

    isDocumentAttached: async (tenantId: string, documentId: string): Promise<boolean> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT EXISTS (
           SELECT 1 FROM workspace_schema.chat_messages
            WHERE attachment_document_id = $1 OR attachment_document_ids @> ARRAY[$1]::uuid[]) AS attached`,
        [documentId],
      );
      return Boolean(result.rows[0]?.attached);
    },

    announcePrefsChanged: async (tenantId: string, userId: string, channelId: string): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        const channel = await client.query<Row>(
          `SELECT entity_type, entity_id, project_id FROM workspace_schema.chat_channels WHERE id = $1`,
          [channelId],
        );
        const row = channel.rows[0];
        if (!row) return;
        await writeOutbox(
          client,
          tenantId,
          chatPrefsSignalEvent(
            channelId,
            { entityType: str(row.entity_type) as ChatEntityType, entityId: str(row.entity_id), projectId: str(row.project_id) },
            userId,
          ),
        );
      });
    },

    inboxUnread: async (
      tenantId: string,
      userId: string,
      options: { readonly allProjects: boolean },
    ): Promise<ChatInboxUnread> => {
      const pool = await this.poolFor(tenantId);
      try {
        // Kênh đã ẩn/xoá không tính vào chấm đỏ. Kênh đang tắt thông báo chỉ tính các tin nhắc đích danh người xem (`@tên`, `@all`:
        // vẫn vượt qua việc tắt). Kênh tự đánh dấu chưa đọc mà không còn tin chưa đọc tính là 1 (chấm đỏ phải sáng lên như người
        // dùng muốn) và vào số kênh chưa đọc.
        const result = await withChatPrefs((prefsSource) =>
          pool.query<Row>(
            `WITH related AS (
             SELECT c.id AS channel_id, pr.cleared_at, COALESCE(pr.marked_unread, false) AS marked_unread,
                    ${PREFS_MUTED_ACTIVE_SQL} AS muted_active
               ${INBOX_FROM_SQL(prefsSource)}
               ${INBOX_WHERE_SQL}
               ${INBOX_NOT_HIDDEN_SQL}
           )
           SELECT COALESCE(SUM(CASE WHEN rl.muted_active THEN u.mentions
                                    ELSE u.unread + CASE WHEN rl.marked_unread AND u.unread = 0 THEN 1 ELSE 0 END END), 0)::int AS total,
                  COALESCE(SUM(u.mentions), 0)::int AS mentions,
                  COUNT(*) FILTER (WHERE CASE WHEN rl.muted_active THEN u.mentions > 0 ELSE u.unread > 0 OR rl.marked_unread END)::int AS channels
             FROM related rl
             LEFT JOIN workspace_schema.chat_reads r ON r.channel_id = rl.channel_id AND r.user_id = $1
             CROSS JOIN LATERAL (
                    SELECT COUNT(*)::int AS unread,
                           COUNT(*) FILTER (WHERE m.mentions @> ARRAY[$1]::uuid[]
                                               OR m.mentions @> ARRAY['00000000-0000-0000-0000-000000000000']::uuid[])::int AS mentions
                      FROM workspace_schema.chat_messages m
                     WHERE m.channel_id = rl.channel_id
                       AND m.is_deleted = false
                       AND m.created_by <> $1
                       AND m.created_at > COALESCE(rl.cleared_at, '-infinity'::timestamptz)
                       AND m.created_at > COALESCE(r.last_read_at, '-infinity'::timestamptz)) u`,
            [userId, options.allProjects],
          ),
        );
        const row = result.rows[0];
        return { total: num(row?.total), mentions: num(row?.mentions), channels: num(row?.channels) };
      } catch (error) {
        if ((error as { code?: string } | null)?.code === '42P01') return { total: 0, mentions: 0, channels: 0 };
        throw error;
      }
    },

    markAllRead: async (tenantId: string, userId: string, options: { readonly allProjects: boolean }): Promise<number> => {
      const pool = await this.poolFor(tenantId);
      try {
        // MỘT câu lệnh theo lô cho mọi kênh trong hộp thư (cùng phạm vi với `inboxUnread`, kể cả kênh ẩn/xoá phía mình): tìm kênh còn tin chưa
        // đọc hoặc đang "đánh dấu chưa đọc", rồi dời mốc đọc tới tin mới nhất còn hiện của từng kênh NGAY TRONG SQL (giữ nguyên micro giây:
        // mốc qua JS Date bị làm tròn mili giây sẽ để sót tin). Mốc chỉ tiến. Kênh đang tắt thông báo cũng được đánh dấu đọc.
        const result = await withChatPrefs((prefsSource) =>
          pool.query<Row>(
            `WITH related AS (
               SELECT c.id AS channel_id, pr.cleared_at, COALESCE(pr.marked_unread, false) AS marked_unread,
                      EXISTS (SELECT 1 FROM workspace_schema.chat_messages hm
                               WHERE hm.channel_id = c.id AND hm.is_deleted = false
                                 AND hm.created_at > COALESCE(pr.hidden_at, '-infinity'::timestamptz)
                                 AND hm.created_at > COALESCE(pr.cleared_at, '-infinity'::timestamptz)) AS visible
                 ${INBOX_FROM_SQL(prefsSource)}
                 ${INBOX_WHERE_SQL}
             ),
             todo AS (
               SELECT rl.channel_id, rl.marked_unread, rl.visible, nm.created_at AS newest_at,
                      EXISTS (SELECT 1 FROM workspace_schema.chat_messages m
                               WHERE m.channel_id = rl.channel_id AND m.is_deleted = false AND m.created_by <> $1
                                 AND m.created_at > COALESCE(rl.cleared_at, '-infinity'::timestamptz)
                                 AND m.created_at > COALESCE(r.last_read_at, '-infinity'::timestamptz)) AS has_unread
                 FROM related rl
                 LEFT JOIN workspace_schema.chat_reads r ON r.channel_id = rl.channel_id AND r.user_id = $1
                 LEFT JOIN LATERAL (
                        SELECT m.created_at FROM workspace_schema.chat_messages m
                         WHERE m.channel_id = rl.channel_id AND m.is_deleted = false
                           AND m.created_at > COALESCE(rl.cleared_at, '-infinity'::timestamptz)
                         ORDER BY m.created_at DESC, m.id DESC LIMIT 1) nm ON true
             ),
             marked AS (
               INSERT INTO workspace_schema.chat_reads (channel_id, user_id, last_read_at)
               SELECT t.channel_id, $1, t.newest_at FROM todo t WHERE t.has_unread AND t.newest_at IS NOT NULL
               ON CONFLICT (channel_id, user_id)
               DO UPDATE SET last_read_at = EXCLUDED.last_read_at, updated_at = now()
                WHERE workspace_schema.chat_reads.last_read_at < EXCLUDED.last_read_at
               RETURNING channel_id
             )
             SELECT t.channel_id, t.marked_unread, t.visible FROM todo t WHERE t.has_unread OR t.marked_unread`,
            [userId, options.allProjects],
          ),
        );
        // Kênh ẩn/xoá phía mình cũng được đánh dấu đọc (hiện lại vì có tin mới thì không dính tin cũ) nhưng không tính vào số đếm.
        const channelIds = result.rows.map((row) => str(row.channel_id));
        if (channelIds.length === 0) return 0;
        const visibleCount = result.rows.filter((row) => row.visible === true).length;
        const markedUnreadIds = result.rows.filter((row) => row.marked_unread === true).map((row) => str(row.channel_id));
        // Gỡ dấu "chưa đọc" đánh tay ở câu riêng: bảng tuỳ chọn có thể chưa có (42P01), khi đó không có dấu nào để gỡ.
        if (markedUnreadIds.length > 0) {
          try {
            await pool.query(
              `UPDATE ${CHAT_PREFS_TABLE} SET marked_unread = false, updated_at = now()
                WHERE user_id = $1 AND channel_id = ANY($2::uuid[]) AND marked_unread`,
              [userId, markedUnreadIds],
            );
          } catch (error) {
            if ((error as { code?: string } | null)?.code !== '42P01') throw error;
          }
        }
        // Một tín hiệu `prefs` cho các thiết bị khác của chính người này (họ tải lại hộp thư); không báo "đã xem" từng kênh cho người khác
        // (kênh dự án có thể hàng trăm người), "đã xem" tự cập nhật khi họ mở lại luồng.
        const firstChannel = channelIds[0] as string;
        await inTransaction(pool, async (client) => {
          const channel = await client.query<Row>(
            `SELECT entity_type, entity_id, project_id FROM workspace_schema.chat_channels WHERE id = $1`,
            [firstChannel],
          );
          const row = channel.rows[0];
          if (!row) return;
          await writeOutbox(
            client,
            tenantId,
            chatPrefsSignalEvent(
              firstChannel,
              { entityType: str(row.entity_type) as ChatEntityType, entityId: str(row.entity_id), projectId: str(row.project_id) },
              userId,
            ),
          );
        });
        return visibleCount;
      } catch (error) {
        if ((error as { code?: string } | null)?.code === '42P01') return 0;
        throw error;
      }
    },

    markRead: async (
      tenantId: string,
      channelId: string,
      userId: string,
      upToMessageId: string,
      options: { readonly announce?: boolean } = {},
    ) => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        // Mốc = `created_at` của chính tin đã hiển thị (giữ nguyên micro giây),
        // và chỉ tiến lên: `WHERE ... <` khiến lần đánh dấu lùi hoặc trùng không
        // trả dòng nào, nên cũng không phát tín hiệu thừa.
        const moved = await client.query(
          `INSERT INTO workspace_schema.chat_reads (channel_id, user_id, last_read_at)
           SELECT $1, $2, m.created_at
             FROM workspace_schema.chat_messages m
            WHERE m.id = $3 AND m.channel_id = $1
           ON CONFLICT (channel_id, user_id)
           DO UPDATE SET last_read_at = EXCLUDED.last_read_at, updated_at = now()
            WHERE workspace_schema.chat_reads.last_read_at < EXCLUDED.last_read_at
           RETURNING 1`,
          [channelId, userId, upToMessageId],
        );
        if ((moved.rowCount ?? 0) > 0 && options.announce) {
          await writeChatSignal(
            client,
            tenantId,
            { id: upToMessageId, channelId, createdBy: userId },
            userId,
            'read',
          );
        }
      });
      // Mở luồng hoặc gửi tin là hết "đánh dấu chưa đọc" của chính người đó. Ngoài transaction: bảng tuỳ chọn có thể chưa có (42P01)
      // và lỗi đó sẽ làm hỏng cả transaction đánh dấu đọc.
      try {
        await pool.query(
          `UPDATE ${CHAT_PREFS_TABLE} SET marked_unread = false, updated_at = now()
            WHERE channel_id = $1 AND user_id = $2 AND marked_unread`,
          [channelId, userId],
        );
      } catch (error) {
        if ((error as { code?: string } | null)?.code !== '42P01') throw error;
      }
    },

    listReaders: async (tenantId: string, channelId: string): Promise<ChatReader[]> => {
      const pool = await this.poolFor(tenantId);
      // Tin mới nhất không muộn hơn mốc đọc của từng người: so sánh bằng id ở
      // phía giao diện chính xác hơn so thời điểm đã bị làm tròn mili giây.
      const result = await pool.query<Row>(
        `SELECT r.user_id,
                (SELECT m.id
                   FROM workspace_schema.chat_messages m
                  WHERE m.channel_id = r.channel_id AND m.created_at <= r.last_read_at AND m.is_deleted = false
                  ORDER BY m.created_at DESC, m.id DESC
                  LIMIT 1) AS message_id
           FROM workspace_schema.chat_reads r
          WHERE r.channel_id = $1`,
        [channelId],
      );
      return result.rows.map((row) => ({
        userId: str(row.user_id),
        ...(row.message_id ? { messageId: str(row.message_id) } : {}),
      }));
    },
  };

  readonly myWork = {
    assignedItems: async (
      tenantId: string,
      userId: string,
    ): Promise<MyWorkAssignedRow[]> => {
      const pool = await this.poolFor(tenantId);
      // JOIN lấy sẵn mã và tên dự án: danh sách này luôn trộn nhiều dự án,
      // gọi thêm một vòng cho mỗi dòng là N+1 không cần thiết.
      // Gồm cả việc người đó cùng thực hiện, không chỉ việc họ phụ trách.
      const result = await pool.query<Row>(
        `SELECT ${qualified(WORK_ITEM_COLUMNS, 'w')},
                p.code AS project_code, p.name AS project_name
           FROM workspace_schema.work_items w
           JOIN workspace_schema.projects p ON p.id = w.project_id AND p.deleted_at IS NULL
          WHERE ${mine('$1')}
            AND w.status NOT IN ('done','cancelled')
            AND p.status <> 'cancelled'
            -- Dự án đã lưu trữ chỉ xem: việc của nó không còn là việc cần làm.
            AND p.archived_at IS NULL
          ORDER BY w.planned_end NULLS LAST, w.created_at`,
        [userId],
      );
      return result.rows.map((row) => ({
        item: mapWorkItem(row),
        projectCode: str(row.project_code),
        projectName: str(row.project_name),
      }));
    },

    projectViewItems: async (tenantId: string, userId: string): Promise<MyWorkAssignedRow[]> => {
      const pool = await this.poolFor(tenantId);
      // Vai của tôi trong dự án (project_members.role) tra sang bảng vai trò để biết có quyền tuỳ chọn không; chủ nhiệm không có
      // (mặc định tắt, dòng `owner` không chứa quyền này). Việc giao cho tôi đã có ở `assignedItems` nên loại ra ở đây.
      try {
        const result = await pool.query<Row>(
          `SELECT ${qualified(WORK_ITEM_COLUMNS, 'w')},
                  p.code AS project_code, p.name AS project_name
             FROM workspace_schema.work_items w
             JOIN workspace_schema.projects p ON p.id = w.project_id AND p.deleted_at IS NULL
             JOIN workspace_schema.project_members pm ON pm.project_id = p.id AND pm.user_id = $1
             JOIN workspace_schema.project_role_definitions rd ON rd.key = pm.role
            WHERE 'work_item.view_all_items' = ANY(rd.permissions)
              AND w.item_type <> 'phase'
              AND w.status NOT IN ('done','cancelled')
              AND p.status <> 'cancelled'
              AND p.archived_at IS NULL
              AND NOT (w.assignee_user_id = $1 OR EXISTS (
                    SELECT 1 FROM workspace_schema.work_item_participants wp
                     WHERE wp.work_item_id = w.id AND wp.user_id = $1))
            ORDER BY w.planned_end NULLS LAST, w.created_at
            LIMIT ${EXTRA_VIEW_LIMIT}`,
          [userId],
        );
        return result.rows.map((row) => ({
          item: mapWorkItem(row),
          projectCode: str(row.project_code),
          projectName: str(row.project_name),
        }));
      } catch (error) {
        if ((error as { code?: string } | null)?.code === '42P01') return [];
        throw error;
      }
    },

    completedCount: async (tenantId: string, userId: string, from: Date, to: Date) => {
      const pool = await this.poolFor(tenantId);
      // Đếm theo nhật ký chứ không theo `actual_end`: nhật ký ghi CHÍNH XÁC
      // ai bấm hoàn thành và lúc nào, còn `actual_end` chỉ là ngày và bị ghi
      // đè nếu việc được mở lại rồi đóng lần nữa.
      const result = await pool.query<{ total: string }>(
        `SELECT COUNT(DISTINCT h.work_item_id)::text AS total
           FROM workspace_schema.work_item_status_history h
          WHERE h.created_by = $1
            AND h.to_status = 'done'
            AND ${DONE_NOT_IN_DELETED_PROJECT}
            AND h.created_at BETWEEN $2 AND $3`,
        [userId, from, to],
      );
      return num(result.rows[0]?.total);
    },

    completedItems: async (tenantId: string, userId: string, from: Date, to: Date) => {
      const pool = await this.poolFor(tenantId);
      // Cùng nhật ký và điều kiện với `completedCount`. Thêm hàng rào thành viên dự án: danh sách lộ mã và tên việc,
      // nên người đã rời dự án không được thấy lại (con số đếm thì không lộ nội dung).
      const result = await pool.query<Row>(
        `SELECT ${qualified(WORK_ITEM_COLUMNS, 'w')},
                p.code AS project_code, p.name AS project_name
           FROM workspace_schema.work_items w
           JOIN workspace_schema.projects p ON p.id = w.project_id AND p.deleted_at IS NULL
          WHERE w.id IN (
                  SELECT h.work_item_id
                    FROM workspace_schema.work_item_status_history h
                   WHERE h.created_by = $1
                     AND h.to_status = 'done'
                     AND ${DONE_NOT_IN_DELETED_PROJECT}
                     AND h.created_at BETWEEN $2 AND $3)
            AND EXISTS (SELECT 1 FROM workspace_schema.project_members pm
                         WHERE pm.project_id = w.project_id AND pm.user_id = $1)
          ORDER BY w.updated_at DESC, w.id`,
        [userId, from, to],
      );
      return result.rows.map((row) => ({
        item: mapWorkItem(row),
        projectCode: str(row.project_code),
        projectName: str(row.project_name),
      }));
    },

    doneItems: async (tenantId: string, userId: string, from: Date, to: Date): Promise<MyWorkDoneRow[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT w.code, w.title, p.name AS project_name, w.planned_end AS due_date, w.status_changed_at AS done_at
           FROM workspace_schema.work_items w
           JOIN workspace_schema.projects p ON p.id = w.project_id AND p.deleted_at IS NULL
          WHERE ${mine('$1')}
            AND w.status = 'done'
            AND w.status_changed_at BETWEEN $2 AND $3
            AND EXISTS (SELECT 1 FROM workspace_schema.project_members pm
                         WHERE pm.project_id = w.project_id AND pm.user_id = $1)
         UNION ALL
         SELECT t.code, t.title, 'Công việc khác', t.due_date, t.status_changed_at
           FROM workspace_schema.standalone_tasks t
          WHERE ${taskExecutor('$1')}
            AND t.status = 'done'
            AND t.status_changed_at BETWEEN $2 AND $3
          ORDER BY done_at, code`,
        [userId, from, to],
      );
      return result.rows.map((row) => ({
        code: str(row.code),
        title: str(row.title),
        projectName: str(row.project_name),
        dueDate: day(row.due_date),
        doneAt: iso(row.done_at),
      }));
    },

    eventsForUser: async (
      tenantId: string,
      userId: string,
      from: Date,
      to: Date,
    ) => {
      const pool = await this.poolFor(tenantId);
      // Đã từ chối thì không còn là lịch của tôi.
      //
      // Điều kiện khoảng giống hệt `calendar.listCandidates`: chuỗi lặp bắt
      // đầu từ trước vẫn phải lọt vào, để tầng ứng dụng khai triển ra buổi
      // hôm nay. Lọc `start_at` theo hôm nay sẽ đánh rơi mọi cuộc họp định kỳ.
      // Bọc truy vấn con để `EVENT_COLUMNS` (không tiền tố bảng) không đụng
      // cột cùng tên của bảng người tham dự.
      const result = await pool.query<Row>(
        `SELECT ${EVENT_COLUMNS}, response_status FROM (
           SELECT e.*, p.response_status
             FROM workspace_schema.calendar_event_participants p
             JOIN workspace_schema.calendar_events e ON e.id = p.event_id
            WHERE p.user_id = $1
              AND p.response_status <> 'declined'
              AND e.status = 'scheduled'
              AND ${notInDeletedProject('e.project_id')}
              AND (
                (e.recurrence_rule IS NULL AND e.start_at <= $3 AND e.end_at >= $2)
                OR (e.recurrence_rule IS NOT NULL
                    AND e.start_at <= $3
                    AND (e.recurrence_until IS NULL OR e.recurrence_until >= $2))
              )
         ) mine
         ORDER BY start_at`,
        [userId, from, to],
      );
      return result.rows.map((row) => ({
        event: mapEvent(row),
        responseStatus: str(row.response_status) as ParticipantResponse,
      }));
    },

    pendingInvitations: async (tenantId: string, userId: string): Promise<MyWorkEvent[]> => {
      const pool = await this.poolFor(tenantId);
      // Lời mời cho sự kiện đã qua không còn gì để trả lời, nên chỉ lấy
      // những buổi còn ở phía trước.
      const result = await pool.query<Row>(
        `SELECT e.id, e.title, e.start_at, e.end_at, e.all_day, e.location,
                e.project_id, p.response_status
           FROM workspace_schema.calendar_event_participants p
           JOIN workspace_schema.calendar_events e ON e.id = p.event_id
          WHERE p.user_id = $1
            AND p.response_status = 'needs_action'
            AND e.status = 'scheduled'
            AND ${notInDeletedProject('e.project_id')}
            AND e.end_at >= now()
          ORDER BY e.start_at
          LIMIT 20`,
        [userId],
      );
      return result.rows.map(mapMyWorkEvent);
    },

    mentions: async (
      tenantId: string,
      userId: string,
      limit: number,
    ): Promise<MyWorkMention[]> => {
      const pool = await this.poolFor(tenantId);
      // `mentions @> ARRAY[...]` dùng được index GIN; `= ANY(mentions)` thì
      // không, và sẽ quét toàn bảng tin nhắn.
      // Tin cũ hơn mốc "xoá hội thoại" của chính người này không còn đẩy lên trang Công việc của tôi.
      const result = await withChatPrefs((prefsSource) =>
        pool.query<Row>(
          `SELECT m.id, m.channel_id, m.body, m.created_by, m.created_at,
                c.entity_type, c.entity_id, c.project_id
           FROM workspace_schema.chat_messages m
           JOIN workspace_schema.chat_channels c ON c.id = m.channel_id
          WHERE m.mentions @> ARRAY[$1]::uuid[]
            AND m.is_deleted = false
            AND m.created_by <> $1
            AND m.created_at > ${clearedSinceSql(prefsSource, 'm.channel_id', '$1')}
            -- Cùng quy tắc với danh sách việc: dự án đã huỷ không còn đẩy
            -- gì lên trang Công việc của tôi.
            AND NOT EXISTS (
              SELECT 1 FROM workspace_schema.projects p
               WHERE p.id = c.project_id AND (p.status = 'cancelled' OR p.deleted_at IS NOT NULL)
            )
          ORDER BY m.created_at DESC
          LIMIT $2`,
          [userId, limit],
        ),
      );
      openChatBodies(await messageCipher(pool), result.rows);
      return result.rows.map((row) => ({
        messageId: str(row.id),
        channelId: str(row.channel_id),
        entityType: str(row.entity_type) as ChatEntityType,
        entityId: str(row.entity_id),
        projectId: str(row.project_id),
        excerpt: str(row.body).slice(0, 160),
        createdBy: str(row.created_by),
        createdAt: iso(row.created_at),
      }));
    },

    externalCards: async (
      tenantId: string,
      userId: string,
    ): Promise<MyWorkExternalCard[]> => {
      const pool = await this.poolFor(tenantId);
      // Chỉ nhãn cache để hiển thị nhanh. Nguồn sự thật là module gốc, và
      // `cached_status` KHÔNG được dùng làm căn cứ cho quyết định nghiệp vụ.
      const result = await pool.query<Row>(
        `SELECT r.id, r.entity_id AS work_item_id, w.title AS work_item_title,
                r.module_key, r.external_id, r.external_code, r.launch_url,
                r.cached_label, r.cached_status, r.synced_at
           FROM workspace_schema.external_references r
           JOIN workspace_schema.work_items w ON w.id = r.entity_id
          WHERE r.entity_type = 'work_item'
            AND ${mine('$1')}
            AND w.status NOT IN ('done','cancelled')
          ORDER BY r.updated_at DESC
          LIMIT 30`,
        [userId],
      );
      return result.rows.map((row) => ({
        id: str(row.id),
        workItemId: str(row.work_item_id),
        workItemTitle: str(row.work_item_title),
        moduleKey: str(row.module_key),
        externalCode: opt(row.external_code),
        launchUrl: resolveLaunchUrl(str(row.module_key), opt(row.external_id), str(row.launch_url)),
        cachedLabel: opt(row.cached_label),
        cachedStatus: opt(row.cached_status),
        syncedAt: row.synced_at == null ? undefined : iso(row.synced_at),
      }));
    },
  };

  readonly report = {
    scopedProjectIds: async (
      tenantId: string,
      scope: ReportScopeFilter,
    ): Promise<string[]> => {
      const pool = await this.poolFor(tenantId);
      // Dự án đã xoá mềm không bao giờ vào phạm vi báo cáo, kể cả khi báo cáo cho phép dự án đã huỷ.
      const where: string[] = ['p.deleted_at IS NULL'];
      if (!scope.includeCancelled) where.push(`p.status <> 'cancelled'`);
      const values: unknown[] = [];

      if (scope.level !== 'tenant') {
        values.push(scope.userId);
        // `managed` chỉ lấy dự án người gọi phụ trách; `self` lấy mọi dự án
        // họ tham gia. Điều kiện nằm trong SQL, không lọc sau khi đọc.
        const roleClause =
          scope.level === 'managed' ? `AND m.role IN ('owner','manager')` : '';
        where.push(`EXISTS (SELECT 1 FROM workspace_schema.project_members m
                             WHERE m.project_id = p.id
                               AND m.user_id = $${values.length}
                               ${roleClause})`);
      }
      if (scope.projectIds && scope.projectIds.length > 0) {
        values.push(scope.projectIds);
        where.push(`p.id = ANY($${values.length}::uuid[])`);
      }
      if (scope.groups && scope.groups.length > 0) {
        values.push(scope.groups);
        where.push(`COALESCE(trim(p.project_type), '') = ANY($${values.length}::text[])`);
      }
      if (scope.tagIds && scope.tagIds.length > 0) {
        values.push(scope.tagIds);
        where.push(`EXISTS (SELECT 1 FROM workspace_schema.entity_tags et
                             WHERE et.entity_type = 'project'
                               AND et.entity_id = p.id
                               AND et.tag_id = ANY($${values.length}::uuid[]))`);
      }

      const result = await pool.query<{ id: string }>(
        `SELECT p.id FROM workspace_schema.projects p
          WHERE ${where.join(' AND ')}
          ORDER BY p.code`,
        values,
      );
      return result.rows.map((row) => row.id);
    },

    projectChatMessages: async (tenantId: string, query: ProjectChatReportQuery): Promise<ProjectChatReportRow[]> => {
      if (query.projectIds.length === 0) return [];
      const pool = await this.poolFor(tenantId);
      const values: unknown[] = [query.projectIds, query.timezone, query.fromDay, query.toDay];
      const bind = (value: unknown) => {
        values.push(value);
        return '$' + values.length;
      };
      // Gốc là TẬP DỰ ÁN (đã qua hàng rào phạm vi). Trạng thái và kỳ thực hiện chọn DỰ ÁN; kỳ nhắn tin chỉ chọn TIN.
      const projectWhere = ['p.id = ANY($1::uuid[])', 'p.deleted_at IS NULL'];
      if (query.statuses.length > 0) projectWhere.push(`p.status = ANY(${bind(query.statuses)}::text[])`);
      // Thời gian thực hiện giao với kỳ; thiếu ngày bắt đầu/kết thúc là mở về phía đó.
      if (query.projectToDay) projectWhere.push(`(p.start_date IS NULL OR p.start_date <= ${bind(query.projectToDay)}::date)`);
      if (query.projectFromDay) projectWhere.push(`(p.end_date IS NULL OR p.end_date >= ${bind(query.projectFromDay)}::date)`);
      // Điều kiện của TIN: chưa xoá, nhắn trong kỳ (theo ngày ở múi giờ tenant), đúng người nhắn nếu có lọc.
      const messageWhere = ['NOT m.is_deleted', '(m.created_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date'];
      if (query.senderUserId) messageWhere.push(`m.created_by = ${bind(query.senderUserId)}::uuid`);
      const limit = bind(Math.max(1, Math.floor(query.limit)));
      const hasAttachment = `(m.attachment_document_id IS NOT NULL OR COALESCE(cardinality(m.attachment_document_ids), 0) > 0)`;
      const projectColumns = `p.id AS project_id, p.code, p.name, COALESCE(trim(p.project_type), '') AS project_type, p.status,
             p.contract_value, p.created_by AS project_created_by, p.org_unit_id`;
      // Lọc theo người nhắn thì chỉ giữ dự án CÓ tin của họ (không còn dòng trống); không lọc thì dự án không có tin vẫn hiện.
      const onlyWithMessage = query.senderUserId ? ' AND m.id IS NOT NULL' : '';
      // Kênh "Chung của dự án" là kênh `project` của chính dự án đó (kênh công việc là `work_item`, không lấy).
      const sql = query.latestOnly
        ? `SELECT ${projectColumns}, m.id, m.created_at, m.created_by, m.body, m.has_attachment
             FROM workspace_schema.projects p
             LEFT JOIN LATERAL (
               SELECT m.id, m.created_at, m.created_by, m.body, ${hasAttachment} AS has_attachment
                 FROM workspace_schema.chat_channels c
                 JOIN workspace_schema.chat_messages m ON m.channel_id = c.id
                WHERE c.entity_type = 'project' AND c.entity_id = p.id AND ${messageWhere.join(' AND ')}
                ORDER BY m.created_at DESC, m.id DESC
                LIMIT 1) m ON true
            WHERE ${projectWhere.join(' AND ')}${onlyWithMessage}
            ORDER BY p.code LIMIT ${limit}`
        : `SELECT ${projectColumns}, m.id, m.created_at, m.created_by, m.body, ${hasAttachment} AS has_attachment
             FROM workspace_schema.projects p
             LEFT JOIN workspace_schema.chat_channels c ON c.entity_type = 'project' AND c.entity_id = p.id
             LEFT JOIN workspace_schema.chat_messages m ON m.channel_id = c.id AND ${messageWhere.join(' AND ')}
            WHERE ${projectWhere.join(' AND ')}${onlyWithMessage}
            ORDER BY p.code, m.created_at, m.id LIMIT ${limit}`;
      const result = await pool.query<Row>(sql, values);
      openChatBodies(await messageCipher(pool), result.rows);
      return result.rows.map((row) => ({
        messageId: row.id ? str(row.id) : null,
        createdAt: row.created_at ? new Date(row.created_at as string | Date).toISOString() : null,
        projectId: str(row.project_id),
        projectCode: str(row.code),
        projectName: str(row.name),
        projectType: str(row.project_type),
        projectStatus: str(row.status),
        contractValue: row.contract_value === null || row.contract_value === undefined ? null : Number(row.contract_value),
        projectCreatedBy: row.project_created_by ? str(row.project_created_by) : null,
        projectOrgUnitId: row.org_unit_id ? str(row.org_unit_id) : null,
        senderUserId: row.created_by ? str(row.created_by) : null,
        body: row.body ? str(row.body) : '',
        hasAttachment: row.has_attachment === true,
      }));
    },

    myBlock: async (tenantId: string, userId: string, from: Date, to: Date, today: string) => {
      const pool = await this.poolFor(tenantId);
      // Ba con số trong một lượt đi lại; ba truy vấn riêng chỉ tốn ba vòng
      // mạng cho cùng một khối nhỏ ở đầu trang.
      //
      // "Hôm nay" nhận từ tầng ứng dụng theo múi giờ tenant, không dùng
      // `CURRENT_DATE`: máy chủ CSDL chạy UTC, nên từ 0 giờ tới 7 giờ sáng giờ
      // Việt Nam hai hàm cho hai ngày khác nhau, và khối này sẽ lệch một ngày
      // so với bảng quá hạn ngay bên dưới nó.
      const result = await pool.query<Row>(
        `SELECT
           (SELECT COUNT(*) FROM workspace_schema.work_items w
             WHERE ${mine('$1')}
               AND w.status NOT IN ('done','cancelled'))::text AS open_items,
           (SELECT COUNT(*) FROM workspace_schema.work_items w
             WHERE ${mine('$1')}
               AND w.status NOT IN ('done','cancelled')
               AND w.planned_end IS NOT NULL
               AND w.planned_end < $4::date)::text AS overdue_items,
           (SELECT COUNT(DISTINCT h.work_item_id)
              FROM workspace_schema.work_item_status_history h
             WHERE h.created_by = $1
               AND h.to_status = 'done'
               AND ${DONE_NOT_IN_DELETED_PROJECT}
               AND h.created_at BETWEEN $2 AND $3)::text AS completed_in_period`,
        [userId, from, to, today],
      );
      const row = result.rows[0];
      return {
        openItems: num(row?.open_items),
        overdueItems: num(row?.overdue_items),
        completedInPeriod: num(row?.completed_in_period),
      };
    },

    projectProgress: async (
      tenantId: string,
      projectIds: readonly string[],
      today: string,
    ): Promise<ProjectProgressRow[]> => {
      if (projectIds.length === 0) return [];
      const pool = await this.poolFor(tenantId);
      // Đếm bằng LEFT JOIN cộng FILTER thay vì ba truy vấn con: một lần quét
      // `idx_work_items_project_status` cho cả ba con số.
      const result = await pool.query<Row>(
        `SELECT p.id, p.code, p.name, p.status,
                p.progress_percent AS progress_percent,
                p.start_date, p.end_date,
                COUNT(w.id)::text AS total_items,
                COUNT(w.id) FILTER (WHERE w.status IN ('done','cancelled'))::text AS closed_items,
                COUNT(w.id) FILTER (
                  WHERE w.status NOT IN ('done','cancelled')
                    AND w.planned_end IS NOT NULL
                    AND w.planned_end < $2::date
                )::text AS overdue_items
           FROM workspace_schema.projects p
           LEFT JOIN workspace_schema.work_items w ON w.project_id = p.id
          WHERE p.id = ANY($1::uuid[]) AND p.deleted_at IS NULL
          GROUP BY p.id
          ORDER BY p.code`,
        [projectIds, today],
      );
      return result.rows.map((row) => ({
        projectId: str(row.id),
        projectCode: str(row.code),
        projectName: str(row.name),
        status: str(row.status) as ProjectStatus,
        progressPercent: num(row.progress_percent),
        totalItems: num(row.total_items),
        closedItems: num(row.closed_items),
        overdueItems: num(row.overdue_items),
        startDate: day(row.start_date),
        endDate: day(row.end_date),
      }));
    },

    workload: async (
      tenantId: string,
      projectIds: readonly string[],
      today: string,
      weekEnd: string,
      onlySelfUserId?: string,
    ): Promise<WorkloadRow[]> => {
      if (projectIds.length === 0) return [];
      const pool = await this.poolFor(tenantId);
      const values: unknown[] = [projectIds, today, weekEnd];
      // `member` và `viewer` không được nhìn khối lượng của đồng nghiệp;
      // điều kiện nằm trong SQL chứ không cắt sau khi lấy về.
      let selfClause = '';
      if (onlySelfUserId) {
        values.push(onlySelfUserId);
        selfClause = `AND w.assignee_user_id = $${values.length}`;
      }

      const result = await pool.query<Row>(
        `SELECT w.assignee_user_id,
                COUNT(*)::text AS open_items,
                COUNT(*) FILTER (
                  WHERE w.planned_end IS NOT NULL AND w.planned_end < $2::date
                )::text AS overdue_items,
                COUNT(*) FILTER (
                  WHERE w.planned_end BETWEEN $2::date AND $3::date
                )::text AS due_this_week,
                COALESCE(SUM(w.estimate_hours), 0)::text AS estimated_hours
           FROM workspace_schema.work_items w
          WHERE w.project_id = ANY($1::uuid[])
            AND w.status NOT IN ('done','cancelled')
            AND w.assignee_user_id IS NOT NULL
            ${selfClause}
          GROUP BY w.assignee_user_id
          ORDER BY COUNT(*) DESC`,
        values,
      );
      return result.rows.map((row) => ({
        userId: str(row.assignee_user_id),
        openItems: num(row.open_items),
        overdueItems: num(row.overdue_items),
        dueThisWeek: num(row.due_this_week),
        estimatedHours: num(row.estimated_hours),
      }));
    },

    overdue: async (
      tenantId: string,
      projectIds: readonly string[],
      today: string,
      onlySelfUserId: string | undefined,
      limit: number,
    ): Promise<OverdueRow[]> => {
      if (projectIds.length === 0) return [];
      const pool = await this.poolFor(tenantId);
      const values: unknown[] = [projectIds, today];
      let selfClause = '';
      if (onlySelfUserId) {
        values.push(onlySelfUserId);
        selfClause = `AND ${mine(`$${values.length}`)}`;
      }
      values.push(limit);

      const result = await pool.query<Row>(
        `SELECT w.id, w.code, w.title, w.assignee_user_id, w.planned_end, w.status,
                p.code AS project_code, p.name AS project_name,
                ($2::date - w.planned_end)::text AS days_late
           FROM workspace_schema.work_items w
           JOIN workspace_schema.projects p ON p.id = w.project_id AND p.deleted_at IS NULL
          WHERE w.project_id = ANY($1::uuid[])
            AND w.status NOT IN ('done','cancelled')
            AND w.planned_end IS NOT NULL
            AND w.planned_end < $2::date
            ${selfClause}
          ORDER BY w.planned_end
          LIMIT $${values.length}`,
        values,
      );
      return result.rows.map((row) => ({
        workItemId: str(row.id),
        code: str(row.code),
        title: str(row.title),
        projectCode: str(row.project_code),
        projectName: str(row.project_name),
        assigneeUserId: opt(row.assignee_user_id),
        plannedEnd: day(row.planned_end) as string,
        daysLate: num(row.days_late),
        status: str(row.status) as WorkItemStatus,
      }));
    },

    analytics: async (tenantId: string, query: ReportAnalyticsQuery) => {
      const empty = {
        kpis: {
          createdItems: 0,
          completedItems: 0,
          completedOnTime: 0,
          completedLate: 0,
          openItems: 0,
          overdueItems: 0,
          completedHours: 0,
        },
        previous: { createdItems: 0, completedItems: 0, completedOnTime: 0, completedLate: 0 },
      };
      if (query.projectIds.length === 0) {
        return { ...empty, trend: [], statusBreakdown: [], priorityBreakdown: [] };
      }
      const pool = await this.poolFor(tenantId);
      const done = `w.status = 'done'`;
      const onTime = `(w.planned_end IS NULL OR w.actual_end <= w.planned_end)`;
      const late = `(w.planned_end IS NOT NULL AND w.actual_end > w.planned_end)`;
      const open = `w.status NOT IN ('done','cancelled')`;

      // Chỉ số kỳ này và kỳ trước trong một lượt quét: cùng một tập việc, chỉ khác điều kiện ngày.
      // Mỗi truy vấn dựng danh sách tham số riêng: Postgres từ chối tham số thừa không dùng tới.
      const kpiQuery = (() => {
        const { values, where, at } = reportParams(query);
        const created = `(w.created_at AT TIME ZONE ${at(query.timezone)})::date`;
        const from = at(query.fromDay);
        const to = at(query.toDay);
        const prevFrom = at(query.previousFromDay);
        const prevTo = at(query.previousToDay);
        const today = at(query.today);
        return pool.query<Row>(
          `SELECT
             COUNT(*) FILTER (WHERE ${created} BETWEEN ${from}::date AND ${to}::date)::text AS created,
             COUNT(*) FILTER (WHERE ${done} AND w.actual_end BETWEEN ${from}::date AND ${to}::date)::text
               AS completed,
             COUNT(*) FILTER (WHERE ${done} AND w.actual_end BETWEEN ${from}::date AND ${to}::date
                                AND ${onTime})::text AS on_time,
             COUNT(*) FILTER (WHERE ${done} AND w.actual_end BETWEEN ${from}::date AND ${to}::date
                                AND ${late})::text AS late,
             COALESCE(SUM(w.estimate_hours) FILTER (
               WHERE ${done} AND w.actual_end BETWEEN ${from}::date AND ${to}::date), 0)::text AS completed_hours,
             COUNT(*) FILTER (WHERE ${open})::text AS open_items,
             COUNT(*) FILTER (WHERE ${open} AND w.planned_end < ${today}::date)::text AS overdue_items,
             COUNT(*) FILTER (WHERE ${created} BETWEEN ${prevFrom}::date AND ${prevTo}::date)::text AS prev_created,
             COUNT(*) FILTER (WHERE ${done} AND w.actual_end BETWEEN ${prevFrom}::date AND ${prevTo}::date)::text
               AS prev_completed,
             COUNT(*) FILTER (WHERE ${done} AND w.actual_end BETWEEN ${prevFrom}::date AND ${prevTo}::date
                                AND ${onTime})::text AS prev_on_time,
             COUNT(*) FILTER (WHERE ${done} AND w.actual_end BETWEEN ${prevFrom}::date AND ${prevTo}::date
                                AND ${late})::text AS prev_late
            FROM workspace_schema.work_items w
           WHERE ${where.join(' AND ')}`,
          values,
        );
      })();

      // Xu hướng: mỗi sự kiện (tạo, xong, lỡ hạn) rơi vào cột của ngày nó xảy ra; cột trống vẫn có mặt nhờ
      // generate_series, để biểu đồ không bị co lại ở những quãng không có việc.
      const trendQuery = (() => {
        const { values, where, at } = reportParams(query);
        const created = `(w.created_at AT TIME ZONE ${at(query.timezone)})::date`;
        const from = at(query.fromDay);
        const to = at(query.toDay);
        const today = at(query.today);
        const granularity = at(query.granularity);
        const bucket = (day: string) => `date_trunc(${granularity}, (${day})::timestamp)::date`;
        const scoped = where.join(' AND ');
        return pool.query<Row>(
          `WITH ev AS (
             SELECT ${bucket(created)} AS b, 1 AS c, 0 AS d, 0 AS m
               FROM workspace_schema.work_items w
              WHERE ${scoped} AND ${created} BETWEEN ${from}::date AND ${to}::date
             UNION ALL
             SELECT ${bucket('w.actual_end')}, 0, 1, 0
               FROM workspace_schema.work_items w
              WHERE ${scoped} AND ${done} AND w.actual_end BETWEEN ${from}::date AND ${to}::date
             UNION ALL
             SELECT ${bucket('w.planned_end')}, 0, 0, 1
               FROM workspace_schema.work_items w
              WHERE ${scoped}
                AND w.planned_end BETWEEN ${from}::date AND LEAST(${to}::date, ${today}::date - 1)
                AND (${open} OR (${done} AND ${late}))
           )
           SELECT to_char(g, 'YYYY-MM-DD') AS start,
                  COALESCE(SUM(ev.c), 0)::text AS created,
                  COALESCE(SUM(ev.d), 0)::text AS completed,
                  COALESCE(SUM(ev.m), 0)::text AS missed
             FROM generate_series(date_trunc(${granularity}, ${from}::date::timestamp),
                                  ${to}::date::timestamp,
                                  ('1 ' || ${granularity})::interval) g
             LEFT JOIN ev ON ev.b = g::date
            GROUP BY g
            ORDER BY g`,
          values,
        );
      })();

      const breakdown = (column: 'status' | 'priority', onlyOpen: boolean) => {
        const { values, where } = reportParams(query);
        return pool.query<Row>(
          `SELECT w.${column} AS key, COUNT(*)::text AS count
             FROM workspace_schema.work_items w
            WHERE ${where.join(' AND ')} ${onlyOpen ? `AND ${open}` : ''}
            GROUP BY w.${column}`,
          values,
        );
      };
      const statusQuery = breakdown('status', false);
      // Độ ưu tiên chỉ có ý nghĩa với việc còn mở.
      const priorityQuery = breakdown('priority', true);

      const [kpi, trend, status, priority] = await Promise.all([
        kpiQuery,
        trendQuery,
        statusQuery,
        priorityQuery,
      ]);
      const row = kpi.rows[0] ?? {};
      return {
        kpis: {
          createdItems: num(row.created),
          completedItems: num(row.completed),
          completedOnTime: num(row.on_time),
          completedLate: num(row.late),
          openItems: num(row.open_items),
          overdueItems: num(row.overdue_items),
          completedHours: num(row.completed_hours),
        },
        previous: {
          createdItems: num(row.prev_created),
          completedItems: num(row.prev_completed),
          completedOnTime: num(row.prev_on_time),
          completedLate: num(row.prev_late),
        },
        trend: trend.rows.map((entry) => ({
          start: str(entry.start),
          created: num(entry.created),
          completed: num(entry.completed),
          missedDeadline: num(entry.missed),
        })),
        statusBreakdown: status.rows.map((entry) => ({ key: str(entry.key), count: num(entry.count) })),
        priorityBreakdown: priority.rows.map((entry) => ({ key: str(entry.key), count: num(entry.count) })),
      };
    },

    performance: async (tenantId: string, query: ReportAnalyticsQuery): Promise<PerformanceRow[]> => {
      if (query.projectIds.length === 0) return [];
      const pool = await this.poolFor(tenantId);
      // Hiệu suất tính theo người phụ trách (không tính người cùng làm), để mỗi việc chỉ thuộc về một người.
      const values: unknown[] = [query.projectIds, query.fromDay, query.toDay, query.today];
      let selfClause = '';
      if (query.userId) {
        values.push(query.userId);
        selfClause = `AND w.assignee_user_id = $${values.length}`;
      }
      const completed = `w.status = 'done' AND w.actual_end BETWEEN $2::date AND $3::date`;
      const late = `w.planned_end IS NOT NULL AND w.actual_end > w.planned_end`;
      const open = `w.status NOT IN ('done','cancelled')`;
      const result = await pool.query<Row>(
        `SELECT w.assignee_user_id,
                COUNT(*) FILTER (WHERE ${completed})::text AS completed,
                COUNT(*) FILTER (WHERE ${completed} AND NOT (${late}))::text AS on_time,
                COUNT(*) FILTER (WHERE ${completed} AND ${late})::text AS late,
                COALESCE(ROUND(AVG(w.actual_end - w.planned_end) FILTER (WHERE ${completed} AND ${late}), 1), 0)::text
                  AS average_days_late,
                COALESCE(SUM(w.estimate_hours) FILTER (WHERE ${completed}), 0)::text AS completed_hours,
                COUNT(*) FILTER (WHERE ${open})::text AS open_items,
                COUNT(*) FILTER (WHERE ${open} AND w.planned_end < $4::date)::text AS overdue_items
           FROM workspace_schema.work_items w
          WHERE w.project_id = ANY($1::uuid[])
            AND w.assignee_user_id IS NOT NULL
            ${selfClause}
          GROUP BY w.assignee_user_id
         HAVING COUNT(*) FILTER (WHERE ${completed}) > 0 OR COUNT(*) FILTER (WHERE ${open}) > 0
          ORDER BY COUNT(*) FILTER (WHERE ${completed}) DESC, COUNT(*) FILTER (WHERE ${open}) DESC`,
        values,
      );
      return result.rows.map((row) => ({
        userId: str(row.assignee_user_id),
        completedItems: num(row.completed),
        completedOnTime: num(row.on_time),
        completedLate: num(row.late),
        averageDaysLate: num(row.average_days_late),
        completedHours: num(row.completed_hours),
        openItems: num(row.open_items),
        overdueItems: num(row.overdue_items),
      }));
    },

    groups: async (tenantId: string, query: ReportAnalyticsQuery) => {
      if (query.projectIds.length === 0) return { byGroup: [], byTag: [] };
      const pool = await this.poolFor(tenantId);
      const values: unknown[] = [query.projectIds, query.fromDay, query.toDay, query.today];
      // Bộ lọc người đặt trong điều kiện JOIN: dự án không có việc của người đó vẫn được đếm là một dự án.
      let personClause = '';
      if (query.userId) {
        values.push(query.userId);
        personClause = `AND ${mine(`$${values.length}`)}`;
      }
      // Số liệu theo từng dự án trước, rồi mới gom: trung bình tiến độ là trung bình của các dự án, không bị
      // dự án nhiều việc kéo lệch.
      const perProject = `
        SELECT p.id, COALESCE(trim(p.project_type), '') AS grp,
               p.progress_percent AS progress_percent,
               COUNT(w.id) AS total,
               COUNT(w.id) FILTER (WHERE w.status IN ('done','cancelled')) AS closed,
               COUNT(w.id) FILTER (WHERE w.status NOT IN ('done','cancelled')) AS open,
               COUNT(w.id) FILTER (WHERE w.status NOT IN ('done','cancelled')
                                     AND w.planned_end < $4::date) AS overdue,
               COUNT(w.id) FILTER (WHERE w.status = 'done'
                                     AND w.actual_end BETWEEN $2::date AND $3::date) AS completed
          FROM workspace_schema.projects p
          LEFT JOIN workspace_schema.work_items w ON w.project_id = p.id ${personClause}
         WHERE p.id = ANY($1::uuid[]) AND p.deleted_at IS NULL
         GROUP BY p.id`;
      const totals = `COUNT(*)::text AS project_count,
                      SUM(per.total)::text AS total_items,
                      SUM(per.closed)::text AS closed_items,
                      SUM(per.open)::text AS open_items,
                      SUM(per.overdue)::text AS overdue_items,
                      SUM(per.completed)::text AS completed_items,
                      ROUND(AVG(per.progress_percent))::text AS progress_percent`;
      const [groups, tags] = await Promise.all([
        pool.query<Row>(
          `WITH per AS (${perProject})
           SELECT per.grp AS key, ${totals}
             FROM per
             LEFT JOIN workspace_schema.project_groups g ON lower(g.name) = lower(per.grp)
            GROUP BY per.grp
            ORDER BY (per.grp = ''), MIN(g.sort_order), per.grp`,
          values,
        ),
        pool.query<Row>(
          `WITH per AS (${perProject})
           SELECT t.id AS key, t.name AS label, t.color, ${totals}
             FROM per
             JOIN workspace_schema.entity_tags et ON et.entity_type = 'project' AND et.entity_id = per.id
             JOIN workspace_schema.tags t ON t.id = et.tag_id
            GROUP BY t.id, t.name, t.color
            ORDER BY COUNT(*) DESC, t.name`,
          values,
        ),
      ]);
      const toRow = (row: Row): ReportGroupRow => ({
        key: str(row.key),
        label: str(row.label ?? row.key),
        ...(row.color ? { color: str(row.color) } : {}),
        projectCount: num(row.project_count),
        totalItems: num(row.total_items),
        closedItems: num(row.closed_items),
        openItems: num(row.open_items),
        overdueItems: num(row.overdue_items),
        completedInPeriod: num(row.completed_items),
        progressPercent: num(row.progress_percent),
      });
      return { byGroup: groups.rows.map(toRow), byTag: tags.rows.map(toRow) };
    },

    items: async (tenantId: string, query: ReportItemsQuery): Promise<ReportItemList> => {
      if (query.projectIds.length === 0) return { items: [], truncated: false };
      const pool = await this.poolFor(tenantId);
      const { values, where, at } = reportParams(query);
      // Chỉ thêm tham số mà loại danh sách đang chọn thật sự dùng: Postgres từ chối tham số thừa.
      const open = `w.status NOT IN ('done','cancelled')`;
      const late = `(w.planned_end IS NOT NULL AND w.actual_end > w.planned_end)`;
      const completed = () =>
        `w.status = 'done' AND w.actual_end BETWEEN ${at(query.fromDay)}::date AND ${at(query.toDay)}::date`;
      const byKind: Record<ReportItemKind, () => string> = {
        all: () => 'TRUE',
        open: () => open,
        overdue: () => `${open} AND w.planned_end < ${at(query.today)}::date`,
        dueThisWeek: () =>
          `${open} AND w.planned_end BETWEEN ${at(query.today)}::date AND ${at(query.weekEnd)}::date`,
        created: () =>
          `(w.created_at AT TIME ZONE ${at(query.timezone)})::date
             BETWEEN ${at(query.fromDay)}::date AND ${at(query.toDay)}::date`,
        completed,
        completedOnTime: () => `${completed()} AND NOT ${late}`,
        completedLate: () => `${completed()} AND ${late}`,
        missedDeadline: () =>
          `w.planned_end BETWEEN ${at(query.fromDay)}::date
                             AND LEAST(${at(query.toDay)}::date, ${at(query.today)}::date - 1)
           AND (${open} OR (w.status = 'done' AND ${late}))`,
      };
      where.push(byKind[query.kind]());
      if (query.assigneeUserId) where.push(`w.assignee_user_id = ${at(query.assigneeUserId)}`);
      if (query.status) where.push(`w.status = ${at(query.status)}`);
      if (query.priority) where.push(`w.priority = ${at(query.priority)}`);
      const limit = at(query.limit + 1);

      const result = await pool.query<Row>(
        `SELECT w.id, w.project_id, p.code AS project_code, w.code, w.title, w.assignee_user_id,
                w.status, w.priority, w.planned_end, w.actual_end
           FROM workspace_schema.work_items w
           JOIN workspace_schema.projects p ON p.id = w.project_id AND p.deleted_at IS NULL
          WHERE ${where.join(' AND ')}
          ORDER BY w.planned_end NULLS LAST, p.code, w.code
          LIMIT ${limit}`,
        values,
      );
      const rows = result.rows.slice(0, query.limit);
      return {
        truncated: result.rows.length > query.limit,
        items: rows.map((row) => ({
          workItemId: str(row.id),
          projectId: str(row.project_id),
          projectCode: str(row.project_code),
          code: str(row.code),
          title: str(row.title),
          assigneeUserId: opt(row.assignee_user_id),
          status: str(row.status) as WorkItemStatus,
          priority: str(row.priority) as WorkItemPriority,
          plannedEnd: day(row.planned_end),
          actualEnd: day(row.actual_end),
        })),
      };
    },
  };

  readonly procedureRequest = {
    listByProject: async (tenantId: string, projectId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${PROCEDURE_REQUEST_COLUMNS} FROM workspace_schema.work_item_procedure_requests
          WHERE project_id = $1`,
        [projectId],
      );
      return result.rows.map(mapProcedureRequest);
    },

    request: async (
      tenantId: string,
      actorUserId: string,
      input: WorkItemProcedureRequestDraft & {
        workItemId: string;
        workItemCode: string;
        projectId: string;
        title: string;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        // Việc tạo ở dạng "Thủ công" mà người dùng mở quy trình cho nó (nút
        // "Quy trình" trên đầu công việc): từ giờ nó chạy theo hồ sơ.
        await client.query(
          `UPDATE workspace_schema.work_items
              SET execution_type = 'procedure', updated_at = now()
            WHERE id = $1 AND execution_type <> 'procedure'`,
          [input.workItemId],
        );
        return writeProcedureRequest(client, tenantId, actorUserId, input);
      });
    },

    markStarted: async (
      tenantId: string,
      input: { workItemId: string; instanceId: string; instanceCode: string; title: string; status: string },
    ) => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        const item = await client.query<Row>(
          `SELECT project_id, created_by FROM workspace_schema.work_items WHERE id = $1`,
          [input.workItemId],
        );
        const row = item.rows[0];
        // Công việc đã bị xoá trong lúc chờ: không còn gì để gắn.
        if (!row) return;
        await writeExternalRef(client, str(row.created_by), {
          entityType: 'work_item',
          entityId: input.workItemId,
          projectId: str(row.project_id),
          moduleKey: 'procedure-engine',
          externalId: input.instanceId,
          externalCode: input.instanceCode,
          launchUrl: procedureLaunchUrl(input.instanceId),
          cachedLabel: input.title,
          cachedStatus: input.status,
        });
        await client.query(
          `UPDATE workspace_schema.work_item_procedure_requests
              SET status = 'started', instance_id = $2, error = NULL, updated_at = now()
            WHERE work_item_id = $1`,
          [input.workItemId, input.instanceId],
        );
      });
    },

    revertToManual: async (tenantId: string, workItemId: string) => {
      const pool = await this.poolFor(tenantId);
      await pool.query(
        `UPDATE workspace_schema.work_items
            SET execution_type = 'manual', updated_at = now()
          WHERE id = $1 AND execution_type = 'procedure'`,
        [workItemId],
      );
    },

    replaceStarted: async (
      tenantId: string,
      input: {
        workItemId: string;
        previousInstanceId: string;
        definitionId: string;
        instanceId: string;
        instanceCode: string;
        title: string;
        status: string;
        actorUserId: string;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const item = await client.query<Row>(
          `SELECT project_id FROM workspace_schema.work_items WHERE id = $1`,
          [input.workItemId],
        );
        const row = item.rows[0];
        if (!row) throw new WorkspaceValidationError('Công việc không còn tồn tại.');
        // Con trỏ hồ sơ cũ bỏ đi; `<> $3` giữ nguyên khi chạy lại với cùng hồ sơ mới.
        await client.query(
          `DELETE FROM workspace_schema.external_references
            WHERE entity_type = 'work_item' AND entity_id = $1
              AND module_key = 'procedure-engine' AND external_id = $2
              AND external_id <> $3`,
          [input.workItemId, input.previousInstanceId, input.instanceId],
        );
        await writeExternalRef(client, input.actorUserId, {
          entityType: 'work_item',
          entityId: input.workItemId,
          projectId: str(row.project_id),
          moduleKey: 'procedure-engine',
          externalId: input.instanceId,
          externalCode: input.instanceCode,
          launchUrl: procedureLaunchUrl(input.instanceId),
          cachedLabel: input.title,
          cachedStatus: input.status,
        });
        const result = await client.query<Row>(
          `INSERT INTO workspace_schema.work_item_procedure_requests
             (work_item_id, project_id, definition_id, status, instance_id, requested_by)
           VALUES ($1, $2, $3, 'started', $4, $5)
           ON CONFLICT (work_item_id)
           DO UPDATE SET definition_id = EXCLUDED.definition_id,
                         status        = 'started',
                         instance_id   = EXCLUDED.instance_id,
                         error         = NULL,
                         updated_at    = now()
           RETURNING ${PROCEDURE_REQUEST_COLUMNS}`,
          [input.workItemId, str(row.project_id), input.definitionId, input.instanceId, input.actorUserId],
        );
        return mapProcedureRequest(result.rows[0] as Row);
      });
    },

    markRejected: async (tenantId: string, workItemId: string, reason: string) => {
      const pool = await this.poolFor(tenantId);
      // Đã mở được hồ sơ (started) thì một lời từ chối đến muộn không đè lên.
      await pool.query(
        `UPDATE workspace_schema.work_item_procedure_requests
            SET status = 'rejected', error = $2, updated_at = now()
          WHERE work_item_id = $1 AND status <> 'started'`,
        [workItemId, reason.slice(0, 1000)],
      );
    },
  };

  readonly fleetTransport = createFleetTransportStore((tenantId) => this.poolFor(tenantId));

  readonly integration = {
    emit: async (tenantId: string, input: OutboxInput) => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, (client) => writeOutbox(client, tenantId, input));
    },
  };

  readonly roleDefinition = {
    list: async (tenantId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT d.key, d.name, d.permissions, d.is_system, d.sort_order,
                (SELECT COUNT(*) FROM workspace_schema.project_members m WHERE m.role = d.key)::int
                  AS member_count
           FROM workspace_schema.project_role_definitions d
          ORDER BY d.sort_order, d.created_at, d.key`,
      );
      return result.rows.map((row) => ({
        key: str(row.key),
        name: str(row.name),
        permissions: (Array.isArray(row.permissions) ? row.permissions : []).map(String) as ProjectPermission[],
        isSystem: row.is_system === true,
        sortOrder: num(row.sort_order),
        memberCount: num(row.member_count),
      }));
    },
    create: async (
      tenantId: string,
      actorUserId: string,
      input: { readonly key: string; readonly name: string; readonly permissions: readonly ProjectPermission[] },
    ): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await pool.query(
        `INSERT INTO workspace_schema.project_role_definitions
                (key, name, permissions, is_system, sort_order, created_by, updated_by)
         VALUES ($1, $2, $3::text[], false,
                 COALESCE((SELECT max(sort_order) + 1 FROM workspace_schema.project_role_definitions), 100),
                 $4, $4)`,
        [input.key, input.name, [...input.permissions], actorUserId],
      );
    },
    update: async (
      tenantId: string,
      actorUserId: string,
      key: string,
      input: { readonly name: string; readonly permissions: readonly ProjectPermission[] },
    ): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await pool.query(
        `UPDATE workspace_schema.project_role_definitions
            SET name = $2, permissions = $3::text[], updated_by = $4, updated_at = now()
          WHERE key = $1`,
        [key, input.name, [...input.permissions], actorUserId],
      );
    },
    remove: async (tenantId: string, key: string): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await pool.query(
        `DELETE FROM workspace_schema.project_role_definitions WHERE key = $1 AND is_system = false`,
        [key],
      );
    },
  };

  readonly projectGroup = {
    list: async (tenantId: string): Promise<ProjectGroup[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT g.id, g.name, g.sort_order, g.code,
                (SELECT COUNT(*) FROM workspace_schema.projects p WHERE p.project_type = g.name AND p.deleted_at IS NULL)::int
                  AS project_count
           FROM workspace_schema.project_groups g
          ORDER BY g.sort_order, lower(g.name)`,
      );
      return result.rows.map((row) => ({
        id: str(row.id),
        name: str(row.name),
        sortOrder: num(row.sort_order),
        ...(row.code ? { code: str(row.code) } : {}),
        projectCount: num(row.project_count),
      }));
    },
    create: async (tenantId: string, actorUserId: string, name: string, code: string | null): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await pool.query(
        `INSERT INTO workspace_schema.project_groups (name, code, created_by, updated_by)
         VALUES ($1, $2, $3, $3)`,
        [name, code, actorUserId],
      );
    },
    rename: async (
      tenantId: string,
      actorUserId: string,
      id: string,
      name: string,
      code?: string | null,
    ): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        const before = await client.query<Row>(
          `SELECT name FROM workspace_schema.project_groups WHERE id = $1 FOR UPDATE`,
          [id],
        );
        const previous = before.rows[0] ? str(before.rows[0].name) : undefined;
        if (previous === undefined) return;
        if (code !== undefined) {
          await client.query(
            `UPDATE workspace_schema.project_groups
                SET code = $2, updated_by = $3, updated_at = now()
              WHERE id = $1`,
            [id, code, actorUserId],
          );
        }
        if (previous === name) return;
        await client.query(
          `UPDATE workspace_schema.project_groups
              SET name = $2, updated_by = $3, updated_at = now()
            WHERE id = $1`,
          [id, name, actorUserId],
        );
        await client.query(
          `UPDATE workspace_schema.projects SET project_type = $2, updated_at = now()
            WHERE project_type = $1`,
          [previous, name],
        );
      });
    },
    remove: async (tenantId: string, id: string): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        const removed = await client.query<Row>(
          `DELETE FROM workspace_schema.project_groups WHERE id = $1 RETURNING name`,
          [id],
        );
        const name = removed.rows[0] ? str(removed.rows[0].name) : undefined;
        if (name === undefined) return;
        await client.query(
          `UPDATE workspace_schema.projects SET project_type = NULL, updated_at = now()
            WHERE project_type = $1`,
          [name],
        );
      });
    },
  };

  /** Nhật ký hành động nhạy cảm, chỉ ghi thêm (bảng `workspace_audit_log`, migration 0051). */
  readonly audit = {
    record: async (tenantId: string, entry: WorkspaceAuditEntry): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await pool.query(
        `INSERT INTO workspace_schema.workspace_audit_log (actor_id, action, entity_type, entity_id, summary)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [entry.actorUserId, entry.action, entry.entityType, entry.entityId ?? null, JSON.stringify(entry.summary ?? {})],
      );
    },
  };

  readonly settings = {
    get: async (tenantId: string, key: string): Promise<unknown> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT value FROM workspace_schema.workspace_settings WHERE key = $1`,
        [key],
      );
      return result.rows[0]?.value;
    },
    set: async (tenantId: string, key: string, value: unknown, actorUserId: string): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await pool.query(
        `INSERT INTO workspace_schema.workspace_settings (key, value, updated_by, updated_at)
         VALUES ($1, $2::jsonb, $3, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [key, JSON.stringify(value), actorUserId],
      );
    },
    prioritiesInUse: async (tenantId: string, priorities: readonly string[]): Promise<string[]> => {
      if (priorities.length === 0) return [];
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT priority FROM workspace_schema.work_items WHERE priority = ANY($1::varchar[])
         UNION
         SELECT priority FROM workspace_schema.standalone_tasks WHERE priority = ANY($1::varchar[])`,
        [priorities],
      );
      return result.rows.map((row) => str(row.priority));
    },
  };

  readonly workdayRules = {
    list: async (tenantId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT kind, label, rank, units, updated_at FROM workspace_schema.workday_rules
          ORDER BY rank NULLS LAST, kind`,
      );
      return result.rows.map((row) => ({
        kind: str(row.kind),
        label: str(row.label),
        rank: row.rank == null ? null : num(row.rank),
        units: num(row.units),
        updatedAt: iso(row.updated_at),
      }));
    },
    replace: async (
      tenantId: string,
      actorUserId: string,
      input: {
        readonly order: readonly WorkdayRuleKind[];
        readonly units: Readonly<Record<WorkdayRuleKind, number>>;
        readonly normalUnits: number;
      },
    ): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        for (const [index, kind] of input.order.entries()) {
          await client.query(
            `UPDATE workspace_schema.workday_rules
                SET rank = $2, units = $3, updated_by = $4, updated_at = now()
              WHERE kind = $1`,
            [kind, index + 1, input.units[kind], actorUserId],
          );
        }
        await client.query(
          `UPDATE workspace_schema.workday_rules
              SET units = $1, updated_by = $2, updated_at = now()
            WHERE kind = 'normal'`,
          [input.normalUnits, actorUserId],
        );
      });
    },
  };

  readonly projectRequest = {
    listByProject: async (tenantId: string, projectId: string): Promise<ProjectRequest[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${PROJECT_REQUEST_COLUMNS}
           FROM workspace_schema.project_requests r
           -- Mã DT của đơn công tác đã kéo đơn này vào dự án (cùng dự án).
           LEFT JOIN workspace_schema.project_requests via
             ON via.project_id = r.project_id AND via.source_module = r.source_module
            AND via.source_kind = r.linked_via_kind AND via.source_id = r.linked_via_source_id
          WHERE r.project_id = $1
          ORDER BY r.submitted_at DESC, r.code DESC`,
        [projectId],
      );
      return result.rows.map(mapProjectRequest);
    },

    findById: async (tenantId: string, id: string): Promise<ProjectRequest | undefined> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${PROJECT_REQUEST_COLUMNS}
           FROM workspace_schema.project_requests r
           LEFT JOIN workspace_schema.project_requests via
             ON via.project_id = r.project_id AND via.source_module = r.source_module
            AND via.source_kind = r.linked_via_kind AND via.source_id = r.linked_via_source_id
          WHERE r.id = $1`,
        [id],
      );
      const row = result.rows[0];
      return row ? mapProjectRequest(row) : undefined;
    },

    /**
     * Ghi yêu cầu huỷ hiệu lực và phát sự kiện cho module nguồn trong cùng
     * transaction. Trạng thái đơn chỉ đổi khi module nguồn báo REVERSED.
     */
    requestReversal: async (
      tenantId: string,
      input: ProjectRequestReversalRequestedPayload,
    ): Promise<void> => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        await client.query(
          `UPDATE workspace_schema.project_requests
              SET reversal_requested_at = now(), reversal_requested_by = $2,
                  reversal_requested_name = $3, reversal_reason = $4,
                  adjustment_requested = $5, reversal_error = NULL, updated_at = now()
            WHERE id = $1`,
          [
            input.projectRequestId,
            input.requestedBy,
            input.requestedByName ?? null,
            input.reason,
            input.createAdjustment,
          ],
        );
        await writeOutbox(client, tenantId, {
          type: WORKSPACE_PROJECT_REQUEST_REVERSAL_REQUESTED,
          aggregateType: 'workspace-project-request',
          aggregateId: input.projectRequestId,
          payload: { ...input },
        });
      });
    },
  };

  readonly externalRef = {
    listByEntity: async (
      tenantId: string,
      entityType: 'project' | 'work_item',
      entityId: string,
    ): Promise<ExternalReference[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${EXTERNAL_REF_COLUMNS} FROM workspace_schema.external_references
          WHERE entity_type = $1 AND entity_id = $2
          ORDER BY created_at`,
        [entityType, entityId],
      );
      return result.rows.map(mapExternalRef);
    },

    listByProject: async (tenantId: string, projectId: string): Promise<ExternalReference[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${EXTERNAL_REF_COLUMNS} FROM workspace_schema.external_references
          WHERE project_id = $1
          ORDER BY created_at`,
        [projectId],
      );
      return result.rows.map(mapExternalRef);
    },

    findById: async (tenantId: string, referenceId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${EXTERNAL_REF_COLUMNS} FROM workspace_schema.external_references WHERE id = $1`,
        [referenceId],
      );
      const row = result.rows[0];
      return row ? mapExternalRef(row) : undefined;
    },

    upsert: async (
      tenantId: string,
      actorUserId: string,
      input: {
        entityType: 'project' | 'work_item';
        entityId: string;
        projectId: string;
        moduleKey: ExternalModuleKey;
        externalId: string;
        externalCode?: string | null;
        launchUrl: string;
        cachedLabel?: string | null;
        cachedStatus?: string | null;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      return writeExternalRef(pool, actorUserId, input);
    },

    findByExternalId: async (tenantId: string, moduleKey: ExternalModuleKey, externalId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        // Mới nhất trước: lúc đổi công việc liên kết có một quãng hồ sơ trỏ cả công việc cũ lẫn mới
        // (công việc cũ chưa xoá); liên kết mới mới là liên kết đúng.
        `SELECT ${EXTERNAL_REF_COLUMNS} FROM workspace_schema.external_references
          WHERE module_key = $1 AND external_id = $2 AND allocation_key IS NULL
          ORDER BY created_at DESC LIMIT 1`,
        [moduleKey, externalId],
      );
      const row = result.rows[0];
      return row ? mapExternalRef(row) : undefined;
    },
    /** Mọi con trỏ tới một hồ sơ: công việc chính và công việc ở các dự án phụ (hồ sơ nhiều dự án). Cũ trước. */
    listByExternalId: async (tenantId: string, moduleKey: ExternalModuleKey, externalId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${EXTERNAL_REF_COLUMNS} FROM workspace_schema.external_references
          WHERE module_key = $1 AND external_id = $2 ORDER BY created_at, id`,
        [moduleKey, externalId],
      );
      return result.rows.map(mapExternalRef);
    },

    refreshCache: async (
      tenantId: string,
      updates: readonly { id: string; cachedLabel?: string | null; cachedStatus?: string | null }[],
    ) => {
      if (updates.length === 0) return;
      const pool = await this.poolFor(tenantId);
      // Một câu cho cả lô bằng `unnest`, không phải N câu riêng lẻ.
      await pool.query(
        `UPDATE workspace_schema.external_references AS r
            SET cached_label  = COALESCE(v.label, r.cached_label),
                cached_status = COALESCE(v.status, r.cached_status),
                synced_at     = now(),
                updated_at    = now()
           FROM (SELECT unnest($1::uuid[]) AS id,
                        unnest($2::text[]) AS label,
                        unnest($3::text[]) AS status) AS v
          WHERE r.id = v.id`,
        [
          updates.map((entry) => entry.id),
          updates.map((entry) => entry.cachedLabel ?? null),
          updates.map((entry) => entry.cachedStatus ?? null),
        ],
      );
    },

    remove: async (tenantId: string, referenceId: string) => {
      const pool = await this.poolFor(tenantId);
      // Xoá cứng có chủ đích: dòng này chỉ là một liên kết. Gỡ con trỏ KHÔNG
      // tác động gì tới hồ sơ gốc ở module kia.
      await pool.query(`DELETE FROM workspace_schema.external_references WHERE id = $1`, [
        referenceId,
      ]);
    },
  };

  readonly finance = {
    contractValues: async (
      tenantId: string,
      projectIds: readonly string[],
    ): Promise<Map<string, number | null>> => {
      if (projectIds.length === 0) return new Map();
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, contract_value FROM workspace_schema.projects WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
        [projectIds],
      );
      return new Map(result.rows.map((row) => [str(row.id), optNum(row.contract_value) ?? null]));
    },
    inputs: async (
      tenantId: string,
      projectIds: readonly string[],
    ): Promise<Map<string, FinanceInputs>> => {
      if (projectIds.length === 0) return new Map();
      const pool = await this.poolFor(tenantId);
      // Một truy vấn cho cả danh sách dự án: trang Báo cáo cộng hàng chục dự
      // án, gọi từng cái là hàng chục lượt đi lại. `LEFT JOIN` để dự án chưa
      // có công việc nào vẫn trả một dòng với tổng bằng 0.
      // Hai phép SUM chạy bằng index-only scan trên `idx_work_items_project_costs`.
      const result = await pool.query<Row>(
        `SELECT p.id, p.contract_value, p.budget, p.committed_cost, p.forecast_cost_override,
                COALESCE(SUM(w.actual_cost), 0)::text AS actual_cost,
                -- Chỉ phần dự toán CHƯA chi, khớp remainingEstimateOf: cộng
                -- nguyên dự toán thì khoản đã chi bị tính hai lần trong chi phí
                -- dự kiến (một lần ở thực tế, một lần ở dự toán còn lại).
                COALESCE(SUM(GREATEST(w.estimated_cost - w.actual_cost, 0))
                           FILTER (WHERE w.status NOT IN ('done','cancelled')), 0)::text
                  AS remaining_estimate
           FROM workspace_schema.projects p
           LEFT JOIN workspace_schema.work_items w ON w.project_id = p.id
          WHERE p.id = ANY($1::uuid[]) AND p.deleted_at IS NULL
          GROUP BY p.id`,
        [projectIds],
      );
      return new Map(
        result.rows.map((row) => [
          str(row.id),
          {
            // `numeric` về client thành chuỗi; đổi sang số ngay tại biên.
            contractValue: optNum(row.contract_value) ?? null,
            budget: optNum(row.budget) ?? null,
            committedCost: num(row.committed_cost),
            forecastCostOverride: optNum(row.forecast_cost_override) ?? null,
            actualCost: num(row.actual_cost),
            remainingEstimate: num(row.remaining_estimate),
          },
        ]),
      );
    },

    itemCosts: async (tenantId: string, projectId: string): Promise<WorkItemCost[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, code, title, status, estimated_cost, actual_cost
           FROM workspace_schema.work_items
          WHERE project_id = $1
            AND item_type <> 'phase'
          ORDER BY code`,
        [projectId],
      );
      return result.rows.map((row) => ({
        workItemId: str(row.id),
        code: str(row.code),
        title: str(row.title),
        status: str(row.status) as WorkItemStatus,
        estimatedCost: optNum(row.estimated_cost) ?? null,
        actualCost: num(row.actual_cost),
      }));
    },

    updateProject: async (
      tenantId: string,
      projectId: string,
      input: UpdateProjectFinanceRequest,
    ) => {
      const pool = await this.poolFor(tenantId);
      const { clause, values } = buildSet(
        input as Record<string, unknown>,
        {
          contractValue: 'contract_value',
          budget: 'budget',
          committedCost: 'committed_cost',
          forecastCostOverride: 'forecast_cost_override',
        },
        1,
      );
      if (!clause) return;
      const result = await pool.query(
        `UPDATE workspace_schema.projects
            SET ${clause}, updated_at = now()
          WHERE id = $${values.length + 1}`,
        [...values, projectId],
      );
      if (result.rowCount === 0) throw new ProjectNotFoundError(projectId);
    },

    updateItem: async (tenantId: string, workItemId: string, input: UpdateWorkItemCostRequest) => {
      const pool = await this.poolFor(tenantId);
      const { clause, values } = buildSet(
        input as Record<string, unknown>,
        // Chi phí thực tế không sửa thẳng được nữa — chỉ qua `addCostEntry`.
        { estimatedCost: 'estimated_cost' },
        1,
      );
      if (!clause) return;
      const result = await pool.query(
        `UPDATE workspace_schema.work_items
            SET ${clause}, updated_at = now()
          WHERE id = $${values.length + 1}`,
        [...values, workItemId],
      );
      if (result.rowCount === 0) throw new WorkItemNotFoundError(workItemId);
    },

    addCostEntry: async (
      tenantId: string,
      actorUserId: string,
      input: { workItemId: string; projectId: string; amount: number; note: string },
    ): Promise<CostEntry> => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        // Khoá dòng công việc: hai người ghi chi phí cùng lúc phải xếp hàng,
        // nếu không cả hai cùng đọc một tổng cũ và cùng kiểm "không âm" sai.
        const locked = await client.query<{ actual_cost: string; code: string; title: string }>(
          `SELECT actual_cost, code, title FROM workspace_schema.work_items WHERE id = $1 FOR UPDATE`,
          [input.workItemId],
        );
        const current = locked.rows[0];
        if (!current) throw new WorkItemNotFoundError(input.workItemId);
        if (num(current.actual_cost) + input.amount < 0) {
          throw new WorkspaceValidationError(
            'Điều chỉnh này làm tổng chi phí thực tế của công việc bị âm.',
          );
        }

        const inserted = await client.query<Row>(
          `INSERT INTO workspace_schema.cost_entries
             (work_item_id, project_id, amount, note, created_by)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, work_item_id, project_id, amount, note, created_by, created_at`,
          [input.workItemId, input.projectId, input.amount, input.note, actorUserId],
        );
        // Cột tổng cập nhật cùng transaction: sổ và tổng không bao giờ lệch.
        await client.query(
          `UPDATE workspace_schema.work_items
              SET actual_cost = actual_cost + $2, updated_at = now()
            WHERE id = $1`,
          [input.workItemId, input.amount],
        );
        return mapCostEntry({ ...(inserted.rows[0] as Row), code: current.code, title: current.title });
      });
    },

    listCostEntries: async (
      tenantId: string,
      filter: { workItemId?: string; projectId?: string },
      limit: number,
    ): Promise<CostEntry[]> => {
      const pool = await this.poolFor(tenantId);
      const column = filter.workItemId ? 'e.work_item_id' : 'e.project_id';
      const value = filter.workItemId ?? filter.projectId;
      if (!value) return [];
      const result = await pool.query<Row>(
        `SELECT e.id, e.work_item_id, e.project_id, e.amount, e.note, e.created_by, e.created_at,
                w.code, w.title
           FROM workspace_schema.cost_entries e
           JOIN workspace_schema.work_items w ON w.id = e.work_item_id
          WHERE ${column} = $1
          ORDER BY e.created_at DESC
          LIMIT $2`,
        [value, limit],
      );
      return result.rows.map(mapCostEntry);
    },
  };
  readonly standaloneTask = {
    listForUser: async (
      tenantId: string,
      userId: string,
      scope: StandaloneTaskScope,
    ): Promise<{ task: StandaloneTask; parent?: StandaloneTaskRef }[]> => {
      const pool = await this.poolFor(tenantId);
      const where =
        scope === 'assigned_by_me'
          ? `t.created_by = $1`
          : scope === 'following'
            ? `EXISTS (SELECT 1 FROM workspace_schema.standalone_task_members m
                        WHERE m.task_id = t.id AND m.user_id = $1 AND m.role = 'follower')`
            : taskExecutor('$1');
      // Việc đang mở lên trước; trong đó hạn gần trước, việc không hạn cuối.
      const result = await pool.query<Row>(
        `SELECT ${STANDALONE_TASK_SELECT}, p.code AS parent_code, p.title AS parent_title
           FROM workspace_schema.standalone_tasks t
           LEFT JOIN workspace_schema.standalone_tasks p ON p.id = t.parent_id
          WHERE ${where}
          ORDER BY (t.status IN ('done','cancelled')), t.due_date NULLS LAST, t.updated_at DESC
          LIMIT 500`,
        [userId],
      );
      return result.rows.map((row) => ({
        task: mapStandaloneTask(row),
        parent: row.parent_id
          ? { id: str(row.parent_id), code: str(row.parent_code), title: str(row.parent_title) }
          : undefined,
      }));
    },

    listForUsers: async (
      tenantId: string,
      userIds: readonly string[],
    ): Promise<{ task: StandaloneTask; parent?: StandaloneTaskRef }[]> => {
      if (!userIds.length) return [];
      const pool = await this.poolFor(tenantId);
      // Người giao, người phụ trách hoặc người thực hiện thuộc nhánh (không tính người theo dõi).
      const result = await pool.query<Row>(
        `SELECT ${STANDALONE_TASK_SELECT}, p.code AS parent_code, p.title AS parent_title
           FROM workspace_schema.standalone_tasks t
           LEFT JOIN workspace_schema.standalone_tasks p ON p.id = t.parent_id
          WHERE t.created_by = ANY($1::uuid[]) OR t.assignee_user_id = ANY($1::uuid[])
             OR EXISTS (SELECT 1 FROM workspace_schema.standalone_task_members m
                         WHERE m.task_id = t.id AND m.user_id = ANY($1::uuid[]) AND m.role = 'participant')
          ORDER BY (t.status IN ('done','cancelled')), t.due_date NULLS LAST, t.updated_at DESC
          LIMIT 500`,
        [[...userIds]],
      );
      return result.rows.map((row) => ({
        task: mapStandaloneTask(row),
        parent: row.parent_id
          ? { id: str(row.parent_id), code: str(row.parent_code), title: str(row.parent_title) }
          : undefined,
      }));
    },

    findById: async (tenantId: string, taskId: string) => {
      const pool = await this.poolFor(tenantId);
      return readStandaloneTask(pool, taskId);
    },

    children: async (tenantId: string, taskId: string): Promise<StandaloneTask[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${STANDALONE_TASK_SELECT}
           FROM workspace_schema.standalone_tasks t
          WHERE t.parent_id = $1
          ORDER BY t.created_at`,
        [taskId],
      );
      return result.rows.map(mapStandaloneTask);
    },

    subtree: async (tenantId: string, taskId: string): Promise<StandaloneTask[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `WITH RECURSIVE tree AS (
           SELECT id FROM workspace_schema.standalone_tasks WHERE id = $1
           UNION ALL
           SELECT c.id FROM workspace_schema.standalone_tasks c JOIN tree ON c.parent_id = tree.id
         )
         SELECT ${STANDALONE_TASK_SELECT}
           FROM workspace_schema.standalone_tasks t
          WHERE t.id IN (SELECT id FROM tree)
          ORDER BY t.depth, t.created_at`,
        [taskId],
      );
      return result.rows.map(mapStandaloneTask);
    },

    ancestors: async (tenantId: string, taskId: string): Promise<StandaloneTaskRef[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `WITH RECURSIVE up AS (
           SELECT parent_id FROM workspace_schema.standalone_tasks WHERE id = $1
           UNION ALL
           SELECT p.parent_id FROM workspace_schema.standalone_tasks p JOIN up ON p.id = up.parent_id
         )
         SELECT t.id, t.code, t.title
           FROM workspace_schema.standalone_tasks t
          WHERE t.id IN (SELECT parent_id FROM up WHERE parent_id IS NOT NULL)
          ORDER BY t.depth`,
        [taskId],
      );
      return result.rows.map((row) => ({
        id: str(row.id),
        code: str(row.code),
        title: str(row.title),
      }));
    },

    isTreeMember: async (tenantId: string, rootId: string, userId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query(
        `SELECT 1 FROM workspace_schema.standalone_tasks t
          WHERE t.root_id = $1
            AND (t.created_by = $2 OR t.assignee_user_id = $2 OR EXISTS (
                  SELECT 1 FROM workspace_schema.standalone_task_members m
                   WHERE m.task_id = t.id AND m.user_id = $2))
          LIMIT 1`,
        [rootId, userId],
      );
      return (result.rowCount ?? 0) > 0;
    },

    create: async (tenantId: string, actorUserId: string, input: StandaloneTaskCreateModel) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        // Việc cha khoá lại để không bị xoá hay đóng giữa lúc thêm việc con.
        let rootId: string | undefined;
        let depth = 0;
        if (input.parentId) {
          const parent = await client.query<Row>(
            `SELECT root_id, depth, status FROM workspace_schema.standalone_tasks
              WHERE id = $1 FOR UPDATE`,
            [input.parentId],
          );
          const row = parent.rows[0];
          if (!row) throw new StandaloneTaskNotFoundError();
          if (CLOSED_WORK_ITEM_STATUSES.includes(str(row.status) as WorkItemStatus)) {
            throw new WorkspaceValidationError('Việc cha đã đóng, không thêm việc con được.');
          }
          rootId = str(row.root_id);
          depth = num(row.depth) + 1;
        }
        // Mã đánh số chung toàn tenant; khoá tư vấn để hai lượt tạo cùng lúc
        // không cùng đọc một MAX.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          'workspace-standalone-task-code',
        ]);
        const next = await client.query<{ next: string }>(
          `SELECT COALESCE(MAX(NULLIF(regexp_replace(code, '\\D', '', 'g'), '')::int), 0) + 1 AS next
             FROM workspace_schema.standalone_tasks`,
        );
        const code = `GV${String(num(next.rows[0]?.next) || 1).padStart(3, '0')}`;
        const taskId = randomUUID();
        const procedure = input.executionType === 'procedure';
        await adjustmentGuard(() => client.query(
          `INSERT INTO workspace_schema.standalone_tasks
             (id, parent_id, root_id, depth, code, title, description, priority, assignee_user_id,
              planned_start, due_date, created_by, execution_type, procedure_definition_id,
              procedure_status, adjustment_of_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            taskId,
            input.parentId,
            rootId ?? taskId,
            depth,
            code,
            input.title,
            input.description,
            input.priority,
            input.assigneeUserId,
            input.plannedStart,
            input.dueDate,
            actorUserId,
            input.executionType,
            procedure ? input.procedureDefinitionId : null,
            procedure ? 'pending' : null,
            input.adjustmentOfId,
          ],
        ));
        await replaceStandaloneTaskMembers(
          client,
          taskId,
          input.participantUserIds,
          input.followerUserIds,
          actorUserId,
        );
        await client.query(
          `INSERT INTO workspace_schema.standalone_task_history (task_id, to_status, created_by)
           VALUES ($1, 'todo', $2)`,
          [taskId, actorUserId],
        );
        // Việc con mới (0%) kéo tiến độ của các việc cha xuống.
        await rollUpStandaloneProgress(client, input.parentId);
        const task = await readStandaloneTask(client, taskId);
        if (!task) throw new StandaloneTaskNotFoundError();
        await writeOutbox(
          client,
          tenantId,
          standaloneTaskEvent('assigned', task, actorUserId, [
            task.assigneeUserId,
            ...task.participantUserIds,
          ]),
        );
        if (procedure && input.procedureDefinitionId) {
          // Quy trình tự mở hồ sơ dưới danh nghĩa người tạo việc khi nhận sự kiện này.
          await writeOutbox(client, tenantId, {
            type: STANDALONE_TASK_PROCEDURE_REQUESTED,
            aggregateType: 'workspace-standalone-task',
            aggregateId: task.id,
            payload: {
              taskId: task.id,
              taskCode: task.code,
              title: task.title,
              definitionId: input.procedureDefinitionId,
              requestedBy: actorUserId,
              requestedByName: input.requester.displayName,
              requestedByIsTenantAdmin: input.requester.isTenantAdmin,
            },
          });
        }
        return task;
      });
    },

    update: async (
      tenantId: string,
      taskId: string,
      actorUserId: string,
      input: Partial<StandaloneTaskWriteModel> & {
        readonly progressPercent?: number;
        readonly manualProgressPercent?: number | null;
      },
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const before = await readStandaloneTask(client, taskId, true);
        if (!before) throw new StandaloneTaskNotFoundError();

        const { clause, values } = buildSet(
          input as Record<string, unknown>,
          {
            title: 'title',
            description: 'description',
            priority: 'priority',
            assigneeUserId: 'assignee_user_id',
            plannedStart: 'planned_start',
            dueDate: 'due_date',
            progressPercent: 'progress_percent',
            manualProgressPercent: 'manual_progress_percent',
          },
          2,
        );
        await client.query(
          `UPDATE workspace_schema.standalone_tasks
              SET ${clause ? `${clause}, ` : ''}updated_at = now()
            WHERE id = $1`,
          [taskId, ...values],
        );
        if (input.participantUserIds !== undefined || input.followerUserIds !== undefined) {
          await replaceStandaloneTaskMembers(
            client,
            taskId,
            input.participantUserIds ?? before.participantUserIds,
            input.followerUserIds ?? before.followerUserIds,
            actorUserId,
          );
        }
        if (input.progressPercent !== undefined || input.manualProgressPercent !== undefined) {
          await rollUpStandaloneProgress(client, before.parentId);
        }

        const task = await readStandaloneTask(client, taskId);
        if (!task) throw new StandaloneTaskNotFoundError();
        const changes = standaloneTaskChanges(before, task);
        if (changes.length > 0) {
          await client.query(
            `INSERT INTO workspace_schema.standalone_task_change_log (task_id, changes, created_by)
             VALUES ($1, $2::jsonb, $3)`,
            [taskId, JSON.stringify(changes), actorUserId],
          );
        }
        // Chỉ báo cho người MỚI vào vai thực hiện; người đã có thì đã được báo.
        const previous = new Set([before.assigneeUserId, ...before.participantUserIds]);
        const added = [task.assigneeUserId, ...task.participantUserIds].filter(
          (userId) => !previous.has(userId),
        );
        if (added.length > 0) {
          await writeOutbox(client, tenantId, standaloneTaskEvent('assigned', task, actorUserId, added));
        }
        return task;
      });
    },

    addProgressReport: async (
      tenantId: string,
      input: {
        readonly taskId: string;
        readonly reportedBy: string;
        readonly reportedOn: string;
        readonly percent: number;
        readonly description?: string;
      },
    ): Promise<StandaloneTaskProgressReport> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `INSERT INTO workspace_schema.standalone_task_progress_reports
           (task_id, reported_on, reported_by, percent, description)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${STANDALONE_REPORT_COLUMNS}`,
        [input.taskId, input.reportedOn, input.reportedBy, input.percent, input.description ?? null],
      );
      return mapStandaloneReport(result.rows[0] as Row);
    },

    listProgressReports: async (tenantId: string, taskId: string): Promise<StandaloneTaskProgressReport[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${STANDALONE_REPORT_COLUMNS}
           FROM workspace_schema.standalone_task_progress_reports
          WHERE task_id = $1
          ORDER BY created_at DESC, id DESC`,
        [taskId],
      );
      return result.rows.map(mapStandaloneReport);
    },

    listChecklist: async (tenantId: string, taskId: string): Promise<StandaloneTaskChecklistItem[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${STANDALONE_CHECKLIST_COLUMNS} FROM workspace_schema.standalone_task_checklist_items
          WHERE task_id = $1 ORDER BY sort_order, created_at, id`,
        [taskId],
      );
      return result.rows.map(mapStandaloneChecklistItem);
    },

    addChecklistItems: async (
      tenantId: string,
      taskId: string,
      titles: readonly string[],
    ): Promise<StandaloneTaskChecklistItem[]> => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const next = await client.query<Row>(
          `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next
             FROM workspace_schema.standalone_task_checklist_items WHERE task_id = $1`,
          [taskId],
        );
        const start = num(next.rows[0]?.next);
        const created: StandaloneTaskChecklistItem[] = [];
        for (const [index, title] of titles.entries()) {
          const result = await client.query<Row>(
            `INSERT INTO workspace_schema.standalone_task_checklist_items (task_id, title, sort_order)
             VALUES ($1, $2, $3) RETURNING ${STANDALONE_CHECKLIST_COLUMNS}`,
            [taskId, title, start + index],
          );
          created.push(mapStandaloneChecklistItem(result.rows[0] as Row));
        }
        return created;
      });
    },

    updateChecklistItem: async (
      tenantId: string,
      taskId: string,
      itemId: string,
      patch: { readonly title?: string; readonly done?: boolean },
      actorUserId: string,
    ): Promise<StandaloneTaskChecklistItem | undefined> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `UPDATE workspace_schema.standalone_task_checklist_items
            SET title   = COALESCE($3, title),
                done    = COALESCE($4, done),
                done_at = CASE WHEN $4::boolean IS NULL THEN done_at
                               WHEN $4::boolean THEN COALESCE(done_at, now()) ELSE NULL END,
                done_by = CASE WHEN $4::boolean IS NULL THEN done_by
                               WHEN $4::boolean THEN COALESCE(done_by, $5::uuid) ELSE NULL END
          WHERE id = $2 AND task_id = $1
          RETURNING ${STANDALONE_CHECKLIST_COLUMNS}`,
        [taskId, itemId, patch.title ?? null, patch.done ?? null, actorUserId],
      );
      return result.rows[0] ? mapStandaloneChecklistItem(result.rows[0]) : undefined;
    },

    removeChecklistItem: async (tenantId: string, taskId: string, itemId: string): Promise<boolean> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query(
        `DELETE FROM workspace_schema.standalone_task_checklist_items WHERE id = $2 AND task_id = $1`,
        [taskId, itemId],
      );
      return (result.rowCount ?? 0) > 0;
    },

    changeStatus: async (
      tenantId: string,
      taskId: string,
      actorUserId: string,
      from: StandaloneTask['status'],
      next: StandaloneTask['status'],
      note: string | undefined,
      today: string,
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const task = await setStandaloneStatus(client, taskId, actorUserId, from, next, note, today);
        if (!task) return undefined;
        const event = statusEvent(task, actorUserId, from, next, note);
        if (event) await writeOutbox(client, tenantId, event);
        return task;
      });
    },

    updateBlockedReason: async (tenantId: string, taskId: string, reason: string) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const updated = await client.query(
          `UPDATE workspace_schema.standalone_tasks
              SET blocked_reason = $2::text, updated_at = now()
            WHERE id = $1 AND status = 'blocked'`,
          [taskId, reason],
        );
        if (updated.rowCount === 0) return undefined;
        return readStandaloneTask(client, taskId);
      });
    },

    remove: async (tenantId: string, taskId: string) => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        const removed = await client.query<{ parent_id: string | null }>(
          `DELETE FROM workspace_schema.standalone_tasks WHERE id = $1 RETURNING parent_id`,
          [taskId],
        );
        // Việc con, thành viên và nhật ký xoá theo `ON DELETE CASCADE`; tiến độ
        // việc cha tính lại khi bớt một việc con.
        await rollUpStandaloneProgress(client, removed.rows[0]?.parent_id ?? undefined);
      });
    },

    history: async (
      tenantId: string,
      taskId: string,
      limit: number,
    ): Promise<StandaloneTaskHistoryEntry[]> => {
      const pool = await this.poolFor(tenantId);
      // Đổi trạng thái và sửa trường xếp chung theo thời gian.
      const result = await pool.query<Row>(
        `SELECT id, from_status, to_status, note, NULL::jsonb AS changes, created_by, created_at
           FROM workspace_schema.standalone_task_history
          WHERE task_id = $1
         UNION ALL
         SELECT id, NULL, NULL, NULL, changes, created_by, created_at
           FROM workspace_schema.standalone_task_change_log
          WHERE task_id = $1
          ORDER BY created_at DESC
          LIMIT $2`,
        [taskId, limit],
      );
      return result.rows.map((row) => ({
        id: str(row.id),
        fromStatus: opt(row.from_status) as WorkItemStatus | undefined,
        toStatus: opt(row.to_status) as WorkItemStatus | undefined,
        ...(row.changes ? { changes: row.changes as StandaloneTaskFieldChange[] } : {}),
        note: opt(row.note),
        createdBy: str(row.created_by),
        createdAt: iso(row.created_at),
      }));
    },

    forMyWork: async (tenantId: string, userId: string): Promise<StandaloneTask[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${STANDALONE_TASK_SELECT}
           FROM workspace_schema.standalone_tasks t
          WHERE t.status NOT IN ('done','cancelled')
            AND (${taskExecutor('$1')} OR (t.created_by = $1 AND t.status = 'review'))
          LIMIT 500`,
        [userId],
      );
      return result.rows.map(mapStandaloneTask);
    },

    reverse: async (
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
    ) => {
      const pool = await this.poolFor(tenantId);
      return inTransaction(pool, async (client) => {
        const before = await readStandaloneTask(client, taskId, true);
        if (!before) throw new StandaloneTaskNotFoundError();
        // Sự kiện đến lại, hoặc hai chiều (người dùng và Quy trình) cùng huỷ: giữ lần đầu.
        if (before.reversal) return before;
        await client.query(
          `UPDATE workspace_schema.standalone_tasks
              SET status = 'cancelled',
                  actual_end = COALESCE(actual_end, $2::date),
                  reversed_at = now(), reversed_by = $3, reversed_by_name = $4,
                  reversal_reason = $5, adjustment_requested = $6, blocked_reason = NULL,
                  status_changed_at = now(), updated_at = now()
            WHERE id = $1`,
          [
            taskId,
            input.today,
            input.reversedBy,
            input.reversedByName ?? null,
            input.reason,
            input.adjustmentRequested,
          ],
        );
        await client.query(
          `INSERT INTO workspace_schema.standalone_task_history
             (task_id, from_status, to_status, note, created_by)
           VALUES ($1, $2, 'cancelled', $3, $4)`,
          [taskId, before.status, `Huỷ hiệu lực: ${input.reason}`, input.reversedBy],
        );
        // Việc bị huỷ hiệu lực rời khỏi phép tính tiến độ của việc cha.
        await rollUpStandaloneProgress(client, before.parentId);
        const task = await readStandaloneTask(client, taskId);
        if (!task) throw new StandaloneTaskNotFoundError();
        await writeOutbox(
          client,
          tenantId,
          standaloneTaskEvent(
            'reversed',
            task,
            input.reversedBy,
            [task.createdBy, task.assigneeUserId, ...task.participantUserIds, ...task.followerUserIds],
            input.adjustmentRequested
              ? `${input.reason} (cần lập công việc điều chỉnh)`
              : input.reason,
          ),
        );
        const instanceId = before.procedure?.instanceId;
        if (input.notifyProcedure && instanceId && before.procedure?.status === 'completed') {
          await writeOutbox(client, tenantId, {
            type: STANDALONE_TASK_REVERSED,
            aggregateType: 'workspace-standalone-task',
            aggregateId: task.id,
            payload: {
              taskId: task.id,
              taskCode: task.code,
              instanceId,
              reason: input.reason,
              reversedBy: input.reversedBy,
              reversedByName: input.reversedByName ?? null,
            },
          });
        }
        return task;
      });
    },

    adjustments: async (tenantId: string, taskId: string): Promise<StandaloneTaskAdjustmentRef[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, code, title, status FROM workspace_schema.standalone_tasks
          WHERE adjustment_of_id = $1 ORDER BY created_at`,
        [taskId],
      );
      return result.rows.map((row) => ({
        id: str(row.id),
        code: str(row.code),
        title: str(row.title),
        status: str(row.status) as WorkItemStatus,
      }));
    },

    findByProcedureInstance: async (tenantId: string, instanceId: string) => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT ${STANDALONE_TASK_SELECT}
           FROM workspace_schema.standalone_tasks t
          WHERE t.procedure_instance_id = $1`,
        [instanceId],
      );
      const row = result.rows[0];
      return row ? mapStandaloneTask(row) : undefined;
    },

    markProcedureStarted: async (
      tenantId: string,
      taskId: string,
      instanceId: string,
      instanceCode: string,
    ) => {
      const pool = await this.poolFor(tenantId);
      // Chỉ nhận khi đang chờ mở: sự kiện đến lại hay đến sau kết quả thì bỏ qua.
      await pool.query(
        `UPDATE workspace_schema.standalone_tasks
            SET procedure_status = 'started', procedure_instance_id = $2,
                procedure_instance_code = $3, procedure_error = NULL, updated_at = now()
          WHERE id = $1 AND execution_type = 'procedure'
            AND procedure_status IN ('pending','start_rejected')`,
        [taskId, instanceId, instanceCode],
      );
    },

    applyProcedureStarted: async (
      tenantId: string,
      taskId: string,
      instanceCode: string,
      today: string,
    ) => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        const found = await client.query<Row>(
          `SELECT id FROM workspace_schema.standalone_tasks
            WHERE id = $1 AND execution_type = 'procedure' AND status = 'todo'
            FOR UPDATE`,
          [taskId],
        );
        if (!found.rows[0]) return;
        const note = `Hồ sơ quy trình ${instanceCode} đã bắt đầu chạy.`;
        const moved = await setStandaloneStatus(
          client,
          taskId,
          STANDALONE_TASK_SYSTEM_ACTOR_ID,
          'todo',
          'in_progress',
          note,
          today,
        );
        if (!moved) return;
        const event = statusEvent(moved, STANDALONE_TASK_SYSTEM_ACTOR_ID, 'todo', 'in_progress', note);
        if (event) await writeOutbox(client, tenantId, event);
      });
    },

    markProcedureStartRejected: async (tenantId: string, taskId: string, reason: string) => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        const updated = await client.query(
          `UPDATE workspace_schema.standalone_tasks
              SET procedure_status = 'start_rejected', procedure_error = $2, updated_at = now()
            WHERE id = $1 AND execution_type = 'procedure' AND procedure_status = 'pending'`,
          [taskId, reason],
        );
        if (updated.rowCount === 0) return;
        const task = await readStandaloneTask(client, taskId);
        if (!task) return;
        await writeOutbox(
          client,
          tenantId,
          standaloneTaskEvent(
            'procedure-failed',
            task,
            STANDALONE_TASK_SYSTEM_ACTOR_ID,
            [task.createdBy, task.assigneeUserId, ...task.participantUserIds],
            `Không mở được hồ sơ quy trình: ${reason}`,
          ),
        );
      });
    },

    applyProcedureOutcome: async (
      tenantId: string,
      instanceId: string,
      outcome: StandaloneTaskProcedureOutcome,
      instanceCode: string,
      today: string,
      rules?: StandaloneProcedureOutcomeRules,
    ) => {
      const pool = await this.poolFor(tenantId);
      await inTransaction(pool, async (client) => {
        const found = await client.query<Row>(
          `SELECT id FROM workspace_schema.standalone_tasks
            WHERE procedure_instance_id = $1 AND procedure_status = 'started'
            FOR UPDATE`,
          [instanceId],
        );
        const taskId = found.rows[0]?.id;
        // Chưa có liên kết (sự kiện "đã mở" chưa tới) hoặc đã xử lý rồi: bỏ qua.
        if (!taskId) return;
        await client.query(
          `UPDATE workspace_schema.standalone_tasks
              SET procedure_status = $2, updated_at = now() WHERE id = $1`,
          [str(taskId), outcome],
        );
        const task = await readStandaloneTask(client, str(taskId));
        if (!task) return;

        if (outcome !== 'completed') {
          await writeOutbox(
            client,
            tenantId,
            standaloneTaskEvent(
              'procedure-failed',
              task,
              STANDALONE_TASK_SYSTEM_ACTOR_ID,
              [task.createdBy, task.assigneeUserId, ...task.participantUserIds],
              `Hồ sơ ${instanceCode} ${outcome === 'rejected' ? 'bị từ chối' : 'đã bị huỷ'}.`,
            ),
          );
          // Cài đặt có chọn thì việc còn mở cũng đổi trạng thái; việc đã đóng hay còn việc con mở thì giữ nguyên.
          const endedTarget = (outcome === 'rejected' ? rules?.onRejected : rules?.onCancelled) ?? 'none';
          if (endedTarget === 'none' || task.status === endedTarget) return;
          if (CLOSED_WORK_ITEM_STATUSES.includes(task.status)) return;
          if (endedTarget === 'cancelled' && task.openChildCount > 0) return;
          const endedNote =
            outcome === 'rejected'
              ? `Hồ sơ quy trình ${instanceCode} bị từ chối`
              : `Hồ sơ quy trình ${instanceCode} đã bị huỷ`;
          const moved = await setStandaloneStatus(
            client,
            task.id,
            STANDALONE_TASK_SYSTEM_ACTOR_ID,
            task.status,
            endedTarget,
            endedNote,
            today,
          );
          if (!moved) return;
          const endedEvent = statusEvent(moved, STANDALONE_TASK_SYSTEM_ACTOR_ID, task.status, endedTarget, endedNote);
          if (endedEvent) await writeOutbox(client, tenantId, endedEvent);
          return;
        }
        // Hồ sơ xong: mặc định việc gốc sang Chờ duyệt để người giao duyệt; việc con
        // không có bước duyệt nên Hoàn thành luôn. Việc đã đóng hay còn việc
        // con mở thì giữ nguyên, người dùng tự xử lý. Cài đặt tenant có thể đổi đích hoặc tắt.
        const mode = rules?.onCompletedStandalone ?? 'review_root_done_child';
        if (mode === 'none') return;
        const target: WorkItemStatus =
          mode === 'always_review' ? 'review' : mode === 'always_done' ? 'done' : task.parentId ? 'done' : 'review';
        if (CLOSED_WORK_ITEM_STATUSES.includes(task.status) || task.status === target) return;
        if ((task.status === 'review' && mode !== 'always_done') || task.openChildCount > 0) return;
        const note = `Hồ sơ quy trình ${instanceCode} đã hoàn tất.`;
        // Hồ sơ xong nghĩa là phần việc đã làm xong; việc có việc con thì tiến
        // độ vẫn tính từ việc con.
        if (task.childCount === 0) {
          await client.query(
            `UPDATE workspace_schema.standalone_tasks SET progress_percent = 100 WHERE id = $1`,
            [task.id],
          );
        }
        const changed = await setStandaloneStatus(
          client,
          task.id,
          STANDALONE_TASK_SYSTEM_ACTOR_ID,
          task.status,
          target,
          note,
          today,
        );
        if (!changed) return;
        const event = statusEvent(changed, STANDALONE_TASK_SYSTEM_ACTOR_ID, task.status, target, note);
        if (event) await writeOutbox(client, tenantId, event);
      });
    },
  };

  readonly history = {
    listByWorkItem: async (
      tenantId: string,
      workItemId: string,
      limit: number,
    ): Promise<WorkItemStatusHistoryEntry[]> => {
      const pool = await this.poolFor(tenantId);
      // Nhật ký của một việc gồm cả đổi trạng thái lẫn sửa trường, xếp chung theo thời gian.
      const result = await pool.query<Row>(
        `SELECT id, work_item_id, from_status, to_status, note, NULL::jsonb AS changes, created_by, created_at,
                completion_evidence
           FROM workspace_schema.work_item_status_history
          WHERE work_item_id = $1
         UNION ALL
         SELECT id, work_item_id, NULL, NULL, NULL, changes, created_by, created_at, NULL::jsonb
           FROM workspace_schema.work_item_change_log
          WHERE work_item_id = $1
          ORDER BY created_at DESC
          LIMIT $2`,
        [workItemId, limit],
      );
      return result.rows.map(mapHistory);
    },

    listByProject: async (
      tenantId: string,
      projectId: string,
      limit: number,
    ): Promise<WorkItemStatusHistoryEntry[]> => {
      const pool = await this.poolFor(tenantId);
      const result = await pool.query<Row>(
        `SELECT id, work_item_id, from_status, to_status, note, NULL::jsonb AS changes, created_by, created_at,
                completion_evidence
           FROM workspace_schema.work_item_status_history
          WHERE project_id = $1
         UNION ALL
         SELECT id, work_item_id, NULL, NULL, NULL, changes, created_by, created_at, NULL::jsonb
           FROM workspace_schema.work_item_change_log
          WHERE project_id = $1
          ORDER BY created_at DESC
          LIMIT $2`,
        [projectId, limit],
      );
      return result.rows.map(mapHistory);
    },
  };
}

/* =========================================================================
   TRỢ GIÚP CHO LỊCH BIỂU

   Đặt ngoài lớp vì chúng chạy TRÊN MỘT `PoolClient` đã ở trong transaction,
   không tự mở kết nối. Gọi chúng ngoài transaction là sai cách dùng.
   ========================================================================= */

async function readParticipants(client: PoolClient, eventId: string) {
  const result = await client.query<Row>(
    `SELECT id, event_id, user_id, response_status, is_organizer, responded_at
       FROM workspace_schema.calendar_event_participants
      WHERE event_id = $1
      ORDER BY is_organizer DESC, created_at`,
    [eventId],
  );
  return result.rows.map(mapParticipant);
}

/**
 * Đặt lại danh sách người tham dự.
 *
 * Người tổ chức luôn có mặt và luôn `accepted`: không gỡ được khỏi sự kiện
 * của chính mình, và không phải tự bấm đồng ý với lời mời mình gửi đi.
 */
async function replaceParticipants(
  client: PoolClient,
  eventId: string,
  organizerUserId: string,
  userIds: readonly string[],
  actorUserId: string,
): Promise<void> {
  const keep = [...new Set([organizerUserId, ...userIds])];

  await client.query(
    `DELETE FROM workspace_schema.calendar_event_participants
      WHERE event_id = $1 AND NOT (user_id = ANY($2::uuid[]))`,
    [eventId, keep],
  );

  for (const userId of keep) {
    const isOrganizer = userId === organizerUserId;
    await client.query(
      `INSERT INTO workspace_schema.calendar_event_participants
         (event_id, user_id, response_status, is_organizer, responded_at, created_by)
       VALUES ($1, $2, $3, $4, CASE WHEN $4 THEN now() ELSE NULL END, $5)
       ON CONFLICT (event_id, user_id) DO UPDATE
         SET is_organizer = EXCLUDED.is_organizer, updated_at = now()`,
      [eventId, userId, isOrganizer ? 'accepted' : 'needs_action', isOrganizer, actorUserId],
    );
  }
}

/* =========================================================================
   OUTBOX

   Sự kiện ghi vào `integration_schema.outbox_events` TRONG CÙNG transaction
   với dữ liệu nghiệp vụ. Ghi sau khi commit là một cửa sổ mà dữ liệu đã đổi
   nhưng không ai được báo — tiến trình chết đúng lúc đó là mất sự kiện vĩnh
   viễn. Tiến trình `worker` đọc bảng này và đẩy sang RabbitMQ.

   Workspace chỉ PHÁT, không tiêu thụ sự kiện nào.
   ========================================================================= */

interface OutboxInput {
  readonly type: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: Record<string, unknown>;
}

/**
 * Chạy một lệnh ghi, đổi lỗi vi phạm `UNIQUE` (`23505`) thành lỗi nghiệp vụ.
 *
 * Tầng ứng dụng thường kiểm trùng trước để trả thông điệp sớm, nhưng hai
 * request vào cùng lúc vẫn cùng qua được bước kiểm đó; khi ấy chính ràng
 * buộc trong CSDL là thứ chặn lại, và người dùng phải nhận `409`, không phải
 * một lỗi 500 khó hiểu.
 */
async function onUniqueViolation<TValue>(
  work: () => Promise<TValue>,
  toError: () => Error,
): Promise<TValue> {
  try {
    return await work();
  } catch (error) {
    if ((error as { code?: string } | null)?.code === '23505') throw toError();
    throw error;
  }
}

const PROCEDURE_REQUEST_COLUMNS = `work_item_id, definition_id, status, instance_id, error, updated_at`;

function mapProcedureRequest(row: Row): WorkItemProcedureRequest {
  return {
    workItemId: str(row.work_item_id),
    definitionId: str(row.definition_id),
    status: str(row.status) as WorkItemProcedureRequest['status'],
    instanceId: opt(row.instance_id),
    error: opt(row.error),
    updatedAt: iso(row.updated_at),
  };
}

/** Ghi / gắn lại con trỏ sang hồ sơ module khác; `ON CONFLICT` cho phép chạy lại. */
async function writeExternalRef(
  db: Pool | PoolClient,
  actorUserId: string,
  input: {
    entityType: 'project' | 'work_item';
    entityId: string;
    projectId: string;
    moduleKey: ExternalModuleKey;
    externalId: string;
    externalCode?: string | null;
    launchUrl: string;
    cachedLabel?: string | null;
    cachedStatus?: string | null;
  },
): Promise<ExternalReference> {
  const result = await db.query<Row>(
    `INSERT INTO workspace_schema.external_references
       (entity_type, entity_id, project_id, module_key, external_id, external_code,
        launch_url, cached_label, cached_status, synced_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), $10)
     ON CONFLICT (entity_type, entity_id, module_key, external_id)
     DO UPDATE SET external_code = EXCLUDED.external_code,
                   launch_url    = EXCLUDED.launch_url,
                   cached_label  = COALESCE(EXCLUDED.cached_label, workspace_schema.external_references.cached_label),
                   cached_status = COALESCE(EXCLUDED.cached_status, workspace_schema.external_references.cached_status),
                   synced_at     = now(),
                   updated_at    = now()
     RETURNING ${EXTERNAL_REF_COLUMNS}`,
    [
      input.entityType,
      input.entityId,
      input.projectId,
      input.moduleKey,
      input.externalId,
      input.externalCode ?? null,
      input.launchUrl,
      input.cachedLabel ?? null,
      input.cachedStatus ?? null,
      actorUserId,
    ],
  );
  return mapExternalRef(result.rows[0] as Row);
}

/**
 * Ghi yêu cầu mở hồ sơ ở trạng thái chờ và phát sự kiện cho Quy trình, trong
 * transaction của người gọi. Gửi lại (Thử lại) thì xoá lỗi cũ và phát lại.
 */
async function writeProcedureRequest(
  client: PoolClient,
  tenantId: string,
  actorUserId: string,
  input: WorkItemProcedureRequestDraft & {
    workItemId: string;
    workItemCode: string;
    projectId: string;
    title: string;
  },
): Promise<WorkItemProcedureRequest> {
  const result = await client.query<Row>(
    `INSERT INTO workspace_schema.work_item_procedure_requests
       (work_item_id, project_id, definition_id, status, requested_by)
     VALUES ($1, $2, $3, 'pending', $4)
     ON CONFLICT (work_item_id)
     DO UPDATE SET definition_id = EXCLUDED.definition_id,
                   status        = 'pending',
                   error         = NULL,
                   requested_by  = EXCLUDED.requested_by,
                   updated_at    = now()
     RETURNING ${PROCEDURE_REQUEST_COLUMNS}`,
    [input.workItemId, input.projectId, input.definitionId, actorUserId],
  );
  await writeOutbox(client, tenantId, {
    type: WORK_ITEM_PROCEDURE_REQUESTED,
    aggregateType: 'workspace-work-item',
    aggregateId: input.workItemId,
    payload: {
      workItemId: input.workItemId,
      workItemCode: input.workItemCode,
      projectId: input.projectId,
      projectCode: input.projectCode,
      ...(input.projectName ? { projectName: input.projectName } : {}),
      title: input.title,
      definitionId: input.definitionId,
      // Mỗi lần yêu cầu một khoá riêng bên Quy trình: gỡ liên kết rồi gắn lại không bị trả hồ sơ cũ.
      requestId: randomUUID(),
      requestedBy: actorUserId,
      requestedByName: input.requestedByName,
      requestedByIsTenantAdmin: input.requestedByIsTenantAdmin,
    },
  });
  return mapProcedureRequest(result.rows[0] as Row);
}

async function writeOutbox(
  client: PoolClient,
  tenantId: string,
  input: OutboxInput,
): Promise<void> {
  // Đoạn trích tin của sự kiện chat được mã hoá khi lưu (relay giải mã lại trước khi phát), xem `OUTBOX_SEALED_PAYLOAD_KEYS`.
  const event = await sealOutboxEnvelopeFor(
    client,
    createIntegrationEvent({
      id: randomUUID(),
      type: input.type,
      version: 1,
      tenantId,
      source: 'workspace',
      correlationId: input.aggregateId,
      payload: input.payload,
    }),
  );
  await client.query(
    `INSERT INTO integration_schema.outbox_events
       (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [
      event.id,
      input.aggregateType,
      input.aggregateId,
      event.type,
      event.version,
      JSON.stringify(event),
      event.occurredAt,
    ],
  );
}

function assignedEvent(item: WorkItem, previousAssignee: string | undefined): OutboxInput {
  return {
    type: 'workspace.work-item.assigned',
    aggregateType: 'workspace-work-item',
    aggregateId: item.id,
    payload: {
      workItemId: item.id,
      projectId: item.projectId,
      code: item.code,
      title: item.title,
      assigneeUserId: item.assigneeUserId,
      previousAssigneeUserId: previousAssignee ?? null,
      plannedEnd: item.plannedEnd ?? null,
    },
  };
}

/**
 * Tín hiệu realtime "luồng chat đổi".
 *
 * Chỉ mang định danh và danh sách người nhận, không mang nội dung tin: sự kiện
 * đi qua broker và Redis, còn nội dung do người nhận tự lấy lại qua API có kiểm
 * quyền. `recipientUserIds` được chốt tại lúc ghi, nên người vừa bị gỡ khỏi dự
 * án không nhận thêm tín hiệu nào về sau.
 */
export function chatSignalEvent(
  message: Pick<ChatMessage, 'id' | 'channelId' | 'createdBy'>,
  channel: { entityType: ChatEntityType; entityId: string; projectId: string },
  change: 'created' | 'edited' | 'deleted' | 'read',
  actorUserId: string,
  recipientUserIds: readonly string[],
): OutboxInput {
  return {
    type: 'workspace.chat.changed',
    aggregateType: 'workspace-chat-message',
    aggregateId: message.id,
    payload: {
      channelId: message.channelId,
      entityType: channel.entityType,
      entityId: channel.entityId,
      projectId: channel.projectId,
      messageId: message.id,
      change,
      actorUserId,
      recipientUserIds: [...new Set(recipientUserIds)].filter((id) => id !== actorUserId),
    },
  };
}

/**
 * Tín hiệu "tuỳ chọn riêng của kênh đã đổi" (ghim, tắt thông báo, chưa đọc, ẩn, xoá hội thoại, đánh dấu đã đọc): chỉ gửi cho CHÍNH
 * người đổi, để các tab/thiết bị khác của họ tải lại hộp thư. Không mang nội dung, không có tin nào kèm theo.
 */
export function chatPrefsSignalEvent(
  channelId: string,
  channel: { entityType: ChatEntityType; entityId: string; projectId: string },
  userId: string,
): OutboxInput {
  return {
    type: 'workspace.chat.changed',
    aggregateType: 'workspace-chat-channel',
    aggregateId: channelId,
    payload: {
      channelId,
      entityType: channel.entityType,
      entityId: channel.entityId,
      projectId: channel.projectId,
      change: 'prefs',
      actorUserId: userId,
      recipientUserIds: [userId],
    },
  };
}

/** Ghi tín hiệu cho các thành viên dự án khác, trong cùng transaction với thay đổi. */
async function writeChatSignal(
  client: PoolClient,
  tenantId: string,
  message: Pick<ChatMessage, 'id' | 'channelId' | 'createdBy'>,
  actorUserId: string,
  change: 'created' | 'edited' | 'deleted' | 'read',
): Promise<void> {
  const channel = await client.query<Row>(
    `SELECT entity_type, entity_id, project_id FROM workspace_schema.chat_channels WHERE id = $1`,
    [message.channelId],
  );
  const row = channel.rows[0];
  if (!row) return;
  // Thành viên dự án CỘNG những người đã mở luồng chat này: quản trị tenant xem và nhắn được trong dự án
  // mà không phải thành viên, nên nếu chỉ tính thành viên thì họ không bao giờ nhận được tín hiệu.
  const members = await client.query<Row>(
    `SELECT user_id FROM workspace_schema.project_members
      WHERE project_id = $1 AND user_id <> $3
      UNION
     SELECT user_id FROM workspace_schema.chat_reads
      WHERE channel_id = $2 AND user_id <> $3`,
    [row.project_id, message.channelId, actorUserId],
  );
  if (members.rows.length === 0) return;
  await writeOutbox(
    client,
    tenantId,
    chatSignalEvent(
      message,
      {
        entityType: str(row.entity_type) as ChatEntityType,
        entityId: str(row.entity_id),
        projectId: str(row.project_id),
      },
      change,
      actorUserId,
      members.rows.map((member) => str(member.user_id)),
    ),
  );
}

/** Bảng tuỳ chọn kênh (migration 0044) đã có chưa; nhớ theo DB (`schemaReady`). */
function chatPrefsReady(db: Queryable): Promise<boolean> {
  return schemaReady(db, `SELECT to_regclass('${CHAT_PREFS_TABLE}') IS NOT NULL AS ready`);
}

/**
 * Những người trong `userIds` đang tắt thông báo kênh này (tắt vô thời hạn hoặc còn hạn). Dùng để không báo chuông/Windows cho họ
 * khi có tin mới hay khi bị nhắc tên. Trả rỗng khi tenant chưa có bảng tuỳ chọn (kiểm bằng `to_regclass`, không làm hỏng transaction).
 */
async function mutedChatUsers(client: PoolClient, channelId: string, userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  if (!(await chatPrefsReady(client))) return new Set();
  const muted = await client.query<Row>(
    `SELECT user_id FROM ${CHAT_PREFS_TABLE}
      WHERE channel_id = $1 AND user_id = ANY($2::uuid[]) AND muted AND (muted_until IS NULL OR muted_until > now())`,
    [channelId, [...userIds]],
  );
  return new Set(muted.rows.map((row) => str(row.user_id)));
}

/** Mọi người đang tắt thông báo kênh này (không giới hạn trong danh sách cho trước); tenant chưa có bảng tuỳ chọn thì rỗng. */
async function allMutedChatUsers(client: PoolClient, channelId: string): Promise<string[]> {
  if (!(await chatPrefsReady(client))) return [];
  const muted = await client.query<Row>(
    `SELECT user_id FROM ${CHAT_PREFS_TABLE}
      WHERE channel_id = $1 AND muted AND (muted_until IS NULL OR muted_until > now())
      LIMIT ${MAX_MUTED_IN_EVENT}`,
    [channelId],
  );
  return muted.rows.map((row) => str(row.user_id));
}

/**
 * Ghi sự kiện nhắc tên cho người được nhắc; không còn ai thì không ghi gì. Người được nhắc VẪN nhận dù đã tắt thông báo kênh (như chat
 * nội bộ): nhắc đích danh là chỉ đến đúng người đó.
 * Thẻ @all (id `CHAT_MENTION_ALL_ID` trong `mentions`): mở rộng thành mọi thành viên dự án chứa kênh (cùng nhóm người nhận
 * "có tin mới", trừ người gửi), kể cả người đã tắt thông báo kênh.
 */
async function writeMentionNotice(
  client: PoolClient,
  tenantId: string,
  message: Parameters<typeof mentionEvent>[0],
): Promise<void> {
  if (message.mentions.length === 0) return;
  const wantsAll = message.mentions.includes(CHAT_MENTION_ALL_ID);
  const named = message.mentions.filter((userId) => userId !== CHAT_MENTION_ALL_ID);
  const everyone = wantsAll ? (await relatedChatUsers(client, message.channelId, message.createdBy)).userIds : [];
  const candidates = [...new Set([...named, ...everyone])].filter((userId) => userId !== message.createdBy);
  if (candidates.length === 0) return;
  const mentions = candidates;
  // Nhãn "CV003 · tên việc" (hoặc "mã · tên dự án") và dự án: để thông báo đẩy ghi được 'Người gửi · nơi gửi' mà không phải tra thêm.
  const channel = await client.query<Row>(
    `SELECT c.entity_type, c.entity_id, c.project_id,
            CASE c.entity_type WHEN 'work_item' THEN w.code ELSE p.code END AS code,
            CASE c.entity_type WHEN 'work_item' THEN w.title ELSE p.name END AS title
       FROM workspace_schema.chat_channels c
       LEFT JOIN workspace_schema.projects p ON p.id = c.project_id
       LEFT JOIN workspace_schema.work_items w ON c.entity_type = 'work_item' AND w.id = c.entity_id
      WHERE c.id = $1`,
    [message.channelId],
  );
  const row = channel.rows[0];
  const label = row ? [row.code, row.title].filter(Boolean).map(str).join(' · ') : '';
  await writeOutbox(
    client,
    tenantId,
    mentionEvent({ ...message, mentions }, wantsAll, str(row?.entity_type), str(row?.entity_id), label, str(row?.project_id)),
  );
}

export function mentionEvent(
  message: Pick<
    ChatMessage,
    'id' | 'channelId' | 'body' | 'mentions' | 'createdBy'
  >,
  mentionAll = false,
  entityType = '',
  entityId = '',
  entityLabel = '',
  projectId = '',
): OutboxInput {
  return {
    type: 'workspace.mention.created',
    aggregateType: 'workspace-chat-message',
    aggregateId: message.id,
    payload: {
      mentionId: message.id,
      // Cùng id với `mentionId`; ghi rõ để thông báo gắn được với tin và biến mất khi tin bị xoá.
      messageId: message.id,
      threadId: message.channelId,
      mentionedUserIds: [...new Set(message.mentions)].filter((userId) => userId !== CHAT_MENTION_ALL_ID),
      actorUserId: message.createdBy,
      excerpt: message.body.trim().slice(0, 160),
      // Mở thẳng cuộc trò chuyện trong khung chat; thiếu id (sự kiện cũ) thì về trang Workspace.
      deepLink: entityId ? `/dashboard#chat/work/${entityId}` : '/workspace',
      sourceType: 'workspace_chat_message',
      // Loại kênh ('project' = trao đổi chung của dự án): catalog chỉ báo chuông cho kênh dự án, chat công việc đã có số chưa đọc ở biểu tượng chat.
      ...(entityType ? { entityType } : {}),
      // Nơi gửi (nhãn việc/dự án) và dự án, cho thông báo đẩy của trình duyệt; thiếu thì thôi (sự kiện cũ).
      ...(entityId ? { entityId } : {}),
      ...(entityLabel ? { entityLabel } : {}),
      ...(projectId ? { projectId } : {}),
      // Thẻ @all: thông báo ghi "nhắc tất cả mọi người" (xem catalog `workspace.mention.created`).
      ...(mentionAll ? { mentionAll: true } : {}),
    },
  };
}

/**
 * Tin bị xoá: notification-worker xoá mọi thông báo đã phát vì tin đó ("bạn được nhắc", "có tin mới"). Chỉ mang định danh,
 * không mang nội dung tin. Ghi cùng giao dịch với việc xoá tin.
 */
export function chatMessageDeletedEvent(
  message: Pick<ChatMessage, 'id' | 'channelId'>,
  actorUserId: string,
  /** Những người có thể đã nhận thông báo đẩy của tin (thành viên dự án trừ người xoá): để worker thay thông báo đẩy còn trên máy. */
  recipientUserIds: readonly string[] = [],
  entityId = '',
  /** Tin bị xoá là tin mới nhất còn lại của luồng (worker chỉ thay thông báo đẩy theo luồng khi đúng). Vắng: không ghi (coi như có). */
  latest?: boolean,
): OutboxInput {
  return {
    type: WORKSPACE_CHAT_MESSAGE_DELETED_EVENT,
    aggregateType: 'workspace-chat-message',
    aggregateId: message.id,
    payload: {
      messageId: message.id,
      threadId: message.channelId,
      actorUserId,
      ...(recipientUserIds.length > 0 ? { recipientUserIds: [...recipientUserIds] } : {}),
      ...(entityId ? { entityId } : {}),
      ...(latest === undefined ? {} : { latest }),
    },
  };
}

/** Số người tắt kênh tối đa đưa vào sự kiện (chặn kênh có rất nhiều người tắt làm phình gói). */
const MAX_MUTED_IN_EVENT = 1_000;

/** Nơi chứa luồng chat mà tin vừa gửi thuộc về, đủ để dựng thông báo "có tin mới". */
export interface ChatMessageNoticeContext {
  readonly entityType: ChatEntityType;
  readonly entityId: string;
  readonly projectId: string;
  /** Mã và tên của việc (hoặc dự án) để người nhận biết tin nằm ở đâu: `CV003 · Thanh toán đợt 1`. */
  readonly entityLabel: string;
  /** Những người thuộc việc/dự án đó (chưa loại người gửi và người được nhắc tên). */
  readonly memberUserIds: readonly string[];
  /**
   * Mọi người đang tắt thông báo kênh này (kể cả người không phải thành viên). Đi kèm sự kiện để bên gửi, khi cộng thêm người quản trị thấy mọi dự án vào
   * danh sách nhận, không báo người đã tắt kênh.
   */
  readonly mutedUserIds?: readonly string[];
}

/**
 * Sự kiện "có tin mới" cho những người thuộc việc hoặc dự án có luồng chat.
 *
 * Tin trong chat một việc báo người phụ trách và người cùng thực hiện việc đó; tin trong trao đổi chung của dự án
 * báo mọi thành viên dự án. Người gửi không tự nhận, và người được nhắc tên (@) đã có thông báo nhắc tên nên không
 * nhận thêm cái này. Không còn ai để báo thì không ghi gì (`undefined`).
 */
export function chatMessageNoticeEvent(
  message: Pick<
    ChatMessage,
    'id' | 'channelId' | 'body' | 'mentions' | 'createdBy' | 'attachmentDocumentId' | 'attachmentDocumentIds'
  >,
  context: ChatMessageNoticeContext,
): OutboxInput | undefined {
  // Tin có @all: mọi thành viên đã có thông báo nhắc tên nên danh sách thành viên để trống; vẫn ghi sự kiện (không người nhận) để bên gửi cộng người quản trị
  // thấy mọi dự án (họ không nằm trong danh sách thành viên và không được nhắc tên).
  const mentionsAll = message.mentions.includes(CHAT_MENTION_ALL_ID);
  const mentioned = new Set(message.mentions);
  const recipientUserIds = mentionsAll
    ? []
    : [...new Set(context.memberUserIds)].filter((userId) => userId !== message.createdBy && !mentioned.has(userId));
  const hasAttachment = Boolean(message.attachmentDocumentId) || (message.attachmentDocumentIds?.length ?? 0) > 0;
  return {
    type: 'workspace.chat.message.created',
    aggregateType: 'workspace-chat-message',
    aggregateId: message.id,
    payload: {
      messageId: message.id,
      threadId: message.channelId,
      entityType: context.entityType,
      entityId: context.entityId,
      projectId: context.projectId,
      entityLabel: context.entityLabel,
      recipientUserIds,
      ...((context.mutedUserIds?.length ?? 0) > 0 ? { mutedUserIds: [...new Set(context.mutedUserIds)].slice(0, MAX_MUTED_IN_EVENT) } : {}),
      actorUserId: message.createdBy,
      excerpt: message.body.trim().slice(0, 160) || (hasAttachment ? 'Đã gửi tệp đính kèm.' : ''),
      // Mở thẳng cuộc trò chuyện trong khung chat (tab "Dự án & Công việc"); id là công việc, hoặc dự án với trao đổi chung của dự án.
      deepLink: `/dashboard#chat/work/${context.entityId}`,
      sourceType: 'workspace_chat_message',
    },
  };
}

/**
 * Báo người thuộc việc/dự án khi có tin mới, trong cùng transaction với tin nhắn.
 *
 * Hai truy vấn: một lấy nơi chứa luồng cùng nhãn (kèm người phụ trách), một lấy người cùng thực hiện hoặc thành viên
 * dự án. Danh sách người nhận do server tính, không nhận từ client.
 */
async function writeChatMessageNotice(
  client: PoolClient,
  tenantId: string,
  message: Parameters<typeof chatMessageNoticeEvent>[0],
  actorUserId: string,
): Promise<void> {
  const channel = await client.query<Row>(
    `SELECT c.entity_type, c.entity_id, c.project_id,
            CASE c.entity_type WHEN 'work_item' THEN w.code ELSE p.code END AS code,
            CASE c.entity_type WHEN 'work_item' THEN w.title ELSE p.name END AS title,
            w.assignee_user_id
       FROM workspace_schema.chat_channels c
       JOIN workspace_schema.projects p ON p.id = c.project_id
       LEFT JOIN workspace_schema.work_items w ON c.entity_type = 'work_item' AND w.id = c.entity_id
      WHERE c.id = $1`,
    [message.channelId],
  );
  const row = channel.rows[0];
  if (!row) return;
  const entityType = str(row.entity_type) as ChatEntityType;
  const allMemberIds = await relatedUserIdsOf(client, row, actorUserId);
  // Người đã tắt thông báo kênh này không nhận thông báo "có tin mới" (người được nhắc tên đã bị loại ở thông báo nhắc tên nên
  // cũng không nhận cái này, dù họ tắt hay không).
  const muted = await mutedChatUsers(client, message.channelId, allMemberIds);
  const memberUserIds = allMemberIds.filter((userId) => !muted.has(userId));
  const mutedUserIds = await allMutedChatUsers(client, message.channelId);
  const event = chatMessageNoticeEvent(message, {
    entityType,
    entityId: str(row.entity_id),
    projectId: str(row.project_id),
    entityLabel: [row.code, row.title].filter(Boolean).map(str).join(' · '),
    memberUserIds,
    mutedUserIds,
  });
  if (event) await writeOutbox(client, tenantId, event);
}

/**
 * Những người liên quan tới luồng chat của một việc/dự án (chưa loại người gửi): MỌI thành viên của dự án chứa kênh, cho cả chat của
 * từng công việc lẫn trao đổi chung của dự án (đã tham gia dự án thì mọi chat trong dự án đều báo về). `row` có `project_id`.
 */
async function relatedUserIdsOf(client: PoolClient, row: Row, actorUserId: string): Promise<string[]> {
  const members = await client.query<Row>(
    `SELECT user_id FROM workspace_schema.project_members WHERE project_id = $1 AND user_id <> $2`,
    [row.project_id, actorUserId],
  );
  return members.rows.map((member) => str(member.user_id));
}

/** Người liên quan tới một kênh chat (cho thẻ @all), tính phía máy chủ từ kênh; kênh không còn thì rỗng. */
async function relatedChatUsers(client: PoolClient, channelId: string, actorUserId: string): Promise<{ userIds: string[] }> {
  const channel = await client.query<Row>(
    `SELECT c.entity_type, c.entity_id, c.project_id, w.assignee_user_id
       FROM workspace_schema.chat_channels c
       LEFT JOIN workspace_schema.work_items w ON c.entity_type = 'work_item' AND w.id = c.entity_id
      WHERE c.id = $1`,
    [channelId],
  );
  const row = channel.rows[0];
  if (!row) return { userIds: [] };
  return { userIds: [...new Set(await relatedUserIdsOf(client, row, actorUserId))].filter((userId) => userId !== actorUserId) };
}

/** Mọi thành viên của dự án; tài liệu không thuộc dự án nào thì không có người nhận. */
async function projectMemberIds(
  client: { query: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }> },
  projectId: string | null | undefined,
): Promise<string[]> {
  if (!projectId) return [];
  const result = await client.query(
    `SELECT user_id FROM workspace_schema.project_members WHERE project_id = $1`,
    [projectId],
  );
  return (result.rows as { user_id: string }[]).map((row) => String(row.user_id));
}

/* ---------------------------------------------- Người cùng làm, nhãn, mẫu lọc */

/**
 * Việc "của" một người (`param` là tham số SQL chứa userId): họ phụ trách,
 * hoặc là một trong những người cùng thực hiện. Bảng công việc phải có alias `w`.
 */
/** Thoát ký tự đặc biệt của LIKE (`%`, `_`, `\`): mã dự án có thể chứa gạch dưới. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Điều kiện chung của các truy vấn phân tích báo cáo: việc thuộc các dự án trong phạm vi, và (nếu lọc người) việc
 * người đó phụ trách hoặc cùng làm. Mỗi truy vấn gọi một lần để có danh sách tham số riêng.
 */
function reportParams(query: { readonly projectIds: readonly string[]; readonly userId?: string }): {
  values: unknown[];
  where: string[];
  /** Thêm một tham số, trả chỗ giữ `$n` của nó. */
  at: (value: unknown) => string;
} {
  const values: unknown[] = [query.projectIds];
  const where = ['w.project_id = ANY($1::uuid[])'];
  const at = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  if (query.userId) where.push(mine(at(query.userId)));
  return { values, where, at };
}

/**
 * Điều kiện SQL "dòng này không thuộc dự án đã xoá mềm". `projectIdColumn` rỗng (NULL) thì vẫn đạt (việc/sự kiện không gắn
 * dự án). Mọi truy vấn đọc xuyên dự án phải dùng điều kiện này (hoặc nối `projects` kèm `deleted_at IS NULL`): dự án đã xoá
 * bị ẩn ở SERVER chứ không chỉ ở giao diện.
 */
function notInDeletedProject(projectIdColumn: string, alias = 'xdp'): string {
  return `NOT EXISTS (SELECT 1 FROM workspace_schema.projects ${alias}
                      WHERE ${alias}.id = ${projectIdColumn} AND ${alias}.deleted_at IS NOT NULL)`;
}

/** Với bảng nhật ký trạng thái bí danh `h`: bỏ lần hoàn thành của việc thuộc dự án đã xoá mềm. */
const DONE_NOT_IN_DELETED_PROJECT = `NOT EXISTS (SELECT 1 FROM workspace_schema.work_items dw
                                                  JOIN workspace_schema.projects ddp ON ddp.id = dw.project_id
                                                 WHERE dw.id = h.work_item_id AND ddp.deleted_at IS NOT NULL)`;

/** Việc của `param` (phụ trách hoặc cùng làm), không tính việc của dự án đã xoá mềm. Alias công việc bắt buộc là `w`. */
/** Số dòng tối đa của "việc không giao cho tôi" ở Công việc của tôi (chống dự án rất lớn làm phình phản hồi). */
const EXTRA_VIEW_LIMIT = 3000;

function mine(param: string): string {
  return `((w.assignee_user_id = ${param} OR EXISTS (
            SELECT 1 FROM workspace_schema.work_item_participants wp
             WHERE wp.work_item_id = w.id AND wp.user_id = ${param}))
          AND ${notInDeletedProject('w.project_id', 'mdp')})`;
}

function mapTag(row: Row): Tag {
  return {
    id: str(row.id),
    name: str(row.name),
    color: opt(row.color),
    isActive: Boolean(row.is_active),
  };
}

const SAVED_FILTER_COLUMNS = `id, owner_user_id, view_key, name, filter_json, is_shared,
       project_id, created_at`;

function mapSavedFilter(row: Row): SavedFilter {
  return {
    id: str(row.id),
    ownerUserId: str(row.owner_user_id),
    viewKey: str(row.view_key) as SavedFilterView,
    name: str(row.name),
    filter: (row.filter_json ?? {}) as Record<string, unknown>,
    isShared: Boolean(row.is_shared),
    projectId: opt(row.project_id),
    createdAt: iso(row.created_at),
  };
}

/**
 * Gắn người cùng thực hiện và nhãn vào các công việc vừa đọc: hai truy vấn cho
 * cả lô, không phải một vòng cho mỗi việc.
 */
async function withExtras(db: Queryable, items: WorkItem[]): Promise<WorkItem[]> {
  if (items.length === 0) return items;
  const ids = items.map((item) => item.id);
  const [people, conditions, tags] = await Promise.all([
    db.query<Row>(
      `SELECT work_item_id, user_id FROM workspace_schema.work_item_participants
        WHERE work_item_id = ANY($1::uuid[]) ORDER BY created_at, user_id`,
      [ids],
    ),
    // Quy tắc nằm ở `work_items`, nhưng chỉ có nghĩa khi việc có điều kiện: việc không đặt điều kiện thì bỏ qua.
    db.query<Row>(
      `SELECT c.work_item_id, c.id, c.label, w.completion_rule, w.completion_min_required
         FROM workspace_schema.work_item_completion_conditions c
         JOIN workspace_schema.work_items w ON w.id = c.work_item_id
        WHERE c.work_item_id = ANY($1::uuid[])
        ORDER BY c.sort_order, c.created_at, c.id`,
      [ids],
    ),
    db.query<Row>(
      `SELECT et.entity_id, et.tag_id FROM workspace_schema.entity_tags et
         JOIN workspace_schema.tags t ON t.id = et.tag_id AND t.is_active
        WHERE et.entity_type = 'work_item' AND et.entity_id = ANY($1::uuid[])
        ORDER BY lower(t.name)`,
      [ids],
    ),
  ]);
  const group = (rows: Row[], key: string, value: string) => {
    const map = new Map<string, string[]>();
    for (const row of rows) {
      const list = map.get(str(row[key])) ?? [];
      list.push(str(row[value]));
      map.set(str(row[key]), list);
    }
    return map;
  };
  const byItemPeople = group(people.rows, 'work_item_id', 'user_id');
  const byItemTags = group(tags.rows, 'entity_id', 'tag_id');
  const byItemCompletion = new Map<string, WorkItemCompletionPolicy>();
  for (const row of conditions.rows) {
    const itemId = str(row.work_item_id);
    const policy = byItemCompletion.get(itemId);
    const condition = { id: str(row.id), label: str(row.label) };
    if (policy) {
      (policy.conditions as WorkItemCompletionPolicy['conditions'][number][]).push(condition);
    } else {
      byItemCompletion.set(itemId, {
        rule: str(row.completion_rule) as WorkItemCompletionPolicy['rule'],
        minRequired: optNum(row.completion_min_required),
        conditions: [condition],
      });
    }
  }
  return items.map((item) => ({
    ...item,
    participantUserIds: byItemPeople.get(item.id) ?? [],
    tagIds: byItemTags.get(item.id) ?? [],
    completion: byItemCompletion.get(item.id),
  }));
}

/**
 * Ghi điều kiện hoàn thành của một việc: thay toàn bộ quy tắc và danh sách.
 *
 * Điều kiện có `id` đang tồn tại thì giữ id (sửa chữ, đổi thứ tự); `id` lạ coi như điều kiện mới. Điều kiện không
 * còn trong danh sách thì xoá. `null` xoá hết và đưa quy tắc về mặc định.
 */
async function writeCompletion(
  db: Queryable,
  workItemId: string,
  completion: WorkItemCompletionInput | null,
  actorUserId: string,
): Promise<void> {
  const existing = await db.query<Row>(
    `SELECT id FROM workspace_schema.work_item_completion_conditions WHERE work_item_id = $1`,
    [workItemId],
  );
  const existingIds = new Set(existing.rows.map((row) => str(row.id)));
  const conditions = completion?.conditions ?? [];
  const kept = conditions
    .map((condition) => condition.id)
    .filter((id): id is string => Boolean(id) && existingIds.has(id as string));
  await db.query(
    `DELETE FROM workspace_schema.work_item_completion_conditions
      WHERE work_item_id = $1 AND id <> ALL($2::uuid[])`,
    [workItemId, kept],
  );
  for (const [index, condition] of conditions.entries()) {
    if (condition.id && existingIds.has(condition.id)) {
      await db.query(
        `UPDATE workspace_schema.work_item_completion_conditions
            SET label = $3, sort_order = $4
          WHERE id = $1 AND work_item_id = $2`,
        [condition.id, workItemId, condition.label, index],
      );
    } else {
      await db.query(
        `INSERT INTO workspace_schema.work_item_completion_conditions
           (work_item_id, label, sort_order, created_by)
         VALUES ($1, $2, $3, $4)`,
        [workItemId, condition.label, index, actorUserId],
      );
    }
  }
  const rule = completion && conditions.length > 0 ? completion.rule : 'all';
  await db.query(
    `UPDATE workspace_schema.work_items
        SET completion_rule = $2::varchar, completion_min_required = $3::smallint
      WHERE id = $1`,
    [workItemId, rule, rule === 'at_least' ? (completion?.minRequired ?? 1) : null],
  );
}

/** Thay toàn bộ người cùng thực hiện của một việc. */
async function replaceWorkItemParticipants(
  db: Queryable,
  workItemId: string,
  userIds: readonly string[],
  actorUserId: string,
): Promise<void> {
  await db.query(`DELETE FROM workspace_schema.work_item_participants WHERE work_item_id = $1`, [
    workItemId,
  ]);
  if (userIds.length === 0) return;
  await db.query(
    `INSERT INTO workspace_schema.work_item_participants (work_item_id, user_id, created_by)
     SELECT $1, unnest($2::uuid[]), $3
     ON CONFLICT DO NOTHING`,
    [workItemId, [...new Set(userIds)], actorUserId],
  );
}

/** Thay toàn bộ nhãn của một việc. */
async function replaceTags(
  db: Queryable,
  workItemId: string,
  tagIds: readonly string[],
  actorUserId: string,
): Promise<void> {
  await replaceEntityTags(db, 'work_item', workItemId, tagIds, actorUserId);
}

/** Thay toàn bộ nhãn của một đối tượng (việc, dự án). */
async function replaceEntityTags(
  db: Queryable,
  entityType: 'work_item' | 'project',
  entityId: string,
  tagIds: readonly string[],
  actorUserId: string,
): Promise<void> {
  await db.query(
    `DELETE FROM workspace_schema.entity_tags WHERE entity_type = $1 AND entity_id = $2`,
    [entityType, entityId],
  );
  if (tagIds.length === 0) return;
  await db.query(
    `INSERT INTO workspace_schema.entity_tags (tag_id, entity_type, entity_id, created_by)
     SELECT unnest($3::uuid[]), $1, $2, $4
     ON CONFLICT DO NOTHING`,
    [entityType, entityId, [...new Set(tagIds)], actorUserId],
  );
}

/** Gắn nhãn (còn dùng) vào các dự án vừa đọc: một truy vấn cho cả lô. */
async function withProjectTags(db: Queryable, projects: Project[]): Promise<Project[]> {
  if (projects.length === 0) return projects;
  const result = await db.query<Row>(
    `SELECT et.entity_id, et.tag_id FROM workspace_schema.entity_tags et
       JOIN workspace_schema.tags t ON t.id = et.tag_id AND t.is_active
      WHERE et.entity_type = 'project' AND et.entity_id = ANY($1::uuid[])
      ORDER BY lower(t.name)`,
    [projects.map((project) => project.id)],
  );
  const byProject = new Map<string, string[]>();
  for (const row of result.rows) {
    const list = byProject.get(str(row.entity_id)) ?? [];
    list.push(str(row.tag_id));
    byProject.set(str(row.entity_id), list);
  }
  return projects.map((project) => ({ ...project, tagIds: byProject.get(project.id) ?? [] }));
}

/* =========================================================================
   CÔNG VIỆC NGOÀI DỰ ÁN
   ========================================================================= */

/** Cột của việc giao lẻ (alias `t`) kèm thành viên và số việc con gom sẵn. */
/**
 * Người `userParam` xem được Công việc khác `taskAlias`: là người giao, người phụ trách hay thành viên của một việc bất
 * kỳ trong cùng cây (`root_id`). Bản SQL của `standaloneTaskRoleFor` (vai trực tiếp hoặc `isTreeMember`); sửa cùng nhau.
 */
function standaloneTaskVisibleSql(taskAlias: string, userParam: string): string {
  return `EXISTS (SELECT 1 FROM workspace_schema.standalone_tasks tv
                   WHERE tv.root_id = ${taskAlias}.root_id
                     AND (tv.created_by = ${userParam} OR tv.assignee_user_id = ${userParam}
                          OR EXISTS (SELECT 1 FROM workspace_schema.standalone_task_members tm
                                      WHERE tm.task_id = tv.id AND tm.user_id = ${userParam})))`;
}

/**
 * Tài liệu `documentAlias` được người `userParam` thấy, xét riêng theo Công việc khác: không gắn việc nào, hoặc gắn ít
 * nhất một việc người đó xem được. Liên kết trỏ vào việc đã xoá không khớp việc nào nên coi như không xem được. Bản
 * SQL của `canSeeTaskDocument`; sửa cùng nhau.
 */
function taskDocumentVisibleSql(documentAlias: string, userParam: string): string {
  return `(NOT EXISTS (SELECT 1 FROM workspace_schema.document_links sl
                        WHERE sl.document_id = ${documentAlias}.id AND sl.entity_type = 'standalone_task')
           OR EXISTS (SELECT 1 FROM workspace_schema.document_links sl
                        JOIN workspace_schema.standalone_tasks st ON st.id = sl.entity_id
                       WHERE sl.document_id = ${documentAlias}.id AND sl.entity_type = 'standalone_task'
                         AND ${standaloneTaskVisibleSql('st', userParam)}))`;
}

/**
 * Truy vấn đọc của màn Tài liệu, chạy trong một giao dịch chỉ đọc có `jit = off`.
 *
 * Các điều kiện phạm vi lồng nhau làm bộ lập kế hoạch ước lượng chi phí rất cao dù thực tế chạy vài mili giây, và máy chủ
 * (mặc định `jit_above_cost = 100000`) sẽ biên dịch JIT: đo trên tenant savina mất thêm khoảng 180 ms mỗi truy vấn. Tắt JIT
 * cho riêng giao dịch này, không đổi cấu hình của kết nối dùng chung.
 */
async function readQuery<T extends QueryResultRow>(
  pool: Pool,
  sql: string,
  values: readonly unknown[] = [],
): Promise<{ rows: T[] }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL jit = off');
    const result = await client.query<T>(sql, values as unknown[]);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** `WITH a AS (...), b AS (...)` hoặc rỗng khi không có CTE. */
function withSql(ctes: readonly string[]): string {
  return ctes.length === 0 ? '' : `WITH ${ctes.join(',\n')}`;
}

/** Mẫu `ILIKE '%từ%'` đã escape `%`, `_`, `\`; rỗng nếu không có từ khoá. */
function likePattern(search: string | undefined): string | undefined {
  const text = search?.trim();
  return text ? `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : undefined;
}

/**
 * Thư mục cấp dự án: thuộc một dự án mà cha không thuộc dự án nào (đứng trong kho đơn vị) hoặc là gốc kho riêng của dự án.
 * Nhóm "theo dự án" của cây gom đúng các thư mục này.
 */
const PROJECT_LEVEL_SQL = (alias: string) =>
  `(${alias}.parent_id IS NULL OR NOT EXISTS (SELECT 1 FROM workspace_schema.document_folders ${alias}_pp
                                               WHERE ${alias}_pp.id = ${alias}.parent_id AND ${alias}_pp.project_id IS NOT NULL))`;

/**
 * Luật xem tài liệu/thư mục viết thành SQL, theo cờ trong `DocumentScope`. Mọi truy vấn của màn Tài liệu (cây, danh sách,
 * đếm, tìm kiếm) đi qua đây, nên người ngoài phạm vi không bao giờ nhận dòng đó (kể cả để đếm).
 *
 * - `ctes`: tập dự án người xem tham gia và tập tài liệu gắn việc người xem thấy, tính MỘT lần theo chỉ mục
 *   (thành viên, chủ/người phụ trách việc, cây việc) thay vì dò từng dòng.
 * - `document(a)`: điều kiện cho `documents` có bí danh `a`. `folder(a)`: cho `document_folders`. `container(a)`: thư mục cấp
 *   đơn vị chỉ có con bị ẩn thì ẩn luôn (không lộ tên "GV…" qua thư mục cha); thư mục rỗng thật vẫn hiện.
 *
 * Bản SQL của `canSeeTaskDocument` + `requireProjectMember`: sửa luật ở đâu thì sửa ở cả hai.
 */
function documentScopeSql(scope: DocumentScope, bind: (value: unknown) => string) {
  const ctes: string[] = [];
  let viewer: string | undefined;
  const viewerParam = () => (viewer ??= bind(scope.viewerUserId));
  if (!scope.allProjects) {
    ctes.push(`my_projects AS MATERIALIZED (
      SELECT project_id FROM workspace_schema.project_members WHERE user_id = ${viewerParam()})`);
  }
  if (!scope.allTaskDocuments) {
    ctes.push(`my_task_docs AS MATERIALIZED (
      SELECT l.document_id FROM workspace_schema.document_links l
       WHERE l.entity_type = 'standalone_task'
         AND l.entity_id IN (SELECT t.id FROM workspace_schema.standalone_tasks t
                              WHERE t.root_id IN (
                                SELECT root_id FROM workspace_schema.standalone_tasks
                                 WHERE created_by = ${viewerParam()} OR assignee_user_id = ${viewerParam()}
                                UNION
                                SELECT t2.root_id FROM workspace_schema.standalone_task_members m
                                  JOIN workspace_schema.standalone_tasks t2 ON t2.id = m.task_id
                                 WHERE m.user_id = ${viewerParam()})))`);
  }
  // Dự án đã xoá mềm bị ẩn với MỌI người xem, kể cả người thấy mọi dự án.
  const projectOk = (column: string) =>
    scope.allProjects
      ? notInDeletedProject(column, 'xdp')
      : `((${column} IS NULL OR ${column} IN (SELECT project_id FROM my_projects)) AND ${notInDeletedProject(column, 'xdp')})`;
  const taskDocOk = (id: string, alias: string) =>
    scope.allTaskDocuments
      ? 'TRUE'
      : `(NOT EXISTS (SELECT 1 FROM workspace_schema.document_links ${alias}l
                       WHERE ${alias}l.document_id = ${id} AND ${alias}l.entity_type = 'standalone_task')
          OR ${id} IN (SELECT document_id FROM my_task_docs))`;

  const document = (alias: string) => `(${projectOk(`${alias}.project_id`)} AND ${taskDocOk(`${alias}.id`, `${alias}_`)})`;
  const folder = (alias: string) => {
    const parts = [`${alias}.is_active`, projectOk(`${alias}.project_id`)];
    if (!scope.allTaskDocuments) {
      // Thư mục cấp đơn vị có tài liệu mà người xem không thấy tài liệu nào (mọi tài liệu gắn việc của người khác) thì ẩn.
      parts.push(`(${alias}.project_id IS NOT NULL
        OR NOT EXISTS (SELECT 1 FROM workspace_schema.documents ${alias}_d WHERE ${alias}_d.folder_id = ${alias}.id)
        OR EXISTS (SELECT 1 FROM workspace_schema.documents ${alias}_d
                    WHERE ${alias}_d.folder_id = ${alias}.id AND ${taskDocOk(`${alias}_d.id`, `${alias}_x`)}))`);
    }
    return parts.join(' AND ');
  };
  const container = (alias: string) =>
    scope.allTaskDocuments
      ? 'TRUE'
      : `(${alias}.project_id IS NOT NULL
          OR NOT EXISTS (SELECT 1 FROM workspace_schema.document_folders ${alias}_k
                          WHERE ${alias}_k.parent_id = ${alias}.id AND ${alias}_k.is_active)
          OR EXISTS (SELECT 1 FROM workspace_schema.documents ${alias}_e WHERE ${alias}_e.folder_id = ${alias}.id)
          OR EXISTS (SELECT 1 FROM workspace_schema.document_folders ${alias}_c
                      WHERE ${alias}_c.parent_id = ${alias}.id AND ${folder(`${alias}_c`)}))`;
  return { ctes, document, folder, container };
}

/** Nhóm loại tệp của bộ lọc "Loại tệp" (cùng cách chia với `kindOf` của giao diện), tính trên phiên bản hiện hành `cv`. */
function documentKindSql(kind: string): string | undefined {
  const type = `coalesce(cv.content_type, '')`;
  const name = `coalesce(cv.file_name, '')`;
  const pdf = `(${type} ILIKE '%pdf%' OR ${name} ILIKE '%.pdf')`;
  const image = `(${type} LIKE 'image/%')`;
  const office = `(${type} ~* 'word|excel|powerpoint|officedocument|opendocument|msword')`;
  const archive = `(${type} ~* 'zip|compressed|csv|json|xml|text/plain')`;
  switch (kind) {
    case 'pdf':
      return pdf;
    case 'image':
      return `(NOT ${pdf} AND ${image})`;
    case 'office':
      return `(NOT ${pdf} AND NOT ${image} AND ${office})`;
    case 'archive':
      return `(NOT ${pdf} AND NOT ${image} AND NOT ${office} AND ${archive})`;
    case 'other':
      return `(NOT ${pdf} AND NOT ${image} AND NOT ${office} AND NOT ${archive})`;
    default:
      return undefined;
  }
}

/**
 * Danh sách tài liệu theo bộ lọc, có hoặc không phân trang.
 *
 * Trang được cắt TRƯỚC (CTE `page`), rồi mới nối phiên bản, đếm phiên bản, tham chiếu, công việc gắn — nên chi phí theo kích
 * thước trang chứ không theo số tài liệu của tenant. Không `page` thì lấy hết (tab Tài liệu của dự án/công việc).
 */
async function documentPage(
  poolSource: Promise<Pool> | Pool,
  options: DocumentListQuery,
  page?: { offset: number; limit: number },
): Promise<{ items: DocumentSummary[]; total: number }> {
  const pool = await poolSource;
  const where: string[] = [];
  const values: unknown[] = [];
  const bind = (value: unknown, cast = '') => {
    values.push(value);
    return `$${values.length}${cast}`;
  };
  const scope = options.scope ? documentScopeSql(options.scope, (value) => bind(value, '::uuid')) : undefined;
  if (scope) where.push(scope.document('d'));
  else where.push(notInDeletedProject('d.project_id'));

  // Dự án và thư mục tính cả tài liệu **tham chiếu** tới thư mục của chúng. Tài liệu đó có thể thuộc dự án khác; phạm vi
  // người xem (ở trên) đã loại tài liệu của dự án họ không tham gia.
  if (options.projectId) {
    const p = bind(options.projectId, '::uuid');
    where.push(`(d.project_id = ${p}
                 OR EXISTS (SELECT 1 FROM workspace_schema.document_folder_refs r
                              JOIN workspace_schema.document_folders rf ON rf.id = r.folder_id
                             WHERE r.document_id = d.id AND rf.is_active AND rf.project_id = ${p}))`);
  }
  if (options.folderId) {
    const f = bind(options.folderId, '::uuid');
    where.push(`(d.folder_id = ${f}
                 OR EXISTS (SELECT 1 FROM workspace_schema.document_folder_refs r
                             WHERE r.document_id = d.id AND r.folder_id = ${f}))`);
  }
  if (options.status) where.push(`d.status = ${bind(options.status)}`);
  if (options.audience) where.push(`d.audience = ${bind(options.audience)}`);
  const search = likePattern(options.search);
  if (search) where.push(`d.name ILIKE ${bind(search)}`);
  if (options.linkedTo) {
    const type = bind(options.linkedTo.entityType);
    const id = bind(options.linkedTo.entityId);
    where.push(`EXISTS (SELECT 1 FROM workspace_schema.document_links l
                         WHERE l.document_id = d.id AND l.entity_type = ${type} AND l.entity_id = ${id})`);
  }
  const kindSql = options.kind ? documentKindSql(options.kind) : undefined;
  if (kindSql) where.push(kindSql);
  if (options.mineUserId) {
    const u = bind(options.mineUserId, '::uuid');
    where.push(`(d.created_by = ${u} OR d.locked_by_user_id = ${u})`);
  }
  const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const head = withSql(scope?.ctes ?? []);
  const fromSql = `FROM workspace_schema.documents d
                   ${kindSql ? 'LEFT JOIN workspace_schema.document_versions cv ON cv.id = d.current_version_id' : ''}`;

  const direction = options.direction === 'asc' ? 'ASC' : 'DESC';
  const orderBy =
    options.sort === 'name'
      ? `lower(d.name) ${options.direction === 'desc' ? 'DESC' : 'ASC'}, d.id`
      : `d.updated_at ${options.direction === 'asc' ? 'ASC' : direction}, d.id`;

  let total = 0;
  let limitSql = '';
  const countValues = [...values];
  if (page) {
    const offset = Math.max(0, Math.trunc(page.offset));
    const limit = Math.max(1, Math.trunc(page.limit));
    limitSql = `OFFSET ${bind(offset)} LIMIT ${bind(limit)}`;
  }
  const outerOrder =
    options.sort === 'name'
      ? `lower(d.name) ${options.direction === 'desc' ? 'DESC' : 'ASC'}, d.id`
      : `d.updated_at ${options.direction === 'asc' ? 'ASC' : direction}, d.id`;

  const countPromise = page
    ? readQuery<{ count: string }>(pool, 
        `${head} SELECT count(*)::text AS count ${fromSql} ${clause}`,
        countValues,
      )
    : undefined;

  // Phiên bản hiện hành lấy kèm bằng LEFT JOIN, không phải N+1 lời gọi.
  const pageSql = `${head}${head ? ',' : 'WITH'} page AS (
      SELECT d.* ${fromSql} ${clause} ORDER BY ${orderBy} ${limitSql})
    SELECT ${qualified(DOCUMENT_COLUMNS, 'd')},
           v.id AS v_id, v.document_id AS v_document_id, v.version_no AS v_version_no,
           v.file_name AS v_file_name, v.content_type AS v_content_type,
           v.size_bytes AS v_size_bytes, v.checksum AS v_checksum,
           v.change_note AS v_change_note, v.uploaded_by AS v_uploaded_by,
           v.created_at AS v_created_at,
           (SELECT COUNT(*) FROM workspace_schema.document_versions vv
             WHERE vv.document_id = d.id)::text AS version_count,
           ARRAY(SELECT r.folder_id::text FROM workspace_schema.document_folder_refs r
                  WHERE r.document_id = d.id
                  ORDER BY r.created_at) AS ref_folder_ids,
           (SELECT COALESCE(json_agg(json_build_object(
                     'id', w.id, 'code', w.code, 'title', w.title, 'projectId', w.project_id)
                     ORDER BY l.created_at), '[]'::json)
              FROM workspace_schema.document_links l
              JOIN workspace_schema.work_items w ON w.id = l.entity_id
             WHERE l.document_id = d.id AND l.entity_type = 'work_item') AS linked_work_items,
           (SELECT f.name FROM workspace_schema.document_folders f WHERE f.id = d.folder_id) AS folder_name,
           (SELECT p.name FROM workspace_schema.projects p WHERE p.id = d.project_id) AS project_name
      FROM page d
      LEFT JOIN workspace_schema.document_versions v ON v.id = d.current_version_id
     ORDER BY ${outerOrder}`;
  const [countResult, result] = await Promise.all([countPromise, readQuery<Row>(pool, pageSql, values)]);
  total = countResult ? Number(countResult.rows[0]?.count ?? '0') : result.rows.length;

  const items = result.rows.map((row) => ({
    ...mapDocument(row),
    currentVersion: row.v_id
      ? mapVersion({
          id: row.v_id,
          document_id: row.v_document_id,
          version_no: row.v_version_no,
          file_name: row.v_file_name,
          content_type: row.v_content_type,
          size_bytes: row.v_size_bytes,
          checksum: row.v_checksum,
          change_note: row.v_change_note,
          uploaded_by: row.v_uploaded_by,
          created_at: row.v_created_at,
        } as Row)
      : undefined,
    versionCount: num(row.version_count),
    folderName: opt(row.folder_name),
    projectName: opt(row.project_name),
    refFolderIds: Array.isArray(row.ref_folder_ids) ? row.ref_folder_ids.map(String) : [],
    linkedWorkItems: Array.isArray(row.linked_work_items)
      ? (row.linked_work_items as { id: string; code: string; title: string; projectId: string }[]).map(
          (item) => ({
            id: String(item.id),
            code: String(item.code),
            title: String(item.title),
            projectId: String(item.projectId),
          }),
        )
      : [],
  }));
  return { items, total };
}

const STANDALONE_TASK_SELECT = `t.id, t.code, t.title, t.description, t.status, t.priority,
       t.parent_id, t.root_id, t.depth,
       t.assignee_user_id, t.planned_start, t.due_date, t.actual_start, t.actual_end,
       t.progress_percent, t.manual_progress_percent, t.created_by, t.created_at, t.updated_at,
       t.status_changed_at, t.execution_type, t.procedure_definition_id, t.procedure_status,
       t.procedure_instance_id, t.procedure_instance_code, t.procedure_error,
       t.reversed_at, t.reversed_by, t.reversed_by_name, t.reversal_reason,
       t.adjustment_requested, t.adjustment_of_id, t.blocked_reason,
       ARRAY(SELECT m.user_id::text FROM workspace_schema.standalone_task_members m
              WHERE m.task_id = t.id AND m.role = 'participant' ORDER BY m.created_at) AS participant_ids,
       ARRAY(SELECT m.user_id::text FROM workspace_schema.standalone_task_members m
              WHERE m.task_id = t.id AND m.role = 'follower' ORDER BY m.created_at) AS follower_ids,
       (SELECT COUNT(*) FROM workspace_schema.standalone_tasks c WHERE c.parent_id = t.id) AS child_count,
       (SELECT COUNT(*) FROM workspace_schema.standalone_tasks c
         WHERE c.parent_id = t.id AND c.status NOT IN ('done','cancelled')) AS open_child_count`;

function mapStandaloneTask(row: Row): StandaloneTask {
  const procedureStatus = opt(row.procedure_status) as StandaloneTaskProcedureStatus | undefined;
  return {
    id: str(row.id),
    code: str(row.code),
    title: str(row.title),
    description: opt(row.description),
    status: str(row.status) as WorkItemStatus,
    priority: str(row.priority) as StandaloneTask['priority'],
    parentId: opt(row.parent_id),
    rootId: str(row.root_id),
    depth: num(row.depth),
    childCount: num(row.child_count),
    openChildCount: num(row.open_child_count),
    executionType: str(row.execution_type) as StandaloneTask['executionType'],
    procedure:
      row.procedure_definition_id && procedureStatus
        ? {
            definitionId: str(row.procedure_definition_id),
            status: procedureStatus,
            instanceId: opt(row.procedure_instance_id),
            instanceCode: opt(row.procedure_instance_code),
            error: opt(row.procedure_error),
          }
        : undefined,
    reversal: row.reversed_at
      ? {
          reversedAt: iso(row.reversed_at),
          reversedBy: str(row.reversed_by),
          reversedByName: opt(row.reversed_by_name),
          reason: str(row.reversal_reason),
          adjustmentRequested: row.adjustment_requested === true,
        }
      : undefined,
    adjustmentOfId: opt(row.adjustment_of_id),
    // Lý do chỉ có nghĩa khi đang vướng mắc: bản app cũ đổi trạng thái mà không xoá cột, nên không tin cột khi trạng thái đã khác.
    blockedReason: row.status === 'blocked' ? opt(row.blocked_reason) : undefined,
    assigneeUserId: str(row.assignee_user_id),
    participantUserIds: ((row.participant_ids as unknown[] | null) ?? []).map(str),
    followerUserIds: ((row.follower_ids as unknown[] | null) ?? []).map(str),
    plannedStart: day(row.planned_start),
    dueDate: day(row.due_date),
    actualStart: day(row.actual_start),
    actualEnd: day(row.actual_end),
    ...progressFields(row),
    createdBy: str(row.created_by),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    statusChangedAt: iso(row.status_changed_at),
  };
}

/** Người thực hiện việc (`param` chứa userId): phụ trách hoặc cùng làm. Bảng có alias `t`. */
function taskExecutor(param: string): string {
  return `(t.assignee_user_id = ${param} OR EXISTS (
            SELECT 1 FROM workspace_schema.standalone_task_members m
             WHERE m.task_id = t.id AND m.user_id = ${param} AND m.role = 'participant'))`;
}

async function readStandaloneTask(
  db: Queryable,
  taskId: string,
  forUpdate = false,
): Promise<StandaloneTask | undefined> {
  const result = await db.query<Row>(
    `SELECT ${STANDALONE_TASK_SELECT}
       FROM workspace_schema.standalone_tasks t
      WHERE t.id = $1${forUpdate ? ' FOR UPDATE OF t' : ''}`,
    [taskId],
  );
  const row = result.rows[0];
  return row ? mapStandaloneTask(row) : undefined;
}

/**
 * Đổi trạng thái một việc trong transaction đang mở, ghi nhật ký và tính lại
 * tiến độ các việc cha. `undefined` khi trạng thái hiện tại đã khác `from`.
 */
async function setStandaloneStatus(
  client: PoolClient,
  taskId: string,
  actorUserId: string,
  from: WorkItemStatus,
  next: WorkItemStatus,
  note: string | undefined,
  today: string,
): Promise<StandaloneTask | undefined> {
  // So trạng thái ngay trong câu UPDATE: người khác đổi trước thì không dòng
  // nào khớp, và người gọi nhận xung đột thay vì đè lên.
  const updated = await adjustmentGuard(() => client.query<{ parent_id: string | null }>(
    `UPDATE workspace_schema.standalone_tasks
        SET status = $3::varchar,
            actual_start = CASE WHEN $3::varchar = 'in_progress' AND actual_start IS NULL
                                THEN $4::date ELSE actual_start END,
            actual_end   = CASE WHEN $3::varchar IN ('done','cancelled') THEN $4::date ELSE NULL END,
            -- Hoàn tác việc đã xong (done -> việc đang mở) thì về 0% chứ không giữ 100% của lần hoàn thành.
            -- Chờ duyệt cũng là 100% (người làm đã xong, chờ xác nhận); rời Chờ duyệt về việc đang mở thì về 0% như hoàn tác,
            -- tầng ứng dụng khôi phục số của báo cáo gần nhất nếu có.
            progress_percent = CASE WHEN $3::varchar IN ('done', 'review') THEN 100
                                    WHEN $3::varchar = 'todo' THEN 0
                                    WHEN $2::varchar IN ('done', 'review') AND $3::varchar <> 'cancelled' THEN 0
                                    ELSE progress_percent END,
            -- Hoàn thành, Chờ duyệt, về Chưa làm hoặc mở lại: bỏ tiến độ nhập tay để không còn hiện con số cũ.
            manual_progress_percent = CASE WHEN $3::varchar IN ('done', 'review', 'todo') THEN NULL
                                           WHEN $2::varchar IN ('done', 'review') AND $3::varchar <> 'cancelled' THEN NULL
                                           ELSE manual_progress_percent END,
            -- Lý do vướng mắc chỉ sống cùng trạng thái Vướng mắc: vào thì ghi, rời đi thì xoá.
            blocked_reason = CASE WHEN $3::varchar = 'blocked' THEN $5::text ELSE NULL END,
            status_changed_at = now(),
            updated_at = now()
      WHERE id = $1 AND status = $2::varchar
      RETURNING parent_id`,
    [taskId, from, next, today, next === 'blocked' ? (note ?? null) : null],
  ));
  if (updated.rowCount === 0) return undefined;
  await client.query(
    `INSERT INTO workspace_schema.standalone_task_history
       (task_id, from_status, to_status, note, created_by)
     VALUES ($1, $2, $3, $4, $5)`,
    [taskId, from, next, note ?? null, actorUserId],
  );
  // Việc có việc con rời Chờ duyệt: SQL trên đã đưa số về 0%, nên tính lại ngay từ con (việc lá không có con thì không đổi).
  await rollUpStandaloneProgress(client, taskId);
  await rollUpStandaloneProgress(client, updated.rows[0]?.parent_id ?? undefined);
  return readStandaloneTask(client, taskId);
}

/**
 * Tính lại tiến độ từ việc cha `parentId` lên tới việc gốc: trung bình tiến độ
 * các việc con chưa huỷ. Việc cha đã đóng giữ nguyên; việc cha mà mọi con đều
 * huỷ cũng giữ nguyên (không có gì để tính).
 */
async function rollUpStandaloneProgress(
  client: PoolClient,
  parentId: string | null | undefined,
): Promise<void> {
  let current = parentId ?? undefined;
  // Cây tối đa 10 cấp; vòng lặp có trần để dữ liệu hỏng không thành lặp vô hạn.
  for (let guard = 0; current && guard < 10; guard++) {
    const result = await client.query<{ parent_id: string | null }>(
      `UPDATE workspace_schema.standalone_tasks p
          SET progress_percent = sub.avg, updated_at = now()
         FROM (SELECT ROUND(AVG(COALESCE(manual_progress_percent, progress_percent)))::smallint AS avg
                 FROM workspace_schema.standalone_tasks
                WHERE parent_id = $1 AND status <> 'cancelled') sub
        WHERE p.id = $1 AND sub.avg IS NOT NULL AND p.status NOT IN ('done','cancelled')
        RETURNING p.parent_id`,
      [current],
    );
    if (result.rowCount === 0) {
      // Không cập nhật (đã đóng / không có con) nhưng vẫn đi tiếp lên trên.
      const parent = await client.query<{ parent_id: string | null }>(
        `SELECT parent_id FROM workspace_schema.standalone_tasks WHERE id = $1`,
        [current],
      );
      current = parent.rows[0]?.parent_id ?? undefined;
    } else {
      current = result.rows[0]?.parent_id ?? undefined;
    }
  }
}

/**
 * Một việc đã huỷ hiệu lực chỉ có một việc điều chỉnh còn hiệu lực (unique
 * index). Hai lượt lập cùng lúc, hay mở lại một việc điều chỉnh đã huỷ trong
 * khi đã có việc khác: báo rõ thay vì lỗi 500.
 */
async function adjustmentGuard<TValue>(work: () => Promise<TValue>): Promise<TValue> {
  try {
    return await work();
  } catch (error) {
    const failure = error as { code?: string; constraint?: string } | null;
    if (failure?.code === '23505' && failure.constraint === 'standalone_tasks_one_open_adjustment') {
      throw new WorkspaceValidationError(
        'Việc gốc đã có một công việc điều chỉnh còn hiệu lực; hãy huỷ việc điều chỉnh đó trước.',
      );
    }
    throw error;
  }
}

/** Thay toàn bộ thành viên; tầng ứng dụng đã bảo đảm một người chỉ một vai. */
async function replaceStandaloneTaskMembers(
  client: PoolClient,
  taskId: string,
  participantUserIds: readonly string[],
  followerUserIds: readonly string[],
  actorUserId: string,
): Promise<void> {
  await client.query(`DELETE FROM workspace_schema.standalone_task_members WHERE task_id = $1`, [
    taskId,
  ]);
  const rows = [
    ...participantUserIds.map((userId) => [userId, 'participant'] as const),
    ...followerUserIds.map((userId) => [userId, 'follower'] as const),
  ];
  if (rows.length === 0) return;
  await client.query(
    `INSERT INTO workspace_schema.standalone_task_members (task_id, user_id, role, created_by)
     SELECT $1, u.user_id::uuid, u.role, $4
       FROM unnest($2::text[], $3::text[]) AS u(user_id, role)
     ON CONFLICT (task_id, user_id) DO NOTHING`,
    [taskId, rows.map((row) => row[0]), rows.map((row) => row[1]), actorUserId],
  );
}

/** Thông báo cho một lần đổi trạng thái; `undefined` khi bước này không cần báo ai. */
function statusEvent(
  task: StandaloneTask,
  actorUserId: string,
  from: WorkItemStatus,
  next: WorkItemStatus,
  note: string | undefined,
): OutboxInput | undefined {
  const executors = [task.assigneeUserId, ...task.participantUserIds];
  // Từ Chờ duyệt về Đang làm: người giao bấm là "trả lại"; người thực hiện
  // bấm là tự rút lại — không báo ai cả.
  const returned = from === 'review' && next === 'in_progress' && actorUserId === task.createdBy;
  if (next === 'review') {
    return standaloneTaskEvent('review-requested', task, actorUserId, [task.createdBy], note);
  }
  if (returned) return standaloneTaskEvent('returned', task, actorUserId, executors, note);
  if (next === 'done') {
    return standaloneTaskEvent('completed', task, actorUserId, [
      task.createdBy,
      ...executors,
      ...task.followerUserIds,
    ]);
  }
  if (next === 'cancelled') {
    return standaloneTaskEvent('cancelled', task, actorUserId, executors, note);
  }
  return undefined;
}

/**
 * Sự kiện thông báo của việc giao lẻ.
 *
 * Người nhận tính sẵn ở đây; bên thông báo tự bỏ người vừa thao tác
 * (`actorUserId`) khỏi danh sách.
 */
function standaloneTaskEvent(
  kind:
    | 'assigned'
    | 'review-requested'
    | 'returned'
    | 'completed'
    | 'cancelled'
    | 'reversed'
    | 'procedure-failed',
  task: StandaloneTask,
  actorUserId: string,
  recipientUserIds: readonly string[],
  note?: string,
): OutboxInput {
  return {
    type: `workspace.standalone-task.${kind}`,
    aggregateType: 'workspace-standalone-task',
    aggregateId: task.id,
    payload: {
      taskId: task.id,
      code: task.code,
      title: task.title,
      dueDate: task.dueDate ?? null,
      note: note ?? null,
      recipientUserIds: [...new Set(recipientUserIds)],
      actorUserId,
      deepLink: `/modules/workspace#tasks/${task.id}`,
    },
  };
}
