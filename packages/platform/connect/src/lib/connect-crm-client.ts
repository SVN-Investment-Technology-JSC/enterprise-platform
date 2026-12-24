import { BadRequestException, ForbiddenException, HttpException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Request } from 'express';

/** Thẻ đăng nhập của CHÍNH nhân viên đang gọi Connect, chuyển tiếp sang Bán hàng để áp đúng quyền và phạm vi dữ liệu của người đó. */
export interface StaffForward {
  readonly token: string;
  /** Cookie + header chống giả mạo của nhân viên (Bán hàng đòi cho request ghi). */
  readonly csrf: string | null;
}

export function staffForwardFrom(request: Request): StaffForward | null {
  const authorization = request.headers.authorization;
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : ((request.cookies?.ep_access as string | undefined) ?? '');
  if (!token) return null;
  const header = request.headers['x-csrf-token'];
  const csrf = (Array.isArray(header) ? header[0] : header) ?? null;
  return { token, csrf: csrf && csrf === request.cookies?.ep_csrf ? csrf : null };
}

/** Bán hàng chưa bật / không trả lời: giao diện báo "chưa sẵn sàng", không đoán dữ liệu. */
export class CrmUnavailableError extends ServiceUnavailableException {
  constructor(message = 'Chưa kết nối được phân hệ Bán hàng (CRM). Vui lòng thử lại sau.') {
    super({ statusCode: 503, code: 'CRM_UNAVAILABLE', message });
  }
}

/** Cổng gọi Bán hàng của Connect (thay được trong test). */
export interface ConnectCrmPort {
  /** Công ty có bật phân hệ Bán hàng không (giữ 30 giây). */
  enabled(tenantId: string): Promise<boolean>;
  /** Route nội bộ `v1/internal/connect/...` bằng service token (thay mặt khách: Connect đã kiểm khách và quyền cổng). */
  internal<T>(tenantId: string, path: string, query?: Record<string, string | undefined>): Promise<T>;
  /** Route nhân viên `v1/connect-panel/...` bằng thẻ của chính nhân viên. */
  staff<T>(forward: StaffForward, path: string, init?: { readonly method?: 'GET' | 'PUT'; readonly body?: unknown; readonly query?: Record<string, string | undefined> }): Promise<T>;
}

const TIMEOUT_MS = 8_000;
const ENTITLEMENT_CACHE_MS = 30_000;
const MAX_CACHE = 500;

function withQuery(path: string, query?: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined && value !== '') params.set(key, value);
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

async function mapError(response: Response): Promise<never> {
  const body = (await response.json().catch(() => ({}))) as { message?: string | string[]; code?: string };
  const message = (Array.isArray(body.message) ? body.message[0] : body.message) || undefined;
  if (response.status === 404) throw new NotFoundException(message ?? 'Không tìm thấy.');
  if (response.status === 400) throw new BadRequestException(message ?? 'Dữ liệu không hợp lệ.');
  if (response.status === 401) throw new HttpException({ statusCode: 401, message: message ?? 'Phiên đăng nhập đã hết hạn.' }, 401);
  if (response.status === 403) {
    if (body.code === 'MODULE_NOT_ENTITLED') throw new CrmUnavailableError('Công ty chưa bật phân hệ Bán hàng (CRM).');
    throw new ForbiddenException(message ?? 'Bạn chưa được cấp quyền này ở Bán hàng.');
  }
  if (response.status === 409) throw new HttpException({ statusCode: 409, message: message ?? 'Dữ liệu vừa thay đổi.' }, 409);
  throw new CrmUnavailableError();
}

/**
 * Gọi Bán hàng qua HTTP (`CRM_API_URL`, mặc định http://localhost:3344/api/crm), cùng cách Workspace tra khách hàng: lời gọi nội bộ kèm
 * `x-service-token` + `x-tenant-id`; lời gọi của nhân viên kèm Bearer của chính người đó (không bao giờ service token) nên Bán hàng áp quyền thật.
 */
export class HttpConnectCrm implements ConnectCrmPort {
  private readonly cache = new Map<string, { value: boolean; expiresAt: number }>();

  constructor(
    private readonly crmApiUrl: string = process.env['CRM_API_URL'] ?? 'http://localhost:3344/api/crm',
    private readonly tenantDatabaseApiUrl: string = process.env['PLATFORM_TENANT_DATABASE_API_URL'] ?? process.env['PLATFORM_TENANT_DATABASE_URL'] ?? 'http://localhost:3333/api/platform/internal/v1/tenant-databases',
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
    private readonly now: () => number = Date.now,
  ) {}

  async enabled(tenantId: string): Promise<boolean> {
    const cached = this.cache.get(tenantId);
    if (cached && cached.expiresAt > this.now()) return cached.value;
    const token = process.env['INTERNAL_SERVICE_TOKEN'];
    if (!token) return false;
    let value = false;
    try {
      const response = await this.fetcher(`${this.tenantDatabaseApiUrl}/${encodeURIComponent(tenantId)}?moduleKey=crm`, { headers: { 'x-service-token': token }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
      if (response.ok) value = true;
      else if (response.status !== 403) return false;
    } catch {
      return false;
    }
    if (this.cache.size >= MAX_CACHE) this.cache.delete(this.cache.keys().next().value as string);
    this.cache.set(tenantId, { value, expiresAt: this.now() + ENTITLEMENT_CACHE_MS });
    return value;
  }

  async internal<T>(tenantId: string, path: string, query?: Record<string, string | undefined>): Promise<T> {
    const token = process.env['INTERNAL_SERVICE_TOKEN'];
    if (!token) throw new CrmUnavailableError('Chưa cấu hình kết nối tới Bán hàng (INTERNAL_SERVICE_TOKEN).');
    let response: Response;
    try {
      response = await this.fetcher(`${this.crmApiUrl}/v1/internal/connect/${withQuery(path, query)}`, {
        headers: { 'x-tenant-id': tenantId, 'x-service-token': token },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      throw new CrmUnavailableError();
    }
    if (!response.ok) return mapError(response);
    return (await response.json()) as T;
  }

  async staff<T>(forward: StaffForward, path: string, init: { readonly method?: 'GET' | 'PUT'; readonly body?: unknown; readonly query?: Record<string, string | undefined> } = {}): Promise<T> {
    const method = init.method ?? 'GET';
    const headers: Record<string, string> = { authorization: `Bearer ${forward.token}` };
    if (method !== 'GET') {
      // Bán hàng đòi CSRF (cookie `ep_csrf` = header `x-csrf-token`) cho request ghi: chuyển đúng mã của chính nhân viên.
      if (!forward.csrf) throw new ForbiddenException({ code: 'CSRF_INVALID', message: 'CSRF token không hợp lệ.' });
      headers['cookie'] = `ep_csrf=${forward.csrf}`;
      headers['x-csrf-token'] = forward.csrf;
      headers['content-type'] = 'application/json';
    }
    let response: Response;
    try {
      response = await this.fetcher(`${this.crmApiUrl}/v1/connect-panel/${withQuery(path, init.query)}`, {
        method,
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      throw new CrmUnavailableError();
    }
    if (!response.ok) return mapError(response);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
}
