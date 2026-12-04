/** @jest-environment jsdom */
import type { ChatMessage, ProjectMember } from '@enterprise-platform/contracts-workspace';
import type { AssistantSummaryProps } from '@enterprise-platform/feature-module-shell';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as api from '../workspace-api';
import { ChatDrawer } from './chat-drawer';

jest.mock('../workspace-api', () => ({
  loadChatThread: jest.fn(),
  sendChatMessage: jest.fn(),
  editChatMessage: jest.fn(),
  deleteChatMessage: jest.fn(),
}));
jest.mock('./use-directory', () => ({
  useDirectory: () => ({ people: [], orgNodes: [], degraded: false, loaded: true, nameOf: (id?: string) => `Tên ${id}`, find: () => undefined }),
}));
jest.mock('./document-panel', () => ({ UploadDialog: () => null }));
const mockLoaded = jest.fn();
jest.mock('@enterprise-platform/feature-module-shell', () => ({
  AssistantSummary: ({ subject, notes, loadOlder, onOpenNote }: AssistantSummaryProps) => (
    <>
      <button type="button" onClick={() => onOpenNote?.(0)}>
        {`${subject}: ${notes.map((note) => `${note.by} ${note.text}`).join(' | ')}`}
      </button>
      {loadOlder
        ? [false, true].map((show) => (
            <button
              key={String(show)}
              type="button"
              onClick={() => void loadOlder(200, show).then((all) => mockLoaded(all.map((note) => note.text)))}
            >
              {show ? 'Hiện đủ tin' : 'Đọc ngầm'}
            </button>
          ))
        : null}
    </>
  ),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  sendRealtime: jest.fn(),
  useRealtimeEvent: jest.fn(),
  useRealtimeStatus: () => true,
}));

const loadThread = api.loadChatThread as jest.Mock;
const deleteMessage = api.deleteChatMessage as jest.Mock;

const ME = 'me';
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const members = [{ userId: ME, role: 'member' }, { userId: 'other', role: 'member' }] as unknown as ProjectMember[];
const message = (id: string, patch: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, channelId: 'c1', body: `Nội dung ${id}`, mentions: [], isEdited: false, isDeleted: false, createdBy: ME, createdAt: minutesAgo(5), updatedAt: minutesAgo(5), ...patch }) as ChatMessage;

async function open(messages: readonly ChatMessage[], hasMore = false) {
  loadThread.mockResolvedValue({ messages, hasMore, readers: [] });
  render(
    <ChatDrawer open inline entityType="work_item" entityId="w1" title="CV-1 · Việc một" members={members} canWrite currentUserId={ME} onClose={jest.fn()} onChanged={jest.fn()} />,
  );
  await screen.findByText(messages.find((m) => !m.isDeleted)?.body ?? 'Chưa có trao đổi nào ở mục này.');
}

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it('đưa phần trao đổi đã tải cho nút tóm tắt, cũ trước mới sau; việc còn chờ cuộn tới đúng tin', async () => {
  await open([message('m1', { createdBy: 'other' }), message('m2')]);
  const summary = screen.getByRole('button', { name: 'CV-1 · Việc một: Tên other Nội dung m1 | Tên me Nội dung m2' });
  const target = document.querySelector('[data-message-id="m1"]') as HTMLElement;
  const before = target.className;
  fireEvent.click(summary);
  expect(target.className).not.toBe(before);
});

it('còn tin cũ chưa tải: Trợ lý đọc ngầm cả luồng, khung chat không đổi; chỉ khi cần cuộn tới mới hiện đủ tin', async () => {
  // Vùng tin đã đầy khung nên không tự tải trang cũ.
  jest.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
  const pages: Record<string, unknown> = {
    m3: { messages: [message('m2', { createdAt: minutesAgo(20) })], hasMore: true },
    m2: { messages: [message('m1', { createdAt: minutesAgo(30) })], hasMore: false },
  };
  await open([message('m3')], true);
  loadThread.mockImplementation(async (_type, _id, before: string) => pages[before]);
  fireEvent.click(screen.getByRole('button', { name: 'Đọc ngầm' }));
  await waitFor(() => expect(mockLoaded).toHaveBeenCalledWith(['Nội dung m1', 'Nội dung m2', 'Nội dung m3']));
  expect(screen.queryByText('Nội dung m1')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Hiện đủ tin' }));
  await screen.findByText('Nội dung m1');
  expect(screen.queryByRole('button', { name: 'Đọc ngầm' })).toBeNull();
});

describe('khung trao đổi của công việc: xoá tin', () => {
  it('nút ghi "Xoá" (không còn "Thu hồi"), hộp xác nhận hỏi "Xoá tin nhắn này?"', async () => {
    await open([message('m1')]);
    const button = screen.getByRole('button', { name: /Xoá/ });
    expect(screen.queryByText(/Thu hồi/)).toBeNull();
    fireEvent.click(button);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('Xoá tin nhắn này?')).toBeTruthy();
    expect(within(dialog).getByText('Tin sẽ biến mất với mọi người.')).toBeTruthy();
  });

  it('đồng ý xoá: gọi deleteChatMessage, tin biến mất ngay (kể cả khi lần tải lại còn mang bản cũ về), không có dòng "đã thu hồi"', async () => {
    await open([message('m1'), message('m2', { createdBy: 'other' })]);
    deleteMessage.mockResolvedValue(message('m1', { isDeleted: true, body: '' }));
    // Lần tải lại sau khi xoá còn trả bản cũ của tin (chưa kịp cập nhật): vẫn không được hiện lại.
    loadThread.mockResolvedValue({ messages: [message('m1'), message('m2', { createdBy: 'other' })], hasMore: false, readers: [] });
    fireEvent.click(screen.getByRole('button', { name: /Xoá/ }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xoá' }));
    });
    expect(deleteMessage).toHaveBeenCalledWith('m1');
    await waitFor(() => expect(screen.queryByText('Nội dung m1')).toBeNull());
    expect(screen.getByText('Nội dung m2')).toBeTruthy();
    expect(screen.queryByText(/thu hồi/i)).toBeNull();
  });
});

describe('khung trao đổi của công việc: tin đã xoá không hiện', () => {
  it('bỏ tin đã xoá mà server cũ còn trả về, không có dòng "Tin nhắn đã được thu hồi"', async () => {
    await open([message('m1'), message('gone', { isDeleted: true, body: '' })]);
    expect(screen.getByText('Nội dung m1')).toBeTruthy();
    expect(screen.queryByText(/thu hồi/i)).toBeNull();
    expect(document.querySelectorAll('[data-message-id]')).toHaveLength(1);
  });

  it('tin trả lời của tin gốc đã xoá vẫn hiện; luồng chỉ toàn tin đã xoá thì báo chưa có trao đổi', async () => {
    await open([message('root', { isDeleted: true, body: '' }), message('r1', { parentId: 'root', createdBy: 'other', body: 'Trả lời còn lại' })]);
    expect(screen.getByText('Trả lời còn lại')).toBeTruthy();
    cleanup();
    await open([message('x', { isDeleted: true, body: '' })]);
    expect(screen.getByText('Chưa có trao đổi nào ở mục này.')).toBeTruthy();
  });
});
