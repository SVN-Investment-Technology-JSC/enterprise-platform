import type { ReportQuery } from '@enterprise-platform/contracts-report';
import {
  describeReportSource,
  ReportQueryError,
  runReportQuery,
  type ReportRunContext,
} from '@enterprise-platform/contracts-report/engine';
import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { Pool } from 'pg';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { HRM_REPORT_SOURCES, hrmReportSource, type HrmReportSource } from '../infrastructure/hrm-report-sources.js';

/** Quyền dùng nguồn HRM trong Báo cáo tuỳ biến. */
export const HRM_REPORT_SOURCE_PERMISSION = 'report.source.hrm';

/**
 * Nguồn dữ liệu HRM cho ứng dụng Báo cáo. Trình duyệt gọi bằng phiên của NGƯỜI XEM, nên mỗi nguồn trả đúng phần người đó
 * được xem ở HRM: quyền xem toàn công ty, phạm vi theo nhánh (cấp ở Phân quyền), hoặc chỉ của chính mình. Cần thêm quyền
 * `report.source.hrm`.
 */
@Controller('v1')
export class HrmReportSourcesController {
  constructor(private readonly ctx: HrmContextService) {}

  private async context(req: Request) {
    const context = await this.ctx.getContext(req, 'hrm.read');
    const permissions = context.principal.permissions ?? [];
    if (!permissions.includes(HRM_REPORT_SOURCE_PERMISSION) && !permissions.includes('tenant.manage'))
      throw new ForbiddenException({
        code: 'REPORT_SOURCE_FORBIDDEN',
        message: 'Bạn chưa được dùng nguồn dữ liệu Nhân sự trong Báo cáo.',
      });
    return context;
  }

  @RequirePermission('hrm.read')
  @Get('report-sources')
  async list(@Req() req: Request) {
    const context = await this.context(req);
    return { sources: HRM_REPORT_SOURCES.map((s) => describeReportSource(s, context.principal.permissions ?? [])) };
  }

  @RequirePermission('hrm.read')
  @Post('report-sources/:key/query')
  @HttpCode(200)
  async query(@Req() req: Request, @Param('key') key: string, @Body() body: ReportQuery) {
    const source = hrmReportSource(key);
    if (!source) throw new NotFoundException({ code: 'REPORT_SOURCE_NOT_FOUND', message: 'Không có nguồn dữ liệu này.' });
    const context = await this.context(req);
    const run = await this.scope(context, source);
    try {
      return await runReportQuery(context.pool as unknown as Pool, source, body ?? {}, run);
    } catch (error) {
      if (error instanceof ReportQueryError) throw new BadRequestException({ code: error.code, message: error.message });
      throw error;
    }
  }

  /** Phạm vi theo đúng luật của màn gốc: xem toàn công ty, theo nhánh được cấp, hoặc chỉ của chính mình. */
  private async scope(
    context: Awaited<ReturnType<HrmContextService['getContext']>>,
    source: HrmReportSource,
  ): Promise<ReportRunContext> {
    const permissions = context.principal.permissions ?? [];
    const base = (param: (v: unknown) => string) =>
      `d.tenant_id = ${param(context.tenantId)}::uuid${source.key === 'hrm.employees' ? ' AND d.deleted_at IS NULL' : ''}`;
    if (source.readAll.some((p) => this.ctx.has(context, p as never)))
      return { permissions, scope: base, scopeLabel: 'Toàn công ty' };
    const branch = await this.ctx.branchScope(context, source.area);
    if (branch)
      return {
        permissions,
        scope: (param) => `${base(param)} AND d.employee_id = ANY(${param(branch)}::uuid[])`,
        scopeLabel: 'Theo nhánh được cấp',
      };
    return {
      permissions,
      scope: (param) =>
        `${base(param)} AND d.employee_id IN (SELECT oe.id FROM core_schema.employees oe WHERE oe.user_id = ${param(context.principal.userId)}::uuid AND oe.deleted_at IS NULL)`,
      scopeLabel: 'Chỉ của bạn',
    };
  }
}
