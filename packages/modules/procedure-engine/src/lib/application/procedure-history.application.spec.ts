/**
 * Hồ sơ lịch sử chuyển từ 1Office: nằm ngoài state của máy chạy quy trình, chỉ đọc qua `listHistory` / `getInstance`,
 * cùng luật người tham gia như hồ sơ thường (quản trị can thiệp thấy tất cả, người có tên thấy hồ sơ của mình).
 */
import {
  PROCEDURE_HISTORY_SOURCE_TYPE,
  type ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';

class FixedClock implements ProcedureClock {
  now(): Date {
    return new Date('2026-12-01T03:00:00.000Z');
  }
}

class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `generated-${this.value.toString().padStart(4, '0')}`;
  }
}

const TENANT = 'tenant-history';
const person = (userId: string, overrides: Partial<ProcedureActor> = {}): ProcedureActor => ({
  tenantId: TENANT,
  userId,
  displayName: `Người ${userId}`,
  membershipId: userId,
  canDesign: false,
  canPublish: false,
  canCreateInstances: true,
  isOverride: false,
  organizationUnitIds: [],
  positionIds: [],
  ...overrides,
});
const admin = person('user-admin', { canDesign: true, canPublish: true, isOverride: true });
const requester = person('user-requester');
const accountant = person('user-accountant');
const follower = person('user-follower');
const outsider = person('user-outsider');

function historyInstance(
  id: string,
  status: 'running' | 'completed' | 'cancelled',
  startedAt: string,
  initiatedBy: string,
  people: { performer: string; follower?: string },
): ProcedureInstance {
  return {
    id,
    code: `1O-${id}`,
    title: `Thanh toán ${id}`,
    definitionId: 'definition-1o-wf5',
    definitionCode: '1O-WF5',
    definitionName: 'QT-TCKT-03 - Quy trình thanh toán',
    definitionVersion: 1,
    status,
    initiatedBy,
    sourceType: PROCEDURE_HISTORY_SOURCE_TYPE,
    sourceSummary: { title: 'Hồ sơ chuyển từ 1Office', items: [{ label: 'Mã trên 1Office', value: `#${id}` }] },
    startedAt,
    completedAt: status === 'running' ? undefined : startedAt,
    ...(status === 'running' ? { currentStepId: `${id}-step-1` } : {}),
    steps: [
      {
        id: `${id}-step-1`,
        definitionStepId: 'definition-1o-wf5-step-1',
        key: 'B1',
        order: 1,
        name: 'Kế toán kiểm tra',
        status: status === 'running' ? 'active' : status === 'completed' ? 'completed' : 'cancelled',
        currentRoleStage: 'R',
        assignments: [
          { id: `${id}-a1`, role: 'R', subjectType: 'user', subjectId: people.performer, subjectLabel: 'Kế toán' },
          ...(people.follower
            ? [{ id: `${id}-a2`, role: 'I' as const, subjectType: 'user' as const, subjectId: people.follower, subjectLabel: 'Theo dõi' }]
            : []),
        ],
        startedAt,
        completedAt: status === 'running' ? undefined : startedAt,
      },
    ],
    activity: [
      { id: `${id}-act-2`, action: 'complete', actorId: people.performer, actorName: 'Kế toán', summary: 'Hành động: Duyệt', createdAt: startedAt, stepInstanceId: `${id}-step-1` },
      { id: `${id}-act-1`, action: 'start', actorId: initiatedBy, actorName: 'Người tạo', summary: 'Khởi tạo quy trình trên 1Office.', createdAt: startedAt },
    ],
  };
}

const HISTORY = [
  historyInstance('h1', 'completed', '2025-01-10T02:00:00.000Z', requester.userId, { performer: accountant.userId, follower: follower.userId }),
  historyInstance('h2', 'cancelled', '2025-03-05T02:00:00.000Z', requester.userId, { performer: accountant.userId }),
  historyInstance('h3', 'completed', '2026-11-20T02:00:00.000Z', 'user-someone', { performer: accountant.userId }),
];

function setup() {
  const store = new InMemoryProcedureStore();
  store.seedHistory(TENANT, HISTORY);
  return { store, application: new ProcedureEngineApplication(store, new FixedClock(), new SequentialIds()) };
}

describe('Hồ sơ lịch sử 1Office (chỉ xem, ngoài máy chạy quy trình)', () => {
  it('không có trong state của máy chạy quy trình, nên /workspace không trả lịch sử', async () => {
    const { store, application } = setup();
    expect((await store.read(TENANT)).instances).toHaveLength(0);
    const workspace = await application.getWorkspace(admin);
    expect(workspace.instances.map((item) => item.id)).toEqual([]);
  });

  it('quản trị can thiệp thấy mọi hồ sơ lịch sử, mới nhất trước, có số đếm theo tab', async () => {
    const { application } = setup();
    const page = await application.listHistory(admin, {});
    expect(page.items.map((item) => item.id)).toEqual(['h3', 'h2', 'h1']);
    expect(page.total).toBe(3);
    expect(page.counts).toEqual({ running: 0, completed: 2, cancelled: 1, total: 3 });
    const cancelled = await application.listHistory(admin, { status: 'cancelled' });
    expect(cancelled.items.map((item) => item.id)).toEqual(['h2']);
    // Số đếm các tab không theo bộ lọc của trang.
    expect(cancelled.counts).toEqual({ running: 0, completed: 2, cancelled: 1, total: 3 });
  });

  it('người tham gia chỉ thấy hồ sơ mình khởi tạo hoặc có tên ở một bước; người ngoài không thấy gì', async () => {
    const { application } = setup();
    expect((await application.listHistory(requester)).items.map((item) => item.id)).toEqual(['h2', 'h1']);
    expect((await application.listHistory(accountant)).items.map((item) => item.id)).toEqual(['h3', 'h2', 'h1']);
    expect((await application.listHistory(follower)).items.map((item) => item.id)).toEqual(['h1']);
    const none = await application.listHistory(outsider);
    expect(none.items).toEqual([]);
    expect(none.counts).toEqual({ running: 0, completed: 0, cancelled: 0, total: 0 });
  });

  it('người có read_all (không phải override) cũng đọc được toàn bộ lịch sử', async () => {
    const { application } = setup();
    const reader = { ...outsider, canReadAllInstances: true };
    expect((await application.listHistory(reader)).items.map((item) => item.id)).toEqual(['h3', 'h2', 'h1']);
  });

  it('phân trang, sắp xếp, lọc ngày theo giờ Việt Nam, tìm theo mã', async () => {
    const { application } = setup();
    const first = await application.listHistory(admin, { limit: 2, offset: 0, sort: 'oldest' });
    expect(first.items.map((item) => item.id)).toEqual(['h1', 'h2']);
    expect(first.total).toBe(3);
    expect((await application.listHistory(admin, { limit: 2, offset: 2, sort: 'oldest' })).items.map((item) => item.id)).toEqual(['h3']);
    const january = await application.listHistory(admin, { from: '2025-01-10', to: '2025-01-10' });
    expect(january.items.map((item) => item.id)).toEqual(['h1']);
    expect((await application.listHistory(admin, { q: '1o-h3' })).items.map((item) => item.id)).toEqual(['h3']);
    expect((await application.listHistory(admin, { limit: 1000 })).limit).toBe(100);
  });

  it('tra cứu hồ sơ gộp hồ sơ đang chạy ở ERP và lịch sử; bỏ đơn nhân sự; có bước, người đang chờ và quá hạn', async () => {
    const { store, application } = setup();
    const running = historyInstance('e1', 'running', '2026-11-25T02:00:00.000Z', requester.userId, { performer: accountant.userId });
    await store.transaction(TENANT, (state) => {
      state.instances.push(
        { ...running, sourceType: 'manual', steps: [{ ...running.steps[0], slaDueAt: '2026-11-26T02:00:00.000Z' }] },
        { ...running, id: 'e2', code: 'HR-1', sourceType: 'hrm_request' },
      );
    });
    const all = await application.listInstanceRows(requester, {});
    expect(all.total).toBe(3);
    expect(all.items.map((row) => row.code)).toEqual(['1O-e1', '1O-h2', '1O-h1']);
    expect(all.items[0]).toMatchObject({
      status: 'running', initiatorName: 'Người tạo', currentStepName: 'Kế toán kiểm tra', currentAssigneeName: 'Kế toán', sla: 'breached',
    });
    expect(all.items[1].currentStepName).toBeUndefined();
    const codes = async (query: Parameters<typeof application.listInstanceRows>[1]) =>
      (await application.listInstanceRows(requester, query)).items.map((row) => row.code);
    expect(await codes({ status: 'running' })).toEqual(['1O-e1']);
    expect(await codes({ status: 'cancelled' })).toEqual(['1O-h2']);
    expect(await codes({ q: 'THANH TOÁN E1' })).toEqual(['1O-e1']);
    expect(await codes({ from: '2026-11-01' })).toEqual(['1O-e1']);
    expect((await application.listInstanceRows(outsider, {})).total).toBe(0);
  });

  it('tra cứu đọc hết hơn 100 hồ sơ lịch sử đang chạy, kể cả hồ sơ chờ lâu nhất', async () => {
    const { store, application } = setup();
    store.seedHistory(
      TENANT,
      Array.from({ length: 150 }, (_, index) =>
        historyInstance(`r${index}`, 'running', new Date(Date.UTC(2026, 0, 1, index)).toISOString(), requester.userId, { performer: accountant.userId }),
      ),
    );
    const { items, total } = await application.listInstanceRows(requester, { status: 'running' });
    expect([items.length, total]).toEqual([150, 150]);
    expect(items[149].code).toBe('1O-r0');
  });

  it('báo lỗi nhập với tab, cách sắp xếp hoặc ngày không hợp lệ', async () => {
    const { application } = setup();
    await expect(application.listHistory(admin, { status: 'paused' as never })).rejects.toMatchObject({ code: 'validation' });
    await expect(application.listHistory(admin, { sort: 'random' as never })).rejects.toMatchObject({ code: 'validation' });
    await expect(application.listHistory(admin, { from: '2025-02-30' })).rejects.toMatchObject({ code: 'validation' });
  });

  it('mọi hồ sơ lịch sử trả về đều chỉ đọc, kể cả với quản trị can thiệp', async () => {
    const { application } = setup();
    for (const viewer of [admin, requester, accountant]) {
      for (const item of (await application.listHistory(viewer)).items) {
        expect(item.authorization).toMatchObject({
          availableActions: [],
          canComment: false,
          canDelete: false,
          canRelinkWorkspace: false,
          canSupplement: false,
          isOverride: false,
          canReadFeed: true,
        });
      }
    }
  });

  it('chi tiết một hồ sơ lịch sử: người tham gia và quản trị mở được, không có thao tác; người ngoài nhận 404', async () => {
    const { application } = setup();
    const detail = await application.getInstance(follower, 'h1');
    expect(detail.code).toBe('1O-h1');
    expect(detail.steps).toHaveLength(1);
    expect(detail.activity).toHaveLength(2);
    expect(detail.authorization?.availableActions).toEqual([]);
    expect(detail.authorization?.canComment).toBe(false);
    expect((await application.getInstance(admin, 'h2')).authorization?.canDelete).toBe(false);
    await expect(application.getInstance(outsider, 'h1')).rejects.toMatchObject({ code: 'not_found' });
    expect(await application.getChatAccess(requester, 'h1')).toEqual({ canComment: false });
  });

  it('mọi lệnh ghi không tìm thấy hồ sơ lịch sử (không duyệt, không trao đổi, không xoá, không huỷ hiệu lực)', async () => {
    const { store, application } = setup();
    await expect(
      application.applyAction(admin, 'h1', { action: 'comment', comment: 'x', idempotencyKey: 'k-1' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      application.postComment(requester, 'h1', { body: 'xin chào', idempotencyKey: 'k-2' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(application.deleteInstance(admin, 'h2', { reason: 'xoá thử' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      application.reverseInstance(admin, 'h1', { reason: 'thử huỷ hiệu lực', createAdjustment: false }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect((await store.read(TENANT)).instances).toHaveLength(0);
    expect((await application.listHistory(admin)).total).toBe(3);
  });

  it('hồ sơ còn đang xử lý ở 1Office lúc chuyển: tab running riêng, vẫn chỉ đọc, không vào máy chạy quy trình', async () => {
    const store = new InMemoryProcedureStore();
    store.seedHistory(TENANT, [
      ...HISTORY,
      historyInstance('h4', 'running', '2026-11-26T08:40:00.000Z', requester.userId, { performer: accountant.userId }),
    ]);
    const application = new ProcedureEngineApplication(store, new FixedClock(), new SequentialIds());
    const all = await application.listHistory(admin, {});
    expect(all.counts).toEqual({ running: 1, completed: 2, cancelled: 1, total: 4 });
    const open = await application.listHistory(admin, { status: 'running' });
    expect(open.items.map((item) => item.id)).toEqual(['h4']);
    expect(open.items[0]?.authorization?.availableActions).toEqual([]);
    expect((await application.listHistory(requester, { status: 'running' })).items.map((item) => item.id)).toEqual(['h4']);
    const detail = await application.getInstance(accountant, 'h4');
    expect(detail.status).toBe('running');
    expect(detail.authorization?.availableActions).toEqual([]);
    expect(await application.getChatAccess(requester, 'h4')).toEqual({ canComment: false });
    await expect(
      application.applyAction(accountant, 'h4', { action: 'approve', comment: 'x', idempotencyKey: 'k-h4' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect((await store.read(TENANT)).instances).toHaveLength(0);
    expect((await application.getWorkspace(admin)).instances).toEqual([]);
  });
});
