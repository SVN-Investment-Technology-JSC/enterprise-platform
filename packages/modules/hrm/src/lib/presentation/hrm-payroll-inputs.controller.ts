import type { SaveHrmPayrollVariableInputsPayload } from '@enterprise-platform/contracts-hrm';
import { Body, Controller, ForbiddenException, Get, Param, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { getEmployeeVariableInputYear } from '../infrastructure/hrm-employee-variable-input-year.js';
import { loadTeamEmployeeIds } from '../infrastructure/hrm-attendance-monitor.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { payrollPrecheck } from '../infrastructure/hrm-payroll-precheck.js';
import {
  getVariableInputSheet,
  listEmployeeVariableInputs,
  saveVariableInputs,
} from '../infrastructure/hrm-payroll-variable-inputs.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { requireUuid } from '../infrastructure/hrm-validation.js';

type HrmContext = Awaited<ReturnType<HrmContextService['getContext']>>;

const READ = 'hrm.payroll.read';
const INPUT = 'hrm.payroll.input';
const READ_UNIT = 'hrm.payroll.read.unit';

const meta = (req: Request) => ({ requestId: req.headers['x-request-id'] as string });
const denied = (message: string) => new ForbiddenException({ statusCode: 403, code: 'PERMISSION_DENIED', message });

/**
 * Kết nối chấm công với tính lương (GĐ4): kiểm tra trước khi tính, số nhập theo tháng (%KPI, số tiền thực tế).
 * Mọi route có `@RequirePermission`; handler kiểm chi tiết (đọc hoặc nhập; thuộc cấp theo sơ đồ tổ chức).
 */
@Controller('v1')
export class HrmPayrollInputController {
  constructor(private readonly ctx: HrmContextService) {}

  /** Đọc bảng nhập: `hrm.payroll.read` hoặc `hrm.payroll.input`. */
  private async readContext(req: Request): Promise<HrmContext> {
    const context = await this.ctx.getContext(req, 'hrm.read');
    if (!this.ctx.has(context, READ) && !this.ctx.has(context, INPUT))
      throw denied('Bạn không có quyền xem số nhập của kỳ lương');
    return context;
  }

  @Get('payroll-periods/:id/precheck')
  @RequirePermission(READ)
  async precheck(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId } = await this.ctx.getContext(req, READ);
    return { data: await payrollPrecheck(pool, tenantId, requireUuid(id, 'Kỳ lương')), meta: meta(req) };
  }

  @Get('payroll-variable-inputs')
  @RequirePermission(READ)
  async sheet(@Req() req: Request, @Query('month') month: string) {
    const { pool, tenantId } = await this.readContext(req);
    return { data: await getVariableInputSheet(pool, tenantId, month), meta: meta(req) };
  }

  /** Ghi theo lô; `value: null` xoá. Tháng đã chốt lương: 409. Lần tính chưa chốt của tháng về DRAFT. */
  @Put('payroll-variable-inputs')
  @RequirePermission(INPUT)
  async save(@Req() req: Request, @Body() body: SaveHrmPayrollVariableInputsPayload) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, INPUT);
    return {
      data: await hrmTransaction(pool, (db) => saveVariableInputs(db, tenantId, principal.userId, body)),
      meta: meta(req),
    };
  }

  /**
   * Số nhập theo tháng của một nhân viên trong năm (hồ sơ lương nhân viên).
   * `hrm.payroll.read` / `hrm.payroll.input`: mọi nhân viên; `hrm.payroll.read.unit`: chính mình và nhân viên thuộc cấp.
   */
  @Get('employees/:id/variable-inputs')
  @RequirePermission(READ_UNIT)
  async employeeInputs(@Req() req: Request, @Param('id') employeeId: string, @Query('year') year: string) {
    const { context, id } = await this.employeeScope(req, employeeId);
    return { data: await listEmployeeVariableInputs(context.pool, context.tenantId, id, year), meta: meta(req) };
  }

  /**
   * Bảng "Thưởng và phát sinh theo tháng" của hồ sơ lương nhân viên: số đã nhập, khoản cần nhập theo chính sách từng tháng và
   * tháng đã khoá. Cùng phạm vi xem với `employees/:id/variable-inputs`; ghi qua `PUT payroll-variable-inputs`.
   */
  @Get('employees/:id/variable-inputs/year')
  @RequirePermission(READ_UNIT)
  async employeeInputYear(@Req() req: Request, @Param('id') employeeId: string, @Query('year') year: string) {
    const { context, id } = await this.employeeScope(req, employeeId);
    return { data: await getEmployeeVariableInputYear(context.pool, context.tenantId, id, year), meta: meta(req) };
  }

  /** `hrm.payroll.read` / `hrm.payroll.input`: mọi nhân viên; `hrm.payroll.read.unit`: chính mình và nhân viên thuộc cấp. */
  private async employeeScope(req: Request, employeeId: string): Promise<{ context: HrmContext; id: string }> {
    const context = await this.ctx.getContext(req, 'hrm.read');
    const id = requireUuid(employeeId, 'Nhân viên');
    if (!this.ctx.has(context, READ) && !this.ctx.has(context, INPUT)) {
      if (!this.ctx.has(context, READ_UNIT)) throw denied('Bạn không có quyền xem số nhập lương');
      const own = await this.ctx.resolveEmployee(context.pool, context.tenantId, context.principal.userId);
      const team = await loadTeamEmployeeIds(context.pool, context.tenantId, own.employeeId);
      if (id !== own.employeeId && !team.includes(id)) throw denied('Nhân viên này không thuộc phạm vi của bạn');
    }
    return { context, id };
  }
}
