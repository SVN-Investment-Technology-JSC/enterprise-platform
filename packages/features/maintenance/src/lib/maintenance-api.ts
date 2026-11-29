import type {
  AssignMaintenanceOccurrenceRequest,
  OccurrenceEvent,
  OccurrenceProcedureProgress,
  ResubmitMaintenanceOccurrenceRequest,
  CompleteMaintenanceOccurrenceRequest,
  CreateMaintenanceIncidentRequest,
  CreateMaintenanceScheduleRequest,
  MaintenanceFleetAvailability,
  MaintenanceSchedule,
  MaintenanceHistoryFilter,
  MaintenanceHistoryPage,
  MaintenanceOrganizationContext,
  MaintenanceOccurrence,
  MaintenanceMatrix,
  MaintenanceWorkspace,
  SaveMaintenanceMatrixRequest,
  SaveMaintenanceMatrixResult,
  MaintenanceMyDashboardCards,
  MaintenanceSettingsKey,
  MaintenanceSettingsSnapshot,
  MaintenanceSettingsEntry,
  MaintenanceFrequency,
  OccurrenceAttachment,
  CreateOccurrenceAttachmentRequest,
  CreateOccurrenceAttachmentResponse,
  UpdateMaintenanceScheduleRequest,
} from '@enterprise-platform/contracts-maintenance';
import { authFetch } from '@enterprise-platform/shared-ui';
import { uniqueMembers } from './members';

const API = '/api/maintenance/v1';

/** Mã lỗi nghiệp vụ máy chủ trả kèm (vd `PROCEDURE_NOT_COMPLETED`); `undefined` khi không có. */
export function errorCodeOf(cause: unknown): string | undefined {
  const code = (cause as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Mã HTTP của lỗi do máy chủ trả về (vd 409); `undefined` với lỗi mạng hoặc lỗi khác. */
export function httpStatusOf(cause: unknown): number | undefined {
  const status = (cause as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Chế độ dữ liệu mẫu (chỉ bản phát triển, bật bằng ?demo=maintenance): trả từ bộ nhớ, không ghi vào hệ thống.
  if (process.env.NODE_ENV !== 'production' && typeof window !== 'undefined') {
    const demo = await import('./maintenance-demo');
    if (demo.isDemoMode()) {
      return demo.demoRequest<T>(path, init, () => requestReal<MaintenanceWorkspace>('/workspace'));
    }
  }
  return requestReal<T>(path, init);
}

async function requestReal<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await authFetch(`${API}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  if (response.status === 401) {
    /**
     * Về trang chủ Platform, KHÔNG về `/tenant/login` — route đó không tồn tại
     * (trả 404), và slug tenant thì client không đọc được: nó nằm trong cookie
     * `ep_access` httpOnly, còn đường dẫn module (`/modules/...`) không mang
     * slug. Trang chủ sẽ đưa người dùng tới đúng chỗ đăng nhập.
     */
    if (typeof window !== 'undefined') window.location.assign('/');
    throw new Error('Phiên đăng nhập đã hết hạn.');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { message?: string; code?: string; error?: { code?: string } };
    const code = typeof body.code === 'string' ? body.code : typeof body.error?.code === 'string' ? body.error.code : undefined;
    throw Object.assign(new Error(body.message ?? 'Không thể hoàn tất yêu cầu bảo trì.'), { status: response.status, ...(code && { code }) });
  }
  /**
   * 204 và mọi phản hồi rỗng: KHÔNG gọi `response.json()`.
   *
   * `json()` trên body rỗng ném `Unexpected end of JSON input`, nên thao tác đã
   * thành công ở server vẫn hiện ra như thất bại trên giao diện — đúng lỗi "xoá
   * phụ tùng báo lỗi dù đã xoá".
   */
  /**
   * 204 không có body: gọi `json()` sẽ ném lỗi phân tích cú pháp, làm một thao
   * tác đã thành công trông như thất bại — đúng lỗi "xoá vật tư tiêu chuẩn báo
   * lỗi dù đã xoá".
   *
   * Chỉ xét `status`, KHÔNG dùng `headers.get('content-length')` hay
   * `response.text()`: cả hai đều giả định một `Response` đầy đủ, trong khi
   * fetch giả lập ở test thường chỉ có `ok` và `json`. Đây cũng đúng khuôn mà
   * module Quy trình đã dùng từ trước.
   */
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const loadMaintenanceWorkspace = () => request<MaintenanceWorkspace>('/workspace');
export const createMaintenanceSchedule = (input: CreateMaintenanceScheduleRequest) => request('/schedules', { method: 'POST', body: JSON.stringify(input) });
export const updateMaintenanceSchedule = (id: string, input: UpdateMaintenanceScheduleRequest) => request(`/schedules/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
/** Assets live in Inventory now, so a schedule references them by code only. */
export const runMaintenanceScheduler = () => request<{ generated: number }>('/scheduler/run', { method: 'POST', body: '{}' });

/** Trang chủ doanh nghiệp của người đang đăng nhập, để nút quay lại trỏ đúng chỗ. */
/**
 * Ai đã thực hiện phiếu bảo trì, tra từ module Quy trình theo mã hồ sơ.
 *
 * Đọc bằng CHÍNH PHIÊN của người dùng qua gateway, không phải service token:
 * đây là dữ liệu của module Quy trình, và người xem chỉ nên thấy những hồ sơ họ
 * vốn đã có quyền thấy. Bảo trì không lưu bản sao tên người — lưu là có hai
 * nguồn sự thật, và bản sao sẽ lỗi thời ngay khi ai đó được thay người.
 *
 * Quy trình không đọc được thì trả map rỗng: lịch sử bảo trì vẫn phải xem được,
 * chỉ là thiếu cột người thực hiện.
 */
export async function loadPerformersByInstanceCode(): Promise<Map<string, string[]>> {
  try {
    const response = await authFetch('/api/procedure/v1/workspace', {
      cache: 'no-store',
    });
    if (!response.ok) return new Map();
    const body = (await response.json()) as {
      instances?: {
        code: string;
        activity?: { action: string; actorName?: string }[];
        subtasks?: { assigneeName?: string }[];
      }[];
    };

    const map = new Map<string, string[]>();
    for (const instance of body.instances ?? []) {
      const names = new Set<string>();
      // Người được giao đầu việc là người thực sự làm; chủ vai chỉ duyệt.
      for (const subtask of instance.subtasks ?? []) {
        if (subtask.assigneeName) names.add(subtask.assigneeName);
      }
      // Chưa phân rã thì lấy người đã thao tác trạng thái, bỏ bình luận.
      //
      // Bỏ luôn diễn viên HỆ THỐNG: phiếu do Bảo trì sinh ra được mở dưới danh
      // nghĩa hệ thống, nên nếu không lọc thì cột "người thực hiện" của mọi
      // phiếu định kỳ đều ghi "Hệ thống (maintenance_occurrence)" — vô nghĩa với
      // người đọc và che mất tên người thật.
      if (names.size === 0) {
        for (const entry of instance.activity ?? []) {
          if (entry.action === 'comment') continue;
          const name = entry.actorName?.trim();
          if (!name || name.startsWith('Hệ thống')) continue;
          names.add(name);
        }
      }
      if (names.size > 0) map.set(instance.code, [...names]);
    }
    return map;
  } catch {
    return new Map();
  }
}

/** Bỏ qua đúng một lần bảo trì; lịch vẫn chạy tiếp ở chu kỳ sau. */
export function skipNextOccurrence(scheduleId: string): Promise<MaintenanceSchedule> {
  return request<MaintenanceSchedule>(`/schedules/${scheduleId}/skip`, { method: 'POST' });
}

export function loadMaintenanceMatrix(): Promise<MaintenanceMatrix> {
  return request<MaintenanceMatrix>('/matrix', { cache: 'no-store' });
}

export function saveMaintenanceMatrix(
  input: SaveMaintenanceMatrixRequest,
): Promise<SaveMaintenanceMatrixResult> {
  return request<SaveMaintenanceMatrixResult>('/matrix', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function loadMaintenanceHistory(
  filter: MaintenanceHistoryFilter = {},
): Promise<MaintenanceHistoryPage> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const suffix = query.toString();
  return request<MaintenanceHistoryPage>(
    `/occurrences/history${suffix ? `?${suffix}` : ''}`,
    { cache: 'no-store' },
  );
}

/** Đầu việc bảo trì mặc định của một thiết bị; Bảo trì đọc từ Kho, không lưu bản sao. */
export interface AssetTaskList {
  readonly assetCode: string;
  readonly assetName?: string;
  readonly tasks: readonly Record<string, unknown>[];
}

export function loadAssetTasks(assetCode: string): Promise<AssetTaskList> {
  // `no-store` như mọi lời gọi đọc khác của module: thiếu nó thì fetch tự cache,
  // và người dùng vừa sửa đầu việc bên Kho quay lại vẫn thấy danh sách cũ.
  return request<AssetTaskList>(`/assets/${encodeURIComponent(assetCode)}/tasks`, {
    cache: 'no-store',
  });
}

export function loadMaintenanceOccurrence(id: string): Promise<MaintenanceOccurrence> {
  return request<MaintenanceOccurrence>(`/occurrences/${id}`, { cache: 'no-store' });
}

export function createMaintenanceIncident(
  input: CreateMaintenanceIncidentRequest,
): Promise<MaintenanceOccurrence> {
  return request<MaintenanceOccurrence>('/occurrences/incidents', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** Xe và tài xế còn trống (kèm khoảng bận) trong một khung giờ; dữ liệu do HRM trả lời. */
export async function loadFleetAvailability(from: string, to: string): Promise<MaintenanceFleetAvailability> {
  const params = new URLSearchParams({ from, to });
  return (await request<{ data: MaintenanceFleetAvailability }>(`/fleet/availability?${params}`, { cache: 'no-store' })).data;
}

/** Gửi lại phiếu đã báo lỗi sang Quy trình. */
export function retryMaintenanceDispatch(id: string): Promise<MaintenanceOccurrence> {
  return request<MaintenanceOccurrence>(`/occurrences/${id}/redispatch`, { method: 'POST' });
}

/** Giao hoặc đổi người phụ trách một phiếu chưa đóng (`assigneeId: null` là bỏ người). */
export function assignMaintenanceOccurrence(id: string, input: AssignMaintenanceOccurrenceRequest): Promise<MaintenanceOccurrence> {
  return request<MaintenanceOccurrence>(`/occurrences/${encodeURIComponent(id)}/assignee`, { method: 'PATCH', body: JSON.stringify(input) });
}

/** Tiến độ đầy đủ của hồ sơ Quy trình gắn với phiếu (các bước, checklist đầu việc, lý do từ chối). */
export function loadOccurrenceProcedure(id: string): Promise<OccurrenceProcedureProgress> {
  return request<OccurrenceProcedureProgress>(`/occurrences/${encodeURIComponent(id)}/procedure`, { cache: 'no-store' });
}

/** Lịch sử từng thao tác của một phiếu, cũ trước. */
export function loadOccurrenceEvents(id: string): Promise<OccurrenceEvent[]> {
  return request<OccurrenceEvent[]>(`/occurrences/${encodeURIComponent(id)}/events`, { cache: 'no-store' });
}

/** Gửi lại quy trình cho phiếu bị từ chối hoặc huỷ (lần duyệt kế tiếp). */
export function resubmitMaintenanceOccurrence(id: string, input: ResubmitMaintenanceOccurrenceRequest): Promise<MaintenanceOccurrence> {
  return request<MaintenanceOccurrence>(`/occurrences/${encodeURIComponent(id)}/resubmit`, { method: 'POST', body: JSON.stringify(input) });
}

/** Xoá một lịch. Chỉ xoá được lịch chưa sinh phiếu nào; đã có phiếu thì tạm dừng. */
export function deleteMaintenanceSchedule(id: string): Promise<void> {
  return request<void>(`/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Hoàn thành phiếu. `override: true` là quản trị đóng tay phiếu gắn quy trình khi hồ sơ chưa xong (bắt buộc kèm lý do ở `note`). */
export function completeMaintenanceOccurrence(
  id: string,
  note?: string,
  options?: { readonly override?: boolean },
): Promise<MaintenanceOccurrence> {
  return request<MaintenanceOccurrence>(`/occurrences/${id}/complete`, {
    method: 'POST',
    body: JSON.stringify({ note, ...(options?.override && { override: true }) } satisfies CompleteMaintenanceOccurrenceRequest),
  });
}

/** Thao tác mô phỏng Quy trình của chế độ dữ liệu mẫu (không có ở máy chủ thật). */
export type DemoSimulateAction = 'checklist' | 'approve' | 'reject' | 'undo';

/** Chỉ dùng ở chế độ dữ liệu mẫu: mô phỏng Quy trình làm việc trên phiếu để thử luồng đầu-cuối. */
export function simulateDemoOccurrence(id: string, input: { action: DemoSimulateAction; reason?: string }): Promise<MaintenanceOccurrence> {
  return request<MaintenanceOccurrence>(`/__demo/occurrences/${encodeURIComponent(id)}/simulate`, { method: 'POST', body: JSON.stringify(input) });
}

/** Nhân sự của tenant, cho ô chọn kỹ thuật viên chịu trách nhiệm. */
export async function loadTenantMembers(): Promise<
  readonly { userId: string; displayName: string }[]
> {
  try {
    const snapshot = await request<MaintenanceOrganizationContext>('/organization-context');
    return uniqueMembers(snapshot.members);
  } catch {
    return [];
  }
}

/** Tên đơn vị lấy từ sơ đồ tổ chức của lõi, để hiện cột “Đơn vị phụ trách”. */
export async function loadOrganizationUnitNames(): Promise<ReadonlyMap<string, string>> {
  try {
    const snapshot = await request<MaintenanceOrganizationContext>('/organization-context');
    return new Map((snapshot.units ?? []).map((unit) => [unit.id, unit.name]));
  } catch {
    return new Map();
  }
}

/**
 * Mã các thao tác Trợ lý mà người đang đăng nhập làm được: server lọc danh mục theo đúng khoá quyền của từng thao
 * tác, như danh sách khung chat nhận. Trang form nhúng dùng để biết có mở form hay báo không có quyền.
 */
export async function loadAssistantActionKeys(): Promise<ReadonlySet<string>> {
  const catalog = await request<{ actions?: readonly { key: string }[] }>('/assistant/actions', {
    cache: 'no-store',
  });
  return new Set((catalog.actions ?? []).map((action) => action.key));
}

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
export const loadMaintenanceSettings = () =>
  request<MaintenanceSettingsSnapshot>('/settings', { cache: 'no-store' });

export const saveMaintenanceSetting = (
  key: MaintenanceSettingsKey,
  value: unknown,
  expectedVersion: number,
) =>
  request<MaintenanceSettingsEntry<unknown>>(`/settings/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ value, expectedVersion }),
  });

/** Thẻ Tổng quan do chính người dùng chọn; `cardIds: null` là chưa tuỳ chỉnh. */
export const loadMyDashboardCards = () =>
  request<MaintenanceMyDashboardCards>('/me/dashboard-cards', { cache: 'no-store' });

/** Lưu thẻ của riêng mình; truyền `null` để quay về mặc định. */
export const saveMyDashboardCards = (cardIds: readonly string[] | null) =>
  request<MaintenanceMyDashboardCards>('/me/dashboard-cards', {
    method: 'PUT',
    body: JSON.stringify({ cardIds }),
  });

/** Gỡ hẳn thiết bị khỏi ma trận: xoá mọi lịch của nó. */
export const removeAssetFromMatrix = (assetCode: string) =>
  request<{ removed: number }>(`/matrix/${encodeURIComponent(assetCode)}`, { method: 'DELETE' });

/** Bảo trì ngay: đẩy hạn về hiện tại rồi chạy đúng đường sinh phiếu thường ngày. */
export const runMaintenanceNow = (assetCode: string, frequency?: MaintenanceFrequency) =>
  request<{ generated: number }>(`/matrix/${encodeURIComponent(assetCode)}/run`, {
    method: 'POST',
    body: JSON.stringify(frequency ? { frequency } : {}),
  });

/** Danh sách tệp đính kèm theo phiếu bảo trì / sự cố */
export const loadOccurrenceAttachments = (occurrenceId: string) =>
  request<OccurrenceAttachment[]>(`/occurrences/${encodeURIComponent(occurrenceId)}/attachments`);

/** Tải tệp lên: xin Presigned URL rồi PUT thẳng lên S3/MinIO */
export async function uploadOccurrenceAttachment(
  occurrenceId: string,
  file: File,
  note?: string,
): Promise<OccurrenceAttachment> {
  const created = await request<CreateOccurrenceAttachmentResponse>(
    `/occurrences/${encodeURIComponent(occurrenceId)}/attachments`,
    {
      method: 'POST',
      body: JSON.stringify({
        fileName: file.name,
        contentType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        note,
      } satisfies CreateOccurrenceAttachmentRequest),
    },
  );

  const uploaded = await fetch(created.uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!uploaded.ok) throw new Error('Không tải được tệp lên kho lưu trữ.');
  return created.attachment;
}

export const occurrenceAttachmentDownloadUrl = (occurrenceId: string, attachmentId: string) =>
  request<{ url: string }>(
    `/occurrences/${encodeURIComponent(occurrenceId)}/attachments/${attachmentId}/download`,
  );

export const removeOccurrenceAttachment = (occurrenceId: string, attachmentId: string) =>
  request<void>(
    `/occurrences/${encodeURIComponent(occurrenceId)}/attachments/${attachmentId}`,
    { method: 'DELETE' },
  );

