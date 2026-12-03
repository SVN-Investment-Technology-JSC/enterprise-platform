/** @jest-environment jsdom */
import { publishRealtimeEvent } from '@enterprise-platform/shared-ui';
import { act, render, screen } from '@testing-library/react';
import { WorkThreadView } from './work-thread-view';
import { workChatApi } from './work-chat-api';
import type { WorkChatMessage, WorkInboxItem } from './work-chat-types';

const mockChat = {
  value: {
    me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Tôi', email: 't@test.local', avatarVersion: null },
    work: { markRead: jest.fn(), refresh: jest.fn() },
    open: true,
  } as Record<string, unknown>,
};
jest.mock('./chat-context', () => ({ useChat: () => mockChat.value }));
jest.mock('./people-directory', () => ({ ensurePeople: jest.fn(), usePerson: () => undefined, usePeople: () => ({ people: [], byId: new Map() }) }));
jest.mock('./work-chat-api', () => ({
  workChatApi: { thread: jest.fn(), send: jest.fn(), edit: jest.fn(), remove: jest.fn(), inbox: jest.fn(), unread: jest.fn() },
}));
jest.mock('./work-chat-reminders-api', () => ({
  workReminderAdapter: jest.fn(() => ({ id: 'r', allowAll: true, allLabel: 'Mọi người', list: async () => [], create: jest.fn(), update: jest.fn(), remove: jest.fn() })),
}));

const api = workChatApi as jest.Mocked<typeof workChatApi>;
const item = {
  channelId: 'ch1', workItemId: 'w1', workItemCode: 'CV1', workItemTitle: 'Việc 1', projectId: 'p1', projectCode: 'DA1', projectName: 'Dự án 1',
  lastMessage: null, lastMessageAt: new Date().toISOString(), unread: 0, unreadMentions: 0, muted: false, mutedUntil: null, pinnedAt: null, markedUnread: false,
} as WorkInboxItem;
const message = (id: string, body: string): WorkChatMessage => ({
  id, channelId: 'ch1', body, mentions: [], isEdited: false, isDeleted: false,
  createdBy: 'aaaaaaaa-0000-4000-8000-000000000002', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});

const changed = () =>
  act(() => {
    publishRealtimeEvent({
      event: 'workspace.chat.changed',
      data: { entityType: 'work_item', entityId: 'w1', change: 'created', messageId: 'm2', actorUserId: 'aaaaaaaa-0000-4000-8000-000000000002' },
    } as never);
  });

describe('WorkThreadView khi cửa sổ chat đang ẩn (trợ lý chạy nền)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockChat.value = { ...mockChat.value, open: true };
    api.thread.mockResolvedValue({ messages: [message('m1', 'Tin đầu')], hasMore: false });
  });
  afterEach(() => jest.useRealTimers());

  it('có tin mới khi đang ẩn: không tải luồng (tải là máy chủ ghi đã đọc); hiện lại thì tải bù đúng một lần', async () => {
    const { rerender } = render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(await screen.findByText('Tin đầu')).toBeTruthy();
    expect(api.thread).toHaveBeenCalledTimes(1);

    mockChat.value = { ...mockChat.value, open: false };
    rerender(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    api.thread.mockResolvedValue({ messages: [message('m1', 'Tin đầu'), message('m2', 'Tin mới')], hasMore: false });
    changed();
    changed();
    await act(async () => {
      jest.advanceTimersByTime(2_000);
      await Promise.resolve();
    });
    expect(api.thread).toHaveBeenCalledTimes(1);

    mockChat.value = { ...mockChat.value, open: true };
    rerender(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.thread).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Tin mới')).toBeTruthy();
  });

  it('đang hiện thì vẫn tải lại theo tín hiệu như trước', async () => {
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.thread).toHaveBeenCalledTimes(1);
    changed();
    await act(async () => {
      jest.advanceTimersByTime(2_000);
      await Promise.resolve();
    });
    expect(api.thread).toHaveBeenCalledTimes(2);
  });
});
