import type {
  HrmFinalizeWarning,
  HrmPayslipFeedbackItem,
  HrmPayslipFeedbackStatus,
  HrmPayslipFeedbackThread,
  HrmPayslipPolicySettings,
  HrmPositionRank,
} from '@enterprise-platform/contracts-hrm';
import { Body, Controller, ForbiddenException, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { listFeedback, loadFeedbackThread, postFeedback } from '../infrastructure/hrm-payslip-feedback.js';
import {
  assertSalaryRankAllows,
  listPositionRanks,
  loadFinalizeWarnings,
  loadPayslipPolicy,
  loadSalaryRankFilter,
  payslipPolicyReady,
  savePayslipPolicy,
  savePositionRanks,
} from '../infrastructure/hrm-payslip-policy.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { requireUuid } from '../infrastructure/hrm-validation.js';

const meta = (req: Request) => ({ requestId: req.headers['x-request-id'] as string });

/**
 * Cài đặt phiếu lương (Tiền lương → Thiết lập), thứ tự chức vụ cho luật xem lương, cảnh báo trước khi chốt và trao đổi
 * giữa nhân viên với HR trên phiếu lương.
 */
@Controller('v1')
export class HrmPayslipPolicyController {
  constructor(private readonly ctx: HrmContextService) {}

  // ---- Cài đặt ----

  @Get('payslip-policy-settings')
  @RequirePermission('hrm.read')
  async getSettings(@Req() req: Request): Promise<{ data: HrmPayslipPolicySettings & { enforced: boolean } }> {
    const context = await this.ctx.getContext(req, 'hrm.read');
    if (!this.ctx.has(context, 'hrm.payroll.read') && !this.ctx.has(context, 'hrm.payroll.configure'))
      throw new ForbiddenException('Cần quyền xem hoặc cấu hình lương');
    return {
      data: {
        ...(await loadPayslipPolicy(context.pool, context.tenantId)),
        enforced: await payslipPolicyReady(context.pool),
      },
    };
  }

  @Put('payslip-policy-settings')
  @RequirePermission('hrm.payroll.configure')
  async putSettings(@Req() req: Request, @Body() body: unknown): Promise<{ data: HrmPayslipPolicySettings & { enforced: boolean } }> {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.payroll.configure');
    const saved = await hrmTransaction(pool, (db) => savePayslipPolicy(db, tenantId, principal.userId, body));
    return { data: { ...saved, enforced: true } };
  }

  @Get('position-ranks')
  @RequirePermission('hrm.payroll.configure')
  async ranks(@Req() req: Request): Promise<{ data: HrmPositionRank[]; meta: { requestId: string } }> {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.payroll.configure');
    return { data: await listPositionRanks(pool, tenantId), meta: meta(req) };
  }

  @Put('position-ranks')
  @RequirePermission('hrm.payroll.configure')
  async saveRanks(@Req() req: Request, @Body() body: unknown): Promise<{ data: HrmPositionRank[]; meta: { requestId: string } }> {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.payroll.configure');
    await hrmTransaction(pool, (db) => savePositionRanks(db, tenantId, principal.userId, body));
    return { data: await listPositionRanks(pool, tenantId), meta: meta(req) };
  }

  // ---- Cảnh báo khi chốt ----

  /** Cảnh báo theo các quy tắc đang bật; giao diện hiện để người chốt xác nhận, máy chủ không chặn chốt. */
  @Get('payroll-runs/:runId/finalize-warnings')
  @RequirePermission('hrm.payroll.finalize')
  async finalizeWarnings(@Req() req: Request, @Param('runId') runId: string): Promise<{ data: HrmFinalizeWarning[] }> {
    // Quyền chốt kéo theo xem bảng lương toàn công ty nên không cần lọc phạm vi.
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.payroll.finalize');
    requireUuid(runId, 'Lần tính lương');
    return { data: await loadFinalizeWarnings(pool, tenantId, runId) };
  }

  // ---- Trao đổi trên phiếu: nhân viên ----

  @Get('my-payslips/:id/feedback')
  @RequirePermission('hrm.self.payslip')
  async myThread(@Req() req: Request, @Param('id') id: string): Promise<{ data: HrmPayslipFeedbackThread }> {
    const context = await this.ctx.getContext(req, 'hrm.self.payslip');
    requireUuid(id, 'Phiếu lương');
    const own = await this.ctx.resolveEmployee(context.pool, context.tenantId, context.principal.userId);
    return { data: await loadFeedbackThread(context.pool, context.tenantId, id, 'EMPLOYEE', own.employeeId) };
  }

  @Post('my-payslips/:id/feedback')
  @RequirePermission('hrm.self.payslip')
  async mySend(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { message?: unknown },
  ): Promise<{ data: HrmPayslipFeedbackThread }> {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.self.payslip');
    requireUuid(id, 'Phiếu lương');
    const own = await this.ctx.resolveEmployee(pool, tenantId, principal.userId);
    const data = await hrmTransaction(pool, (db) =>
      postFeedback(db, tenantId, {
        payslipId: id,
        side: 'EMPLOYEE',
        actorUserId: principal.userId,
        body: body?.message,
        ownerEmployeeId: own.employeeId,
      }),
    );
    return { data };
  }

  // ---- Trao đổi trên phiếu: HR ----

  @Get('payslip-feedback')
  @RequirePermission('hrm.payroll.payslip.reply')
  async list(
    @Req() req: Request,
    @Query('status') status?: string,
  ): Promise<{ data: HrmPayslipFeedbackItem[]; meta: { requestId: string } }> {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.payroll.payslip.reply');
    const wanted: HrmPayslipFeedbackStatus | null = status === 'OPEN' || status === 'ANSWERED' ? status : null;
    const rank = await loadSalaryRankFilter(pool, tenantId, principal);
    return {
      data: await listFeedback(pool, tenantId, { status: wanted, hiddenEmployeeIds: rank?.hiddenEmployeeIds }),
      meta: meta(req),
    };
  }

  @Get('payslips/:id/feedback')
  @RequirePermission('hrm.payroll.payslip.reply')
  async hrThread(@Req() req: Request, @Param('id') id: string): Promise<{ data: HrmPayslipFeedbackThread }> {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.payroll.payslip.reply');
    requireUuid(id, 'Phiếu lương');
    await this.assertRank(pool, tenantId, principal, id);
    return { data: await loadFeedbackThread(pool, tenantId, id, 'HR') };
  }

  @Post('payslips/:id/feedback')
  @RequirePermission('hrm.payroll.payslip.reply')
  async hrReply(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { message?: unknown },
  ): Promise<{ data: HrmPayslipFeedbackThread }> {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.payroll.payslip.reply');
    requireUuid(id, 'Phiếu lương');
    await this.assertRank(pool, tenantId, principal, id);
    const data = await hrmTransaction(pool, (db) =>
      postFeedback(db, tenantId, { payslipId: id, side: 'HR', actorUserId: principal.userId, body: body?.message }),
    );
    return { data };
  }

  /** Người trả lời cũng theo luật chức vụ: không mở trao đổi trên phiếu của người giữ chức vụ cao hơn. */
  private async assertRank(
    pool: Parameters<typeof loadSalaryRankFilter>[0],
    tenantId: string,
    principal: { userId: string; permissions?: readonly string[] },
    payslipId: string,
  ) {
    const rank = await loadSalaryRankFilter(pool, tenantId, principal);
    if (!rank) return;
    const owner = (await pool.query(`SELECT employee_id FROM hrm_schema.payslips WHERE tenant_id=$1 AND id=$2`, [tenantId, payslipId]))
      .rows[0]?.employee_id as string | undefined;
    if (owner) assertSalaryRankAllows(rank, owner);
  }
}
