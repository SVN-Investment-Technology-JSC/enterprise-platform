import { ObjectNotFoundError, ObjectTooLargeError } from './adapter-storage.js';
import {
  OFFICE_PREVIEW_MAX_BYTES,
  OfficePreviewConverter,
  OfficePreviewError,
  isOfficePreviewable,
  officePreviewFileName,
  officePreviewKey,
  type OfficePreviewStorage,
} from './office-preview.js';

const PDF = new TextEncoder().encode('%PDF-1.7 giả lập');
const KEY = 'tenants/t1/core/chat/c1/a1/tep';

class FakeStorage implements OfficePreviewStorage {
  readonly objects = new Map<string, { body: Uint8Array; contentType: string }>();
  readonly reads: string[] = [];
  readonly signed: Array<{ key: string; options: unknown }> = [];
  sourceSize = 100;
  metadataError: Error | undefined;

  constructor() {
    this.objects.set(KEY, { body: new Uint8Array(this.sourceSize), contentType: 'application/msword' });
  }

  async createUploadUrl(): Promise<string> {
    return 'http://upload';
  }
  async createDownloadUrl(key: string, _ttl?: number, options?: unknown): Promise<string> {
    this.signed.push({ key, options });
    return `http://kho/${key}?sig=1`;
  }
  async putObject(input: { key: string; contentType: string; body: string | Uint8Array }): Promise<void> {
    this.objects.set(input.key, { body: typeof input.body === 'string' ? new TextEncoder().encode(input.body) : input.body, contentType: input.contentType });
  }
  async getObject(key: string, options?: { maxBytes?: number }) {
    this.reads.push(key);
    const found = this.objects.get(key);
    if (!found) throw new ObjectNotFoundError(key);
    if (options?.maxBytes !== undefined && found.body.byteLength > options.maxBytes) {
      throw new ObjectTooLargeError(key, found.body.byteLength, options.maxBytes);
    }
    return { body: found.body, contentType: found.contentType, sizeBytes: found.body.byteLength };
  }
  async objectMetadata(key: string) {
    if (this.metadataError) throw this.metadataError;
    const found = this.objects.get(key);
    if (!found) throw Object.assign(new Error('HEAD'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
    return { sizeBytes: found.body.byteLength, contentType: found.contentType };
  }
}

function pdfResponse(): Response {
  return new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } });
}

function make(storage: FakeStorage, fetchImpl: jest.Mock, extra: Record<string, unknown> = {}) {
  return new OfficePreviewConverter(storage, {
    url: 'http://office-preview:3000/',
    fetch: fetchImpl as unknown as typeof fetch,
    retryDelayMs: 0,
    log: () => undefined,
    ...extra,
  });
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof OfficePreviewError ? error.code : `other:${String(error)}`;
  }
}

describe('loại tệp chuyển được', () => {
  it('nhận .doc .xls .ppt .pptx .odt .ods .odp .rtf, không phân biệt hoa thường', () => {
    for (const name of ['a.doc', 'B.XLS', 'c.ppt', 'd.pptx', 'e.odt', 'f.ods', 'g.odp', 'h.rtf', 'Báo cáo (1).DOC']) {
      expect(isOfficePreviewable(name)).toBe(true);
    }
  });

  it('không nhận docx, xlsx, tệp nén, tệp lạ hay tên không có đuôi', () => {
    for (const name of ['a.docx', 'a.xlsx', 'a.zip', 'a.rar', 'a.7z', 'a.exe', 'doc', '.doc', 'a.pdf', '', undefined]) {
      expect(isOfficePreviewable(name)).toBe(false);
    }
  });

  it('khoá và tên dẫn xuất ổn định', () => {
    expect(officePreviewKey('a/b/c')).toBe('a/b/c.preview.pdf');
    expect(officePreviewFileName('Báo cáo.doc')).toBe('Báo cáo.pdf');
    expect(officePreviewFileName('khong-duoi')).toBe('khong-duoi.pdf');
  });
});

describe('OfficePreviewConverter', () => {
  it('tắt khi không có URL: không gọi đi đâu', async () => {
    const storage = new FakeStorage();
    const fetchImpl = jest.fn();
    const converter = new OfficePreviewConverter(storage, { url: '  ', fetch: fetchImpl as never });
    expect(converter.enabled).toBe(false);
    const error = await converter.preview({ key: KEY, fileName: 'a.doc' }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(OfficePreviewError);
    expect((error as OfficePreviewError).code).toBe('disabled');
    expect((error as OfficePreviewError).httpStatus).toBe(503);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('đọc OFFICE_PREVIEW_URL từ môi trường', () => {
    const storage = new FakeStorage();
    expect(OfficePreviewConverter.fromEnv(storage, {}).enabled).toBe(false);
    expect(OfficePreviewConverter.fromEnv(storage, { OFFICE_PREVIEW_URL: 'http://office-preview:3000' }).enabled).toBe(true);
  });

  it('chuyển tệp, lưu PDF ở khoá dẫn xuất và trả URL ký inline', async () => {
    const storage = new FakeStorage();
    const fetchImpl = jest.fn().mockImplementation(async () => pdfResponse());
    const ticket = await make(storage, fetchImpl).preview({ key: KEY, fileName: 'Báo cáo.DOC', ttlSeconds: 120 });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, { method: string; body: FormData }];
    expect(url).toBe('http://office-preview:3000/forms/libreoffice/convert');
    expect(init.method).toBe('POST');
    const sent = init.body.get('files') as File;
    expect(sent.name).toBe('source.doc'); // tên thật của người dùng không rời hệ thống
    expect(storage.objects.get(officePreviewKey(KEY))).toEqual({ body: PDF, contentType: 'application/pdf' });
    expect(ticket).toEqual({
      url: `http://kho/${officePreviewKey(KEY)}?sig=1`,
      expiresInSeconds: 120,
      contentType: 'application/pdf',
      fileName: 'Báo cáo.pdf',
    });
    expect(storage.signed[0].options).toEqual({ inline: true, contentType: 'application/pdf', fileName: 'Báo cáo.pdf' });
  });

  it('dùng lại bản đã chuyển, không chuyển hai lần', async () => {
    const storage = new FakeStorage();
    const fetchImpl = jest.fn().mockImplementation(async () => pdfResponse());
    const converter = make(storage, fetchImpl);
    await converter.preview({ key: KEY, fileName: 'a.doc' });
    await converter.preview({ key: KEY, fileName: 'a.doc' });
    // một tiến trình khác (bộ chuyển đổi mới) cũng thấy bản đã lưu
    await make(storage, fetchImpl).preview({ key: KEY, fileName: 'a.doc' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(storage.reads.filter((key) => key === KEY)).toHaveLength(1);
  });

  it('gộp các yêu cầu cùng lúc cho cùng một tệp thành một lần chuyển', async () => {
    const storage = new FakeStorage();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fetchImpl = jest.fn().mockImplementation(async () => {
      await gate;
      return pdfResponse();
    });
    const converter = make(storage, fetchImpl);
    const all = Promise.all([1, 2, 3].map(() => converter.preview({ key: KEY, fileName: 'a.doc' })));
    await new Promise((resolve) => setImmediate(resolve));
    release();
    const tickets = await all;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(new Set(tickets.map((ticket) => ticket.url)).size).toBe(1);
  });

  it('tối đa 2 lần chuyển song song, còn lại xếp hàng; hàng đầy thì báo bận', async () => {
    const storage = new FakeStorage();
    for (let index = 0; index < 6; index += 1) storage.objects.set(`${KEY}${index}`, { body: new Uint8Array(10), contentType: 'x' });
    let active = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const fetchImpl = jest.fn().mockImplementation(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active -= 1;
      return pdfResponse();
    });
    const converter = make(storage, fetchImpl, { maxQueue: 2 });
    const jobs = [0, 1, 2, 3].map((index) => converter.preview({ key: `${KEY}${index}`, fileName: 'a.doc' }));
    // tệp thứ 5 vượt (2 chạy + 2 chờ) nên bị từ chối ngay
    const busy = await codeOf(converter.preview({ key: `${KEY}4`, fileName: 'a.doc' }));
    expect(busy).toBe('busy');

    for (let round = 0; round < 10 && jobs.length; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      releases.splice(0).forEach((release) => release());
    }
    await Promise.all(jobs);
    expect(peak).toBe(2);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('từ chối loại không hỗ trợ trước khi đụng tới kho hay mạng', async () => {
    const storage = new FakeStorage();
    const fetchImpl = jest.fn();
    for (const fileName of ['a.docx', 'a.zip', 'a.exe', 'a']) {
      expect(await codeOf(make(storage, fetchImpl).preview({ key: KEY, fileName }))).toBe('unsupported');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(storage.reads).toHaveLength(0);
  });

  it('từ chối tệp nguồn lớn hơn 20 MB', async () => {
    const storage = new FakeStorage();
    storage.objects.set(KEY, { body: new Uint8Array(OFFICE_PREVIEW_MAX_BYTES + 1), contentType: 'x' });
    const fetchImpl = jest.fn();
    const error = await make(storage, fetchImpl).preview({ key: KEY, fileName: 'a.xls' }).catch((cause: unknown) => cause);
    expect((error as OfficePreviewError).code).toBe('too_large');
    expect((error as OfficePreviewError).httpStatus).toBe(413);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('báo không thấy tệp gốc', async () => {
    const storage = new FakeStorage();
    storage.objects.delete(KEY);
    expect(await codeOf(make(storage, jest.fn()).preview({ key: KEY, fileName: 'a.doc' }))).toBe('not_found');
  });

  it('lỗi từ Gotenberg: báo tiếng Việt, không lưu gì, và lần sau thử lại được', async () => {
    const storage = new FakeStorage();
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(new Response('hỏng', { status: 500 }))
      .mockResolvedValueOnce(pdfResponse());
    const converter = make(storage, fetchImpl);
    const error = await converter.preview({ key: KEY, fileName: 'a.doc' }).catch((cause: unknown) => cause);
    expect((error as OfficePreviewError).code).toBe('failed');
    expect((error as OfficePreviewError).message).toBe('Không chuyển được tệp để xem trước, hãy tải về.');
    expect(storage.objects.has(officePreviewKey(KEY))).toBe(false);
    await expect(converter.preview({ key: KEY, fileName: 'a.doc' })).resolves.toBeDefined();
  });

  it('thử lại một lần khi Gotenberg trả 503 (đang khởi động lại LibreOffice)', async () => {
    const storage = new FakeStorage();
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(new Response('bận', { status: 503 }))
      .mockResolvedValueOnce(pdfResponse());
    await expect(make(storage, fetchImpl).preview({ key: KEY, fileName: 'a.ppt' })).resolves.toBeDefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const still = jest.fn().mockImplementation(async () => new Response('bận', { status: 503 }));
    storage.objects.delete(officePreviewKey(KEY));
    expect(await codeOf(make(storage, still).preview({ key: KEY, fileName: 'a.ppt' }))).toBe('busy');
    expect(still).toHaveBeenCalledTimes(2);
  });

  it('hết thời gian chờ hoặc mất kết nối là lỗi "failed"', async () => {
    const storage = new FakeStorage();
    const timeout = jest.fn().mockRejectedValue(Object.assign(new Error('t'), { name: 'TimeoutError' }));
    expect(await codeOf(make(storage, timeout).preview({ key: KEY, fileName: 'a.doc' }))).toBe('failed');
    const refused = jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }));
    expect(await codeOf(make(storage, refused).preview({ key: KEY, fileName: 'a.doc' }))).toBe('failed');
  });

  it('không nhận kết quả không phải PDF', async () => {
    const storage = new FakeStorage();
    const fetchImpl = jest.fn().mockResolvedValue(new Response('<html>không phải pdf</html>', { status: 200 }));
    expect(await codeOf(make(storage, fetchImpl).preview({ key: KEY, fileName: 'a.doc' }))).toBe('failed');
    expect(storage.objects.has(officePreviewKey(KEY))).toBe(false);
  });

  it('không ghi tên tệp hay khoá vào nhật ký', async () => {
    const storage = new FakeStorage();
    const lines: string[] = [];
    const fetchImpl = jest.fn().mockResolvedValue(new Response('hỏng', { status: 500 }));
    const converter = make(storage, fetchImpl, { log: (line: string) => lines.push(line) });
    await converter.preview({ key: KEY, fileName: 'Lương nhân viên bí mật.doc' }).catch(() => undefined);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).not.toContain('bí mật');
      expect(line).not.toContain('tenants/');
    }
  });

  it('lỗi kho khi kiểm tra bản đã chuyển là "failed", không chuyển mù', async () => {
    const storage = new FakeStorage();
    storage.metadataError = Object.assign(new Error('mạng'), { name: 'TimeoutError' });
    const fetchImpl = jest.fn();
    expect(await codeOf(make(storage, fetchImpl).preview({ key: KEY, fileName: 'a.doc' }))).toBe('failed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
