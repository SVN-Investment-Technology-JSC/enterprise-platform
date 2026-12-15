import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Delete, Get, Inject, Param, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ReportService } from './report.service.js';

/**
 * Báo cáo tuỳ biến của core (`/api/platform/v1/reports`): lưu, liệt kê, chia sẻ, ghim. Số liệu không đi qua đây:
 * trình duyệt hỏi thẳng nguồn của từng phân hệ bằng phiên người xem. Request ghi phải có mã CSRF.
 */
@Controller('platform/v1/reports')
export class ReportController {
  constructor(
    private readonly access: TenantCoreAccess,
    @Inject(ReportService) private readonly reports: ReportService,
  ) {}

  private async writer(request: Request) {
    this.access.requireCsrf(request);
    return this.access.authorizedPrincipal(request);
  }

  @Get('capabilities')
  async capabilities(@Req() request: Request) {
    return this.reports.capabilities(await this.access.authorizedPrincipal(request));
  }

  @Get('options')
  async options(@Req() request: Request) {
    return this.reports.options(await this.access.authorizedPrincipal(request));
  }

  @Get()
  async list(@Req() request: Request) {
    return { reports: await this.reports.list(await this.access.authorizedPrincipal(request)) };
  }

  @Get(':id')
  async detail(@Req() request: Request, @Param('id') id: string) {
    return this.reports.detail(await this.access.authorizedPrincipal(request), id);
  }

  @Post()
  async create(@Req() request: Request, @Body() body: unknown) {
    return this.reports.create(await this.writer(request), body);
  }

  @Put(':id')
  async update(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.reports.update(await this.writer(request), id, body);
  }

  @Delete(':id')
  async remove(@Req() request: Request, @Param('id') id: string) {
    return this.reports.remove(await this.writer(request), id);
  }

  @Put(':id/shares')
  async shares(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return { shares: await this.reports.setShares(await this.writer(request), id, body) };
  }

  @Put(':id/pin')
  async pin(@Req() request: Request, @Param('id') id: string, @Body() body: { pinned?: unknown }) {
    return this.reports.pin(await this.writer(request), id, body?.pinned === true);
  }
}
