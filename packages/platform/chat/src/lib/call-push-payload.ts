import { chatNotificationLink } from '@enterprise-platform/contracts-chat';
import {
  CALL_PUSH_DATA_MISSED,
  CALL_PUSH_CANCEL_REASONS,
  CALL_PUSH_DATA_CANCELLED,
  CALL_PUSH_DATA_INCOMING,
  notificationDeepLink,
  type CallEndedPayload,
  type CallPushCancelledPayload,
  type CallPushCancelReason,
  type CallPushIncomingPayload,
} from '@enterprise-platform/contracts-realtime';

/** Gói FCM của cuộc gọi: Android nhận DATA-ONLY ưu tiên cao; iOS (chưa có CallKit/PushKit) nhận gói alert + cùng khối data. */
export interface FcmCallMessagePayload {
  readonly kind: 'incoming' | 'cancelled';
  readonly callId: string;
  /** Toàn bộ giá trị là chuỗi (ràng buộc của FCM data). */
  readonly data: Readonly<Record<string, string>>;
  /** Chỉ dùng cho iOS (gói alert của `incoming`). */
  readonly title: string;
  readonly body: string;
  /** Thời gian sống của gói trên máy chủ FCM/APNs (ms): quá thì bỏ, không đổ chuông muộn. */
  readonly ttlMs: number;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_CALL_PUSH_NAME_LENGTH = 120;
const MAX_CALL_PUSH_DEEPLINK_LENGTH = 1024;
/** Gói huỷ chuông sống đủ lâu để đè lên gói đổ chuông còn kẹt ở máy đang offline (cùng collapse key), rồi thôi. */
export const CALL_CANCEL_TTL_MS = 60_000;
/** Còn dưới chừng này thì không đổ chuông nữa (tới nơi thì đã hết giờ). */
export const MIN_CALL_PUSH_REMAINING_MS = 1_500;
/** Tên người gọi hiện ra ở cuộc gọi THỬ (nút "Thử cuộc gọi đến" của app mobile). */
export const CALL_PUSH_TEST_CALLER_NAME = 'Cuộc gọi thử';

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const uuid = (value: unknown): string | null => (typeof value === 'string' && UUID_PATTERN.test(value) ? value.toLowerCase() : null);

function uuidList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(uuid).filter((id): id is string => id !== null))];
}

export function parseCallIncomingPayload(raw: unknown): CallPushIncomingPayload | null {
  const body = record(raw);
  if (!body) return null;
  const callId = uuid(body['callId']);
  const conversationId = uuid(body['conversationId']);
  const fromUserId = uuid(body['fromUserId']);
  const media = body['media'] === 'audio' || body['media'] === 'video' ? body['media'] : null;
  const ringTimeoutMs = typeof body['ringTimeoutMs'] === 'number' && Number.isFinite(body['ringTimeoutMs']) ? Math.trunc(body['ringTimeoutMs']) : null;
  const participantCount = typeof body['participantCount'] === 'number' && Number.isFinite(body['participantCount']) ? Math.max(1, Math.trunc(body['participantCount'])) : 2;
  const expiresAt = typeof body['expiresAt'] === 'string' && Number.isFinite(Date.parse(body['expiresAt'])) ? new Date(Date.parse(body['expiresAt'])).toISOString() : null;
  if (!callId || !conversationId || !fromUserId || !media || ringTimeoutMs === null || ringTimeoutMs <= 0 || !expiresAt) return null;
  const recipientUserIds = uuidList(body['recipientUserIds']).filter((id) => id !== fromUserId);
  if (recipientUserIds.length === 0) return null;
  const connect = record(body['connect']);
  const customerName = typeof connect?.['customerName'] === 'string' ? connect['customerName'].trim().slice(0, MAX_CALL_PUSH_NAME_LENGTH) : null;
  return {
    callId,
    conversationId,
    media,
    fromUserId,
    participantCount,
    ringTimeoutMs,
    expiresAt,
    recipientUserIds,
    ...(body['test'] === true ? { test: true as const } : {}),
    // Cuộc gọi SVN Connect (khách gọi doanh nghiệp): conversationId là hội thoại Connect, người gọi là khách.
    ...(connect ? { connect: { customerName: customerName || 'Khách' } } : {}),
  };
}

export function parseCallCancelledPayload(raw: unknown): CallPushCancelledPayload | null {
  const body = record(raw);
  if (!body) return null;
  const callId = uuid(body['callId']);
  const reason = (CALL_PUSH_CANCEL_REASONS as readonly unknown[]).includes(body['reason']) ? (body['reason'] as CallPushCancelReason) : null;
  const recipientUserIds = uuidList(body['recipientUserIds']);
  if (!callId || !reason || recipientUserIds.length === 0) return null;
  return { callId, reason, ...(body['handledBy'] === 'self' ? { handledBy: 'self' as const } : {}), recipientUserIds };
}

function clip(value: string, max: number): string {
  const text = value.trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Còn bao lâu chuông (ms) tính từ `nowMs`: không quá `ringTimeoutMs` (kể cả khi đồng hồ lệch), âm hoặc quá ngắn thì trả 0 (bỏ, không đổ chuông muộn).
 */
export function callRingRemainingMs(payload: Pick<CallPushIncomingPayload, 'ringTimeoutMs' | 'expiresAt'>, nowMs: number): number {
  const remaining = Math.min(payload.ringTimeoutMs, Date.parse(payload.expiresAt) - nowMs);
  return remaining >= MIN_CALL_PUSH_REMAINING_MS ? remaining : 0;
}

/** Dữ liệu và chữ cho gói đổ chuông. `remainingMs` lấy từ {@link callRingRemainingMs}. */
export function callIncomingMessage(
  payload: CallPushIncomingPayload,
  names: { readonly fromName: string; readonly groupName: string },
  remainingMs: number,
): FcmCallMessagePayload {
  const fromName = clip(names.fromName, MAX_CALL_PUSH_NAME_LENGTH) || (payload.connect ? 'Khách' : 'Đồng nghiệp');
  const groupName = clip(names.groupName, MAX_CALL_PUSH_NAME_LENGTH);
  // Cuộc khách gọi (SVN Connect): mở hộp thư khách (`/connect/<id>` → `/customers?conversation=<id>`), không phải chat nội bộ.
  const deepLink = (payload.connect ? `/connect/${payload.conversationId}` : chatNotificationLink(payload.conversationId)).slice(0, MAX_CALL_PUSH_DEEPLINK_LENGTH);
  const kind = payload.media === 'video' ? 'Cuộc gọi video' : 'Cuộc gọi thoại';
  return {
    kind: 'incoming',
    callId: payload.callId,
    data: {
      ...(payload.connect ? { kind: 'connect' } : {}),
      type: CALL_PUSH_DATA_INCOMING,
      callId: payload.callId,
      conversationId: payload.conversationId,
      media: payload.media,
      fromUserId: payload.fromUserId,
      fromName,
      groupName,
      participantCount: String(payload.participantCount),
      ringTimeoutMs: String(remainingMs),
      expiresAt: payload.expiresAt,
      deepLink,
      webLink: (notificationDeepLink(deepLink) ?? '').slice(0, MAX_CALL_PUSH_DEEPLINK_LENGTH),
      ringOn: 'all',
    },
    title: `${fromName} đang gọi`,
    body: groupName ? `${kind} · ${groupName}` : kind,
    ttlMs: remainingMs,
  };
}

export function callCancelledMessage(payload: CallPushCancelledPayload): FcmCallMessagePayload {
  return {
    kind: 'cancelled',
    callId: payload.callId,
    data: {
      type: CALL_PUSH_DATA_CANCELLED,
      callId: payload.callId,
      reason: payload.reason,
      handledBy: payload.handledBy ?? '',
    },
    title: '',
    body: '',
    ttlMs: CALL_CANCEL_TTL_MS,
  };
}

/** Sự kiện "đã kết thúc" quá cũ (worker kẹt lâu) thì không báo "Cuộc gọi nhỡ" nữa: tin báo muộn hàng giờ chỉ gây nhiễu. */
export const MISSED_CALL_PUSH_MAX_AGE_MS = 15 * 60 * 1000;

/**
 * Gói thông báo "Cuộc gọi nhỡ": gói alert THƯỜNG (có hiển thị, kênh/âm thông báo thường), khác gói data-only đổ chuông. `tag` theo cuộc gọi để
 * các thiết bị/gói trùng thay nhau chứ không chồng thông báo.
 */
export function callMissedMessage(
  call: CallEndedPayload,
  names: { readonly fromName: string; readonly groupName: string },
): {
  readonly notification: { readonly title: string; readonly body: string };
  readonly data: Readonly<Record<string, string>>;
  readonly tag: string;
} {
  const fromName = clip(names.fromName, MAX_CALL_PUSH_NAME_LENGTH) || 'Đồng nghiệp';
  const groupName = clip(names.groupName, MAX_CALL_PUSH_NAME_LENGTH);
  const deepLink = chatNotificationLink(call.conversationId).slice(0, MAX_CALL_PUSH_DEEPLINK_LENGTH);
  const kind = call.media === 'video' ? 'Video' : 'Thoại';
  return {
    notification: { title: 'Cuộc gọi nhỡ', body: groupName ? `${fromName} · ${kind} · ${groupName}` : `${fromName} · ${kind}` },
    data: {
      type: CALL_PUSH_DATA_MISSED,
      module: 'chat',
      targetId: call.conversationId,
      callId: call.callId,
      conversationId: call.conversationId,
      fromUserId: call.initiatorId,
      fromName,
      groupName,
      media: call.media,
      deepLink,
      webLink: (notificationDeepLink(deepLink) ?? '').slice(0, MAX_CALL_PUSH_DEEPLINK_LENGTH),
    },
    tag: `call:${call.callId}:missed`,
  };
}
