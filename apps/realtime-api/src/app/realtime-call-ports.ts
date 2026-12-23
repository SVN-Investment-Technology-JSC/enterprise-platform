import type {
  CallEndedPayload,
  CallPushCancelledPayload,
  CallPushIncomingPayload,
  ConnectCallEndedPayload,
  ConnectCallPushCancelledPayload,
  ConnectCallPushIncomingPayload,
  ConnectMeetingRoomEndedPayload,
} from '@enterprise-platform/contracts-realtime';

/** Việc quản trị phòng trên máy chủ LiveKit mà realtime-api cần làm (tách ra để thử nghiệm không cần máy chủ thật). */
export interface CallMediaAdmin {
  /** Tắt mic (mọi luồng âm thanh đang phát) của một người trong phòng. */
  muteParticipant(roomName: string, identity: string): Promise<void>;
  /** Mời một người ra khỏi phòng. */
  removeParticipant(roomName: string, identity: string): Promise<void>;
  /** Đóng phòng, đưa mọi người ra. Phòng không còn thì thôi, không lỗi. */
  deleteRoom(roomName: string): Promise<void>;
  /**
   * Ai đang ở trong phòng (danh tính, chữ thường) và đã thông đường tiếng chưa (`active`: ICE đã nối). Phòng không có thì danh sách rỗng; LiveKit không trả
   * lời được thì NÉM (người gọi coi như "không biết", không bao giờ cúp máy vì lỗi này). Vắng ở bản giả cũ: coi như không hỏi được.
   */
  participants?(roomName: string): Promise<readonly { readonly identity: string; readonly active: boolean; readonly joinedAtMs?: number }[]>;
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

/** Cuộc họp bằng link, như core API trả cho người xin (cùng công ty). */
export interface MeetingInfo {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  /** Người tạo cuộc họp (chủ phòng mặc định). */
  readonly createdBy: string;
}

/** Kết quả tra cuộc họp theo mã; `not_found` gộp mọi lý do (không có, hết hạn, thu hồi, khác công ty). */
export type MeetingLookup =
  | { readonly ok: true; readonly meeting: MeetingInfo }
  | { readonly ok: false; readonly reason: 'not_found' | 'rate_limited' | 'unavailable' };

/** Hỏi core API (bằng cookie của người vào) xem mã link có phải cuộc họp còn hiệu lực của công ty người đó không; realtime-api không chạm DB công ty. */
export interface MeetingDirectoryClient {
  lookup(cookieHeader: string | undefined, code: string): Promise<MeetingLookup>;
}

/**
 * Hội thoại SVN Connect mà người gọi được gọi trong đó (api quyết, realtime-api không chạm DB công ty). `staffIds`: nhân viên đổ chuông khi KHÁCH gọi
 * (đã áp quy tắc phụ trách / thành viên / được giao / Hộp thư chung, tối đa 20 người); rỗng khi nhân viên gọi. Không bao giờ gửi cho khách.
 */
export type ConnectCallTarget =
  | {
      readonly ok: true;
      readonly customerId: string;
      readonly customerName: string;
      readonly tenantCode: string;
      readonly businessName: string;
      readonly staffIds: readonly string[];
      /**
       * Hội thoại NHÓM (đợt 23/12): gọi cả nhóm. `customers`: mọi khách đang hoạt động của nhóm (kèm tên; khách gọi thì gồm cả chính khách), `staffIds`: nhân viên
       * thành viên của nhóm (trừ người gọi). `maxParticipants`: trần số người của cuộc gọi nhóm theo cài đặt công ty. Vắng = hội thoại riêng như cũ.
       */
      readonly group?: boolean;
      readonly customers?: readonly { readonly id: string; readonly name: string }[];
      readonly maxParticipants?: number;
      readonly conversationTitle?: string | null;
      /** Tên nhân viên trong `staffIds` (cuộc nhóm: để lưới người tham gia có tên). */
      readonly staffNames?: Readonly<Record<string, string>>;
      /**
       * Cuộc gọi trong VÙNG CÁ NHÂN (khách ↔ khách, không có doanh nghiệp): hai/nhiều khách của cùng tenant cá nhân. api đã quyết theo cài đặt vùng cá nhân
       * (không theo gói doanh nghiệp), nên realtime-api BỎ QUA cổng `feature.video_call` của gói. `staffIds` luôn rỗng; luôn đi đường `group` để đổ chuông khách.
       */
      readonly personal?: boolean;
    }
  | { readonly ok: false; readonly reason: 'not_found' | 'not_supported' | 'forbidden' | 'feature_disabled' | 'unavailable'; readonly message?: string };

/**
 * Kết quả kiểm "được mời những ai vào cuộc gọi Connect" (api quyết theo hội thoại, quyền và cài đặt công ty). Chỉ người hợp lệ được giữ lại, kèm tên.
 * `maxParticipants`: trần cuộc gọi nhóm của công ty.
 */
export type ConnectCallAddCheck =
  | {
      readonly ok: true;
      readonly staff: readonly { readonly id: string; readonly name: string }[];
      readonly customers: readonly { readonly id: string; readonly name: string }[];
      readonly maxParticipants: number;
    }
  | { readonly ok: false; readonly reason: 'not_found' | 'not_supported' | 'forbidden' | 'unavailable'; readonly message?: string };

/** Khách vào phòng họp của một cuộc họp Connect: api xác nhận khách thuộc hội thoại của cuộc họp, cuộc họp chưa huỷ. */
export type ConnectMeetingAccess =
  | {
      readonly ok: true;
      /** Cuộc họp bằng link (phòng thật): id/mã/tên/người tạo như `MeetingInfo`. */
      readonly meeting: MeetingInfo;
      readonly customerName: string;
      readonly conversationId: string;
    }
  | { readonly ok: false; readonly reason: 'not_found' | 'unavailable'; readonly message?: string };

export interface ConnectCallDirectory {
  /** Nhân viên (cookie của chính họ) gọi khách trong hội thoại: kiểm quyền hộp thư + phạm vi xem khách như mọi đường đọc. */
  staffTarget(cookieHeader: string | undefined, conversationId: string): Promise<ConnectCallTarget>;
  /** Khách gọi doanh nghiệp trong hội thoại riêng của chính khách (đường nội bộ, mã dịch vụ): ai đổ chuông. */
  customerTarget(tenantId: string, customerId: string, conversationId: string): Promise<ConnectCallTarget>;
  /** Nhân viên (cookie của chính họ) mời thêm người vào cuộc gọi Connect của hội thoại. Vắng = không mời thêm được. */
  staffAddCheck?(cookieHeader: string | undefined, conversationId: string, userIds: readonly string[], customerIds: readonly string[]): Promise<ConnectCallAddCheck>;
  /** Khách mời thêm người (đường nội bộ): chỉ người của chính hội thoại, khi công ty cho khách "Thêm người". */
  customerAddCheck?(tenantId: string, customerId: string, conversationId: string, userIds: readonly string[], customerIds: readonly string[]): Promise<ConnectCallAddCheck>;
  /** Khách vào phòng họp Connect (đường nội bộ). Vắng = khách không vào họp được. */
  customerMeeting?(tenantId: string, customerId: string, meetingId: string): Promise<ConnectMeetingAccess>;
}

/** Đẩy chuông/huỷ chuông tới thiết bị của KHÁCH và báo cuộc gọi Connect đã kết thúc (worker ghi thẻ). Không đợi, không ném. */
export interface ConnectCallEventsPort {
  incoming(tenantId: string, payload: ConnectCallPushIncomingPayload): void;
  cancelled(tenantId: string, payload: ConnectCallPushCancelledPayload): void;
  ended(tenantId: string, payload: ConnectCallEndedPayload): void;
  /** Phòng họp bằng link vừa đóng (worker ghi biên bản nếu cuộc họp gắn hội thoại Connect). Vắng ở bản giả cũ. */
  meetingEnded?(tenantId: string, payload: ConnectMeetingRoomEndedPayload): void;
}
