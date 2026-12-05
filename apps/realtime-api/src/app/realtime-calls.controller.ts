import type { CallIceConfig } from '@enterprise-platform/contracts-realtime';
import { Controller, Get, Header, Inject, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { buildIceConfig } from './realtime-call-ice';
import type { RealtimeAuthClient } from './realtime-runtime';
import { REALTIME_AUTH_CLIENT } from './realtime-tokens';

/**
 * Máy chủ ICE (STUN/TURN) cho cuộc gọi. Chỉ người đã đăng nhập; thông tin TURN gắn với người xin và hết hạn nhanh, nên không lưu
 * đệm và không chia sẻ.
 */
@Controller('realtime/v1')
export class RealtimeCallsController {
  constructor(@Inject(REALTIME_AUTH_CLIENT) private readonly auth: RealtimeAuthClient) {}

  @Get('calls/ice')
  @Header('Cache-Control', 'no-store')
  async ice(@Req() request: Request): Promise<CallIceConfig> {
    let userId: string;
    try {
      userId = (await this.auth.authenticate(request.headers.cookie)).userId;
    } catch {
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    }
    return buildIceConfig(process.env, userId);
  }
}
