import type {
  ReverseProcedureInstanceRequest,
  DeleteProcedureInstanceRequest,
  RelinkProcedureWorkspaceRequest,
  ApplyProcedureActionRequest,
  CreateProcedureDefinitionRequest,
  CreateProcedureAttachmentRequest,
  CreateProcedureAttachmentResponse,
  DeleteProcedureAttachmentRequest,
  DeleteProcedureAttachmentResponse,
  CreateProcedureStepInput,
  ProcedureDefinition,
  ProcedureProjectAllocationInput,
  ProcedureAttachment,
  ProcedureInstance,
  ProcedureInstanceExportRow,
  ProcedureApplyAction,
  DeleteProcedureCommentRequest,
  EditProcedureCommentRequest,
  PostProcedureCommentRequest,
  ProcedureBulkAction,
  ProcedureBulkActionRequest,
  ProcedureBulkActionResponse,
  ProcedureDefinitionBulkActions,
  ProcedureSettingsEntry,
  ProcedureSettingsKey,
  ProcedureSettingsSnapshot,
  ProcedureSubtaskExecutionMode,
  ProcedureSubtaskInput,
  ProcedureWorkspace,
  ProcedureHistoryPage,
  ProcedureHistoryQuery,
  ProcedureAttributeValue,
  ProcedureValidationReport,
  RequestProcedureMaterialsRequest,
  RequestProcedureMaterialsResponse,
  SetProcedureSubtasksRequest,
  StartProcedureInstanceRequest,
  UpdateProcedureDefinitionRequest,
} from '@enterprise-platform/contracts-procedure-engine';
import { authFetch } from '@enterprise-platform/shared-ui';

const API_ROOT = '/api/procedure/v1';

/**
 * Khoá idempotency cho một thao tác.
 *
 * `crypto.randomUUID` chỉ có trong secure context (HTTPS hoặc localhost). Mở app
 * qua IP LAN bằng HTTP thuần thì nó undefined và mọi thao tác ghi đều vỡ với
 * "crypto.randomUUID is not a function". `crypto.getRandomValues` thì luôn có,
 * nên dựng UUID v4 từ đó khi cần.
 */
function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  // Đánh dấu phiên bản 4 và biến thể RFC 4122.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function request<TValue>(
  path: string,
  init: RequestInit = {},
): Promise<TValue> {
  const response = await authFetch(`${API_ROOT}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...init.headers,
    },
  });
  if (response.status === 401) {
    if (typeof window !== 'undefined') window.location.assign('/');
    throw new Error('Phiên đăng nhập đã hết hạn.');
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => undefined)) as
      | { message?: string | string[] }
      | undefined;
    const message =
      payload && typeof payload === 'object' && 'message' in payload
        ? payload.message
        : undefined;
    throw new Error(
      Array.isArray(message)
        ? message.join(', ')
        : message || `Procedure API trả về HTTP ${response.status}.`,
    );
  }
  // 204 không có body: gọi `json()` sẽ ném lỗi phân tích cú pháp, làm một thao
  // tác đã thành công trông như thất bại.
  if (response.status === 204) return undefined as TValue;
  return (await response.json()) as TValue;
}

export async function exportProcedureInstances(instanceIds: readonly string[]): Promise<ProcedureInstanceExportRow[]> {
  const response = await request<{ data: ProcedureInstanceExportRow[] }>('/instances/export', {
    method: 'POST',
    body: JSON.stringify({ instanceIds }),
  });
  return response.data;
}

export function loadProcedureWorkspace(): Promise<ProcedureWorkspace> {
  return request<ProcedureWorkspace>('/workspace', { cache: 'no-store' });
}

/** Một trang hồ sơ lịch sử 1Office người dùng được xem (server lọc và cắt trang); không nằm trong `/workspace`. */
export function loadProcedureHistory(query: ProcedureHistoryQuery = {}): Promise<ProcedureHistoryPage> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const suffix = params.toString();
  return request<ProcedureHistoryPage>(`/history${suffix ? `?${suffix}` : ''}`, { cache: 'no-store' });
}

/**
 * Một hồ sơ mà người dùng là người tham gia. Dùng để làm mới ĐÚNG hồ sơ đang mở khi có trao đổi mới, thay vì
 * nạp lại cả workspace (kèm đính kèm của mọi hồ sơ, có lúc mất nhiều giây).
 */
export function loadProcedureInstance(instanceId: string): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(`/instances/${encodeURIComponent(instanceId)}`, {
    cache: 'no-store',
  });
}

export function createProcedureDefinition(
  input: CreateProcedureDefinitionRequest,
): Promise<ProcedureDefinition> {
  return request<ProcedureDefinition>('/definitions', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateProcedureDefinition(
  definitionId: string,
  steps: CreateProcedureStepInput[],
  flow?: Pick<UpdateProcedureDefinitionRequest, 'attributes' | 'gateways'>,
  meta?: Pick<UpdateProcedureDefinitionRequest, 'name'>,
): Promise<ProcedureDefinition> {
  // `attributes`/`gateways` bỏ trống thì server giữ nguyên — mọi lần sửa một ô
  // RCSI chỉ gửi `steps` mà không làm mất cấu hình rẽ nhánh.
  return request<ProcedureDefinition>(`/definitions/${definitionId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      steps,
      ...(meta?.name !== undefined ? { name: meta.name } : {}),
      ...(flow?.attributes !== undefined ? { attributes: flow.attributes } : {}),
      ...(flow?.gateways !== undefined ? { gateways: flow.gateways } : {}),
    } satisfies UpdateProcedureDefinitionRequest),
  });
}

/** Kiểm tra trước khi công bố: liệt kê hết lỗi và cảnh báo, không đổi gì. */
export function validateProcedureDefinition(
  definitionId: string,
): Promise<ProcedureValidationReport> {
  return request<ProcedureValidationReport>(`/definitions/${definitionId}/validate`, {
    method: 'POST',
  });
}

/** Lưu nháp giá trị thuộc tính của hồ sơ (chưa hoàn tất bước). */
export function saveProcedureAttributeValues(
  instanceId: string,
  values: Record<string, ProcedureAttributeValue | null>,
): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(`/instances/${instanceId}/attribute-values`, {
    method: 'PUT',
    body: JSON.stringify({ values, idempotencyKey: newIdempotencyKey() }),
  });
}

/** Hồ sơ nhiều dự án: lưu bảng phân bổ theo dự án (khi hồ sơ còn ở bước trước bước Tài chính hoặc bị trả về). */
export function saveProcedureProjectAllocations(
  instanceId: string,
  allocations: readonly ProcedureProjectAllocationInput[],
): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(`/instances/${instanceId}/project-allocations`, {
    method: 'PUT',
    body: JSON.stringify({ allocations, idempotencyKey: newIdempotencyKey() }),
  });
}

/**
 * Đổi nhóm quy trình. Dùng route riêng chứ không dùng đường PATCH chung, vì chỉ
 * route này chạy được trên quy trình đã công bố.
 */
export function setProcedureDefinitionCategory(
  definitionId: string,
  category: string | undefined,
): Promise<ProcedureDefinition> {
  return request<ProcedureDefinition>(`/definitions/${definitionId}/category`, {
    method: 'PATCH',
    body: JSON.stringify({ category: category || undefined }),
  });
}

/**
 * Bật / tắt duyệt và không duyệt hàng loạt của quy trình. Route riêng như đổi nhóm, nên chạy được cả trên quy trình
 * đã công bố.
 */
export function setProcedureDefinitionBulkActions(
  definitionId: string,
  bulkActions: ProcedureDefinitionBulkActions,
): Promise<ProcedureDefinition> {
  return request<ProcedureDefinition>(`/definitions/${definitionId}/bulk-actions`, {
    method: 'PATCH',
    body: JSON.stringify({ bulkActions }),
  });
}

export function reviseProcedureDefinition(
  definitionId: string,
): Promise<ProcedureDefinition> {
  return request<ProcedureDefinition>(`/definitions/${definitionId}/revise`, {
    method: 'POST',
  });
}

export function publishProcedureDefinition(
  definitionId: string,
): Promise<ProcedureDefinition> {
  return request<ProcedureDefinition>(`/definitions/${definitionId}/publish`, {
    method: 'POST',
  });
}

export function startProcedureInstance(
  definitionId: string,
  titleOrPayload:
    | string
    | {
        title: string;
        assetCode?: string;
        startDueAt?: string;
        endDueAt?: string;
        isHourlyScheduling?: boolean;
        managerId?: string;
        managerName?: string;
        observerIds?: string[];
        observerNames?: string[];
        processAttributeValues?: Record<string, ProcedureAttributeValue>;
        /**
         * Khoá chống trùng cố định. Đơn gắn công việc Workspace dùng khoá suy
         * từ id công việc để Thử lại ở bất kỳ phía nào cũng ra đúng một hồ sơ;
         * vắng thì sinh khoá mới cho mỗi lần bấm.
         */
        idempotencyKey?: string;
        /** Gắn dự án Workspace; công việc do Workspace tự tạo khi nhận sự kiện. */
        workspaceLink?: StartProcedureInstanceRequest['workspaceLink'];
        /** Mẫu tách phiếu theo dự án: bảng phân bổ (dòng đầu là dự án của `workspaceLink`). */
        projectAllocations?: StartProcedureInstanceRequest['projectAllocations'];
        /** Hồ sơ điều chỉnh của một hồ sơ đã huỷ hiệu lực. */
        adjustmentOfInstanceId?: string;
        /** Người submit (giữ vai S); khác người đang đăng nhập là tạo đơn hộ. */
        submitterUserId?: string;
        submitterName?: string;
      },
): Promise<ProcedureInstance> {
  const payload =
    typeof titleOrPayload === 'string'
      ? { title: titleOrPayload }
      : titleOrPayload;

  return request<ProcedureInstance>('/instances', {
    method: 'POST',
    body: JSON.stringify({
      definitionId,
      ...payload,
      idempotencyKey: (typeof titleOrPayload === 'string' ? undefined : titleOrPayload.idempotencyKey) ?? newIdempotencyKey(),
    }),
  });
}

export function applyProcedureAction(
  instanceId: string,
  action: ProcedureApplyAction,
  comment?: string,
  returnToStepId?: string,
  attributeValues?: Record<string, ProcedureAttributeValue>,
): Promise<ProcedureInstance> {
  const input: ApplyProcedureActionRequest = {
    action,
    comment,
    returnToStepId,
    attributeValues:
      attributeValues && Object.keys(attributeValues).length ? attributeValues : undefined,
    idempotencyKey: newIdempotencyKey(),
  };
  return request<ProcedureInstance>(`/instances/${instanceId}/actions`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/**
 * Duyệt / không duyệt nhiều hồ sơ một lần. Server xử lý từng hồ sơ riêng và trả hồ sơ đã xong cùng hồ sơ bị bỏ qua
 * (kèm lý do). Một khoá cho cả lần bấm: gửi lại đúng yêu cầu này (cùng `idempotencyKey`) không xử lý hai lần.
 */
export function bulkProcedureAction(
  action: ProcedureBulkAction,
  instanceIds: readonly string[],
  comment?: string,
  idempotencyKey: string = newIdempotencyKey(),
): Promise<ProcedureBulkActionResponse> {
  const input: ProcedureBulkActionRequest = {
    action,
    instanceIds,
    ...(comment?.trim() ? { comment: comment.trim() } : {}),
    idempotencyKey,
  };
  return request<ProcedureBulkActionResponse>('/instances/bulk-action', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/**
 * Huỷ hiệu lực hồ sơ đã hoàn thành (chỉ Quản trị viên). Hồ sơ không mở lại:
 * chuyển sang "Đã huỷ hiệu lực", module liên kết tự gỡ tác động qua sự kiện.
 */
export function reverseProcedureInstance(
  instanceId: string,
  input: ReverseProcedureInstanceRequest,
): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(`/instances/${instanceId}/reverse`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/**
 * Phân rã công việc của vai trò E ở bước hiện tại.
 * Bỏ trống `items` để server tự nạp từ danh sách đầu việc đã đóng băng của thiết bị.
 */
/** Một thiết bị trong danh mục Kho, để vai E chọn lúc chạy. */
export interface AssetCatalogItem {
  code: string;
  name: string;
  type?: string;
  parentCode?: string;
  taskCount?: number;
}

/** Danh mục thiết bị của Kho. Rỗng khi Kho không đọc được — không chặn màn hình. */
export async function loadAssetCatalog(): Promise<AssetCatalogItem[]> {
  try {
    return await request<AssetCatalogItem[]>('/asset-catalog');
  } catch {
    return [];
  }
}

/** Vai E chọn thiết bị cho hồ sơ; server nạp luôn đầu việc của thiết bị đó. */
export function setProcedureInstanceAsset(
  instanceId: string,
  assetCode: string,
): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(`/instances/${instanceId}/asset`, {
    method: 'POST',
    body: JSON.stringify({ assetCode }),
  });
}

/** Một dòng danh mục vật tư; `available` là tồn khả dụng gộp mọi kho, đọc tươi. */
export interface MaterialCatalogItem {
  code: string;
  name: string;
  unit: string;
  available?: number;
}

/** Danh mục vật tư của Kho, để người dùng chọn thay vì gõ mã tự do. */
export async function loadMaterialCatalog(): Promise<MaterialCatalogItem[]> {
  try {
    return await request<MaterialCatalogItem[]>('/material-catalog');
  } catch {
    // Kho chưa chạy thì vẫn thiết kế được quy trình, chỉ là không chọn được vật tư.
    return [];
  }
}

export async function deleteProcedureDefinition(definitionId: string): Promise<void> {
  await request<void>(`/definitions/${definitionId}`, { method: 'DELETE' });
}

/** Ngừng nhận hồ sơ mới nhưng giữ nguyên cấu hình và các hồ sơ đang chạy. */
export async function archiveProcedureDefinition(definitionId: string): Promise<void> {
  await request<void>(`/definitions/${definitionId}/archive`, { method: 'POST', body: '{}' });
}

/** Nút "Kiểm lại tồn kho" trên bước đang chờ vật tư. */
export function recheckStepMaterials(instanceId: string): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(`/instances/${instanceId}/material-check`, {
    method: 'POST',
    body: '{}',
  });
}

/**
 * Mở hồ sơ xin vật tư cho một đầu việc.
 *
 * Server tự quyết mượn/xuất hay mua theo tồn thật, và có thể mở cả hai cùng lúc.
 */
export function requestProcedureMaterials(
  instanceId: string,
  input: RequestProcedureMaterialsRequest,
): Promise<RequestProcedureMaterialsResponse> {
  return request<RequestProcedureMaterialsResponse>(
    `/instances/${instanceId}/material-requests`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export function setProcedureSubtasks(
  instanceId: string,
  items?: ProcedureSubtaskInput[],
  executionMode?: ProcedureSubtaskExecutionMode,
): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(`/instances/${instanceId}/subtasks`, {
    method: 'POST',
    body: JSON.stringify({ items, executionMode } satisfies SetProcedureSubtasksRequest),
  });
}

export function completeProcedureSubtask(
  instanceId: string,
  subtaskId: string,
): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(
    `/instances/${instanceId}/subtasks/${subtaskId}/complete`,
    { method: 'POST' },
  );
}

export function cancelProcedureSubtask(
  instanceId: string,
  subtaskId: string,
): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(
    `/instances/${instanceId}/subtasks/${subtaskId}/cancel`,
    { method: 'POST' },
  );
}

export function loadProcedureAttachments(
  instanceId: string,
): Promise<ProcedureAttachment[]> {
  return request<ProcedureAttachment[]>(`/instances/${instanceId}/attachments`, {
    cache: 'no-store',
  });
}

/**
 * Xoá (mềm) một tài liệu đính kèm của hồ sơ, kèm lý do tuỳ chọn. Server kiểm quyền: người tải lên, người khởi tạo, người
 * đang xử lý bước hiện tại, người duyệt, quản trị; hồ sơ đã kết thúc chỉ quản trị. Lỗi trả về với thông báo tiếng Việt.
 */
export function deleteProcedureAttachment(
  instanceId: string,
  attachmentId: string,
  reason?: string,
): Promise<DeleteProcedureAttachmentResponse> {
  return request<DeleteProcedureAttachmentResponse>(
    `/instances/${encodeURIComponent(instanceId)}/attachments/${encodeURIComponent(attachmentId)}/delete`,
    {
      method: 'POST',
      body: JSON.stringify((reason?.trim() ? { reason: reason.trim() } : {}) satisfies DeleteProcedureAttachmentRequest),
    },
  );
}

/** Phiếu xem trước một tệp đính kèm: URL ký sẵn mở inline, cấp tươi mỗi lần mở. */
export interface ProcedureAttachmentPreviewTicket {
  readonly downloadUrl: string;
  readonly expiresInSeconds: number;
  readonly fileName: string;
  readonly contentType: string;
}

export function getProcedureAttachmentPreviewTicket(
  instanceId: string,
  attachmentId: string,
): Promise<ProcedureAttachmentPreviewTicket> {
  return request<ProcedureAttachmentPreviewTicket>(
    `/instances/${encodeURIComponent(instanceId)}/attachments/${encodeURIComponent(attachmentId)}/preview`,
    { cache: 'no-store' },
  );
}

/**
 * Tải bằng chứng cho một đầu việc: xin URL ký trước rồi PUT thẳng lên object
 * storage, file không đi qua API.
 */
export function postProcedureComment(
  instanceId: string,
  body: string,
  mentions: string[] = [],
  replyToId?: string,
): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(`/instances/${instanceId}/comments`, {
    method: 'POST',
    body: JSON.stringify({
      body,
      mentions,
      replyToId,
      idempotencyKey: newIdempotencyKey(),
    } satisfies PostProcedureCommentRequest),
  });
}

/** Sửa trao đổi của chính mình (trong 15 phút sau khi gửi); trả hồ sơ đã cập nhật. */
export function editProcedureComment(
  instanceId: string,
  commentId: string,
  body: string,
  mentions: string[] = [],
): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(`/instances/${instanceId}/comments/${commentId}`, {
    method: 'PATCH',
    body: JSON.stringify({ body, mentions } satisfies EditProcedureCommentRequest),
  });
}

/** Xoá trao đổi (người viết hoặc quản trị quy trình): biến mất khỏi hồ sơ; trả hồ sơ đã cập nhật. */
export function deleteProcedureComment(instanceId: string, commentId: string, reason?: string): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(`/instances/${instanceId}/comments/${commentId}/delete`, {
    method: 'POST',
    body: JSON.stringify({ reason } satisfies DeleteProcedureCommentRequest),
  });
}

/** Xoá đơn (xoá mềm, bắt buộc lý do): người giữ vai A của đơn hoặc quản trị. */
export async function deleteProcedureInstance(instanceId: string, reason: string): Promise<void> {
  await request<void>(`/instances/${instanceId}/delete`, {
    method: 'POST',
    body: JSON.stringify({ reason } satisfies DeleteProcedureInstanceRequest),
  });
}

/** Đổi công việc liên kết sang dự án / công việc cha khác; Workspace xử lý bất đồng bộ. */
export function relinkProcedureWorkspace(
  instanceId: string,
  input: RelinkProcedureWorkspaceRequest,
): Promise<ProcedureInstance> {
  return request<ProcedureInstance>(`/instances/${instanceId}/workspace-relink`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/**
 * Tải tệp đính kèm: tạo dòng, PUT thẳng lên kho, rồi báo server đã xong để tệp của đơn gắn dự án được
 * đưa sang tài liệu dự án. `supplement` là tài liệu bổ sung (không gắn bước, thẻ "Bổ sung").
 */
export async function uploadProcedureAttachment(
  instanceId: string,
  file: File,
  subtaskId?: string,
  supplement?: boolean,
): Promise<ProcedureAttachment> {
  const created = await request<CreateProcedureAttachmentResponse>(
    `/instances/${instanceId}/attachments`,
    {
      method: 'POST',
      body: JSON.stringify({
        fileName: file.name,
        contentType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        subtaskId,
        ...(supplement ? { supplement: true } : {}),
      } satisfies CreateProcedureAttachmentRequest),
    },
  );

  const upload = await fetch(created.uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!upload.ok) {
    throw new Error(`Tải tệp lên thất bại (HTTP ${upload.status}).`);
  }
  return request<ProcedureAttachment>(
    `/instances/${instanceId}/attachments/${created.attachment.id}/complete`,
    { method: 'POST' },
  );
}

/** Trang chủ doanh nghiệp của người đang đăng nhập, cho nút quay lại. */
export async function loadTenantHomePath(): Promise<string> {
  try {
    const response = await authFetch('/api/auth/v1/me');
    if (!response.ok) return '/';
    return '/dashboard';
  } catch {
    return '/';
  }
}

/** Cấu hình module do tenant admin đặt; đọc mới mỗi lần vào màn cài đặt. */
export const loadProcedureSettings = () =>
  request<ProcedureSettingsSnapshot>('/settings', { cache: 'no-store' });

export const saveProcedureSetting = (
  key: ProcedureSettingsKey,
  value: unknown,
  expectedVersion: number,
) =>
  request<ProcedureSettingsEntry<unknown>>(`/settings/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ value, expectedVersion }),
  });
