import { Inject, Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import {
  FINANCE_BULK_APPROVE_MAX,
  FINANCE_STEP_VOUCHER_KINDS,
  FINANCE_VOUCHER_KINDS,
  type FinanceAccount,
  type FinanceBulkApproveRequest,
  type FinanceBulkApproveResult,
  type FinanceBulkSkipReason,
  type FinanceCancelVoucherResult,
  type FinanceListColumns,
  type FinanceInstanceReversalCheck,
  type FinanceIntegrationCapabilities,
  type FinanceVoucherSourceSibling,
  type FinanceVoucherSource,
  type FinanceVoucherSourceState,
  type FinanceApprovalBinding,
  type FinanceProcedureActionRequest,
  type SaveFinanceApprovalBindingRequest,
  type SaveFinanceApprovalBindingResponse,
  type FinanceCapabilities,
  type FinanceCatalogs,
  type FinanceCounterpartyGroup,
  type FinanceDashboard,
  type FinanceMyTasks,
  type FinanceLedgerEntry,
  type FinancePage,
  type FinanceProjectVoucherList,
  type FinanceReason,
  type FinanceReport,
  type FinanceLedgerReport,
  type FinanceLedgerReportQuery,
  type LinkFinanceVoucherProjectRequest,
  type EditApprovedFinanceVoucherRequest,
  type FinanceReportQuery,
  type FinanceSettings,
  type FinanceVoucher,
  type FinanceVoucherKind,
  type FinanceVoucherList,
  type FinanceVoucherListQuery,
  type SaveFinanceAccountRequest,
  type SaveFinanceCounterpartyGroupRequest,
  type SaveFinanceReasonRequest,
  type SaveFinanceSettingsRequest,
  type SaveFinanceVoucherRequest,
} from '@enterprise-platform/contracts-finance';
import {
  approvableKinds,
  balanceMessageFor,
  can,
  canApprove,
  canDeleteVoucher,
  canReverse,
  canCreate,
  canReadAll,
  canSeeBalances,
  creatableKinds,
  hasAnyFinanceAccess,
  type FinanceActor,
} from '../domain/finance.access.js';
import { FinanceError, conflict, forbidden, invalid, notFound } from '../domain/finance.error.js';
import { computeVoucherPermissions, isValidDate, normalizeVoucherInput } from '../domain/voucher.rules.js';
import { accountLedger, getAccount, listAccounts, saveAccount, type LedgerQuery } from '../infrastructure/accounts.store.js';
import {
  listCatalogs,
  loadSettings,
  saveCounterpartyGroup,
  saveReason,
  saveSettings,
} from '../infrastructure/catalogs.store.js';
import type { InternalProjectOptionList, InternalWorkItemOption } from '@enterprise-platform/contracts-workspace';
import {
  FINANCE_STORAGE,
  attachmentDownload,
  completeAttachment,
  createAttachment,
  removeAttachment,
  type FinanceStoragePort,
} from '../infrastructure/attachments.store.js';
import { FinanceDatabase, dateOnly, num, optStr, todayVn } from '../infrastructure/finance.database.js';
import {
  FINANCE_STEP_UNVERIFIED_CODE,
  applyProcedureAction,
  fetchPublishedProcedureDefinition,
  isProcedureReachable,
  listPublishedProcedures,
  procedureStepCanAct,
  procedureStepUnpostCheck,
  procedureUnavailable,
  type ForwardedSession,
} from '../infrastructure/procedure-api.js';
import {
  activeHandler,
  cancelSourcedVoucher,
  loadSourceRow,
  mapSource,
  openSourceCandidates,
  postSourcedVoucher,
  retrySourceReversal,
  returnSourcedVoucher,
  sourceReversalCheck,
  sourcedAllocationProblem,
  takeOverSourcedVoucher,
  unpostSourcedVoucher,
  updateSourcedVoucher,
  voucherSourceSplitReady,
  sourcesOfInstance,
  allocationOfSource,
} from '../infrastructure/voucher-sources.store.js';
import {
  bindingFor,
  createProcedureLink,
  currentLink,
  listBindings,
  procedureView,
  reconcileLink,
  retryLink,
  reversalCheck,
  saveBinding,
  startProcedureForLink,
  voucherOfLink,
} from '../infrastructure/procedure-links.store.js';
import { financeDashboard, financeLedgerReport, financeReport } from '../infrastructure/reports.store.js';
import { loadListColumns, saveListColumns } from '../infrastructure/user-preferences.store.js';
import { fetchWorkspaceWorkItem, listWorkspaceProjects, listWorkspaceWorkItems, projectFinanceAccess } from '../infrastructure/workspace-api.js';
import { resolveWorkspaceLinks } from '../infrastructure/workspace-links.js';
import { editApprovedVoucher, linkProjectAfterApproval } from '../infrastructure/voucher-post-approval.store.js';
import {
  DEFAULT_CANCEL_NOTE,
  PROCEDURE_BOUND_REASON,
  approveVoucher,
  assertCanCancelUnposted,
  cancelVoucher,
  isProcedureSource,
  rejectVoucher,
  reversalBlocker,
  reverseVoucher,
  sourceRequester,
  submitErrors,
  submitVoucher,
} from '../infrastructure/voucher-workflow.js';
import {
  applyExternalSourceRequest,
  cancelExternalSource,
  externalSourceState,
  externalSourceStateOfVoucher,
  parseExternalSourceRequest,
  planExternalVoucher,
} from '../infrastructure/external-sources.store.js';
import {
  canViewVoucher,
  createVoucher,
  deleteDraft,
  listProjectVouchers,
  listVoucherTasks,
  listVouchers,
  loadStoredLinks,
  loadVoucherRecord,
  mapAttachment,
  mapEvent,
  mapInvoice,
  mapLine,
  mapRelatedProject,
  mapSummary,
  peekNextCode,
  possibleDuplicates,
  taxAmountOf,
  updateVoucher,
  voucherMissingFields,
} from '../infrastructure/vouchers.store.js';

function requirePermission(actor: FinanceActor, action: string, message: string): void {
  if (!can(actor, action)) throw forbidden(message);
}

/** Dùng được màn hình phiếu của loại này: lập, duyệt, hoặc đọc toàn bộ. */
function requireKindAccess(actor: FinanceActor, kind: FinanceVoucherKind): void {
  if (!FINANCE_VOUCHER_KINDS.includes(kind)) throw invalid('Loại phiếu không hợp lệ.');
  if (!canCreate(actor, kind) && !canApprove(actor, kind) && !canReverse(actor, kind) && !canReadAll(actor)) throw forbidden('Bạn không có quyền với loại phiếu này.');
}

/** Lý do người duyệt không "Duyệt ghi sổ" được phiếu do chính mình lập. */
const SELF_APPROVAL_REASON = 'Không được tự duyệt phiếu do mình lập (cài đặt Tài chính chưa cho phép tự duyệt).';
/** Phiếu nguồn CRM: người đề nghị (người thu tiền) không tự ghi sổ phiếu của mình. */
const SELF_REQUEST_REASON = 'Không được tự ghi sổ phiếu do mình đề nghị (cài đặt Tài chính chưa cho phép tự duyệt).';

/** Số phiếu đang chờ tối đa được hỏi Procedure cho bộ lọc "Chờ tôi ghi sổ" (mới nhất trước). */
const TO_POST_CANDIDATE_LIMIT = 50;

type Pg = Parameters<typeof loadVoucherRecord>[0];

/** Procedure dùng được cho tenant: nhớ kết quả ngắn để mỗi lần tải màn hình không phải gọi mạng. */
const AVAILABILITY_TTL_MS = 10_000;

type BulkRow = QueryResultRow & { id?: unknown; code?: unknown };
const BULK_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lý do bỏ qua phiếu có nguồn khi duyệt hàng loạt. */

/** Nhóm lý do bỏ qua của duyệt hàng loạt, suy từ mã lỗi nghiệp vụ của lần duyệt một phiếu. */
export function bulkSkipReason(error: unknown): FinanceBulkSkipReason {
  if (!(error instanceof FinanceError)) return 'OTHER';
  switch (error.code) {
    case 'FINANCE_SUBMIT_INVALID':
    case 'FINANCE_POST_INVALID':
      return 'INCOMPLETE';
    case 'FINANCE_FORBIDDEN':
    case 'FINANCE_NOT_FOUND':
      return 'FORBIDDEN';
    case 'FINANCE_PROCEDURE_MANAGED':
      return 'PROCEDURE';
    case 'FINANCE_SOURCE_MANAGED':
      return 'SOURCED';
    case 'FINANCE_VOUCHER_STATE':
      return 'STATE';
    default:
      return 'OTHER';
  }
}

/**
 * Người có quyền `finance.voucher.source.override` xử lý phiếu từ hồ sơ quy trình dù không được giao bước Tài chính. Chỉ vượt
 * được khi Procedure chặn VÌ không được giao (`notAssigned`); hồ sơ đã kết thúc, bước không còn chờ hay lần kích hoạt cũ vẫn
 * chặn như thường. Hồ sơ vẫn ghi cảnh báo "không phụ trách bước Tài chính" vào nhật ký khi nhận kết quả.
 */
function canOverrideStep(actor: FinanceActor, result: { allowed: boolean; notAssigned?: boolean }): boolean {
  return !result.allowed && result.notAssigned === true && can(actor, 'finance.voucher.source.override');
}

@Injectable()
export class FinanceApplication {
  private readonly availability = new Map<string, { value: boolean; expiresAt: number }>();

  constructor(
    private readonly database: FinanceDatabase,
    @Inject(FINANCE_STORAGE) private readonly storage: FinanceStoragePort,
  ) {}

  async procedureAvailable(tenantId: string): Promise<boolean> {
    const cached = this.availability.get(tenantId);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const value = await isProcedureReachable(tenantId);
    this.availability.set(tenantId, { value, expiresAt: Date.now() + AVAILABILITY_TTL_MS });
    return value;
  }

  /** Quyền hiện tại kèm tình trạng Procedure (cần gọi mạng), dùng cho endpoint /capabilities. */
  async describeCapabilities(actor: FinanceActor): Promise<FinanceCapabilities> {
    return { ...this.capabilities(actor), procedureAvailable: await this.procedureAvailable(actor.tenantId) };
  }

  capabilities(actor: FinanceActor): FinanceCapabilities {
    if (!hasAnyFinanceAccess(actor)) throw forbidden('Bạn không có quyền sử dụng Tài chính.');
    const kind = (k: FinanceVoucherKind) => ({ create: canCreate(actor, k), approve: canApprove(actor, k), reverse: canReverse(actor, k), delete: canDeleteVoucher(actor, k) });
    return {
      canManage: can(actor, 'finance.manage'),
      canReadAll: canReadAll(actor),
      receipt: kind('RECEIPT'),
      payment: kind('PAYMENT'),
      transfer: kind('TRANSFER'),
      canManageAccounts: can(actor, 'finance.account.manage'),
      canReadReports: can(actor, 'finance.report.read') || canReadAll(actor),
      canManageSettings: can(actor, 'finance.settings.manage'),
      canLockBooks: can(actor, 'finance.books.lock'),
      canProcessVoucherSource: can(actor, 'finance.voucher.source.process'),
      canTakeOverVoucherSource: can(actor, 'finance.voucher.source.process') && can(actor, 'finance.voucher.source.take_over'),
      procedureAvailable: false,
    };
  }

  async dashboard(actor: FinanceActor): Promise<FinanceDashboard> {
    this.capabilities(actor);
    return financeDashboard(await this.database.pool(actor.tenantId), actor.tenantId, actor);
  }

  /* ----------------------------- Tài khoản ----------------------------- */

  async accounts(actor: FinanceActor, includeInactive: boolean): Promise<FinanceAccount[]> {
    this.capabilities(actor);
    const manage = can(actor, 'finance.account.manage') || can(actor, 'finance.settings.manage');
    return listAccounts(await this.database.pool(actor.tenantId), actor.tenantId, {
      includeInactive: includeInactive && manage,
      withBalances: canSeeBalances(actor),
    });
  }

  async account(actor: FinanceActor, id: string): Promise<FinanceAccount> {
    this.capabilities(actor);
    return getAccount(await this.database.pool(actor.tenantId), actor.tenantId, id, canSeeBalances(actor));
  }

  async saveAccount(actor: FinanceActor, id: string | null, input: SaveFinanceAccountRequest): Promise<FinanceAccount> {
    requirePermission(actor, 'finance.account.manage', 'Bạn không có quyền quản lý tài khoản.');
    return this.database.transaction(actor.tenantId, async (db) => {
      const savedId = await saveAccount(db, actor.tenantId, actor.userId, id, input);
      return getAccount(db, actor.tenantId, savedId, true);
    });
  }

  async accountLedger(actor: FinanceActor, id: string, query: LedgerQuery) {
    if (!canSeeBalances(actor)) throw forbidden('Bạn không có quyền xem sổ tài khoản.');
    return accountLedger(await this.database.pool(actor.tenantId), actor.tenantId, id, query) satisfies Promise<
      FinancePage<FinanceLedgerEntry> & { openingBalance: number }
    >;
  }

  /* ------------------------------ Danh mục ------------------------------ */

  async catalogs(actor: FinanceActor, includeInactive: boolean): Promise<FinanceCatalogs> {
    this.capabilities(actor);
    const pool = await this.database.pool(actor.tenantId);
    return listCatalogs(pool, actor.tenantId, includeInactive && can(actor, 'finance.settings.manage'));
  }

  async saveReason(actor: FinanceActor, id: string | null, input: SaveFinanceReasonRequest): Promise<FinanceReason> {
    requirePermission(actor, 'finance.settings.manage', 'Bạn không có quyền cấu hình danh mục.');
    return this.database.transaction(actor.tenantId, (db) => saveReason(db, actor.tenantId, id, input));
  }
  async saveCounterpartyGroup(actor: FinanceActor, id: string | null, input: SaveFinanceCounterpartyGroupRequest): Promise<FinanceCounterpartyGroup> {
    requirePermission(actor, 'finance.settings.manage', 'Bạn không có quyền cấu hình danh mục.');
    return this.database.transaction(actor.tenantId, (db) => saveCounterpartyGroup(db, actor.tenantId, id, input));
  }

  /* ------------------- Dự án và công việc của Workspace ------------------- */

  /** Dự án để chọn khi hạch toán / gắn liên quan. Cả tenant: kế toán không nhất thiết là thành viên dự án. */
  async workspaceProjects(actor: FinanceActor, search: string | undefined): Promise<InternalProjectOptionList> {
    this.capabilities(actor);
    return listWorkspaceProjects(actor.tenantId, search);
  }

  async workspaceWorkItems(actor: FinanceActor, projectId: string): Promise<{ items: InternalWorkItemOption[] }> {
    this.capabilities(actor);
    if (!/^[0-9a-f-]{36}$/i.test(projectId)) throw invalid('Dự án không hợp lệ.');
    const items = await listWorkspaceWorkItems(actor.tenantId, projectId);
    if (!items) throw notFound('dự án');
    return { items };
  }

  /**
   * Thu chi của một dự án cho tab "Tài chính" bên Workspace. Hai lớp quyền, cần cả hai: Workspace quyết người này có được xem
   * tài chính dự án (chủ nhiệm, quản lý, quản trị tenant); Tài chính quyết người này có được xem phiếu (`finance.read`).
   * Số tiền tổng hợp chỉ đúng khi tính trên mọi phiếu của dự án, nên người chỉ thấy phiếu của mình không nhận số liệu một phần.
   */
  async projectVouchers(actor: FinanceActor, session: ForwardedSession, projectId: string): Promise<FinanceProjectVoucherList> {
    this.capabilities(actor);
    if (!/^[0-9a-f-]{36}$/i.test(projectId)) throw invalid('Dự án không hợp lệ.');
    const access = await projectFinanceAccess(session, projectId);
    if (access === 'NOT_FOUND') throw notFound('dự án');
    if (access === 'FORBIDDEN') throw forbidden('Bạn không có quyền xem thu chi của dự án này.');
    requirePermission(actor, 'finance.read', 'Bạn chưa có quyền xem phiếu thu chi ở module Tài chính (cần quyền xem toàn bộ phiếu).');
    return listProjectVouchers(await this.database.pool(actor.tenantId), actor.tenantId, projectId.toLowerCase());
  }

  async settings(actor: FinanceActor): Promise<FinanceSettings> {
    this.capabilities(actor);
    return loadSettings(await this.database.pool(actor.tenantId), actor.tenantId);
  }
  async saveSettings(actor: FinanceActor, input: SaveFinanceSettingsRequest): Promise<FinanceSettings> {
    if (input.booksLockedUntil !== undefined) {
      requirePermission(actor, 'finance.books.lock', 'Bạn không có quyền khoá hoặc mở sổ Tài chính.');
    }
    // Cho phép người lập tự duyệt phiếu của mình là quyết định về duyệt tiền, nên cần quyền cấu hình duyệt riêng
    // (`finance.settings.manage` đã bao hàm quyền này nên người đang cấu hình vẫn làm được).
    if (input.allowSelfApproval !== undefined) {
      requirePermission(actor, 'finance.settings.approval', 'Bạn không có quyền bật hoặc tắt việc tự duyệt phiếu.');
    }
    if (input.requireAllocation !== undefined || input.procedureVoucherDefaults !== undefined || (input.booksLockedUntil === undefined && input.allowSelfApproval === undefined)) {
      requirePermission(actor, 'finance.settings.manage', 'Bạn không có quyền cấu hình Tài chính.');
    }
    return this.database.transaction(actor.tenantId, (db) => saveSettings(db, actor.tenantId, actor.userId, input));
  }

  /* -------------------------------- Phiếu -------------------------------- */

  async nextCode(actor: FinanceActor, kind: FinanceVoucherKind, date: string | undefined): Promise<{ code: string }> {
    requireKindAccess(actor, kind);
    const when = date && isValidDate(date) ? date : todayVn();
    return { code: await peekNextCode(await this.database.pool(actor.tenantId), actor.tenantId, kind, when) };
  }

  async listVouchers(actor: FinanceActor, query: FinanceVoucherListQuery): Promise<FinanceVoucherList> {
    requireKindAccess(actor, query.kind);
    const pool = await this.database.pool(actor.tenantId);
    const settings = await loadSettings(pool, actor.tenantId);
    const restrictIds = query.scope === 'to-post' ? await this.vouchersAwaitingMe(pool, actor, query.kind) : undefined;
    return listVouchers(pool, actor.tenantId, actor, query, settings.allowSelfApproval, restrictIds, settings.requireAllocation);
  }

  /**
   * Phiếu cần tôi xử lý, cho thẻ ở Bảng điều khiển: chờ tôi duyệt và chờ tôi ghi sổ (cùng quy tắc hai bộ lọc của danh sách).
   * Chỉ người duyệt được ít nhất một loại phiếu mới có việc ở đây; người khác nhận `canProcess = false`. Người không có quyền Tài
   * chính nào bị từ chối (403) như mọi route khác.
   */
  async myTasks(actor: FinanceActor, limit = 5): Promise<FinanceMyTasks> {
    this.capabilities(actor);
    const approveKinds = approvableKinds(actor);
    if (!approveKinds.length) return { canProcess: false, total: 0, items: [], groups: [] };
    const pool = await this.database.pool(actor.tenantId);
    const settings = await loadSettings(pool, actor.tenantId);
    // Lệnh chuyển tiền không đi qua quy trình nên không có việc ghi sổ.
    const toPost = await Promise.all(
      approveKinds.filter((kind) => kind !== 'TRANSFER').map(async (kind) => [kind, await this.vouchersAwaitingMe(pool, actor, kind)] as const),
    );
    return listVoucherTasks(pool, actor.tenantId, actor, {
      approveKinds,
      allowSelfApproval: settings.allowSelfApproval,
      toPostIds: Object.fromEntries(toPost),
      limit,
    });
  }

  /**
   * "Chờ tôi ghi sổ": phiếu từ quy trình đang chờ mà tôi được giao bước Tài chính. Người được gán thẳng khớp ngay theo
   * `assignee_ids`; vai giao cho chức danh/đơn vị thì hỏi Procedure (`can-act`) — Tài chính không tự giải sơ đồ tổ chức.
   * Procedure không trả lời thì phiếu đó không vào danh sách (quyền thật vẫn kiểm khi thao tác).
   */
  private async vouchersAwaitingMe(pool: Pg, actor: FinanceActor, kind: FinanceVoucherKind): Promise<string[]> {
    if (!canApprove(actor, kind) || !can(actor, 'finance.voucher.source.process')) return [];
    const candidates = await openSourceCandidates(pool, actor.tenantId, kind, TO_POST_CANDIDATE_LIMIT);
    const settings = await loadSettings(pool, actor.tenantId);
    const checks = await Promise.all(
      candidates.map(async (row) => {
        // Nguồn ngoài Quy trình (Bán hàng): mọi người duyệt phiếu thu đều ghi sổ được, trừ người đề nghị khi không cho tự duyệt.
        if (!isProcedureSource(row))
          return sourceRequester(row, row)?.userId !== actor.userId || settings.allowSelfApproval ? String(row.voucher_id) : null;
        const direct = ((row.assignee_ids as string[] | null) ?? []).includes(actor.userId);
        if (direct) return String(row.voucher_id);
        const subjects = (row.assignee_subjects as unknown[] | null) ?? [];
        if (!subjects.length) return null;
        try {
          const result = await procedureStepCanAct(actor.tenantId, String(row.instance_id), String(row.step_instance_id), {
            userId: actor.userId,
            activation: num(row.activation),
          });
          return result.allowed ? String(row.voucher_id) : null;
        } catch {
          return null;
        }
      }),
    );
    return checks.filter((id): id is string => id !== null);
  }

  async voucher(actor: FinanceActor, id: string): Promise<FinanceVoucher> {
    this.capabilities(actor);
    return this.buildVoucher(await this.database.pool(actor.tenantId), actor, id);
  }

  private async buildVoucher(
    db: Parameters<typeof loadVoucherRecord>[0],
    actor: FinanceActor,
    id: string,
  ): Promise<FinanceVoucher> {
    const record = await loadVoucherRecord(db, actor.tenantId, id);
    const row = record.row;
    const kind = row.kind as FinanceVoucherKind;
    if (!canViewVoucher(actor, row)) throw notFound('phiếu');
    const settings = await loadSettings(db, actor.tenantId);
    const summary = {
      ...mapSummary(row),
      missingFields: voucherMissingFields(row, settings.requireAllocation),
      duplicates: (await possibleDuplicates(db, actor.tenantId, actor, [row])).get(String(row.id)),
    };
    const message = (text: string | null) => text && balanceMessageFor(actor, text);
    const progress = summary.approvalMode === 'PROCEDURE' ? await procedureView(db, actor.tenantId, id, actor.userId) : null;
    const procedure = progress && { ...progress, lastError: message(progress.lastError) };
    const approver = canApprove(actor, kind);
    const unposted = summary.status === 'DRAFT' || summary.status === 'PENDING' || summary.status === 'REJECTED';
    const bindingMode =
      summary.approvalMode !== 'INHERITED' && unposted && !(await this.directBinding(db, actor.tenantId, kind)) ? 'PROCEDURE' : 'DIRECT';
    const permissions = computeVoucherPermissions({
      status: summary.status,
      createdBy: summary.createdBy,
      actorId: actor.userId,
      canCreate: canCreate(actor, kind),
      canApprove: approver,
      canReverse: canReverse(actor, kind),
      kind,
      canLinkProject: canApprove(actor, kind) || canReverse(actor, kind) || can(actor, 'finance.manage'),
      decidedBy: optStr(row.decided_by),
      canDelete: canDeleteVoucher(actor, kind),
      allowSelfApproval: settings.allowSelfApproval,
      approvalMode: summary.approvalMode,
      procedureCanAct: procedure?.canAct ?? null,
      bindingMode,
    });
    permissions.approveBlockedReason = null;
    // Người duyệt thấy trước vì sao chưa "Duyệt ghi sổ" ngay được (menu chuột phải hiện nút mờ kèm lý do). Phiếu đang chạy quy
    // trình duyệt thì Procedure quyết định, không tính ở đây.
    if (approver && unposted && summary.approvalMode !== 'INHERITED' && !(summary.status === 'PENDING' && summary.approvalMode === 'PROCEDURE')) {
      if (summary.status !== 'PENDING' && bindingMode === 'PROCEDURE') permissions.approveBlockedReason = PROCEDURE_BOUND_REASON;
      else if (summary.createdBy === actor.userId && !settings.allowSelfApproval) permissions.approveBlockedReason = SELF_APPROVAL_REASON;
      else {
        const errors = await submitErrors(db, actor.tenantId, record);
        if (errors.length) permissions.approveBlockedReason = `Chưa đủ thông tin để duyệt ghi sổ. ${errors.join(' ')}`;
      }
      if (permissions.approveBlockedReason) permissions.canApprove = false;
    }
    // Phiếu kẹt (chưa tạo được hồ sơ, hoặc quy trình đã duyệt nhưng chưa ghi sổ được): người lập và người duyệt được thử lại.
    if (procedure && ['START_PENDING', 'FAILED', 'CONFLICT'].includes(procedure.syncStatus))
      permissions.canRetryProcedure = (summary.createdBy === actor.userId && canCreate(actor, kind)) || canApprove(actor, kind);
    let source: FinanceVoucherSource | null = null;
    if (summary.approvalMode === 'INHERITED') {
      const sourceRow = await loadSourceRow(db, actor.tenantId, id);
      if (sourceRow) {
        const procedureSource = isProcedureSource(sourceRow);
        const waiting = summary.status === 'DRAFT' && sourceRow.status === 'OPEN' && canApprove(actor, kind);
        const decision = !waiting
          ? { canAct: null, reason: null }
          : procedureSource
            ? await this.stepDecision(actor, sourceRow)
            : { canAct: true, reason: null };
        // Nguồn ngoài Quy trình chưa qua ai duyệt: người đề nghị (người thu bên CRM; phiếu cũ: người lập) không tự ghi sổ khi cài
        // đặt không cho tự duyệt (vẫn trả lại được).
        const requester = sourceRequester(sourceRow, row);
        const selfBlocked = !procedureSource && requester?.userId === actor.userId && !settings.allowSelfApproval;
        source = {
          ...mapSource(
            sourceRow,
            selfBlocked && decision.canAct ? false : decision.canAct,
            selfBlocked && decision.canAct ? 'Không được tự ghi sổ phiếu do mình đề nghị.' : decision.reason,
          ),
          reversalError: message(optStr(sourceRow.reversal_error)),
          requestedBy: requester?.userId ?? null,
          requestedByName: requester?.name ?? null,
          ...(procedureSource && allocationOfSource(sourceRow) ? { siblings: await this.voucherSiblings(db, actor, sourceRow) } : {}),
        };
        const handler = activeHandler(sourceRow);
        const heldByOther = Boolean(handler && handler.userId !== actor.userId);
        const act = decision.canAct === true;
        const canProcessSource = can(actor, 'finance.voucher.source.process');
        permissions.sourced = {
          canEditSourced: canProcessSource && act && !heldByOther,
          canPost: canProcessSource && act && !heldByOther && !selfBlocked,
          canReturnSource: canProcessSource && act && !heldByOther,
          canTakeOver: canProcessSource && can(actor, 'finance.voucher.source.take_over') && act && heldByOther,
          canRetryReversal: canProcessSource && sourceRow.status === 'REVERSAL_PENDING' && summary.status === 'APPROVED' && canReverse(actor, kind),
          // Huỷ ghi sổ: phiếu từ hồ sơ Quy trình đã ghi sổ, người có quyền riêng và quyền duyệt loại phiếu (không cần được giao bước).
          ...(procedureSource &&
          summary.status === 'APPROVED' &&
          sourceRow.status === 'POSTED' &&
          canApprove(actor, kind) &&
          can(actor, 'finance.voucher.source.unpost')
            ? { canUnpost: true }
            : {}),
        };
        // Phiếu nguồn Bán hàng đã ghi sổ: người có quyền đảo xử lý thủ công như phiếu thường (nguồn Quy trình chỉ đảo theo hồ sơ).
        if (!procedureSource) permissions.canReverse = summary.status === 'APPROVED' && canReverse(actor, kind);
        // Huỷ (xoá phiếu, báo bên nguồn trả về): phiếu đang chờ thì như Trả hồ sơ; phiếu đã trả hồ sơ thì người duyệt loại phiếu.
        // Phiếu nguồn Bán hàng đã ghi sổ: Huỷ là đảo bút toán. Nguồn Quy trình đã ghi sổ: chỉ huỷ hiệu lực hồ sơ.
        const draft = summary.status === 'DRAFT';
        permissions.canCancel =
          (draft && canDeleteVoucher(actor, kind) && ((sourceRow.status === 'OPEN' && act && !heldByOther) || (sourceRow.status === 'RETURNED' && approver))) ||
          (!procedureSource && summary.status === 'APPROVED' && canReverse(actor, kind));
        if (waiting) {
          if (!canProcessSource) permissions.approveBlockedReason = 'Bạn không có quyền xử lý phiếu có nguồn.';
          else if (!act) permissions.approveBlockedReason = decision.reason ?? 'Bạn không được giao bước Tài chính của hồ sơ này.';
          else if (heldByOther) permissions.approveBlockedReason = `${handler?.name ?? 'Người khác'} đang xử lý phiếu này; dùng "Nhận xử lý thay" nếu cần.`;
          else if (selfBlocked) permissions.approveBlockedReason = SELF_REQUEST_REASON;
          else {
            const errors = await submitErrors(db, actor.tenantId, record);
            const allocation = sourcedAllocationProblem(row, sourceRow);
            if (allocation) errors.push(allocation);
            if (errors.length) permissions.approveBlockedReason = `Chưa đủ thông tin để ghi sổ. ${errors.join(' ')}`;
          }
        }
      }
    }
    return {
      ...summary,
      counterpartyGroupId: optStr(row.counterparty_group_id),
      counterpartyAccountNo: optStr(row.counterparty_account_no),
      counterpartyBank: optStr(row.counterparty_bank),
      taxIncluded: Boolean(row.tax_included),
      taxRate: num(row.tax_rate),
      taxAmount: taxAmountOf(row),
      note: optStr(row.note),
      decisionNote: optStr(row.decision_note),
      decidedBy: optStr(row.decided_by),
      decidedByName: optStr(row.decided_by_name),
      revision: num(row.revision),
      lines: record.lines.map(mapLine),
      invoices: record.invoices.map(mapInvoice),
      relatedProjects: record.related.map(mapRelatedProject),
      attachments: record.attachments.map(mapAttachment),
      events: record.events.map(mapEvent).map((event) => ({ ...event, note: message(event.note) })),
      posted: Boolean(row.posted_at),
      procedure,
      source,
      linkedWorkItem: await this.linkedWorkItem(actor.tenantId, source?.requestedWorkItemId ?? null),
      permissions,
    };
  }

  /** Các phiếu của cùng hồ sơ nhiều dự án (kể cả phiếu đang xem), theo thứ tự dòng; phiếu người xem không thấy thì bỏ. */
  private async voucherSiblings(db: Parameters<typeof loadVoucherRecord>[0], actor: FinanceActor, source: Record<string, unknown>): Promise<FinanceVoucherSourceSibling[]> {
    const rows = await sourcesOfInstance(db, actor.tenantId, String(source.instance_id));
    if (!rows.length) return [];
    const vouchers = new Map(
      (
        (
          await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id = ANY($2::uuid[])`, [
            actor.tenantId,
            rows.map((row) => String(row.voucher_id)),
          ])
        ).rows as Record<string, unknown>[]
      ).map((row) => [String(row.id), row]),
    );
    const siblings: FinanceVoucherSourceSibling[] = [];
    for (const row of rows) {
      const voucher = vouchers.get(String(row.voucher_id));
      const allocation = allocationOfSource(row);
      if (!voucher || !allocation || !canViewVoucher(actor, voucher)) continue;
      siblings.push({
        voucherId: String(voucher.id),
        code: String(voucher.code),
        status: String(voucher.status),
        sourceStatus: row.status as FinanceVoucherSourceSibling['sourceStatus'],
        index: allocation.index,
        projectCode: allocation.projectCode,
        projectName: allocation.projectName,
        amount: num(voucher.total_amount),
      });
    }
    return siblings.sort((left, right) => left.index - right.index);
  }

  /**
   * Công việc Workspace của hồ sơ nguồn, cho khối "Liên quan". Chỉ để hiển thị nên lỗi (Workspace tắt, chậm, công việc đã xoá) bị bỏ
   * qua: đọc phiếu không phụ thuộc Workspace đang chạy.
   */
  private async linkedWorkItem(tenantId: string, workItemId: string | null): Promise<FinanceVoucher['linkedWorkItem']> {
    if (!workItemId) return null;
    try {
      const item = await fetchWorkspaceWorkItem(tenantId, workItemId);
      return item ? { id: item.id, code: item.code, title: item.title, status: item.status, projectId: item.project.id } : null;
    } catch {
      return null;
    }
  }

  async createVoucher(actor: FinanceActor, input: SaveFinanceVoucherRequest): Promise<FinanceVoucher> {
    const voucher = normalizeVoucherInput(input);
    if (!canCreate(actor, voucher.kind)) throw forbidden('Bạn không có quyền lập loại phiếu này.');
    // Hỏi Workspace trước và NGOÀI giao dịch: không giữ kết nối cơ sở dữ liệu trong lúc chờ mạng.
    const links = await resolveWorkspaceLinks(actor.tenantId, voucher, null);
    const id = await this.database.transaction(actor.tenantId, (db) => createVoucher(db, actor.tenantId, actor, voucher, links));
    return this.voucher(actor, id);
  }

  /**
   * Sửa phiếu. Nháp thì lưu lỏng như trước. Bị từ chối hoặc đang chờ duyệt trực tiếp thì coi như gửi duyệt lại ngay
   * (không còn bước "Lưu nháp" riêng): tính lại chế độ duyệt (DIRECT/PROCEDURE) NGOÀI giao dịch giống hệt `submit()`,
   * vì việc đó có thể cần hỏi Procedure Engine qua mạng, rồi tạo liên kết quy trình trong cùng giao dịch nếu cần.
   */
  async updateVoucher(actor: FinanceActor, id: string, input: SaveFinanceVoucherRequest): Promise<FinanceVoucher> {
    const pool = await this.database.pool(actor.tenantId);
    const current = (await pool.query(`SELECT status, approval_mode FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, id])).rows[0] as
      | { status: string; approval_mode: string }
      | undefined;
    if (current?.approval_mode === 'INHERITED') return this.updateSourced(actor, id, input);
    const voucher = normalizeVoucherInput(input);
    if (!canCreate(actor, voucher.kind)) throw forbidden('Bạn không có quyền lập loại phiếu này.');
    if (!current) throw notFound('phiếu');
    const resubmitting = current.status === 'REJECTED' || (current.status === 'PENDING' && current.approval_mode === 'DIRECT');

    const stored = await loadStoredLinks(pool, actor.tenantId, id);
    const links = await resolveWorkspaceLinks(actor.tenantId, voucher, stored);

    if (!resubmitting) {
      await this.database.transaction(actor.tenantId, (db) => updateVoucher(db, actor.tenantId, actor, id, voucher, input.revision, links, null));
      return this.voucher(actor, id);
    }

    const binding = await bindingFor(pool, actor.tenantId, voucher.kind);
    let definition: Awaited<ReturnType<typeof fetchPublishedProcedureDefinition>> | null = null;
    if (binding.mode === 'PROCEDURE' && binding.procedureDefinitionId) {
      if (!(await this.procedureAvailable(actor.tenantId))) throw procedureUnavailable();
      definition = await fetchPublishedProcedureDefinition(actor.tenantId, binding.procedureDefinitionId);
    }
    const linkId = await this.database.transaction(actor.tenantId, async (db) => {
      const row = await updateVoucher(db, actor.tenantId, actor, id, voucher, input.revision, links, definition ? 'PROCEDURE' : 'DIRECT');
      return definition ? createProcedureLink(db, actor.tenantId, row, definition, actor.userId) : null;
    });
    if (linkId) {
      const link = await startProcedureForLink(pool, actor.tenantId, linkId);
      if (link.instanceId) await reconcileLink(pool, actor.tenantId, linkId).catch(() => undefined);
    }
    return this.voucher(actor, id);
  }

  /**
   * Liên kết (đổi) dự án hạch toán nội bộ của phiếu thu, chi đã duyệt, không từ hồ sơ quy trình. Người có quyền Tài chính trên loại
   * phiếu (duyệt, đảo hoặc quản trị Tài chính). Không đụng sổ cái; ghi lịch sử, không cần huỷ phiếu rồi lập lại.
   */
  async linkVoucherProject(actor: FinanceActor, id: string, input: LinkFinanceVoucherProjectRequest): Promise<FinanceVoucher> {
    const projectId = typeof input?.projectId === 'string' ? input.projectId.trim() : '';
    if (!projectId) throw invalid('Cần chọn dự án.');
    const pool = await this.database.pool(actor.tenantId);
    const kind = await this.kindOf(pool, actor.tenantId, id);
    if (!kind) throw notFound('phiếu');
    if (!(canApprove(actor, kind) || canReverse(actor, kind) || can(actor, 'finance.manage'))) throw forbidden('Bạn không có quyền liên kết dự án cho phiếu này.');
    // Hỏi Workspace NGOÀI giao dịch (không giữ kết nối DB lúc chờ mạng).
    const stored = await loadStoredLinks(pool, actor.tenantId, id);
    const links = await resolveWorkspaceLinks(actor.tenantId, { allocation: { type: 'PROJECT', projectId, workItemId: null }, relatedProjectIds: [] }, stored);
    await this.database.transaction(actor.tenantId, (db) => linkProjectAfterApproval(db, actor.tenantId, actor, id, links, input.revision, input.note));
    return this.voucher(actor, id);
  }

  /** Sửa nội dung, diễn giải của phiếu đã duyệt: chỉ người đã duyệt phiếu (kiểm lại trong giao dịch). */
  async editApprovedVoucher(actor: FinanceActor, id: string, input: EditApprovedFinanceVoucherRequest): Promise<FinanceVoucher> {
    const pool = await this.database.pool(actor.tenantId);
    const kind = await this.kindOf(pool, actor.tenantId, id);
    if (!kind) throw notFound('phiếu');
    await this.database.transaction(actor.tenantId, (db) =>
      editApprovedVoucher(db, actor.tenantId, actor, id, {
        ...(input?.content !== undefined ? { content: String(input.content) } : {}),
        ...(Array.isArray(input?.lines) ? { lines: input.lines.map((line) => ({ id: String(line?.id ?? ''), description: String(line?.description ?? '') })) } : {}),
        ...(input?.note !== undefined ? { note: String(input.note) } : {}),
        ...(typeof input?.revision === 'number' ? { revision: input.revision } : {}),
      }),
    );
    return this.voucher(actor, id);
  }

  async deleteVoucher(actor: FinanceActor, id: string): Promise<void> {
    this.capabilities(actor);
    await this.database.transaction(actor.tenantId, (db) => deleteDraft(db, actor.tenantId, actor, id));
  }

  /**
   * Gửi duyệt. Loại phiếu đang gán quy trình thì tạo liên kết trong CÙNG giao dịch với việc chuyển sang chờ duyệt (hoặc cùng huỷ),
   * rồi tạo hồ sơ trong Procedure sau khi commit; lỗi ở bước đó không làm mất lần gửi mà để tiến trình nền thử lại.
   */
  async submit(actor: FinanceActor, id: string): Promise<FinanceVoucher> {
    this.capabilities(actor);
    const pool = await this.database.pool(actor.tenantId);
    const found = (await pool.query(`SELECT kind FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, id])).rows[0] as
      | { kind: FinanceVoucherKind }
      | undefined;
    if (!found) throw notFound('phiếu');
    const binding = await bindingFor(pool, actor.tenantId, found.kind);

    let definition: Awaited<ReturnType<typeof fetchPublishedProcedureDefinition>> | null = null;
    if (binding.mode === 'PROCEDURE' && binding.procedureDefinitionId) {
      // Đã cấu hình duyệt qua quy trình mà Procedure không khả dụng: dừng thay vì lặng lẽ duyệt trực tiếp.
      if (!(await this.procedureAvailable(actor.tenantId))) throw procedureUnavailable();
      definition = await fetchPublishedProcedureDefinition(actor.tenantId, binding.procedureDefinitionId);
    }

    const linkId = await this.database.transaction(actor.tenantId, async (db) => {
      const row = await submitVoucher(db, actor.tenantId, actor, id, definition ? 'PROCEDURE' : 'DIRECT');
      return definition ? createProcedureLink(db, actor.tenantId, row, definition, actor.userId) : null;
    });
    if (linkId) {
      const link = await startProcedureForLink(pool, actor.tenantId, linkId);
      // Quy trình chỉ có bước S sẽ tự hoàn thành ngay khi tạo: áp kết quả luôn thay vì chờ sự kiện.
      if (link.instanceId) await reconcileLink(pool, actor.tenantId, linkId).catch(() => undefined);
    }
    return this.voucher(actor, id);
  }

  /** Loại phiếu đang duyệt trực tiếp (không gán quy trình): phiếu nháp được "Duyệt ghi sổ" thẳng. */
  private async directBinding(pool: Pg, tenantId: string, kind: FinanceVoucherKind): Promise<boolean> {
    const binding = await bindingFor(pool, tenantId, kind);
    return !(binding.mode === 'PROCEDURE' && binding.procedureDefinitionId);
  }

  private async kindOf(pool: Pg, tenantId: string, id: string): Promise<FinanceVoucherKind | null> {
    if (!BULK_UUID.test(id)) return null;
    const row = (await pool.query(`SELECT kind FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [tenantId, id])).rows[0] as
      | { kind: FinanceVoucherKind }
      | undefined;
    return row?.kind ?? null;
  }

  async approve(actor: FinanceActor, id: string, note?: string): Promise<FinanceVoucher> {
    this.capabilities(actor);
    const pool = await this.database.pool(actor.tenantId);
    const kind = await this.kindOf(pool, actor.tenantId, id);
    const directBinding = kind ? await this.directBinding(pool, actor.tenantId, kind) : false;
    await this.database.transaction(actor.tenantId, (db) => approveVoucher(db, actor.tenantId, actor, id, note, { directBinding }));
    return this.voucher(actor, id);
  }

  /**
   * Duyệt nhiều phiếu một lượt. Từng phiếu chạy đúng luật của duyệt một phiếu (quyền, tự duyệt, đủ trường bắt buộc, khoá sổ, số
   * dư...) trong giao dịch riêng, lần lượt theo thứ tự gửi lên. Phiếu không đủ điều kiện bị BỎ QUA và trả về kèm lý do (nhóm lý do
   * `reason` và câu báo cụ thể, ví dụ "Còn thiếu: Tài khoản chi, Người nhận tiền."); các phiếu khác vẫn được ghi sổ.
   * Phiếu có nguồn (hồ sơ Quy trình) được ghi sổ qua đường của phiếu có nguồn, đúng như bấm "Ghi sổ" trong phiếu.
   */
  async bulkApprove(actor: FinanceActor, input: FinanceBulkApproveRequest): Promise<FinanceBulkApproveResult> {
    this.capabilities(actor);
    const ids = [...new Set(Array.isArray(input?.ids) ? input.ids.filter((id): id is string => typeof id === 'string') : [])];
    if (!ids.length) throw invalid('Chọn ít nhất một phiếu để duyệt.');
    if (ids.length > FINANCE_BULK_APPROVE_MAX) throw invalid(`Mỗi lần duyệt tối đa ${FINANCE_BULK_APPROVE_MAX} phiếu.`);
    if (ids.some((id) => !BULK_UUID.test(id))) throw invalid('Mã phiếu không hợp lệ.');
    const pool = await this.database.pool(actor.tenantId);
    const found = new Map(
      (
        (
          await pool.query(
            `SELECT v.id, v.code, v.kind, v.approval_mode, v.created_by,
                    (SELECT s.source_module FROM finance_schema.voucher_sources s WHERE s.voucher_id = v.id) AS source_module_ref
               FROM finance_schema.vouchers v WHERE v.tenant_id=$1 AND v.id = ANY($2::uuid[])`,
            [actor.tenantId, ids],
          )
        ).rows as BulkRow[]
      ).map((row) => [String(row.id), row]),
    );
    const result: FinanceBulkApproveResult = { approved: [], failed: [] };
    const direct = new Map<FinanceVoucherKind, boolean>();
    for (const kind of FINANCE_VOUCHER_KINDS) direct.set(kind, await this.directBinding(pool, actor.tenantId, kind));
    for (const id of ids) {
      const row = found.get(id);
      // Người không xem được phiếu chỉ nhận "không tìm thấy", không lộ mã phiếu.
      const visible = Boolean(row && canViewVoucher(actor, row));
      const code = row && visible ? String(row.code) : null;
      try {
        if (row && visible && row.approval_mode === 'INHERITED') {
          // Phiếu từ hồ sơ quy trình: đi đúng đường "Ghi sổ" của phiếu có nguồn (chỉ người phụ trách bước Tài chính, đủ trường,
          // báo Quy trình đóng bước), không qua duyệt thường.
          const posted = await this.postSourced(actor, id, {});
          result.approved.push({ id, code: String(posted.code ?? code ?? '') });
          continue;
        }
        const directBinding = row ? (direct.get(row.kind as FinanceVoucherKind) ?? false) : false;
        await this.database.transaction(actor.tenantId, (db) => approveVoucher(db, actor.tenantId, actor, id, input.note, { directBinding }));
        const posted = (
          (await pool.query(`SELECT code FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, id])).rows[0] as BulkRow | undefined
        )?.code;
        result.approved.push({ id, code: String(posted ?? code ?? '') });
      } catch (error) {
        result.failed.push({
          id,
          code,
          reason: bulkSkipReason(error),
          message: error instanceof FinanceError ? error.message : 'Không duyệt được phiếu này.',
        });
      }
    }
    return result;
  }

  /** Cột hiển thị riêng của người dùng cho danh sách phiếu (mỗi người một bộ, theo từng loại phiếu). */
  async listColumns(actor: FinanceActor, listKey: string): Promise<FinanceListColumns> {
    this.capabilities(actor);
    return loadListColumns(await this.database.pool(actor.tenantId), actor.tenantId, actor.userId, listKey);
  }

  async saveListColumns(actor: FinanceActor, listKey: string, columns: unknown): Promise<FinanceListColumns> {
    this.capabilities(actor);
    return saveListColumns(await this.database.pool(actor.tenantId), actor.tenantId, actor.userId, listKey, columns);
  }

  async reject(actor: FinanceActor, id: string, note?: string): Promise<FinanceVoucher> {
    this.capabilities(actor);
    await this.database.transaction(actor.tenantId, (db) => rejectVoucher(db, actor.tenantId, actor, id, note));
    return this.voucher(actor, id);
  }

  /**
   * Huỷ phiếu (không hỏi xác nhận): phiếu chưa ghi sổ bị XOÁ hẳn; phiếu đã ghi sổ được đảo bút toán rồi ẩn khỏi danh sách (sổ cái
   * chỉ thêm nên dòng phiếu còn giữ). Phiếu đang chạy trong quy trình duyệt thì huỷ hồ sơ bên Procedure trước (bằng phiên của người
   * dùng: Procedure quyết định có cho huỷ không). Phiếu có nguồn (hồ sơ Quy trình, Bán hàng) xem `cancelSourced`.
   */
  async cancel(actor: FinanceActor, session: ForwardedSession, id: string, note?: string): Promise<FinanceCancelVoucherResult> {
    this.capabilities(actor);
    const pool = await this.database.pool(actor.tenantId);
    const row = (await pool.query(`SELECT kind, created_by, status, approval_mode FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, id])).rows[0] as
      | { kind: FinanceVoucherKind; created_by: string; status: string; approval_mode: string }
      | undefined;
    if (!row) throw notFound('phiếu');
    if (row.approval_mode === 'INHERITED') return this.cancelSourced(actor, id, note);
    if (row.status === 'PENDING' && row.approval_mode === 'PROCEDURE') {
      assertCanCancelUnposted(actor, row);
      const link = await currentLink(pool, actor.tenantId, id);
      if (link?.instanceId && link.syncStatus === 'RUNNING')
        await applyProcedureAction(session, link.instanceId, {
          action: 'cancel',
          comment: note?.trim() || 'Huỷ phiếu',
          idempotencyKey: `finance:${link.id}:cancel`,
        });
    }
    return this.database.transaction(actor.tenantId, async (db) => {
      const result = await cancelVoucher(db, actor.tenantId, actor, id, note);
      // Phiếu đã ghi sổ bị đảo vẫn còn dòng: đóng lần gửi còn mở để sự kiện muộn không áp lại. Phiếu bị xoá thì lần gửi xoá theo.
      if (!result.deleted)
        await db.query(`UPDATE finance_schema.procedure_links SET sync_status='CLOSED', updated_at=now() WHERE voucher_id=$1 AND sync_status NOT IN ('APPLIED','CLOSED')`, [id]);
      return result;
    });
  }

  /**
   * Huỷ phiếu có nguồn. Chưa ghi sổ: xoá phiếu và báo bên nguồn "trả về" để bên đó không bị kẹt (`cancelSourcedVoucher`); nguồn Quy
   * trình đang chờ thì phải đúng người được giao bước Tài chính (như Trả hồ sơ). Đã ghi sổ: nguồn Bán hàng thì đảo bút toán như phiếu
   * thường (Bán hàng nhận sự kiện REVERSED); nguồn Quy trình chỉ đảo theo hồ sơ (huỷ hiệu lực hồ sơ), không huỷ được ở đây.
   */
  private async cancelSourced(actor: FinanceActor, id: string, note?: string): Promise<FinanceCancelVoucherResult> {
    const pool = await this.database.pool(actor.tenantId);
    const source = await loadSourceRow(pool, actor.tenantId, id);
    const row = (await pool.query(`SELECT kind, status, code FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, id])).rows[0] as
      | { kind: FinanceVoucherKind; status: string; code: string }
      | undefined;
    if (!source || !row) throw conflict('FINANCE_VOUCHER_STATE', 'Phiếu không tạo từ hồ sơ quy trình.');
    const procedureSource = isProcedureSource(source);
    if (row.status === 'APPROVED') {
      if (procedureSource)
        throw conflict('FINANCE_SOURCE_MANAGED', `Phiếu thuộc hồ sơ ${String(source.instance_code)} đã ghi sổ; huỷ hiệu lực hồ sơ để đảo phiếu.`);
      await this.database.transaction(actor.tenantId, (db) => reverseVoucher(db, actor.tenantId, actor, id, note?.trim() || DEFAULT_CANCEL_NOTE));
      return { id, code: row.code, deleted: false };
    }
    if (row.status === 'DRAFT' && !canDeleteVoucher(actor, row.kind)) throw forbidden('Bạn không có quyền huỷ loại phiếu này.');
    const activation = procedureSource && source.status === 'OPEN' && row.status === 'DRAFT' ? await this.confirmStep(actor, id) : null;
    return this.database.transaction(actor.tenantId, (db) =>
      cancelSourcedVoucher(db, actor.tenantId, actor, id, activation === null ? null : { activation }, note),
    );
  }

  async reverse(actor: FinanceActor, id: string, note?: string): Promise<FinanceVoucher> {
    this.capabilities(actor);
    await this.database.transaction(actor.tenantId, (db) => reverseVoucher(db, actor.tenantId, actor, id, note));
    return this.voucher(actor, id);
  }

  /* ------------------------- Phiếu tạo từ hồ sơ quy trình ------------------------- */

  /** Hỏi Procedure người xem có được thao tác ở bước Tài chính không; không hỏi được thì coi như không (fail closed). */
  private async stepDecision(actor: FinanceActor, source: Record<string, unknown>): Promise<{ canAct: boolean | null; reason: string | null }> {
    try {
      const result = await procedureStepCanAct(actor.tenantId, String(source.instance_id), String(source.step_instance_id), {
        userId: actor.userId,
        activation: num(source.activation),
      });
      if (result.allowed || canOverrideStep(actor, result)) return { canAct: true, reason: null };
      return { canAct: false, reason: result.reason ?? 'Bạn không được giao bước Tài chính của hồ sơ này.' };
    } catch (error) {
      if (error instanceof FinanceError && error.code === FINANCE_STEP_UNVERIFIED_CODE) return { canAct: null, reason: error.message };
      throw error;
    }
  }

  /**
   * Điều kiện chung trước mọi thao tác của kế toán trên phiếu có nguồn, kiểm NGOÀI giao dịch: có quyền duyệt loại phiếu (D8) và
   * Procedure xác nhận đang được giao bước (D8, D9). Trả về lần kích hoạt đã xác nhận; trong giao dịch kiểm lại không đổi.
   */
  private requireVoucherSourceProcessing(actor: FinanceActor): void {
    requirePermission(actor, 'finance.voucher.source.process', 'Bạn không có quyền xử lý phiếu có nguồn.');
  }

  private async confirmStep(actor: FinanceActor, id: string): Promise<number> {
    this.capabilities(actor);
    const pool = await this.database.pool(actor.tenantId);
    const row = (await pool.query(`SELECT kind, approval_mode, created_by FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, id]))
      .rows[0] as { kind: FinanceVoucherKind; approval_mode: string; created_by: string } | undefined;
    if (!row) throw notFound('phiếu');
    if (row.approval_mode !== 'INHERITED') throw conflict('FINANCE_VOUCHER_STATE', 'Phiếu không tạo từ hồ sơ quy trình.');
    if (!canApprove(actor, row.kind)) throw forbidden('Bạn không có quyền ghi sổ loại phiếu này.');
    const source = await loadSourceRow(pool, actor.tenantId, id);
    if (!source) throw conflict('FINANCE_VOUCHER_STATE', 'Phiếu không tạo từ hồ sơ quy trình.');
    // Nguồn ngoài Quy trình không có bước để hỏi: quyền duyệt loại phiếu là đủ (tự duyệt kiểm lúc ghi sổ, trong giao dịch).
    if (!isProcedureSource(source)) return num(source.activation);
    const result = await procedureStepCanAct(actor.tenantId, String(source.instance_id), String(source.step_instance_id), {
      userId: actor.userId,
      activation: num(source.activation),
    });
    if (!result.allowed && !canOverrideStep(actor, result)) throw forbidden(result.reason ?? 'Bạn không được giao bước Tài chính của hồ sơ này.');
    return num(source.activation);
  }

  /**
   * Kế toán lưu phiếu có nguồn. Nguồn hồ sơ Quy trình: mọi trường lấy từ hồ sơ (nội dung, số tiền/dòng chi tiết, người nhận, ngày,
   * hạch toán dự án) đều sửa được; chỉ loại phiếu và mã phiếu giữ nguyên. Nguồn khác (lần thu của Bán hàng) vẫn giữ nguyên các trường
   * lấy từ nguồn vì số tiền đã phân bổ vào công nợ bên đó.
   */
  private async updateSourced(actor: FinanceActor, id: string, input: SaveFinanceVoucherRequest): Promise<FinanceVoucher> {
    this.requireVoucherSourceProcessing(actor);
    const activation = await this.confirmStep(actor, id);
    const pool = await this.database.pool(actor.tenantId);
    const source = await loadSourceRow(pool, actor.tenantId, id);
    const record = await loadVoucherRecord(pool, actor.tenantId, id);
    const current = record.row;
    const external = Boolean(source && !isProcedureSource(source));
    // Nguồn ngoài Quy trình: dòng chi tiết và nội dung thuộc nguồn, chuẩn hoá phần còn lại với đúng dòng đang lưu.
    const voucher = normalizeVoucherInput({
      ...input,
      kind: current.kind as FinanceVoucherKind,
      ...(external
        ? {
            content: String(current.content),
            lines: record.lines.map((line) => ({
              lineNo: num(line.line_no),
              description: String(line.description),
              quantity: num(line.quantity),
              unitAmount: num(line.unit_amount),
              total: num(line.total),
            })),
          }
        : {}),
      relatedProjectIds: input.relatedProjectIds ?? [],
    });
    const lockedAllocation = external && ((source?.locked_fields as string[] | null) ?? []).includes('allocation');
    const stored = await loadStoredLinks(pool, actor.tenantId, id);
    if (lockedAllocation && stored?.allocation)
      voucher.allocation = { type: stored.allocation.type, projectId: stored.allocation.projectId, workItemId: stored.allocation.workItemId };
    const links = await resolveWorkspaceLinks(actor.tenantId, voucher, stored);
    await this.database.transaction(actor.tenantId, (db) =>
      updateSourcedVoucher(db, actor.tenantId, actor, id, voucher, links, { activation, revision: input.revision }),
    );
    return this.voucher(actor, id);
  }

  /** Ghi sổ phiếu có nguồn và báo Procedure đóng bước Tài chính. */
  async postSourced(actor: FinanceActor, id: string, input: { note?: string; revision?: number }): Promise<FinanceVoucher> {
    this.requireVoucherSourceProcessing(actor);
    const activation = await this.confirmStep(actor, id);
    await this.database.transaction(actor.tenantId, (db) =>
      postSourcedVoucher(db, actor.tenantId, actor, id, { activation, revision: input.revision }, input.note),
    );
    return this.voucher(actor, id);
  }

  /**
   * Huỷ ghi sổ phiếu từ hồ sơ Quy trình đã ghi sổ: đảo bút toán, phiếu về nháp, hồ sơ mở lại về bước Tài chính cho tới khi ghi sổ
   * lại. Hỏi Procedure TRƯỚC (ngoài giao dịch, fail closed) xem hồ sơ có mở lại được không; chặn trước khi sổ khoá hoặc số dư không
   * đủ cho bút toán đảo. Trong giao dịch kiểm lại quyền, trạng thái, lần kích hoạt và phiên bản.
   */
  async unpostSourced(actor: FinanceActor, id: string, input: { reason?: string; revision?: number }): Promise<FinanceVoucher> {
    this.capabilities(actor);
    requirePermission(actor, 'finance.voucher.source.unpost', 'Bạn không có quyền huỷ ghi sổ phiếu có nguồn.');
    const reason = input.reason?.trim() ?? '';
    if (reason.length < 3) throw invalid('Nhập lý do huỷ ghi sổ (ít nhất 3 ký tự).');
    if (reason.length > 1000) throw invalid('Lý do huỷ ghi sổ tối đa 1000 ký tự.');
    const pool = await this.database.pool(actor.tenantId);
    const row = (await pool.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2`, [actor.tenantId, id])).rows[0] as
      | Record<string, unknown>
      | undefined;
    if (!row) throw notFound('phiếu');
    const source = await loadSourceRow(pool, actor.tenantId, id);
    if (row['approval_mode'] !== 'INHERITED' || !source || !isProcedureSource(source))
      throw conflict('FINANCE_VOUCHER_STATE', 'Chỉ huỷ ghi sổ được phiếu tạo từ hồ sơ quy trình.');
    if (!canApprove(actor, row['kind'] as FinanceVoucherKind)) throw forbidden('Bạn không có quyền huỷ ghi sổ loại phiếu này.');
    if (row['status'] !== 'APPROVED' || source.status !== 'POSTED')
      throw conflict('FINANCE_SOURCE_STATE', 'Phiếu chưa ghi sổ hoặc đã được huỷ ghi sổ trước đó.');
    const blocker = await reversalBlocker(pool, actor.tenantId, row);
    if (blocker) throw conflict('FINANCE_UNPOST_BLOCKED', blocker);
    const activation = num(source.activation);
    const check = await procedureStepUnpostCheck(actor.tenantId, String(source.instance_id), String(source.step_instance_id), activation);
    if (!check.allowed) throw conflict('FINANCE_UNPOST_PROCEDURE', check.reason ?? 'Hồ sơ quy trình chưa mở lại được.');
    await this.database.transaction(actor.tenantId, (db) =>
      unpostSourcedVoucher(db, actor.tenantId, actor, id, { activation, revision: input.revision, reason }),
    );
    return this.voucher(actor, id);
  }

  /** Trả hồ sơ về bước đã cấu hình trong quy trình, kèm lý do. */
  async returnSourced(actor: FinanceActor, id: string, input: { reason?: string; revision?: number }): Promise<FinanceVoucher> {
    this.requireVoucherSourceProcessing(actor);
    if (!input.reason?.trim()) throw invalid('Nhập lý do trả hồ sơ.');
    const activation = await this.confirmStep(actor, id);
    await this.database.transaction(actor.tenantId, (db) =>
      returnSourcedVoucher(db, actor.tenantId, actor, id, { activation, revision: input.revision }, input.reason),
    );
    return this.voucher(actor, id);
  }

  /** Nhận xử lý thay người đang giữ khoá mềm. */
  async takeOverSourced(actor: FinanceActor, id: string): Promise<FinanceVoucher> {
    this.requireVoucherSourceProcessing(actor);
    requirePermission(actor, 'finance.voucher.source.take_over', 'Bạn không có quyền nhận xử lý thay phiếu có nguồn.');
    const activation = await this.confirmStep(actor, id);
    await this.database.transaction(actor.tenantId, (db) => takeOverSourcedVoucher(db, actor.tenantId, actor, id, { activation }));
    return this.voucher(actor, id);
  }

  /* -------------------- Phiếu có nguồn từ phân hệ khác (API nội bộ) -------------------- */

  /**
   * Phân hệ khác (Bán hàng) yêu cầu tạo phiếu thu nháp có nguồn. Hỏi Workspace (nếu có dự án) NGOÀI giao dịch, rồi tạo hoặc trả lại
   * phiếu cũ theo khoá chống lặp trong một giao dịch.
   */
  async createExternalVoucherSource(tenantId: string, body: unknown): Promise<FinanceVoucherSourceState> {
    const request = parseExternalSourceRequest(body);
    const plan = await planExternalVoucher(request, (allocation) => resolveWorkspaceLinks(tenantId, { allocation, relatedProjectIds: [] }, null));
    return this.database.transaction(tenantId, async (db) => {
      const { voucherId } = await applyExternalSourceRequest(db, tenantId, request, plan);
      return externalSourceStateOfVoucher(db, tenantId, voucherId);
    });
  }

  /** Bên nguồn huỷ bản ghi nguồn: phiếu còn nháp thì ĐÃ HUỶ, nguồn đóng (dịch vụ nội bộ, không có người dùng). */
  async cancelExternalVoucherSource(
    tenantId: string,
    sourceModule: string | undefined,
    sourceRef: string,
    body: { reason?: unknown } | undefined,
  ): Promise<FinanceVoucherSourceState> {
    const reason = typeof body?.reason === 'string' ? body.reason.slice(0, 1000) : null;
    return this.database.transaction(tenantId, (db) => cancelExternalSource(db, tenantId, sourceModule ?? '', sourceRef, reason));
  }

  /** Trạng thái phiếu của một bản ghi nguồn (đối soát khi bên nguồn mất sự kiện). */
  async externalVoucherSourceState(tenantId: string, sourceModule: string | undefined, sourceRef: string): Promise<FinanceVoucherSourceState> {
    return externalSourceState(await this.database.pool(tenantId), tenantId, sourceModule ?? '', sourceRef);
  }

  /**
   * Procedure hỏi lúc công bố quy trình có bước Tài chính (dịch vụ nội bộ, không có người dùng). `splitByProject` chỉ báo khi DB
   * tenant đã sẵn sàng nhiều phiếu cho một hồ sơ (migration pha 2 đã áp).
   */
  async integrationCapabilities(tenantId?: string): Promise<FinanceIntegrationCapabilities> {
    const split = tenantId ? await voucherSourceSplitReady(await this.database.pool(tenantId)).catch(() => false) : false;
    return { voucherKinds: [...FINANCE_STEP_VOUCHER_KINDS], ...(split ? { splitByProject: true } : {}) };
  }

  /* ------------------------------- Đính kèm ------------------------------- */

  /** Bước 1: tạo bản ghi và URL ký sẵn để trình duyệt tải thẳng lên kho; tệp chưa hiện trên phiếu cho tới khi xác nhận. */
  async createAttachment(actor: FinanceActor, voucherId: string, input: { fileName?: unknown; contentType?: unknown; sizeBytes?: unknown; purpose?: unknown }) {
    this.capabilities(actor);
    return this.database.transaction(actor.tenantId, (db) => createAttachment(db, this.storage, actor.tenantId, actor, voucherId, input));
  }

  /** Bước 2: xác nhận tệp đã lên kho đúng kích thước và định dạng. */
  async completeAttachment(actor: FinanceActor, voucherId: string, attachmentId: string) {
    this.capabilities(actor);
    return completeAttachment(await this.database.pool(actor.tenantId), this.storage, actor.tenantId, actor, voucherId, attachmentId);
  }

  async downloadAttachment(actor: FinanceActor, voucherId: string, attachmentId: string) {
    this.capabilities(actor);
    const pool = await this.database.pool(actor.tenantId);
    await this.buildVoucher(pool, actor, voucherId); // người không xem được phiếu nhận 404
    return attachmentDownload(pool, this.storage, actor.tenantId, voucherId, attachmentId);
  }

  async removeAttachment(actor: FinanceActor, voucherId: string, attachmentId: string): Promise<void> {
    this.capabilities(actor);
    await this.database.transaction(actor.tenantId, (db) => removeAttachment(db, actor.tenantId, actor, voucherId, attachmentId));
  }

  /* --------------------------- Duyệt qua quy trình --------------------------- */

  /**
   * Duyệt / từ chối / trả lại hồ sơ quy trình của phiếu bằng phiên của chính người dùng. Procedure quyết định người này có được
   * thao tác bước hiện tại hay không; nếu thao tác làm hồ sơ kết thúc thì áp kết quả vào phiếu ngay (không chờ sự kiện).
   */
  async procedureAction(actor: FinanceActor, session: ForwardedSession, id: string, input: FinanceProcedureActionRequest): Promise<FinanceVoucher> {
    this.capabilities(actor);
    if (!['approve', 'reject', 'return'].includes(input.action)) throw invalid('Thao tác không hợp lệ.');
    if (!input.idempotencyKey?.trim()) throw invalid('Thiếu mã thao tác.');
    if ((input.action === 'reject' || input.action === 'return') && !input.comment?.trim()) throw invalid('Nhập lý do.');
    const voucher = await this.voucher(actor, id); // kiểm quyền xem
    if (voucher.approvalMode !== 'PROCEDURE' || voucher.status !== 'PENDING') throw conflict('FINANCE_VOUCHER_STATE', 'Phiếu không đang chờ duyệt qua quy trình.');
    const pool = await this.database.pool(actor.tenantId);
    const link = await currentLink(pool, actor.tenantId, id);
    if (!link?.instanceId || link.syncStatus !== 'RUNNING') throw conflict('FINANCE_PROCEDURE_STATE', 'Hồ sơ quy trình chưa sẵn sàng hoặc đã kết thúc.');
    await applyProcedureAction(session, link.instanceId, {
      action: input.action,
      comment: input.comment?.trim(),
      idempotencyKey: `finance:${link.id}:${input.idempotencyKey.trim()}`,
    });
    await reconcileLink(pool, actor.tenantId, link.id, { userId: actor.userId, displayName: actor.displayName }).catch(() => undefined);
    return this.voucher(actor, id);
  }

  /** Thử lại khi phiếu kẹt: chưa tạo được hồ sơ, hoặc quy trình đã duyệt nhưng chưa ghi sổ được. */
  async retryProcedure(actor: FinanceActor, id: string): Promise<FinanceVoucher> {
    this.capabilities(actor);
    const voucher = await this.voucher(actor, id);
    if (!voucher.permissions.canRetryProcedure) throw forbidden('Bạn không thể thử lại phiếu này.');
    const pool = await this.database.pool(actor.tenantId);
    const link = await currentLink(pool, actor.tenantId, id);
    if (!link) throw conflict('FINANCE_PROCEDURE_STATE', 'Phiếu không có lần gửi qua quy trình.');
    await retryLink(pool, actor.tenantId, link.id, { userId: actor.userId, displayName: actor.displayName });
    return this.voucher(actor, id);
  }

  /** Cấu hình duyệt theo loại phiếu. */
  async approvalBindings(actor: FinanceActor): Promise<FinanceApprovalBinding[]> {
    requirePermission(actor, 'finance.settings.approval', 'Bạn không có quyền cấu hình quy trình duyệt.');
    return listBindings(await this.database.pool(actor.tenantId), actor.tenantId);
  }

  async saveApprovalBinding(actor: FinanceActor, kind: FinanceVoucherKind, input: SaveFinanceApprovalBindingRequest): Promise<SaveFinanceApprovalBindingResponse> {
    requirePermission(actor, 'finance.settings.approval', 'Bạn không có quyền cấu hình quy trình duyệt.');
    const pool = await this.database.pool(actor.tenantId);
    return saveBinding(pool, actor.tenantId, actor.userId, kind, input);
  }

  /** Các quy trình đã công bố để chọn, theo quyền Procedure của chính người cấu hình. */
  async procedureDefinitions(actor: FinanceActor, session: ForwardedSession) {
    requirePermission(actor, 'finance.settings.approval', 'Bạn không có quyền cấu hình quy trình duyệt.');
    return listPublishedProcedures(session, actor.tenantId);
  }

  /** Từ hồ sơ quy trình (sourceId = id lần gửi) tìm về phiếu để mở trong Tài chính. */
  async voucherOfProcedureLink(actor: FinanceActor, linkId: string): Promise<{ id: string; kind: FinanceVoucherKind }> {
    this.capabilities(actor);
    const found = await voucherOfLink(await this.database.pool(actor.tenantId), actor.tenantId, linkId);
    if (!found) throw notFound('phiếu');
    await this.voucher(actor, found.id); // người không xem được phiếu nhận 404, không lộ mã phiếu
    return found;
  }

  /** Hồ sơ đã huỷ hiệu lực mà phiếu chưa đảo được: người có quyền đảo phiếu thử đảo lại ngay (lỗi thì báo lại cho người dùng). */
  async retrySourceReversal(actor: FinanceActor, id: string): Promise<FinanceVoucher> {
    this.requireVoucherSourceProcessing(actor);
    this.capabilities(actor);
    const voucher = await this.voucher(actor, id);
    if (!voucher.permissions.sourced.canRetryReversal) throw forbidden('Bạn không thể đảo lại phiếu này.');
    const outcome = await this.database.transaction(actor.tenantId, (db) =>
      retrySourceReversal(db, actor.tenantId, id, { userId: actor.userId, displayName: actor.displayName }),
    );
    const updated = await this.voucher(actor, id);
    if (outcome === 'conflict') throw conflict('FINANCE_SOURCE_REVERSAL', updated.source?.reversalError ?? 'Chưa đảo được phiếu.');
    return updated;
  }

  /** Procedure hỏi trước khi huỷ hiệu lực một hồ sơ có thể có bước Tài chính (chỉ đọc, dịch vụ nội bộ). */
  async instanceReversalCheck(tenantId: string, instanceId: string): Promise<FinanceInstanceReversalCheck> {
    return sourceReversalCheck(await this.database.pool(tenantId), tenantId, instanceId);
  }

  /** Procedure hỏi trước khi huỷ hiệu lực hồ sơ (chỉ đọc), do dịch vụ nội bộ gọi nên không có người dùng. */
  async procedureReversalCheck(tenantId: string, linkId: string): Promise<{ allowed: boolean; reason?: string }> {
    return reversalCheck(await this.database.pool(tenantId), tenantId, linkId);
  }

  /* -------------------------------- Báo cáo -------------------------------- */

  async report(actor: FinanceActor, query: FinanceReportQuery): Promise<FinanceReport> {
    if (!can(actor, 'finance.report.read') && !canReadAll(actor)) throw forbidden('Bạn không có quyền xem báo cáo.');
    return financeReport(await this.database.pool(actor.tenantId), actor.tenantId, query);
  }

  async ledgerReport(actor: FinanceActor, query: FinanceLedgerReportQuery): Promise<FinanceLedgerReport> {
    if (!can(actor, 'finance.report.read') && !canReadAll(actor)) throw forbidden('Bạn không có quyền xem báo cáo.');
    return financeLedgerReport(await this.database.pool(actor.tenantId), actor.tenantId, query);
  }

  /** Dùng cho kiểm thử: danh sách loại phiếu người dùng được phép lập. */
  creatableKinds(actor: FinanceActor): FinanceVoucherKind[] {
    return creatableKinds(actor);
  }
}

export { dateOnly };
