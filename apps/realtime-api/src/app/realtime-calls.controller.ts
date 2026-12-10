import { callRoomName, type CallConfig, type CallRingingResponse, type CallTokenResponse } from '@enterprise-platform/contracts-realtime';
import { Controller, ForbiddenException, Get, Header, HttpCode, Inject, NotFoundException, Optional, Param, Post, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { RealtimeCalls } from './realtime-calls';
import { callTokenTtlSeconds, createCallToken, liveKitConfig } from './realtime-livekit';
import type { RealtimeAuthClient } from './realtime-runtime';
import { REALTIME_AUTH_CLIENT } from './realtime-tokens';
import { guestAsPrincipal, MeetingGuestTokens, type MeetingGuest } from './realtime-meeting-guests';

/**
 * Cấu hình và thẻ vào phòng cho cuộc gọi. Thẻ chỉ cấp cho người đã đăng nhập VÀ đang `joined` trong cuộc gọi (đã nhận máy hoặc là người
 * gọi), riêng từng người, ngắn hạn; phòng đặt tên theo công ty + cuộc gọi nên không thể vào phòng của công ty khác.
 */
@Controller('realtime/v1')
export class RealtimeCallsController {
  constructor(
    @Inject(REALTIME_AUTH_CLIENT) private readonly auth: RealtimeAuthClient,
    private readonly calls: RealtimeCalls,
    @Optional() @Inject(MeetingGuestTokens) private readonly guestTokens?: MeetingGuestTokens | null,
  ) {}

  /** Giao diện hỏi trước khi hiện nút gọi. */
  @Get('calls/config')
  @Header('Cache-Control', 'no-store')
  async config(@Req() request: Request): Promise<CallConfig> {
    const { principal } = await this.caller(request);
    return this.calls.settingsFor(principal.tenantId);
  }

  /**
   * Cuộc gọi đang đổ chuông cho người gọi API (nhặt chuông đã lỡ `call.incoming`: app mobile trở lại phía trước / socket nối lại, web hiện lại tab).
   * Chỉ trả cuộc của chính người này; không có thì `items: []`.
   */
  @Get('calls/ringing')
  @Header('Cache-Control', 'no-store')
  async ringing(@Req() request: Request): Promise<CallRingingResponse> {
    const { principal, guest } = await this.caller(request);
    // Khách không bao giờ được mời (không đổ chuông).
    if (guest) return { items: [] };
    return this.calls.ringing(principal);
  }

  @Post('calls/:callId/token')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async token(@Req() request: Request, @Param('callId') callId: string): Promise<CallTokenResponse> {
    const { principal, guest } = await this.caller(request);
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
      // Khách: tên tự đặt kèm nhãn để mọi người trong phòng biết đây là người ngoài.
      name: guest ? `${guest.name} (Khách)` : principal.displayName || principal.email,
      ttlSeconds: callTokenTtlSeconds(process.env),
    });
    return { url: config.url, token, roomName, identity: principal.userId, isHost: allowed.isHost };
  }

  /**
   * Bắt đầu ghi âm: ghi chạy trên máy người ghi, máy chủ chỉ trả lời có được ghi không (`feature.call_recording`).
   * Bị tắt thì 403 `TENANT_FEATURE_DISABLED` kèm thông báo tiếng Việt.
   */
  @Post('calls/:callId/recording')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async recording(@Req() request: Request, @Param('callId') callId: string): Promise<{ readonly ok: true }> {
    const principal = await this.principal(request);
    const allowed = await this.calls.authorizeRecording(principal, callId);
    if (allowed.ok) return { ok: true };
    if (allowed.error === 'feature_disabled') {
      throw new ForbiddenException({ statusCode: 403, code: 'TENANT_FEATURE_DISABLED', featureKey: 'feature.call_recording', message: allowed.message });
    }
    if (allowed.error === 'forbidden') throw new ForbiddenException(allowed.message);
    if (allowed.error === 'not_found' || allowed.error === 'ended') throw new NotFoundException(allowed.message);
    throw new ServiceUnavailableException(allowed.message);
  }

  /**
   * Người gọi: người dùng đăng nhập, hoặc KHÁCH vào họp (thẻ `ep_meet_guest`) cho các đường của cuộc họp (cấu hình, chuông, thẻ LiveKit). Khách chỉ
   * xin được thẻ cho phòng mình đang `joined` (kiểm ở `authorizeToken`, theo công ty và mã khách của thẻ).
   */
  private async caller(request: Request): Promise<{ readonly principal: Awaited<ReturnType<RealtimeAuthClient['authenticate']>>; readonly guest?: MeetingGuest }> {
    try {
      return { principal: await this.auth.authenticate(request.headers.cookie) };
    } catch {
      const guest = this.calls.guestsEnabled ? this.guestTokens?.fromCookie(request.headers.cookie) : undefined;
      if (guest) return { principal: guestAsPrincipal(guest), guest };
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    }
  }

  private async principal(request: Request) {
    try {
      return await this.auth.authenticate(request.headers.cookie);
    } catch {
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    }
  }
}
