/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CHAT_MENTION_ALL_ID, type ChatPerson } from '@enterprise-platform/contracts-chat';
import { chatApi } from './chat-api';
import { Composer } from './composer';
import { fetchWorkDocumentFile } from './work-forward';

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

  it('chèn biểu tượng cảm xúc từ bảng chọn', () => {
    const { input } = setup();
    fireEvent.click(screen.getByLabelText('Biểu tượng cảm xúc'));
    const cells = screen.getByRole('dialog', { name: 'Chọn biểu tượng cảm xúc' }).querySelectorAll('button[class*="emojiCell"]');
    expect(cells.length).toBeGreaterThan(20);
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
