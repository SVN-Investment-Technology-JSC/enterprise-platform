import { createHash, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { normalizeMeetingCode } from '@enterprise-platform/contracts-chat';
import { isTenantAdmin, tenantActionHeld, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';

const recordingLog = new Logger('CallRecording');

/** Quyền ghi âm cuộc gọi và cuộc họp (khai báo ở registry quyền của tenant). */
const CALL_RECORD_ACTION = 'core.chat.call.record';
import {
  CALL_DEFAULT_MAX_PARTICIPANTS,
  CALL_HEARTBEAT_TTL_MS,
  CALL_RECONNECT_GRACE_MS,
  CALL_INCOMING_EVENT,
  CALL_MODERATE_ACTIONS,
  CALL_RING_TIMEOUT_MS,
  CALL_STATE_EVENT,
  callRoomName,
  callTalkStartedAt,
  MEETING_JOIN_NOT_FOUND_MESSAGE,
  type CallAck,
  type CallConnectRef,
  type CallEndReason,
  type CallEndedPayload,
  type CallMedia,
  type CallErrorCode,
  type CallIncoming,
  type CallMeetingRef,
  type CallModerateAction,
  type CallParticipant,
  type CallParticipantStatus,
  type CallPushCancelReason,
  type CallRingingResponse,
  type CallRingTarget,
  type CallState,
  type ConnectCallEndedParticipant,
  type ConnectCallEndedPayload,
  type ConnectMeetingRoomParticipant,
  type RealtimeEventEnvelope,
  type RealtimeServerEvent,
} from '@enterprise-platform/contracts-realtime';
import type {
  CallDirectoryClient,
  CallEndedPort,
  CallMediaAdmin,
  CallPushPort,
  CallRingDevices,
  ConnectCallAddCheck,
  ConnectCallDirectory,
  ConnectCallEventsPort,
  ConnectCallTarget,
  ConnectMeetingAccess,
  MeetingDirectoryClient,
} from './realtime-call-ports';
import type { MeetingGuest, MeetingGuestDirectory, MeetingGuestLookup } from './realtime-meeting-guests';
import type { CallTenantLimits } from './realtime-tenant-limits';
import type { CoreChatTypingRecipientsClient } from './realtime-core-chat-typing';
import type { CallStore } from './realtime-call-store';
import { absentFromRoom, markMediaTracked, parseCallRoomName, withClientConnected, withRoomPresence, type CallMediaEvent } from './realtime-call-media';
import { ClientEventsLimiter, parseClientCallEvents } from './realtime-call-telemetry';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Bản ghi cuộc gọi giữ tối đa chừng này (đề phòng bản ghi mồ côi); cuộc đã kết thúc giữ thêm ít phút để người đến muộn thấy "đã kết thúc" và để máy khách
 * gửi nốt mốc đo đạc (`POST calls/:id/events`) sau khi cúp máy.
 */
const CALL_RECORD_TTL_MS = 12 * 60 * 60 * 1000;
const ENDED_RECORD_TTL_MS = 10 * 60 * 1000;
/** Nhật ký `call.ringing` giống hệt nhau (app hỏi dồn lúc đổ chuông) chỉ ghi một lần trong chừng này. */
const RINGING_LOG_GAP_MS = 30_000;
/**
 * Người nhận đã bấm Nhận mà sau chừng này hai bên vẫn chưa cùng ở trong phòng LiveKit (chưa có tiếng) thì máy chủ kiểm với LiveKit; vắng thật thì kết thúc gọn
 * "Không kết nối được" (`endReason: 'join_timeout'`) thay vì để người gọi nghe im lặng rồi tự cúp. `CALL_JOIN_TIMEOUT_MS`.
 */
export const CALL_JOIN_TIMEOUT_MS = 20_000;
/** Lúc kiểm, LiveKit thấy người đó ĐANG nối (đã vào phòng, chưa thông ICE: mạng chậm) thì chờ thêm chừng này (một lần) rồi mới quyết. */
export const CALL_JOIN_GRACE_MS = 10_000;
/**
 * Cúp máy chưa tới chừng này sau khi có người nhận (vẫn đang nối, chưa có tiếng) là cúp bình thường, vd. người gọi huỷ đúng lúc bên kia bấm nghe (nối tốt mất
 * ~1 giây): lý do vẫn `hangup` (thời lượng 0), không báo "Không kết nối được" + "kiểm tra mạng" cho một cú bấm có chủ ý.
 */
export const CALL_CONNECT_FAILED_MIN_MS = 5_000;
/**
 * Hẹn giờ chuông chỉ nằm ở replica nhận lệnh gọi; replica đó tắt (triển khai lại) thì chuông không bao giờ tự hết và người gọi kẹt "Đang đổ chuông". Nhịp tim
 * thấy chuông đã quá hạn chừng này mà chưa hết thì tự cho hết chuông.
 */
const RING_OVERDUE_SLACK_MS = 5_000;
/** Số người mời thêm tối đa mỗi lần bấm. */
const MAX_ADD_PER_REQUEST = 50;
/**
 * Trang chat của trợ lý vừa ngắt: chờ chừng này rồi mới coi là trợ lý đã mất (trang tải lại / nối lại ngay thì không làm web đổ chuông
 * thừa). Sau đó còn đang đổ chuông thì gửi lại cuộc gọi đến cho web. 6 giây: trang chat của WebView2 tải lại + bắt tay socket trên máy chậm
 * thường mất 3-5 giây (3 giây trước đây làm web đổ chuông thừa rồi tắt).
 */
export const DESKTOP_RECONNECT_GRACE_MS = 6_000;
/** Chuông còn ít hơn chừng này thì thôi không chuyển sang web nữa (sắp tự nhỡ). */
const MIN_REROUTE_RING_MS = 2_000;
/** Nhặt cuộc đang đổ chuông (`GET calls/ringing`): còn ít hơn chừng này thì không báo nữa (tới nơi đã tự nhỡ). */
const MIN_PICKUP_RING_MS = 1_000;
/** "Thử cuộc gọi đến": chờ chừng này trước khi gửi push thử (để người dùng kịp vuốt tắt app), mỗi người tối đa một lần mỗi quãng dưới. */
export const TEST_RING_DELAY_MS = 10_000;
export const TEST_RING_MIN_INTERVAL_MS = 20_000;
/** Người gọi giả của cuộc gọi thử (không phải người dùng thật; khác mọi người nhận nên không bị lọc). */
const TEST_RING_CALLER_ID = '00000000-0000-4000-8000-000000000000';
/** Vào họp bằng link: tối đa chừng này lần mỗi phút cho một người (chống dò mã và bấm liên tục). */
const MEETING_JOIN_PER_MINUTE = 20;
/** Số vòng thử lại khi phòng họp vừa đóng/hết ngay lúc người này vào. */
const MEETING_JOIN_ATTEMPTS = 3;

export interface CallEmitter {
  /** Gửi vào phòng cá nhân của một người (mọi thiết bị của họ). */
  user(event: RealtimeEventEnvelope): Promise<void>;
  /**
   * Gửi vào phòng riêng của KHÁCH SVN Connect (`connect:customer:<tenant>:<khách>`, `event.userId` = mã khách). Vắng thì không gửi được tới khách (khách
   * vẫn nhặt được bằng `GET /api/connect/v1/calls/ringing` và nhịp tim). Khách không bao giờ ở phòng cá nhân của nhân viên.
   */
  customer?(event: RealtimeEventEnvelope): Promise<void>;
}

/** Khách SVN Connect đang thao tác cuộc gọi (đã xác thực thẻ `cx1` + phiên còn sống ở tầng gọi). */
export interface ConnectCustomerCaller {
  readonly tenantId: string;
  readonly customerId: string;
  /** Phiên của thẻ `cx1` (mỗi máy/trình duyệt của khách một phiên): để chỉ MỘT máy của khách nhận được cuộc gọi. */
  readonly sessionId?: string;
}

/**
 * Mã thiết bị của một yêu cầu: băm phiên đăng nhập (mỗi trình duyệt / app / trợ lý một phiên; làm mới thẻ không đổi phiên). Ghi vào
 * `CallParticipant.device` nên chỉ để băm, không bao giờ để lộ phiên. Không có phiên thì `undefined` (không ràng buộc).
 */
export function callDeviceOf(sessionId: string | undefined): string | undefined {
  return sessionId ? createHash('sha256').update(`call-device:${sessionId}`).digest('base64url').slice(0, 16) : undefined;
}

const ANSWERED_ELSEWHERE = 'Bạn đã nhận cuộc gọi này trên thiết bị khác.';

/** Ai bắt đầu một cuộc gọi Connect: nhân viên (cookie của chính họ để api kiểm phạm vi) hoặc khách. */
export type ConnectCaller =
  | { readonly kind: 'staff'; readonly principal: TenantUserPrincipal; readonly cookieHeader: string | undefined }
  | { readonly kind: 'customer'; readonly customer: ConnectCustomerCaller };

/** Khách gọi tối đa chừng này lần mỗi phút / mỗi giờ (mỗi khách mỗi doanh nghiệp) để không làm phiền nhân viên. */
export const CONNECT_CUSTOMER_CALLS_PER_MINUTE = 3;
export const CONNECT_CUSTOMER_CALLS_PER_HOUR = 20;
/** Thẻ LiveKit của khách sống tối đa chừng này (giây): chỉ dùng để VÀO phòng; rớt hẳn thì xin lại. */
export const CONNECT_CUSTOMER_TOKEN_TTL_SECONDS = 600;
/** Trần số người cuộc gọi nhóm với khách khi api chưa gửi cài đặt của công ty (`connect_schema.call_settings.group_call_max`). */
export const CONNECT_GROUP_CALL_DEFAULT_MAX = 8;
/** Tối đa chừng này người mời thêm mỗi lần bấm "Thêm người" ở cuộc gọi với khách. */
const CONNECT_ADD_PER_REQUEST = 20;
const CONNECT_NOT_FOUND = 'Cuộc gọi không còn.';

/** Phiên "giả" của khách để dùng lại máy trạng thái (chỉ `tenantId`/`userId` được đọc). Không có quyền gì. */
export function connectCustomerPrincipal(customer: ConnectCustomerCaller): TenantUserPrincipal {
  return {
    kind: 'tenant-user',
    tenantId: customer.tenantId,
    tenantSlug: '',
    membershipId: '',
    userId: customer.customerId,
    sessionId: `connect:${customer.sessionId ?? customer.customerId}`,
    email: '',
    displayName: '',
    roles: [],
    permissions: [],
  };
}

/** Mọi tài khoản khách của một cuộc gọi Connect (khách chính + khách của cuộc nhóm), chữ thường. */
export function connectCustomerIdsOf(connect: Pick<CallConnectRef, 'customerId' | 'customerIds'>): string[] {
  return [...new Set([connect.customerId, ...(connect.customerIds ?? [])].map((id) => id.toLowerCase()))];
}

/**
 * Người này là KHÁCH SVN Connect của cuộc gọi: khách của cuộc gọi Connect (1-1 hoặc nhóm), hoặc khách hàng Connect đã vào phòng họp (`connectGuests`). Tín hiệu tới
 * họ đi phòng riêng của khách; họ chỉ thao tác được cuộc có chính mình ở đây.
 */
function isConnectCustomer(call: Pick<CallState, 'connect' | 'connectGuests'>, userId: string): boolean {
  const id = userId.toLowerCase();
  if (call.connectGuests?.some((guest) => guest.toLowerCase() === id)) return true;
  if (!call.connect) return false;
  return call.connect.customerId.toLowerCase() === id || Boolean(call.connect.customerIds?.some((customer) => customer.toLowerCase() === id));
}

/**
 * Bản cuộc gọi Connect gửi cho KHÁCH: chỉ có các khách của cuộc và nhân viên đã gọi / đã nhận máy (không lộ danh sách nhân viên đang được đổ chuông, đã từ chối,
 * đang bận); `names` chỉ giữ tên của người khách được thấy. Không có các khối của họp/khách họp. Phòng họp có khách Connect: xem {@link connectMeetingCustomerView}.
 */
export function connectCustomerView(call: CallState): CallState {
  if (call.meeting && call.connectGuests?.length) return connectMeetingCustomerView(call);
  if (!call.connect) return call;
  const customerId = call.connect.customerId;
  const customers = new Set(connectCustomerIdsOf(call.connect));
  const visible = (p: CallParticipant) =>
    customers.has(p.userId.toLowerCase()) || p.userId === call.initiatorId || p.status === 'joined' || (p.status === 'left' && Boolean(p.joinedAt));
  const participants = call.participants.filter(visible);
  const shown = new Set(participants.map((p) => p.userId.toLowerCase()));
  const names = call.connect.names
    ? Object.fromEntries(Object.entries(call.connect.names).filter(([id]) => shown.has(id.toLowerCase())))
    : undefined;
  const view: CallState = {
    ...call,
    connect: { ...call.connect, ...(names ? { names } : {}) },
    hostId: participants.some((p) => p.userId === call.hostId) ? call.hostId : customerId,
    participants,
  };
  const { kicked, guests, meeting, connectGuests, ...rest } = view;
  void kicked;
  void guests;
  void meeting;
  void connectGuests;
  return rest;
}

/**
 * Bản PHÒNG HỌP gửi cho khách hàng Connect đang ở trong phòng (mẫu màn 14): người đang trong phòng (và chính các khách Connect), tên khách (`guests`); KHÔNG có mã
 * link họp (mã là bí mật của nhân viên), không có danh sách bị mời ra.
 */
export function connectMeetingCustomerView(call: CallState): CallState {
  const customers = new Set((call.connectGuests ?? []).map((id) => id.toLowerCase()));
  const participants = call.participants.filter((p) => p.status === 'joined' || p.status === 'invited' || customers.has(p.userId.toLowerCase()));
  const { kicked, ...rest } = call;
  void kicked;
  return { ...rest, ...(call.meeting ? { meeting: { ...call.meeting, code: '' } } : {}), participants };
}

/** Tên hiển thị của khách trong cuộc (thẻ LiveKit, lưới người tham gia). */
export function connectCustomerName(call: CallState, customerId: string): string {
  const id = customerId.toLowerCase();
  const guest = call.guests ? Object.entries(call.guests).find(([key]) => key.toLowerCase() === id)?.[1] : undefined;
  if (guest) return guest;
  const named = call.connect?.names ? Object.entries(call.connect.names).find(([key]) => key.toLowerCase() === id)?.[1] : undefined;
  if (named) return named;
  return call.connect && call.connect.customerId.toLowerCase() === id ? call.connect.customerName || 'Khách' : 'Khách';
}

const CONNECT_TARGET_FAILURES: Record<Exclude<ConnectCallTarget, { ok: true }>['reason'], [CallErrorCode, string]> = {
  not_found: ['not_found', 'Không tìm thấy hội thoại.'],
  not_supported: ['not_supported', 'Chỉ gọi được trong hội thoại riêng với khách.'],
  forbidden: ['forbidden', 'Bạn không gọi được trong hội thoại này.'],
  feature_disabled: ['feature_disabled', 'Công ty chưa bật tính năng gọi.'],
  unavailable: ['unavailable', 'Chưa kiểm tra được hội thoại, vui lòng thử lại.'],
};

/** Thao tác đến từ đâu: socket realtime hay REST (`POST calls/:id/accept|decline|end|heartbeat`). Chỉ để ghi nhật ký. */
export type CallChannel = 'socket' | 'rest';

/**
 * Nhật ký vòng đời cuộc gọi: MỘT dòng JSON mỗi việc (mời, chuông, nhận, từ chối, hết giờ, cấp thẻ, rời, kết thúc, nhặt chuông), chỉ chứa id và số
 * đo (không tên, không số điện thoại, không thẻ), để chẩn đoán sau sự cố (trạng thái cuộc gọi chỉ ở Valkey và bị xoá 2 phút sau khi kết thúc).
 */
export type CallLifecycleLog = (event: string, fields: Readonly<Record<string, unknown>>) => void;

const lifecycleLogger = new Logger('CallLifecycle');

/** Mặc định: in qua Logger của Nest (stdout của container), không bao giờ ném. Chạy thử nghiệm (Jest đặt `NODE_ENV=test`) thì im. */
export const defaultCallLifecycleLog: CallLifecycleLog = (event, fields) => {
  if (process.env['NODE_ENV'] === 'test') return;
  try {
    lifecycleLogger.log(JSON.stringify({ event, at: new Date().toISOString(), ...fields }));
  } catch {
    // Ghi nhật ký hỏng không được làm hỏng cuộc gọi.
  }
};

export interface RealtimeCallsOptions {
  /** Tắt khi chưa cấu hình LiveKit hoặc đặt `CALL_ENABLED=false`. */
  readonly enabled?: boolean;
  /** Số người tối đa một cuộc (đang tham gia + đang được mời); `CALL_MAX_PARTICIPANTS`. */
  readonly maxParticipants?: number;
  readonly ringTimeoutMs?: number;
  /** Biết người nhận có trợ lý máy tính đang mở trang chat không (để chỉ trợ lý đổ chuông). Vắng thì mọi nơi đổ chuông. */
  readonly ringDevices?: CallRingDevices;
  /** Đẩy FCM cho điện thoại (đổ chuông cả khi app mobile tắt). Vắng thì không đẩy; lỗi đẩy không bao giờ ảnh hưởng cuộc gọi. */
  readonly push?: CallPushPort;
  /** Báo cuộc gọi ĐÃ KẾT THÚC cho worker tạo thẻ cuộc gọi trong hội thoại (RabbitMQ; realtime-api không chạm DB công ty). Vắng thì không tạo; lỗi không ảnh hưởng cuộc gọi. */
  readonly ended?: CallEndedPort;
  /** Tra cuộc họp bằng link ở core API. Vắng thì `meeting.join` trả "chưa bật" (cuộc gọi thường không ảnh hưởng). */
  readonly meetings?: MeetingDirectoryClient;
  /** Hạn mức theo gói (trần số người, bật/tắt gọi, họp bằng link, ghi âm). Vắng thì không có hạn mức riêng của tenant (như trước). */
  readonly limits?: CallTenantLimits;
  /** Tra cuộc họp KHÁCH được vào (đường nội bộ của core). Vắng thì khách không vào được (người trong công ty không ảnh hưởng). */
  readonly guestMeetings?: MeetingGuestDirectory;
  /** Socket của người đang trong cuộc ngắt thì chờ chừng này (nối lại + nhịp tim) rồi mới cho rời; 0 = rời ngay như trước. */
  readonly reconnectGraceMs?: number;
  /** Nhật ký vòng đời cuộc gọi; vắng thì in JSON một dòng qua Logger. */
  readonly log?: CallLifecycleLog;
  /** SVN Connect: hỏi api ai được gọi ai trong hội thoại với khách. Vắng thì cuộc gọi với khách tắt (cuộc gọi nội bộ không ảnh hưởng). */
  readonly connectDirectory?: ConnectCallDirectory;
  /** SVN Connect: đẩy chuông tới thiết bị của khách và báo cuộc gọi kết thúc (worker ghi thẻ). Vắng thì chỉ đổ chuông qua socket, không có thẻ. */
  readonly connectEvents?: ConnectCallEventsPort;
  /**
   * Nhận máy mà sau chừng này hai bên chưa cùng có tiếng thì kiểm với LiveKit (có hay không có webhook), vắng thật thì kết thúc `join_timeout`. Mặc định
   * {@link CALL_JOIN_TIMEOUT_MS}; 0 = tắt (`CALL_JOIN_TIMEOUT_MS=0`).
   */
  readonly joinTimeoutMs?: number;
  /** Chờ thêm khi LiveKit thấy người đó đang nối dở; mặc định {@link CALL_JOIN_GRACE_MS}. */
  readonly joinGraceMs?: number;
}

/** `CALL_JOIN_TIMEOUT_MS` (mili giây): 0 = tắt kiểm "nhận máy mà không vào được phòng"; sai / vắng thì mặc định; nhỏ nhất 10 giây, lớn nhất 2 phút. */
export function callJoinTimeoutMs(env: { readonly CALL_JOIN_TIMEOUT_MS?: string }): number {
  const raw = env.CALL_JOIN_TIMEOUT_MS?.trim();
  if (!raw) return CALL_JOIN_TIMEOUT_MS;
  const parsed = Number(raw);
  if (parsed === 0) return 0;
  return Number.isInteger(parsed) && parsed >= 10_000 && parsed <= 120_000 ? parsed : CALL_JOIN_TIMEOUT_MS;
}

const fail = (error: CallErrorCode, message: string): CallAck => ({ ok: false, error, message });

const countOf = (call: CallState, status: CallParticipantStatus) => call.participants.filter((p) => p.status === status).length;
const statusOf = (call: CallState, userId: string): CallParticipantStatus | undefined =>
  call.participants.find((p) => p.userId === userId)?.status;

/**
 * Đổi trạng thái một người, ghi dấu thời gian vào/rời (cho nhật ký cuộc gọi); giữ `joinedAt`, thông tin phòng LiveKit và thiết bị đã có. `device`: thiết bị
 * vừa đưa người này vào cuộc (chỉ ghi khi chưa có).
 */
function withStatus(call: CallState, userId: string, status: CallParticipantStatus, at?: string, device?: string): CallState {
  return {
    ...call,
    participants: call.participants.map((p): CallParticipant => {
      if (p.userId !== userId) return p;
      const joinedAt = status === 'joined' ? (at ?? p.joinedAt) : p.joinedAt;
      const holder = p.device ?? (status === 'joined' ? device : undefined);
      return {
        userId,
        status,
        ...(joinedAt ? { joinedAt } : {}),
        ...(status === 'left' && at ? { leftAt: at } : {}),
        ...(p.inRoom !== undefined ? { inRoom: p.inRoom } : {}),
        ...(p.roomJoinedAt ? { roomJoinedAt: p.roomJoinedAt } : {}),
        ...(holder ? { device: holder } : {}),
      };
    }),
  };
}

/** Thiết bị đang giữ `userId` trong cuộc là thiết bị KHÁC `device` (cuộc họp bằng link không ràng buộc thiết bị). */
function heldElsewhere(call: CallState, userId: string, device: string | undefined): boolean {
  if (call.meeting || !device) return false;
  const holder = call.participants.find((p) => p.userId === userId)?.device;
  return Boolean(holder && holder !== device);
}

/**
 * Kết thúc cuộc gọi: người đang đổ chuông thành "nhỡ", người đang nghe thành "đã rời". Đã có người nhận máy (từ {@link CALL_CONNECT_FAILED_MIN_MS} trở lên), máy
 * chủ theo dõi được phòng LiveKit mà hai bên CHƯA BAO GIỜ cùng có tiếng (vd. người gọi nghe im lặng rồi cúp, người nhận mãi không vào được phòng) thì lý do là
 * `join_timeout` ("Không kết nối được"), không phải "đã nói chuyện".
 */
function finish(call: CallState, reason: CallEndReason, at: string): CallState {
  const answeredMs = call.answeredAt ? Date.parse(call.answeredAt) : Number.NaN;
  const waitedMs = Date.parse(at) - answeredMs;
  const neverConnected =
    (reason === 'hangup' || reason === 'host_ended') &&
    Number.isFinite(waitedMs) &&
    waitedMs >= CALL_CONNECT_FAILED_MIN_MS &&
    call.mediaTracked === true &&
    !call.connectedAt &&
    !call.meeting;
  return {
    ...call,
    status: 'ended',
    endedAt: at,
    endReason: neverConnected ? 'join_timeout' : reason,
    participants: call.participants.map((p): CallParticipant => {
      if (p.status === 'invited') return { userId: p.userId, status: 'missed' };
      if (p.status === 'joined') return { ...p, status: 'left', leftAt: at };
      return p;
    }),
  };
}

/**
 * Sau mỗi thay đổi: còn ai để nói chuyện không. Hết người đang nghe (và không còn ai đang đổ chuông) thì cuộc 1-1/nhóm vừa gọi kết
 * thúc; phòng họp (đã mời thêm người) thì chủ phòng ở lại một mình vẫn giữ phòng, chỉ đóng khi không còn ai. Chủ phòng rời mà còn người
 * khác thì quyền chủ phòng chuyển cho người đang nghe đầu tiên.
 */
function settle(call: CallState, at: string): CallState {
  if (call.status === 'ended') return call;
  let current = call;
  const joined = current.participants.filter((p) => p.status === 'joined');
  // Khách không bao giờ làm chủ phòng; phòng họp chỉ còn khách (người trong công ty cuối cùng đã rời) thì đóng cho tất cả.
  const staff = joined.filter((p) => !isGuest(current, p.userId));
  if (current.meeting && joined.length > 0 && staff.length === 0) return finish(current, 'hangup', at);
  if (staff.length > 0 && (statusOf(current, current.hostId) !== 'joined' || isGuest(current, current.hostId))) {
    current = { ...current, hostId: staff[0]!.userId };
  }
  const invited = countOf(current, 'invited');
  if (joined.length === 0) return finish(current, 'hangup', at);
  if (invited === 0 && joined.length < 2) {
    // Cuộc gọi với khách (kể cả đã thêm người) không bao giờ thành phòng một người: còn một người là kết thúc.
    if (current.status === 'active') return current.mode === 'pair' || current.connect ? finish(current, 'hangup', at) : current;
    // Chưa ai nhận: nói rõ vì sao (từ chối / không bắt máy / đang bận).
    const reason: CallEndReason =
      countOf(current, 'declined') > 0 ? 'declined' : countOf(current, 'missed') > 0 ? 'timeout' : 'busy';
    return finish(current, reason, at);
  }
  return current;
}

/** Lý do chuông tắt với người TỰ xử lý (nhận / từ chối / rời) lời mời của chính mình. */
function cancelReasonForSelf(next: CallParticipantStatus | undefined): CallPushCancelReason {
  if (next === 'joined') return 'accepted';
  if (next === 'declined') return 'declined';
  return 'left';
}

/** Lý do chuông tắt với người khác: người gọi huỷ, quá giờ chuông (không bắt máy), hoặc cuộc gọi kết thúc vì lý do khác. */
function cancelReasonForOthers(after: CallState, next: CallParticipantStatus | undefined): CallPushCancelReason {
  if (after.status === 'ended') {
    if (after.endReason === 'cancelled') return 'cancelled';
    if (after.endReason === 'hangup' || after.endReason === 'host_ended') return 'ended';
  }
  return next === 'missed' ? 'timeout' : 'ended';
}

/** Người này là KHÁCH (vào bằng link khách, không có tài khoản) của phòng họp. */
function isGuest(call: CallState, userId: string): boolean {
  return Boolean(call.guests && Object.prototype.hasOwnProperty.call(call.guests, userId));
}

function parseUuid(value: unknown): string | undefined {
  return typeof value === 'string' && UUID.test(value) ? value : undefined;
}

const objectOf = (raw: unknown): Record<string, unknown> => (typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {});

interface Tracked {
  readonly tenantId: string;
  readonly callId: string;
  readonly userId: string;
}

/**
 * Tín hiệu mời/chuông của cuộc gọi thoại/video trong chat nội bộ; ÂM THANH và HÌNH ẢNH đi qua LiveKit (SFU), không qua đây.
 *
 * Máy chủ này: kiểm ai được gọi ai (thành viên cuộc trò chuyện do core API quyết định bằng cookie của người gọi; người được chủ phòng
 * mời thêm phải là người dùng của công ty), giữ trạng thái cuộc gọi (ai đang đổ chuông / nghe / bận / chủ phòng), chuông tự tắt sau
 * `ringTimeoutMs`, và thi hành các lệnh của chủ phòng (tắt mic, mời ra, chuyển chủ phòng, kết thúc cho tất cả; tắt/mời ra qua API quản
 * trị của LiveKit). Người thực hiện luôn lấy từ phiên, không lấy từ client. Một người một lúc chỉ ở một cuộc ("dấu bận" trong kho, tự
 * hết nếu máy ngừng gửi nhịp tim).
 */
export class RealtimeCalls {
  private readonly enabled: boolean;
  private readonly maxParticipants: number;
  private readonly ringTimeoutMs: number;
  private readonly ringDevices: CallRingDevices | undefined;
  private readonly push: CallPushPort | undefined;
  private readonly endedPort: CallEndedPort | undefined;
  private readonly meetingDirectory: MeetingDirectoryClient | undefined;
  private readonly tenantLimits: CallTenantLimits | undefined;
  private readonly guestDirectory: MeetingGuestDirectory | undefined;
  private readonly joinLog = new Map<string, number[]>();
  /** Hẹn giờ chuông (chỉ replica nhận lệnh giữ; replica chết thì dấu bận hết hạn và người nhận tự thấy chuông tắt). */
  private readonly ringTimers = new Map<string, Set<() => void>>();
  /** Cuộc gọi mà từng socket đã tham gia (để dọn khi socket ngắt). */
  private readonly sockets = new Map<string, Map<string, Tracked>>();
  private readonly inviteLog = new Map<string, number[]>();
  /**
   * Người đang trong cuộc mà không còn socket nào giữ (socket vừa ngắt, hoặc nhận máy bằng REST): hẹn giờ kiểm "còn sống không" theo
   * `callId:userId`. Có nhịp tim mới thì thôi; quá hạn mà không thấy thì cho rời như trước.
   */
  private readonly liveness = new Map<string, () => void>();
  private readonly reconnectGraceMs: number;
  private readonly log: CallLifecycleLog;
  private missedListener: ((tenantId: string, call: CallState, missedUserIds: readonly string[]) => void) | undefined;
  /** Lần thử cuộc gọi đến gần nhất của từng người (chống bấm dồn). */
  private readonly testRingLog = new Map<string, number>();
  private readonly connectDirectory: ConnectCallDirectory | undefined;
  private readonly connectEvents: ConnectCallEventsPort | undefined;
  /** Lần khách bấm gọi (theo tenant:khách), giữ một giờ: chống khách gọi dồn làm phiền nhân viên. */
  private readonly customerCallLog = new Map<string, number[]>();
  private readonly joinTimeoutMs: number;
  private readonly joinGraceMs: number;
  /** Hẹn kiểm "nhận máy mà không vào được phòng" theo cuộc gọi (chỉ replica nhận máy giữ; dọn khi cuộc kết thúc). */
  private readonly joinTimers = new Map<string, Set<() => void>>();
  /** Giới hạn tần suất gửi mốc đo đạc của máy khách. */
  private readonly clientEventsLimiter = new ClientEventsLimiter();
  /** Lần cuối ghi từng kiểu nhật ký `call.ringing` (chống ngập khi app hỏi dồn). */
  private readonly ringingLogged = new Map<string, number>();

  constructor(
    private readonly store: CallStore,
    private readonly members: CoreChatTypingRecipientsClient,
    private readonly media: CallMediaAdmin,
    private readonly directory: CallDirectoryClient,
    options: RealtimeCallsOptions = {},
    private readonly now: () => number = Date.now,
    private readonly schedule: (fn: () => void, ms: number) => () => void = (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref?.();
      return () => clearTimeout(timer);
    },
  ) {
    this.enabled = options.enabled ?? true;
    this.maxParticipants = Math.max(2, Math.floor(options.maxParticipants ?? CALL_DEFAULT_MAX_PARTICIPANTS));
    this.ringTimeoutMs = options.ringTimeoutMs ?? CALL_RING_TIMEOUT_MS;
    this.ringDevices = options.ringDevices;
    this.push = options.push;
    this.endedPort = options.ended;
    this.meetingDirectory = options.meetings;
    this.tenantLimits = options.limits;
    this.guestDirectory = options.guestMeetings;
    this.reconnectGraceMs = Math.max(0, options.reconnectGraceMs ?? CALL_RECONNECT_GRACE_MS);
    this.log = options.log ?? defaultCallLifecycleLog;
    this.connectDirectory = options.connectDirectory;
    this.connectEvents = options.connectEvents;
    this.joinTimeoutMs = Math.max(0, options.joinTimeoutMs ?? CALL_JOIN_TIMEOUT_MS);
    this.joinGraceMs = Math.max(0, options.joinGraceMs ?? CALL_JOIN_GRACE_MS);
  }

  /**
   * Người nghe "cuộc gọi nhỡ" (đặt sau khi dựng, ví dụ trợ lý máy tính: tránh vòng phụ thuộc). Gọi khi cuộc gọi trong hội thoại kết thúc mà có người
   * được mời không nhận, không tự từ chối (trạng thái cuối `missed`). Lỗi không ảnh hưởng cuộc gọi.
   */
  onMissed(listener: (tenantId: string, call: CallState, missedUserIds: readonly string[]) => void): void {
    this.missedListener = listener;
  }

  /** Ghi một dòng nhật ký vòng đời (cũng dùng ở controller khi cấp thẻ). Không bao giờ ném. */
  lifecycle(event: string, fields: Readonly<Record<string, unknown>>): void {
    try {
      this.log(event, fields);
    } catch {
      // bỏ qua
    }
  }

  /** Số mili giây kể từ lúc cuộc gọi bắt đầu đổ chuông (để đo "bắt máy sau bao lâu", "thẻ cấp sau bao lâu"). */
  sinceStart(call: Pick<CallState, 'startedAt'> | null | undefined): number | undefined {
    const started = call ? Date.parse(call.startedAt) : Number.NaN;
    return Number.isFinite(started) ? Math.max(0, this.now() - started) : undefined;
  }

  /** Khách vào họp được không (đã cấu hình đường tra cuộc họp cho khách). */
  get guestsEnabled(): boolean {
    return this.enabled && Boolean(this.guestDirectory);
  }

  /**
   * Tra cuộc họp khách được vào (core, đường nội bộ). Dùng lúc cấp phiên khách và mỗi lần khách vào phòng, để tắt "cho khách" / thu hồi link có
   * hiệu lực ngay. Tính năng họp bằng link bị tắt theo gói thì coi như không có.
   */
  async guestMeeting(tenantId: string, rawCode: unknown): Promise<MeetingGuestLookup | Extract<CallAck, { ok: false }>> {
    if (!this.guestsEnabled || !this.guestDirectory) return fail('not_supported', 'Khách chưa vào họp được trên hệ thống này.') as Extract<CallAck, { ok: false }>;
    const code = normalizeMeetingCode(rawCode);
    if (!code) return { ok: false, reason: 'not_found' };
    const denied = await this.featureDenied(tenantId, 'feature.meeting_link');
    if (denied) return { ok: false, reason: 'not_found' };
    try {
      return await this.guestDirectory.lookup(tenantId, code);
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  }

  /**
   * KHÁCH vào phòng họp (socket `meeting.join` từ một phiên khách). Thẻ khách đã gắn với đúng một cuộc họp; mã gửi lên phải khớp. Khách KHÔNG mở
   * phòng: phòng chưa có người trong công ty thì trả `not_started` (giao diện chờ rồi thử lại). Tên khách ghi vào `call.guests` để mọi người thấy.
   */
  async joinMeetingAsGuest(guest: MeetingGuest, socketId: string, raw: unknown, emit: CallEmitter): Promise<CallAck> {
    if (!this.enabled) return fail('not_supported', 'Tính năng gọi chưa được bật.');
    const code = normalizeMeetingCode(objectOf(raw)['code']);
    if (!code || code !== guest.code) return fail('not_found', MEETING_JOIN_NOT_FOUND_MESSAGE);
    const { tenantId, guestId: userId } = guest;
    if (!this.allowJoin(userId)) return fail('rate_limited', 'Bạn vào họp quá nhanh, vui lòng thử lại sau ít phút.');
    const lookup = await this.guestMeeting(tenantId, code);
    if (!lookup.ok) {
      if ('error' in lookup) return lookup;
      if (lookup.reason === 'rate_limited') return fail('rate_limited', 'Có quá nhiều lượt vào họp, vui lòng thử lại sau ít phút.');
      if (lookup.reason === 'unavailable') return fail('unavailable', 'Chưa kiểm tra được cuộc họp, vui lòng thử lại.');
      return fail('not_found', MEETING_JOIN_NOT_FOUND_MESSAGE);
    }
    if (lookup.meeting.id !== guest.meetingId) return fail('not_found', MEETING_JOIN_NOT_FOUND_MESSAGE);
    const notStarted = fail('not_started', 'Cuộc họp chưa bắt đầu. Bạn sẽ được vào ngay khi người tổ chức mở phòng.');
    const callId = await this.store.meetingRoom(tenantId, guest.meetingId);
    if (!callId) return notStarted;
    if ((await this.store.claimUser(tenantId, userId, callId, CALL_HEARTBEAT_TTL_MS)) !== null) {
      return fail('busy', 'Bạn đang ở trong cuộc họp này ở một cửa sổ khác.');
    }
    const at = new Date(this.now()).toISOString();
    const outcome = await this.store.mutate<CallAck>(tenantId, callId, (call) => {
      if (!call || call.status === 'ended' || !call.meeting || call.meeting.id !== guest.meetingId) return { result: notStarted };
      if (call.kicked?.includes(userId)) return { result: fail('forbidden', 'Bạn đã bị chủ phòng mời ra khỏi cuộc họp này.') };
      const staffHere = call.participants.some((p) => p.status === 'joined' && !isGuest(call, p.userId));
      if (!staffHere) return { result: notStarted };
      if (statusOf(call, userId) === 'joined') return { result: { ok: true, call } as CallAck };
      const active = call.participants.filter((p) => p.status === 'joined' || p.status === 'invited').length;
      if (active >= call.maxParticipants) return { result: fail('too_many', `Cuộc họp đã đủ ${call.maxParticipants} người.`) };
      const next: CallState = {
        ...call,
        guests: { ...(call.guests ?? {}), [userId]: guest.name },
        participants: [...call.participants.filter((p) => p.userId !== userId), { userId, status: 'joined', joinedAt: at }],
      };
      return { next, result: { ok: true, call: next } as CallAck };
    });
    if (!outcome.ok) {
      await this.store.releaseUser(tenantId, userId, callId);
      return outcome;
    }
    this.track(socketId, { tenantId, callId, userId });
    await this.broadcastState(tenantId, outcome.call, emit);
    return outcome;
  }

  get settings() {
    return { enabled: this.enabled, maxParticipants: this.maxParticipants };
  }

  /** Cấu hình cho giao diện của một tenant: trần số người đã thu hẹp theo gói. */
  async settingsFor(tenantId: string) {
    return { enabled: this.enabled, maxParticipants: await this.ceiling(tenantId) };
  }

  /**
   * Trần số người của tenant: `min(trần hệ thống, trần theo gói)`. Hạn mức của gói chỉ thu hẹp, không bao giờ nới trần cứng của hệ
   * thống (`CALL_MAX_PARTICIPANTS`). Chỉ áp cho cuộc/phòng MỚI mở; phòng đang có giữ trần đã ghi trong bản ghi.
   */
  private async ceiling(tenantId: string): Promise<number> {
    const tenant = await this.tenantLimits?.participantCeiling(tenantId).catch(() => undefined);
    return tenant === undefined ? this.maxParticipants : Math.min(this.maxParticipants, tenant);
  }

  /** `fail` khi tính năng bị tắt theo gói của tenant, ngược lại `null` (kể cả khi không hỏi được Platform). */
  private async featureDenied(tenantId: string, featureKey: string): Promise<CallAck | null> {
    const message = await this.tenantLimits?.featureDisabledMessage(tenantId, featureKey).catch(() => null);
    return message ? fail('feature_disabled', message) : null;
  }

  /**
   * Bắt đầu ghi âm cuộc gọi (ghi chạy trên máy người ghi; máy chủ chỉ cho phép hay không theo `feature.call_recording`).
   * Phải đang `joined` trong cuộc gọi. Trả `ok: false` kèm thông báo khi bị chặn.
   */
  async authorizeRecording(principal: TenantUserPrincipal, callId: string): Promise<{ readonly ok: true } | Extract<CallAck, { ok: false }>> {
    const allowed = await this.authorizeToken(principal, callId);
    if (!allowed.ok) return allowed;
    if (allowed.call.connect) return fail('forbidden', 'Không ghi âm cuộc gọi với khách.') as Extract<CallAck, { ok: false }>;
    // Ghi âm là ghi lại giọng nói của đồng nghiệp nên cần quyền riêng (migration core 0040 đã cấp sẵn cho mọi vai trò hiện có).
    if (!isTenantAdmin(principal.roles) && !tenantActionHeld(principal.permissions ?? [], CALL_RECORD_ACTION))
      return fail('forbidden', 'Bạn chưa được cấp quyền ghi âm cuộc gọi. Hãy liên hệ quản trị viên.');
    const denied = await this.featureDenied(principal.tenantId, 'feature.call_recording');
    if (denied && !denied.ok) return denied;
    // Nhật ký máy chủ: ai bắt đầu ghi cuộc nào, lúc nào (chưa vào bảng audit của công ty vì realtime-api không chạm DB công ty).
    recordingLog.log(JSON.stringify({ event: 'call.recording.start', tenantId: principal.tenantId, userId: principal.userId, callId, at: new Date().toISOString() }));
    return { ok: true };
  }

  async invite(
    principal: TenantUserPrincipal,
    socketId: string,
    cookieHeader: string | undefined,
    raw: unknown,
    emit: CallEmitter,
  ): Promise<CallAck> {
    if (!this.enabled) return fail('not_supported', 'Tính năng gọi chưa được bật.');
    // Bắt đầu cuộc gọi cần `feature.video_call`; NHẬN cuộc gọi (accept) không bị chặn để người được mời vẫn vào được.
    const denied = await this.featureDenied(principal.tenantId, 'feature.video_call');
    if (denied) return denied;
    const body = objectOf(raw);
    const conversationId = parseUuid(body['conversationId']);
    const media = body['media'] === 'audio' || body['media'] === 'video' ? body['media'] : undefined;
    if (!conversationId || !media) return fail('invalid', 'Yêu cầu gọi không hợp lệ.');
    if (!this.allowInvite(principal.userId)) return fail('rate_limited', 'Bạn gọi quá nhiều lần, vui lòng thử lại sau ít phút.');

    let recipients: Awaited<ReturnType<CoreChatTypingRecipientsClient['recipients']>>;
    try {
      recipients = await this.members.recipients(cookieHeader, conversationId);
    } catch {
      return fail('unavailable', 'Chưa kiểm tra được cuộc trò chuyện, vui lòng thử lại.');
    }
    if (!recipients) return fail('forbidden', 'Bạn không thuộc cuộc trò chuyện này.');
    if (recipients.audience === 'company') {
      return fail('not_supported', 'Chỉ gọi được trong cuộc trò chuyện 1-1 hoặc nhóm.');
    }
    const invitees = [...new Set(recipients.userIds)].filter((id) => id.toLowerCase() !== principal.userId.toLowerCase());
    if (invitees.length === 0) return fail('invalid', 'Cuộc trò chuyện này không có ai để gọi.');
    const maxParticipants = await this.ceiling(principal.tenantId);
    if (1 + invitees.length > maxParticipants) {
      return fail('too_many', `Cuộc gọi tối đa ${maxParticipants} người. Nhóm này quá đông để gọi cùng lúc.`);
    }

    const tenantId = principal.tenantId;
    const callId = randomUUID();
    const holdMs = this.ringTimeoutMs + 15_000;
    if ((await this.store.claimUser(tenantId, principal.userId, callId, holdMs)) !== null) {
      return fail('busy', 'Bạn đang trong một cuộc gọi khác.');
    }
    const startedAt = new Date(this.now()).toISOString();
    const callerDevice = callDeviceOf(principal.sessionId);
    const participants: CallParticipant[] = [{ userId: principal.userId, status: 'joined', joinedAt: startedAt, ...(callerDevice ? { device: callerDevice } : {}) }];
    const ringing: string[] = [];
    for (const userId of invitees) {
      const other = await this.store.claimUser(tenantId, userId, callId, holdMs);
      participants.push(other === null ? { userId, status: 'invited', invitedAt: startedAt } : { userId, status: 'busy' });
      if (other === null) ringing.push(userId);
    }
    if (ringing.length === 0) {
      await this.store.releaseUser(tenantId, principal.userId, callId);
      // Ai cũng đang bận: vẫn ghi thẻ cuộc gọi "máy bận" vào hội thoại (người gọi thấy "Người nhận đang bận", người bận thấy và được báo
      // "Cuộc gọi nhỡ") thay vì lặng lẽ bỏ qua.
      const busyCall: CallState = {
        callId,
        conversationId,
        media,
        initiatorId: principal.userId,
        hostId: principal.userId,
        mode: 'pair',
        status: 'ended',
        participants: participants.map((p): CallParticipant => (p.status === 'joined' ? { userId: p.userId, status: 'left', joinedAt: startedAt, leftAt: startedAt } : p)),
        maxParticipants,
        startedAt,
        endedAt: startedAt,
        endReason: 'busy',
      };
      this.logEnded(tenantId, busyCall);
      this.lifecycle('call.invite', { tenantId, callId, userId: principal.userId, media, outcome: 'busy', busy: participants.length - 1 });
      // Người bận đang ở cuộc khác vẫn được báo ngay (giao diện đang gọi hiện "X vừa gọi bạn") thay vì chỉ thấy thẻ "nhỡ" sau khi xong cuộc.
      await this.broadcastState(tenantId, busyCall, emit, [principal.userId]);
      return fail('busy', invitees.length === 1 ? 'Người này đang trong một cuộc gọi khác.' : 'Mọi người đều đang bận.');
    }

    const call: CallState = {
      callId,
      conversationId,
      media,
      initiatorId: principal.userId,
      hostId: principal.userId,
      mode: 'pair',
      status: 'ringing',
      participants,
      maxParticipants,
      startedAt,
    };
    await this.store.create(tenantId, call, CALL_RECORD_TTL_MS);
    this.track(socketId, { tenantId, callId, userId: principal.userId });
    this.scheduleRing(tenantId, callId, emit);
    this.lifecycle('call.invite', {
      tenantId,
      callId,
      userId: principal.userId,
      media,
      outcome: 'ringing',
      invited: ringing,
      busy: participants.filter((p) => p.status === 'busy').map((p) => p.userId),
    });
    await this.ring(tenantId, call, ringing, emit, principal.userId);
    return { ok: true, call };
  }

  /* ------------------------------- SVN Connect: khách ↔ nhân viên ------------------------------- */

  /** Cuộc gọi với khách có bật không (tính năng gọi bật và đã cấu hình đường hỏi api). */
  get connectEnabled(): boolean {
    return this.enabled && Boolean(this.connectDirectory);
  }

  /**
   * Bắt đầu cuộc gọi 1-1 trong hội thoại SVN Connect. Nhân viên gọi khách: api kiểm quyền hộp thư + phạm vi xem khách bằng cookie của chính nhân viên; mọi
   * thiết bị của khách đổ chuông. Khách gọi: api chọn nhân viên đổ chuông (phụ trách / thành viên / được giao / Hộp thư chung), khách không thấy danh sách;
   * ai nhận trước thì được, những người còn lại tắt chuông. Dùng lại nguyên máy trạng thái (chuông, bận, nhịp tim, chờ nối lại, thẻ cuộc gọi).
   * `socketId = null` (REST): người gọi phải gửi nhịp tim, im lặng quá hạn thì rời.
   */
  async startConnect(caller: ConnectCaller, socketId: string | null, raw: unknown, emit: CallEmitter, via: CallChannel = 'socket'): Promise<CallAck> {
    if (!this.connectEnabled || !this.connectDirectory) return fail('not_supported', 'Tính năng gọi chưa được bật.');
    const tenantId = caller.kind === 'staff' ? caller.principal.tenantId : caller.customer.tenantId;
    const callerId = caller.kind === 'staff' ? caller.principal.userId : caller.customer.customerId;
    // NHÂN VIÊN gọi: luôn là doanh nghiệp → cổng `feature.video_call` của gói ngay. KHÁCH gọi: hoãn tới khi biết hội thoại, vì VÙNG CÁ NHÂN không có gói (bỏ cổng).
    if (caller.kind === 'staff') {
      const denied = await this.featureDenied(tenantId, 'feature.video_call');
      if (denied) return denied;
    }
    const body = objectOf(raw);
    const conversationId = parseUuid(body['conversationId']);
    const media: CallMedia | undefined = body['media'] === 'audio' || body['media'] === 'video' ? body['media'] : undefined;
    if (!conversationId || !media) return fail('invalid', 'Yêu cầu gọi không hợp lệ.');
    const allowed = caller.kind === 'staff' ? this.allowInvite(callerId) : this.allowCustomerCall(tenantId, callerId);
    if (!allowed) return fail('rate_limited', 'Bạn gọi quá nhiều lần, vui lòng thử lại sau ít phút.');

    let target: ConnectCallTarget;
    try {
      target =
        caller.kind === 'staff'
          ? await this.connectDirectory.staffTarget(caller.cookieHeader, conversationId)
          : await this.connectDirectory.customerTarget(tenantId, callerId, conversationId);
    } catch {
      target = { ok: false, reason: 'unavailable' };
    }
    if (!target.ok) {
      const [error, message] = CONNECT_TARGET_FAILURES[target.reason] ?? CONNECT_TARGET_FAILURES.unavailable;
      this.lifecycle('call.invite', { tenantId, userId: callerId, connect: true, outcome: 'denied', reason: target.reason });
      return fail(error, target.message || message);
    }
    // Khách gọi doanh nghiệp: cổng `feature.video_call` của gói. Vùng cá nhân (`target.personal`) không có gói → bỏ qua (api đã quyết theo cài đặt vùng cá nhân).
    if (caller.kind === 'customer' && target.personal !== true) {
      const denied = await this.featureDenied(tenantId, 'feature.video_call');
      if (denied) return denied;
    }
    if (caller.kind === 'customer' && target.customerId.toLowerCase() !== callerId.toLowerCase()) return fail('not_found', 'Không tìm thấy hội thoại.');
    const group = target.group === true;
    const self = callerId.toLowerCase();
    // Cuộc NHÓM (hội thoại nhóm): đổ chuông mọi khách đang hoạt động và nhân viên thành viên của nhóm (trừ người gọi), trong trần số người của công ty.
    const groupMax = group ? Math.max(2, Math.min(await this.ceiling(tenantId), target.maxParticipants ?? CONNECT_GROUP_CALL_DEFAULT_MAX)) : 2;
    const groupCustomers = group ? (target.customers ?? []).map((c) => ({ id: c.id.toLowerCase(), name: c.name })) : [];
    const invitees = group
      ? [...new Set([...groupCustomers.map((c) => c.id), ...target.staffIds.map((id) => id.toLowerCase())])].filter((id) => id !== self).slice(0, groupMax - 1)
      : caller.kind === 'staff'
        ? [target.customerId]
        : [...new Set(target.staffIds.map((id) => id.toLowerCase()))].filter((id) => id !== self).slice(0, 20);
    if (invitees.length === 0) {
      return fail('unavailable', group ? 'Nhóm chưa có ai khác để gọi.' : 'Chưa có nhân viên nhận cuộc gọi lúc này, bạn hãy nhắn tin.');
    }
    const callerName = caller.kind === 'staff' ? caller.principal.displayName || caller.principal.email || 'Nhân viên' : target.customerName || 'Khách';
    const customerIds = group ? [...new Set([...(caller.kind === 'customer' ? [self] : []), ...groupCustomers.map((c) => c.id)])] : [target.customerId];
    const connect: CallConnectRef = {
      conversationId,
      customerId: group ? (caller.kind === 'customer' ? self : (customerIds[0] ?? target.customerId)) : target.customerId,
      // Cuộc nhóm: nhân viên được đổ chuông thấy tên NHÓM (tên từng khách nằm ở `names`).
      customerName: (group ? target.conversationTitle || target.customerName : target.customerName) || 'Khách',
      staffName: caller.kind === 'staff' ? callerName : null,
      callerType: caller.kind,
      tenantCode: target.tenantCode,
      businessName: target.businessName,
      ...(group
        ? {
            group: true,
            conversationKind: 'group' as const,
            customerIds,
            names: {
              ...Object.fromEntries(groupCustomers.map((c) => [c.id, c.name])),
              ...(target.staffNames ?? {}),
              [self]: callerName,
            },
          }
        : {}),
    };

    const callId = randomUUID();
    const holdMs = this.ringTimeoutMs + 15_000;
    if ((await this.store.claimUser(tenantId, callerId, callId, holdMs)) !== null) return fail('busy', 'Bạn đang trong một cuộc gọi khác.');
    const startedAt = new Date(this.now()).toISOString();
    const callerDevice = callDeviceOf(caller.kind === 'staff' ? caller.principal.sessionId : connectCustomerPrincipal(caller.customer).sessionId);
    const participants: CallParticipant[] = [{ userId: callerId, status: 'joined', joinedAt: startedAt, ...(callerDevice ? { device: callerDevice } : {}) }];
    const ringing: string[] = [];
    for (const userId of invitees) {
      const other = await this.store.claimUser(tenantId, userId, callId, holdMs);
      participants.push(other === null ? { userId, status: 'invited', invitedAt: startedAt } : { userId, status: 'busy' });
      if (other === null) ringing.push(userId);
    }
    const base = { callId, connect, media, initiatorId: callerId, hostId: callerId, mode: 'pair' as const, maxParticipants: groupMax, startedAt };
    if (ringing.length === 0) {
      await this.store.releaseUser(tenantId, callerId, callId);
      const busyCall: CallState = {
        ...base,
        status: 'ended',
        participants: participants.map((p): CallParticipant => (p.status === 'joined' ? { userId: p.userId, status: 'left', joinedAt: startedAt, leftAt: startedAt } : p)),
        endedAt: startedAt,
        endReason: 'busy',
      };
      this.logEnded(tenantId, busyCall);
      this.lifecycle('call.invite', { tenantId, callId, userId: callerId, media, connect: caller.kind, outcome: 'busy', busy: invitees.length });
      await this.broadcastState(tenantId, busyCall, emit, [callerId]);
      return fail('busy', group ? 'Mọi người trong nhóm đều đang bận.' : caller.kind === 'staff' ? 'Khách đang trong một cuộc gọi khác.' : 'Nhân viên đang bận, bạn hãy thử lại sau hoặc nhắn tin.');
    }
    const call: CallState = { ...base, status: 'ringing', participants };
    await this.store.create(tenantId, call, CALL_RECORD_TTL_MS);
    const entry: Tracked = { tenantId, callId, userId: callerId };
    await this.store.markSeen(tenantId, callId, callerId, CALL_HEARTBEAT_TTL_MS).catch(() => undefined);
    if (socketId) this.track(socketId, entry);
    else this.watch(entry, CALL_HEARTBEAT_TTL_MS, emit, 'heartbeat_lost');
    this.scheduleRing(tenantId, callId, emit);
    this.lifecycle('call.invite', {
      tenantId,
      callId,
      userId: callerId,
      media,
      connect: caller.kind,
      via,
      outcome: 'ringing',
      invited: ringing,
      busy: participants.filter((p) => p.status === 'busy').map((p) => p.userId),
    });
    await this.ring(tenantId, call, ringing, emit, callerId);
    return { ok: true, call: caller.kind === 'customer' ? connectCustomerView(call) : call };
  }

  /** Cuộc gọi `callId` có phải của chính khách này không (khách KHÔNG BAO GIỜ thao tác được cuộc gọi nội bộ hay cuộc của khách khác: cùng câu "không còn"). */
  private async customerCall(customer: ConnectCustomerCaller, raw: unknown): Promise<CallState | Extract<CallAck, { ok: false }>> {
    if (!this.connectEnabled) return fail('not_supported', 'Tính năng gọi chưa được bật.') as Extract<CallAck, { ok: false }>;
    const callId = this.callIdOf(raw);
    if (!callId) return fail('invalid', 'Yêu cầu không hợp lệ.') as Extract<CallAck, { ok: false }>;
    const call = await this.store.get(customer.tenantId, callId);
    if (!call || !isConnectCustomer(call, customer.customerId)) return fail('not_found', CONNECT_NOT_FOUND) as Extract<CallAck, { ok: false }>;
    return call;
  }

  private static customerAck(ack: CallAck): CallAck {
    return ack.ok ? { ok: true, call: connectCustomerView(ack.call) } : ack;
  }

  /** Khách NHẬN cuộc gọi nhân viên gọi tới (socket hoặc REST một lượt). */
  async customerAccept(customer: ConnectCustomerCaller, socketId: string | null, raw: unknown, emit: CallEmitter, via: CallChannel = 'socket'): Promise<CallAck> {
    const call = await this.customerCall(customer, raw);
    if ('ok' in call) return call;
    return RealtimeCalls.customerAck(await this.accept(connectCustomerPrincipal(customer), socketId, { callId: call.callId }, emit, via));
  }

  async customerDecline(customer: ConnectCustomerCaller, raw: unknown, emit: CallEmitter, via: CallChannel = 'socket'): Promise<CallAck> {
    const call = await this.customerCall(customer, raw);
    if ('ok' in call) return call;
    return RealtimeCalls.customerAck(await this.decline(connectCustomerPrincipal(customer), { callId: call.callId }, emit, via));
  }

  /** Khách rời / kết thúc (người gọi khi chưa ai nhận là huỷ). Không có "kết thúc cho tất cả". */
  async customerEnd(customer: ConnectCustomerCaller, raw: unknown, emit: CallEmitter, via: CallChannel = 'socket'): Promise<CallAck> {
    const call = await this.customerCall(customer, raw);
    if ('ok' in call) return call;
    return RealtimeCalls.customerAck(await this.end(connectCustomerPrincipal(customer), { callId: call.callId }, emit, via));
  }

  async customerHeartbeat(customer: ConnectCustomerCaller, raw: unknown, socketId: string | null, emit?: CallEmitter): Promise<CallAck> {
    const call = await this.customerCall(customer, raw);
    if ('ok' in call) return call;
    return RealtimeCalls.customerAck(await this.heartbeat(connectCustomerPrincipal(customer), { callId: call.callId }, socketId, emit));
  }

  /** Khách xin thẻ LiveKit: chỉ cho cuộc của chính khách mà khách đang `joined`. */
  async customerAuthorizeToken(customer: ConnectCustomerCaller, callId: string): Promise<Awaited<ReturnType<RealtimeCalls['authorizeToken']>>> {
    const call = await this.customerCall(customer, { callId });
    if ('ok' in call) return call;
    const allowed = await this.authorizeToken(connectCustomerPrincipal(customer), call.callId);
    return allowed.ok ? { ...allowed, call: connectCustomerView(allowed.call), isHost: false } : allowed;
  }

  /** Cuộc gọi đang đổ chuông cho khách (nhặt chuông đã lỡ). */
  async customerRinging(customer: ConnectCustomerCaller): Promise<CallRingingResponse> {
    if (!this.connectEnabled) return { items: [] };
    const result = await this.ringing(connectCustomerPrincipal(customer));
    return {
      items: result.items
        .filter((item) => isConnectCustomer(item.call, customer.customerId))
        .map((item) => ({ call: connectCustomerView(item.call), ringTimeoutMs: item.ringTimeoutMs, ringOn: 'all' as const })),
    };
  }

  /** KHÁCH đang trong cuộc gọi Connect mời thêm người của hội thoại (socket `call.add` của khách / REST `POST /api/connect/v1/calls/:id/add`). */
  async customerAdd(customer: ConnectCustomerCaller, raw: unknown, emit: CallEmitter): Promise<CallAck> {
    const call = await this.customerCall(customer, raw);
    if ('ok' in call) return call;
    if (call.meeting) return fail('not_supported', 'Khách không mời thêm người vào phòng họp.');
    return RealtimeCalls.customerAck(await this.connectAdd({ kind: 'customer', customer }, call, raw, emit));
  }

  /**
   * "👥 Thêm người" (mẫu màn 13) trong cuộc gọi SVN Connect: người ĐANG trong cuộc (nhân viên; khách khi công ty bật `customerAddPeople`) mời thêm nhân viên
   * (`userIds`) và/hoặc khách của hội thoại (`customerIds`). api quyết ai hợp lệ (người gọi là nhân viên: cookie của chính họ + phạm vi hội thoại; khách: chỉ người
   * của chính hội thoại) và trần số người theo cài đặt công ty. Cuộc thành cuộc nhóm (`connect.group`, `mode: 'room'`); người được mời đổ chuông như cuộc gọi đến
   * (khách: socket + đẩy tới mọi thiết bị; nhân viên: socket + đẩy cuộc gọi nội bộ). Người đang bận ở cuộc khác thì bỏ qua.
   */
  private async connectAdd(actor: ConnectCaller, current: CallState, raw: unknown, emit: CallEmitter): Promise<CallAck> {
    const connect = current.connect;
    if (!connect || !this.connectDirectory) return fail('not_supported', 'Cuộc gọi này không mời thêm được.');
    const tenantId = actor.kind === 'staff' ? actor.principal.tenantId : actor.customer.tenantId;
    const actorId = (actor.kind === 'staff' ? actor.principal.userId : actor.customer.customerId).toLowerCase();
    const body = objectOf(raw);
    const ids = (key: string) => (Array.isArray(body[key]) ? (body[key] as unknown[]).map(parseUuid) : []);
    const rawUsers = ids('userIds');
    const rawCustomers = ids('customerIds');
    if (rawUsers.some((id) => id === undefined) || rawCustomers.some((id) => id === undefined)) return fail('invalid', 'Danh sách người mời không hợp lệ.');
    const userIds = [...new Set((rawUsers as string[]).map((id) => id.toLowerCase()))].filter((id) => id !== actorId);
    const customerIds = [...new Set((rawCustomers as string[]).map((id) => id.toLowerCase()))].filter((id) => id !== actorId);
    if (userIds.length + customerIds.length === 0 || userIds.length + customerIds.length > CONNECT_ADD_PER_REQUEST) return fail('invalid', 'Danh sách người mời không hợp lệ.');
    if (current.status === 'ended') return fail('ended', 'Cuộc gọi đã kết thúc.');
    if (current.participants.find((p) => p.userId.toLowerCase() === actorId)?.status !== 'joined') {
      return fail('forbidden', 'Bạn cần đang ở trong cuộc gọi mới mời thêm được người.');
    }
    if (!this.allowInvite(actorId)) return fail('rate_limited', 'Bạn mời quá nhiều lần, vui lòng thử lại sau ít phút.');
    const checker =
      actor.kind === 'staff'
        ? this.connectDirectory.staffAddCheck?.bind(this.connectDirectory, actor.cookieHeader, connect.conversationId, userIds, customerIds)
        : this.connectDirectory.customerAddCheck?.bind(this.connectDirectory, tenantId, actorId, connect.conversationId, userIds, customerIds);
    if (!checker) return fail('not_supported', 'Chưa mời thêm người được trên hệ thống này.');
    let check: ConnectCallAddCheck;
    try {
      check = await checker();
    } catch {
      check = { ok: false, reason: 'unavailable' };
    }
    if (!check.ok) {
      const messages: Record<string, [CallErrorCode, string]> = {
        not_found: ['not_found', 'Không tìm thấy hội thoại.'],
        not_supported: ['not_supported', 'Công ty chưa bật gọi nhóm với khách.'],
        forbidden: ['forbidden', 'Bạn không mời được những người này.'],
        unavailable: ['unavailable', 'Chưa kiểm tra được danh sách, vui lòng thử lại.'],
      };
      const [error, message] = messages[check.reason] ?? messages['unavailable']!;
      this.lifecycle('call.add', { tenantId, callId: current.callId, userId: actorId, connect: actor.kind, ok: false, reason: check.reason });
      return fail(error, check.message || message);
    }
    const valid = [...check.staff, ...check.customers].map((p) => ({ ...p, id: p.id.toLowerCase() }));
    if (valid.length === 0) return fail('forbidden', 'Không mời được những người này.');
    const holdMs = this.ringTimeoutMs + 15_000;
    const at = new Date(this.now()).toISOString();
    const claimed: string[] = [];
    for (const person of valid) {
      const status = statusOf(current, person.id);
      if (status === 'joined' || status === 'invited') continue;
      if ((await this.store.claimUser(tenantId, person.id, current.callId, holdMs)) === null) claimed.push(person.id);
    }
    if (claimed.length === 0) return fail('busy', 'Những người này đang bận hoặc đã ở trong cuộc gọi.');
    const cap = Math.max(current.maxParticipants, Math.min(await this.ceiling(tenantId), check.maxParticipants));
    const addedCustomers = check.customers.map((c) => c.id.toLowerCase()).filter((id) => claimed.includes(id));
    const actorName =
      actor.kind === 'staff' ? actor.principal.displayName || actor.principal.email || 'Nhân viên' : connectCustomerName(current, actorId);
    const outcome = await this.store.mutate(tenantId, current.callId, (call) => {
      if (!call || call.status === 'ended' || !call.connect) return { result: fail('ended', 'Cuộc gọi đã kết thúc.') };
      const active = call.participants.filter((p) => p.status === 'joined' || p.status === 'invited').length;
      const fresh = claimed.filter((id) => statusOf(call, id) !== 'joined' && statusOf(call, id) !== 'invited');
      if (active + fresh.length > cap) return { result: fail('too_many', `Cuộc gọi tối đa ${cap} người.`) };
      const kept = call.participants.filter((p) => !fresh.includes(p.userId));
      const next: CallState = {
        ...call,
        mode: 'room',
        maxParticipants: cap,
        connect: {
          ...call.connect,
          group: true,
          customerIds: [...new Set([...connectCustomerIdsOf(call.connect), ...addedCustomers])],
          names: { ...(call.connect.names ?? {}), ...Object.fromEntries(valid.map((p) => [p.id, p.name])), [actorId]: actorName },
        },
        participants: [...kept, ...fresh.map((userId): CallParticipant => ({ userId, status: 'invited', invitedAt: at }))],
      };
      return { next, result: { ok: true, call: next } as CallAck };
    });
    if (!outcome.ok) {
      await Promise.allSettled(claimed.map((userId) => this.store.releaseUser(tenantId, userId, current.callId)));
      return outcome;
    }
    this.lifecycle('call.add', { tenantId, callId: current.callId, userId: actorId, connect: actor.kind, ok: true, invited: claimed });
    this.scheduleRing(tenantId, current.callId, emit);
    await this.ring(tenantId, outcome.call, claimed, emit, actorId);
    return outcome;
  }

  /**
   * KHÁCH HÀNG Connect vào phòng họp của một cuộc họp gắn hội thoại (mẫu màn 14; socket khách `connect.meeting.join` hoặc REST `POST /api/connect/v1/calls/meetings/:id/join`).
   * api xác nhận khách thuộc hội thoại của cuộc họp và cuộc họp chưa huỷ (mỗi lần vào đều hỏi lại). Như khách vào bằng link: KHÔNG mở phòng (phòng chưa có nhân viên
   * thì `not_started`, giao diện chờ rồi thử lại), không làm chủ phòng, không mời ai; phòng đóng khi nhân viên cuối cùng rời. Tên khách vào `guests`, id vào
   * `connectGuests` (tín hiệu đi phòng riêng của khách, thẻ LiveKit chỉ vào đúng phòng này). `socketId = null` (REST): phải gửi nhịp tim.
   */
  async joinMeetingAsCustomer(customer: ConnectCustomerCaller, socketId: string | null, raw: unknown, emit: CallEmitter): Promise<CallAck> {
    if (!this.connectEnabled || !this.connectDirectory?.customerMeeting) return fail('not_supported', 'Họp online với khách chưa được bật.');
    const meetingId = parseUuid(objectOf(raw)['meetingId']);
    if (!meetingId) return fail('invalid', 'Yêu cầu không hợp lệ.');
    const { tenantId } = customer;
    const userId = customer.customerId.toLowerCase();
    if (!this.allowJoin(userId)) return fail('rate_limited', 'Bạn vào họp quá nhanh, vui lòng thử lại sau ít phút.');
    const denied = await this.featureDenied(tenantId, 'feature.meeting_link');
    if (denied) return denied;
    let access: ConnectMeetingAccess;
    try {
      access = await this.connectDirectory.customerMeeting(tenantId, userId, meetingId);
    } catch {
      access = { ok: false, reason: 'unavailable' };
    }
    if (!access.ok) {
      return access.reason === 'unavailable' ? fail('unavailable', 'Chưa kiểm tra được cuộc họp, vui lòng thử lại.') : fail('not_found', access.message || MEETING_JOIN_NOT_FOUND_MESSAGE);
    }
    const roomMeetingId = access.meeting.id;
    const notStarted = fail('not_started', 'Cuộc họp chưa bắt đầu. Bạn sẽ được vào ngay khi nhân viên mở phòng.');
    const callId = await this.store.meetingRoom(tenantId, roomMeetingId);
    if (!callId) return notStarted;
    if ((await this.store.claimUser(tenantId, userId, callId, CALL_HEARTBEAT_TTL_MS)) !== null) {
      // Đã ở trong chính phòng này (tab khác / vào lại): idempotent.
      const existing = await this.store.get(tenantId, callId);
      if (existing && existing.status !== 'ended' && statusOf(existing, userId) === 'joined') return { ok: true, call: connectMeetingCustomerView(existing) };
      return fail('busy', 'Bạn đang trong một cuộc gọi khác.');
    }
    const at = new Date(this.now()).toISOString();
    const name = access.customerName.trim().slice(0, 60) || 'Khách hàng';
    const outcome = await this.store.mutate<CallAck>(tenantId, callId, (call) => {
      if (!call || call.status === 'ended' || !call.meeting || call.meeting.id !== roomMeetingId) return { result: notStarted };
      if (call.kicked?.includes(userId)) return { result: fail('forbidden', 'Bạn đã được mời ra khỏi cuộc họp này.') };
      const staffHere = call.participants.some((p) => p.status === 'joined' && !isGuest(call, p.userId));
      if (!staffHere) return { result: notStarted };
      if (statusOf(call, userId) === 'joined') return { result: { ok: true, call } as CallAck };
      const active = call.participants.filter((p) => p.status === 'joined' || p.status === 'invited').length;
      if (active >= call.maxParticipants) return { result: fail('too_many', `Cuộc họp đã đủ ${call.maxParticipants} người.`) };
      const next: CallState = {
        ...call,
        guests: { ...(call.guests ?? {}), [userId]: name },
        connectGuests: [...new Set([...(call.connectGuests ?? []), userId])],
        participants: [...call.participants.filter((p) => p.userId !== userId), { userId, status: 'joined', joinedAt: at }],
      };
      return { next, result: { ok: true, call: next } as CallAck };
    });
    if (!outcome.ok) {
      await this.store.releaseUser(tenantId, userId, callId);
      return outcome;
    }
    const entry: Tracked = { tenantId, callId, userId };
    await this.store.markSeen(tenantId, callId, userId, CALL_HEARTBEAT_TTL_MS).catch(() => undefined);
    if (socketId) this.track(socketId, entry);
    else this.watch(entry, CALL_HEARTBEAT_TTL_MS, emit, 'heartbeat_lost');
    this.lifecycle('meeting.join', { tenantId, callId, userId, connect: 'customer', via: socketId ? 'socket' : 'rest' });
    await this.broadcastState(tenantId, outcome.call, emit);
    return { ok: true, call: connectMeetingCustomerView(outcome.call) };
  }

  /** Khách gọi tối đa {@link CONNECT_CUSTOMER_CALLS_PER_MINUTE} lần/phút và {@link CONNECT_CUSTOMER_CALLS_PER_HOUR} lần/giờ. */
  private allowCustomerCall(tenantId: string, customerId: string): boolean {
    const at = this.now();
    const key = `${tenantId}:${customerId}`;
    const recent = (this.customerCallLog.get(key) ?? []).filter((time) => at - time < 3_600_000);
    const lastMinute = recent.filter((time) => at - time < 60_000).length;
    if (lastMinute >= CONNECT_CUSTOMER_CALLS_PER_MINUTE || recent.length >= CONNECT_CUSTOMER_CALLS_PER_HOUR) {
      this.customerCallLog.set(key, recent);
      return false;
    }
    recent.push(at);
    if (this.customerCallLog.size > 5_000) {
      for (const [k, times] of this.customerCallLog) if (times.every((time) => at - time >= 3_600_000)) this.customerCallLog.delete(k);
    }
    this.customerCallLog.set(key, recent);
    return true;
  }

  /**
   * Vào phòng của một cuộc họp bằng link (socket `meeting.join`). Cuộc họp do core API xác nhận thuộc công ty của người này (cookie của chính họ;
   * mọi lý do "không vào được" gộp một câu 404 chung). Người đầu tiên mở phòng; người sau vào chung phòng (con trỏ `meetingId -> callId` trong
   * kho), thành `joined` ngay, không đổ chuông, không cần ai mời. Người đã bị chủ phòng mời ra thì không tự vào lại trong phiên này. Chủ phòng =
   * người tạo cuộc họp khi họ ở trong phòng; chưa vào thì người đầu tiên giữ quyền cho tới khi họ vào.
   */
  async joinMeeting(
    principal: TenantUserPrincipal,
    socketId: string,
    cookieHeader: string | undefined,
    raw: unknown,
    emit: CallEmitter,
  ): Promise<CallAck> {
    if (!this.enabled) return fail('not_supported', 'Tính năng gọi chưa được bật.');
    if (!this.meetingDirectory) return fail('not_supported', 'Họp bằng link chưa được bật.');
    const denied = await this.featureDenied(principal.tenantId, 'feature.meeting_link');
    if (denied) return denied;
    const code = normalizeMeetingCode(objectOf(raw)['code']);
    if (!code) return fail('not_found', MEETING_JOIN_NOT_FOUND_MESSAGE);
    if (!this.allowJoin(principal.userId)) return fail('rate_limited', 'Bạn vào họp quá nhanh, vui lòng thử lại sau ít phút.');
    let lookup: Awaited<ReturnType<MeetingDirectoryClient['lookup']>>;
    try {
      lookup = await this.meetingDirectory.lookup(cookieHeader, code);
    } catch {
      return fail('unavailable', 'Chưa kiểm tra được cuộc họp, vui lòng thử lại.');
    }
    if (!lookup.ok) {
      if (lookup.reason === 'rate_limited') return fail('rate_limited', 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.');
      if (lookup.reason === 'unavailable') return fail('unavailable', 'Chưa kiểm tra được cuộc họp, vui lòng thử lại.');
      return fail('not_found', MEETING_JOIN_NOT_FOUND_MESSAGE);
    }
    const meeting: CallMeetingRef = {
      id: lookup.meeting.id,
      code: lookup.meeting.code,
      title: lookup.meeting.title,
      ownerId: lookup.meeting.createdBy,
    };
    const { tenantId, userId } = principal;
    for (let attempt = 0; attempt < MEETING_JOIN_ATTEMPTS; attempt += 1) {
      let callId = await this.store.meetingRoom(tenantId, meeting.id);
      if (!callId) {
        // Người đầu tiên: mở phòng mới. Dựng bản ghi TRƯỚC khi đặt con trỏ để người vào sau không bao giờ thấy con trỏ mà chưa có phòng.
        const fresh = randomUUID();
        if ((await this.store.claimUser(tenantId, userId, fresh, CALL_HEARTBEAT_TTL_MS)) !== null) {
          return fail('busy', 'Bạn đang trong một cuộc gọi khác.');
        }
        const at = new Date(this.now()).toISOString();
        const call: CallState = {
          callId: fresh,
          meeting,
          media: 'video',
          initiatorId: userId,
          hostId: userId,
          mode: 'room',
          status: 'active',
          participants: [{ userId, status: 'joined', joinedAt: at }],
          maxParticipants: await this.ceiling(tenantId),
          startedAt: at,
          answeredAt: at,
        };
        await this.store.create(tenantId, call, CALL_RECORD_TTL_MS);
        const prior = await this.store.claimMeetingRoom(tenantId, meeting.id, fresh, CALL_RECORD_TTL_MS);
        if (prior === null) {
          this.track(socketId, { tenantId, callId: fresh, userId });
          await this.broadcastState(tenantId, call, emit);
          return { ok: true, call };
        }
        // Có người mở phòng cùng lúc và nhanh hơn: bỏ bản ghi vừa dựng, vào phòng của họ.
        await this.store.releaseUser(tenantId, userId, fresh);
        await this.store.mutate(tenantId, fresh, (current) => (current ? { next: finish(current, 'hangup', at), result: undefined } : { result: undefined }), ENDED_RECORD_TTL_MS).catch(() => undefined);
        callId = prior;
      }
      if ((await this.store.claimUser(tenantId, userId, callId, CALL_HEARTBEAT_TTL_MS)) !== null) {
        return fail('busy', 'Bạn đang trong một cuộc gọi khác.');
      }
      const at = new Date(this.now()).toISOString();
      const seen: { before?: CallState } = {};
      const outcome = await this.store.mutate<'gone' | CallAck>(tenantId, callId, (call) => {
        if (!call || call.status === 'ended' || !call.meeting || call.meeting.id !== meeting.id) return { result: 'gone' };
        seen.before = call;
        if (call.kicked?.includes(userId)) return { result: fail('forbidden', 'Bạn đã bị chủ phòng mời ra khỏi cuộc họp này.') };
        const status = statusOf(call, userId);
        if (status === 'joined') return { result: { ok: true, call } as CallAck };
        const active = call.participants.filter((p) => p.status === 'joined' || p.status === 'invited').length;
        if (status !== 'invited' && active >= call.maxParticipants) return { result: fail('too_many', `Cuộc họp đã đủ ${call.maxParticipants} người.`) };
        const others = call.participants.filter((p) => p.userId !== userId);
        const joined: CallParticipant = { userId, status: 'joined', joinedAt: at };
        const owner = userId.toLowerCase() === call.meeting.ownerId.toLowerCase();
        const next: CallState = {
          ...call,
          // Người tạo cuộc họp vào thì lấy lại quyền chủ phòng (họ chưa ở trong phòng nên chưa ai bị lấy quyền khi họ đang họp).
          ...(owner ? { hostId: userId } : {}),
          participants: [...others, joined],
        };
        return { next, result: { ok: true, call: next } as CallAck };
      });
      if (outcome === 'gone') {
        // Phòng vừa đóng (hoặc con trỏ mồ côi): dọn rồi thử lại, người này sẽ mở phòng mới.
        await this.store.releaseUser(tenantId, userId, callId);
        await this.store.releaseMeetingRoom(tenantId, meeting.id, callId);
        continue;
      }
      if (!outcome.ok) {
        await this.store.releaseUser(tenantId, userId, callId);
        return outcome;
      }
      this.track(socketId, { tenantId, callId, userId });
      // Người đang được chủ phòng mời (đổ chuông) mà vào bằng link: tắt chuông ở các thiết bị khác của họ.
      this.pushCancels(tenantId, seen.before, outcome.call, userId);
      await this.broadcastState(tenantId, outcome.call, emit);
      return outcome;
    }
    return fail('unavailable', 'Chưa vào được cuộc họp, vui lòng thử lại.');
  }

  /**
   * Nhận cuộc gọi. Dùng chung cho socket `call.accept` (`socketId` = socket nhận; ngắt socket đó là rời cuộc, có thời gian chờ nối lại) và REST
   * `POST calls/:id/accept` (`socketId = null`: chưa có socket nào giữ người này, máy chủ chờ nhịp tim như khi socket vừa ngắt). Phát cùng sự
   * kiện cho mọi bên: người gọi thấy "đã nhận", thiết bị khác của người nhận tắt chuông, huỷ push.
   */
  async accept(principal: TenantUserPrincipal, socketId: string | null, raw: unknown, emit: CallEmitter, via: CallChannel = 'socket'): Promise<CallAck> {
    const callId = this.callIdOf(raw);
    if (!callId) return fail('invalid', 'Yêu cầu không hợp lệ.');
    const { tenantId, userId } = principal;
    if ((await this.store.claimUser(tenantId, userId, callId, CALL_HEARTBEAT_TTL_MS)) !== null) {
      this.lifecycle('call.accept', { tenantId, callId, userId, via, ok: false, error: 'busy' });
      return fail('busy', 'Bạn đang trong một cuộc gọi khác.');
    }
    const at = new Date(this.now()).toISOString();
    // Lần nhận ĐẦU TIÊN thắng: thiết bị nhận được ghi lại; thiết bị khác của cùng người (danh tính LiveKit giống nhau, vào phòng sẽ đá nhau) bị từ chối.
    const device = callDeviceOf(principal.sessionId);
    const seen: { before?: CallState } = {};
    const outcome = await this.store.mutate(tenantId, callId, (call) => {
      if (!call) return { result: fail('not_found', 'Cuộc gọi không còn.') };
      seen.before = call;
      if (call.status === 'ended') return { result: fail('ended', 'Cuộc gọi đã kết thúc.') };
      const status = statusOf(call, userId);
      if (status === undefined) return { result: fail('forbidden', 'Bạn không được mời vào cuộc gọi này.') };
      if (call.connect && status === 'missed' && call.status === 'active' && !isConnectCustomer(call, userId)) {
        return { result: fail('ended', 'Đồng nghiệp đã nhận cuộc gọi này.') };
      }
      if (status === 'missed') return { result: fail('ended', 'Cuộc gọi đã kết thúc.') };
      if (status !== 'invited' && status !== 'joined') return { result: fail('ended', 'Bạn đã rời cuộc gọi này.') };
      if (status === 'joined' && heldElsewhere(call, userId, device)) return { result: fail('answered_elsewhere', ANSWERED_ELSEWHERE) };
      const bind = call.meeting ? undefined : device;
      let next: CallState =
        status === 'joined'
          ? bind && !call.participants.find((p) => p.userId === userId)?.device
            ? withStatus(call, userId, 'joined', undefined, bind)
            : call
          : { ...withStatus(call, userId, 'joined', at, bind), status: 'active', answeredAt: call.answeredAt ?? at };
      if (status === 'invited' && next.connect && !isConnectCustomer(next, userId) && (next.connect.group || next.mode === 'room')) {
        // Cuộc NHÓM với khách: nhân viên vào cuộc thì có tên trong lưới người tham gia (khách chỉ thấy tên người đã vào); không ai bị tắt chuông thay.
        const name = principal.displayName || principal.email || 'Nhân viên';
        next = { ...next, connect: { ...next.connect, staffName: next.connect.staffName ?? name, names: { ...(next.connect.names ?? {}), [userId.toLowerCase()]: name } } };
      } else if (status === 'invited' && next.connect && next.connect.callerType === 'customer' && !isConnectCustomer(next, userId)) {
        // Khách gọi doanh nghiệp (1-1): nhân viên nhận trước được cuộc gọi, những người còn đang đổ chuông tắt chuông (không tính "cuộc gọi nhỡ" của họ).
        const customerId = next.connect.customerId;
        next = {
          ...next,
          connect: { ...next.connect, staffName: principal.displayName || principal.email || 'Nhân viên' },
          participants: next.participants.map((p): CallParticipant => (p.status === 'invited' && p.userId !== customerId ? { userId: p.userId, status: 'missed' } : p)),
        };
      }
      return { next, result: { ok: true, call: next } as CallAck };
    });
    if (!outcome.ok) {
      this.lifecycle('call.accept', { tenantId, callId, userId, via, ok: false, error: outcome.error, sinceStartMs: this.sinceStart(seen.before) });
      if (outcome.error === 'answered_elsewhere' && seen.before) {
        // Người này ĐANG trong cuộc ở thiết bị khác: GIỮ dấu bận; báo lại trạng thái cho mọi thiết bị của người đó (thiết bị này thôi đổ chuông).
        const customer = isConnectCustomer(seen.before, userId);
        await this.deliver(emit, this.envelope(tenantId, userId, CALL_STATE_EVENT, customer ? connectCustomerView(seen.before) : seen.before), customer).catch(() => undefined);
        return outcome;
      }
      await this.store.releaseUser(tenantId, userId, callId);
      return outcome;
    }
    await this.store.markSeen(tenantId, callId, userId, CALL_HEARTBEAT_TTL_MS).catch(() => undefined);
    if (seen.before?.connect && !seen.before.connect.group && seen.before.mode === 'pair') {
      // Nhân viên không được nhận (đồng nghiệp đã nhận) không còn bị giữ bận.
      const dropped = seen.before.participants.filter((p) => p.status === 'invited' && p.userId !== userId && statusOf(outcome.call, p.userId) === 'missed');
      await Promise.allSettled(dropped.map((p) => this.store.releaseUser(tenantId, p.userId, callId)));
    }
    const entry: Tracked = { tenantId, callId, userId };
    if (socketId) {
      this.track(socketId, entry);
      this.stopWatch(callId, userId);
    } else if (!this.trackedLocally(callId, userId)) {
      // Nhận bằng REST: chưa socket nào giữ người này. Nhịp tim (socket hoặc REST) giữ họ trong cuộc; im lặng quá hạn thì coi như đã rời.
      this.watch(entry, CALL_HEARTBEAT_TTL_MS, emit, 'heartbeat_lost');
    }
    const again = seen.before ? statusOf(seen.before, userId) === 'joined' : false;
    this.lifecycle('call.accept', {
      tenantId,
      callId,
      userId,
      via,
      ok: true,
      again,
      sinceStartMs: this.sinceStart(outcome.call),
    });
    // Nhận ở một thiết bị: các thiết bị khác của người này (kể cả điện thoại đang đổ chuông) tắt chuông.
    this.pushCancels(tenantId, seen.before, outcome.call, userId);
    // Hẹn kiểm "nhận rồi mà không vào được phòng" (chỉ làm gì khi máy chủ theo dõi được phòng LiveKit; xem `checkJoin`).
    if (!again && !outcome.call.meeting && !outcome.call.connectedAt) this.scheduleJoinCheck(tenantId, callId, emit, this.joinTimeoutMs, 0);
    await this.broadcastState(tenantId, outcome.call, emit);
    return outcome;
  }

  async decline(principal: TenantUserPrincipal, raw: unknown, emit: CallEmitter, via: CallChannel = 'socket'): Promise<CallAck> {
    const callId = this.callIdOf(raw);
    if (!callId) return fail('invalid', 'Yêu cầu không hợp lệ.');
    const { tenantId, userId } = principal;
    const at = new Date(this.now()).toISOString();
    const seen: { before?: CallState } = {};
    const outcome = await this.store.mutate(tenantId, callId, (call) => {
      if (!call) return { result: fail('not_found', 'Cuộc gọi không còn.') };
      seen.before = call;
      const status = statusOf(call, userId);
      if (status === undefined) return { result: fail('forbidden', 'Bạn không được mời vào cuộc gọi này.') };
      if (call.status === 'ended' || status !== 'invited') return { result: { ok: true, call } as CallAck };
      const next = settle(withStatus(call, userId, 'declined', at), at);
      return { next, result: { ok: true, call: next } as CallAck };
    });
    this.lifecycle('call.decline', {
      tenantId,
      callId,
      userId,
      via,
      ok: outcome.ok,
      ...(outcome.ok ? { changed: seen.before ? statusOf(seen.before, userId) === 'invited' && seen.before.status !== 'ended' : false } : { error: outcome.error }),
      sinceStartMs: this.sinceStart(seen.before),
    });
    if (!outcome.ok) return outcome;
    await this.store.releaseUser(tenantId, userId, callId);
    await this.afterChange(tenantId, outcome.call, emit, { before: seen.before, actorId: userId });
    return outcome;
  }

  /**
   * Rời cuộc gọi. Người gọi bấm trong lúc đang đổ chuông là "huỷ" cho cả cuộc. Chủ phòng gửi `all: true` thì kết thúc cho tất cả
   * (đóng phòng LiveKit, mọi người ra).
   */
  async end(principal: TenantUserPrincipal, raw: unknown, emit: CallEmitter, via: CallChannel = 'socket'): Promise<CallAck> {
    const callId = this.callIdOf(raw);
    if (!callId) return fail('invalid', 'Yêu cầu không hợp lệ.');
    const current = await this.store.get(principal.tenantId, callId);
    // Thiết bị KHÔNG giữ người này trong cuộc (bấm Nhận muộn bị từ chối, bị LiveKit đá vì trùng danh tính, đóng cửa sổ cũ): `end` của nó không được làm rớt
    // cuộc gọi đang nói ở thiết bị kia.
    if (current && current.status !== 'ended' && statusOf(current, principal.userId) === 'joined' && heldElsewhere(current, principal.userId, callDeviceOf(principal.sessionId))) {
      this.lifecycle('call.end_ignored', { tenantId: principal.tenantId, callId, userId: principal.userId, via, reason: 'other_device' });
      return { ok: true, call: current };
    }
    if (objectOf(raw)['all'] === true) {
      if (!current?.connect) return this.endForAll(principal, callId, emit);
    }
    return this.leave(principal.tenantId, principal.userId, callId, emit, via === 'rest' ? 'hangup_rest' : 'hangup');
  }

  /**
   * Chủ phòng mời thêm người (cùng công ty) vào cuộc gọi đang diễn ra; cuộc gọi trở thành phòng họp. Cuộc gọi SVN Connect: xem {@link connectAdd} (mọi nhân viên
   * đang trong cuộc mời được nhân viên và khách của hội thoại).
   */
  async add(principal: TenantUserPrincipal, cookieHeader: string | undefined, raw: unknown, emit: CallEmitter): Promise<CallAck> {
    const body = objectOf(raw);
    const callId = this.callIdOf(raw);
    if (callId) {
      const existing = await this.store.get(principal.tenantId, callId);
      if (existing?.connect) return this.connectAdd({ kind: 'staff', principal, cookieHeader }, existing, raw, emit);
    }
    const ids = Array.isArray(body['userIds']) ? body['userIds'].map(parseUuid) : [];
    if (!callId || ids.length === 0 || ids.length > MAX_ADD_PER_REQUEST || ids.some((id) => id === undefined)) {
      return fail('invalid', 'Danh sách người mời không hợp lệ.');
    }
    if (!this.allowInvite(principal.userId)) return fail('rate_limited', 'Bạn mời quá nhiều lần, vui lòng thử lại sau ít phút.');
    const { tenantId } = principal;
    const wanted = [...new Set(ids as string[])].filter((id) => id.toLowerCase() !== principal.userId.toLowerCase());
    if (wanted.length === 0) return fail('invalid', 'Danh sách người mời không hợp lệ.');

    // Chỉ chủ phòng của một cuộc còn diễn ra mới mời thêm (kiểm trước, chưa chạm kho nào).
    const current = await this.store.get(tenantId, callId);
    if (!current) return fail('not_found', 'Cuộc gọi không còn.');
    if (current.connect) return fail('not_supported', 'Cuộc gọi với khách chỉ gồm hai người.');
    if (current.status === 'ended') return fail('ended', 'Cuộc gọi đã kết thúc.');
    if (current.hostId !== principal.userId || statusOf(current, principal.userId) !== 'joined') {
      return fail('forbidden', 'Chỉ chủ phòng mới mời thêm người.');
    }
    let known: ReadonlySet<string> | null;
    try {
      known = await this.directory.existing(cookieHeader, wanted);
    } catch {
      known = null;
    }
    if (!known) return fail('unavailable', 'Chưa kiểm tra được danh sách người dùng, vui lòng thử lại.');
    const valid = wanted.filter((id) => known!.has(id));
    if (valid.length === 0) return fail('forbidden', 'Không mời được những người này.');

    const holdMs = this.ringTimeoutMs + 15_000;
    const at = new Date(this.now()).toISOString();
    // Người đang bận ở cuộc khác thì bỏ qua (không ngắt cuộc của họ); người đã trong cuộc này thì không mời lại.
    const claimed: string[] = [];
    for (const userId of valid) {
      const status = statusOf(current, userId);
      if (status === 'joined' || status === 'invited') continue;
      if ((await this.store.claimUser(tenantId, userId, callId, holdMs)) === null) claimed.push(userId);
    }
    if (claimed.length === 0) return fail('busy', 'Những người này đang bận hoặc đã ở trong cuộc gọi.');

    const outcome = await this.store.mutate(tenantId, callId, (call) => {
      if (!call || call.status === 'ended') return { result: fail('ended', 'Cuộc gọi đã kết thúc.') };
      const active = call.participants.filter((p) => p.status === 'joined' || p.status === 'invited').length;
      const fresh = claimed.filter((id) => statusOf(call, id) !== 'joined' && statusOf(call, id) !== 'invited');
      if (active + fresh.length > call.maxParticipants) return { result: fail('too_many', `Cuộc gọi tối đa ${call.maxParticipants} người.`) };
      const kept = call.participants.filter((p) => !fresh.includes(p.userId));
      const next: CallState = {
        ...call,
        mode: 'room',
        // Chủ phòng chủ động mời lại người từng bị mời ra thì họ vào lại được.
        ...(call.kicked ? { kicked: call.kicked.filter((id) => !fresh.includes(id)) } : {}),
        participants: [...kept, ...fresh.map((userId): CallParticipant => ({ userId, status: 'invited', invitedAt: at }))],
      };
      return { next, result: { ok: true, call: next } as CallAck };
    });
    if (!outcome.ok) {
      await Promise.allSettled(claimed.map((userId) => this.store.releaseUser(tenantId, userId, callId)));
      return outcome;
    }
    this.scheduleRing(tenantId, callId, emit);
    await this.ring(tenantId, outcome.call, claimed, emit, principal.userId);
    return outcome;
  }

  /** Lệnh của chủ phòng với một người đang tham gia: tắt mic, mời ra, chuyển quyền chủ phòng. */
  async moderate(principal: TenantUserPrincipal, raw: unknown, emit: CallEmitter): Promise<CallAck> {
    const body = objectOf(raw);
    const callId = this.callIdOf(raw);
    const target = parseUuid(body['userId']);
    const action = CALL_MODERATE_ACTIONS.find((candidate) => candidate === body['action']);
    if (!callId || !target || !action) return fail('invalid', 'Yêu cầu không hợp lệ.');
    const { tenantId, userId } = principal;
    const call = await this.store.get(tenantId, callId);
    if (!call) return fail('not_found', 'Cuộc gọi không còn.');
    if (call.connect) return fail('not_supported', 'Cuộc gọi với khách không có quyền chủ phòng.');
    if (call.status === 'ended') return fail('ended', 'Cuộc gọi đã kết thúc.');
    if (call.hostId !== userId || statusOf(call, userId) !== 'joined') return fail('forbidden', 'Chỉ chủ phòng mới có quyền này.');
    if (target === userId || statusOf(call, target) !== 'joined') return fail('forbidden', 'Không thực hiện được với người này.');
    return this.runModeration(tenantId, callId, target, action, emit, call);
  }

  /**
   * Nhịp tim: gia hạn dấu bận và trả trạng thái hiện tại để client biết cuộc gọi còn không. Người đang trong cuộc: ghi "còn sống" (dùng chung
   * giữa các replica) và, nếu đến từ socket, cho socket đó giữ người này trong cuộc (socket vừa nối lại sau khi rớt mạng / bị ngắt vì token hết
   * hạn thì KHÔNG bị cho rời).
   */
  async heartbeat(principal: TenantUserPrincipal, raw: unknown, socketId: string | null = null, emit?: CallEmitter): Promise<CallAck> {
    const callId = this.callIdOf(raw);
    if (!callId) return fail('invalid', 'Yêu cầu không hợp lệ.');
    let call = await this.store.get(principal.tenantId, callId);
    if (!call) return fail('not_found', 'Cuộc gọi không còn.');
    if (emit && this.ringOverdue(call)) {
      // Hẹn giờ chuông đã mất (replica giữ nó vừa tắt): cho hết chuông ngay để người gọi không kẹt "Đang đổ chuông" mãi.
      this.lifecycle('call.ring_overdue', { tenantId: principal.tenantId, callId, by: principal.userId, sinceStartMs: this.sinceStart(call) });
      await this.expire(principal.tenantId, callId, emit);
      call = (await this.store.get(principal.tenantId, callId)) ?? call;
    }
    const status = statusOf(call, principal.userId);
    if (status === undefined) return fail('forbidden', 'Bạn không thuộc cuộc gọi này.');
    if (call.status !== 'ended' && (status === 'joined' || status === 'invited')) {
      await this.store.refreshUser(principal.tenantId, principal.userId, callId, status === 'joined' ? CALL_HEARTBEAT_TTL_MS : this.ringTimeoutMs + 15_000);
    }
    if (call.status !== 'ended' && status === 'joined') {
      const { tenantId, userId } = principal;
      await this.store.markSeen(tenantId, callId, userId, CALL_HEARTBEAT_TTL_MS).catch(() => undefined);
      const entry: Tracked = { tenantId, callId, userId };
      const waiting = this.liveness.has(`${callId}:${userId}`);
      if (socketId) {
        const fresh = !this.sockets.get(socketId)?.has(callId);
        this.track(socketId, entry);
        this.stopWatch(callId, userId);
        if (fresh && waiting) this.lifecycle('call.reattach', { tenantId, callId, userId, via: 'socket' });
      } else if (emit && !this.trackedLocally(callId, userId)) {
        // REST: không có socket nào giữ; gia hạn chờ thêm một lượt nhịp tim.
        this.watch(entry, CALL_HEARTBEAT_TTL_MS, emit, 'heartbeat_lost');
        if (waiting) this.lifecycle('call.reattach', { tenantId, callId, userId, via: 'rest' });
      }
    }
    return { ok: true, call };
  }

  /**
   * Người này có được vào phòng LiveKit của cuộc gọi không (chỉ khi đã nhận máy: `joined`)? Trả cuộc gọi và tên phòng để cấp thẻ; thẻ
   * được cấp ở `realtime-calls.controller.ts`.
   */
  async authorizeToken(
    principal: TenantUserPrincipal,
    callId: string,
  ): Promise<{ readonly ok: true; readonly call: CallState; readonly roomName: string; readonly isHost: boolean } | Extract<CallAck, { ok: false }>> {
    if (!this.enabled) return fail('not_supported', 'Tính năng gọi chưa được bật.') as Extract<CallAck, { ok: false }>;
    const id = parseUuid(callId);
    if (!id) return fail('invalid', 'Yêu cầu không hợp lệ.') as Extract<CallAck, { ok: false }>;
    const call = await this.store.get(principal.tenantId, id);
    if (!call) return fail('not_found', 'Cuộc gọi không còn.') as Extract<CallAck, { ok: false }>;
    if (call.status === 'ended') return fail('ended', 'Cuộc gọi đã kết thúc.') as Extract<CallAck, { ok: false }>;
    if (statusOf(call, principal.userId) !== 'joined') return fail('forbidden', 'Bạn chưa tham gia cuộc gọi này.') as Extract<CallAck, { ok: false }>;
    // Chỉ thiết bị đang giữ người này trong cuộc mới được thẻ (danh tính LiveKit = userId: hai thiết bị cùng vào phòng sẽ đá nhau).
    if (heldElsewhere(call, principal.userId, callDeviceOf(principal.sessionId))) {
      return fail('answered_elsewhere', ANSWERED_ELSEWHERE) as Extract<CallAck, { ok: false }>;
    }
    return { ok: true, call, roomName: callRoomName(principal.tenantId, id), isHost: call.hostId === principal.userId };
  }

  /**
   * "Thử cuộc gọi đến" của app mobile: hẹn gửi MỘT push cuộc gọi thử (data-only, ưu tiên cao, y hệt cuộc gọi thật) tới các điện thoại đã
   * đăng ký của CHÍNH người bấm sau {@link TEST_RING_DELAY_MS}, để họ vuốt tắt app khỏi đa nhiệm rồi kiểm nghiệm chuông. Không tạo cuộc gọi
   * thật, không đụng người khác. Người dùng thường được gọi, tối đa một lần mỗi {@link TEST_RING_MIN_INTERVAL_MS}.
   */
  testRing(principal: TenantUserPrincipal): { readonly ok: true; readonly delayMs: number } | { readonly ok: false; readonly error: 'unavailable' | 'too_soon' } {
    if (!this.enabled || !this.push) return { ok: false, error: 'unavailable' };
    const { tenantId, userId } = principal;
    const key = `${tenantId}:${userId}`;
    const now = this.now();
    const last = this.testRingLog.get(key);
    if (last !== undefined && now - last < TEST_RING_MIN_INTERVAL_MS) return { ok: false, error: 'too_soon' };
    this.testRingLog.set(key, now);
    if (this.testRingLog.size > 2_000) {
      for (const [k, at] of this.testRingLog) if (now - at >= TEST_RING_MIN_INTERVAL_MS) this.testRingLog.delete(k);
    }
    const push = this.push;
    const callId = randomUUID();
    this.schedule(() => {
      try {
        push.incoming(tenantId, {
          callId,
          conversationId: randomUUID(),
          media: 'audio',
          fromUserId: TEST_RING_CALLER_ID,
          participantCount: 2,
          ringTimeoutMs: this.ringTimeoutMs,
          expiresAt: new Date(this.now() + this.ringTimeoutMs).toISOString(),
          recipientUserIds: [userId],
          test: true,
        });
      } catch {
        // Đẩy hỏng không được làm hỏng gì.
      }
    }, TEST_RING_DELAY_MS);
    this.schedule(() => {
      try {
        push.cancelled(tenantId, { callId, reason: 'timeout', recipientUserIds: [userId] });
      } catch {
        // Bỏ qua.
      }
    }, TEST_RING_DELAY_MS + this.ringTimeoutMs);
    return { ok: true, delayMs: TEST_RING_DELAY_MS };
  }

  /**
   * Cuộc gọi đang đổ chuông cho người này (chống lỡ chuông: client vừa trở lại phía trước / nối lại socket nhặt lại chuông đã lỡ `call.incoming`).
   * Chỉ cuộc chưa kết thúc mà người này đang `invited` và còn chuông; mỗi người một lúc chỉ ở một cuộc nên tối đa một mục. Chỉ đọc kho cuộc gọi,
   * lỗi kho thì trả rỗng (client sẽ thử lại ở lần trở lại sau).
   */
  async ringing(principal: TenantUserPrincipal): Promise<CallRingingResponse> {
    if (!this.enabled) return { items: [] };
    const { tenantId, userId } = principal;
    // Ghi lý do khi KHÔNG có gì (để lần sau biết vì sao "đang đổ chuông mà nhặt không thấy"): không có dấu bận / có dấu nhưng không phải
    // đang được mời / cuộc đã hết / chuông sắp tắt / kho lỗi.
    const empty = (reason: string, extra: Record<string, unknown> = {}): CallRingingResponse => {
      this.logRinging({ tenantId, userId, found: false, reason, ...extra });
      return { items: [] };
    };
    try {
      const callId = await this.store.userCall(tenantId, userId);
      if (!callId) return empty('no_busy_key');
      const call = await this.store.get(tenantId, callId);
      if (!call) return empty('call_missing', { callId });
      if (call.status === 'ended') return empty('ended', { callId });
      const me = call.participants.find((p) => p.userId === userId);
      if (me?.status !== 'invited') return empty('not_invited', { callId, status: me?.status ?? null });
      const invitedAt = Date.parse(me.invitedAt ?? call.startedAt);
      const left = this.ringTimeoutMs - (this.now() - (Number.isFinite(invitedAt) ? invitedAt : this.now()));
      if (left < MIN_PICKUP_RING_MS) return empty('ring_over', { callId, leftMs: left });
      const ringOn = await this.ringTarget(tenantId, userId);
      this.logRinging({ tenantId, callId, userId, found: true, leftMs: left, ringOn });
      return { items: [{ call, ringTimeoutMs: Math.min(left, this.ringTimeoutMs), ringOn }] };
    } catch {
      return empty('store_error');
    }
  }

  /**
   * App mobile hỏi `GET calls/ringing` mỗi 3 giây suốt lúc đổ chuông: cùng một kết quả (người, cuộc, thấy/không, lý do) chỉ ghi nhật ký một lần mỗi
   * {@link RINGING_LOG_GAP_MS} (mỗi replica) để nhật ký không bị ngập; kết quả trả về vẫn luôn mới.
   */
  private logRinging(fields: { readonly tenantId: string; readonly userId: string; readonly [key: string]: unknown }): void {
    const now = this.now();
    const key = `${fields.tenantId}:${fields.userId}:${String(fields['callId'] ?? '')}:${String(fields['found'])}:${String(fields['reason'] ?? '')}`;
    const last = this.ringingLogged.get(key);
    if (last !== undefined && now - last < RINGING_LOG_GAP_MS) return;
    if (this.ringingLogged.size >= 2_000) {
      for (const [entry, at] of this.ringingLogged) if (now - at >= RINGING_LOG_GAP_MS) this.ringingLogged.delete(entry);
    }
    this.ringingLogged.set(key, now);
    this.lifecycle('call.ringing', fields);
  }

  /* ------------------------------- phòng LiveKit và đo đạc máy khách ------------------------------- */

  /**
   * Sự kiện phòng LiveKit (webhook đã kiểm chữ ký ở `RealtimeLiveKitWebhookController`): ghi một dòng `call.media`; người vào/rời phòng thì cập nhật `inRoom`,
   * `roomJoinedAt`, `connectedAt` (lần đầu hai người cùng có mặt) và phát `call.state` (người gọi thấy "đã kết nối" thay vì "đang kết nối"). Sự kiện khác chỉ
   * đánh dấu theo dõi được phòng. Phòng họp bằng link chỉ ghi nhật ký. Không bao giờ ném.
   */
  async mediaEvent(event: CallMediaEvent, emit: CallEmitter): Promise<void> {
    if (!this.enabled) return;
    const ref = parseCallRoomName(event.roomName);
    if (!ref) return;
    const { tenantId, callId } = ref;
    try {
      const call = await this.store.get(tenantId, callId);
      if (!call) return;
      const identity = event.identity?.toLowerCase();
      const member = identity ? call.participants.find((p) => p.userId.toLowerCase() === identity) : undefined;
      this.lifecycle('call.media', {
        tenantId,
        callId,
        kind: event.kind,
        ...(member ? { userId: member.userId } : identity ? { outsider: true } : {}),
        ...(event.track ? { track: `${event.track.type}:${event.track.source}${event.track.muted ? ':muted' : ''}` } : {}),
        ...(event.reason ? { reason: event.reason } : {}),
        sinceStartMs: this.sinceStart(call),
      });
      if (call.status === 'ended' || call.meeting) return;
      // Cùng tài khoản vào phòng lần nữa (bấm Nhận ở hai thiết bị): LiveKit đá kết nối CŨ ra nhưng người đó vẫn ở trong phòng bằng kết nối mới.
      const replaced = event.kind === 'participant_left' && event.reason === 'DUPLICATE_IDENTITY';
      const presence =
        event.kind === 'participant_joined'
          ? true
          : (event.kind === 'participant_left' && !replaced) || event.kind === 'participant_connection_aborted'
            ? false
            : undefined;
      const at = new Date(this.now()).toISOString();
      const outcome = await this.store.mutate<{ readonly call: CallState; readonly connectedNow: boolean } | null>(tenantId, callId, (current) => {
        if (!current || current.status === 'ended' || current.meeting) return { result: null };
        const next = presence !== undefined && identity ? withRoomPresence(current, identity, presence, at) : markMediaTracked(current);
        return next ? { next, result: { call: next, connectedNow: !current.connectedAt && Boolean(next.connectedAt) } } : { result: null };
      });
      if (!outcome) return;
      if (outcome.connectedNow) this.logConnected(tenantId, outcome.call, 'webhook');
      // Chỉ phát khi cuộc đang diễn ra (đã có người nhận): lúc đang đổ chuông, việc người gọi vào phòng chẳng ai cần biết (đỡ phát thừa tới máy đang đổ chuông).
      if (presence !== undefined && outcome.call.status === 'active') await this.broadcastState(tenantId, outcome.call, emit);
    } catch {
      // Webhook hỏng không được làm hỏng cuộc gọi.
    }
  }

  /**
   * Mốc đo đạc của máy khách (`POST calls/:id/events`, hợp đồng `call-telemetry.ts`): mỗi mốc một dòng `call.client` (giờ đã quy về đồng hồ máy chủ). Chỉ người
   * thuộc cuộc gọi (kể cả cuộc vừa kết thúc: bản ghi còn giữ ít phút); sai dạng / không thuộc cuộc / quá tần suất thì bỏ lặng lẽ. `remote_audio` mà máy chủ chưa
   * có `connectedAt` thì lấy làm mốc "hai bên có tiếng" (webhook trễ/mất hoặc chưa cấu hình). Không bao giờ ném.
   */
  async clientEvents(caller: { readonly tenantId: string; readonly userId: string }, rawCallId: unknown, raw: unknown, emit?: CallEmitter): Promise<void> {
    try {
      if (!this.enabled) return;
      const { tenantId, userId } = caller;
      const callId = parseUuid(rawCallId);
      if (!callId) return;
      const now = this.now();
      const gate = this.clientEventsLimiter.take(`${tenantId}:${userId}`, now);
      if (!gate.allowed) {
        if (gate.first) this.lifecycle('call.client_dropped', { tenantId, callId, userId, reason: 'rate_limited' });
        return;
      }
      const parsed = parseClientCallEvents(raw, now);
      if (!parsed) {
        this.lifecycle('call.client_dropped', { tenantId, callId, userId, reason: 'invalid' });
        return;
      }
      const call = await this.store.get(tenantId, callId);
      const member = call?.participants.find((p) => p.userId.toLowerCase() === userId.toLowerCase());
      if (!call || !member) {
        this.lifecycle('call.client_dropped', { tenantId, callId, userId, reason: call ? 'not_participant' : 'not_found' });
        return;
      }
      // Mốc lạ (app gửi lệch hợp đồng): bỏ mốc đó, các mốc đúng vẫn ghi; ghi tên mốc lạ để sửa app.
      if (parsed.unknownStages) this.lifecycle('call.client_dropped', { tenantId, callId, userId, reason: 'unknown_stage', stages: parsed.unknownStages, platform: parsed.platform });
      const started = Date.parse(call.startedAt);
      for (const event of parsed.events) {
        this.lifecycle('call.client', {
          tenantId,
          callId,
          userId: member.userId,
          stage: event.stage,
          ...(Number.isFinite(started) ? { sinceStartMs: Math.round(event.atMs - started) } : {}),
          lagMs: Math.max(0, Math.round(now - event.atMs)),
          clientAt: event.clientAt,
          platform: parsed.platform,
          ...(parsed.appVersion ? { appVersion: parsed.appVersion } : {}),
          network: parsed.network,
          ...(event.detail ? { detail: event.detail } : {}),
        });
      }
      const heard = parsed.events.find((event) => event.stage === 'remote_audio');
      if (heard && emit && !call.connectedAt && call.status !== 'ended' && call.answeredAt && !call.meeting) {
        const updated = await this.store.mutate<CallState | null>(tenantId, callId, (current) => {
          const next = current ? withClientConnected(current, heard.atMs, this.now()) : null;
          return next ? { next, result: next } : { result: null };
        });
        if (updated) {
          this.logConnected(tenantId, updated, 'client');
          await this.broadcastState(tenantId, updated, emit);
        }
      }
    } catch {
      // Đo đạc hỏng không được làm hỏng cuộc gọi.
    }
  }

  /** Mốc đo đạc của KHÁCH SVN Connect: chỉ cuộc gọi của chính khách (cuộc khác: bỏ lặng lẽ, như "không còn"). */
  async customerClientEvents(customer: ConnectCustomerCaller, rawCallId: unknown, raw: unknown, emit?: CallEmitter): Promise<void> {
    if (!this.connectEnabled) return;
    const callId = parseUuid(rawCallId);
    if (!callId) return;
    try {
      const call = await this.store.get(customer.tenantId, callId);
      if (!call || !isConnectCustomer(call, customer.customerId)) return;
    } catch {
      return;
    }
    await this.clientEvents({ tenantId: customer.tenantId, userId: customer.customerId }, callId, raw, emit);
  }

  /** Một dòng `call.connected` khi lần đầu biết hai bên có tiếng: nhận máy → có tiếng mất bao lâu là con số quan trọng nhất để theo dõi. */
  private logConnected(tenantId: string, call: CallState, via: 'webhook' | 'livekit_api' | 'client'): void {
    const connected = call.connectedAt ? Date.parse(call.connectedAt) : Number.NaN;
    const answered = call.answeredAt ? Date.parse(call.answeredAt) : Number.NaN;
    const started = Date.parse(call.startedAt);
    this.lifecycle('call.connected', {
      tenantId,
      callId: call.callId,
      via,
      ...(Number.isFinite(connected) && Number.isFinite(started) ? { sinceStartMs: Math.max(0, connected - started) } : {}),
      ...(Number.isFinite(connected) && Number.isFinite(answered) ? { answerToConnectMs: Math.max(0, connected - answered) } : {}),
    });
  }

  /** Hẹn kiểm "nhận máy mà không vào được phòng" sau `delayMs` (0 = tắt tính năng). */
  private scheduleJoinCheck(tenantId: string, callId: string, emit: CallEmitter, delayMs: number, attempt: number): void {
    if (this.joinTimeoutMs <= 0) return;
    const set = this.joinTimers.get(callId) ?? new Set<() => void>();
    const cancel = this.schedule(() => {
      set.delete(cancel);
      if (set.size === 0 && this.joinTimers.get(callId) === set) this.joinTimers.delete(callId);
      void this.checkJoin(tenantId, callId, emit, attempt).catch(() => undefined);
    }, delayMs);
    set.add(cancel);
    this.joinTimers.set(callId, set);
  }

  /**
   * Đã có người nhận máy từ {@link joinTimeoutMs} trước mà hai bên vẫn chưa cùng có tiếng (theo những gì máy chủ biết). Cẩn thận để KHÔNG cúp nhầm khi mạng
   * chậm:
   * - còn người đang đổ chuông (cuộc nhóm): kiểm lại khi hết chuông;
   * - HỎI THẲNG LiveKit (nguồn sự thật, có hay không có webhook): người "vắng" thật ra đã ở trong phòng (webhook trễ/mất, hoặc chưa cấu hình webhook) thì
   *   ghi nhận theo giờ vào phòng của LiveKit (thời lượng vẫn đúng); đang nối dở (vào phòng rồi, ICE chưa thông) thì chờ thêm {@link joinGraceMs} một lần;
   *   LiveKit không trả lời thì KHÔNG cúp;
   * - vắng thật: kết thúc `join_timeout` ("Không kết nối được"), ghi `call.join_timeout`.
   */
  private async checkJoin(tenantId: string, callId: string, emit: CallEmitter, attempt: number): Promise<void> {
    const call = await this.store.get(tenantId, callId);
    if (!call || call.status === 'ended' || call.meeting || call.connectedAt || !call.answeredAt) return;
    const ringing = this.ringLeftMs(call);
    if (ringing !== null) {
      this.scheduleJoinCheck(tenantId, callId, emit, ringing + 1_000, attempt);
      return;
    }
    const absent = absentFromRoom(call);
    if (absent.length === 0 || call.participants.filter((p) => p.status === 'joined').length < 2) return;
    const fields = { tenantId, callId, attempt, sinceStartMs: this.sinceStart(call), sinceAnswerMs: Math.max(0, this.now() - Date.parse(call.answeredAt)) };
    if (!this.media.participants) return;
    let live: ReadonlyMap<string, { readonly active: boolean; readonly joinedAtMs?: number }>;
    try {
      live = new Map((await this.media.participants(callRoomName(tenantId, callId))).map((p) => [p.identity.toLowerCase(), p] as const));
    } catch {
      // Không hỏi được LiveKit: không bao giờ cúp máy vì lý do này.
      this.lifecycle('call.join_check', { ...fields, result: 'livekit_unavailable' });
      return;
    }
    const nowMs = this.now();
    const at = new Date(nowMs).toISOString();
    // Người LiveKit nói đã ở trong phòng (ICE thông), theo thứ tự vào phòng: mốc "hai bên có tiếng" là lúc người thứ hai vào.
    const active = absent
      .map((p) => ({ userId: p.userId, info: live.get(p.userId.toLowerCase()) }))
      .filter((entry) => entry.info?.active === true)
      .sort((x, y) => (x.info?.joinedAtMs ?? nowMs) - (y.info?.joinedAtMs ?? nowMs));
    const activeIds = active.map((entry) => entry.userId);
    if (active.length > 0) {
      const outcome = await this.store.mutate<{ readonly call: CallState; readonly connectedNow: boolean } | null>(tenantId, callId, (current) => {
        if (!current || current.status === 'ended') return { result: null };
        let next: CallState = current;
        for (const entry of active) {
          const joined = entry.info?.joinedAtMs;
          const when = joined && joined <= nowMs ? new Date(joined).toISOString() : at;
          next = withRoomPresence(next, entry.userId, true, when) ?? next;
        }
        return next === current ? { result: null } : { next, result: { call: next, connectedNow: !current.connectedAt && Boolean(next.connectedAt) } };
      });
      this.lifecycle('call.join_check', { ...fields, result: 'present', userIds: activeIds });
      if (outcome) {
        if (outcome.connectedNow) this.logConnected(tenantId, outcome.call, 'livekit_api');
        await this.broadcastState(tenantId, outcome.call, emit);
        if (outcome.call.connectedAt) return;
      }
    }
    const missing = absent.filter((p) => !activeIds.includes(p.userId));
    if (missing.length === 0) return;
    // Tới đây nghĩa là chưa tới hai người cùng có tiếng (đủ hai thì đã có `connectedAt` ở trên): không ai nói chuyện được với ai.
    const joining = missing.filter((p) => live.has(p.userId.toLowerCase()));
    if (joining.length > 0 && attempt === 0 && this.joinGraceMs > 0) {
      this.lifecycle('call.join_check', { ...fields, result: 'joining', userIds: joining.map((p) => p.userId), graceMs: this.joinGraceMs });
      this.scheduleJoinCheck(tenantId, callId, emit, this.joinGraceMs, 1);
      return;
    }
    const seen: { before?: CallState } = {};
    const ended = await this.store.mutate<CallState | null>(tenantId, callId, (current) => {
      if (!current || current.status === 'ended' || current.connectedAt || current.meeting) return { result: null };
      seen.before = current;
      const next = finish(current, 'join_timeout', at);
      return { next, result: next };
    });
    if (!ended) return;
    this.lifecycle('call.join_timeout', {
      ...fields,
      absent: missing.map((p) => `${p.userId}:${live.has(p.userId.toLowerCase()) ? 'joining' : 'absent'}`),
    });
    await this.afterChange(tenantId, ended, emit, { before: seen.before, cause: 'join_timeout' });
  }

  /**
   * Trang chat của trợ lý máy tính (nơi đang đổ chuông thay cho web) vừa ngắt. Sau {@link DESKTOP_RECONNECT_GRACE_MS}, nếu người đó không
   * còn trợ lý nào nối và vẫn đang được mời vào một cuộc chưa kết thúc, gửi lại `call.incoming` với `ringOn: 'all'` (thời gian chuông còn
   * lại) để các trang web đổ chuông: cuộc gọi không bao giờ bị "không ai thấy".
   */
  desktopLeft(tenantId: string, userId: string, emit: CallEmitter): void {
    if (!this.enabled) return;
    this.schedule(() => {
      void this.rerouteRing(tenantId, userId, emit).catch(() => undefined);
    }, DESKTOP_RECONNECT_GRACE_MS);
  }

  /**
   * Socket ngắt (đóng tab, mất mạng, đổi mạng, máy chủ ngắt vì access token hết hạn). Trước đây người đó rời cuộc NGAY, nên cuộc 1-1 kết thúc
   * cả khi chỉ socket tín hiệu chập chờn mà tiếng (LiveKit) vẫn tốt. Nay: chờ {@link CALL_RECONNECT_GRACE_MS}; thiết bị nối lại và gửi nhịp tim
   * (socket hoặc REST) trong lúc đó thì ở lại; không thì rời như trước. `immediate` (đóng hẳn có chủ ý) thì rời ngay.
   */
  async forgetSocket(socketId: string, emit: CallEmitter, options: { readonly immediate?: boolean } = {}): Promise<void> {
    const tracked = this.sockets.get(socketId);
    this.sockets.delete(socketId);
    if (!tracked) return;
    const entries = [...tracked.values()];
    if (options.immediate || this.reconnectGraceMs <= 0) {
      await Promise.allSettled(entries.map((entry) => this.leave(entry.tenantId, entry.userId, entry.callId, emit, 'socket_closed')));
      return;
    }
    for (const entry of entries) {
      // Socket khác (tab khác, thiết bị khác cùng người) vẫn đang giữ người này trong cuộc thì không cần chờ.
      if (this.trackedLocally(entry.callId, entry.userId)) continue;
      this.lifecycle('call.socket_lost', { tenantId: entry.tenantId, callId: entry.callId, userId: entry.userId, graceMs: this.reconnectGraceMs });
      this.watch(entry, this.reconnectGraceMs, emit, 'socket_lost');
    }
  }

  /** Có người đang được mời mà chuông đã quá hạn hẳn (hẹn giờ chuông lẽ ra đã chạy). */
  private ringOverdue(call: CallState): boolean {
    if (call.status === 'ended') return false;
    const now = this.now();
    return call.participants.some((p) => {
      if (p.status !== 'invited') return false;
      const invitedAt = Date.parse(p.invitedAt ?? call.startedAt);
      return Number.isFinite(invitedAt) && now - invitedAt >= this.ringTimeoutMs + RING_OVERDUE_SLACK_MS;
    });
  }

  /** Thời gian chuông còn lại lâu nhất trong những người đang được mời; không ai đang được mời thì `null`. */
  private ringLeftMs(call: CallState): number | null {
    const now = this.now();
    let left: number | null = null;
    for (const p of call.participants) {
      if (p.status !== 'invited') continue;
      const invitedAt = Date.parse(p.invitedAt ?? call.startedAt);
      const remaining = Number.isFinite(invitedAt) ? Math.max(0, this.ringTimeoutMs - (now - invitedAt)) : 0;
      left = left === null ? remaining : Math.max(left, remaining);
    }
    return left;
  }

  /** Hẹn kiểm "người này còn sống trong cuộc không" sau `windowMs`; hẹn mới thay hẹn cũ. */
  private watch(entry: Tracked, windowMs: number, emit: CallEmitter, cause: string): void {
    const key = `${entry.callId}:${entry.userId}`;
    this.liveness.get(key)?.();
    const since = this.now();
    const cancel = this.schedule(() => {
      if (this.liveness.get(key) === cancel) this.liveness.delete(key);
      void this.checkAlive(entry, since, emit, cause).catch(() => this.retryAlive(entry, since, emit, cause));
    }, windowMs);
    this.liveness.set(key, cancel);
  }

  /** Kiểm "còn sống" vừa lỗi (Valkey chập chờn, khoá cuộc gọi bận): thử lại MỘT lần sau 5 giây, để người đã mất không kẹt "đang trong cuộc" mãi. */
  private retryAlive(entry: Tracked, since: number, emit: CallEmitter, cause: string): void {
    const key = `${entry.callId}:${entry.userId}`;
    if (this.liveness.has(key)) return;
    const cancel = this.schedule(() => {
      if (this.liveness.get(key) === cancel) this.liveness.delete(key);
      void this.checkAlive(entry, since, emit, cause).catch(() => undefined);
    }, 5_000);
    this.liveness.set(key, cancel);
  }

  private stopWatch(callId: string, userId: string): void {
    const key = `${callId}:${userId}`;
    this.liveness.get(key)?.();
    this.liveness.delete(key);
  }

  /** Có socket nào ở replica này đang giữ người này trong cuộc `callId` không. */
  private trackedLocally(callId: string, userId: string): boolean {
    for (const map of this.sockets.values()) if (map.get(callId)?.userId === userId) return true;
    return false;
  }

  private async checkAlive(entry: Tracked, since: number, emit: CallEmitter, cause: string): Promise<void> {
    const { tenantId, callId, userId } = entry;
    if (this.trackedLocally(callId, userId)) return;
    const call = await this.store.get(tenantId, callId);
    const status = call ? statusOf(call, userId) : undefined;
    if (!call || call.status === 'ended' || (status !== 'joined' && status !== 'invited')) return;
    // Có nhịp tim sau lúc bắt đầu chờ (ở replica khác, hoặc qua REST): còn sống, chờ thêm một lượt nhịp tim.
    const seen = await this.store.lastSeen(tenantId, callId, userId).catch(() => null);
    if (seen !== null && seen > since) {
      const remaining = seen + CALL_HEARTBEAT_TTL_MS - this.now();
      if (remaining > 0) {
        const key = `${callId}:${userId}`;
        const cancel = this.schedule(() => {
          if (this.liveness.get(key) === cancel) this.liveness.delete(key);
          void this.checkAlive(entry, seen, emit, 'heartbeat_lost').catch(() => undefined);
        }, remaining);
        this.liveness.set(key, cancel);
        return;
      }
    }
    await this.leave(tenantId, userId, callId, emit, cause);
  }

  private async runModeration(
    tenantId: string,
    callId: string,
    target: string,
    action: CallModerateAction,
    emit: CallEmitter,
    call: CallState,
  ): Promise<CallAck> {
    const room = callRoomName(tenantId, callId);
    try {
      if (action === 'mute') {
        await this.media.muteParticipant(room, target);
        return { ok: true, call };
      }
      if (action === 'kick') {
        // Họp bằng link: ghi người bị mời ra để họ không tự vào lại bằng link trong phiên họp này.
        if (call.meeting) {
          await this.store.mutate(tenantId, callId, (current) =>
            current && current.status !== 'ended'
              ? { next: { ...current, kicked: [...new Set([...(current.kicked ?? []), target])] }, result: undefined }
              : { result: undefined },
          );
        }
        await this.media.removeParticipant(room, target).catch(() => undefined);
        return this.leave(tenantId, target, callId, emit, 'kicked');
      }
    } catch {
      return fail('unavailable', 'Máy chủ cuộc gọi chưa phản hồi, vui lòng thử lại.');
    }
    // Chuyển quyền chủ phòng.
    const outcome = await this.store.mutate(tenantId, callId, (current) => {
      if (!current || current.status === 'ended' || statusOf(current, target) !== 'joined') return { result: fail('ended', 'Không chuyển được quyền chủ phòng.') };
      if (isGuest(current, target)) return { result: fail('forbidden', 'Không chuyển quyền chủ phòng cho khách.') };
      const next: CallState = { ...current, hostId: target };
      return { next, result: { ok: true, call: next } as CallAck };
    });
    if (outcome.ok) await this.broadcastState(tenantId, outcome.call, emit);
    return outcome;
  }

  private async endForAll(principal: TenantUserPrincipal, callId: string, emit: CallEmitter): Promise<CallAck> {
    const { tenantId, userId } = principal;
    const at = new Date(this.now()).toISOString();
    const seen: { before?: CallState } = {};
    const outcome = await this.store.mutate(tenantId, callId, (call) => {
      if (!call) return { result: fail('not_found', 'Cuộc gọi không còn.') };
      seen.before = call;
      if (call.status === 'ended') return { result: { ok: true, call } as CallAck };
      if (call.hostId !== userId || statusOf(call, userId) !== 'joined') return { result: fail('forbidden', 'Chỉ chủ phòng mới kết thúc được cho tất cả.') };
      const next = finish(call, call.status === 'ringing' ? 'cancelled' : 'host_ended', at);
      return { next, result: { ok: true, call: next } as CallAck };
    });
    if (!outcome.ok) return outcome;
    await this.afterChange(tenantId, outcome.call, emit, { before: seen.before, actorId: userId, cause: 'end_all' });
    return outcome;
  }

  private async leave(tenantId: string, userId: string, callId: string, emit: CallEmitter, cause = 'hangup'): Promise<CallAck> {
    this.stopWatch(callId, userId);
    const at = new Date(this.now()).toISOString();
    const seen: { before?: CallState } = {};
    const outcome = await this.store.mutate(tenantId, callId, (call) => {
      if (!call) return { result: fail('not_found', 'Cuộc gọi không còn.') };
      seen.before = call;
      const status = statusOf(call, userId);
      if (status === undefined) return { result: fail('forbidden', 'Bạn không thuộc cuộc gọi này.') };
      if (call.status === 'ended' || (status !== 'joined' && status !== 'invited')) return { result: { ok: true, call } as CallAck };
      // Người gọi huỷ khi chưa ai nhận: kết thúc cả cuộc ("đã huỷ"). Còn lại: chỉ người đó rời.
      const next =
        call.status === 'ringing' && call.initiatorId === userId
          ? finish(call, 'cancelled', at)
          : settle(withStatus(call, userId, 'left', at), at);
      return { next, result: { ok: true, call: next } as CallAck };
    });
    if (!outcome.ok) return outcome;
    const wasIn = seen.before ? statusOf(seen.before, userId) : undefined;
    if (seen.before && seen.before.status !== 'ended' && (wasIn === 'joined' || wasIn === 'invited')) {
      this.lifecycle('call.leave', { tenantId, callId, userId, cause, was: wasIn, sinceStartMs: this.sinceStart(seen.before) });
    }
    await this.store.releaseUser(tenantId, userId, callId);
    this.untrack(callId, userId);
    await this.afterChange(tenantId, outcome.call, emit, { before: seen.before, actorId: userId, cause });
    return outcome;
  }

  /** Hết giờ chuông: người được mời đã quá hạn thành "nhỡ"; chưa ai nhận thì cả cuộc kết thúc. */
  private async expire(tenantId: string, callId: string, emit: CallEmitter): Promise<void> {
    const at = new Date(this.now()).toISOString();
    try {
      const seen: { before?: CallState } = {};
      const next = await this.store.mutate(tenantId, callId, (call) => {
        if (!call || call.status === 'ended') return { result: null };
        seen.before = call;
        const overdue = (p: CallParticipant) =>
          p.status === 'invited' && (!p.invitedAt || this.now() - Date.parse(p.invitedAt) >= this.ringTimeoutMs - 500);
        if (!call.participants.some(overdue)) return { result: null };
        const missed: CallState = {
          ...call,
          participants: call.participants.map((p): CallParticipant => (overdue(p) ? { userId: p.userId, status: 'missed' } : p)),
        };
        const settled = settle(missed, at);
        return { next: settled, result: settled };
      });
      if (next) {
        const missed = next.participants
          .filter((p) => p.status === 'missed' && seen.before && statusOf(seen.before, p.userId) === 'invited')
          .map((p) => p.userId);
        this.lifecycle('call.timeout', { tenantId, callId, missed, sinceStartMs: this.sinceStart(next) });
        // Người vừa nhỡ không còn bị giữ bận.
        await Promise.allSettled(
          next.participants.filter((p) => p.status === 'missed').map((p) => this.store.releaseUser(tenantId, p.userId, callId)),
        );
        await this.afterChange(tenantId, next, emit, { before: seen.before });
      }
    } catch {
      // Hẹn giờ chạy ngoài luồng yêu cầu: lỗi (Valkey tạm lỗi) thì bỏ, dấu bận tự hết hạn.
    }
  }

  /** Gửi trạng thái mới tới mọi người trong cuộc; cuộc đã kết thúc thì dọn dấu bận, hẹn giờ và phòng LiveKit. */
  private async afterChange(
    tenantId: string,
    call: CallState,
    emit: CallEmitter,
    cause?: { readonly before: CallState | undefined; readonly actorId?: string; readonly cause?: string },
  ): Promise<void> {
    // Đẩy huỷ chuông trước mọi việc dọn dẹp (không đợi): điện thoại của người còn đang đổ chuông tắt càng sớm càng tốt.
    if (cause) this.pushCancels(tenantId, cause.before, call, cause.actorId);
    if (call.status === 'ended') {
      // Chỉ lần chuyển sang "đã kết thúc" mới báo worker (gọi lại trên cuộc đã kết thúc thì bỏ; worker cũng idempotent theo callId).
      if (!cause?.before || cause.before.status !== 'ended') {
        this.logEnded(tenantId, call);
        // Thời lượng tính từ lúc hai bên có tiếng (`connectedAt`) nếu biết; không theo dõi được phòng thì từ lúc nhận máy như trước.
        const talkFrom = callTalkStartedAt(call);
        const talk = talkFrom ? Date.parse(talkFrom) : Number.NaN;
        const ended = call.endedAt ? Date.parse(call.endedAt) : this.now();
        const started = Date.parse(call.startedAt);
        const offset = (iso: string | undefined) => {
          const at = iso ? Date.parse(iso) : Number.NaN;
          return Number.isFinite(at) && Number.isFinite(started) ? Math.max(0, at - started) : undefined;
        };
        this.lifecycle('call.end', {
          tenantId,
          callId: call.callId,
          reason: call.endReason ?? 'hangup',
          ...(cause?.actorId ? { by: cause.actorId } : {}),
          ...(cause?.cause ? { cause: cause.cause } : {}),
          mode: call.mode,
          media: call.media,
          talkMs: Number.isFinite(talk) ? Math.max(0, ended - talk) : 0,
          sinceStartMs: this.sinceStart(call),
          ...(call.answeredAt ? { answeredMs: offset(call.answeredAt) } : {}),
          ...(call.connectedAt ? { connectedMs: offset(call.connectedAt) } : {}),
          mediaTracked: call.mediaTracked === true,
          participants: call.participants.map((p) => `${p.userId}:${p.status}`),
        });
      }
      for (const p of call.participants) this.stopWatch(call.callId, p.userId);
      if (!cause?.before || cause.before.status !== 'ended') this.notifyMissed(tenantId, call, cause?.before);
      for (const cancel of this.ringTimers.get(call.callId) ?? []) cancel();
      this.ringTimers.delete(call.callId);
      for (const cancel of this.joinTimers.get(call.callId) ?? []) cancel();
      this.joinTimers.delete(call.callId);
      await Promise.allSettled(call.participants.map((p) => this.store.releaseUser(tenantId, p.userId, call.callId)));
      // Họp bằng link: phòng đóng thì link vẫn dùng được, người vào sau mở phòng mới.
      if (call.meeting) await this.store.releaseMeetingRoom(tenantId, call.meeting.id, call.callId).catch(() => undefined);
      for (const p of call.participants) this.untrack(call.callId, p.userId);
      // Đóng phòng LiveKit (người còn ở trong bị đưa ra); phòng không còn thì thôi.
      await this.media.deleteRoom(callRoomName(tenantId, call.callId)).catch(() => undefined);
      // Giữ bản ghi thêm ít phút để người đến muộn nhận "đã kết thúc" thay vì "không tìm thấy".
      await this.store
        .mutate(tenantId, call.callId, (current) => (current ? { next: current, result: undefined } : { result: undefined }), ENDED_RECORD_TTL_MS)
        .catch(() => undefined);
    }
    await this.broadcastState(tenantId, call, emit);
  }

  private async ring(
    tenantId: string,
    call: CallState,
    userIds: readonly string[],
    emit: CallEmitter,
    fromUserId: string,
  ): Promise<void> {
    // Điện thoại đổ chuông qua FCM song song với socket (kể cả người đang có socket: mobile tự chống trùng theo callId).
    this.pushIncoming(tenantId, call, userIds, fromUserId);
    await Promise.allSettled(
      userIds.map(async (userId) => {
        const customer = isConnectCustomer(call, userId);
        const ringOn = customer ? 'all' : await this.ringTarget(tenantId, userId);
        const incoming: CallIncoming = { call: customer ? connectCustomerView(call) : call, ringTimeoutMs: this.ringTimeoutMs, ringOn };
        try {
          await this.deliver(emit, this.envelope(tenantId, userId, CALL_INCOMING_EVENT, incoming), customer);
          this.lifecycle('call.ring', { tenantId, callId: call.callId, userId, ringOn, socket: 'sent' });
        } catch {
          this.lifecycle('call.ring', { tenantId, callId: call.callId, userId, ringOn, socket: 'failed' });
        }
      }),
    );
    // Những người vừa được mời đã nhận `call.incoming` (có kèm trạng thái); còn lại nhận trạng thái mới.
    await this.broadcastState(tenantId, call, emit, userIds);
  }

  /** Báo worker tạo thẻ cuộc gọi vừa kết thúc. Không đợi, không ném lỗi: báo hỏng không được làm hỏng cuộc gọi. */
  private logEnded(tenantId: string, call: CallState): void {
    if (call.connect) {
      this.logConnectEnded(tenantId, call, call.connect);
      return;
    }
    // Cuộc họp bằng link không gắn hội thoại chat nội bộ: không có thẻ cuộc gọi, không có thông báo cuộc gọi nhỡ (cuộc họp gắn hội thoại Connect: biên bản họp).
    if (call.meeting) {
      this.logMeetingRoomEnded(tenantId, call);
      return;
    }
    if (!this.endedPort || !call.conversationId) return;
    try {
      const endedAt = call.endedAt ?? new Date(this.now()).toISOString();
      const payload: CallEndedPayload = {
        callId: call.callId,
        conversationId: call.conversationId,
        initiatorId: call.initiatorId,
        media: call.media,
        mode: call.mode,
        startedAt: call.startedAt,
        ...(call.answeredAt ? { answeredAt: call.answeredAt } : {}),
        ...(call.answeredAt && call.connectedAt ? { connectedAt: call.connectedAt } : {}),
        endedAt,
        endReason: call.endReason ?? 'hangup',
        participants: call.participants.map((p) => ({
          userId: p.userId,
          status: p.status,
          ...(p.joinedAt ? { joinedAt: p.joinedAt } : {}),
          ...(p.leftAt ? { leftAt: p.leftAt } : {}),
        })),
      };
      this.endedPort.ended(tenantId, payload);
    } catch {
      // Báo hỏng không được làm hỏng cuộc gọi.
    }
  }

  /**
   * Phòng họp bằng link vừa đóng: báo worker (nó chỉ làm gì khi cuộc họp gắn một hội thoại Connect: thẻ "Biên bản họp" + hoạt động CRM). Chỉ người đã vào phòng; tên chỉ
   * có với khách (nhân viên: worker tra danh bạ). Không đợi, không ném.
   */
  private logMeetingRoomEnded(tenantId: string, call: CallState): void {
    const port = this.connectEvents;
    if (!port?.meetingEnded || !call.meeting) return;
    try {
      const customers = new Set((call.connectGuests ?? []).map((id) => id.toLowerCase()));
      const participants: ConnectMeetingRoomParticipant[] = call.participants
        .filter((p) => Boolean(p.joinedAt))
        .map((p): ConnectMeetingRoomParticipant => {
          const type = customers.has(p.userId.toLowerCase()) ? 'customer' : isGuest(call, p.userId) ? 'guest' : 'staff';
          const name = type === 'staff' ? undefined : call.guests?.[p.userId];
          return { type, id: p.userId, ...(name ? { name } : {}), ...(p.joinedAt ? { joinedAt: p.joinedAt } : {}), ...(p.leftAt ? { leftAt: p.leftAt } : {}) };
        })
        .slice(0, 200);
      port.meetingEnded(tenantId, {
        meetingId: call.meeting.id,
        callId: call.callId,
        title: call.meeting.title,
        startedAt: call.startedAt,
        endedAt: call.endedAt ?? new Date(this.now()).toISOString(),
        participants,
      });
    } catch {
      // Báo hỏng không được làm hỏng cuộc họp.
    }
  }

  /**
   * Cuộc gọi Connect kết thúc: báo worker ghi thẻ vào hội thoại Connect. Chỉ khách và nhân viên đã gọi/đã nghe nằm trong thẻ (danh sách nhân viên được đổ chuông
   * không bao giờ tới khách); nhân viên nhỡ cuộc khách gọi (không ai nghe) nằm riêng ở `missedStaffIds` để được báo.
   */
  private logConnectEnded(tenantId: string, call: CallState, connect: CallConnectRef): void {
    if (!this.connectEvents) return;
    try {
      const endedAt = call.endedAt ?? new Date(this.now()).toISOString();
      const customerId = connect.customerId;
      const customers = new Set(connectCustomerIdsOf(connect));
      const isCustomer = (id: string) => customers.has(id.toLowerCase());
      const staff = call.participants.filter((p) => !isCustomer(p.userId));
      const talked = staff.find((p) => Boolean(p.joinedAt));
      const group = connect.group === true || call.mode === 'room';
      const staffId = connect.callerType === 'staff' ? call.initiatorId : (talked?.userId ?? null);
      // 1-1: chỉ khách và nhân viên đã gọi/đã nghe. Nhóm: mọi khách của cuộc (cùng nhóm nên thấy nhau) + nhân viên đã gọi/đã vào; không có người chỉ được đổ chuông.
      const inCard = (p: CallParticipant) =>
        group ? isCustomer(p.userId) || p.userId === call.initiatorId || Boolean(p.joinedAt) : p.userId === customerId || p.userId === staffId;
      const participants: ConnectCallEndedParticipant[] = call.participants
        .filter(inCard)
        .map((p) => ({ type: isCustomer(p.userId) ? 'customer' : 'staff', id: p.userId, status: p.status }));
      const missedStaffIds = group
        ? staff.filter((p) => !p.joinedAt && p.userId !== call.initiatorId && (p.status === 'missed' || p.status === 'busy')).map((p) => p.userId)
        : connect.callerType === 'customer' && !call.answeredAt
          ? staff.filter((p) => p.status === 'missed' || p.status === 'busy').map((p) => p.userId)
          : [];
      const missedCustomerIds = group
        ? call.participants.filter((p) => isCustomer(p.userId) && p.userId !== call.initiatorId && !p.joinedAt && (p.status === 'missed' || p.status === 'busy')).map((p) => p.userId)
        : [];
      const shown = new Set(participants.map((p) => p.id.toLowerCase()));
      const names = connect.names ? Object.fromEntries(Object.entries(connect.names).filter(([id]) => shown.has(id.toLowerCase()))) : undefined;
      const payload: ConnectCallEndedPayload = {
        callId: call.callId,
        conversationId: connect.conversationId,
        customerId,
        callerType: connect.callerType,
        initiatorId: call.initiatorId,
        staffId,
        staffName: staffId ? connect.staffName : null,
        customerName: connect.customerName,
        media: call.media,
        startedAt: call.startedAt,
        ...(call.answeredAt ? { answeredAt: call.answeredAt } : {}),
        ...(call.answeredAt && call.connectedAt ? { connectedAt: call.connectedAt } : {}),
        endedAt,
        endReason: call.endReason ?? 'hangup',
        participants,
        missedStaffIds,
        ...(group ? { mode: call.mode, group: true, customerIds: [...customers], missedCustomerIds, ...(names ? { names } : {}) } : {}),
      };
      this.connectEvents.ended(tenantId, payload);
    } catch {
      // Báo hỏng không được làm hỏng cuộc gọi.
    }
  }

  private notifyMissed(tenantId: string, call: CallState, before: CallState | undefined): void {
    if (!this.missedListener || call.meeting || !call.conversationId) return;
    // Chỉ người vừa chuyển từ "đang được mời" sang "nhỡ" trong lần kết thúc này.
    const missed = call.participants
      .filter((p) => p.status === 'missed' && (!before || statusOf(before, p.userId) === 'invited'))
      .map((p) => p.userId);
    if (missed.length === 0) return;
    try {
      this.missedListener(tenantId, call, missed);
    } catch {
      // Báo hỏng không được làm hỏng cuộc gọi.
    }
  }

  private pushIncoming(tenantId: string, call: CallState, userIds: readonly string[], fromUserId: string): void {
    if (call.connect) {
      this.pushConnectIncoming(tenantId, call, call.connect, userIds, fromUserId);
      return;
    }
    // Mời vào họp bằng link chỉ đổ chuông qua socket (trang web/app đang mở); chưa có push FCM riêng cho cuộc họp.
    if (!this.push || call.meeting || !call.conversationId) return;
    try {
      const recipients = userIds.filter((id) => id.toLowerCase() !== fromUserId.toLowerCase());
      if (recipients.length === 0) return;
      this.lifecycle('call.push', { tenantId, callId: call.callId, kind: 'incoming', recipients: recipients.length });
      this.push.incoming(tenantId, {
        callId: call.callId,
        conversationId: call.conversationId,
        media: call.media,
        fromUserId,
        participantCount: call.participants.filter((p) => p.status === 'joined' || p.status === 'invited').length,
        ringTimeoutMs: this.ringTimeoutMs,
        expiresAt: new Date(this.now() + this.ringTimeoutMs).toISOString(),
        recipientUserIds: recipients,
      });
    } catch {
      // Đẩy hỏng không được làm hỏng cuộc gọi.
    }
  }

  /**
   * Chuông cuộc gọi Connect: KHÁCH đổ chuông ở mọi thiết bị của khách (app FCM/VoIP, trình duyệt Web Push) qua `connect.call.push.incoming`; NHÂN VIÊN được
   * đổ chuông (khách gọi) qua đường push cuộc gọi nội bộ có sẵn, kèm `connect` để app hiện tên khách và mở đúng hội thoại.
   */
  private pushConnectIncoming(tenantId: string, call: CallState, connect: CallConnectRef, userIds: readonly string[], fromUserId: string): void {
    const recipients = userIds.filter((id) => id.toLowerCase() !== fromUserId.toLowerCase());
    if (recipients.length === 0) return;
    const expiresAt = new Date(this.now() + this.ringTimeoutMs).toISOString();
    const group = connect.group === true || call.mode === 'room';
    // Tên người mời: cuộc nhóm có thể là một khách khác trong nhóm, hoặc nhân viên vừa "Thêm người".
    const from = connect.names?.[fromUserId.toLowerCase()] ?? connect.names?.[fromUserId];
    const fromName = from || (isConnectCustomer(call, fromUserId) ? connectCustomerName(call, fromUserId) : connect.staffName) || 'Nhân viên';
    try {
      const customers = recipients.filter((id) => isConnectCustomer(call, id));
      if (customers.length > 0 && this.connectEvents) {
        this.lifecycle('call.push', { tenantId, callId: call.callId, kind: 'incoming', connect: 'customer', recipients: customers.length });
        // Mỗi khách một gói (worker tra thiết bị của đúng khách đó).
        for (const customerId of customers) {
          this.connectEvents.incoming(tenantId, {
            callId: call.callId,
            conversationId: connect.conversationId,
            customerId,
            tenantCode: connect.tenantCode,
            businessName: connect.businessName,
            media: call.media,
            fromName,
            ringTimeoutMs: this.ringTimeoutMs,
            expiresAt,
            ...(group ? { group: true } : {}),
          });
        }
      }
      const staff = recipients.filter((id) => !isConnectCustomer(call, id));
      if (staff.length > 0 && this.push) {
        this.lifecycle('call.push', { tenantId, callId: call.callId, kind: 'incoming', connect: 'staff', recipients: staff.length });
        this.push.incoming(tenantId, {
          callId: call.callId,
          conversationId: connect.conversationId,
          media: call.media,
          fromUserId,
          participantCount: group ? call.participants.filter((p) => p.status === 'joined' || p.status === 'invited').length : 2,
          ringTimeoutMs: this.ringTimeoutMs,
          expiresAt,
          recipientUserIds: staff,
          // Worker hiện tên này (không tra danh bạ nhân viên): khách gọi = tên khách; cuộc nhóm = người mời.
          connect: { customerName: group ? fromName : connect.customerName },
        });
      }
    } catch {
      // Đẩy hỏng không được làm hỏng cuộc gọi.
    }
  }

  /**
   * Những người trước đó đang được mời mà giờ không còn ở trạng thái "đang được mời" thì chuông của họ phải tắt trên điện thoại. Gom theo
   * (lý do, đã tự xử lý): người tự nhận/từ chối (`actorId`) nhận `handledBy: 'self'` để điện thoại của họ biết là chính họ xử lý ở nơi khác.
   */
  private pushCancels(tenantId: string, before: CallState | undefined, after: CallState, actorId?: string): void {
    if ((!this.push && !(after.connect && this.connectEvents)) || !before || after.meeting) return;
    try {
      const groups = new Map<string, { reason: CallPushCancelReason; self: boolean; ids: string[] }>();
      for (const p of before.participants) {
        if (p.status !== 'invited') continue;
        const next = statusOf(after, p.userId);
        if (next === 'invited') continue;
        const self = actorId !== undefined && p.userId === actorId;
        // Cuộc khách gọi: đồng nghiệp đã nhận máy thì chuông của những người còn lại tắt với lý do "đã có người nhận" (không phải nhỡ).
        const takenByColleague = Boolean(after.connect) && after.status === 'active' && next === 'missed';
        const reason = self ? cancelReasonForSelf(next) : takenByColleague ? 'accepted' : cancelReasonForOthers(after, next);
        const key = `${reason}:${self}`;
        const group = groups.get(key) ?? { reason, self, ids: [] };
        group.ids.push(p.userId);
        groups.set(key, group);
      }
      for (const group of groups.values()) {
        this.lifecycle('call.push', { tenantId, callId: after.callId, kind: 'cancelled', reason: group.reason, self: group.self, recipients: group.ids.length });
        const connect = after.connect;
        const customersHere = connect ? group.ids.filter((id) => isConnectCustomer(after, id)) : [];
        if (connect && this.connectEvents) {
          // Mỗi khách đang đổ chuông một gói huỷ (cuộc nhóm có nhiều khách).
          for (const customerId of customersHere) {
            this.connectEvents.cancelled(tenantId, {
              callId: after.callId,
              customerId,
              tenantCode: connect.tenantCode,
              reason: group.reason,
              ...(group.self ? { handledBy: 'self' as const } : {}),
            });
          }
        }
        const staffIds = connect ? group.ids.filter((id) => !isConnectCustomer(after, id)) : group.ids;
        if (staffIds.length === 0 || !this.push) continue;
        this.push.cancelled(tenantId, {
          callId: after.callId,
          reason: group.reason,
          ...(group.self ? { handledBy: 'self' as const } : {}),
          recipientUserIds: staffIds,
        });
      }
    } catch {
      // Đẩy hỏng không được làm hỏng cuộc gọi.
    }
  }

  /** Người nhận có trợ lý đang mở trang chat thì chỉ trợ lý đổ chuông; không biết (lỗi Valkey) thì đổ chuông mọi nơi. */
  private async ringTarget(tenantId: string, userId: string): Promise<CallRingTarget> {
    if (!this.ringDevices) return 'all';
    try {
      return (await this.ringDevices.desktopOnline(tenantId, userId)) ? 'desktop' : 'all';
    } catch {
      return 'all';
    }
  }

  private async rerouteRing(tenantId: string, userId: string, emit: CallEmitter): Promise<void> {
    if ((await this.ringTarget(tenantId, userId)) === 'desktop') return;
    const callId = await this.store.userCall(tenantId, userId);
    if (!callId) return;
    const call = await this.store.get(tenantId, callId);
    const me = call?.participants.find((p) => p.userId === userId);
    if (!call || call.status === 'ended' || me?.status !== 'invited') return;
    const invitedAt = me.invitedAt ? Date.parse(me.invitedAt) : Date.parse(call.startedAt);
    const left = this.ringTimeoutMs - (this.now() - (Number.isFinite(invitedAt) ? invitedAt : this.now()));
    if (left < MIN_REROUTE_RING_MS) return;
    const incoming: CallIncoming = { call, ringTimeoutMs: left, ringOn: 'all' };
    await emit.user(this.envelope(tenantId, userId, CALL_INCOMING_EVENT, incoming));
  }

  private scheduleRing(tenantId: string, callId: string, emit: CallEmitter): void {
    const set = this.ringTimers.get(callId) ?? new Set<() => void>();
    const cancel = this.schedule(() => {
      set.delete(cancel);
      void this.expire(tenantId, callId, emit);
    }, this.ringTimeoutMs);
    set.add(cancel);
    this.ringTimers.set(callId, set);
  }

  private async broadcastState(tenantId: string, call: CallState, emit: CallEmitter, except: readonly string[] = []): Promise<void> {
    // Mọi người trong cuộc đều nhận (kể cả người đã từ chối: các thiết bị khác của họ cần tắt chuông).
    const skip = new Set(except);
    await Promise.allSettled(
      call.participants
        .filter((p) => !skip.has(p.userId))
        .map((p) => {
          const customer = isConnectCustomer(call, p.userId);
          return this.deliver(emit, this.envelope(tenantId, p.userId, CALL_STATE_EVENT, customer ? connectCustomerView(call) : call), customer);
        }),
    );
  }

  /** Khách SVN Connect nhận ở phòng riêng của khách; mọi người khác ở phòng cá nhân như trước. */
  private async deliver(emit: CallEmitter, event: RealtimeEventEnvelope, customer: boolean): Promise<void> {
    if (!customer) return emit.user(event);
    if (emit.customer) await emit.customer(event);
  }

  private envelope(tenantId: string, userId: string, event: RealtimeServerEvent, data: unknown): RealtimeEventEnvelope {
    return {
      id: randomUUID(),
      event,
      version: 1,
      tenantId,
      userId,
      // Tín hiệu tạm, không nằm trong chuỗi thông báo có thứ tự.
      sequence: 1,
      occurredAt: new Date(this.now()).toISOString(),
      data,
    };
  }

  private callIdOf(raw: unknown): string | undefined {
    return parseUuid(objectOf(raw)['callId']);
  }

  private track(socketId: string, entry: Tracked): void {
    const map = this.sockets.get(socketId) ?? new Map<string, Tracked>();
    map.set(entry.callId, entry);
    this.sockets.set(socketId, map);
  }

  private untrack(callId: string, userId: string): void {
    for (const [socketId, map] of this.sockets) {
      const entry = map.get(callId);
      if (entry && entry.userId === userId) map.delete(callId);
      if (map.size === 0) this.sockets.delete(socketId);
    }
  }

  private allowJoin(userId: string): boolean {
    const at = this.now();
    const recent = (this.joinLog.get(userId) ?? []).filter((time) => at - time < 60_000);
    if (recent.length >= MEETING_JOIN_PER_MINUTE) {
      this.joinLog.set(userId, recent);
      return false;
    }
    recent.push(at);
    if (this.joinLog.size > 5_000) this.joinLog.clear();
    this.joinLog.set(userId, recent);
    return true;
  }

  /** Tối đa 6 lần bấm gọi/mời mỗi phút cho một người (chống rung chuông người khác liên tục). */
  private allowInvite(userId: string): boolean {
    const at = this.now();
    const recent = (this.inviteLog.get(userId) ?? []).filter((time) => at - time < 60_000);
    if (recent.length >= 6) {
      this.inviteLog.set(userId, recent);
      return false;
    }
    recent.push(at);
    if (this.inviteLog.size > 5_000) this.inviteLog.clear();
    this.inviteLog.set(userId, recent);
    return true;
  }
}
