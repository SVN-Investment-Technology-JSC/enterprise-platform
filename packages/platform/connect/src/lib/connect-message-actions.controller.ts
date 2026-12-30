import type { ConnectMessageSettings, SaveQuickReplyBody } from '@enterprise-platform/contracts-connect';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectAuthService } from './connect-auth.service.js';
import { ConnectCustomerService, customerViewer } from './connect-customer.service.js';
import { ConnectMessageActions, staffMessageContext, type StaffMessageContext } from './connect-message-actions.service.js';
import { ConnectStaffService, type StaffPrincipal } from './connect-staff.service.js';

const NO_STORE = 'no-store';

/**
 * Thao tác tin nhắn của KHÁCH (`/api/connect/v1/chat/...`, thẻ theo tenant; ghi bằng cookie phải kèm `x-connect-csrf`). Cùng đường dẫn với phía nhân viên
 * (`ConnectStaffMessageController`). Hợp đồng: `packages/contracts/connect/src/lib/connect-message-actions.ts`.
 */
@Controller('connect/v1/chat')
export class ConnectCustomerMessageController {
  constructor(
    @Inject(ConnectAuthService) private readonly auth: ConnectAuthService,
    @Inject(ConnectCustomerService) private readonly customers: ConnectCustomerService,
    @Inject(ConnectMessageActions) private readonly actions: ConnectMessageActions,
  ) {}

  private async viewer(request: Request) {
    const principal = await this.auth.principal(request);
    return { principal, viewer: customerViewer(principal) };
  }

  private async writer(request: Request) {
    const context = await this.viewer(request);
    this.auth.requireCsrf(request);
    return context;
  }

  @Put('messages/:id/save')
  async save(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.writer(request);
    return this.actions.save(principal.tenantId, viewer, id, true);
  }

  @Delete('messages/:id/save')
  async unsave(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.writer(request);
    return this.actions.save(principal.tenantId, viewer, id, false);
  }

  @Get('saved-messages')
  @Header('Cache-Control', NO_STORE)
  async saved(@Req() request: Request, @Query() query: { conversationId?: string; before?: string; limit?: string }) {
    const { principal, viewer } = await this.viewer(request);
    return this.actions.savedPage(principal.tenantId, viewer, query);
  }

  @Post('messages/:id/hide')
  @HttpCode(204)
  async hide(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.actions.hide(principal.tenantId, viewer, id);
  }

  @Post('messages/:id/unread')
  @HttpCode(200)
  async unread(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.writer(request);
    return this.actions.markUnreadFrom(principal.tenantId, viewer, id);
  }

  /** Ô tìm của danh sách kênh ("Tìm kiếm hội thoại, đơn hàng..."): tin chữ trên mọi hội thoại khách đang là thành viên. */
  @Get('search')
  @Header('Cache-Control', NO_STORE)
  async search(@Req() request: Request, @Query() query: { q?: string; before?: string; limit?: string }) {
    const { principal, viewer } = await this.viewer(request);
    return this.actions.search(principal.tenantId, viewer, await this.customers.conversationIds(principal), query);
  }

  /** Tab "File" của ô tìm: tệp theo tên (không phân biệt dấu) trên mọi hội thoại khách đang là thành viên. */
  @Get('search/files')
  @Header('Cache-Control', NO_STORE)
  async searchFiles(@Req() request: Request, @Query() query: { q?: string; limit?: string }) {
    const { principal, viewer } = await this.viewer(request);
    return this.actions.searchFiles(principal.tenantId, viewer, await this.customers.conversationIds(principal), query);
  }

  @Get('message-settings')
  @Header('Cache-Control', NO_STORE)
  async settings(@Req() request: Request) {
    const { principal } = await this.viewer(request);
    return this.actions.customerSettings(principal.tenantId);
  }
}

/**
 * Thao tác tin nhắn của NHÂN VIÊN (`/api/platform/v1/connect/chat/...`): cùng đường dẫn với phía khách + mẫu trả lời nhanh và cấu hình tin nhắn.
 * Cổng chung `chatFor` (tính năng bật + `connect.inbox.view` hoặc `connect.invite.manage`); hội thoại cụ thể kiểm theo phạm vi ở `ConnectChat.access`. Ghi cần CSRF.
 */
@Controller('platform/v1/connect/chat')
export class ConnectStaffMessageController {
  constructor(
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(ConnectStaffService) private readonly staff: ConnectStaffService,
    @Inject(ConnectMessageActions) private readonly actions: ConnectMessageActions,
  ) {}

  private async context(request: Request, write: boolean): Promise<{ principal: StaffPrincipal; ctx: StaffMessageContext }> {
    const principal = await this.access.authorizedPrincipal(request);
    if (write) this.access.requireCsrf(request);
    const { viewer } = await this.staff.chatFor(principal);
    return { principal, ctx: staffMessageContext(principal, viewer) };
  }

  @Put('messages/:id/save')
  async save(@Req() request: Request, @Param('id') id: string) {
    const { ctx } = await this.context(request, true);
    return this.actions.save(ctx.tenantId, ctx.viewer, id, true);
  }

  @Delete('messages/:id/save')
  async unsave(@Req() request: Request, @Param('id') id: string) {
    const { ctx } = await this.context(request, true);
    return this.actions.save(ctx.tenantId, ctx.viewer, id, false);
  }

  @Get('saved-messages')
  @Header('Cache-Control', NO_STORE)
  async saved(@Req() request: Request, @Query() query: { conversationId?: string; before?: string; limit?: string }) {
    const { ctx } = await this.context(request, false);
    return this.actions.savedPage(ctx.tenantId, ctx.viewer, query);
  }

  @Post('messages/:id/hide')
  @HttpCode(204)
  async hide(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { ctx } = await this.context(request, true);
    await this.actions.hide(ctx.tenantId, ctx.viewer, id);
  }

  @Post('messages/:id/unread')
  @HttpCode(200)
  async unread(@Req() request: Request, @Param('id') id: string) {
    const { ctx } = await this.context(request, true);
    return this.actions.markUnreadFrom(ctx.tenantId, ctx.viewer, id);
  }

  /** Tìm tin trên các hội thoại khách trong danh sách chat của mình (khách mình phụ trách/được giao/là thành viên) và nhóm khách mình tham gia. */
  @Get('search')
  @Header('Cache-Control', NO_STORE)
  async search(@Req() request: Request, @Query() query: { q?: string; before?: string; limit?: string }) {
    const { principal, ctx } = await this.context(request, false);
    const scope = await this.actions.staffSearchScope(ctx.tenantId, principal.userId, (await this.staff.chatList(principal)).map((c) => c.id));
    return this.actions.search(ctx.tenantId, ctx.viewer, scope, query);
  }

  /** Tab "File" của ô tìm: tệp theo tên trên cùng phạm vi với tìm tin (danh sách chat của mình + nhóm khách mình tham gia). */
  @Get('search/files')
  @Header('Cache-Control', NO_STORE)
  async searchFiles(@Req() request: Request, @Query() query: { q?: string; limit?: string }) {
    const { principal, ctx } = await this.context(request, false);
    const scope = await this.actions.staffSearchScope(ctx.tenantId, principal.userId, (await this.staff.chatList(principal)).map((c) => c.id));
    return this.actions.searchFiles(ctx.tenantId, ctx.viewer, scope, query);
  }

  @Get('message-settings')
  @Header('Cache-Control', NO_STORE)
  async settings(@Req() request: Request) {
    const { ctx } = await this.context(request, false);
    return this.actions.staffSettings(ctx);
  }

  @Put('message-settings')
  async updateSettings(@Req() request: Request, @Body() body: Partial<Record<keyof ConnectMessageSettings, unknown>>) {
    const { ctx } = await this.context(request, true);
    return this.actions.updateSettings(ctx, body);
  }

  @Get('quick-replies')
  @Header('Cache-Control', NO_STORE)
  async quickReplies(@Req() request: Request, @Query('q') q?: string) {
    const { ctx } = await this.context(request, false);
    return this.actions.quickReplies(ctx, q);
  }

  @Post('quick-replies')
  @HttpCode(201)
  async createQuickReply(@Req() request: Request, @Body() body: SaveQuickReplyBody) {
    const { ctx } = await this.context(request, true);
    return this.actions.createQuickReply(ctx, body);
  }

  @Patch('quick-replies/:id')
  async updateQuickReply(@Req() request: Request, @Param('id') id: string, @Body() body: Partial<SaveQuickReplyBody>) {
    const { ctx } = await this.context(request, true);
    return this.actions.updateQuickReply(ctx, id, body);
  }

  @Delete('quick-replies/:id')
  @HttpCode(204)
  async deleteQuickReply(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { ctx } = await this.context(request, true);
    await this.actions.deleteQuickReply(ctx, id);
  }
}
