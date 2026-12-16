import type {
  CalendarDispatchHistory,
  ApproveCalendarFleetRequest,
  ApproveCalendarFleetRequestsBatch,
  CalendarFleetRequest,
  CalendarFleetRequestSettings,
  CalendarFleetRequestsResponse,
  CalendarFleetRequestView,
  DecideCalendarFleetRequest,
  SaveCalendarFleetRequest,
  UpdateCalendarFleetRequestSettings,
  CalendarAttendeeGroup,
  CalendarDispatch,
  CalendarDispatchesResponse,
  CalendarEvent,
  CalendarFleet,
  CalendarItemsQuery,
  CalendarItemsResponse,
  CalendarPeopleTree,
  CalendarPendingResponse,
  CalendarResponse,
  CalendarRoomBookingsResponse,
  CalendarRoomConflict,
  CalendarScope,
  CalendarSettings,
  SaveCalendarAttendeeGroupRequest,
  SaveCalendarDispatchBatchRequest,
  SaveCalendarDispatchRequest,
  SaveCalendarDriverRequest,
  SaveCalendarEventRequest,
  SaveCalendarEventTypeRequest,
  SaveCalendarRoomRequest,
  SaveCalendarToolRequest,
  SaveCalendarVehicleRequest,
  UpdateCalendarSettingsRequest,
} from '@enterprise-platform/contracts-calendar';
import { authFetch } from '@enterprise-platform/shared-ui';

/** Client gọi API Lịch biểu của core (`/api/platform/v1/calendar`). Ghi gắn CSRF tự động qua `authFetch`. */

export const CALENDAR_API_ROOT = '/api/platform/v1/calendar';

export class CalendarApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Mã lỗi của máy chủ, vd `ROOM_CONFLICT`. */
    readonly code?: string,
    readonly conflicts?: CalendarRoomConflict['conflicts'],
  ) {
    super(message);
    this.name = 'CalendarApiError';
  }
}

export const isFleetConflict = (error: unknown): error is CalendarApiError => error instanceof CalendarApiError && error.code === 'FLEET_CONFLICT';

export const isRoomConflict = (error: unknown): error is CalendarApiError => error instanceof CalendarApiError && error.code === 'ROOM_CONFLICT';

interface ErrorPayload {
  readonly message?: string | string[] | { readonly message?: string; readonly code?: string; readonly conflicts?: CalendarRoomConflict['conflicts'] };
  readonly code?: string;
  readonly conflicts?: CalendarRoomConflict['conflicts'];
}

/** Đọc lỗi của máy chủ: Nest có thể đặt `code`/`conflicts` ở gốc hoặc trong `message`. */
export function parseError(status: number, payload: ErrorPayload): CalendarApiError {
  const inner = payload.message && typeof payload.message === 'object' && !Array.isArray(payload.message) ? payload.message : undefined;
  const text = Array.isArray(payload.message) ? payload.message[0] : typeof payload.message === 'string' ? payload.message : inner?.message;
  const code = payload.code ?? inner?.code;
  const conflicts = payload.conflicts ?? inner?.conflicts;
  if (status === 401) return new CalendarApiError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.', 401, code);
  if (status === 403) return new CalendarApiError(text || 'Bạn không có quyền thực hiện thao tác này.', 403, code);
  return new CalendarApiError(text || `Máy chủ trả về lỗi (HTTP ${status}).`, status, code, conflicts);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await authFetch(path, { cache: 'no-store', ...init });
  if (!response.ok) throw parseError(response.status, (await response.json().catch(() => ({}))) as ErrorPayload);
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

const id = (value: string) => encodeURIComponent(value);

/** Máy chủ có thể trả mảng trần hoặc bọc trong một khoá; chấp nhận cả hai. */
function listOf<T>(payload: unknown, key: string): T[] {
  if (Array.isArray(payload)) return payload as T[];
  const inner = (payload as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(inner) ? (inner as T[]) : [];
}

export interface CalendarApi {
  scope(): Promise<CalendarScope>;
  peopleTree(): Promise<CalendarPeopleTree>;
  items(query: CalendarItemsQuery): Promise<CalendarItemsResponse>;
  /** Đơn nghỉ và công tác chưa duyệt của những người đang xem (cột "Chờ duyệt"); chỉ đọc, không có `typeIds`. */
  pending(query: Omit<CalendarItemsQuery, 'typeIds'>): Promise<CalendarPendingResponse>;
  event(eventId: string): Promise<CalendarEvent>;
  createEvent(body: SaveCalendarEventRequest): Promise<CalendarEvent>;
  updateEvent(eventId: string, body: SaveCalendarEventRequest): Promise<CalendarEvent>;
  /** `occurrenceStart` có thì chỉ xoá lần lặp đó, bỏ trống thì xoá cả chuỗi. */
  deleteEvent(eventId: string, occurrenceStart?: string | null): Promise<void>;
  respond(eventId: string, response: CalendarResponse): Promise<CalendarEvent | void>;
  roomBookings(from: string, to: string, roomIds?: readonly string[]): Promise<CalendarRoomBookingsResponse>;
  settings(): Promise<CalendarSettings>;
  updateSettings(body: UpdateCalendarSettingsRequest): Promise<CalendarSettings | void>;
  saveEventType(body: SaveCalendarEventTypeRequest): Promise<unknown>;
  deleteEventType(typeId: string): Promise<void>;
  saveRoom(body: SaveCalendarRoomRequest): Promise<unknown>;
  deleteRoom(roomId: string): Promise<void>;
  saveTool(body: SaveCalendarToolRequest): Promise<unknown>;
  deleteTool(toolId: string): Promise<void>;
  fleet(): Promise<CalendarFleet>;
  saveVehicle(body: SaveCalendarVehicleRequest): Promise<unknown>;
  deleteVehicle(vehicleId: string): Promise<void>;
  saveDriver(body: SaveCalendarDriverRequest): Promise<unknown>;
  deleteDriver(driverId: string): Promise<void>;
  dispatches(from: string, to: string, vehicleIds?: readonly string[]): Promise<CalendarDispatchesResponse>;
  createDispatch(body: SaveCalendarDispatchRequest): Promise<CalendarDispatch>;
  /** Điều xe cho nhiều khoảng thời gian một lượt (mỗi khoảng một lịch; tất cả hoặc không). */
  createDispatches(body: SaveCalendarDispatchBatchRequest): Promise<CalendarDispatchesResponse>;
  updateDispatch(dispatchId: string, body: SaveCalendarDispatchRequest): Promise<CalendarDispatch>;
  /** Huỷ chuyến; chuyến đã duyệt từ đăng ký xe phải kèm lý do (lịch sử điều chỉnh). */
  cancelDispatch(dispatchId: string, reason?: string): Promise<void>;
  restoreDispatch(dispatchId: string, reason?: string): Promise<CalendarDispatch>;
  /** Lịch sử điều chỉnh của một chuyến (mức đầy đủ hoặc cơ bản theo người xem). */
  dispatchHistory(dispatchId: string): Promise<CalendarDispatchHistory>;
  /** Đăng ký xe: `mine` (của tôi), `queue` (chờ duyệt, kèm đăng ký trùng giờ; người duyệt), `all` (lịch sử; người duyệt). */
  fleetRequests(view: CalendarFleetRequestView, filter?: { readonly status?: readonly string[]; readonly from?: string; readonly to?: string }): Promise<CalendarFleetRequestsResponse>;
  fleetRequest(requestId: string): Promise<CalendarFleetRequest>;
  createFleetRequest(body: SaveCalendarFleetRequest): Promise<CalendarFleetRequest>;
  updateFleetRequest(requestId: string, body: SaveCalendarFleetRequest): Promise<CalendarFleetRequest>;
  cancelFleetRequest(requestId: string): Promise<CalendarFleetRequest>;
  approveFleetRequest(requestId: string, body: ApproveCalendarFleetRequest): Promise<CalendarFleetRequest>;
  approveFleetRequests(body: ApproveCalendarFleetRequestsBatch): Promise<CalendarFleetRequestsResponse>;
  rejectFleetRequest(requestId: string, body: DecideCalendarFleetRequest): Promise<CalendarFleetRequest>;
  returnFleetRequest(requestId: string, body: DecideCalendarFleetRequest): Promise<CalendarFleetRequest>;
  fleetRequestSettings(): Promise<CalendarFleetRequestSettings>;
  updateFleetRequestSettings(body: UpdateCalendarFleetRequestSettings): Promise<CalendarFleetRequestSettings>;
  attendeeGroups(): Promise<CalendarAttendeeGroup[]>;
  saveAttendeeGroup(body: SaveCalendarAttendeeGroupRequest): Promise<CalendarAttendeeGroup>;
  deleteAttendeeGroup(groupId: string): Promise<void>;
  /**
   * Tạo phòng họp bằng link (API Họp trực tuyến của core) cho lịch Online: tên = tiêu đề lịch, giờ = giờ lịch. KHÔNG gửi người tham gia: Lịch biểu tự
   * thông báo người tham dự, phòng họp không báo thêm. Trả link phòng để điền vào "Đường dẫn họp trực tuyến". Vắng (bản giả trong test) thì ẩn nút.
   */
  createMeetingRoom?(input: CreateMeetingRoomRequest): Promise<{ readonly url: string }>;
}

/** `POST /api/platform/v1/meetings` (hợp đồng ở contracts-chat `CreateMeetingRequest`, không import để Lịch không phụ thuộc chat). */
export const MEETINGS_API_ROOT = '/api/platform/v1/meetings';
export interface CreateMeetingRoomRequest {
  readonly title: string;
  readonly scheduledAt?: string;
  readonly endAt?: string;
}

function itemsQueryString(query: CalendarItemsQuery): string {
  const params = new URLSearchParams({ from: query.from, to: query.to });
  if (query.userIds?.length) params.set('userIds', query.userIds.join(','));
  if (query.sources?.length) params.set('sources', query.sources.join(','));
  if (query.typeIds?.length) params.set('typeIds', query.typeIds.join(','));
  return params.toString();
}

export const calendarApi: CalendarApi = {
  createMeetingRoom: async (input) => {
    const meeting = await request<{ url?: unknown; path?: unknown; code?: unknown } | undefined>(MEETINGS_API_ROOT, json('POST', input));
    const url = typeof meeting?.url === 'string' && meeting.url ? meeting.url : typeof meeting?.path === 'string' && typeof window !== 'undefined' ? `${window.location.origin}${meeting.path}` : '';
    if (!url) throw new CalendarApiError('Máy chủ trả về dữ liệu phòng họp không hợp lệ.', 502);
    return { url };
  },
  scope: () => request<CalendarScope>(`${CALENDAR_API_ROOT}/scope`),
  peopleTree: () => request<CalendarPeopleTree>(`${CALENDAR_API_ROOT}/people-tree`),
  items: (query) => request<CalendarItemsResponse>(`${CALENDAR_API_ROOT}/items?${itemsQueryString(query)}`),
  pending: (query) => request<CalendarPendingResponse>(`${CALENDAR_API_ROOT}/pending?${itemsQueryString(query)}`),
  event: (eventId) => request<CalendarEvent>(`${CALENDAR_API_ROOT}/events/${id(eventId)}`),
  createEvent: (body) => request<CalendarEvent>(`${CALENDAR_API_ROOT}/events`, json('POST', body)),
  updateEvent: (eventId, body) => request<CalendarEvent>(`${CALENDAR_API_ROOT}/events/${id(eventId)}`, json('PUT', body)),
  deleteEvent: (eventId, occurrenceStart) =>
    request<void>(`${CALENDAR_API_ROOT}/events/${id(eventId)}${occurrenceStart ? `?occurrenceStart=${id(occurrenceStart)}` : ''}`, { method: 'DELETE' }),
  respond: (eventId, response) => request<CalendarEvent | void>(`${CALENDAR_API_ROOT}/events/${id(eventId)}/respond`, json('POST', { response })),
  roomBookings: (from, to, roomIds) => {
    const params = new URLSearchParams({ from, to });
    if (roomIds?.length) params.set('roomIds', roomIds.join(','));
    return request<CalendarRoomBookingsResponse>(`${CALENDAR_API_ROOT}/rooms/bookings?${params.toString()}`);
  },
  settings: () => request<CalendarSettings>(`${CALENDAR_API_ROOT}/settings`),
  updateSettings: (body) => request<CalendarSettings | void>(`${CALENDAR_API_ROOT}/settings`, json('PUT', body)),
  saveEventType: (body) =>
    body.id
      ? request(`${CALENDAR_API_ROOT}/settings/event-types/${id(body.id)}`, json('PUT', body))
      : request(`${CALENDAR_API_ROOT}/settings/event-types`, json('POST', body)),
  deleteEventType: (typeId) => request<void>(`${CALENDAR_API_ROOT}/settings/event-types/${id(typeId)}`, { method: 'DELETE' }),
  saveRoom: (body) =>
    body.id ? request(`${CALENDAR_API_ROOT}/settings/rooms/${id(body.id)}`, json('PUT', body)) : request(`${CALENDAR_API_ROOT}/settings/rooms`, json('POST', body)),
  deleteRoom: (roomId) => request<void>(`${CALENDAR_API_ROOT}/settings/rooms/${id(roomId)}`, { method: 'DELETE' }),
  saveTool: (body) =>
    body.id ? request(`${CALENDAR_API_ROOT}/settings/tools/${id(body.id)}`, json('PUT', body)) : request(`${CALENDAR_API_ROOT}/settings/tools`, json('POST', body)),
  deleteTool: (toolId) => request<void>(`${CALENDAR_API_ROOT}/settings/tools/${id(toolId)}`, { method: 'DELETE' }),
  fleet: () => request<CalendarFleet>(`${CALENDAR_API_ROOT}/fleet`),
  saveVehicle: (body) =>
    body.id ? request(`${CALENDAR_API_ROOT}/fleet/vehicles/${id(body.id)}`, json('PUT', body)) : request(`${CALENDAR_API_ROOT}/fleet/vehicles`, json('POST', body)),
  deleteVehicle: (vehicleId) => request<void>(`${CALENDAR_API_ROOT}/fleet/vehicles/${id(vehicleId)}`, { method: 'DELETE' }),
  saveDriver: (body) =>
    body.id ? request(`${CALENDAR_API_ROOT}/fleet/drivers/${id(body.id)}`, json('PUT', body)) : request(`${CALENDAR_API_ROOT}/fleet/drivers`, json('POST', body)),
  deleteDriver: (driverId) => request<void>(`${CALENDAR_API_ROOT}/fleet/drivers/${id(driverId)}`, { method: 'DELETE' }),
  dispatches: (from, to, vehicleIds) => {
    const params = new URLSearchParams({ from, to });
    if (vehicleIds?.length) params.set('vehicleIds', vehicleIds.join(','));
    return request<CalendarDispatchesResponse>(`${CALENDAR_API_ROOT}/fleet/dispatches?${params.toString()}`);
  },
  createDispatches: (body) => request<CalendarDispatchesResponse>(`${CALENDAR_API_ROOT}/fleet/dispatches/batch`, json('POST', body)),
  createDispatch: (body) => request<CalendarDispatch>(`${CALENDAR_API_ROOT}/fleet/dispatches`, json('POST', body)),
  updateDispatch: (dispatchId, body) => request<CalendarDispatch>(`${CALENDAR_API_ROOT}/fleet/dispatches/${id(dispatchId)}`, json('PUT', body)),
  cancelDispatch: (dispatchId, reason) => request<void>(`${CALENDAR_API_ROOT}/fleet/dispatches/${id(dispatchId)}`, json('DELETE', { reason: reason ?? null })),
  restoreDispatch: (dispatchId, reason) => request<CalendarDispatch>(`${CALENDAR_API_ROOT}/fleet/dispatches/${id(dispatchId)}/restore`, json('POST', { reason: reason ?? null })),
  dispatchHistory: (dispatchId) => request<CalendarDispatchHistory>(`${CALENDAR_API_ROOT}/fleet/dispatches/${id(dispatchId)}/history`),
  fleetRequests: (view, filter) => {
    const params = new URLSearchParams({ view });
    if (filter?.status?.length) params.set('status', filter.status.join(','));
    if (filter?.from) params.set('from', filter.from);
    if (filter?.to) params.set('to', filter.to);
    return request<CalendarFleetRequestsResponse>(`${CALENDAR_API_ROOT}/fleet/requests?${params.toString()}`);
  },
  fleetRequest: (requestId) => request<CalendarFleetRequest>(`${CALENDAR_API_ROOT}/fleet/requests/${id(requestId)}`),
  createFleetRequest: (body) => request<CalendarFleetRequest>(`${CALENDAR_API_ROOT}/fleet/requests`, json('POST', body)),
  updateFleetRequest: (requestId, body) => request<CalendarFleetRequest>(`${CALENDAR_API_ROOT}/fleet/requests/${id(requestId)}`, json('PUT', body)),
  cancelFleetRequest: (requestId) => request<CalendarFleetRequest>(`${CALENDAR_API_ROOT}/fleet/requests/${id(requestId)}/cancel`, { method: 'POST' }),
  approveFleetRequest: (requestId, body) => request<CalendarFleetRequest>(`${CALENDAR_API_ROOT}/fleet/requests/${id(requestId)}/approve`, json('POST', body)),
  approveFleetRequests: (body) => request<CalendarFleetRequestsResponse>(`${CALENDAR_API_ROOT}/fleet/requests/approve-batch`, json('POST', body)),
  rejectFleetRequest: (requestId, body) => request<CalendarFleetRequest>(`${CALENDAR_API_ROOT}/fleet/requests/${id(requestId)}/reject`, json('POST', body)),
  returnFleetRequest: (requestId, body) => request<CalendarFleetRequest>(`${CALENDAR_API_ROOT}/fleet/requests/${id(requestId)}/return`, json('POST', body)),
  fleetRequestSettings: () => request<CalendarFleetRequestSettings>(`${CALENDAR_API_ROOT}/fleet/request-settings`),
  updateFleetRequestSettings: (body) => request<CalendarFleetRequestSettings>(`${CALENDAR_API_ROOT}/fleet/request-settings`, json('PUT', body)),
  attendeeGroups: async () => listOf<CalendarAttendeeGroup>(await request<unknown>(`${CALENDAR_API_ROOT}/attendee-groups`), 'groups'),
  saveAttendeeGroup: (body) =>
    body.id
      ? request<CalendarAttendeeGroup>(`${CALENDAR_API_ROOT}/attendee-groups/${id(body.id)}`, json('PUT', body))
      : request<CalendarAttendeeGroup>(`${CALENDAR_API_ROOT}/attendee-groups`, json('POST', body)),
  deleteAttendeeGroup: (groupId) => request<void>(`${CALENDAR_API_ROOT}/attendee-groups/${id(groupId)}`, { method: 'DELETE' }),
};
