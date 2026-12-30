/** @jest-environment jsdom */
import type { ProjectMember } from '@enterprise-platform/contracts-workspace';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ChatDrawer } from './chat-drawer';

/**
 * Khung trao đổi của Dự án & Công việc với luồng trao đổi THẬT của gói chat (chỉ giả máy chủ): bong bóng, thanh nút khi rê chuột,
 * menu tin, ô soạn đúng là bộ chung của mọi khung chat.
 */
const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const chatMessage = (id: string, body: string, createdBy: string, minutes: number) => ({
  id,
  channelId: 'c1',
  body,
  mentions: [],
  isEdited: false,
  isDeleted: false,
  createdBy,
  createdAt: at(minutes),
  updatedAt: at(minutes),
});

/** Các lời gọi máy chủ (đường dẫn, phương thức, thân) để kiểm khung gọi đúng kênh. */
const mockCalls: { url: string; method: string; body: unknown }[] = [];
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  sendRealtime: jest.fn(),
  useRealtimeEvent: jest.fn(),
  useRealtimeStatus: () => true,
  authFetch: jest.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    mockCalls.push({ url, method, body });
    const reply = (value: unknown) => ({ ok: true, status: 200, json: async () => value });
    if (url.startsWith('/api/platform/v1/people')) {
      return reply({
        people: [
          { id: 'aaaaaaaa-0000-4000-8000-000000000001', fullName: 'Hồ Thọ', email: 'tho@test.local' },
          { id: 'aaaaaaaa-0000-4000-8000-000000000002', fullName: 'Nguyễn An', email: 'an@test.local' },
        ],
      });
    }
    if (url === '/api/workspace/v1/chat/messages' && method === 'POST') {
      return reply({ message: { ...mockMessage('a3', String(body.body), 'aaaaaaaa-0000-4000-8000-000000000001', 0) }, droppedMentions: [] });
    }
    if (/\/api\/workspace\/v1\/chat\/(work_item|project)\//.test(url)) {
      return reply({
        messages: [
          mockMessage('a1', 'Đã khảo sát chưa?', 'aaaaaaaa-0000-4000-8000-000000000002', 5),
          mockMessage('a2', 'Xong rồi', 'aaaaaaaa-0000-4000-8000-000000000001', 2),
        ],
        hasMore: false,
        readers: [],
      });
    }
    return reply({});
  }),
}));
function mockMessage(id: string, body: string, createdBy: string, minutes: number) {
  return chatMessage(id, body, createdBy, minutes);
}
jest.mock('./use-directory', () => ({
  useDirectory: () => ({ people: [], orgNodes: [], degraded: false, loaded: true, nameOf: () => 'Hồ Thọ', find: () => undefined }),
}));
jest.mock('./document-panel', () => ({ UploadDialog: () => null }));
jest.mock('@enterprise-platform/feature-module-shell', () => ({ useAssistantEmbed: () => false, AssistantSummary: () => null }));

const members = [{ userId: ME, role: 'member' }, { userId: AN, role: 'member' }] as unknown as ProjectMember[];

// Thân khung trao đổi tải tách (`lazy`): nạp sẵn một lần để lần render đầu không phải chờ biên dịch module trong CI đang bận (từng quá 1 giây mặc định).
beforeAll(async () => {
  await import('./chat-drawer-thread');
}, 60_000);

beforeEach(() => {
  mockCalls.length = 0;
});

it('bong bóng, thanh nút rê chuột, menu tin và ô soạn là bộ chung; gửi tin vào đúng kênh công việc', async () => {
  const onChanged = jest.fn();
  render(<ChatDrawer open inline entityType="work_item" entityId="w1" title="CV-1 · Khảo sát" members={members} canWrite currentUserId={ME} projectId="p1" onClose={jest.fn()} onChanged={onChanged} />);
  const bubble = (await screen.findByText('Đã khảo sát chưa?', undefined, { timeout: 10_000 })).closest('[data-message-id]') as HTMLElement;
  expect(mockCalls.some((call) => call.url === '/api/workspace/v1/chat/work_item/w1')).toBe(true);
  expect(within(bubble).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(
    expect.arrayContaining(['Thả tim', 'Thả cảm xúc', 'Trả lời', 'Chuyển tiếp', 'Thêm']),
  );
  expect(screen.getByText(/Đã gửi/)).toBeTruthy();
  fireEvent.contextMenu(screen.getByText('Xong rồi'), { clientX: 10, clientY: 10 });
  expect(within(screen.getByRole('menu', { name: 'Thao tác với tin nhắn' })).getByRole('menuitem', { name: /Thu hồi/ })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });

  const box = screen.getByPlaceholderText('Nhập tin nhắn tới CV-1 · Khảo sát');
  fireEvent.change(box, { target: { value: 'Chào', selectionStart: 4 } });
  fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
  await waitFor(() =>
    expect(mockCalls.find((call) => call.method === 'POST' && call.url === '/api/workspace/v1/chat/messages')?.body).toEqual({
      entityType: 'work_item',
      entityId: 'w1',
      body: 'Chào',
      mentions: [],
    }),
  );
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
}, 30_000);

it('chỉ xem: không có ô soạn, hiện câu của nơi gọi', async () => {
  render(
    <ChatDrawer open inline entityType="project" entityId="p1" title="DA-1 · Alpha" members={members} canWrite={false} readOnlyNote="Dự án đã lưu trữ." currentUserId={ME} projectId="p1" onClose={jest.fn()} onChanged={jest.fn()} />,
  );
  expect(await screen.findByText('Đã khảo sát chưa?', undefined, { timeout: 10_000 })).toBeTruthy();
  expect(mockCalls.some((call) => call.url === '/api/workspace/v1/chat/project/p1')).toBe(true);
  expect(screen.getByText('Dự án đã lưu trữ.')).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
}, 30_000);
