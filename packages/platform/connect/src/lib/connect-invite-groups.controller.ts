import {
  CONNECT_PERMISSIONS,
  type ConnectInviteGroupSettings,
  type CreateColleagueInviteBody,
  type CreateCustomerGroupBody,
  type CreateGroupInviteLinkBody,
  type RemoveGroupMemberBody,
  type ReportGroupMemberBody,
  type SaveGroupEventBody,
  type UpdateConnectGroupMetaBody,
} from '@enterprise-platform/contracts-connect';
import { isTenantAdmin } from '@enterprise-platform/contracts-identity';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Inject, NotFoundException, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectAuthService } from './connect-auth.service.js';
import { requestContext } from './connect-cookies.js';
import { customerViewer } from './connect-customer.service.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { ConnectGroupEvents } from './connect-group-events.js';
import { ConnectChat } from './connect-chat.service.js';
import { ConnectInviteGroups, customerRequestView, type ColleagueDecider } from './connect-invite-groups.service.js';
import { ConnectOtpService } from './connect-otp.service.js';
import { ConnectPlatformStore } from './connect-platform-store.js';
import { ConnectStaffService, staffCan, type StaffPrincipal } from './connect-staff.service.js';
import { requireUuid } from './connect-messaging.js';

const NO_STORE = 'no-store';

/**
 * API của KHÁCH cho phần W3 (`/api/connect/v1`): mời đồng nghiệp, duyệt đồng nghiệp, danh bạ đồng nghiệp, tạo nhóm, link nhóm có truy vết, cây người mời, gỡ cả nhánh,
 * báo cáo spam, sự kiện nhóm, xem trước lời mời nhóm (công khai). Thẻ THEO TENANT như mọi route dữ liệu; ghi bằng cookie phải kèm `x-connect-csrf`.
 */
@Controller('connect/v1')
export class ConnectInviteGroupsCustomerController {
  constructor(
    @Inject(ConnectAuthService) private readonly auth: ConnectAuthService,
    @Inject(ConnectOtpService) private readonly otp: ConnectOtpService,
    @Inject(ConnectPlatformStore) private readonly platform: ConnectPlatformStore,
    @Inject(ConnectInviteGroups) private readonly groups: ConnectInviteGroups,
    @Inject(ConnectGroupEvents) private readonly events: ConnectGroupEvents,
  ) {}

  private async reader(request: Request) {
    const principal = await this.auth.principal(request);
    return { principal, viewer: customerViewer(principal) };
  }

  private async writer(request: Request) {
    const context = await this.reader(request);
    this.auth.requireCsrf(request);
    return context;
  }

  private async tenantCode(principal: CustomerPrincipal): Promise<string> {
    const tenant = await this.platform.tenantById(principal.tenantId);
    if (!tenant) throw new NotFoundException('Không tìm thấy doanh nghiệp.');
    return tenant.slug;
  }

  /* --------------------------- Công khai: màn 21 --------------------------- */

  @Get('invite-preview/:tenantCode')
  @Header('Cache-Control', NO_STORE)
  async invitePreview(@Req() request: Request, @Param('tenantCode') tenantCode: string, @Query('invitation') invitation?: string) {
    await this.otp.throttle(`w3-preview:${this.otp.hashIp(requestContext(request).ip)}`, 60, 60);
    return this.groups.invitePreview(await this.otp.tenantOrThrow(tenantCode), invitation);
  }

  /* --------------------------- Màn 5: mời đồng nghiệp --------------------------- */

  @Get('colleague-invites/options')
  @Header('Cache-Control', NO_STORE)
  async colleagueOptions(@Req() request: Request) {
    const { principal } = await this.reader(request);
    return this.groups.colleagueInviteOptions(principal.tenantId, principal.accountId);
  }

  @Get('colleague-invites')
  @Header('Cache-Control', NO_STORE)
  async colleagueInvites(@Req() request: Request) {
    const { principal } = await this.reader(request);
    return this.groups.colleagueInvites(principal.tenantId, principal.accountId);
  }

  @Post('colleague-invites')
  @Header('Cache-Control', NO_STORE)
  async createColleagueInvite(@Req() request: Request, @Body() body: CreateColleagueInviteBody) {
    const { principal } = await this.writer(request);
    return this.groups.createColleagueInvite(principal.tenantId, await this.tenantCode(principal), principal.accountId, body);
  }

  @Delete('colleague-invites/:id')
  @HttpCode(204)
  async revokeColleagueInvite(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { principal } = await this.writer(request);
    await this.groups.revokeColleagueInvite(principal.tenantId, principal.accountId, id);
  }

  @Get('colleague-requests')
  @Header('Cache-Control', NO_STORE)
  async colleagueRequests(@Req() request: Request) {
    const { principal } = await this.reader(request);
    return this.groups.colleagueRequestsOf(principal.tenantId, principal.accountId);
  }

  @Get('colleague-requests/mine')
  @Header('Cache-Control', NO_STORE)
  async myColleagueRequest(@Req() request: Request) {
    const { principal } = await this.reader(request);
    return this.groups.myColleagueStatus(principal.tenantId, principal.accountId);
  }

  @Post('colleague-requests/:id/:decision')
  @HttpCode(200)
  async decideColleague(@Req() request: Request, @Param('id') id: string, @Param('decision') decision: string) {
    const { principal } = await this.writer(request);
    if (decision !== 'approve' && decision !== 'reject') throw new NotFoundException('Không tìm thấy.');
    // DTO phía khách: bỏ người phụ trách (thông tin nội bộ của doanh nghiệp).
    return customerRequestView(await this.groups.decideColleague(principal.tenantId, { type: 'customer', id: principal.accountId, name: principal.displayName }, id, decision === 'approve'));
  }

  @Get('colleagues')
  @Header('Cache-Control', NO_STORE)
  async colleagues(@Req() request: Request) {
    const { principal } = await this.reader(request);
    return this.groups.colleagues(principal.tenantId, principal.accountId);
  }

  /* --------------------------- Màn 6: nhóm do khách tạo --------------------------- */

  @Get('groups/new-options')
  @Header('Cache-Control', NO_STORE)
  async groupOptions(@Req() request: Request) {
    const { principal } = await this.reader(request);
    return this.groups.customerGroupOptions(principal.tenantId, principal.accountId);
  }

  @Post('groups')
  async createGroup(@Req() request: Request, @Body() body: CreateCustomerGroupBody) {
    const { principal, viewer } = await this.writer(request);
    return this.groups.createCustomerGroup(principal.tenantId, viewer, body);
  }

  /* --------------------------- Nhóm: thông tin thêm, link, cây (mirror nhân viên) --------------------------- */

  @Get('chat/conversations/:id/group-meta')
  @Header('Cache-Control', NO_STORE)
  async groupMeta(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.reader(request);
    return this.groups.groupMeta(principal.tenantId, viewer, id);
  }

  @Patch('chat/conversations/:id/group-meta')
  async updateGroupMeta(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateConnectGroupMetaBody) {
    const { principal, viewer } = await this.writer(request);
    return this.groups.updateGroupMeta(principal.tenantId, viewer, id, body);
  }

  @Get('chat/conversations/:id/invite-links')
  @Header('Cache-Control', NO_STORE)
  async inviteLinks(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.reader(request);
    return this.groups.inviteLinks(principal.tenantId, viewer, id);
  }

  @Post('chat/conversations/:id/invite-links')
  @Header('Cache-Control', NO_STORE)
  async createInviteLink(@Req() request: Request, @Param('id') id: string, @Body() body: CreateGroupInviteLinkBody) {
    const { principal, viewer } = await this.writer(request);
    return this.groups.createInviteLink(principal.tenantId, await this.tenantCode(principal), viewer, id, body);
  }

  @Delete('chat/conversations/:id/invite-links/:linkId')
  @HttpCode(204)
  async revokeInviteLink(@Req() request: Request, @Param('id') id: string, @Param('linkId') linkId: string): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.groups.revokeInviteLink(principal.tenantId, viewer, id, linkId);
  }

  @Get('chat/conversations/:id/member-tree')
  @Header('Cache-Control', NO_STORE)
  async memberTree(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.reader(request);
    return this.groups.memberTree(principal.tenantId, viewer, id);
  }

  @Post('chat/conversations/:id/members/remove')
  @HttpCode(200)
  async removeMember(@Req() request: Request, @Param('id') id: string, @Body() body: RemoveGroupMemberBody) {
    const { principal, viewer } = await this.writer(request);
    return this.groups.removeMember(principal.tenantId, viewer, id, body);
  }

  @Post('chat/conversations/:id/members/:memberId/report')
  @HttpCode(200)
  async reportMember(@Req() request: Request, @Param('id') id: string, @Param('memberId') memberId: string, @Body() body: ReportGroupMemberBody) {
    const { principal, viewer } = await this.writer(request);
    return this.groups.reportMember(principal.tenantId, viewer, id, memberId, body);
  }

  /* --------------------------- Màn 22–23: sự kiện --------------------------- */

  @Get('chat/conversations/:id/events')
  @Header('Cache-Control', NO_STORE)
  async listEvents(@Req() request: Request, @Param('id') id: string, @Query('upcoming') upcoming?: string) {
    const { principal, viewer } = await this.reader(request);
    return this.events.list(principal.tenantId, viewer, id, { upcoming: upcoming === '1' || upcoming === 'true' });
  }

  @Post('chat/conversations/:id/events')
  async createEvent(@Req() request: Request, @Param('id') id: string, @Body() body: SaveGroupEventBody) {
    const { principal, viewer } = await this.writer(request);
    return this.events.create(principal.tenantId, viewer, id, body);
  }

  @Get('chat/conversations/:id/events/:eventId')
  @Header('Cache-Control', NO_STORE)
  async getEvent(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string) {
    const { principal, viewer } = await this.reader(request);
    return this.events.get(principal.tenantId, viewer, id, eventId);
  }

  @Patch('chat/conversations/:id/events/:eventId')
  async updateEvent(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string, @Body() body: SaveGroupEventBody) {
    const { principal, viewer } = await this.writer(request);
    return this.events.update(principal.tenantId, viewer, id, eventId, body);
  }

  @Delete('chat/conversations/:id/events/:eventId')
  @HttpCode(204)
  async cancelEvent(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.events.cancel(principal.tenantId, viewer, id, eventId);
  }

  @Put('chat/conversations/:id/events/:eventId/rsvp')
  async rsvp(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string, @Body() body: { response?: unknown }) {
    const { principal, viewer } = await this.writer(request);
    return this.events.rsvp(principal.tenantId, viewer, id, eventId, body?.response ?? null);
  }

  @Put('chat/conversations/:id/events/:eventId/contribution')
  async contribution(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string, @Body() body: { contributed?: unknown }) {
    const { principal, viewer } = await this.writer(request);
    return this.events.contribute(principal.tenantId, viewer, id, eventId, body?.contributed);
  }
}

/**
 * API của NHÂN VIÊN cho phần W3 (`/api/platform/v1/connect`): cấu hình theo công ty, duyệt đồng nghiệp của khách, lưu vết người mời của khách, và các route nhóm mirror phía khách
 * (`chat/conversations/:id/...`) để giao diện và mobile dùng chung. Quyền: tính năng Connect bật + `connect.inbox.view`/`connect.invite.manage` (như mọi route chat), hội thoại kiểm
 * bằng `ConnectChat.access` (nhóm: thành viên hoặc `connect.group.manage`), khách theo phạm vi xem.
 */
@Controller('platform/v1/connect')
export class ConnectInviteGroupsStaffController {
  constructor(
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(ConnectStaffService) private readonly staff: ConnectStaffService,
    @Inject(ConnectChat) private readonly core: ConnectChat,
    @Inject(ConnectInviteGroups) private readonly groups: ConnectInviteGroups,
    @Inject(ConnectGroupEvents) private readonly events: ConnectGroupEvents,
  ) {}

  private async reader(request: Request): Promise<StaffPrincipal & { tenantSlug: string }> {
    return this.access.authorizedPrincipal(request);
  }

  private async writer(request: Request): Promise<StaffPrincipal & { tenantSlug: string }> {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    return principal;
  }

  private async chat(principal: StaffPrincipal) {
    return this.staff.chatFor(principal);
  }

  /** Nhân viên duyệt được yêu cầu nào: người mời là mình; khách mời trong phạm vi và mình phụ trách (hoặc Chờ nhận khi có quyền Hộp thư chung); người quản lý hộp thư/xem tất cả. */
  private decider(p: StaffPrincipal): ColleagueDecider & { type: 'staff' } {
    const manager = staffCan(p, CONNECT_PERMISSIONS.inboxManage) || staffCan(p, CONNECT_PERMISSIONS.customerViewAll);
    let ctx: ReturnType<ConnectChat['scope']['context']> | null = null;
    return {
      type: 'staff', id: p.userId, name: p.displayName,
      mayDecide: async ({ inviterType, inviterId, ownerUserId }) => {
        if (inviterType === 'staff') return inviterId === p.userId || manager;
        ctx ??= this.core.scope.context(p.tenantId, this.staff.scopeActor(p));
        if (!(await this.core.scope.canSee(await this.staffDb(p.tenantId), await ctx, inviterId))) return false;
        return manager || ownerUserId === p.userId || (ownerUserId === null && staffCan(p, CONNECT_PERMISSIONS.inboxShared));
      },
    };
  }

  private async staffDb(tenantId: string) {
    return this.access.pool(tenantId);
  }

  /* --------------------------- Cấu hình (Cài đặt Khách hàng) --------------------------- */

  @Get('invite-group-settings')
  @Header('Cache-Control', NO_STORE)
  async settings(@Req() request: Request) {
    const principal = await this.reader(request);
    await this.staff.requireAccess(principal);
    return this.groups.settings(principal.tenantId);
  }

  @Put('invite-group-settings')
  async saveSettings(@Req() request: Request, @Body() body: Partial<ConnectInviteGroupSettings>) {
    const principal = await this.writer(request);
    await this.staff.requireAccess(principal);
    if (!(isTenantAdmin(principal.roles) || principal.permissions.includes('tenant.manage'))) throw new ForbiddenException('Chỉ quản trị công ty được đổi cấu hình này.');
    return this.groups.updateSettings(principal.tenantId, principal.userId, body ?? {});
  }

  /** Phòng ban + nhân viên để chọn "Danh bạ hiển thị cho khách" (chỉ quản trị công ty). */
  @Get('invite-group-settings/directory-options')
  @Header('Cache-Control', NO_STORE)
  async directoryOptions(@Req() request: Request) {
    const principal = await this.reader(request);
    await this.staff.requireAccess(principal);
    if (!(isTenantAdmin(principal.roles) || principal.permissions.includes('tenant.manage'))) throw new ForbiddenException('Chỉ quản trị công ty được xem mục này.');
    return this.groups.directoryOptions(principal.tenantId);
  }

  /* --------------------------- Đồng nghiệp của khách --------------------------- */

  @Get('colleague-requests')
  @Header('Cache-Control', NO_STORE)
  async colleagueRequests(@Req() request: Request, @Query('customerId') customerId?: string) {
    const principal = await this.reader(request);
    await this.staff.requireAccess(principal);
    return this.groups.staffColleagueRequests(principal.tenantId, { customerId: customerId ? requireUuid(customerId, 'Mã khách') : null, mayDecide: this.decider(principal) });
  }

  @Post('colleague-requests/:id/:decision')
  @HttpCode(200)
  async decideColleague(@Req() request: Request, @Param('id') id: string, @Param('decision') decision: string) {
    const principal = await this.writer(request);
    await this.staff.requireAccess(principal);
    if (decision !== 'approve' && decision !== 'reject') throw new NotFoundException('Không tìm thấy.');
    return this.groups.decideColleague(principal.tenantId, this.decider(principal), id, decision === 'approve');
  }

  /** Ai mời khách này vào, qua đâu; khách này đã mời ai; yêu cầu chờ duyệt (chỉ khách trong phạm vi, ngoài phạm vi 404). */
  @Get('customers/:id/invite-trace')
  @Header('Cache-Control', NO_STORE)
  async inviteTrace(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.reader(request);
    const { chat, tenantId } = await this.chat(principal);
    const customerId = requireUuid(id, 'Mã khách');
    const ctx = await chat.scope.context(tenantId, this.staff.scopeActor(principal));
    if (!(await chat.scope.canSee(await this.staffDb(tenantId), ctx, customerId))) throw new NotFoundException('Không tìm thấy khách.');
    return this.groups.customerInviteTrace(tenantId, customerId, this.decider(principal));
  }

  /* --------------------------- Nhóm (mirror phía khách) --------------------------- */

  @Get('chat/conversations/:id/group-meta')
  @Header('Cache-Control', NO_STORE)
  async groupMeta(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer } = await this.chat(await this.reader(request));
    return this.groups.groupMeta(tenantId, viewer, id);
  }

  @Patch('chat/conversations/:id/group-meta')
  async updateGroupMeta(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateConnectGroupMetaBody) {
    const { tenantId, viewer } = await this.chat(await this.writer(request));
    return this.groups.updateGroupMeta(tenantId, viewer, id, body);
  }

  @Get('chat/conversations/:id/invite-links')
  @Header('Cache-Control', NO_STORE)
  async inviteLinks(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer } = await this.chat(await this.reader(request));
    return this.groups.inviteLinks(tenantId, viewer, id);
  }

  @Post('chat/conversations/:id/invite-links')
  @Header('Cache-Control', NO_STORE)
  async createInviteLink(@Req() request: Request, @Param('id') id: string, @Body() body: CreateGroupInviteLinkBody) {
    const principal = await this.writer(request);
    const { tenantId, viewer } = await this.chat(principal);
    return this.groups.createInviteLink(tenantId, principal.tenantSlug, viewer, id, body);
  }

  @Delete('chat/conversations/:id/invite-links/:linkId')
  @HttpCode(204)
  async revokeInviteLink(@Req() request: Request, @Param('id') id: string, @Param('linkId') linkId: string): Promise<void> {
    const { tenantId, viewer } = await this.chat(await this.writer(request));
    await this.groups.revokeInviteLink(tenantId, viewer, id, linkId);
  }

  @Get('chat/conversations/:id/member-tree')
  @Header('Cache-Control', NO_STORE)
  async memberTree(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer } = await this.chat(await this.reader(request));
    return this.groups.memberTree(tenantId, viewer, id);
  }

  @Post('chat/conversations/:id/members/remove')
  @HttpCode(200)
  async removeMember(@Req() request: Request, @Param('id') id: string, @Body() body: RemoveGroupMemberBody) {
    const { tenantId, viewer } = await this.chat(await this.writer(request));
    return this.groups.removeMember(tenantId, viewer, id, body);
  }

  @Post('chat/conversations/:id/members/:memberId/report')
  @HttpCode(200)
  async reportMember(@Req() request: Request, @Param('id') id: string, @Param('memberId') memberId: string, @Body() body: ReportGroupMemberBody) {
    const { tenantId, viewer } = await this.chat(await this.writer(request));
    return this.groups.reportMember(tenantId, viewer, id, memberId, body);
  }

  @Get('chat/conversations/:id/member-reports')
  @Header('Cache-Control', NO_STORE)
  async memberReports(@Req() request: Request, @Param('id') id: string) {
    const { tenantId, viewer } = await this.chat(await this.reader(request));
    return this.groups.memberReports(tenantId, viewer, id);
  }

  @Get('chat/conversations/:id/events')
  @Header('Cache-Control', NO_STORE)
  async listEvents(@Req() request: Request, @Param('id') id: string, @Query('upcoming') upcoming?: string) {
    const { tenantId, viewer } = await this.chat(await this.reader(request));
    return this.events.list(tenantId, viewer, id, { upcoming: upcoming === '1' || upcoming === 'true' });
  }

  @Post('chat/conversations/:id/events')
  async createEvent(@Req() request: Request, @Param('id') id: string, @Body() body: SaveGroupEventBody) {
    const { tenantId, viewer } = await this.chat(await this.writer(request));
    return this.events.create(tenantId, viewer, id, body);
  }

  @Get('chat/conversations/:id/events/:eventId')
  @Header('Cache-Control', NO_STORE)
  async getEvent(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string) {
    const { tenantId, viewer } = await this.chat(await this.reader(request));
    return this.events.get(tenantId, viewer, id, eventId);
  }

  @Patch('chat/conversations/:id/events/:eventId')
  async updateEvent(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string, @Body() body: SaveGroupEventBody) {
    const { tenantId, viewer } = await this.chat(await this.writer(request));
    return this.events.update(tenantId, viewer, id, eventId, body);
  }

  @Delete('chat/conversations/:id/events/:eventId')
  @HttpCode(204)
  async cancelEvent(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string): Promise<void> {
    const { tenantId, viewer } = await this.chat(await this.writer(request));
    await this.events.cancel(tenantId, viewer, id, eventId);
  }

  @Put('chat/conversations/:id/events/:eventId/rsvp')
  async rsvp(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string, @Body() body: { response?: unknown }) {
    const { tenantId, viewer } = await this.chat(await this.writer(request));
    return this.events.rsvp(tenantId, viewer, id, eventId, body?.response ?? null);
  }

  @Put('chat/conversations/:id/events/:eventId/contribution')
  async contribution(@Req() request: Request, @Param('id') id: string, @Param('eventId') eventId: string, @Body() body: { contributed?: unknown }) {
    const { tenantId, viewer } = await this.chat(await this.writer(request));
    return this.events.contribute(tenantId, viewer, id, eventId, body?.contributed);
  }
}
