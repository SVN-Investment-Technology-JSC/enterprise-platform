/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WorkThreadView } from './work-thread-view';
import { workChatApi } from './work-chat-api';
import { discardWorkUploads, uploadWorkFile, workAttachmentInfo, workAttachmentUrl } from './work-chat-attachments';
import { ChatApiError } from './chat-api';
import type { WorkChatMessage, WorkInboxItem } from './work-chat-types';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';

// Đối tượng ổn định giữa các lần vẽ, như nhà cung cấp thật (markRead đổi mỗi lần vẽ sẽ làm luồng tải lại vô hạn).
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

jest.mock('./work-chat-attachments', () => ({
  ...jest.requireActual('./work-chat-attachments'),
  uploadWorkFile: jest.fn(),
  discardWorkUploads: jest.fn(),
  workAttachmentInfo: jest.fn(),
  workAttachmentUrl: jest.fn(),
}));

const api = workChatApi as jest.Mocked<typeof workChatApi>;
const upload = uploadWorkFile as jest.MockedFunction<typeof uploadWorkFile>;
const discard = discardWorkUploads as jest.MockedFunction<typeof discardWorkUploads>;
const info = workAttachmentInfo as jest.MockedFunction<typeof workAttachmentInfo>;
const urlOf = workAttachmentUrl as jest.MockedFunction<typeof workAttachmentUrl>;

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
} as unknown as WorkInboxItem;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
function message(over: Partial<WorkChatMessage>): WorkChatMessage {
  return {
    id: 'm1',
    channelId: 'ch1',
    body: 'Đã gửi hồ sơ',
    mentions: [],
    isEdited: false,
    isDeleted: false,
    createdBy: AN,
    createdAt: minutesAgo(1),
    updatedAt: minutesAgo(1),
    ...over,
  };
}

const pdf = (name = 'bao-gia.pdf', size = 2048) => {
  const file = new File(['x'.repeat(8)], name, { type: 'application/pdf' });
  Object.defineProperty(file, 'size', { value: size });
  return file;
};

beforeAll(() => {
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: jest.fn(() => 'blob:preview') });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
});

beforeEach(() => {
  jest.clearAllMocks();
  api.thread.mockResolvedValue({ messages: [message({ id: 'a1', body: 'Ai gửi chứng từ chưa?' })], hasMore: false });
});

const choose = (label: string, ...files: File[]) => {
  const input = screen.getByLabelText(label) as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
};

describe('WorkThreadView: tệp đính kèm và gửi ảnh', () => {
  it('chọn tệp: tải lên kho dự án theo công việc, chờ xong rồi gửi chỉ có tệp (không cần chữ)', async () => {
    let finish: (value: Awaited<ReturnType<typeof uploadWorkFile>>) => void = () => undefined;
    upload.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    api.send.mockResolvedValue({
      message: message({ id: 'a2', body: '', createdBy: ME, attachmentDocumentIds: ['doc1'] }),
      droppedMentions: [],
    });
    info.mockResolvedValue({ id: 'doc1', fileName: 'bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 2048, isImage: false, unavailable: false });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');

    choose('Chọn tệp đính kèm', pdf());
    expect(upload).toHaveBeenCalledWith({ projectId: 'p1', workItemId: 'w1' }, expect.objectContaining({ name: 'bao-gia.pdf' }));
    expect(screen.getByText('Đang tải lên…')).toBeTruthy();
    // Đang tải lên thì chưa gửi được.
    expect((screen.getByRole('button', { name: 'Gửi' }) as HTMLButtonElement).disabled).toBe(true);

    finish({ id: 'doc1', fileName: 'bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 2048, isImage: false, unavailable: false });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Gửi' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));

    await waitFor(() => expect(api.send).toHaveBeenCalledWith('w1', '', [], ['doc1'], null, 'work_item'));
    // Gửi xong: danh sách chờ gửi trống, tin hiện thẻ tệp có tên và dung lượng.
    await waitFor(() => expect(screen.queryByLabelText('Bỏ bao-gia.pdf')).toBeNull());
    const card = await screen.findByRole('button', { name: 'Tải bao-gia.pdf' });
    expect(card).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xem bao-gia.pdf' })).toBeTruthy();
  });

  it('tin có cả chữ lẫn nhiều tệp: gửi đủ danh sách id theo thứ tự chọn', async () => {
    upload.mockResolvedValueOnce({ id: 'd1', fileName: 'a.pdf', contentType: 'application/pdf', isImage: false, unavailable: false });
    upload.mockResolvedValueOnce({ id: 'd2', fileName: 'b.png', contentType: 'image/png', isImage: true, unavailable: false });
    api.send.mockResolvedValue({ message: message({ id: 'a2', body: 'Xem giúp', createdBy: ME, attachmentDocumentIds: ['d1', 'd2'] }), droppedMentions: [] });
    info.mockResolvedValue({ id: 'x', fileName: 'x.pdf', contentType: 'application/pdf', isImage: false, unavailable: false });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    choose('Chọn tệp đính kèm', pdf('a.pdf'), new File(['x'], 'b.png', { type: 'image/png' }));
    fireEvent.change(screen.getByLabelText('Nhập tin nhắn trao đổi công việc'), { target: { value: 'Xem giúp' } });
    await waitFor(() => expect(screen.queryByText('Đang tải lên…')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    await waitFor(() => expect(api.send).toHaveBeenCalledWith('w1', 'Xem giúp', [], ['d1', 'd2'], null, 'work_item'));
  });

  it('gửi ảnh: nút Gửi ảnh chỉ nhận ảnh, xem trước ảnh trong danh sách chờ', async () => {
    upload.mockResolvedValue({ id: 'img1', fileName: 'anh.png', contentType: 'image/png', isImage: true, unavailable: false });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    expect((screen.getByLabelText('Chọn ảnh') as HTMLInputElement).accept).toBe('image/png,image/jpeg,image/webp');
    choose('Chọn ảnh', new File(['x'], 'anh.png', { type: 'image/png' }));
    const pending = await screen.findByLabelText('Tệp đính kèm');
    expect(pending.querySelector('img')?.getAttribute('src')).toBe('blob:preview');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Gửi' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('dán ảnh từ khay nhớ tạm (Ctrl+V) thành tệp đính kèm có tên riêng', async () => {
    upload.mockResolvedValue({ id: 'img1', fileName: 'x', contentType: 'image/png', isImage: true, unavailable: false });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    const shot = new File(['x'], 'image.png', { type: 'image/png' });
    fireEvent.paste(screen.getByLabelText('Nhập tin nhắn trao đổi công việc'), { clipboardData: { files: [shot] } });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls[0]![1].name).toMatch(/^anh-dan-\d{8}-\d{6}\.png$/);
  });

  it('kéo thả tệp vào khung soạn cũng đính kèm', async () => {
    upload.mockResolvedValue({ id: 'd1', fileName: 'a.pdf', contentType: 'application/pdf', isImage: false, unavailable: false });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    const composer = screen.getByLabelText('Nhập tin nhắn trao đổi công việc').closest('[class*="composer"]') as HTMLElement;
    fireEvent.drop(composer, { dataTransfer: { files: [pdf('keo-tha.pdf')], types: ['Files'] } });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls[0]![1].name).toBe('keo-tha.pdf');
  });

  it('kéo thả tệp vào vùng tin nhắn (không chỉ ô soạn) cũng đính kèm, hiện chỉ báo khi kéo qua', async () => {
    upload.mockResolvedValue({ id: 'd1', fileName: 'a.pdf', contentType: 'application/pdf', isImage: false, unavailable: false });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    const messages = screen.getByRole('log');
    const transfer = { files: [pdf('vung-tin-nhan.pdf')], types: ['Files'], dropEffect: 'none' };
    fireEvent.dragEnter(messages, { dataTransfer: transfer });
    fireEvent.dragOver(messages, { dataTransfer: transfer });
    expect(await screen.findByText('Thả để đính kèm vào tin nhắn')).toBeTruthy();
    fireEvent.drop(messages, { dataTransfer: transfer });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls[0]![1].name).toBe('vung-tin-nhan.pdf');
    expect(screen.queryByText('Thả để đính kèm vào tin nhắn')).toBeNull();
  });

  it('thả vào ô soạn chỉ đính kèm MỘT lần (vùng tin nhắn không xử lý trùng)', async () => {
    upload.mockResolvedValue({ id: 'd1', fileName: 'a.pdf', contentType: 'application/pdf', isImage: false, unavailable: false });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    const box = screen.getByLabelText('Nhập tin nhắn trao đổi công việc');
    fireEvent.drop(box, { dataTransfer: { files: [pdf('mot-lan.pdf')], types: ['Files'] } });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('chặn tệp quá 50 MB hoặc loại không cho phép ngay ở trình duyệt, không gọi máy chủ', async () => {
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    choose('Chọn tệp đính kèm', pdf('nang.pdf', 51 * 1024 * 1024));
    expect((await screen.findByText(/nang\.pdf: vượt quá 50 MB/)) as HTMLElement).toBeTruthy();
    choose('Chọn tệp đính kèm', new File(['x'], 'chay.exe', { type: 'application/x-msdownload' }));
    expect(await screen.findByText(/chay\.exe: loại tệp này không đính kèm được/)).toBeTruthy();
    expect(upload).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Tệp đính kèm')).toBeNull();
  });

  it('tối đa 10 tệp mỗi tin', async () => {
    upload.mockReturnValue(new Promise(() => undefined));
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    choose('Chọn tệp đính kèm', ...Array.from({ length: 12 }, (_, index) => pdf(`f${index}.pdf`)));
    expect(upload).toHaveBeenCalledTimes(10);
    expect(await screen.findByText(/tối đa 10 tệp/)).toBeTruthy();
  });

  it('người chỉ có quyền xem (403): báo lỗi ở dòng tệp, không gửi được cho tới khi bỏ tệp lỗi', async () => {
    upload.mockRejectedValue(new ChatApiError('Bạn chỉ có quyền xem dự án này nên không đính kèm tệp được.', 403));
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Ai gửi chứng từ chưa?');
    choose('Chọn tệp đính kèm', pdf());
    expect(await screen.findByText(/chỉ có quyền xem dự án này/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Nhập tin nhắn trao đổi công việc'), { target: { value: 'Có chữ' } });
    expect((screen.getByRole('button', { name: 'Gửi' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Bỏ bao-gia.pdf'));
    expect((screen.getByRole('button', { name: 'Gửi' }) as HTMLButtonElement).disabled).toBe(false);
    expect(api.send).not.toHaveBeenCalled();
  });

  describe('dọn tệp đã tải lên mà không gửi (không để tệp mồ côi)', () => {
    const uploaded = { id: 'doc1', fileName: 'bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 2048, isImage: false, unavailable: false };

    it('bấm "Bỏ" tệp đã tải xong: dọn tệp khỏi kho', async () => {
      upload.mockResolvedValue(uploaded);
      render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
      await screen.findByText('Ai gửi chứng từ chưa?');
      choose('Chọn tệp đính kèm', pdf());
      await waitFor(() => expect(screen.getByText('2 KB')).toBeTruthy());
      fireEvent.click(screen.getByLabelText('Bỏ bao-gia.pdf'));
      expect(discard).toHaveBeenCalledWith(['doc1']);
    });

    it('gửi tin kèm tệp thì KHÔNG dọn tệp', async () => {
      upload.mockResolvedValue(uploaded);
      api.send.mockResolvedValue({ message: message({ id: 'a2', body: '', createdBy: ME, attachmentDocumentIds: ['doc1'] }), droppedMentions: [] });
      info.mockResolvedValue(uploaded);
      render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
      await screen.findByText('Ai gửi chứng từ chưa?');
      choose('Chọn tệp đính kèm', pdf());
      await waitFor(() => expect((screen.getByRole('button', { name: 'Gửi' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
      await waitFor(() => expect(api.send).toHaveBeenCalled());
      await waitFor(() => expect(screen.queryByLabelText('Bỏ bao-gia.pdf')).toBeNull());
      expect(discard).not.toHaveBeenCalledWith(['doc1']);
    });

    it('đóng khung (gỡ) khi còn tệp chưa gửi: dọn tệp đã tải lên', async () => {
      upload.mockResolvedValue(uploaded);
      const view = render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
      await screen.findByText('Ai gửi chứng từ chưa?');
      choose('Chọn tệp đính kèm', pdf());
      await waitFor(() => expect(screen.getByText('2 KB')).toBeTruthy());
      view.unmount();
      expect(discard).toHaveBeenCalledWith(['doc1']);
    });

    it('bỏ tệp khi đang tải lên: tải xong thì dọn luôn, tệp không quay lại danh sách', async () => {
      let finish: (value: Awaited<ReturnType<typeof uploadWorkFile>>) => void = () => undefined;
      upload.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
      await screen.findByText('Ai gửi chứng từ chưa?');
      choose('Chọn tệp đính kèm', pdf());
      fireEvent.click(screen.getByLabelText('Bỏ bao-gia.pdf'));
      expect(discard).not.toHaveBeenCalled();
      finish(uploaded);
      await waitFor(() => expect(discard).toHaveBeenCalledWith(['doc1']));
      expect(screen.queryByLabelText('Bỏ bao-gia.pdf')).toBeNull();
    });
  });

  it('đang sửa tin thì không đính kèm thêm; chưa biết dự án thì tắt nút đính kèm', async () => {
    api.thread.mockResolvedValue({ messages: [message({ id: 'm1', body: 'Tin của tôi', createdBy: ME })], hasMore: false });
    const view = render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);
    await screen.findByText('Tin của tôi');
    expect((screen.getByRole('button', { name: 'Đính kèm tệp' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.contextMenu(screen.getByText('Tin của tôi'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Sửa tin/ }));
    expect((screen.getByRole('button', { name: 'Đính kèm tệp' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Gửi ảnh' }) as HTMLButtonElement).disabled).toBe(true);
    view.unmount();
    render(<WorkThreadView workItemId="w1" item={undefined} onBack={jest.fn()} />);
    await screen.findByText('Tin của tôi');
    expect((screen.getByRole('button', { name: 'Đính kèm tệp' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('tin có ảnh: hiện ảnh, bấm để phóng to; tin có tệp: nút Xem mở bản xem trước, Tải mở bản tải về', async () => {
    api.thread.mockResolvedValue({
      messages: [
        message({ id: 'i1', body: '', attachmentDocumentIds: ['img1'] }),
        message({ id: 'f1', body: 'Báo giá đây', attachmentDocumentIds: ['pdf1', 'xls1', 'gone1'] }),
      ],
      hasMore: false,
    });
    info.mockImplementation(async (id) =>
      id === 'img1'
        ? { id, fileName: 'man-hinh.png', contentType: 'image/png', sizeBytes: 1000, isImage: true, unavailable: false }
        : id === 'pdf1'
          ? { id, fileName: 'bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 2 * 1024 * 1024, isImage: false, unavailable: false }
          : id === 'xls1'
            ? { id, fileName: 'so-lieu.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sizeBytes: 4096, isImage: false, unavailable: false }
            : { id, fileName: 'Tài liệu đính kèm', contentType: '', isImage: false, unavailable: true },
    );
    urlOf.mockImplementation(async (id, mode) => `https://kho.test/${id}?m=${mode}`);
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    const saved: string[] = [];
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(`${this.href}|${this.download}`); });
    render(<WorkThreadView workItemId="w1" item={item} onBack={jest.fn()} />);

    const thumb = await screen.findByRole('button', { name: 'Xem ảnh man-hinh.png' });
    await waitFor(() => expect(within(thumb).getByAltText('man-hinh.png').getAttribute('src')).toBe('https://kho.test/img1?m=preview'));
    fireEvent.click(thumb);
    expect(await screen.findByRole('dialog', { name: 'Xem ảnh' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));

    expect(await screen.findByText('bao-gia.pdf')).toBeTruthy();
    expect(screen.getByText('2.0 MB')).toBeTruthy();
    // PDF và Excel đều xem được ngay trong trang.
    fireEvent.click(screen.getByRole('button', { name: 'Xem bao-gia.pdf' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước bao-gia.pdf' });
    await waitFor(() => expect(dialog.querySelector('iframe')?.getAttribute('src')).toBe('https://kho.test/pdf1?m=preview'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng xem trước' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tải bao-gia.pdf' }));
    // Tải: lưu thẳng về máy bằng thẻ <a>, không mở tab mới.
    await waitFor(() => expect(saved).toEqual(['https://kho.test/pdf1?m=download|bao-gia.pdf']));
    expect(open).not.toHaveBeenCalled();
    expect(await screen.findByText('so-lieu.xlsx')).toBeTruthy();
    // Excel cũng xem được ngay trong trang (dựng bảng ở trình duyệt).
    expect(screen.getByRole('button', { name: 'Xem so-lieu.xlsx' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tải so-lieu.xlsx' })).toBeTruthy();
    // Tài liệu đã xoá hoặc mất quyền: nhãn mờ, không có nút mở.
    expect(await screen.findByText('Không còn truy cập được')).toBeTruthy();
    open.mockRestore();
    click.mockRestore();
  });

  describe('kéo tài liệu từ tab Tài liệu / chi tiết công việc thả vào ô soạn', () => {
    const PROJECT = '11111111-1111-4111-8111-111111111111';
    const OTHER = '33333333-3333-4333-8333-333333333333';
    const DOC = '22222222-2222-4222-8222-222222222222';
    const inProject = { ...item, projectId: PROJECT } as WorkInboxItem;
    const dropped = (projectId: string) => ({
      types: ['text/plain', 'application/x-ep-document'],
      files: [] as File[],
      dropEffect: 'none',
      getData: (type: string) => (type === 'text/plain' ? `ep-doc:${projectId}:${DOC}` : ''),
    });
    const docInfo = { id: DOC, fileName: 'bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 2048, isImage: false, unavailable: false };

    it('cùng dự án: đính kèm theo THAM CHIẾU (không tải lại tệp), gửi tin kèm id tài liệu gốc', async () => {
      info.mockResolvedValue(docInfo);
      api.send.mockResolvedValue({ message: message({ id: 'a2', body: '', createdBy: ME, attachmentDocumentIds: [DOC] }), droppedMentions: [] });
      render(<WorkThreadView workItemId="w1" item={inProject} onBack={jest.fn()} />);
      await screen.findByText('Ai gửi chứng từ chưa?');
      fireEvent.drop(screen.getByLabelText('Nhập tin nhắn trao đổi công việc'), { dataTransfer: dropped(PROJECT) });
      expect(await screen.findByText('bao-gia.pdf')).toBeTruthy();
      await waitFor(() => expect((screen.getByLabelText('Gửi') as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByLabelText('Gửi'));
      await waitFor(() => expect(api.send).toHaveBeenCalled());
      expect(api.send.mock.calls[0]?.[3]).toEqual([DOC]);
      expect(upload).not.toHaveBeenCalled();
      // Bỏ tệp tham chiếu không được xoá tài liệu gốc.
      expect(discard).not.toHaveBeenCalled();
    });

    it('khác dự án: tải tệp về rồi tải lên kho dự án của kênh này như tệp thường, giữ nguyên tên', async () => {
      info.mockResolvedValue(docInfo);
      urlOf.mockResolvedValue('https://kho.test/bao-gia');
      const realFetch = global.fetch;
      global.fetch = jest.fn(async () => ({ ok: true, blob: async () => new Blob(['pdf'], { type: 'application/pdf' }) })) as unknown as typeof fetch;
      upload.mockResolvedValue({ id: 'moi1', fileName: 'bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 3, isImage: false, unavailable: false });
      try {
        render(<WorkThreadView workItemId="w1" item={inProject} onBack={jest.fn()} />);
        await screen.findByText('Ai gửi chứng từ chưa?');
        fireEvent.drop(screen.getByLabelText('Nhập tin nhắn trao đổi công việc'), { dataTransfer: dropped(OTHER) });
        await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
        expect(upload.mock.calls[0]?.[0]).toEqual({ projectId: PROJECT, workItemId: 'w1' });
        expect(upload.mock.calls[0]?.[1].name).toBe('bao-gia.pdf');
      } finally {
        global.fetch = realFetch;
      }
    });
  });
});
