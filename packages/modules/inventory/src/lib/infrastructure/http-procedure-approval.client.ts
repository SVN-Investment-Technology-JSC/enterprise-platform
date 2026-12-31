import type { ApprovalProcedureOption } from '@enterprise-platform/contracts-inventory';
import type {
  ProcedureApprovalPort,
  ProcedureApprovalSession,
  ProcedureApprovalStatus,
  StartProcedureApproval,
} from '../application/procedure-approval.port.js';
import { InventoryError } from '../domain/inventory.error.js';

const BATCH_MAX = 100;

const unavailable = (message = 'Quy trình đang không khả dụng. Vui lòng thử lại sau.') =>
  new InventoryError('PROCEDURE_UNAVAILABLE', message, 503);

async function errorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { message?: string | string[] };
    if (body.message) return (Array.isArray(body.message) ? body.message.join('; ') : body.message).slice(0, 2000);
  } catch {
    /* giữ thông điệp mặc định */
  }
  return fallback;
}

/**
 * Client Quy trình của Kho cho việc duyệt (mẫu `crm/.../http-procedure-client.ts`): route nội bộ dùng `x-service-token`,
 * `x-tenant-id`; danh sách quy trình để chọn dùng phiên của chính người cấu hình. Không đọc `procedure_schema`.
 */
export class HttpProcedureApprovalClient implements ProcedureApprovalPort {
  constructor(
    private readonly baseUrl: string = process.env['PROCEDURE_API_URL'] ?? 'http://localhost:3334/api/procedure',
    private readonly token: () => string | undefined = () => process.env['INTERNAL_SERVICE_TOKEN'],
  ) {}

  private url(path: string): string {
    return `${this.baseUrl.replace(/\/$/, '')}${path}`;
  }

  private serviceHeaders(tenantId: string): Record<string, string> {
    const token = this.token();
    if (!token) throw unavailable('Chưa cấu hình INTERNAL_SERVICE_TOKEN để làm việc với Quy trình.');
    return { 'x-tenant-id': tenantId, 'x-service-token': token };
  }

  private async call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { redirect: 'error', ...init });
    } catch {
      throw unavailable();
    }
  }

  async start(tenantId: string, request: StartProcedureApproval): Promise<{ id: string; code: string | null }> {
    const response = await this.call(this.url('/v1/internal/instances'), {
      method: 'POST',
      headers: { ...this.serviceHeaders(tenantId), 'content-type': 'application/json' },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ ...request, autoCompleteInitiatorStep: true }),
    });
    if (!response.ok) {
      const message = await errorMessage(response, `Quy trình trả mã ${response.status}.`);
      if ([401, 403, 408, 429].includes(response.status) || response.status >= 500) throw unavailable(message);
      throw new InventoryError('PROCEDURE_REJECTED', message, 422);
    }
    const body = (await response.json().catch(() => ({}))) as { id?: unknown; code?: unknown };
    if (typeof body.id !== 'string' || !body.id) throw unavailable('Quy trình không trả mã hồ sơ.');
    return { id: body.id, code: typeof body.code === 'string' ? body.code : null };
  }

  async statuses(tenantId: string, ids: readonly string[]): Promise<ProcedureApprovalStatus[]> {
    if (!ids.length) return [];
    const result: ProcedureApprovalStatus[] = [];
    for (let start = 0; start < ids.length; start += BATCH_MAX) {
      const response = await this.call(this.url('/v1/internal/instances/status'), {
        method: 'POST',
        headers: { ...this.serviceHeaders(tenantId), 'content-type': 'application/json' },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ ids: ids.slice(start, start + BATCH_MAX) }),
      });
      if (!response.ok) throw unavailable(await errorMessage(response, `Quy trình trả mã ${response.status}.`));
      const body = (await response.json().catch(() => null)) as unknown;
      if (!Array.isArray(body)) throw unavailable('Quy trình trả dữ liệu đối soát không hợp lệ.');
      for (const entry of body as Record<string, unknown>[]) {
        if (typeof entry?.['instanceId'] !== 'string' || typeof entry['status'] !== 'string') continue;
        result.push({
          instanceId: entry['instanceId'],
          instanceCode: typeof entry['instanceCode'] === 'string' ? entry['instanceCode'] : null,
          status: entry['status'],
          currentStepName: typeof entry['currentStepName'] === 'string' ? entry['currentStepName'] : null,
          currentAssigneeName: typeof entry['currentAssigneeName'] === 'string' ? entry['currentAssigneeName'] : null,
        });
      }
    }
    return result;
  }

  async actionable(tenantId: string, actorUserId: string, ids: readonly string[]): Promise<string[]> {
    if (!ids.length || !actorUserId) return [];
    const found: string[] = [];
    for (let start = 0; start < ids.length; start += BATCH_MAX) {
      const response = await this.call(this.url('/v1/internal/instances/actionable'), {
        method: 'POST',
        headers: { ...this.serviceHeaders(tenantId), 'content-type': 'application/json' },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ actorUserId, ids: ids.slice(start, start + BATCH_MAX) }),
      });
      if (!response.ok) throw unavailable(await errorMessage(response, `Quy trình trả mã ${response.status}.`));
      const body = (await response.json().catch(() => null)) as { instanceIds?: unknown } | null;
      if (Array.isArray(body?.instanceIds)) found.push(...body.instanceIds.filter((id): id is string => typeof id === 'string'));
    }
    return found;
  }

  async cancel(
    tenantId: string,
    instanceId: string,
    input: { readonly reason: string; readonly actorUserId?: string },
  ): Promise<'cancelled' | 'missing' | 'finished'> {
    const response = await this.call(this.url(`/v1/internal/instances/${encodeURIComponent(instanceId)}/cancel`), {
      method: 'POST',
      headers: { ...this.serviceHeaders(tenantId), 'content-type': 'application/json' },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify(input),
    });
    if (response.ok) return 'cancelled';
    if (response.status === 404) return 'missing';
    if (response.status === 409) return 'finished';
    throw unavailable(await errorMessage(response, `Quy trình trả mã ${response.status}.`));
  }

  async publishedDefinition(tenantId: string, definitionId: string): Promise<ApprovalProcedureOption | null> {
    const response = await this.call(this.url(`/v1/internal/definitions/${encodeURIComponent(definitionId)}`), {
      headers: this.serviceHeaders(tenantId),
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404 || response.status === 400) return null;
    if (!response.ok) throw unavailable();
    const body = (await response.json().catch(() => ({}))) as { id?: unknown; code?: unknown; name?: unknown };
    if (typeof body.id !== 'string') return null;
    return { id: body.id, code: typeof body.code === 'string' ? body.code : '', name: typeof body.name === 'string' ? body.name : '' };
  }

  async listPublished(tenantId: string, session: ProcedureApprovalSession): Promise<ApprovalProcedureOption[]> {
    const headers: Record<string, string> = {};
    if (session.cookie) headers['cookie'] = session.cookie;
    if (session.authorization) headers['authorization'] = session.authorization;
    const response = await this.call(this.url('/v1/workspace'), { headers, signal: AbortSignal.timeout(8000) });
    if (!response.ok) {
      throw new InventoryError('PROCEDURE_FORBIDDEN', 'Cần quyền truy cập Quy trình để chọn quy trình duyệt.', 403);
    }
    const workspace = (await response.json().catch(() => ({}))) as {
      tenantId?: string;
      definitions?: { id: string; code: string; name: string; status: string }[];
    };
    if (workspace.tenantId !== tenantId || !Array.isArray(workspace.definitions)) {
      throw new InventoryError('PROCEDURE_FORBIDDEN', 'Danh sách quy trình không khớp công ty đang đăng nhập.', 403);
    }
    return workspace.definitions
      .filter((definition) => definition.status === 'published')
      .map(({ id, code, name }) => ({ id, code, name }));
  }
}
