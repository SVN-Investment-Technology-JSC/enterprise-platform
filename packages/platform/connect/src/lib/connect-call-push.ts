import { isAllowedPushEndpoint } from '@enterprise-platform/contracts-chat';
import {
  CALL_PUSH_CANCEL_REASONS,
  CONNECT_CALL_PUSH_DATA_CANCELLED,
  CONNECT_CALL_PUSH_DATA_INCOMING,
  CONNECT_CALL_WEB_PUSH_CANCEL_TYPE,
  CONNECT_CALL_WEB_PUSH_TYPE,
  connectCallNoticeTag,
  type CallPushCancelReason,
  type ConnectCallPushCancelledPayload,
  type ConnectCallPushIncomingPayload,
} from '@enterprise-platform/contracts-realtime';
import type { ApnsVoipSender, FcmCallMessagePayload, FcmMulticastSender, PushSender, VapidConfig } from '@enterprise-platform/platform-chat/push';
import { bridgeSessionSql } from './connect-store.js';
import { schemaFlags } from '@enterprise-platform/adapter-database';

/** Phần của `pg` dùng ở đây (pool DB của đúng tenant: thiết bị của tenant khác không bao giờ được chạm). */
export interface ConnectCallPushDb {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Còn dưới chừng này thì không đổ chuông (tới nơi đã hết giờ). */
const MIN_RING_MS = 1_500;
/** Gói huỷ chuông sống đủ lâu để đè lên gói đổ chuông còn kẹt ở máy offline. */
const CANCEL_TTL_MS = 60_000;
const FCM_DEAD = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument']);

const text = (value: unknown, max = 200): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const uuid = (value: unknown): string | null => (typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null);

export function parseConnectCallIncoming(raw: unknown): ConnectCallPushIncomingPayload | null {
  const p = (typeof raw === 'object' && raw !== null ? raw : null) as Record<string, unknown> | null;
  if (!p) return null;
  const callId = uuid(p['callId']);
  const conversationId = uuid(p['conversationId']);
  const customerId = uuid(p['customerId']);
  const media = p['media'] === 'audio' || p['media'] === 'video' ? p['media'] : null;
  const ringTimeoutMs = typeof p['ringTimeoutMs'] === 'number' && Number.isFinite(p['ringTimeoutMs']) ? Math.trunc(p['ringTimeoutMs']) : 0;
  const expiresAt = typeof p['expiresAt'] === 'string' && Number.isFinite(Date.parse(p['expiresAt'])) ? new Date(Date.parse(p['expiresAt'])).toISOString() : null;
  const tenantCode = text(p['tenantCode'], 64);
  if (!callId || !conversationId || !customerId || !media || ringTimeoutMs <= 0 || !expiresAt || !/^[a-z0-9-]{1,64}$/i.test(tenantCode)) return null;
  return {
    callId,
    conversationId,
    customerId,
    tenantCode,
    businessName: text(p['businessName'], 120) || 'Doanh nghiệp',
    media,
    fromName: text(p['fromName'], 80) || 'Nhân viên',
    ringTimeoutMs,
    expiresAt,
  };
}

export function parseConnectCallCancelled(raw: unknown): ConnectCallPushCancelledPayload | null {
  const p = (typeof raw === 'object' && raw !== null ? raw : null) as Record<string, unknown> | null;
  if (!p) return null;
  const callId = uuid(p['callId']);
  const customerId = uuid(p['customerId']);
  const reason = (CALL_PUSH_CANCEL_REASONS as readonly unknown[]).includes(p['reason']) ? (p['reason'] as CallPushCancelReason) : null;
  const tenantCode = text(p['tenantCode'], 64);
  if (!callId || !customerId || !reason) return null;
  return { callId, customerId, tenantCode, reason, ...(p['handledBy'] === 'self' ? { handledBy: 'self' as const } : {}) };
}

/** Thời gian chuông còn lại (ms) tại `nowMs`; quá ngắn thì 0 (bỏ, không đổ chuông muộn). */
export function connectCallRemainingMs(payload: Pick<ConnectCallPushIncomingPayload, 'ringTimeoutMs' | 'expiresAt'>, nowMs: number): number {
  const remaining = Math.min(payload.ringTimeoutMs, Date.parse(payload.expiresAt) - nowMs);
  return remaining >= MIN_RING_MS ? remaining : 0;
}

const callWord = (media: 'audio' | 'video') => (media === 'video' ? 'video' : 'thoại');
const chatPath = (tenantCode: string, conversationId: string) => `/${tenantCode}/chat/${conversationId}`;

/** Gói đổ chuông cho app khách (FCM data-only Android / alert iOS / VoIP). Mọi giá trị data là chuỗi. */
export function connectCallIncomingMessage(payload: ConnectCallPushIncomingPayload, remainingMs: number): FcmCallMessagePayload {
  const body = `${payload.fromName} đang gọi ${callWord(payload.media)}`;
  return {
    kind: 'incoming',
    callId: payload.callId,
    data: {
      type: CONNECT_CALL_PUSH_DATA_INCOMING,
      module: 'connect',
      callId: payload.callId,
      conversationId: payload.conversationId,
      tenantCode: payload.tenantCode,
      businessName: payload.businessName,
      media: payload.media,
      fromName: payload.fromName,
      ringTimeoutMs: String(remainingMs),
      expiresAt: payload.expiresAt,
      deepLink: chatPath(payload.tenantCode, payload.conversationId),
    },
    title: payload.businessName,
    body,
    ttlMs: remainingMs,
  };
}

export function connectCallCancelledMessage(payload: ConnectCallPushCancelledPayload): FcmCallMessagePayload {
  return {
    kind: 'cancelled',
    callId: payload.callId,
    data: { type: CONNECT_CALL_PUSH_DATA_CANCELLED, module: 'connect', callId: payload.callId, tenantCode: payload.tenantCode, reason: payload.reason, handledBy: payload.handledBy ?? '' },
    title: '',
    body: '',
    ttlMs: CANCEL_TTL_MS,
  };
}

/** Gói Web Push (service worker `connect-sw.js`) cho cuộc gọi đến của khách trên trình duyệt. */
export interface ConnectCallWebPush {
  readonly type: typeof CONNECT_CALL_WEB_PUSH_TYPE;
  readonly tag: string;
  readonly title: string;
  readonly body: string;
  readonly tenantCode: string;
  readonly conversationId: string;
  readonly callId: string;
  readonly media: 'audio' | 'video';
  readonly url: string;
  readonly icon: string;
  readonly expiresAt: string;
}

export function connectCallWebPush(payload: ConnectCallPushIncomingPayload): ConnectCallWebPush {
  return {
    type: CONNECT_CALL_WEB_PUSH_TYPE,
    tag: connectCallNoticeTag(payload.callId),
    title: payload.businessName,
    body: `${payload.fromName} đang gọi ${callWord(payload.media)}`,
    tenantCode: payload.tenantCode,
    conversationId: payload.conversationId,
    callId: payload.callId,
    media: payload.media,
    url: `${chatPath(payload.tenantCode, payload.conversationId)}?call=${payload.callId}`,
    icon: '/brand-icon-192.png',
    expiresAt: payload.expiresAt,
  };
}

interface DeviceRow {
  readonly id: string;
  readonly kind: 'webpush' | 'fcm';
  readonly platform: string;
  readonly token: string;
  readonly keys: { p256dh?: string; auth?: string } | null;
  readonly voip_token: string | null;
  readonly apns_sandbox: boolean | null;
  /** Thiết bị đăng ký qua CẦU NỐI tài khoản ERP (máy đang ở phiên nhân viên): KHÔNG BAO GIỜ gửi VoIP (iOS bắt hiện CallKit), chỉ FCM. */
  readonly bridge?: boolean | null;
}

export interface ConnectCallPushOutcome {
  readonly webpush: number;
  readonly fcm: number;
  readonly voip: number;
}

/**
 * Đổ chuông / tắt chuông cuộc gọi trên thiết bị của KHÁCH (worker, hàng đợi `connect.call.push.v1`). Cùng cách với cuộc gọi nội bộ: iPhone có token VoIP thì CHỈ
 * VoIP (không thêm alert); VoIP lỗi thì rơi về FCM; Android data-only ưu tiên cao, `ttl` = chuông còn lại. Huỷ chuông KHÔNG BAO GIỜ đi VoIP. Trình duyệt: Web Push.
 * Tôn trọng tuỳ chọn khách đã tắt (ứng dụng/trình duyệt). Cố gắng tốt nhất: không ném lỗi (chuông chỉ có nghĩa trong vài chục giây, thử lại là vô ích).
 */
export class ConnectCallPushDispatcher {
  constructor(
    private readonly web: PushSender | null,
    private readonly fcm: FcmMulticastSender | null,
    private readonly voip: ApnsVoipSender | null,
    private readonly vapidOf: (db: ConnectCallPushDb) => Promise<VapidConfig>,
    private readonly now: () => number = Date.now,
    private readonly logger: Pick<Console, 'warn'> = console,
  ) {}

  async handleIncoming(db: ConnectCallPushDb, raw: unknown): Promise<ConnectCallPushOutcome> {
    const none = { webpush: 0, fcm: 0, voip: 0 };
    const payload = parseConnectCallIncoming(raw);
    if (!payload || connectCallRemainingMs(payload, this.now()) <= 0) return none;
    const devices = await this.devicesOf(db, payload.customerId);
    if (devices.length === 0) return none;
    const out = { webpush: 0, fcm: 0, voip: 0 };
    const dead: string[] = [];
    const remaining = connectCallRemainingMs(payload, this.now());
    if (remaining <= 0) return none;
    const message = connectCallIncomingMessage(payload, remaining);

    const web = devices.filter((d) => d.kind === 'webpush');
    if (this.web && web.length > 0) {
      const vapid = await this.vapidOf(db).catch(() => null);
      if (vapid) {
        const body = JSON.stringify(connectCallWebPush(payload));
        for (const device of web) {
          if (!isAllowedPushEndpoint(device.token) || !device.keys?.p256dh || !device.keys?.auth) {
            dead.push(device.id);
            continue;
          }
          try {
            await this.web.send({ endpoint: device.token, keys: { p256dh: device.keys.p256dh, auth: device.keys.auth } }, body, {
              ttlSeconds: Math.max(1, Math.ceil(remaining / 1000)),
              topic: `call-${payload.callId.replace(/-/g, '').slice(0, 27)}`,
              vapid,
            });
            out.webpush += 1;
          } catch (error) {
            const status = (error as { statusCode?: unknown } | null)?.statusCode;
            if (status === 404 || status === 410) dead.push(device.id);
          }
        }
      }
    }

    const apps = devices.filter((d) => d.kind === 'fcm');
    const viaVoip = new Set<string>();
    // Máy đăng ký qua cầu nối tài khoản ERP không nhận VoIP: iOS bắt hiện CallKit ngay, máy đang ở phiên nhân viên sẽ loé màn nghe máy mà không vào được cuộc.
    const voipDevices = this.voip ? apps.filter((d) => d.platform === 'ios' && d.voip_token && d.bridge !== true) : [];
    if (this.voip && voipDevices.length > 0) {
      try {
        const results = await this.voip.sendIncoming(
          voipDevices.map((d) => ({ id: d.id, voipToken: d.voip_token as string, sandbox: d.apns_sandbox === true })),
          message,
        );
        const invalid: string[] = [];
        for (const result of results) {
          if (result.success) {
            viaVoip.add(result.id);
            out.voip += 1;
          } else if (result.invalidToken) invalid.push(result.id);
        }
        if (invalid.length > 0) await db.query(`UPDATE connect_schema.customer_devices SET voip_token = NULL WHERE id = ANY($1::uuid[])`, [invalid]).catch(() => undefined);
      } catch {
        this.logger.warn(`[connect-call-push] VoIP lỗi cho cuộc gọi ${payload.callId}, gửi FCM thay`);
      }
    }
    const fcmDevices = apps.filter((d) => !viaVoip.has(d.id));
    if (this.fcm?.sendCallEachForMulticast && fcmDevices.length > 0) {
      try {
        const results = await this.fcm.sendCallEachForMulticast(fcmDevices.map((d) => d.token), message);
        results.forEach((result, index) => {
          if (result.success) out.fcm += 1;
          else if (result.errorCode && FCM_DEAD.has(result.errorCode)) dead.push(fcmDevices[index].id);
        });
      } catch {
        this.logger.warn(`[connect-call-push] FCM lỗi cho cuộc gọi ${payload.callId}`);
      }
    }
    if (dead.length > 0) await db.query(`UPDATE connect_schema.customer_devices SET disabled_at = now() WHERE id = ANY($1::uuid[])`, [dead]).catch(() => undefined);
    return out;
  }

  /** Tắt chuông ở các thiết bị khách (app: data-only / iOS nền; trình duyệt: gói huỷ để service worker đóng thông báo cùng thẻ). */
  async handleCancelled(db: ConnectCallPushDb, raw: unknown): Promise<ConnectCallPushOutcome> {
    const none = { webpush: 0, fcm: 0, voip: 0 };
    const payload = parseConnectCallCancelled(raw);
    if (!payload) return none;
    const devices = await this.devicesOf(db, payload.customerId);
    const out = { webpush: 0, fcm: 0, voip: 0 };
    const apps = devices.filter((d) => d.kind === 'fcm');
    if (this.fcm?.sendCallEachForMulticast && apps.length > 0) {
      try {
        const results = await this.fcm.sendCallEachForMulticast(apps.map((d) => d.token), connectCallCancelledMessage(payload));
        out.fcm = results.filter((r) => r.success).length;
      } catch {
        // bỏ qua
      }
    }
    const web = devices.filter((d) => d.kind === 'webpush' && d.keys?.p256dh && d.keys?.auth && isAllowedPushEndpoint(d.token));
    if (this.web && web.length > 0) {
      const vapid = await this.vapidOf(db).catch(() => null);
      if (vapid) {
        const body = JSON.stringify({ type: CONNECT_CALL_WEB_PUSH_CANCEL_TYPE, tag: connectCallNoticeTag(payload.callId), callId: payload.callId, reason: payload.reason });
        for (const device of web) {
          try {
            await this.web.send({ endpoint: device.token, keys: { p256dh: device.keys?.p256dh as string, auth: device.keys?.auth as string } }, body, {
              ttlSeconds: Math.ceil(CANCEL_TTL_MS / 1000),
              topic: `call-${payload.callId.replace(/-/g, '').slice(0, 27)}`,
              vapid,
            });
            out.webpush += 1;
          } catch {
            // bỏ qua
          }
        }
      }
    }
    return out;
  }

  /** Thiết bị còn hiệu lực của khách đang hoạt động, trừ kênh khách đã tắt (ứng dụng / trình duyệt). */
  private async devicesOf(db: ConnectCallPushDb, customerId: string): Promise<DeviceRow[]> {
    const ready = await schemaFlags<{ relation: string | null; column: boolean; source: boolean }>(
      db,
      `SELECT to_regclass('connect_schema.customer_devices')::text AS relation,
              EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'connect_schema' AND table_name = 'customer_devices' AND column_name = 'voip_token') AS column,
              EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'connect_schema' AND table_name = 'customer_sessions' AND column_name = 'source') AS source`,
    );
    if (!ready.relation || !ready.column) return [];
    const rows = await db.query<DeviceRow & { notify_prefs: Record<string, unknown> | null }>(
      `SELECT d.id, d.kind, d.platform, d.token, d.keys, d.voip_token, d.apns_sandbox, a.notify_prefs, ${bridgeSessionSql('s', ready.source === true)} AS bridge
         FROM connect_schema.customer_devices d
         JOIN connect_schema.customer_accounts a ON a.id = d.account_id
         LEFT JOIN connect_schema.customer_sessions s ON s.id = d.session_id
        WHERE d.account_id = $1::uuid AND d.disabled_at IS NULL AND a.status = 'active' AND a.joined_at IS NOT NULL`,
      [customerId],
    );
    return rows.rows.filter((row) => (row.kind === 'fcm' ? row.notify_prefs?.['app'] !== false : row.notify_prefs?.['browser'] !== false));
  }
}
