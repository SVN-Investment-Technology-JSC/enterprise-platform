import { timingSafeEqual } from 'node:crypto';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Controller, Get, Header, Inject, NotFoundException, Param, Query, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectCallService, type ConnectCallTargetResponse } from './connect-call.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "Ai gọi được ai" cho cuộc gọi thoại/video giữa khách và nhân viên (realtime-api hỏi; hợp đồng `ERP-local/connect-goi-hop-dong.md`).
 * - Nhân viên: `GET platform/v1/connect/chat/conversations/:id/call-target` bằng COOKIE của chính họ (quyền + phạm vi như mọi đường đọc; ngoài phạm vi 404).
 * - Khách: `GET platform/internal/v1/connect/calls/target/:tenantId/:conversationId?customerId=` bằng mã dịch vụ (gateway chặn `/internal/v1` từ ngoài). Danh sách
 *   nhân viên đổ chuông chỉ đi tới realtime-api, không bao giờ tới khách.
 */
@Controller('platform')
export class ConnectCallController {
  constructor(
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(ConnectCallService) private readonly calls: ConnectCallService,
  ) {}

  @Get('v1/connect/chat/conversations/:id/call-target')
  @Header('Cache-Control', 'no-store')
  async staffTarget(@Req() request: Request, @Param('id') id: string): Promise<ConnectCallTargetResponse> {
    const principal = await this.access.authorizedPrincipal(request);
    if (!UUID.test(id)) throw new NotFoundException('Không tìm thấy hội thoại.');
    return this.calls.staffTarget(principal, id.toLowerCase());
  }

  @Get('internal/v1/connect/calls/target/:tenantId/:conversationId')
  @Header('Cache-Control', 'no-store')
  async customerTarget(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('conversationId') conversationId: string,
    @Query('customerId') customerId?: string,
  ): Promise<ConnectCallTargetResponse> {
    authorizeService(request);
    if (!UUID.test(tenantId) || !UUID.test(conversationId) || !customerId || !UUID.test(customerId)) throw new NotFoundException();
    return this.calls.customerTarget(tenantId.toLowerCase(), customerId.toLowerCase(), conversationId.toLowerCase());
  }
}

function authorizeService(request: Request): void {
  const expected = process.env['INTERNAL_SERVICE_TOKEN'];
  const given = request.headers['x-service-token'];
  if (!expected || typeof given !== 'string' || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    throw new UnauthorizedException('Service identity không hợp lệ.');
  }
}
