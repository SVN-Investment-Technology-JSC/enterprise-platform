import type { CallMedia } from './call-signal.js';

/**
 * Thông báo đẩy (FCM) cho cuộc gọi đến, để điện thoại đổ chuông cả khi app mobile đã tắt hẳn (docs/internal-calls.md, mục "Cuộc gọi đến khi
 * app mobile tắt").
 *
 * Phân vai: realtime-api (nơi quyết ai được mời, ai bận) phát hai sự kiện tích hợp dưới đây lên RabbitMQ; worker nhận, tra token FCM trong DB
 * công ty và gửi gói tin DATA-ONLY ưu tiên cao (Android) / gói alert (iOS). Hai sự kiện này là tín hiệu tạm: người nhận đã lọc sẵn
 * (không có người gọi, không có người đang bận).
 */
export const CORE_CALL_PUSH_INCOMING_EVENT = 'core.call.push.incoming';
export const CORE_CALL_PUSH_CANCELLED_EVENT = 'core.call.push.cancelled';

/** Lý do chuông tắt (cho ứng dụng chọn câu chữ "Cuộc gọi nhỡ"...). */
export const CALL_PUSH_CANCEL_REASONS = ['accepted', 'declined', 'cancelled', 'timeout', 'ended', 'left'] as const;
export type CallPushCancelReason = (typeof CALL_PUSH_CANCEL_REASONS)[number];

/** Nội dung sự kiện {@link CORE_CALL_PUSH_INCOMING_EVENT}: có người vừa được mời vào cuộc gọi (gọi mới hoặc mời thêm giữa cuộc). */
export interface CallPushIncomingPayload {
  readonly callId: string;
  readonly conversationId: string;
  readonly media: CallMedia;
  /** Người đang mời (người gọi; với mời thêm giữa cuộc là chủ phòng). */
  readonly fromUserId: string;
  /** Số người đang tham gia + đang được mời lúc phát chuông. */
  readonly participantCount: number;
  readonly ringTimeoutMs: number;
  /** Hết hạn chuông (ISO UTC): quá hạn thì cả worker lẫn ứng dụng bỏ qua. */
  readonly expiresAt: string;
  /** Những người cần đổ chuông (đã loại người gọi và người đang bận). */
  readonly recipientUserIds: readonly string[];
  /**
   * `true`: cuộc gọi THỬ do chính người nhận bấm "Thử cuộc gọi đến" ở app (kiểm nghiệm chuông khi đã vuốt tắt app). Không có cuộc gọi
   * thật phía sau; worker không tra tên người gọi/nhóm mà hiện "Cuộc gọi thử". Tương thích ngược: bản worker cũ bỏ qua trường này.
   */
  readonly test?: true;
  /**
   * Cuộc gọi của SVN Connect (khách gọi doanh nghiệp): `conversationId` là hội thoại CONNECT, `fromUserId` là mã khách. Worker không tra tên trong danh bạ
   * nhân viên mà dùng `customerName`, mở `/connect/<id>`. Bản worker cũ bỏ qua trường này.
   */
  readonly connect?: { readonly customerName: string };
}

/** Nội dung sự kiện {@link CORE_CALL_PUSH_CANCELLED_EVENT}: những người này không còn ở trạng thái đang được mời. */
export interface CallPushCancelledPayload {
  readonly callId: string;
  readonly reason: CallPushCancelReason;
  /** `self`: chính người nhận đã nhận/từ chối ở một thiết bị (thiết bị khác của họ tắt chuông; thiết bị đã xử lý tự biết). */
  readonly handledBy?: 'self';
  readonly recipientUserIds: readonly string[];
}

/** Giá trị `type` trong khối data của gói FCM (mọi giá trị của data đều là chuỗi). */
export const CALL_PUSH_DATA_INCOMING = 'call.incoming';
export const CALL_PUSH_DATA_CANCELLED = 'call.cancelled';
