import { Controller, Get, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { loadApprovalFacts } from '../infrastructure/hrm-approval-facts.js';
import { HrmApprovalPolicyService, procedureActionableRequestIds } from '../infrastructure/hrm-approval-policy.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { normalizeRequestKind } from '../infrastructure/hrm-request-comment.js';
import { requireUuid } from '../infrastructure/hrm-validation.js';

/** Giải thích phạm vi duyệt đơn của người dùng hiện tại (cảnh báo khi thiếu "Báo cáo cho"/trưởng đơn vị). */
@Controller('v1/approval-scope')
export class HrmApprovalScopeController {
  constructor(
    private readonly ctx: HrmContextService,
    private readonly approvals: HrmApprovalPolicyService,
  ) {}

  @RequirePermission('hrm.read')
  @Get()
  async get(@Req() req: Request) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.read');
    return { data: await this.approvals.scopeStatus({ pool, tenantId, principal }) };
  }

  /**
   * Dữ kiện để duyệt một đơn (phép năm còn lại, người cùng nhóm vắng, giờ làm thêm). Khoá như nút Duyệt: chỉ người đang duyệt
   * được đúng đơn này; chủ đơn, người xem được mọi đơn và người được nhắc tên đều bị từ chối.
   */
  @RequirePermission('hrm.read')
  @Get('facts')
  async facts(@Req() req: Request, @Query('kind') kindInput?: string, @Query('requestId') requestIdInput?: string) {
    const kind = normalizeRequestKind(kindInput);
    const requestId = requireUuid(requestIdInput, 'Đơn');
    const context = await this.ctx.approverContext(req, 'hrm.request.approve', kind, requestId);
    const { pool, tenantId, principal } = context;
    // Đơn qua quy trình: `assertCanDecide` luôn trả 409, nên người được Procedure giao bước hiện tại kiểm riêng.
    if ((await procedureActionableRequestIds(pool, tenantId, kind, principal.userId)).includes(requestId))
      await this.approvals.assertNotSelfDecision(context, requestId, kind, 'approve');
    else await this.approvals.assertCanDecide(context, requestId, kind);
    return { data: await loadApprovalFacts(pool, tenantId, kind, requestId) };
  }
}
