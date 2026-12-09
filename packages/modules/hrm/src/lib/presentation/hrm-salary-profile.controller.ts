import type {
  CancelEmployeeSalaryProfileRequest,
  HrmSalaryOverviewResponse,
} from '@enterprise-platform/contracts-hrm';
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { loadTeamEmployeeIds } from '../infrastructure/hrm-attendance-monitor.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import {
  cancelSalaryProfile,
  listSalaryOverview,
  loadMySalary,
  salaryToday,
} from '../infrastructure/hrm-salary-profiles.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { requireUuid } from '../infrastructure/hrm-validation.js';

type HrmContext = Awaited<ReturnType<HrmContextService['getContext']>>;

const meta = (req: Request) => ({ requestId: req.headers['x-request-id'] as string });

/**
 * Phạm vi xem lương nhân viên khác: toàn công ty (`hrm.salary.read`, trả `null`) hoặc chỉ nhân viên thuộc cấp theo sơ đồ tổ
 * chức (`hrm.salary.read.unit`). Không có quyền nào thì 403.
 */
export async function salaryViewScope(
  ctx: HrmContextService,
  req: Request,
): Promise<{ context: HrmContext; employeeIds: readonly string[] | null }> {
  const context = await ctx.getContext(req, 'hrm.read');
  if (ctx.has(context, 'hrm.salary.read')) return { context, employeeIds: null };
  if (!ctx.has(context, 'hrm.salary.read.unit'))
    throw new ForbiddenException({
      statusCode: 403,
      code: 'PERMISSION_DENIED',
      message: 'Bạn không có quyền xem mức lương của nhân viên.',
    });
  const own = await ctx.resolveEmployee(context.pool, context.tenantId, context.principal.userId);
  return { context, employeeIds: await loadTeamEmployeeIds(context.pool, context.tenantId, own.employeeId) };
}

/**
 * Mức lương theo thời gian: mức lương của tôi, danh sách mức lương nhân viên theo phạm vi quyền và huỷ lần thay đổi lương nhập
 * sai. Thêm thay đổi lương vẫn ở `POST employees/:id/salary-profiles` (HrmSalaryController).
 */
@Controller('v1')
export class HrmSalaryProfileController {
  constructor(private readonly ctx: HrmContextService) {}

  @Get('my-salary')
  @RequirePermission('hrm.self.salary')
  async mySalary(@Req() req: Request) {
    const context = await this.ctx.getContext(req, 'hrm.self.salary');
    const own = await this.ctx.resolveEmployee(context.pool, context.tenantId, context.principal.userId);
    return {
      data: await loadMySalary(context.pool, context.tenantId, own.employeeId, salaryToday()),
      meta: meta(req),
    };
  }

  @Get('salary-overview')
  @RequirePermission('hrm.read')
  async overview(
    @Req() req: Request,
    @Query('search') search?: string,
    @Query('unitId') unitId?: string,
    @Query('includeInactive') includeInactive?: string,
    @Query('sort') sort?: string,
    @Query('direction') direction?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<HrmSalaryOverviewResponse & { meta: { requestId: string } }> {
    const { context, employeeIds } = await salaryViewScope(this.ctx, req);
    const result = await listSalaryOverview(context.pool, context.tenantId, {
      employeeIds,
      search,
      unitId,
      includeInactive: includeInactive === '1' || includeInactive === 'true',
      sort,
      direction,
      page: Number(page),
      pageSize: Number(pageSize),
      today: salaryToday(),
    });
    return {
      data: result.rows,
      meta: { ...result.meta, scope: employeeIds ? 'unit' : 'company', ...meta(req) },
    };
  }

  @Post('salary-profiles/:id/cancel')
  @RequirePermission('hrm.salary.manage')
  async cancel(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: CancelEmployeeSalaryProfileRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.salary.manage');
    requireUuid(id, 'Mã hồ sơ lương');
    const result = await hrmTransaction(pool, (db) =>
      cancelSalaryProfile(db, tenantId, principal.userId, id, body?.reason),
    );
    return { data: result, meta: meta(req) };
  }
}
