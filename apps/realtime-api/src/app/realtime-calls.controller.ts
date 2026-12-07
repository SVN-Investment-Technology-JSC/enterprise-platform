import { callRoomName, type CallConfig, type CallRingingResponse, type CallTokenResponse } from '@enterprise-platform/contracts-realtime';
import { Controller, ForbiddenException, Get, Header, HttpCode, HttpException, HttpStatus, Inject, NotFoundException, Param, Post, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { RealtimeCalls } from './realtime-calls';
import { callTokenTtlSeconds, createCallToken, liveKitConfig } from './realtime-livekit';
import type { RealtimeAuthClient } from './realtime-runtime';
import { REALTIME_AUTH_CLIENT } from './realtime-tokens';

/**
 * Cấu hình và thẻ vào phòng cho cuộc gọi. Thẻ chỉ cấp cho người đã đăng nhập VÀ đang `joined` trong cuộc gọi (đã nhận máy hoặc là người
 * gọi), riêng từng người, ngắn hạn; phòng đặt tên theo công ty + cuộc gọi nên không thể vào phòng của công ty khác.
 */
@Controller('realtime/v1')
export class RealtimeCallsController {
  constructor(
    @Inject(REALTIME_AUTH_CLIENT) private readonly auth: RealtimeAuthClient,
    private readonly calls: RealtimeCalls,
  ) {}

  /** Giao diện hỏi trước khi hiện nút gọi. */
  @Get('calls/config')
  @Header('Cache-Control', 'no-store')
  async config(@Req() request: Request): Promise<CallConfig> {
    await this.principal(request);
    return this.calls.settings;
  }

  /**
   * Cuộc gọi đang đổ chuông cho người gọi API (nhặt chuông đã lỡ `call.incoming`: app mobile trở lại phía trước / socket nối lại, web hiện lại tab).
   * Chỉ trả cuộc của chính người này; không có thì `items: []`.
   */
  @Get('calls/ringing')
  @Header('Cache-Control', 'no-store')
  async ringing(@Req() request: Request): Promise<CallRingingResponse> {
    return this.calls.ringing(await this.principal(request));
  }

  /**
   * "Thử cuộc gọi đến" của app mobile: sau ~10 giây gửi một push cuộc gọi thử tới chính người gọi API (để họ vuốt tắt app rồi kiểm nghiệm
   * chuông). Quyền: mọi người dùng đã đăng nhập; tối đa một lần mỗi 20 giây mỗi người (429 nếu dồn).
   */
  @Post('calls/test-ring')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async testRing(@Req() request: Request): Promise<{ scheduled: true; delayMs: number }> {
    const principal = await this.principal(request);
    const result = this.calls.testRing(principal);
    if (!result.ok) {
      if (result.error === 'too_soon') throw new HttpException('Bạn vừa thử xong, vui lòng đợi một lát.', HttpStatus.TOO_MANY_REQUESTS);
      throw new ServiceUnavailableException('Tính năng gọi hoặc thông báo đẩy chưa được bật.');
    }
    return { scheduled: true, delayMs: result.delayMs };
  }

  @Post('calls/:callId/token')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async token(@Req() request: Request, @Param('callId') callId: string): Promise<CallTokenResponse> {
    const principal = await this.principal(request);
    const config = liveKitConfig(process.env);
    if (!config) throw new ServiceUnavailableException('Tính năng gọi chưa được cấu hình.');
    const allowed = await this.calls.authorizeToken(principal, callId);
    if (!allowed.ok) {
      if (allowed.error === 'forbidden') throw new ForbiddenException(allowed.message);
      if (allowed.error === 'not_found' || allowed.error === 'ended') throw new NotFoundException(allowed.message);
      throw new ServiceUnavailableException(allowed.message);
    }
    const roomName = callRoomName(principal.tenantId, allowed.call.callId);
    const token = await createCallToken(config, {
      roomName,
      identity: principal.userId,
      name: principal.displayName || principal.email,
      ttlSeconds: callTokenTtlSeconds(process.env),
    });
    return { url: config.url, token, roomName, identity: principal.userId, isHost: allowed.isHost };
  }

  private async principal(request: Request) {
    try {
      return await this.auth.authenticate(request.headers.cookie);
    } catch {
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    }
  }
}
