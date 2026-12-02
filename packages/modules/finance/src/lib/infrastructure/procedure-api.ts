import type {
  ApplyProcedureActionRequest,
  CreateProcedureInstanceRequest,
  ProcedureDefinition,
  ProcedureInstanceProgress,
} from '@enterprise-platform/contracts-procedure-engine';
import type { FinanceProcedureUnpostCheck, FinanceStepCanActRequest, FinanceStepCanActResponse } from '@enterprise-platform/contracts-finance';
import { FinanceError } from '../domain/finance.error.js';

/**
 * Client gọi Procedure Engine qua API của nó (không đọc procedure_schema).
 * Lỗi mạng, tắt entitlement hoặc sai token đều quy về một lỗi "Procedure không khả dụng" có mã ổn định.
 */
export const PROCEDURE_UNAVAILABLE_CODE = 'FINANCE_PROCEDURE_UNAVAILABLE';

export const procedureUnavailable = (message = 'Procedure Engine đang không khả dụng; chuyển cấu hình sang duyệt trực tiếp hoặc thử lại sau.') =>
  new FinanceError(PROCEDURE_UNAVAILABLE_CODE, message, 409);

const baseUrl = () => (process.env.PROCEDURE_API_URL || 'http://localhost:3334/api/procedure').replace(/\/$/, '');

function serviceHeaders(tenantId: string): Record<string, string> {
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!token) throw procedureUnavailable('Chưa cấu hình INTERNAL_SERVICE_TOKEN.');
  return { 'x-tenant-id': tenantId, 'x-service-token': token };
}

async function call(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { redirect: 'error', ...init });
  } catch {
    throw procedureUnavailable();
  }
}

async function serviceGet(tenantId: string, path: string, timeoutMs: number): Promise<Response> {
  const response = await call(`${baseUrl()}${path}`, { headers: serviceHeaders(tenantId), signal: AbortSignal.timeout(timeoutMs) });
  if ([401, 403].includes(response.status) || response.status >= 500) throw procedureUnavailable();
  return response;
}

/** Thông điệp lỗi do Procedure trả về, để người dùng thấy lý do thật (ví dụ thiếu thuộc tính bắt buộc). */
async function errorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { message?: string | string[] };
    if (body.message) return (Array.isArray(body.message) ? body.message.join('; ') : body.message).slice(0, 2000);
  } catch {
    /* giữ thông điệp mặc định */
  }
  return fallback;
}

/** true khi Procedure trả lời và entitlement của tenant còn hiệu lực. */
export async function isProcedureReachable(tenantId: string): Promise<boolean> {
  try {
    return (await serviceGet(tenantId, '/v1/internal/status', 3000)).ok;
  } catch {
    return false;
  }
}

export async function fetchPublishedProcedureDefinition(tenantId: string, definitionId: string): Promise<ProcedureDefinition> {
  const response = await serviceGet(tenantId, `/v1/internal/definitions/${encodeURIComponent(definitionId)}`, 8000);
  if (response.status === 404) throw new FinanceError('FINANCE_PROCEDURE_NOT_PUBLISHED', 'Quy trình chưa có phiên bản công bố.', 409);
  if (!response.ok) throw procedureUnavailable();
  const definition = (await response.json()) as ProcedureDefinition;
  if (!definition?.id || !Array.isArray(definition.steps)) throw new FinanceError('FINANCE_PROCEDURE_NOT_PUBLISHED', 'Quy trình chưa có phiên bản công bố.', 409);
  return definition;
}

/** Tiến độ một hồ sơ; null khi hồ sơ không tồn tại. */
export async function fetchProcedureProgress(tenantId: string, instanceId: string, actorUserId?: string): Promise<ProcedureInstanceProgress | null> {
  const query = actorUserId ? `?actorUserId=${encodeURIComponent(actorUserId)}` : '';
  const response = await serviceGet(tenantId, `/v1/internal/instances/${encodeURIComponent(instanceId)}/progress${query}`, 8000);
  if (response.status === 404) return null;
  if (!response.ok) throw procedureUnavailable();
  return (await response.json()) as ProcedureInstanceProgress;
}

export interface StartedInstance {
  id: string;
  code?: string;
  currentStepName?: string;
  currentAssigneeName?: string;
  warnings?: string[];
}

/** Tạo hồ sơ quy trình; idempotencyKey bảo đảm gọi lại sau lỗi mạng không sinh hồ sơ thứ hai. */
export async function startProcedureInstance(tenantId: string, body: CreateProcedureInstanceRequest): Promise<StartedInstance> {
  const response = await call(`${baseUrl()}/v1/internal/instances`, {
    method: 'POST',
    headers: { ...serviceHeaders(tenantId), 'content-type': 'application/json' },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    if ([401, 403].includes(response.status) || response.status >= 500) throw procedureUnavailable(await errorMessage(response, 'Procedure không khởi tạo được hồ sơ.'));
    throw new FinanceError('FINANCE_PROCEDURE_REJECTED', await errorMessage(response, `Procedure trả mã ${response.status}`), 422);
  }
  const instance = (await response.json()) as StartedInstance;
  if (!instance?.id) throw procedureUnavailable('Procedure không trả mã hồ sơ.');
  return instance;
}

export interface ForwardedSession {
  cookie?: string;
  authorization?: string;
  csrf?: string;
}

function userHeaders(session: ForwardedSession): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (session.cookie) headers['cookie'] = session.cookie;
  if (session.authorization) headers['authorization'] = session.authorization;
  if (session.csrf) headers['x-csrf-token'] = session.csrf;
  return headers;
}

/** Các quy trình đã công bố của tenant, theo quyền của chính người đang cấu hình. */
export async function listPublishedProcedures(session: ForwardedSession, tenantId: string): Promise<{ id: string; code: string; name: string }[]> {
  const response = await call(`${baseUrl()}/v1/workspace`, { headers: userHeaders(session), signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new FinanceError('FINANCE_PROCEDURE_FORBIDDEN', 'Cần quyền truy cập Procedure để chọn quy trình.', 403);
  const workspace = (await response.json()) as { tenantId?: string; definitions?: { id: string; code: string; name: string; status: string }[] };
  if (workspace.tenantId !== tenantId || !Array.isArray(workspace.definitions)) throw new FinanceError('FINANCE_PROCEDURE_FORBIDDEN', 'Quy trình không khớp tenant.', 403);
  return workspace.definitions.filter((definition) => definition.status === 'published').map(({ id, code, name }) => ({ id, code, name }));
}

/**
 * Thao tác trên hồ sơ bằng phiên của chính người dùng: chỉ Procedure quyết định người này có được duyệt bước hiện tại hay không.
 */
export async function applyProcedureAction(session: ForwardedSession, instanceId: string, body: ApplyProcedureActionRequest): Promise<void> {
  const response = await call(`${baseUrl()}/v1/instances/${encodeURIComponent(instanceId)}/actions`, {
    method: 'POST',
    headers: userHeaders(session),
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const message = await errorMessage(response, `Procedure trả mã ${response.status}`);
    throw new FinanceError('FINANCE_PROCEDURE_ACTION_FAILED', message, response.status === 403 ? 403 : response.status === 404 ? 404 : response.status === 409 ? 409 : 422);
  }
}

/** Lỗi khi không hỏi được Procedure ai được thao tác ở bước Tài chính: từ chối thao tác (fail closed). */
export const FINANCE_STEP_UNVERIFIED_CODE = 'FINANCE_STEP_UNVERIFIED';
export const stepUnverified = () =>
  new FinanceError(FINANCE_STEP_UNVERIFIED_CODE, 'Không xác minh được quyền ở bước quy trình, thử lại sau.', 409);

/**
 * Người dùng có đang được thao tác ở bước Tài chính của hồ sơ không, theo chính logic phân công của Procedure (chức danh, đơn vị,
 * leo thang, uỷ quyền) tại thời điểm hỏi. Mọi lỗi (mạng, token, 5xx, phản hồi lạ) đều ném `stepUnverified`: không xác minh được
 * thì không cho ghi sổ hay trả hồ sơ.
 */
export async function procedureStepCanAct(
  tenantId: string,
  instanceId: string,
  stepInstanceId: string,
  body: FinanceStepCanActRequest,
): Promise<FinanceStepCanActResponse> {
  let response: Response;
  try {
    response = await fetch(
      `${baseUrl()}/v1/internal/instances/${encodeURIComponent(instanceId)}/steps/${encodeURIComponent(stepInstanceId)}/can-act`,
      {
        method: 'POST',
        redirect: 'error',
        headers: { ...serviceHeaders(tenantId), 'content-type': 'application/json' },
        signal: AbortSignal.timeout(6000),
        body: JSON.stringify(body),
      },
    );
  } catch {
    throw stepUnverified();
  }
  if (response.status === 404) return { allowed: false, reason: 'Hồ sơ hoặc bước quy trình không còn tồn tại.' };
  if (!response.ok) throw stepUnverified();
  try {
    const result = (await response.json()) as FinanceStepCanActResponse;
    if (typeof result?.allowed !== 'boolean') throw stepUnverified();
    return result;
  } catch {
    throw stepUnverified();
  }
}

/**
 * Hỏi Procedure TRƯỚC khi huỷ ghi sổ: hồ sơ có mở lại được về bước Tài chính này không (chỉ đọc). Fail closed: không hỏi được
 * (mạng, token, 5xx, phản hồi lạ) thì không cho huỷ ghi sổ, để Tài chính không đảo tiền mà hồ sơ vẫn đứng ở "đã xong".
 */
export async function procedureStepUnpostCheck(
  tenantId: string,
  instanceId: string,
  stepInstanceId: string,
  activation: number,
): Promise<FinanceProcedureUnpostCheck> {
  let response: Response;
  try {
    response = await fetch(
      `${baseUrl()}/v1/internal/instances/${encodeURIComponent(instanceId)}/steps/${encodeURIComponent(stepInstanceId)}/unpost-check?activation=${encodeURIComponent(String(activation))}`,
      { redirect: 'error', headers: serviceHeaders(tenantId), signal: AbortSignal.timeout(6000) },
    );
  } catch {
    throw procedureUnavailable('Không hỏi được Procedure có mở lại hồ sơ được không; thử lại sau.');
  }
  if (response.status === 404) return { allowed: false, reason: 'Hồ sơ hoặc bước quy trình không còn tồn tại.' };
  if (!response.ok) throw procedureUnavailable('Không hỏi được Procedure có mở lại hồ sơ được không; thử lại sau.');
  try {
    const result = (await response.json()) as FinanceProcedureUnpostCheck;
    if (typeof result?.allowed !== 'boolean') throw new Error('shape');
    return result;
  } catch {
    throw procedureUnavailable('Procedure trả lời không hợp lệ; thử lại sau.');
  }
}
