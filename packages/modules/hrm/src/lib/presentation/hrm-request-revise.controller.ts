import { Body, Controller, Param, Post, Req, UseInterceptors } from '@nestjs/common';
import type { Request } from 'express';
import type {
  OwnerReviseHrmRequestPayload,
  ReviseHrmRequestPayload,
} from '@enterprise-platform/contracts-hrm';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { HrmApprovalPolicyService } from '../infrastructure/hrm-approval-policy.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { HrmMissingSchemaInterceptor } from '../infrastructure/hrm-missing-schema.interceptor.js';
import { HrmProcedureBridgeService } from '../infrastructure/hrm-procedure-bridge.service.js';
import { HrmRequestReviseService } from '../infrastructure/hrm-request-revise.service.js';

/**
 * Sửa đơn đang chờ duyệt, giữ nguyên đơn: người duyệt đang được giao "Chỉnh sửa" (Lưu / Lưu và phê duyệt) và người nộp
 * "Chỉnh sửa đơn". Thẩm quyền xem hrm-request-revise.service.ts: duyệt trực tiếp theo chính sách duyệt (phạm vi, không tự
 * duyệt, không xử lý đơn mình tạo hộ); đơn qua quy trình do Procedure xác nhận người đang được giao bước hiện tại.
 */
@UseInterceptors(HrmMissingSchemaInterceptor)
@Controller('v1')
export class HrmRequestReviseController {
  private readonly service: HrmRequestReviseService;

  constructor(
    ctx: HrmContextService,
    bridge: HrmProcedureBridgeService,
    approvals: HrmApprovalPolicyService = new HrmApprovalPolicyService(),
  ) {
    this.service = new HrmRequestReviseService(ctx, bridge, approvals);
  }

  @RequirePermission('hrm.read')
  @Post('requests/:kind/:id/revise')
  async revise(
    @Req() req: Request,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Body() body: ReviseHrmRequestPayload,
  ) {
    return { data: await this.service.revise(req, kind, id, (body ?? {}) as Record<string, unknown>) };
  }

  @RequirePermission('hrm.read')
  @Post('requests/:kind/:id/edit')
  async ownerRevise(
    @Req() req: Request,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Body() body: OwnerReviseHrmRequestPayload,
  ) {
    return { data: await this.service.ownerRevise(req, kind, id, (body ?? {}) as Record<string, unknown>) };
  }
}
