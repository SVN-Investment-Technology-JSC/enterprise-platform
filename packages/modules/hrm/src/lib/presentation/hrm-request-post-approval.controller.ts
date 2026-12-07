import { BadRequestException, Body, Controller, Get, Param, Post, Put, Req, UseInterceptors } from '@nestjs/common';
import type { Request } from 'express';
import { HRM_POST_APPROVAL_EDIT_KINDS, type HrmPostApprovalEditPayload } from '@enterprise-platform/contracts-hrm';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { HrmApprovalPolicyService } from '../infrastructure/hrm-approval-policy.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { HrmMissingSchemaInterceptor } from '../infrastructure/hrm-missing-schema.interceptor.js';
import { HrmPostApprovalEditService, approversMayEdit } from '../infrastructure/hrm-post-approval-edit.js';
import { normalizeRequestKind } from '../infrastructure/hrm-request-comment.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { lifecycleAudit } from '../infrastructure/hrm-lifecycle.js';

/**
 * Sửa đơn từ SAU KHI đã duyệt (mọi loại đơn có cấu trúc cho phép). Thẩm quyền do máy chủ quyết định theo
 * domain/post-approval-edit.ts: người có thẩm quyền duyệt đơn (quản lý, người duyệt song song / cấp trên, người đã duyệt),
 * hoặc người có quyền `hrm.request.edit_approved` (nhân sự, quản trị); không ai tự sửa đơn của chính mình.
 */
@UseInterceptors(HrmMissingSchemaInterceptor)
@Controller('v1')
export class HrmRequestPostApprovalController {
  private readonly service: HrmPostApprovalEditService;

  constructor(
    private readonly ctx: HrmContextService,
    approvals: HrmApprovalPolicyService = new HrmApprovalPolicyService(),
  ) {
    this.service = new HrmPostApprovalEditService(ctx, approvals);
  }

  /** Người gọi có sửa được đơn này không, trường được sửa và các khoản cùng nhóm. */
  @RequirePermission('hrm.read')
  @Get('requests/:kind/:id/edit-approved/capability')
  async capability(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string) {
    return { data: await this.service.capability(req, kind, id) };
  }

  /** Lịch sử điều chỉnh (mới nhất trước); ai xem được đơn thì xem được. */
  @RequirePermission('hrm.self.read')
  @Get('requests/:kind/:id/edit-approved/history')
  async history(@Req() req: Request, @Param('kind') kind: string, @Param('id') id: string) {
    return { data: await this.service.history(req, kind, id) };
  }

  /** Xem trước thay đổi và hậu quả (quỹ phép, giờ OT, công...) mà không lưu. */
  @RequirePermission('hrm.read')
  @Post('requests/:kind/:id/edit-approved/preview')
  async preview(
    @Req() req: Request,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Body() body: HrmPostApprovalEditPayload,
  ) {
    return { data: await this.service.preview(req, kind, id, body) };
  }

  /** Sửa đơn đã duyệt: giữ trạng thái đã duyệt, tính lại hậu quả, ghi lịch sử và báo các bên. */
  @RequirePermission('hrm.read')
  @Post('requests/:kind/:id/edit-approved')
  async edit(
    @Req() req: Request,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Body() body: HrmPostApprovalEditPayload,
  ) {
    return { data: await this.service.edit(req, kind, id, body) };
  }

  /** Công tắc "cho phép người duyệt sửa sau khi duyệt" theo loại đơn (mặc định bật). */
  @RequirePermission('hrm.automation.manage')
  @Get('post-approval-edit-settings')
  async settings(@Req() req: Request) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.automation.manage');
    const items = [];
    for (const kind of HRM_POST_APPROVAL_EDIT_KINDS)
      items.push({ requestKind: kind, approversMayEdit: await approversMayEdit(pool, tenantId, kind) });
    return { data: { items } };
  }

  @RequirePermission('hrm.automation.manage')
  @Put('post-approval-edit-settings')
  async putSettings(@Req() req: Request, @Body() body: { requestKind?: string; approversMayEdit?: boolean }) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.automation.manage');
    const kind = normalizeRequestKind(body?.requestKind);
    if (!(HRM_POST_APPROVAL_EDIT_KINDS as readonly string[]).includes(kind))
      throw new BadRequestException('Loại đơn này chưa hỗ trợ sửa sau duyệt.');
    if (typeof body?.approversMayEdit !== 'boolean') throw new BadRequestException('Cần chọn bật hoặc tắt.');
    await hrmTransaction(pool, async (db) => {
      await db.query(
        `INSERT INTO hrm_schema.request_post_approval_settings (tenant_id,request_kind,approvers_may_edit,updated_by)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id,request_kind) DO UPDATE SET approvers_may_edit=EXCLUDED.approvers_may_edit,updated_by=EXCLUDED.updated_by,updated_at=now()`,
        [tenantId, kind, body.approversMayEdit, principal.userId],
      );
      await lifecycleAudit(db, tenantId, principal.userId, 'POST_APPROVAL_EDIT_SETTING_CHANGED', tenantId, {
        kind,
        approversMayEdit: body.approversMayEdit,
      });
    });
    const items = [];
    for (const k of HRM_POST_APPROVAL_EDIT_KINDS)
      items.push({ requestKind: k, approversMayEdit: await approversMayEdit(pool, tenantId, k) });
    return { data: { items } };
  }
}
