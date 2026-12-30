import { CHAT_MENTION_ALL_ID } from '@enterprise-platform/contracts-workspace';
import { chatMessageDeletedEvent, chatMessageNoticeEvent, chatSignalEvent, mentionEvent, qualified } from './postgres-workspace-store.js';

describe('chatSignalEvent', () => {
  const message = { id: 'm1', channelId: 'c1', createdBy: 'actor' };
  const channel = { entityType: 'work_item' as const, entityId: 'w1', projectId: 'p1' };

  it('mang định danh và người nhận, không mang nội dung tin', () => {
    const event = chatSignalEvent(message, channel, 'edited', 'actor', ['a', 'b']);
    expect(event).toEqual({
      type: 'workspace.chat.changed',
      aggregateType: 'workspace-chat-message',
      aggregateId: 'm1',
      payload: {
        channelId: 'c1',
        entityType: 'work_item',
        entityId: 'w1',
        projectId: 'p1',
        messageId: 'm1',
        change: 'edited',
        actorUserId: 'actor',
        recipientUserIds: ['a', 'b'],
      },
    });
    expect(JSON.stringify(event)).not.toContain('body');
  });

  it('loại người gửi và trùng lặp khỏi danh sách người nhận', () => {
    const event = chatSignalEvent(message, channel, 'created', 'actor', ['a', 'actor', 'a']);
    expect(event.payload.recipientUserIds).toEqual(['a']);
  });
});

describe('qualified', () => {
  it('gắn tiền tố cho MỌI cột của hằng viết nhiều dòng', () => {
    // Đúng dạng các hằng `*_COLUMNS`: xuống dòng rồi thụt lề sau dấu phẩy.
    const columns = `id, title,
       status, created_by,
       created_at`;
    expect(qualified(columns, 'w')).toBe(
      'w.id, w.title, w.status, w.created_by, w.created_at',
    );
  });

  it('không sinh cột rỗng khi có dấu phẩy thừa ở cuối', () => {
    expect(qualified('id, code,\n', 'p')).toBe('p.id, p.code');
  });
});

describe('chatMessageNoticeEvent', () => {
  const message = {
    id: 'message-1',
    channelId: 'channel-1',
    body: '  Anh xem giúp phần thanh toán nhé  ',
    mentions: ['user-3'],
    createdBy: 'user-1',
  };
  const context = {
    entityType: 'work_item' as const,
    entityId: 'item-1',
    projectId: 'project-1',
    entityLabel: 'CV003 · Thanh toán đợt 1',
    memberUserIds: ['user-1', 'user-2', 'user-3', 'user-2'],
  };

  it('notifies the people of the item except the sender and anyone mentioned (they get the mention notice)', () => {
    expect(chatMessageNoticeEvent(message, context)).toEqual({
      type: 'workspace.chat.message.created',
      aggregateType: 'workspace-chat-message',
      aggregateId: 'message-1',
      payload: {
        messageId: 'message-1',
        threadId: 'channel-1',
        entityType: 'work_item',
        entityId: 'item-1',
        projectId: 'project-1',
        entityLabel: 'CV003 · Thanh toán đợt 1',
        recipientUserIds: ['user-2'],
        actorUserId: 'user-1',
        excerpt: 'Anh xem giúp phần thanh toán nhé',
        deepLink: '/dashboard#chat/work/item-1',
        sourceType: 'workspace_chat_message',
      },
    });
  });

  it('still writes the event (no member recipients) when nobody is left, so the sender side can add project admins', () => {
    for (const memberUserIds of [['user-1', 'user-3'], []]) {
      const event = chatMessageNoticeEvent(message, { ...context, memberUserIds });
      expect(event?.type).toBe('workspace.chat.message.created');
      expect((event?.payload as { recipientUserIds: string[] }).recipientUserIds).toEqual([]);
    }
  });

  it('@all: members already have the mention notice, so the member list is empty but the event is kept for admins', () => {
    const event = chatMessageNoticeEvent({ ...message, mentions: [CHAT_MENTION_ALL_ID] }, context);
    expect((event?.payload as { recipientUserIds: string[] }).recipientUserIds).toEqual([]);
  });

  it('carries everyone who muted the channel (members or not) so admins who muted it are not notified', () => {
    const event = chatMessageNoticeEvent(message, { ...context, mutedUserIds: ['user-9', 'user-2', 'user-9'] });
    expect((event?.payload as { mutedUserIds: string[] }).mutedUserIds).toEqual(['user-9', 'user-2']);
    expect(event?.payload).not.toHaveProperty('mutedUserIds', undefined);
    expect(chatMessageNoticeEvent(message, context)?.payload).not.toHaveProperty('mutedUserIds');
  });

  it('truncates a long excerpt and describes an attachment-only message', () => {
    const long = chatMessageNoticeEvent({ ...message, mentions: [], body: 'x'.repeat(500) }, context);
    expect((long?.payload as { excerpt: string }).excerpt).toHaveLength(160);
    const file = chatMessageNoticeEvent(
      { ...message, mentions: [], body: '', attachmentDocumentIds: ['doc-1'] },
      context,
    );
    expect((file?.payload as { excerpt: string }).excerpt).toBe('Đã gửi tệp đính kèm.');
  });
});

describe('mentionEvent', () => {
  it('carries only durable recipient and source facts', () => {
    expect(
      mentionEvent({
        id: 'message-1',
        channelId: 'channel-1',
        body: 'Trao đổi với @An',
        mentions: ['user-2'],
        createdBy: 'user-1',
      }),
    ).toEqual({
      type: 'workspace.mention.created',
      aggregateType: 'workspace-chat-message',
      aggregateId: 'message-1',
      payload: {
        mentionId: 'message-1',
        messageId: 'message-1',
        threadId: 'channel-1',
        mentionedUserIds: ['user-2'],
        actorUserId: 'user-1',
        excerpt: 'Trao đổi với @An',
        deepLink: '/workspace',
        sourceType: 'workspace_chat_message',
      },
    });
  });
});

describe('chatMessageDeletedEvent', () => {
  it('chỉ mang định danh (không có nội dung tin) để thông báo của tin bị xoá cũng biến mất', () => {
    expect(chatMessageDeletedEvent({ id: 'message-1', channelId: 'channel-1' }, 'user-1')).toEqual({
      type: 'workspace.chat-message.deleted',
      aggregateType: 'workspace-chat-message',
      aggregateId: 'message-1',
      payload: { messageId: 'message-1', threadId: 'channel-1', actorUserId: 'user-1' },
    });
  });

  it('mang cờ "tin mới nhất của luồng" để thông báo đẩy gom theo luồng chỉ bị thay khi đúng là tin đang hiện', () => {
    expect(chatMessageDeletedEvent({ id: 'm', channelId: 'c' }, 'u', ['x'], 'w', false).payload).toEqual({ messageId: 'm', threadId: 'c', actorUserId: 'u', recipientUserIds: ['x'], entityId: 'w', latest: false });
    expect(chatMessageDeletedEvent({ id: 'm', channelId: 'c' }, 'u', [], '', true).payload).toMatchObject({ latest: true });
  });
});

describe('sự kiện cho thông báo đẩy của trình duyệt', () => {
  it('nhắc tên mang nơi gửi (id, nhãn, dự án) để đẩy ghi được "Người gửi · CV005 · Báo giá"', () => {
    const event = mentionEvent(
      { id: 'm1', channelId: 'c1', body: '@An xem giúp', mentions: ['u2'], createdBy: 'u1' },
      false,
      'work_item',
      'w1',
      'CV005 · Báo giá',
      'p1',
    );
    expect(event.payload).toMatchObject({
      entityType: 'work_item',
      entityId: 'w1',
      entityLabel: 'CV005 · Báo giá',
      projectId: 'p1',
      deepLink: '/dashboard#chat/work/w1',
      mentionedUserIds: ['u2'],
    });
  });

  it('tin xoá mang người nhận đẩy và id công việc/dự án khi có; không có thì giữ payload cũ chỉ định danh', () => {
    const withRecipients = chatMessageDeletedEvent({ id: 'm1', channelId: 'c1' }, 'u1', ['u2', 'u3'], 'w1');
    expect(withRecipients.payload).toEqual({ messageId: 'm1', threadId: 'c1', actorUserId: 'u1', recipientUserIds: ['u2', 'u3'], entityId: 'w1' });
    expect(chatMessageDeletedEvent({ id: 'm1', channelId: 'c1' }, 'u1').payload).toEqual({ messageId: 'm1', threadId: 'c1', actorUserId: 'u1' });
  });

  it('tin mới mang id công việc/dự án, nhãn và dự án (đủ để dựng thông báo đẩy)', () => {
    const event = chatMessageNoticeEvent(
      { id: 'm1', channelId: 'c1', body: 'Chào', mentions: [], createdBy: 'u1' },
      { entityType: 'project', entityId: 'p1', projectId: 'p1', entityLabel: 'DA-IMP-224', memberUserIds: ['u2'] },
    );
    expect(event?.payload).toMatchObject({ entityType: 'project', entityId: 'p1', entityLabel: 'DA-IMP-224', recipientUserIds: ['u2'], deepLink: '/dashboard#chat/work/p1' });
  });
});
