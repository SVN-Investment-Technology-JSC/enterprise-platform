/**
 * Hợp đồng cuộc gọi thoại/video trong chat nội bộ.
 *
 * Phân vai: realtime-api lo MỜI / CHUÔNG / TỪ CHỐI / HẾT GIỜ / danh sách người tham gia / chủ phòng (tín hiệu tạm, không ghi DB), còn
 * ÂM THANH, HÌNH ẢNH, CHIA SẺ MÀN HÌNH đi qua máy chủ LiveKit (SFU) tự dựng: mọi cuộc gọi (kể cả 1-1) vào một "phòng" LiveKit. Client xin
 * thẻ vào phòng ở API của ta (`POST realtime/v1/calls/:callId/token`) rồi nối thẳng tới LiveKit. Thêm người giữa cuộc gọi là một lời
 * mời mới (`call.add`). Chạy trên LiveKit Cloud hay máy riêng chỉ khác biến môi trường LIVEKIT_URL (docs/internal-calls.md).
 */

export type CallMedia = 'audio' | 'video';

/** Trạng thái của MỘT người trong cuộc gọi. */
export const CALL_PARTICIPANT_STATUSES = ['invited', 'joined', 'declined', 'missed', 'left', 'busy'] as const;
export type CallParticipantStatus = (typeof CALL_PARTICIPANT_STATUSES)[number];

/** Trạng thái của cả cuộc gọi: đang đổ chuông (chưa ai nhận), đang diễn ra, đã kết thúc. */
export type CallStatus = 'ringing' | 'active' | 'ended';

/**
 * Lý do cuộc gọi kết thúc, cho giao diện chọn câu chữ ("Cuộc gọi nhỡ", "Người gọi đã huỷ"...).
 * `join_timeout` ("Không kết nối được"): đã có người nhận máy nhưng hai bên CHƯA BAO GIỜ cùng có tiếng trong phòng LiveKit (không nghe được nhau): người nhận
 * quá hạn vào phòng (máy chủ hỏi LiveKit), hoặc một bên cúp/bỏ cuộc khi còn "Đang kết nối…" mà máy chủ biết chắc chuyện trong phòng
 * ({@link CallState.mediaTracked}). Thời lượng của cuộc như vậy là 0. Bản app cũ chưa biết thì coi như lý do lạ (chữ chung).
 */
export type CallEndReason = 'hangup' | 'cancelled' | 'declined' | 'timeout' | 'busy' | 'host_ended' | 'join_timeout';

/**
 * `pair`: cuộc 1-1 hoặc nhóm vừa bắt đầu, hết người nghe là kết thúc. `room`: đã có người được mời thêm giữa chừng, thành phòng họp:
 * chủ phòng ở lại một mình vẫn giữ phòng, chỉ kết thúc khi không còn ai.
 */
export type CallMode = 'pair' | 'room';

export interface CallParticipant {
  readonly userId: string;
  readonly status: CallParticipantStatus;
  /** Lúc được mời (để chuông của người mời thêm tính giờ riêng). */
  readonly invitedAt?: string;
  /** Lúc vào cuộc (người gọi: lúc gọi; người được mời: lúc nhận máy). Dùng cho thẻ cuộc gọi; vắng ở bản ghi cũ. */
  readonly joinedAt?: string;
  /** Lúc rời cuộc (hết cuộc cũng tính). Vắng ở bản ghi cũ hoặc khi người đó chưa rời. */
  readonly leftAt?: string;
  /**
   * Người này ĐANG ở trong phòng LiveKit với đường tiếng đã thông (theo webhook `participant_joined`/`participant_left` của LiveKit, hoặc máy chủ hỏi thẳng
   * LiveKit). Vắng = máy chủ chưa biết (chưa cấu hình webhook, hoặc người này chưa từng vào phòng). Chỉ là thông tin: không đổi quyền gì.
   */
  readonly inRoom?: boolean;
  /** Lần ĐẦU người này vào được phòng LiveKit (ISO, giờ máy chủ). */
  readonly roomJoinedAt?: string;
  /**
   * Thiết bị đang giữ người này trong cuộc (mã băm của phiên đăng nhập, không lộ phiên): người gọi = thiết bị bấm gọi; người nhận = thiết bị bấm Nhận
   * ĐẦU TIÊN. Thiết bị khác của cùng người không nhận được (`answered_elsewhere`), không xin được thẻ vào phòng, và `end` của nó không làm rớt cuộc gọi.
   * Danh tính LiveKit vẫn là `userId` nên hai thiết bị cùng vào phòng sẽ đá nhau: máy chủ chặn từ gốc. Vắng ở bản ghi cũ / cuộc họp bằng link.
   */
  readonly device?: string;
}

/** Cuộc họp bằng link mà phòng này thuộc về (`GET/POST platform/v1/meetings`, docs/meeting-link-api.md). */
export interface CallMeetingRef {
  readonly id: string;
  /** Mã link 12 ký tự. */
  readonly code: string;
  readonly title: string;
  /** Người tạo cuộc họp (chủ phòng mặc định; ở trong phòng thì giữ quyền chủ phòng khi vào lại). */
  readonly ownerId: string;
}

/**
 * Cuộc gọi giữa KHÁCH và NHÂN VIÊN trong một hội thoại ERP Connect (hợp đồng: `ERP-local/connect-goi-hop-dong.md`, docs/svn-connect.md).
 * Có khối này thì `CallState.conversationId` (hội thoại chat nội bộ) VẮNG; luôn `mode: 'pair'`, tối đa hai người nói chuyện.
 */
export interface CallConnectRef {
  /** Hội thoại Connect (kind `direct`). */
  readonly conversationId: string;
  /** Tài khoản khách (participantId của khách); khách là một người trong `participants`. */
  readonly customerId: string;
  readonly customerName: string;
  /** Nhân viên đang/đã ở trong cuộc (người gọi, hoặc người nhận cuộc khách gọi). `null` khi khách gọi mà chưa ai nhận. */
  readonly staffName: string | null;
  /** Ai bấm gọi. */
  readonly callerType: 'staff' | 'customer';
  /** Mã doanh nghiệp (app khách chọn đúng thẻ trong "ví") và tên doanh nghiệp (khách hiển thị). */
  readonly tenantCode: string;
  readonly businessName: string;
  /**
   * Cuộc gọi NHÓM (đợt 23/12, mẫu màn 13 "👥 Thêm người"): gọi trong hội thoại nhóm Connect, hoặc cuộc 1-1 đã được thêm người. Vắng/false = 1-1 như cũ
   * (`mode: 'pair'`, tối đa hai người). Bản app cũ không biết thì vẫn chạy (chỉ thấy người bên kia đầu tiên).
   */
  readonly group?: boolean;
  /** Loại hội thoại Connect của cuộc gọi; vắng = `direct` (bản ghi cũ). */
  readonly conversationKind?: 'direct' | 'group';
  /** MỌI tài khoản khách trong cuộc (gồm `customerId`); vắng = chỉ `customerId`. Khách chỉ thao tác được cuộc có mình trong danh sách này. */
  readonly customerIds?: readonly string[];
  /**
   * Tên hiển thị của người trong cuộc (khách và nhân viên) để vẽ lưới người tham gia và màn đổ chuông. Bản gửi cho KHÁCH chỉ giữ tên của người khách được thấy
   * (khách khác trong cuộc, nhân viên đã gọi/đã vào); không bao giờ có tên nhân viên chỉ đang được đổ chuông.
   */
  readonly names?: Readonly<Record<string, string>>;
}

/** Ảnh chụp trạng thái cuộc gọi (sự kiện `call.state`, và phần thân của `call.incoming`). Máy chủ là nguồn sự thật. */
export interface CallState {
  readonly callId: string;
  /** Có = cuộc gọi giữa khách và nhân viên của ERP Connect ({@link CallConnectRef}); khi đó không có `conversationId`. */
  readonly connect?: CallConnectRef;
  /** Hội thoại của cuộc gọi. VẮNG ở cuộc họp bằng link (có `meeting`): cuộc họp không gắn hội thoại, không sinh thẻ cuộc gọi, không có push "đang gọi". */
  readonly conversationId?: string;
  /** Có = đây là phòng của một cuộc họp bằng link ({@link CallMeetingRef}); `mode` luôn là `room`, ai cùng công ty có link đều vào được. */
  readonly meeting?: CallMeetingRef;
  /** Người bị chủ phòng mời ra: không tự vào lại bằng link trong phiên họp này (phòng đóng khi hết người thì xoá danh sách). Chỉ ở cuộc họp. */
  readonly kicked?: readonly string[];
  /**
   * KHÁCH đang/đã ở trong phòng họp (người ngoài vào bằng link khách, không có tài khoản): `userId` (mã khách ngẫu nhiên) -> tên khách tự đặt.
   * Khách không làm chủ phòng, không mời ai, không ghi âm; phòng chỉ mở khi có người trong công ty, và đóng khi người trong công ty cuối cùng rời.
   */
  readonly guests?: Readonly<Record<string, string>>;
  /**
   * KHÁCH HÀNG ERP Connect đang/đã ở trong phòng họp này (vào bằng thẻ khách `cx1` qua cuộc họp gắn hội thoại, mẫu màn 14). Mỗi id cũng nằm trong `guests` (kèm tên).
   * Khác khách vào bằng link: tín hiệu tới họ đi phòng riêng của khách Connect; thẻ LiveKit chỉ vào đúng phòng này.
   */
  readonly connectGuests?: readonly string[];
  readonly media: CallMedia;
  /** Người bấm gọi. */
  readonly initiatorId: string;
  /** Chủ phòng: mời thêm, tắt mic, mời ra, kết thúc cho tất cả, chuyển chủ phòng. Mặc định là người gọi. */
  readonly hostId: string;
  readonly mode: CallMode;
  readonly status: CallStatus;
  readonly participants: readonly CallParticipant[];
  /** Số người tối đa trong cuộc (đang tham gia + đang được mời). */
  readonly maxParticipants: number;
  readonly startedAt: string;
  /** Lúc có người nhận đầu tiên (bấm Nhận, chưa chắc đã có tiếng: xem {@link connectedAt}). */
  readonly answeredAt?: string;
  /**
   * Lần ĐẦU có hai người cùng ở trong phòng LiveKit (hai bên đã nghe được nhau): mốc tính thời lượng cuộc gọi. Vắng = chưa nối được, hoặc máy chủ không theo
   * dõi được phòng (xem {@link mediaTracked}). Không bao giờ bị xoá khi đã có.
   */
  readonly connectedAt?: string;
  /**
   * `true` khi máy chủ nhận được sự kiện phòng LiveKit của cuộc này (webhook đang chạy). Khi đó "đã có `answeredAt` mà chưa có `connectedAt`" nghĩa là bên kia
   * ĐÃ NGHE MÁY, ĐANG KẾT NỐI (chưa có tiếng). Vắng: máy chủ cũ / chưa cấu hình webhook, client tự suy như trước.
   */
  readonly mediaTracked?: boolean;
  readonly endedAt?: string;
  readonly endReason?: CallEndReason;
}

/**
 * Mốc bắt đầu tính thời lượng đàm thoại (ISO) theo những gì máy chủ biết: `connectedAt` (hai bên đã có tiếng) nếu có; máy chủ theo dõi được phòng mà chưa có
 * `connectedAt` thì CHƯA tính (đang kết nối / không kết nối được); máy chủ không theo dõi được phòng thì như trước (`answeredAt`). Cuộc `join_timeout` luôn 0.
 */
export function callTalkStartedAt(call: Pick<CallState, 'answeredAt' | 'connectedAt' | 'mediaTracked' | 'endReason'>): string | undefined {
  if (call.endReason === 'join_timeout') return undefined;
  if (call.connectedAt) return call.connectedAt;
  return call.mediaTracked ? undefined : call.answeredAt;
}

/** Sự kiện máy chủ → client (tên sự kiện socket, đồng thời là `event` của bao thư). */
export const CALL_INCOMING_EVENT = 'call.incoming';
export const CALL_STATE_EVENT = 'call.state';

/**
 * Nơi đổ chuông cuộc gọi đến, do máy chủ quyết cho TỪNG người nhận:
 * - `desktop`: người nhận đang có trợ lý máy tính mở trang chat (kết nối realtime còn sống): CHỈ trợ lý đổ chuông và hiện hộp Nhận/Từ
 *   chối; các trang web của người đó chỉ hiện một dải nhỏ không kêu ("đang hiện ở Trợ lý máy tính", có nút "Nhận ở đây").
 * - `all`: không có trợ lý: mọi trang đổ chuông như thường. Trợ lý mất kết nối giữa lúc đang đổ chuông thì máy chủ gửi lại
 *   `call.incoming` với `all` để web đổ chuông.
 */
export type CallRingTarget = 'desktop' | 'all';

/** Cuộc gọi đến: chỉ gửi cho người được mời; kèm thời gian chuông còn lại để giao diện tự tắt. */
export interface CallIncoming {
  readonly call: CallState;
  readonly ringTimeoutMs: number;
  /** Vắng = `all` (máy chủ cũ). */
  readonly ringOn?: CallRingTarget;
}

/**
 * Cuộc gọi đang đổ chuông cho người gọi API (`GET realtime/v1/calls/ringing`): để client vừa trở lại phía trước / nối lại socket nhặt
 * lại chuông đã lỡ nhận `call.incoming`. Mỗi mục có cùng dạng với {@link CallIncoming} (`ringTimeoutMs` là thời gian chuông CÒN LẠI).
 * Chỉ gồm cuộc chưa kết thúc mà người gọi API đang ở trạng thái `invited`.
 */
export interface CallRingingResponse {
  readonly items: readonly CallIncoming[];
}

/** Tên sự kiện client → máy chủ. Mỗi sự kiện có `ack` trả {@link CallAck}. */
export const CALL_INVITE_CLIENT_EVENT = 'call.invite';
export const CALL_ACCEPT_CLIENT_EVENT = 'call.accept';
export const CALL_DECLINE_CLIENT_EVENT = 'call.decline';
export const CALL_END_CLIENT_EVENT = 'call.end';
export const CALL_ADD_CLIENT_EVENT = 'call.add';
export const CALL_MODERATE_CLIENT_EVENT = 'call.moderate';
export const CALL_HEARTBEAT_CLIENT_EVENT = 'call.heartbeat';

export interface CallInviteMessage {
  readonly conversationId: string;
  readonly media: CallMedia;
}

/** Nhận / từ chối / nhịp tim: chỉ cần id cuộc gọi. */
export interface CallRefMessage {
  readonly callId: string;
}

/** Rời cuộc gọi; chủ phòng gửi `all: true` để kết thúc cho tất cả mọi người. */
export interface CallEndMessage {
  readonly callId: string;
  readonly all?: boolean;
}

/**
 * Chủ phòng mời thêm người (cùng công ty) vào cuộc gọi đang diễn ra. Cuộc gọi ERP Connect (`call.connect`): người ĐANG trong cuộc (nhân viên, hoặc khách khi công ty
 * cho phép) mời thêm nhân viên (`userIds`) và/hoặc khách của hội thoại (`customerIds`); cuộc trở thành cuộc nhóm (`connect.group`). Khách dùng socket `call.add`
 * hoặc REST `POST /api/connect/v1/calls/:callId/add`.
 */
export interface CallAddMessage {
  readonly callId: string;
  readonly userIds: readonly string[];
  /** Chỉ cuộc gọi Connect: tài khoản khách (thành viên hội thoại) mời thêm. */
  readonly customerIds?: readonly string[];
}

export const CALL_MODERATE_ACTIONS = ['mute', 'kick', 'make-host'] as const;
export type CallModerateAction = (typeof CALL_MODERATE_ACTIONS)[number];

/** Chủ phòng: tắt mic, mời ra khỏi phòng, hoặc chuyển quyền chủ phòng cho một người đang tham gia. */
export interface CallModerateMessage {
  readonly callId: string;
  readonly userId: string;
  readonly action: CallModerateAction;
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
  /** Tính năng (gọi, họp bằng link, ghi âm) bị tắt theo gói của công ty; `message` nói rõ và gợi ý liên hệ nâng gói. */
  'feature_disabled',
  /** Khách vào họp khi phòng chưa có người trong công ty: chờ rồi thử lại (giao diện tự thử lại). */
  'not_started',
  /**
   * Cùng người đã nhận cuộc gọi này trên THIẾT BỊ KHÁC (lần nhận đầu thắng): thiết bị này thôi đổ chuông, KHÔNG vào phòng, KHÔNG gửi `end` (sẽ không có
   * tác dụng). REST `accept`/`token` trả HTTP 409 kèm mã này; socket `call.accept` trả `{ ok: false, error: 'answered_elsewhere' }`.
   */
  'answered_elsewhere',
] as const;
export type CallErrorCode = (typeof CALL_ERROR_CODES)[number];

/** Kết quả trả về qua `ack` của socket. */
export type CallAck =
  | { readonly ok: true; readonly call: CallState }
  | { readonly ok: false; readonly error: CallErrorCode; readonly message: string };

/** Giới hạn chung (máy chủ và client dùng cùng số). */
export const CALL_RING_TIMEOUT_MS = 45_000;
export const CALL_HEARTBEAT_INTERVAL_MS = 20_000;
/** Quá hạn này không có nhịp tim thì người đó coi như đã rời (máy sập, mất mạng). */
export const CALL_HEARTBEAT_TTL_MS = 75_000;
export const CALL_DEFAULT_MAX_PARTICIPANTS = 50;

/**
 * Socket của một người đang trong cuộc gọi ngắt (mất mạng, đổi mạng, máy chủ ngắt vì access token hết hạn): chờ chừng này cho thiết bị nối lại và
 * gửi nhịp tim (socket hoặc REST) rồi mới coi người đó đã rời. Âm thanh đi qua LiveKit nên vẫn nghe được trong lúc socket nối lại.
 */
export const CALL_RECONNECT_GRACE_MS = 30_000;

/** Cấu hình tính năng gọi cho giao diện (`GET realtime/v1/calls/config`). */
export interface CallConfig {
  /** `false` khi tắt bằng biến môi trường hoặc chưa cấu hình máy chủ LiveKit: giao diện ẩn nút gọi. */
  readonly enabled: boolean;
  readonly maxParticipants: number;
  /**
   * Địa chỉ LiveKit (`wss://...`) để client làm nóng kết nối (tải sẵn thư viện, mở sẵn TLS) trong lúc ĐANG ĐỔ CHUÔNG, trước khi bấm nhận. Không
   * phải bí mật (thẻ vào phòng mới là thứ cấp quyền). Vắng ở máy chủ cũ hoặc khi tắt tính năng gọi.
   */
  readonly liveKitUrl?: string;
}

/** Gốc REST của cuộc gọi (qua gateway). */
export const CALL_REST_ROOT = '/api/realtime/v1/calls';

/** Gọi trong hội thoại ERP Connect (socket của khách HOẶC nhân viên): `{ conversationId, media }`, ack {@link CallAck}. */
export const CONNECT_CALL_INVITE_CLIENT_EVENT = 'connect.call.invite';
/** Gốc REST cuộc gọi của KHÁCH (realtime-api phục vụ qua gateway; thẻ `cx1`). */
export const CONNECT_CALL_REST_ROOT = '/api/connect/v1/calls';
/** Nhân viên gọi khách bằng REST (`{ conversationId, media }` → {@link CallStartResponse}). */
export const CONNECT_CALL_STAFF_START_PATH = '/api/realtime/v1/calls/connect';

/** Đường REST của một thao tác trên cuộc gọi của KHÁCH. */
export function connectCallRestPath(callId: string, action: Exclude<CallRestAction, 'recording'>): string {
  return `${CONNECT_CALL_REST_ROOT}/${encodeURIComponent(callId)}/${action}`;
}

/**
 * Bắt đầu một cuộc gọi bằng REST (khách `POST /api/connect/v1/calls`, nhân viên `POST /api/realtime/v1/calls/connect`): người gọi đã `joined` nên
 * có thẻ vào phòng ngay trong cùng một lượt. Lỗi nghiệp vụ HTTP 200 {@link CallRestFailure}.
 */
export type CallStartResponse =
  | { readonly ok: true; readonly call: CallState; readonly token: CallTokenResponse }
  | CallRestFailure;

/**
 * Thao tác REST trên một cuộc gọi. `events`: mốc đo đạc phía máy khách (`CallClientEventsRequest` trong `call-telemetry.ts`). `add`: chỉ cuộc gọi của KHÁCH
 * (`/api/connect/v1/calls/:id/add`, thân {@link CallAddMessage} không cần `callId`).
 */
export type CallRestAction = 'accept' | 'decline' | 'end' | 'heartbeat' | 'token' | 'recording' | 'events' | 'add';

/** Đường REST của một thao tác trên một cuộc gọi. */
export function callRestPath(callId: string, action: CallRestAction): string {
  return `${CALL_REST_ROOT}/${encodeURIComponent(callId)}/${action}`;
}

/** Thất bại nghiệp vụ của các đường REST thao tác cuộc gọi: HTTP 200, cùng mã lỗi với {@link CallAck}. */
export interface CallRestFailure {
  readonly ok: false;
  readonly error: CallErrorCode;
  /** Câu tiếng Việt hiện cho người dùng. */
  readonly message: string;
}

/**
 * `POST realtime/v1/calls/:callId/accept` (đăng nhập như các đường `calls/*`; thân JSON tuỳ chọn `{}`): NHẬN cuộc gọi và cấp thẻ vào phòng
 * LiveKit trong MỘT lượt, không cần socket. Cùng logic với socket `call.accept` (người gọi thấy "đã nhận", thiết bị khác của người nhận tắt
 * chuông, huỷ push). Gọi lại khi đã nhận rồi vẫn `ok` (cấp thẻ mới). Máy chủ cũ trả 404: client lùi về `call.accept` + `POST .../token`.
 * 401 khi chưa đăng nhập; mọi lỗi nghiệp vụ là HTTP 200 với {@link CallRestFailure}.
 */
export type CallAcceptResponse =
  | { readonly ok: true; readonly call: CallState; readonly token: CallTokenResponse }
  | CallRestFailure;

/**
 * `POST realtime/v1/calls/:callId/decline` (từ chối khi đang đổ chuông) và `POST .../end` (rời; người gọi khi chưa ai nhận là huỷ; dùng được
 * với `navigator.sendBeacon` lúc đóng cửa sổ): `{ ok: true }` hoặc {@link CallRestFailure}. Gọi lại khi đã xử lý rồi vẫn `ok`.
 */
export type CallDeclineResponse = { readonly ok: true } | CallRestFailure;
export type CallEndResponse = CallDeclineResponse;

/**
 * `POST realtime/v1/calls/:callId/heartbeat`: nhịp tim không cần socket (thiết bị đang trong cuộc gọi mà socket chưa nối lại được), trả như
 * {@link CallAck}. Nhịp tim (socket hay REST) giữ người đó trong cuộc khi socket vừa ngắt ({@link CALL_RECONNECT_GRACE_MS}).
 */
export type CallHeartbeatResponse = CallAck;

/** Thẻ vào phòng LiveKit (`POST realtime/v1/calls/:callId/token`): ngắn hạn, riêng từng người, chỉ cấp cho người đang `joined`. */
export interface CallTokenResponse {
  /** Địa chỉ WebSocket của LiveKit (`wss://...`). */
  readonly url: string;
  readonly token: string;
  readonly roomName: string;
  /** Định danh trong phòng = userId. */
  readonly identity: string;
  readonly isHost: boolean;
}

/**
 * Tên phòng LiveKit của một cuộc gọi: gắn công ty để hai công ty không bao giờ trùng phòng. Dùng chung cho máy chủ cấp thẻ và các thao
 * tác quản trị phòng.
 */
export function callRoomName(tenantId: string, callId: string): string {
  return `ep-${tenantId}-${callId}`;
}

/** Dữ liệu trao đổi qua kênh dữ liệu LiveKit (chat trong cuộc gọi). Không lưu ở đâu: chỉ người đang trong cuộc thấy, cuộc gọi hết là mất. */
export const CALL_CHAT_TOPIC = 'ep.call.chat';
/**
 * Tín hiệu "đang ghi âm": người bắt đầu ghi gửi `{ recording: true }` cho cả phòng (gửi lại khi có người mới vào) và `{ recording: false }`
 * khi dừng, để MỌI người trong cuộc thấy banner "X đang ghi âm". Người gửi lấy từ danh tính LiveKit (không tin trường khai trong nội dung).
 * Bản app cũ không biết kênh này nên bỏ qua; chỉ là tín hiệu thông báo, không phải biện pháp chặn ghi âm (quyền ghi do máy chủ kiểm).
 */
export const CALL_RECORDING_TOPIC = 'ep.call.recording';
/**
 * Kênh byte stream LiveKit chở tệp gửi trong chat cuộc gọi (trực tiếp giữa các trình duyệt trong phòng, KHÔNG qua kho lưu trữ của máy chủ
 * và không tạo bản ghi nào). Thuộc tính của stream: {@link CALL_FILE_ATTR_ID} là id tin do người gửi đặt.
 */
export const CALL_FILE_TOPIC = 'ep.call.file';
export const CALL_FILE_ATTR_ID = 'mid';
/** Dung lượng tối đa một tệp trong chat cuộc gọi (người nhận bỏ qua stream lớn hơn), và số tệp tối đa gửi một lượt. */
export const CALL_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const CALL_FILE_MAX_COUNT = 5;

/** Mô tả tệp gắn vào tin chat cuộc gọi (nội dung tệp đi riêng qua {@link CALL_FILE_TOPIC}, chỉ nằm trong bộ nhớ trình duyệt). */
export interface CallChatFile {
  /** Trùng `id` của tin chứa nó. */
  readonly id: string;
  /** Tên đã làm sạch (không có đường dẫn). */
  readonly name: string;
  readonly size: number;
  /** Loại nội dung (MIME) theo đuôi tệp / `File.type`. */
  readonly type: string;
}

export interface CallChatMessage {
  readonly id: string;
  readonly from: string;
  /** Tin có tệp thì `text` để trống. */
  readonly text: string;
  readonly at: string;
  /** Tuỳ chọn (tin chữ cũ không có): tin này là một tệp. */
  readonly file?: CallChatFile;
}
