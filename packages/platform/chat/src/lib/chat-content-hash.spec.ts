import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { hashChatObject, type ChatObjectOpener } from './chat-content-hash.js';

const body = Buffer.from('noi-dung-tep-'.repeat(100));
const opener =
  (chunks: readonly Buffer[]): ChatObjectOpener =>
  async () => ({ body: Readable.from(chunks) });

describe('hashChatObject', () => {
  it('SHA-256 (hex) đọc theo luồng, nhiều khúc', async () => {
    const expected = createHash('sha256').update(body).digest('hex');
    await expect(hashChatObject(opener([body.subarray(0, 7), body.subarray(7)]), 'k', body.length, 1000)).resolves.toBe(expected);
  });

  it('dung lượng khác bản ghi (object bị ghi đè): ném lỗi', async () => {
    await expect(hashChatObject(opener([body]), 'k', body.length + 1, 1000)).rejects.toThrow();
    await expect(hashChatObject(opener([body]), 'k', body.length - 1, 1000)).rejects.toThrow();
  });

  it('quá hạn: huỷ đọc và ném lỗi', async () => {
    const slow: ChatObjectOpener = async (_key: string, options: { readonly signal?: AbortSignal }) => ({
      body: Readable.from(
        (async function* () {
          yield body.subarray(0, 10);
          await new Promise((done) => setTimeout(done, 200));
          if (options.signal?.aborted) return;
          yield body.subarray(10);
        })(),
      ),
    });
    await expect(hashChatObject(slow, 'k', body.length, 20)).rejects.toThrow();
  });

  it('mở luồng lỗi: ném lỗi (người gọi bỏ qua khử trùng)', async () => {
    const failing: ChatObjectOpener = async () => {
      throw new Error('NotFound');
    };
    await expect(hashChatObject(failing, 'k', 10, 1000)).rejects.toThrow('NotFound');
  });
});
