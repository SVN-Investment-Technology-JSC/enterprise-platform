/**
 * Hợp đồng cuộc gọi thoại/video trong chat nội bộ (tín hiệu WebRTC qua realtime-api).
 *
 * Thiết kế để MỞ RỘNG: giao diện chỉ biết "cuộc gọi có danh sách người tham gia và trạng thái". Hôm nay gọi nhóm nhỏ chạy bằng mesh
 * (mỗi cặp một kết nối WebRTC, tối đa `maxParticipants`); sau này họp đông người đổi sang máy chủ SFU (LiveKit) thì cùng các sự kiện
 * này vẫn dùng được: `call.incoming` / `call.state` giữ nguyên, chỉ `call.signal` được thay bằng việc lấy thẻ vào phòng SFU
 * (xem docs/internal-calls.md). Mọi tín hiệu là tạm thời, không ghi DB.
 */

export type CallMedia = 'audio' | 'video';

/** Trạng thái của MỘT người trong cuộc gọi. */
export const CALL_PARTICIPANT_STATUSES = ['invited', 'joined', 'declined', 'missed', 'left', 'busy'] as const;
export type CallParticipantStatus = (typeof CALL_PARTICIPANT_STATUSES)[number];

/** Trạng thái của cả cuộc gọi: đang đổ chuông (chưa ai nhận), đang diễn ra, đã kết thúc. */
export type CallStatus = 'ringing' | 'active' | 'ended';

/** Lý do cuộc gọi kết thúc, cho giao diện chọn câu chữ ("Cuộc gọi nhỡ", "Người gọi đã huỷ"...). */
export type CallEndReason = 'hangup' | 'cancelled' | 'declined' | 'timeout' | 'busy' | 'disconnected';

export interface CallParticipant {
  readonly userId: string;
  readonly status: CallParticipantStatus;
}

/** Ảnh chụp trạng thái cuộc gọi (sự kiện `call.state`, và phần thân của `call.incoming`). Máy chủ là nguồn sự thật. */
export interface CallState {
  readonly callId: string;
  readonly conversationId: string;
  readonly media: CallMedia;
  /** Người bấm gọi. */
  readonly initiatorId: string;
  readonly status: CallStatus;
  readonly participants: readonly CallParticipant[];
  /** Số người tối đa cùng lúc (mesh); vượt thì không mời thêm. */
  readonly maxParticipants: number;
  readonly startedAt: string;
  /** Lúc có người nhận đầu tiên. */
  readonly answeredAt?: string;
  readonly endedAt?: string;
  readonly endReason?: CallEndReason;
}

/** Sự kiện máy chủ → client (tên sự kiện socket, đồng thời là `event` của bao thư). */
export const CALL_INCOMING_EVENT = 'call.incoming';
export const CALL_STATE_EVENT = 'call.state';
export const CALL_SIGNAL_EVENT = 'call.signal';

/** Cuộc gọi đến: chỉ gửi cho người được mời; kèm thời gian chuông tối đa để giao diện tự tắt. */
export interface CallIncoming {
  readonly call: CallState;
  readonly ringTimeoutMs: number;
}

/** Tin WebRTC chuyển tiếp giữa hai người tham gia (offer/answer/candidate). Người gửi do máy chủ gắn, không lấy từ client. */
export interface CallSignal {
  readonly callId: string;
  readonly from: string;
  readonly kind: 'offer' | 'answer' | 'candidate';
  /** SDP (offer/answer). */
  readonly sdp?: string;
  /** ICE candidate dạng JSON (RTCIceCandidateInit). */
  readonly candidate?: CallIceCandidate;
}

export interface CallIceCandidate {
  readonly candidate: string;
  readonly sdpMid?: string | null;
  readonly sdpMLineIndex?: number | null;
  readonly usernameFragment?: string | null;
}

/** Tên sự kiện client → máy chủ. Mỗi sự kiện có `ack` trả {@link CallAck}. */
export const CALL_INVITE_CLIENT_EVENT = 'call.invite';
export const CALL_ACCEPT_CLIENT_EVENT = 'call.accept';
export const CALL_DECLINE_CLIENT_EVENT = 'call.decline';
export const CALL_END_CLIENT_EVENT = 'call.end';
export const CALL_SIGNAL_CLIENT_EVENT = 'call.signal';
export const CALL_HEARTBEAT_CLIENT_EVENT = 'call.heartbeat';

export interface CallInviteMessage {
  readonly conversationId: string;
  readonly media: CallMedia;
}

/** Nhận / từ chối / kết thúc / nhịp tim: chỉ cần id cuộc gọi. */
export interface CallRefMessage {
  readonly callId: string;
}

export interface CallSignalMessage {
  readonly callId: string;
  /** Người nhận (phải đang `joined` cùng cuộc). */
  readonly to: string;
  readonly kind: CallSignal['kind'];
  readonly sdp?: string;
  readonly candidate?: CallIceCandidate;
}

/** Mã lỗi khi một thao tác gọi bị từ chối (client dịch ra câu tiếng Việt). */
export const CALL_ERROR_CODES = [
  'invalid',
  'forbidden',
  'not_found',
  'busy',
  'too_many',
  'not_supported',
  'rate_limited',
  'ended',
  'unavailable',
] as const;
export type CallErrorCode = (typeof CALL_ERROR_CODES)[number];

/** Kết quả trả về qua `ack` của socket. */
export type CallAck =
  | { readonly ok: true; readonly call: CallState; readonly peers?: readonly string[] }
  | { readonly ok: false; readonly error: CallErrorCode; readonly message: string };

/** Giới hạn chung (máy chủ và client dùng cùng số). */
export const CALL_RING_TIMEOUT_MS = 45_000;
export const CALL_HEARTBEAT_INTERVAL_MS = 20_000;
/** Quá hạn này không có nhịp tim thì người đó coi như đã rời (máy sập, mất mạng). */
export const CALL_HEARTBEAT_TTL_MS = 75_000;
export const CALL_DEFAULT_MAX_PARTICIPANTS = 4;
export const CALL_MAX_SDP_LENGTH = 64_000;

/** Máy chủ ICE (STUN/TURN) cho trình duyệt dựng RTCPeerConnection; thông tin TURN là tạm thời (coturn `use-auth-secret`). */
export interface CallIceServer {
  readonly urls: readonly string[];
  readonly username?: string;
  readonly credential?: string;
}

export interface CallIceConfig {
  readonly iceServers: readonly CallIceServer[];
  /** Thời hạn của thông tin TURN, giây (client xin lại trước khi hết). */
  readonly ttlSeconds: number;
  readonly maxParticipants: number;
  /** `false` khi tenant/máy chủ tắt tính năng gọi (biến môi trường): giao diện ẩn nút gọi. */
  readonly enabled: boolean;
}
