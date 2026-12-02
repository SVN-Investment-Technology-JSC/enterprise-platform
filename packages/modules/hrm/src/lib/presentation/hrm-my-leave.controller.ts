import { Controller, ForbiddenException, Get, Query, Req, UseInterceptors } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { HrmMissingSchemaInterceptor } from '../infrastructure/hrm-missing-schema.interceptor.js';
import { loadMyCompOff, loadMyLeaveBalances, parseMyCompOffPaging, parseMyLeaveYear } from '../infrastructure/hrm-my-leave.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';

const meta = (req: Request) => ({ requestId: req.headers['x-request-id'] as string });

/**
 * "Phép của tôi": nhân viên tự xem phép năm và quỹ nghỉ bù của CHÍNH MÌNH (quyền `hrm.self.leave`).
 * Nhân viên luôn lấy từ phiên đăng nhập (`resolveEmployee`); các route này không nhận `employeeId` từ client và
 * không thay cho các route toàn tenant (`hrm.leave.read`, `hrm.comp_off.view`) của người quản lý.
 */
@UseInterceptors(HrmMissingSchemaInterceptor)
@Controller('v1')
export class HrmMyLeaveController {
  constructor(private readonly ctx: HrmContextService) {}

  /** Chỉ người có `hrm.self.leave`; thiếu quyền thì 403 kèm câu tiếng Việt, giữ nguyên mã lỗi của Core. */
  private async selfContext(req: Request) {
    try {
      return await this.ctx.getContext(req, 'hrm.self.leave');
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      const body = error.getResponse() as { code?: string };
      throw new ForbiddenException({
        code: body?.code ?? 'PERMISSION_DENIED',
        message: 'Bạn chưa được cấp quyền xem phép năm và quỹ nghỉ bù của chính mình.',
      });
    }
  }

  /** Quỹ phép của mình trong một năm (mặc định năm hiện tại): tóm tắt phép năm và từng loại phép có quỹ. */
  @Get('me/leave-balances')
  @RequirePermission('hrm.self.leave')
  async myLeaveBalances(@Req() req: Request, @Query('year') year?: string) {
    const { pool, tenantId, principal } = await this.selfContext(req);
    const target = parseMyLeaveYear(year);
    const employee = await this.ctx.resolveEmployee(pool, tenantId, principal.userId);
    const data = await hrmTransaction(pool, (db: PoolClient) => loadMyLeaveBalances(db, tenantId, employee.employeeId, target));
    return { data, meta: meta(req) };
  }

  /**
   * Quỹ nghỉ bù của mình: số dư, giữ chỗ, các lô (ngày nhận, hạn dùng, còn lại) và sổ giao dịch phân trang.
   * Quỹ đang tắt thì `enabled=false`.
   */
  @Get('me/comp-off')
  @RequirePermission('hrm.self.leave')
  async myCompOff(@Req() req: Request, @Query('page') page?: string, @Query('pageSize') pageSize?: string) {
    const { pool, tenantId, principal } = await this.selfContext(req);
    const paging = parseMyCompOffPaging(page, pageSize);
    const employee = await this.ctx.resolveEmployee(pool, tenantId, principal.userId);
    return { data: await loadMyCompOff(pool, tenantId, employee.employeeId, paging), meta: meta(req) };
  }
}
