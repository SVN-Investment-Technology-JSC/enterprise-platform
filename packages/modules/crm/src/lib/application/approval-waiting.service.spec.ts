import { CRM_NO_CAPABILITIES, type ObjectApprovalInfo, type QuoteDetail } from '@enterprise-platform/contracts-crm';
import { CrmNotFoundError } from '../domain/crm.error.js';
import { ApprovalWaitingService } from './approval-waiting.service.js';
import type { CrmActor } from './crm-actor.js';
import type { ProcedureCurrentStep } from './quote-store.port.js';

const actor: CrmActor = { ...CRM_NO_CAPABILITIES, tenantId: 't1', userId: 'viewer', displayName: 'Người xem' };
const ORGANIZATION = {
  positions: [
    { id: 'p-head', reportsToPositionId: null },
    { id: 'p-staff', reportsToPositionId: 'p-head' },
  ],
  assignments: [
    { userId: 'head', positionId: 'p-head' },
    { userId: 'staff', positionId: 'p-staff' },
  ],
};

function setup(
  options: {
    quote?: { status?: string; submittedBy?: string | null; instanceId?: string | null };
    approval?: Partial<ObjectApprovalInfo> | null;
    step?: Partial<ProcedureCurrentStep> | Error;
    organization?: Error;
    actionable?: string[] | Error;
  } = {},
) {
  const { quote = {}, step = {} } = options;
  const detail = {
    version: { status: quote.status ?? 'PENDING', submittedBy: quote.submittedBy === undefined ? 'staff' : quote.submittedBy },
    procedure: quote.instanceId === undefined ? null : { instanceId: quote.instanceId },
  } as unknown as QuoteDetail;
  const view = async () => ({ approval: options.approval as ObjectApprovalInfo | null });
  return new ApprovalWaitingService(
    { get: async () => detail },
    { CONTRACT: { view }, ORDER: { view } },
    {
      actionableInstanceIds: async () => {
        if (options.actionable instanceof Error) throw options.actionable;
        return options.actionable ?? [];
      },
      instanceStatuses: async () => {
        if (step instanceof Error) throw step;
        return [{ instanceId: 'i1', status: 'running', currentStepName: 'Trưởng phòng duyệt', ...step }];
      },
    },
    {
      snapshot: async () => {
        if (options.organization) throw options.organization;
        return ORGANIZATION;
      },
    },
  );
}
const assignee = (subjectType: string, subjectId: string, label: string) => ({ subjectType, subjectId, label });

describe('ApprovalWaitingService', () => {
  it('hợp đồng: báo khi Quy trình giao chính người xem, kể cả không tra được tên; Quy trình lỗi thì coi như không', async () => {
    const approval = { status: 'PENDING' as const, instanceId: 'i1' };
    const step = { currentAssignees: [assignee('user', 'viewer', 'Người xem')] };
    expect((await setup({ approval, step, actionable: ['i1'] }).forObject(actor, 'CONTRACT', 'c1'))?.awaitingMe).toBe(true);
    expect(await setup({ approval, step: new Error('503'), actionable: ['i1'] }).forObject(actor, 'ORDER', 'o1')).toEqual({
      source: 'PROCEDURE',
      stepName: null,
      approvers: [],
      awaitingMe: true,
    });
    const failed = await setup({ approval, step, actionable: new Error('503') }).forObject(actor, 'CONTRACT', 'c1');
    expect(failed?.approvers).toHaveLength(1);
    expect(failed?.awaitingMe).toBeUndefined();
  });

  it('BE-23: bước giao người trả đúng người và tên bước', async () => {
    const service = setup({ quote: { instanceId: 'i1' }, step: { currentAssignees: [assignee('user', 'u9', 'Nguyễn A'), assignee('user', 'u9', 'Nguyễn A')] } });
    expect(await service.forQuote(actor, 'q1')).toEqual({
      source: 'PROCEDURE',
      stepName: 'Trưởng phòng duyệt',
      approvers: [{ userId: 'u9', label: 'Nguyễn A' }],
    });
  });

  it('BE-24: bước giao chức danh trả người đang giữ; không ai giữ, đơn vị, hoặc không đọc được tổ chức thì giữ nhãn', async () => {
    const step = { currentAssignees: [assignee('position', 'p-head', 'Trưởng phòng'), assignee('position', 'p-x', 'Giám đốc'), assignee('organization_unit', 'd1', 'Phòng KD')] };
    const approval = { status: 'PENDING' as const, instanceId: 'i1' };
    expect((await setup({ approval, step }).forObject(actor, 'CONTRACT', 'c1'))?.approvers).toEqual([
      { userId: 'head', label: null },
      { userId: null, label: 'Giám đốc' },
      { userId: null, label: 'Phòng KD' },
    ]);
    expect((await setup({ approval, step, organization: new Error('503') }).forObject(actor, 'ORDER', 'o1'))?.approvers[0]).toEqual({ userId: null, label: 'Trưởng phòng' });
  });

  it('BE-25: duyệt trực tiếp trả cấp trên gần nhất của người trình; không có thì rỗng', async () => {
    expect(await setup().forQuote(actor, 'q1')).toEqual({ source: 'DIRECT', stepName: null, approvers: [{ userId: 'head', label: null }] });
    expect(await setup({ quote: { submittedBy: 'head' } }).forQuote(actor, 'q1')).toBeNull();
    expect(await setup({ organization: new Error('503') }).forQuote(actor, 'q1')).toBeNull();
  });

  it('BE-26: Quy trình lỗi, hồ sơ chưa tạo hoặc đã xong thì rỗng; bản cũ thiếu currentAssignees thì dùng nhãn cũ', async () => {
    const quote = { instanceId: 'i1' };
    expect(await setup({ quote, step: new Error('hết giờ chờ') }).forQuote(actor, 'q1')).toBeNull();
    expect(await setup({ quote, step: { status: 'completed' } }).forQuote(actor, 'q1')).toBeNull();
    expect(await setup({ quote: { instanceId: null } }).forQuote(actor, 'q1')).toBeNull();
    expect((await setup({ quote, step: { currentAssigneeName: 'Trưởng phòng' } }).forQuote(actor, 'q1'))?.approvers).toEqual([{ userId: null, label: 'Trưởng phòng' }]);
  });

  it('không chờ duyệt thì rỗng; BE-27: lỗi không xem được đối tượng không bị nuốt', async () => {
    expect(await setup({ quote: { status: 'SENT' } }).forQuote(actor, 'q1')).toBeNull();
    expect(await setup({ approval: { status: 'APPROVED', instanceId: 'i1' } }).forObject(actor, 'CONTRACT', 'c1')).toBeNull();
    expect(await setup({ approval: null }).forObject(actor, 'CONTRACT', 'c1')).toBeNull();
    const hidden = new ApprovalWaitingService(
      { get: async () => Promise.reject(new CrmNotFoundError('Không tìm thấy báo giá.')) },
      {} as never,
      { actionableInstanceIds: async () => [] },
      { snapshot: async () => ORGANIZATION },
    );
    await expect(hidden.forQuote(actor, 'q1')).rejects.toMatchObject({ statusCode: 404 });
  });
});
