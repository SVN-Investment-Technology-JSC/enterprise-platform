/** @jest-environment jsdom */
import type { ChatReminder } from '@enterprise-platform/contracts-chat';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ConnectBackend } from './connect-api';
import { connectReminderAdapter } from './connect-reminders';
import { ConnectThread } from './connect-thread';
import { StaffChatThread } from './staff-chat-thread';

jest.mock('./connect-realtime', () => ({
  CUSTOMER_TYPING_TTL_MS: 5_000,
  readTypingSignal: () => null,
  useConnectRealtime: () => undefined,
  useCustomerTyping: () => undefined,
  sendCustomerTyping: () => undefined,
}));
jest.mock('./customer-notify', () => ({ closeConversationNotifications: () => Promise.resolve() }));
jest.mock('./connect-api', () => ({
  ...jest.requireActual('./connect-api'),
  customerApi: { viewing: jest.fn(() => Promise.resolve()), staffAvatar: jest.fn(() => Promise.reject(new Error('404'))), forward: jest.fn(() => Promise.resolve({})) },
  staffApi: { editMessage: jest.fn(), forward: jest.fn(), chatList: jest.fn(() => Promise.resolve({ items: [] })), viewing: jest.fn(() => Promise.resolve()) },
  createGroupApi: () => ({ avatarUrl: () => Promise.reject(new Error('404')), notes: () => Promise.resolve([]), polls: () => Promise.resolve([]) }),
}));
const mockApi = {
  kind: 'customer',
  settings: jest.fn(() => Promise.resolve({ recallWindowMinutes: 15 })),
  save: jest.fn(),
  hide: jest.fn(),
  markUnread: jest.fn(),
  saved: jest.fn(),
  search: jest.fn(),
};
jest.mock('./message-actions-api', () => ({ messageActionsApi: () => mockApi, staffMessageApi: {} }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  SearchableSelect: ({ value, onChange, options }: { value?: string; onChange?: (value: string) => void; options: { value: string; label: string }[] }) => (
    <select aria-label="Lặp lại" value={value} onChange={(event) => onChange?.(event.target.value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  ),
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({
  DateTimePickerInput: ({ value, onChange, 'aria-label': label }: { value?: string; onChange?: (iso: string) => void; 'aria-label'?: string }) => (
    <input aria-label={label} value={value ?? ''} onChange={(event) => onChange?.(event.target.value)} />
  ),
}));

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

const recent = () => new Date(Date.now() - 60_000).toISOString();
const future = new Date(Date.now() + 2 * 3_600_000).toISOString();
const msg = (over: Record<string, unknown>) => ({ id: 'm', conversationId: 'c1', senderId: 'staff-1', senderType: 'staff', senderName: 'Nhân viên An', kind: 'text', body: 'x', mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null, clientId: null, isEdited: false, isDeleted: false, createdAt: recent(), updatedAt: '', seq: 1, ...over });
const people = [{ id: 'staff-1', type: 'staff', displayName: 'Nhân viên An' }, { id: 'cus-1', type: 'customer', displayName: 'Anh Nam' }];
const conversation = () => ({
  id: 'c1', kind: 'direct', title: null, peerUserId: 'staff-1', memberIds: ['cus-1', 'staff-1'], memberCount: 2, myRole: 'member', muted: false, pinnedAt: null, unreadCount: 0, unreadMentionCount: 0,
  lastMessage: null, lastMessageAt: null, createdAt: recent(), avatarVersion: null, people,
}) as never;
const reminder = (over: Partial<ChatReminder>): ChatReminder => ({
  id: 'r1', conversationId: 'c1', messageId: null, title: 'Giao hàng', remindAt: future, repeat: 'NONE', audience: 'ALL', createdBy: 'staff-1', createdByName: 'Nhân viên An', done: false, fired: false, canManage: false, ...over,
});

function backend(kind: 'customer' | 'staff', list: ChatReminder[] = []) {
  const page = { conversation: conversation(), messages: [msg({ id: 'm1', body: 'Mai giao hàng nhé' })], hasMore: false, members: [], people, pins: [] };
  const reminders = {
    list: jest.fn(async () => ({ reminders: list })),
    create: jest.fn(async (_id: string, input: { title: string; remindAt: string; audience?: string }) => reminder({ id: 'new', title: input.title, remindAt: input.remindAt, audience: (input.audience ?? 'SELF') as 'SELF', canManage: true })),
    update: jest.fn(),
    remove: jest.fn(),
  };
  const b = {
    kind, conversations: jest.fn(), page: jest.fn().mockResolvedValue(page), send: jest.fn().mockResolvedValue({ message: {} }), edit: jest.fn(), recall: jest.fn(), react: jest.fn(), pin: jest.fn().mockResolvedValue({ pins: [] }),
    markRead: jest.fn().mockResolvedValue(undefined), search: jest.fn().mockResolvedValue({ messages: [], hasMore: false }), upload: jest.fn(), attachmentUrl: jest.fn(),
    shared: jest.fn().mockResolvedValue({ items: [], hasMore: false, nextBefore: null }),
    reminders,
  } as unknown as jest.Mocked<ConnectBackend>;
  return { b, reminders };
}

const bubbleOf = (text: string) => screen.getByText(text).closest('[data-message-id]') as HTMLElement;

describe('Nhắc hẹn trong chat với khách (giao diện)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('bộ điều hợp: nhân viên có "Cả cuộc", khách chỉ "Nhắc tôi"; không có API thì không có nút', async () => {
    const staff = backend('staff');
    const adapter = connectReminderAdapter(staff.b, 'c1');
    expect(adapter).toMatchObject({ allowAll: true, allLabel: 'Cả cuộc' });
    await adapter?.list();
    expect(staff.reminders.list).toHaveBeenCalledWith('c1');
    expect(connectReminderAdapter(backend('customer').b, 'c1')?.allowAll).toBe(false);
    expect(connectReminderAdapter({ kind: 'staff' } as never, 'c1')).toBeNull();
  });

  it('khách: nút "Nhắc hẹn" ở đầu khung mở danh sách (thấy nhắc cả cuộc của nhân viên); "Nhắc về tin này" mở hộp tạo điền sẵn, không có "Cả cuộc"', async () => {
    const { b, reminders } = backend('customer', [reminder({})]);
    render(<ConnectThread backend={b} conversation={conversation()} meId="cus-1" tenantName="Công ty A" />);
    await screen.findByText('Mai giao hàng nhé');
    fireEvent.click(screen.getByRole('button', { name: 'Nhắc hẹn' }));
    const panel = await screen.findByRole('dialog', { name: 'Nhắc hẹn của cuộc trò chuyện' });
    await within(panel).findByText('Giao hàng');
    expect(within(panel).getByText('Cả cuộc')).toBeTruthy();
    expect(reminders.list).toHaveBeenCalledWith('c1');

    fireEvent.contextMenu(bubbleOf('Mai giao hàng nhé'), { clientX: 20, clientY: 20 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Nhắc về tin này/ }));
    const title = (await screen.findByPlaceholderText('Ví dụ: Gửi báo giá cho khách')) as HTMLInputElement;
    expect(title.value).toBe('Mai giao hàng nhé');
    expect(screen.queryByLabelText('Cả cuộc')).toBeNull();
    expect(screen.getByLabelText('Chỉ mình tôi')).toBeTruthy();
    const buttons = screen.getAllByRole('button', { name: /Tạo|Lưu/ });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(reminders.create).toHaveBeenCalledWith('c1', expect.objectContaining({ title: 'Mai giao hàng nhé', audience: 'SELF', messageId: 'm1' })));
  });

  it('khách: chip "Nhắc hẹn" ở cột thông tin mở danh sách', async () => {
    const { b } = backend('customer');
    render(<ConnectThread backend={b} conversation={conversation()} meId="cus-1" tenantName="Công ty A" />);
    await screen.findByText('Mai giao hàng nhé');
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin hội thoại' }));
    const chips = await screen.findAllByRole('button', { name: 'Nhắc hẹn' });
    fireEvent.click(chips[chips.length - 1]);
    expect(await screen.findByRole('dialog', { name: 'Nhắc hẹn của cuộc trò chuyện' })).toBeTruthy();
  });

  it('nhân viên: nút ở đầu khung do nơi dùng dựng (tools.reminders); tạo "Cả cuộc" gửi audience ALL', async () => {
    const { b, reminders } = backend('staff');
    render(<StaffChatThread backend={b} conversationId="c1" meId="staff-1" title="Anh Nam" header={(tools) => <div data-testid="head">{tools.reminders}</div>} />);
    await screen.findByText('Mai giao hàng nhé');
    fireEvent.click(within(screen.getByTestId('head')).getByRole('button', { name: 'Nhắc hẹn' }));
    fireEvent.click(await screen.findByRole('button', { name: /Tạo nhắc hẹn/ }));
    fireEvent.change(await screen.findByPlaceholderText('Ví dụ: Gửi báo giá cho khách'), { target: { value: 'Gọi lại khách' } });
    fireEvent.click(screen.getByLabelText('Cả cuộc'));
    const buttons = screen.getAllByRole('button', { name: /Tạo|Lưu/ });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(reminders.create).toHaveBeenCalledWith('c1', expect.objectContaining({ title: 'Gọi lại khách', audience: 'ALL' })));
  });
});
