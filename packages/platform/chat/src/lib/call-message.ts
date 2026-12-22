import type { ChatCallMeta } from '@enterprise-platform/contracts-chat';
import type { CallEndedParticipant, CallEndedPayload } from '@enterprise-platform/contracts-realtime';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = new Set(['invited', 'joined', 'declined', 'missed', 'left', 'busy']);
const END_REASONS = new Set(['hangup', 'cancelled', 'declined', 'timeout', 'busy', 'host_ended', 'join_timeout']);
/** Một cuộc không có quá chừng này người (trần cao hơn nhiều so với `CALL_MAX_PARTICIPANTS`, chỉ để chặn gói bậy). */
const MAX_PARTICIPANTS = 500;

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const uuid = (value: unknown): string | null => (typeof value === 'string' && UUID_PATTERN.test(value) ? value.toLowerCase() : null);

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Đọc nội dung `core.call.ended` từ RabbitMQ: sai dạng thì `null` (bỏ, không tạo tin). Id chuẩn về chữ thường; người trùng gộp một; người gọi
 * luôn có mặt trong danh sách (nếu thiếu thì thêm với trạng thái `left`).
 */
export function parseCallEndedPayload(raw: unknown): CallEndedPayload | null {
  const body = record(raw);
  if (!body) return null;
  const callId = uuid(body['callId']);
  const conversationId = uuid(body['conversationId']);
  const initiatorId = uuid(body['initiatorId']);
  const media = body['media'] === 'audio' || body['media'] === 'video' ? body['media'] : null;
  const mode = body['mode'] === 'pair' || body['mode'] === 'room' ? body['mode'] : null;
  const startedAt = isoOrNull(body['startedAt']);
  const endedAtRaw = isoOrNull(body['endedAt']);
  const answeredAt = isoOrNull(body['answeredAt']);
  const connectedAt = isoOrNull(body['connectedAt']);
  const endReason =
    typeof body['endReason'] === 'string' && END_REASONS.has(body['endReason']) ? (body['endReason'] as CallEndedPayload['endReason']) : null;
  if (!callId || !conversationId || !initiatorId || !media || !mode || !startedAt || !endedAtRaw || !endReason) return null;
  if (!Array.isArray(body['participants']) || body['participants'].length === 0 || body['participants'].length > MAX_PARTICIPANTS) return null;

  const byUser = new Map<string, CallEndedParticipant>();
  for (const item of body['participants']) {
    const entry = record(item);
    const userId = entry ? uuid(entry['userId']) : null;
    const status =
      entry && typeof entry['status'] === 'string' && STATUSES.has(entry['status']) ? (entry['status'] as CallEndedParticipant['status']) : null;
    if (!entry || !userId || !status || byUser.has(userId)) continue;
    const joinedAt = isoOrNull(entry['joinedAt']);
    const leftAt = isoOrNull(entry['leftAt']);
    byUser.set(userId, { userId, status, ...(joinedAt ? { joinedAt } : {}), ...(leftAt ? { leftAt } : {}) });
  }
  if (byUser.size === 0) return null;
  if (!byUser.has(initiatorId)) byUser.set(initiatorId, { userId: initiatorId, status: 'left', joinedAt: startedAt });
  // Đồng hồ lệch giữa các replica không được làm thời lượng âm.
  const endedAt = Date.parse(endedAtRaw) < Date.parse(startedAt) ? startedAt : endedAtRaw;
  return {
    callId,
    conversationId,
    initiatorId,
    media,
    mode,
    startedAt,
    ...(answeredAt ? { answeredAt } : {}),
    // Mốc "hai bên có tiếng" chỉ có nghĩa khi đã có người nhận.
    ...(answeredAt && connectedAt ? { connectedAt } : {}),
    endedAt,
    endReason,
    participants: [...byUser.values()],
  };
}

/**
 * Thời lượng đàm thoại (giây): từ lúc hai bên có tiếng (`connectedAt`, realtime-api mới) tới lúc kết thúc; máy chủ cũ / không theo dõi được phòng thì từ lúc có
 * người nhận như trước. Không ai nhận, hoặc nhận mà không nối được (`join_timeout`), thì 0.
 */
export function callDurationSeconds(payload: Pick<CallEndedPayload, 'answeredAt' | 'endedAt'> & Partial<Pick<CallEndedPayload, 'connectedAt' | 'endReason'>>): number {
  if (!payload.answeredAt || payload.endReason === 'join_timeout') return 0;
  const from = payload.connectedAt ?? payload.answeredAt;
  const ms = Date.parse(payload.endedAt) - Date.parse(from);
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
}

/**
 * Dữ liệu `call` của tin (hợp đồng `ChatCallMeta`). Trạng thái cuối được chuẩn hoá để client không phải đoán: người được mời bấm kết thúc khi còn
 * đang đổ chuông (rời mà chưa từng vào cuộc) là `declined`, không phải `left`.
 */
export function callMetaOf(payload: CallEndedPayload): ChatCallMeta {
  return {
    callId: payload.callId,
    media: payload.media,
    mode: payload.mode,
    initiatorId: payload.initiatorId,
    startedAt: payload.startedAt,
    answeredAt: payload.answeredAt ?? null,
    endedAt: payload.endedAt,
    durationSeconds: callDurationSeconds(payload),
    endReason: payload.endReason,
    participants: payload.participants.map((p) => ({
      userId: p.userId,
      status: p.status === 'left' && !p.joinedAt && p.userId !== payload.initiatorId ? 'declined' : p.status,
    })),
  };
}

/** `mm:ss`, hoặc `h:mm:ss` từ 1 giờ. */
export function formatCallDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

const mediaWord = (media: ChatCallMeta['media']) => (media === 'video' ? 'video' : 'thoại');

/**
 * Chữ dự phòng ở `body` (bản app cũ chưa biết kind `call` hiện được): trung tính, không theo người xem.
 * "Cuộc gọi video · 05:12", "Cuộc gọi thoại nhỡ", "Cuộc gọi thoại bị từ chối", "Cuộc gọi thoại · máy bận", "Cuộc gọi thoại · không kết nối được".
 */
export function callFallbackBody(meta: ChatCallMeta): string {
  const base = `Cuộc gọi ${mediaWord(meta.media)}`;
  if (meta.endReason === 'join_timeout') return `${base} · không kết nối được`;
  if (meta.answeredAt) return `${base} · ${formatCallDuration(meta.durationSeconds)}`;
  if (meta.endReason === 'declined') return `${base} bị từ chối`;
  if (meta.endReason === 'busy') return `${base} · máy bận`;
  return `${base} nhỡ`;
}

export type CallViewResult = 'answered' | 'missed' | 'declined' | 'cancelled' | 'busy' | 'failed';

/** Kết quả theo góc nhìn một người (cùng quy tắc client dùng; máy chủ dùng cho xem trước dòng cuối và tính chưa đọc). */
export function callResultFor(meta: ChatCallMeta, viewerId: string): { readonly outgoing: boolean; readonly result: CallViewResult } {
  const me = viewerId.toLowerCase();
  // Đã nhận máy mà không nối được: như nhau với mọi người đã ở trong cuộc (người được mời chưa nghe máy thì vẫn là nhỡ / từ chối).
  if (meta.endReason === 'join_timeout') {
    const own = meta.participants.find((p) => p.userId === me)?.status;
    if (me === meta.initiatorId || own === 'left' || own === 'joined') return { outgoing: me === meta.initiatorId, result: 'failed' };
  }
  if (me === meta.initiatorId) {
    if (meta.answeredAt) return { outgoing: true, result: 'answered' };
    if (meta.endReason === 'cancelled') return { outgoing: true, result: 'cancelled' };
    if (meta.endReason === 'declined') return { outgoing: true, result: 'declined' };
    if (meta.endReason === 'busy') return { outgoing: true, result: 'busy' };
    return { outgoing: true, result: 'missed' };
  }
  const own = meta.participants.find((p) => p.userId === me)?.status;
  if (own === 'left' || own === 'joined') return { outgoing: false, result: 'answered' };
  if (own === 'declined') return { outgoing: false, result: 'declined' };
  return { outgoing: false, result: 'missed' };
}

/** Câu xem trước dòng cuối của danh sách hội thoại, theo góc nhìn của người xem. */
export function callPreviewExcerpt(meta: ChatCallMeta, viewerId: string): string {
  const { outgoing, result } = callResultFor(meta, viewerId);
  const kind = `Cuộc gọi ${mediaWord(meta.media)}`;
  switch (result) {
    case 'answered':
      return kind;
    case 'declined':
      return outgoing ? 'Cuộc gọi bị từ chối' : 'Đã từ chối cuộc gọi';
    case 'cancelled':
      return 'Cuộc gọi đã huỷ';
    case 'busy':
      return 'Người nhận đang bận';
    case 'failed':
      return 'Cuộc gọi không kết nối được';
    default:
      return outgoing ? 'Cuộc gọi không trả lời' : 'Cuộc gọi nhỡ';
  }
}

/**
 * Những người cần báo "Cuộc gọi nhỡ": được mời, hết chuông hoặc người gọi huỷ mà không nhận và không tự từ chối; và người đang bận ở
 * cuộc gọi khác lúc được gọi (máy bận: người đó không nghe chuông nên phải được báo nhỡ để gọi lại).
 */
export function missedCallRecipients(call: CallEndedPayload): string[] {
  return call.participants
    .filter((p) => p.userId !== call.initiatorId && (p.status === 'missed' || p.status === 'busy'))
    .map((p) => p.userId);
}
