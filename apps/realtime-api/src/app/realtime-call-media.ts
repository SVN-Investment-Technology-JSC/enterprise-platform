import type { CallParticipant, CallState } from '@enterprise-platform/contracts-realtime';

/**
 * Biết chính xác khi nào hai bên THẬT SỰ vào phòng LiveKit (có tiếng), thay vì chỉ biết lúc bấm Nhận (`answeredAt`). Nguồn: webhook của LiveKit (đã kiểm chữ ký ở
 * `realtime-livekit.ts`), máy chủ hỏi thẳng LiveKit (lúc kiểm "nhận máy mà không vào được phòng"), và mốc `remote_audio` của máy khách. Phần thuần ở đây:
 * tách tên phòng, áp "có mặt / vắng mặt" vào bản ghi cuộc gọi và tính `connectedAt`. Không có webhook thì không ai gọi tới đây: mọi thứ chạy như cũ.
 */

/** Các sự kiện phòng LiveKit máy chủ dùng (tên đúng như `WebhookEvent.event`). */
export const CALL_MEDIA_EVENT_KINDS = [
  'room_started',
  'room_finished',
  'participant_joined',
  'participant_left',
  'participant_connection_aborted',
  'track_published',
  'track_unpublished',
] as const;
export type CallMediaEventKind = (typeof CALL_MEDIA_EVENT_KINDS)[number];

/** Sự kiện phòng LiveKit đã kiểm chữ ký, rút gọn còn thứ máy chủ cần (không có tên người, không có số điện thoại). */
export interface CallMediaEvent {
  readonly kind: CallMediaEventKind;
  readonly roomName: string;
  /** Danh tính trong phòng (userId nhân viên / mã khách / mã khách họp). */
  readonly identity?: string;
  readonly track?: { readonly type: 'audio' | 'video' | 'data' | 'unknown'; readonly source: string; readonly muted: boolean };
  /** Lý do rời phòng theo LiveKit (`participant_left`), vd. `CLIENT_INITIATED`, `SIGNAL_CLOSE`. */
  readonly reason?: string;
  /** Mã sự kiện của LiveKit (ghi nhật ký để dò sự kiện giao trùng). */
  readonly id?: string;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ROOM_NAME = new RegExp(`^ep-(.+)-(${UUID})$`, 'i');

/** `ep-<tenantId>-<callId>` (xem `callRoomName`) → công ty và cuộc gọi; phòng lạ thì `null`. */
export function parseCallRoomName(name: string | undefined): { readonly tenantId: string; readonly callId: string } | null {
  const match = typeof name === 'string' ? ROOM_NAME.exec(name) : null;
  if (!match || !match[1] || !match[2]) return null;
  return { tenantId: match[1], callId: match[2].toLowerCase() };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Lần đầu có ít nhất hai người ĐANG trong cuộc (`joined`) cùng ở trong phòng thì đặt `connectedAt` (không bao giờ đổi khi đã có). */
function withConnected(call: CallState, at: string): CallState {
  if (call.connectedAt) return call;
  const here = call.participants.filter((p) => p.status === 'joined' && p.inRoom === true).length;
  return here >= 2 ? { ...call, connectedAt: at } : call;
}

/** Đánh dấu máy chủ theo dõi được phòng của cuộc này; đã đánh dấu rồi thì `null` (không cần ghi). */
export function markMediaTracked(call: CallState): CallState | null {
  return call.mediaTracked ? null : { ...call, mediaTracked: true };
}

/**
 * Người `identity` vừa vào (`present = true`) hoặc rời phòng LiveKit lúc `at`. Trả bản ghi mới, hoặc `null` nếu không có gì đổi. Danh tính không thuộc cuộc gọi
 * thì chỉ đánh dấu theo dõi được. Ai vào lần đầu thì ghi `roomJoinedAt`; hai người cùng có mặt lần đầu thì `connectedAt`.
 */
export function withRoomPresence(call: CallState, identity: string, present: boolean, at: string): CallState | null {
  const index = call.participants.findIndex((p) => same(p.userId, identity));
  if (index < 0) return markMediaTracked(call);
  const before = call.participants[index] as CallParticipant;
  const after: CallParticipant = present ? { ...before, inRoom: true, roomJoinedAt: before.roomJoinedAt ?? at } : { ...before, inRoom: false };
  const unchanged = before.inRoom === after.inRoom && before.roomJoinedAt === after.roomJoinedAt;
  if (unchanged && call.mediaTracked) return null;
  const next: CallState = { ...call, mediaTracked: true, participants: call.participants.map((p, i) => (i === index ? after : p)) };
  return withConnected(next, at);
}

/**
 * Máy khách báo đã nghe được tiếng của người khác (`remote_audio`) lúc `at` mà máy chủ chưa có `connectedAt` (webhook trễ/mất, hoặc chưa cấu hình webhook):
 * lấy làm mốc "hai bên có tiếng". Mốc được kẹp trong [lúc nhận máy, `now`]. Cuộc chưa ai nhận / đã kết thúc / đã có mốc thì `null`.
 */
export function withClientConnected(call: CallState, atMs: number, nowMs: number): CallState | null {
  if (call.connectedAt || call.status === 'ended' || call.meeting || !call.answeredAt) return null;
  const answered = Date.parse(call.answeredAt);
  const from = Number.isFinite(answered) ? answered : nowMs;
  const clamped = Math.min(nowMs, Math.max(from, Number.isFinite(atMs) ? atMs : nowMs));
  return { ...call, connectedAt: new Date(clamped).toISOString() };
}

/**
 * Những người đang trong cuộc (`joined`) mà máy chủ chưa thấy ở trong phòng LiveKit: người mà nếu quá hạn vẫn vắng thì cuộc gọi "không kết nối được".
 */
export function absentFromRoom(call: CallState): readonly CallParticipant[] {
  return call.participants.filter((p) => p.status === 'joined' && p.inRoom !== true);
}

/** Tên lý do rời phòng của LiveKit (enum `DisconnectReason`), để ghi nhật ký dễ đọc. */
const DISCONNECT_REASONS = [
  'UNKNOWN_REASON',
  'CLIENT_INITIATED',
  'DUPLICATE_IDENTITY',
  'SERVER_SHUTDOWN',
  'PARTICIPANT_REMOVED',
  'ROOM_DELETED',
  'STATE_MISMATCH',
  'JOIN_FAILURE',
  'MIGRATION',
  'SIGNAL_CLOSE',
  'ROOM_CLOSED',
  'USER_UNAVAILABLE',
  'USER_REJECTED',
  'SIP_TRUNK_FAILURE',
  'CONNECTION_TIMEOUT',
  'MEDIA_FAILURE',
] as const;

const TRACK_SOURCES = ['unknown', 'camera', 'microphone', 'screen_share', 'screen_share_audio'] as const;

/** Phần của `WebhookEvent` (livekit-server-sdk) mà máy chủ đọc; khai riêng để không buộc vào lớp protobuf. */
export interface LiveKitWebhookShape {
  readonly event?: string;
  readonly id?: string;
  readonly room?: { readonly name?: string };
  readonly participant?: { readonly identity?: string; readonly disconnectReason?: number };
  readonly track?: { readonly type?: number; readonly source?: number; readonly muted?: boolean };
}

/** Sự kiện webhook (đã kiểm chữ ký) → {@link CallMediaEvent}; sự kiện không dùng (egress, ingress...) hoặc thiếu phòng thì `null`. */
export function mediaEventOf(event: LiveKitWebhookShape): CallMediaEvent | null {
  const kind = CALL_MEDIA_EVENT_KINDS.find((candidate) => candidate === event.event);
  const roomName = event.room?.name;
  if (!kind || !roomName) return null;
  const identity = event.participant?.identity || undefined;
  const reasonCode = event.participant?.disconnectReason;
  const reason = kind === 'participant_left' && typeof reasonCode === 'number' ? (DISCONNECT_REASONS[reasonCode] ?? String(reasonCode)) : undefined;
  const raw = event.track;
  let track: CallMediaEvent['track'];
  if (raw && (kind === 'track_published' || kind === 'track_unpublished')) {
    const type: NonNullable<CallMediaEvent['track']>['type'] = raw.type === 0 ? 'audio' : raw.type === 1 ? 'video' : raw.type === 2 ? 'data' : 'unknown';
    const source = (typeof raw.source === 'number' ? TRACK_SOURCES[raw.source] : undefined) ?? 'unknown';
    track = { type, source, muted: Boolean(raw.muted) };
  }
  return {
    kind,
    roomName,
    ...(identity ? { identity } : {}),
    ...(event.id ? { id: event.id } : {}),
    ...(reason ? { reason } : {}),
    ...(track ? { track } : {}),
  };
}
