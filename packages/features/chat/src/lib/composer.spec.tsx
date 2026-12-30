/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CHAT_MENTION_ALL_ID, type ChatPerson } from '@enterprise-platform/contracts-chat';
import { chatApi } from './chat-api';
import { Composer, composerPlaceholder } from './composer';
import { fetchWorkDocumentFile } from './work-forward';

jest.mock('./stickers/lottie-loader', () => ({ loadStickerJson: jest.fn(async () => null), loadLottiePlayer: jest.fn(async () => ({})) }));
jest.mock('./chat-api', () => ({ chatApi: { upload: jest.fn(), people: jest.fn(async () => ({ people: [] })) } }));
jest.mock('./work-forward', () => ({ fetchWorkDocumentFile: jest.fn() }));
const upload = chatApi.upload as jest.MockedFunction<typeof chatApi.upload>;
const fetchDocumentFile = fetchWorkDocumentFile as jest.MockedFunction<typeof fetchWorkDocumentFile>;

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const people: ChatPerson[] = [
  { id: ME, fullName: 'Hồ Thọ', email: 'tho@test.local', avatarVersion: null },
  { id: AN, fullName: 'Nguyễn Văn An', email: 'an@test.local', avatarVersion: null },
];

beforeAll(() => {
  Object.assign(URL, { createObjectURL: jest.fn(() => 'blob:preview'), revokeObjectURL: jest.fn() });
});

function setup(overrides: Partial<Parameters<typeof Composer>[0]> = {}) {
  const onSubmit = jest.fn(async () => undefined);
  const onTyping = jest.fn();
  render(
    <Composer
      conversationId="c1"
      me={ME}
      people={people}
      nameOf={(id) => people.find((p) => p.id === id)?.fullName ?? '?'}
      replyTo={null}
      editing={null}
      onCancelContext={jest.fn()}
      onSubmit={onSubmit}
      onSaveEdit={jest.fn()}
      onTyping={onTyping}
      {...overrides}
    />,
  );
  return { onSubmit, onTyping, input: screen.getByLabelText('Nội dung tin nhắn') as HTMLTextAreaElement };
}

describe('Composer', () => {
  beforeEach(() => upload.mockReset());

  it('Enter gửi, Shift+Enter không gửi; báo đang gõ rồi ngừng khi gửi xong', async () => {
    const { input, onSubmit, onTyping } = setup();
    fireEvent.change(input, { target: { value: 'Xin chào', selectionStart: 8 } });
    expect(onTyping).toHaveBeenCalledWith(true);
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalledWith({ body: 'Xin chào', mentions: [], attachments: [], replyTo: null });
    expect(onTyping).toHaveBeenLastCalledWith(false);
    expect(input.value).toBe('');
  });

  it('gõ "@" hiện gợi ý (không có chính mình), chọn bằng Enter thì chèn tên và gửi kèm người được nhắc', async () => {
    const { input, onSubmit } = setup();
    fireEvent.change(input, { target: { value: 'Chào @ngu', selectionStart: 9 } });
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0].textContent).toContain('Nguyễn Văn An');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('Chào @Nguyễn Văn An ');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ body: 'Chào @Nguyễn Văn An', mentions: [AN] }));
  });

  it('nhóm (allowMentionAll): gõ "@" thấy @all đứng đầu, chọn thì chèn "@all " và gửi kèm id đặc biệt', async () => {
    const { input, onSubmit } = setup({ allowMentionAll: true });
    fireEvent.change(input, { target: { value: 'Họp @', selectionStart: 5 } });
    const options = screen.getAllByRole('option');
    expect(options[0].textContent).toContain('@all');
    expect(options[0].textContent).toContain('Tất cả mọi người');
    expect(options[1].textContent).toContain('Nguyễn Văn An');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('Họp @all ');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ body: 'Họp @all', mentions: [CHAT_MENTION_ALL_ID] }));
  });

  it('gõ "@al" vẫn gợi ý @all; gõ tên người thì @all không chen vào; xoá chữ @all thì không gửi kèm id đặc biệt', async () => {
    const { input, onSubmit } = setup({ allowMentionAll: true });
    fireEvent.change(input, { target: { value: '@al', selectionStart: 3 } });
    expect(screen.getAllByRole('option')[0].textContent).toContain('@all');
    fireEvent.change(input, { target: { value: '@ngu', selectionStart: 4 } });
    expect(screen.getAllByRole('option').map((option) => option.textContent).join('|')).not.toContain('@all');
    fireEvent.change(input, { target: { value: 'không nhắc ai', selectionStart: 13 } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ mentions: [] }));
  });

  it('chat 1-1 (không allowMentionAll): không có mục @all, chữ "@all" gõ tay cũng không gửi kèm id đặc biệt', async () => {
    const { input, onSubmit } = setup();
    fireEvent.change(input, { target: { value: '@', selectionStart: 1 } });
    expect(screen.getAllByRole('option').map((option) => option.textContent).join('|')).not.toContain('@all');
    fireEvent.change(input, { target: { value: '@all ơi', selectionStart: 7 } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ body: '@all ơi', mentions: [] }));
  });

  it('dán ảnh (Ctrl+V) là đính kèm ngay, chờ tải xong mới gửi được', async () => {
    let finish: (value: Awaited<ReturnType<typeof chatApi.upload>>) => void = () => undefined;
    upload.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const { input, onSubmit } = setup();
    const image = new File(['png'], 'image.png', { type: 'image/png' });
    fireEvent.paste(input, { clipboardData: { files: [image], getData: () => '' } });
    expect(await screen.findByText('Đang tải lên…')).toBeTruthy();
    expect((screen.getByLabelText('Gửi') as HTMLButtonElement).disabled).toBe(true);
    expect(upload.mock.calls[0][1].name).toMatch(/^anh-dan-\d{8}-\d{6}\.png$/);
    const attachment = { id: 'f1', fileName: 'anh.png', contentType: 'image/png', sizeBytes: 3, isImage: true };
    await act(async () => finish(attachment));
    await waitFor(() => expect((screen.getByLabelText('Gửi') as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Gửi'));
    });
    expect(onSubmit).toHaveBeenCalledWith({ body: '', mentions: [], attachments: [attachment], replyTo: null });
  });

  it('chặn loại tệp không gửi được', async () => {
    const { input } = setup();
    fireEvent.paste(input, { clipboardData: { files: [new File(['x'], 'virus.exe', { type: 'application/x-msdownload' })], getData: () => '' } });
    expect((await screen.findByRole('alert')).textContent).toContain('loại tệp này không gửi được');
    expect(upload).not.toHaveBeenCalled();
  });

  it('chèn biểu tượng cảm xúc từ bảng chọn', async () => {
    const { input } = setup();
    fireEvent.click(screen.getByLabelText('Biểu tượng cảm xúc'));
    const dialog = screen.getByRole('dialog', { name: 'Chọn biểu tượng cảm xúc' });
    await waitFor(() => expect(dialog.querySelectorAll('button[class*="emojiCell"]').length).toBeGreaterThan(20));
    const cells = dialog.querySelectorAll('button[class*="emojiCell"]');
    fireEvent.click(cells[0]);
    expect(input.value).toBe(String.fromCodePoint(0x1f600));
  });

  describe('kéo thả tài liệu Workspace vào ô soạn', () => {
    const PROJECT = '11111111-1111-4111-8111-111111111111';
    const DOC = '22222222-2222-4222-8222-222222222222';
    const PAYLOAD = `ep-doc:${PROJECT}:${DOC}`;
    const META = JSON.stringify({ name: 'Báo cáo Q1.pdf', contentType: 'application/pdf', sizeBytes: 2048 });
    const documentTransfer = () => ({
      types: ['text/plain', 'application/x-ep-document'],
      files: [] as File[],
      dropEffect: 'none',
      getData: (type: string) => (type === 'text/plain' ? PAYLOAD : type === 'application/x-ep-document' ? META : ''),
    });
    const referenced = { id: DOC, fileName: 'Báo cáo Q1.pdf', contentType: 'application/pdf', sizeBytes: 2048, isImage: false };

    it('đính kèm theo THAM CHIẾU khi nơi dùng cho phép: không tải lại, gửi kèm id tài liệu, bỏ đi không xoá tài liệu gốc', async () => {
      const onDiscardUpload = jest.fn();
      const attachDocument = jest.fn(async () => referenced);
      const { input, onSubmit } = setup({ attachDocument, onDiscardUpload });
      await act(async () => {
        fireEvent.drop(input, { dataTransfer: documentTransfer() });
      });
      expect(attachDocument).toHaveBeenCalledWith({ projectId: PROJECT, documentId: DOC, name: 'Báo cáo Q1.pdf', contentType: 'application/pdf', sizeBytes: 2048 });
      expect(fetchDocumentFile).not.toHaveBeenCalled();
      expect(upload).not.toHaveBeenCalled();
      expect(await screen.findByText('Báo cáo Q1.pdf')).toBeTruthy();
      expect(screen.getByText('2 KB')).toBeTruthy();
      await act(async () => {
        fireEvent.click(screen.getByLabelText('Gửi'));
      });
      expect(onSubmit).toHaveBeenCalledWith({ body: '', mentions: [], attachments: [referenced], replyTo: null });
    });

    it('tài liệu tham chiếu bị bỏ khỏi ô soạn thì KHÔNG báo dọn tệp (đó là tài liệu có sẵn của dự án, không phải tệp vừa tải lên)', async () => {
      const onDiscardUpload = jest.fn();
      setup({ attachDocument: async () => referenced, onDiscardUpload });
      await act(async () => {
        fireEvent.drop(screen.getByLabelText('Nội dung tin nhắn'), { dataTransfer: documentTransfer() });
      });
      await screen.findByText('Báo cáo Q1.pdf');
      fireEvent.click(screen.getByLabelText('Bỏ Báo cáo Q1.pdf'));
      expect(onDiscardUpload).not.toHaveBeenCalled();
      expect(screen.queryByText('Báo cáo Q1.pdf')).toBeNull();
    });

    it('không tham chiếu được (nơi dùng trả null, hoặc chat nội bộ): tải tệp về rồi tải lên như tệp từ Windows, GIỮ NGUYÊN tên gốc', async () => {
      const file = new File(['pdf'], 'Báo cáo Q1.pdf', { type: 'application/pdf' });
      fetchDocumentFile.mockResolvedValue({ file, name: 'Báo cáo Q1.pdf' });
      upload.mockResolvedValue({ id: 'u1', fileName: 'Báo cáo Q1.pdf', contentType: 'application/pdf', sizeBytes: 3, isImage: false });
      const { onSubmit } = setup({ attachDocument: async () => null });
      await act(async () => {
        fireEvent.drop(screen.getByLabelText('Nội dung tin nhắn'), { dataTransfer: documentTransfer() });
      });
      await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
      expect(fetchDocumentFile).toHaveBeenCalledWith(DOC);
      expect(upload.mock.calls[0]?.[1].name).toBe('Báo cáo Q1.pdf');
      await waitFor(() => expect((screen.getByLabelText('Gửi') as HTMLButtonElement).disabled).toBe(false));
      await act(async () => {
        fireEvent.click(screen.getByLabelText('Gửi'));
      });
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ attachments: [expect.objectContaining({ id: 'u1' })] }));
    });

    it('chat nội bộ (không có attachDocument): luôn tải về rồi tải lên', async () => {
      fetchDocumentFile.mockResolvedValue({ file: new File(['pdf'], 'Báo cáo Q1.pdf', { type: 'application/pdf' }), name: 'Báo cáo Q1.pdf' });
      upload.mockResolvedValue({ id: 'u2', fileName: 'Báo cáo Q1.pdf', contentType: 'application/pdf', sizeBytes: 3, isImage: false });
      setup();
      await act(async () => {
        fireEvent.drop(screen.getByLabelText('Nội dung tin nhắn'), { dataTransfer: documentTransfer() });
      });
      await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
      expect(upload.mock.calls[0]?.[0]).toBe('c1');
    });

    it('tệp không lấy được (đã xoá, mất quyền, quá lớn): hiện lỗi ngay trên thẻ tệp, không gửi được cho tới khi bỏ', async () => {
      fetchDocumentFile.mockResolvedValue({ file: null, name: 'Báo cáo Q1.pdf' });
      setup();
      await act(async () => {
        fireEvent.drop(screen.getByLabelText('Nội dung tin nhắn'), { dataTransfer: documentTransfer() });
      });
      expect(await screen.findByText(/không lấy được tệp/)).toBeTruthy();
      expect(upload).not.toHaveBeenCalled();
    });

    it('chỉ báo "Thả để đính kèm" hiện khi kéo tài liệu hoặc tệp qua, tắt sau khi thả', async () => {
      setup({ attachDocument: async () => referenced });
      const input = screen.getByLabelText('Nội dung tin nhắn');
      expect(screen.queryByText('Thả để đính kèm')).toBeNull();
      fireEvent.dragOver(input, { dataTransfer: documentTransfer() });
      expect(screen.getByText('Thả để đính kèm')).toBeTruthy();
      await act(async () => {
        fireEvent.drop(input, { dataTransfer: documentTransfer() });
      });
      expect(screen.queryByText('Thả để đính kèm')).toBeNull();
      fireEvent.dragOver(input, { dataTransfer: { types: ['Files'], files: [], dropEffect: 'none', getData: () => '' } });
      expect(screen.getByText('Thả để đính kèm')).toBeTruthy();
    });

    it('có lý do chặn đính kèm: không nhận, không hiện chỉ báo', async () => {
      const attachDocument = jest.fn(async () => referenced);
      setup({ attachDocument, attachDisabledReason: 'Chưa có dự án' });
      const input = screen.getByLabelText('Nội dung tin nhắn');
      fireEvent.dragOver(input, { dataTransfer: documentTransfer() });
      expect(screen.queryByText('Thả để đính kèm')).toBeNull();
      await act(async () => {
        fireEvent.drop(input, { dataTransfer: documentTransfer() });
      });
      expect(attachDocument).not.toHaveBeenCalled();
    });
  });
});

describe('Composer: nút chia sẻ vị trí', () => {
  const setGeo = (value: unknown) => Object.defineProperty(navigator, 'geolocation', { value, configurable: true });
  afterEach(() => setGeo(undefined));

  it('chỉ hiện khi nơi dùng bật chia sẻ vị trí VÀ thiết bị có định vị (trao đổi công việc không có nút)', () => {
    setGeo({ getCurrentPosition: jest.fn() });
    setup();
    expect(screen.queryByRole('button', { name: 'Chia sẻ vị trí' })).toBeNull();
  });

  it('có onSendLocation và định vị: bấm nút mở hộp chia sẻ vị trí', async () => {
    setGeo({ getCurrentPosition: jest.fn() });
    setup({ onSendLocation: jest.fn(), allowLiveLocation: true });
    fireEvent.click(screen.getByRole('button', { name: 'Chia sẻ vị trí' }));
    expect(await screen.findByRole('dialog', { name: 'Chia sẻ vị trí' })).toBeTruthy();
  });

  it('thiết bị không có định vị thì ẩn nút', () => {
    setGeo(undefined);
    setup({ onSendLocation: jest.fn() });
    expect(screen.queryByRole('button', { name: 'Chia sẻ vị trí' })).toBeNull();
  });
});

describe('Composer: nhãn dán, gõ tắt emoji', () => {
  const cp = (...points: number[]) => String.fromCodePoint(...points);
  const typeText = (input: HTMLTextAreaElement, value: string) => fireEvent.change(input, { target: { value, selectionStart: value.length } });

  it('gõ từ khoá ngắn hiện hàng gợi ý nhãn dán; bấm là gửi ngay (kèm tin đang trả lời) và xoá chữ đã gõ', async () => {
    const onSendSticker = jest.fn(async () => undefined);
    const { input, onSubmit } = setup({ onSendSticker });
    typeText(input, 'haha');
    const bar = screen.getByRole('group', { name: 'Gợi ý nhãn dán' });
    const options = bar.querySelectorAll('button');
    expect(options.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      fireEvent.click(options[0]);
    });
    expect(onSendSticker).toHaveBeenCalledWith(expect.stringMatching(/^noto-/), null);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(input.value).toBe('');
    expect(screen.queryByRole('group', { name: 'Gợi ý nhãn dán' })).toBeNull();
  });

  it('gõ đúng một emoji cũng gợi ý nhãn dán; chữ dài hoặc không phải từ khoá thì không', () => {
    const { input } = setup({ onSendSticker: jest.fn() });
    typeText(input, cp(0x1f602));
    expect(screen.getByRole('group', { name: 'Gợi ý nhãn dán' }).querySelectorAll('button')).toHaveLength(1);
    typeText(input, 'họp lúc chín giờ sáng mai nhé mọi người');
    expect(screen.queryByRole('group', { name: 'Gợi ý nhãn dán' })).toBeNull();
    typeText(input, 'xyzxyz');
    expect(screen.queryByRole('group', { name: 'Gợi ý nhãn dán' })).toBeNull();
  });

  it('Esc tắt gợi ý cho chữ đó; Enter vẫn gửi chữ như tin thường', async () => {
    const { input, onSubmit } = setup({ onSendSticker: jest.fn() });
    typeText(input, 'ok');
    expect(screen.queryByRole('group', { name: 'Gợi ý nhãn dán' })).not.toBeNull();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Gợi ý nhãn dán' })).toBeNull();
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalledWith({ body: 'ok', mentions: [], attachments: [], replyTo: null });
  });

  it('không có onSendSticker (trao đổi công việc) thì không gợi ý và không có tab nhãn dán', () => {
    const { input } = setup();
    typeText(input, 'haha');
    expect(screen.queryByRole('group', { name: 'Gợi ý nhãn dán' })).toBeNull();
    fireEvent.click(screen.getByLabelText('Biểu tượng cảm xúc'));
    expect(screen.queryByRole('tab', { name: 'Nhãn dán' })).toBeNull();
  });

  it('đang sửa tin thì không gợi ý và bảng không có nhãn dán', () => {
    const editing = {
      id: 'm9', conversationId: 'c1', senderId: ME, kind: 'text' as const, body: 'haha', mentions: [], replyTo: null, attachments: [], reactions: [],
      systemEvent: null, clientId: null, isEdited: false, isDeleted: false, createdAt: '', updatedAt: '',
    };
    setup({ onSendSticker: jest.fn(), editing });
    expect(screen.queryByRole('group', { name: 'Gợi ý nhãn dán' })).toBeNull();
  });

  it('mở bảng từ nút "Emoji và nhãn dán", bấm nhãn dán trong bảng gửi ngay', async () => {
    const onSendSticker = jest.fn(async () => undefined);
    setup({ onSendSticker });
    fireEvent.click(screen.getByLabelText('Emoji và nhãn dán'));
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Gửi nhãn dán' })[0]);
    });
    expect(onSendSticker).toHaveBeenCalledTimes(1);
  });

  it('gõ tắt `:)` rồi khoảng trắng đổi thành emoji; không đổi khi dính chữ khác', () => {
    const { input } = setup();
    typeText(input, 'xin chào :)');
    input.setSelectionRange(11, 11);
    fireEvent.keyDown(input, { key: ' ' });
    expect(input.value).toBe(`xin chào ${cp(0x1f642)} `);
    typeText(input, 'lúc 10:30');
    input.setSelectionRange(9, 9);
    fireEvent.keyDown(input, { key: ' ' });
    expect(input.value).toBe('lúc 10:30');
  });

  it('gõ tắt ở cuối tin cũng được đổi khi gửi bằng Enter', async () => {
    const { input, onSubmit } = setup();
    typeText(input, 'cảm ơn <3');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalledWith({ body: `cảm ơn ${cp(0x2764, 0xfe0f)}`, mentions: [], attachments: [], replyTo: null });
  });

  it('gõ `:tên` gợi ý emoji, mũi tên + Enter chọn; `:tên:` đổi ngay', async () => {
    const { input } = setup();
    typeText(input, 'xong :smi');
    const list = await screen.findByRole('listbox', { name: 'Gợi ý emoji' });
    const options = within(list).getAllByRole('option');
    expect(options.length).toBeGreaterThan(1);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(within(list).getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value.startsWith('xong ')).toBe(true);
    expect(input.value).not.toContain(':smi');
    expect(screen.queryByRole('listbox', { name: 'Gợi ý emoji' })).toBeNull();
    typeText(input, ':heart:');
    expect(input.value).not.toContain(':heart:');
    expect(input.value.codePointAt(0)).toBe(0x2764);
  });
});

describe('ComposerHandle.replaceText (chèn mẫu "/" và gắn "#" của ERP Connect)', () => {
  it('thay đúng đoạn đã gõ, kẹp vị trí ngoài khoảng, rồi gửi được nội dung mới', async () => {
    const { createRef } = await import('react');
    const ref = createRef<import('./composer').ComposerHandle>();
    const onSubmit = jest.fn(async () => undefined);
    render(
      <Composer
        ref={ref}
        conversationId="c-replace"
        me={ME}
        people={people}
        nameOf={() => '?'}
        replyTo={null}
        editing={null}
        onCancelContext={jest.fn()}
        onSubmit={onSubmit}
        onSaveEdit={jest.fn()}
        onTyping={jest.fn()}
      />,
    );
    const input = screen.getByLabelText('Nội dung tin nhắn') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Dạ /ch', selectionStart: 6 } });
    act(() => ref.current?.replaceText(3, 6, 'Chào anh Nam'));
    expect(input.value).toBe('Dạ Chào anh Nam');
    act(() => ref.current?.replaceText(-5, 99, 'Thay hết'));
    expect(input.value).toBe('Thay hết');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ body: 'Thay hết' }));
  });
});

describe('Composer: khay công cụ "+" của màn hẹp (CSS ≤ 480px; màn rộng nút "+" ẩn, hàng nút như cũ)', () => {
  it('nút "+" mở/đóng khay chứa ảnh, tệp và nút thêm của nơi dùng; bấm ra ngoài, Esc hoặc chọn công cụ thì đóng; `trailingTools` nằm ngoài khay, ngay trước Gửi', () => {
    const extra = jest.fn();
    setup({ extraTools: <button type="button" onClick={extra}>#</button>, trailingTools: <button type="button">Ghi âm</button> });
    const toggle = screen.getByRole('button', { name: 'Thêm: ảnh, tệp, vị trí…' });
    const tray = screen.getByRole('group', { name: 'Công cụ soạn tin' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(tray.getAttribute('data-open')).toBeNull();
    for (const name of ['Gửi ảnh', 'Đính kèm tệp', '#']) expect(within(tray).getByRole('button', { name })).toBeTruthy();
    // Ghi âm (trailingTools) không bị gom: nằm ngoài khay, ngay trước nút Gửi.
    const mic = screen.getByRole('button', { name: 'Ghi âm' });
    expect(tray.contains(mic)).toBe(false);
    expect(mic.nextElementSibling?.getAttribute('aria-label')).toBe('Gửi');

    fireEvent.click(toggle);
    expect(tray.getAttribute('data-open')).toBe('true');
    expect(screen.getByRole('button', { name: 'Đóng công cụ' }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.mouseDown(document.body);
    expect(tray.getAttribute('data-open')).toBeNull();

    fireEvent.click(toggle);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(tray.getAttribute('data-open')).toBeNull();

    fireEvent.click(toggle);
    fireEvent.mouseDown(within(tray).getByRole('button', { name: '#' }));
    expect(tray.getAttribute('data-open')).toBe('true');
    fireEvent.click(within(tray).getByRole('button', { name: '#' }));
    expect(extra).toHaveBeenCalled();
    expect(tray.getAttribute('data-open')).toBeNull();
  });
});

describe('Composer: chuẩn ô soạn tin (mục 5)', () => {
  it('gợi ý ô nhập "Nhập tin nhắn tới {tên hội thoại}"; đang sửa: "Sửa tin nhắn…"', () => {
    expect(composerPlaceholder('Anh Nam', false)).toBe('Nhập tin nhắn tới Anh Nam');
    expect(composerPlaceholder('Anh Nam', true)).toBe('Sửa tin nhắn…');
    expect(composerPlaceholder(undefined, false)).toBe('Nhập tin nhắn…');
    const { input } = setup({ conversationTitle: 'Phòng Kế toán' });
    expect(input.getAttribute('placeholder')).toBe('Nhập tin nhắn tới Phòng Kế toán');
  });

  it('thanh nút trái sang phải: Ảnh, video · Tệp · Vị trí · Chụp màn hình · mục riêng | ô nhập + biểu cảm | Ghi âm · Gửi', () => {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: jest.fn(), watchPosition: jest.fn(), clearWatch: jest.fn() } });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: jest.fn() } });
    setup({ onSendLocation: jest.fn(), extraTools: <button type="button" aria-label="Gắn chứng từ" />, trailingTools: <button type="button" aria-label="Ghi âm" /> });
    const tools = within(screen.getByRole('group', { name: 'Công cụ soạn tin' }))
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label'));
    expect(tools).toEqual(['Gửi ảnh', 'Đính kèm tệp', 'Chia sẻ vị trí', 'Chụp màn hình', 'Gắn chứng từ']);
    const row = screen.getByRole('button', { name: 'Gửi' }).parentElement as HTMLElement;
    const order = [...row.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'));
    expect(order.indexOf('Emoji và nhãn dán') < 0 ? order.indexOf('Biểu tượng cảm xúc') : order.indexOf('Emoji và nhãn dán')).toBeLessThan(order.indexOf('Ghi âm'));
    expect(order.indexOf('Ghi âm')).toBe(order.indexOf('Gửi') - 1);
  });
});
