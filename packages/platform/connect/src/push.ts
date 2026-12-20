/**
 * Gửi thông báo tin mới cho KHÁCH (worker gọi khi nhận `connect.message.sent`). Tách khỏi entry chính để API không nạp `web-push` / `firebase-admin`.
 * Thứ tự kênh (theo từng khách, tôn trọng tuỳ chọn khách đã tắt): ứng dụng (FCM) và trình duyệt (Web Push) cùng lúc; nếu KHÔNG kênh nào gửi được và khách đã xác minh số
 * thì báo qua Zalo (giao diện `CustomerZaloNotifier`, chỉ chạy khi OA đã cấu hình). Không email, không SMS. Gói thông báo chỉ mang tên doanh nghiệp, tên người gửi và
 * đoạn trích; kèm `tenantCode` + `conversationId` để bấm vào mở đúng hội thoại.
 */
import { randomUUID } from 'node:crypto';
import { chatExternalNoticeTag, isAllowedPushEndpoint } from '@enterprise-platform/contracts-chat';
import type { ConnectMessageSentPayload, ConnectNoticePayload } from '@enterprise-platform/contracts-connect';
import type { Pool } from 'pg';
import { ConnectPlatformStore } from './lib/connect-platform-store.js';
import { ConnectSecrets } from './lib/connect-secrets.js';
import { ZaloOaClient } from './lib/zalo-oa-client.js';
import { ZaloOaService } from './lib/zalo-oa.service.js';
import { resolveVapid, type ChatPushDispatcher, type FcmMulticastSender, type FcmPushDispatcher, type PushSender, type VapidConfig } from '@enterprise-platform/platform-chat/push';

export interface ConnectPushDb {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

/** Kênh Zalo báo "Bạn có tin nhắn mới" (không kèm nội dung). Trả true khi đã gửi. */
export interface CustomerZaloNotifier {
  notifyNewMessage(input: { tenantId: string; phone: string; businessName: string }): Promise<boolean>;
}

export interface ConnectPushTenant {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface ConnectPushOutcome {
  readonly webpush: number;
  readonly fcm: number;
  readonly zalo: number;
  readonly skipped: number;
}

const TTL_SECONDS = 24 * 60 * 60;
const MAX_BODY = 160;

/** Gói Web Push của khách (service worker của cổng khách đọc `type`, `url`, `tag`). */
export interface ConnectWebPushMessage {
  readonly type: 'connect.message';
  readonly tag: string;
  readonly title: string;
  readonly body: string;
  readonly tenantCode: string;
  readonly conversationId: string;
  readonly url: string;
  readonly icon: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []);

export function parseConnectMessage(raw: unknown): ConnectMessageSentPayload | null {
  const p = (typeof raw === 'object' && raw !== null ? raw : null) as Record<string, unknown> | null;
  if (!p || !text(p.conversationId) || !text(p.messageId)) return null;
  return {
    conversationId: text(p.conversationId), messageId: text(p.messageId), conversationKind: p.conversationKind === 'group' ? 'group' : 'direct', conversationTitle: text(p.conversationTitle) || null,
    senderType: p.senderType === 'customer' ? 'customer' : p.senderType === 'system' ? 'system' : 'staff', senderId: text(p.senderId) || null, senderName: text(p.senderName) || 'Nhân viên',
    excerpt: text(p.excerpt), hasAttachments: p.hasAttachments === true, customerRecipientIds: list(p.customerRecipientIds), mentionedIds: list(p.mentionedIds), staffRecipientIds: list(p.staffRecipientIds),
    recipientPermissions: list(p.recipientPermissions), deepLink: text(p.deepLink), ...(p.messageKind === 'call' ? { messageKind: 'call' as const } : {}),
  };
}

export function parseConnectNotice(raw: unknown): ConnectNoticePayload | null {
  const p = (typeof raw === 'object' && raw !== null ? raw : null) as Record<string, unknown> | null;
  if (!p || !text(p.conversationId) || !text(p.text)) return null;
  return { conversationId: text(p.conversationId), kind: p.kind === 'poll' ? 'poll' : 'added', actorName: text(p.actorName) || 'Nhân viên', groupTitle: text(p.groupTitle) || null, text: text(p.text).slice(0, 200), customerRecipientIds: list(p.customerRecipientIds) };
}

/** Thẻ thay thế thông báo cùng hội thoại (tin mới thay tin cũ, đã đọc thì gỡ đúng thông báo đó); gồm mã doanh nghiệp để khách nhiều doanh nghiệp không lẫn. */
export function connectNoticeTag(tenantCode: string, conversationId: string): string {
  return `connect:${tenantCode}:${conversationId}`;
}

/** Đường mở khi bấm thông báo trên web: đúng doanh nghiệp và đúng hội thoại. */
export const connectChatPath = (tenantCode: string, conversationId: string): string => `/${tenantCode}/chat/${conversationId}`;

export interface ConnectPushContent {
  readonly title: string;
  readonly body: string;
}

/**
 * Chữ thông báo: tiêu đề là tên doanh nghiệp (thương hiệu của công ty), nội dung có tên người gửi và đoạn xem trước rút gọn. Tắt xem trước (công ty hoặc khách) thì chỉ "Bạn có
 * tin nhắn mới từ <người gửi>". Nhiều tin chưa đọc cùng hội thoại: thêm "(N tin mới)" (thẻ cùng hội thoại nên thông báo mới thay thông báo cũ, không chồng).
 */
export function connectPushText(payload: ConnectMessageSentPayload, tenant: ConnectPushTenant, options: { preview?: boolean; unread?: number; mentioned?: boolean } = {}): ConnectPushContent {
  const preview = options.preview !== false;
  const group = payload.conversationKind === 'group' ? ` (${payload.conversationTitle ?? 'nhóm'})` : '';
  const what = payload.excerpt.trim() || (payload.hasAttachments ? 'Đã gửi tệp đính kèm' : 'Tin nhắn mới');
  const lead = options.mentioned ? `${payload.senderName}${group} đã nhắc bạn` : payload.senderName + group;
  const base = preview ? `${lead}: ${what}` : options.mentioned ? `${lead}` : `Bạn có tin nhắn mới từ ${payload.senderName}${group}`;
  const more = (options.unread ?? 0) > 1 ? ` (${options.unread} tin mới)` : '';
  return { title: tenant.name, body: `${base}`.slice(0, MAX_BODY - more.length) + more };
}

export function connectNoticeText(payload: ConnectNoticePayload, tenant: ConnectPushTenant, preview = true): ConnectPushContent {
  return { title: tenant.name, body: preview ? payload.text.slice(0, MAX_BODY) : 'Bạn có thông báo mới' };
}

/** Lỗi tạm thời (mạng, 5xx, 429): bộ nhận hàng đợi thử lại theo lịch lùi dần; kênh đã gửi xong không bị gửi lại nhờ nhật ký `push_deliveries`. */
export class ConnectPushTransientError extends Error {
  constructor(readonly failures: number) {
    super(`Gửi thông báo cho khách lỗi tạm thời (${failures} kênh)`);
    this.name = 'ConnectPushTransientError';
  }
}

export interface ConnectPushEvent {
  readonly id: string;
  readonly type: string;
  readonly payload: unknown;
}

interface DeviceRow {
  readonly id: string;
  readonly account_id: string;
  readonly kind: 'webpush' | 'fcm';
  readonly token: string;
  readonly keys: { p256dh?: string; auth?: string } | null;
}

interface AccountRow {
  readonly id: string;
  readonly notify_prefs: Record<string, unknown> | null;
  readonly phone: string | null;
  readonly phone_verified: boolean;
  readonly viewing: boolean;
  readonly unread: number;
}

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === 'number' ? status : undefined;
};
const FCM_DEAD = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument']);
const FCM_TRANSIENT = new Set(['messaging/internal-error', 'messaging/server-unavailable', 'messaging/unavailable', 'messaging/quota-exceeded', 'messaging/message-rate-exceeded']);
/** Hội thoại đang mở trong chừng này giây (nhịp từ cổng/ứng dụng) thì không đẩy. */
const VIEWING_WINDOW_SECONDS = 30;

export class ConnectPushDispatcher {
  constructor(
    private readonly web: PushSender | null,
    private readonly fcm: FcmMulticastSender | null,
    private readonly zalo: CustomerZaloNotifier | null = null,
    private readonly vapidOf: (db: ConnectPushDb) => Promise<VapidConfig> = (db) => resolveVapid(db as never),
  ) {}

  /**
   * Gửi thông báo cho khách của MỘT tenant (`db` là DB của đúng tenant nên thiết bị của tenant khác không bao giờ được chạm). Thứ tự kênh: ứng dụng (FCM) và trình duyệt
   * (Web Push) cùng lúc, Zalo chỉ khi không kênh đẩy nào gửi được. Bỏ qua khách chưa vào, đã tắt kênh, tắt tiếng hội thoại, đang xem hội thoại. Mỗi (sự kiện, khách, kênh) gửi tối đa một lần.
   * Lỗi tạm thời ở bất kỳ kênh nào: các kênh khác vẫn được gửi, rồi ném `ConnectPushTransientError` để hàng đợi thử lại (chỉ kênh còn thiếu được gửi).
   */
  async handle(db: ConnectPushDb, tenant: ConnectPushTenant, event: ConnectPushEvent): Promise<ConnectPushOutcome> {
    const none: ConnectPushOutcome = { webpush: 0, fcm: 0, zalo: 0, skipped: 0 };
    const isNotice = event.type === 'connect.notice';
    const message = isNotice ? null : parseConnectMessage(event.payload);
    const notice = isNotice ? parseConnectNotice(event.payload) : null;
    const conversationId = message?.conversationId ?? notice?.conversationId;
    if (!conversationId || (!message && !notice)) return none;
    // Tin hệ thống không đẩy (các việc đáng báo như thêm vào nhóm đi bằng `connect.notice`).
    if (message && message.senderType === 'system') return none;
    const recipients = [...new Set((message ?? (notice as ConnectNoticePayload)).customerRecipientIds)].filter((id) => !message || id !== message.senderId);
    if (recipients.length === 0) return none;
    if (message) {
      // Tin đã thu hồi trong lúc chờ thì không đẩy nội dung.
      const alive = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.messages WHERE id = $1::uuid AND deleted_at IS NULL`, [message.messageId]);
      if (!alive.rows[0]?.n) return none;
    }
    const settings = (await db.query<{ customer_push_preview: boolean; zalo_notice_daily_max: number }>(`SELECT customer_push_preview, zalo_notice_daily_max FROM connect_schema.settings WHERE id = 1`)).rows[0] ?? { customer_push_preview: true, zalo_notice_daily_max: 200 };
    const accounts = await db.query<AccountRow>(
      `SELECT a.id, a.notify_prefs, ip.subject AS phone, (ip.verified_at IS NOT NULL) AS phone_verified,
              (a.viewing_conversation_id = $2::uuid AND a.viewing_at > now() - ($3 || ' seconds')::interval) AS viewing,
              (SELECT count(*)::int FROM connect_schema.messages m
                LEFT JOIN connect_schema.reads r ON r.conversation_id = m.conversation_id AND r.participant_type = 'customer' AND r.participant_id = a.id
                WHERE m.conversation_id = $2::uuid AND m.deleted_at IS NULL AND m.kind = 'text' AND NOT (m.sender_type = 'customer' AND m.sender_id = a.id) AND m.seq > coalesce(r.last_read_seq, 0)) AS unread
         FROM connect_schema.customer_accounts a
         LEFT JOIN connect_schema.customer_identities ip ON ip.account_id = a.id AND ip.provider = 'phone'
         LEFT JOIN connect_schema.conversation_prefs cp ON cp.conversation_id = $2::uuid AND cp.participant_type = 'customer' AND cp.participant_id = a.id
        WHERE a.id = ANY($1::uuid[]) AND a.status = 'active' AND a.joined_at IS NOT NULL AND coalesce(cp.muted, false) = false`,
      [recipients, conversationId, String(VIEWING_WINDOW_SECONDS)],
    );
    // Chỉ khách thật sự là thành viên hội thoại (phòng dữ liệu lệch): không báo cho người đã rời nhóm.
    const members = new Set((await db.query<{ participant_id: string }>(`SELECT participant_id FROM connect_schema.participants WHERE conversation_id = $1::uuid AND participant_type = 'customer' AND left_at IS NULL`, [conversationId])).rows.map((r) => r.participant_id));
    const targets = accounts.rows.filter((a) => members.has(a.id));
    if (targets.length === 0) return none;
    const done = await db.query<{ account_id: string; channel: 'fcm' | 'webpush' | 'zalo' }>(`SELECT account_id, channel FROM connect_schema.push_deliveries WHERE event_id = $1::uuid`, [event.id]);
    const delivered = new Set(done.rows.map((r) => `${r.account_id}:${r.channel}`));
    const devices = await db.query<DeviceRow>(
      `SELECT id, account_id, kind, token, keys FROM connect_schema.customer_devices WHERE account_id = ANY($1::uuid[]) AND disabled_at IS NULL`,
      [targets.map((a) => a.id)],
    );
    const tag = connectNoticeTag(tenant.code, conversationId);
    const url = connectChatPath(tenant.code, conversationId);
    const out = { webpush: 0, fcm: 0, zalo: 0, skipped: 0 };
    const dead: string[] = [];
    let transient = 0;
    const vapid = this.web && devices.rows.some((d) => d.kind === 'webpush') ? await this.vapidOf(db) : null;
    const record = (accountId: string, channel: 'fcm' | 'webpush' | 'zalo') => db.query(`INSERT INTO connect_schema.push_deliveries (event_id, account_id, channel) VALUES ($1::uuid, $2::uuid, $3) ON CONFLICT DO NOTHING`, [event.id, accountId, channel]);

    for (const account of targets) {
      if (account.viewing) {
        out.skipped += 1;
        continue;
      }
      const prefs = account.notify_prefs ?? {};
      const preview = settings.customer_push_preview && prefs.preview !== false;
      const mentioned = Boolean(message?.mentionedIds?.includes(account.id));
      const content = message ? connectPushText(message, tenant, { preview, unread: account.unread, mentioned }) : connectNoticeText(notice as ConnectNoticePayload, tenant, preview);
      const type = message ? 'connect.message' : 'connect.notice';
      const webMessage: ConnectWebPushMessage = { type: 'connect.message', tag, title: content.title, body: content.body, tenantCode: tenant.code, conversationId, url, icon: '/brand-icon-192.png' };
      const mine = devices.rows.filter((d) => d.account_id === account.id);
      const webDevices = prefs.browser === false ? [] : mine.filter((d) => d.kind === 'webpush');
      const appDevices = prefs.app === false ? [] : mine.filter((d) => d.kind === 'fcm');
      let pushed = delivered.has(`${account.id}:fcm`) || delivered.has(`${account.id}:webpush`);

      if (this.web && vapid && webDevices.length > 0 && !delivered.has(`${account.id}:webpush`)) {
        let sent = 0;
        for (const device of webDevices) {
          if (!isAllowedPushEndpoint(device.token) || !device.keys?.p256dh || !device.keys?.auth) {
            dead.push(device.id);
            continue;
          }
          try {
            await this.web.send({ endpoint: device.token, keys: { p256dh: device.keys.p256dh, auth: device.keys.auth } }, JSON.stringify(webMessage), { ttlSeconds: TTL_SECONDS, topic: tag.slice(-32).replace(/[^A-Za-z0-9_-]/g, '-'), vapid });
            sent += 1;
          } catch (error) {
            const status = statusOf(error);
            if (status === 404 || status === 410) dead.push(device.id);
            else if (status === undefined || status === 429 || status >= 500) transient += 1;
          }
        }
        if (sent > 0) {
          out.webpush += sent;
          pushed = true;
          await record(account.id, 'webpush');
        }
      }
      if (this.fcm && appDevices.length > 0 && !delivered.has(`${account.id}:fcm`)) {
        let results: Awaited<ReturnType<FcmMulticastSender['sendEachForMulticast']>> = [];
        try {
          results = await this.fcm.sendEachForMulticast(appDevices.map((d) => d.token), {
            notification: { title: content.title, body: content.body },
            data: { type, module: 'connect', tenantCode: tenant.code, conversationId, targetId: conversationId, deepLink: url, ...(account.unread > 0 ? { unread: String(account.unread) } : {}) },
            tag,
          });
        } catch {
          transient += 1;
        }
        let sent = 0;
        results.forEach((result, index) => {
          if (result.success) sent += 1;
          else if (result.errorCode && FCM_DEAD.has(result.errorCode)) dead.push(appDevices[index].id);
          else if (!result.errorCode || FCM_TRANSIENT.has(result.errorCode)) transient += 1;
        });
        if (sent > 0) {
          out.fcm += sent;
          pushed = true;
          await record(account.id, 'fcm');
        }
      }
      if (pushed) continue;
      if (!this.zalo || prefs.zalo === false || !account.phone || !account.phone_verified || delivered.has(`${account.id}:zalo`)) {
        out.skipped += 1;
        continue;
      }
      // Zalo là kênh cuối: hạn mức theo ngày của công ty và tối đa một tin mỗi 30 phút cho mỗi khách (chiếm chỗ trước khi gửi để hai worker không gửi trùng).
      const used = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.push_deliveries WHERE channel = 'zalo' AND sent_at > date_trunc('day', now())`)).rows[0]?.n ?? 0;
      if (used >= settings.zalo_notice_daily_max) {
        out.skipped += 1;
        continue;
      }
      const claimed = await db.query(
        `UPDATE connect_schema.customer_accounts SET zalo_notified_at = now() WHERE id = $1::uuid AND (zalo_notified_at IS NULL OR zalo_notified_at < now() - interval '30 minutes') RETURNING id`,
        [account.id],
      );
      if (!claimed.rowCount) {
        out.skipped += 1;
        continue;
      }
      try {
        if (await this.zalo.notifyNewMessage({ tenantId: tenant.id, phone: account.phone, businessName: tenant.name })) {
          out.zalo += 1;
          await record(account.id, 'zalo');
        } else {
          out.skipped += 1;
          await db.query(`UPDATE connect_schema.customer_accounts SET zalo_notified_at = NULL WHERE id = $1::uuid`, [account.id]);
        }
      } catch {
        out.skipped += 1;
        await db.query(`UPDATE connect_schema.customer_accounts SET zalo_notified_at = NULL WHERE id = $1::uuid`, [account.id]).catch(() => undefined);
      }
    }
    if (dead.length > 0) await db.query(`UPDATE connect_schema.customer_devices SET disabled_at = now() WHERE id = ANY($1::uuid[])`, [dead]);
    if (transient > 0) throw new ConnectPushTransientError(transient);
    return out;
  }

  /**
   * Khách đã ĐỌC một hội thoại (ở thiết bị nào cũng được): gửi gói im lặng gỡ thông báo cùng thẻ trên các thiết bị ứng dụng của khách. Web Push không gửi gói im lặng được
   * (trình duyệt đòi hiện thông báo); cổng khách tự đóng thông báo cùng thẻ khi mở hội thoại. Cố gắng tốt nhất, không ném lỗi.
   */
  async handleRead(db: ConnectPushDb, tenant: ConnectPushTenant, raw: unknown): Promise<number> {
    const p = (typeof raw === 'object' && raw !== null ? raw : null) as Record<string, unknown> | null;
    if (!this.fcm?.sendReadEachForMulticast || !p || p.change !== 'read' || p.actorType !== 'customer' || !text(p.actorId) || !text(p.conversationId)) return 0;
    const devices = await db.query<DeviceRow>(`SELECT id, account_id, kind, token, keys FROM connect_schema.customer_devices WHERE account_id = $1::uuid AND kind = 'fcm' AND disabled_at IS NULL`, [text(p.actorId)]);
    if (devices.rows.length === 0) return 0;
    try {
      await this.fcm.sendReadEachForMulticast(devices.rows.map((d) => d.token), { read: true, conversationId: text(p.conversationId), tag: connectNoticeTag(tenant.code, text(p.conversationId)) });
    } catch {
      return 0;
    }
    return devices.rows.length;
  }
}

/* ------------------------- Thông báo đẩy cho NHÂN VIÊN ------------------------- */

/** `data.type` của gói FCM báo nhân viên tin khách nhắn / khách gọi nhỡ. Ứng dụng di động mở tab "Khách hàng" đúng hội thoại với mọi gói `connect.inbox.*`. */
export const CONNECT_STAFF_PUSH_MESSAGE_TYPE = 'connect.inbox.message';
export const CONNECT_STAFF_PUSH_MISSED_CALL_TYPE = 'connect.inbox.call-missed';
/** Nguồn hội thoại ngoài của khung chat (cùng khoá `connect` với `CONNECT_CHAT_LIST_SOURCE` trên web): thẻ thông báo chung giữa máy chủ và trang. */
const CONNECT_CHAT_SOURCE_KEY = 'connect';

/** Kênh đẩy của hạ tầng chat nội bộ (platform-chat) mà tin khách đi nhờ: FCM điện thoại và Web Push trình duyệt (cùng đăng ký thiết bị với chat nội bộ). */
export interface ConnectStaffPushChannels {
  readonly fcm?: Pick<FcmPushDispatcher, 'sendToUsers'> | null;
  readonly web?: Pick<ChatPushDispatcher, 'sendToUsers'> | null;
}

export interface ConnectStaffPushOutcome {
  readonly recipients: number;
  readonly fcm: number;
  readonly webpush: number;
}

/** Người dùng đang hoạt động giữ quyền `$1` (hoặc quản trị tenant): cùng cách tính với danh bạ người nhận của module Thông báo (chuông cũ). */
const ACTIVE_HOLDERS_SQL = `SELECT DISTINCT users.id::text AS id
   FROM core_schema.users users
  WHERE users.status = 'active' AND users.is_active = true
    AND (
      EXISTS (
        SELECT 1 FROM core_schema.user_roles user_roles
          JOIN core_schema.roles roles ON roles.id = user_roles.role_id
          LEFT JOIN core_schema.role_permissions role_permissions ON role_permissions.role_id = roles.id
          LEFT JOIN core_schema.permission_actions permission_actions ON permission_actions.permission_id = role_permissions.permission_id
         WHERE user_roles.user_id = users.id AND (roles.key = 'tenant-admin' OR permission_actions.action_key = $1)
      )
      OR EXISTS (SELECT 1 FROM core_schema.user_permission_grants grants WHERE grants.user_id = users.id AND grants.action_key = $1)
    )`;

/** Đường mở trên web của hội thoại khách phía nhân viên (cùng đích với bảng dịch `/connect/<id>` của trung tâm thông báo). */
export const connectStaffWebLink = (conversationId: string): string => `/customers?conversation=${encodeURIComponent(conversationId)}`;

/**
 * Chữ thông báo nhân viên nhận khi khách nhắn (giống chat nội bộ: tiêu đề là người gửi, nội dung là tin): "<khách> · Khách hàng" / "<khách> · <tên nhóm>";
 * thẻ cuộc gọi nhỡ: "Cuộc gọi nhỡ từ <khách>".
 */
export function connectStaffPushText(payload: ConnectMessageSentPayload): ConnectPushContent {
  const name = payload.senderName.trim() || 'Khách';
  if (payload.messageKind === 'call') return { title: `Cuộc gọi nhỡ từ ${name}`, body: (payload.excerpt.trim() || 'Khách đã gọi nhưng chưa ai nghe máy.').slice(0, MAX_BODY) };
  const what = payload.excerpt.trim() || (payload.hasAttachments ? 'Đã gửi tệp đính kèm' : 'Tin nhắn mới');
  const where = payload.conversationKind === 'group' ? payload.conversationTitle?.trim() || 'Nhóm khách' : 'Khách hàng';
  return { title: `${name} · ${where}`, body: what.slice(0, MAX_BODY) };
}

/**
 * Nhân viên nhận thông báo đẩy khi KHÁCH nhắn (cùng người nhận với chuông cũ): nhân viên do bên phát tính sẵn (`staffRecipientIds`: phụ trách, thành viên nhóm,
 * được giao đích danh; thẻ cuộc gọi nhỡ: những người đã đổ chuông) và người giữ các quyền trong `recipientPermissions` (Hộp thư chung khi chưa ai phụ trách). Bỏ người
 * gửi và người đã tắt thông báo hội thoại này (trừ khi được @nhắc tên). Tin của nhân viên hay tin hệ thống: không ai.
 */
export async function connectStaffPushRecipients(db: ConnectPushDb, payload: ConnectMessageSentPayload): Promise<string[]> {
  if (payload.senderType !== 'customer') return [];
  const holders = await Promise.all([...new Set(payload.recipientPermissions)].map(async (permission) => (await db.query<{ id: string }>(ACTIVE_HOLDERS_SQL, [permission])).rows.map((r) => r.id)));
  const sender = payload.senderId?.toLowerCase();
  const candidates = [...new Set([...payload.staffRecipientIds, ...holders.flat()].map((id) => id.toLowerCase()))].filter((id) => id !== sender);
  if (candidates.length === 0) return [];
  const muted = new Set(
    (
      await db.query<{ participant_id: string }>(
        `SELECT participant_id::text AS participant_id FROM connect_schema.conversation_prefs
          WHERE conversation_id = $1::uuid AND participant_type = 'staff' AND participant_id = ANY($2::uuid[])
            AND coalesce(muted, false) AND (muted_until IS NULL OR muted_until > now())`,
        [payload.conversationId, candidates],
      )
    ).rows.map((r) => r.participant_id.toLowerCase()),
  );
  const mentioned = new Set((payload.mentionedIds ?? []).map((id) => id.toLowerCase()));
  return candidates.filter((id) => !muted.has(id) || mentioned.has(id));
}

/**
 * Báo NHÂN VIÊN khi khách nhắn hoặc khách gọi nhỡ (worker gọi khi nhận `connect.message.sent` trên hàng đợi đẩy của chat nội bộ). Tin khách KHÔNG tạo chuông
 * (như chat nội bộ), nên điện thoại (FCM) và trình duyệt (Web Push) được báo thẳng ở đây, dùng lại đăng ký thiết bị và đường gửi của chat nội bộ; trang web đang
 * mở tự báo bằng toast/thông báo Windows khi số chưa đọc của hội thoại khách tăng. Gói FCM: `type` `connect.inbox.*`, `conversationId`, `deepLink` `/connect/<id>`
 * → ứng dụng mở tab "Khách hàng" đúng hội thoại. Cố gắng tốt nhất: không ném lỗi (hàng đợi không gửi lại cho người đã nhận).
 */
export class ConnectStaffPushDispatcher {
  constructor(private readonly channels: ConnectStaffPushChannels) {}

  async handle(db: ConnectPushDb, raw: unknown): Promise<ConnectStaffPushOutcome> {
    const none: ConnectStaffPushOutcome = { recipients: 0, fcm: 0, webpush: 0 };
    const message = parseConnectMessage(raw);
    if (!message || message.senderType !== 'customer' || (!this.channels.fcm && !this.channels.web)) return none;
    try {
      // Tenant chưa bật Connect (chưa có bảng) thì không có gì để báo.
      const ready = await db.query<{ relation: string | null }>(`SELECT to_regclass('connect_schema.conversation_prefs')::text AS relation`);
      if (!ready.rows[0]?.relation) return none;
      // Tin đã thu hồi trong lúc chờ thì không đẩy nội dung.
      const alive = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.messages WHERE id = $1::uuid AND deleted_at IS NULL`, [message.messageId]);
      if (!alive.rows[0]?.n) return none;
      const recipients = await connectStaffPushRecipients(db, message);
      if (recipients.length === 0) return none;
      const content = connectStaffPushText(message);
      const tag = chatExternalNoticeTag(CONNECT_CHAT_SOURCE_KEY, message.conversationId);
      const webLink = connectStaffWebLink(message.conversationId);
      const [fcm, web] = await Promise.all([
        this.channels.fcm?.sendToUsers(db as never, recipients, {
          notification: content,
          data: {
            type: message.messageKind === 'call' ? CONNECT_STAFF_PUSH_MISSED_CALL_TYPE : CONNECT_STAFF_PUSH_MESSAGE_TYPE,
            module: 'connect',
            conversationId: message.conversationId,
            targetId: message.conversationId,
            messageId: message.messageId,
            deepLink: `/connect/${message.conversationId}`,
            webLink,
            tag,
          },
          tag,
        }),
        this.channels.web?.sendToUsers(db as never, recipients, message.conversationId, {
          type: 'chat.message',
          tag,
          title: content.title,
          body: content.body,
          conversationId: message.conversationId,
          external: true,
          url: webLink,
          icon: '/brand-icon-192.png',
        }),
      ]);
      return { recipients: recipients.length, fcm: fcm?.sent ?? 0, webpush: web?.sent ?? 0 };
    } catch {
      return none;
    }
  }
}

/**
 * Bản cài thật của kênh Zalo "Bạn có tin nhắn mới" cho worker: dùng Zalo OA CHUNG (cấu hình ở Super admin, DB nền tảng) và mẫu ZNS "thông báo tin mới".
 * Trả null khi chưa đặt CONNECT_SECRET_KEY; còn khi OA hay mẫu chưa cấu hình thì mỗi lần gọi trả false (bỏ qua êm). CHƯA kiểm với Zalo thật.
 */
export function createZaloCustomerNotifier(platformPool: Pick<Pool, 'query'>, env: NodeJS.ProcessEnv = process.env): CustomerZaloNotifier | null {
  const secrets = ConnectSecrets.fromEnv(env);
  if (!secrets) return null;
  const service = new ZaloOaService(new ConnectPlatformStore(platformPool as Pool), secrets, new ZaloOaClient());
  return {
    async notifyNewMessage(input) {
      if (!(await service.noticeReady('notify'))) return false;
      await service.sendNewMessageNotice({ phoneE164: input.phone, businessName: input.businessName, trackingId: randomUUID() });
      return true;
    },
  };
}

// Gọi thoại/video giữa khách và nhân viên (worker): đổ chuông thiết bị khách và ghi thẻ cuộc gọi vào hội thoại Connect.
export * from './lib/connect-call-push.js';
export * from './lib/connect-call-message.js';
export { CONNECT_CALL_ENDED_EVENT, CONNECT_CALL_PUSH_CANCELLED_EVENT, CONNECT_CALL_PUSH_INCOMING_EVENT } from '@enterprise-platform/contracts-realtime';
