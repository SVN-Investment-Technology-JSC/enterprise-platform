import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Header, HttpCode, Inject, NotFoundException, Param, Query, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectAuthService } from './connect-auth.service.js';
import { ConnectCustomerService } from './connect-customer.service.js';

/**
 * Đường NỘI BỘ cho realtime-api (`x-service-token`; gateway nginx chặn `/internal/v1` từ ngoài): ai nhận tín hiệu "đang nhập" của một người trong hội thoại.
 * Chỉ trả khi người gọi thật sự là thành viên hội thoại.
 */
@Controller('platform')
export class ConnectInternalController {
  constructor(
    @Inject(ConnectCustomerService) private readonly customers: ConnectCustomerService,
    @Inject(ConnectAuthService) private readonly auth: ConnectAuthService,
  ) {}

  private authorize(request: Request): void {
    const expected = process.env['INTERNAL_SERVICE_TOKEN'];
    const given = request.headers['x-service-token'];
    if (!expected || typeof given !== 'string' || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      throw new UnauthorizedException('Service identity không hợp lệ.');
    }
  }

  /** Phiên khách còn sống không (socket khách xác thực lại định kỳ). 204 = còn; 404 = đã thu hồi/hết hạn/bị chặn/tính năng tắt. */
  @Get('internal/v1/connect/session/:tenantId/:accountId/:sessionId')
  @HttpCode(204)
  async session(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('accountId') accountId: string, @Param('sessionId') sessionId: string): Promise<void> {
    this.authorize(request);
    if (![tenantId, accountId, sessionId].every((v) => /^[0-9a-f-]{36}$/i.test(v)) || !(await this.auth.sessionAlive(tenantId.toLowerCase(), accountId.toLowerCase(), sessionId.toLowerCase()))) throw new NotFoundException();
  }

  @Get('internal/v1/connect/typing/:tenantId/:conversationId')
  @Header('Cache-Control', 'no-store')
  async typing(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('conversationId') conversationId: string, @Query('customerId') customerId?: string) {
    this.authorize(request);
    if (!/^[0-9a-f-]{36}$/i.test(tenantId) || !customerId || !/^[0-9a-f-]{36}$/i.test(customerId)) throw new NotFoundException();
    const result = await this.customers.typingRecipients(tenantId.toLowerCase(), customerId.toLowerCase(), conversationId);
    if (!result) throw new NotFoundException();
    return result;
  }
}
