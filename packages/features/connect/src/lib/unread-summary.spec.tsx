/** @jest-environment jsdom */
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { ConnectBackend } from './connect-api';
import { StaffChatThread } from './staff-chat-thread';
import { CONNECT_UNREAD_SUMMARY_MIN, loadConnectUnread } from './unread-summary';

const mockRender = jest.fn((props: { subject: string; notes: ReadonlyArray<{ by: string; text: string }>; onOpenNote: (index: number) => void }) => (
  <div data-testid="summary">
    {props.subject}: {props.notes.length} tin
    <button type="button" onClick={() => props.onOpenNote(0)}>mở tin đầu</button>
  </div>
));
let mockEnabled = true;
jest.mock('@enterprise-platform/feature-chat', () => ({
  // Ghi âm dùng chung thật (nút + dòng trạng thái).
  ...(jest.requireActual('../../../chat/src/lib/voice-record') as Record<string, unknown>),
  ...jest.requireActual('@enterprise-platform/feature-chat'),
  useChatUnreadRenderer: () => (mockEnabled ? mockRender : undefined),
}));
jest.mock('./connect-realtime', () => ({ readTypingSignal: () => null, useConnectRealtime: () => undefined }));
jest.mock('./connect-api', () => ({
  ...jest.requireActual('./connect-api'),
  staffApi: { editMessage: jest.fn(), forward: jest.fn(), chatList: jest.fn(() => Promise.resolve({ items: [] })) },
  createGroupApi: () => ({ avatarUrl: () => Promise.reject(new Error('404')), notes: () => Promise.resolve([]), polls: () => Promise.resolve([]) }),
}));
jest.mock('./message-actions-api', () => ({ messageActionsApi: () => ({ kind: 'staff', settings: jest.fn(() => Promise.resolve({ recallWindowMinutes: 15 })) }), staffMessageApi: {} }));

beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    observe = jest.fn();
    disconnect = jest.fn();
  };
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= class {
    observe = jest.fn();
    unobserve = jest.fn();
    disconnect = jest.fn();
  };
  (globalThis as unknown as { crypto: { randomUUID: () => string } }).crypto.randomUUID ??= () => 'uuid';
});

const msg = (seq: number, over: Record<string, unknown> = {}) => ({
  id: `m${seq}`, conversationId: 'c1', senderId: 'cus-1', senderType: 'customer', senderName: 'Anh Nam', kind: 'text', body: `Tin số ${seq}`, mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null, clientId: null,
  isEdited: false, isDeleted: false, createdAt: new Date(2026, 11, 29, 8, seq).toISOString(), updatedAt: '', seq, ...over,
});
const people = [{ id: 'cus-1', type: 'customer', displayName: 'Anh Nam' }, { id: 'staff-1', type: 'staff', displayName: 'Nhân viên An' }];

describe('Trợ lý tóm tắt tin chưa đọc ở chat với khách (phía nhân viên)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockEnabled = true;
  });

  it('loadConnectUnread: lấy đúng phần chưa đọc (bỏ tin của mình), tải lùi khi thiếu, bỏ tin tự xoá của khách', async () => {
    const older = { messages: [msg(1), msg(2), msg(3, { expiresAt: '2027-01-01T00:00:00Z' })], hasMore: false };
    const backend = { page: jest.fn().mockResolvedValue(older) };
    const first = { messages: [msg(4), msg(5, { senderId: 'staff-1', senderType: 'staff' }), msg(6), msg(7, { autoDeleted: true })], hasMore: true };
    const list = await loadConnectUnread(backend, 'c1', first as never, 5, 'staff-1');
    expect(backend.page).toHaveBeenCalledWith('c1', 'm4');
    // 5 tin chưa đọc từ người khác: m2, m3, m4, m6, m7 → bỏ m3 (có hạn tự xoá), m7 (đã tự xoá); tin của mình m5 nằm giữa vẫn hiện (như chat nội bộ).
    expect(list.map((m) => m.id)).toEqual(['m2', 'm4', 'm5', 'm6']);
  });

  it(`đủ ${CONNECT_UNREAD_SUMMARY_MIN} tin chưa đọc: hiện bản tóm tắt trên dải tin; bấm căn cứ thì tới tin; ít hơn hoặc chưa bật Trợ lý thì không có`, async () => {
    const messages = Array.from({ length: 20 }, (_, i) => msg(i + 1));
    const page = { conversation: { id: 'c1', kind: 'direct', unreadCount: 16, people }, messages, hasMore: false, members: [], people, pins: [] };
    const backend = {
      kind: 'staff', page: jest.fn().mockResolvedValue(page), markRead: jest.fn().mockResolvedValue(undefined), send: jest.fn(), edit: jest.fn(), recall: jest.fn(), react: jest.fn(), pin: jest.fn(), search: jest.fn(), upload: jest.fn(), attachmentUrl: jest.fn(),
      shared: jest.fn().mockResolvedValue({ items: [], hasMore: false, nextBefore: null }),
    } as unknown as ConnectBackend;
    const view = render(<StaffChatThread backend={backend} conversationId="c1" meId="staff-1" title="Anh Nam" />);
    expect(await screen.findByTestId('summary')).toBeTruthy();
    expect(screen.getByTestId('summary').textContent).toContain('Anh Nam: 16 tin');
    expect(mockRender.mock.calls.at(-1)?.[0].notes[0]).toMatchObject({ by: 'Anh Nam', text: 'Tin số 5' });
    fireEvent.click(screen.getByRole('button', { name: 'mở tin đầu' }));
    view.unmount();

    const few = { ...page, conversation: { ...page.conversation, unreadCount: 3 } };
    (backend.page as jest.Mock).mockResolvedValue(few);
    const second = render(<StaffChatThread backend={backend} conversationId="c1" meId="staff-1" title="Anh Nam" />);
    await waitFor(() => expect(backend.page).toHaveBeenCalled());
    await screen.findByText('Tin số 20');
    expect(screen.queryByTestId('summary')).toBeNull();
    second.unmount();

    mockEnabled = false;
    (backend.page as jest.Mock).mockResolvedValue(page);
    render(<StaffChatThread backend={backend} conversationId="c1" meId="staff-1" title="Anh Nam" />);
    await screen.findByText('Tin số 20');
    expect(screen.queryByTestId('summary')).toBeNull();
  });
});
