import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { DEFAULT_NOTIFICATION_POLICIES } from './notification-catalog.js';
import { NotificationPolicyRegistry, type RecipientDirectory } from './notification-policy.js';

const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);

function event(payload: Record<string, unknown>, id = '10000000-0000-4000-8000-000000000001'): IntegrationEventEnvelope {
  return {
    id,
    type: 'procedure.approval.not_required',
    version: 1,
    occurredAt: '2026-12-01T08:00:00.000Z',
    tenantId: '10000000-0000-4000-8000-000000000002',
    source: 'test',
    correlationId: 'correlation-1',
    payload,
  };
}

function directory(overrides: Partial<RecipientDirectory> = {}): RecipientDirectory {
  return {
    usersWithPermission: jest.fn(async () => []),
    activeUsers: jest.fn(async (ids) => ids),
    ...overrides,
  };
}

const base = {
  instanceId: 'instance-1',
  instanceCode: 'PR-1',
  title: 'Đơn nghỉ phép - Phạm Nhân Viên',
  sourceType: 'hrm_request',
  stepInstanceId: 'step-2',
  stepName: 'Phê duyệt',
  role: 'A',
  approvalId: 'activity-9',
  actorName: 'Nguyễn A',
  actorUserId: 'user-a',
  assigneeUserIds: ['user-b'],
  assignments: [{ subjectType: 'position', subjectId: 'pos-head', role: 'A' }],
};

describe('procedure.approval.not_required', () => {
  it('báo người duyệt còn lại (gán thẳng + giải chức danh), không báo người vừa duyệt; mức thông tin', async () => {
    const usersForProcedureAssignments = jest.fn(async () => ['user-head', 'user-a']);
    const resolved = await registry.resolve(event(base), directory({ usersForProcedureAssignments }));
    expect(resolved?.policy).toMatchObject({ module: 'procedure', category: 'assignment', priority: 'informational' });
    expect(usersForProcedureAssignments).toHaveBeenCalledWith([{ subjectType: 'position', subjectId: 'pos-head', role: 'A' }]);
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['user-b', 'user-head']);
    expect(resolved?.template).toMatchObject({
      title: 'Không cần duyệt nữa',
      body: 'Đơn nghỉ phép - Phạm Nhân Viên đã được Nguyễn A duyệt; bạn không cần duyệt nữa.',
      // Cùng đường mở hồ sơ như thông báo "Đến lượt bạn xử lý" của bước.
      deepLink: '/modules/procedure#workspace/instance-1',
      sourceType: 'procedure_instance',
    });
  });

  it('khoá nguồn theo (hồ sơ, bước, lượt duyệt): giao lại sự kiện (id khác) vẫn trùng khoá nên không thêm thông báo', async () => {
    const first = await registry.resolve(event(base), directory());
    const again = await registry.resolve(event(base, '10000000-0000-4000-8000-0000000000ff'), directory());
    expect(first?.template.sourceId).toBe('instance-1:step-2:approval-not-required:activity-9');
    expect(again?.template.sourceId).toBe(first?.template.sourceId);
  });

  it('hồ sơ quy trình thường (không phải đơn HRM) mở đầu bằng "Hồ sơ"', async () => {
    const resolved = await registry.resolve(
      event({ ...base, sourceType: undefined, title: 'Mua vật tư tháng 12' }),
      directory(),
    );
    expect(resolved?.template.body).toBe('Hồ sơ Mua vật tư tháng 12 đã được Nguyễn A duyệt; bạn không cần duyệt nữa.');
  });
});
