import type { CallPushCancelReason } from './call-push.js';
import type { CallEndReason, CallMedia, CallMode, CallParticipantStatus, CallState } from './call-signal.js';

/**
 * Cuộc gọi giữa KHÁCH và NHÂN VIÊN của SVN Connect: sự kiện tích hợp realtime-api → worker (RabbitMQ). realtime-api không chạm DB công ty nên việc
 * tra thiết bị của khách, gửi đẩy và ghi thẻ cuộc gọi vào hội thoại Connect đều do worker làm (hợp đồng đầy đủ: `ERP-local/connect-goi-hop-dong.md`).
 */
export const CONNECT_CALL_PUSH_INCOMING_EVENT = 'connect.call.push.incoming';
export const CONNECT_CALL_PUSH_CANCELLED_EVENT = 'connect.call.push.cancelled';
export const CONNECT_CALL_ENDED_EVENT = 'connect.call.ended';
/**
 * Một PHÒNG HỌP bằng link vừa đóng (hết người): realtime-api báo worker (cùng hàng đợi `connect.call.ended.v1`). Worker chỉ làm gì khi cuộc họp gắn với một hội thoại
 * Connect (`connect_schema.meetings`, migration core 0078): ghi thẻ "Biên bản họp" (thời gian, người tham gia) vào hội thoại và ghi hoạt động vào hồ sơ khách CRM.
 */
export const CONNECT_MEETING_ROOM_ENDED_EVENT = 'connect.meeting.room_ended';

/** Giá trị `type` trong gói đẩy tới thiết bị của KHÁCH (FCM data / VoIP / Web Push). */
export const CONNECT_CALL_PUSH_DATA_INCOMING = 'connect.call.incoming';
export const CONNECT_CALL_PUSH_DATA_CANCELLED = 'connect.call.cancelled';
export const CONNECT_CALL_WEB_PUSH_TYPE = 'connect.call';
export const CONNECT_CALL_WEB_PUSH_CANCEL_TYPE = 'connect.call.cancel';

/** Thẻ thông báo Web Push của một cuộc gọi đến (huỷ chuông đóng đúng thông báo này). */
export function connectCallNoticeTag(callId: string): string {
  return `connect-call:${callId}`;
}

/** Nhân viên gọi khách: đổ chuông mọi thiết bị của khách (app: FCM/VoIP; trình duyệt: Web Push). */
export interface ConnectCallPushIncomingPayload {
  readonly callId: string;
  readonly conversationId: string;
  readonly customerId: string;
  readonly tenantCode: string;
  readonly businessName: string;
  readonly media: CallMedia;
  /** Tên nhân viên gọi (cuộc nhóm: tên người vừa mời, có thể là một khách khác trong nhóm). */
  readonly fromName: string;
  readonly ringTimeoutMs: number;
  /** Hạn chuông (ISO UTC): quá hạn thì worker và app bỏ qua. */
  readonly expiresAt: string;
  /** Cuộc gọi nhóm (hội thoại nhóm hoặc được thêm vào cuộc đang diễn ra); vắng = 1-1. */
  readonly group?: boolean;
  /** Tên hội thoại nhóm (hiện ở màn đổ chuông: "<fromName> mời bạn vào cuộc gọi nhóm <tên>"). */
  readonly conversationTitle?: string | null;
}

/** Chuông của khách đã tắt (nhận/từ chối ở thiết bị khác, người gọi huỷ, hết giờ, kết thúc). */
export interface ConnectCallPushCancelledPayload {
  readonly callId: string;
  readonly customerId: string;
  readonly tenantCode: string;
  readonly reason: CallPushCancelReason;
  readonly handledBy?: 'self';
}

/** Một người trong thẻ cuộc gọi Connect: chỉ khách và nhân viên đã gọi/đã nghe (KHÔNG có danh sách nhân viên được đổ chuông). */
export interface ConnectCallEndedParticipant {
  readonly type: 'staff' | 'customer';
  readonly id: string;
  readonly status: CallParticipantStatus;
}

/**
 * Cuộc gọi Connect đã kết thúc: worker ghi MỘT tin `kind: 'call'` (idempotent theo `callId`) vào hội thoại Connect, báo realtime cho hai phía, và báo nhỡ:
 * khách nhỡ → đẩy tin "Cuộc gọi nhỡ" tới khách; nhân viên nhỡ (khách gọi không ai nghe) → thông báo hộp thư khách cho `missedStaffIds`.
 */
export interface ConnectCallEndedPayload {
  readonly callId: string;
  readonly conversationId: string;
  readonly customerId: string;
  readonly callerType: 'staff' | 'customer';
  readonly initiatorId: string;
  /** Nhân viên đã gọi / đã nghe (null khi khách gọi mà không ai nghe). */
  readonly staffId: string | null;
  readonly staffName: string | null;
  readonly customerName: string;
  readonly media: CallMedia;
  readonly startedAt: string;
  readonly answeredAt?: string;
  /** Lần đầu hai bên cùng có tiếng (như `CallEndedPayload.connectedAt`): có thì thời lượng tính từ đây. `endReason: 'join_timeout'` thì thời lượng 0. */
  readonly connectedAt?: string;
  readonly endedAt: string;
  readonly endReason: CallEndReason;
  readonly participants: readonly ConnectCallEndedParticipant[];
  /** Nhân viên được đổ chuông mà cuộc khách gọi không ai nghe (báo "Cuộc gọi nhỡ từ khách"); rỗng khi đã có người nghe. */
  readonly missedStaffIds: readonly string[];
  /* ---- Cuộc gọi nhóm (đợt 23/12). Vắng ở bản realtime-api cũ: coi như 1-1. ---- */
  /** `room` khi cuộc đã được thêm người giữa chừng. */
  readonly mode?: CallMode;
  readonly group?: boolean;
  /** Mọi khách trong cuộc (gồm `customerId`). */
  readonly customerIds?: readonly string[];
  /** Khách được mời mà không nghe máy (cuộc nhóm): đẩy "Cuộc gọi nhỡ" tới từng người. */
  readonly missedCustomerIds?: readonly string[];
  /** Tên hiển thị của người trong thẻ (khách + nhân viên đã gọi/đã vào). */
  readonly names?: Readonly<Record<string, string>>;
}

/** Một người trong phòng họp vừa đóng (gửi kèm {@link CONNECT_MEETING_ROOM_ENDED_EVENT}). `guest`: người ngoài vào bằng link khách. */
export interface ConnectMeetingRoomParticipant {
  readonly type: 'staff' | 'customer' | 'guest';
  readonly id: string;
  /** Tên tự đặt (khách vào bằng link, khách hàng Connect); nhân viên: vắng (worker tra danh bạ). */
  readonly name?: string;
  readonly joinedAt?: string;
  readonly leftAt?: string;
}

/** Phòng họp bằng link đã đóng: một phiên họp (người đầu tiên vào → người cuối cùng ra). */
export interface ConnectMeetingRoomEndedPayload {
  /** `chat_schema.meetings.id`. */
  readonly meetingId: string;
  /** Mã phòng (callId) của phiên họp này: worker idempotent theo (meetingId, callId). */
  readonly callId: string;
  readonly title: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly participants: readonly ConnectMeetingRoomParticipant[];
}

/** Meta của thẻ cuộc gọi Connect trong tin `kind: 'call'` (mở rộng `ChatCallMeta`). */
export interface ConnectCallCardMeta {
  readonly callId: string;
  readonly media: CallMedia;
  /** `room`: cuộc đã được thêm người (cuộc nhóm). Bản cũ luôn `pair`. */
  readonly mode: 'pair' | 'room';
  readonly initiatorId: string;
  readonly startedAt: string;
  readonly answeredAt: string | null;
  readonly endedAt: string;
  readonly durationSeconds: number;
  readonly endReason: CallEndReason;
  readonly participants: readonly { readonly userId: string; readonly status: CallParticipantStatus }[];
  readonly callerType: 'staff' | 'customer';
  readonly staffName: string | null;
  /** Thẻ của cuộc gọi NHÓM: vẽ "Cuộc gọi nhóm · n người" thay cho "Cuộc gọi đến/đi". Vắng = 1-1. */
  readonly group?: boolean;
  /** Số người đã vào cuộc (cuộc nhóm). */
  readonly joinedCount?: number;
  /** Tên người trong thẻ (cuộc nhóm), theo `participants[].userId`. */
  readonly names?: Readonly<Record<string, string>>;
}

/**
 * KHÁCH vào phòng họp của một cuộc họp gắn hội thoại Connect (mẫu màn 14): socket khách `connect.meeting.join` `{ meetingId }` (ack `CallAck`) hoặc REST
 * `POST /api/connect/v1/calls/meetings/:meetingId/join` → {@link CallStartResponse} (có thẻ LiveKit luôn). `meetingId` là id cuộc họp Connect
 * (`ConnectMeetingView.id`). Phòng chưa có nhân viên nào: `not_started` (giao diện chờ rồi thử lại). Rời/nhịp tim/xin lại thẻ: các đường `calls/:callId/*` sẵn có.
 */
export const CONNECT_MEETING_JOIN_CLIENT_EVENT = 'connect.meeting.join';

/** Đường REST khách vào phòng họp. */
export function connectMeetingJoinPath(meetingId: string): string {
  return `/api/connect/v1/calls/meetings/${encodeURIComponent(meetingId)}/join`;
}

/** Nhặt cuộc gọi đang đổ chuông của khách (`GET /api/connect/v1/calls/ringing`). */
export interface ConnectCallRingingItem {
  readonly call: CallState;
  readonly ringTimeoutMs: number;
  readonly ringOn: 'all';
}
