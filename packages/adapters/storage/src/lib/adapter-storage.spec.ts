import { CopyObjectCommand, DeleteObjectsCommand, GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  contentDispositionHeader,
  isBrowserViewable,
  ObjectNotFoundError,
  ObjectTooLargeError,
  S3ObjectStorage,
  viewableContentType,
  type ObjectStoragePort,
} from './adapter-storage.js';

describe('object storage port', () => {
  it('allows an S3-compatible implementation', async () => {
    const storage: ObjectStoragePort = {
      createUploadUrl: async ({ key }) => `https://storage.local/${key}`,
      createDownloadUrl: async (key) => `https://storage.local/${key}`,
      putObject: async () => undefined,
    };
    await expect(
      storage.createUploadUrl({
        key: 'tenant/file.pdf',
        contentType: 'application/pdf',
      }),
    ).resolves.toContain('file.pdf');
  });
});

describe('S3ObjectStorage – sao chép và xoá theo lô', () => {
  const storage = new S3ObjectStorage({
    bucket: 'tenant-files',
    endpoint: 'http://minio.local:9000',
    accessKeyId: 'key',
    secretAccessKey: 'secret',
  });
  const sent: unknown[] = [];
  let respond: (command: unknown) => unknown;

  beforeEach(() => {
    sent.length = 0;
    respond = () => ({});
    jest.spyOn(S3Client.prototype, 'send').mockImplementation((async (command: unknown) => {
      sent.push(command);
      return respond(command);
    }) as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it('sao chép ngay trong kho, mã hoá từng đoạn của khoá nguồn nhưng giữ dấu "/"', async () => {
    await storage.copyObject({
      from: 'tenants/t1/shared/abc/v1-HĐ 01.pdf',
      to: 'tenants/t1/shared/def/v1-HĐ 01.pdf',
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toBeInstanceOf(CopyObjectCommand);
    expect((sent[0] as CopyObjectCommand).input).toEqual({
      Bucket: 'tenant-files',
      Key: 'tenants/t1/shared/def/v1-HĐ 01.pdf',
      CopySource: 'tenant-files/tenants/t1/shared/abc/v1-H%C4%90%2001.pdf',
    });
  });

  it('xoá theo lô tối đa 1000 khoá và gom khoá kho từ chối', async () => {
    const keys = Array.from({ length: 2500 }, (_, index) => `tenants/t1/shared/${index}/file.pdf`);
    respond = (command) =>
      (command as DeleteObjectsCommand).input.Delete?.Objects?.some((object) => object.Key === keys[1500])
        ? { Errors: [{ Key: keys[1500], Code: 'AccessDenied' }, { Code: 'InternalError' }] }
        : {};

    await expect(storage.deleteObjects(keys)).resolves.toEqual({ failed: [keys[1500]] });

    expect(sent).toHaveLength(3);
    const batches = sent.map((command) => (command as DeleteObjectsCommand).input);
    expect(batches.map((input) => input.Delete?.Objects?.length)).toEqual([1000, 1000, 500]);
    expect(batches.every((input) => input.Bucket === 'tenant-files' && input.Delete?.Quiet === true)).toBe(true);
  });

  it('không gọi kho khi không có khoá nào để xoá', async () => {
    await expect(storage.deleteObjects([])).resolves.toEqual({ failed: [] });
    expect(sent).toEqual([]);
  });
});

describe('S3ObjectStorage – đọc object phía máy chủ', () => {
  const storage = new S3ObjectStorage({
    bucket: 'brand-assets',
    endpoint: 'http://minio.local:9000',
    accessKeyId: 'key',
    secretAccessKey: 'secret',
  });
  const sent: unknown[] = [];
  let respond: (command: unknown) => unknown;

  const objectResult = (text: string, extra: Record<string, unknown> = {}) => ({
    ContentLength: Buffer.byteLength(text),
    ContentType: 'image/svg+xml',
    Body: { transformToByteArray: async () => new Uint8Array(Buffer.from(text)), destroy: jest.fn() },
    ...extra,
  });

  beforeEach(() => {
    sent.length = 0;
    respond = () => ({});
    jest.spyOn(S3Client.prototype, 'send').mockImplementation((async (command: unknown) => {
      sent.push(command);
      return respond(command);
    }) as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it('đọc đúng bucket và khoá, trả về nội dung, kiểu và cỡ', async () => {
    respond = () => objectResult('<svg />');
    const content = await storage.getObject('platform/brand/icons/a/v1/icon.svg');
    expect(sent[0]).toBeInstanceOf(GetObjectCommand);
    expect((sent[0] as GetObjectCommand).input).toEqual({
      Bucket: 'brand-assets',
      Key: 'platform/brand/icons/a/v1/icon.svg',
    });
    expect(Buffer.from(content.body).toString()).toBe('<svg />');
    expect(content).toMatchObject({ contentType: 'image/svg+xml', sizeBytes: 7 });
  });

  it('ném ObjectNotFoundError khi khoá không có trong kho', async () => {
    respond = () => {
      throw Object.assign(new Error('missing'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
    };
    await expect(storage.getObject('platform/brand/none')).rejects.toBeInstanceOf(ObjectNotFoundError);
  });

  it('từ chối object lớn hơn maxBytes mà không tải thân', async () => {
    const result = objectResult('x'.repeat(100));
    respond = () => result;
    await expect(storage.getObject('platform/brand/big', { maxBytes: 10 })).rejects.toBeInstanceOf(ObjectTooLargeError);
    expect(result.Body.destroy).toHaveBeenCalled();
  });

  it('chuyển tiếp lỗi khác của kho nguyên vẹn', async () => {
    respond = () => {
      throw Object.assign(new Error('denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } });
    };
    await expect(storage.getObject('platform/brand/x')).rejects.toMatchObject({ name: 'AccessDenied' });
  });
});

describe('S3ObjectStorage – URL tải về', () => {
  const storage = new S3ObjectStorage({
    bucket: 'tenant-files',
    publicEndpoint: 'https://files.example',
    accessKeyId: 'key',
    secretAccessKey: 'secret',
  });
  const signed = async (options: Parameters<S3ObjectStorage['createDownloadUrl']>[2]) =>
    new URL(await storage.createDownloadUrl('t-1/doc', 60, options)).searchParams;

  it('ký kèm attachment khi buộc tải về, để trình duyệt không tự mở tệp', async () => {
    const params = await signed({ attachment: true, fileName: 'Biên bản.html' });
    expect(params.get('response-content-disposition')).toBe(
      `attachment; filename="Bien ban.html"; filename*=UTF-8''Bi%C3%AAn%20b%E1%BA%A3n.html`,
    );
  });

  it('giữ đúng tên tệp gốc trong header: dấu tiếng Việt, ngoặc "(1)", dấu nháy và đ/Đ', () => {
    expect(contentDispositionHeader('attachment', 'DNTT Chi phí Bảo trì thay giảng lọc dầu MBA trung thế Nhà máy Posco (1).xlsx')).toBe(
      `attachment; filename="DNTT Chi phi Bao tri thay giang loc dau MBA trung the Nha may Posco (1).xlsx"; ` +
        `filename*=UTF-8''DNTT%20Chi%20ph%C3%AD%20B%E1%BA%A3o%20tr%C3%AC%20thay%20gi%E1%BA%A3ng%20l%E1%BB%8Dc%20d%E1%BA%A7u%20MBA%20trung%20th%E1%BA%BF%20Nh%C3%A0%20m%C3%A1y%20Posco%20%281%29.xlsx`,
    );
    expect(contentDispositionHeader('inline', 'Đơn "A"; B.pdf')).toBe(`inline; filename="Don _A__ B.pdf"; filename*=UTF-8''%C4%90%C6%A1n%20%22A%22%3B%20B.pdf`);
    expect(contentDispositionHeader('attachment', '   ')).toBe('attachment');
    expect(contentDispositionHeader('attachment')).toBe('attachment');
  });

  it('xem tại chỗ vẫn là inline, không yêu cầu gì thì không ký disposition', async () => {
    const preview = await signed({ inline: true, contentType: 'application/pdf', fileName: 'a.pdf' });
    expect(preview.get('response-content-disposition')).toBe(`inline; filename="a.pdf"; filename*=UTF-8''a.pdf`);
    expect(preview.get('response-content-type')).toBe('application/pdf');
    expect((await signed({ fileName: 'a.pdf' })).has('response-content-disposition')).toBe(false);
  });
});

describe('loại tệp cho URL xem trước', () => {
  it('nhãn chung chung (octet-stream, rỗng) mà đuôi xem được thì suy từ đuôi', () => {
    expect(viewableContentType('Hợp đồng (1).PDF', 'application/octet-stream')).toBe('application/pdf');
    expect(viewableContentType('anh.jpg', '')).toBe('image/jpeg');
    expect(viewableContentType('ghi-am.m4a', 'binary/octet-stream')).toBe('audio/mp4');
    expect(viewableContentType('clip.mov', undefined)).toBe('video/quicktime');
    expect(viewableContentType('bang.csv', 'application/octet-stream; charset=binary')).toBe('text/csv; charset=utf-8');
  });

  it('nhãn cụ thể đã lưu thì giữ nguyên; đuôi lạ thì giữ octet-stream', () => {
    expect(viewableContentType('bao-cao.pdf', 'application/pdf')).toBe('application/pdf');
    expect(viewableContentType('bao-cao.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(viewableContentType('nen.zip', 'application/octet-stream')).toBe('application/octet-stream');
    expect(viewableContentType('khong-duoi', '')).toBe('application/octet-stream');
  });

  it('PDF, ảnh, video, âm thanh thì trình duyệt tự hiện; Word/Excel/zip thì không', () => {
    expect(isBrowserViewable('application/pdf')).toBe(true);
    expect(isBrowserViewable('image/png')).toBe(true);
    expect(isBrowserViewable('video/mp4')).toBe(true);
    expect(isBrowserViewable('audio/mpeg')).toBe(true);
    expect(isBrowserViewable('application/octet-stream')).toBe(false);
    expect(isBrowserViewable('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe(false);
  });
});
