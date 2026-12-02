import { PROCEDURE_SYSTEM_ACTOR_ID, type ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { evaluateProcedureAttachmentDelete, type ProcedureActor } from './procedure-authorization.js';

const actor = (userId: string, patch: Partial<ProcedureActor> = {}): ProcedureActor => ({
  tenantId: 'tenant',
  userId,
  membershipId: userId,
  displayName: userId,
  canDesign: false,
  canPublish: false,
  canCreateInstances: true,
  isOverride: false,
  organizationUnitIds: [],
  positionIds: [],
  ...patch,
});

/** Bước 1 (đang chạy, pha R: `worker`), bước 2 (vai A: `approver`); người khởi tạo là `starter`. */
function instance(patch: Partial<ProcedureInstance> = {}): ProcedureInstance {
  return {
    id: 'inst',
    code: 'PR-1',
    title: 'Hồ sơ',
    definitionId: 'def',
    definitionCode: 'D',
    definitionName: 'Quy trình',
    definitionVersion: 1,
    status: 'running',
    currentStepId: 's1',
    initiatedBy: 'starter',
    startedAt: '2026-12-01T00:00:00.000Z',
    activity: [],
    steps: [
      {
        id: 's1',
        definitionStepId: 'd1',
        key: 'K1',
        order: 1,
        name: 'Thực hiện',
        status: 'active',
        currentRoleStage: 'R',
        assignments: [{ id: 'a1', role: 'R', subjectType: 'user', subjectId: 'worker' }],
      },
      {
        id: 's2',
        definitionStepId: 'd2',
        key: 'K2',
        order: 2,
        name: 'Duyệt',
        status: 'pending',
        currentRoleStage: null,
        assignments: [
          { id: 'a2', role: 'A', subjectType: 'user', subjectId: 'approver' },
          { id: 'a3', role: 'I', subjectType: 'user', subjectId: 'viewer' },
        ],
      },
    ],
    ...patch,
  } as unknown as ProcedureInstance;
}

const file = (uploadedBy: string, subtaskId?: string) => ({ uploadedBy, subtaskId });
const allowed = (inst: ProcedureInstance, who: ProcedureActor, f = file('someone')) =>
  evaluateProcedureAttachmentDelete(inst, who, f).allowed;

describe('evaluateProcedureAttachmentDelete', () => {
  it('người tải tệp xoá được tệp của chính mình khi hồ sơ đang chạy', () => {
    // `viewer` chỉ có vai I nhưng đã tải tệp (bổ sung trước khi đổi phân công): vẫn xoá được tệp của mình.
    expect(allowed(instance(), actor('viewer'), file('viewer'))).toBe(true);
    expect(allowed(instance(), actor('viewer'), file('worker'))).toBe(false);
  });

  it('người khởi tạo, người tạo hộ, người giữ vai A và người đang xử lý bước hiện tại xoá được tệp của người khác', () => {
    expect(allowed(instance(), actor('starter'))).toBe(true);
    expect(allowed(instance({ createdOnBehalfBy: { userId: 'proxy', displayName: 'Hộ' } } as never), actor('proxy'))).toBe(true);
    expect(allowed(instance(), actor('approver'))).toBe(true);
    expect(allowed(instance(), actor('worker'))).toBe(true);
  });

  it('người không liên quan, người chỉ xem (vai I) và người của bước chưa tới lượt (không phải vai A) bị từ chối', () => {
    const inst = instance();
    inst.steps[1].assignments.push({ id: 'a4', role: 'R', subjectType: 'user', subjectId: 'later' } as never);
    for (const who of ['stranger', 'viewer', 'later']) {
      const verdict = evaluateProcedureAttachmentDelete(inst, actor(who), file('someone'));
      expect(verdict).toMatchObject({ allowed: false, code: 'forbidden' });
    }
  });

  it('hồ sơ đã hoàn thành, huỷ, từ chối hay huỷ hiệu lực: chỉ quản trị (override) xoá được', () => {
    for (const status of ['completed', 'cancelled', 'rejected', 'reversed'] as const) {
      const inst = instance({ status });
      for (const who of ['starter', 'approver', 'worker', 'uploader']) {
        expect(evaluateProcedureAttachmentDelete(inst, actor(who), file('uploader'))).toMatchObject({
          allowed: false,
          code: 'forbidden',
        });
      }
      expect(allowed(inst, actor('admin', { isOverride: true }))).toBe(true);
    }
  });

  it('tệp hệ thống sinh ra và bằng chứng của đầu việc đã xong: chỉ quản trị xoá được', () => {
    const inst = instance({
      subtasks: [
        { id: 'done', status: 'completed', instanceId: 'inst', title: 'Xong' },
        { id: 'open', status: 'in_progress', instanceId: 'inst', title: 'Đang làm' },
      ],
    } as never);
    const admin = actor('admin', { isOverride: true });

    expect(evaluateProcedureAttachmentDelete(inst, actor('starter'), file(PROCEDURE_SYSTEM_ACTOR_ID))).toMatchObject({
      allowed: false,
    });
    expect(allowed(inst, admin, file(PROCEDURE_SYSTEM_ACTOR_ID))).toBe(true);

    expect(evaluateProcedureAttachmentDelete(inst, actor('worker'), file('worker', 'done'))).toMatchObject({
      allowed: false,
      code: 'conflict',
    });
    expect(allowed(inst, admin, file('worker', 'done'))).toBe(true);
    // Đầu việc còn mở: tải nhầm bằng chứng thì xoá được.
    expect(allowed(inst, actor('worker'), file('worker', 'open'))).toBe(true);
  });

  it('tệp gắn bước đã hoàn thành không bị khoá (tải nhầm vào "Bước 1" vẫn sửa được)', () => {
    const inst = instance();
    inst.steps[0].status = 'completed';
    expect(allowed(inst, actor('starter'), file('starter'))).toBe(true);
  });

  it('hồ sơ đã xoá hoặc hồ sơ lịch sử 1Office: không ai xoá được tệp, kể cả quản trị', () => {
    const admin = actor('admin', { isOverride: true });
    expect(allowed(instance({ deletion: { deletedAt: 'x', deletedBy: 'u', deletedByName: 'U', reason: 'r' } }), admin)).toBe(false);
    expect(allowed(instance({ sourceType: 'oneoffice_history' } as never), admin)).toBe(false);
  });
});
