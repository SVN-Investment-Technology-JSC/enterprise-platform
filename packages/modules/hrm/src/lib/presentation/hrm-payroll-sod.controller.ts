import { BadRequestException, Body, Controller, ForbiddenException, Get, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import {
  loadPayrollSod,
  payrollSodReady,
} from '../infrastructure/hrm-payroll-sod.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';

/** Cấu hình phân tách nhiệm vụ lương (FIX-C-12). */
@Controller('v1')
export class HrmPayrollSodController {
  constructor(private readonly ctx: HrmContextService) {}

  @RequirePermission('hrm.payroll.read')
  @Get('payroll-sod-settings')
  async get(@Req() req: Request) {
    // Người xem lương hoặc người cấu hình lương đều đọc được cấu hình này (cấu hình lương không kéo theo xem lương).
    const context = await this.ctx.getContext(req, 'hrm.read');
    if (
      !this.ctx.has(context, 'hrm.payroll.read') &&
      !this.ctx.has(context, 'hrm.payroll.configure')
    )
      throw new ForbiddenException('Cần quyền xem hoặc cấu hình lương');
    const { pool, tenantId } = context;
    const ready = await payrollSodReady(pool);
    return {
      data: ready
        ? { ...(await loadPayrollSod(pool, tenantId)), enforced: true }
        : {
            separateCalcFinalize: false,
            separateFinalizePublish: false,
            requireReview: false,
            separateCalcApprove: false,
            enforced: false,
          },
    };
  }

  @RequirePermission('hrm.payroll.configure')
  @Put('payroll-sod-settings')
  async put(
    @Req() req: Request,
    @Body()
    body: {
      separateCalcFinalize?: boolean;
      separateFinalizePublish?: boolean;
      requireReview?: boolean;
      separateCalcApprove?: boolean;
    },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.payroll.configure',
    );
    if (
      typeof body?.separateCalcFinalize !== 'boolean' ||
      typeof body?.separateFinalizePublish !== 'boolean' ||
      !['boolean', 'undefined'].includes(typeof body?.requireReview) ||
      !['boolean', 'undefined'].includes(typeof body?.separateCalcApprove)
    )
      throw new BadRequestException('Cấu hình phân tách nhiệm vụ không hợp lệ');
    const saved = await hrmTransaction(pool, async (db) => {
      if (!(await payrollSodReady(db)))
        throw new BadRequestException('Chưa áp dụng migration 0026');
      const before = await loadPayrollSod(db, tenantId);
      await db.query(
        `INSERT INTO hrm_schema.payroll_sod_settings(tenant_id,separate_calc_finalize,separate_finalize_publish,updated_by,updated_at)
         VALUES($1,$2,$3,$4,now())
         ON CONFLICT(tenant_id) DO UPDATE SET separate_calc_finalize=$2,separate_finalize_publish=$3,updated_by=$4,updated_at=now()`,
        [
          tenantId,
          body.separateCalcFinalize,
          body.separateFinalizePublish,
          principal.userId,
        ],
      );
      // Hai cờ của 0104: bỏ trống thì giữ giá trị hiện tại (client cũ chỉ gửi hai cờ đầu).
      const requireReview = body.requireReview ?? before.requireReview ?? true;
      const separateCalcApprove = body.separateCalcApprove ?? before.separateCalcApprove ?? true;
      await db.query(
        `UPDATE hrm_schema.payroll_sod_settings SET require_review=$2,separate_calc_approve=$3 WHERE tenant_id=$1`,
        [tenantId, requireReview, separateCalcApprove],
      );
      await db.query(
        `INSERT INTO hrm_schema.audit_log (tenant_id,actor_id,action,entity_id,detail) VALUES ($1,$2,'PAYROLL_SOD_CONFIGURED',$1,$3)`,
        [tenantId, principal.userId, JSON.stringify({ ...body, requireReview, separateCalcApprove, before })],
      );
      return { requireReview, separateCalcApprove };
    });
    return {
      data: {
        separateCalcFinalize: body.separateCalcFinalize,
        separateFinalizePublish: body.separateFinalizePublish,
        ...saved,
        enforced: true,
      },
    };
  }
}
