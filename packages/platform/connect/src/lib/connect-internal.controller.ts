import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Header, Inject, NotFoundException, Param, Query, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectCustomerService } from './connect-customer.service.js';

/**
 * Đường NỘI BỘ cho realtime-api (`x-service-token`; gateway nginx chặn `/internal/v1` từ ngoài): ai nhận tín hiệu "đang nhập" của một người trong hội thoại.
 * Chỉ trả khi người gọi thật sự là thành viên hội thoại.
 */
@Controller('platform')
export class ConnectInternalController {
  constructor(@Inject(ConnectCustomerService) private readonly customers: ConnectCustomerService) {}

  @Get('internal/v1/connect/typing/:tenantId/:conversationId')
  @Header('Cache-Control', 'no-store')
  async typing(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('conversationId') conversationId: string, @Query('customerId') customerId?: string) {
    const expected = process.env['INTERNAL_SERVICE_TOKEN'];
    const given = request.headers['x-service-token'];
    if (!expected || typeof given !== 'string' || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      throw new UnauthorizedException('Service identity không hợp lệ.');
    }
    if (!/^[0-9a-f-]{36}$/i.test(tenantId) || !customerId || !/^[0-9a-f-]{36}$/i.test(customerId)) throw new NotFoundException();
    const result = await this.customers.typingRecipients(tenantId.toLowerCase(), 'customer', customerId.toLowerCase(), conversationId);
    if (!result) throw new NotFoundException();
    return result;
  }
}
