import { createHash } from 'node:crypto';

/** Luồng đọc object từ kho (`S3ObjectStorage.openStream`): đọc từng khúc, không giữ cả tệp trong bộ nhớ. */
export interface ChatObjectStream {
  readonly body: AsyncIterable<Uint8Array | string> & { destroy?(error?: Error): unknown };
}

export type ChatObjectOpener = (key: string, options: { readonly signal?: AbortSignal }) => Promise<ChatObjectStream>;

/** Tệp tới mức này thì tính hash và khử trùng ngay trong lúc báo "tải lên xong" (ảnh đã nén thường dưới 1 MB). */
export const CHAT_DEDUP_INLINE_MAX_BYTES = 8 * 1024 * 1024;
/** Hạn đọc kho khi tính ngay; quá hạn thì báo xong như thường và tính ở nền. */
export const CHAT_DEDUP_INLINE_TIMEOUT_MS = 4_000;
/** Hạn đọc kho khi tính ở nền (tệp tới 100 MB qua đường tới NAS). */
export const CHAT_DEDUP_BACKGROUND_TIMEOUT_MS = 10 * 60_000;
/** Số tệp chờ tính ở nền tối đa của một tiến trình; quá thì bỏ (tệp giữ hash rỗng, script dọn tính sau). */
export const CHAT_DEDUP_QUEUE_MAX = 200;

/**
 * SHA-256 (hex) của object, đọc theo luồng từ kho. Ném lỗi khi quá `timeoutMs` hoặc số byte đọc được khác `expectedBytes`
 * (object bị ghi đè giữa chừng): người gọi bỏ qua khử trùng, tệp vẫn gửi bình thường.
 */
export async function hashChatObject(open: ChatObjectOpener, key: string, expectedBytes: number, timeoutMs: number): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  let stream: ChatObjectStream | undefined;
  try {
    stream = await open(key, { signal: controller.signal });
    const hash = createHash('sha256');
    let read = 0;
    for await (const chunk of stream.body) {
      if (controller.signal.aborted) throw new Error('Đọc kho quá hạn.');
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      read += bytes.byteLength;
      if (read > expectedBytes) throw new Error('Object lớn hơn dung lượng đã ghi.');
      hash.update(bytes);
    }
    if (controller.signal.aborted) throw new Error('Đọc kho quá hạn.');
    if (read !== expectedBytes) throw new Error('Object khác dung lượng đã ghi.');
    return hash.digest('hex');
  } catch (error) {
    stream?.body.destroy?.();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
