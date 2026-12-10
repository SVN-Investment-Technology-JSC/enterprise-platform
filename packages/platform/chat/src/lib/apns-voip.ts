import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connect, type ClientHttp2Session } from 'node:http2';
import type { FcmCallMessagePayload } from './call-push-payload.js';

/**
 * Đổ chuông cuộc gọi đến cho iPhone khi app đã tắt hẳn: APNs VoIP (PushKit) qua HTTP/2, ký JWT ES256 bằng khoá `.p8` của Apple.
 * Chỉ dùng cho `call.incoming` (Apple thu hồi token nếu nhận VoIP mà app không bật CallKit ngay); huỷ chuông đi bằng FCM như cũ.
 *
 * Khoá `.p8` KHÔNG nằm trong repo: đặt ở biến môi trường (`APNS_AUTH_KEY` nội dung PEM, hoặc `APNS_AUTH_KEY_PATH` đường dẫn tệp). Chưa đặt thì
 * bộ gửi là `null` và cuộc gọi đi bằng FCM như trước.
 */

export const APNS_PRODUCTION_HOST = 'https://api.push.apple.com';
export const APNS_SANDBOX_HOST = 'https://api.sandbox.push.apple.com';
export const DEFAULT_APNS_KEY_ID = 'SV9942D4MG';
export const DEFAULT_APNS_TEAM_ID = 'W689RPSPTX';
export const DEFAULT_APNS_VOIP_TOPIC = 'com.savina.enterprise.platform.voip';
/** JWT của APNs sống tối đa 60 phút: đổi mới sau chừng này (Apple báo lỗi nếu ký lại quá thường, hoặc dùng quá 1 giờ). */
export const APNS_JWT_TTL_MS = 50 * 60 * 1000;

export interface ApnsVoipConfig {
  readonly privateKey: string;
  readonly keyId: string;
  readonly teamId: string;
  readonly topic: string;
}

/** Thiết bị iOS có token VoIP. */
export interface ApnsVoipTarget {
  readonly id: string;
  readonly voipToken: string;
  readonly sandbox: boolean;
}

export interface ApnsSendResult {
  readonly id: string;
  readonly success: boolean;
  /** `Unregistered`, `BadDeviceToken`... (từ `reason` của APNs) hoặc mã trạng thái HTTP / lỗi mạng. */
  readonly errorCode?: string;
  /** Token VoIP không còn dùng được: nơi gọi phải bỏ token này. */
  readonly invalidToken: boolean;
  /** Máy chủ APNs đã dùng cho kết quả này (`true` = sandbox). */
  readonly sandbox?: boolean;
  /** Token thuộc môi trường ngược với cái máy báo lên (vd. app cài từ Xcode báo production nhưng token là sandbox) và đã gửi được ở môi trường kia: nơi gọi nên lưu lại `sandbox`. */
  readonly environmentChanged?: boolean;
}

export interface ApnsVoipSender {
  sendIncoming(targets: readonly ApnsVoipTarget[], message: FcmCallMessagePayload): Promise<readonly ApnsSendResult[]>;
}

/** Cấu hình từ môi trường; chưa có khoá thì `null` (bỏ qua êm). Khoá hỏng định dạng thì ném lỗi rõ ràng để nơi khởi động ghi log. */
export function apnsConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ApnsVoipConfig | null {
  const inline = env.APNS_AUTH_KEY?.trim();
  const filePath = env.APNS_AUTH_KEY_PATH?.trim();
  const raw = inline || (filePath ? readFileSync(filePath, 'utf8').trim() : '');
  if (!raw) return null;
  const privateKey = raw.replace(/\\n/g, '\n');
  if (!privateKey.includes('BEGIN PRIVATE KEY')) throw new Error('APNS_AUTH_KEY phải là nội dung PEM của khoá .p8.');
  return {
    privateKey,
    keyId: env.APNS_KEY_ID?.trim() || DEFAULT_APNS_KEY_ID,
    teamId: env.APNS_TEAM_ID?.trim() || DEFAULT_APNS_TEAM_ID,
    topic: env.APNS_VOIP_TOPIC?.trim() || DEFAULT_APNS_VOIP_TOPIC,
  };
}

const base64url = (value: Buffer | string): string => Buffer.from(value).toString('base64url');

/** JWT ES256 của APNs: header {alg, kid}, claims {iss, iat}; chữ ký dạng r||s (ieee-p1363) như JWS yêu cầu. */
export function buildApnsJwt(config: Pick<ApnsVoipConfig, 'keyId' | 'teamId'>, key: KeyObject, nowMs: number): string {
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: config.keyId }));
  const claims = base64url(JSON.stringify({ iss: config.teamId, iat: Math.floor(nowMs / 1000) }));
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${base64url(signature)}`;
}

/** Gói VoIP đúng hợp đồng với mobile (khớp khối data của gói FCM, thêm `deepLink` chat). `expiresAt` ISO UTC. */
export function apnsVoipPayload(message: FcmCallMessagePayload): Record<string, string | number> {
  const data = message.data;
  return {
    type: data['type'] ?? 'call.incoming',
    callId: message.callId,
    conversationId: data['conversationId'] ?? '',
    media: data['media'] ?? 'audio',
    fromUserId: data['fromUserId'] ?? '',
    fromName: data['fromName'] ?? '',
    groupName: data['groupName'] ?? '',
    participantCount: Number(data['participantCount'] ?? 2) || 2,
    ringTimeoutMs: Number(data['ringTimeoutMs'] ?? 0) || 0,
    expiresAt: data['expiresAt'] ?? '',
    deepLink: data['deepLink'] ?? '',
  };
}

/** Header APNs cho một cuộc gọi đến: luôn `voip`, ưu tiên 10, hết hạn đúng lúc chuông tắt (không đổ chuông muộn). */
export function apnsVoipHeaders(config: Pick<ApnsVoipConfig, 'topic'>, jwt: string, message: FcmCallMessagePayload, nowMs: number): Record<string, string> {
  return {
    authorization: `bearer ${jwt}`,
    'apns-push-type': 'voip',
    'apns-topic': config.topic,
    'apns-priority': '10',
    'apns-expiration': String(Math.ceil((nowMs + message.ttlMs) / 1000)),
    'apns-collapse-id': `call:${message.callId}`.slice(0, 64),
    'content-type': 'application/json',
  };
}

/** `reason` của APNs cho biết token không còn dùng được (Apple khuyên bỏ token đó). */
export function isInvalidApnsToken(status: number, reason: string | undefined): boolean {
  return status === 410 || reason === 'Unregistered' || reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic';
}

type Http2Connect = typeof connect;

interface ApnsSenderOptions {
  readonly now?: () => number;
  readonly connect?: Http2Connect;
  readonly requestTimeoutMs?: number;
}

/** Bộ gửi APNs VoIP thật (node:http2). Giữ một kết nối cho mỗi máy chủ (production / sandbox), tự nối lại khi đóng. */
export function apnsVoipSender(config: ApnsVoipConfig, options: ApnsSenderOptions = {}): ApnsVoipSender {
  const now = options.now ?? Date.now;
  const open = options.connect ?? connect;
  const timeoutMs = options.requestTimeoutMs ?? 8_000;
  const key = createPrivateKey(config.privateKey);
  let jwt: { readonly value: string; readonly issuedAt: number } | null = null;
  const sessions = new Map<string, ClientHttp2Session>();

  const token = (): string => {
    const current = now();
    if (!jwt || current - jwt.issuedAt > APNS_JWT_TTL_MS) jwt = { value: buildApnsJwt(config, key, current), issuedAt: current };
    return jwt.value;
  };

  const session = (host: string): ClientHttp2Session => {
    const existing = sessions.get(host);
    if (existing && !existing.closed && !existing.destroyed) return existing;
    const created = open(host);
    created.on('error', () => sessions.delete(host));
    created.on('close', () => sessions.delete(host));
    created.on('goaway', () => sessions.delete(host));
    (created as unknown as { unref?: () => void }).unref?.();
    sessions.set(host, created);
    return created;
  };

  const sendOne = (target: ApnsVoipTarget, body: string, message: FcmCallMessagePayload): Promise<ApnsSendResult> =>
    new Promise((resolve) => {
      const done = (result: Omit<ApnsSendResult, 'id'>) => resolve({ id: target.id, ...result });
      try {
        const client = session(target.sandbox ? APNS_SANDBOX_HOST : APNS_PRODUCTION_HOST);
        const request = client.request({
          ':method': 'POST',
          ':path': `/3/device/${target.voipToken}`,
          ...apnsVoipHeaders(config, token(), message, now()),
        });
        let status = 0;
        let text = '';
        const timer = setTimeout(() => {
          request.close();
          done({ success: false, errorCode: 'timeout', invalidToken: false });
        }, timeoutMs);
        request.setEncoding('utf8');
        request.on('response', (headers) => {
          status = Number(headers[':status'] ?? 0);
        });
        request.on('data', (chunk: string) => {
          text += chunk;
        });
        request.on('end', () => {
          clearTimeout(timer);
          if (status === 200) return done({ success: true, invalidToken: false });
          let reason: string | undefined;
          try {
            reason = (JSON.parse(text) as { reason?: string }).reason;
          } catch {
            reason = undefined;
          }
          done({ success: false, errorCode: reason ?? String(status), invalidToken: isInvalidApnsToken(status, reason) });
        });
        request.on('error', (error) => {
          clearTimeout(timer);
          done({ success: false, errorCode: error.message.slice(0, 80), invalidToken: false });
        });
        request.end(body);
      } catch (error) {
        done({ success: false, errorCode: error instanceof Error ? error.message.slice(0, 80) : 'error', invalidToken: false });
      }
    });

  /**
   * APNs trả `BadDeviceToken` khi token gửi nhầm máy chủ (token sandbox gửi production hay ngược lại). Máy không tự biết chắc môi trường của mình
   * (app cài thẳng từ Xcode bằng hồ sơ development nhưng chạy Release), nên thử lại một lần ở máy chủ kia trước khi coi token là hỏng.
   */
  const sendWithFallback = async (target: ApnsVoipTarget, body: string, message: FcmCallMessagePayload): Promise<ApnsSendResult> => {
    const first = await sendOne(target, body, message);
    if (first.success || first.errorCode !== 'BadDeviceToken') return { ...first, sandbox: target.sandbox };
    const other = await sendOne({ ...target, sandbox: !target.sandbox }, body, message);
    if (other.success) return { ...other, sandbox: !target.sandbox, environmentChanged: true };
    // Máy chủ kia lỗi tạm (mạng, 5xx): chưa chắc token hỏng, giữ lại token.
    if (!other.invalidToken) return { ...first, invalidToken: false, sandbox: target.sandbox };
    return { ...first, sandbox: target.sandbox };
  };

  return {
    async sendIncoming(targets, message) {
      const body = JSON.stringify(apnsVoipPayload(message));
      return Promise.all(targets.map((target) => sendWithFallback(target, body, message)));
    },
  };
}

let bootLogged = false;

/** Tạo bộ gửi từ môi trường và ghi log trạng thái MỘT lần; chưa cấu hình hoặc khoá hỏng thì `null` (cuộc gọi vẫn đi bằng FCM). */
export function apnsVoipSenderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  logger: Pick<Console, 'info' | 'warn'> = console,
): ApnsVoipSender | null {
  try {
    const config = apnsConfigFromEnv(env);
    if (!config) {
      if (!bootLogged) {
        bootLogged = true;
        logger.warn('[push] APNs VoIP chưa cấu hình (APNS_AUTH_KEY): iPhone tắt app sẽ không đổ chuông cuộc gọi, chỉ nhận qua FCM.');
      }
      return null;
    }
    if (!bootLogged) {
      bootLogged = true;
      logger.info(`[push] APNs VoIP bật ✓ (topic ${config.topic})`);
    }
    return apnsVoipSender(config);
  } catch (error) {
    if (!bootLogged) {
      bootLogged = true;
      logger.warn('[push] Không nạp được cấu hình APNs VoIP:', error instanceof Error ? error.message : String(error));
    }
    return null;
  }
}
