/**
 * Đo đạc cuộc gọi phía MÁY KHÁCH (app mobile, web, trợ lý máy tính): máy khách báo các mốc nó thấy (hiện chuông, bấm nghe, nhận xong, có thẻ, đang nối phòng,
 * đã vào phòng, nghe được tiếng bên kia, rớt/nối lại...) để chẩn đoán "bấm nghe rồi mà không có tiếng". Máy chủ ghi MỖI mốc một dòng nhật ký
 * `CallLifecycle` `{"event":"call.client", ...}` (chỉ id và số đo, không nội dung), không đổi trạng thái cuộc gọi, trừ một việc: `remote_audio` (máy khách đã
 * nghe được tiếng người khác) được dùng làm mốc "hai bên đã có tiếng" (`CallState.connectedAt`) nếu máy chủ chưa biết mốc đó.
 *
 * `POST /api/realtime/v1/calls/:callId/events` (nhân viên: cookie phiên web hoặc phiên app, như các đường `calls/*`) và
 * `POST /api/connect/v1/calls/:callId/events` (khách ERP Connect: thẻ `cx1`). Thân {@link CallClientEventsRequest}; luôn trả 204 (kể cả khi bỏ qua vì sai
 * dạng, không thuộc cuộc gọi, quá tần suất: đo đạc không bao giờ được làm phiền cuộc gọi). 401 khi chưa đăng nhập, 403 khi `Origin` lạ.
 */

/** Các mốc máy khách báo. Mốc lạ bị bỏ (máy chủ cũ hơn app vẫn nhận phần còn lại). */
export const CALL_CLIENT_STAGES = [
  /** Hộp/màn hình cuộc gọi đến vừa hiện (chuông kêu). */
  'incoming_shown',
  /** Người dùng bấm Nghe. */
  'answer_tapped',
  /** Máy chủ xác nhận đã nhận máy (`accept` ok). */
  'accept_ok',
  /** Đã có thẻ vào phòng LiveKit. */
  'token_ok',
  /** Bắt đầu nối phòng LiveKit (mỗi lần thử). */
  'room_connecting',
  /** Đã vào phòng LiveKit. */
  'room_connected',
  /**
   * Nghe được tiếng (track âm thanh) của người khác lần đầu (`detail` `heard`), hoặc người kia ở trong phòng mà không phát micro quá vài giây (`detail`
   * `no_mic`: coi như đã nối, họ vẫn nghe được mình). Máy chủ dùng mốc này làm `connectedAt`.
   */
  'remote_audio',
  /** Đường tiếng/tín hiệu rớt, đang nối lại. */
  'reconnecting',
  /** Nối lại xong. */
  'reconnected',
  /** Lần nối phòng vừa hỏng, thử lại (`detail`: lý do, lần thử). */
  'connect_retry',
  /** Bỏ cuộc: không nối được phòng sau mọi lần thử (`detail`: lý do). */
  'connect_failed',
  /** Máy khách kết thúc cuộc gọi ở phía mình (`detail`: lý do: hangup, failed, lost, remote_ended...). */
  'ended_local',
  /** Cuộc 1-1: bắt đầu mở micro của mình (lần đầu trong cuộc). */
  'mic_opening',
  /** Cuộc 1-1: micro của mình đã phát lên phòng (LiveKit xác nhận publication). `detail`: `ms=<từ mic_opening>`. */
  'mic_published',
  /** Cuộc 1-1: mở hoặc phát micro hỏng. `detail`: lý do ngắn `permission` | `busy` | `timeout` | `other` (không chứa nội dung lỗi gốc). */
  'mic_failed',
  /** Cuộc 1-1: lần đầu thấy micro của người kia đã phát và mình đã đăng ký nhận. `detail`: `ms=<từ lúc người đó vào phòng>` nếu biết. */
  'remote_mic',
  /**
   * Cuộc 1-1: lần đầu THỰC SỰ nhận được tiếng người kia (track âm thanh từ xa đã đăng ký, không tắt tiếng, đã có gói tiếng). Khác `remote_audio`: mốc đó
   * có thể ghi theo nhánh "người kia không có micro" (`detail` `no_mic`), mốc này thì chỉ khi tiếng đã thật sự về tới máy.
   */
  'audio_heard',
] as const;
export type CallClientStage = (typeof CALL_CLIENT_STAGES)[number];

export const CALL_CLIENT_PLATFORMS = ['ios', 'android', 'web', 'desktop'] as const;
/** `desktop`: trang web chạy trong Trợ lý máy tính (WebView2). */
export type CallClientPlatform = (typeof CALL_CLIENT_PLATFORMS)[number];

export const CALL_CLIENT_NETWORKS = ['wifi', 'cellular', 'ethernet', 'none', 'unknown'] as const;
export type CallClientNetwork = (typeof CALL_CLIENT_NETWORKS)[number];

/** Tối đa chừng này mốc một lần gửi (thừa thì bỏ phần sau). */
export const CALL_CLIENT_EVENTS_MAX = 20;
/** `detail` dài hơn thì bị cắt. */
export const CALL_CLIENT_DETAIL_MAX = 200;
/** `appVersion` dài hơn thì bị cắt. */
export const CALL_CLIENT_VERSION_MAX = 40;

export interface CallClientEvent {
  readonly stage: CallClientStage;
  /** Giờ của máy khách (ISO). Máy chủ tự tính `sinceStartMs` theo giờ của mình (có bù lệch giờ nhờ `sentAt` nếu có). */
  readonly at: string;
  /** Ghi chú ngắn (lý do lỗi, số lần thử). KHÔNG gửi tên người, số điện thoại, thẻ. Tối đa {@link CALL_CLIENT_DETAIL_MAX} ký tự. */
  readonly detail?: string;
}

/** Thân của `POST .../calls/:callId/events`. */
export interface CallClientEventsRequest {
  readonly platform: CallClientPlatform;
  readonly appVersion?: string;
  readonly network?: CallClientNetwork;
  /**
   * Tuỳ chọn: giờ máy khách lúc GỬI (ISO). Có thì máy chủ bù lệch giờ máy khách chính xác (`giờ máy chủ lúc nhận - sentAt`); không có thì coi mốc MỚI NHẤT
   * trong lần gửi là vừa xảy ra.
   */
  readonly sentAt?: string;
  /** Tối đa {@link CALL_CLIENT_EVENTS_MAX} mốc. */
  readonly events: readonly CallClientEvent[];
}
