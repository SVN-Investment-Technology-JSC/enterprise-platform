/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatMessageView } from '@enterprise-platform/contracts-chat';
import { closeContextMenu, ContextMenuRoot, contextMenuHandler } from '@enterprise-platform/shared-ui/context-menu';
import { ChatContextMenuBridge, shareMessageBody } from './chat-context-menu-bridge';
import { OPEN_CHAT_EVENT } from './chat-context';
import { ConversationRow } from './conversation-row';
import { MessageBubble } from './message-bubble';

jest.mock('./chat-api', () => ({ chatApi: { people: jest.fn(async () => ({ people: [] })), send: jest.fn() } }));
jest.mock('./forward-dialog', () => ({ ForwardDialog: ({ title, body }: { title: string; body: string }) => <div role="dialog" aria-label={title}>{body}</div> }));

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';

const view: ChatMessageView = {
  id: 'm1',
  conversationId: 'c1',
  senderId: ME,
  kind: 'text',
  body: 'Chào cả nhà',
  mentions: [],
  replyTo: null,
  attachments: [],
  reactions: [],
  systemEvent: null,
  clientId: null,
  isEdited: false,
  isDeleted: false,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const menuLabels = () =>
  within(screen.getByRole('menu', { name: 'Menu thao tác' }))
    .getAllByRole('menuitem')
    .map((item) => item.textContent);

afterEach(() => act(() => closeContextMenu()));

describe('chat dùng menu chuột phải chung của ERP', () => {
  it('chuột phải lên tin nhắn: mục của tin trước, mục của màn sau (một menu duy nhất)', () => {
    render(
      <>
        <ContextMenuRoot />
        <div onContextMenu={contextMenuHandler(() => [{ id: 'screen', label: 'Mục của màn' }], { level: 'page' })}>
          <MessageBubble message={view} me={ME} mine first last showSender nameOf={() => 'Bạn'} onReply={jest.fn()} onEdit={jest.fn()} onRecall={jest.fn()} onReact={jest.fn()} />
        </div>
      </>,
    );
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { button: 2, clientX: 10, clientY: 10 });
    const labels = menuLabels();
    expect(labels.slice(0, 2)).toEqual(['Thả cảm xúc', 'Trả lời']);
    expect(labels).toContain('Thu hồi');
    expect(labels.indexOf('Mục của màn')).toBeGreaterThan(labels.indexOf('Thu hồi'));
    expect(screen.getAllByRole('menu')).toHaveLength(1);
  });

  it('chuột phải lên cuộc trò chuyện góp mục của cuộc đó; nút "…" vẫn mở hộp menu cùng kiểu', () => {
    const onPin = jest.fn();
    render(
      <>
        <ContextMenuRoot />
        <ConversationRow label="Nhóm Kế toán" className="row" active={false} onOpen={jest.fn()} buildMenu={() => [{ id: 'pin', label: 'Ghim hội thoại', onSelect: onPin }]}>
          Nhóm Kế toán
        </ConversationRow>
      </>,
    );
    fireEvent.contextMenu(screen.getByText('Nhóm Kế toán'), { button: 2, clientX: 10, clientY: 10 });
    expect(menuLabels()[0]).toBe('Ghim hội thoại');
    fireEvent.click(screen.getByText('Ghim hội thoại'));
    expect(onPin).toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Tuỳ chọn cuộc trò chuyện Nhóm Kế toán'));
    expect(screen.getByRole('menu', { name: 'Tuỳ chọn Nhóm Kế toán' })).toBeTruthy();
  });

  it('cầu nối chat: "Nhắn tin" trên ảnh đại diện mở chat 1-1, "Gửi vào chat" mở hộp chọn nơi gửi', () => {
    const opened = jest.fn();
    window.addEventListener(OPEN_CHAT_EVENT, (event) => opened((event as CustomEvent).detail));
    render(
      <>
        <ContextMenuRoot />
        <ChatContextMenuBridge />
        <span data-ctx-user-id="u-9" data-ctx-user-name="Lê Thị B">
          B
        </span>
        <a href="/modules/finance/receipts/1">PT-0001</a>
      </>,
    );
    fireEvent.contextMenu(screen.getByText('B'), { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByText('Nhắn tin'));
    expect(opened).toHaveBeenCalledWith({ userId: 'u-9' });
    fireEvent.contextMenu(screen.getByText('PT-0001'), { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByText('Gửi vào chat'));
    expect(screen.getByRole('dialog', { name: 'Gửi vào chat' }).textContent).toBe('PT-0001\nhttp://localhost/modules/finance/receipts/1');
  });

  it('nội dung gửi vào chat: chữ (hoặc tên) rồi đường dẫn', () => {
    expect(shareMessageBody({ title: 'PT-1', url: 'https://erp/x' })).toBe('PT-1\nhttps://erp/x');
    expect(shareMessageBody({ title: 'x', text: 'đoạn chữ' })).toBe('đoạn chữ');
  });
});
