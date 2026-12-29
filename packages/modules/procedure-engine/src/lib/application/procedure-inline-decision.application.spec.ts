import type {
  CreateProcedureDefinitionRequest,
  ProcedureDecisionRequest,
  ProcedureInstance,
  ProcedureRaciRole,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';

const TENANT = 'tenant-inline';

function person(userId: string, extra: Partial<ProcedureActor> = {}): ProcedureActor {
  return {
    tenantId: TENANT,
    userId,
    membershipId: userId,
    displayName: userId,
    canDesign: false,
    canPublish: false,
    canCreateInstances: true,
    isOverride: false,
    organizationUnitIds: [],
    positionIds: [],
    ...extra,
  };
}

const designer = person('designer', { canDesign: true, canPublish: true, isOverride: true });
const manager = person('ql');
const stranger = person('nguoi-ngoai');
const people = new Map([manager, stranger].map((item) => [item.userId, item]));

const assign = (role: ProcedureRaciRole, userId: string) => ({ role, subjectType: 'user' as const, subjectId: userId });

function definitionInput(code: string, role: ProcedureRaciRole, requiredNote = false): CreateProcedureDefinitionRequest {
  return {
    code,
    name: `Quy trình ${code}`,
    kind: 'process',
    category: 'technical',
    steps: [
      { key: 'DUYET', order: 1, name: 'Quản lý duyệt', assignments: [assign(role, manager.userId)] },
      { key: 'SAU', order: 2, name: 'Duyệt cuối', assignments: [assign('A', manager.userId)] },
    ],
    ...(requiredNote
      ? {
          attributes: [
            { id: '', code: 'y_kien', name: 'Ý kiến duyệt', type: 'text', required: true, entryStepKeys: ['DUYET', 'SAU'] },
          ],
        }
      : {}),
  };
}

async function setup(role: ProcedureRaciRole = 'A', requiredNote = false) {
  const store = new InMemoryProcedureStore();
  let id = 0;
  const application = new ProcedureEngineApplication(
    store,
    { now: () => new Date('2026-11-27T08:00:00.000Z') },
    { next: () => `id-${(id += 1).toString().padStart(5, '0')}` },
    undefined,
    undefined,
    undefined,
    { resolve: async (_tenant, userId) => people.get(userId) ?? null },
  );
  const definition = await application.publishDefinition(
    designer,
    (await application.createDefinition(designer, definitionInput('INLINE', role, requiredNote))).id,
  );
  const created = await application.createInstance(TENANT, {
    definitionId: definition.id,
    title: 'Duyệt báo giá',
    sourceType: 'crm_quote',
    sourceId: 'link-1',
    idempotencyKey: 'q-1',
    initiatedBy: 'seller',
  });
  const read = async () =>
    (await store.read(TENANT)).instances.find((item) => item.id === created.id) as ProcedureInstance;
  const first = await read();
  const source = { actorUserId: manager.userId, sourceType: 'crm_quote' as const, sourceId: 'link-1' };
  const decision = (extra: Partial<ProcedureDecisionRequest> = {}): ProcedureDecisionRequest => ({
    ...source,
    action: 'approve',
    expectedStepId: first.currentStepId as string,
    expectedRoleStage: role,
    idempotencyKey: 'click-1',
    ...extra,
  });
  const options = (extra: Partial<typeof source> = {}) =>
    application.getDecisionOptionsForService(TENANT, created.id, { ...source, ...extra });
  const decide = (extra: Partial<ProcedureDecisionRequest> = {}) =>
    application.applyDecisionForService(TENANT, created.id, decision(extra));
  return { application, created, first, read, options, decide };
}

describe('Duyệt tại phân hệ nguồn', () => {
  it('đúng người: thấy được nút, duyệt đi đúng đường xử lý và ghi nhật ký tên người đó', async () => {
    const { first, read, options, decide } = await setup();
    await expect(options()).resolves.toEqual({
      canApprove: true,
      canReject: true,
      stepId: first.currentStepId,
      roleStage: 'A',
      blocker: null,
    });
    const result = await decide({ comment: 'Đồng ý' });
    const after = await read();
    expect(result).toEqual({ status: 'running', currentStepId: after.currentStepId, currentRoleStage: 'A' });
    expect(after.currentStepId).not.toBe(first.currentStepId);
    expect(after.activity[0]).toMatchObject({ action: 'approve', actorId: 'ql', comment: 'Đồng ý' });
  });

  it('gọi lại cùng khoá không duyệt hai lần, dù hồ sơ đã sang bước khác', async () => {
    const { read, decide } = await setup();
    const once = await decide();
    const count = (await read()).activity.length;
    await expect(decide()).resolves.toEqual(once);
    expect((await read()).activity).toHaveLength(count);
  });

  it('không duyệt: bắt buộc lý do, hồ sơ kết thúc', async () => {
    const { decide, options } = await setup();
    await expect(decide({ action: 'reject', comment: '  ' })).rejects.toMatchObject({
      code: 'validation',
      message: 'Cần nhập lý do không duyệt.',
    });
    await expect(decide({ action: 'reject', comment: 'Giá thấp' })).resolves.toEqual({
      status: 'rejected',
      currentStepId: null,
      currentRoleStage: null,
    });
    await expect(options()).resolves.toMatchObject({ canApprove: false, canReject: false, blocker: 'Hồ sơ đã kết thúc.' });
  });

  it('sai người và người không xác định được: không có nút, không thao tác được', async () => {
    const { read, options, decide } = await setup();
    await expect(options({ actorUserId: stranger.userId })).resolves.toMatchObject({
      canApprove: false,
      canReject: false,
      blocker: 'Chưa tới lượt bạn xử lý bước hiện tại.',
    });
    await expect(decide({ actorUserId: stranger.userId })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(options({ actorUserId: 'da-khoa' })).resolves.toMatchObject({ canApprove: false, canReject: false });
    await expect(decide({ actorUserId: 'da-khoa' })).rejects.toMatchObject({ code: 'forbidden' });
    expect((await read()).activity.some((entry) => entry.actorId !== 'ql' && entry.action === 'approve')).toBe(false);
  });

  it('sai bước hoặc sai pha: 409, hồ sơ đứng yên', async () => {
    const { first, read, decide } = await setup();
    await expect(decide({ expectedStepId: 'buoc-khac' })).rejects.toMatchObject({ code: 'conflict' });
    await expect(decide({ expectedRoleStage: 'C' })).rejects.toMatchObject({ code: 'conflict' });
    expect((await read()).currentStepId).toBe(first.currentStepId);
  });

  it('pha thực hiện (R): không duyệt tại chỗ, không tự đổi thành hoàn tất', async () => {
    const { first, read, options, decide } = await setup('R');
    await expect(options()).resolves.toMatchObject({ canApprove: false, canReject: false, roleStage: 'R' });
    await expect(decide()).rejects.toMatchObject({ code: 'forbidden' });
    expect((await read()).currentStepId).toBe(first.currentStepId);
  });

  it('pha kiểm soát (C): duyệt được, không có từ chối', async () => {
    const { options, decide } = await setup('C');
    await expect(options()).resolves.toMatchObject({ canApprove: true, canReject: false, roleStage: 'C' });
    await expect(decide({ action: 'reject', comment: 'Không' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(decide()).resolves.toMatchObject({ status: 'running' });
  });

  it('sai nguồn: chứng từ khác, loại khác hay mã hồ sơ khác đều là không tìm thấy', async () => {
    const { application, options, decide } = await setup();
    await expect(options({ sourceId: 'link-2' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(decide({ sourceId: 'link-2' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(decide({ sourceType: 'hrm_request' as never })).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      application.getDecisionOptionsForService(TENANT, 'khong-co', {
        actorUserId: 'ql',
        sourceType: 'crm_quote',
        sourceId: 'link-1',
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('bước còn cần nhập: trả lý do, không duyệt; vẫn từ chối được', async () => {
    const { options, decide } = await setup('A', true);
    await expect(options()).resolves.toMatchObject({
      canApprove: false,
      canReject: true,
      blocker: expect.stringContaining('Cần nhập: Ý kiến duyệt'),
    });
    await expect(decide()).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('Cần nhập') });
    await expect(decide({ action: 'reject', comment: 'Thiếu thông tin' })).resolves.toMatchObject({ status: 'rejected' });
  });
});
