/**
 * Phạm vi xem theo nhánh (khu vực `procedure.instance`): người quản lý chi nhánh thấy hồ sơ của nhân sự trong nhánh ở
 * danh sách và chi tiết, nhưng chỉ xem — không thao tác, không trao đổi.
 */
import type { ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';

class FixedClock implements ProcedureClock {
  now(): Date {
    return new Date('2026-12-15T03:00:00.000Z');
  }
}
class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `generated-${this.value}`;
  }
}

const TENANT = 'tenant-branch';
const person = (userId: string, overrides: Partial<ProcedureActor> = {}): ProcedureActor => ({
  tenantId: TENANT,
  userId,
  displayName: userId,
  membershipId: userId,
  canDesign: false,
  canPublish: false,
  canCreateInstances: true,
  isOverride: false,
  organizationUnitIds: [],
  positionIds: [],
  ...overrides,
});
const manager = person('y', { branchScope: { userIds: new Set(['y', 'an']), unitIds: new Set(['south']) } });
const accountant = person('ke-toan');

function running(id: string, initiatedBy: string): ProcedureInstance {
  return {
    id,
    code: `PR-${id}`,
    title: `Thanh toán ${id}`,
    definitionId: 'd',
    definitionCode: 'TT',
    definitionName: 'Thanh toán',
    definitionVersion: 1,
    status: 'running',
    currentStepId: `${id}-s1`,
    initiatedBy,
    startedAt: '2026-12-10T02:00:00.000Z',
    activity: [],
    steps: [
      {
        id: `${id}-s1`,
        definitionStepId: 'ds1',
        key: 'S1',
        order: 1,
        name: 'Kế toán kiểm tra',
        status: 'active',
        currentRoleStage: 'R',
        assignments: [{ id: `${id}-a1`, role: 'R', subjectType: 'user', subjectId: 'ke-toan' }],
      },
    ],
  };
}

async function setup() {
  const store = new InMemoryProcedureStore();
  await store.transaction(TENANT, (state) => {
    state.instances.push(running('of-an', 'an'), running('of-binh', 'binh'));
  });
  return new ProcedureEngineApplication(store, new FixedClock(), new SequentialIds());
}

describe('Quy trình: phạm vi xem theo nhánh', () => {
  it('danh sách và chi tiết: thấy hồ sơ của người trong nhánh, không thấy ngoài nhánh', async () => {
    const application = await setup();
    expect((await application.getWorkspace(manager)).instances.map((i) => i.id)).toEqual(['of-an']);
    expect((await application.getWorkspace(person('y'))).instances).toEqual([]);
    const detail = await application.getInstance(manager, 'of-an');
    expect(detail.authorization).toMatchObject({ availableActions: [], canComment: false, canReadFeed: true, canDelete: false });
    await expect(application.getInstance(manager, 'of-binh')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('chỉ xem: không gửi trao đổi, không thao tác bước; phòng trao đổi chỉ đọc', async () => {
    const application = await setup();
    await expect(
      application.postComment(manager, 'of-an', { body: 'Hỏi thử', idempotencyKey: 'k1' }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      application.applyAction(manager, 'of-an', { action: 'complete', idempotencyKey: 'k2' }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(await application.getChatAccess(manager, 'of-an')).toEqual({ canComment: false });
    // Người xử lý thật vẫn làm như thường.
    expect(await application.getChatAccess(accountant, 'of-an')).toEqual({ canComment: true });
  });
});
