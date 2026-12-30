import type { CrmTask, CrmTaskApprovalTarget, CrmTaskKind, CrmTaskList, QuoteApprovalReason } from '@enterprise-platform/contracts-crm';
import { isUuid } from '../domain/fields.js';
import { canDecideOrderCreditDirect } from './credit-limit.service.js';
import { canViewQuoteCost } from './crm-access.js';
import type { CrmActor } from './crm-actor.js';
import type {
  CrmTaskStore,
  OtherApprovalSubject,
  OtherPendingRecord,
  OwnerTaskRecord,
  PendingApprovalRecord,
  ReceiptTaskRecord,
} from './crm-task-store.port.js';
import type { CrmDataScope, CrmDataScopeService } from './data-scope.js';
import type { ProcedureActionableReader } from './quote-store.port.js';
import { maskCostReasons } from './quote.service.js';
import { canApproveAdjustment } from './receivable-adjustment.service.js';
import type { PeopleDirectory } from './sales-store.port.js';
import { canDecideTenderPlanDirect, tenderPlanViaProcedure } from './tender.service.js';

/** Mỗi nhóm việc tối đa chừng này dòng (plan mục 17.4). */
export const CRM_TASK_LIST_MAX = 200;
/** Số việc chờ duyệt đọc ra để lọc theo người xem (trước khi cắt còn `CRM_TASK_LIST_MAX`). */
const PENDING_CANDIDATES = 500;
/** Quy trình nhận tối đa 100 mã hồ sơ mỗi lần hỏi. */
const ACTIONABLE_BATCH = 100;

/** Phần QuoteService dùng: báo giá đang chờ chính người xem duyệt (bộ lọc, cờ trên màn báo giá). */
export interface AwaitingApprovalReader {
  /** Id các báo giá có việc chờ người xem duyệt (báo giá hoặc PAKD trình riêng). */
  awaitingQuoteIds(actor: CrmActor): Promise<string[]>;
  /** Đích duyệt nếu báo giá (phiên bản hiện tại hoặc PAKD trình riêng của nó) đang chờ người xem duyệt. */
  awaitingTarget(actor: CrmActor, quoteId: string): Promise<CrmTaskApprovalTarget | null>;
  /**
   * Người xem đang đến lượt duyệt báo giá này theo hồ sơ Quy trình đang chạy (kể cả khi báo giá ngoài phạm vi dữ liệu của
   * họ): căn cứ duy nhất để mở ĐỌC đúng báo giá đó. Không hỏi được Quy trình thì `false`.
   */
  isCurrentApprover(actor: CrmActor, quoteId: string): Promise<boolean>;
}

interface AwaitingItem {
  readonly record: PendingApprovalRecord;
  readonly approval: CrmTaskApprovalTarget;
}

interface OtherAwaitingItem {
  readonly record: OtherPendingRecord;
  readonly approval: CrmTaskApprovalTarget;
}

/** Liên kết còn hiệu lực: kết quả sẽ đến từ Quy trình. Liên kết lỗi chưa tạo được phiên, hoặc đã đóng, thì duyệt tay. */
function viaProcedure(record: PendingApprovalRecord): boolean {
  const link = record.link;
  return !!link && link.status !== 'CLOSED' && !(link.status === 'FAILED' && !link.instanceId);
}

/**
 * Việc ngoài báo giá đi Quy trình: vượt hạn mức theo cách duyệt ghi trên yêu cầu (`CreditApprovalService.decide` chặn
 * mọi yêu cầu `PROCEDURE`, kể cả khi Quy trình chưa tạo phiên); điều chỉnh không đi Quy trình; phương án thầu theo liên
 * kết của vòng hiện tại (`tenderPlanViaProcedure`, như `TenderService`); hợp đồng, đơn bán luôn duyệt theo luồng.
 */
function otherViaProcedure(record: OtherPendingRecord): boolean {
  if (record.subject === 'ORDER_CREDIT') return record.mode === 'PROCEDURE';
  if (record.subject === 'TENDER_PLAN') return tenderPlanViaProcedure(record.link);
  if (record.subject === 'CONTRACT' || record.subject === 'ORDER') return true;
  return false;
}

/**
 * Duyệt trực tiếp được việc ngoài báo giá: đúng điều kiện của thao tác duyệt tương ứng (cùng hàm kiểm quyền).
 * - Vượt hạn mức: `canDecideOrderCreditDirect` (quản lý kinh doanh, như `CreditApprovalService.decide`).
 * - Điều chỉnh công nợ: `canApproveAdjustment` (quản lý bán hàng, không phải người lập).
 * - Phương án thầu: `canDecideTenderPlanDirect` (`crm.quote.approve`, không phải người trình).
 */
function canDecideOtherDirect(actor: CrmActor, record: OtherPendingRecord): boolean {
  switch (record.subject) {
    case 'ORDER_CREDIT':
      return canDecideOrderCreditDirect(actor);
    case 'ADJUSTMENT':
      return canApproveAdjustment(actor, record.submittedBy);
    case 'TENDER_PLAN':
      return canDecideTenderPlanDirect(actor, record.submittedBy);
    case 'CONTRACT':
    case 'ORDER':
      return false;
  }
}

const OTHER_KINDS: Readonly<Record<OtherApprovalSubject, { readonly approval: CrmTaskKind; readonly pending: CrmTaskKind; readonly waitingOn: string }>> = {
  ORDER_CREDIT: { approval: 'ORDER_CREDIT_APPROVAL', pending: 'ORDER_CREDIT_PENDING', waitingOn: 'Quản lý kinh doanh' },
  ADJUSTMENT: { approval: 'ADJUSTMENT_APPROVAL', pending: 'ADJUSTMENT_PENDING', waitingOn: 'Quản lý bán hàng' },
  TENDER_PLAN: { approval: 'TENDER_PLAN_APPROVAL', pending: 'TENDER_PLAN_PENDING', waitingOn: 'Người có quyền duyệt phương án chào thầu' },
  CONTRACT: { approval: 'CONTRACT_APPROVAL', pending: 'CONTRACT_PENDING', waitingOn: 'Người duyệt theo quy trình' },
  ORDER: { approval: 'ORDER_APPROVAL', pending: 'ORDER_PENDING', waitingOn: 'Người duyệt theo quy trình' },
};

/**
 * Việc chờ duyệt mà người đến lượt được thấy dù ngoài phạm vi: phiên bản báo giá có hồ sơ Quy trình còn hiệu lực, không
 * phải do chính mình trình. PAKD, duyệt trực tiếp vẫn theo phạm vi.
 */
function grantable(actor: CrmActor, record: PendingApprovalRecord): boolean {
  return (
    record.subject === 'QUOTE' &&
    record.submittedBy !== actor.userId &&
    viaProcedure(record) &&
    !!record.link?.instanceId &&
    record.link.status !== 'APPLIED'
  );
}

const otherKey = (record: OtherPendingRecord) => `${record.subject}:${record.subjectId}`;

/** Che chữ các lý do về giá vốn, biên khi người xem không có quyền; không biết mã thì coi như lý do giá vốn. */
function maskRecord(record: PendingApprovalRecord, costVisible: boolean): PendingApprovalRecord {
  const reasons = record.reasons.map((message, index) => ({ code: record.reasonCodes?.[index] || 'COST_UNKNOWN', message }) as QuoteApprovalReason);
  return { ...record, reasons: maskCostReasons(reasons, costVisible).map((reason) => reason.message) };
}

const byNewest = (left: CrmTask, right: CrmTask) => (right.at ?? '').localeCompare(left.at ?? '');

/** Một việc chờ duyệt: báo giá hoặc PAKD trình riêng của một báo giá, một phiên bản. */
const recordKey = (record: PendingApprovalRecord) => `${record.subject}:${record.quoteId}:${record.versionNo}`;

/** "Đang chờ" của việc duyệt trực tiếp trong Bán hàng. */
export const DIRECT_WAITING_ON = 'Người có quyền duyệt báo giá';

/**
 * Việc cần xử lý trong CRM (plan mục 17.4, D3-32).
 *
 * - **Chờ tôi duyệt**: báo giá Chờ duyệt và PAKD trình riêng đang chờ, trong phạm vi dữ liệu, cộng báo giá ngoài phạm
 *   vi mà hồ sơ Quy trình đang đến lượt người xem (`grantable`); không bao giờ có việc do
 *   chính người xem trình. Qua Quy trình: hồ sơ đang chạy mà Quy trình nói người xem thao tác được (hỏi theo lô 100
 *   mã); Quy trình lỗi thì ghi log và chỉ trả việc duyệt trực tiếp. Trực tiếp: người xem có `crm.quote.approve` (hoặc
 *   quản trị tenant). Cùng nhóm: đơn Chờ duyệt vượt hạn mức, điều chỉnh công nợ chờ duyệt, phương án chào thầu chờ
 *   duyệt, với đúng điều kiện của thao tác duyệt tương ứng (`canDecideOtherDirect`); đi Quy trình thì hỏi Quy trình.
 * - **Việc của tôi**: báo giá người xem phụ trách bị từ chối duyệt, đã duyệt chờ gửi khách; PAKD trình riêng bị từ
 *   chối khi phiên bản hiện tại còn Nháp; lần thu người xem ghi nhận bị Tài chính trả lại hoặc từ chối (sửa và gửi lại).
 * - **Đang chờ duyệt**: việc chờ duyệt người xem không duyệt được (mọi loại), của người xem trình (lập) hoặc phụ trách;
 *   quản trị bán hàng và quản trị tenant thấy hết trong phạm vi. Kèm "đang chờ ai" (bước và người xử lý bên Quy trình).
 * - Biên lợi nhuận chỉ có khi người xem được xem giá vốn. Mới nhất trước, mỗi nhóm tối đa 200 dòng.
 */
export class CrmTaskService implements AwaitingApprovalReader {
  constructor(
    private readonly store: CrmTaskStore,
    private readonly scopes: Pick<CrmDataScopeService, 'resolve'>,
    private readonly procedures: ProcedureActionableReader,
    private readonly people?: PeopleDirectory,
    private readonly warn: (message: string) => void = () => undefined,
  ) {}

  async myTasks(actor: CrmActor): Promise<CrmTaskList> {
    const scope = await this.scopes.resolve(actor);
    const [found, others, owned, receipts, names] = await Promise.all([
      this.store.pendingApprovals(actor.tenantId, scope, { limit: PENDING_CANDIDATES }),
      this.store.otherPendingApprovals(actor.tenantId, scope, { limit: PENDING_CANDIDATES }),
      this.store.ownerTasks(actor.tenantId, actor.userId, CRM_TASK_LIST_MAX),
      this.store.returnedReceipts(actor.tenantId, actor.userId, CRM_TASK_LIST_MAX),
      this.names(actor.tenantId),
    ]);
    // Lý do về giá vốn, biên che theo quyền của người xem, trong hay ngoài phạm vi đều như nhau.
    const costVisible = canViewQuoteCost(actor);
    const records = found.map((record) => maskRecord(record, costVisible));
    // Một lần hỏi Quy trình cho mọi loại việc (theo lô 100 mã).
    const outOfScope = (await this.outOfScope(actor, scope, records)).map((record) => maskRecord(record, costVisible));
    const quoteRecords = [...records.filter((record) => record.submittedBy !== actor.userId), ...outOfScope];
    const actionable = await this.actionable(actor, [
      ...quoteRecords.flatMap((record) => (viaProcedure(record) && record.link?.instanceId ? [record.link.instanceId] : [])),
      ...others.flatMap((record) => (otherViaProcedure(record) && record.link?.instanceId ? [record.link.instanceId] : [])),
    ]);
    const awaiting = this.awaitingFromActionable(actor, quoteRecords, actionable);
    const otherAwaiting = this.otherAwaiting(actor, others, actionable);
    const name = (userId: string | null) => (userId ? (names.get(userId) ?? null) : null);
    const awaitingMe = [
      ...awaiting.map(({ record, approval }): CrmTask => ({
        kind: record.subject === 'QUOTE' ? 'QUOTE_APPROVAL' : 'BUSINESS_PLAN_APPROVAL',
        ...common(record, costVisible, name),
        actorUserId: record.submittedBy,
        actorName: name(record.submittedBy),
        at: record.submittedAt,
        reasons: record.reasons,
        approval,
      })),
      ...otherAwaiting.map(({ record, approval }) => otherTask(record, OTHER_KINDS[record.subject].approval, approval, name)),
    ]
      .sort(byNewest)
      .slice(0, CRM_TASK_LIST_MAX);
    const mine = owned
      .map((record: OwnerTaskRecord): CrmTask => ({
        kind: record.kind,
        ...common(record, costVisible, name),
        actorUserId: record.actorUserId,
        actorName: name(record.actorUserId),
        at: record.at,
        reasons: record.reasons,
        approval: null,
        subjectType: record.kind === 'BUSINESS_PLAN_REJECTED' ? 'BUSINESS_PLAN' : 'QUOTE',
      }))
      .concat(receipts.map((record) => receiptTask(record, name)))
      .sort(byNewest)
      .slice(0, CRM_TASK_LIST_MAX);
    const waiting = await this.waiting(actor, records, awaiting, others, otherAwaiting, costVisible, name);
    return { awaitingMe, mine, waiting };
  }

  /** Việc ngoài báo giá người xem duyệt được: trực tiếp theo đúng quyền của thao tác, qua Quy trình theo Quy trình. */
  private otherAwaiting(actor: CrmActor, records: readonly OtherPendingRecord[], actionable: ReadonlySet<string>): OtherAwaitingItem[] {
    const items: OtherAwaitingItem[] = [];
    for (const record of records) {
      if (!otherViaProcedure(record)) {
        if (canDecideOtherDirect(actor, record)) {
          items.push({ record, approval: { subject: record.subject, mode: 'DIRECT', procedureInstanceId: null, procedureInstanceCode: null } });
        }
      } else if (record.link?.instanceId && actionable.has(record.link.instanceId)) {
        items.push({
          record,
          approval: { subject: record.subject, mode: 'PROCEDURE', procedureInstanceId: record.link.instanceId, procedureInstanceCode: record.link.instanceCode },
        });
      }
    }
    return items;
  }

  /**
   * Đang chờ duyệt mà người xem không duyệt được: việc người xem trình hoặc phụ trách; quản trị bán hàng, quản trị
   * tenant thấy mọi việc trong phạm vi. Hỏi Quy trình bước và người đang xử lý; Quy trình lỗi thì để trống "đang chờ".
   */
  private async waiting(
    actor: CrmActor,
    records: readonly PendingApprovalRecord[],
    awaiting: readonly AwaitingItem[],
    others: readonly OtherPendingRecord[],
    otherAwaiting: readonly OtherAwaitingItem[],
    costVisible: boolean,
    name: (userId: string | null) => string | null,
  ): Promise<CrmTask[]> {
    const mineToApprove = new Set(awaiting.map(({ record }) => recordKey(record)));
    const otherToApprove = new Set(otherAwaiting.map(({ record }) => otherKey(record)));
    const manager = actor.isTenantAdmin || actor.canManage;
    const follows = (record: { readonly submittedBy: string | null; readonly ownerUserId: string }) =>
      manager || record.submittedBy === actor.userId || record.ownerUserId === actor.userId;
    const rows = records.filter((record) => !mineToApprove.has(recordKey(record)) && follows(record));
    const otherRows = others.filter((record) => !otherToApprove.has(otherKey(record)) && follows(record));
    const steps = await this.currentSteps(actor, [
      ...rows.flatMap((record) => (viaProcedure(record) && record.link?.instanceId ? [record.link.instanceId] : [])),
      ...otherRows.flatMap((record) => (otherViaProcedure(record) && record.link?.instanceId ? [record.link.instanceId] : [])),
    ]);
    const waitingOn = (procedure: boolean, instanceId: string | null, direct: string) =>
      !procedure ? direct : instanceId ? (steps.get(instanceId) ?? null) : 'Đang gửi sang Quy trình';
    const otherWaiting = otherRows.map((record): CrmTask => {
      const procedure = otherViaProcedure(record);
      const instanceId = procedure ? (record.link?.instanceId ?? null) : null;
      return {
        ...otherTask(record, OTHER_KINDS[record.subject].pending, {
          subject: record.subject,
          mode: procedure ? 'PROCEDURE' : 'DIRECT',
          procedureInstanceId: instanceId,
          procedureInstanceCode: procedure ? (record.link?.instanceCode ?? null) : null,
        }, name),
        waitingOn: waitingOn(procedure, instanceId, OTHER_KINDS[record.subject].waitingOn),
      };
    });
    return rows
      .map((record): CrmTask => {
        const procedure = viaProcedure(record);
        const instanceId = procedure ? (record.link?.instanceId ?? null) : null;
        return {
          kind: record.subject === 'QUOTE' ? 'QUOTE_PENDING' : 'BUSINESS_PLAN_PENDING',
          ...common(record, costVisible, name),
          actorUserId: record.submittedBy,
          actorName: name(record.submittedBy),
          at: record.submittedAt,
          reasons: record.reasons,
          approval: {
            subject: record.subject,
            mode: procedure ? 'PROCEDURE' : 'DIRECT',
            procedureInstanceId: instanceId,
            procedureInstanceCode: procedure ? (record.link?.instanceCode ?? null) : null,
          },
          waitingOn: waitingOn(procedure, instanceId, DIRECT_WAITING_ON),
        };
      })
      .concat(otherWaiting)
      .sort(byNewest)
      .slice(0, CRM_TASK_LIST_MAX);
  }

  /** "Bước · người xử lý" của các hồ sơ đang chạy, hỏi Quy trình theo lô; lỗi thì trả rỗng (không làm hỏng trang). */
  private async currentSteps(actor: CrmActor, instanceIds: readonly string[]): Promise<Map<string, string>> {
    const ids = [...new Set(instanceIds)];
    const result = new Map<string, string>();
    if (!ids.length || !this.procedures.instanceStatuses) return result;
    try {
      for (let index = 0; index < ids.length; index += ACTIONABLE_BATCH) {
        const states = await this.procedures.instanceStatuses(actor.tenantId, ids.slice(index, index + ACTIONABLE_BATCH));
        for (const state of states) {
          if (state.status !== 'running') continue;
          const step = state.currentStepName?.trim() ?? '';
          const assignee = state.currentAssigneeName?.trim() ?? '';
          // Tên bước thường đã gồm người duyệt (ví dụ "Trưởng nhóm A duyệt"): không ghép lặp.
          const label = !assignee || step.toLowerCase().includes(assignee.toLowerCase()) ? step : step ? `${step} · ${assignee}` : assignee;
          if (label) result.set(state.instanceId, label);
        }
      }
    } catch (error) {
      this.warn(`Không hỏi được Quy trình bước đang xử lý (tenant ${actor.tenantId}): ${error instanceof Error ? error.message : String(error)}`);
    }
    return result;
  }

  async awaitingQuoteIds(actor: CrmActor): Promise<string[]> {
    return [...new Set((await this.awaiting(actor)).map((item) => item.record.quoteId))];
  }

  async awaitingTarget(actor: CrmActor, quoteId: string): Promise<CrmTaskApprovalTarget | null> {
    if (!isUuid(quoteId)) return null;
    return (await this.awaiting(actor, [quoteId]))[0]?.approval ?? null;
  }

  /** Việc chờ người xem duyệt (chưa sắp xếp, chưa cắt). */
  private async awaiting(actor: CrmActor, quoteIds?: readonly string[]): Promise<AwaitingItem[]> {
    const scope = await this.scopes.resolve(actor);
    const records = await this.store.pendingApprovals(actor.tenantId, scope, { limit: PENDING_CANDIDATES, ...(quoteIds ? { quoteIds } : {}) });
    return this.awaitingFrom(actor, [...records, ...(await this.outOfScope(actor, scope, records, quoteIds))]);
  }

  async isCurrentApprover(actor: CrmActor, quoteId: string): Promise<boolean> {
    if (!isUuid(quoteId)) return false;
    const found = await this.store.pendingApprovals(actor.tenantId, { kind: 'all' }, {
      limit: PENDING_CANDIDATES,
      quoteIds: [quoteId],
      procedureQuotesOnly: true,
    });
    const records = found.filter((record) => record.quoteId === quoteId && grantable(actor, record));
    const actionable = await this.actionable(actor, records.map((record) => record.link?.instanceId as string));
    return records.some((record) => actionable.has(record.link?.instanceId as string));
  }

  /** Báo giá ngoài phạm vi `scope` đang chạy ở Quy trình, ứng viên cho "đến lượt tôi" (Quy trình quyết định sau). */
  private async outOfScope(
    actor: CrmActor,
    scope: CrmDataScope,
    scoped: readonly PendingApprovalRecord[],
    quoteIds?: readonly string[],
  ): Promise<PendingApprovalRecord[]> {
    if (scope.kind === 'all') return [];
    const all = await this.store.pendingApprovals(actor.tenantId, { kind: 'all' }, {
      limit: PENDING_CANDIDATES,
      procedureQuotesOnly: true,
      ...(quoteIds ? { quoteIds } : {}),
    });
    const known = new Set(scoped.map(recordKey));
    return all.filter((record) => !known.has(recordKey(record)) && grantable(actor, record));
  }

  /** Trong các việc chờ duyệt đã đọc, những việc người xem duyệt được (không bao giờ là việc chính mình trình). */
  private async awaitingFrom(actor: CrmActor, all: readonly PendingApprovalRecord[]): Promise<AwaitingItem[]> {
    const records = all.filter((record) => record.submittedBy !== actor.userId);
    const instanceIds = records.flatMap((record) => (viaProcedure(record) && record.link?.instanceId ? [record.link.instanceId] : []));
    return this.awaitingFromActionable(actor, records, await this.actionable(actor, instanceIds));
  }

  /** Như `awaitingFrom` khi đã có tập hồ sơ Quy trình người xem thao tác được; `records` đã bỏ việc mình trình. */
  private awaitingFromActionable(actor: CrmActor, records: readonly PendingApprovalRecord[], actionable: ReadonlySet<string>): AwaitingItem[] {
    const canApprove = actor.canApproveQuote || actor.isTenantAdmin;
    const items: AwaitingItem[] = [];
    for (const record of records) {
      if (!viaProcedure(record)) {
        if (canApprove) {
          items.push({ record, approval: { subject: record.subject, mode: 'DIRECT', procedureInstanceId: null, procedureInstanceCode: null } });
        }
      } else if (record.link?.instanceId && actionable.has(record.link.instanceId)) {
        items.push({
          record,
          approval: {
            subject: record.subject,
            mode: 'PROCEDURE',
            procedureInstanceId: record.link.instanceId,
            procedureInstanceCode: record.link.instanceCode,
          },
        });
      }
    }
    return items;
  }

  /** Hồ sơ người xem thao tác được, hỏi Quy trình theo lô; Quy trình lỗi thì coi như không có (không làm hỏng cả trang). */
  private async actionable(actor: CrmActor, instanceIds: readonly string[]): Promise<Set<string>> {
    const ids = [...new Set(instanceIds)];
    if (!ids.length) return new Set();
    const batches: string[][] = [];
    for (let index = 0; index < ids.length; index += ACTIONABLE_BATCH) batches.push(ids.slice(index, index + ACTIONABLE_BATCH));
    try {
      const results = await Promise.all(
        batches.map((batch) => this.procedures.actionableInstanceIds(actor.tenantId, actor.userId, batch)),
      );
      return new Set(results.flat());
    } catch (error) {
      this.warn(
        `Không hỏi được Quy trình hồ sơ người dùng ${actor.userId} xử lý được (tenant ${actor.tenantId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return new Set();
    }
  }

  /**
   * Tên người theo danh bạ; danh bạ lỗi thì để trống tên, vẫn trả việc. Người đã nghỉ (dữ liệu cũ)
   * hiện kèm "(đã nghỉ)"; danh sách người đã nghỉ lỗi thì chỉ thiếu tên của họ.
   */
  private async names(tenantId: string): Promise<Map<string, string>> {
    if (!this.people) return new Map();
    try {
      const [active, former] = await Promise.all([
        this.people.people(tenantId),
        this.people.formerPeople?.(tenantId).catch(() => []) ?? [],
      ]);
      const names = new Map(former.map((person) => [person.userId, `${person.displayName} (đã nghỉ)`]));
      for (const person of active) names.set(person.userId, person.displayName);
      return names;
    } catch {
      return new Map();
    }
  }
}

function common(
  record: PendingApprovalRecord | OwnerTaskRecord,
  costVisible: boolean,
  name: (userId: string | null) => string | null,
) {
  return {
    quoteId: record.quoteId,
    quoteCode: record.quoteCode,
    quoteName: record.quoteName,
    versionNo: record.versionNo,
    customerId: record.customerId,
    customerName: record.customerName,
    ownerUserId: record.ownerUserId,
    ownerName: name(record.ownerUserId),
    totalAmount: record.totalAmount,
    marginPercent: costVisible ? record.marginPercent : null,
    subjectId: record.quoteId,
    subjectCode: record.quoteCode,
    subjectTitle: record.quoteName,
    amount: record.totalAmount,
    ...('subject' in record ? { subjectType: record.subject, revision: record.revision ?? null } : {}),
  };
}

/** Việc ngoài báo giá: các trường báo giá để trống (`quoteId` rỗng, `versionNo` 0), thông tin nằm ở `subject*`. */
function otherTask(
  record: OtherPendingRecord,
  kind: CrmTaskKind,
  approval: CrmTaskApprovalTarget,
  name: (userId: string | null) => string | null,
): CrmTask {
  return {
    kind,
    quoteId: '',
    quoteCode: '',
    quoteName: null,
    versionNo: 0,
    customerId: record.customerId,
    customerName: record.customerName,
    ownerUserId: record.ownerUserId,
    ownerName: name(record.ownerUserId),
    actorUserId: record.submittedBy,
    actorName: name(record.submittedBy),
    at: record.submittedAt,
    totalAmount: record.amount,
    marginPercent: null,
    reasons: record.reasons,
    approval,
    subjectType: record.subject,
    subjectId: record.subjectId,
    subjectCode: record.code,
    subjectTitle: record.title,
    amount: record.amount,
    revision: record.revision,
    orderId: record.orderId,
    orderCode: record.orderCode,
    opportunityId: record.opportunityId,
    ...(record.subject === 'ORDER_CREDIT' ? { balance: record.balance ?? null, creditLimit: record.creditLimit ?? null } : {}),
    ...(record.subject === 'ADJUSTMENT' ? { adjustmentDirection: record.direction ?? null } : {}),
    ...(record.subject === 'TENDER_PLAN' ? { inviterName: record.inviterName ?? null, submissionDeadline: record.submissionDeadline ?? null } : {}),
  };
}

/** Lần thu bị trả lại (hoặc bị Tài chính từ chối) của người thu: việc "Lần thu bị trả lại cần sửa", mở thẳng lần thu. */
function receiptTask(record: ReceiptTaskRecord, name: (userId: string | null) => string | null): CrmTask {
  return {
    kind: 'RECEIPT_RETURNED',
    quoteId: '',
    quoteCode: '',
    quoteName: null,
    versionNo: 0,
    customerId: record.customerId,
    customerName: record.customerName,
    ownerUserId: record.ownerUserId,
    ownerName: name(record.ownerUserId),
    actorUserId: record.actorUserId,
    actorName: record.actorName ?? name(record.actorUserId),
    at: record.at,
    totalAmount: record.amount,
    marginPercent: null,
    reasons: record.reason ? [record.reason] : [],
    approval: null,
    subjectType: 'RECEIPT',
    subjectId: record.receiptId,
    subjectCode: record.code,
    subjectTitle: null,
    amount: record.amount,
    revision: record.revision,
  };
}
