import type { CallPushCancelReason } from './call-push.js';
import type { CallEndReason, CallMedia, CallParticipantStatus, CallState } from './call-signal.js';

/**
 * Cuộc gọi giữa KHÁCH và NHÂN VIÊN của SVN Connect: sự kiện tích hợp realtime-api → worker (RabbitMQ). realtime-api không chạm DB công ty nên việc
 * tra thiết bị của khách, gửi đẩy và ghi thẻ cuộc gọi vào hội thoại Connect đều do worker làm (hợp đồng đầy đủ: `ERP-local/connect-goi-hop-dong.md`).
 */
export const CONNECT_CALL_PUSH_INCOMING_EVENT = 'connect.call.push.incoming';
export const CONNECT_CALL_PUSH_CANCELLED_EVENT = 'connect.call.push.cancelled';
export const CONNECT_CALL_ENDED_EVENT = 'connect.call.ended';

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
  /** Tên nhân viên gọi. */
  readonly fromName: string;
  readonly ringTimeoutMs: number;
  /** Hạn chuông (ISO UTC): quá hạn thì worker và app bỏ qua. */
  readonly expiresAt: string;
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
}

/** Meta của thẻ cuộc gọi Connect trong tin `kind: 'call'` (mở rộng `ChatCallMeta`). */
export interface ConnectCallCardMeta {
  readonly callId: string;
  readonly media: CallMedia;
  readonly mode: 'pair';
  readonly initiatorId: string;
  readonly startedAt: string;
  readonly answeredAt: string | null;
  readonly endedAt: string;
  readonly durationSeconds: number;
  readonly endReason: CallEndReason;
  readonly participants: readonly { readonly userId: string; readonly status: CallParticipantStatus }[];
  readonly callerType: 'staff' | 'customer';
  readonly staffName: string | null;
}

/** Nhặt cuộc gọi đang đổ chuông của khách (`GET /api/connect/v1/calls/ringing`). */
export interface ConnectCallRingingItem {
  readonly call: CallState;
  readonly ringTimeoutMs: number;
  readonly ringOn: 'all';
}
