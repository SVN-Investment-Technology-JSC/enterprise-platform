import { timingSafeEqual } from 'node:crypto';
import type { ConnectCallSettings, ConnectCustomerCallPrefs, CreateConnectMeetingBody, UpdateConnectMeetingSessionBody } from '@enterprise-platform/contracts-connect';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, Put, Query, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectAuthService } from './connect-auth.service.js';
import { ConnectCallHistory } from './connect-call-history.js';
import { ConnectCallService, parseIdList } from './connect-call.service.js';
import { ConnectGoiHopService } from './connect-goi-hop.service.js';
import { ConnectMeetings } from './connect-meetings.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const NO_STORE = 'no-store';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GỌI NHÓM, LỊCH SỬ GỌI và HỌP ONLINE — phía NHÂN VIÊN (`/api/platform/v1/connect`, JWT RS256 của Platform; ghi cần CSRF). Phạm vi như mọi đường đọc hộp thư khách
 * (`ConnectChat.access`: ngoài phạm vi = 404). Tài liệu: `docs/svn-connect-mau/w6-goi-hop.md`.
 */
@Controller('platform/v1/connect')
export class ConnectGoiHopStaffController {
  constructor(
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(ConnectCallService) private readonly calls: ConnectCallService,
    @Inject(ConnectCallHistory) private readonly history: ConnectCallHistory,
    @Inject(ConnectMeetings) private readonly meetings: ConnectMeetings,
    @Inject(ConnectGoiHopService) private readonly settingsService: ConnectGoiHopService,
  ) {}

  private reader(request: Request): Promise<StaffPrincipal & { tenantSlug: string }> {
    return this.access.authorizedPrincipal(request);
  }

  private async writer(request: Request): Promise<StaffPrincipal & { tenantSlug: string }> {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    return principal;
  }

  @Get('call-settings')
  @Header('Cache-Control', NO_STORE)
  async settings(@Req() request: Request) {
    return this.settingsService.settings(await this.reader(request));
  }

  @Put('call-settings')
  @Header('Cache-Control', NO_STORE)
  async updateSettings(@Req() request: Request, @Body() body: Partial<Record<keyof ConnectCallSettings, unknown>>) {
    return this.settingsService.updateSettings(await this.writer(request), body);
  }

  /** "👥 Thêm người": khách của hội thoại, thành viên nhân viên, và nhân viên của công ty khi gõ `q` (từ 2 ký tự). */
  @Get('chat/conversations/:id/call-candidates')
  @Header('Cache-Control', NO_STORE)
  async candidates(@Req() request: Request, @Param('id') id: string, @Query('q') q?: string) {
    return this.calls.staffCandidates(await this.reader(request), id, q);
  }

  /** realtime-api hỏi (bằng cookie của chính nhân viên) khi nhân viên mời thêm người vào cuộc gọi Connect. */
  @Get('chat/conversations/:id/call-add-check')
  @Header('Cache-Control', NO_STORE)
  async addCheck(@Req() request: Request, @Param('id') id: string, @Query('userIds') userIds?: string, @Query('customerIds') customerIds?: string) {
    if (!UUID.test(id)) throw new NotFoundException('Không tìm thấy hội thoại.');
    return this.calls.staffAddCheck(await this.reader(request), id.toLowerCase(), parseIdList(userIds), parseIdList(customerIds));
  }

  @Get('chat/conversations/:id/calls')
  @Header('Cache-Control', NO_STORE)
  async conversationCalls(@Req() request: Request, @Param('id') id: string, @Query() query: { before?: string; limit?: string }) {
    return this.history.forConversation(await this.reader(request), id, query);
  }

  /** Lịch sử gọi trong hồ sơ khách (khối "Hồ sơ ERP"). */
  @Get('customers/:id/calls')
  @Header('Cache-Control', NO_STORE)
  async customerCalls(@Req() request: Request, @Param('id') id: string, @Query() query: { before?: string; limit?: string }) {
    return this.history.forCustomer(await this.reader(request), id, query);
  }

  @Get('chat/conversations/:id/meetings')
  @Header('Cache-Control', NO_STORE)
  async conversationMeetings(@Req() request: Request, @Param('id') id: string) {
    return this.meetings.staffList(await this.reader(request), id);
  }

  @Post('chat/conversations/:id/meetings')
  @HttpCode(201)
  @Header('Cache-Control', NO_STORE)
  async createMeeting(@Req() request: Request, @Param('id') id: string, @Body() body: CreateConnectMeetingBody) {
    return this.meetings.staffCreate(await this.writer(request), id, body);
  }

  @Get('meetings/:id')
  @Header('Cache-Control', NO_STORE)
  async meeting(@Req() request: Request, @Param('id') id: string) {
    return this.meetings.staffGet(await this.reader(request), id);
  }

  @Post('meetings/:id/cancel')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async cancelMeeting(@Req() request: Request, @Param('id') id: string) {
    return this.meetings.staffCancel(await this.writer(request), id);
  }

  @Put('meetings/:id/session')
  @Header('Cache-Control', NO_STORE)
  async updateSession(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateConnectMeetingSessionBody) {
    return this.meetings.staffUpdateSession(await this.writer(request), id, body);
  }
}

/**
 * Phía KHÁCH (`/api/connect/v1`, thẻ khách THEO TENANT; ghi bằng cookie cần `x-connect-csrf`). Khách chỉ thấy cuộc họp của hội thoại mình là thành viên, chỉ người của
 * chính hội thoại trong "Thêm người". Vào phòng họp / thêm người vào cuộc gọi đi qua realtime-api (`/api/connect/v1/calls/...`).
 */
@Controller('connect/v1')
export class ConnectGoiHopCustomerController {
  constructor(
    @Inject(ConnectAuthService) private readonly auth: ConnectAuthService,
    @Inject(ConnectCallService) private readonly calls: ConnectCallService,
    @Inject(ConnectMeetings) private readonly meetings: ConnectMeetings,
    @Inject(ConnectGoiHopService) private readonly settingsService: ConnectGoiHopService,
  ) {}

  private principal(request: Request) {
    return this.auth.principal(request);
  }

  private async writer(request: Request) {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return principal;
  }

  /** Route tĩnh, đặt trước `meetings/:id`. */
  @Get('meetings/config')
  @Header('Cache-Control', NO_STORE)
  async config(@Req() request: Request) {
    return this.meetings.customerConfig(await this.principal(request));
  }

  @Get('meetings')
  @Header('Cache-Control', NO_STORE)
  async list(@Req() request: Request, @Query('conversationId') conversationId?: string) {
    return this.meetings.customerList(await this.principal(request), conversationId || undefined);
  }

  @Post('meetings')
  @HttpCode(201)
  @Header('Cache-Control', NO_STORE)
  async create(@Req() request: Request, @Body() body: CreateConnectMeetingBody) {
    return this.meetings.customerCreate(await this.writer(request), body);
  }

  @Get('meetings/:id')
  @Header('Cache-Control', NO_STORE)
  async get(@Req() request: Request, @Param('id') id: string) {
    return this.meetings.customerGet(await this.principal(request), id);
  }

  @Post('meetings/:id/cancel')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async cancel(@Req() request: Request, @Param('id') id: string) {
    return this.meetings.customerCancel(await this.writer(request), id);
  }

  @Get('me/call-prefs')
  @Header('Cache-Control', NO_STORE)
  async prefs(@Req() request: Request) {
    return this.settingsService.prefs(await this.principal(request));
  }

  @Put('me/call-prefs')
  @Header('Cache-Control', NO_STORE)
  async updatePrefs(@Req() request: Request, @Body() body: Partial<Record<keyof ConnectCustomerCallPrefs, unknown>>) {
    return this.settingsService.updatePrefs(await this.writer(request), body);
  }

  @Get('chat/conversations/:id/call-candidates')
  @Header('Cache-Control', NO_STORE)
  async candidates(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.principal(request);
    return this.calls.customerCandidates(principal.tenantId, principal.accountId, id);
  }
}

/** Đường NỘI BỘ cho realtime-api (`x-service-token`; gateway chặn `/internal/v1` từ ngoài): khách mời thêm người, khách vào phòng họp. */
@Controller('platform/internal/v1/connect')
export class ConnectGoiHopInternalController {
  constructor(
    @Inject(ConnectCallService) private readonly calls: ConnectCallService,
    @Inject(ConnectMeetings) private readonly meetings: ConnectMeetings,
  ) {}

  @Get('calls/add-check/:tenantId/:conversationId')
  @Header('Cache-Control', NO_STORE)
  async addCheck(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('conversationId') conversationId: string,
    @Query('customerId') customerId?: string,
    @Query('userIds') userIds?: string,
    @Query('customerIds') customerIds?: string,
  ) {
    authorizeService(request);
    if (!UUID.test(tenantId) || !UUID.test(conversationId) || !customerId || !UUID.test(customerId)) throw new NotFoundException();
    return this.calls.customerAddCheck(tenantId.toLowerCase(), customerId.toLowerCase(), conversationId.toLowerCase(), parseIdList(userIds), parseIdList(customerIds));
  }

  @Get('meetings/:tenantId/:meetingId/access')
  @Header('Cache-Control', NO_STORE)
  async meetingAccess(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('meetingId') meetingId: string, @Query('customerId') customerId?: string) {
    authorizeService(request);
    if (!UUID.test(tenantId) || !UUID.test(meetingId) || !customerId || !UUID.test(customerId)) throw new NotFoundException();
    return this.meetings.customerAccess(tenantId.toLowerCase(), customerId.toLowerCase(), meetingId.toLowerCase());
  }
}

function authorizeService(request: Request): void {
  const expected = process.env['INTERNAL_SERVICE_TOKEN'];
  const given = request.headers['x-service-token'];
  if (!expected || typeof given !== 'string' || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    throw new UnauthorizedException('Service identity không hợp lệ.');
  }
}
