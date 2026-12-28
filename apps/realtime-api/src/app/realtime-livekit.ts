import { AccessToken, ParticipantInfo_State, RoomServiceClient, TrackType, WebhookReceiver } from 'livekit-server-sdk';
import { CALL_DEFAULT_MAX_PARTICIPANTS } from '@enterprise-platform/contracts-realtime';
import type { LiveKitWebhookShape } from './realtime-call-media';
import type { CallMediaAdmin } from './realtime-call-ports';

/** Biến môi trường của hệ gọi (xem docs/internal-calls.md). Khoá/bí mật KHÔNG nằm trong mã nguồn. */
export interface CallEnvironment {
  readonly CALL_ENABLED?: string;
  /** Địa chỉ WebSocket của LiveKit mà trình duyệt nối tới (`wss://call.example.vn`). */
  readonly LIVEKIT_URL?: string;
  /** Địa chỉ HTTP(S) của LiveKit mà realtime-api gọi API quản trị (mặc định suy từ `LIVEKIT_URL`; đặt khi gọi qua mạng nội bộ). */
  readonly LIVEKIT_API_URL?: string;
  readonly LIVEKIT_API_KEY?: string;
  readonly LIVEKIT_API_SECRET?: string;
  readonly CALL_MAX_PARTICIPANTS?: string;
  /** Tuổi thọ thẻ vào phòng, giây (chỉ dùng lúc nối; mặc định 900). */
  readonly CALL_TOKEN_TTL_SECONDS?: string;
}

export interface LiveKitConfig {
  readonly url: string;
  readonly apiUrl: string;
  readonly apiKey: string;
  readonly apiSecret: string;
}

const FALSE_VALUES = ['0', 'false', 'off', 'no'];

/** Đọc cấu hình LiveKit; thiếu địa chỉ, khoá hoặc bí mật thì `null` (tính năng gọi tự tắt, không lỗi). */
export function liveKitConfig(env: CallEnvironment): LiveKitConfig | null {
  const url = env.LIVEKIT_URL?.trim();
  const apiKey = env.LIVEKIT_API_KEY?.trim();
  const apiSecret = env.LIVEKIT_API_SECRET?.trim();
  if (!url || !apiKey || !apiSecret) return null;
  const apiUrl = (env.LIVEKIT_API_URL?.trim() || url).replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
  return { url, apiUrl, apiKey, apiSecret };
}

export function callEnabled(env: CallEnvironment): boolean {
  return !FALSE_VALUES.includes((env.CALL_ENABLED ?? 'true').trim().toLowerCase()) && liveKitConfig(env) !== null;
}

export function callMaxParticipants(env: CallEnvironment): number {
  const parsed = Number(env.CALL_MAX_PARTICIPANTS);
  return Number.isInteger(parsed) && parsed >= 2 && parsed <= 200 ? parsed : CALL_DEFAULT_MAX_PARTICIPANTS;
}

export function callTokenTtlSeconds(env: CallEnvironment): number {
  const parsed = Number(env.CALL_TOKEN_TTL_SECONDS);
  return Number.isInteger(parsed) && parsed >= 60 && parsed <= 3_600 ? parsed : 900;
}

export interface CallTokenInput {
  readonly roomName: string;
  /** Định danh trong phòng = userId (duy nhất trong công ty; cùng một người vào hai lần thì lần sau thay lần trước). */
  readonly identity: string;
  readonly name: string;
  readonly ttlSeconds: number;
  /** Người ngoài công ty (khách ERP Connect): không tự đổi tên/metadata trong phòng. */
  readonly external?: boolean;
}

/**
 * Thẻ vào phòng LiveKit: ngắn hạn, chỉ vào ĐÚNG một phòng, được phát/nhận hình tiếng và gửi dữ liệu (chat trong cuộc gọi) nhưng KHÔNG
 * phải quản trị phòng: tắt mic, mời ra, đóng phòng đều đi qua API của ta (kiểm chủ phòng ở đó), nên người dùng có thẻ cũng không tự
 * làm được những việc đó.
 */
export async function createCallToken(config: LiveKitConfig, input: CallTokenInput): Promise<string> {
  const token = new AccessToken(config.apiKey, config.apiSecret, {
    identity: input.identity,
    name: input.name,
    ttl: input.ttlSeconds,
  });
  token.addGrant({
    room: input.roomName,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    canUpdateOwnMetadata: !input.external,
    roomAdmin: false,
    roomCreate: false,
    roomRecord: false,
  });
  return token.toJwt();
}

/** Quản trị phòng qua API của LiveKit (Twirp/HTTP) bằng khoá của máy chủ. */
export class LiveKitMediaAdmin implements CallMediaAdmin {
  private readonly client: RoomServiceClient;

  constructor(config: LiveKitConfig, client?: RoomServiceClient) {
    this.client = client ?? new RoomServiceClient(config.apiUrl, config.apiKey, config.apiSecret);
  }

  async muteParticipant(roomName: string, identity: string): Promise<void> {
    const participant = await this.client.getParticipant(roomName, identity);
    await Promise.all(
      participant.tracks
        .filter((track) => track.type === TrackType.AUDIO && !track.muted)
        .map((track) => this.client.mutePublishedTrack(roomName, identity, track.sid, true)),
    );
  }

  async removeParticipant(roomName: string, identity: string): Promise<void> {
    await this.client.removeParticipant(roomName, identity);
  }

  async deleteRoom(roomName: string): Promise<void> {
    try {
      await this.client.deleteRoom(roomName);
    } catch (error) {
      // Phòng chưa từng được tạo / đã đóng: coi như xong.
      if (roomGone(error)) return;
      throw error;
    }
  }

  /**
   * Ai đang ở trong phòng, đã thông đường tiếng chưa (ICE đã nối = `ACTIVE`) và vào phòng lúc nào (giờ của LiveKit). Phòng không có = rỗng; LiveKit không trả
   * lời (quá 5 giây) thì ném.
   */
  async participants(roomName: string): Promise<readonly { readonly identity: string; readonly active: boolean; readonly joinedAtMs?: number }[]> {
    try {
      const list = await withTimeout(this.client.listParticipants(roomName), LIVEKIT_QUERY_TIMEOUT_MS);
      return list.map((participant) => {
        const joinedAtMs = participant.joinedAtMs ? Number(participant.joinedAtMs) : Number(participant.joinedAt) * 1000;
        return {
          identity: participant.identity.toLowerCase(),
          active: participant.state === ParticipantInfo_State.ACTIVE,
          ...(Number.isFinite(joinedAtMs) && joinedAtMs > 0 ? { joinedAtMs } : {}),
        };
      });
    } catch (error) {
      if (roomGone(error)) return [];
      throw error;
    }
  }
}

/** Hỏi LiveKit quá chừng này thì coi như không trả lời. */
const LIVEKIT_QUERY_TIMEOUT_MS = 5_000;

function roomGone(error: unknown): boolean {
  return /not.?found|does not exist/i.test(String((error as { message?: string })?.message ?? ''));
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('LiveKit không trả lời.')), ms);
    timer.unref?.();
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Thân webhook lớn hơn chừng này thì bỏ (sự kiện phòng của LiveKit chỉ vài KB). */
export const LIVEKIT_WEBHOOK_MAX_BYTES = 64 * 1024;

/**
 * Kiểm chữ ký webhook của LiveKit: tiêu đề `Authorization` là JWT ký bằng API secret (đúng cặp khoá của realtime-api), có claim `sha256` = băm của THÂN GỐC
 * (chưa parse). Sai chữ ký / thân bị sửa / hết hạn thì NÉM. Trả sự kiện đã đọc (protobuf của livekit-server-sdk, đọc qua {@link LiveKitWebhookShape}).
 */
export async function verifyLiveKitWebhook(config: LiveKitConfig, body: string, authorization: string | undefined): Promise<LiveKitWebhookShape> {
  const token = typeof authorization === 'string' ? authorization.replace(/^Bearer\s+/i, '').trim() : '';
  if (!token) throw new Error('Thiếu chữ ký webhook.');
  return new WebhookReceiver(config.apiKey, config.apiSecret).receive(body, token);
}

/** Không có LiveKit (chưa cấu hình): mọi thao tác quản trị là no-op; tính năng gọi vốn đã tắt nên không bao giờ tới đây. */
export class NoopMediaAdmin implements CallMediaAdmin {
  muteParticipant(): Promise<void> {
    return Promise.resolve();
  }
  removeParticipant(): Promise<void> {
    return Promise.resolve();
  }
  deleteRoom(): Promise<void> {
    return Promise.resolve();
  }
}
