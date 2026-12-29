/**
 * `userId` của bao thư gửi tới CẢ phòng công ty (không dành riêng ai: tín hiệu "khách nhắn, tải lại" `connect.staff.changed`, `authorization.changed`).
 * Không được để rỗng: máy khách (`parseRealtimeEventEnvelope`) bỏ bao thư có `userId` rỗng nên trước đây nhân viên không nhận tín hiệu tin khách, phải F5.
 */
export const REALTIME_TENANT_BROADCAST_USER_ID = '*';

export const REALTIME_SERVER_EVENTS = [
  'session.ready',
  'session.expiring',
  'session.revoked',
  'notification.created',
  'notification.updated',
  'notification.read',
  'notification.summary-updated',
  'workspace.chat.changed',
  'workspace.chat.typing',
  'procedure.comment.changed',
  'procedure.comment.typing',
  'procedure.instance.changed',
  'authorization.changed',
  'social.feed.changed',
  // Chat nội bộ của core và trạng thái trực tuyến: không thuộc chuỗi thông báo có thứ tự.
  'core.chat.changed',
  'core.chat.typing',
  'core.presence.changed',
  // Cuộc gọi thoại/video (tín hiệu tạm, xem call-signal.ts).
  'call.incoming',
  'call.state',
  // ERP Connect (chat với khách): tín hiệu tới KHÁCH (phòng riêng của khách), tín hiệu tới nhân viên, và "đang nhập" của khách. Chỉ mang id.
  'connect.customer.changed',
  'connect.staff.changed',
  'connect.typing',
  // ERP Connect: khách vừa trực tuyến/rời mạng (chỉ tới nhân viên của khách đó, theo cài đặt riêng tư của khách).
  'connect.presence.changed',
  // Cầu nối tài khoản ERP: sự kiện cuộc gọi PHÍA KHÁCH của chính mình ở doanh nghiệp khác, bọc tên riêng (không lẫn với `call.*` của chat nội bộ).
  'connect.partner.call',
] as const;

export type RealtimeServerEvent = (typeof REALTIME_SERVER_EVENTS)[number];

/**
 * Vai trò, quyền hay người dùng của công ty vừa đổi (sự kiện `core.authorization.changed`), gửi cho mọi phiên của
 * công ty. Không mang quyền của ai: trình duyệt nhận thì tự hỏi lại ERP quyền của chính người đang đăng nhập.
 */
export interface AuthorizationChangedSignal {
  readonly revision: string;
}

/**
 * Tín hiệu "luồng chat có thay đổi" gửi tới từng thành viên dự án.
 *
 * Chỉ mang định danh, không mang nội dung tin: người nhận gọi lại API chat (có
 * kiểm quyền) để lấy dữ liệu, nên nội dung không đi qua broker và Redis, và
 * tin bị sửa/thu hồi không bao giờ lệch với bản trong CSDL.
 */
export interface WorkspaceChatSignal {
  readonly channelId: string;
  readonly entityType: 'project' | 'work_item';
  readonly entityId: string;
  readonly projectId: string;
  /**
   * Tin bị đổi. Với `read` là tin MỚI NHẤT mà `actorUserId` vừa đọc tới, để người
   * khác cập nhật "đã xem" ngay mà không phải tải lại cả luồng. Với `prefs` không có tin: chuỗi rỗng.
   */
  readonly messageId: string;
  /**
   * `prefs`: người dùng vừa đổi tuỳ chọn riêng của kênh (ghim, tắt thông báo, chưa đọc, ẩn, xoá hội thoại, đánh dấu đã đọc). Chỉ gửi
   * cho CHÍNH `actorUserId` (các thiết bị khác của họ), không mang nội dung và không làm đổi luồng tin.
   */
  readonly change: 'created' | 'edited' | 'deleted' | 'read' | 'prefs';
  readonly actorUserId: string;
}

/**
 * "Đang nhập": tín hiệu tạm, không lưu ở đâu cả. Người nhận tự hết hiệu lực sau
 * vài giây nếu không có tín hiệu mới.
 */
export interface WorkspaceChatTyping {
  readonly entityType: 'project' | 'work_item';
  readonly entityId: string;
  /** Người đang gõ, do máy chủ gắn từ phiên đăng nhập, không lấy từ client. */
  readonly userId: string;
  /** `false` khi người đó xoá hết nội dung hoặc đã gửi. */
  readonly typing: boolean;
}

/**
 * Hồ sơ quy trình có trao đổi mới. Gửi vào PHÒNG của hồ sơ (không gửi từng người): người tham gia
 * hồ sơ được suy ra động từ RACI, chức danh, đơn vị, ủy quyền nên không liệt kê được lúc ghi.
 * Chỉ mang id; người nhận gọi lại API có kiểm quyền. Với sự kiện theo phòng, `userId` của bao thư
 * là người thực hiện chứ không phải người nhận.
 */
export interface ProcedureCommentSignal {
  readonly instanceId: string;
  readonly activityId: string;
  readonly actorUserId: string;
}

/**
 * Hồ sơ quy trình vừa đổi (duyệt, trả về, hoàn duyệt, huỷ, bước Tài chính...). Cũng gửi vào PHÒNG của hồ sơ và
 * chỉ mang id; người đang mở hồ sơ gọi lại API có kiểm quyền. `actorUserId` là `system` khi không do ai bấm.
 */
export interface ProcedureInstanceSignal {
  readonly instanceId: string;
  readonly actorUserId: string;
}

/** "Đang nhập" ở một hồ sơ quy trình; tín hiệu tạm, theo phòng của hồ sơ. */
export interface ProcedureTypingSignal {
  readonly instanceId: string;
  /** Người gõ, do máy chủ gắn từ phiên đăng nhập. */
  readonly userId: string;
  readonly typing: boolean;
}

/** Client xin vào / rời phòng của một hồ sơ (sự kiện `procedure.subscribe` / `procedure.unsubscribe`). */
export interface ProcedureRoomMessage {
  readonly instanceId: string;
}

/** Client báo đang gõ ở hồ sơ (sự kiện `procedure.typing`); phải đã vào phòng của hồ sơ đó. */
export interface ProcedureTypingMessage {
  readonly instanceId: string;
  readonly typing: boolean;
}

/** Nội dung client gửi lên qua socket để báo mình đang gõ (tên sự kiện `chat.typing`). */
export interface ChatTypingMessage {
  readonly entityType: 'project' | 'work_item';
  readonly entityId: string;
  readonly typing: boolean;
}

export interface RealtimeEventEnvelope<TData = unknown> {
  readonly id: string;
  readonly event: RealtimeServerEvent;
  readonly version: 1;
  readonly tenantId: string;
  readonly userId: string;
  readonly sequence: number;
  readonly occurredAt: string;
  readonly data: TData;
}

export type NotificationPriority =
  | 'required'
  | 'actionable'
  | 'informational';

export type NotificationModule =
  | 'identity'
  | 'procedure'
  | 'workspace'
  | 'hrm'
  | 'finance'
  | 'inventory'
  | 'maintenance'
  | 'social'
  | 'crm'
  | 'correspondence'
  | 'chat'
  | 'calendar'
  | 'mail'
  /** Ứng dụng di động: chỉ nhóm "Cập nhật ứng dụng" (đẩy FCM khi có bản app mới, không vào chuông). */
  | 'app';

export interface NotificationRecord {
  readonly id: string;
  readonly module: NotificationModule;
  readonly category: string;
  readonly priority: NotificationPriority;
  readonly title: string;
  readonly body: string;
  readonly deepLink?: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly aggregateCount: number;
  readonly readAt?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sequence: number;
}

/** Một nhóm thông báo (module + loại) mà người dùng hiện có ít nhất một thông báo. */
export interface NotificationGroup {
  readonly module: NotificationModule;
  readonly category: string;
}

export interface NotificationPreference {
  readonly module: NotificationModule;
  readonly category: string;
  readonly priority: NotificationPriority;
  readonly feedEnabled: boolean;
  readonly toastEnabled: boolean;
}

export interface NotificationSummary {
  readonly unreadCount: number;
  readonly lastSequence: number;
}

/**
 * Dữ liệu của sự kiện `notification.summary-updated`. `removedNotificationIds` (có khi thông báo bị XOÁ khỏi danh sách vì việc đã
 * xong, xem `NotificationResolutionRule`) là id các thông báo vừa mất của người nhận này: máy khách gỡ đúng các dòng đó và số
 * chưa đọc lấy từ `summary`. Vắng mặt khi sự kiện chỉ đổi số đếm (đọc hết, hết hạn).
 */
export interface NotificationSummaryUpdatedData {
  readonly summary: NotificationSummary;
  readonly removedNotificationIds?: readonly string[];
}

export interface NotificationSyncResult {
  readonly resetRequired: boolean;
  readonly events: readonly RealtimeEventEnvelope[];
  readonly summary: NotificationSummary;
}

const eventNames = new Set<string>(REALTIME_SERVER_EVENTS);

export function parseRealtimeEventEnvelope<TData = unknown>(
  value: unknown,
): RealtimeEventEnvelope<TData> {
  if (!isRecord(value)) throw new TypeError('envelope must be an object');
  requireText(value.id, 'id');
  requireText(value.tenantId, 'tenantId');
  requireText(value.userId, 'userId');
  if (!eventNames.has(String(value.event))) {
    throw new TypeError('event is not supported');
  }
  if (value.version !== 1) throw new TypeError('version must be 1');
  if (!Number.isSafeInteger(value.sequence) || Number(value.sequence) < 1) {
    throw new TypeError('sequence must be a positive safe integer');
  }
  requireText(value.occurredAt, 'occurredAt');
  if (Number.isNaN(Date.parse(String(value.occurredAt)))) {
    throw new TypeError('occurredAt must be an ISO date');
  }
  if (!('data' in value)) throw new TypeError('data is required');
  return value as unknown as RealtimeEventEnvelope<TData>;
}

/**
 * Mục "cả phân hệ": một dòng tuỳ chọn của người dùng mang `category = '*'` áp cho mọi loại thông báo của phân hệ chưa có dòng riêng (kể
 * cả loại thêm về sau). Tắt cả phân hệ: thông báo thông tin không vào trung tâm và không popup; thông báo "cần xử lý" vẫn vào trung tâm
 * (chỉ tắt popup); thông báo bắt buộc luôn hiện.
 */
export const NOTIFICATION_MODULE_PREFERENCE_CATEGORY = '*';

/** Tuỳ chọn áp cho một thông báo: dòng riêng của loại đó, không có thì dòng "cả phân hệ". */
export function findNotificationPreference(
  preferences: readonly NotificationPreference[],
  module: NotificationModule,
  category: string,
): NotificationPreference | undefined {
  return (
    preferences.find((item) => item.module === module && item.category === category) ??
    preferences.find((item) => item.module === module && item.category === NOTIFICATION_MODULE_PREFERENCE_CATEGORY)
  );
}

/** Một loại thông báo mà hệ thống có thể phát (module + loại + độ ưu tiên), để màn tuỳ chọn liệt kê đủ kể cả loại chưa từng nhận. */
export interface NotificationPreferenceCatalogItem {
  readonly module: NotificationModule;
  readonly category: string;
  readonly priority: NotificationPriority;
}

export function normalizeNotificationPreference(
  preference: NotificationPreference,
): NotificationPreference {
  if (preference.priority === 'required') {
    return { ...preference, feedEnabled: true, toastEnabled: true };
  }
  if (preference.priority === 'actionable') {
    return { ...preference, feedEnabled: true };
  }
  return { ...preference };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireText(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${field} must be a non-empty string`);
  }
}
