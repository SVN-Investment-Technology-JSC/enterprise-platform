/**
 * @jest-environment jsdom
 */
import type { AssistantExtractResponse } from '@enterprise-platform/contracts-assistant';
import { authFetch } from '@enterprise-platform/shared-ui';
import { askAssistantFile, askAssistantOutline } from './assistant-popover';

jest.mock('./assistant-launcher', () => ({ loadAssistantEnabled: () => Promise.resolve(true) }));
jest.mock('@enterprise-platform/shared-ui', () => ({ AppIcon: () => null, authFetch: jest.fn() }));
const fetchMock = authFetch as jest.MockedFunction<typeof authFetch>;

const REF = 'a'.repeat(64);
const PATH = 'extracts/finance.invoice.extract';
const READY: AssistantExtractResponse = {
  status: 'ready',
  key: 'finance.invoice.extract',
  ref: REF,
  generatedAt: '2026-12-07T03:00:00.000Z',
  pages: 1,
  readPages: [1],
  documents: [{ kind: 'receipt', fields: { totalPayment: { text: '540.000', page: 1, quote: 'Số tiền 540.000', source: 'text', found: true } } }],
};
const PENDING: AssistantExtractResponse = { status: 'pending', retryAfterMs: 4000, ref: REF };

/** Các câu trả lời lần lượt của Trợ lý; câu cuối lặp lại. */
function answer(...replies: unknown[]) {
  fetchMock.mockImplementation(async () => {
    const reply = replies.length > 1 ? replies.shift() : replies[0];
    return { ok: true, status: 200, json: async () => reply } as Response;
  });
}
const pass = async (ms: number) => {
  await jest.advanceTimersByTimeAsync(ms);
};
const file = new File(['%PDF-1.7'], 'hoa-don.pdf', { type: 'application/pdf' });

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());

describe('askAssistantFile', () => {
  it('gửi tệp dạng multipart (trường file, không tự đặt content-type), đang đọc thì hỏi lại bằng ref', async () => {
    answer(PENDING, PENDING, READY);
    const onReply = jest.fn();
    askAssistantFile(PATH, file, onReply);
    await pass(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/assistant/v1/extracts/finance.invoice.extract/upload');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toBeUndefined();
    expect(init?.body).toBeInstanceOf(FormData);
    expect((init?.body as FormData).get('file')).toBeInstanceOf(File);
    expect(((init?.body as FormData).get('file') as File).name).toBe('hoa-don.pdf');

    await pass(3999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('/api/assistant/v1/extracts/finance.invoice.extract');
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ ref: REF });
    expect(onReply).not.toHaveBeenCalled();

    await pass(4000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onReply).toHaveBeenCalledWith(READY);
  });

  it('trả ngay skipped hay ready, không hỏi lại', async () => {
    answer({ status: 'skipped', reason: 'type' });
    const onReply = jest.fn();
    askAssistantFile(PATH, file, onReply);
    await pass(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onReply).toHaveBeenCalledWith({ status: 'skipped', reason: 'type' });
  });

  it('lỗi HTTP, mất mạng, phản hồi sai khung hay đang đọc mà không có ref: unavailable, không gửi lại tệp', async () => {
    for (const reply of [
      async () => ({ ok: false, status: 404 }) as Response,
      async () => ({ ok: false, status: 429 }) as Response,
      async () => {
        throw new Error('mất mạng');
      },
      async () => ({ ok: true, status: 200, json: async () => 'xin chào' }) as unknown as Response,
      async () => ({ ok: true, status: 200, json: async () => ({ status: 'pending', retryAfterMs: 4000 }) }) as Response,
    ]) {
      fetchMock.mockReset();
      fetchMock.mockImplementation(reply);
      const onReply = jest.fn();
      askAssistantFile(PATH, file, onReply);
      await pass(60_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(onReply).toHaveBeenCalledTimes(1);
      expect(onReply).toHaveBeenCalledWith({ status: 'unavailable' });
    }
  });

  it('đọc quá giveUpMs (mặc định 180 giây) thì thôi: unavailable', async () => {
    answer(PENDING);
    const onReply = jest.fn();
    askAssistantFile(PATH, file, onReply);
    await pass(175_000);
    expect(onReply).not.toHaveBeenCalled();
    await pass(10_000);
    expect(onReply).toHaveBeenCalledWith({ status: 'unavailable' });
    const asked = fetchMock.mock.calls.length;
    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(asked);

    fetchMock.mockClear();
    const short = jest.fn();
    askAssistantFile(PATH, file, short, { giveUpMs: 10_000 });
    await pass(10_000);
    expect(short).toHaveBeenCalledWith({ status: 'unavailable' });
    // Gửi tệp lúc 0, hỏi lại lúc 4 và 8 giây; lần sau sẽ quá hạn nên thôi.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('dừng thì huỷ luôn yêu cầu đang gửi (AbortController), kể cả lượt hỏi lại', async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));
    const onReply = jest.fn();
    const stop = askAssistantFile(PATH, file, onReply);
    await pass(0);
    const signal = fetchMock.mock.calls[0][1]?.signal as AbortSignal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
    stop();
    expect(signal.aborted).toBe(true);

    answer(PENDING);
    fetchMock.mockClear();
    const again = askAssistantFile(PATH, file, onReply);
    await pass(4000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    again();
    expect((fetchMock.mock.calls[1][1]?.signal as AbortSignal).aborted).toBe(true);
    expect(onReply).not.toHaveBeenCalled();
  });

  it('dừng thì không hỏi lại và không báo gì', async () => {
    answer(PENDING, READY);
    const onReply = jest.fn();
    const stop = askAssistantFile(PATH, file, onReply);
    await pass(0);
    stop();
    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onReply).not.toHaveBeenCalled();
  });
});

describe('askAssistantOutline', () => {
  const KEY = 'workspace.project.outline';
  const DOWNLOAD = '/api/crm/v1/documents/11111111-1111-4111-8111-111111111111/download';
  const input = { params: { ownCompanies: ['Công ty Mình'] }, maxItems: 25 };
  const DONE = { status: 'ready', key: KEY, ref: REF };
  const jsonOf = (call: number) => JSON.parse(String(fetchMock.mock.calls[call][1]?.body));

  it('tệp chưa lưu gửi multipart kèm input, đang đọc thì hỏi lại bằng ref', async () => {
    answer(PENDING, DONE);
    const onReply = jest.fn();
    askAssistantOutline(KEY, { file, input }, onReply);
    await pass(4000);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/assistant/v1/outlines/workspace.project.outline/upload');
    expect(init?.headers).toBeUndefined();
    expect(((init?.body as FormData).get('file') as File).name).toBe('hoa-don.pdf');
    expect(JSON.parse(String((init?.body as FormData).get('input')))).toEqual(input);
    expect(fetchMock.mock.calls[1][0]).toBe('/api/assistant/v1/outlines/workspace.project.outline');
    expect(jsonOf(1)).toEqual({ ref: REF });
    expect(onReply).toHaveBeenCalledWith(DONE);
  });

  it('tệp đã lưu gửi đường vé tải; không có tệp thì chỉ gửi input', async () => {
    answer(DONE);
    askAssistantOutline(KEY, { file: DOWNLOAD, input }, jest.fn());
    askAssistantOutline(KEY, { input: { ...input, text: '- Số hợp đồng: HD-01' } }, jest.fn());
    await pass(0);
    expect(jsonOf(0)).toEqual({ file: DOWNLOAD, input });
    expect(jsonOf(1)).toEqual({ input: { ...input, text: '- Số hợp đồng: HD-01' } });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('/api/assistant/v1/outlines/workspace.project.outline'));
  });

  it('chờ tới 6 phút; dừng thì huỷ yêu cầu và không báo gì nữa', async () => {
    answer(PENDING);
    const onReply = jest.fn();
    askAssistantOutline(KEY, { input }, onReply);
    await pass(350_000);
    expect(onReply).not.toHaveBeenCalled();
    await pass(12_000);
    expect(onReply).toHaveBeenCalledWith({ status: 'unavailable' });

    const stopped = jest.fn();
    fetchMock.mockClear();
    const stop = askAssistantOutline(KEY, { input }, stopped);
    stop();
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await pass(400_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(stopped).not.toHaveBeenCalled();
  });
});
