import { ObjectNotFoundError } from './adapter-storage.js';
import { OfficePreviewConverter, officePreviewKey, type OfficePreviewStorage } from './office-preview.js';

/**
 * Kiểm tích hợp với Gotenberg thật (ảnh `infrastructure/office-preview/Dockerfile`). Chỉ chạy khi có OFFICE_PREVIEW_TEST_URL:
 *
 *   docker build -f infrastructure/office-preview/Dockerfile -t erp-office-preview .
 *   docker run --rm -p 13000:3000 erp-office-preview
 *   OFFICE_PREVIEW_TEST_URL=http://127.0.0.1:13000 pnpm --filter @enterprise-platform/adapter-storage exec jest office-preview.integration
 */
const url = process.env.OFFICE_PREVIEW_TEST_URL;
const integration = url ? describe : describe.skip;

class MemoryStorage implements OfficePreviewStorage {
  readonly objects = new Map<string, Uint8Array>();
  async createUploadUrl() {
    return 'http://upload';
  }
  async createDownloadUrl(key: string) {
    return `http://kho/${key}`;
  }
  async putObject(input: { key: string; body: string | Uint8Array }) {
    this.objects.set(input.key, typeof input.body === 'string' ? new TextEncoder().encode(input.body) : input.body);
  }
  async getObject(key: string) {
    const body = this.objects.get(key);
    if (!body) throw new ObjectNotFoundError(key);
    return { body, contentType: 'application/octet-stream', sizeBytes: body.byteLength };
  }
  async objectMetadata(key: string) {
    const body = this.objects.get(key);
    if (!body) throw Object.assign(new Error('x'), { name: 'NotFound' });
    return { sizeBytes: body.byteLength, contentType: 'application/octet-stream' };
  }
}

integration('OfficePreviewConverter với Gotenberg thật', () => {
  const KEY = 'tenants/t/core/chat/c/a/tep';
  // RTF là văn bản thuần nên dựng được tại chỗ; "\\u7855?" = ắ (U+1EAF) theo cú pháp RTF.
  const rtf = '{\\rtf1\\ansi\\deff0 {\\fonttbl{\\f0 Liberation Sans;}} B\\u225?o c\\u225?o th\\u225?ng 12: ho\\u224?n th\\u224?nh k\\u7871? ho\\u7841?ch.\\par}';

  it('chuyển RTF thành PDF thật, lưu ở khoá dẫn xuất và không chuyển lại lần hai', async () => {
    const storage = new MemoryStorage();
    storage.objects.set(KEY, new TextEncoder().encode(rtf));
    const converter = new OfficePreviewConverter(storage, { url });
    const first = await converter.preview({ key: KEY, fileName: 'Báo cáo.rtf' });
    expect(first.fileName).toBe('Báo cáo.pdf');
    const pdf = storage.objects.get(officePreviewKey(KEY)) as Uint8Array;
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe('%PDF-');
    expect(pdf.byteLength).toBeGreaterThan(1000);

    storage.objects.set(officePreviewKey(KEY), new TextEncoder().encode('%PDF-đã-lưu'));
    await converter.preview({ key: KEY, fileName: 'Báo cáo.rtf' });
    expect(new TextDecoder().decode(storage.objects.get(officePreviewKey(KEY)))).toBe('%PDF-đã-lưu');
  }, 90_000);

  it('máy chủ chuyển đổi không chạy: báo lỗi tiếng Việt, không lưu gì', async () => {
    const storage = new MemoryStorage();
    storage.objects.set(KEY, new TextEncoder().encode(rtf));
    const converter = new OfficePreviewConverter(storage, { url: 'http://127.0.0.1:9', log: () => undefined });
    await expect(converter.preview({ key: KEY, fileName: 'a.rtf' })).rejects.toMatchObject({
      code: 'failed',
      message: 'Không chuyển được tệp để xem trước, hãy tải về.',
    });
    expect(storage.objects.has(officePreviewKey(KEY))).toBe(false);
  }, 90_000);
});
