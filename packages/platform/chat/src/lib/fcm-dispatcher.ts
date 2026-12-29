import {
  CHAT_RECALLED_NOTICE_TITLE,
  chatConversationNoticeTag,
  chatWorkNoticeTag,
  chatNotificationLink,
  MEETING_NOTIFICATION_CATEGORY,
  parseWorkspaceDeletedPayload,
  parseWorkspacePushPayload,
  withProjectAdmins,
  workspaceDeletedPushMessageFor,
  workspacePushMessageFor,
} from '@enterprise-platform/contracts-chat';
import {
  notificationDeepLink,
  parseRealtimeEventEnvelope,
  type NotificationRecord,
} from '@enterprise-platform/contracts-realtime';
import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import type { ChatDb } from './chat.store.js';
import { missedCallRecipients, parseCallEndedPayload } from './call-message.js';
import {
  CALL_PUSH_TEST_CALLER_NAME,
  callCancelledMessage,
  callIncomingMessage,
  callMissedMessage,
  callRingRemainingMs,
  MISSED_CALL_PUSH_MAX_AGE_MS,
  parseCallCancelledPayload,
  parseCallIncomingPayload,
  type FcmCallMessagePayload,
} from './call-push-payload.js';
import type { ApnsVoipSender } from './apns-voip.js';
import { isCallPushEnabled, logFcmBootStatus } from './fcm-config.js';
import {
  clearVoipTokens,
  setApnsSandbox,
  fcmTableReady,
  fcmTokensOf,
  markFcmFailed,
  markFcmSent,
  removeFcmTokens,
  revokeFcmDeviceTokens,
  type FcmDeviceTokenRecord,
} from './fcm.store.js';
import { parseConversationReadPayload, parseMessagePayload, parseRecalledPayload, pushMessageFor, userDisplayName, type DispatchOutcome } from './push-dispatcher.js';
import { hasNewerMessage, messageRecalled } from './push.store.js';
import { projectAdminUserIds } from './workspace-admins.js';

/** `sourceType` của thông báo chuông sinh từ tin chat Workspace (xem `notification-catalog`). */
const WORKSPACE_CHAT_BELL_SOURCE = 'workspace_chat_message';
/** Nhóm chuông "Khách hàng" của ERP Connect (xem `notification-catalog`): khách mới vào, phân công, giao trao đổi. */
const CUSTOMER_CHAT_BELL_CATEGORY = 'customer-chat';

const FCM_APP_NAME = 'enterprise-platform-fcm';
/** Giới hạn tối đa mỗi lần gọi `sendEachForMulticast` của Firebase Admin SDK. */
const FCM_MULTICAST_LIMIT = 500;
/** Kênh thông báo Android do ứng dụng di động tạo sẵn; phải trùng tên với bên mobile. */
const FCM_ANDROID_CHANNEL_ID = 'svn_erp_high_importance_channel';
/** Giới hạn độ dài tiêu đề, nội dung và đường dẫn để gói tin APNs/FCM luôn dưới ngưỡng 4 KB. */
const MAX_PUSH_TITLE_LENGTH = 160;
const MAX_PUSH_BODY_LENGTH = 500;
const MAX_PUSH_DEEPLINK_LENGTH = 1024;

/** Đường dẫn web đã dịch từ `deepLink` logic (cùng bảng dịch với trung tâm thông báo web); rỗng nếu không nhận ra. */
function webLinkOf(deepLink: string): string {
  return (notificationDeepLink(deepLink) ?? '').slice(0, MAX_PUSH_DEEPLINK_LENGTH);
}

function truncatePushText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1)}…`;
}

/** Các mã lỗi Firebase cho biết token đã gỡ cài đặt ứng dụng hoặc không còn tồn tại: xoá ngay khỏi DB. */
const UNREGISTERED_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

export interface FcmMessagePayload {
  readonly notification: {
    readonly title: string;
    readonly body: string;
  };
  readonly data: Readonly<Record<string, string>>;
  /**
   * Thẻ thông báo trên máy (Android `notification.tag`, iOS `apns-collapse-id`): thông báo sau cùng thẻ thay thông báo
   * trước. Tin chat nội bộ dùng {@link chatConversationNoticeTag} (một thông báo cho mỗi cuộc: tin mới thay tin cũ, thu hồi/đã đọc gỡ đúng thông báo đó).
   */
  readonly tag?: string;
  /**
   * Số trên biểu tượng app (iOS `aps.badge`, Android đọc `data.badge`): tổng chưa đọc thật của người nhận (chat nội bộ + khách). Vắng (chưa tính được) thì iOS
   * hiện 1 như trước.
   */
  readonly badge?: number;
}

/**
 * Gói IM LẶNG chỉ đổi số trên biểu tượng app (`chat.badge`): tin tới cuộc người nhận đã tắt thông báo, nên không kêu, không hiện banner nhưng số vẫn tăng
 * (cùng luật với chấm đỏ của web: cuộc tắt thông báo chỉ tính tin nhắc tên). iOS: gói alert chỉ có `badge`, ưu tiên 5. Android: data-only.
 */
export interface FcmBadgeMessagePayload {
  readonly badgeOnly: true;
  readonly badge: number;
  readonly conversationId: string;
  readonly tag: string;
}

/** Gói chỉ đổi số (tách ra để kiểm thử được mà không cần Firebase). */
export function firebaseBadgeMulticastMessage(tokens: readonly string[], message: FcmBadgeMessagePayload) {
  const badge = Math.max(0, Math.trunc(message.badge));
  return {
    tokens: [...tokens],
    data: { type: 'chat.badge', module: 'chat', badge: String(badge), conversationId: message.conversationId, targetId: message.conversationId, tag: message.tag },
    android: { priority: 'high' as const, ttl: READ_PUSH_TTL_MS, collapseKey: 'chat-badge' },
    apns: {
      headers: { 'apns-push-type': 'alert', 'apns-priority': '5', 'apns-expiration': String(Math.ceil((Date.now() + READ_PUSH_TTL_MS) / 1000)) },
      payload: { aps: { badge } },
    },
  };
}

/**
 * Gói im lặng "đã đọc" (`chat.read`): người dùng đã đọc cuộc trò chuyện ở thiết bị khác, máy này gỡ thông báo cùng thẻ. Không có khối
 * hiển thị: Android data-only (ưu tiên cao để chạy bộ xử lý nền), iOS gói nền `content-available`.
 */
export interface FcmReadMessagePayload {
  readonly read: true;
  readonly conversationId: string;
  readonly tag: string;
}

/** Gói đã đọc tồn tại ngắn: sau chừng này gỡ thông báo không còn ý nghĩa. */
const READ_PUSH_TTL_MS = 10 * 60 * 1000;

export function firebaseReadMulticastMessage(tokens: readonly string[], message: FcmReadMessagePayload) {
  const apnsCollapseId = `ep-chat-r:${message.conversationId}`;
  return {
    tokens: [...tokens],
    data: { type: 'chat.read', action: 'cancel', module: 'chat', conversationId: message.conversationId, targetId: message.conversationId, tag: message.tag },
    android: {
      priority: 'high' as const,
      ttl: READ_PUSH_TTL_MS,
      collapseKey: `chat-read:${message.conversationId}`,
    },
    apns: {
      headers: {
        'apns-push-type': 'background',
        'apns-priority': '5',
        'apns-expiration': String(Math.ceil((Date.now() + READ_PUSH_TTL_MS) / 1000)),
        ...(Buffer.byteLength(apnsCollapseId, 'utf8') <= 64 ? { 'apns-collapse-id': apnsCollapseId } : {}),
      },
      payload: { aps: { contentAvailable: true, threadId: message.tag } },
    },
  };
}

/** `apns-collapse-id` tối đa 64 byte; thẻ dài hơn thì bỏ (không thay thế được, nhưng vẫn gửi được). */
const MAX_APNS_COLLAPSE_ID_BYTES = 64;

/** Gói gửi `sendEachForMulticast` cho một nhóm token (tách ra để kiểm thử được mà không cần Firebase). */
export function firebaseMulticastMessage(tokens: readonly string[], message: FcmMessagePayload) {
  const tag = message.tag && Buffer.byteLength(message.tag, 'utf8') <= MAX_APNS_COLLAPSE_ID_BYTES ? message.tag : undefined;
  return {
    tokens: [...tokens],
    notification: {
      title: message.notification.title,
      body: message.notification.body,
    },
    data: { ...message.data, ...(typeof message.badge === 'number' && Number.isFinite(message.badge) ? { badge: String(Math.max(0, Math.trunc(message.badge))) } : {}) },
    android: {
      priority: 'high' as const,
      notification: {
        sound: 'default',
        channelId: FCM_ANDROID_CHANNEL_ID,
        priority: 'max' as const,
        visibility: 'public' as const,
        defaultSound: true,
        defaultVibrateTimings: true,
        ...(tag ? { tag } : {}),
      },
    },
    apns: {
      headers: {
        'apns-priority': '10',
        'apns-push-type': 'alert',
        ...(tag ? { 'apns-collapse-id': tag } : {}),
      },
      payload: {
        aps: {
          alert: {
            title: message.notification.title,
            body: message.notification.body,
          },
          sound: 'default',
          badge: typeof message.badge === 'number' && Number.isFinite(message.badge) ? Math.max(0, Math.trunc(message.badge)) : 1,
          contentAvailable: true,
          ...(tag ? { threadId: tag } : {}),
        },
      },
    },
  };
}

/**
 * Gói FCM của cuộc gọi (docs/internal-calls.md, "Cuộc gọi đến khi app mobile tắt").
 * - Android: DATA-ONLY (không có khối `notification`), `priority: high`, `ttl` = thời gian chuông còn lại, `collapseKey` theo cuộc gọi
 *   (gói huỷ chuông đè lên gói đổ chuông còn kẹt ở máy offline) để app tắt hẳn vẫn chạy được bộ xử lý nền và tự dựng màn hình cuộc gọi.
 * - iOS (chưa có CallKit/PushKit): đổ chuông bằng gói alert ưu tiên 10, hết hạn sớm, `time-sensitive`, cùng khối data; huỷ chuông là gói
 *   nền (`content-available`, ưu tiên 5) để app dọn thông báo.
 */
export function firebaseCallMulticastMessage(tokens: readonly string[], message: FcmCallMessagePayload, nowMs: number = Date.now()) {
  const collapseKey = `call:${message.callId}`;
  const apnsCollapseId = Buffer.byteLength(collapseKey, 'utf8') <= MAX_APNS_COLLAPSE_ID_BYTES ? collapseKey : undefined;
  const apnsExpiration = String(Math.ceil((nowMs + message.ttlMs) / 1000));
  const incoming = message.kind === 'incoming';
  return {
    tokens: [...tokens],
    data: { ...message.data },
    android: {
      priority: 'high' as const,
      ttl: Math.max(1_000, Math.trunc(message.ttlMs)),
      collapseKey,
    },
    apns: {
      headers: {
        'apns-push-type': incoming ? 'alert' : 'background',
        'apns-priority': incoming ? '10' : '5',
        'apns-expiration': apnsExpiration,
        ...(apnsCollapseId ? { 'apns-collapse-id': apnsCollapseId } : {}),
      },
      payload: {
        aps: incoming
          ? {
              alert: { title: message.title, body: message.body },
              sound: 'default',
              threadId: message.callId,
              'interruption-level': 'time-sensitive',
            }
          : { contentAvailable: true, threadId: message.callId },
      },
    },
  };
}

export interface FcmSendItemResult {
  readonly success: boolean;
  readonly errorCode?: string;
}

export interface FcmMulticastSender {
  sendEachForMulticast(
    tokens: readonly string[],
    message: FcmMessagePayload,
  ): Promise<readonly FcmSendItemResult[]>;
  /** Gói cuộc gọi (data-only cho Android). Bộ gửi không có hàm này thì không đẩy được cuộc gọi. */
  sendCallEachForMulticast?(
    tokens: readonly string[],
    message: FcmCallMessagePayload,
  ): Promise<readonly FcmSendItemResult[]>;
  /** Gói im lặng chỉ đổi số trên biểu tượng app ({@link FcmBadgeMessagePayload}). Bộ gửi không có hàm này thì không gửi. */
  sendBadgeEachForMulticast?(
    tokens: readonly string[],
    message: FcmBadgeMessagePayload,
  ): Promise<readonly FcmSendItemResult[]>;
  /** Gói im lặng "đã đọc" gỡ thông báo chat cùng thẻ. Bộ gửi không có hàm này thì không gỡ được. */
  sendReadEachForMulticast?(
    tokens: readonly string[],
    message: FcmReadMessagePayload,
  ): Promise<readonly FcmSendItemResult[]>;
}

function getOrCreateFirebaseApp(env: NodeJS.ProcessEnv): App | null {
  const config = logFcmBootStatus(env);
  if (!config) return null;
  const existing = getApps().find((candidate) => candidate.name === FCM_APP_NAME);
  if (existing) return existing;
  return initializeApp(
    {
      credential: cert({
        projectId: config.projectId,
        clientEmail: config.clientEmail,
        privateKey: config.privateKey,
      }),
    },
    FCM_APP_NAME,
  );
}

/**
 * Tạo bộ gửi FCM dùng Firebase Admin SDK từ biến môi trường `FIREBASE_SERVICE_ACCOUNT`.
 * Chưa cấu hình thì trả `null` để worker chạy bình thường mà không gửi push di động.
 */
export function firebaseAdminSender(env: NodeJS.ProcessEnv = process.env): FcmMulticastSender | null {
  const app = getOrCreateFirebaseApp(env);
  if (!app) return null;
  const messaging = getMessaging(app);
  const collect = (responses: readonly { success: boolean; error?: { code?: string } }[], results: FcmSendItemResult[]) => {
    for (const item of responses) {
      results.push(
        item.success ? { success: true } : { success: false, ...(item.error?.code ? { errorCode: item.error.code } : {}) },
      );
    }
  };
  return {
    async sendEachForMulticast(tokens, message) {
      const results: FcmSendItemResult[] = [];
      for (let offset = 0; offset < tokens.length; offset += FCM_MULTICAST_LIMIT) {
        const chunk = tokens.slice(offset, offset + FCM_MULTICAST_LIMIT);
        const batch = await messaging.sendEachForMulticast(firebaseMulticastMessage(chunk, message));
        collect(batch.responses, results);
      }
      return results;
    },
    async sendReadEachForMulticast(tokens, message) {
      const results: FcmSendItemResult[] = [];
      for (let offset = 0; offset < tokens.length; offset += FCM_MULTICAST_LIMIT) {
        const chunk = tokens.slice(offset, offset + FCM_MULTICAST_LIMIT);
        const batch = await messaging.sendEachForMulticast(firebaseReadMulticastMessage(chunk, message));
        collect(batch.responses, results);
      }
      return results;
    },
    async sendBadgeEachForMulticast(tokens, message) {
      const results: FcmSendItemResult[] = [];
      for (let offset = 0; offset < tokens.length; offset += FCM_MULTICAST_LIMIT) {
        const chunk = tokens.slice(offset, offset + FCM_MULTICAST_LIMIT);
        const batch = await messaging.sendEachForMulticast(firebaseBadgeMulticastMessage(chunk, message));
        collect(batch.responses, results);
      }
      return results;
    },
    async sendCallEachForMulticast(tokens, message) {
      const results: FcmSendItemResult[] = [];
      for (let offset = 0; offset < tokens.length; offset += FCM_MULTICAST_LIMIT) {
        const chunk = tokens.slice(offset, offset + FCM_MULTICAST_LIMIT);
        const batch = await messaging.sendEachForMulticast(firebaseCallMulticastMessage(chunk, message));
        collect(batch.responses, results);
      }
      return results;
    },
  };
}

/** Tên hiển thị của người gọi; không tra được thì "Đồng nghiệp". */
async function callerDisplayName(db: ChatDb, userId: string): Promise<string> {
  try {
    const result = await db.query<{ full_name: string | null }>(`SELECT full_name FROM core_schema.users WHERE id = $1::uuid`, [userId]);
    return result.rows[0]?.full_name?.trim() || 'Đồng nghiệp';
  } catch {
    return 'Đồng nghiệp';
  }
}

/** Tên nhóm nếu cuộc gọi bắt đầu từ cuộc trò chuyện nhóm; 1-1 (hoặc không tra được) thì rỗng. */
async function callGroupName(db: ChatDb, conversationId: string): Promise<string> {
  try {
    const result = await db.query<{ kind: string; title: string | null }>(
      `SELECT kind, title FROM chat_schema.conversations WHERE id = $1::uuid`,
      [conversationId],
    );
    const row = result.rows[0];
    return row?.kind === 'group' ? (row.title?.trim() ?? '') : '';
  } catch {
    return '';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseNotificationRecord(value: unknown): {
  readonly notification: NotificationRecord;
  readonly toastEnabled: boolean;
} | null {
  if (!isRecord(value) || !isRecord(value.notification)) return null;
  const n = value.notification;
  if (
    typeof n.id !== 'string' ||
    typeof n.module !== 'string' ||
    typeof n.category !== 'string' ||
    typeof n.title !== 'string' ||
    typeof n.body !== 'string' ||
    typeof n.sourceType !== 'string' ||
    typeof n.sourceId !== 'string'
  ) {
    return null;
  }
  const toastEnabled = typeof value.toastEnabled === 'boolean' ? value.toastEnabled : true;
  return {
    notification: n as unknown as NotificationRecord,
    toastEnabled,
  };
}

/**
 * Điều phối gửi thông báo đẩy FCM cho thiết bị di động:
 * 1. Tin nhắn chat nội bộ (`core.chat.message`);
 * 2. Thông báo nghiệp vụ của các phân hệ (`notification.delivery.v1`);
 * 3. Dọn token khi phiên đăng nhập bị thu hồi (`identity.session.revoked`).
 */
export class FcmPushDispatcher {
  constructor(
    private readonly sender: FcmMulticastSender | null,
    private readonly options: {
      readonly callPushEnabled?: boolean;
      readonly now?: () => number;
      /** APNs VoIP (iPhone tắt hẳn app). Không có thì cuộc gọi iOS đi bằng gói alert của FCM như trước. */
      readonly voip?: ApnsVoipSender | null;
      /** Ghi một dòng cho mỗi lần gửi VoIP (để dò cuộc gọi iPhone không đổ chuông). Mặc định `console`. */
      readonly logger?: Pick<Console, 'info' | 'warn'>;
      /**
       * Tổng chưa đọc thật của từng người (chat nội bộ + khách ERP Connect) cho số trên biểu tượng app. Vắng hoặc lỗi: gói không mang số (iOS hiện 1 như trước),
       * không gửi gói chỉ đổi số.
       */
      readonly badgeOf?: (db: ChatDb, userIds: readonly string[]) => Promise<ReadonlyMap<string, number>>;
    } = {},
  ) {}

  /** Số chưa đọc của các người dùng (không tính được: rỗng). */
  private async badges(db: ChatDb, userIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    if (!this.options.badgeOf || userIds.length === 0) return new Map();
    try {
      return await this.options.badgeOf(db, [...new Set(userIds.map((id) => id.toLowerCase()))]);
    } catch {
      return new Map();
    }
  }

  /** Gửi một gói hiển thị, mỗi nhóm người cùng số chưa đọc một lượt (mỗi người thấy đúng số của mình trên biểu tượng app). */
  private async dispatchAlert(db: ChatDb, records: readonly FcmDeviceTokenRecord[], message: FcmMessagePayload, sent: string[], removed: string[], failed: string[]): Promise<void> {
    if (records.length === 0) return;
    const counts = await this.badges(db, records.map((record) => record.userId));
    if (counts.size === 0) {
      await this.dispatchBatch(records, message, sent, removed, failed);
      return;
    }
    const groups = new Map<string, FcmDeviceTokenRecord[]>();
    for (const record of records) {
      const count = counts.get(record.userId.toLowerCase());
      const key = count === undefined ? '' : String(count);
      groups.set(key, [...(groups.get(key) ?? []), record]);
    }
    for (const [key, group] of groups) await this.dispatchBatch(group, key === '' ? message : { ...message, badge: Number(key) }, sent, removed, failed);
  }

  /**
   * Gói im lặng CHỈ đổi số trên biểu tượng app cho những người nhận tin ở cuộc họ đã tắt thông báo (không kêu, không banner, số vẫn đúng). Không tính được số
   * (chưa nối `badgeOf`) hay bộ gửi không có hàm gửi thì bỏ qua. Không ném lỗi.
   */
  async sendBadgeToUsers(db: ChatDb, userIds: readonly string[], conversationId: string, tag: string): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    if (!this.sender?.sendBadgeEachForMulticast || userIds.length === 0) return none;
    try {
      if (!(await fcmTableReady(db))) return none;
      const counts = await this.badges(db, userIds);
      if (counts.size === 0) return none;
      const devices = await fcmTokensOf(db, userIds);
      const groups = new Map<number, FcmDeviceTokenRecord[]>();
      for (const device of devices) {
        const count = counts.get(device.userId.toLowerCase());
        if (count === undefined) continue;
        groups.set(count, [...(groups.get(count) ?? []), device]);
      }
      const sent: string[] = [];
      const removed: string[] = [];
      const failed: string[] = [];
      for (const [badge, group] of groups) await this.dispatchBatch(group, { badgeOnly: true, badge, conversationId, tag }, sent, removed, failed);
      await Promise.allSettled([markFcmSent(db, sent), removeFcmTokens(db, removed), markFcmFailed(db, failed)]);
      return { sent: sent.length, removed: removed.length, failed: failed.length };
    } catch {
      return { sent: 0, removed: 0, failed: userIds.length };
    }
  }

  /**
   * Có người được mời vào cuộc gọi (`core.call.push.incoming`): đổ chuông MỌI điện thoại đã đăng ký token của người nhận bằng gói data-only
   * ưu tiên cao. Người nhận đã được realtime-api lọc (không người gọi, không người bận). Quá hạn chuông thì bỏ. Không ném lỗi.
   */
  async handleCallIncoming(db: ChatDb, raw: unknown): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    const sender = this.sender;
    const voip = this.options.voip ?? null;
    if ((!sender?.sendCallEachForMulticast && !voip) || !this.callPushEnabled()) return none;
    const payload = parseCallIncomingPayload(raw);
    if (!payload) return none;
    const remainingMs = callRingRemainingMs(payload, this.now());
    if (remainingMs <= 0) return none;
    try {
      if (!(await fcmTableReady(db))) return none;
      const devices = await fcmTokensOf(db, payload.recipientUserIds);
      if (devices.length === 0) return none;
      // Cuộc gọi THỬ (nút "Thử cuộc gọi đến" của app): không có người gọi/nhóm thật để tra.
      // Cuộc khách gọi (ERP Connect): người gọi là khách (không có trong danh bạ nhân viên), tên đã có sẵn trong gói.
      const [fromName, groupName] = payload.test
        ? [CALL_PUSH_TEST_CALLER_NAME, '']
        : payload.connect
          ? [payload.connect.customerName, 'Khách hàng']
          : await Promise.all([callerDisplayName(db, payload.fromUserId), callGroupName(db, payload.conversationId)]);
      // Tra tên mất thời gian: tính lại thời gian chuông còn lại để gói không sống quá hạn.
      const left = callRingRemainingMs(payload, this.now());
      if (left <= 0) return none;
      const message = callIncomingMessage(payload, { fromName, groupName }, left);
      // iPhone có token VoIP: đổ chuông bằng APNs VoIP (CallKit) và KHÔNG gửi thêm gói alert của FCM cho máy đó (tránh đổ chuông hai lần).
      // VoIP lỗi (không nối được, token hỏng) thì máy đó rơi về gói FCM để cuộc gọi vẫn tới.
      const voipDevices = voip ? devices.filter((device) => device.platform === 'ios' && Boolean(device.voipToken)) : [];
      const viaVoip = new Set<string>();
      let voipSent = 0;
      if (voip && voipDevices.length > 0) {
        const voipOutcome = await this.dispatchVoip(db, voip, voipDevices, message, viaVoip);
        voipSent = voipOutcome.sent;
      }
      const fcmDevices = devices.filter((device) => !viaVoip.has(device.id));
      if (fcmDevices.length > 0 && sender?.sendCallEachForMulticast) {
        const fcm = await this.dispatchCall(db, fcmDevices, message);
        return { sent: voipSent + fcm.sent, removed: fcm.removed, failed: fcm.failed };
      }
      return { sent: voipSent, removed: 0, failed: 0 };
    } catch {
      return { sent: 0, removed: 0, failed: payload.recipientUserIds.length };
    }
  }

  /** Chuông đã tắt (`core.call.push.cancelled`): gói data-only huỷ chuông cho các thiết bị của những người còn đang bị đổ chuông. Không ném lỗi. */
  async handleCallCancelled(db: ChatDb, raw: unknown): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    const sender = this.sender;
    if (!sender?.sendCallEachForMulticast || !this.callPushEnabled()) return none;
    const payload = parseCallCancelledPayload(raw);
    if (!payload) return none;
    try {
      if (!(await fcmTableReady(db))) return none;
      const devices = await fcmTokensOf(db, payload.recipientUserIds);
      if (devices.length === 0) return none;
      return await this.dispatchCall(db, devices, callCancelledMessage(payload));
    } catch {
      return { sent: 0, removed: 0, failed: payload.recipientUserIds.length };
    }
  }

  /**
   * Cuộc gọi đã kết thúc (`core.call.ended`) và thẻ cuộc gọi ĐÃ được tạo lần đầu: báo "Cuộc gọi nhỡ" bằng thông báo hiển thị cho những người được mời mà không
   * nhận và không tự từ chối (trạng thái cuối `missed`); người đã nhận, đã từ chối hay người gọi không nhận. Nơi gọi chỉ gọi khi tin mới
   * được tạo, nên sự kiện giao lại không báo hai lần. Không ném lỗi.
   */
  async handleCallMissed(db: ChatDb, raw: unknown): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    if (!this.sender || !this.callPushEnabled()) return none;
    const call = parseCallEndedPayload(raw);
    if (!call) return none;
    const recipients = missedCallRecipients(call);
    if (recipients.length === 0) return none;
    if (this.now() - Date.parse(call.endedAt) > MISSED_CALL_PUSH_MAX_AGE_MS) return none;
    try {
      if (!(await fcmTableReady(db))) return none;
      const devices = await fcmTokensOf(db, recipients);
      if (devices.length === 0) return none;
      const [fromName, groupName] = await Promise.all([callerDisplayName(db, call.initiatorId), callGroupName(db, call.conversationId)]);
      const sent: string[] = [];
      const removed: string[] = [];
      const failed: string[] = [];
      await this.dispatchAlert(db, devices, callMissedMessage(call, { fromName, groupName }), sent, removed, failed);
      await Promise.allSettled([markFcmSent(db, sent), removeFcmTokens(db, removed), markFcmFailed(db, failed)]);
      return { sent: sent.length, removed: removed.length, failed: failed.length };
    } catch {
      return { sent: 0, removed: 0, failed: recipients.length };
    }
  }

  /**
   * Gửi APNs VoIP cho các máy iOS có token VoIP. Máy nhận được (APNs trả 200) ghi vào `viaVoip`; token bị APNs báo hỏng thì bỏ token VoIP
   * (giữ dòng và token FCM). Không ném lỗi: ghi trạng thái là việc phụ.
   */
  private async dispatchVoip(
    db: ChatDb,
    voip: ApnsVoipSender,
    devices: readonly FcmDeviceTokenRecord[],
    message: FcmCallMessagePayload,
    viaVoip: Set<string>,
  ): Promise<DispatchOutcome> {
    let results: Awaited<ReturnType<ApnsVoipSender['sendIncoming']>>;
    try {
      results = await voip.sendIncoming(
        devices.map((device) => ({ id: device.id, voipToken: device.voipToken as string, sandbox: device.apnsSandbox === true })),
        message,
      );
    } catch {
      return { sent: 0, removed: 0, failed: devices.length };
    }
    const sent: string[] = [];
    const invalid: string[] = [];
    const toSandbox: string[] = [];
    const toProduction: string[] = [];
    const logger = this.options.logger ?? console;
    for (const result of results) {
      const env = result.sandbox ? 'sandbox' : 'production';
      if (result.success) {
        sent.push(result.id);
        viaVoip.add(result.id);
        if (result.environmentChanged) (result.sandbox ? toSandbox : toProduction).push(result.id);
        logger.info(`[push] VoIP call ${message.callId} → thiết bị ${result.id}: OK (${env}${result.environmentChanged ? ', đã đổi môi trường' : ''})`);
      } else {
        if (result.invalidToken) invalid.push(result.id);
        logger.warn(
          `[push] VoIP call ${message.callId} → thiết bị ${result.id}: lỗi ${result.errorCode ?? '?'} (${env})${result.invalidToken ? ', bỏ token VoIP, gửi FCM thay' : ', gửi FCM thay'}`,
        );
      }
    }
    await Promise.allSettled([
      markFcmSent(db, sent),
      clearVoipTokens(db, invalid),
      setApnsSandbox(db, toSandbox, true),
      setApnsSandbox(db, toProduction, false),
    ]);
    return { sent: sent.length, removed: 0, failed: results.length - sent.length };
  }

  private callPushEnabled(): boolean {
    return this.options.callPushEnabled ?? isCallPushEnabled();
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private async dispatchCall(db: ChatDb, devices: readonly FcmDeviceTokenRecord[], message: FcmCallMessagePayload): Promise<DispatchOutcome> {
    const sent: string[] = [];
    const removed: string[] = [];
    const failed: string[] = [];
    await this.dispatchBatch(devices, message, sent, removed, failed);
    // Ghi trạng thái token là việc phụ: lỗi DB không được làm hỏng kết quả gửi.
    await Promise.allSettled([markFcmSent(db, sent), removeFcmTokens(db, removed), markFcmFailed(db, failed)]);
    return { sent: sent.length, removed: removed.length, failed: failed.length };
  }

  async handleChatMessage(db: ChatDb, raw: unknown): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    const payload = parseMessagePayload(raw);
    if (!this.sender || !payload) return none;
    const outcome = payload.recipientUserIds.length === 0 ? none : await this.chatMessageAlerts(db, payload);
    // Người tắt thông báo cuộc này: không kêu, không banner, nhưng số trên biểu tượng app vẫn tăng (như chấm đỏ của web).
    const silent = (payload.silentUserIds ?? []).filter((id) => id !== payload.actorUserId.toLowerCase());
    if (silent.length > 0 && !(await messageRecalled(db, payload.messageId))) await this.sendBadgeToUsers(db, silent, payload.conversationId, chatConversationNoticeTag(payload.conversationId));
    return outcome;
  }

  private async chatMessageAlerts(db: ChatDb, payload: NonNullable<ReturnType<typeof parseMessagePayload>>): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    if (!(await fcmTableReady(db))) return none;

    const recipients = payload.recipientUserIds.filter((id) => id !== payload.actorUserId.toLowerCase());
    const devices = await fcmTokensOf(db, recipients);
    if (devices.length === 0) return none;
    // Tin đã thu hồi trong lúc chờ gửi thì không đẩy nội dung của nó nữa (đã tới máy thì không rút lại được).
    if (await messageRecalled(db, payload.messageId)) return none;

    // Gom theo nội dung thông báo: người được @nhắc tên có tiêu đề riêng, còn lại dùng chung một lượt multicast.
    const groups = new Map<string, { readonly message: FcmMessagePayload; readonly records: FcmDeviceTokenRecord[] }>();
    const deepLink = chatNotificationLink(payload.conversationId).slice(0, MAX_PUSH_DEEPLINK_LENGTH);
    for (const device of devices) {
      const chatNotice = pushMessageFor(payload, device.userId);
      const title = truncatePushText(chatNotice.title, MAX_PUSH_TITLE_LENGTH);
      const body = truncatePushText(chatNotice.body, MAX_PUSH_BODY_LENGTH);
      const groupKey = `${title}\n${body}`;
      const existing = groups.get(groupKey);
      if (existing) {
        existing.records.push(device);
      } else {
        groups.set(groupKey, {
          message: {
            notification: { title, body },
            data: {
              type: 'chat.message',
              module: 'chat',
              targetId: payload.conversationId,
              conversationId: payload.conversationId,
              messageId: payload.messageId,
              deepLink,
              webLink: webLinkOf(deepLink),
              // Một thông báo cho mỗi cuộc; app đọc `data.tag` để gỡ theo thẻ (tin thu hồi / đã đọc ở máy khác).
              tag: chatConversationNoticeTag(payload.conversationId),
            },
            tag: chatConversationNoticeTag(payload.conversationId),
          },
          records: [device],
        });
      }
    }

    const sent: string[] = [];
    const removed: string[] = [];
    const failed: string[] = [];
    for (const group of groups.values()) {
      await this.dispatchAlert(db, group.records, group.message, sent, removed, failed);
    }
    await markFcmSent(db, sent);
    await removeFcmTokens(db, removed);
    await markFcmFailed(db, failed);
    return { sent: sent.length, removed: removed.length, failed: failed.length };
  }

  /**
   * Tin bị thu hồi: gửi bản thay thế cùng thẻ (Android `tag`, iOS `apns-collapse-id`) cho những người lúc gửi đã được
   * chọn nhận đẩy tin gốc, để thông báo cũ trên điện thoại bị thay bằng "Tin nhắn đã được thu hồi". Chỉ thay được thông
   * báo của tin gửi từ bản có thẻ trở đi; ứng dụng đang mở (foreground) thì hiển thị do mã ứng dụng quyết định.
   */
  async handleChatRecall(db: ChatDb, raw: unknown): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    const payload = parseRecalledPayload(raw);
    if (!this.sender || !payload || payload.recipientUserIds.length === 0) return none;
    if (!(await fcmTableReady(db))) return none;
    const recipients = payload.recipientUserIds.filter((id) => id !== payload.actorUserId.toLowerCase());
    const devices = await fcmTokensOf(db, recipients);
    if (devices.length === 0) return none;
    // Thẻ theo cuộc: thông báo trên máy là của tin mới nhất. Đã có tin mới hơn thì thu hồi tin này không được đè thông báo của tin mới.
    if (await hasNewerMessage(db, payload.conversationId, payload.messageId)) return none;
    const deepLink = chatNotificationLink(payload.conversationId).slice(0, MAX_PUSH_DEEPLINK_LENGTH);
    const message: FcmMessagePayload = {
      notification: { title: CHAT_RECALLED_NOTICE_TITLE, body: '' },
      data: {
        type: 'chat.recalled',
        module: 'chat',
        targetId: payload.conversationId,
        conversationId: payload.conversationId,
        messageId: payload.messageId,
        deepLink,
        webLink: webLinkOf(deepLink),
        tag: chatConversationNoticeTag(payload.conversationId),
      },
      tag: chatConversationNoticeTag(payload.conversationId),
    };
    const sent: string[] = [];
    const removed: string[] = [];
    const failed: string[] = [];
    await this.dispatchAlert(db, devices, message, sent, removed, failed);
    await markFcmSent(db, sent);
    await removeFcmTokens(db, removed);
    await markFcmFailed(db, failed);
    return { sent: sent.length, removed: removed.length, failed: failed.length };
  }

  /**
   * Tin mới hoặc nhắc tên ở chat công việc / trao đổi chung dự án (`workspace.chat.message.created`, `workspace.mention.created`): đẩy FCM tới đúng
   * danh sách người nhận Workspace đã chốt (thành viên dự án trừ người gửi và người tắt kênh; người được nhắc tên luôn có mặt). Thẻ theo LUỒNG
   * ({@link chatWorkNoticeTag}, cùng thẻ với Web Push): một thông báo cho mỗi luồng, xoá tin mới nhất thay đúng thông báo đó; mở thông báo vào `#chat/work/<id>` (app đọc ra `workChat`).
   */
  async handleWorkspaceChat(db: ChatDb, type: string, raw: unknown): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    const parsed = parseWorkspacePushPayload(type, raw);
    if (!this.sender || !parsed) return none;
    if (!(await fcmTableReady(db))) return none;
    // Người thấy mọi dự án (quản trị) cũng nhận tin thường của mọi kênh, khớp với số chưa đọc họ thấy; nhắc tên giữ nguyên.
    const payload = parsed.mention ? parsed : withProjectAdmins(parsed, await projectAdminUserIds(db));
    const recipients = payload.recipientUserIds.filter((id) => id !== payload.actorUserId.toLowerCase());
    if (recipients.length === 0) return none;
    const devices = await fcmTokensOf(db, recipients);
    if (devices.length === 0) return none;
    const notice = workspacePushMessageFor(payload, await userDisplayName(db, payload.actorUserId));
    const deepLink = notice.url.slice(0, MAX_PUSH_DEEPLINK_LENGTH);
    const tag = chatWorkNoticeTag(payload.threadId);
    const message: FcmMessagePayload = {
      notification: { title: truncatePushText(notice.title, MAX_PUSH_TITLE_LENGTH), body: truncatePushText(notice.body, MAX_PUSH_BODY_LENGTH) },
      data: {
        type: 'chat.message',
        module: 'workspace',
        targetId: payload.entityId,
        workId: payload.entityId,
        conversationId: payload.threadId,
        messageId: payload.messageId,
        deepLink,
        webLink: webLinkOf(deepLink),
        tag,
      },
      tag,
    };
    const sent: string[] = [];
    const removed: string[] = [];
    const failed: string[] = [];
    await this.dispatchAlert(db, devices, message, sent, removed, failed);
    await markFcmSent(db, sent);
    await removeFcmTokens(db, removed);
    await markFcmFailed(db, failed);
    return { sent: sent.length, removed: removed.length, failed: failed.length };
  }

  /** Tin Workspace bị xoá: gửi bản thay thế cùng thẻ của tin (như thu hồi tin chat nội bộ) để thông báo còn trên điện thoại đổi thành chữ trung tính. */
  async handleWorkspaceDeleted(db: ChatDb, raw: unknown): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    const payload = parseWorkspaceDeletedPayload(raw);
    // Thẻ theo luồng: xoá tin cũ hơn tin mới nhất thì không thay thông báo (của tin mới hơn) trên máy.
    if (!this.sender || !payload || payload.latest === false) return none;
    if (!(await fcmTableReady(db))) return none;
    // Cả người thấy mọi dự án (họ cũng được báo tin gốc) để thông báo còn trên điện thoại của họ cũng được thay.
    const audience = [...new Set([...payload.recipientUserIds, ...(await projectAdminUserIds(db))])];
    const recipients = audience.filter((id) => id !== payload.actorUserId.toLowerCase());
    if (recipients.length === 0) return none;
    const devices = await fcmTokensOf(db, recipients);
    if (devices.length === 0) return none;
    const notice = workspaceDeletedPushMessageFor(payload);
    const deepLink = notice.url.slice(0, MAX_PUSH_DEEPLINK_LENGTH);
    const message: FcmMessagePayload = {
      notification: { title: notice.title, body: notice.body },
      data: {
        type: 'chat.recalled',
        module: 'workspace',
        targetId: payload.entityId || payload.messageId,
        ...(payload.entityId ? { workId: payload.entityId } : {}),
        conversationId: payload.threadId,
        messageId: payload.messageId,
        deepLink,
        webLink: webLinkOf(deepLink),
        tag: notice.tag,
      },
      tag: notice.tag,
    };
    const sent: string[] = [];
    const removed: string[] = [];
    const failed: string[] = [];
    await this.dispatchAlert(db, devices, message, sent, removed, failed);
    await markFcmSent(db, sent);
    await removeFcmTokens(db, removed);
    await markFcmFailed(db, failed);
    return { sent: sent.length, removed: removed.length, failed: failed.length };
  }

  /**
   * Gửi MỘT gói thông báo đã dựng sẵn tới mọi điện thoại của các người dùng `userIds` (người dùng ngừng hoạt động tự bị loại khi lấy token). Dành cho nơi
   * khác của hạ tầng chat có danh sách người nhận riêng (tin khách nhắn ở ERP Connect): dùng chung đăng ký thiết bị, cách gửi và dọn token hỏng. Không ném lỗi.
   */
  async sendToUsers(db: ChatDb, userIds: readonly string[], message: FcmMessagePayload): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    if (!this.sender || userIds.length === 0) return none;
    try {
      if (!(await fcmTableReady(db))) return none;
      const devices = await fcmTokensOf(db, userIds);
      if (devices.length === 0) return none;
      const bounded: FcmMessagePayload = {
        notification: { title: truncatePushText(message.notification.title, MAX_PUSH_TITLE_LENGTH), body: truncatePushText(message.notification.body, MAX_PUSH_BODY_LENGTH) },
        data: message.data,
        ...(message.tag ? { tag: message.tag } : {}),
      };
      const sent: string[] = [];
      const removed: string[] = [];
      const failed: string[] = [];
      await this.dispatchAlert(db, devices, bounded, sent, removed, failed);
      await Promise.allSettled([markFcmSent(db, sent), removeFcmTokens(db, removed), markFcmFailed(db, failed)]);
      return { sent: sent.length, removed: removed.length, failed: failed.length };
    } catch {
      return { sent: 0, removed: 0, failed: userIds.length };
    }
  }

  /** Chống bão: cùng (người, cuộc) đọc nhiều lần trong cửa sổ ngắn chỉ gửi một gói gỡ. */
  private readonly recentReads = new Map<string, number>();

  /**
   * Một người đã đọc cuộc trò chuyện ở một thiết bị (`core.chat.conversation-read`): gửi gói im lặng `chat.read` tới CÁC THIẾT BỊ DI ĐỘNG của
   * chính người đó để gỡ thông báo cùng thẻ cuộc (đã đọc/trả lời ở máy tính mà điện thoại vẫn còn thông báo). Cố gắng tốt nhất: không có
   * thông báo nào để gỡ thì app bỏ qua; lỗi từng máy không ném ra.
   */
  async handleChatRead(db: ChatDb, raw: unknown, nowMs: number = Date.now()): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    const payload = parseConversationReadPayload(raw);
    if (!this.sender?.sendReadEachForMulticast || !payload) return none;
    if (!(await fcmTableReady(db))) return none;
    for (const [key, at] of this.recentReads) if (nowMs - at > 10_000) this.recentReads.delete(key);
    const fresh = payload.conversationIds.filter((conversationId) => {
      const key = `${payload.userId}:${conversationId}`;
      if (this.recentReads.has(key)) return false;
      this.recentReads.set(key, nowMs);
      return true;
    });
    if (fresh.length === 0) return none;
    const devices = await fcmTokensOf(db, [payload.userId]);
    if (devices.length === 0) return none;
    const sent: string[] = [];
    const removed: string[] = [];
    const failed: string[] = [];
    for (const conversationId of fresh) {
      await this.dispatchBatch(devices, { read: true, conversationId, tag: chatConversationNoticeTag(conversationId) }, sent, removed, failed);
    }
    await markFcmSent(db, sent);
    await removeFcmTokens(db, removed);
    await markFcmFailed(db, failed);
    return { sent: sent.length, removed: removed.length, failed: failed.length };
  }

  /**
   * Gói im lặng "đã đọc" cho một hội thoại NGOÀI chat nội bộ (ERP Connect: nhân viên đọc hội thoại khách ở web/trợ lý/máy khác): gỡ thông báo cùng thẻ `tag` trên các
   * thiết bị di động của chính người đó. Cùng gói `chat.read` và cùng chống bão với {@link handleChatRead}. Cố gắng tốt nhất, không ném lỗi.
   */
  async sendReadToUser(db: ChatDb, userId: string, conversationId: string, tag: string, nowMs: number = Date.now()): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    if (!this.sender?.sendReadEachForMulticast || !userId || !conversationId) return none;
    try {
      if (!(await fcmTableReady(db))) return none;
      for (const [key, at] of this.recentReads) if (nowMs - at > 10_000) this.recentReads.delete(key);
      const key = `${userId.toLowerCase()}:${tag}`;
      if (this.recentReads.has(key)) return none;
      this.recentReads.set(key, nowMs);
      const devices = await fcmTokensOf(db, [userId]);
      if (devices.length === 0) return none;
      const sent: string[] = [];
      const removed: string[] = [];
      const failed: string[] = [];
      await this.dispatchBatch(devices, { read: true, conversationId, tag }, sent, removed, failed);
      await markFcmSent(db, sent);
      await removeFcmTokens(db, removed);
      await markFcmFailed(db, failed);
      return { sent: sent.length, removed: removed.length, failed: failed.length };
    } catch {
      return none;
    }
  }

  async handleNotificationDelivery(db: ChatDb, raw: unknown): Promise<DispatchOutcome> {
    const none: DispatchOutcome = { sent: 0, removed: 0, failed: 0 };
    if (!this.sender) return none;
    let envelope;
    try {
      envelope = parseRealtimeEventEnvelope(raw);
    } catch {
      return none;
    }
    if (envelope.event !== 'notification.created' && envelope.event !== 'notification.updated') {
      return none;
    }
    const parsed = parseNotificationRecord(envelope.data);
    if (!parsed || !parsed.toastEnabled) return none;
    // Tin nhắc tên trong chat nội bộ (`core.chat.mention`, module `chat`) đã được `core.chat.message` đẩy kèm nhãn
    // "nhắc đến bạn", bỏ qua ở đây để người nhận không bị rung điện thoại hai lần cho cùng một tin nhắn.
    // Mời họp trực tuyến (category `meeting`) và chuông kênh khách (category `customer-chat`: khách mới vào, được phân công, được giao trao đổi) không có gói
    // đẩy nào khác nên vẫn đẩy ở đây. Tin khách nhắn không có chuông (gói đẩy riêng `connect.inbox.message`).
    if (parsed.notification.module === 'chat' && parsed.notification.category !== MEETING_NOTIFICATION_CATEGORY && parsed.notification.category !== CUSTOMER_CHAT_BELL_CATEGORY) return none;
    // Tin và nhắc tên ở trao đổi CHUNG của dự án vừa sinh thông báo chuông vừa có gói đẩy riêng (`handleWorkspaceChat`): bỏ bản chuông để điện thoại
    // chỉ rung một lần cho một tin.
    if (parsed.notification.sourceType === WORKSPACE_CHAT_BELL_SOURCE) return none;
    if (!(await fcmTableReady(db))) return none;

    const devices = await fcmTokensOf(db, [envelope.userId]);
    if (devices.length === 0) return none;

    const { notification } = parsed;
    const message: FcmMessagePayload = {
      notification: {
        title: truncatePushText(notification.title, MAX_PUSH_TITLE_LENGTH),
        body: truncatePushText(notification.body, MAX_PUSH_BODY_LENGTH),
      },
      data: {
        type: envelope.event,
        notificationId: notification.id,
        module: notification.module,
        category: notification.category,
        sourceType: notification.sourceType,
        targetId: notification.sourceId,
        deepLink: (notification.deepLink ?? '').slice(0, MAX_PUSH_DEEPLINK_LENGTH),
        webLink: webLinkOf(notification.deepLink ?? ''),
      },
    };

    const sent: string[] = [];
    const removed: string[] = [];
    const failed: string[] = [];
    await this.dispatchAlert(db, devices, message, sent, removed, failed);
    await markFcmSent(db, sent);
    await removeFcmTokens(db, removed);
    await markFcmFailed(db, failed);
    return { sent: sent.length, removed: removed.length, failed: failed.length };
  }

  async handleSessionRevoked(db: ChatDb, raw: unknown): Promise<number> {
    if (!isRecord(raw)) return 0;
    const userId = typeof raw.userId === 'string' ? raw.userId.trim() : '';
    const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
    const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
    if (!userId || !sessionId || !reason) return 0;
    if (!(await fcmTableReady(db))) return 0;
    return revokeFcmDeviceTokens(db, { userId, sessionId, reason });
  }

  private async dispatchBatch(
    records: readonly FcmDeviceTokenRecord[],
    message: FcmMessagePayload | FcmCallMessagePayload | FcmReadMessagePayload | FcmBadgeMessagePayload,
    sent: string[],
    removed: string[],
    failed: string[],
  ): Promise<void> {
    if (!this.sender || records.length === 0) return;
    try {
      const tokens = records.map((item) => item.token);
      const results =
        'badgeOnly' in message
          ? await (this.sender.sendBadgeEachForMulticast?.(tokens, message) ?? Promise.resolve([]))
          : 'read' in message
          ? await (this.sender.sendReadEachForMulticast?.(tokens, message) ?? Promise.resolve([]))
          : 'kind' in message
            ? await (this.sender.sendCallEachForMulticast?.(tokens, message) ?? Promise.resolve([]))
            : await this.sender.sendEachForMulticast(tokens, message);
      records.forEach((record, index) => {
        const outcome = results[index];
        if (outcome?.success) {
          sent.push(record.id);
        } else if (outcome?.errorCode && UNREGISTERED_ERROR_CODES.has(outcome.errorCode)) {
          removed.push(record.id);
        } else {
          failed.push(record.id);
        }
      });
    } catch {
      for (const record of records) failed.push(record.id);
    }
  }
}
