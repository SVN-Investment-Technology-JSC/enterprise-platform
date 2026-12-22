import { Controller, Header, HttpCode, Inject, NotFoundException, Optional, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { mediaEventOf, type LiveKitWebhookShape } from './realtime-call-media';
import { RealtimeCalls, type CallEmitter } from './realtime-calls';
import { readRawBody } from './realtime-http-body';
import { LIVEKIT_WEBHOOK_MAX_BYTES, liveKitConfig, verifyLiveKitWebhook } from './realtime-livekit';
import { RealtimeGateway } from './realtime.gateway';

/** Webhook sai chữ ký ghi nhật ký tối đa một lần mỗi chừng này (khoá cấu hình sai thì LiveKit gửi liên tục). */
const REJECT_LOG_GAP_MS = 60_000;

/**
 * Webhook của máy chủ LiveKit (`POST /api/realtime/v1/internal/livekit/webhook`), để biết CHÍNH XÁC khi nào từng người thật sự vào/rời phòng (có tiếng), thay vì
 * chỉ biết lúc bấm Nhận. Đường nội bộ: LiveKit gọi thẳng `http://realtime-api:3338/...` trong mạng Docker; gateway chặn mọi `/api/<x>/v1/internal/...` từ
 * internet (nginx.docker.conf). Vẫn kiểm chữ ký: tiêu đề `Authorization` là JWT ký bằng `LIVEKIT_API_SECRET`, claim `sha256` khớp thân gốc; sai thì 401.
 * Cấu hình phía LiveKit: `LIVEKIT_WEBHOOK_URL` (infrastructure/livekit/entrypoint.sh). Không cấu hình thì không ai gọi tới đây: cuộc gọi chạy như cũ.
 */
@Controller('realtime/v1/internal/livekit')
export class RealtimeLiveKitWebhookController {
  private lastRejectLog = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly calls: RealtimeCalls,
    // @Inject bắt buộc: không có nó TypeScript ghi kiểu `X | null` thành Object và Nest tiêm undefined.
    @Optional() @Inject(RealtimeGateway) private readonly gateway?: RealtimeGateway | null,
  ) {}

  @Post('webhook')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async webhook(@Req() request: Request): Promise<{ readonly ok: true }> {
    const config = liveKitConfig(process.env);
    if (!config) throw new NotFoundException();
    const body = await readRawBody(request, LIVEKIT_WEBHOOK_MAX_BYTES);
    const authorization = typeof request.headers.authorization === 'string' ? request.headers.authorization : undefined;
    let event: LiveKitWebhookShape;
    try {
      if (body === null) throw new Error('Thân webhook đã bị parse, không kiểm được chữ ký.');
      event = await verifyLiveKitWebhook(config, body, authorization);
    } catch (error) {
      this.rejected(error);
      throw new UnauthorizedException('Chữ ký webhook không hợp lệ.');
    }
    const media = mediaEventOf(event);
    if (media) await this.calls.mediaEvent(media, this.emitter());
    return { ok: true };
  }

  private rejected(error: unknown): void {
    const now = Date.now();
    if (now - this.lastRejectLog < REJECT_LOG_GAP_MS) return;
    this.lastRejectLog = now;
    // Không in thân hay tiêu đề (có chữ ký); chỉ lý do ngắn.
    this.calls.lifecycle('call.webhook_rejected', { reason: String((error as { message?: unknown } | null)?.message ?? 'invalid').slice(0, 120) });
  }

  private emitter(): CallEmitter {
    const gateway = this.gateway;
    return gateway ? gateway.callEmitter() : { user: async () => undefined };
  }
}
