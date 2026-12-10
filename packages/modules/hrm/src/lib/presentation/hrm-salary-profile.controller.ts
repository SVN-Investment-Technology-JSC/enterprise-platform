import type {
  CancelEmployeeSalaryProfileRequest,
  HrmEmployeePayrollHistory,
  HrmSalaryOverviewResponse,
  HrmSalaryColumnConfig,
  HrmSalaryFormulaTestResult,
  HrmSalaryTableAllowanceResult,
  HrmSalaryTableResponse,
  SaveHrmSalaryColumnsPayload,
  SaveHrmSalaryTableAllowancesPayload,
  TestHrmSalaryFormulaPayload,
} from '@enterprise-platform/contracts-hrm';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  Param,
  Post,
  Put,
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
import { listPayItems } from '../infrastructure/hrm-pay-policies.js';
import {
  applySalaryTableAllowances,
  listSalaryTable,
  loadSalaryColumnConfig,
  saveSalaryColumnConfig,
  testSalaryFormula,
} from '../infrastructure/hrm-salary-table.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { requireDate, requireUuid } from '../infrastructure/hrm-validation.js';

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
   * Bảng "Mức lương nhân viên": mỗi nhân viên một dòng, mức lương hôm nay, thay đổi sắp tới, phụ cấp đang áp, cơ sở đóng bảo
   * hiểm, người phụ thuộc. Phạm vi như `salary-overview` (toàn công ty hoặc nhân viên thuộc cấp).
   */
  @Get('salary-table')
  @RequirePermission('hrm.read')
  async table(@Req() req: Request): Promise<HrmSalaryTableResponse & { meta: { requestId: string } }> {
    const { context, employeeIds } = await salaryViewScope(this.ctx, req);
    const result = await listSalaryTable(context.pool, context.tenantId, { employeeIds, today: salaryToday() });
    return {
      data: result.rows,
      meta: { ...result.meta, scope: employeeIds ? 'unit' : 'company', ...meta(req) },
    };
  }

  /** Mẫu cột của bảng (đã lưu hoặc mặc định). Cùng quyền xem lương như bảng. */
  @Get('salary-table/columns')
  @RequirePermission('hrm.read')
  async columns(@Req() req: Request): Promise<{ data: HrmSalaryColumnConfig; meta: { requestId: string } }> {
    const { context } = await salaryViewScope(this.ctx, req);
    const items = await listPayItems(context.pool, context.tenantId);
    return { data: await loadSalaryColumnConfig(context.pool, context.tenantId, items), meta: meta(req) };
  }

  /** Lưu mẫu cột thành phiên bản mới (cần quyền cấu hình lương). */
  @Put('salary-table/columns')
  @RequirePermission('hrm.payroll.configure')
  async saveColumns(
    @Req() req: Request,
    @Body() body: SaveHrmSalaryColumnsPayload,
  ): Promise<{ data: HrmSalaryColumnConfig; meta: { requestId: string } }> {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.payroll.configure');
    const items = await listPayItems(pool, tenantId);
    const data = await hrmTransaction(pool, (db) => saveSalaryColumnConfig(db, tenantId, principal.userId, body?.columns, items));
    return { data, meta: meta(req) };
  }

  /** Thử công thức với số mẫu, cùng engine tính cột. */
  @Post('salary-table/columns/test')
  @RequirePermission('hrm.payroll.configure')
  async testColumn(
    @Req() req: Request,
    @Body() body: TestHrmSalaryFormulaPayload,
  ): Promise<{ data: HrmSalaryFormulaTestResult; meta: { requestId: string } }> {
    await this.ctx.getContext(req, 'hrm.payroll.configure');
    return { data: testSalaryFormula(body?.formula, body?.variables), meta: meta(req) };
  }

  /**
   * Nhập phụ cấp ngay trong bảng: mỗi số là một dòng chính sách cấp Nhân viên (số tiền cố định, có hiệu lực theo ngày) nên đi vào
   * bảng lương đúng như ngoại lệ chính sách. Mỗi nhân viên một transaction: lỗi của người này không chặn người khác.
   */
  @Put('salary-table/allowances')
  @RequirePermission('hrm.salary.manage')
  async saveAllowances(
    @Req() req: Request,
    @Body() body: SaveHrmSalaryTableAllowancesPayload,
  ): Promise<{ data: HrmSalaryTableAllowanceResult[]; meta: { requestId: string } }> {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.salary.manage');
    const effectiveFrom = requireDate(body?.effectiveFrom, 'Ngày áp dụng');
    const changes = body?.changes;
    if (!Array.isArray(changes) || !changes.length || changes.length > 500)
      throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: 'Gửi từ 1 đến 500 thay đổi.' });
    const byEmployee = new Map<string, { payItemId: string; amount: number | null }[]>();
    for (const change of changes) {
      const amount = change?.amount === null || change?.amount === undefined ? null : Number(change.amount);
      if (amount !== null && !Number.isFinite(amount))
        throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: 'Số tiền không hợp lệ.' });
      const employeeId = requireUuid(change?.employeeId, 'Mã nhân viên');
      const payItemId = requireUuid(change?.payItemId, 'Khoản phụ cấp');
      const list = byEmployee.get(employeeId) ?? [];
      list.push({ payItemId, amount });
      byEmployee.set(employeeId, list);
    }
    const results: HrmSalaryTableAllowanceResult[] = [];
    for (const [employeeId, list] of byEmployee) {
      try {
        const done = await hrmTransaction(pool, (db) =>
          applySalaryTableAllowances(db, tenantId, principal.userId, employeeId, list, effectiveFrom),
        );
        for (const change of list)
          results.push({ employeeId, payItemId: change.payItemId, status: done.get(change.payItemId) ?? 'UNCHANGED', message: null });
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        const response = error.getResponse() as { message?: string | string[] };
        const message = Array.isArray(response?.message) ? response.message.join('; ') : (response?.message ?? error.message);
        for (const change of list) results.push({ employeeId, payItemId: change.payItemId, status: 'FAILED', message });
      }
    }
    return { data: results, meta: meta(req) };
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
