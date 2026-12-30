import { Controller, Get, Query, Req } from '@nestjs/common';
import { HRM_PERMISSION_ACTIONS } from '@enterprise-platform/contracts-identity';
import type { Request } from 'express';
import { HrmPublicRoute } from '../infrastructure/hrm-access.guard.js';
import { HRM_APPROVE_PERMISSIONS } from '../infrastructure/hrm-approval-policy.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { authorizationRevisionOf, branchAreas } from '../infrastructure/hrm-data-scope.js';
import {  } from '@enterprise-platform/adapter-database';

@Controller('v1')
export class HrmCapabilitiesController {
  constructor(private readonly ctx: HrmContextService) {}

  // Mọi tài khoản có module HRM đều xem được quyền của chính mình (module.access kiểm trong handler).
  @HrmPublicRoute()
  @Get('capabilities')
  async get(@Req() req: Request, @Query('fresh') fresh?: string) {
    const context = await this.ctx.getContext(req, 'module.access');
    const actions: string[] = HRM_PERMISSION_ACTIONS.filter((a) =>
      this.ctx.has(context, a.key),
    ).map((a) => a.key);
    // Người được giao duyệt riêng (người dự phòng của PE, chức danh duyệt dự phòng) chưa có quyền duyệt HRM: cho thấy
    // mục "Đơn từ cần xử lý" và loại đơn tương ứng. Danh sách chỉ trả đúng đơn được giao (xem resolveApprovalScope).
    if (actions.includes('hrm.read')) {
      // `fresh=1`: màn duyệt/Bàn làm việc vừa thấy đơn được giao mà năng lực chưa kịp có thì hỏi lại, không dùng kết quả đang giữ.
      const assigned = await this.ctx.assignedKinds(context, { fresh: fresh === '1' });
      for (const kind of assigned) actions.push(HRM_APPROVE_PERMISSIONS[kind].approve);
    }
    return {
      data: {
        actions: [...new Set(actions)],
        catalog: HRM_PERMISSION_ACTIONS,
        displayName: context.principal.displayName,
        // Mã người dùng hiện tại: giao diện dùng để biết đơn có QLTT khác đang phụ trách hay không.
        userId: context.principal.userId,
        tenantId: context.tenantId,
        // FE ẩn lựa chọn PROCEDURE khi false; API lưu binding từ chối PROCEDURE khi false.
        procedureAvailable: await this.ctx.procedureAvailable(context.tenantId),
        // Loại dữ liệu HRM người này được xem theo nhánh sơ đồ tổ chức (cấp ở màn Phân quyền): giao diện mở danh sách
        // tương ứng (Đơn từ, Bảng công, Nhân viên); máy chủ tự giới hạn đúng nhánh.
        dataScopes: actions.includes('hrm.read')
          ? await branchAreas(context.pool, context.tenantId, context.principal.userId, authorizationRevisionOf(context.principal))
          : [],
      },
    };
  }
}
