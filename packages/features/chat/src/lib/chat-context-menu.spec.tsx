/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatMessageView } from '@enterprise-platform/contracts-chat';
import { closeContextMenu, ContextMenuRoot, contextMenuHandler } from '@enterprise-platform/shared-ui/context-menu';
import { ChatContextMenuBridge, shareMessageBody } from './chat-context-menu-bridge';
import { OPEN_CHAT_EVENT } from './chat-context';
import { ConversationRow } from './conversation-row';
import { MessageBubble } from './message-bubble';
import { useMessageActionMenu } from './message-action-menu';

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
  it('chuột phải lên tin nhắn: chỉ menu của tin (menu dùng chung của khung chat), không góp vào menu chung của ERP', () => {
    function Thread() {
      const menu = useMessageActionMenu({ meId: ME, onReply: jest.fn(), onRecall: jest.fn() });
      return (
        <>
          <MessageBubble message={view} me={ME} mine first last showSender nameOf={() => 'Bạn'} onReply={jest.fn()} onReact={jest.fn()} onOpenMenu={menu.open} />
          {menu.element}
        </>
      );
    }
    render(
      <>
        <ContextMenuRoot />
        <div onContextMenu={contextMenuHandler(() => [{ id: 'screen', label: 'Mục của màn' }], { level: 'page' })}>
          <Thread />
        </div>
      </>,
    );
    fireEvent.contextMenu(screen.getByText('Chào cả nhà'), { button: 2, clientX: 10, clientY: 10 });
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    const labels = within(screen.getByRole('menu', { name: 'Thao tác với tin nhắn' }))
      .getAllByRole('menuitem')
      .map((item) => item.children[1]?.textContent);
    expect(labels).toEqual(['Trả lời', 'Sao chép', 'Thu hồi']);
    expect(screen.queryByText('Mục của màn')).toBeNull();
    expect(screen.queryByRole('menu', { name: 'Menu thao tác' })).toBeNull();
  });

  it('chuột phải lên cuộc trò chuyện mở menu RIÊNG của cuộc đó (không lẫn mục chung của ERP); nút "…" mở cùng menu', () => {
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
    expect(screen.queryByRole('menu', { name: 'Menu thao tác' })).toBeNull();
    const own = screen.getByRole('menu', { name: 'Tuỳ chọn Nhóm Kế toán' });
    expect(within(own).getAllByRole('menuitem').map((item) => item.textContent?.trim())).toEqual(['Ghim hội thoại']);
    fireEvent.click(screen.getByText('Ghim hội thoại'));
    expect(onPin).toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Tuỳ chọn cuộc trò chuyện Nhóm Kế toán'));
    expect(screen.getByRole('menu', { name: 'Tuỳ chọn Nhóm Kế toán' })).toBeTruthy();
  });

  it('dòng hội thoại: nhấn giữ trên màn cảm ứng mở menu của dòng, nhấc tay không mở cuộc; chạm nhanh thì mở cuộc', () => {
    jest.useFakeTimers();
    try {
      const onOpen = jest.fn();
      render(
        <ConversationRow label="Nhóm Kế toán" className="row" active={false} onOpen={onOpen} buildMenu={() => [{ id: 'pin', label: 'Ghim hội thoại' }]}>
          Nhóm Kế toán
        </ConversationRow>,
      );
      const row = screen.getByText('Nhóm Kế toán');
      fireEvent.touchStart(row, { touches: [{ clientX: 30, clientY: 40 }] });
      act(() => {
        jest.advanceTimersByTime(450);
      });
      expect(screen.getByRole('menu', { name: 'Tuỳ chọn Nhóm Kế toán' })).toBeTruthy();
      fireEvent.touchEnd(row);
      fireEvent.click(row);
      expect(onOpen).not.toHaveBeenCalled();
      act(() => closeContextMenu());
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      fireEvent.touchStart(row, { touches: [{ clientX: 30, clientY: 40 }] });
      act(() => {
        jest.advanceTimersByTime(100);
      });
      fireEvent.touchEnd(row);
      fireEvent.click(row);
      expect(onOpen).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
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
