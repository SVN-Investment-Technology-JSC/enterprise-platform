import { AiAdapterError } from './ai-errors.js';

export interface LlmConfig {
  /** Gốc API kiểu OpenAI, ví dụ `https://api.example.com/v1` (không có `/` cuối). */
  readonly baseUrl: string;
  /** Rỗng hoặc `none`: không gửi header Authorization. */
  readonly apiKey?: string;
  readonly model: string;
  readonly timeoutMs: number;
  /** Số yêu cầu cùng lúc tối đa (bằng số slot của máy chủ mô hình). */
  readonly maxConcurrency: number;
}

export interface LlmMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface LlmChatOptions {
  /** JSON Schema cho câu trả lời; máy chủ không nhận `json_schema` thì lùi về `json_object`. */
  readonly jsonSchema?: { readonly name: string; readonly schema: Record<string, unknown> };
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly signal?: AbortSignal;
}

export interface LlmChatResult {
  readonly content: string;
  readonly finishReason?: string;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
}

const DEFAULT_TIMEOUT_MS = 150_000;
const DEFAULT_MAX_CONCURRENCY = 2;

/** Cấu hình từ biến môi trường `LLM_*`; thiếu `LLM_BASE_URL` hoặc `LLM_MODEL` thì `undefined` (tính năng tắt). */
export function llmConfigFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): LlmConfig | undefined {
  const baseUrl = env['LLM_BASE_URL']?.trim().replace(/\/+$/, '');
  const model = env['LLM_MODEL']?.trim();
  if (!baseUrl || !model) return undefined;
  if (!/^https?:\/\//i.test(baseUrl)) return undefined;
  const timeout = Number(env['LLM_TIMEOUT_MS']);
  const concurrency = Number(env['LLM_MAX_CONCURRENCY']);
  return {
    baseUrl,
    apiKey: env['LLM_API_KEY']?.trim() || undefined,
    model,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS,
    maxConcurrency: Number.isInteger(concurrency) && concurrency > 0 ? concurrency : DEFAULT_MAX_CONCURRENCY,
  };
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Gọi `POST {baseUrl}/chat/completions` (chuẩn OpenAI, máy chủ llama.cpp). Luôn tắt bước suy nghĩ của mô hình
 * (`enable_thinking=false`), nếu không mô hình dùng hết token để suy nghĩ và trả về nội dung rỗng. Không log nội dung.
 */
export class LlmClient {
  constructor(
    private readonly config: LlmConfig,
    private readonly fetcher: FetchLike = (input, init) => fetch(input, init),
  ) {}

  async chat(messages: readonly LlmMessage[], options: LlmChatOptions = {}): Promise<LlmChatResult> {
    if (options.jsonSchema) {
      try {
        return await this.send(messages, options, {
          type: 'json_schema',
          json_schema: { name: options.jsonSchema.name, schema: options.jsonSchema.schema },
        });
      } catch (error) {
        if (!(error instanceof SchemaRejectedError)) throw error;
        return this.send(messages, options, { type: 'json_object' });
      }
    }
    return this.send(messages, options, undefined);
  }

  private async send(
    messages: readonly LlmMessage[],
    options: LlmChatOptions,
    responseFormat: Record<string, unknown> | undefined,
  ): Promise<LlmChatResult> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const key = this.config.apiKey;
    if (key && key.toLowerCase() !== 'none') headers['authorization'] = `Bearer ${key}`;
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? 4000,
      chat_template_kwargs: { enable_thinking: false },
    };
    if (responseFormat) body['response_format'] = responseFormat;

    const timeout = AbortSignal.timeout(this.config.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await this.fetcher(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
    } catch {
      throw new AiAdapterError('AI_UNAVAILABLE');
    }
    if (response.status === 429 || response.status === 503) throw new AiAdapterError('AI_BUSY');
    if (response.status === 400 && responseFormat?.['type'] === 'json_schema') throw new SchemaRejectedError();
    if (!response.ok) throw new AiAdapterError('AI_UNAVAILABLE');
    let payload: {
      choices?: { message?: { content?: unknown }; finish_reason?: unknown }[];
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
    };
    try {
      payload = (await response.json()) as typeof payload;
    } catch {
      throw new AiAdapterError('AI_INVALID_OUTPUT');
    }
    const choice = payload.choices?.[0];
    const content = typeof choice?.message?.content === 'string' ? choice.message.content : '';
    return {
      content,
      finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined,
      promptTokens: typeof payload.usage?.prompt_tokens === 'number' ? payload.usage.prompt_tokens : undefined,
      completionTokens: typeof payload.usage?.completion_tokens === 'number' ? payload.usage.completion_tokens : undefined,
    };
  }
}

/** Máy chủ từ chối `response_format: json_schema` (400): thử lại bằng `json_object`. */
class SchemaRejectedError extends Error {}
