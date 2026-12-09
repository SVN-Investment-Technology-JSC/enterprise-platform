import {
  ObjectNotFoundError,
  ObjectTooLargeError,
  type ObjectStoragePort,
  type ObjectStorageReadPort,
} from './adapter-storage.js';

/**
 * Xem trước tệp Office đời cũ bằng cách chuyển sang PDF ở máy chủ (docs/office-preview.md).
 *
 * Tệp nằm trong kho đối tượng được gửi cho Gotenberg (LibreOffice không giao diện, chỉ trong mạng nội bộ của compose), PDF nhận về được lưu
 * lại trong kho ở khoá dẫn xuất ổn định `<khoá gốc>.preview.pdf` và dùng lại cho mọi lần xem sau; trình duyệt chỉ nhận URL ký `inline`
 * của PDF nên mọi nơi đã dựng được PDF (khung xem trước dùng chung, kể cả trong trợ lý máy tính) dùng nguyên được.
 *
 * Không đặt `OFFICE_PREVIEW_URL` thì bộ chuyển đổi tự tắt: không gọi đi đâu, mọi nơi gọi nhận lỗi `disabled` và tệp vẫn tải về như cũ.
 */

const MB = 1024 * 1024;

/** Tệp nguồn tối đa; lớn hơn thì không chuyển (khớp `OFFICE_PREVIEW_MAX_BYTES` của giao diện). */
export const OFFICE_PREVIEW_MAX_BYTES = 20 * MB;
/**
 * Đuôi tệp máy chủ chuyển được sang PDF. Gồm `docx`/`xlsx` cho ứng dụng di động: điện thoại không dựng được Word/Excel đúng bố cục, nên xem
 * qua PDF của LibreOffice (đúng màu, ô gộp, giá trị đã tính của công thức). Giao diện web vẫn tự dựng `docx`/`xlsx` tại trình duyệt và không
 * xin bản PDF của hai đuôi này (danh sách `OFFICE_PREVIEW_EXTENSIONS` của shared-ui không có chúng). Tệp nén/loại lạ không chuyển.
 */
export const OFFICE_PREVIEW_EXTENSIONS: readonly string[] = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf'];

const PDF_MAX_BYTES = 150 * MB;
const DEFAULT_TIMEOUT_MS = 65_000;
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_MAX_QUEUE = 20;
const DEFAULT_RETRY_DELAY_MS = 1_000;
export const OFFICE_PREVIEW_URL_TTL_SECONDS = 300;

export const OFFICE_PREVIEW_CONTENT_TYPE = 'application/pdf';

export type OfficePreviewErrorCode = 'disabled' | 'unsupported' | 'too_large' | 'not_found' | 'busy' | 'failed';

/** Lỗi của bộ chuyển đổi: `message` là câu tiếng Việt hiện thẳng cho người dùng, `httpStatus` để tầng HTTP trả đúng mã. */
export class OfficePreviewError extends Error {
  constructor(
    readonly code: OfficePreviewErrorCode,
    message: string,
    readonly httpStatus: number,
  ) {
    super(message);
    this.name = 'OfficePreviewError';
  }
}

const MESSAGES = {
  disabled: 'Máy chủ chưa bật xem trước tệp Office. Hãy tải tệp về để mở.',
  unsupported: 'Loại tệp này không có bản xem trước PDF. Hãy tải về để mở.',
  too_large: `Tệp lớn hơn ${OFFICE_PREVIEW_MAX_BYTES / MB} MB, quá nặng để chuyển thành bản xem trước. Hãy tải về để mở.`,
  not_found: 'Không tìm thấy tệp trong kho lưu trữ.',
  busy: 'Máy chủ đang bận chuyển nhiều tệp khác. Vui lòng thử lại sau ít phút hoặc tải tệp về.',
  failed: 'Không chuyển được tệp để xem trước, hãy tải về.',
} as const;

const STATUS: Readonly<Record<OfficePreviewErrorCode, number>> = {
  disabled: 503,
  unsupported: 400,
  too_large: 413,
  not_found: 404,
  busy: 503,
  failed: 502,
};

/** Lỗi chuẩn (câu tiếng Việt và mã HTTP cố định) cho nơi gọi tự phát hiện, ví dụ chưa dựng bộ chuyển đổi hay loại tệp không hợp lệ. */
export function officePreviewError(code: OfficePreviewErrorCode): OfficePreviewError {
  return new OfficePreviewError(code, MESSAGES[code], STATUS[code]);
}

const fail = officePreviewError;

/** Đuôi tệp (không dấu chấm, chữ thường) nếu thuộc nhóm chuyển được; ngược lại `undefined`. */
export function officePreviewExtension(fileName: string | undefined): string | undefined {
  const name = (fileName ?? '').trim().toLowerCase();
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1) : '';
  return OFFICE_PREVIEW_EXTENSIONS.includes(extension) ? extension : undefined;
}

export function isOfficePreviewable(fileName: string | undefined): boolean {
  return officePreviewExtension(fileName) !== undefined;
}

/** Khoá của bản PDF dẫn xuất: cùng thư mục với tệp gốc nên bị dọn cùng khi xoá cả công ty, và luôn trùng nhau cho một tệp gốc. */
export function officePreviewKey(sourceKey: string): string {
  return `${sourceKey}.preview.pdf`;
}

/** Tên hiện cho bản PDF: tên gốc đổi đuôi, ví dụ "Báo cáo.doc" thành "Báo cáo.pdf". */
export function officePreviewFileName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return `${dot > 0 ? fileName.slice(0, dot) : fileName}.pdf`;
}

export interface OfficePreviewTicket {
  readonly url: string;
  readonly expiresInSeconds: number;
  readonly contentType: typeof OFFICE_PREVIEW_CONTENT_TYPE;
  readonly fileName: string;
}

/** Phần của kho mà bộ chuyển đổi cần. `S3ObjectStorage` đáp ứng đủ. */
export type OfficePreviewStorage = ObjectStoragePort &
  ObjectStorageReadPort & {
    objectMetadata(key: string): Promise<{ sizeBytes: number; contentType: string }>;
  };

export interface OfficePreviewOptions {
  /** Địa chỉ nội bộ của Gotenberg, ví dụ `http://office-preview:3000`. Trống = tắt. */
  readonly url?: string;
  readonly maxSourceBytes?: number;
  /** Chờ Gotenberg tối đa chừng này (Gotenberg tự cắt ở 60 giây). */
  readonly timeoutMs?: number;
  /** Số lần chuyển chạy đồng thời trong MỘT tiến trình; quá thì xếp hàng. */
  readonly concurrency?: number;
  /** Hàng đợi tối đa; quá thì báo bận. */
  readonly maxQueue?: number;
  readonly retryDelayMs?: number;
  readonly fetch?: typeof fetch;
  /** Ghi nhật ký cảnh báo; KHÔNG bao giờ truyền tên tệp hay khoá vào đây. */
  readonly log?: (message: string) => void;
}

export class OfficePreviewConverter {
  private readonly baseUrl: string | undefined;
  private readonly maxSourceBytes: number;
  private readonly timeoutMs: number;
  private readonly concurrency: number;
  private readonly maxQueue: number;
  private readonly retryDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly log: (message: string) => void;
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly waiting: Array<() => void> = [];
  private running = 0;

  constructor(
    private readonly storage: OfficePreviewStorage,
    options: OfficePreviewOptions = {},
  ) {
    this.baseUrl = options.url?.trim().replace(/\/+$/, '') || undefined;
    this.maxSourceBytes = options.maxSourceBytes ?? OFFICE_PREVIEW_MAX_BYTES;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
    this.maxQueue = Math.max(0, options.maxQueue ?? DEFAULT_MAX_QUEUE);
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.fetchImpl = options.fetch ?? fetch;
    this.log = options.log ?? ((message) => console.warn(message));
  }

  /** Đọc `OFFICE_PREVIEW_URL`; trống thì bộ chuyển đổi tắt. */
  static fromEnv(storage: OfficePreviewStorage, env: NodeJS.ProcessEnv = process.env): OfficePreviewConverter {
    return new OfficePreviewConverter(storage, { url: env.OFFICE_PREVIEW_URL });
  }

  get enabled(): boolean {
    return this.baseUrl !== undefined;
  }

  /**
   * URL ký `inline` của bản PDF của tệp ở khoá `key`. Chuyển ngay (và lưu lại) nếu chưa có; các lần gọi cùng lúc cho cùng một tệp
   * gộp thành một lần chuyển. Nơi gọi PHẢI kiểm quyền xem tệp trước khi gọi.
   */
  async preview(input: { readonly key: string; readonly fileName: string; readonly ttlSeconds?: number }): Promise<OfficePreviewTicket> {
    if (!this.baseUrl) throw fail('disabled');
    const extension = officePreviewExtension(input.fileName);
    if (!extension) throw fail('unsupported');

    const target = officePreviewKey(input.key);
    let pending = this.inFlight.get(target);
    if (!pending) {
      pending = this.ensure(input.key, target, extension).finally(() => this.inFlight.delete(target));
      this.inFlight.set(target, pending);
    }
    await pending;

    const fileName = officePreviewFileName(input.fileName);
    const expiresInSeconds = input.ttlSeconds ?? OFFICE_PREVIEW_URL_TTL_SECONDS;
    const url = await this.storage.createDownloadUrl(target, expiresInSeconds, {
      inline: true,
      contentType: OFFICE_PREVIEW_CONTENT_TYPE,
      fileName,
    });
    return { url, expiresInSeconds, contentType: OFFICE_PREVIEW_CONTENT_TYPE, fileName };
  }

  private async ensure(sourceKey: string, targetKey: string, extension: string): Promise<void> {
    if (await this.exists(targetKey)) return;
    await this.limited(async () => {
      // Có thể một tiến trình khác vừa chuyển xong trong lúc ta xếp hàng.
      if (await this.exists(targetKey)) return;
      let source;
      try {
        source = await this.storage.getObject(sourceKey, { maxBytes: this.maxSourceBytes });
      } catch (error) {
        if (error instanceof ObjectTooLargeError) throw fail('too_large');
        if (error instanceof ObjectNotFoundError) throw fail('not_found');
        this.log(`Xem trước Office: không đọc được tệp gốc trong kho (${describe(error)})`);
        throw fail('failed');
      }
      const pdf = await this.convert(source.body, extension);
      try {
        await this.storage.putObject({ key: targetKey, contentType: OFFICE_PREVIEW_CONTENT_TYPE, body: pdf });
      } catch (error) {
        this.log(`Xem trước Office: không lưu được bản PDF vào kho (${describe(error)})`);
        throw fail('failed');
      }
    });
  }

  private async exists(key: string): Promise<boolean> {
    try {
      await this.storage.objectMetadata(key);
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      this.log(`Xem trước Office: không kiểm tra được bản PDF trong kho (${describe(error)})`);
      throw fail('failed');
    }
  }

  /** Tối đa `concurrency` lần chuyển cùng lúc; còn lại xếp hàng, hàng đầy thì báo bận. */
  private async limited<T>(task: () => Promise<T>): Promise<T> {
    if (this.running >= this.concurrency) {
      if (this.waiting.length >= this.maxQueue) throw fail('busy');
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running += 1;
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }

  private async convert(body: Uint8Array, extension: string): Promise<Uint8Array> {
    for (let attempt = 1; ; attempt += 1) {
      const started = Date.now();
      try {
        const form = new FormData();
        // Tên gửi đi là tên trung tính: LibreOffice chỉ cần đuôi để chọn bộ đọc, tên thật của người dùng không rời hệ thống.
        form.append('files', new Blob([body]), `source.${extension}`);
        const response = await this.fetchImpl(`${this.baseUrl}/forms/libreoffice/convert`, {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (response.status === 503 && attempt === 1) {
          // Gotenberg đang khởi động lại LibreOffice hoặc hàng đợi của nó đầy: thử lại một lần.
          await sleep(this.retryDelayMs);
          continue;
        }
        if (response.status === 413) throw fail('too_large');
        if (!response.ok) {
          this.log(`Xem trước Office: Gotenberg trả HTTP ${response.status} cho tệp .${extension} sau ${Date.now() - started} ms`);
          throw fail(response.status === 503 ? 'busy' : 'failed');
        }
        const declared = Number(response.headers.get('content-length'));
        if (declared > PDF_MAX_BYTES) throw fail('failed');
        const pdf = new Uint8Array(await response.arrayBuffer());
        if (pdf.byteLength === 0 || pdf.byteLength > PDF_MAX_BYTES || !isPdf(pdf)) {
          this.log(`Xem trước Office: kết quả chuyển tệp .${extension} không phải PDF hợp lệ`);
          throw fail('failed');
        }
        return pdf;
      } catch (error) {
        if (error instanceof OfficePreviewError) throw error;
        const timedOut = (error as { name?: string }).name === 'TimeoutError' || (error as { name?: string }).name === 'AbortError';
        this.log(`Xem trước Office: ${timedOut ? 'quá thời gian chờ' : `không gọi được máy chủ chuyển đổi (${describe(error)})`} với tệp .${extension}`);
        throw fail('failed');
      }
    }
  }
}

function isPdf(bytes: Uint8Array): boolean {
  return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

function isMissing(error: unknown): boolean {
  if (error instanceof ObjectNotFoundError) return true;
  const name = (error as { name?: string } | undefined)?.name;
  const status = (error as { $metadata?: { httpStatusCode?: number } } | undefined)?.$metadata?.httpStatusCode;
  return name === 'NotFound' || name === 'NoSuchKey' || status === 404;
}

/** Chỉ tên kiểu lỗi và mã mạng, không lấy `message` (có thể chứa khoá/đường dẫn). */
function describe(error: unknown): string {
  const record = error as { name?: string; code?: string } | undefined;
  return [record?.name, record?.code].filter(Boolean).join(' ') || 'lỗi không rõ';
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}
