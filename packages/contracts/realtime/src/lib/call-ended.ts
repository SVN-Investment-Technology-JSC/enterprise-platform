import type { CallEndReason, CallMedia, CallMode, CallParticipantStatus } from './call-signal.js';

/**
 * Cuộc gọi đã kết thúc (docs/internal-calls.md, mục "Thẻ cuộc gọi trong hội thoại").
 *
 * Phân vai: realtime-api KHÔNG chạm DB công ty. Khi một cuộc gọi thực sự kết thúc (mọi `endReason`), nó phát đúng MỘT sự kiện tích hợp
 * dưới đây lên RabbitMQ (cùng đường với `core.call.push.*`, bất đồng bộ, lỗi chỉ ghi log). Worker nhận, tạo ĐÚNG MỘT tin nhắn loại `call`
 * trong hội thoại của cuộc gọi (idempotent theo `callId`) rồi gửi thông báo "Cuộc gọi nhỡ" cho người nhỡ.
 */
export const CORE_CALL_ENDED_EVENT = 'core.call.ended';

/** Trạng thái cuối của một người trong cuộc gọi đã kết thúc. */
export interface CallEndedParticipant {
  readonly userId: string;
  readonly status: CallParticipantStatus;
  /** Lúc vào cuộc (người gọi: lúc gọi; người được mời: lúc nhận máy). Vắng nếu người đó chưa bao giờ vào. */
  readonly joinedAt?: string;
  /** Lúc rời cuộc (hoặc lúc cuộc kết thúc đối với người còn ở lại). */
  readonly leftAt?: string;
}

/** Nội dung sự kiện {@link CORE_CALL_ENDED_EVENT}. */
export interface CallEndedPayload {
  readonly callId: string;
  readonly conversationId: string;
  readonly initiatorId: string;
  readonly media: CallMedia;
  readonly mode: CallMode;
  readonly startedAt: string;
  /** Lúc có người được mời nhận đầu tiên; vắng nếu không ai nhận. */
  readonly answeredAt?: string;
  /**
   * Lần đầu hai bên cùng có tiếng (cùng ở trong phòng LiveKit): có thì thời lượng tính từ đây thay vì từ `answeredAt`. Vắng ở máy chủ cũ / khi không theo dõi
   * được phòng (worker tính như trước). `endReason: 'join_timeout'` (nhận máy mà không nối được) thì thời lượng luôn 0.
   */
  readonly connectedAt?: string;
  readonly endedAt: string;
  readonly endReason: CallEndReason;
  readonly participants: readonly CallEndedParticipant[];
}

/** Giá trị `type` trong khối data của gói FCM "Cuộc gọi nhỡ". */
export const CALL_PUSH_DATA_MISSED = 'call.missed';
