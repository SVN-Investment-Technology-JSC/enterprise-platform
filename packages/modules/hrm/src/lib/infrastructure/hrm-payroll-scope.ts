import type { Request } from 'express';
import { loadTeamEmployeeIds } from './hrm-attendance-monitor.js';
import type { HrmContextService } from './hrm-context.service.js';
import { forbiddenPayrollView } from './hrm-payroll-review.js';

type HrmContext = Awaited<ReturnType<HrmContextService['getContext']>>;

/**
 * Phạm vi xem bảng lương:
 * - `hrm.payroll.read`: toàn tenant như cũ (`employeeIds = null`);
 * - `hrm.payroll.read.unit`: chỉ lần tính đã chốt, chỉ nhân viên thuộc cấp theo sơ đồ tổ chức (kèm chính mình),
 *   không có số tài khoản ngân hàng, không có snapshot tính toán.
 * Không có quyền nào thì 403.
 */
export async function payrollViewScope(
  ctx: HrmContextService,
  req: Request,
): Promise<{ context: HrmContext; employeeIds: readonly string[] | null }> {
  const context = await ctx.getContext(req, 'hrm.read');
  if (ctx.has(context, 'hrm.payroll.read')) return { context, employeeIds: null };
  if (!ctx.has(context, 'hrm.payroll.read.unit')) throw forbiddenPayrollView();
  const own = await ctx.resolveEmployee(context.pool, context.tenantId, context.principal.userId);
  const team = await loadTeamEmployeeIds(context.pool, context.tenantId, own.employeeId);
  return { context, employeeIds: [own.employeeId, ...team] };
}
