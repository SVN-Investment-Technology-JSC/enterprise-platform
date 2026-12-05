/** @jest-environment jsdom */
import { authFetch } from '@enterprise-platform/shared-ui';
import {
  canPreviewInBrowser,
  contentTypeOf,
  problemOfWorkFile,
  uploadWorkFile,
  workAttachmentInfo,
  workAttachmentUrl,
} from './work-chat-attachments';

jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: jest.fn() }));
const authFetchMock = authFetch as jest.MockedFunction<typeof authFetch>;
const fetchMock = jest.fn();

const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;
const pdf = new File(['%PDF'], 'hop-dong.pdf', { type: 'application/pdf' });

beforeEach(() => {
  jest.clearAllMocks();
  (globalThis as { fetch: unknown }).fetch = fetchMock;
});

describe('kiểm tra tệp trước khi tải', () => {
  it('nhận loại trong danh sách trắng, suy loại từ đuôi khi trình duyệt không điền', () => {
    expect(problemOfWorkFile(pdf)).toBeNull();
    expect(contentTypeOf({ name: 'so-lieu.CSV', type: '' })).toBe('text/csv');
    expect(problemOfWorkFile({ name: 'so-lieu.csv', type: '', size: 10 })).toBeNull();
  });

  it('từ chối .exe, .html, .svg và tệp quá 50 MB', () => {
    expect(problemOfWorkFile({ name: 'a.exe', type: 'application/x-msdownload', size: 1 })).toMatch(/loại tệp này không đính kèm được/);
    expect(problemOfWorkFile({ name: 'a.html', type: 'text/html', size: 1 })).toMatch(/loại tệp/);
    expect(problemOfWorkFile({ name: 'a.svg', type: 'image/svg+xml', size: 1 })).toMatch(/loại tệp/);
    expect(problemOfWorkFile({ name: 'nang.pdf', type: 'application/pdf', size: 50 * 1024 * 1024 + 1 })).toMatch(/vượt quá 50 MB/);
    expect(problemOfWorkFile({ name: 'vua.pdf', type: 'application/pdf', size: 50 * 1024 * 1024 })).toBeNull();
  });

  it('chỉ PDF, văn bản và ảnh xem được ngay trong trình duyệt', () => {
    expect(canPreviewInBrowser('application/pdf')).toBe(true);
    expect(canPreviewInBrowser('image/png')).toBe(true);
    expect(canPreviewInBrowser('text/plain')).toBe(true);
    expect(canPreviewInBrowser('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(false);
  });
});

describe('uploadWorkFile', () => {
  it('đi đủ bốn bước: thư mục của công việc, tạo tài liệu gắn công việc, PUT lên kho không cookie, báo hoàn tất', async () => {
    authFetchMock
      .mockResolvedValueOnce(reply({ id: 'folder1' }))
      .mockResolvedValueOnce(reply({ document: { id: 'doc9' }, uploadUrl: 'https://kho.test/put?sig=1', version: { id: 'ver1' } }))
      .mockResolvedValueOnce(reply({ id: 'ver1' }));
    fetchMock.mockResolvedValue({ ok: true, status: 200 });

    const result = await uploadWorkFile({ projectId: 'p1', workItemId: 'w1' }, pdf);

    expect(result).toMatchObject({ id: 'doc9', fileName: 'hop-dong.pdf', contentType: 'application/pdf', isImage: false });
    const [ensure, create, complete] = authFetchMock.mock.calls;
    expect(ensure![0]).toBe('/api/workspace/v1/folders/ensure-path');
    expect(JSON.parse(String(ensure![1]!.body))).toEqual({ projectId: 'p1', workItemId: 'w1' });
    expect(create![0]).toBe('/api/workspace/v1/documents');
    expect(JSON.parse(String(create![1]!.body))).toMatchObject({
      folderId: 'folder1',
      name: 'hop-dong.pdf',
      fileName: 'hop-dong.pdf',
      contentType: 'application/pdf',
      sizeBytes: pdf.size,
      linkTo: { entityType: 'work_item', entityId: 'w1' },
    });
    // Kho lưu trữ nhận URL ký sẵn, không qua authFetch (không gửi cookie phiên).
    expect(fetchMock).toHaveBeenCalledWith('https://kho.test/put?sig=1', expect.objectContaining({ method: 'PUT', body: pdf, headers: { 'content-type': 'application/pdf' } }));
    expect(complete![0]).toBe('/api/workspace/v1/documents/doc9/versions/ver1/complete');
    expect(JSON.parse(String(complete![1]!.body))).toEqual({ sizeBytes: pdf.size });
  });

  it('người chỉ xem (403 ở bước tạo) nhận câu giải thích; không PUT gì lên kho', async () => {
    authFetchMock.mockResolvedValueOnce(reply({ id: 'folder1' })).mockResolvedValueOnce(reply({ message: 'Forbidden' }, 403));
    await expect(uploadWorkFile({ projectId: 'p1', workItemId: 'w1' }, pdf)).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('chỉ có quyền xem'),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('kho từ chối PUT hoặc mất mạng: báo lỗi, không báo hoàn tất', async () => {
    authFetchMock.mockResolvedValueOnce(reply({ id: 'folder1' })).mockResolvedValueOnce(reply({ document: { id: 'd' }, uploadUrl: 'https://kho.test/put', version: { id: 'v' } }));
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403 });
    await expect(uploadWorkFile({ projectId: 'p1', workItemId: 'w1' }, pdf)).rejects.toThrow(/Tải tệp lên thất bại/);
    expect(authFetchMock).toHaveBeenCalledTimes(2);

    authFetchMock.mockReset();
    authFetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(uploadWorkFile({ projectId: 'p1', workItemId: 'w1' }, pdf)).rejects.toThrow(/Không tải được tệp lên/);
  });

  it('không gọi máy chủ với tệp sai loại', async () => {
    await expect(uploadWorkFile({ projectId: 'p1', workItemId: 'w1' }, new File(['x'], 'a.exe', { type: 'application/x-msdownload' }))).rejects.toThrow(/loại tệp/);
    expect(authFetchMock).not.toHaveBeenCalled();
  });
});

describe('thông tin và URL của tài liệu đính kèm', () => {
  it('đọc tên, loại, dung lượng từ phiên bản hiện hành và nhớ lại (không hỏi hai lần)', async () => {
    authFetchMock.mockResolvedValue(
      reply({
        id: 'docA',
        name: 'Báo giá',
        currentVersionId: 'v2',
        versions: [
          { id: 'v1', fileName: 'cu.pdf', contentType: 'application/pdf', sizeBytes: 1 },
          { id: 'v2', fileName: 'moi.png', contentType: 'image/png', sizeBytes: 99 },
        ],
      }),
    );
    const first = await workAttachmentInfo('docA');
    expect(first).toMatchObject({ fileName: 'moi.png', contentType: 'image/png', sizeBytes: 99, isImage: true, unavailable: false });
    await workAttachmentInfo('docA');
    expect(authFetchMock).toHaveBeenCalledTimes(1);
  });

  it('tài liệu đã xoá (404) hoặc mất quyền (403) thành nhãn "không truy cập được", không ném lỗi', async () => {
    authFetchMock.mockResolvedValueOnce(reply({ message: 'x' }, 404)).mockResolvedValueOnce(reply({ message: 'x' }, 403));
    await expect(workAttachmentInfo('docGone')).resolves.toMatchObject({ unavailable: true, fileName: 'Tài liệu đính kèm' });
    await expect(workAttachmentInfo('docDenied')).resolves.toMatchObject({ unavailable: true });
  });

  it('xin URL xem trước kèm mode=preview, tải về thì không; nhớ tới gần lúc hết hạn', async () => {
    authFetchMock.mockImplementation(async (path) =>
      reply({ downloadUrl: `https://kho.test${String(path)}`, expiresInSeconds: 300, fileName: 'a', contentType: 'application/pdf' }),
    );
    const preview = await workAttachmentUrl('docU', 'preview');
    expect(preview).toContain('/documents/docU/download?mode=preview');
    const download = await workAttachmentUrl('docU', 'download');
    expect(download).toMatch(/\/documents\/docU\/download$/);
    await workAttachmentUrl('docU', 'preview');
    expect(authFetchMock).toHaveBeenCalledTimes(2);
  });

  it('bản PDF của tệp Office đời cũ xin bằng mode=pdf (khoá nhớ riêng, không lẫn với xem trước thường); lỗi không được nhớ', async () => {
    authFetchMock.mockImplementation(async (path) =>
      reply({ downloadUrl: `https://kho.test${String(path)}`, expiresInSeconds: 300, fileName: 'a.pdf', contentType: 'application/pdf' }),
    );
    expect(await workAttachmentUrl('docP', 'pdf')).toContain('/documents/docP/download?mode=pdf');
    expect(await workAttachmentUrl('docP', 'preview')).toContain('mode=preview');
    await workAttachmentUrl('docP', 'pdf');
    expect(authFetchMock).toHaveBeenCalledTimes(2);

    authFetchMock.mockReset();
    authFetchMock.mockResolvedValueOnce(reply({ message: 'Không chuyển được tệp để xem trước, hãy tải về.' }, 502));
    await expect(workAttachmentUrl('docQ', 'pdf')).rejects.toThrow('hãy tải về');
    authFetchMock.mockResolvedValueOnce(reply({ downloadUrl: 'https://kho.test/ok', expiresInSeconds: 300 }));
    await expect(workAttachmentUrl('docQ', 'pdf')).resolves.toBe('https://kho.test/ok');
  });
});
