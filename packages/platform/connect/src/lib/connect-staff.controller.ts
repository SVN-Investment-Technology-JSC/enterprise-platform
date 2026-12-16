import type { CreateInvitationBody, InitiateAttachmentBody, SendMessageBody } from '@enterprise-platform/contracts-connect';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectStaffService, type InboxQuery, type StaffPrincipal } from './connect-staff.service.js';

const NO_STORE = 'no-store';

/**
 * API của NHÂN VIÊN cho hộp thư khách (`/api/platform/v1/connect`). Người dùng được giải quyền từ DB (`authorizedPrincipal`: JWT RS256 của Platform);
 * thẻ khách không phải JWT này nên không bao giờ qua được. Mọi route kiểm tính năng bật cho tenant và quyền connect.* ở tầng dịch vụ. Ghi cần CSRF.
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

  @Get('conversations')
  @Header('Cache-Control', NO_STORE)
  async conversations(@Req() request: Request, @Query() query: InboxQuery) {
    return this.staff.conversations(await this.reader(request), query);
  }

  @Get('conversations/:id')
  @Header('Cache-Control', NO_STORE)
  async conversation(@Req() request: Request, @Param('id') id: string) {
    return this.staff.conversation(await this.reader(request), id);
  }

  @Get('conversations/:id/messages')
  @Header('Cache-Control', NO_STORE)
  async messages(@Req() request: Request, @Param('id') id: string, @Query() query: { before?: string; limit?: string }) {
    return this.staff.messages(await this.reader(request), id, query);
  }

  @Post('conversations/:id/messages')
  @HttpCode(201)
  async send(@Req() request: Request, @Param('id') id: string, @Body() body: SendMessageBody) {
    return this.staff.send(await this.writer(request), id, body);
  }

  @Post('conversations/:id/read')
  @HttpCode(200)
  async read(@Req() request: Request, @Param('id') id: string) {
    return this.staff.markRead(await this.writer(request), id);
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

  @Post('conversations/:id/attachments')
  @HttpCode(201)
  async initiate(@Req() request: Request, @Param('id') id: string, @Body() body: InitiateAttachmentBody) {
    return this.staff.initiateAttachment(await this.writer(request), id, body);
  }

  @Post('attachments/:id/complete')
  @HttpCode(200)
  async complete(@Req() request: Request, @Param('id') id: string) {
    return this.staff.completeAttachment(await this.writer(request), id);
  }

  @Get('attachments/:id/url')
  @Header('Cache-Control', NO_STORE)
  async url(@Req() request: Request, @Param('id') id: string, @Query('download') download?: string) {
    return this.staff.attachmentUrl(await this.reader(request), id, download === 'true');
  }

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
