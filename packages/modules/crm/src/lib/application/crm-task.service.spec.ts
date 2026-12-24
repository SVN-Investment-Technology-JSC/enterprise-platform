import { CRM_NO_CAPABILITIES } from '@enterprise-platform/contracts-crm';
import type { CrmActor } from './crm-actor.js';
import type { CrmTaskStore, OtherPendingRecord, OwnerTaskRecord, PendingApprovalRecord, ReceiptTaskRecord } from './crm-task-store.port.js';
import { CRM_TASK_LIST_MAX, CrmTaskService } from './crm-task.service.js';
import type { CrmDataScope } from './data-scope.js';

const TENANT = 'tenant-1';
const ME = 'user-me';
const OTHER = 'user-other';

const actor = (extra: Partial<CrmActor> = {}): CrmActor => ({
  ...CRM_NO_CAPABILITIES,
  tenantId: TENANT,
  userId: ME,
  displayName: 'Tôi',
  ...extra,
});

let sequence = 0;
function pending(extra: Partial<PendingApprovalRecord> = {}): PendingApprovalRecord {
  sequence += 1;
  return {
    subject: 'QUOTE',
    quoteId: `quote-${sequence}`,
    quoteCode: `BG${sequence}`,
    quoteName: null,
    versionNo: 1,
    customerId: 'customer-1',
    customerName: 'Khách A',
    ownerUserId: OTHER,
    submittedBy: OTHER,
    submittedAt: new Date(Date.UTC(2026, 10, 1, 0, sequence)).toISOString(),
    totalAmount: 1000,
    marginPercent: 12.5,
    reasons: ['Chiết khấu vượt hạn mức.'],
    link: null,
    ...extra,
  };
}

function owned(extra: Partial<OwnerTaskRecord> = {}): OwnerTaskRecord {
  sequence += 1;
  return {
    kind: 'QUOTE_REJECTED',
    quoteId: `quote-${sequence}`,
    quoteCode: `BG${sequence}`,
    quoteName: null,
    versionNo: 1,
    customerId: 'customer-1',
    customerName: 'Khách A',
    ownerUserId: ME,
    actorUserId: OTHER,
    at: new Date(Date.UTC(2026, 10, 1, 0, sequence)).toISOString(),
    totalAmount: 1000,
    marginPercent: 10,
    reasons: ['Giá thấp'],
    ...extra,
  };
}

function other(extra: Partial<OtherPendingRecord> = {}): OtherPendingRecord {
  sequence += 1;
  return {
    subject: 'ORDER_CREDIT',
    subjectId: `subject-${sequence}`,
    code: `DB${sequence}`,
    title: null,
    customerId: 'customer-1',
    customerName: 'Khách A',
    ownerUserId: OTHER,
    submittedBy: OTHER,
    submittedAt: new Date(Date.UTC(2026, 10, 1, 0, sequence)).toISOString(),
    amount: 5000,
    reasons: ['Vượt hạn mức công nợ.'],
    revision: null,
    orderId: null,
    orderCode: null,
    opportunityId: null,
    mode: 'DIRECT',
    link: null,
    ...extra,
  };
}

class FakeStore implements CrmTaskStore {
  constructor(
    public pendingRows: PendingApprovalRecord[] = [],
    public ownerRows: OwnerTaskRecord[] = [],
    public otherRows: OtherPendingRecord[] = [],
    public receiptRows: (ReceiptTaskRecord & { collector: string })[] = [],
  ) {}
  async returnedReceipts(_tenantId: string, collectorUserId: string) {
    return this.receiptRows.filter((row) => row.collector === collectorUserId);
  }
  async otherPendingApprovals() {
    return this.otherRows;
  }
  lastPending: { scope: CrmDataScope; quoteIds?: readonly string[] } | null = null;
  async pendingApprovals(_tenantId: string, scope: CrmDataScope, options: { limit: number; quoteIds?: readonly string[] }) {
    this.lastPending = { scope, quoteIds: options.quoteIds };
    return this.pendingRows.filter((row) => !options.quoteIds || options.quoteIds.includes(row.quoteId));
  }
  async ownerTasks(_tenantId: string, ownerUserId: string) {
    return this.ownerRows.filter((row) => row.ownerUserId === ownerUserId);
  }
}

class FakeProcedures {
  calls: string[][] = [];
  fail = false;
  constructor(private readonly mine: Set<string> = new Set()) {}
  async actionableInstanceIds(_tenantId: string, _actorUserId: string, ids: readonly string[]) {
    this.calls.push([...ids]);
    if (this.fail) throw new Error('Quy trình đang không khả dụng.');
    return ids.filter((id) => this.mine.has(id));
  }
}

const scopes = { resolve: async (): Promise<CrmDataScope> => ({ kind: 'all' }) };
const running = (instanceId: string) => ({ status: 'RUNNING', instanceId, instanceCode: `HS-${instanceId}` });

describe('CrmTaskService (plan mục 17.4)', () => {
  it('trực tiếp: người có quyền duyệt thấy, không thấy việc mình trình; không có quyền thì không thấy', async () => {
    const theirs = pending();
    const own = pending({ submittedBy: ME });
    const store = new FakeStore([theirs, own]);
    const service = new CrmTaskService(store, scopes, new FakeProcedures());
    const approver = await service.myTasks(actor({ canApproveQuote: true }));
    expect(approver.awaitingMe.map((task) => task.quoteId)).toEqual([theirs.quoteId]);
    expect(approver.awaitingMe[0]).toMatchObject({
      kind: 'QUOTE_APPROVAL',
      actorUserId: OTHER,
      reasons: ['Chiết khấu vượt hạn mức.'],
      approval: { subject: 'QUOTE', mode: 'DIRECT', procedureInstanceId: null, procedureInstanceCode: null },
    });
    expect((await service.myTasks(actor({ isTenantAdmin: true }))).awaitingMe).toHaveLength(1);
    expect((await service.myTasks(actor())).awaitingMe).toEqual([]);
  });

  it('qua Quy trình: chỉ hồ sơ Quy trình giao cho người xem; liên kết lỗi chưa có phiên thì về duyệt trực tiếp', async () => {
    const assigned = pending({ link: running('i-1') });
    const notAssigned = pending({ link: running('i-2') });
    const starting = pending({ link: { status: 'START_PENDING', instanceId: null, instanceCode: null } });
    const failed = pending({ subject: 'BUSINESS_PLAN', link: { status: 'FAILED', instanceId: null, instanceCode: null } });
    const procedures = new FakeProcedures(new Set(['i-1']));
    const service = new CrmTaskService(new FakeStore([assigned, notAssigned, starting, failed]), scopes, procedures);
    const list = await service.myTasks(actor());
    // Không có quyền duyệt trực tiếp: chỉ việc Quy trình giao.
    expect(list.awaitingMe.map((task) => task.quoteId)).toEqual([assigned.quoteId]);
    expect(list.awaitingMe[0].approval).toEqual({ subject: 'QUOTE', mode: 'PROCEDURE', procedureInstanceId: 'i-1', procedureInstanceCode: 'HS-i-1' });
    expect(procedures.calls).toEqual([['i-1', 'i-2']]);
    const approver = await service.myTasks(actor({ canApproveQuote: true }));
    expect(approver.awaitingMe.map((task) => [task.quoteId, task.kind, task.approval?.mode])).toEqual([
      [failed.quoteId, 'BUSINESS_PLAN_APPROVAL', 'DIRECT'],
      [assigned.quoteId, 'QUOTE_APPROVAL', 'PROCEDURE'],
    ]);
  });

  it('hỏi Quy trình theo lô tối đa 100 hồ sơ', async () => {
    const rows = Array.from({ length: 250 }, (_, index) => pending({ link: running(`i-${index}`) }));
    const procedures = new FakeProcedures(new Set(['i-0', 'i-249']));
    const service = new CrmTaskService(new FakeStore(rows), scopes, procedures);
    const list = await service.myTasks(actor());
    expect(procedures.calls.map((ids) => ids.length)).toEqual([100, 100, 50]);
    expect(list.awaitingMe).toHaveLength(2);
  });

  it('Quy trình lỗi: ghi log, vẫn trả việc duyệt trực tiếp và việc của tôi', async () => {
    const direct = pending();
    const viaProcedure = pending({ link: running('i-9') });
    const procedures = new FakeProcedures(new Set(['i-9']));
    procedures.fail = true;
    const warnings: string[] = [];
    const service = new CrmTaskService(new FakeStore([direct, viaProcedure], [owned()]), scopes, procedures, undefined, (message) =>
      warnings.push(message),
    );
    const list = await service.myTasks(actor({ canApproveQuote: true }));
    expect(list.awaitingMe.map((task) => task.quoteId)).toEqual([direct.quoteId]);
    expect(list.mine).toHaveLength(1);
    expect(warnings).toEqual([expect.stringContaining('Quy trình đang không khả dụng.')]);
  });

  it('biên chỉ hiện khi được xem giá vốn; tên lấy từ danh bạ, danh bạ lỗi thì để trống', async () => {
    const store = new FakeStore([pending()], [owned()]);
    const people = { people: async () => [{ userId: OTHER, displayName: 'Người khác' }, { userId: ME, displayName: 'Tôi' }] };
    const service = new CrmTaskService(store, scopes, new FakeProcedures(), people);
    const approver = await service.myTasks(actor({ canApproveQuote: true }));
    expect(approver.awaitingMe[0]).toMatchObject({ marginPercent: 12.5, ownerName: 'Người khác', actorName: 'Người khác' });
    expect(approver.mine[0]).toMatchObject({ kind: 'QUOTE_REJECTED', ownerName: 'Tôi', actorName: 'Người khác', approval: null });
    const viewer = await service.myTasks(actor({ isTenantAdmin: false, canApproveQuote: false }));
    expect(viewer.mine[0].marginPercent).toBeNull();
    const broken = new CrmTaskService(store, scopes, new FakeProcedures(), { people: async () => Promise.reject(new Error('down')) });
    expect((await broken.myTasks(actor({ canApproveQuote: true }))).awaitingMe[0].ownerName).toBeNull();
  });

  it('người đã nghỉ hiện tên kèm "(đã nghỉ)"; danh sách người đã nghỉ lỗi thì vẫn có tên người đang làm', async () => {
    const store = new FakeStore([pending()], [owned()]);
    const people = {
      people: async () => [{ userId: ME, displayName: 'Tôi' }],
      formerPeople: async () => [{ userId: OTHER, displayName: 'Người cũ', inactive: true as const }],
    };
    const list = await new CrmTaskService(store, scopes, new FakeProcedures(), people).myTasks(actor({ canApproveQuote: true }));
    expect(list.awaitingMe[0]).toMatchObject({ ownerName: 'Người cũ (đã nghỉ)', actorName: 'Người cũ (đã nghỉ)' });
    expect(list.mine[0]).toMatchObject({ ownerName: 'Tôi', actorName: 'Người cũ (đã nghỉ)' });
    const formerDown = { ...people, formerPeople: async () => Promise.reject(new Error('down')) };
    const partial = await new CrmTaskService(store, scopes, new FakeProcedures(), formerDown).myTasks(actor({ canApproveQuote: true }));
    expect(partial.mine[0]).toMatchObject({ ownerName: 'Tôi', actorName: null });
  });

  it('mới nhất trước, mỗi nhóm tối đa 200 dòng', async () => {
    const rows = Array.from({ length: 230 }, () => pending());
    const mine = Array.from({ length: 230 }, () => owned());
    const service = new CrmTaskService(new FakeStore(rows, mine), scopes, new FakeProcedures());
    const list = await service.myTasks(actor({ canApproveQuote: true }));
    expect(list.awaitingMe).toHaveLength(CRM_TASK_LIST_MAX);
    expect(list.mine).toHaveLength(CRM_TASK_LIST_MAX);
    const ats = list.awaitingMe.map((task) => task.at ?? '');
    expect([...ats].sort().reverse()).toEqual(ats);
    expect(list.awaitingMe[0].quoteId).toBe(rows[rows.length - 1].quoteId);
  });

  it('cờ trên màn báo giá và bộ lọc dùng cùng cách tính', async () => {
    const target = pending({ link: running('i-7') });
    const store = new FakeStore([target, pending()]);
    const service = new CrmTaskService(store, scopes, new FakeProcedures(new Set(['i-7'])));
    expect(await service.awaitingTarget(actor(), 'not-a-uuid')).toBeNull();
    expect(await service.awaitingQuoteIds(actor())).toEqual([target.quoteId]);
    expect(await service.awaitingQuoteIds(actor({ canApproveQuote: true }))).toHaveLength(2);
  });
});

describe('CrmTaskService: Đang chờ duyệt (theo dõi)', () => {
  describe('Việc của tôi: lần thu bị trả lại', () => {
  const receipt = (extra: Partial<ReceiptTaskRecord & { collector: string }> = {}): ReceiptTaskRecord & { collector: string } => ({
    collector: ME,
    receiptId: 'receipt-1',
    code: 'TT-0001',
    customerId: 'customer-1',
    customerName: 'Khách A',
    ownerUserId: OTHER,
    amount: 5_000_000,
    actorUserId: 'user-kt',
    actorName: 'Kế toán Lan',
    at: new Date(Date.UTC(2026, 10, 20)).toISOString(),
    reason: 'Sai số tài khoản',
    revision: 3,
    ...extra,
  });

  it('người thu thấy lần thu của mình bị trả lại, kèm lý do và người trả lại; người khác không thấy', async () => {
    const store = new FakeStore([], [owned({ at: new Date(Date.UTC(2026, 10, 1)).toISOString() })], [], [receipt(), receipt({ receiptId: 'receipt-2', collector: OTHER })]);
    const service = new CrmTaskService(store, scopes, new FakeProcedures());
    const list = await service.myTasks(actor());
    expect(list.mine.map((task) => task.kind)).toEqual(['RECEIPT_RETURNED', 'QUOTE_REJECTED']);
    expect(list.mine[0]).toMatchObject({
      kind: 'RECEIPT_RETURNED',
      subjectType: 'RECEIPT',
      subjectId: 'receipt-1',
      subjectCode: 'TT-0001',
      customerId: 'customer-1',
      amount: 5_000_000,
      actorUserId: 'user-kt',
      actorName: 'Kế toán Lan',
      reasons: ['Sai số tài khoản'],
      revision: 3,
      approval: null,
    });
    expect(list.awaitingMe).toEqual([]);
    expect(list.waiting).toEqual([]);
  });
});

class StepProcedures extends FakeProcedures {
    statusCalls: string[][] = [];
    async instanceStatuses(_tenantId: string, ids: readonly string[]) {
      this.statusCalls.push([...ids]);
      return ids.map((instanceId) => ({ instanceId, status: 'running', currentStepName: 'Trưởng nhóm duyệt', currentAssigneeName: 'Trần Văn B' }));
    }
  }

  it('người trình thấy việc mình trình đang chờ, kèm bước và người đang duyệt bên Quy trình', async () => {
    const own = pending({ submittedBy: ME, ownerUserId: ME, link: running('i-9') });
    const others = pending();
    const service = new CrmTaskService(new FakeStore([own, others]), scopes, new StepProcedures());
    const list = await service.myTasks(actor({ canWriteQuote: true }));
    expect(list.waiting.map((task) => task.quoteId)).toEqual([own.quoteId]);
    expect(list.waiting[0]).toMatchObject({
      kind: 'QUOTE_PENDING',
      waitingOn: 'Trưởng nhóm duyệt · Trần Văn B',
      approval: { mode: 'PROCEDURE', procedureInstanceId: 'i-9' },
    });
    expect(list.awaitingMe).toEqual([]);
  });

  it('tên bước đã gồm người duyệt thì không ghép lặp', async () => {
    const procedures = new StepProcedures();
    procedures.instanceStatuses = async (_tenantId: string, ids: readonly string[]) =>
      ids.map((instanceId) => ({ instanceId, status: 'running', currentStepName: 'Trưởng nhóm A duyệt', currentAssigneeName: 'Trưởng nhóm A' }));
    const list = await new CrmTaskService(new FakeStore([pending({ submittedBy: ME, link: running('i-3') })]), scopes, procedures).myTasks(actor());
    expect(list.waiting[0].waitingOn).toBe('Trưởng nhóm A duyệt');
  });

  it('quản trị bán hàng thấy mọi việc chờ duyệt; việc mình duyệt được không lặp lại ở nhóm này', async () => {
    const direct = pending();
    const viaProcedure = pending({ link: running('i-1') });
    const service = new CrmTaskService(new FakeStore([direct, viaProcedure]), scopes, new StepProcedures());
    const manager = await service.myTasks(actor({ canManage: true }));
    expect(manager.waiting.map((task) => task.quoteId).sort()).toEqual([direct.quoteId, viaProcedure.quoteId].sort());
    expect(manager.waiting.find((task) => task.quoteId === direct.quoteId)?.waitingOn).toBe('Người có quyền duyệt báo giá');
    const admin = await service.myTasks(actor({ isTenantAdmin: true }));
    expect(admin.awaitingMe.map((task) => task.quoteId)).toEqual([direct.quoteId]);
    expect(admin.waiting.map((task) => task.quoteId)).toEqual([viaProcedure.quoteId]);
  });

  it('người không liên quan, không quản trị: không thấy; Quy trình lỗi thì vẫn trả việc, để trống "đang chờ"', async () => {
    const service = new CrmTaskService(new FakeStore([pending({ link: running('i-1') })]), scopes, new StepProcedures());
    expect((await service.myTasks(actor())).waiting).toEqual([]);
    const failing = new StepProcedures();
    failing.instanceStatuses = async () => {
      throw new Error('down');
    };
    const list = await new CrmTaskService(new FakeStore([pending({ submittedBy: ME, link: running('i-2') })]), scopes, failing).myTasks(actor());
    expect(list.waiting).toHaveLength(1);
    expect(list.waiting[0].waitingOn).toBeNull();
  });
});

describe('CrmTaskService: vượt hạn mức, điều chỉnh công nợ, phương án thầu', () => {
  const credit = (extra: Partial<OtherPendingRecord> = {}) => other({ subject: 'ORDER_CREDIT', orderId: 'order-1', balance: 90, creditLimit: 100, ...extra });
  const adjustment = (extra: Partial<OtherPendingRecord> = {}) =>
    other({ subject: 'ADJUSTMENT', mode: null, revision: 3, direction: 'DECREASE', reasons: ['Trả hàng'], ...extra });
  const tender = (extra: Partial<OtherPendingRecord> = {}) =>
    other({ subject: 'TENDER_PLAN', mode: null, revision: 4, title: 'Gói thầu bơm', opportunityId: 'opp-1', reasons: [], ...extra });

  it('vượt hạn mức trực tiếp: cần quyền duyệt công nợ đơn bán, như CreditApprovalService.decide', async () => {
    const row = credit();
    const service = new CrmTaskService(new FakeStore([], [], [row]), scopes, new FakeProcedures());
    for (const viewer of [actor({ canApproveOrderCredit: true }), actor({ isTenantAdmin: true })]) {
      const list = await service.myTasks(viewer);
      expect(list.awaitingMe).toHaveLength(1);
    }
    expect((await service.myTasks(actor({ canReadAll: true }))).awaitingMe).toEqual([]);
    const manager = await service.myTasks(actor({ canApproveOrderCredit: true }));
    expect(manager.awaitingMe[0]).toMatchObject({
      kind: 'ORDER_CREDIT_APPROVAL',
      subjectType: 'ORDER_CREDIT',
      subjectId: row.subjectId,
      subjectCode: row.code,
      quoteId: '',
      versionNo: 0,
      amount: 5000,
      totalAmount: 5000,
      balance: 90,
      creditLimit: 100,
      orderId: 'order-1',
      reasons: ['Vượt hạn mức công nợ.'],
      approval: { subject: 'ORDER_CREDIT', mode: 'DIRECT', procedureInstanceId: null },
    });
    // Người duyệt báo giá nhưng không thấy toàn bộ dữ liệu: không duyệt được vượt hạn mức.
    expect((await service.myTasks(actor({ canApproveQuote: true }))).awaitingMe).toEqual([]);
  });

  it('vượt hạn mức qua Quy trình: chỉ khi Quy trình giao; chưa có phiên thì không ai duyệt tay, người lập thấy "Đang gửi sang Quy trình"', async () => {
    const assigned = credit({ mode: 'PROCEDURE', link: running('c-1') });
    const starting = credit({ mode: 'PROCEDURE', submittedBy: ME, link: { status: 'FAILED', instanceId: null, instanceCode: null } });
    const procedures = new FakeProcedures(new Set(['c-1']));
    const service = new CrmTaskService(new FakeStore([], [], [assigned, starting]), scopes, procedures);
    const viewer = await service.myTasks(actor());
    expect(viewer.awaitingMe.map((task) => [task.subjectId, task.approval?.mode, task.approval?.procedureInstanceId])).toEqual([
      [assigned.subjectId, 'PROCEDURE', 'c-1'],
    ]);
    expect(procedures.calls).toEqual([['c-1']]);
    const manager = await service.myTasks(actor({ canManage: true }));
    expect(manager.awaitingMe.map((task) => task.subjectId)).toEqual([assigned.subjectId]);
    expect(viewer.waiting).toEqual([
      expect.objectContaining({ kind: 'ORDER_CREDIT_PENDING', subjectId: starting.subjectId, waitingOn: 'Đang gửi sang Quy trình' }),
    ]);
  });

  it('điều chỉnh công nợ: quản lý bán hàng, không phải người lập (như ReceivableAdjustmentService.approve)', async () => {
    const theirs = adjustment();
    const own = adjustment({ submittedBy: ME });
    const service = new CrmTaskService(new FakeStore([], [], [theirs, own]), scopes, new FakeProcedures());
    const manager = await service.myTasks(actor({ canApproveReceivableAdjustment: true }));
    expect(manager.awaitingMe.map((task) => task.subjectId)).toEqual([theirs.subjectId]);
    expect(manager.awaitingMe[0]).toMatchObject({ kind: 'ADJUSTMENT_APPROVAL', revision: 3, adjustmentDirection: 'DECREASE', reasons: ['Trả hàng'] });
    // Điều chỉnh mình lập: theo dõi, chờ quản lý bán hàng khác.
    expect(manager.waiting).toEqual([expect.objectContaining({ kind: 'ADJUSTMENT_PENDING', subjectId: own.subjectId, waitingOn: 'Quản lý bán hàng' })]);
    expect((await service.myTasks(actor({ canWriteReceivable: true }))).awaitingMe).toEqual([]);
  });

  it('phương án thầu: crm.quote.approve, không tự duyệt; qua Quy trình theo liên kết của vòng hiện tại', async () => {
    const direct = tender();
    const own = tender({ submittedBy: ME, ownerUserId: ME });
    const viaProcedure = tender({ link: running('t-1') });
    const closedLink = tender({ link: { status: 'CLOSED', instanceId: 't-2', instanceCode: 'HS-t-2' } });
    const service = new CrmTaskService(new FakeStore([], [], [direct, own, viaProcedure, closedLink]), scopes, new StepProcedures());
    const approver = await service.myTasks(actor({ canApproveQuote: true }));
    expect(approver.awaitingMe.map((task) => task.subjectId).sort()).toEqual([direct.subjectId, closedLink.subjectId].sort());
    expect(approver.awaitingMe.find((task) => task.subjectId === direct.subjectId)).toMatchObject({
      kind: 'TENDER_PLAN_APPROVAL',
      subjectTitle: 'Gói thầu bơm',
      opportunityId: 'opp-1',
      revision: 4,
      approval: { subject: 'TENDER_PLAN', mode: 'DIRECT' },
    });
    // Phương án mình trình: đang chờ người khác; không có quyền và không liên quan: không thấy.
    expect(approver.waiting.map((task) => task.subjectId)).toEqual([own.subjectId]);
    expect(approver.waiting[0]).toMatchObject({ kind: 'TENDER_PLAN_PENDING', waitingOn: 'Người có quyền duyệt phương án chào thầu' });
    const admin = await service.myTasks(actor({ isTenantAdmin: true }));
    // Quản trị tenant có cờ canApproveQuote khi đăng nhập thật; ở đây chỉ isTenantAdmin nên chỉ theo dõi.
    expect(admin.awaitingMe).toEqual([]);
    expect(admin.waiting.find((task) => task.subjectId === viaProcedure.subjectId)?.waitingOn).toBe('Trưởng nhóm duyệt · Trần Văn B');
  });

  it('hợp đồng, đơn bán duyệt theo luồng: người được Quy trình giao thấy ở Chờ tôi duyệt; người trình theo dõi', async () => {
    const contract = other({ subject: 'CONTRACT', title: 'Hợp đồng cáp', code: 'HD1', mode: null, link: running('k-1') });
    const order = other({ subject: 'ORDER', orderId: 'o-1', mode: null, submittedBy: ME, link: running('o-9') });
    const creating = other({ subject: 'CONTRACT', mode: null, submittedBy: ME });
    const store = new FakeStore([], [], [contract, order, creating]);
    const list = await new CrmTaskService(store, scopes, new StepProcedures(new Set(['k-1']))).myTasks(actor());
    expect(list.awaitingMe).toEqual([
      expect.objectContaining({
        kind: 'CONTRACT_APPROVAL',
        subjectId: contract.subjectId,
        subjectTitle: 'Hợp đồng cáp',
        approval: { subject: 'CONTRACT', mode: 'PROCEDURE', procedureInstanceId: 'k-1', procedureInstanceCode: 'HS-k-1' },
      }),
    ]);
    expect(list.waiting.map((task) => [task.kind, task.waitingOn])).toEqual([
      ['CONTRACT_PENDING', 'Đang gửi sang Quy trình'],
      ['ORDER_PENDING', 'Trưởng nhóm duyệt · Trần Văn B'],
    ]);
    // Có mọi quyền duyệt trong Bán hàng cũng không duyệt trực tiếp được.
    const approver = await new CrmTaskService(store, scopes, new FakeProcedures()).myTasks(actor({ canApproveQuote: true, canManage: true }));
    expect(approver.awaitingMe).toEqual([]);
    expect(approver.waiting).toHaveLength(3);
  });

  it('gộp với báo giá: mới nhất trước, Quy trình hỏi một lần cho mọi loại', async () => {
    const quote = pending({ link: running('q-1') });
    const plan = tender({ link: running('t-9') });
    const procedures = new FakeProcedures(new Set(['q-1', 't-9']));
    const service = new CrmTaskService(new FakeStore([quote], [], [plan]), scopes, procedures);
    const list = await service.myTasks(actor());
    expect(procedures.calls).toEqual([['q-1', 't-9']]);
    expect(list.awaitingMe.map((task) => task.subjectType)).toEqual(['TENDER_PLAN', 'QUOTE']);
    expect(list.awaitingMe[1]).toMatchObject({ subjectId: quote.quoteId, subjectCode: quote.quoteCode, amount: 1000 });
  });
});

describe('Việc của tôi: lần thu bị trả lại', () => {
  const receipt = (extra: Partial<ReceiptTaskRecord & { collector: string }> = {}): ReceiptTaskRecord & { collector: string } => ({
    collector: ME,
    receiptId: 'receipt-1',
    code: 'TT-0001',
    customerId: 'customer-1',
    customerName: 'Khách A',
    ownerUserId: OTHER,
    amount: 5_000_000,
    actorUserId: 'user-kt',
    actorName: 'Kế toán Lan',
    at: new Date(Date.UTC(2026, 10, 20)).toISOString(),
    reason: 'Sai số tài khoản',
    revision: 3,
    ...extra,
  });

  it('người thu thấy lần thu của mình bị trả lại, kèm lý do và người trả lại; người khác không thấy', async () => {
    const store = new FakeStore([], [owned({ at: new Date(Date.UTC(2026, 10, 1)).toISOString() })], [], [receipt(), receipt({ receiptId: 'receipt-2', collector: OTHER })]);
    const service = new CrmTaskService(store, scopes, new FakeProcedures());
    const list = await service.myTasks(actor());
    expect(list.mine.map((task) => task.kind)).toEqual(['RECEIPT_RETURNED', 'QUOTE_REJECTED']);
    expect(list.mine[0]).toMatchObject({
      kind: 'RECEIPT_RETURNED',
      subjectType: 'RECEIPT',
      subjectId: 'receipt-1',
      subjectCode: 'TT-0001',
      customerId: 'customer-1',
      amount: 5_000_000,
      actorUserId: 'user-kt',
      actorName: 'Kế toán Lan',
      reasons: ['Sai số tài khoản'],
      revision: 3,
      approval: null,
    });
    expect(list.awaitingMe).toEqual([]);
    expect(list.waiting).toEqual([]);
  });
});

class StepProcedures extends FakeProcedures {
  async instanceStatuses(_tenantId: string, ids: readonly string[]) {
    return ids.map((instanceId) => ({ instanceId, status: 'running', currentStepName: 'Trưởng nhóm duyệt', currentAssigneeName: 'Trần Văn B' }));
  }
}
