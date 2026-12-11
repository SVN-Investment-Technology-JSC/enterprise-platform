import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { DEFAULT_NOTIFICATION_POLICIES, DEFAULT_NOTIFICATION_RESOLUTIONS } from './notification-catalog.js';
import {
  NotificationPolicyRegistry,
  NotificationResolutionRegistry,
  PENDING_ACTION_KEYS,
  pendingAction,
  pendingRef,
  type RecipientDirectory,
} from './notification-policy.js';

const policies = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
const resolutions = new NotificationResolutionRegistry(DEFAULT_NOTIFICATION_RESOLUTIONS);

const EVENT_ID = '10000000-0000-4000-8000-000000000001';

function event(type: string, payload: Record<string, unknown>, id = EVENT_ID): IntegrationEventEnvelope {
  return {
    id,
    type,
    version: 1,
    occurredAt: '2026-12-01T08:00:00.000Z',
    tenantId: '10000000-0000-4000-8000-000000000002',
    source: 'test',
    correlationId: 'correlation-1',
    payload,
  };
}

const directory: RecipientDirectory = {
  usersWithPermission: async () => ['approver-1'],
  activeUsers: async (ids) => ids,
  usersForProcedureAssignments: async () => ['approver-2'],
};

/** Thông báo mà chính sách tạo ra cho sự kiện (dữ liệu lưu cùng thông báo). */
async function template(type: string, payload: Record<string, unknown>, id = EVENT_ID) {
  const resolved = await policies.resolve(event(type, payload, id), directory);
  if (!resolved) throw new Error(`Không có chính sách cho ${type}`);
  return resolved.template;
}

describe('luật đóng thông báo cần xử lý khi việc xong', () => {
  it('mỗi loại sự kiện chỉ có một luật, và đăng ký trùng bị từ chối', () => {
    const types = DEFAULT_NOTIFICATION_RESOLUTIONS.map((rule) => `${rule.eventType}@${rule.version}`);
    expect(new Set(types).size).toBe(types.length);
    expect(() => new NotificationResolutionRegistry([DEFAULT_NOTIFICATION_RESOLUTIONS[0], DEFAULT_NOTIFICATION_RESOLUTIONS[0]])).toThrow(
      /Duplicate notification resolution/,
    );
  });

  describe('đơn HRM', () => {
    const rule = resolutions.find('hrm.request.status-changed', 1);

    it.each(['APPROVED', 'REJECTED', 'CANCELLED'])('đơn %s: xoá thông báo cần duyệt của đơn đó', (status) => {
      const payload = { requestId: 'req-1', status };
      expect(rule?.when?.(payload)).toBe(true);
      expect(rule?.resolutions(payload)).toEqual([{ entity: 'hrm_request', entityId: 'req-1' }]);
      expect(rule?.module).toBe('hrm');
    });

    it.each(['PENDING', 'PEER_CONFIRMED', 'DISBURSED', undefined])('trạng thái %s chưa phải đã xử lý xong: không xoá gì', (status) => {
      expect(rule?.when?.({ requestId: 'req-1', status })).toBe(false);
    });

    it('thiếu id đơn thì bỏ qua, không lỗi', () => {
      expect(rule?.resolutions({ status: 'APPROVED' })).toEqual([]);
      expect(rule?.resolutions({ requestId: '  ', status: 'APPROVED' })).toEqual([]);
    });

    it('thông báo "có yêu cầu cần phê duyệt" và "người gửi đã phản hồi" mang dấu của đơn, khớp luật', async () => {
      const approval = await template('hrm.approval.requested', {
        requestId: 'req-1',
        approvalPermissions: ['hrm.request.approve.all'],
        recipientUserIds: ['approver-2'],
        summary: 'Đơn nghỉ phép của A đang chờ bạn phê duyệt.',
      });
      expect(approval.data).toEqual(pendingAction('hrm_request', 'req-1', 'approval', EVENT_ID));
      expect(approval.data?.[PENDING_ACTION_KEYS.ref]).toBe(pendingRef('hrm_request', 'req-1'));
      const comment = await template('hrm.request.comment.to-approvers', {
        requestId: 'req-1',
        commentId: 'c-1',
        approvalPermissions: ['hrm.request.approve.all'],
      });
      expect(comment.data).toEqual(pendingAction('hrm_request', 'req-1', 'approval-comment', EVENT_ID));
    });

    it('thông báo kết quả cho người nộp ("trạng thái yêu cầu đã thay đổi") KHÔNG mang dấu nên được giữ', async () => {
      const result = await template('hrm.request.status-changed', {
        requestId: 'req-1',
        requestKind: 'LEAVE',
        requesterUserId: 'requester-1',
        status: 'APPROVED',
      });
      expect(result.data).toBeUndefined();
    });
  });

  describe('hồ sơ quy trình', () => {
    it('hồ sơ kết thúc: xoá mọi việc đang chờ của hồ sơ (đến lượt, đầu việc, nhắc hạn), kể cả của người khác', () => {
      const rule = resolutions.find('procedure.instance.completed', 1);
      expect(rule?.module).toBe('procedure');
      expect(rule?.when).toBeUndefined();
      expect(rule?.resolutions({ instanceId: 'inst-1', status: 'rejected' })).toEqual([
        { entity: 'procedure_instance', entityId: 'inst-1' },
      ]);
    });

    it('hồ sơ sang lượt mới: xoá việc của lượt trước nhưng giữ thông báo của chính sự kiện', () => {
      const rule = resolutions.find('procedure.assignment.created', 1);
      expect(rule?.resolutions({ instanceId: 'inst-1', stepInstanceId: 'step-2' })).toEqual([
        { entity: 'procedure_instance', entityId: 'inst-1', keepCurrentEvent: true },
      ]);
    });

    it('đến lượt, giao đầu việc, nhắc quá hạn mang dấu hồ sơ; thông báo kết quả thì không', async () => {
      const assignment = await template('procedure.assignment.created', {
        instanceId: 'inst-1',
        stepInstanceId: 'step-1',
        assigneeUserIds: ['u1'],
        title: 'Hồ sơ A · Duyệt',
      });
      expect(assignment.data).toEqual(pendingAction('procedure_instance', 'inst-1', 'assignment', EVENT_ID));
      const subtask = await template('procedure.subtask.assigned', {
        instanceId: 'inst-1',
        recipientUserIds: ['u1'],
        subtaskCount: 1,
        subtaskTitles: ['Soạn tờ trình'],
      });
      expect(subtask.data).toEqual(pendingAction('procedure_instance', 'inst-1', 'subtask', EVENT_ID));
      for (const kind of ['warning', 'breached']) {
        const sla = await template(`procedure.sla.${kind}`, {
          instanceId: 'inst-1',
          stepInstanceId: 'step-1',
          assigneeUserId: 'u1',
          dueAt: '2026-12-02T08:00:00.000Z',
        });
        expect(sla.data).toEqual(pendingAction('procedure_instance', 'inst-1', 'sla', EVENT_ID));
      }
      for (const [type, payload] of [
        ['procedure.instance.completed', { instanceId: 'inst-1', status: 'completed', requesterUserId: 'u9' }],
        ['procedure.step.processed', { instanceId: 'inst-1', stepInstanceId: 'step-1', recipientUserIds: ['u9'] }],
        ['procedure.approval.not_required', { instanceId: 'inst-1', stepInstanceId: 'step-1', assigneeUserIds: ['u2'] }],
      ] as const) {
        expect((await template(type, payload)).data).toBeUndefined();
      }
    });
  });

  describe('công việc Workspace', () => {
    it.each([
      ['workspace.work-item.completed', { workItemId: 'wi-1' }],
      ['workspace.work-item.cancelled', { workItemId: 'wi-1' }],
      ['workspace.work_item.reversed', { workItemId: 'wi-1' }],
    ])('%s: xoá thông báo "bạn có công việc mới" của việc', (type, payload) => {
      const rule = resolutions.find(type, 1);
      expect(rule?.module).toBe('workspace');
      expect(rule?.resolutions(payload)).toEqual([{ entity: 'workspace_work_item', entityId: 'wi-1' }]);
    });

    it('thông báo giao việc mang dấu; thông báo "đã hoàn thành" cho người giao thì không', async () => {
      const assigned = await template('workspace.work-item.assigned', {
        workItemId: 'wi-1',
        assigneeUserId: 'u1',
        title: 'Làm báo cáo',
      });
      expect(assigned.data).toEqual(pendingAction('workspace_work_item', 'wi-1', 'assigned', EVENT_ID));
      const completed = await template('workspace.work-item.completed', {
        workItemId: 'wi-1',
        recipientUserIds: ['u2'],
        title: 'Làm báo cáo',
      });
      expect(completed.data).toBeUndefined();
    });

    it('việc giao lẻ: nhận việc, chờ duyệt, bị trả lại mang dấu; hoàn thành, huỷ, huỷ hiệu lực thì không', async () => {
      const base = { taskId: 'task-1', recipientUserIds: ['u1'], title: 'Việc lẻ' };
      const pending = { assigned: 'assigned', 'review-requested': 'review', returned: 'returned' } as const;
      for (const [kind, pendingKind] of Object.entries(pending)) {
        const notice = await template(`workspace.standalone-task.${kind}`, base);
        expect(notice.data).toEqual(pendingAction('workspace_task', 'task-1', pendingKind, EVENT_ID));
      }
      for (const kind of ['completed', 'cancelled', 'reversed', 'procedure-failed']) {
        expect((await template(`workspace.standalone-task.${kind}`, base)).data).toBeUndefined();
      }
    });

    it('việc giao lẻ xong, huỷ: xoá mọi loại; gửi duyệt hay trả lại: xoá việc của lượt trước, giữ thông báo của sự kiện', () => {
      for (const kind of ['completed', 'cancelled', 'reversed']) {
        expect(resolutions.find(`workspace.standalone-task.${kind}`, 1)?.resolutions({ taskId: 'task-1' })).toEqual([
          { entity: 'workspace_task', entityId: 'task-1' },
        ]);
      }
      for (const kind of ['review-requested', 'returned']) {
        expect(resolutions.find(`workspace.standalone-task.${kind}`, 1)?.resolutions({ taskId: 'task-1' })).toEqual([
          { entity: 'workspace_task', entityId: 'task-1', keepCurrentEvent: true },
        ]);
      }
      // Giao thêm người thực hiện không làm xong việc của người đã được giao: không có luật.
      expect(resolutions.find('workspace.standalone-task.assigned', 1)).toBeUndefined();
    });
  });

  describe('xong phần của mình (việc còn chờ người khác)', () => {
    it('đơn cần tất cả cùng duyệt: chỉ xoá thông báo cần duyệt của người vừa duyệt', () => {
      const rule = resolutions.find('hrm.approval.part-done', 1);
      expect(rule?.module).toBe('hrm');
      expect(rule?.resolutions({ requestId: 'req-1', userIds: ['u-1'] })).toEqual([
        { entity: 'hrm_request', entityId: 'req-1', kinds: ['approval'], userIds: ['u-1'] },
      ]);
    });

    it('bước quy trình nhiều người: chỉ xoá đến lượt / nhắc hạn của người vừa duyệt', () => {
      const rule = resolutions.find('procedure.step.acted', 1);
      expect(rule?.module).toBe('procedure');
      expect(rule?.resolutions({ instanceId: 'ins-1', userIds: ['u-1', 'u-2'] })).toEqual([
        { entity: 'procedure_instance', entityId: 'ins-1', kinds: ['assignment', 'sla'], userIds: ['u-1', 'u-2'] },
      ]);
    });

    it('thiếu người hoặc thiếu id thì không xoá gì (không bao giờ xoá của mọi người)', () => {
      for (const type of ['hrm.approval.part-done', 'procedure.step.acted']) {
        const rule = resolutions.find(type, 1);
        expect(rule?.resolutions({ requestId: 'x', instanceId: 'x' })).toEqual([]);
        expect(rule?.resolutions({ requestId: 'x', instanceId: 'x', userIds: [] })).toEqual([]);
        expect(rule?.resolutions({ userIds: ['u-1'] })).toEqual([]);
      }
    });
  });

  describe('phiếu thu chi', () => {
    it('thông báo "có phiếu cần phê duyệt" mang dấu phiếu; phiếu được xử lý thì xoá của mọi người duyệt', async () => {
      const approval = await template('finance.approval.requested', {
        voucherId: 'v-1',
        approvalPermissions: ['finance.receipt.approve'],
        summary: 'Phiếu thu PT-1 đang chờ bạn phê duyệt.',
      });
      expect(approval.data).toEqual(pendingAction('finance_voucher', 'v-1', 'approval', EVENT_ID));
      const rule = resolutions.find('finance.voucher.status-changed', 1);
      expect(rule?.module).toBe('finance');
      expect(rule?.resolutions({ voucherId: 'v-1', status: 'APPROVED' })).toEqual([
        { entity: 'finance_voucher', entityId: 'v-1', kinds: ['approval'] },
      ]);
    });
  });

  it('mọi dấu `pendingAction` trong chính sách trỏ tới bản ghi mà một luật đóng được', async () => {
    // Loại bản ghi của dấu phải có ít nhất một luật xoá nó, kẻo thông báo cần xử lý nằm mãi.
    const closable = new Set(
      DEFAULT_NOTIFICATION_RESOLUTIONS.flatMap((rule) =>
        [
          { id: 'x', status: 'APPROVED' },
          { instanceId: 'x' },
          { workItemId: 'x' },
          { taskId: 'x' },
          { requestId: 'x', status: 'APPROVED' },
          { voucherId: 'x', status: 'APPROVED' },
        ].flatMap((payload) => (rule.when?.(payload) ?? true ? rule.resolutions(payload).map((item) => item.entity) : [])),
      ),
    );
    expect([...closable].sort()).toEqual(['finance_voucher', 'hrm_request', 'procedure_instance', 'workspace_task', 'workspace_work_item']);
  });
});
