import { CrmConflictError, CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import type { CrmActor } from './crm-actor.js';
import type { ProcedureDecisionClient, QuoteApprovalTarget, QuoteProcedureApprovals } from './procedure-approval.port.js';
import { ProcedureApprovalService } from './procedure-approval.service.js';

const INSTANCE = '11111111-1111-4111-8111-111111111111';
const actor = { tenantId: 't1', userId: 'approver', canApproveQuote: false } as CrmActor;
const pending: QuoteApprovalTarget = {
  linkId: 'link-1',
  linkStatus: 'RUNNING',
  quoteId: 'quote-1',
  versionNo: 2,
  currentVersion: 2,
  versionStatus: 'PENDING',
  submittedBy: 'sales',
};
const input = { action: 'approve' as const, expectedStepId: 'step-1', expectedRoleStage: 'A' as const, idempotencyKey: 'key-1' };

function setup(target: QuoteApprovalTarget | undefined = pending, visible = true) {
  const approvals = { find: jest.fn(async (): Promise<QuoteApprovalTarget | undefined> => target), apply: jest.fn(async () => undefined) } satisfies QuoteProcedureApprovals;
  const quotes = { getQuote: jest.fn(async () => (visible ? ({ id: 'quote-1' } as never) : undefined)) };
  const scopes = { access: jest.fn(async () => ({ read: 'READ_SCOPE', write: 'WRITE_SCOPE' }) as never) };
  const procedures = {
    decisionOptions: jest.fn(async () => ({ canApprove: true, canReject: true, stepId: 'step-1', roleStage: 'A' as const, blocker: null })),
    decide: jest.fn(async () => ({ status: 'completed' as const, currentStepId: null, currentRoleStage: null })),
  } satisfies ProcedureDecisionClient;
  const warn = jest.fn();
  const service = new ProcedureApprovalService(approvals, quotes, scopes, procedures, warn);
  return { service, approvals, quotes, procedures, warn };
}

describe('Duyệt tại chỗ báo giá đang chạy ở Quy trình', () => {
  it('người duyệt lấy từ phiên, chứng từ nguồn lấy từ liên kết; không đòi crm.quote.approve', async () => {
    const { service, quotes, procedures } = setup();
    await expect(service.options(actor, INSTANCE)).resolves.toMatchObject({ canApprove: true });
    expect(quotes.getQuote).toHaveBeenCalledWith('t1', 'READ_SCOPE', 'quote-1', 2);
    await service.decide(actor, INSTANCE, { ...input, actorUserId: 'someone-else', sourceId: 'other' } as never);
    expect(procedures.decide).toHaveBeenCalledWith('t1', INSTANCE, {
      ...input,
      actorUserId: 'approver',
      sourceType: 'crm_quote',
      sourceId: 'link-1',
    });
  });

  it('hồ sơ kết thúc thì áp ngay đúng liên kết đó; còn bước sau thì chưa áp', async () => {
    const { service, approvals, procedures } = setup();
    await service.decide(actor, INSTANCE, { ...input, action: 'reject', comment: ' Giá thấp ' });
    expect(approvals.apply).not.toHaveBeenCalledWith('t1', expect.objectContaining({ comment: ' Giá thấp ' }));
    expect(approvals.apply).toHaveBeenCalledWith('t1', {
      instanceId: INSTANCE,
      linkId: 'link-1',
      status: 'completed',
      actorId: 'approver',
      comment: 'Giá thấp',
    });
    approvals.apply.mockClear();
    procedures.decide.mockResolvedValueOnce({ status: 'running', currentStepId: 'step-2', currentRoleStage: 'A' } as never);
    await service.decide(actor, INSTANCE, input);
    expect(approvals.apply).not.toHaveBeenCalled();
  });

  it('áp vào báo giá lỗi vẫn trả kết quả của Quy trình và ghi cảnh báo', async () => {
    const { service, approvals, warn } = setup();
    approvals.apply.mockRejectedValueOnce(new Error('db'));
    await expect(service.decide(actor, INSTANCE, input)).resolves.toMatchObject({ status: 'completed' });
    expect(warn).toHaveBeenCalledTimes(1);
  });


  it('người gửi phiên bản không tự quyết', async () => {
    const { service, procedures } = setup({ ...pending, submittedBy: 'approver' });
    await expect(service.options(actor, INSTANCE)).resolves.toMatchObject({
      canApprove: false,
      canReject: false,
      blocker: 'Không được tự duyệt báo giá do mình gửi.',
    });
    await expect(service.decide(actor, INSTANCE, input)).rejects.toBeInstanceOf(CrmForbiddenError);
    expect(procedures.decisionOptions).not.toHaveBeenCalled();
    expect(procedures.decide).not.toHaveBeenCalled();
  });

  it('ngoài phạm vi xem, không có liên kết hoặc mã hồ sơ sai thì 404 và không gọi Quy trình', async () => {
    const hidden = setup(pending, false);
    await expect(hidden.service.options(actor, INSTANCE)).rejects.toBeInstanceOf(CrmNotFoundError);
    await expect(hidden.service.decide(actor, INSTANCE, input)).rejects.toBeInstanceOf(CrmNotFoundError);
    const none = setup();
    none.approvals.find.mockResolvedValue(undefined);
    await expect(none.service.decide(actor, INSTANCE, input)).rejects.toBeInstanceOf(CrmNotFoundError);
    await expect(none.service.decide(actor, 'abc', input)).rejects.toBeInstanceOf(CrmNotFoundError);
    expect(hidden.procedures.decide).not.toHaveBeenCalled();
    expect(none.procedures.decide).not.toHaveBeenCalled();
  });

  it.each([
    { versionStatus: 'APPROVED' },
    { currentVersion: 3 },
    { linkStatus: 'CLOSED' },
    { linkStatus: 'APPLIED' },
  ])('báo giá không còn chờ duyệt (%o) thì 409', async (change) => {
    const { service, procedures } = setup({ ...pending, ...change });
    await expect(service.decide(actor, INSTANCE, input)).rejects.toBeInstanceOf(CrmConflictError);
    expect(procedures.decide).not.toHaveBeenCalled();
  });

  it.each([
    { action: 'return' },
    { action: 'reject', comment: '  ' },
    { expectedStepId: '' },
    { idempotencyKey: undefined },
    { comment: 'a'.repeat(2001) },
  ])('dữ liệu gửi sai (%#) thì 400', async (change) => {
    const { service, procedures } = setup();
    await expect(service.decide(actor, INSTANCE, { ...input, ...change } as never)).rejects.toBeInstanceOf(CrmValidationError);
    expect(procedures.decide).not.toHaveBeenCalled();
  });
});
