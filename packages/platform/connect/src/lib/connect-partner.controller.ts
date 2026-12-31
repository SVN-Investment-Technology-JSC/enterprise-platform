import { timingSafeEqual } from 'node:crypto';
import { partnerRouteAllowed, type PartnerGroupInviteBody, type PartnerJoinBody } from '@enterprise-platform/contracts-connect';
import { Body, Controller, Get, Header, HttpCode, Inject, Injectable, NotFoundException, Param, Post, Query, Req, RequestMethod, UnauthorizedException, type MiddlewareConsumer, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { requestContext } from './connect-cookies.js';
import { ConnectPartnerGroupInvites } from './connect-partner-invite.service.js';
import { markPartnerRequest, splitPartnerPath } from './connect-partner-request.js';
import { ConnectPartnerBridge } from './connect-partner.service.js';

const NO_STORE = 'no-store';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Bộ định tuyến CẦU NỐI `/api/platform/v1/connect/partner/<mã-dn>/<đường>` → route KHÁCH `/api/connect/v1/<đường>` (cùng thân, cùng phản hồi), chỉ cho các đường trong
 * `CONNECT_PARTNER_ROUTES` (chat, nhóm, mời đồng nghiệp, tạo nhóm, hồ sơ, thiết bị nhận đẩy). Thứ tự: xác thực NHÂN VIÊN (JWT RS256, 401) → đường có trong danh sách
 * (404) → chống giả mạo của NHÂN VIÊN cho request ghi (`x-csrf-token` = cookie `ep_csrf`, Bearer miễn) → dựng `CustomerPrincipal` của doanh nghiệp đó cho chính người
 * này (chưa là khách: 404, bị khoá: 403) → đánh dấu request rồi đổi đường dẫn nội bộ. Mọi kiểm tra của route khách (thành viên hội thoại, quyền cổng, giới hạn tốc độ)
 * vẫn chạy như với khách thường. Không bao giờ nhận tenant id từ client: doanh nghiệp lấy theo mã trên đường dẫn và chỉ dùng được khi có liên kết.
 */
@Injectable()
export class ConnectPartnerRouter implements NestMiddleware {
  constructor(@Inject(ConnectPartnerBridge) private readonly bridge: ConnectPartnerBridge) {}

  async use(request: Request, _response: Response, next: NextFunction): Promise<void> {
    const split = splitPartnerPath(request.originalUrl ?? request.url);
    if (!split) {
      next();
      return;
    }
    const staff = await this.bridge.staff(request);
    if (!partnerRouteAllowed(split.rest)) throw new NotFoundException('Không tìm thấy.');
    if (!SAFE_METHODS.has(request.method.toUpperCase())) this.bridge.requireCsrf(request);
    const principal = await this.bridge.principalFor(staff, split.tenantCode, requestContext(request));
    markPartnerRequest(request, principal);
    request.url = split.rewritten;
    next();
  }
}

/** Gắn bộ định tuyến cầu nối vào module (dùng chung cho module thật và kiểm thử). Tiền tố toàn cục `api` được Nest thêm vào đường của middleware. */
export function configurePartnerRouter(consumer: MiddlewareConsumer): void {
  // Chỉ các phương thức route khách dùng (GET gồm cả HEAD); không đăng ký `ALL` để không lộ CONNECT/TRACE… ở danh sách route của Express.
  const path = 'platform/v1/connect/partner/*path';
  consumer.apply(ConnectPartnerRouter).forRoutes(...[RequestMethod.GET, RequestMethod.POST, RequestMethod.PUT, RequestMethod.PATCH, RequestMethod.DELETE].map((method) => ({ path, method })));
}

/** Route riêng của cầu nối (thẻ nhân viên): nhận lời mời, xem trước lời mời, doanh nghiệp mình là khách, hội thoại gộp. */
@Controller('platform/v1/connect/partner')
export class ConnectPartnerController {
  constructor(
    @Inject(ConnectPartnerBridge) private readonly bridge: ConnectPartnerBridge,
    @Inject(ConnectPartnerGroupInvites) private readonly invites: ConnectPartnerGroupInvites,
  ) {}

  @Post('join')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async join(@Req() request: Request, @Body() body: PartnerJoinBody) {
    const staff = await this.bridge.staff(request);
    this.bridge.requireCsrf(request);
    return this.bridge.join(staff, body, requestContext(request));
  }

  @Get('preview')
  @Header('Cache-Control', NO_STORE)
  async preview(@Req() request: Request, @Query('tenantCode') tenantCode?: string, @Query('invitationCode') invitationCode?: string) {
    return this.bridge.preview(await this.bridge.staff(request), tenantCode, invitationCode, requestContext(request));
  }

  @Get('tenants')
  @Header('Cache-Control', NO_STORE)
  async tenants(@Req() request: Request) {
    return { tenants: await this.bridge.tenants(await this.bridge.staff(request)) };
  }

  @Get('conversations')
  @Header('Cache-Control', NO_STORE)
  async conversations(@Req() request: Request) {
    return this.bridge.conversations(await this.bridge.staff(request), requestContext(request));
  }

  /** Đồng nghiệp trong công ty mình (trừ chính mình) để mời vào một nhóm của doanh nghiệp mình đang là khách, kèm trạng thái với nhóm. */
  @Get('group-invite-options')
  @Header('Cache-Control', NO_STORE)
  async groupInviteOptions(@Req() request: Request, @Query('tenantCode') tenantCode?: string, @Query('conversationId') conversationId?: string) {
    return this.invites.options(await this.bridge.staff(request), tenantCode, conversationId, requestContext(request));
  }

  /** Mời đồng nghiệp vào nhóm: một link nhóm có truy vết + thông báo cho từng người ở ERP của mình (người được mời tự bấm nhận). */
  @Post('group-invite')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async groupInvite(@Req() request: Request, @Body() body: PartnerGroupInviteBody) {
    const staff = await this.bridge.staff(request);
    this.bridge.requireCsrf(request);
    return this.invites.invite(staff, body, requestContext(request));
  }
}

/** Đường NỘI BỘ (`x-service-token`; gateway chặn `/internal/v1` từ ngoài): realtime-api hỏi socket của nhân viên vào thêm phòng khách nào. */
@Controller('platform/internal/v1/connect')
export class ConnectPartnerInternalController {
  constructor(@Inject(ConnectPartnerBridge) private readonly bridge: ConnectPartnerBridge) {}

  @Get('partner-rooms/:tenantId/:userId')
  @Header('Cache-Control', NO_STORE)
  async rooms(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('userId') userId: string) {
    const expected = process.env['INTERNAL_SERVICE_TOKEN'];
    const given = request.headers['x-service-token'];
    if (!expected || typeof given !== 'string' || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      throw new UnauthorizedException('Service identity không hợp lệ.');
    }
    if (!UUID.test(tenantId) || !UUID.test(userId)) throw new NotFoundException();
    return { rooms: await this.bridge.rooms(tenantId.toLowerCase(), userId.toLowerCase()) };
  }
}
