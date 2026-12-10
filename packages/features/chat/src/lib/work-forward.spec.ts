import { chatApi } from './chat-api';
import { workAttachmentInfo, workAttachmentUrl } from './work-chat-attachments';
import { fetchWorkDocumentFile, forwardWorkMessage } from './work-forward';

jest.mock('./chat-api', () => ({ chatApi: { upload: jest.fn(), send: jest.fn() } }));
jest.mock('./work-chat-attachments', () => ({ workAttachmentInfo: jest.fn(), workAttachmentUrl: jest.fn() }));

const upload = chatApi.upload as jest.Mock;
const send = chatApi.send as jest.Mock;
const info = workAttachmentInfo as jest.Mock;
const urlOf = workAttachmentUrl as jest.Mock;
const fetchMock = jest.fn();

const doc = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  fileName: `${id}.pdf`,
  contentType: 'application/pdf',
  sizeBytes: 1000,
  isImage: false,
  unavailable: false,
  ...over,
});

describe('forwardWorkMessage (chuyển tiếp chat công việc sang chat nội bộ kèm tệp)', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, blob: async () => new Blob(['noi dung'], { type: 'application/pdf' }) });
    urlOf.mockResolvedValue('https://kho/tep');
    upload.mockImplementation(async (_conversationId: string, file: File) => ({ id: `att-${file.name}` }));
    send.mockResolvedValue({});
  });

  it('tải tệp về MỘT lần rồi tải lên từng cuộc đích và gửi kèm chữ', async () => {
    info.mockImplementation(async (id: string) => doc(id));
    const result = await forwardWorkMessage({ body: ' Xem giúp ', documentIds: ['d1', 'd2'], fallbackBody: 'fb', conversationIds: ['c1', 'c2'] });
    expect(result.skipped).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(upload).toHaveBeenCalledTimes(4);
    expect(send).toHaveBeenCalledWith('c1', { body: 'Xem giúp', attachmentIds: ['att-d1.pdf', 'att-d2.pdf'] });
    expect(send).toHaveBeenCalledWith('c2', { body: 'Xem giúp', attachmentIds: ['att-d1.pdf', 'att-d2.pdf'] });
  });

  it('tin chỉ có tệp thì gửi không chữ; tệp đã xoá hoặc quá 100 MB bị bỏ qua và báo tên', async () => {
    info.mockImplementation(async (id: string) => {
      if (id === 'gone') return doc(id, { unavailable: true, fileName: 'Đã xoá.pdf' });
      if (id === 'big') return doc(id, { sizeBytes: 101 * 1024 * 1024, fileName: 'Lớn.zip' });
      return doc(id);
    });
    const result = await forwardWorkMessage({ body: '', documentIds: ['ok', 'gone', 'big'], fallbackBody: 'fb', conversationIds: ['c1'] });
    expect([...result.skipped].sort()).toEqual(['Lớn.zip', 'Đã xoá.pdf']);
    expect(send).toHaveBeenCalledWith('c1', { body: '', attachmentIds: ['att-ok.pdf'] });
  });

  it('không tệp nào chuyển được và tin không có chữ thì gửi chữ thay thế; tải lên lỗi thì vẫn gửi phần còn lại', async () => {
    info.mockImplementation(async (id: string) => doc(id, { unavailable: true }));
    await forwardWorkMessage({ body: '', documentIds: ['x'], fallbackBody: '(Tin có tệp đính kèm trong CV-1)', conversationIds: ['c1'] });
    expect(send).toHaveBeenCalledWith('c1', { body: '(Tin có tệp đính kèm trong CV-1)' });

    info.mockImplementation(async (id: string) => doc(id));
    upload.mockRejectedValueOnce(new Error('kho lỗi'));
    const result = await forwardWorkMessage({ body: 'Chữ', documentIds: ['a'], fallbackBody: 'fb', conversationIds: ['c1'] });
    expect(result.skipped).toEqual(['a.pdf']);
    expect(send).toHaveBeenLastCalledWith('c1', { body: 'Chữ' });
  });
});

describe('fetchWorkDocumentFile (tài liệu kéo thả vào ô soạn chat nội bộ)', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, blob: async () => new Blob(['noi dung'], { type: 'application/pdf' }) });
    urlOf.mockResolvedValue('https://kho/tep');
  });

  it('trả về File giữ NGUYÊN tên gốc và loại tệp của tài liệu', async () => {
    info.mockResolvedValue(doc('d1', { fileName: 'Báo cáo Q1.pdf' }));
    const result = await fetchWorkDocumentFile('d1');
    expect(result.file?.name).toBe('Báo cáo Q1.pdf');
    expect(result.file?.type).toBe('application/pdf');
    expect(result.name).toBe('Báo cáo Q1.pdf');
  });

  it('đã xoá, mất quyền, quá 100 MB hoặc tải lỗi: không có tệp nhưng vẫn trả tên để báo', async () => {
    info.mockResolvedValue(doc('x', { unavailable: true, fileName: 'Đã xoá.pdf' }));
    expect(await fetchWorkDocumentFile('x')).toEqual({ file: null, name: 'Đã xoá.pdf' });
    info.mockResolvedValue(doc('big', { sizeBytes: 101 * 1024 * 1024, fileName: 'Lớn.zip' }));
    expect(await fetchWorkDocumentFile('big')).toEqual({ file: null, name: 'Lớn.zip' });
    info.mockResolvedValue(doc('err', { fileName: 'Lỗi.pdf' }));
    fetchMock.mockRejectedValue(new Error('mất mạng'));
    expect(await fetchWorkDocumentFile('err')).toEqual({ file: null, name: 'Lỗi.pdf' });
  });
});
