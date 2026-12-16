/**
 * Gửi thông báo tin mới cho KHÁCH (worker gọi khi nhận `connect.message.sent`). Tách khỏi entry chính để API không nạp `web-push` / `firebase-admin`.
 * Thứ tự kênh (theo từng khách, tôn trọng tuỳ chọn khách đã tắt): ứng dụng (FCM) và trình duyệt (Web Push) cùng lúc; nếu KHÔNG kênh nào gửi được và khách đã xác minh số
 * thì báo qua Zalo (giao diện `CustomerZaloNotifier`, chỉ chạy khi OA đã cấu hình). Không email, không SMS. Gói thông báo chỉ mang tên doanh nghiệp, tên người gửi và
 * đoạn trích; kèm `tenantCode` + `conversationId` để bấm vào mở đúng hội thoại.
 */
import { randomUUID } from 'node:crypto';
import { isAllowedPushEndpoint } from '@enterprise-platform/contracts-chat';
import type { ConnectMessageSentPayload } from '@enterprise-platform/contracts-connect';
import type { Pool } from 'pg';
import { ConnectPlatformStore } from './lib/connect-platform-store.js';
import { ConnectSecrets } from './lib/connect-secrets.js';
import { ZaloOaClient } from './lib/zalo-oa-client.js';
import { ZaloOaService } from './lib/zalo-oa.service.js';
import { resolveVapid, type FcmMulticastSender, type PushSender, type VapidConfig } from '@enterprise-platform/platform-chat/push';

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
    excerpt: text(p.excerpt), hasAttachments: p.hasAttachments === true, customerRecipientIds: list(p.customerRecipientIds), staffRecipientIds: list(p.staffRecipientIds),
    recipientPermissions: list(p.recipientPermissions), deepLink: text(p.deepLink),
  };
}

export function connectNoticeTag(tenantCode: string, conversationId: string): string {
  return `connect:${tenantCode}:${conversationId}`;
}

export function connectPushText(payload: ConnectMessageSentPayload, tenant: ConnectPushTenant): { title: string; body: string } {
  const what = payload.excerpt.trim() || (payload.hasAttachments ? 'Đã gửi tệp đính kèm' : 'Tin nhắn mới');
  const lead = payload.conversationKind === 'group' ? `${payload.senderName} (${payload.conversationTitle ?? 'nhóm'}): ` : `${payload.senderName}: `;
  return { title: tenant.name, body: `${lead}${what}`.slice(0, MAX_BODY) };
}

interface DeviceRow {
  readonly id: string;
  readonly account_id: string;
  readonly kind: 'webpush' | 'fcm';
  readonly token: string;
  readonly keys: { p256dh?: string; auth?: string } | null;
}

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === 'number' ? status : undefined;
};

export class ConnectPushDispatcher {
  constructor(
    private readonly web: PushSender | null,
    private readonly fcm: FcmMulticastSender | null,
    private readonly zalo: CustomerZaloNotifier | null = null,
    private readonly vapidOf: (db: ConnectPushDb) => Promise<VapidConfig> = (db) => resolveVapid(db as never),
  ) {}

  async handle(db: ConnectPushDb, tenant: ConnectPushTenant, raw: unknown): Promise<ConnectPushOutcome> {
    const none: ConnectPushOutcome = { webpush: 0, fcm: 0, zalo: 0, skipped: 0 };
    const payload = parseConnectMessage(raw);
    if (!payload || payload.customerRecipientIds.length === 0) return none;
    const recipients = [...new Set(payload.customerRecipientIds)].filter((id) => id !== payload.senderId);
    if (recipients.length === 0) return none;
    // Tin đã thu hồi trong lúc chờ thì không đẩy nội dung.
    const alive = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.messages WHERE id = $1::uuid AND deleted_at IS NULL`, [payload.messageId]);
    if (!alive.rows[0]?.n) return none;
    // Chỉ khách còn hoạt động, đã vào (không phải "chờ tham gia"), chưa tắt tiếng hội thoại này.
    const accounts = await db.query<{ id: string; notify_prefs: Record<string, unknown> | null; phone: string | null; phone_verified: boolean }>(
      `SELECT a.id, a.notify_prefs, ip.subject AS phone, (ip.verified_at IS NOT NULL) AS phone_verified
         FROM connect_schema.customer_accounts a
         LEFT JOIN connect_schema.customer_identities ip ON ip.account_id = a.id AND ip.provider = 'phone'
         LEFT JOIN connect_schema.conversation_prefs cp ON cp.conversation_id = $2::uuid AND cp.participant_type = 'customer' AND cp.participant_id = a.id
        WHERE a.id = ANY($1::uuid[]) AND a.status = 'active' AND a.joined_at IS NOT NULL AND coalesce(cp.muted, false) = false`,
      [recipients, payload.conversationId],
    );
    if (accounts.rows.length === 0) return none;
    const devices = await db.query<DeviceRow>(
      `SELECT id, account_id, kind, token, keys FROM connect_schema.customer_devices WHERE account_id = ANY($1::uuid[]) AND disabled_at IS NULL`,
      [accounts.rows.map((a) => a.id)],
    );
    const message = connectPushText(payload, tenant);
    const tag = connectNoticeTag(tenant.code, payload.conversationId);
    const url = `/${tenant.code}?c=${payload.conversationId}`;
    const webMessage: ConnectWebPushMessage = { type: 'connect.message', tag, title: message.title, body: message.body, tenantCode: tenant.code, conversationId: payload.conversationId, url, icon: '/brand-icon-192.png' };
    const out = { webpush: 0, fcm: 0, zalo: 0, skipped: 0 };
    const dead: string[] = [];
    const vapid = this.web && devices.rows.some((d) => d.kind === 'webpush') ? await this.vapidOf(db) : null;
    for (const account of accounts.rows) {
      const prefs = account.notify_prefs ?? {};
      let delivered = false;
      const mine = devices.rows.filter((d) => d.account_id === account.id);
      const web = prefs.browser === false ? [] : mine.filter((d) => d.kind === 'webpush');
      const app = prefs.app === false ? [] : mine.filter((d) => d.kind === 'fcm');
      if (this.web && vapid) {
        for (const device of web) {
          if (!isAllowedPushEndpoint(device.token) || !device.keys?.p256dh || !device.keys?.auth) {
            dead.push(device.id);
            continue;
          }
          try {
            await this.web.send({ endpoint: device.token, keys: { p256dh: device.keys.p256dh, auth: device.keys.auth } }, JSON.stringify(webMessage), { ttlSeconds: TTL_SECONDS, topic: tag.slice(-32).replace(/[^A-Za-z0-9_-]/g, '-'), vapid });
            out.webpush += 1;
            delivered = true;
          } catch (error) {
            const status = statusOf(error);
            if (status === 404 || status === 410) dead.push(device.id);
          }
        }
      }
      if (this.fcm && app.length > 0) {
        const results = await this.fcm.sendEachForMulticast(app.map((d) => d.token), {
          notification: { title: message.title, body: message.body },
          data: { type: 'connect.message', module: 'connect', tenantCode: tenant.code, conversationId: payload.conversationId, targetId: payload.conversationId, deepLink: url },
          tag,
        });
        results.forEach((result, index) => {
          if (result.success) {
            out.fcm += 1;
            delivered = true;
          } else if (result.errorCode === 'messaging/registration-token-not-registered' || result.errorCode === 'messaging/invalid-registration-token') dead.push(app[index].id);
        });
      }
      if (!delivered) {
        if (this.zalo && prefs.zalo !== false && account.phone && account.phone_verified) {
          // Giới hạn tần suất: tối đa một tin Zalo mỗi 30 phút cho mỗi khách (chiếm chỗ trước khi gửi để hai worker không gửi trùng).
          const claimed = await db.query(
            `UPDATE connect_schema.customer_accounts SET zalo_notified_at = now() WHERE id = $1::uuid AND (zalo_notified_at IS NULL OR zalo_notified_at < now() - interval '30 minutes') RETURNING id`,
            [account.id],
          );
          if (!claimed.rowCount) out.skipped += 1;
          else {
            try {
              if (await this.zalo.notifyNewMessage({ tenantId: tenant.id, phone: account.phone, businessName: tenant.name })) out.zalo += 1;
              else {
                out.skipped += 1;
                await db.query(`UPDATE connect_schema.customer_accounts SET zalo_notified_at = NULL WHERE id = $1::uuid`, [account.id]);
              }
            } catch {
              out.skipped += 1;
              await db.query(`UPDATE connect_schema.customer_accounts SET zalo_notified_at = NULL WHERE id = $1::uuid`, [account.id]).catch(() => undefined);
            }
          }
        } else out.skipped += 1;
      }
    }
    if (dead.length > 0) await db.query(`UPDATE connect_schema.customer_devices SET disabled_at = now() WHERE id = ANY($1::uuid[])`, [dead]);
    return out;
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
