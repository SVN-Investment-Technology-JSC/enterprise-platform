import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createReadStream, createWriteStream } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { TENANT_STORAGE_WRITE_TIMEOUT_SECONDS, TENANT_UPLOAD_URL_TTL_SECONDS } from './storage-limits.js';
import { tenantIdOfKey, tenantStoresFromEnv, type TenantStoreConfig } from './tenant-stores.js';

export interface ObjectStorageUpload {
  readonly key: string;
  readonly contentType: string;
  readonly expiresInSeconds?: number;
  /**
   * Số byte duy nhất URL chấp nhận: ký kèm `content-length`, nên PUT nhiều hơn
   * hay ít hơn đều bị kho từ chối. Thiếu thì URL không ghim độ dài.
   */
  readonly sizeBytes?: number;
}

export interface ObjectStorageUploadPart {
  readonly key: string;
  readonly uploadId: string;
  /** Từ 1 đến 10.000. */
  readonly partNumber: number;
  /** Số byte duy nhất URL của phần này chấp nhận. */
  readonly sizeBytes: number;
  readonly expiresInSeconds?: number;
}

/** Một phần đã tải lên của lần tải nhiều phần, như `ListParts` trả về. */
export interface ObjectStorageListedPart {
  readonly partNumber: number;
  readonly etag: string;
  readonly sizeBytes: number;
}

export interface ObjectStoragePut {
  readonly key: string;
  readonly contentType: string;
  readonly body: string | Uint8Array;
}

/**
 * Cách trình duyệt nhận tệp qua URL ký sẵn. Mặc định giữ nguyên siêu dữ liệu
 * của object; `inline` ép mở ngay trong trình duyệt (xem trước) thay vì tải về.
 */
export interface ObjectStorageDownloadOptions {
  readonly inline?: boolean;
  /** Buộc tải về (`Content-Disposition: attachment`), kể cả kiểu trình duyệt tự mở được. */
  readonly attachment?: boolean;
  /** Ghi đè `Content-Type` của phản hồi, để trình duyệt biết cách hiển thị. */
  readonly contentType?: string;
  readonly fileName?: string;
}

/**
 * Giá trị `Content-Disposition` giữ ĐÚNG tên tệp gốc (có dấu, khoảng trắng, ngoặc như "Chi phí (1).xlsx"): `filename*` theo
 * RFC 5987 (mã hoá cả ' ( ) *) cho trình duyệt hiện đại, kèm `filename` chỉ ASCII làm phương án dự phòng. Không có tên tệp thì
 * trình duyệt lấy tên theo đuôi đường dẫn kho (mã định danh dài), nên luôn truyền tên gốc.
 */
export function contentDispositionHeader(type: 'inline' | 'attachment', fileName?: string): string {
  const name = fileName?.trim();
  if (!name) return type;
  const ascii =
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\%;/]/g, '_')
      .trim() || 'file';
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Loại tệp theo đuôi, chỉ cho các loại trình duyệt tự hiện được khi xem trước (khớp `previewKindOf` của giao diện). */
const VIEWABLE_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  aac: 'audio/aac',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json',
  xml: 'application/xml',
};

/** Nhãn "không rõ loại" mà trình duyệt/app mobile hay gửi khi không nhận ra tệp (kéo thả từ Windows, dán, chia sẻ...). */
const GENERIC_CONTENT_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream', 'application/x-download', 'application/download']);

/**
 * Loại tệp dùng cho URL XEM TRƯỚC: tệp lưu với nhãn chung chung (`application/octet-stream`...) mà đuôi là loại trình duyệt hiện được
 * (PDF, ảnh, video, âm thanh, văn bản) thì suy từ đuôi. Không làm thế, kho trả `octet-stream` và trình duyệt TẢI VỀ thay vì hiện, trong
 * khi giao diện quyết định xem trước theo đuôi tệp. Nhãn cụ thể đã lưu thì giữ nguyên.
 */
export function viewableContentType(fileName: string | undefined, contentType: string | undefined): string {
  const stored = (contentType ?? '').trim();
  if (!GENERIC_CONTENT_TYPES.has(stored.split(';')[0].trim().toLowerCase())) return stored;
  const name = (fileName ?? '').trim().toLowerCase();
  const dot = name.lastIndexOf('.');
  const byExtension = dot >= 0 ? VIEWABLE_TYPE_BY_EXTENSION[name.slice(dot + 1)] : undefined;
  return byExtension ?? (stored || 'application/octet-stream');
}

/** Trình duyệt tự hiện được loại này trong trang (khung PDF, ảnh, video, âm thanh) nên ký URL `inline` khi xem trước. */
export function isBrowserViewable(contentType: string): boolean {
  const type = contentType.split(';')[0].trim().toLowerCase();
  return type === 'application/pdf' || /^(image|video|audio)\//.test(type);
}

export interface ObjectStoragePort {
  createUploadUrl(input: ObjectStorageUpload): Promise<string>;
  createDownloadUrl(
    key: string,
    expiresInSeconds?: number,
    options?: ObjectStorageDownloadOptions,
  ): Promise<string>;
  putObject(input: ObjectStoragePut): Promise<void>;
}

export interface ObjectStorageCopy {
  /** Khoá nguồn đã có trong kho. */
  readonly from: string;
  readonly to: string;
}

export interface ObjectStorageReadOptions {
  /** Từ chối (không tải về) khi object lớn hơn mức này, để một khoá bất thường không làm đầy bộ nhớ. */
  readonly maxBytes?: number;
}

export interface ObjectStorageContent {
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly sizeBytes: number;
}

/** Khoá không có trong kho (S3 `NoSuchKey`/`NotFound`). */
export class ObjectNotFoundError extends Error {
  constructor(readonly key: string) {
    super(`Object not found: ${key}`);
    this.name = 'ObjectNotFoundError';
  }
}

/** Object lớn hơn `maxBytes` mà người gọi cho phép. */
export class ObjectTooLargeError extends Error {
  constructor(
    readonly key: string,
    readonly sizeBytes: number,
    readonly maxBytes: number,
  ) {
    super(`Object ${key} is ${sizeBytes} bytes, above the ${maxBytes} byte limit`);
    this.name = 'ObjectTooLargeError';
  }
}

/** Kho từ chối đoạn `Range` trình duyệt xin (vượt quá độ dài object). */
export class ObjectRangeNotSatisfiableError extends Error {
  constructor(readonly key: string) {
    super(`Range not satisfiable: ${key}`);
    this.name = 'ObjectRangeNotSatisfiableError';
  }
}

/** Luồng đọc một object cùng các header cần chuyển tiếp cho trình duyệt. */
export interface ObjectStorageStream {
  readonly body: Readable;
  readonly contentType: string;
  readonly contentLength?: number;
  /** Có khi đọc theo `Range`: `bytes 0-1023/52341`. */
  readonly contentRange?: string;
  readonly etag?: string;
  readonly lastModified?: Date;
}

/**
 * Đọc nội dung object phía máy chủ qua địa chỉ nội bộ. Tách khỏi các cổng khác
 * để module chỉ cần ghi hay chỉ cần ký URL không phải khai thêm hàm này.
 */
export interface ObjectStorageReadPort {
  /** Ném `ObjectNotFoundError` khi khoá không có, `ObjectTooLargeError` khi quá `maxBytes`. */
  getObject(key: string, options?: ObjectStorageReadOptions): Promise<ObjectStorageContent>;
}

/**
 * Thao tác phía máy chủ trên đối tượng đã có: sao chép và xoá. Tách khỏi
 * `ObjectStoragePort` để các module chỉ cần ký URL không phải khai thêm hai
 * hàm này.
 */
export interface ObjectStorageManagementPort extends ObjectStoragePort {
  /** Sao chép ngay trong kho, tệp không đi qua máy chủ ứng dụng. */
  copyObject(input: ObjectStorageCopy): Promise<void>;
  /**
   * Xoá theo lô. Khoá không còn trong kho coi như đã xoá; trả về những khoá
   * kho từ chối xoá để nơi gọi ghi nhận.
   */
  deleteObjects(keys: readonly string[]): Promise<{ readonly failed: readonly string[] }>;
}

/** Tệp tới mức này thì tải lên bằng một `PutObject`; lớn hơn thì chia phần. */
const FILE_UPLOAD_PART_BYTES = 8 * 1024 * 1024;
/** Số phần tải lên song song cho một tệp, để bộ nhớ không vượt quá ~2 phần. */
const FILE_UPLOAD_PART_CONCURRENCY = 2;

export interface ObjectStorageFileTransferOptions {
  /** Huỷ giữa chừng; tệp dở bị xoá (tải xuống) hoặc lần tải nhiều phần bị abort (tải lên). */
  readonly signal?: AbortSignal;
}

export interface ObjectStorageFileDownloadOptions extends ObjectStorageFileTransferOptions {
  /** Từ chối khi object lớn hơn mức này, cả theo `ContentLength` lẫn theo số byte thực nhận. */
  readonly maxBytes?: number;
}

/** Giới hạn của S3 cho một lệnh `DeleteObjects`. */
const DELETE_BATCH_SIZE = 1000;

export interface S3ObjectStorageOptions {
  /** Docker/private address used only by server-side calls. */
  readonly internalEndpoint?: string;
  /** HTTPS address embedded into presigned URLs returned to browsers. */
  readonly publicEndpoint?: string;
  /** @deprecated Use internalEndpoint and publicEndpoint instead. */
  readonly endpoint?: string;
  readonly region?: string;
  readonly bucket: string;
  readonly accessKeyId?: string;
  readonly secretAccessKey?: string;
  readonly forcePathStyle?: boolean;
  /** `false`: dùng đúng kho đã khai, không chuyển theo `S3_TENANT_STORES` (kho ngoài do công ty tự cấu hình). */
  readonly routeByTenant?: boolean;
}

/** Một kho cụ thể: client gọi nội bộ, client ký URL cho trình duyệt và bucket. */
interface StoreTarget {
  readonly internalClient: S3Client;
  readonly publicClient: S3Client;
  readonly bucket: string;
}

function createStoreTarget(options: S3ObjectStorageOptions): StoreTarget {
    const createClient = (endpoint: string | undefined) => new S3Client({
      endpoint,
      region: options.region ?? 'us-east-1',
      forcePathStyle: options.forcePathStyle ?? Boolean(endpoint),
      credentials:
        options.accessKeyId && options.secretAccessKey
          ? {
              accessKeyId: options.accessKeyId,
              secretAccessKey: options.secretAccessKey,
          }
          : undefined,
    });

    // A presigned URL is consumed by a browser, so it must contain a public
    // hostname. Server-side writes stay on the private Docker network.
  return {
    internalClient: createClient(options.internalEndpoint ?? options.endpoint ?? options.publicEndpoint),
    publicClient: createClient(options.publicEndpoint ?? options.endpoint ?? options.internalEndpoint),
    bucket: options.bucket,
  };
}

export class S3ObjectStorage implements ObjectStorageManagementPort, ObjectStorageReadPort {
  private readonly shared: StoreTarget;
  private readonly tenantStores: ReadonlyMap<string, TenantStoreConfig>;
  private readonly tenantTargets = new Map<string, StoreTarget>();

  constructor(options: S3ObjectStorageOptions) {
    this.shared = createStoreTarget(options);
    this.tenantStores = options.routeByTenant === false ? new Map() : tenantStoresFromEnv();
  }

  /** Kho giữ tệp của khoá này: kho riêng của công ty nếu có khai, còn lại là kho đã cấu hình. */
  private target(key: string): StoreTarget {
    const tenantId = this.tenantStores.size > 0 ? tenantIdOfKey(key) : undefined;
    const store = tenantId ? this.tenantStores.get(tenantId) : undefined;
    if (!tenantId || !store) return this.shared;
    let target = this.tenantTargets.get(tenantId);
    if (!target) {
      target = createStoreTarget(store);
      this.tenantTargets.set(tenantId, target);
    }
    return target;
  }

  createUploadUrl(input: ObjectStorageUpload): Promise<string> {
    const target = this.target(input.key);
    return getSignedUrl(
      target.publicClient,
      new PutObjectCommand({
        Bucket: target.bucket,
        Key: input.key,
        ContentType: input.contentType,
        ...(input.sizeBytes === undefined ? {} : { ContentLength: input.sizeBytes }),
      }),
      {
        expiresIn: Math.min(input.expiresInSeconds ?? TENANT_UPLOAD_URL_TTL_SECONDS, TENANT_UPLOAD_URL_TTL_SECONDS),
        // Đưa `content-length` vào SignedHeaders để URL chỉ nhận đúng số byte đã ghim.
        ...(input.sizeBytes === undefined ? {} : { signableHeaders: new Set(['content-length']) }),
      },
    );
  }

  /** Mở lần tải nhiều phần; trả `uploadId` để ký URL từng phần. */
  async createMultipartUpload(key: string, contentType: string): Promise<string> {
    const target = this.target(key);
    const result = await target.internalClient.send(
      new CreateMultipartUploadCommand({ Bucket: target.bucket, Key: key, ContentType: contentType }),
      { abortSignal: AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000) },
    );
    if (!result.UploadId) throw new Error('Kho không trả uploadId cho lần tải nhiều phần.');
    return result.UploadId;
  }

  createUploadPartUrl(input: ObjectStorageUploadPart): Promise<string> {
    const target = this.target(input.key);
    return getSignedUrl(
      target.publicClient,
      new UploadPartCommand({
        Bucket: target.bucket,
        Key: input.key,
        UploadId: input.uploadId,
        PartNumber: input.partNumber,
        ContentLength: input.sizeBytes,
      }),
      {
        expiresIn: Math.min(input.expiresInSeconds ?? TENANT_UPLOAD_URL_TTL_SECONDS, TENANT_UPLOAD_URL_TTL_SECONDS),
        signableHeaders: new Set(['content-length']),
      },
    );
  }

  /** Các phần đã tải lên (đã phân trang đến hết), theo thứ tự số phần. */
  async listParts(key: string, uploadId: string): Promise<ObjectStorageListedPart[]> {
    const target = this.target(key);
    const parts: ObjectStorageListedPart[] = [];
    let marker: string | undefined;
    for (;;) {
      const result = await target.internalClient.send(
        new ListPartsCommand({
          Bucket: target.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumberMarker: marker,
        }),
        { abortSignal: AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000) },
      );
      for (const part of result.Parts ?? []) {
        if (part.PartNumber === undefined || !part.ETag) continue;
        parts.push({ partNumber: part.PartNumber, etag: part.ETag, sizeBytes: part.Size ?? 0 });
      }
      if (!result.IsTruncated || !result.NextPartNumberMarker) break;
      marker = result.NextPartNumberMarker;
    }
    return parts.sort((a, b) => a.partNumber - b.partNumber);
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: readonly { readonly partNumber: number; readonly etag: string }[],
  ): Promise<void> {
    const target = this.target(key);
    await target.internalClient.send(
      new CompleteMultipartUploadCommand({
        Bucket: target.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts.map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })) },
      }),
      { abortSignal: AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000) },
    );
  }

  /** Huỷ lần tải nhiều phần và xoá các phần đã lên. Lần tải không còn thì coi như xong. */
  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    const target = this.target(key);
    try {
      await target.internalClient.send(
        new AbortMultipartUploadCommand({ Bucket: target.bucket, Key: key, UploadId: uploadId }),
        { abortSignal: AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000) },
      );
    } catch (error) {
      if ((error as { name?: string }).name === 'NoSuchUpload') return;
      throw error;
    }
  }

  createDownloadUrl(
    key: string,
    expiresInSeconds = 300,
    options: ObjectStorageDownloadOptions = {},
  ): Promise<string> {
    const target = this.target(key);
    // Ký kèm tham số `response-content-*`: kho trả đúng các header này cho
    // riêng URL này, không đổi siêu dữ liệu lưu trên object.
    const disposition = options.inline
      ? contentDispositionHeader('inline', options.fileName)
      : options.attachment
        ? contentDispositionHeader('attachment', options.fileName)
        : undefined;
    return getSignedUrl(
      target.publicClient,
      new GetObjectCommand({
        Bucket: target.bucket,
        Key: key,
        ResponseContentDisposition: disposition,
        ResponseContentType: options.contentType,
      }),
      { expiresIn: expiresInSeconds },
    );
  }

  async putObject(input: ObjectStoragePut): Promise<void> {
    const target = this.target(input.key);
    await target.internalClient.send(
      new PutObjectCommand({
        Bucket: target.bucket,
        Key: input.key,
        ContentType: input.contentType,
        Body: input.body,
      }),
      { abortSignal: AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000) },
    );
  }

  async copyObject(input: ObjectStorageCopy): Promise<void> {
    const target = this.target(input.to);
    if (this.target(input.from) !== target) {
      // Hai khoá ở hai kho: kho không chép hộ được, máy chủ chuyển tiếp bằng luồng.
      const object = await this.openStream(input.from);
      try {
        await this.uploadStream(input.to, object.body, object.contentType);
      } finally {
        object.body.destroy();
      }
      return;
    }
    // `CopySource` là "bucket/khoá" đã mã hoá từng đoạn; dấu "/" giữ nguyên.
    const source = `${target.bucket}/${input.from.split('/').map(encodeURIComponent).join('/')}`;
    await target.internalClient.send(
      new CopyObjectCommand({ Bucket: target.bucket, Key: input.to, CopySource: source }),
      { abortSignal: AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000) },
    );
  }

  async deleteObjects(keys: readonly string[]): Promise<{ readonly failed: readonly string[] }> {
    const byTarget = new Map<StoreTarget, string[]>();
    for (const key of keys) {
      const target = this.target(key);
      const group = byTarget.get(target);
      if (group) group.push(key);
      else byTarget.set(target, [key]);
    }
    const failed: string[] = [];
    for (const [target, group] of byTarget) {
      for (let start = 0; start < group.length; start += DELETE_BATCH_SIZE) {
        const batch = group.slice(start, start + DELETE_BATCH_SIZE);
        const result = await target.internalClient.send(
          new DeleteObjectsCommand({
            Bucket: target.bucket,
            Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
          }),
          { abortSignal: AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000) },
        );
        for (const error of result.Errors ?? []) if (error.Key) failed.push(error.Key);
      }
    }
    return { failed };
  }

  async getObject(key: string, options: ObjectStorageReadOptions = {}): Promise<ObjectStorageContent> {
    const target = this.target(key);
    try {
      const result = await target.internalClient.send(
        new GetObjectCommand({ Bucket: target.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000) },
      );
      const declared = result.ContentLength ?? 0;
      if (options.maxBytes !== undefined && declared > options.maxBytes) {
        // Không đọc thân phản hồi; huỷ luồng để giải phóng kết nối.
        (result.Body as { destroy?: () => void } | undefined)?.destroy?.();
        throw new ObjectTooLargeError(key, declared, options.maxBytes);
      }
      const body = result.Body ? await result.Body.transformToByteArray() : new Uint8Array();
      if (options.maxBytes !== undefined && body.byteLength > options.maxBytes) {
        throw new ObjectTooLargeError(key, body.byteLength, options.maxBytes);
      }
      return {
        body,
        contentType: result.ContentType ?? 'application/octet-stream',
        sizeBytes: body.byteLength,
      };
    } catch (error) {
      const name = (error as { name?: string }).name;
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (name === 'NoSuchKey' || name === 'NotFound' || status === 404) throw new ObjectNotFoundError(key);
      throw error;
    }
  }

  /** Đọc `maxBytes` byte đầu của object bằng GetObject có Range. */
  async readHead(key: string, maxBytes: number): Promise<Uint8Array> {
    const target = this.target(key);
    const result = await target.internalClient.send(
      new GetObjectCommand({ Bucket: target.bucket, Key: key, Range: `bytes=0-${Math.max(1, maxBytes) - 1}` }),
      { abortSignal: AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000) },
    );
    return result.Body ? await result.Body.transformToByteArray() : new Uint8Array();
  }

  /**
   * Tải object xuống tệp trên đĩa bằng luồng, không đưa cả tệp vào bộ nhớ. Không có hạn tổng thời gian
   * (tệp lớn tải lâu); chỉ huỷ khi luồng đứng yên quá `TENANT_STORAGE_WRITE_TIMEOUT_SECONDS` hoặc
   * khi `signal` của người gọi huỷ. Lỗi hoặc huỷ thì xoá tệp dở.
   */
  async downloadToFile(
    key: string,
    filePath: string,
    options: ObjectStorageFileDownloadOptions = {},
  ): Promise<{ readonly sizeBytes: number }> {
    const target = this.target(key);
    const control = new AbortController();
    const onCallerAbort = () => control.abort(options.signal?.reason);
    if (options.signal?.aborted) onCallerAbort();
    options.signal?.addEventListener('abort', onCallerAbort, { once: true });
    let idleTimer: NodeJS.Timeout | undefined;
    const touch = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () => control.abort(new Error(`Storage transfer idle for ${TENANT_STORAGE_WRITE_TIMEOUT_SECONDS}s: ${key}`)),
        TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000,
      );
    };
    let received = 0;
    let opened = false;
    try {
      control.signal.throwIfAborted();
      touch();
      const result = await target.internalClient.send(
        new GetObjectCommand({ Bucket: target.bucket, Key: key }),
        { abortSignal: control.signal },
      );
      const body = result.Body as Readable | undefined;
      const declared = result.ContentLength ?? 0;
      if (options.maxBytes !== undefined && declared > options.maxBytes) {
        body?.destroy();
        throw new ObjectTooLargeError(key, declared, options.maxBytes);
      }
      if (!body) throw new Error(`Kho không trả nội dung cho ${key}.`);
      const counter = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          received += chunk.byteLength;
          touch();
          if (options.maxBytes !== undefined && received > options.maxBytes) {
            callback(new ObjectTooLargeError(key, received, options.maxBytes));
            return;
          }
          callback(null, chunk);
        },
      });
      opened = true;
      await pipeline(body, counter, createWriteStream(filePath), { signal: control.signal });
      return { sizeBytes: received };
    } catch (error) {
      if (opened) await rm(filePath, { force: true });
      const name = (error as { name?: string }).name;
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (name === 'NoSuchKey' || name === 'NotFound' || status === 404) throw new ObjectNotFoundError(key);
      throw error;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      options.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  /**
   * Tải tệp trên đĩa lên kho. Tệp tới 8 MiB dùng một `PutObject`; lớn hơn chia phần 8 MiB, đọc từng phần
   * bằng luồng (tối đa 2 phần song song) nên bộ nhớ không phụ thuộc kích thước tệp. Mỗi yêu cầu có hạn
   * `TENANT_STORAGE_WRITE_TIMEOUT_SECONDS` riêng, cộng `signal` của người gọi. Lỗi hoặc huỷ thì abort lần tải.
   */
  async uploadFromFile(
    key: string,
    filePath: string,
    contentType: string,
    options: ObjectStorageFileTransferOptions = {},
  ): Promise<{ readonly sizeBytes: number }> {
    const target = this.target(key);
    const sizeBytes = (await stat(filePath)).size;
    const requestOptions = () => {
      const timeout = AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000);
      return { abortSignal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout };
    };
    options.signal?.throwIfAborted();

    if (sizeBytes <= FILE_UPLOAD_PART_BYTES) {
      await target.internalClient.send(
        new PutObjectCommand({
          Bucket: target.bucket,
          Key: key,
          ContentType: contentType,
          Body: await readFile(filePath),
        }),
        requestOptions(),
      );
      return { sizeBytes };
    }

    const created = await target.internalClient.send(
      new CreateMultipartUploadCommand({ Bucket: target.bucket, Key: key, ContentType: contentType }),
      requestOptions(),
    );
    const uploadId = created.UploadId;
    if (!uploadId) throw new Error('Kho không trả uploadId cho lần tải nhiều phần.');

    const partCount = Math.ceil(sizeBytes / FILE_UPLOAD_PART_BYTES);
    const etags: string[] = new Array<string>(partCount);
    let next = 0;
    let failed = false;
    const worker = async () => {
      while (!failed) {
        const index = next++;
        if (index >= partCount) return;
        const start = index * FILE_UPLOAD_PART_BYTES;
        const end = Math.min(start + FILE_UPLOAD_PART_BYTES, sizeBytes) - 1;
        const stream = createReadStream(filePath, { start, end });
        try {
          const part = await target.internalClient.send(
            new UploadPartCommand({
              Bucket: target.bucket,
              Key: key,
              UploadId: uploadId,
              PartNumber: index + 1,
              Body: stream,
              ContentLength: end - start + 1,
            }),
            requestOptions(),
          );
          if (!part.ETag) throw new Error(`Kho không trả ETag cho phần ${index + 1} của ${key}.`);
          etags[index] = part.ETag;
        } catch (error) {
          failed = true;
          throw error;
        } finally {
          stream.destroy();
        }
      }
    };

    try {
      const results = await Promise.allSettled(
        Array.from({ length: Math.min(FILE_UPLOAD_PART_CONCURRENCY, partCount) }, worker),
      );
      const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (rejected) throw rejected.reason;
      await target.internalClient.send(
        new CompleteMultipartUploadCommand({
          Bucket: target.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: etags.map((ETag, index) => ({ PartNumber: index + 1, ETag })) },
        }),
        requestOptions(),
      );
      return { sizeBytes };
    } catch (error) {
      // Dọn phần đã lên; lỗi dọn không được che lỗi gốc.
      await this.abortMultipartUpload(key, uploadId).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Abort mọi lần tải nhiều phần dở của đúng khoá `key` (không phải các khoá chỉ chung tiền tố).
   * Trả số lần đã abort.
   */
  async abortIncompleteMultipartUploads(key: string): Promise<number> {
    const target = this.target(key);
    let aborted = 0;
    let keyMarker: string | undefined;
    let uploadIdMarker: string | undefined;
    for (;;) {
      const result = await target.internalClient.send(
        new ListMultipartUploadsCommand({
          Bucket: target.bucket,
          Prefix: key,
          KeyMarker: keyMarker,
          UploadIdMarker: uploadIdMarker,
        }),
        { abortSignal: AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000) },
      );
      for (const upload of result.Uploads ?? []) {
        if (upload.Key !== key || !upload.UploadId) continue;
        await this.abortMultipartUpload(key, upload.UploadId);
        aborted += 1;
      }
      if (!result.IsTruncated) break;
      keyMarker = result.NextKeyMarker;
      uploadIdMarker = result.NextUploadIdMarker;
      if (!keyMarker && !uploadIdMarker) break;
    }
    return aborted;
  }

  async objectMetadata(key: string): Promise<{sizeBytes: number; contentType: string}> {
    const target = this.target(key);
    const result = await target.internalClient.send(new HeadObjectCommand({Bucket:target.bucket,Key:key}),
      {abortSignal:AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS*1000)});
    return {sizeBytes:result.ContentLength ?? 0,contentType:result.ContentType ?? 'application/octet-stream'};
  }

  /**
   * Mở luồng đọc object để máy chủ chuyển tiếp thẳng cho trình duyệt, không đưa
   * cả tệp vào bộ nhớ hay ra đĩa. `range` là header `Range` của trình duyệt
   * (`bytes=0-1023`), kho trả 206 cùng `contentRange`. Người gọi phải đọc hết
   * hoặc `destroy()` luồng để trả kết nối.
   */
  async openStream(key: string, options: { readonly range?: string; readonly signal?: AbortSignal } = {}): Promise<ObjectStorageStream> {
    const target = this.target(key);
    try {
      const result = await target.internalClient.send(
        new GetObjectCommand({ Bucket: target.bucket, Key: key, Range: options.range }),
        options.signal ? { abortSignal: options.signal } : {},
      );
      const body = result.Body as Readable | undefined;
      if (!body) throw new Error(`Kho không trả nội dung cho ${key}.`);
      return {
        body,
        contentType: result.ContentType ?? 'application/octet-stream',
        contentLength: result.ContentLength,
        contentRange: result.ContentRange,
        etag: result.ETag,
        lastModified: result.LastModified,
      };
    } catch (error) {
      const name = (error as { name?: string }).name;
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (name === 'NoSuchKey' || name === 'NotFound' || status === 404) throw new ObjectNotFoundError(key);
      if (name === 'InvalidRange' || status === 416) throw new ObjectRangeNotSatisfiableError(key);
      throw error;
    }
  }

  /**
   * Ghi object từ một luồng chưa biết trước độ dài (thân yêu cầu của trình duyệt,
   * luồng đọc từ kho khác). Gom từng phần 8 MiB trong bộ nhớ rồi gửi: tới 8 MiB là
   * một `PutObject`, lớn hơn thì tải nhiều phần, lần lượt từng phần, nên bộ nhớ chỉ
   * giữ khoảng một phần dù tệp lớn bao nhiêu. Vượt `maxBytes` thì dừng, huỷ phần đã
   * lên và ném `ObjectTooLargeError`.
   */
  async uploadStream(
    key: string,
    body: AsyncIterable<Uint8Array | string>,
    contentType: string,
    options: { readonly maxBytes?: number; readonly signal?: AbortSignal } = {},
  ): Promise<{ readonly sizeBytes: number }> {
    const target = this.target(key);
    const requestOptions = () => {
      const timeout = AbortSignal.timeout(TENANT_STORAGE_WRITE_TIMEOUT_SECONDS * 1000);
      return { abortSignal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout };
    };
    const chunks: Buffer[] = [];
    let buffered = 0;
    let total = 0;
    let uploadId: string | undefined;
    const parts: { PartNumber: number; ETag: string }[] = [];
    const flush = async () => {
      const part = Buffer.concat(chunks, buffered);
      chunks.length = 0;
      buffered = 0;
      if (!uploadId) {
        const created = await target.internalClient.send(
          new CreateMultipartUploadCommand({ Bucket: target.bucket, Key: key, ContentType: contentType }),
          requestOptions(),
        );
        if (!created.UploadId) throw new Error('Kho không trả uploadId cho lần tải nhiều phần.');
        uploadId = created.UploadId;
      }
      const partNumber = parts.length + 1;
      const uploaded = await target.internalClient.send(
        new UploadPartCommand({
          Bucket: target.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumber: partNumber,
          Body: part,
          ContentLength: part.byteLength,
        }),
        requestOptions(),
      );
      if (!uploaded.ETag) throw new Error(`Kho không trả ETag cho phần ${partNumber} của ${key}.`);
      parts.push({ PartNumber: partNumber, ETag: uploaded.ETag });
    };

    try {
      for await (const chunk of body) {
        options.signal?.throwIfAborted();
        const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        total += buffer.byteLength;
        if (options.maxBytes !== undefined && total > options.maxBytes) {
          throw new ObjectTooLargeError(key, total, options.maxBytes);
        }
        chunks.push(buffer);
        buffered += buffer.byteLength;
        if (buffered >= FILE_UPLOAD_PART_BYTES) await flush();
      }
      if (!uploadId) {
        await target.internalClient.send(
          new PutObjectCommand({
            Bucket: target.bucket,
            Key: key,
            ContentType: contentType,
            Body: Buffer.concat(chunks, buffered),
          }),
          requestOptions(),
        );
        return { sizeBytes: total };
      }
      if (buffered > 0) await flush();
      await target.internalClient.send(
        new CompleteMultipartUploadCommand({
          Bucket: target.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: parts },
        }),
        requestOptions(),
      );
      return { sizeBytes: total };
    } catch (error) {
      if (uploadId) await this.abortMultipartUpload(key, uploadId).catch(() => undefined);
      throw error;
    }
  }
}
