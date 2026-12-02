import { ConflictException } from '@nestjs/common';
import {
  buildFlowIndex,
  effectiveApprovalMode,
  firstFlowStepId,
  PROCEDURE_MULTI_APPROVER_ROLES,
  procedureApproverCounts,
  type ProcedureDefinition,
  type ProcedureInstanceProgress,
  type ProcedureInstanceStatusEntry,
} from '@enterprise-platform/contracts-procedure-engine';
import { procedureFetch } from './hrm-procedure-fetch.js';

export const PROCEDURE_UNAVAILABLE_CODE = 'PROCEDURE_UNAVAILABLE';

/** 409 mã PROCEDURE_UNAVAILABLE: Procedure Engine tắt entitlement hoặc không trả lời. */
export function procedureUnavailable(
  message = 'Procedure Engine đang không khả dụng; chuyển cấu hình sang duyệt trực tiếp hoặc thử lại sau',
) {
  return new ConflictException({
    code: PROCEDURE_UNAVAILABLE_CODE,
    message,
  });
}

function baseUrl() {
  return (
    process.env.PROCEDURE_API_URL || 'http://localhost:3334/api/procedure'
  ).replace(/\/$/, '');
}

function serviceHeaders(tenantId: string): Record<string, string> {
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!token) throw procedureUnavailable('Chưa cấu hình INTERNAL_SERVICE_TOKEN');
  return { 'x-tenant-id': tenantId, 'x-service-token': token };
}

async function internalGet(
  tenantId: string,
  path: string,
  timeoutMs: number,
): Promise<Response> {
  const headers = serviceHeaders(tenantId);
  let response: Response;
  try {
    response = await procedureFetch(`${baseUrl()}${path}`, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw procedureUnavailable();
  }
  // 401/403 (tắt entitlement hoặc sai token), 5xx: Procedure không phục vụ được.
  if ([401, 403].includes(response.status) || response.status >= 500)
    throw procedureUnavailable();
  return response;
}

/** Đọc định nghĩa đã công bố qua API nội bộ của Procedure (không đọc DB của Procedure). */
export async function fetchPublishedProcedureDefinition(
  tenantId: string,
  definitionId: string,
): Promise<ProcedureDefinition> {
  const response = await internalGet(
    tenantId,
    `/v1/internal/definitions/${encodeURIComponent(definitionId)}`,
    8000,
  );
  if (response.status === 404)
    throw new ConflictException('Quy trình chưa có phiên bản công bố');
  if (!response.ok) throw procedureUnavailable();
  const definition = (await response.json()) as ProcedureDefinition;
  if (!definition?.id || !Array.isArray(definition.steps))
    throw new ConflictException('Quy trình chưa có phiên bản công bố');
  return definition;
}

/** Tiến độ một hồ sơ qua API nội bộ của Procedure; null khi hồ sơ không tồn tại. */
export async function fetchProcedureProgress(
  tenantId: string,
  instanceId: string,
  actorUserId?: string,
): Promise<ProcedureInstanceProgress | null> {
  const query = actorUserId
    ? `?actorUserId=${encodeURIComponent(actorUserId)}`
    : '';
  const response = await internalGet(
    tenantId,
    `/v1/internal/instances/${encodeURIComponent(instanceId)}/progress${query}`,
    8000,
  );
  if (response.status === 404) return null;
  if (!response.ok) throw procedureUnavailable();
  return (await response.json()) as ProcedureInstanceProgress;
}

/** Đối soát hàng loạt (tối đa 100 hồ sơ mỗi lần gọi): trạng thái và bước hiện tại. */
export async function fetchProcedureStatuses(
  tenantId: string,
  instanceIds: readonly string[],
): Promise<ProcedureInstanceStatusEntry[]> {
  if (!instanceIds.length) return [];
  const headers = serviceHeaders(tenantId);
  let response: Response;
  try {
    response = await procedureFetch(`${baseUrl()}/v1/internal/instances/status`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ ids: instanceIds.slice(0, 100) }),
    });
  } catch {
    throw procedureUnavailable();
  }
  if (!response.ok) throw procedureUnavailable();
  const body = (await response.json()) as ProcedureInstanceStatusEntry[];
  return Array.isArray(body) ? body : [];
}

/**
 * Trong các hồ sơ `instanceIds` (tối đa 100 mỗi lần), những hồ sơ mà người dùng này đang được Procedure giao xử lý
 * (duyệt / hoàn thành / từ chối / trả lại). Procedure là nơi duy nhất quyết định người duyệt, kể cả quản lý trực tiếp
 * lẫn người dự phòng, nên HRM hỏi lại thay vì tự suy ra từ sơ đồ tổ chức.
 */
export async function fetchActionableProcedureInstanceIds(
  tenantId: string,
  actorUserId: string,
  instanceIds: readonly string[],
): Promise<string[]> {
  if (!instanceIds.length || !actorUserId) return [];
  const headers = serviceHeaders(tenantId);
  let response: Response;
  try {
    response = await procedureFetch(`${baseUrl()}/v1/internal/instances/actionable`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ actorUserId, ids: instanceIds.slice(0, 100) }),
    });
  } catch {
    throw procedureUnavailable();
  }
  if (!response.ok) throw procedureUnavailable();
  const body = (await response.json()) as { instanceIds?: unknown };
  return Array.isArray(body?.instanceIds) ? body.instanceIds.filter((id): id is string => typeof id === 'string') : [];
}

/**
 * Trong các hồ sơ `instanceIds` (tối đa 100 mỗi lần), những hồ sơ mà người dùng này tham gia ở bất kỳ vai nào
 * (người khởi tạo, được giao ở bước đã qua / đang chờ / sắp tới, được uỷ quyền). Dùng để mở luồng trao đổi của đơn.
 */
export async function fetchParticipatingProcedureInstanceIds(
  tenantId: string,
  actorUserId: string,
  instanceIds: readonly string[],
): Promise<string[]> {
  if (!instanceIds.length || !actorUserId) return [];
  const headers = serviceHeaders(tenantId);
  let response: Response;
  try {
    response = await procedureFetch(`${baseUrl()}/v1/internal/instances/participating`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ actorUserId, ids: instanceIds.slice(0, 100) }),
    });
  } catch {
    throw procedureUnavailable();
  }
  if (!response.ok) throw procedureUnavailable();
  const body = (await response.json()) as { instanceIds?: unknown };
  return Array.isArray(body?.instanceIds) ? body.instanceIds.filter((id): id is string => typeof id === 'string') : [];
}

/** true khi Procedure trả lời và entitlement của tenant còn hiệu lực (guard của Procedure kiểm tra). */
export async function isProcedureReachable(tenantId: string): Promise<boolean> {
  try {
    const response = await internalGet(tenantId, '/v1/internal/status', 3000);
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Cảnh báo cấu hình khi gán quy trình cho loại đơn (không chặn lưu).
 *
 * HRM tự hoàn thành bước S của người nộp khi gửi đơn (FIX-E-01); việc này chỉ
 * xảy ra khi bước đầu của định nghĩa chỉ có vai S. Có R/E/C/A ở bước đầu hoặc
 * không có vai S thì đơn dừng chờ người nộp mở Procedure xử lý.
 */
export function procedureStartStepWarnings(definition: ProcedureDefinition): string[] {
  const steps = definition.steps ?? [];
  const firstId = steps.length
    ? firstFlowStepId(buildFlowIndex(steps, definition.gateways))
    : null;
  const first = steps.find((step) => step.id === firstId);
  if (!first) return ['Quy trình chưa có bước nào; đơn sẽ không chạy được.'];
  const roles = new Set((first.assignments ?? []).map((assignment) => assignment.role));
  if (roles.size === 1 && roles.has('S')) return [];
  return [
    'Bước đầu không phải bước S của người nộp (bước ' +
      '“' + first.name + '” ' +
      (roles.has('S') ? 'có thêm vai khác ngoài S' : 'không có vai S') +
      '), đơn sẽ dừng chờ người nộp.',
  ];
}

const ROLE_NAMES: Readonly<Record<string, string>> = { R: 'thực hiện', C: 'kiểm soát', A: 'phê duyệt' };

function stepsInOrder(definition: ProcedureDefinition) {
  return [...(definition.steps ?? [])].sort((left, right) => left.order - right.order);
}

/**
 * Tóm tắt cách duyệt của các bước có từ 2 người duyệt trở lên trong quy trình (để màn cấu hình cách duyệt đơn hiện
 * rõ), ví dụ “Bước 2 “Phê duyệt”: 2 người phê duyệt — cả hai phải duyệt”. Rỗng khi không bước nào có nhiều người duyệt.
 */
export function procedureApprovalModeNotes(definition: ProcedureDefinition): string[] {
  const notes: string[] = [];
  stepsInOrder(definition).forEach((step, index) => {
    const counts = procedureApproverCounts(step.assignments ?? []);
    const all = effectiveApprovalMode(step) === 'all';
    for (const role of PROCEDURE_MULTI_APPROVER_ROLES) {
      const count = counts[role] ?? 0;
      if (count < 2) continue;
      const rule = all
        ? count === 2
          ? 'cả hai phải duyệt'
          : `cả ${count} người phải duyệt`
        : count === 2
          ? 'một trong hai người duyệt là đủ'
          : 'một người trong số họ duyệt là đủ';
      notes.push(`Bước ${index + 1} “${step.name}”: ${count} người ${ROLE_NAMES[role]} — ${rule}`);
    }
  });
  return notes;
}

/**
 * Cảnh báo cấu hình nhiều người duyệt dễ hiểu nhầm (không chặn lưu): bước đặt "tất cả phải duyệt" mà có phân công
 * theo chức danh / đơn vị / quản lý trực tiếp — mỗi phân công như vậy chỉ cần MỘT người giữ chức danh duyệt; hoặc đặt
 * "tất cả phải duyệt" mà chỉ có một người duyệt (tuỳ chọn không có tác dụng).
 */
export function procedureMultiApproverWarnings(definition: ProcedureDefinition): string[] {
  const warnings: string[] = [];
  stepsInOrder(definition).forEach((step, index) => {
    if (effectiveApprovalMode(step) !== 'all') return;
    const label = `Bước ${index + 1} “${step.name}”`;
    const counts = procedureApproverCounts(step.assignments ?? []);
    if (!Object.values(counts).some((count) => (count ?? 0) >= 2)) {
      warnings.push(`${label} đặt “tất cả phải duyệt” nhưng chỉ có một người duyệt; tuỳ chọn chưa có tác dụng.`);
      return;
    }
    const grouped = (step.assignments ?? []).some(
      (assignment) =>
        PROCEDURE_MULTI_APPROVER_ROLES.includes(assignment.role) &&
        (counts[assignment.role] ?? 0) >= 2 &&
        assignment.subjectType !== 'user',
    );
    if (grouped)
      warnings.push(
        `${label} đặt “tất cả phải duyệt” và có phân công theo chức danh/đơn vị/quản lý trực tiếp: mỗi phân công như vậy tính là một người duyệt, chỉ cần một người giữ chức danh đó duyệt.`,
      );
  });
  return warnings;
}

/**
 * Hỏi Procedure (chỉ đọc) xem hồ sơ của đơn có huỷ hiệu lực được không, trước
 * khi HRM tự huỷ đơn — để hai module không lệch nhau. Không trả lời được thì
 * coi như không cho huỷ.
 */
export async function fetchProcedureReversalCheck(
  tenantId: string,
  instanceId: string,
): Promise<{ allowed: boolean; reason?: string }> {
  const response = await internalGet(
    tenantId,
    `/v1/internal/instances/${encodeURIComponent(instanceId)}/reversal-check`,
    8000,
  );
  if (!response.ok) return { allowed: false, reason: 'Procedure không trả lời kiểm tra huỷ hiệu lực.' };
  const body = (await response.json()) as { allowed?: unknown; reason?: unknown; status?: unknown };
  return {
    allowed: body.allowed === true,
    reason: typeof body.reason === 'string' ? body.reason : undefined,
  };
}

async function internalPost(tenantId: string, path: string, body: unknown, timeoutMs: number): Promise<Response> {
  const headers = serviceHeaders(tenantId);
  let response: Response;
  try {
    response = await procedureFetch(`${baseUrl()}${path}`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify(body),
    });
  } catch {
    throw procedureUnavailable();
  }
  if ([401, 403].includes(response.status) || response.status >= 500) throw procedureUnavailable();
  return response;
}

async function errorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { message?: string | string[] };
    const text = Array.isArray(body.message) ? body.message.join('; ') : body.message;
    return text || fallback;
  } catch {
    return fallback;
  }
}

/**
 * Mở một hồ sơ Quy trình qua API nội bộ (service token), ví dụ hồ sơ duyệt lệnh điều động mở THAY nhân viên. Lỗi nghiệp vụ
 * của Procedure (4xx) ném ConflictException kèm thông điệp tiếng Việt của Procedure.
 */
export async function startProcedureInstanceForService(
  tenantId: string,
  body: Record<string, unknown>,
): Promise<{ id: string; code: string; currentStepName?: string; warnings?: string[] }> {
  const response = await internalPost(tenantId, '/v1/internal/instances', body, 10_000);
  if (!response.ok) throw new ConflictException(await errorMessage(response, 'Quy trình từ chối mở hồ sơ duyệt.'));
  const instance = (await response.json()) as { id?: string; code?: string; currentStepName?: string; warnings?: string[] };
  if (!instance?.id) throw procedureUnavailable();
  return { id: instance.id, code: instance.code ?? '', currentStepName: instance.currentStepName, warnings: instance.warnings };
}

/** Huỷ hồ sơ đang chạy (chứng từ gốc bị huỷ). Hồ sơ đã huỷ: thành công; đã kết thúc khác: ConflictException. */
export async function cancelProcedureInstanceForService(
  tenantId: string,
  instanceId: string,
  input: { reason: string; actorUserId?: string; actorName?: string },
): Promise<void> {
  const response = await internalPost(
    tenantId,
    `/v1/internal/instances/${encodeURIComponent(instanceId)}/cancel`,
    input,
    8000,
  );
  if (response.status === 404) return;
  if (!response.ok) throw new ConflictException(await errorMessage(response, 'Không huỷ được hồ sơ duyệt.'));
}

/**
 * Báo Quy trình quản lý trực tiếp của người khởi tạo `userId` vừa đổi (lệnh điều động): bước "quản lý trực tiếp của người
 * khởi tạo" đang chờ, chưa ai quyết định, được giao lại. Trả về id các hồ sơ đã giao lại.
 */
export async function refreshInitiatorManagersForService(tenantId: string, userId: string): Promise<string[]> {
  const response = await internalPost(
    tenantId,
    `/v1/internal/initiators/${encodeURIComponent(userId)}/refresh-managers`,
    {},
    10_000,
  );
  if (!response.ok) return [];
  const body = (await response.json()) as { refreshed?: string[] };
  return Array.isArray(body.refreshed) ? body.refreshed : [];
}
