import type {
  AddHrmPayrollEmployeeGroupMemberPayload,
  CancelHrmPayPolicyAssignmentPayload,
  CreateHrmPayItemPayload,
  CreateHrmPayPolicyAssignmentPayload,
  CreateHrmPayPolicyPayload,
  CreateHrmPayPolicyTemplatePayload,
  CreateHrmPayPolicyVersionPayload,
  CreateHrmPayrollEmployeeGroupPayload,
  UpdateHrmPayItemPayload,
  UpdateHrmPayPolicyAssignmentPayload,
  UpdateHrmPayPolicyPayload,
  UpdateHrmPayPolicyVersionPayload,
  UpdateHrmPayrollEmployeeGroupMemberPayload,
  UpdateHrmPayrollEmployeeGroupPayload,
} from '@enterprise-platform/contracts-hrm';
import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { Pool, PoolClient } from 'pg';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { loadTeamEmployeeIds } from '../infrastructure/hrm-attendance-monitor.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import {
  addPayPolicyVersion,
  addPayrollEmployeeGroupMember,
  cancelPayPolicyAssignment,
  createPayItem,
  createPayPolicy,
  createPayPolicyAssignment,
  createPayPolicyFromTemplate,
  createPayrollEmployeeGroup,
  getPayPolicy,
  listPayItems,
  listPayPolicies,
  listPayPolicyAssignments,
  listPayPolicyScopeOptions,
  listPayrollEmployeeGroups,
  previewPayPolicy,
  removePayrollEmployeeGroupMember,
  updatePayItem,
  updatePayPolicy,
  updatePayPolicyAssignment,
  updatePayPolicyVersion,
  updatePayrollEmployeeGroup,
  updatePayrollEmployeeGroupMember,
} from '../infrastructure/hrm-pay-policies.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { requireUuid } from '../infrastructure/hrm-validation.js';

const READ = 'hrm.payroll.policy.read';
const MANAGE = 'hrm.payroll.policy.manage';

const meta = (req: Request) => ({ requestId: req.headers['x-request-id'] as string });

/**
 * Chính sách lương chọn sẵn (GĐ3): khoản lương, chính sách và phiên bản, phạm vi áp dụng, nhóm nhân viên, xem thử.
 * Quyền riêng `hrm.payroll.policy.read/.manage`, không mở bảng lương (hrm.payroll.read).
 * Mọi thao tác ghi: audit, đưa lần tính chưa chốt trong khoảng ngày bị ảnh hưởng về DRAFT, chạm kỳ đã chốt thì chặn.
 */
@Controller('v1')
export class HrmPayPolicyController {
  constructor(private readonly ctx: HrmContextService) {}

  private async write<T>(req: Request, work: (db: PoolClient, tenantId: string, actorId: string) => Promise<T>) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, MANAGE);
    return { data: await hrmTransaction(pool, (db) => work(db, tenantId, principal.userId)), meta: meta(req) };
  }

  private async read<T>(req: Request, work: (pool: Pool, tenantId: string) => Promise<T>) {
    const { pool, tenantId } = await this.ctx.getContext(req, READ);
    return { data: await work(pool, tenantId), meta: meta(req) };
  }

  // ---- Khoản lương ----

  @Get('pay-items')
  @RequirePermission(READ)
  items(@Req() req: Request) {
    return this.read(req, (pool, tenantId) => listPayItems(pool, tenantId));
  }

  @Post('pay-items')
  @RequirePermission(MANAGE)
  createItem(@Req() req: Request, @Body() body: CreateHrmPayItemPayload) {
    return this.write(req, (db, tenantId, actor) => createPayItem(db, tenantId, actor, body));
  }

  @Patch('pay-items/:id')
  @RequirePermission(MANAGE)
  updateItem(@Req() req: Request, @Param('id') id: string, @Body() body: UpdateHrmPayItemPayload) {
    return this.write(req, (db, tenantId, actor) => updatePayItem(db, tenantId, actor, id, body ?? {}));
  }

  // ---- Chính sách ----

  @Get('pay-policies')
  @RequirePermission(READ)
  policies(@Req() req: Request) {
    return this.read(req, (pool, tenantId) => listPayPolicies(pool, tenantId));
  }

  @Get('pay-policies/:id')
  @RequirePermission(READ)
  policy(@Req() req: Request, @Param('id') id: string) {
    return this.read(req, (pool, tenantId) => getPayPolicy(pool, tenantId, id));
  }

  @Post('pay-policies')
  @RequirePermission(MANAGE)
  createPolicy(@Req() req: Request, @Body() body: CreateHrmPayPolicyPayload) {
    return this.write(req, (db, tenantId, actor) => createPayPolicy(db, tenantId, actor, body));
  }

  /** "Tạo nhanh từ mẫu": khoản mẫu + "Chính sách chung" + phân công Toàn công ty. */
  @Post('pay-policies/templates')
  @RequirePermission(MANAGE)
  createFromTemplate(@Req() req: Request, @Body() body: CreateHrmPayPolicyTemplatePayload) {
    return this.write(req, (db, tenantId, actor) => createPayPolicyFromTemplate(db, tenantId, actor, body));
  }

  @Patch('pay-policies/:id')
  @RequirePermission(MANAGE)
  updatePolicy(@Req() req: Request, @Param('id') id: string, @Body() body: UpdateHrmPayPolicyPayload) {
    return this.write(req, (db, tenantId, actor) => updatePayPolicy(db, tenantId, actor, id, body ?? {}));
  }

  @Post('pay-policies/:id/versions')
  @RequirePermission(MANAGE)
  addVersion(@Req() req: Request, @Param('id') id: string, @Body() body: CreateHrmPayPolicyVersionPayload) {
    return this.write(req, (db, tenantId, actor) => addPayPolicyVersion(db, tenantId, actor, id, body));
  }

  @Patch('pay-policies/:id/versions/:versionId')
  @RequirePermission(MANAGE)
  updateVersion(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('versionId') versionId: string,
    @Body() body: UpdateHrmPayPolicyVersionPayload,
  ) {
    return this.write(req, (db, tenantId, actor) => updatePayPolicyVersion(db, tenantId, actor, id, versionId, body));
  }

  // ---- Phạm vi áp dụng ----

  @Get('pay-policy-assignments')
  @RequirePermission(READ)
  assignments(@Req() req: Request) {
    return this.read(req, (pool, tenantId) => listPayPolicyAssignments(pool, tenantId));
  }

  /** Đơn vị, chức vụ, nhân viên để chọn đối tượng phân công. */
  @Get('pay-policy-scope-options')
  @RequirePermission(READ)
  scopeOptions(@Req() req: Request) {
    return this.read(req, (pool, tenantId) => listPayPolicyScopeOptions(pool, tenantId));
  }

  @Post('pay-policy-assignments')
  @RequirePermission(MANAGE)
  assign(@Req() req: Request, @Body() body: CreateHrmPayPolicyAssignmentPayload) {
    return this.write(req, (db, tenantId, actor) => createPayPolicyAssignment(db, tenantId, actor, body));
  }

  @Patch('pay-policy-assignments/:id')
  @RequirePermission(MANAGE)
  updateAssignment(@Req() req: Request, @Param('id') id: string, @Body() body: UpdateHrmPayPolicyAssignmentPayload) {
    return this.write(req, (db, tenantId, actor) => updatePayPolicyAssignment(db, tenantId, actor, id, body ?? {}));
  }

  @Post('pay-policy-assignments/:id/cancel')
  @RequirePermission(MANAGE)
  cancelAssignment(@Req() req: Request, @Param('id') id: string, @Body() body: CancelHrmPayPolicyAssignmentPayload) {
    return this.write(req, (db, tenantId, actor) => cancelPayPolicyAssignment(db, tenantId, actor, id, body?.reason));
  }

  // ---- Nhóm nhân viên ----

  @Get('payroll-employee-groups')
  @RequirePermission(READ)
  groups(@Req() req: Request) {
    return this.read(req, (pool, tenantId) => listPayrollEmployeeGroups(pool, tenantId));
  }

  @Post('payroll-employee-groups')
  @RequirePermission(MANAGE)
  createGroup(@Req() req: Request, @Body() body: CreateHrmPayrollEmployeeGroupPayload) {
    return this.write(req, (db, tenantId, actor) => createPayrollEmployeeGroup(db, tenantId, actor, body));
  }

  @Patch('payroll-employee-groups/:id')
  @RequirePermission(MANAGE)
  updateGroup(@Req() req: Request, @Param('id') id: string, @Body() body: UpdateHrmPayrollEmployeeGroupPayload) {
    return this.write(req, (db, tenantId, actor) => updatePayrollEmployeeGroup(db, tenantId, actor, id, body ?? {}));
  }

  @Post('payroll-employee-groups/:id/members')
  @RequirePermission(MANAGE)
  addMember(@Req() req: Request, @Param('id') id: string, @Body() body: AddHrmPayrollEmployeeGroupMemberPayload) {
    return this.write(req, (db, tenantId, actor) => addPayrollEmployeeGroupMember(db, tenantId, actor, id, body));
  }

  /** Sửa ngày kết thúc một lần là thành viên (xác định bằng employeeId + effectiveFrom). */
  @Patch('payroll-employee-groups/:id/members')
  @RequirePermission(MANAGE)
  updateMember(@Req() req: Request, @Param('id') id: string, @Body() body: UpdateHrmPayrollEmployeeGroupMemberPayload) {
    return this.write(req, (db, tenantId, actor) => updatePayrollEmployeeGroupMember(db, tenantId, actor, id, body));
  }

  @Delete('payroll-employee-groups/:id/members')
  @RequirePermission(MANAGE)
  removeMember(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('employeeId') employeeId: string,
    @Query('effectiveFrom') effectiveFrom: string,
  ) {
    return this.write(req, (db, tenantId, actor) =>
      removePayrollEmployeeGroupMember(db, tenantId, actor, id, employeeId, effectiveFrom),
    );
  }

  // ---- Xem thử ----

  /**
   * Các khoản sẽ áp cho một nhân viên trong tháng, kèm cách tính và nguồn ưu tiên.
   * Dùng ở tab Chính sách lương và trong hồ sơ lương của nhân viên, nên decorator để quyền thấp nhất (`hrm.read`)
   * và handler kiểm chi tiết: `hrm.payroll.policy.read` hoặc `hrm.salary.read` xem mọi nhân viên;
   * `hrm.salary.read.unit` chỉ xem chính mình và nhân viên thuộc cấp theo sơ đồ tổ chức; còn lại 403.
   */
  @Get('pay-policy-preview')
  @RequirePermission('hrm.read')
  async preview(@Req() req: Request, @Query('employeeId') employeeId: string, @Query('month') month: string) {
    const context = await this.ctx.getContext(req, 'hrm.read');
    const id = requireUuid(employeeId, 'Nhân viên');
    if (!this.ctx.has(context, READ) && !this.ctx.has(context, 'hrm.salary.read')) {
      if (!this.ctx.has(context, 'hrm.salary.read.unit'))
        throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Bạn không có quyền xem chính sách lương' });
      const own = await this.ctx.resolveEmployee(context.pool, context.tenantId, context.principal.userId);
      const team = await loadTeamEmployeeIds(context.pool, context.tenantId, own.employeeId);
      if (id !== own.employeeId && !team.includes(id))
        throw new ForbiddenException({
          code: 'PERMISSION_DENIED',
          message: 'Nhân viên này không thuộc phạm vi của bạn',
        });
    }
    return { data: await previewPayPolicy(context.pool, context.tenantId, id, month), meta: meta(req) };
  }
}
