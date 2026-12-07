/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ChatMessageView, ChatPerson } from '@enterprise-platform/contracts-chat';
import { useState } from 'react';
import { chatApi } from './chat-api';
import { chatDraftStoreFor, resetChatDraftStores } from './chat-draft-react';
import { Composer, type ComposerSubmit } from './composer';

jest.mock('./chat-api', () => ({ chatApi: { upload: jest.fn(), people: jest.fn(async () => ({ people: [] })) } }));
jest.mock('./work-forward', () => ({ fetchWorkDocumentFile: jest.fn() }));
const upload = chatApi.upload as jest.MockedFunction<typeof chatApi.upload>;

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const people: ChatPerson[] = [
  { id: ME, fullName: 'Hồ Thọ', email: 'tho@test.local', avatarVersion: null },
  { id: AN, fullName: 'Nguyễn Văn An', email: 'an@test.local', avatarVersion: null },
];
const nameOf = (id: string) => people.find((p) => p.id === id)?.fullName ?? '?';

function message(id: string, body: string, senderId = AN): ChatMessageView {
  return {
    id, conversationId: 'c1', senderId, kind: 'text', body, mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null,
    clientId: null, isEdited: false, isDeleted: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  };
}

interface HarnessProps {
  conversation: string;
  me?: string;
  onSubmit?: (value: ComposerSubmit) => Promise<void> | void;
  onSaveEdit?: (m: ChatMessageView, body: string) => Promise<void> | void;
  initialReply?: ChatMessageView | null;
  initialEdit?: ChatMessageView | null;
}

/** Giống ThreadView: giữ `replyTo`/`editing`, và đặt lại chúng (cả lúc mở) bằng effect của CHA, chạy sau effect của ô soạn. */
function Harness({ conversation, me = ME, onSubmit, onSaveEdit, initialReply = null, initialEdit = null }: HarnessProps) {
  const [replyTo, setReplyTo] = useState<ChatMessageView | null>(initialReply);
  const [editing, setEditing] = useState<ChatMessageView | null>(initialEdit);
  return (
    <Composer
      key={conversation}
      conversationId={conversation}
      me={me}
      people={people}
      nameOf={nameOf}
      replyTo={replyTo}
      editing={editing}
      draftKind="chat"
      onRestoreContext={(ctx) => {
        if (ctx.editing) {
          setReplyTo(null);
          setEditing(ctx.editing);
        } else setReplyTo(ctx.replyTo);
      }}
      onCancelContext={() => {
        setReplyTo(null);
        setEditing(null);
      }}
      onSubmit={onSubmit ?? (() => undefined)}
      onSaveEdit={async (m, body) => {
        await onSaveEdit?.(m, body);
        setEditing(null);
      }}
      onTyping={jest.fn()}
    />
  );
}

const input = () => screen.getByLabelText('Nội dung tin nhắn') as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(input(), { target: { value, selectionStart: value.length } });
const settle = () => act(() => void jest.advanceTimersByTime(400));
const store = (user = ME) => chatDraftStoreFor(user);

beforeAll(() => {
  Object.assign(URL, { createObjectURL: jest.fn(() => 'blob:preview'), revokeObjectURL: jest.fn() });
});

beforeEach(() => {
  jest.useFakeTimers();
  window.localStorage.clear();
  resetChatDraftStores();
  upload.mockReset();
});
afterEach(() => jest.useRealTimers());

describe('Composer lưu bản nháp', () => {
  it('gõ dở, đổi sang cuộc khác rồi quay lại thì nháp còn, con trỏ ở cuối; cuộc kia vẫn trống', async () => {
    const view = render(<Harness conversation="c1" />);
    type('đang nhắn dở');
    view.rerender(<Harness conversation="c2" />);
    expect(input().value).toBe('');
    view.rerender(<Harness conversation="c1" />);
    await settle();
    expect(input().value).toBe('đang nhắn dở');
    expect(input().selectionStart).toBe('đang nhắn dở'.length);
  });

  it('gỡ ô soạn (đổi tab/route) rồi mở lại vẫn còn nháp; ghi sau ~300ms khi ngừng gõ', async () => {
    const view = render(<Harness conversation="c1" />);
    type('abc');
    expect(store().read('chat', 'c1')).toBeNull();
    await settle();
    expect(store().read('chat', 'c1')?.text).toBe('abc');
    view.unmount();
    render(<Harness conversation="c1" />);
    expect(input().value).toBe('abc');
  });

  it('ghi ngay khi ẩn tab (visibilitychange), pagehide và rời ô', () => {
    render(<Harness conversation="c1" />);
    type('một');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    fireEvent(document, new Event('visibilitychange'));
    expect(store().read('chat', 'c1')?.text).toBe('một');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    type('hai');
    fireEvent(window, new Event('pagehide'));
    expect(store().read('chat', 'c1')?.text).toBe('hai');
    type('ba');
    fireEvent.blur(input());
    expect(store().read('chat', 'c1')?.text).toBe('ba');
  });

  it('gửi xong thì xoá nháp; xoá hết chữ cũng xoá nháp', async () => {
    const onSubmit = jest.fn(async () => undefined);
    const view = render(<Harness conversation="c1" onSubmit={onSubmit} />);
    type('gửi đi');
    await settle();
    expect(store().read('chat', 'c1')).not.toBeNull();
    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalled();
    expect(store().read('chat', 'c1')).toBeNull();
    await settle();
    expect(store().read('chat', 'c1')).toBeNull();
    type('rồi xoá');
    await settle();
    type('');
    await settle();
    expect(store().read('chat', 'c1')).toBeNull();
    view.unmount();
  });

  it('gửi lỗi thì giữ nguyên nháp', async () => {
    const onSubmit = jest.fn(async () => {
      throw new Error('Mất mạng');
    });
    render(<Harness conversation="c1" onSubmit={onSubmit} />);
    type('chưa gửi được');
    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter' });
    });
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('Mất mạng');
    expect(input().value).toBe('chưa gửi được');
    expect(store().read('chat', 'c1')?.text).toBe('chưa gửi được');
  });

  it('nhớ tin đang trả lời và người được nhắc; gửi vẫn kèm đúng reply-to', async () => {
    const onSubmit = jest.fn(async () => undefined);
    const first = render(<Harness conversation="c1" initialReply={message('m1', 'Họp lúc mấy giờ?')} onSubmit={onSubmit} />);
    fireEvent.change(input(), { target: { value: 'Chào @ngu', selectionStart: 9 } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    await settle();
    expect(store().read('chat', 'c1')).toMatchObject({ text: 'Chào @Nguyễn Văn An ', mentions: [[AN, 'Nguyễn Văn An']], message: { id: 'm1' } });
    first.unmount();
    render(<Harness conversation="c1" onSubmit={onSubmit} />);
    await settle();
    expect(input().value).toBe('Chào @Nguyễn Văn An ');
    expect(screen.getByText(/Họp lúc mấy giờ/)).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ mentions: [AN], replyTo: expect.objectContaining({ id: 'm1' }) }));
  });

  it('sửa tin giữ nháp sửa riêng, không ghi đè nháp thường; sửa xong thì nháp thường quay lại', async () => {
    const onSaveEdit = jest.fn(async () => undefined);
    const mine = message('m2', 'tin cũ', ME);
    const view = render(<Harness conversation="c1" onSaveEdit={onSaveEdit} />);
    type('nháp thường');
    await settle();
    view.unmount();
    // Mở lại ở chế độ sửa (như bấm "Sửa tin" trên tin của mình).
    render(<Harness conversation="c1" onSaveEdit={onSaveEdit} initialEdit={mine} />);
    await settle();
    expect(input().value).toBe('tin cũ');
    type('tin cũ đã sửa');
    await settle();
    expect(store().read('chat', 'c1')?.text).toBe('nháp thường');
    expect(store().read('chat', 'c1', true)).toMatchObject({ text: 'tin cũ đã sửa', message: { id: 'm2' } });
    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter' });
    });
    expect(onSaveEdit).toHaveBeenCalledWith(mine, 'tin cũ đã sửa');
    await settle();
    expect(store().read('chat', 'c1', true)).toBeNull();
    expect(input().value).toBe('nháp thường');
    expect(store().read('chat', 'c1')?.text).toBe('nháp thường');
  });

  it('đang sửa dở mà đổi khung chat: quay lại vẫn ở chế độ sửa với chữ đã sửa', async () => {
    const mine = message('m2', 'tin cũ', ME);
    const view = render(<Harness conversation="c1" initialEdit={mine} />);
    await settle();
    type('đã sửa dở');
    view.rerender(<Harness conversation="c2" />);
    view.rerender(<Harness conversation="c1" />);
    await settle();
    expect(screen.getByText('Đang sửa tin')).toBeTruthy();
    expect(input().value).toBe('đã sửa dở');
  });

  it('huỷ sửa thì bỏ nháp sửa và trả lại nháp thường', async () => {
    store().write('chat', 'c1', { text: 'thường', mentions: [], message: null });
    const view = render(<Harness conversation="c1" initialEdit={message('m2', 'tin cũ', ME)} />);
    await settle();
    expect(input().value).toBe('tin cũ');
    fireEvent.keyDown(input(), { key: 'Escape' });
    await settle();
    expect(input().value).toBe('thường');
    expect(store().read('chat', 'c1', true)).toBeNull();
    view.unmount();
  });

  it('không lộ nháp sang người dùng khác trên cùng trình duyệt', async () => {
    const first = render(<Harness conversation="c1" />);
    type('bí mật của tôi');
    await settle();
    first.unmount();
    render(<Harness conversation="c1" me={AN} />);
    expect(input().value).toBe('');
    await settle();
    expect(store(AN).read('chat', 'c1')).toBeNull();
  });

  it('đồng bộ giữa các tab: tab không focus nhận nháp mới, tab đang gõ thì không bị ghi đè', async () => {
    render(<Harness conversation="c1" />);
    // Tab khác ghi nháp (dựng khoá giống kho này rồi bắn sự kiện `storage`).
    const writeFromOtherTab = (text: string | null) => {
      const s = store();
      const probe = chatDraftStoreFor(ME);
      probe.write('chat', 'c1', { text: text ?? 'x', mentions: [], message: null });
      const key = Object.keys(window.localStorage).find((k) => k.endsWith(':chat:c1')) as string;
      if (text === null) window.localStorage.removeItem(key);
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', { key }));
      });
      return s;
    };
    input().blur();
    writeFromOtherTab('từ tab kia');
    expect(input().value).toBe('từ tab kia');
    writeFromOtherTab(null);
    expect(input().value).toBe('');
    // Đang focus và đang gõ: giữ nguyên.
    input().focus();
    jest.spyOn(document, 'hasFocus').mockReturnValue(true);
    type('đang gõ ở tab này');
    writeFromOtherTab('tab kia đè');
    expect(input().value).toBe('đang gõ ở tab này');
  });

  it('tệp chờ gửi được giữ trong bộ nhớ khi đổi khung chat cùng phiên', async () => {
    upload.mockResolvedValue({ id: 'a1', fileName: 'anh.png', contentType: 'image/png', sizeBytes: 3, isImage: true } as never);
    const view = render(<Harness conversation="c1" />);
    const file = new File(['png'], 'anh.png', { type: 'image/png' });
    fireEvent.paste(input(), { clipboardData: { files: [file], getData: () => '' } });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByLabelText('Tệp đính kèm')).toBeTruthy();
    view.rerender(<Harness conversation="c2" />);
    expect(screen.queryByLabelText('Tệp đính kèm')).toBeNull();
    view.rerender(<Harness conversation="c1" />);
    expect(screen.getByLabelText('Tệp đính kèm')).toBeTruthy();
  });

  it('không bật draftKind thì không lưu gì', async () => {
    const view = render(
      <Composer conversationId="c9" me={ME} people={people} nameOf={nameOf} replyTo={null} editing={null} onCancelContext={jest.fn()} onSubmit={jest.fn()} onSaveEdit={jest.fn()} onTyping={jest.fn()} />,
    );
    type('không lưu');
    await settle();
    view.unmount();
    expect(window.localStorage.length).toBe(0);
  });
});
