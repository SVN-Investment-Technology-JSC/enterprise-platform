import { zaloPhone } from '@enterprise-platform/contracts-connect';

/**
 * Máy khách HTTP của Zalo OA / ZNS.
 *
 * CHƯA KIỂM VỚI ZALO THẬT (chưa có OA). Địa chỉ, tên header và tên trường dưới đây viết theo hiểu biết về Open API của Zalo và các SDK
 * bên thứ ba (trang tài liệu developers.zalo.me là ứng dụng một trang, công cụ đọc web không lấy được nội dung):
 *  - Gửi ZNS theo mẫu: POST https://business.openapi.zalo.me/message/template, header `access_token`, JSON { phone (84xxxxxxxxx),
 *    template_id, template_data, tracking_id, mode? }, trả { error: 0, message, data: { msg_id, sent_time, quota } }.
 *  - Làm mới token: POST https://oauth.zaloapp.com/v4/oa/access_token, header `secret_key` (App Secret), form-urlencoded
 *    { refresh_token, app_id, grant_type: 'refresh_token' }, trả { access_token, refresh_token, expires_in } (refresh token dùng MỘT LẦN, cấp mới mỗi lần làm mới).
 * Cả hai địa chỉ đổi được bằng biến môi trường (ZALO_ZNS_URL, ZALO_OAUTH_URL) để trỏ vào máy chủ giả khi test hoặc khi Zalo đổi địa chỉ.
 * Cần đối chiếu từng điểm trên với tài liệu chính thức và OA thật trước khi bật kênh Zalo ở production (docs/svn-connect.md).
 */
export const DEFAULT_ZNS_URL = 'https://business.openapi.zalo.me/message/template';
export const DEFAULT_OAUTH_URL = 'https://oauth.zaloapp.com/v4/oa/access_token';

/** Mã lỗi Zalo cho biết access token không dùng được (hết hạn/sai): thử làm mới rồi gửi lại một lần. */
export const ZALO_INVALID_TOKEN_CODES: ReadonlySet<number> = new Set([-216, -124, -118]);

export class ZaloApiError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly httpStatus: number | null,
  ) {
    super(message);
    this.name = 'ZaloApiError';
  }

  get invalidToken(): boolean {
    return this.code !== null && ZALO_INVALID_TOKEN_CODES.has(this.code);
  }
}

export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface ZaloEndpoints {
  readonly znsUrl: string;
  readonly oauthUrl: string;
}

export function zaloEndpointsFromEnv(env: NodeJS.ProcessEnv = process.env): ZaloEndpoints {
  const znsUrl = env['ZALO_ZNS_URL']?.trim() || DEFAULT_ZNS_URL;
  const oauthUrl = env['ZALO_OAUTH_URL']?.trim() || DEFAULT_OAUTH_URL;
  // Access token và App Secret đi trong các yêu cầu này: ở production chỉ nhận https (từ chối cấu hình http để không lộ bí mật qua mạng).
  if (env['NODE_ENV'] === 'production') {
    for (const url of [znsUrl, oauthUrl]) if (!/^https:\/\//i.test(url)) throw new Error('ZALO_ZNS_URL và ZALO_OAUTH_URL phải là địa chỉ https.');
  }
  return { znsUrl, oauthUrl };
}

export interface ZaloTokenSet {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresInSeconds: number;
}

export interface SendOtpInput {
  readonly accessToken: string;
  readonly phoneE164: string;
  readonly templateId: string;
  readonly paramName: string;
  readonly code: string;
  readonly trackingId: string;
  /** Chế độ thử của Zalo (không gửi thật, không tốn quota); chỉ bật khi ZALO_ZNS_MODE=development. */
  readonly development?: boolean;
}

function parseJson(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export class ZaloOaClient {
  constructor(
    private readonly endpoints: ZaloEndpoints = zaloEndpointsFromEnv(),
    private readonly fetcher: FetchLike = globalThis.fetch as unknown as FetchLike,
    private readonly timeoutMs = 10_000,
  ) {}

  async sendOtp(input: SendOtpInput): Promise<{ readonly messageId: string | null }> {
    return this.sendTemplate({ accessToken: input.accessToken, phoneE164: input.phoneE164, templateId: input.templateId, data: { [input.paramName]: input.code }, trackingId: input.trackingId, development: input.development });
  }

  /** Gửi một mẫu ZNS bất kỳ (OTP, "có tin nhắn mới", lời mời): cùng đường gửi và cùng xử lý lỗi. */
  async sendTemplate(input: { readonly accessToken: string; readonly phoneE164: string; readonly templateId: string; readonly data: Record<string, string>; readonly trackingId: string; readonly development?: boolean }): Promise<{ readonly messageId: string | null }> {
    const body = {
      phone: zaloPhone(input.phoneE164),
      template_id: input.templateId,
      template_data: input.data,
      tracking_id: input.trackingId,
      ...(input.development ? { mode: 'development' } : {}),
    };
    const response = await this.fetcher(this.endpoints.znsUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', access_token: input.accessToken },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const json = parseJson(await response.text());
    const error = typeof json['error'] === 'number' ? json['error'] : response.ok ? 0 : null;
    if (!response.ok || error !== 0) {
      // Không đưa nội dung phản hồi nguyên văn vào lỗi (có thể chứa số điện thoại); chỉ mã và thông điệp ngắn của Zalo.
      const message = typeof json['message'] === 'string' ? json['message'].slice(0, 160) : `HTTP ${response.status}`;
      throw new ZaloApiError(`Zalo từ chối gửi tin: ${message}`, error, response.status);
    }
    const data = json['data'];
    const messageId = typeof data === 'object' && data !== null && typeof (data as Record<string, unknown>)['msg_id'] === 'string' ? ((data as Record<string, unknown>)['msg_id'] as string) : null;
    return { messageId };
  }

  async refresh(input: { readonly appId: string; readonly appSecret: string; readonly refreshToken: string }): Promise<ZaloTokenSet> {
    const form = new URLSearchParams({ refresh_token: input.refreshToken, app_id: input.appId, grant_type: 'refresh_token' });
    const response = await this.fetcher(this.endpoints.oauthUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', secret_key: input.appSecret },
      body: form.toString(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const json = parseJson(await response.text());
    const accessToken = json['access_token'];
    const refreshToken = json['refresh_token'];
    const expires = Number(json['expires_in']);
    if (!response.ok || typeof accessToken !== 'string' || typeof refreshToken !== 'string' || !accessToken || !refreshToken) {
      const code = typeof json['error'] === 'number' ? json['error'] : null;
      const message = typeof json['error_description'] === 'string' ? json['error_description'] : typeof json['message'] === 'string' ? json['message'] : `HTTP ${response.status}`;
      throw new ZaloApiError(`Zalo không làm mới được token: ${message.slice(0, 160)}`, code, response.status);
    }
    return { accessToken, refreshToken, expiresInSeconds: Number.isFinite(expires) && expires > 0 ? expires : 90_000 };
  }
}
