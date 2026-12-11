import { recordWorkspaceAudit } from './workspace-audit.js';
import { FinanceService } from './finance.service.js';
import { ProjectService } from './project.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

const entry = { actorUserId: 'u1', action: 'x.y', entityType: 'x' } as const;

describe('recordWorkspaceAudit', () => {
  it('ghi một dòng qua store', async () => {
    const record = jest.fn(async () => undefined);
    await recordWorkspaceAudit({ audit: { record } } as unknown as WorkspaceStore, 't1', entry);
    expect(record).toHaveBeenCalledWith('t1', entry);
  });

  it('store không có nhật ký (test, bản cũ) hoặc ghi lỗi: không ném, không làm hỏng thao tác chính', async () => {
    await expect(recordWorkspaceAudit({} as WorkspaceStore, 't1', entry)).resolves.toBeUndefined();
    const failing = { audit: { record: jest.fn().mockRejectedValue(new Error('relation does not exist')) } };
    await expect(recordWorkspaceAudit(failing as unknown as WorkspaceStore, 't1', entry)).resolves.toBeUndefined();
  });
});

describe('nhật ký khi sửa tài chính dự án', () => {
  const actor: WorkspaceActor = {
    tenantId: 't1',
    userId: 'u1',
    displayName: 'u1',
    isTenantAdmin: false,
    canManage: false,
    canWriteTasks: true,
    canWriteDocuments: false,
    canDeleteDocuments: false,
  };

  it('ghi giá trị trước và sau của các trường được đổi', async () => {
    const record = jest.fn(async () => undefined);
    const inputs = { contractValue: 100, budget: 50, committedCost: 0, forecastCostOverride: null, actualCost: 0, remainingEstimate: 0 };
    const store = {
      project: { findById: async () => ({ id: 'p1', code: 'DA', name: 'A' }), rollup: async () => [] },
      member: { roleOf: async () => 'manager' },
      finance: {
        inputs: async () => new Map([['p1', inputs]]),
        itemCosts: async () => [],
        updateProject: async () => undefined,
      },
      audit: { record },
    } as unknown as WorkspaceStore;
    await new FinanceService(store, new ProjectService(store)).updateProject(actor, 'p1', { contractValue: 200 });
    expect(record).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({
        action: 'project.finance.update',
        entityId: 'p1',
        summary: { before: { contractValue: 100 }, after: { contractValue: 200 } },
      }),
    );
  });
});
