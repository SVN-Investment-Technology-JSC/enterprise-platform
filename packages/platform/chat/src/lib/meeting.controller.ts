import { TenantCoreAccess, TenantLimitGate } from '@enterprise-platform/platform-identity';
import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Optional, Param, Patch, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { MeetingService } from './meeting.service.js';

/**
 * Họp bằng link (docs/meeting-link-api.md). Mọi người dùng doanh nghiệp đều dùng được, không cần quyền phân hệ nào; ghi (tạo, thu hồi) cần mã CSRF.
 * Đọc theo mã (`by-code`) là đường realtime-api dùng để kiểm cuộc họp thuộc công ty của người vào.
 */
@Controller('platform')
export class MeetingController {
  constructor(
    private readonly access: TenantCoreAccess,
    @Inject(MeetingService) private readonly meetings: MeetingService,
    /** Hạn mức theo gói; vắng (test) thì không chặn gì. */
    @Optional() @Inject(TenantLimitGate) private readonly limits?: Pick<TenantLimitGate, 'assertFeature'>,
  ) {}

  @Post('v1/meetings')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@Req() request: Request, @Body() body: unknown) {
    const principal = await this.writer(request);
    // Tạo phòng họp / link cần `feature.meeting_link`; tính năng tắt thì 403 `TENANT_FEATURE_DISABLED`, chưa ghi gì.
    await this.limits?.assertFeature(principal.tenantId, 'feature.meeting_link');
    return this.meetings.create(principal, body);
  }

  /** Route tĩnh, đặt trước `by-code/:code`. */
  @Get('v1/meetings/mine')
  @Header('Cache-Control', 'no-store')
  async mine(@Req() request: Request) {
    return this.meetings.mine(await this.access.principal(request));
  }

  @Get('v1/meetings/by-code/:code')
  @Header('Cache-Control', 'no-store')
  async byCode(@Req() request: Request, @Param('code') code: string) {
    return this.meetings.byCode(await this.access.principal(request), code);
  }

  @Delete('v1/meetings/:id')
  @Header('Cache-Control', 'no-store')
  async revoke(@Req() request: Request, @Param('id') id: string) {
    return this.meetings.revoke(await this.writer(request), id);
  }

  /** Bật/tắt cho khách vào họp (chỉ người tạo). Bật cần `feature.meeting_link` như khi tạo. */
  @Patch('v1/meetings/:id')
  @Header('Cache-Control', 'no-store')
  async update(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const principal = await this.writer(request);
    await this.limits?.assertFeature(principal.tenantId, 'feature.meeting_link');
    return this.meetings.update(principal, id, body);
  }

  /**
   * Đường NỘI BỘ cho realtime-api: cuộc họp khách được vào. Gateway nginx chặn mọi `/api/<dịch vụ>/internal/v1` từ ngoài; ở đây vẫn đòi
   * `x-service-token` (thiếu biến môi trường thì từ chối hết).
   */
  @Get('internal/v1/meetings/guest/:tenantId/:code')
  @Header('Cache-Control', 'no-store')
  async guest(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('code') code: string) {
    const expected = process.env['INTERNAL_SERVICE_TOKEN'];
    if (!expected || request.headers['x-service-token'] !== expected) throw new UnauthorizedException('Service identity không hợp lệ.');
    return this.meetings.guestLookup(tenantId, code);
  }

  private async writer(request: Request) {
    const principal = await this.access.principal(request);
    this.access.requireCsrf(request);
    return principal;
  }
}
