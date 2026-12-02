/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WorkThreadView } from './work-thread-view';
import { workChatApi } from './work-chat-api';
import { workReminderAdapter } from './work-chat-reminders-api';
import type { WorkChatMessage, WorkInboxItem } from './work-chat-types';

const AN = 'aaaaaaaa-0000-4000-8000-000000000002';

jest.mock('./chat-context', () => {
  const value = {
    me: { userId: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Hồ Thọ', email: 'tho@test.local', avatarVersion: null },
    work: { markRead: jest.fn(), refresh: jest.fn() },
  };
  return { useChat: () => value };
});

jest.mock('./people-directory', () => ({
  ensurePeople: jest.fn(),
  usePerson: () => undefined,
  usePeople: () => ({
    people: [{ id: 'aaaaaaaa-0000-4000-8000-000000000002', fullName: 'Nguyễn An', email: 'an@test.local' }],
    byId: new Map([['aaaaaaaa-0000-4000-8000-000000000002', { id: 'aaaaaaaa-0000-4000-8000-000000000002', fullName: 'Nguyễn An' }]]),
  }),
}));

jest.mock('./work-chat-api', () => ({
  workChatApi: { thread: jest.fn(), send: jest.fn(), edit: jest.fn(), remove: jest.fn(), inbox: jest.fn(), unread: jest.fn() },
}));

const mockList = jest.fn(async () => []);
jest.mock('./work-chat-reminders-api', () => ({
  workReminderAdapter: jest.fn((entityId: string, entityType: string) => ({
    id: `work:${entityType}:${entityId}`,
    allowAll: true,
    allLabel: 'Mọi người trong dự án',
    list: () => mockList(),
    create: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
  })),
}));

const api = workChatApi as jest.Mocked<typeof workChatApi>;
const adapterOf = workReminderAdapter as jest.Mock;

const item = {
  channelId: 'ch1',
  workItemId: 'w1',
  workItemCode: 'CV045',
  workItemTitle: 'Thanh toán vé máy bay',
  projectId: 'p1',
  projectCode: 'DA-IMP-389',
  projectName: 'Tư vấn đàm phán PPA',
  lastMessage: null,
  lastMessageAt: new Date().toISOString(),
  unread: 0,
  unreadMentions: 0,
  muted: false,
  mutedUntil: null,
  pinnedAt: null,
  markedUnread: false,
} as WorkInboxItem;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const message = (over: Partial<WorkChatMessage>): WorkChatMessage => ({
  id: 'm1',
  channelId: 'ch1',
  body: 'Ai gửi chứng từ chưa?',
  mentions: [],
  isEdited: false,
  isDeleted: false,
  createdBy: AN,
  createdAt: minutesAgo(1),
  updatedAt: minutesAgo(1),
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  api.thread.mockResolvedValue({ messages: [message({ id: 'a1' })], hasMore: false });
});

describe('WorkThreadView: nhắc hẹn trong trao đổi công việc', () => {
  it('có nút Nhắc hẹn ở đầu khung; mở ra thì tải nhắc hẹn của đúng công việc', async () => {
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    expect(adapterOf).toHaveBeenCalledWith('w1', 'work_item');
    fireEvent.click(screen.getByRole('button', { name: 'Nhắc hẹn' }));
    await screen.findByRole('dialog', { name: 'Nhắc hẹn của cuộc trò chuyện' });
    await waitFor(() => expect(mockList).toHaveBeenCalled());
  });

  it('trao đổi chung của dự án dùng nhắc hẹn loại "project"', async () => {
    const general = { ...item, workItemId: 'p1', kind: 'project' } as WorkInboxItem;
    render(<WorkThreadView workItemId="p1" item={general} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    expect(adapterOf).toHaveBeenCalledWith('p1', 'project');
  });

  it('menu của một tin có "Nhắc về tin này"', async () => {
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    const text = await screen.findByText('Ai gửi chứng từ chưa?');
    fireEvent.contextMenu(text);
    expect(await screen.findByRole('menuitem', { name: 'Nhắc về tin này' })).toBeTruthy();
  });
});
