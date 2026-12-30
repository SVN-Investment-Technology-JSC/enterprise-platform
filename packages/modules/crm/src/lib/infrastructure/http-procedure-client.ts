import type { ProcedureDefinitionOption } from '@enterprise-platform/contracts-crm';
import type {
  ProcedureDecisionOptions,
  ProcedureDecisionOptionsRequest,
  ProcedureDecisionRequest,
  ProcedureDecisionResult,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ManagedDefinitionRequest, ProcedureStepOverview } from '../application/approval-flow.port.js';
import type { ProcedureDecisionClient } from '../application/procedure-approval.port.js';
import type {
  ForwardedSession,
  ProcedureActionableReader,
  ProcedureClient,
  ProcedureStepAssignee,
  StartProcedureInstance,
} from '../application/quote-store.port.js';
import { CrmConflictError, CrmError, CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import type { CrmSourceSummary } from '../domain/procedure-source-summary.js';

/** Số hồ sơ tối đa mỗi lần hỏi Quy trình (đối soát, hồ sơ người dùng xử lý được). */
export const PROCEDURE_BATCH_MAX = 100;

export const PROCEDURE_UNAVAILABLE = 'PROCEDURE_UNAVAILABLE';
export const PROCEDURE_REJECTED = 'PROCEDURE_REJECTED';

/** Trạng thái một hồ sơ khi đối soát. */
export interface ProcedureInstanceState {
  readonly instanceId: string;
  readonly instanceCode: string | null;
  /** `running`, `completed`, `rejected`, `cancelled`, `reversed`. */
  readonly status: string;
  readonly lastActorId: string | null;
  /** Bước đang xử lý và người xử lý (hồ sơ đang chạy). */
  readonly currentStepName?: string | null;
  readonly currentAssigneeName?: string | null;
  readonly currentAssignees?: readonly ProcedureStepAssignee[];
}

function stepAssignees(raw: readonly unknown[]): ProcedureStepAssignee[] {
  return raw.flatMap((item) => {
    const { subjectType, subjectId, label } = (item ?? {}) as Record<string, unknown>;
    if (typeof subjectType !== 'string' || typeof subjectId !== 'string') return [];
    return [{ subjectType, subjectId, label: typeof label === 'string' ? label : null }];
  });
}

export const procedureUnavailable = (message = 'Quy trình đang không khả dụng. Vui lòng thử lại sau.') =>
  new CrmError(PROCEDURE_UNAVAILABLE, message, 503);

/** Thông điệp lỗi Quy trình trả về, để người dùng thấy lý do thật. */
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
 * Client Quy trình qua API (mẫu `finance/.../procedure-api.ts`): route nội bộ
 * dùng `x-service-token`, `x-tenant-id`; danh sách quy trình để chọn dùng phiên
 * của chính người cấu hình. Không đọc `procedure_schema`.
 */
export class HttpProcedureClient implements ProcedureClient, ProcedureActionableReader, ProcedureDecisionClient {
  constructor(
    private readonly baseUrl: string = process.env['PROCEDURE_API_URL'] ?? 'http://localhost:3334/api/procedure',
    private readonly token: () => string | undefined = () => process.env['INTERNAL_SERVICE_TOKEN'],
  ) {}

  private url(path: string): string {
    return `${this.baseUrl.replace(/\/$/, '')}${path}`;
  }

  private serviceHeaders(tenantId: string): Record<string, string> {
    const token = this.token();
    if (!token) throw procedureUnavailable('Chưa cấu hình INTERNAL_SERVICE_TOKEN.');
    return { 'x-tenant-id': tenantId, 'x-service-token': token };
  }

  private async call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { redirect: 'error', ...init });
    } catch {
      throw procedureUnavailable();
    }
  }

  async startInstance(tenantId: string, request: StartProcedureInstance): Promise<{ id: string; code: string | null }> {
    const response = await this.call(this.url('/v1/internal/instances'), {
      method: 'POST',
      headers: { ...this.serviceHeaders(tenantId), 'content-type': 'application/json' },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      const message = await errorMessage(response, `Quy trình trả mã ${response.status}.`);
      if ([401, 403, 408, 429].includes(response.status) || response.status >= 500) throw procedureUnavailable(message);
      throw new CrmError(PROCEDURE_REJECTED, message, 422);
    }
    const body = (await response.json().catch(() => ({}))) as { id?: unknown; code?: unknown };
    if (typeof body.id !== 'string' || !body.id) throw procedureUnavailable('Quy trình không trả mã hồ sơ.');
    return { id: body.id, code: typeof body.code === 'string' ? body.code : null };
  }

  /**
   * Đối soát hàng loạt (tối đa 100 hồ sơ): trạng thái và người làm gần nhất, qua
   * `POST /v1/internal/instances/status` (T3-20). Hồ sơ không còn thì vắng.
   */
  async instanceStatuses(tenantId: string, ids: readonly string[]): Promise<ProcedureInstanceState[]> {
    if (!ids.length) return [];
    const response = await this.call(this.url('/v1/internal/instances/status'), {
      method: 'POST',
      headers: { ...this.serviceHeaders(tenantId), 'content-type': 'application/json' },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ ids: ids.slice(0, 100) }),
    });
    if (!response.ok) throw procedureUnavailable(await errorMessage(response, `Quy trình trả mã ${response.status}.`));
    const body = (await response.json().catch(() => null)) as unknown;
    if (!Array.isArray(body)) throw procedureUnavailable('Quy trình trả dữ liệu đối soát không hợp lệ.');
    return body
      .map(
        (entry: {
          instanceId?: unknown;
          instanceCode?: unknown;
          status?: unknown;
          lastActorId?: unknown;
          currentStepName?: unknown;
          currentAssigneeName?: unknown;
          currentAssignees?: unknown;
        }) => ({
          instanceId: typeof entry?.instanceId === 'string' ? entry.instanceId : '',
          instanceCode: typeof entry?.instanceCode === 'string' ? entry.instanceCode : null,
          status: typeof entry?.status === 'string' ? entry.status : '',
          lastActorId: typeof entry?.lastActorId === 'string' ? entry.lastActorId : null,
          currentStepName: typeof entry?.currentStepName === 'string' ? entry.currentStepName : null,
          currentAssigneeName: typeof entry?.currentAssigneeName === 'string' ? entry.currentAssigneeName : null,
          ...(Array.isArray(entry?.currentAssignees) ? { currentAssignees: stepAssignees(entry.currentAssignees) } : {}),
        }),
      )
      .filter((entry) => entry.instanceId && entry.status);
  }

  /**
   * Bổ sung thông tin nguồn cho hồ sơ đã tạo (plan mục 17.1, 17.2). 2xx: đã nhận; 400, 404, 405 (route chưa có, dữ
   * liệu sai, hồ sơ không còn): không hỏi lại; còn lại ném 503.
   */
  async updateSourceSummary(tenantId: string, instanceId: string, summary: CrmSourceSummary): Promise<boolean> {
    const response = await this.call(this.url(`/v1/internal/instances/${encodeURIComponent(instanceId)}/source-summary`), {
      method: 'PUT',
      headers: { ...this.serviceHeaders(tenantId), 'content-type': 'application/json' },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ sourceSummary: summary }),
    });
    if (response.ok) return true;
    if ([400, 404, 405, 422].includes(response.status)) return false;
    throw procedureUnavailable(await errorMessage(response, `Quy trình trả mã ${response.status}.`));
  }

  /**
   * Huỷ hồ sơ đang chạy khi chứng từ gốc bị xoá (`POST /v1/internal/instances/:id/cancel`). `cancelled`: đã huỷ (kể cả
   * gọi lại); `missing`: Quy trình không còn hồ sơ (coi như xong); `finished`: hồ sơ đã kết thúc khác (đã duyệt, từ
   * chối) nên không huỷ được. Lỗi hạ tầng ném 503.
   */
  async cancelInstance(
    tenantId: string,
    instanceId: string,
    input: { readonly reason: string; readonly actorUserId?: string; readonly actorName?: string },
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
    throw procedureUnavailable(await errorMessage(response, `Quy trình trả mã ${response.status}.`));
  }

  /** Dựng và công bố định nghĩa của một luồng duyệt (`POST /v1/internal/managed-definitions`). */
  async createManagedDefinition(tenantId: string, request: ManagedDefinitionRequest): Promise<{ id: string; code: string; name: string }> {
    const response = await this.call(this.url('/v1/internal/managed-definitions'), {
      method: 'POST',
      headers: { ...this.serviceHeaders(tenantId), 'content-type': 'application/json' },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      const message = await errorMessage(response, `Quy trình trả mã ${response.status}.`);
      if ([401, 403, 408, 429].includes(response.status) || response.status >= 500) throw procedureUnavailable(message);
      throw new CrmError(PROCEDURE_REJECTED, message, 422);
    }
    const body = (await response.json().catch(() => ({}))) as { id?: unknown; code?: unknown; name?: unknown };
    if (typeof body.id !== 'string' || !body.id) throw procedureUnavailable('Quy trình không trả mã định nghĩa.');
    return { id: body.id, code: typeof body.code === 'string' ? body.code : '', name: typeof body.name === 'string' ? body.name : '' };
  }

  /** Các bước của hồ sơ (`GET /v1/internal/instances/:id/step-overview`); 404 là `undefined`. Lỗi hạ tầng ném 503. */
  async stepOverview(tenantId: string, instanceId: string): Promise<ProcedureStepOverview | undefined> {
    const response = await this.call(this.url(`/v1/internal/instances/${encodeURIComponent(instanceId)}/step-overview`), {
      headers: this.serviceHeaders(tenantId),
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404) return undefined;
    if (!response.ok) throw procedureUnavailable(await errorMessage(response, `Quy trình trả mã ${response.status}.`));
    const body = (await response.json().catch(() => null)) as ProcedureStepOverview | null;
    if (!body || !Array.isArray(body.steps)) throw procedureUnavailable('Quy trình trả dữ liệu tiến trình không hợp lệ.');
    return body;
  }

  /**
   * Trong các hồ sơ `ids` (tối đa 100), những hồ sơ người dùng đang được giao xử lý (duyệt, từ chối, trả lại), qua
   * `POST /v1/internal/instances/actionable`.
   */
  async actionableInstanceIds(tenantId: string, actorUserId: string, ids: readonly string[]): Promise<string[]> {
    if (!ids.length || !actorUserId) return [];
    const response = await this.call(this.url('/v1/internal/instances/actionable'), {
      method: 'POST',
      headers: { ...this.serviceHeaders(tenantId), 'content-type': 'application/json' },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ actorUserId, ids: ids.slice(0, PROCEDURE_BATCH_MAX) }),
    });
    if (!response.ok) throw procedureUnavailable(await errorMessage(response, `Quy trình trả mã ${response.status}.`));
    const body = (await response.json().catch(() => null)) as { instanceIds?: unknown } | null;
    return Array.isArray(body?.instanceIds) ? body.instanceIds.filter((id): id is string => typeof id === 'string') : [];
  }

  /** Người này duyệt / từ chối được gì ở hồ sơ (`POST /v1/internal/instances/:id/decision-options`). */
  async decisionOptions(tenantId: string, instanceId: string, request: ProcedureDecisionOptionsRequest): Promise<ProcedureDecisionOptions> {
    const body = await this.decisionCall<ProcedureDecisionOptions>(tenantId, instanceId, 'decision-options', request);
    if (typeof body?.canApprove !== 'boolean' || typeof body.canReject !== 'boolean') {
      throw procedureUnavailable('Quy trình trả dữ liệu duyệt không hợp lệ.');
    }
    return body;
  }

  /** Duyệt / từ chối thay mặt người đang đăng nhập (`POST /v1/internal/instances/:id/decision`). */
  async decide(tenantId: string, instanceId: string, request: ProcedureDecisionRequest): Promise<ProcedureDecisionResult> {
    const body = await this.decisionCall<ProcedureDecisionResult>(tenantId, instanceId, 'decision', request);
    if (typeof body?.status !== 'string') throw procedureUnavailable('Quy trình trả dữ liệu duyệt không hợp lệ.');
    return body;
  }

  /** Lỗi nghiệp vụ của Quy trình (400, 403, 404, 409) giữ nguyên mã và câu để người dùng thấy lý do thật. */
  private async decisionCall<T>(tenantId: string, instanceId: string, route: string, request: object): Promise<T | null> {
    const response = await this.call(this.url(`/v1/internal/instances/${encodeURIComponent(instanceId)}/${route}`), {
      method: 'POST',
      headers: { ...this.serviceHeaders(tenantId), 'content-type': 'application/json' },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify(request),
    });
    if (response.ok) return (await response.json().catch(() => null)) as T | null;
    const message = await errorMessage(response, `Quy trình trả mã ${response.status}.`);
    if (response.status === 400 || response.status === 422) throw new CrmValidationError(PROCEDURE_REJECTED, message);
    if (response.status === 403) throw new CrmForbiddenError(message);
    if (response.status === 404) throw new CrmNotFoundError(message);
    if (response.status === 409) throw new CrmConflictError('PROCEDURE_CONFLICT', message);
    throw procedureUnavailable(message);
  }

  async publishedDefinition(tenantId: string, definitionId: string): Promise<ProcedureDefinitionOption> {
    const response = await this.call(this.url(`/v1/internal/definitions/${encodeURIComponent(definitionId)}`), {
      headers: this.serviceHeaders(tenantId),
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404 || response.status === 400) {
      throw new CrmConflictError('PROCEDURE_NOT_PUBLISHED', 'Quy trình không tồn tại hoặc chưa có phiên bản công bố.');
    }
    if (!response.ok) throw procedureUnavailable();
    const body = (await response.json().catch(() => ({}))) as { id?: unknown; code?: unknown; name?: unknown; managedBy?: unknown };
    if (typeof body.id !== 'string') {
      throw new CrmConflictError('PROCEDURE_NOT_PUBLISHED', 'Quy trình không tồn tại hoặc chưa có phiên bản công bố.');
    }
    // Định nghĩa do luồng duyệt của Kinh doanh sinh ra: do luồng quản lý, không gắn tay làm cách duyệt.
    if (body.managedBy) {
      throw new CrmConflictError(
        'PROCEDURE_MANAGED',
        'Quy trình này do mục Phê duyệt → Quy trình duyệt quản lý; hãy cấu hình luồng ở đó.',
      );
    }
    return { id: body.id, code: typeof body.code === 'string' ? body.code : '', name: typeof body.name === 'string' ? body.name : '' };
  }

  async listPublished(session: ForwardedSession, tenantId: string): Promise<ProcedureDefinitionOption[]> {
    const headers: Record<string, string> = {};
    if (session.cookie) headers['cookie'] = session.cookie;
    if (session.authorization) headers['authorization'] = session.authorization;
    const response = await this.call(this.url('/v1/workspace'), { headers, signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new CrmForbiddenError('Cần quyền truy cập Quy trình để chọn quy trình duyệt.');
    const workspace = (await response.json().catch(() => ({}))) as {
      tenantId?: string;
      definitions?: { id: string; code: string; name: string; status: string }[];
    };
    if (workspace.tenantId !== tenantId || !Array.isArray(workspace.definitions)) {
      throw new CrmForbiddenError('Danh sách quy trình không khớp công ty đang đăng nhập.');
    }
    return workspace.definitions
      .filter((definition) => definition.status === 'published')
      .map(({ id, code, name }) => ({ id, code, name }));
  }
}
