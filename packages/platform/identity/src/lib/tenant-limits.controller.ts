import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { TenantLimitGate } from './tenant-limit-gate.js';
import { TenantLimitsService } from './tenant-limits.js';

/**
 * Hạn mức và tính năng của tenant cho các phân hệ (service token): dung lượng tệp, kiểm tra trước khi tạo mới, tính năng bật/tắt.
 * Hình dạng `GET tenant-limits/:tenantId` giữ nguyên cho phân hệ cũ (chỉ thêm trường).
 */
@Controller('platform')
export class TenantLimitsController {
  constructor(
    @Inject(TenantLimitsService) private readonly limits: TenantLimitsService,
    @Inject(TenantLimitGate) private readonly gate: TenantLimitGate,
  ) {}

  @Get('internal/v1/tenant-limits/:tenantId')
  async tenantLimits(@Req() request: Request, @Param('tenantId') tenantId: string) {
    this.requireService(request);
    const limits = await this.limits.limits(tenantId);
    if (!limits) throw new NotFoundException({ code: 'TENANT_NOT_FOUND' });
    return limits;
  }

  /** Phân hệ hỏi "được thêm N đơn vị không"; Platform tự đếm mức dùng. Trả 200 cả khi `allowed=false` (phân hệ tự ném 402). */
  @Post('internal/v1/tenant-limits/:tenantId/check')
  @HttpCode(200)
  async check(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() body: { resourceKey?: unknown; adding?: unknown }) {
    this.requireService(request);
    const result = await this.gate.check(tenantId, body ?? {});
    if (!result) throw new NotFoundException({ code: 'TENANT_NOT_FOUND' });
    return result;
  }

  @Get('internal/v1/tenant-features/:tenantId/:featureKey')
  async feature(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('featureKey') featureKey: string) {
    this.requireService(request);
    const result = await this.gate.feature(tenantId, featureKey);
    if (!result) throw new NotFoundException({ code: 'TENANT_NOT_FOUND' });
    return result;
  }

  private requireService(request: Request): void {
    if (
      !process.env.INTERNAL_SERVICE_TOKEN ||
      request.headers['x-service-token'] !== process.env.INTERNAL_SERVICE_TOKEN
    ) {
      throw new UnauthorizedException('Service identity không hợp lệ.');
    }
  }
}
