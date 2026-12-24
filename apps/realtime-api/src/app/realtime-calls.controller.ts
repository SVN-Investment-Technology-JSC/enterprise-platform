import {
  callRoomName,
  type CallAcceptResponse,
  type CallAck,
  type CallConfig,
  type CallDeclineResponse,
  type CallEndResponse,
  type CallHeartbeatResponse,
  type CallRingingResponse,
  type CallStartResponse,
  type CallState,
  type CallTokenResponse,
} from '@enterprise-platform/contracts-realtime';
import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { RealtimeCalls, type CallEmitter } from './realtime-calls';
import { CALL_CLIENT_EVENTS_MAX_BYTES } from './realtime-call-telemetry';
import { readJsonBody } from './realtime-http-body';
import { callTokenTtlSeconds, createCallToken, liveKitConfig } from './realtime-livekit';
import type { RealtimeAuthClient } from './realtime-runtime';
import { REALTIME_AUTH_CLIENT } from './realtime-tokens';
import { guestAsPrincipal, MeetingGuestTokens, type MeetingGuest } from './realtime-meeting-guests';
import { RealtimeGateway, RealtimeOriginPolicy } from './realtime.gateway';

type Caller = { readonly principal: Awaited<ReturnType<RealtimeAuthClient['authenticate']>>; readonly guest?: MeetingGuest };

/**
 * Cấu hình và thẻ vào phòng cho cuộc gọi. Thẻ chỉ cấp cho người đã đăng nhập VÀ đang `joined` trong cuộc gọi (đã nhận máy hoặc là người
 * gọi), riêng từng người, ngắn hạn; phòng đặt tên theo công ty + cuộc gọi nên không thể vào phòng của công ty khác.
 *
 * Thao tác bằng REST (`accept`, `decline`, `end`, `heartbeat`) chạy ĐÚNG logic của socket (`RealtimeCalls`) và phát cùng sự kiện qua gateway,
 * để app mới thức dậy từ push (socket chưa nối, cookie vừa làm mới) bắt máy ngay trong một lượt HTTP.
 */
@Controller('realtime/v1')
export class RealtimeCallsController {
  constructor(
    @Inject(REALTIME_AUTH_CLIENT) private readonly auth: RealtimeAuthClient,
    private readonly calls: RealtimeCalls,
    @Optional() @Inject(MeetingGuestTokens) private readonly guestTokens?: MeetingGuestTokens | null,
    // @Inject bắt buộc: không có nó TypeScript ghi kiểu `X | null` thành Object và Nest tiêm undefined (REST không báo ai, không kiểm Origin).
    @Optional() @Inject(RealtimeGateway) private readonly gateway?: RealtimeGateway | null,
    @Optional() @Inject(RealtimeOriginPolicy) private readonly origins?: RealtimeOriginPolicy | null,
  ) {}

  /** Giao diện hỏi trước khi hiện nút gọi. */
  @Get('calls/config')
  @Header('Cache-Control', 'no-store')
  async config(@Req() request: Request): Promise<CallConfig> {
    const { principal } = await this.caller(request);
    const settings = await this.calls.settingsFor(principal.tenantId);
    // Địa chỉ LiveKit để client làm nóng kết nối trong lúc đổ chuông (không phải bí mật: thẻ vào phòng mới cấp quyền).
    const url = settings.enabled ? liveKitConfig(process.env)?.url : undefined;
    return url ? { ...settings, liveKitUrl: url } : settings;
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

  /**
   * NHÂN VIÊN gọi KHÁCH trong hội thoại ERP Connect (`{ conversationId, media }`): cuộc gọi + thẻ vào phòng trong MỘT lượt (hợp đồng `CallStartResponse`). Quyền vào
   * hội thoại do api kiểm bằng cookie của chính nhân viên (phạm vi xem khách như mọi đường đọc). Cùng logic với socket `connect.call.invite`.
   */
  @Post('calls/connect')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async startConnect(@Req() request: Request, @Body() body: unknown): Promise<CallStartResponse> {
    const caller = await this.member(request);
    if (!caller.ok) return caller.failure;
    const { principal } = caller;
    if (!liveKitConfig(process.env) || !this.calls.connectEnabled) return failure('not_supported', 'Tính năng gọi chưa được bật.');
    let ack: CallAck;
    try {
      ack = await this.calls.startConnect({ kind: 'staff', principal, cookieHeader: request.headers.cookie }, null, body, this.emitter(), 'rest');
    } catch {
      return failure('unavailable', 'Chưa gọi được, vui lòng thử lại.');
    }
    if (!ack.ok) return ack;
    try {
      return { ok: true, call: ack.call, token: await this.issueToken({ principal }, ack.call, true, 'accept') };
    } catch {
      return failure('unavailable', 'Đã gọi nhưng chưa lấy được thẻ vào phòng, vui lòng thử lại.');
    }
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
      if (allowed.error === 'answered_elsewhere') throw new ConflictException({ statusCode: 409, ok: false, error: allowed.error, code: allowed.error, message: allowed.message });
      if (allowed.error === 'forbidden') throw new ForbiddenException(allowed.message);
      if (allowed.error === 'not_found' || allowed.error === 'ended') throw new NotFoundException(allowed.message);
      throw new ServiceUnavailableException(allowed.message);
    }
    return this.issueToken({ principal, guest }, allowed.call, allowed.isHost, 'token');
  }

  /**
   * NHẬN cuộc gọi + thẻ vào phòng trong MỘT lượt (hợp đồng `CallAcceptResponse`). Dùng chung logic với socket `call.accept`. Lỗi nghiệp vụ là HTTP
   * 200 `{ ok: false, error, message }`; chưa đăng nhập 401.
   */
  @Post('calls/:callId/accept')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async accept(@Req() request: Request, @Param('callId') callId: string): Promise<CallAcceptResponse> {
    const caller = await this.member(request);
    if (!caller.ok) return caller.failure;
    const { principal } = caller;
    const config = liveKitConfig(process.env);
    if (!config || !this.calls.settings.enabled) return failure('not_supported', 'Tính năng gọi chưa được bật.');
    let ack: CallAck;
    try {
      ack = await this.calls.accept(principal, null, { callId }, this.emitter(), 'rest');
    } catch {
      return failure('unavailable', 'Chưa xử lý được cuộc gọi, vui lòng thử lại.');
    }
    // Đã nhận ở thiết bị khác của chính người này: 409, KHÔNG cấp thẻ (thân vẫn đúng dạng `{ ok: false, error, message }`).
    if (!ack.ok && ack.error === 'answered_elsewhere') throw new ConflictException({ statusCode: 409, ok: false, error: ack.error, code: ack.error, message: ack.message });
    if (!ack.ok) return ack;
    try {
      const token = await this.issueToken({ principal }, ack.call, ack.call.hostId === principal.userId, 'accept');
      return { ok: true, call: ack.call, token };
    } catch {
      // Đã nhận máy; client lấy thẻ lại bằng `POST .../token` (hoặc gọi lại accept: đã nhận rồi vẫn ok).
      return failure('unavailable', 'Đã nhận cuộc gọi nhưng chưa lấy được thẻ vào phòng, vui lòng thử lại.');
    }
  }

  /** Từ chối khi đang đổ chuông (hợp đồng `CallDeclineResponse`). Dùng chung logic với socket `call.decline`. */
  @Post('calls/:callId/decline')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async decline(@Req() request: Request, @Param('callId') callId: string): Promise<CallDeclineResponse> {
    const caller = await this.member(request);
    if (!caller.ok) return caller.failure;
    return this.simple(() => this.calls.decline(caller.principal, { callId }, this.emitter(), 'rest'));
  }

  /**
   * Rời cuộc gọi (người gọi khi chưa ai nhận là huỷ). Dùng chung logic với socket `call.end` (không có "kết thúc cho tất cả": việc của chủ phòng
   * đi socket). Dùng được với `navigator.sendBeacon` khi đóng cửa sổ cuộc gọi.
   */
  @Post('calls/:callId/end')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async end(@Req() request: Request, @Param('callId') callId: string): Promise<CallEndResponse> {
    const caller = await this.member(request, true);
    if (!caller.ok) return caller.failure;
    const principal = caller.guest ? guestAsPrincipal(caller.guest) : caller.principal;
    return this.simple(() => this.calls.end(principal, { callId }, this.emitter(), 'rest'));
  }

  /**
   * Mốc đo đạc của máy khách (hợp đồng `CallClientEventsRequest`, contracts-realtime `call-telemetry.ts`): mỗi mốc một dòng `call.client` trong nhật ký. Luôn
   * 204: sai dạng, không thuộc cuộc gọi, quá tần suất thì bỏ lặng lẽ (đo đạc không được làm phiền cuộc gọi). Đăng nhập như các đường `calls/*` (cả khách vào
   * họp); `Origin` lạ thì 403. Nhận cả thân `text/plain` (gửi bằng `sendBeacon` lúc đóng trang).
   */
  @Post('calls/:callId/events')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async events(@Req() request: Request, @Param('callId') callId: string, @Body() body: unknown): Promise<void> {
    const caller = await this.member(request, true);
    if (!caller.ok) return;
    const principal = caller.guest ? guestAsPrincipal(caller.guest) : caller.principal;
    const payload = await readJsonBody(request, body, CALL_CLIENT_EVENTS_MAX_BYTES);
    await this.calls.clientEvents({ tenantId: principal.tenantId, userId: principal.userId }, callId, payload, this.emitter());
  }

  /** Nhịp tim không cần socket (như socket `call.heartbeat`): giữ người đang trong cuộc khi socket chưa nối lại được. */
  @Post('calls/:callId/heartbeat')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async heartbeat(@Req() request: Request, @Param('callId') callId: string): Promise<CallHeartbeatResponse> {
    const caller = await this.member(request, true);
    if (!caller.ok) return caller.failure;
    const principal = caller.guest ? guestAsPrincipal(caller.guest) : caller.principal;
    try {
      return await this.calls.heartbeat(principal, { callId }, null, this.emitter());
    } catch {
      return failure('unavailable', 'Chưa xử lý được cuộc gọi, vui lòng thử lại.');
    }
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
  private async caller(request: Request): Promise<Caller> {
    try {
      return { principal: await this.auth.authenticate(request.headers.cookie) };
    } catch {
      const guest = this.calls.guestsEnabled ? this.guestTokens?.fromCookie(request.headers.cookie) : undefined;
      if (guest) return { principal: guestAsPrincipal(guest), guest };
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    }
  }

  /**
   * Người được thao tác cuộc gọi bằng REST: đăng nhập (401 nếu không), và yêu cầu đến từ trang của ta. Trình duyệt luôn gửi `Origin` với POST
   * khác nguồn: có `Origin` mà không nằm trong danh sách cho phép (như socket) thì 403, chặn trang lạ bấm nhận/từ chối hộ. App mobile
   * không gửi `Origin` thì cho qua (cookie phiên vẫn bắt buộc). Khách vào họp chỉ được rời/nhịp tim (`allowGuest`), không nhận/từ chối.
   */
  private async member(
    request: Request,
    allowGuest = false,
  ): Promise<{ readonly ok: true; readonly principal: Caller['principal']; readonly guest?: MeetingGuest } | { readonly ok: false; readonly failure: Extract<CallAcceptResponse, { ok: false }> }> {
    const origin = request.headers.origin;
    if (this.origins && typeof origin === 'string' && origin && !this.origins.allows(origin)) {
      throw new ForbiddenException('Nguồn yêu cầu không được phép.');
    }
    const caller = await this.caller(request);
    if (caller.guest && !allowGuest) return { ok: false, failure: failure('forbidden', 'Bạn không được mời vào cuộc gọi này.') };
    return { ok: true, principal: caller.principal, ...(caller.guest ? { guest: caller.guest } : {}) };
  }

  private async simple(run: () => Promise<CallAck>): Promise<CallDeclineResponse> {
    try {
      const ack = await run();
      return ack.ok ? { ok: true } : ack;
    } catch {
      return failure('unavailable', 'Chưa xử lý được cuộc gọi, vui lòng thử lại.');
    }
  }

  private emitter(): CallEmitter {
    const gateway = this.gateway;
    // Không có gateway (thử nghiệm đơn vị): không phát được thì thôi, trạng thái trong kho vẫn đúng và client hỏi lại bằng nhịp tim.
    return gateway ? gateway.callEmitter() : { user: async () => undefined };
  }

  private async issueToken(caller: Caller, call: CallState, isHost: boolean, via: 'token' | 'accept'): Promise<CallTokenResponse> {
    const config = liveKitConfig(process.env);
    if (!config) throw new ServiceUnavailableException('Tính năng gọi chưa được cấu hình.');
    const { principal, guest } = caller;
    const roomName = callRoomName(principal.tenantId, call.callId);
    const token = await createCallToken(config, {
      roomName,
      identity: principal.userId,
      // Khách: tên tự đặt kèm nhãn để mọi người trong phòng biết đây là người ngoài.
      name: guest ? `${guest.name} (Khách)` : principal.displayName || principal.email,
      ttlSeconds: callTokenTtlSeconds(process.env),
    });
    this.calls.lifecycle('call.token', { tenantId: principal.tenantId, callId: call.callId, userId: principal.userId, via, sinceStartMs: this.calls.sinceStart(call) });
    return { url: config.url, token, roomName, identity: principal.userId, isHost };
  }

  private async principal(request: Request) {
    try {
      return await this.auth.authenticate(request.headers.cookie);
    } catch {
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    }
  }
}

function failure(error: Extract<CallAck, { ok: false }>['error'], message: string): Extract<CallAcceptResponse, { ok: false }> {
  return { ok: false, error, message };
}
