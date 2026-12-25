import { AiAdapterError } from './ai-errors.js';
import { LlmClient, llmConfigFromEnv, type LlmConfig } from './llm-client.js';

const CONFIG: LlmConfig = { baseUrl: 'https://llm.test/v1', apiKey: 'none', model: 'qwen', timeoutMs: 1000, maxConcurrency: 2 };
const ok = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), {
    status: 200,
  });
const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return (error as AiAdapterError).code;
  }
};

describe('LlmClient', () => {
  it('gửi đúng body, tắt suy nghĩ, không gửi Authorization khi khoá là none (BE-10)', async () => {
    const fetcher = jest.fn().mockResolvedValue(ok('{"a":1}'));
    const result = await new LlmClient(CONFIG, fetcher).chat([{ role: 'user', content: 'x' }], {
      jsonSchema: { name: 'p', schema: { type: 'object' } },
      maxTokens: 6000,
    });
    const [url, init] = fetcher.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(url).toBe('https://llm.test/v1/chat/completions');
    expect(init.headers.authorization).toBeUndefined();
    expect(body).toMatchObject({ model: 'qwen', max_tokens: 6000, chat_template_kwargs: { enable_thinking: false } });
    expect(body.response_format.type).toBe('json_schema');
    expect(result).toEqual({ content: '{"a":1}', finishReason: 'stop', promptTokens: 10, completionTokens: 5 });
  });

  it('gửi Bearer khi có khoá (BE-11)', async () => {
    const fetcher = jest.fn().mockResolvedValue(ok('x'));
    await new LlmClient({ ...CONFIG, apiKey: 'abc' }, fetcher).chat([{ role: 'user', content: 'x' }]);
    expect(fetcher.mock.calls[0][1].headers.authorization).toBe('Bearer abc');
  });

  it('máy chủ từ chối json_schema thì gọi lại bằng json_object (BE-12)', async () => {
    const fetcher = jest.fn().mockResolvedValueOnce(new Response('bad', { status: 400 })).mockResolvedValueOnce(ok('{}'));
    const result = await new LlmClient(CONFIG, fetcher).chat([{ role: 'user', content: 'x' }], { jsonSchema: { name: 'p', schema: {} } });
    expect(result.content).toBe('{}');
    expect(JSON.parse(fetcher.mock.calls[1][1].body).response_format).toEqual({ type: 'json_object' });
  });

  it('không gọi được, quá giờ, lỗi máy chủ thì AI_UNAVAILABLE (BE-13)', async () => {
    const hang = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    expect(await codeOf(new LlmClient({ ...CONFIG, timeoutMs: 20 }, hang).chat([{ role: 'user', content: 'x' }]))).toBe('AI_UNAVAILABLE');
    expect(await codeOf(new LlmClient(CONFIG, jest.fn().mockRejectedValue(new Error('down'))).chat([]))).toBe('AI_UNAVAILABLE');
    expect(await codeOf(new LlmClient(CONFIG, jest.fn().mockResolvedValue(new Response('', { status: 500 }))).chat([]))).toBe('AI_UNAVAILABLE');
  });

  it('máy chủ bận thì AI_BUSY (BE-14)', async () => {
    expect(await codeOf(new LlmClient(CONFIG, jest.fn().mockResolvedValue(new Response('', { status: 503 }))).chat([]))).toBe('AI_BUSY');
    expect(await codeOf(new LlmClient(CONFIG, jest.fn().mockResolvedValue(new Response('', { status: 429 }))).chat([]))).toBe('AI_BUSY');
  });

  it('phản hồi không phải JSON thì AI_INVALID_OUTPUT', async () => {
    expect(await codeOf(new LlmClient(CONFIG, jest.fn().mockResolvedValue(new Response('<html>', { status: 200 }))).chat([]))).toBe('AI_INVALID_OUTPUT');
  });
});

describe('llmConfigFromEnv (BE-15)', () => {
  it('thiếu URL hoặc model thì tắt', () => {
    expect(llmConfigFromEnv({})).toBeUndefined();
    expect(llmConfigFromEnv({ LLM_BASE_URL: 'https://x/v1' })).toBeUndefined();
    expect(llmConfigFromEnv({ LLM_BASE_URL: 'ftp://x', LLM_MODEL: 'q' })).toBeUndefined();
  });

  it('đọc đủ biến, bỏ / cuối, mặc định timeout và số slot', () => {
    expect(llmConfigFromEnv({ LLM_BASE_URL: 'https://x/v1/', LLM_MODEL: 'qwen', LLM_API_KEY: 'none' })).toEqual({
      baseUrl: 'https://x/v1',
      apiKey: 'none',
      model: 'qwen',
      timeoutMs: 150000,
      maxConcurrency: 2,
    });
    expect(llmConfigFromEnv({ LLM_BASE_URL: 'https://x/v1', LLM_MODEL: 'q', LLM_TIMEOUT_MS: '5000', LLM_MAX_CONCURRENCY: '4' })).toMatchObject({
      timeoutMs: 5000,
      maxConcurrency: 4,
    });
  });
});
