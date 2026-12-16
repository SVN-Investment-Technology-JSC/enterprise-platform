import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { loadCalendarFeed, parseCalendarFeedQuery } from '../infrastructure/hrm-calendar-feed.js';
import { loadPendingCalendarRequests } from '../infrastructure/hrm-calendar-pending.js';
import { HrmPublicRoute } from '../infrastructure/hrm-access.guard.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { findAvailability } from '../infrastructure/hrm-fleet.js';
import { listProfileFacts, parseProfileFactsFilter } from '../infrastructure/hrm-people-facts.js';
import { requireUuid } from '../infrastructure/hrm-validation.js';
import {
  checkLinkedReversal,
  checkRequestReversal,
} from '../infrastructure/hrm-request-reversal.js';

/**
 * API nội bộ cho module khác, xác thực bằng service token. Chỉ đọc: module khác
 * hỏi, HRM trả lời; mọi thay đổi dữ liệu HRM vẫn đi qua sự kiện.
 */
@Controller('v1/internal')
export class HrmInternalController {
  constructor(private readonly ctx: HrmContextService) {}

  /** Procedure hỏi trước khi huỷ hiệu lực hồ sơ đứng sau một đơn HRM. */
  @HrmPublicRoute()
  @Get('procedure-links/:linkId/reversal-check')
  async reversalCheck(@Req() req: Request, @Param('linkId') linkId: string) {
    const { pool, tenantId } = await this.ctx.serviceContext(req);
    return checkLinkedReversal(pool, tenantId, linkId);
  }

  /** Workspace và Maintenance xem xe và tài xế còn trống để form không cho chọn trùng lịch. */
  @HrmPublicRoute()
  @Get('fleet/availability')
  async fleetAvailability(
    @Req() req: Request,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('excludeSourceType') excludeSourceType?: string,
    @Query('excludeSourceId') excludeSourceId?: string,
  ) {
    const { pool, tenantId } = await this.ctx.serviceContext(req);
    const exclude =
      excludeSourceType && excludeSourceId
        ? { sourceType: excludeSourceType as never, sourceId: requireUuid(excludeSourceId, 'excludeSourceId') }
        : undefined;
    return { data: await findAvailability(pool, tenantId, from, to, exclude) };
  }

  /**
   * Mạng nội bộ hỏi ngày sinh và ngày vào công ty của nhân sự đang làm việc (chỉ đọc). Lọc tuỳ chọn
   * bằng `userIds` (cách nhau bởi dấu phẩy) và `month` (1-12).
   */
  @HrmPublicRoute()
  @Get('people/profile-facts')
  async profileFacts(
    @Req() req: Request,
    @Query('userIds') userIds?: string,
    @Query('month') month?: string,
  ) {
    const filter = parseProfileFactsFilter(userIds, month);
    const { pool, tenantId } = await this.ctx.serviceContext(req);
    return { data: await listProfileFacts(pool, tenantId, filter) };
  }

  /**
   * Lịch biểu (core) hỏi nguồn tự động: đơn nghỉ và đơn công tác đã duyệt, sinh nhật, ngày lễ của các user trong
   * `userIds` (id người dùng core, cách nhau bởi dấu phẩy, bắt buộc, tối đa 300) trong khoảng `from`..`to` (yyyy-mm-dd,
   * tối đa 100 ngày). Chỉ đọc; không trả lý do chi tiết hay dữ liệu lương.
   */
  @HrmPublicRoute()
  @Get('calendar/feed')
  async calendarFeed(
    @Req() req: Request,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('userIds') userIds?: string | string[],
  ) {
    const { pool, tenantId } = await this.ctx.serviceContext(req);
    const query = parseCalendarFeedQuery(from, to, userIds);
    return {
      data: await loadCalendarFeed(pool, tenantId, query),
      meta: { requestId: req.headers['x-request-id'] as string | undefined, from: query.from, to: query.to },
    };
  }

  /**
   * Cột "Chờ duyệt" của Lịch biểu (core): đơn nghỉ và đơn công tác CHƯA duyệt của các user trong `userIds` trong khoảng
   * `from`..`to`, cùng quy ước tham số với `calendar/feed`. Chỉ đọc; không trả lý do, nơi đến hay dữ liệu lương. Phạm vi
   * xem do core quyết định (người gọi chỉ truyền những user đã được phép xem).
   */
  @HrmPublicRoute()
  @Get('calendar/pending')
  async calendarPending(
    @Req() req: Request,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('userIds') userIds?: string | string[],
  ) {
    const { pool, tenantId } = await this.ctx.serviceContext(req);
    const query = parseCalendarFeedQuery(from, to, userIds);
    return {
      data: await loadPendingCalendarRequests(pool, tenantId, query),
      meta: { requestId: req.headers['x-request-id'] as string | undefined, from: query.from, to: query.to },
    };
  }

  /** Workspace hỏi trước khi gửi yêu cầu huỷ hiệu lực đơn từ của dự án. */
  @HrmPublicRoute()
  @Get('requests/:kind/:id/reversal-check')
  async requestReversalCheck(
    @Req() req: Request,
    @Param('kind') kind: string,
    @Param('id') id: string,
  ) {
    const { pool, tenantId } = await this.ctx.serviceContext(req);
    return checkRequestReversal(pool, tenantId, kind, id);
  }
}
