import type { ProcedureDecisionOptions, ProcedureDecisionResult } from '@enterprise-platform/contracts-procedure-engine';
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { ProcedureApprovalService, type CrmProcedureDecisionRequest } from '../application/procedure-approval.service.js';
import { crmActor, runCrm, type CrmRequest } from './crm-http.js';

/**
 * Duyệt tại chỗ hồ sơ Quy trình của báo giá. Guard của phân hệ kiểm phiên, CSRF và `crm.read`; phạm vi dữ liệu và
 * không tự duyệt kiểm ở service, người được duyệt do Quy trình quyết định.
 */
@Controller('v1/procedure-approvals')
export class ProcedureApprovalsController {
  constructor(@Inject(ProcedureApprovalService) private readonly approvals: ProcedureApprovalService) {}

  @Get(':instanceId/options')
  options(@Req() request: CrmRequest, @Param('instanceId') instanceId: string): Promise<ProcedureDecisionOptions> {
    return runCrm(() => this.approvals.options(crmActor(request), instanceId));
  }

  @Post(':instanceId/decision')
  @HttpCode(200)
  decide(
    @Req() request: CrmRequest,
    @Param('instanceId') instanceId: string,
    @Body() payload: CrmProcedureDecisionRequest | undefined,
  ): Promise<ProcedureDecisionResult> {
    return runCrm(() => this.approvals.decide(crmActor(request), instanceId, payload ?? {}));
  }
}
