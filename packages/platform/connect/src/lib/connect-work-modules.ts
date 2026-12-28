import { randomBytes } from 'node:crypto';
import { BadGatewayException, HttpException } from '@nestjs/common';

/**
 * Gọi API công khai của phân hệ gốc (Workspace, Bán hàng, Bảo trì) BẰNG CHÍNH PHIÊN của nhân viên (Bearer + CSRF), như Workspace gọi
 * `/v1/linkable/*` (`HttpLinkableProvider`): phân hệ gốc tự kiểm quyền, dữ liệu và phạm vi như ở màn của nó; Connect không bao giờ dùng service
 * token cho việc người dùng tạo bản ghi. Ngoại lệ duy nhất là nghiệm thu của KHÁCH (khách không có phiên ERP): `serviceCall` tới route
 * `/v1/internal/...` của Bảo trì bằng `INTERNAL_SERVICE_TOKEN`, sau khi Connect đã kiểm khách thuộc chat phiếu.
 */
export type ConnectWorkModule = 'workspace' | 'crm' | 'maintenance';

/** Phiên của nhân viên đang gọi Connect, chuyển tiếp nguyên cho phân hệ gốc. */
export interface ModuleViewer {
  readonly tenantId: string;
  readonly accessToken: string;
  /** CSRF của phiên trình duyệt; app mobile (Bearer) không có thì tự sinh cặp header/cookie (CSRF chỉ chống trình duyệt). */
  readonly csrfToken?: string | null;
}

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

const DEFAULT_URLS: Readonly<Record<ConnectWorkModule, { env: readonly string[]; fallback: string }>> = {
  workspace: { env: ['WORKSPACE_API_URL'], fallback: 'http://localhost:3337/api/workspace' },
  crm: { env: ['CRM_API_URL'], fallback: 'http://localhost:3344/api/crm' },
  maintenance: { env: ['MAINTENANCE_API_URL', 'MAINTENANCE_INTERNAL_API_URL'], fallback: 'http://localhost:3335/api/maintenance' },
};

export const MODULE_LABEL: Readonly<Record<ConnectWorkModule, string>> = { workspace: 'Dự án & Công việc', crm: 'Kinh doanh', maintenance: 'Bảo trì' };

/** Lỗi nghiệp vụ của phân hệ gốc được chuyển nguyên câu chữ (400/403/404/409/422). */
const PASS_STATUSES = new Set([400, 403, 404, 409, 422]);
const CSRF_PATTERN = /^[A-Za-z0-9._~+/=-]{8,256}$/;
const READ_TIMEOUT_MS = 4_000;
const WRITE_TIMEOUT_MS = 12_000;

export function moduleUrlsFromEnv(env: NodeJS.ProcessEnv = process.env): Record<ConnectWorkModule, string> {
  const pick = (module: ConnectWorkModule) => {
    const spec = DEFAULT_URLS[module];
    const value = spec.env.map((key) => env[key]?.trim()).find(Boolean);
    return (value ?? spec.fallback).replace(/\/+$/, '');
  };
  return { workspace: pick('workspace'), crm: pick('crm'), maintenance: pick('maintenance') };
}

export interface ModuleCallOptions {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  readonly body?: unknown;
  readonly timeoutMs?: number;
}

export class ConnectModuleClient {
  constructor(
    private readonly urls: Record<ConnectWorkModule, string> = moduleUrlsFromEnv(),
    private readonly fetcher: Fetcher = (input, init) => fetch(input, init),
    private readonly serviceToken: string | null = process.env['INTERNAL_SERVICE_TOKEN']?.trim() || null,
  ) {}

  /** Gọi phân hệ dưới danh nghĩa nhân viên. Lỗi nghiệp vụ → HttpException cùng mã và câu của phân hệ; hạ tầng → 502 "chưa phản hồi". */
  async call<T>(viewer: ModuleViewer, module: ConnectWorkModule, path: string, options: ModuleCallOptions = {}): Promise<T> {
    const method = options.method ?? 'GET';
    const headers: Record<string, string> = {
      authorization: `Bearer ${viewer.accessToken}`,
      'x-tenant-id': viewer.tenantId,
      accept: 'application/json',
    };
    if (method !== 'GET') {
      headers['content-type'] = 'application/json';
      const csrf = viewer.csrfToken && CSRF_PATTERN.test(viewer.csrfToken) ? viewer.csrfToken : randomBytes(18).toString('base64url');
      headers['x-csrf-token'] = csrf;
      headers['cookie'] = `ep_csrf=${csrf}`;
    }
    return this.send<T>(module, path, method, headers, options);
  }

  /** Dịch vụ gọi dịch vụ (`/v1/internal/...`): chỉ dùng cho thao tác của KHÁCH đã kiểm ở Connect (nghiệm thu). */
  async serviceCall<T>(tenantId: string, module: ConnectWorkModule, path: string, options: ModuleCallOptions = {}): Promise<T> {
    if (!this.serviceToken) throw new HttpException({ statusCode: 503, code: 'SERVICE_TOKEN_MISSING', message: 'Máy chủ chưa cấu hình INTERNAL_SERVICE_TOKEN.' }, 503);
    if (!path.toLowerCase().startsWith('/v1/internal/')) throw new Error('serviceCall chỉ cho route /v1/internal/.');
    const method = options.method ?? 'POST';
    const headers: Record<string, string> = { 'x-service-token': this.serviceToken, 'x-tenant-id': tenantId, accept: 'application/json' };
    if (method !== 'GET') headers['content-type'] = 'application/json';
    return this.send<T>(module, path, method, headers, options);
  }

  private async send<T>(module: ConnectWorkModule, path: string, method: string, headers: Record<string, string>, options: ModuleCallOptions): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.urls[module]}${path}`, {
        method,
        headers,
        ...(method === 'GET' ? {} : { body: JSON.stringify(options.body ?? {}) }),
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs ?? (method === 'GET' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS)),
      });
    } catch {
      throw new BadGatewayException(`${MODULE_LABEL[module]} chưa phản hồi. Vui lòng thử lại.`);
    }
    if (response.status === 204) return undefined as T;
    const payload = (await response.json().catch(() => null)) as unknown;
    if (response.ok) return payload as T;
    const body = (typeof payload === 'object' && payload !== null ? payload : {}) as { message?: unknown; code?: unknown };
    const raw = Array.isArray(body.message) ? body.message[0] : body.message;
    const message = typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 300) : null;
    if (PASS_STATUSES.has(response.status)) {
      const fallback = response.status === 403 ? `Bạn chưa có quyền này ở ${MODULE_LABEL[module]}.` : `${MODULE_LABEL[module]} từ chối yêu cầu.`;
      throw new HttpException({ statusCode: response.status, code: typeof body.code === 'string' ? body.code.slice(0, 64) : 'MODULE_REJECTED', message: message ?? fallback }, response.status);
    }
    if (response.status === 401) throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED', message: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' }, 401);
    throw new BadGatewayException(`${MODULE_LABEL[module]} đang lỗi (${response.status}). Vui lòng thử lại.`);
  }
}

/** Đọc phiên của nhân viên từ request (cùng cách `TenantCoreAccess`): Bearer hoặc cookie `ep_access`; CSRF từ header (web). */
export function moduleViewerOf(request: { headers: Record<string, string | string[] | undefined>; cookies?: Record<string, string | undefined> }, tenantId: string): ModuleViewer {
  const authorization = request.headers['authorization'];
  const auth = Array.isArray(authorization) ? authorization[0] : authorization;
  const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : (request.cookies?.['ep_access'] ?? '');
  const csrfHeader = request.headers['x-csrf-token'];
  const csrf = Array.isArray(csrfHeader) ? csrfHeader[0] : csrfHeader;
  return { tenantId, accessToken: token, csrfToken: csrf ?? null };
}
