import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { DEFAULT_NOTIFICATION_POLICIES, DEFAULT_NOTIFICATION_WITHDRAWALS } from './notification-catalog.js';
import {
  NotificationPolicyRegistry,
  NotificationWithdrawalRegistry,
  type RecipientDirectory,
} from './notification-policy.js';

const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);

function event(type: string, payload: Record<string, unknown>): IntegrationEventEnvelope {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    type,
    version: 1,
    occurredAt: '2026-10-05T08:00:00.000Z',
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

describe('maintenance notification content', () => {
  const resolve = async (type: string, payload: Record<string, unknown>) => {
    const resolved = await registry.resolve(
      event(type, { occurrenceId: 'occ-1', assigneeUserId: 'user-b', ...payload }),
      directory(),
    );
    if (!resolved) throw new Error(`No policy for ${type}`);
    return resolved;
  };

  it('names the occurrence code and title so several tickets can be told apart', async () => {
    const assigned = await resolve('maintenance.occurrence.assigned', { code: 'INC-2026-0001', title: 'Máy biến áp rung' });
    expect(assigned.template.body).toBe('Phiếu INC-2026-0001: Máy biến áp rung đã được giao cho bạn xử lý.');

    const completed = await resolve('maintenance.occurrence.completed', { code: 'INC-2026-0001', title: 'Máy biến áp rung' });
    expect(completed.template.body).toBe('Phiếu INC-2026-0001: Máy biến áp rung đã được hoàn thành.');
  });

  it('adds the due time in Vietnam time for deadline reminders', async () => {
    const overdue = await resolve('maintenance.occurrence.overdue', {
      code: 'INC-2026-0001',
      title: 'Máy biến áp rung',
      dueAt: '2026-10-05T02:30:00.000Z',
    });
    expect(overdue.template.body).toContain('đã quá hạn');
    expect(overdue.template.body).toContain('09:30');
    expect(overdue.template.body).toContain('05/10/2026');
    expect(overdue.template.body).toContain('(hạn 05/10/2026 09:30)');
  });

  it('falls back to the title alone and carries the reason of a failed dispatch', async () => {
    const failed = await resolve('maintenance.dispatch.failed', { title: 'Bảo trì định kỳ', summary: 'Procedure API lỗi 502' });
    expect(failed.template.body).toBe('Phiếu "Bảo trì định kỳ" không thể điều phối: Procedure API lỗi 502');
  });

  it('báo phiếu được mở lại kèm lý do hồ sơ Quy trình bị từ chối', async () => {
    const reopened = await resolve('maintenance.occurrence.reopened', {
      code: 'INC-2026-0001',
      title: 'Máy biến áp rung',
      summary: 'Hồ sơ Quy trình PR-0007 bị từ chối: Thiếu biên bản đo. Phiếu đã mở lại để xử lý.',
    });
    expect(reopened.template.title).toBe('Phiếu bảo trì được mở lại');
    expect(reopened.template.body).toBe(
      'Phiếu INC-2026-0001: Máy biến áp rung: Hồ sơ Quy trình PR-0007 bị từ chối: Thiếu biên bản đo. Phiếu đã mở lại để xử lý.',
    );
  });
});

describe('tin nhắn chat không tạo thông báo chuông', () => {
  // Không có thông báo = không có chính sách, hoặc chính sách chọn ra danh sách người nhận rỗng.
  const none = async (type: string, payload: Record<string, unknown>) => {
    const resolved = await registry.resolve(event(type, payload), directory());
    expect(resolved?.recipients ?? []).toEqual([]);
  };

  it('tin mới và nhắc tên (@, @all) ở chat của CÔNG VIỆC không có thông báo chuông: đã có số chưa đọc dưới biểu tượng chat', async () => {
    await none('workspace.chat.message.created', {
      messageId: 'm-1', threadId: 't-1', entityType: 'work_item', entityLabel: 'CV005 · Báo giá',
      recipientUserIds: ['u-2', 'u-3'], actorUserId: 'u-1', excerpt: 'hi',
    });
    await none('workspace.mention.created', {
      mentionId: 'm-2', messageId: 'm-2', threadId: 't-1', entityType: 'work_item', mentionedUserIds: ['u-2'], actorUserId: 'u-1', excerpt: '@Thọ xem giúp',
    });
    await none('workspace.mention.created', {
      mentionId: 'm-3', messageId: 'm-3', threadId: 't-1', entityType: 'work_item', mentionedUserIds: ['u-2'], actorUserId: 'u-1', mentionAll: true,
    });
  });

  it('trao đổi CHUNG CỦA DỰ ÁN (không nằm trong hộp thư chat) vẫn có thông báo chuông: tin mới và nhắc tên', async () => {
    const created = await registry.resolve(
      event('workspace.chat.message.created', {
        messageId: 'm-4', threadId: 't-2', entityType: 'project', entityLabel: 'DA-IMP-389',
        recipientUserIds: ['u-2', 'u-3'], actorUserId: 'u-1', excerpt: 'họp lúc 9h',
      }),
      directory(),
    );
    expect(created?.recipients).toEqual(['u-2', 'u-3']);
    const mention = await registry.resolve(
      event('workspace.mention.created', {
        mentionId: 'm-5', messageId: 'm-5', threadId: 't-2', entityType: 'project', mentionedUserIds: ['u-2'], actorUserId: 'u-1', excerpt: '@Thọ xem giúp',
      }),
      directory(),
    );
    expect(mention?.recipients).toEqual(['u-2']);
  });

  it('nhắc tên và @all ở chat nội bộ lõi không có thông báo chuông', async () => {
    await none('core.chat.mention', {
      mentionId: 'mn-1', messageId: 'msg-1', conversationId: 'conv-1', mentionedUserIds: ['u-2'], actorUserId: 'u-1',
      actorName: 'Thọ', excerpt: 'xem giúp', deepLink: '/dashboard#chat/conv-1',
    });
    await none('core.chat.mention', {
      mentionId: 'mn-2', messageId: 'msg-2', conversationId: 'conv-1', mentionedUserIds: ['u-2', 'u-3'], actorUserId: 'u-1', mentionAll: true,
    });
  });

  it('danh mục không còn chính sách cho chat nội bộ; chính sách Workspace chỉ còn cho trao đổi dự án; nhắc hẹn trong chat vẫn có', () => {
    const types = new Set(DEFAULT_NOTIFICATION_POLICIES.map((policy) => policy.eventType));
    expect(types.has('core.chat.mention')).toBe(false);
    for (const type of ['workspace.chat.message.created', 'workspace.mention.created']) {
      expect(DEFAULT_NOTIFICATION_POLICIES.filter((policy) => policy.eventType === type).every((policy) => policy.recipients.kind === 'conditional')).toBe(true);
    }
    expect(types.has('core.chat.reminder.due')).toBe(true);
    expect(types.has('procedure.mention.created')).toBe(true);
  });
});

describe('workspace project and document notifications', () => {
  it('notifies every project member except the actor when a project is completed', async () => {
    const resolved = await registry.resolve(
      event('workspace.project.completed', {
        projectId: 'project-1',
        name: 'Dự án A',
        recipientUserIds: ['user-a', 'user-b', 'user-c'],
        actorUserId: 'user-a',
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-b', 'user-c']);
  });

  it('tells every member except the actor which status a project moved to', async () => {
    const resolved = await registry.resolve(
      event('workspace.project.status-changed', {
        projectId: 'project-1',
        name: 'Dự án A',
        fromStatus: 'active',
        toStatus: 'on_hold',
        recipientUserIds: ['user-a', 'user-b'],
        actorUserId: 'user-a',
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-b']);
    expect(resolved?.template.body).toBe('Dự án "Dự án A" đã chuyển sang trạng thái Tạm dừng.');
  });

  it('tells the owner and members once each when a cancelled project is deleted, not the actor', async () => {
    const resolved = await registry.resolve(
      event('workspace.project.deleted', {
        projectId: 'project-1',
        code: '2026-X-0001',
        name: 'Dự án A',
        reason: 'Nhập nhầm',
        recipientUserIds: ['user-a', 'user-b', 'user-c'],
        actorUserId: 'user-a',
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-b', 'user-c']);
    expect(resolved?.template.body).toContain('Nhập nhầm');
  });

  it('tells each person auto-added to a new project, but not the creator', async () => {
    const resolved = await registry.resolve(
      event('workspace.project.members-added', {
        projectId: 'project-1',
        name: 'Dự án A',
        recipientUserIds: ['user-a', 'user-b', 'user-c'],
        actorUserId: 'user-a',
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-b', 'user-c']);
    expect(resolved?.template.title).toBe('Bạn được thêm vào dự án');
    expect(resolved?.template.body).toBe('Bạn đã được thêm vào dự án "Dự án A".');
  });

  it('does not notify anyone about published documents: they are only stored in the project archive', async () => {
    const published = await registry.resolve(
      event('workspace.document.published', { documentId: 'doc-1', versionId: 'v1', name: 'Bản vẽ', recipientUserIds: ['user-b'] }),
      directory(),
    );
    expect(published).toBeFalsy();
  });
});

describe('procedure assignment recipients', () => {
  it('adds users resolved from unit and position roles to the directly assigned users', async () => {
    const usersForProcedureAssignments = jest.fn(async () => ['user-head']);
    const resolved = await registry.resolve(
      event('procedure.assignment.created', {
        instanceId: 'instance-1',
        stepInstanceId: 'step-1',
        title: 'Đơn nghỉ phép · Duyệt',
        assigneeUserIds: ['user-direct'],
        assignments: [{ subjectType: 'organization_unit', subjectId: 'unit-1', role: 'A' }],
        actorUserId: 'user-actor',
      }),
      directory({ usersForProcedureAssignments }),
    );
    expect(usersForProcedureAssignments).toHaveBeenCalledWith([
      { subjectType: 'organization_unit', subjectId: 'unit-1', role: 'A' },
    ]);
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['user-direct', 'user-head']);
  });

  it('does not ask the directory when the step only has direct users', async () => {
    const usersForProcedureAssignments = jest.fn(async () => []);
    const resolved = await registry.resolve(
      event('procedure.assignment.created', {
        instanceId: 'instance-1',
        stepInstanceId: 'step-1',
        title: 'Duyệt',
        assigneeUserIds: ['user-direct'],
        assignments: [],
      }),
      directory({ usersForProcedureAssignments }),
    );
    expect(usersForProcedureAssignments).not.toHaveBeenCalled();
    expect(resolved?.recipients).toEqual(['user-direct']);
  });
});

describe('xoá/thu hồi tin: luật gỡ thông báo (thông báo chat cũ còn trong chuông vẫn được dọn)', () => {
  it('xoá tin trao đổi Workspace và trao đổi Quy trình có luật xoá thông báo riêng (xoá là xoá luôn)', async () => {
    const withdrawals = new NotificationWithdrawalRegistry(DEFAULT_NOTIFICATION_WITHDRAWALS);
    const workspace = withdrawals.find('workspace.chat-message.deleted', 1);
    expect(workspace).toMatchObject({ module: 'workspace', sourceType: 'workspace_chat_message', remove: true });
    expect(workspace?.messageId({ messageId: ' m-1 ' })).toBe('m-1');
    expect(workspace?.messageId({})).toBeUndefined();
    const procedure = withdrawals.find('procedure.comment.deleted', 1);
    expect(procedure).toMatchObject({ module: 'procedure', sourceType: 'procedure_comment', remove: true });
    expect(procedure?.messageId({ commentId: 'c-1' })).toBe('c-1');
    // Sự kiện xoá không tạo thông báo mới.
    await expect(registry.resolve(event('workspace.chat-message.deleted', { messageId: 'm-1' }), directory())).resolves.toBeUndefined();
    await expect(registry.resolve(event('procedure.comment.deleted', { commentId: 'c-1' }), directory())).resolves.toBeUndefined();
  });

  it('thông báo nhắc tên của hồ sơ Quy trình lưu id trao đổi trong data để luật xoá tìm ra (sự kiện cũ chỉ có mentionId vẫn gắn được)', async () => {
    const comment = await registry.resolve(
      event('procedure.mention.created', { mentionId: 'c-1', threadId: 'i-1', mentionedUserIds: ['u-2'], actorUserId: 'u-1' }),
      directory(),
    );
    expect(comment?.template.data).toEqual({ messageId: 'c-1', messageIds: ['c-1'] });
  });

  it('thu hồi tin chat có luật gỡ nội dung riêng, không tạo thông báo mới', async () => {
    const withdrawals = new NotificationWithdrawalRegistry(DEFAULT_NOTIFICATION_WITHDRAWALS);
    const rule = withdrawals.find('core.chat.message.recalled', 1);
    expect(rule).toMatchObject({
      module: 'chat',
      sourceType: 'core_chat_message',
      remove: true,
      title: 'Bạn được nhắc đến trong chat nội bộ',
      body: 'Có tin nhắn nhắc đến bạn.',
    });
    expect(rule?.messageId({ messageId: ' msg-1 ' })).toBe('msg-1');
    expect(rule?.messageId({ messageId: 5 })).toBeUndefined();
    await expect(registry.resolve(event('core.chat.message.recalled', { messageId: 'msg-1' }), directory())).resolves.toBeUndefined();
    const policyTypes = new Set(DEFAULT_NOTIFICATION_POLICIES.map((policy) => policy.eventType));
    expect(DEFAULT_NOTIFICATION_WITHDRAWALS.filter((item) => !item.alsoNotify && policyTypes.has(item.eventType))).toEqual([]);
  });
});

describe('session revocation', () => {
  it('has no notification policy: it only disconnects sockets', async () => {
    expect(DEFAULT_NOTIFICATION_POLICIES.map((policy) => policy.eventType)).not.toContain('identity.session.revoked');
    await expect(
      registry.resolve(event('identity.session.revoked', { userId: 'user-a', sessionId: 's1', reason: 'user-deleted' }), directory()),
    ).resolves.toBeUndefined();
  });
});

describe('hrm approval requests', () => {
  it('notifies everyone holding the approval permission of that request kind, except the requester', async () => {
    const usersWithPermission = jest.fn(async (permission: string) =>
      permission === 'hrm.request.approve' ? ['approver-1', 'requester'] : ['hr-manager', 'approver-1'],
    );
    const resolved = await registry.resolve(
      event('hrm.approval.requested', {
        requestId: 'request-1',
        approvalPermissions: ['hrm.request.approve', 'hrm.manage'],
        summary: 'Đơn nghỉ phép của Nguyễn Văn A đang chờ bạn phê duyệt.',
        actorUserId: 'requester',
      }),
      directory({ usersWithPermission }),
    );
    expect(usersWithPermission).toHaveBeenCalledWith('hrm.request.approve');
    expect(usersWithPermission).toHaveBeenCalledWith('hrm.manage');
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['approver-1', 'hr-manager']);
    expect(resolved?.template.body).toBe('Đơn nghỉ phép của Nguyễn Văn A đang chờ bạn phê duyệt.');
    expect(resolved?.template.deepLink).toBe('/modules/hrm/approvals?request=request-1');
  });

  it('also notifies the assigned manager and backup who hold no approval permission, once each', async () => {
    const resolved = await registry.resolve(
      event('hrm.approval.requested', {
        requestId: 'request-1',
        approvalPermissions: ['hrm.request.approve', 'hrm.manage'],
        recipientUserIds: ['manager-1', 'backup-1', 'approver-1'],
        summary: 'Đơn nghỉ phép của Nguyễn Văn A đang chờ bạn phê duyệt.',
        actorUserId: 'requester',
      }),
      directory({ usersWithPermission: jest.fn(async () => ['approver-1', 'requester']) }),
    );
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['approver-1', 'backup-1', 'manager-1']);
  });

  it('notifies a superior with the approve permission only when the request is in their scope, never a holder outside it', async () => {
    const usersWithPermission = jest.fn(async (permission: string) =>
      permission === 'hrm.request.approve'
        ? ['boss-1', 'peer-with-permission']
        : permission === 'hrm.request.approve.all'
          ? ['hr-all']
          : [],
    );
    const resolved = await registry.resolve(
      event('hrm.approval.requested', {
        requestId: 'request-1',
        approvalPermissions: ['hrm.request.approve.all', 'hrm.manage'],
        scopePermissions: ['hrm.request.approve'],
        scopeUserIds: ['boss-1', 'boss-2'],
        recipientUserIds: ['manager-1'],
        actorUserId: 'requester',
      }),
      directory({ usersWithPermission }),
    );
    // boss-2 là cấp trên nhưng không giữ quyền duyệt; peer-with-permission giữ quyền nhưng đơn ngoài phạm vi của họ.
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['boss-1', 'hr-all', 'manager-1']);
  });

  it('báo người nộp khi đơn được hủy phê duyệt (kèm lý do) hoặc bị người duyệt chỉnh sửa, mỗi lần một thông báo, không báo người thao tác', async () => {
    const returned = await registry.resolve(
      event('hrm.request.reopened', {
        requestId: 'request-1',
        requestKind: 'ot',
        recipientUserIds: ['requester', 'manager'],
        actorUserId: 'manager',
        summary: 'Đơn làm thêm giờ của bạn đã được hủy phê duyệt và chuyển về chờ duyệt: Nhập nhầm giờ',
        deepLink: '/modules/hrm/requests?request=request-1',
      }),
      directory(),
    );
    expect([...(returned?.recipients ?? [])]).toEqual(['requester']);
    expect(returned?.template).toMatchObject({
      title: 'Đơn của bạn đã được hủy phê duyệt',
      body: 'Đơn làm thêm giờ của bạn đã được hủy phê duyệt và chuyển về chờ duyệt: Nhập nhầm giờ',
      deepLink: '/modules/hrm/requests?request=request-1',
      sourceId: 'request-1:10000000-0000-4000-8000-000000000001',
    });
    const revised = await registry.resolve(
      event('hrm.request.revised', { requestId: 'request-1', recipientUserIds: ['requester'], actorUserId: 'manager' }),
      directory(),
    );
    expect(revised?.template).toMatchObject({
      title: 'Đơn của bạn đã được chỉnh sửa',
      body: 'Người duyệt đã chỉnh sửa đơn của bạn.',
      deepLink: '/modules/hrm/requests',
    });
  });

  it('báo chủ đơn và các người duyệt khác khi đơn đã duyệt được chỉnh sửa, mở đúng đơn, không báo người sửa', async () => {
    const edited = await registry.resolve(
      event('hrm.request.edited_after_approval', {
        requestId: 'request-1',
        requestKind: 'business_trip',
        recipientUserIds: ['requester', 'manager'],
        actorUserId: 'manager',
        summary: 'Quản lý đã chỉnh sửa đơn công tác của bạn sau khi duyệt: Nơi công tác: Hà Nội → Đà Nẵng.',
        deepLink: '/modules/hrm/requests?request=request-1',
      }),
      directory(),
    );
    expect([...(edited?.recipients ?? [])]).toEqual(['requester']);
    expect(edited?.template).toMatchObject({
      title: 'Đơn đã duyệt được chỉnh sửa',
      body: 'Quản lý đã chỉnh sửa đơn công tác của bạn sau khi duyệt: Nơi công tác: Hà Nội → Đà Nẵng.',
      deepLink: '/modules/hrm/requests?request=request-1',
      sourceId: 'request-1:10000000-0000-4000-8000-000000000001',
    });
  });

  it('also notifies the assigned approvers when the requester replies on the thread', async () => {
    const resolved = await registry.resolve(
      event('hrm.request.comment.to-approvers', {
        requestId: 'request-1',
        commentId: 'comment-1',
        approvalPermissions: ['hrm.request.approve', 'hrm.manage'],
        recipientUserIds: ['backup-1'],
        actorUserId: 'requester',
      }),
      directory({ usersWithPermission: jest.fn(async () => []) }),
    );
    expect([...(resolved?.recipients ?? [])]).toEqual(['backup-1']);
  });

  it('also notifies the assigned manager and backup even when they hold no approval permission', async () => {
    const usersWithPermission = jest.fn(async () => ['hr-manager']);
    const resolved = await registry.resolve(
      event('hrm.approval.requested', {
        requestId: 'request-1',
        approvalPermissions: ['hrm.request.approve', 'hrm.manage'],
        recipientUserIds: ['direct-manager', 'backup', 'requester'],
        summary: 'Đơn nghỉ phép của Nguyễn Văn A đang chờ bạn phê duyệt.',
        actorUserId: 'requester',
      }),
      directory({ usersWithPermission }),
    );
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['backup', 'direct-manager', 'hr-manager']);
  });

  it('notifies the assigned approvers when the requester replies in the thread', async () => {
    const resolved = await registry.resolve(
      event('hrm.request.comment.to-approvers', {
        requestId: 'request-1',
        commentId: 'comment-1',
        approvalPermissions: ['hrm.request.approve', 'hrm.manage'],
        recipientUserIds: ['backup'],
        actorUserId: 'requester',
      }),
      directory({ usersWithPermission: jest.fn(async () => []) }),
    );
    expect(resolved?.recipients).toEqual(['backup']);
  });

  it('notifies again when the same request is resubmitted', async () => {
    const make = (eventId: string) =>
      registry.resolve(
        { ...event('hrm.approval.requested', { requestId: 'request-1', approvalPermissions: ['hrm.request.approve'] }), id: eventId },
        directory({ usersWithPermission: jest.fn(async () => ['approver-1']) }),
      );
    const first = await make('10000000-0000-4000-8000-0000000000a1');
    const second = await make('10000000-0000-4000-8000-0000000000a2');
    expect(first?.template.sourceId).not.toBe(second?.template.sourceId);
  });
});

describe('workspace work item completion', () => {
  it('tells the assigner and the assignee, but not whoever closed it', async () => {
    const resolved = await registry.resolve(
      event('workspace.work-item.completed', {
        workItemId: 'item-1',
        projectId: 'project-1',
        title: 'Lập báo cáo',
        recipientUserIds: ['creator', 'assignee'],
        actorUserId: 'assignee',
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['creator']);
    expect(resolved?.template.title).toBe('Công việc đã hoàn thành');
    expect(resolved?.template.body).toBe('Lập báo cáo');
  });

  it('uses a new source each time the item is closed again', async () => {
    const make = (eventId: string) =>
      registry.resolve(
        { ...event('workspace.work-item.completed', { workItemId: 'item-1', recipientUserIds: ['creator'] }), id: eventId },
        directory(),
      );
    const first = await make('10000000-0000-4000-8000-0000000000b1');
    const second = await make('10000000-0000-4000-8000-0000000000b2');
    expect(first?.template.sourceId).not.toBe(second?.template.sourceId);
  });
});

describe('workspace work item reopened', () => {
  const payload = {
    workItemId: 'item-1',
    projectId: 'project-1',
    code: 'CV001',
    title: 'Lập báo cáo',
    reason: 'Chủ nhiệm đã chuyển công việc CV002 vào làm việc con của công việc này.',
    recipientUserIds: ['creator', 'assignee', 'actor'],
    actorUserId: 'actor',
  };

  it('báo người giao và người thực hiện, không báo người vừa thao tác, kèm lý do', async () => {
    const resolved = await registry.resolve(event('workspace.work-item.reopened', payload), directory());
    expect(resolved?.recipients).toEqual(['creator', 'assignee']);
    expect(resolved?.template.title).toBe('Công việc được mở lại');
    expect(resolved?.template.body).toContain('CV001');
    expect(resolved?.template.body).toContain('Chủ nhiệm đã chuyển công việc CV002');
    expect(resolved?.template.deepLink).toContain('work-item/item-1');
  });

  it('mỗi lần mở lại là một thông báo riêng', async () => {
    const make = (eventId: string) =>
      registry.resolve({ ...event('workspace.work-item.reopened', payload), id: eventId }, directory());
    const first = await make('10000000-0000-4000-8000-0000000000c1');
    const second = await make('10000000-0000-4000-8000-0000000000c2');
    expect(first?.template.sourceId).not.toBe(second?.template.sourceId);
  });
});

describe('hrm request status changes', () => {
  const resolve = (eventId: string, status: string) =>
    registry.resolve(
      {
        ...event('hrm.request.status-changed', { requestId: 'request-1', requesterUserId: 'requester', status }),
        id: eventId,
      },
      directory(),
    );

  it('notifies the requester on every status change, not only the first one', async () => {
    const approved = await resolve('10000000-0000-4000-8000-0000000000c1', 'APPROVED');
    const cancelled = await resolve('10000000-0000-4000-8000-0000000000c2', 'CANCELLED');
    expect(approved?.recipients).toEqual(['requester']);
    expect(cancelled?.recipients).toEqual(['requester']);
    expect(approved?.template.sourceId).not.toBe(cancelled?.template.sourceId);
  });

  it.each([
    ['OT', 'APPROVED', 'Đơn làm thêm giờ của bạn đã được phê duyệt.'],
    ['LEAVE', 'REJECTED', 'Đơn nghỉ phép của bạn đã bị từ chối.'],
    ['SHIFT_CHANGE', 'PEER_CONFIRMED', 'Đơn đổi ca của bạn đã được đồng nghiệp xác nhận, đang chờ phê duyệt.'],
    ['CUSTOM', 'PENDING', 'Đơn của bạn đang chờ phê duyệt.'],
    ['OT', 'SOMETHING_NEW', 'Đơn làm thêm giờ của bạn đã đổi trạng thái.'],
  ])('báo người gửi bằng câu tiếng Việt: %s %s', async (requestKind, status, body) => {
    const resolved = await registry.resolve(
      event('hrm.request.status-changed', { requestId: 'request-1', requesterUserId: 'requester', requestKind, status }),
      directory(),
    );
    expect(resolved?.template.body).toBe(body);
  });
});

describe('nhắc người duyệt đơn HRM', () => {
  it('báo đúng người trong sự kiện, mỗi ngày một thông báo, mở màn Duyệt đơn', async () => {
    const resolved = await registry.resolve(
      event('hrm.approval.reminder', {
        recipientUserIds: ['manager'],
        date: '2026-12-09',
        summary: 'Bạn còn 3 đơn chờ duyệt: 2 làm thêm giờ, 1 công tác. Đơn cũ nhất gửi từ 3 ngày trước.',
        actorUserId: null,
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['manager']);
    expect(resolved?.template).toEqual({
      title: 'Đơn chờ bạn duyệt',
      body: 'Bạn còn 3 đơn chờ duyệt: 2 làm thêm giờ, 1 công tác. Đơn cũ nhất gửi từ 3 ngày trước.',
      deepLink: '/modules/hrm/approvals',
      sourceType: 'hrm_approval_reminder',
      sourceId: '2026-12-09',
    });
  });
});

describe('nhắc nhân viên sửa công tháng trước', () => {
  it('báo đúng người, mỗi tháng một thông báo, mở Công của tôi ở tháng được nhắc', async () => {
    const resolved = await registry.resolve(
      event('hrm.timesheet.fix-due', {
        recipientUserIds: ['staff'],
        month: '2026-11',
        title: 'Công tháng 11 cần sửa',
        summary: 'Tháng 11 còn 2 ngày công của bạn thiếu chấm ra: 12/11 và 19/11.',
        actorUserId: null,
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['staff']);
    expect(resolved?.policy).toMatchObject({ module: 'hrm', category: 'deadline', priority: 'actionable' });
    expect(resolved?.template).toEqual({
      title: 'Công tháng 11 cần sửa',
      body: 'Tháng 11 còn 2 ngày công của bạn thiếu chấm ra: 12/11 và 19/11.',
      deepLink: '/modules/hrm/my-work?month=2026-11',
      sourceType: 'hrm_timesheet_fix_due',
      sourceId: '2026-11',
    });
  });
});

describe('finance notifications', () => {
  const approvalPermissions = ['finance.payment.approve', 'finance.manage'];

  it('báo đúng người có quyền duyệt loại phiếu (kể cả quản trị Tài chính), không báo chính người lập', async () => {
    const usersWithPermission = jest.fn(async (permission: string) =>
      permission === 'finance.payment.approve' ? ['chief-accountant', 'creator'] : ['finance-admin', 'chief-accountant'],
    );
    const resolved = await registry.resolve(
      event('finance.approval.requested', {
        voucherId: 'voucher-1',
        approvalPermissions,
        summary: 'Phiếu chi PC_1_10_2026 (750.000 đ) do An lập đang chờ bạn phê duyệt: Mua bàn ghế',
        deepLink: '/modules/finance/payments/voucher-1',
        actorUserId: 'creator',
      }),
      directory({ usersWithPermission }),
    );
    expect(usersWithPermission).toHaveBeenCalledWith('finance.payment.approve');
    expect(usersWithPermission).toHaveBeenCalledWith('finance.manage');
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['chief-accountant', 'finance-admin']);
    expect(resolved?.policy.module).toBe('finance');
    expect(resolved?.policy.priority).toBe('actionable');
    expect(resolved?.template.title).toBe('Có phiếu cần phê duyệt');
    expect(resolved?.template.deepLink).toBe('/modules/finance/payments/voucher-1');
  });

  it('phiếu bị từ chối rồi gửi lại thì báo lại (mỗi lần gửi một nguồn riêng)', async () => {
    const make = (eventId: string) =>
      registry.resolve(
        { ...event('finance.approval.requested', { voucherId: 'voucher-1', approvalPermissions }), id: eventId },
        directory({ usersWithPermission: jest.fn(async () => ['chief-accountant']) }),
      );
    const first = await make('10000000-0000-4000-8000-0000000000b1');
    const second = await make('10000000-0000-4000-8000-0000000000b2');
    expect(first?.template.sourceId).not.toBe(second?.template.sourceId);
  });

  it('kết quả xử lý báo người lập, không báo người vừa thao tác, và nêu lý do', async () => {
    const payload = {
      voucherId: 'voucher-1',
      requesterUserId: 'creator',
      title: 'Phiếu bị từ chối',
      summary: 'Phiếu chi PC_1_10_2026 (750.000 đ) bị từ chối bởi Kế toán trưởng. Ghi chú: Thiếu hoá đơn',
      deepLink: '/modules/finance/payments/voucher-1',
    };
    const toCreator = await registry.resolve(event('finance.voucher.status-changed', { ...payload, actorUserId: 'chief-accountant' }), directory());
    expect(toCreator?.recipients).toEqual(['creator']);
    expect(toCreator?.template.title).toBe('Phiếu bị từ chối');
    expect(toCreator?.template.body).toContain('Thiếu hoá đơn');

    const selfCancel = await registry.resolve(event('finance.voucher.status-changed', { ...payload, actorUserId: 'creator' }), directory());
    expect(selfCancel?.recipients).toEqual([]);
  });

  it('phiếu đã duyệt nhưng chưa ghi sổ được: báo người lập và người duyệt, mức bắt buộc', async () => {
    const summary = 'Phiếu chi PC_1_10_2026 (9.000.000 đ) đã được quy trình duyệt nhưng chưa ghi sổ được: Số dư không đủ';
    const toCreator = await registry.resolve(event('finance.voucher.needs-attention', { voucherId: 'v', recipientUserIds: ['creator'], summary }), directory());
    expect(toCreator?.recipients).toEqual(['creator']);
    expect(toCreator?.policy.priority).toBe('required');
    const usersWithPermission = jest.fn(async () => ['chief-accountant']);
    const toApprovers = await registry.resolve(
      event('finance.voucher.needs-attention-approvers', { voucherId: 'v', approvalPermissions, summary }),
      directory({ usersWithPermission }),
    );
    expect(toApprovers?.recipients).toEqual(['chief-accountant']);
    expect(toApprovers?.template.body).toContain('Số dư không đủ');
  });

  it('phiếu thu tự động từ CRM chờ ghi sổ: báo người duyệt phiếu thu, dùng tiêu đề riêng, không báo người đề nghị', async () => {
    const usersWithPermission = jest.fn(async (permission: string) =>
      permission === 'finance.receipt.approve' ? ['accountant', 'collector'] : ['finance-admin'],
    );
    const resolved = await registry.resolve(
      event('finance.approval.requested', {
        voucherId: 'voucher-1',
        approvalPermissions: ['finance.receipt.approve', 'finance.manage'],
        title: 'Phiếu thu từ CRM chờ ghi sổ',
        summary: 'Phiếu thu PT_1 (5.000.000 đ) từ lần thu RC-1 của CRM do An đề nghị đang chờ ghi sổ: Thu tiền',
        deepLink: '/modules/finance/receipts/voucher-1',
        actorUserId: 'collector',
      }),
      directory({ usersWithPermission }),
    );
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['accountant', 'finance-admin']);
    expect(resolved?.template.title).toBe('Phiếu thu từ CRM chờ ghi sổ');
    expect(resolved?.template.deepLink).toBe('/modules/finance/receipts/voucher-1');
  });

  it('phiếu nguồn CRM đổi trạng thái không có người nhận (Tài chính để trống người lập)', async () => {
    const resolved = await registry.resolve(
      event('finance.voucher.status-changed', { voucherId: 'v', status: 'REVERSED', requesterUserId: null, actorUserId: 'accountant', sourceModule: 'crm' }),
      directory(),
    );
    expect(resolved?.recipients).toEqual([]);
  });

  it('thông báo tài chính được đăng ký để worker nhận sự kiện từ hàng đợi', () => {
    const types = new Set(DEFAULT_NOTIFICATION_POLICIES.map((policy) => policy.eventType));
    for (const type of ['finance.approval.requested', 'finance.voucher.status-changed', 'finance.voucher.needs-attention', 'finance.voucher.needs-attention-approvers'])
      expect(types.has(type)).toBe(true);
  });
});

describe('social notifications', () => {
  const author = 'user-author';
  const everyone = ['user-author', 'user-a', 'user-b', 'user-c'];
  const dir = () => directory({ allActiveUsers: jest.fn(async () => everyone) });
  const resolve = (type: string, payload: Record<string, unknown>) =>
    registry.resolve(event(type, payload), dir());

  it('tells the mentioned user who mentioned them and links to the post or comment', async () => {
    const inPost = await resolve('social.mention.created', {
      postId: 'p1', mentionedUserId: 'user-a', authorId: author, authorName: 'Lan',
    });
    expect(inPost?.recipients).toEqual(['user-a']);
    expect(inPost?.template.body).toBe('Lan đã nhắc bạn trong một bài viết.');
    expect(inPost?.template.deepLink).toBe('/modules/social/posts/p1');
    expect(inPost?.aggregationKey).toBe('social:mention:p1');

    const inComment = await resolve('social.mention.created', {
      postId: 'p1', commentId: 'c1', mentionedUserId: 'user-a', authorId: author, authorName: 'Lan',
    });
    expect(inComment?.template.body).toBe('Lan đã nhắc bạn trong một bình luận.');
    expect(inComment?.template.deepLink).toBe('/modules/social/posts/p1/comments/c1');
    expect(inComment?.aggregationKey).toBe('social:mention:c1');
  });

  it('does not notify users about their own mention', async () => {
    const resolved = await resolve('social.mention.created', {
      postId: 'p1', mentionedUserId: author, authorId: author,
    });
    expect(resolved?.recipients).toEqual([]);
  });

  it('notifies the post author and the parent comment author, never the commenter', async () => {
    const reply = await resolve('social.comment.created', {
      postId: 'p1', commentId: 'c2', postAuthorId: 'user-a', parentAuthorId: 'user-b', authorId: 'user-b', authorName: 'Bình',
    });
    expect(reply?.recipients).toEqual(['user-a']);
    expect(reply?.aggregationKey).toBe('social:comment:c2');
    expect(reply?.template.deepLink).toBe('/modules/social/posts/p1/comments/c2');

    const own = await resolve('social.comment.created', {
      postId: 'p1', commentId: 'c3', postAuthorId: author, authorId: author,
    });
    expect(own?.recipients).toEqual([]);

    const both = await resolve('social.comment.created', {
      postId: 'p1', commentId: 'c4', postAuthorId: 'user-a', parentAuthorId: 'user-a', authorId: 'user-c',
    });
    expect(both?.recipients).toEqual(['user-a']);
  });

  it('also notifies people who commented earlier in the post, once, never the commenter or the mentioned', async () => {
    const resolved = await resolve('social.comment.created', {
      postId: 'p1', commentId: 'c6', postAuthorId: 'user-a', authorId: 'user-d',
      participantUserIds: ['user-b', 'user-c', 'user-a', 'user-d'], mentionedUserIds: ['user-c'],
    });
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['user-a', 'user-b']);
  });

  it('tells the author when someone reacts to their post or comment, grouped per target', async () => {
    const onPost = await resolve('social.reaction.created', {
      postId: 'p1', targetAuthorId: 'user-a', authorId: 'user-b', authorName: 'Bình', reactionType: 'like',
    });
    expect(onPost?.recipients).toEqual(['user-a']);
    expect(onPost?.template).toMatchObject({ sourceType: 'social_post', sourceId: 'p1', deepLink: '/modules/social/posts/p1' });
    expect(onPost?.template.body).toContain('bài viết');
    expect(onPost?.aggregationKey).toBe('social:reaction:p1');

    const onComment = await resolve('social.reaction.created', {
      postId: 'p1', commentId: 'c1', targetAuthorId: 'user-a', authorId: 'user-b', authorName: 'Bình', reactionType: 'love',
    });
    expect(onComment?.template).toMatchObject({ sourceType: 'social_comment', sourceId: 'c1', deepLink: '/modules/social/posts/p1/comments/c1' });
    expect(onComment?.aggregationKey).toBe('social:reaction:c1');

    const self = await resolve('social.reaction.created', {
      postId: 'p1', targetAuthorId: 'user-a', authorId: 'user-a', reactionType: 'like',
    });
    expect(self?.recipients).toEqual([]);
  });

  it('skips users already notified by a mention of the same comment', async () => {
    const resolved = await resolve('social.comment.created', {
      postId: 'p1', commentId: 'c5', postAuthorId: 'user-a', parentAuthorId: 'user-b', authorId: 'user-c',
      mentionedUserIds: ['user-a'],
    });
    expect(resolved?.recipients).toEqual(['user-b']);
  });

  it('notifies all active users except the author for announcements and @all posts only', async () => {
    const announcement = await resolve('social.post.published', {
      postId: 'p1', authorId: author, authorName: 'Lan', title: 'Lịch nghỉ lễ', kind: 'announcement', mentionsAll: false,
    });
    expect(announcement?.recipients).toEqual(['user-a', 'user-b', 'user-c']);
    expect(announcement?.template.body).toBe('Lan đã đăng thông báo: Lịch nghỉ lễ');
    expect(announcement?.aggregationKey).toBe('social:post:p1');

    const mentionAll = await resolve('social.post.published', {
      postId: 'p2', authorId: author, kind: 'post', mentionsAll: true,
    });
    expect(mentionAll?.recipients).toHaveLength(3);

    const plain = await resolve('social.post.published', {
      postId: 'p3', authorId: author, kind: 'post', mentionsAll: false,
    });
    expect(plain?.recipients).toEqual([]);
  });

  it('does not repeat the announcement for users mentioned in the post', async () => {
    const resolved = await resolve('social.post.published', {
      postId: 'p4', authorId: author, kind: 'announcement', mentionsAll: false, mentionedUserIds: ['user-b'],
    });
    expect(resolved?.recipients).toEqual(['user-a', 'user-c']);
  });
});

describe('social P2 notifications', () => {
  const everyone = ['user-author', 'user-a', 'user-b'];
  const dir = (overrides: Partial<RecipientDirectory> = {}) =>
    directory({ allActiveUsers: jest.fn(async () => everyone), ...overrides });
  const resolve = (type: string, payload: Record<string, unknown>, overrides: Partial<RecipientDirectory> = {}) =>
    registry.resolve(event(type, payload), dir(overrides));

  it('notifies the whole company about a wall post that needs a read confirmation', async () => {
    const resolved = await resolve('social.post.published', {
      postId: 'p1', authorId: 'user-author', authorName: 'Lan', kind: 'post', mentionsAll: false,
      title: 'Nội quy mới', requiresReadConfirmation: true,
    });
    expect(resolved?.recipients).toEqual(['user-a', 'user-b']);
    expect(resolved?.template.title).toBe('Bài viết cần xác nhận đã đọc');
    expect(resolved?.template.body).toBe('Lan đã đăng bài viết: Nội quy mới. Vui lòng xác nhận đã đọc.');
  });

  it('notifies only the listed members for a group announcement and never the whole company', async () => {
    const allActiveUsers = jest.fn(async () => everyone);
    const resolved = await resolve(
      'social.post.published',
      {
        postId: 'p2', authorId: 'user-author', authorName: 'Lan', kind: 'announcement', mentionsAll: false,
        groupId: 'g1', groupName: 'Dự án A', recipientUserIds: ['user-a'],
      },
      { allActiveUsers },
    );
    expect(resolved?.recipients).toEqual(['user-a']);
    expect(resolved?.template.body).toBe('Lan đã đăng thông báo trong nhóm "Dự án A".');
    expect(allActiveUsers).not.toHaveBeenCalled();
  });

  it('does not notify for a plain group post, even with @all', async () => {
    const resolved = await resolve('social.post.published', {
      postId: 'p3', authorId: 'user-author', kind: 'post', mentionsAll: true,
      groupId: 'g1', groupName: 'Dự án A', recipientUserIds: ['user-a'],
    });
    expect(resolved?.recipients).toEqual([]);
  });

  it('notifies moderators of a pending post with a repeatable source id', async () => {
    const usersWithPermission = jest.fn(async () => ['user-a', 'user-author']);
    const resolved = await resolve(
      'social.post.pending',
      { postId: 'p4', authorId: 'user-author', authorName: 'Lan', title: 'Báo cáo quý' },
      { usersWithPermission },
    );
    expect(usersWithPermission).toHaveBeenCalledWith('social.post.moderate');
    expect(resolved?.recipients).toEqual(['user-a']);
    expect(resolved?.template.deepLink).toBe('/modules/social/pending');
    expect(resolved?.template.sourceId).toBe('p4:10000000-0000-4000-8000-000000000001');
  });

  it('tells the author a post was approved or rejected with the reason', async () => {
    const approved = await resolve('social.post.moderated', {
      postId: 'p5', authorId: 'user-a', moderatorId: 'user-b', decision: 'approved', title: 'Báo cáo quý',
    });
    expect(approved?.recipients).toEqual(['user-a']);
    expect(approved?.template.title).toBe('Bài viết đã được duyệt');
    expect(approved?.template.deepLink).toBe('/modules/social/posts/p5');

    const rejected = await resolve('social.post.moderated', {
      postId: 'p5', authorId: 'user-a', moderatorId: 'user-b', decision: 'rejected', reason: 'Thiếu số liệu',
    });
    expect(rejected?.template.title).toBe('Bài viết bị từ chối');
    expect(rejected?.template.body).toBe('Bài viết của bạn bị từ chối: Thiếu số liệu');
    expect(rejected?.template.deepLink).toBe('/modules/social/pending?tab=rejected');
  });

  it('notifies a user added to a group but leaves approved requests to the decision notification', async () => {
    const invited = await resolve('social.group.member.added', {
      groupId: 'g1', groupName: 'Dự án A', userId: 'user-a', addedBy: 'user-b', addedByName: 'Bình', via: 'invited',
    });
    expect(invited?.recipients).toEqual(['user-a']);
    expect(invited?.template.body).toBe('Bình đã thêm bạn vào nhóm "Dự án A".');
    expect(invited?.template.deepLink).toBe('/modules/social/groups/g1');

    const approved = await resolve('social.group.member.added', {
      groupId: 'g1', groupName: 'Dự án A', userId: 'user-a', addedBy: 'user-b', addedByName: 'Bình', via: 'approved',
    });
    expect(approved?.recipients).toEqual([]);
  });

  it('notifies group admins of a join request and the requester of the decision', async () => {
    const requested = await resolve('social.group.join.requested', {
      groupId: 'g1', groupName: 'Dự án A', requestId: 'r1', requesterId: 'user-a', requesterName: 'An',
      adminUserIds: ['user-b', 'user-a'],
    });
    expect(requested?.recipients).toEqual(['user-b']);
    expect(requested?.template.deepLink).toBe('/modules/social/groups/g1/requests');

    const approved = await resolve('social.group.join.decided', {
      groupId: 'g1', groupName: 'Dự án A', requestId: 'r1', requesterId: 'user-a', decision: 'approved', decidedBy: 'user-b',
    });
    expect(approved?.recipients).toEqual(['user-a']);
    expect(approved?.template.title).toBe('Yêu cầu tham gia nhóm đã được duyệt');

    const rejected = await resolve('social.group.join.decided', {
      groupId: 'g1', groupName: 'Dự án A', requestId: 'r2', requesterId: 'user-a', decision: 'rejected', decidedBy: 'user-b',
    });
    expect(rejected?.template.title).toBe('Yêu cầu tham gia nhóm bị từ chối');
  });
});

describe('social P2 visibility and report notifications', () => {
  const resolve = (type: string, payload: Record<string, unknown>, overrides: Partial<RecipientDirectory> = {}) =>
    registry.resolve(
      event(type, payload),
      directory({ allActiveUsers: jest.fn(async () => ['user-a', 'user-b']), ...overrides }),
    );

  it('does not announce a post whose visibility is narrower than the company', async () => {
    const narrow = await resolve('social.post.published', {
      postId: 'p1', authorId: 'user-author', kind: 'announcement', mentionsAll: true, visibility: 'unit',
    });
    expect(narrow?.recipients).toEqual([]);
    const company = await resolve('social.post.published', {
      postId: 'p2', authorId: 'user-author', kind: 'announcement', mentionsAll: false, visibility: 'company',
    });
    expect(company?.recipients).toEqual(['user-a', 'user-b']);
  });

  it('sends a report of a public group to its admins and to every moderator', async () => {
    const usersWithPermission = jest.fn(async () => ['user-m', 'user-r']);
    const resolved = await resolve(
      'social.report.created',
      {
        reportId: 'r1', targetType: 'post', targetId: 'p1', reporterId: 'user-r', reporterName: 'Rin',
        groupId: 'g1', groupName: 'Dự án A', groupPrivacy: 'public', recipientUserIds: ['user-g'],
      },
      { usersWithPermission },
    );
    expect(usersWithPermission).toHaveBeenCalledWith('social.post.moderate');
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['user-g', 'user-m']);
    expect(resolved?.template.deepLink).toBe('/modules/social/groups/g1/reports?report=r1');
  });

  it('keeps a report of a private group away from moderators', async () => {
    const usersWithPermission = jest.fn(async () => ['user-m']);
    const resolved = await resolve(
      'social.report.created',
      {
        reportId: 'r2', targetType: 'comment', targetId: 'c1', reporterId: 'user-r', reporterName: 'Rin',
        groupId: 'g2', groupPrivacy: 'private', recipientUserIds: ['user-g'],
      },
      { usersWithPermission },
    );
    expect(usersWithPermission).not.toHaveBeenCalled();
    expect(resolved?.recipients).toEqual(['user-g']);
  });

  it('sends a company wall report to moderators and links to the pending reports tab', async () => {
    const resolved = await resolve(
      'social.report.created',
      { reportId: 'r3', targetType: 'post', targetId: 'p3', reporterId: 'user-r', reporterName: 'Rin' },
      { usersWithPermission: jest.fn(async () => ['user-m', 'user-r']) },
    );
    expect(resolved?.recipients).toEqual(['user-m']);
    expect(resolved?.template.deepLink).toBe('/modules/social/pending?tab=reports&report=r3');
  });
});

describe('nhắc hoạt động Bán hàng', () => {
  it.each(['crm.activity.due-soon', 'crm.activity.overdue'])('%s báo người được giao, mở đúng hoạt động', async (type) => {
    const resolved = await registry.resolve(
      event(type, { activityId: 'act-1', title: 'Gọi lại khách', dueAt: '2026-10-05T02:30:00.000Z', assigneeUserId: 'user-b' }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-b']);
    expect(resolved?.policy.module).toBe('crm');
    expect(resolved?.template.title).toBe(type.endsWith('overdue') ? 'Hoạt động bán hàng đã quá hạn' : 'Hoạt động bán hàng sắp đến hạn');
    expect(resolved?.template.body).toBe('Gọi lại khách (hạn 05/10/2026 09:30)');
    expect(resolved?.template.deepLink).toBe('/modules/crm#activities/act-1');
  });
});


describe('báo giá Bán hàng', () => {
  it('cần duyệt: báo người trong payload, mở đúng báo giá, không báo chính người gửi', async () => {
    const resolved = await registry.resolve(
      event('crm.quote.approval-requested', {
        quoteId: 'q-1',
        quoteCode: 'BG2600001',
        versionNo: 1,
        recipientUserIds: ['user-tn', 'user-nv'],
        actorUserId: 'user-nv',
        summary: 'Báo giá BG2600001 (Công ty A) cần duyệt: Dòng 1 (CAP): Chiết khấu vượt hạn mức vai trò nhân viên (12% > 5%).',
        deepLink: '/modules/crm#quotes/q-1',
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-tn']);
    expect(resolved?.policy.module).toBe('crm');
    expect(resolved?.template.title).toBe('Báo giá cần duyệt');
    expect(resolved?.template.deepLink).toBe('/modules/crm#quotes/q-1');
  });

  it.each(['crm.quote.approval-decided', 'crm.quote.expired'])('%s báo người gửi hoặc người phụ trách', async (type) => {
    const resolved = await registry.resolve(
      event(type, { quoteId: 'q-2', versionNo: 2, recipientUserIds: ['user-nv'], actorUserId: null, summary: 'Báo giá BG2600002 đã hết hạn hiệu lực.', deepLink: '/modules/crm#quotes/q-2' }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-nv']);
    expect(resolved?.template.body).toBe('Báo giá BG2600002 đã hết hạn hiệu lực.');
  });
});

describe('người theo dõi báo giá Bán hàng', () => {
  it('crm.quote.status-changed báo người theo dõi trong payload, không báo người thao tác, nguồn thông báo theo trạng thái', async () => {
    const resolved = await registry.resolve(
      event('crm.quote.status-changed', {
        quoteId: 'q-3',
        versionNo: 1,
        toStatus: 'SENT',
        recipientUserIds: ['user-follow', 'user-nv'],
        actorUserId: 'user-nv',
        summary: 'Báo giá BG2600003 (phiên bản 1) chuyển sang "Đã gửi khách".',
        deepLink: '/modules/crm#quotes/q-3',
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-follow']);
    expect(resolved?.policy.module).toBe('crm');
    expect(resolved?.template.title).toBe('Báo giá bạn theo dõi có thay đổi');
    expect(resolved?.template.sourceId).toBe('q-3:1:crm.quote.status-changed:SENT');
    expect(resolved?.template.deepLink).toBe('/modules/crm#quotes/q-3');
  });
});

describe('hợp đồng, đơn bán Bán hàng', () => {
  it('crm.contract.expiring báo người phụ trách hợp đồng, mở đúng hợp đồng', async () => {
    const resolved = await registry.resolve(
      event('crm.contract.expiring', {
        contractId: 'k-1', contractCode: 'HD2600001', endDate: '2026-11-26', ownerUserId: 'user-owner', daysLeft: 30,
        summary: 'Hợp đồng HD2600001 hết hạn ngày 26/11/2026, còn 30 ngày.', deepLink: '/modules/crm#contracts/k-1',
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-owner']);
    expect(resolved?.policy.module).toBe('crm');
    expect(resolved?.template.title).toBe('Hợp đồng sắp hết hạn');
    expect(resolved?.template.deepLink).toBe('/modules/crm#contracts/k-1');
  });

  it.each([
    ['crm.delivery.late', { deliveryId: 'd-1', plannedDate: '2026-10-26' }, 'Đợt giao hàng bị trễ'],
    ['crm.order.reservation-lost', { orderId: 'o-1', reservationCode: 'R1' }, 'Đơn bán mất phần giữ hàng'],
    ['crm.contract.reservation-lost', { contractId: 'k-1', reservationCode: 'R2' }, 'Hợp đồng mất phần giữ hàng'],
    ['crm.contract.reservation-released', { contractId: 'k-1', reservationCode: 'R3' }, 'Đã nhả phần giữ hàng của hợp đồng'],
    ['crm.order.credit-approval-redirected', { orderId: 'o-1', creditRequestId: 'q-1' }, 'Duyệt vượt hạn mức chuyển sang duyệt trực tiếp'],
  ])('%s báo người phụ trách trong payload', async (type, extra, title) => {
    const resolved = await registry.resolve(
      event(type, { ...extra, recipientUserIds: ['user-owner'], actorUserId: null, summary: 'Nội dung.', deepLink: '/modules/crm#orders/o-1' }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-owner']);
    expect(resolved?.template.title).toBe(title);
    expect(resolved?.template.body).toBe('Nội dung.');
  });

  it.each([
    [
      'crm.delivery.issued',
      { deliveryId: 'd-1', documentId: 'doc-1', attention: false, title: 'Kho đã xuất đợt giao' },
      'Kho đã xuất đợt giao',
      'd-1:crm.delivery.issued:doc-1',
    ],
    [
      'crm.delivery.issued',
      { deliveryId: 'd-1', documentId: 'doc-2', attention: true },
      'Kho đã xuất hàng của đơn đã huỷ',
      'd-1:crm.delivery.issued:doc-2',
    ],
    ['crm.delivery.issue-cancelled', { deliveryId: 'd-1', documentId: 'doc-1' }, 'Kho đã huỷ yêu cầu xuất', 'd-1:crm.delivery.issue-cancelled:doc-1'],
    [
      'crm.delivery.return-requested',
      { deliveryId: 'd-1', returnDocumentId: 'pn-1' },
      'Đã yêu cầu Kho nhập trả hàng',
      'd-1:crm.delivery.return-requested:pn-1',
    ],
    ['crm.delivery.returned', { deliveryId: 'd-1', returnDocumentId: 'pn-1' }, 'Kho đã nhập trả hàng', 'd-1:crm.delivery.returned:pn-1'],
    [
      'crm.delivery.return-cancelled',
      { deliveryId: 'd-1', returnDocumentId: 'pn-1' },
      'Kho đã huỷ phiếu nhập trả',
      'd-1:crm.delivery.return-cancelled:pn-1',
    ],
  ])('%s báo người phụ trách đơn, mở đúng đơn', async (type, extra, title, sourceId) => {
    const resolved = await registry.resolve(
      event(type, { ...extra, recipientUserIds: ['user-owner'], actorUserId: 'user-kho', summary: 'Nội dung.', deepLink: '/modules/crm#orders/o-1' }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-owner']);
    expect(resolved?.policy.module).toBe('crm');
    expect(resolved?.template).toMatchObject({ title, body: 'Nội dung.', deepLink: '/modules/crm#orders/o-1', sourceType: 'crm_delivery', sourceId });
  });

  it.each([
    ['crm.receivable.overdue', { entryId: 'e-1', customerId: 'c-1', dueDate: '2026-10-01' }, 'Khoản phải thu quá hạn', 'e-1:crm.receivable.overdue:2026-10-01'],
    ['crm.customer.credit-exceeded', { customerId: 'c-1', creditLimit: 100 }, 'Khách hàng vượt hạn mức công nợ', 'c-1:crm.customer.credit-exceeded:100'],
  ])('%s báo người phụ trách khách và kế toán công nợ, mở sổ công nợ', async (type, extra, title, sourceId) => {
    const resolved = await registry.resolve(
      event(type, {
        ...extra,
        recipientUserIds: ['user-owner', 'user-kt'],
        actorUserId: null,
        summary: 'Khách KH001 còn nợ quá hạn.',
        deepLink: '/modules/crm#receivables/c-1',
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-owner', 'user-kt']);
    expect(resolved?.policy.module).toBe('crm');
    expect(resolved?.template.title).toBe(title);
    expect(resolved?.template.deepLink).toBe('/modules/crm#receivables/c-1');
    expect(resolved?.template.sourceId).toBe(sourceId);
  });
});

describe('Văn thư', () => {
  const base = {
    letterId: 'letter-1',
    incomingNo: '41/CVĐ',
    actorUserId: 'user-clerk',
    summary: 'Lê Thu Hà trình công văn 41/CVĐ · Yêu cầu giải trình.',
    deepLink: '/modules/correspondence#letters/letter-1',
  };

  it.each([
    ['correspondence.letter.assigned', 'Phòng bạn được giao xử lý công văn', 'actionable'],
    ['correspondence.letter.handler-assigned', 'Bạn được phân công xử lý công văn', 'actionable'],
    ['correspondence.letter.step-assigned', 'Công văn chờ bạn duyệt', 'actionable'],
    ['correspondence.letter.returned', 'Công văn bị trả lại', 'actionable'],
    ['correspondence.letter.completed', 'Công văn đã hoàn tất, lưu trữ', 'informational'],
    ['correspondence.letter.published', 'Công văn đi đã ban hành', 'informational'],
    ['correspondence.letter.cancelled', 'Công văn đã bị huỷ', 'informational'],
    ['correspondence.letter.revoke-requested', 'Đề nghị huỷ công văn chờ bạn xác nhận', 'actionable'],
    ['correspondence.letter.revoke-rejected', 'Đề nghị huỷ công văn không được đồng ý', 'informational'],
    ['correspondence.letter.revoke-withdrawn', 'Đề nghị huỷ công văn đã được rút', 'informational'],
    ['correspondence.letter.reminded', 'Đôn đốc xử lý công văn', 'actionable'],
    ['correspondence.letter.addressed', 'Công văn gửi đích danh bạn', 'informational'],
    ['correspondence.letter.mentioned', 'Bạn được nhắc tên trong công văn', 'actionable'],
    ['correspondence.letter.commented', 'Trao đổi mới trong công văn', 'informational'],
    ['correspondence.letter.attached', 'Tệp mới trong công văn', 'informational'],
    ['correspondence.letter.responded', 'Phòng ban gửi kết quả công văn', 'informational'],
    ['correspondence.letter.archive-requested', 'Công văn chờ lưu trữ', 'actionable'],
    ['correspondence.letter.archived', 'Hồ sơ công văn đã lưu trữ', 'informational'],
  ])('%s báo người trong payload, không báo người thao tác, mở đúng công văn', async (type, title, priority) => {
    const resolved = await registry.resolve(
      event(type, { ...base, recipientUserIds: ['user-leader', 'user-clerk'], notifyPermissions: [] }),
      directory(),
    );
    expect(resolved?.policy.module).toBe('correspondence');
    expect(resolved?.policy.priority).toBe(priority);
    expect(resolved?.recipients).toEqual(['user-leader']);
    expect(resolved?.template).toMatchObject({
      title,
      body: base.summary,
      deepLink: '/modules/correspondence#letters/letter-1',
      sourceType: 'correspondence_letter',
    });
  });

  it.each([
    ['correspondence.letter.sent-to-clerk', 'correspondence.letter.register'],
    ['correspondence.letter.approved', 'correspondence.letter.publish'],
  ])('%s báo thêm người giữ quyền văn thư đi cùng sự kiện', async (type, permission) => {
    const usersWithPermission = jest.fn(async () => ['user-clerk-2', 'user-clerk']);
    const resolved = await registry.resolve(
      event(type, { ...base, recipientUserIds: ['user-author'], notifyPermissions: [permission] }),
      directory({ usersWithPermission }),
    );
    expect(usersWithPermission).toHaveBeenCalledWith(permission);
    expect(resolved?.recipients).toEqual(['user-author', 'user-clerk-2']);
  });

  it.each([
    ['correspondence.letter.due-soon', 'Công văn sắp đến hạn xử lý'],
    ['correspondence.letter.overdue', 'Công văn đã quá hạn xử lý'],
  ])('%s nhắc người đang phải làm, nêu số đến và hạn', async (type, title) => {
    const resolved = await registry.resolve(
      event(type, {
        letterId: 'letter-1',
        title: 'Yêu cầu giải trình',
        code: '41/CVĐ',
        dueAt: '2026-11-18T17:00:00.000Z',
        assigneeUserId: 'user-leader',
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['user-leader']);
    expect(resolved?.template.title).toBe(title);
    expect(resolved?.template.body).toBe('41/CVĐ · Yêu cầu giải trình (hạn 19/11/2026 00:00)');
    expect(resolved?.template.deepLink).toBe('/modules/correspondence#letters/letter-1');
  });
});

describe('lần thu và điều chỉnh công nợ Bán hàng', () => {
  it.each([
    ['crm.receipt.posted', 'Lần thu đã được ghi sổ', 'informational'],
    ['crm.receipt.returned', 'Lần thu bị trả lại, cần sửa', 'actionable'],
    ['crm.receipt.reversed', 'Phiếu thu của lần thu đã bị đảo', 'actionable'],
    ['crm.receipt.voucher-failed', 'Tài chính từ chối tạo phiếu thu', 'actionable'],
  ])('%s báo người thu và người phụ trách khách, không báo kế toán vừa thao tác, mở thẳng lần thu', async (type, title, priority) => {
    const deepLink = '/modules/crm#receivables/c-1?receipt=r-1';
    const resolved = await registry.resolve(
      event(type, {
        receiptId: 'r-1',
        recipientUserIds: ['collector', 'owner', 'accountant'],
        actorUserId: 'accountant',
        summary: 'Kế toán đã trả lại lần thu RC-1.',
        deepLink,
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['collector', 'owner']);
    expect(resolved?.policy.module).toBe('crm');
    expect(resolved?.policy.priority).toBe(priority);
    expect(resolved?.template).toMatchObject({ title, deepLink, sourceType: 'crm_receipt', sourceId: `r-1:${type}:10000000-0000-4000-8000-000000000001` });
  });

  it('mỗi lần trả lại là một thông báo riêng (khoá nguồn gồm id sự kiện)', async () => {
    const make = (id: string) =>
      registry.resolve({ ...event('crm.receipt.returned', { receiptId: 'r-1', recipientUserIds: ['collector'], summary: 'x' }), id }, directory());
    expect((await make('10000000-0000-4000-8000-0000000000c1'))?.template.sourceId).not.toBe(
      (await make('10000000-0000-4000-8000-0000000000c2'))?.template.sourceId,
    );
  });

  it('điều chỉnh chờ duyệt báo người giữ quyền duyệt, trừ người lập; mở Việc cần xử lý', async () => {
    const usersWithPermission = jest.fn(async (permission: string) => (permission === 'crm.manage' ? ['manager', 'creator'] : ['director']));
    const resolved = await registry.resolve(
      event('crm.receivable-adjustment.approval-requested', {
        adjustmentId: 'a-1',
        approvalPermissions: ['crm.manage', 'crm.read.all'],
        actorUserId: 'creator',
        summary: 'An đề nghị giảm trừ công nợ 100.000 đ.',
        deepLink: '/modules/crm#tasks',
      }),
      directory({ usersWithPermission }),
    );
    expect(usersWithPermission).toHaveBeenCalledWith('crm.manage');
    expect(usersWithPermission).toHaveBeenCalledWith('crm.read.all');
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['director', 'manager']);
    expect(resolved?.policy.priority).toBe('actionable');
    expect(resolved?.template).toMatchObject({ title: 'Điều chỉnh công nợ cần duyệt', deepLink: '/modules/crm#tasks', sourceType: 'crm_receivable_adjustment' });
  });

  it.each([
    ['crm.receivable-adjustment.approved', 'Điều chỉnh công nợ đã được duyệt'],
    ['crm.receivable-adjustment.cancelled', 'Điều chỉnh công nợ đã bị huỷ'],
  ])('%s báo người lập và người phụ trách khách, trừ người thao tác', async (type, title) => {
    const resolved = await registry.resolve(
      event(type, {
        adjustmentId: 'a-1',
        recipientUserIds: ['creator', 'owner'],
        actorUserId: 'owner',
        summary: 'Đã huỷ. Lý do huỷ: nhập nhầm',
        deepLink: '/modules/crm#receivables/c-1',
      }),
      directory(),
    );
    expect(resolved?.recipients).toEqual(['creator']);
    expect(resolved?.template).toMatchObject({ title, body: 'Đã huỷ. Lý do huỷ: nhập nhầm', sourceType: 'crm_receivable_adjustment' });
  });

  it('các loại mới đều có trong danh mục để notification-worker đăng ký hàng đợi', () => {
    const types = new Set(DEFAULT_NOTIFICATION_POLICIES.map((policy) => policy.eventType));
    for (const type of [
      'crm.receipt.posted',
      'crm.receipt.returned',
      'crm.receipt.reversed',
      'crm.receipt.voucher-failed',
      'crm.receivable-adjustment.approval-requested',
      'crm.receivable-adjustment.approved',
      'crm.receivable-adjustment.cancelled',
    ])
      expect(types.has(type)).toBe(true);
  });
});

describe('social: bài mới trên Tường công ty', () => {
  const everyone = ['user-author', 'user-a', 'user-b', 'user-c'];
  const policy = DEFAULT_NOTIFICATION_POLICIES.find((item) => item.eventType === 'social.wall.post.published');
  const resolve = (type: string, payload: Record<string, unknown>, overrides: Partial<RecipientDirectory> = {}) =>
    registry.resolve(event(type, payload), directory({ allActiveUsers: jest.fn(async () => everyone), ...overrides }));

  it('báo mọi người dùng đang hoạt động trừ tác giả, mức thông tin (tắt được), gộp theo người nhận', async () => {
    expect(policy).toMatchObject({ module: 'social', category: 'wall-post', priority: 'informational' });
    const resolved = await resolve('social.wall.post.published', {
      postId: 'p1', authorId: 'user-author', authorName: 'Lan', title: 'Tổng kết quý 3', excerpt: 'Nội dung dài',
    });
    expect(resolved?.recipients).toEqual(['user-a', 'user-b', 'user-c']);
    expect(resolved?.template).toMatchObject({
      title: 'Bài viết mới trên Tường công ty',
      body: 'Lan đã đăng: Tổng kết quý 3',
      deepLink: '/modules/social/posts/p1',
      sourceType: 'social_post',
      sourceId: 'p1',
      data: { messageId: 'p1', messageIds: ['p1'] },
    });
    expect(resolved?.aggregationKey).toBe('social:wall-posts');
    expect(resolved?.aggregationWindowMinutes).toBe(15);
  });

  it('không tiêu đề thì dùng đoạn trích (cắt ≤ 120 ký tự); bài chỉ có ảnh thì "đã đăng một bài viết"', async () => {
    const excerpt = await resolve('social.wall.post.published', {
      postId: 'p2', authorId: 'user-author', authorName: 'Lan', excerpt: `  Chào   mọi người ${'a'.repeat(200)}`,
    });
    const body = excerpt?.template.body ?? '';
    expect(body.startsWith('Lan đã đăng: Chào mọi người a')).toBe(true);
    expect([...body.slice('Lan đã đăng: '.length)]).toHaveLength(120);
    expect(body.endsWith('…')).toBe(true);

    const imageOnly = await resolve('social.wall.post.published', { postId: 'p3', authorId: 'user-author' });
    expect(imageOnly?.template.body).toBe('Một đồng nghiệp đã đăng một bài viết.');
  });

  it('người được nhắc tên đã có thông báo nhắc tên nên không nhận thêm', async () => {
    const resolved = await resolve('social.wall.post.published', {
      postId: 'p4', authorId: 'user-author', mentionedUserIds: ['user-b'],
    });
    expect(resolved?.recipients).toEqual(['user-a', 'user-c']);
  });

  it('sự kiện lạc của bài nhóm hoặc bài quyền hẹp không báo toàn công ty', async () => {
    const allActiveUsers = jest.fn(async () => everyone);
    const group = await resolve('social.wall.post.published', { postId: 'p5', authorId: 'user-author', groupId: 'g1' }, { allActiveUsers });
    const unit = await resolve('social.wall.post.published', { postId: 'p6', authorId: 'user-author', visibility: 'unit' }, { allActiveUsers });
    expect(group?.recipients).toEqual([]);
    expect(unit?.recipients).toEqual([]);
    expect(allActiveUsers).not.toHaveBeenCalled();
  });

  it('khác danh mục với thông báo công ty nên khoá duy nhất (user, source, category) không đụng nhau', async () => {
    const announcement = await resolve('social.post.published', {
      postId: 'p7', authorId: 'user-author', kind: 'announcement', mentionsAll: false,
    });
    expect(announcement?.policy.category).toBe('announcement');
    expect(announcement?.template.data).toEqual({ messageId: 'p7', messageIds: ['p7'] });
    expect(policy?.category).not.toBe(announcement?.policy.category);
  });

  it('xoá bài gỡ nội dung thông báo của bài đó; sửa, ghim bài thì bỏ qua', () => {
    const rule = new NotificationWithdrawalRegistry(DEFAULT_NOTIFICATION_WITHDRAWALS).find('social.post.changed', 1);
    expect(rule).toMatchObject({ module: 'social', sourceType: 'social_post', title: 'Bài viết đã bị gỡ' });
    expect(rule?.when?.({ postId: 'p1', change: 'deleted' })).toBe(true);
    expect(rule?.when?.({ postId: 'p1', change: 'updated' })).toBe(false);
    expect(rule?.when?.({ postId: 'p1', change: 'pinned' })).toBe(false);
    expect(rule?.messageId({ postId: ' p1 ' })).toBe('p1');
  });
});

describe('lịch biểu (core.calendar-event.*)', () => {
  const eventId = '40000000-0000-4000-8000-000000000001';
  const payload = (extra: Record<string, unknown> = {}) => ({
    eventId,
    title: 'Họp giao ban',
    startAt: '2026-12-01T02:30:00.000Z',
    endAt: '2026-12-01T03:30:00.000Z',
    roomName: 'Phòng họp A',
    mode: 'ONSITE',
    actorUserId: 'user-a',
    actorName: 'Nguyễn Văn An',
    recipientUserIds: ['user-a', 'user-b', 'user-c'],
    summary: 'Nguyễn Văn An mời bạn tham dự "Họp giao ban"',
    deepLink: `/calendar?event=${eventId}`,
    ...extra,
  });
  const resolve = (type: string, extra: Record<string, unknown> = {}, at = '2026-10-05T08:00:00.000Z') =>
    registry.resolve({ ...event(type, payload(extra)), occurredAt: at }, directory());

  it('mời: báo người được mời trừ người thao tác, giờ theo Asia/Ho_Chi_Minh, deepLink giữ nguyên', async () => {
    const resolved = await resolve('core.calendar-event.invited');
    expect(resolved?.recipients).toEqual(['user-b', 'user-c']);
    expect(resolved?.policy).toMatchObject({ module: 'calendar', category: 'calendar', priority: 'informational' });
    expect(resolved?.template).toMatchObject({
      title: 'Nguyễn Văn An mời bạn tham dự lịch',
      body: 'Họp giao ban · 01/12/2026 09:30 · Phòng họp A',
      deepLink: `/calendar?event=${eventId}`,
      sourceType: 'calendar_event',
      data: { eventId, messageId: eventId, messageIds: [eventId] },
    });
  });

  it('bỏ phòng khỏi nội dung khi lịch không có phòng; thiếu tiêu đề thì dùng summary', async () => {
    const online = await resolve('core.calendar-event.invited', { roomName: null });
    expect(online?.template.body).toBe('Họp giao ban · 01/12/2026 09:30');
    const untitled = await resolve('core.calendar-event.invited', { title: '', roomName: null });
    expect(untitled?.template.body).toBe('Nguyễn Văn An mời bạn tham dự "Họp giao ban" · 01/12/2026 09:30');
  });

  it('điều xe mới: báo người điều chỉnh đã chọn, chưa chọn thì báo quản trị tenant (giải theo tenant.manage), trừ người vừa xếp lịch', async () => {
    // Bộ thông báo tính quản trị tenant vào người giữ mọi quyền; ở đây giả lập: user-a (người xếp), user-d, user-e là quản trị.
    const holders: Record<string, string[]> = {
      'tenant.manage': ['user-a', 'user-d', 'user-e'],
    };
    const resolved = await registry.resolve(
      {
        ...event('core.calendar-fleet.dispatched', {
          eventId,
          dispatchIds: [eventId],
          vehicleName: 'Toyota Innova',
          plateNo: '51A-123.45',
          driverName: 'Nguyễn Văn Tài',
          startAt: '2026-12-01T02:30:00.000Z',
          endAt: '2026-12-01T10:00:00.000Z',
          periodCount: 3,
          destination: 'Nhà máy Tây Ninh',
          purpose: null,
          actorUserId: 'user-a',
          actorName: 'Nguyễn Văn An',
          recipientUserIds: [],
          recipientPermissions: ['tenant.manage'],
          deepLink: '/calendar',
        }),
        occurredAt: '2026-10-05T08:00:00.000Z',
      },
      { ...directory(), usersWithPermission: async (permission: string) => holders[permission] ?? [] },
    );
    expect([...(resolved?.recipients ?? [])].sort()).toEqual(['user-d', 'user-e']);
    expect(resolved?.template).toMatchObject({
      title: 'Nguyễn Văn An vừa xếp lịch điều xe',
      body: 'Toyota Innova 51A-123.45 · 01/12/2026 09:30 · Tài xế Nguyễn Văn Tài · Nhà máy Tây Ninh (3 khoảng thời gian)',
      deepLink: '/calendar',
      sourceType: 'calendar_fleet_dispatch',
      sourceId: `${eventId}:dispatched`,
    });
  });

  it('chuyến điều xe: báo đúng người nhận (tài xế, người đặt), nêu xe, giờ, nơi đến, dự án và mở đúng chuyến', async () => {
    const trip = (overrides: Record<string, unknown>) =>
      registry.resolve(
        {
          ...event('core.calendar-fleet.trip-notified', {
            eventId,
            kind: 'assigned',
            audience: 'driver',
            recipientUserIds: ['user-d', 'user-a'],
            vehicleName: 'Toyota Innova',
            plateNo: '51A-123.45',
            driverName: 'Nguyễn Văn Tài',
            startAt: '2026-12-01T01:00:00.000Z',
            endAt: '2026-12-01T10:00:00.000Z',
            periodCount: 1,
            destination: 'Nhà máy Tây Ninh',
            purpose: null,
            projects: ['DA01', 'DA02'],
            changes: [],
            actorUserId: 'user-a',
            actorName: 'Nguyễn Văn An',
            deepLink: `/calendar?dispatch=${eventId}&at=2026-12-01T01%3A00%3A00.000Z`,
            ...overrides,
          }),
          occurredAt: '2026-10-05T08:00:00.000Z',
        },
        directory(),
      );
    const assigned = await trip({});
    // Người điều (actor) không nhận dù có trong danh sách.
    expect(assigned?.recipients).toEqual(['user-d']);
    expect(assigned?.policy).toMatchObject({ module: 'calendar', category: 'calendar-fleet', priority: 'actionable' });
    expect(assigned?.template).toMatchObject({
      title: 'Bạn được điều xe',
      body: '51A-123.45 (Toyota Innova) · 01/12/2026 08:00 - 17:00 · Đến Nhà máy Tây Ninh · Dự án DA01, DA02 · Người điều: Nguyễn Văn An',
      deepLink: `/calendar?dispatch=${eventId}&at=2026-12-01T01%3A00%3A00.000Z`,
      sourceType: 'calendar_fleet_trip',
    });
    const changed = await trip({ kind: 'changed', changes: ['giờ đi', 'nơi đến'] });
    expect(changed?.template.title).toBe('Chuyến xe của bạn đã thay đổi');
    expect(changed?.template.body).toMatch(/ — đã đổi giờ đi, nơi đến$/);
    const released = await trip({ kind: 'released', driverName: 'Trần Tài Hai' });
    expect(released?.template.title).toBe('Bạn không còn phụ trách chuyến xe');
    expect(released?.template.body).toContain('Tài xế Trần Tài Hai');
    const cancelled = await trip({ kind: 'cancelled', audience: 'requester' });
    expect(cancelled?.template.title).toBe('Chuyến xe đã bị huỷ');
    const requester = await trip({ audience: 'requester' });
    expect(requester?.template.title).toBe('Xe đã được điều cho chuyến của bạn');
    expect(requester?.template.body).toContain('Tài xế Nguyễn Văn Tài');
    expect(new Set([assigned?.template.sourceId, (await trip({ kind: 'changed' }))?.template.sourceId]).size).toBe(2);
    expect(changed?.aggregationKey).toBe(`calendar:fleet-trip:${eventId}:driver`);
  });

  it('đăng ký xe: báo người duyệt (người chỉ định, hoặc quản trị tenant khi chưa chọn), người đăng ký, người được báo; nêu giờ, nơi đến, ưu tiên, xe, lý do và mở đúng đăng ký', async () => {
    const holders: Record<string, string[]> = { 'tenant.manage': ['user-p', 'user-a', 'user-q'] };
    const link = `/calendar?fleetRequest=${eventId}`;
    const notify = (overrides: Record<string, unknown>) =>
      registry.resolve(
        {
          ...event('core.calendar-fleet.request-notified', {
            requestId: eventId,
            kind: 'submitted',
            audience: 'approver',
            recipientUserIds: [],
            recipientPermissions: ['tenant.manage'],
            requesterUserId: 'user-a',
            requesterName: 'Nguyễn Văn An',
            startAt: '2026-12-01T01:00:00.000Z',
            endAt: '2026-12-01T10:00:00.000Z',
            origin: null,
            destination: 'Nhà máy Tây Ninh',
            purpose: 'Khảo sát',
            priority: 'URGENT',
            projects: ['DA01'],
            vehicleName: null,
            plateNo: null,
            driverName: null,
            reason: null,
            actorUserId: 'user-a',
            actorName: 'Nguyễn Văn An',
            deepLink: link,
            ...overrides,
          }),
          occurredAt: '2026-10-05T08:00:00.000Z',
        },
        { ...directory(), usersWithPermission: async (permission: string) => holders[permission] ?? [] },
      );
    const submitted = await notify({});
    // Người đăng ký (actor) không nhận dù giữ quyền duyệt; quản trị tenant (khi chưa chọn người duyệt) nhận, không trùng.
    expect([...(submitted?.recipients ?? [])].sort()).toEqual(['user-p', 'user-q']);
    expect(submitted?.policy).toMatchObject({ module: 'calendar', category: 'calendar-fleet', priority: 'actionable' });
    expect(submitted?.template).toMatchObject({
      title: 'Có đăng ký xe chờ bạn duyệt',
      body: 'Nguyễn Văn An · 01/12/2026 08:00 - 17:00 · Đến Nhà máy Tây Ninh · Ưu tiên khẩn · Dự án DA01',
      deepLink: link,
      sourceType: 'calendar_fleet_request',
    });
    expect((await notify({ audience: 'informed', recipientPermissions: [] }))?.template.title).toBe('Nguyễn Văn An đăng ký xe');
    const approved = await notify({ kind: 'approved', audience: 'requester', recipientUserIds: ['user-a', 'user-b'], recipientPermissions: [], plateNo: '51A-123.45', vehicleName: 'Toyota Innova', driverName: 'Nguyễn Văn Tài', actorUserId: 'user-d' });
    expect(approved?.recipients).toEqual(expect.arrayContaining(['user-a', 'user-b']));
    expect(approved?.template.title).toBe('Đăng ký xe của bạn đã được duyệt');
    expect(approved?.template.body).toContain('Xe 51A-123.45 (Toyota Innova) · Tài xế Nguyễn Văn Tài');
    expect(approved?.template.body).not.toContain('Nguyễn Văn An ·');
    expect((await notify({ kind: 'approved', audience: 'informed', recipientUserIds: ['user-b'], recipientPermissions: [], actorUserId: 'user-d' }))?.template.title).toBe('Chuyến xe của Nguyễn Văn An đã được duyệt');
    const rejected = await notify({ kind: 'rejected', audience: 'requester', recipientUserIds: ['user-a'], recipientPermissions: [], actorUserId: 'user-d', reason: 'Trùng chuyến ưu tiên cao' });
    expect(rejected?.template.title).toBe('Đăng ký xe của bạn bị từ chối');
    expect(rejected?.template.body).toContain('Lý do: Trùng chuyến ưu tiên cao');
    expect((await notify({ kind: 'returned', audience: 'requester', recipientUserIds: ['user-a'], recipientPermissions: [], actorUserId: 'user-d', reason: 'Bổ sung dự án' }))?.template.title).toBe('Đăng ký xe của bạn cần chỉnh sửa');
    expect((await notify({ kind: 'withdrawn' }))?.template.title).toBe('Nguyễn Văn An đã rút đăng ký xe');
    expect(new Set([submitted?.template.sourceId, approved?.template.sourceId]).size).toBe(2);
  });

  it('sửa: gộp các lần sửa liên tiếp của một lịch trong 10 phút, nêu summary', async () => {
    const resolved = await resolve('core.calendar-event.updated', { summary: 'Đổi sang 10:00' });
    expect(resolved?.template.title).toBe('Lịch đã được cập nhật');
    expect(resolved?.template.body).toBe('Họp giao ban · 01/12/2026 09:30 · Phòng họp A — Đổi sang 10:00');
    expect(resolved?.aggregationKey).toBe(`calendar:updated:${eventId}`);
    expect(resolved?.aggregationWindowMinutes).toBe(10);
  });

  it('huỷ: báo người tham gia, thông báo huỷ khác sourceType và không mang khoá gỡ', async () => {
    const resolved = await resolve('core.calendar-event.cancelled');
    expect(resolved?.recipients).toEqual(['user-b', 'user-c']);
    expect(resolved?.template).toMatchObject({ title: 'Lịch đã bị huỷ', sourceType: 'calendar_event_cancelled', data: { eventId } });
    expect(resolved?.template.data).not.toHaveProperty('messageId');
  });

  it('phản hồi: báo người tạo kèm câu trả lời, không báo chính người phản hồi', async () => {
    const accepted = await resolve('core.calendar-event.responded', {
      actorUserId: 'user-b', actorName: 'Trần Thị Bình', recipientUserIds: ['user-a', 'user-b'], response: 'ACCEPTED',
    });
    expect(accepted?.recipients).toEqual(['user-a']);
    expect(accepted?.template.title).toBe('Trần Thị Bình đã chấp nhận lịch của bạn');
    const declined = await resolve('core.calendar-event.responded', { actorName: 'Trần Thị Bình', response: 'DECLINED' });
    expect(declined?.template.title).toBe('Trần Thị Bình đã từ chối lịch của bạn');
  });

  it('nhắc giờ: ưu tiên cao, category riêng để tuỳ chọn ưu tiên không lẫn với thông báo thường', async () => {
    const resolved = await resolve('core.calendar-event.reminder', { actorUserId: 'system' });
    expect(resolved?.policy).toMatchObject({ module: 'calendar', category: 'calendar-reminder', priority: 'actionable' });
    expect(resolved?.template.title).toBe('Sắp đến giờ lịch');
    expect(resolved?.recipients).toEqual(['user-a', 'user-b', 'user-c']);
  });

  it('sourceId không đè nhau giữa mời, sửa, huỷ, phản hồi, nhắc; nhắc theo từng buổi của lịch lặp', async () => {
    const ids = new Set<string>();
    for (const type of ['invited', 'updated', 'cancelled', 'responded', 'reminder']) {
      const resolved = await resolve(`core.calendar-event.${type}`);
      ids.add(`${resolved?.template.sourceType}|${resolved?.template.sourceId}`);
    }
    expect(ids.size).toBe(5);
    const first = await resolve('core.calendar-event.invited', {}, '2026-10-05T08:00:00.000Z');
    const again = await resolve('core.calendar-event.invited', {}, '2026-10-06T08:00:00.000Z');
    expect(first?.template.sourceId).not.toBe(again?.template.sourceId);
    const day1 = await resolve('core.calendar-event.reminder', { startAt: '2026-12-01T02:30:00.000Z' });
    const day2 = await resolve('core.calendar-event.reminder', { startAt: '2026-12-08T02:30:00.000Z' });
    const redelivered = await resolve('core.calendar-event.reminder', { startAt: '2026-12-01T02:30:00.000Z' }, '2026-11-30T09:00:00.000Z');
    expect(day1?.template.sourceId).not.toBe(day2?.template.sourceId);
    expect(day1?.template.sourceId).toBe(redelivered?.template.sourceId);
  });

  it('deepLink của lịch lặp một buổi (có at=) vẫn nằm trong danh sách đường dẫn cho phép', async () => {
    const link = `/calendar?event=${eventId}&at=2026-12-08T02%3A30%3A00.000Z`;
    const resolved = await resolve('core.calendar-event.reminder', { deepLink: link });
    expect(resolved?.template.deepLink).toBe(link);
  });

  it('huỷ cả lịch gỡ thông báo mời, nhắc cũ rồi vẫn báo huỷ; huỷ một buổi của lịch lặp thì không gỡ', () => {
    const rule = new NotificationWithdrawalRegistry(DEFAULT_NOTIFICATION_WITHDRAWALS).find('core.calendar-event.cancelled', 1);
    expect(rule).toMatchObject({ module: 'calendar', sourceType: 'calendar_event', alsoNotify: true, title: 'Lịch đã bị huỷ' });
    expect(rule?.when?.(payload())).toBe(true);
    expect(rule?.when?.(payload({ deepLink: `/calendar?event=${eventId}&at=2026-12-08T02%3A30%3A00.000Z` }))).toBe(false);
    expect(rule?.messageId(payload())).toBe(eventId);
    expect(rule?.messageId({ eventId: 5 })).toBeUndefined();
  });
});

describe('core chat reminders (nhắc hẹn trong chat)', () => {
  const payload = {
    reminderId: 'rem-1',
    conversationId: 'conv-1',
    messageId: null,
    title: 'Họp giao ban',
    scheduledFor: '2026-12-03T01:00:00.000Z',
    repeat: 'NONE',
    actorUserId: 'user-a',
    actorName: 'Nguyễn Văn An',
    conversationTitle: 'Nhóm kế toán',
    recipientUserIds: ['user-a', 'user-b'],
    deepLink: '/chat/conv-1',
  };

  it('gửi cho mọi người nhận, kể cả người tạo, và mở đúng hội thoại', async () => {
    const resolved = await registry.resolve(event('core.chat.reminder.due', payload), directory());
    expect(resolved?.policy.module).toBe('chat');
    expect(resolved?.recipients).toEqual(['user-a', 'user-b']);
    expect(resolved?.template).toMatchObject({
      title: 'Nhắc hẹn: Họp giao ban',
      body: 'Nguyễn Văn An đặt nhắc hẹn trong "Nhóm kế toán".',
      deepLink: '/dashboard#chat/conv-1',
      sourceType: 'core_chat_reminder',
    });
  });

  it('mỗi lần lặp là một thông báo riêng (sourceId gắn giờ hẹn)', async () => {
    const first = await registry.resolve(event('core.chat.reminder.due', payload), directory());
    const next = await registry.resolve(
      event('core.chat.reminder.due', { ...payload, scheduledFor: '2026-12-04T01:00:00.000Z' }),
      directory(),
    );
    expect(first?.template.sourceId).not.toBe(next?.template.sourceId);
  });
});

describe('workspace chat reminders (nhắc hẹn trong trao đổi công việc/dự án)', () => {
  const payload = {
    reminderId: 'rem-9',
    entityType: 'work_item',
    entityId: 'wi-1',
    projectId: 'pr-1',
    entityLabel: 'CV005 · Báo giá',
    messageId: null,
    title: 'Gửi báo giá',
    scheduledFor: '2026-12-03T01:00:00.000Z',
    repeat: 'NONE',
    actorUserId: 'user-a',
    actorName: 'Nguyễn Văn An',
    recipientUserIds: ['user-a', 'user-b'],
    deepLink: '/dashboard#chat/work/wi-1',
  };

  it('báo chuông cho mọi người nhận (kể cả người tạo) và mở thẳng cuộc trò chuyện trong khung chat', async () => {
    const resolved = await registry.resolve(event('workspace.chat.reminder.due', payload), directory());
    expect(resolved?.policy.module).toBe('workspace');
    expect(resolved?.recipients).toEqual(['user-a', 'user-b']);
    expect(resolved?.template).toMatchObject({
      title: 'Nhắc hẹn: Gửi báo giá',
      body: 'Nguyễn Văn An đặt nhắc hẹn ở CV005 · Báo giá.',
      deepLink: '/dashboard#chat/work/wi-1',
      sourceType: 'workspace_chat_reminder',
    });
  });

  it('mỗi lần lặp là một thông báo riêng (sourceId gắn giờ hẹn)', async () => {
    const first = await registry.resolve(event('workspace.chat.reminder.due', payload), directory());
    const next = await registry.resolve(
      event('workspace.chat.reminder.due', { ...payload, scheduledFor: '2026-12-04T01:00:00.000Z' }),
      directory(),
    );
    expect(first?.template.sourceId).not.toBe(next?.template.sourceId);
  });

  it('có trong danh mục chính sách', () => {
    expect(DEFAULT_NOTIFICATION_POLICIES.some((policy) => policy.eventType === 'workspace.chat.reminder.due')).toBe(true);
  });
});

describe('thông báo thư mới (Mail)', () => {
  const resolve = (payload: Record<string, unknown>) =>
    registry.resolve(
      event('core.mail.received', {
        recipientUserIds: ['user-a'],
        actorUserId: null,
        accountId: 'acc-1',
        accountEmail: 'an@congty.vn',
        latestUid: 42,
        count: 1,
        fromName: 'Trần Bình',
        subject: 'Báo giá tháng 12',
        deepLink: '/mail?account=acc-1&uid=42',
        ...payload,
      }),
      directory(),
    );

  it('báo cho chủ hộp thư, ghi rõ hộp thư nào và mở đúng thư', async () => {
    const resolved = await resolve({});
    expect([...(resolved?.recipients ?? [])]).toEqual(['user-a']);
    expect(resolved?.template).toMatchObject({
      title: 'Thư mới từ Trần Bình',
      body: 'Báo giá tháng 12 · an@congty.vn',
      deepLink: '/mail?account=acc-1&uid=42',
      sourceType: 'mail_message',
      sourceId: 'acc-1:42',
    });
    expect(resolved?.policy.module).toBe('mail');
  });

  it('nhiều thư tới cùng lúc gộp thành một dòng', async () => {
    const resolved = await resolve({ count: 5 });
    expect(resolved?.template.title).toBe('5 thư mới');
  });
});

describe('mời họp trực tuyến (core.chat.meeting.invited)', () => {
  const payload = {
    meetingId: 'meeting-1',
    code: 'k3m9x2tq7d4h',
    title: 'Họp kế hoạch',
    scheduledAt: '2026-12-20T02:00:00.000Z',
    endAt: '2026-12-20T03:00:00.000Z',
    actorUserId: 'user-a',
    actorName: 'Nguyễn Văn An',
    recipientUserIds: ['user-a', 'user-b', 'user-c'],
    summary: 'Nguyễn Văn An mời bạn họp trực tuyến: Họp kế hoạch lúc 09:00 ngày 20/12/2026',
    deepLink: '/meet/k3m9x2tq7d4h',
  };

  it('báo người được mời (không gồm người mời), module chat, category meeting, bấm vào mở phòng họp', async () => {
    const resolved = await registry.resolve(event('core.chat.meeting.invited', payload), directory());
    expect(resolved?.policy.module).toBe('chat');
    expect(resolved?.policy.category).toBe('meeting');
    expect(resolved?.recipients).toEqual(['user-b', 'user-c']);
    expect(resolved?.template).toMatchObject({
      title: 'Nguyễn Văn An mời bạn họp trực tuyến',
      // Chỉ giờ bắt đầu, kể cả khi phòng cũ còn endAt.
      body: 'Họp kế hoạch · 20/12/2026 09:00',
      deepLink: '/meet/k3m9x2tq7d4h',
      sourceType: 'core_chat_meeting',
      data: { meetingId: 'meeting-1', code: 'k3m9x2tq7d4h' },
    });
  });

  it('không đặt giờ thì chỉ có tên phòng; thiếu endAt (client không gửi) vẫn ghi giờ bắt đầu', async () => {
    const resolved = await registry.resolve(event('core.chat.meeting.invited', { ...payload, scheduledAt: null, endAt: null }), directory());
    expect(resolved?.template.body).toBe('Họp kế hoạch');
    const noEnd = await registry.resolve(event('core.chat.meeting.invited', { ...payload, endAt: null }), directory());
    expect(noEnd?.template.body).toBe('Họp kế hoạch · 20/12/2026 09:00');
  });
});
