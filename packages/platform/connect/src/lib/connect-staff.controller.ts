import type { ReactChatMessageRequest, SendChatMessageRequest, UpdateChatConversationRequest, UpdateChatMessageRequest } from '@enterprise-platform/contracts-chat';
import type { ConnectScopeSettings, CreateCustomerBody, CreateInvitationBody, InviteColleaguesBody, ShareCustomerBody } from '@enterprise-platform/contracts-connect';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectStaffService, type InboxQuery, type StaffPrincipal } from './connect-staff.service.js';

const NO_STORE = 'no-store';

/**
 * API của NHÂN VIÊN cho hộp thư khách (`/api/platform/v1/connect`). Người dùng được giải quyền từ DB (`authorizedPrincipal`: JWT RS256 của Platform);
 * thẻ khách (`cx1`/`cid1`) không phải JWT này nên không bao giờ qua được. Mọi route kiểm tính năng bật cho tenant và quyền connect.* ở tầng dịch vụ. Ghi cần CSRF.
 * Các route `chat/*` mirror chat nội bộ (`/api/platform/v1/chat`, cùng hậu tố) để giao diện và mobile tái dùng.
 */
@Controller('platform/v1/connect')
export class ConnectStaffController {
  constructor(
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(ConnectStaffService) private readonly staff: ConnectStaffService,
  ) {}

  private async reader(request: Request): Promise<StaffPrincipal & { tenantSlug: string }> {
    return this.access.authorizedPrincipal(request);
  }

  private async writer(request: Request): Promise<StaffPrincipal & { tenantSlug: string }> {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    return principal;
  }

  @Get('capabilities')
  @Header('Cache-Control', NO_STORE)
  async capabilities(@Req() request: Request) {
    return this.staff.capabilities(await this.reader(request));
  }

  @Get('unread')
  @Header('Cache-Control', NO_STORE)
  async unread(@Req() request: Request) {
    return this.staff.unreadTotal(await this.reader(request));
  }

  /* ------------------------------ Hộp thư khách (inbox) ------------------------------ */

  @Get('chat/conversations')
  @Header('Cache-Control', NO_STORE)
  async conversations(@Req() request: Request, @Query() query: InboxQuery) {
    const items = await this.staff.conversations(await this.reader(request), query);
    return { items, unreadTotal: items.filter((c) => !c.muted).reduce((n, c) => n + c.unreadCount, 0) };
  }

  @Get('chat/conversations/:id')
  @Header('Cache-Control', NO_STORE)
  async conversation(@Req() request: Request, @Param('id') id: string) {
    return this.staff.conversation(await this.reader(request), id);
  }

  @Put('conversations/:id/assignee')
  async assign(@Req() request: Request, @Param('id') id: string, @Body() body: { userId?: string | null }) {
    return this.staff.assign(await this.writer(request), id, body?.userId);
  }

  @Put('conversations/:id/status')
  async status(@Req() request: Request, @Param('id') id: string, @Body() body: { status?: string }) {
    return this.staff.setStatus(await this.writer(request), id, body?.status);
  }

  @Put('conversations/:id/labels')
  async setLabels(@Req() request: Request, @Param('id') id: string, @Body() body: { labelIds?: string[] }) {
    return this.staff.setLabels(await this.writer(request), id, body?.labelIds);
  }

  @Get('conversations/:id/notes')
  @Header('Cache-Control', NO_STORE)
  async notes(@Req() request: Request, @Param('id') id: string) {
    return this.staff.notes(await this.reader(request), id);
  }

  @Post('conversations/:id/notes')
  @HttpCode(201)
  async addNote(@Req() request: Request, @Param('id') id: string, @Body() body: { body?: string }) {
    return this.staff.addNote(await this.writer(request), id, body?.body);
  }

  @Get('conversations/:id/assignments')
  @Header('Cache-Control', NO_STORE)
  async assignments(@Req() request: Request, @Param('id') id: string) {
    return this.staff.assignments(await this.reader(request), id);
  }

  /* ------------------------- Chat: mirror `/api/platform/v1/chat` ------------------------- */

  @Get('chat/conversations/:id/messages')
  @Header('Cache-Control', NO_STORE)
  async messages(@Req() request: Request, @Param('id') id: string, @Query() query: { before?: string; limit?: string }) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.reader(request));
    return chat.page(tenantId, viewer, id, query);
  }

  @Get('chat/conversations/:id/messages/search')
  @Header('Cache-Control', NO_STORE)
  async search(@Req() request: Request, @Param('id') id: string, @Query() query: { q?: string; before?: string }) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.reader(request));
    return chat.search(tenantId, viewer, id, query);
  }

  @Post('chat/conversations/:id/messages')
  @HttpCode(201)
  async send(@Req() request: Request, @Param('id') id: string, @Body() body: SendChatMessageRequest) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.send(tenantId, viewer, id, body);
  }

  @Post('chat/conversations/:id/read')
  @HttpCode(200)
  async read(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.markRead(tenantId, viewer, id);
  }

  @Patch('chat/conversations/:id')
  async updateConversation(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateChatConversationRequest) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.updatePrefs(tenantId, viewer, id, body);
  }

  @Post('chat/conversations/:id/clear')
  @HttpCode(204)
  async clear(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.clear(tenantId, viewer, id, false);
  }

  @Post('chat/conversations/:id/delete')
  @HttpCode(204)
  async deleteConversation(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.clear(tenantId, viewer, id, true);
  }

  @Patch('chat/messages/:id')
  async edit(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateChatMessageRequest) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.edit(tenantId, viewer, id, body?.body, body?.mentions);
  }

  @Delete('chat/messages/:id')
  @HttpCode(204)
  async recall(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.recall(tenantId, viewer, id);
  }

  @Put('chat/messages/:id/reaction')
  async react(@Req() request: Request, @Param('id') id: string, @Body() body: ReactChatMessageRequest) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.react(tenantId, viewer, id, body?.reaction ?? null);
  }

  @Put('chat/messages/:id/pin')
  async pin(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.pin(tenantId, viewer, id, true);
  }

  @Delete('chat/messages/:id/pin')
  async unpin(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.pin(tenantId, viewer, id, false);
  }

  @Post('chat/messages/:id/forward')
  @HttpCode(201)
  async forward(@Req() request: Request, @Param('id') id: string, @Body() body: { conversationIds?: string[] }) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.forward(tenantId, viewer, id, body?.conversationIds);
  }

  @Post('chat/attachments/uploads')
  @HttpCode(201)
  async initiate(@Req() request: Request, @Body() body: { conversationId?: string; fileName?: string; contentType?: string; sizeBytes?: number }) {
    return this.staff.initiateAttachment(await this.writer(request), String(body?.conversationId ?? ''), body);
  }

  @Post('chat/attachments/:id/complete')
  @HttpCode(200)
  async complete(@Req() request: Request, @Param('id') id: string) {
    return this.staff.completeAttachment(await this.writer(request), id);
  }

  @Get('chat/attachments/:id/url')
  @Header('Cache-Control', NO_STORE)
  async url(@Req() request: Request, @Param('id') id: string, @Query('download') download?: string) {
    return this.staff.attachmentUrl(await this.reader(request), id, download === 'true');
  }

  /* ------------------------------ Nhãn, khách, nhóm, lời mời ------------------------------ */

  @Get('labels')
  @Header('Cache-Control', NO_STORE)
  async labels(@Req() request: Request) {
    return this.staff.labels(await this.reader(request));
  }

  @Post('labels')
  @HttpCode(201)
  async createLabel(@Req() request: Request, @Body() body: { name?: string; color?: string }) {
    return this.staff.createLabel(await this.writer(request), body);
  }

  @Delete('labels/:id')
  @HttpCode(204)
  async deleteLabel(@Req() request: Request, @Param('id') id: string): Promise<void> {
    await this.staff.deleteLabel(await this.writer(request), id);
  }

  @Get('customers')
  @Header('Cache-Control', NO_STORE)
  async customers(@Req() request: Request, @Query() query: { q?: string }) {
    return this.staff.customers(await this.reader(request), query);
  }

  @Put('customers/:id/status')
  @HttpCode(204)
  async customerStatus(@Req() request: Request, @Param('id') id: string, @Body() body: { status?: string }): Promise<void> {
    await this.staff.setCustomerStatus(await this.writer(request), id, body?.status);
  }

  @Post('groups')
  @HttpCode(201)
  async createGroup(@Req() request: Request, @Body() body: { title?: string; staffUserIds?: string[]; customerIds?: string[] }) {
    return this.staff.createGroup(await this.writer(request), body);
  }

  @Patch('groups/:id')
  async updateGroup(@Req() request: Request, @Param('id') id: string, @Body() body: { title?: string; addStaffUserIds?: string[]; addCustomerIds?: string[]; removeMembers?: Array<{ type: string; id: string }> }) {
    return this.staff.updateGroup(await this.writer(request), id, body);
  }

  /* ----- Chủ động liên hệ khách: tạo khách trước, nhắn riêng, gửi lại link (mỗi thao tác MỘT lời gọi) ----- */

  @Post('customers')
  @HttpCode(201)
  @Header('Cache-Control', NO_STORE)
  async createCustomer(@Req() request: Request, @Body() body: CreateCustomerBody) {
    const principal = await this.writer(request);
    return this.staff.createCustomer(principal, body, principal.tenantSlug);
  }

  /** "Nhắn tin" / "Nhắn riêng": mở hoặc tạo hội thoại riêng với khách và trả hội thoại. */
  @Post('customers/:id/conversation')
  @HttpCode(200)
  async openDirect(@Req() request: Request, @Param('id') id: string) {
    return this.staff.openDirect(await this.writer(request), id);
  }

  @Post('customers/:id/link')
  @HttpCode(201)
  @Header('Cache-Control', NO_STORE)
  async resendLink(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.writer(request);
    return this.staff.resendLink(principal, id, principal.tenantSlug);
  }

  /* ----- Phạm vi xem khách (chỉ nhân viên) ----- */

  @Get('customers/:id/access')
  @Header('Cache-Control', NO_STORE)
  async customerAccess(@Req() request: Request, @Param('id') id: string) {
    return this.staff.access(await this.reader(request), id);
  }

  @Put('customers/:id/share-level')
  @HttpCode(204)
  async shareLevel(@Req() request: Request, @Param('id') id: string, @Body() body: { level?: string }): Promise<void> {
    await this.staff.changeShareLevel(await this.writer(request), id, body?.level);
  }

  @Post('customers/:id/shares')
  @HttpCode(201)
  async share(@Req() request: Request, @Param('id') id: string, @Body() body: ShareCustomerBody) {
    return this.staff.shareCustomer(await this.writer(request), id, body);
  }

  @Delete('customers/:id/shares/:shareId')
  @HttpCode(204)
  async unshare(@Req() request: Request, @Param('id') id: string, @Param('shareId') shareId: string): Promise<void> {
    await this.staff.unshare(await this.writer(request), id, shareId);
  }

  @Post('conversations/:id/colleagues')
  @HttpCode(200)
  async inviteColleagues(@Req() request: Request, @Param('id') id: string, @Body() body: InviteColleaguesBody) {
    return this.staff.inviteColleagues(await this.writer(request), id, body);
  }

  @Delete('conversations/:id/colleagues/:userId')
  @HttpCode(204)
  async removeColleague(@Req() request: Request, @Param('id') id: string, @Param('userId') userId: string): Promise<void> {
    await this.staff.removeColleague(await this.writer(request), id, userId);
  }

  @Get('settings')
  @Header('Cache-Control', NO_STORE)
  async settings(@Req() request: Request) {
    return this.staff.scopeSettings(await this.reader(request));
  }

  @Put('settings')
  async updateSettings(@Req() request: Request, @Body() body: Partial<ConnectScopeSettings>) {
    return this.staff.updateScopeSettings(await this.writer(request), body);
  }

  @Get('invitations')
  @Header('Cache-Control', NO_STORE)
  async invitations(@Req() request: Request) {
    return this.staff.invitations(await this.reader(request));
  }

  @Post('invitations')
  @HttpCode(201)
  @Header('Cache-Control', NO_STORE)
  async createInvitation(@Req() request: Request, @Body() body: CreateInvitationBody) {
    const principal = await this.writer(request);
    return this.staff.createInvitation(principal, body, principal.tenantSlug);
  }

  @Delete('invitations/:id')
  @HttpCode(204)
  async revokeInvitation(@Req() request: Request, @Param('id') id: string): Promise<void> {
    await this.staff.revokeInvitation(await this.writer(request), id);
  }
}
