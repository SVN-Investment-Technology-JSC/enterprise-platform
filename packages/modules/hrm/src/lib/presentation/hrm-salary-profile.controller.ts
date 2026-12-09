import type {
  CancelEmployeeSalaryProfileRequest,
  HrmEmployeePayrollHistory,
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
import { loadEmployeePayrollHistory } from '../infrastructure/hrm-employee-payroll-history.js';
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

  /**
   * Bảng lương theo tháng của một nhân viên (mục "Bảng lương theo tháng" trong Hồ sơ lương nhân viên).
   * `hrm.payroll.read`: mọi nhân viên, mọi trạng thái lần tính. `hrm.payroll.read.unit`: chỉ nhân viên thuộc cấp và chỉ lần
   * tính đã chốt. Nhân viên tự xem lương của mình qua phiếu lương (`my-payslips`), không qua đường này. Không trả số tài khoản.
   */
  @Get('employees/:employeeId/payroll-history')
  @RequirePermission('hrm.read')
  async payrollHistory(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
  ): Promise<{ data: HrmEmployeePayrollHistory; meta: { requestId: string } }> {
    requireUuid(employeeId, 'Mã nhân viên');
    const context = await this.ctx.getContext(req, 'hrm.read');
    const denied = (message: string) =>
      new ForbiddenException({ statusCode: 403, code: 'PERMISSION_DENIED', message });
    let scope: 'company' | 'unit';
    if (this.ctx.has(context, 'hrm.payroll.read')) scope = 'company';
    else if (this.ctx.has(context, 'hrm.payroll.read.unit')) {
      const own = await this.ctx.resolveEmployee(context.pool, context.tenantId, context.principal.userId);
      if (own.employeeId === employeeId)
        throw denied('Xem lương của bạn ở mục Hồ sơ và lương → Phiếu lương.');
      const team = await loadTeamEmployeeIds(context.pool, context.tenantId, own.employeeId);
      if (!team.includes(employeeId)) throw denied('Nhân viên này không thuộc phạm vi xem bảng lương của bạn.');
      scope = 'unit';
    } else throw denied('Bạn không có quyền xem bảng lương của nhân viên.');
    const months = await loadEmployeePayrollHistory(context.pool, context.tenantId, employeeId, {
      finalizedOnly: scope === 'unit',
    });
    return { data: { scope, months }, meta: meta(req) };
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
