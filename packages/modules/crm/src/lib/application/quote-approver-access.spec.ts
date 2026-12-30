import { CRM_NO_CAPABILITIES, type QuoteDetail, type QuoteVersion } from '@enterprise-platform/contracts-crm';
import { CrmNotFoundError } from '../domain/crm.error.js';
import { BusinessPlanService } from './business-plan.service.js';
import type { CrmActor } from './crm-actor.js';
import type { CrmTaskStore, PendingApprovalRecord } from './crm-task-store.port.js';
import { CrmTaskService } from './crm-task.service.js';
import { CrmDataScopeService, type CrmDataScope } from './data-scope.js';
import type { ProcedureDecisionClient, QuoteProcedureApprovals } from './procedure-approval.port.js';
import { ProcedureApprovalService } from './procedure-approval.service.js';
import type { QuoteStore } from './quote-store.port.js';
import { QuoteService } from './quote.service.js';

const TENANT = 'tenant-1';
const APPROVER = '00000000-0000-4000-8000-00000000000a';
const STRANGER = '00000000-0000-4000-8000-00000000000b';
const SALES = '00000000-0000-4000-8000-00000000000c';
const QUOTE_A = '10000000-0000-4000-8000-000000000001';
const QUOTE_B = '10000000-0000-4000-8000-000000000002';
const INSTANCE_A = '20000000-0000-4000-8000-000000000001';
const INSTANCE_B = '20000000-0000-4000-8000-000000000002';
const MATERIAL = '30000000-0000-4000-8000-000000000001';

/** Người duyệt có đủ quyền ghi: vẫn không được ghi vì báo giá ngoài phạm vi dữ liệu. */
const actor = (userId: string, extra: Partial<CrmActor> = {}): CrmActor => ({
  ...CRM_NO_CAPABILITIES,
  tenantId: TENANT,
  userId,
  displayName: 'Người duyệt',
  canWriteQuote: true,
  canDeleteQuote: true,
  canApproveQuote: true,
  ...extra,
});

const version = (versionNo: number): QuoteVersion =>
  ({
    id: `version-${versionNo}`,
    versionNo,
    status: versionNo === 2 ? 'PENDING' : 'SUPERSEDED',
    revision: 1,
    submittedBy: SALES,
    lines: [],
    approvalReasons: [{ code: 'MARGIN_BELOW_MIN', message: 'Biên 3% dưới mức tối thiểu.' }],
    totals: { netAmount: 100, vatAmount: 10, totalAmount: 110, estCost: 90, profit: 10, marginPercent: 10 },
  }) as unknown as QuoteVersion;

/** Hai báo giá chờ duyệt của cùng một Sales; `assigned` là hồ sơ Quy trình giao cho từng người. */
function setup() {
  const state = {
    pending: new Set([QUOTE_A, QUOTE_B]),
    assigned: new Map<string, string[]>([[APPROVER, [INSTANCE_A]]]),
    down: false,
  };
  const instanceOf = (quoteId: string) => (quoteId === QUOTE_A ? INSTANCE_A : INSTANCE_B);
  const visible = (scope: CrmDataScope) => scope.kind === 'all' || scope.userIds.includes(SALES);
  const detail = (id: string, versionNo = 2): QuoteDetail =>
    ({
      id,
      code: 'BG1',
      ownerUserId: SALES,
      currentVersion: 2,
      version: { ...version(versionNo), status: state.pending.has(id) ? version(versionNo).status : 'APPROVED' },
      versions: [],
      history: [],
      procedure: { id: 'link', status: 'RUNNING', instanceId: instanceOf(id), instanceCode: 'HS-1' },
    }) as unknown as QuoteDetail;

  const quotes = {
    getQuote: jest.fn(async (_tenant: string, scope: CrmDataScope, id: string, versionNo?: number) =>
      visible(scope) && (versionNo ?? 2) <= 2 ? detail(id, versionNo) : undefined,
    ),
    listQuotes: jest.fn(async (_tenant: string, scope: CrmDataScope, filter: { ids?: readonly string[] }) => ({
      items: visible(scope) ? [QUOTE_A, QUOTE_B].filter((id) => !filter.ids || filter.ids.includes(id)).map((id) => detail(id)) : [],
      nextCursor: null,
    })),
    loadForEdit: jest.fn(async (_tenant: string, scope: CrmDataScope) => (visible(scope) ? ({} as never) : undefined)),
    reviews: jest.fn(async () => []),
    addReview: jest.fn(),
    saveVersion: jest.fn(),
    submit: jest.fn(),
    transition: jest.fn(),
    reopen: jest.fn(),
    prepareDelete: jest.fn(),
    deleteQuote: jest.fn(),
    priceHistory: jest.fn(),
  };

  const records = (): PendingApprovalRecord[] =>
    [QUOTE_A, QUOTE_B]
      .filter((id) => state.pending.has(id))
      .map((quoteId) => ({
        subject: 'QUOTE',
        quoteId,
        quoteCode: 'BG1',
        quoteName: null,
        versionNo: 2,
        customerId: 'customer-1',
        customerName: 'Khách A',
        ownerUserId: SALES,
        submittedBy: SALES,
        submittedAt: null,
        totalAmount: 110,
        marginPercent: 10,
        reasons: ['Biên 3% dưới mức tối thiểu.', 'Chiết khấu vượt hạn mức.'],
        reasonCodes: ['MARGIN_BELOW_MIN', 'DISCOUNT_OVER_LIMIT'],
        link: { status: 'RUNNING', instanceId: instanceOf(quoteId), instanceCode: 'HS-1' },
      }));
  const tasks = {
    pendingApprovals: jest.fn(async (_tenant: string, scope: CrmDataScope, options: { quoteIds?: readonly string[] }) =>
      visible(scope) ? records().filter((record) => !options.quoteIds || options.quoteIds.includes(record.quoteId)) : [],
    ),
    otherPendingApprovals: async () => [],
    ownerTasks: async () => [],
    returnedReceipts: async () => [],
  } satisfies CrmTaskStore;

  const procedures = {
    actionableInstanceIds: jest.fn(async (_tenant: string, userId: string, ids: readonly string[]) => {
      if (state.down) throw new Error('Quy trình đang không khả dụng.');
      return ids.filter((id) => state.assigned.get(userId)?.includes(id));
    }),
  };

  const scopes = new CrmDataScopeService({ snapshot: async () => ({ positions: [], assignments: [] }) });
  const taskService = new CrmTaskService(tasks, scopes, procedures);
  const service = new QuoteService(
    quotes as unknown as QuoteStore,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    scopes,
    {} as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    taskService,
  );

  const approvals = {
    find: async (_tenant: string, instanceId: string) => {
      const quoteId = instanceId === INSTANCE_A ? QUOTE_A : QUOTE_B;
      return {
        linkId: 'link',
        linkStatus: 'RUNNING',
        quoteId,
        versionNo: 2,
        currentVersion: 2,
        versionStatus: state.pending.has(quoteId) ? 'PENDING' : 'APPROVED',
        submittedBy: SALES,
      };
    },
    apply: async () => undefined,
  } satisfies QuoteProcedureApprovals;
  const decisions = {
    decisionOptions: jest.fn(async () => ({ canApprove: true, canReject: true, stepId: 'step', roleStage: 'A' as const, blocker: null })),
    decide: jest.fn(async () => ({ status: 'completed' as const, currentStepId: null, currentRoleStage: null })),
  } satisfies ProcedureDecisionClient;
  const inline = new ProcedureApprovalService(approvals, quotes as unknown as QuoteStore, scopes, decisions, undefined, taskService);

  const plans = new BusinessPlanService({} as never, quotes as unknown as QuoteStore, scopes);

  return { state, quotes, service, tasks: taskService, inline, decisions, plans };
}

const input = { action: 'approve' as const, expectedStepId: 'step', expectedRoleStage: 'A' as const, idempotencyKey: 'key' };

describe('Người đang đến lượt duyệt đọc được đúng báo giá ngoài phạm vi', () => {
  it('được giao: đọc (chỉ xem), thấy ở Cần tôi duyệt và Việc cần xử lý, duyệt tại chỗ', async () => {
    const { service, tasks, inline, decisions } = setup();
    const me = actor(APPROVER);

    const shown = await service.view(me, QUOTE_A);
    expect(shown).toMatchObject({ readOnly: true, approverOnly: true });
    expect(shown.awaitingMyApproval).toMatchObject({ subject: 'QUOTE', mode: 'PROCEDURE', procedureInstanceId: INSTANCE_A });
    await expect(service.view(me, QUOTE_A, 1)).resolves.toMatchObject({ approverOnly: true });
    await expect(service.compare(me, QUOTE_A, 1, 2)).resolves.toMatchObject({ quoteId: QUOTE_A });
    await expect(service.getForReview(me, QUOTE_A)).resolves.toMatchObject({ id: QUOTE_A });

    const list = await service.list(me, { awaitingMyApproval: 'true' as never });
    expect(list.items.map((item) => item.id)).toEqual([QUOTE_A]);
    // Danh sách thường vẫn theo phạm vi.
    expect((await service.list(me, {})).items).toEqual([]);

    const mine = await tasks.myTasks(me);
    expect(mine.awaitingMe.map((task) => task.quoteId)).toEqual([QUOTE_A]);
    expect(mine.waiting).toEqual([]);

    await expect(inline.options(me, INSTANCE_A)).resolves.toMatchObject({ canApprove: true });
    await inline.decide(me, INSTANCE_A, input);
    expect(decisions.decide).toHaveBeenCalledTimes(1);
  });

  it('giá vốn, biên che theo quyền của người duyệt', async () => {
    const { service, tasks } = setup();
    // Người chỉ được giao bước: không có `crm.quote.approve` (quyền này kéo theo xem giá vốn).
    const plain = actor(APPROVER, { canApproveQuote: false });

    const hidden = await service.view(plain, QUOTE_A);
    expect(hidden.version.costHidden).toBe(true);
    expect(hidden.version.totals).toMatchObject({ estCost: 0, profit: 0, marginPercent: null });
    expect(hidden.version.approvalReasons[0].message).not.toContain('3%');
    const [task] = (await tasks.myTasks(plain)).awaitingMe;
    expect(task.marginPercent).toBeNull();
    expect(task.reasons[0]).not.toContain('3%');
    expect(task.reasons[1]).toBe('Chiết khấu vượt hạn mức.');

    const costReader = actor(APPROVER, { canApproveQuote: false, canViewQuoteCost: true });
    expect((await service.view(costReader, QUOTE_A)).version.totals.marginPercent).toBe(10);
    expect((await tasks.myTasks(costReader)).awaitingMe[0].reasons[0]).toContain('3%');
  });

  it('người trong phạm vi không có quyền giá vốn cũng bị che ở Cần tôi duyệt và Đang chờ duyệt', async () => {
    const { tasks } = setup();
    // Người được giao bước, thấy mọi báo giá nhưng không có quyền giá vốn.
    const assignee = actor(APPROVER, { canApproveQuote: false, canReadAll: true });
    const [mine] = (await tasks.myTasks(assignee)).awaitingMe;
    expect(mine.reasons[0]).not.toContain('3%');
    expect(mine.reasons[1]).toBe('Chiết khấu vượt hạn mức.');

    const submitter = actor(SALES, { canApproveQuote: false });
    const { waiting } = await tasks.myTasks(submitter);
    expect(waiting).toHaveLength(2);
    for (const task of waiting) {
      expect(task.reasons[0]).not.toContain('3%');
      expect(task.reasons[1]).toBe('Chiết khấu vượt hạn mức.');
    }

    const costReader = actor(SALES, { canApproveQuote: false, canViewQuoteCost: true });
    expect((await tasks.myTasks(costReader)).waiting[0].reasons[0]).toContain('3%');
  });

  it.each([
    { name: 'không được giao', userId: STRANGER, quoteId: QUOTE_A, instanceId: INSTANCE_A },
    { name: 'báo giá khác', userId: APPROVER, quoteId: QUOTE_B, instanceId: INSTANCE_B },
  ])('$name: không đọc, không liệt kê, không duyệt', async ({ userId, quoteId, instanceId }) => {
    const { service, inline, decisions } = setup();
    const me = actor(userId);
    await expect(service.view(me, quoteId)).rejects.toBeInstanceOf(CrmNotFoundError);
    await expect(service.getForReview(me, quoteId)).rejects.toBeInstanceOf(CrmNotFoundError);
    await expect(service.compare(me, quoteId, 1, 2)).rejects.toBeInstanceOf(CrmNotFoundError);
    expect((await service.list(me, { awaitingMyApproval: 'true' as never })).items.map((item) => item.id)).not.toContain(quoteId);
    await expect(inline.options(me, instanceId)).rejects.toBeInstanceOf(CrmNotFoundError);
    await expect(inline.decide(me, instanceId, input)).rejects.toBeInstanceOf(CrmNotFoundError);
    expect(decisions.decide).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'hồ sơ sang bước của người khác', change: (state: ReturnType<typeof setup>['state']) => state.assigned.clear() },
    { name: 'báo giá đã duyệt xong', change: (state: ReturnType<typeof setup>['state']) => state.pending.delete(QUOTE_A) },
    { name: 'Quy trình không gọi được', change: (state: ReturnType<typeof setup>['state']) => (state.down = true) },
  ])('$name: hết quyền đọc và duyệt', async ({ change }) => {
    const { state, service, tasks, inline, decisions } = setup();
    const me = actor(APPROVER);
    change(state);
    await expect(service.view(me, QUOTE_A)).rejects.toBeInstanceOf(CrmNotFoundError);
    await expect(service.view(me, QUOTE_A, 1)).rejects.toBeInstanceOf(CrmNotFoundError);
    expect((await service.list(me, { awaitingMyApproval: 'true' as never })).items).toEqual([]);
    expect((await tasks.myTasks(me)).awaitingMe).toEqual([]);
    await expect(inline.decide(me, INSTANCE_A, input)).rejects.toBeInstanceOf(CrmNotFoundError);
    expect(decisions.decide).not.toHaveBeenCalled();
  });

  it('mọi lệnh ghi và trao đổi nội bộ vẫn theo phạm vi', async () => {
    const { service, quotes, plans } = setup();
    const me = actor(APPROVER);
    const body = { revision: 1 };
    const attempts: (() => Promise<unknown>)[] = [
      () => service.updateVersion(me, QUOTE_A, 2, body),
      () => service.addLine(me, QUOTE_A, 2, { ...body, materialId: MATERIAL, quantity: 1 }),
      () => service.addLines(me, QUOTE_A, 2, { ...body, lines: [{ materialId: MATERIAL, quantity: 1 }] } as never),
      () => service.updateLine(me, QUOTE_A, 2, 'line', body as never),
      () => service.removeLine(me, QUOTE_A, 2, 'line', 1),
      () => service.recalculate(me, QUOTE_A, 2, body),
      () => service.revise(me, QUOTE_A, 2, body),
      () => service.changes(me, QUOTE_A, 2, body as never),
      () => service.submit(me, QUOTE_A, 2, body),
      () => service.approve(me, QUOTE_A, 2, body),
      () => service.reject(me, QUOTE_A, 2, { ...body, reason: 'x' }),
      () => service.send(me, QUOTE_A, 2, body),
      () => service.accept(me, QUOTE_A, 2, body),
      () => service.decline(me, QUOTE_A, 2, { ...body, reason: 'x' }),
      () => service.reopen(me, QUOTE_A, 2, { ...body, reason: 'x' }),
      () => service.remove(me, QUOTE_A),
      () => service.reviews(me, QUOTE_A),
      () => service.addReview(me, QUOTE_A, 2, body as never),
      () => service.priceHistory(me, QUOTE_A, 2, MATERIAL),
      () => service.get(me, QUOTE_A),
      () => plans.save(me, QUOTE_A, 2, { lines: [] } as never),
      () => plans.submit(me, QUOTE_A, 2, { version: 1 } as never),
      () => plans.approve(me, QUOTE_A, 2, { version: 1 } as never),
      () => plans.reject(me, QUOTE_A, 2, { version: 1, reason: 'x' } as never),
    ];
    for (const attempt of attempts) await expect(attempt()).rejects.toBeInstanceOf(CrmNotFoundError);
    for (const write of ['addReview', 'saveVersion', 'submit', 'transition', 'reopen', 'prepareDelete', 'deleteQuote', 'priceHistory'] as const) {
      expect(quotes[write]).not.toHaveBeenCalled();
    }
  });
});
