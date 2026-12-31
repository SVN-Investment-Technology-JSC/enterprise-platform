import { CRM_NO_CAPABILITIES, type QuoteDetail } from '@enterprise-platform/contracts-crm';
import { CrmNotFoundError } from '../domain/crm.error.js';
import { ApprovalProgressService } from './approval-progress.service.js';
import { ApprovalWaitingService } from './approval-waiting.service.js';
import type { PlanApprovalState } from './business-plan.service.js';
import type { CrmActor } from './crm-actor.js';

const actor: CrmActor = { ...CRM_NO_CAPABILITIES, tenantId: 't1', userId: 'viewer', displayName: 'Người xem' };
const quotes = { get: async () => ({ version: { versionNo: 2, status: 'DRAFT' }, procedure: null }) as unknown as QuoteDetail };
const state = (change: Partial<PlanApprovalState> = {}): PlanApprovalState => ({
  status: 'PENDING',
  via: 'STANDALONE',
  submittedBy: 'staff',
  link: null,
  ...change,
});
const link = (instanceId: string | null, status = 'RUNNING') => ({ id: 'l1', status, instanceId, instanceCode: null });

const organization = {
  positions: [
    { id: 'p-head', reportsToPositionId: null },
    { id: 'p-staff', reportsToPositionId: 'p-head' },
  ],
  assignments: [
    { userId: 'head', positionId: 'p-head' },
    { userId: 'staff', positionId: 'p-staff' },
  ],
};

const waiting = (current: PlanApprovalState | null, viewer: Partial<CrmActor> = {}, source = quotes) =>
  new ApprovalWaitingService(
    source,
    {} as never,
    {
      actionableInstanceIds: async () => ['i1'],
      instanceStatuses: async () => [{ instanceId: 'i1', status: 'running', currentStepName: 'Kế toán', currentAssigneeName: 'Kế toán trưởng' }],
    },
    { snapshot: async () => organization },
    { approvalState: async () => current },
  ).forBusinessPlan({ ...actor, ...viewer }, 'q1', 2);

describe('đang chờ ai duyệt phương án kinh doanh', () => {
  it('chưa lập hoặc không chờ duyệt: rỗng', async () => {
    await expect(waiting(null)).resolves.toBeNull();
    await expect(waiting(state({ status: 'DRAFT' }))).resolves.toBeNull();
  });

  it('qua Quy trình: bước hiện tại và cờ chính người xem được giao', async () => {
    await expect(waiting(state({ link: link('i1') }))).resolves.toMatchObject({ source: 'PROCEDURE', stepName: 'Kế toán', awaitingMe: true });
    await expect(waiting(state({ link: link(null, 'START_PENDING') }))).resolves.toBeNull();
  });

  it('trực tiếp (kể cả khi Quy trình không tạo được phiên): cấp trên của người trình; người trình không được tính', async () => {
    await expect(waiting(state())).resolves.toEqual({ source: 'DIRECT', stepName: null, approvers: [{ userId: 'head', label: null }] });
    await expect(waiting(state({ link: link(null, 'FAILED') }), { canApproveQuote: true })).resolves.toMatchObject({ source: 'DIRECT', awaitingMe: true });
    expect(await waiting(state(), { canApproveQuote: true, userId: 'staff' })).not.toHaveProperty('awaitingMe');
  });

  it('không xem được báo giá thì không xem được', async () => {
    const hidden = { get: async (): Promise<QuoteDetail> => Promise.reject(new CrmNotFoundError('Không tìm thấy báo giá.')) };
    await expect(waiting(state(), {}, hidden)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('tiến trình duyệt phương án kinh doanh', () => {
  const progress = (current: PlanApprovalState | null) => {
    const stepOverview = jest.fn(async () => undefined);
    const service = new ApprovalProgressService(quotes, { stepOverview } as never, {} as never, undefined, {
      approvalState: async () => current,
    });
    return service.forBusinessPlan(actor, 'q1', 2).then((result) => ({ result, stepOverview }));
  };

  it('chỉ hỏi Quy trình cho vòng trình riêng còn hiệu lực', async () => {
    expect((await progress(state({ link: link('i1') }))).stepOverview).toHaveBeenCalledWith('t1', 'i1');
    for (const current of [null, state({ status: 'DRAFT', link: link('i1') }), state({ via: 'QUOTE', link: link('i1') }), state()]) {
      expect((await progress(current)).stepOverview).not.toHaveBeenCalled();
    }
  });
});
