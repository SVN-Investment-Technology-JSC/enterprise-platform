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
import { CONNECT_CUSTOMER_TOKEN_TTL_SECONDS, connectCustomerName, RealtimeCalls, type CallEmitter, type ConnectCustomerCaller } from './realtime-calls';
import { CALL_CLIENT_EVENTS_MAX_BYTES } from './realtime-call-telemetry';
import { RealtimeConnect } from './realtime-connect';
import { readJsonBody } from './realtime-http-body';
import { callTokenTtlSeconds, createCallToken, liveKitConfig } from './realtime-livekit';
import { readCookie } from './realtime-runtime';
import { RealtimeGateway, RealtimeOriginPolicy } from './realtime.gateway';

/** Địa chỉ LiveKit cho KHÁCH (`CONNECT_LIVEKIT_URL`, vd. khi cổng khách có đường /livekit riêng); vắng thì dùng `LIVEKIT_URL`. */
export function connectLiveKitUrl(env: NodeJS.ProcessEnv, fallback: string): string {
  const own = env['CONNECT_LIVEKIT_URL']?.trim();
  return own && /^wss?:\/\//i.test(own) ? own : fallback;
}

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException({ statusCode: 401, code: 'CONNECT_UNAUTHORIZED', message: 'Phiên của bạn đã hết hạn, vui lòng mở lại trang.' });
}

/**
 * Cuộc gọi của KHÁCH ERP Connect bằng REST (`/api/connect/v1/calls`, gateway chuyển tới realtime-api; hợp đồng `ERP-local/connect-goi-hop-dong.md`). Cùng logic
 * với socket khách (`connect.call.invite`, `call.accept`...). Xác thực: thẻ `cx1` (Bearer cho app, cookie `ep_connect` cho web) + phiên còn sống ở api. Web dùng cookie
 * thì BẮT BUỘC có `Origin` được phép (chặn trang lạ bấm hộ; `sendBeacon` vẫn gửi Origin). Khách chỉ chạm được cuộc gọi của CHÍNH mình.
 */
@Controller('connect/v1/calls')
export class RealtimeConnectCallsController {
  constructor(
    protected readonly calls: RealtimeCalls,
    @Optional() @Inject(RealtimeConnect) protected readonly connect?: RealtimeConnect | null,
    // @Inject bắt buộc: không có nó TypeScript ghi kiểu `X | null` thành Object và Nest tiêm undefined (REST của khách không báo ai).
    @Optional() @Inject(RealtimeGateway) protected readonly gateway?: RealtimeGateway | null,
    @Optional() @Inject(RealtimeOriginPolicy) protected readonly origins?: RealtimeOriginPolicy | null,
  ) {}

  @Get('config')
  @Header('Cache-Control', 'no-store')
  async config(@Req() request: Request): Promise<CallConfig> {
    await this.customer(request, false);
    const config = liveKitConfig(process.env);
    const enabled = this.calls.connectEnabled && config !== null;
    return enabled && config ? { enabled, maxParticipants: 2, liveKitUrl: this.roomUrl(config.url) } : { enabled: false, maxParticipants: 2 };
  }

  /** Khách gọi doanh nghiệp: `{ conversationId, media }` → cuộc gọi + thẻ vào phòng trong một lượt. */
  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async start(@Req() request: Request, @Body() body: unknown): Promise<CallStartResponse> {
    const customer = await this.customer(request, true);
    if (!liveKitConfig(process.env) || !this.calls.connectEnabled) return failure('not_supported', 'Tính năng gọi chưa được bật.');
    let ack: CallAck;
    try {
      ack = await this.calls.startConnect({ kind: 'customer', customer }, null, body, this.emitter(), 'rest');
    } catch {
      return failure('unavailable', 'Chưa gọi được, vui lòng thử lại.');
    }
    if (!ack.ok) return ack;
    try {
      return { ok: true, call: ack.call, token: await this.issueToken(customer, ack.call, 'start') };
    } catch {
      return failure('unavailable', 'Đã gọi nhưng chưa lấy được thẻ vào phòng, vui lòng thử lại.');
    }
  }

  @Get('ringing')
  @Header('Cache-Control', 'no-store')
  async ringing(@Req() request: Request): Promise<CallRingingResponse> {
    const customer = await this.customer(request, false);
    try {
      return await this.calls.customerRinging(customer);
    } catch {
      return { items: [] };
    }
  }

  /**
   * KHÁCH vào phòng họp của cuộc họp gắn hội thoại Connect (mẫu màn 14): `meetingId` = id cuộc họp Connect. Thành công: trạng thái phòng (bản của khách) + thẻ LiveKit
   * của đúng phòng đó. Phòng chưa có nhân viên: `{ ok: false, error: 'not_started' }` (giao diện chờ rồi gọi lại). Rời/nhịp tim/xin lại thẻ: `:callId/end|heartbeat|token`.
   */
  @Post('meetings/:meetingId/join')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async joinMeeting(@Req() request: Request, @Param('meetingId') meetingId: string): Promise<CallStartResponse> {
    const customer = await this.customer(request, true);
    if (!liveKitConfig(process.env) || !this.calls.connectEnabled) return failure('not_supported', 'Tính năng họp chưa được bật.');
    let ack: CallAck;
    try {
      ack = await this.calls.joinMeetingAsCustomer(customer, null, { meetingId }, this.emitter());
    } catch {
      return failure('unavailable', 'Chưa vào được phòng họp, vui lòng thử lại.');
    }
    if (!ack.ok) return ack;
    try {
      return { ok: true, call: ack.call, token: await this.issueToken(customer, ack.call, 'meeting') };
    } catch {
      return failure('unavailable', 'Đã vào phòng nhưng chưa lấy được thẻ, vui lòng thử lại.');
    }
  }

  /** "👥 Thêm người" của KHÁCH: `{ userIds?, customerIds? }` (người của chính hội thoại; công ty phải bật cho khách thêm người). Kết quả như socket `call.add`. */
  @Post(':callId/add')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async add(@Req() request: Request, @Param('callId') callId: string, @Body() body: unknown): Promise<CallAck> {
    const customer = await this.customer(request, true);
    const value = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    try {
      return await this.calls.customerAdd(customer, { callId, userIds: value['userIds'], customerIds: value['customerIds'] }, this.emitter());
    } catch {
      return failure('unavailable', 'Chưa mời thêm được, vui lòng thử lại.');
    }
  }

  @Post(':callId/accept')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async accept(@Req() request: Request, @Param('callId') callId: string): Promise<CallAcceptResponse> {
    const customer = await this.customer(request, true);
    if (!liveKitConfig(process.env) || !this.calls.connectEnabled) return failure('not_supported', 'Tính năng gọi chưa được bật.');
    let ack: CallAck;
    try {
      ack = await this.calls.customerAccept(customer, null, { callId }, this.emitter(), 'rest');
    } catch {
      return failure('unavailable', 'Chưa xử lý được cuộc gọi, vui lòng thử lại.');
    }
    // Khách đã nhận ở máy khác: 409, KHÔNG cấp thẻ.
    if (!ack.ok && ack.error === 'answered_elsewhere') throw new ConflictException({ statusCode: 409, ok: false, error: ack.error, code: ack.error, message: ack.message });
    if (!ack.ok) return ack;
    try {
      return { ok: true, call: ack.call, token: await this.issueToken(customer, ack.call, 'accept') };
    } catch {
      return failure('unavailable', 'Đã nhận cuộc gọi nhưng chưa lấy được thẻ vào phòng, vui lòng thử lại.');
    }
  }

  @Post(':callId/decline')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async decline(@Req() request: Request, @Param('callId') callId: string): Promise<CallDeclineResponse> {
    const customer = await this.customer(request, true);
    return simple(() => this.calls.customerDecline(customer, { callId }, this.emitter(), 'rest'));
  }

  @Post(':callId/end')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async end(@Req() request: Request, @Param('callId') callId: string): Promise<CallEndResponse> {
    const customer = await this.customer(request, true);
    return simple(() => this.calls.customerEnd(customer, { callId }, this.emitter(), 'rest'));
  }

  @Post(':callId/heartbeat')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async heartbeat(@Req() request: Request, @Param('callId') callId: string): Promise<CallHeartbeatResponse> {
    const customer = await this.customer(request, true);
    try {
      return await this.calls.customerHeartbeat(customer, { callId }, null, this.emitter());
    } catch {
      return failure('unavailable', 'Chưa xử lý được cuộc gọi, vui lòng thử lại.');
    }
  }

  /** Mốc đo đạc của máy khách (như `POST /api/realtime/v1/calls/:id/events`): chỉ cuộc gọi của chính khách; luôn 204. */
  @Post(':callId/events')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async events(@Req() request: Request, @Param('callId') callId: string, @Body() body: unknown): Promise<void> {
    const customer = await this.customer(request, true);
    const payload = await readJsonBody(request, body, CALL_CLIENT_EVENTS_MAX_BYTES);
    await this.calls.customerClientEvents(customer, callId, payload, this.emitter());
  }

  @Post(':callId/token')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async token(@Req() request: Request, @Param('callId') callId: string): Promise<CallTokenResponse> {
    const customer = await this.customer(request, true);
    if (!liveKitConfig(process.env)) throw new ServiceUnavailableException('Tính năng gọi chưa được cấu hình.');
    const allowed = await this.calls.customerAuthorizeToken(customer, callId);
    if (!allowed.ok) {
      if (allowed.error === 'answered_elsewhere') throw new ConflictException({ statusCode: 409, ok: false, error: allowed.error, code: allowed.error, message: allowed.message });
      if (allowed.error === 'forbidden') throw new ForbiddenException(allowed.message);
      if (allowed.error === 'not_found' || allowed.error === 'ended' || allowed.error === 'invalid') throw new NotFoundException(allowed.message);
      throw new ServiceUnavailableException(allowed.message);
    }
    return this.issueToken(customer, allowed.call, 'token');
  }

  /**
   * Khách đang gọi API: thẻ `cx1` hợp lệ + phiên còn sống. Cookie (web) thì yêu cầu ghi phải có `Origin` được phép; Bearer (app) không có Origin thì cho qua, có Origin lạ
   * thì 403. api tạm không trả lời được về phiên thì vẫn cho (thẻ đã ký, còn hạn) để cuộc gọi không rớt khi api chậm; phiên đã thu hồi (404) thì 401.
   */
  protected async customer(request: Request, write: boolean): Promise<ConnectCustomerCaller> {
    const connect = this.connect;
    if (!connect) throw new ServiceUnavailableException('Kênh khách chưa được bật.');
    const authorization = typeof request.headers.authorization === 'string' ? request.headers.authorization : '';
    const bearer = /^Bearer\s+(.+)$/i.exec(authorization)?.[1]?.trim();
    const claims = connect.claimsFrom(bearer ? undefined : readCookie(request.headers.cookie, 'ep_connect'), bearer);
    if (!claims) throw unauthorized();
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : '';
    if (origin && this.origins && !this.origins.allows(origin)) throw new ForbiddenException('Nguồn yêu cầu không được phép.');
    if (write && !bearer && !origin) throw new ForbiddenException('Nguồn yêu cầu không được phép.');
    if ((await connect.directory.sessionAlive(claims)) === 'dead') throw unauthorized();
    return { tenantId: claims.tenantId, customerId: claims.accountId, ...(claims.sessionId ? { sessionId: claims.sessionId } : {}) };
  }

  /** Địa chỉ LiveKit trả cho máy khách: cổng khách dùng `CONNECT_LIVEKIT_URL` (nếu có). */
  protected roomUrl(fallback: string): string {
    return connectLiveKitUrl(process.env, fallback);
  }

  private emitter(): CallEmitter {
    const gateway = this.gateway;
    return gateway ? gateway.callEmitter() : { user: async () => undefined };
  }

  private async issueToken(customer: ConnectCustomerCaller, call: CallState, via: 'start' | 'accept' | 'token' | 'meeting'): Promise<CallTokenResponse> {
    const config = liveKitConfig(process.env);
    if (!config) throw new ServiceUnavailableException('Tính năng gọi chưa được cấu hình.');
    const roomName = callRoomName(customer.tenantId, call.callId);
    const token = await createCallToken(config, {
      roomName,
      identity: customer.customerId,
      // Tên trong phòng = tên khách (cuộc nhóm/phòng họp: tên của CHÍNH khách này, không phải khách chính của cuộc).
      name: connectCustomerName(call, customer.customerId),
      ttlSeconds: Math.min(callTokenTtlSeconds(process.env), CONNECT_CUSTOMER_TOKEN_TTL_SECONDS),
      external: true,
    });
    this.calls.lifecycle('call.token', { tenantId: customer.tenantId, callId: call.callId, userId: customer.customerId, via, connect: 'customer', sinceStartMs: this.calls.sinceStart(call) });
    return { url: this.roomUrl(config.url), token, roomName, identity: customer.customerId, isHost: false };
  }
}

function failure(error: Extract<CallAck, { ok: false }>['error'], message: string): Extract<CallAcceptResponse, { ok: false }> {
  return { ok: false, error, message };
}

async function simple(run: () => Promise<CallAck>): Promise<CallDeclineResponse> {
  try {
    const ack = await run();
    return ack.ok ? { ok: true } : ack;
  } catch {
    return failure('unavailable', 'Chưa xử lý được cuộc gọi, vui lòng thử lại.');
  }
}
