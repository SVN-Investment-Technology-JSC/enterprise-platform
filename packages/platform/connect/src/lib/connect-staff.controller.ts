import type { ReactChatMessageRequest, SendChatMessageRequest, UpdateChatLocationRequest, UpdateChatMessageRequest } from '@enterprise-platform/contracts-chat';
import type { CreateChatPollRequest, SaveChatNoteRequest, UpdateChatGroupSettingsRequest } from '@enterprise-platform/contracts-chat';
import type { ConnectScopeSettings, CreateCustomerBody, CreateInvitationBody, InviteColleaguesBody, QuickInviteBody, ShareCustomerBody, UpdateConnectConversationRequest } from '@enterprise-platform/contracts-connect';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { staffForwardFrom } from './connect-crm-client.js';
import { ConnectCrmService } from './connect-crm.service.js';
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
    @Inject(ConnectCrmService) private readonly crm: ConnectCrmService,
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

  /** "Đánh dấu đã đọc tất cả" (mirror khách và chat nội bộ): hội thoại khách trong danh sách chat của chính người gọi + nhóm khách mình là thành viên. `{ count }`. */
  @Post('chat/conversations/read-all')
  @HttpCode(200)
  async readAll(@Req() request: Request) {
    return this.staff.readAll(await this.writer(request));
  }

  /** Hội thoại khách hiện trong danh sách chat NỘI BỘ của nhân viên (web, mobile): khách mình mời/phụ trách, hội thoại mình là thành viên. */
  @Get('chat-list')
  @Header('Cache-Control', NO_STORE)
  async chatList(@Req() request: Request) {
    const items = await this.staff.chatList(await this.reader(request));
    return { items, unreadTotal: items.filter((c) => !c.muted).reduce((n, c) => n + c.unreadCount, 0) };
  }

  /** Số hội thoại của tab "Của tôi" và "Chờ nhận" (huy hiệu trên màn Khách hàng, web và mobile). */
  @Get('inbox/counts')
  @Header('Cache-Control', NO_STORE)
  async inboxCounts(@Req() request: Request) {
    return this.staff.inboxCounts(await this.reader(request));
  }

  /** QR CÔNG TY cố định (người mời được khách hoặc quản trị): lần đầu tự tạo, sau đó luôn cùng một link. */
  @Get('company-link')
  @Header('Cache-Control', NO_STORE)
  async companyLink(@Req() request: Request) {
    const principal = await this.reader(request);
    return this.staff.companyLink(principal, principal.tenantSlug);
  }

  /** "Đổi mã" (chỉ quản trị): thu hồi QR công ty cũ (QR đã in không dùng được nữa) và cấp mã mới. */
  @Post('company-link/rotate')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async rotateCompanyLink(@Req() request: Request) {
    const principal = await this.writer(request);
    return this.staff.companyLink(principal, principal.tenantSlug, true);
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

  /** "Nhận" yêu cầu "Thêm người" của khách (nhóm chưa có người phụ trách): người giữ Hộp thư chung vào nhóm. */
  @Post('chat/conversations/:id/add-request/take')
  @HttpCode(200)
  async takeAddRequest(@Req() request: Request, @Param('id') id: string) {
    return this.staff.takeAddPeopleRequest(await this.writer(request), id);
  }

  @Patch('chat/conversations/:id')
  async updateConversation(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateConnectConversationRequest) {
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

  /** Rời nhóm khách mình là thành viên (204). Trưởng nhóm phải nhường quyền trước: 409. */
  @Post('chat/conversations/:id/leave')
  @HttpCode(204)
  async leave(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.groups.leave(tenantId, viewer, id);
  }

  /** Trưởng nhóm giải tán nhóm (204): lịch sử còn đọc được, không ai gửi tin được nữa. */
  @Post('chat/conversations/:id/dissolve')
  @HttpCode(204)
  async dissolve(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.groups.dissolve(tenantId, viewer, id);
  }

  /**
   * Ai nhận "đang gõ" khi nhân viên gõ (realtime-api gọi bằng cookie `ep_access` của chính nhân viên, như `call-target`): quyền và phạm vi như mọi đường đọc, ngoài phạm vi 404.
   * Không phải API cho giao diện.
   */
  @Get('chat/conversations/:id/typing-recipients')
  @Header('Cache-Control', NO_STORE)
  async typingRecipients(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.reader(request));
    return chat.staffTypingAudience(tenantId, viewer, id);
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

  /** Vị trí trực tiếp (mirror chat nội bộ): người gửi báo vị trí mới, dừng chia sẻ, xem hành trình. Phạm vi như mọi đường đọc của hội thoại. */
  @Post('chat/conversations/:id/messages/:messageId/location')
  @HttpCode(200)
  async updateLocation(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string, @Body() body: UpdateChatLocationRequest) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.locations.update(tenantId, viewer, id, messageId, body);
  }

  @Post('chat/conversations/:id/messages/:messageId/location/stop')
  @HttpCode(200)
  async stopLocation(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.locations.stop(tenantId, viewer, id, messageId);
  }

  @Get('chat/conversations/:id/messages/:messageId/location/trail')
  @Header('Cache-Control', NO_STORE)
  async locationTrail(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.reader(request));
    return chat.locations.trail(tenantId, viewer, id, messageId);
  }

  /** Nhắc hẹn (mirror chat nội bộ `/api/platform/v1/chat/reminders`): "Nhắc tôi" hoặc "Cả cuộc" (`audience: 'ALL'`, khách cũng nhận). Phạm vi như mọi đường đọc của hội thoại. */
  @Get('chat/reminders/conversations/:conversationId')
  @Header('Cache-Control', NO_STORE)
  async reminders(@Req() request: Request, @Param('conversationId') conversationId: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.reader(request));
    return chat.reminders.list(tenantId, viewer, conversationId);
  }

  @Post('chat/reminders/conversations/:conversationId')
  async createReminder(@Req() request: Request, @Param('conversationId') conversationId: string, @Body() body: unknown) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.reminders.create(tenantId, viewer, conversationId, body);
  }

  @Patch('chat/reminders/:reminderId')
  async updateReminder(@Req() request: Request, @Param('reminderId') reminderId: string, @Body() body: unknown) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.reminders.update(tenantId, viewer, reminderId, body);
  }

  @Delete('chat/reminders/:reminderId')
  @HttpCode(204)
  async removeReminder(@Req() request: Request, @Param('reminderId') reminderId: string): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.reminders.remove(tenantId, viewer, reminderId);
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
  async customerStatus(@Req() request: Request, @Param('id') id: string, @Body() body: { status?: string; reason?: string }): Promise<void> {
    await this.staff.setCustomerStatus(await this.writer(request), id, body?.status, body?.reason);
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

  /* ----- Nhóm nâng cao (mirror chat nội bộ): trưởng/phó, thiết lập, duyệt vào nhóm, ghi chú, bình chọn, ảnh nhóm ----- */

  @Get('chat/conversations/:id/shared')
  @Header('Cache-Control', NO_STORE)
  async shared(@Req() request: Request, @Param('id') id: string, @Query() query: { kind?: string; before?: string; limit?: string }) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.reader(request));
    return chat.shared(tenantId, viewer, id, query);
  }

  @Get('chat/conversations/:id/group-info')
  @Header('Cache-Control', NO_STORE)
  async groupInfo(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.reader(request));
    return chat.groups.info(tenantId, viewer, id);
  }

  @Patch('chat/conversations/:id/group-settings')
  async groupSettings(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateChatGroupSettingsRequest) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.groups.updateSettings(tenantId, viewer, id, body);
  }

  @Put('chat/conversations/:id/members/:memberId/role')
  @HttpCode(204)
  async memberRole(@Req() request: Request, @Param('id') id: string, @Param('memberId') memberId: string, @Body() body: { role?: string }): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.groups.setRole(tenantId, viewer, id, memberId, body?.role);
  }

  @Post('chat/conversations/:id/transfer-owner')
  @HttpCode(204)
  async transferOwner(@Req() request: Request, @Param('id') id: string, @Body() body: { userId?: string }): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.groups.transferOwner(tenantId, viewer, id, body?.userId);
  }

  @Post('chat/conversations/:id/join-requests/:customerId/:decision')
  @HttpCode(204)
  async decideJoin(@Req() request: Request, @Param('id') id: string, @Param('customerId') customerId: string, @Param('decision') decision: string): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.groups.decideJoin(tenantId, viewer, id, customerId, decision === 'approve');
  }

  @Patch('chat/conversations/:id/title')
  @HttpCode(204)
  async rename(@Req() request: Request, @Param('id') id: string, @Body() body: { title?: string }): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.groups.rename(tenantId, viewer, id, body?.title);
  }

  @Put('chat/conversations/:id/group-avatar')
  async setAvatar(@Req() request: Request, @Param('id') id: string, @Body() body: { attachmentId?: string }) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.groups.setAvatar(tenantId, viewer, id, body?.attachmentId);
  }

  @Delete('chat/conversations/:id/group-avatar')
  @HttpCode(204)
  async removeAvatar(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.groups.removeAvatar(tenantId, viewer, id);
  }

  @Get('chat/conversations/:id/group-avatar')
  @Header('Cache-Control', NO_STORE)
  async avatarUrl(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.reader(request));
    return chat.groups.avatarUrl(tenantId, viewer, id);
  }

  @Get('chat/conversations/:id/group-notes')
  @Header('Cache-Control', NO_STORE)
  async groupNotes(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.reader(request));
    return chat.groups.notes(tenantId, viewer, id);
  }

  @Post('chat/conversations/:id/group-notes')
  @HttpCode(201)
  async createGroupNote(@Req() request: Request, @Param('id') id: string, @Body() body: SaveChatNoteRequest) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.groups.createNote(tenantId, viewer, id, body);
  }

  @Patch('chat/conversations/:id/group-notes/:noteId')
  async updateGroupNote(@Req() request: Request, @Param('id') id: string, @Param('noteId') noteId: string, @Body() body: SaveChatNoteRequest) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.groups.updateNote(tenantId, viewer, id, noteId, body);
  }

  @Delete('chat/conversations/:id/group-notes/:noteId')
  @HttpCode(204)
  async deleteGroupNote(@Req() request: Request, @Param('id') id: string, @Param('noteId') noteId: string): Promise<void> {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    await chat.groups.deleteNote(tenantId, viewer, id, noteId);
  }

  @Get('chat/conversations/:id/polls')
  @Header('Cache-Control', NO_STORE)
  async polls(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.reader(request));
    return chat.groups.polls(tenantId, viewer, id);
  }

  @Post('chat/conversations/:id/polls')
  @HttpCode(201)
  async createPoll(@Req() request: Request, @Param('id') id: string, @Body() body: CreateChatPollRequest) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.groups.createPoll(tenantId, viewer, id, body);
  }

  @Put('chat/conversations/:id/polls/:pollId/votes')
  async vote(@Req() request: Request, @Param('id') id: string, @Param('pollId') pollId: string, @Body() body: { optionIds?: string[] }) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.groups.vote(tenantId, viewer, id, pollId, body?.optionIds);
  }

  @Post('chat/conversations/:id/polls/:pollId/options')
  @HttpCode(201)
  async addPollOption(@Req() request: Request, @Param('id') id: string, @Param('pollId') pollId: string, @Body() body: { label?: string }) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.groups.addOption(tenantId, viewer, id, pollId, body?.label);
  }

  @Post('chat/conversations/:id/polls/:pollId/close')
  @HttpCode(200)
  async closePoll(@Req() request: Request, @Param('id') id: string, @Param('pollId') pollId: string) {
    const { tenantId, viewer, chat } = await this.staff.chatFor(await this.writer(request));
    return chat.groups.closePoll(tenantId, viewer, id, pollId);
  }

  /* ----- Chủ động liên hệ khách: tạo khách trước, nhắn riêng, gửi lại link (mỗi thao tác MỘT lời gọi) ----- */

  @Post('customers')
  @HttpCode(201)
  @Header('Cache-Control', NO_STORE)
  async createCustomer(@Req() request: Request, @Body() body: CreateCustomerBody) {
    const principal = await this.writer(request);
    return this.staff.createCustomer(principal, body, principal.tenantSlug);
  }

  /** "Mời khách nhanh" từ khung chat: SĐT (và/hoặc tên) → khách do mình phụ trách + link cá nhân; Zalo OA tự gửi khi đã cấu hình. */
  @Post('customers/quick-invite')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async quickInvite(@Req() request: Request, @Body() body: QuickInviteBody) {
    const principal = await this.writer(request);
    // Mời gắn sẵn khách hàng CRM (mẫu màn 1): kiểm liên kết TRƯỚC khi tạo khách, ghi lên tài khoản + lời mời sau khi mời xong.
    const crm = body?.crm ? await this.crm.validateLink(principal, staffForwardFrom(request), body.crm) : null;
    const result = await this.staff.quickInvite(principal, body, principal.tenantSlug);
    if (crm && result.conversation.customer) await this.crm.applyInviteLink(principal, result.conversation.customer.id, crm);
    // Không chọn CRM: tự gắn theo SĐT nếu khớp đúng một khách hàng CRM (không làm hỏng việc mời khi lỗi).
    else if (result.conversation.customer) await this.crm.autoLinkByPhone(principal.tenantId, result.conversation.customer.id, 'invite');
    return result;
  }

  /** "Nhắn tin" / "Nhắn riêng": mở hoặc tạo hội thoại riêng với khách và trả hội thoại. */
  @Post('customers/:id/conversation')
  @HttpCode(200)
  async openDirect(@Req() request: Request, @Param('id') id: string) {
    return this.staff.openDirect(await this.writer(request), id);
  }

  /** Gửi link mới cho số điện thoại của khách qua Zalo (khi OA đã cấu hình); luôn trả link để gửi cách khác nếu Zalo lỗi. */
  @Post('customers/:id/zalo-invite')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async zaloInvite(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.writer(request);
    return this.staff.sendLinkViaZalo(principal, id, principal.tenantSlug);
  }

  /** "Cấp lại link vào": khách đã vào mất phiên/đổi máy nhận link dùng một lần (7 ngày) vào lại đúng tài khoản; `sendZalo` gửi luôn qua Zalo OA khi đã cấu hình. */
  @Post('customers/:id/reentry-link')
  @HttpCode(201)
  @Header('Cache-Control', NO_STORE)
  async reentryLink(@Req() request: Request, @Param('id') id: string, @Body() body: { sendZalo?: unknown }) {
    const principal = await this.writer(request);
    return this.staff.reentryLink(principal, id, principal.tenantSlug, { sendZalo: body?.sendZalo === true });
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
    const crm = body?.crm ? await this.crm.validateLink(principal, staffForwardFrom(request), body.crm) : null;
    const result = await this.staff.createInvitation(principal, body, principal.tenantSlug);
    if (crm) await this.crm.applyInvitationLink(principal, result.invitation.id, crm);
    return result;
  }

  @Delete('invitations/:id')
  @HttpCode(204)
  async revokeInvitation(@Req() request: Request, @Param('id') id: string): Promise<void> {
    await this.staff.revokeInvitation(await this.writer(request), id);
  }
}
