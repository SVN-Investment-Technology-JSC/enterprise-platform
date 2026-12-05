import type { CallEndedPayload, CallPushCancelledPayload, CallPushIncomingPayload } from '@enterprise-platform/contracts-realtime';

/** Việc quản trị phòng trên máy chủ LiveKit mà realtime-api cần làm (tách ra để thử nghiệm không cần máy chủ thật). */
export interface CallMediaAdmin {
  /** Tắt mic (mọi luồng âm thanh đang phát) của một người trong phòng. */
  muteParticipant(roomName: string, identity: string): Promise<void>;
  /** Mời một người ra khỏi phòng. */
  removeParticipant(roomName: string, identity: string): Promise<void>;
  /** Đóng phòng, đưa mọi người ra. Phòng không còn thì thôi, không lỗi. */
  deleteRoom(roomName: string): Promise<void>;
}

/** Hỏi danh bạ công ty bằng cookie của người mời: những id nào thật sự là người dùng của công ty. */
export interface CallDirectoryClient {
  existing(cookieHeader: string | undefined, userIds: readonly string[]): Promise<ReadonlySet<string> | null>;
}

/**
 * Người nhận có trợ lý máy tính đang mở trang chat (kết nối realtime của trang đó còn sống ở bất kỳ replica nào) không: có thì cuộc gọi
 * đến chỉ đổ chuông ở trợ lý (`ringOn: 'desktop'`). Lỗi thì coi như không có (đổ chuông mọi nơi, thà trùng còn hơn không ai thấy).
 */
export interface CallRingDevices {
  desktopOnline(tenantId: string, userId: string): Promise<boolean>;
}

/**
 * Báo máy chủ đẩy FCM (worker) để điện thoại đổ chuông / tắt chuông cả khi app mobile đã tắt. KHÔNG đợi và KHÔNG ném lỗi: gửi push hỏng
 * không được làm chậm hay làm hỏng đường tín hiệu cuộc gọi (docs/internal-calls.md, "Cuộc gọi đến khi app mobile tắt").
 */
export interface CallPushPort {
  incoming(tenantId: string, payload: CallPushIncomingPayload): void;
  cancelled(tenantId: string, payload: CallPushCancelledPayload): void;
}

/**
 * Báo worker tạo thẻ cuộc gọi (tin nhắn trong hội thoại) khi cuộc gọi đã kết thúc (`core.call.ended`; realtime-api không chạm DB công ty). KHÔNG đợi và KHÔNG ném lỗi: ghi
 * nhật ký hỏng không được làm chậm hay làm hỏng đường tín hiệu cuộc gọi.
 */
export interface CallEndedPort {
  ended(tenantId: string, payload: CallEndedPayload): void;
}
