import {
  CUSTOMER_REFRESH_COOKIE,
  IDENTITY_REFRESH_COOKIE,
  type CustomerSessionResponse,
  type IdentitySessionResponse,
  type JoinTenantBody,
  type RegisterDeviceBody,
  type RequestOtpBody,
  type StartGuestBody,
  type UpdateConnectConversationRequest,
  type VerifyOtpBody,
} from '@enterprise-platform/contracts-connect';
import type { CreateChatPollRequest, ReactChatMessageRequest, SaveChatNoteRequest, SendChatMessageRequest, UpdateChatGroupSettingsRequest, UpdateChatLocationRequest, UpdateChatMessageRequest } from '@enterprise-platform/contracts-chat';
import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ConnectAuthService, type IssuedIdentity, type IssuedSession } from './connect-auth.service.js';
import { clearIdentityCookies, clearTenantCookies, requestContext, wantsTokens, writeIdentityCookies, writeTenantCookies } from './connect-cookies.js';
import { customerViewer, ConnectCustomerService } from './connect-customer.service.js';
import { ConnectOtpService } from './connect-otp.service.js';

const NO_STORE = 'no-store';

/**
 * API của KHÁCH (`/api/connect/v1`). Hai loại thẻ, KHÔNG thay thế nhau:
 *  - thẻ DANH TÍNH = TÀI KHOẢN CHUNG (cookie `ep_connect_id` / Bearer `cid1.`): các route `identity/*` (OTP cũ) và `account/*` (`connect-account.controller.ts`);
 *  - thẻ THEO TENANT (cookie `ep_connect` / Bearer `cx1.`): mọi route dữ liệu chat (`chat/*`...). Tenant luôn lấy từ thẻ; không có tham số `tenant_id` ở route nào.
 * Route ghi dùng cookie phải kèm `x-connect-csrf`. Route chat mirror chat nội bộ (`/api/platform/v1/chat`) cùng hậu tố để giao diện và mobile tái dùng.
 */
@Controller('connect/v1')
export class ConnectCustomerController {
  constructor(
    @Inject(ConnectAuthService) private readonly auth: ConnectAuthService,
    @Inject(ConnectOtpService) private readonly otp: ConnectOtpService,
    @Inject(ConnectCustomerService) private readonly customers: ConnectCustomerService,
  ) {}

  /* ------------------------------ Công khai ------------------------------ */

  /** Tuỳ chọn đăng nhập chung (kênh Zalo bật chưa, có captcha không); không lộ gì về doanh nghiệp nào. */
  @Get('auth/options')
  @Header('Cache-Control', NO_STORE)
  async loginOptions(@Req() request: Request) {
    await this.otp.throttle(`options:${this.otp.hashIp(requestContext(request).ip)}`, 120, 60);
    return this.auth.loginOptions();
  }

  @Get('portal/:tenantCode')
  @Header('Cache-Control', NO_STORE)
  async portal(@Req() request: Request, @Param('tenantCode') tenantCode: string, @Query('invitation') invitation?: string) {
    // Điểm công khai dò mã doanh nghiệp/lời mời: giới hạn theo IP.
    await this.otp.throttle(`portal:${this.otp.hashIp(requestContext(request).ip)}`, 120, 60);
    return { ...(await this.auth.portal(tenantCode, invitation, requestContext(request))), captchaSiteKey: this.auth.captchaSiteKey };
  }

  /**
   * ĐÃ BỎ (24/12): "Bắt đầu" không mật khẩu bằng link/QR. Luôn trả 403 `account_required` (app/trang cũ) — khách phải xác nhận số + đặt/nhập mật khẩu
   * (`account/invite/*`, `account/register`). Giữ route để app cũ nhận lỗi rõ ràng thay vì 404.
   */
  @Post('guest/start')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async startGuest(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: StartGuestBody) {
    return this.respondTenant(request, response, await this.auth.startGuest(body, requestContext(request)));
  }

  /** Xin mã OTP Zalo để xác minh số điện thoại (TUỲ CHỌN; chỉ chạy khi OA đã cấu hình, nếu không thì phản hồi chung nhưng không gửi gì). */
  @Post('auth/otp/request')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async requestOtp(@Req() request: Request, @Body() body: RequestOtpBody) {
    return this.otp.request(body, requestContext(request));
  }

  @Post('auth/otp/verify')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async verify(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: VerifyOtpBody) {
    return this.respondIdentity(request, response, await this.auth.verify(body, requestContext(request)));
  }

  /** Làm mới thẻ THEO TENANT (xoay vòng refresh). */
  @Post('auth/refresh')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: { refreshToken?: string } | undefined) {
    const fromCookie = request.cookies?.[CUSTOMER_REFRESH_COOKIE] as string | undefined;
    if (fromCookie && !body?.refreshToken) this.auth.requireCsrf(request);
    return this.respondTenant(request, response, await this.auth.refresh(body?.refreshToken ?? fromCookie, requestContext(request)));
  }

  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    await this.auth.logout(principal, requestContext(request));
    clearTenantCookies(response);
  }

  private respondTenant(request: Request, response: Response, issued: IssuedSession): CustomerSessionResponse {
    writeTenantCookies(response, issued);
    return wantsTokens(request) ? { ...issued.response, accessToken: issued.accessToken, refreshToken: issued.refreshToken } : issued.response;
  }

  private respondIdentity(request: Request, response: Response, issued: IssuedIdentity): IdentitySessionResponse {
    writeIdentityCookies(response, issued);
    const mobile = wantsTokens(request);
    const tenantSession = issued.tenantSession && mobile ? { ...issued.tenantSession.response, accessToken: issued.tenantSession.accessToken, refreshToken: issued.tenantSession.refreshToken } : (issued.tenantSession?.response ?? null);
    return { ...issued.response, session: tenantSession, ...(mobile ? { accessToken: issued.accessToken, refreshToken: issued.refreshToken } : {}) };
  }

  /* ------------------------ Ghép thiết bị bằng QR / mã ngắn ------------------------ */

  @Post('pairing/start')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async pairingStart(@Req() request: Request, @Body() body: { deviceName?: string }) {
    return this.auth.startPairing(body, requestContext(request));
  }

  @Post('pairing/claim')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async pairingClaim(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: { pairingId?: string; pollSecret?: string }) {
    const result = await this.auth.claimPairing(body?.pairingId, body?.pollSecret, requestContext(request));
    return result.session ? { status: result.status, session: this.respondTenant(request, response, result.session) } : { status: result.status };
  }

  @Get('pairing/:code')
  @Header('Cache-Control', NO_STORE)
  async pairingInfo(@Req() request: Request, @Param('code') code: string) {
    return this.auth.pairingInfo(await this.auth.principal(request), code);
  }

  @Post('pairing/:code/approve')
  @HttpCode(204)
  async pairingApprove(@Req() request: Request, @Param('code') code: string): Promise<void> {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    await this.auth.decidePairing(principal, code, true);
  }

  @Post('pairing/:code/deny')
  @HttpCode(204)
  async pairingDeny(@Req() request: Request, @Param('code') code: string): Promise<void> {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    await this.auth.decidePairing(principal, code, false);
  }

  /* --------------------- Nâng cấp vãng lai → đã xác minh (tuỳ chọn) --------------------- */

  @Post('upgrade/request')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async upgradeRequest(@Req() request: Request, @Body() body: { phone?: string; captchaToken?: string }) {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return this.auth.requestUpgrade(principal, body, requestContext(request));
  }

  @Post('upgrade/verify')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async upgradeVerify(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: { requestId?: string; code?: string }) {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return this.respondIdentity(request, response, await this.auth.verifyUpgrade(principal, body, requestContext(request)));
  }

  /* ----------------------- Danh tính: nhiều doanh nghiệp, đổi thẻ ----------------------- */

  @Post('identity/refresh')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async identityRefresh(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: { refreshToken?: string } | undefined) {
    const fromCookie = request.cookies?.[IDENTITY_REFRESH_COOKIE] as string | undefined;
    if (fromCookie && !body?.refreshToken) this.auth.requireCsrf(request);
    return this.respondIdentity(request, response, await this.auth.refreshIdentity(body?.refreshToken ?? fromCookie, requestContext(request)));
  }

  @Get('identity/tenants')
  @Header('Cache-Control', NO_STORE)
  async identityTenants(@Req() request: Request) {
    const identity = await this.auth.identityPrincipal(request);
    return { identity: { id: identity.identityId, displayName: identity.displayName }, tenants: await this.auth.tenants(identity.identityId) };
  }

  /** Đổi doanh nghiệp: thẻ danh tính → thẻ theo tenant (không OTP lại). */
  @Post('identity/tenants/:tenantCode/token')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async identityToken(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('tenantCode') tenantCode: string) {
    const identity = await this.auth.identityPrincipal(request);
    this.auth.requireCsrf(request);
    return this.respondTenant(request, response, await this.auth.tenantToken(identity, tenantCode, requestContext(request)));
  }

  /** Xác nhận "Tham gia <doanh nghiệp>?" bằng lời mời mới. */
  @Post('identity/join')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async identityJoin(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: JoinTenantBody) {
    const identity = await this.auth.identityPrincipal(request);
    this.auth.requireCsrf(request);
    const result = await this.auth.join(identity, body, requestContext(request));
    return { tenants: result.tenants, session: this.respondTenant(request, response, result.session) };
  }

  @Get('identity/sessions')
  @Header('Cache-Control', NO_STORE)
  async identitySessions(@Req() request: Request) {
    return this.auth.identitySessions(await this.auth.identityPrincipal(request));
  }

  @Post('identity/logout')
  @HttpCode(204)
  async identityLogout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    const identity = await this.auth.identityPrincipal(request);
    this.auth.requireCsrf(request);
    await this.auth.logoutIdentity(identity, requestContext(request));
    clearIdentityCookies(response);
  }

  @Post('identity/phone/request')
  @HttpCode(200)
  async phoneRequest(@Req() request: Request, @Body() body: { phone?: string; captchaToken?: string }) {
    const identity = await this.auth.identityPrincipal(request);
    this.auth.requireCsrf(request);
    return this.auth.requestPhoneChange(identity, body?.phone, requestContext(request), body?.captchaToken);
  }

  @Post('identity/phone/verify')
  @HttpCode(200)
  async phoneVerify(@Req() request: Request, @Body() body: { requestId?: string; code?: string; oldRequestId?: string; oldCode?: string }) {
    const identity = await this.auth.identityPrincipal(request);
    this.auth.requireCsrf(request);
    return this.auth.verifyPhoneChange(identity, body, requestContext(request));
  }

  @Post('identity/delete/request')
  @HttpCode(200)
  async deleteRequest(@Req() request: Request, @Body() body: { captchaToken?: string }) {
    const identity = await this.auth.identityPrincipal(request);
    this.auth.requireCsrf(request);
    return this.auth.requestDelete(identity, requestContext(request), body?.captchaToken);
  }

  @Post('identity/delete/verify')
  @HttpCode(204)
  async deleteVerify(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: { requestId?: string; code?: string }): Promise<void> {
    const identity = await this.auth.identityPrincipal(request);
    this.auth.requireCsrf(request);
    await this.auth.verifyDelete(identity, body, requestContext(request));
    clearIdentityCookies(response);
  }

  /* ------------------------------ Hồ sơ, phiên, thiết bị (theo tenant) ------------------------------ */

  @Get('me')
  @Header('Cache-Control', NO_STORE)
  async me(@Req() request: Request) {
    const principal = await this.auth.principal(request);
    // `hasAccount`: đã gắn tài khoản chung chưa (chưa: màn "Đặt mật khẩu để tiếp tục" bằng `account/claim`); `hasPassword`: tài khoản đó đã có mật khẩu chưa
    // (chưa: đặt mật khẩu bằng `PUT account/password`). Thiếu một trong hai thì máy chủ chặn chat (403 `account_required` / `password_required`).
    const state = await this.auth.accountState(principal);
    return { id: principal.accountId, displayName: principal.displayName, hasAccount: state.hasAccount, hasPassword: state.hasPassword };
  }

  @Patch('me')
  async updateMe(@Req() request: Request, @Body() body: { displayName?: string }) {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return this.customers.updateName(principal, body?.displayName);
  }

  @Get('sessions')
  @Header('Cache-Control', NO_STORE)
  async sessions(@Req() request: Request) {
    return this.customers.sessions(await this.auth.principal(request));
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  async revokeSession(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    await this.customers.revokeSession(principal, id);
  }

  @Get('me/notifications')
  @Header('Cache-Control', NO_STORE)
  async notifications(@Req() request: Request) {
    return this.customers.notifyPrefs(await this.auth.principal(request));
  }

  @Put('me/notifications')
  async setNotifications(@Req() request: Request, @Body() body: { browser?: boolean; app?: boolean; zalo?: boolean; preview?: boolean }) {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return this.customers.setNotifyPrefs(principal, body);
  }

  @Get('push/config')
  @Header('Cache-Control', NO_STORE)
  async pushConfig(@Req() request: Request) {
    return this.customers.pushConfig(await this.auth.principal(request));
  }

  @Post('devices')
  @HttpCode(204)
  async registerDevice(@Req() request: Request, @Body() body: RegisterDeviceBody): Promise<void> {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    await this.customers.registerDevice(principal, body);
  }

  @Post('devices/remove')
  @HttpCode(204)
  async removeDevice(@Req() request: Request, @Body() body: { kind?: unknown; token?: unknown }): Promise<void> {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    await this.customers.removeDevice(principal, body?.kind, body?.token);
  }

  /* ------------------- Chat: mirror `/api/platform/v1/chat` (cùng hậu tố) ------------------- */

  private async viewer(request: Request) {
    const principal = await this.auth.principal(request);
    return { principal, viewer: customerViewer(principal) };
  }

  private async writer(request: Request) {
    const context = await this.viewer(request);
    this.auth.requireCsrf(request);
    return context;
  }

  @Get('chat/conversations')
  @Header('Cache-Control', NO_STORE)
  async conversations(@Req() request: Request) {
    return this.customers.list((await this.viewer(request)).principal);
  }

  @Get('chat/unread')
  @Header('Cache-Control', NO_STORE)
  async unread(@Req() request: Request) {
    const { items, unreadTotal } = await this.customers.list((await this.viewer(request)).principal);
    return { unreadTotal, conversations: items.map((c) => ({ conversationId: c.id, unreadCount: c.unreadCount })) };
  }

  @Post('chat/conversations/read-all')
  @HttpCode(200)
  async readAll(@Req() request: Request) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.readAll(principal.tenantId, viewer, await this.customers.conversationIds(principal));
  }

  @Get('chat/conversations/:id')
  @Header('Cache-Control', NO_STORE)
  async conversation(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.viewer(request);
    await this.customers.chat.access(principal.tenantId, viewer, id);
    return (await this.customers.chat.conversationViews(principal.tenantId, viewer, [id]))[0];
  }

  @Patch('chat/conversations/:id')
  async updateConversation(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateConnectConversationRequest) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.updatePrefs(principal.tenantId, viewer, id, body);
  }

  @Get('chat/conversations/:id/messages')
  @Header('Cache-Control', NO_STORE)
  async messages(@Req() request: Request, @Param('id') id: string, @Query() query: { before?: string; limit?: string }) {
    const { principal, viewer } = await this.viewer(request);
    return this.customers.chat.page(principal.tenantId, viewer, id, query);
  }

  @Get('chat/conversations/:id/messages/search')
  @Header('Cache-Control', NO_STORE)
  async search(@Req() request: Request, @Param('id') id: string, @Query() query: { q?: string; before?: string }) {
    const { principal, viewer } = await this.viewer(request);
    return this.customers.chat.search(principal.tenantId, viewer, id, query);
  }

  @Post('chat/conversations/:id/messages')
  @HttpCode(201)
  async send(@Req() request: Request, @Param('id') id: string, @Body() body: SendChatMessageRequest) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.send(principal.tenantId, viewer, id, body);
  }

  @Post('chat/conversations/:id/read')
  @HttpCode(200)
  async read(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.markRead(principal.tenantId, viewer, id);
  }

  @Post('chat/conversations/:id/clear')
  @HttpCode(204)
  async clear(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.customers.chat.clear(principal.tenantId, viewer, id, false);
  }

  @Post('chat/conversations/:id/delete')
  @HttpCode(204)
  async deleteConversation(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.customers.chat.clear(principal.tenantId, viewer, id, true);
  }

  @Post('chat/conversations/:id/leave')
  @HttpCode(204)
  async leave(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { principal } = await this.writer(request);
    await this.customers.leave(principal, id);
  }

  /** Khách là trưởng nhóm giải tán nhóm (204); như phía nhân viên. */
  @Post('chat/conversations/:id/dissolve')
  @HttpCode(204)
  async dissolve(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.customers.chat.groups.dissolve(principal.tenantId, viewer, id);
  }

  @Patch('chat/messages/:id')
  async edit(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateChatMessageRequest) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.edit(principal.tenantId, viewer, id, body?.body, body?.mentions);
  }

  @Delete('chat/messages/:id')
  @HttpCode(204)
  async recall(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.customers.chat.recall(principal.tenantId, viewer, id);
  }

  @Put('chat/messages/:id/reaction')
  async react(@Req() request: Request, @Param('id') id: string, @Body() body: ReactChatMessageRequest) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.react(principal.tenantId, viewer, id, body?.reaction ?? null);
  }

  /** Vị trí trực tiếp: người gửi báo vị trí mới (≥ 5 giây một lần; sớm hơn bị bỏ qua êm). `{ live }`: false khi đã hết hạn / đã dừng. */
  @Post('chat/conversations/:id/messages/:messageId/location')
  @HttpCode(200)
  async updateLocation(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string, @Body() body: UpdateChatLocationRequest) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.locations.update(principal.tenantId, viewer, id, messageId, body);
  }

  @Post('chat/conversations/:id/messages/:messageId/location/stop')
  @HttpCode(200)
  async stopLocation(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.locations.stop(principal.tenantId, viewer, id, messageId);
  }

  @Get('chat/conversations/:id/messages/:messageId/location/trail')
  @Header('Cache-Control', NO_STORE)
  async locationTrail(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string) {
    const { principal, viewer } = await this.viewer(request);
    return this.customers.chat.locations.trail(principal.tenantId, viewer, id, messageId);
  }

  @Put('chat/messages/:id/pin')
  async pin(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.pin(principal.tenantId, viewer, id, true);
  }

  /** Nhắc hẹn (mirror chat nội bộ): khách chỉ tạo "Nhắc tôi" (`audience: 'ALL'` → 400); thấy thêm nhắc "Cả cuộc" của nhân viên. */
  @Get('chat/reminders/conversations/:conversationId')
  @Header('Cache-Control', NO_STORE)
  async reminders(@Req() request: Request, @Param('conversationId') conversationId: string) {
    const { principal, viewer } = await this.viewer(request);
    return this.customers.chat.reminders.list(principal.tenantId, viewer, conversationId);
  }

  @Post('chat/reminders/conversations/:conversationId')
  async createReminder(@Req() request: Request, @Param('conversationId') conversationId: string, @Body() body: unknown) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.reminders.create(principal.tenantId, viewer, conversationId, body);
  }

  @Patch('chat/reminders/:reminderId')
  async updateReminder(@Req() request: Request, @Param('reminderId') reminderId: string, @Body() body: unknown) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.reminders.update(principal.tenantId, viewer, reminderId, body);
  }

  @Delete('chat/reminders/:reminderId')
  @HttpCode(204)
  async removeReminder(@Req() request: Request, @Param('reminderId') reminderId: string): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.customers.chat.reminders.remove(principal.tenantId, viewer, reminderId);
  }

  @Delete('chat/messages/:id/pin')
  async unpin(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.pin(principal.tenantId, viewer, id, false);
  }

  @Post('chat/messages/:id/forward')
  @HttpCode(201)
  async forward(@Req() request: Request, @Param('id') id: string, @Body() body: { conversationIds?: string[] }) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.forward(principal.tenantId, viewer, id, body?.conversationIds);
  }

  /* ---------------------------------- Tệp ---------------------------------- */

  @Post('chat/attachments/uploads')
  @HttpCode(201)
  async initiate(@Req() request: Request, @Body() body: { conversationId?: string; fileName?: string; contentType?: string; sizeBytes?: number }) {
    const { principal } = await this.writer(request);
    return this.customers.initiateAttachment(principal, body);
  }

  @Post('chat/attachments/:id/complete')
  @HttpCode(200)
  async complete(@Req() request: Request, @Param('id') id: string) {
    const { principal } = await this.writer(request);
    return this.customers.completeAttachment(principal, id);
  }

  @Get('chat/attachments/:id/url')
  @Header('Cache-Control', NO_STORE)
  async url(@Req() request: Request, @Param('id') id: string, @Query('download') download?: string) {
    const { principal } = await this.viewer(request);
    return this.customers.attachmentUrl(principal, id, download === 'true');
  }

  /* ----- Nhóm nâng cao: cùng đường dẫn với phía nhân viên (khách là thành viên nhóm) ----- */

  /** Nhịp "đang xem hội thoại này" (204): để không đẩy thông báo cho hội thoại khách đang mở. */
  @Post('chat/conversations/:id/viewing')
  @HttpCode(204)
  async viewing(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { principal } = await this.writer(request);
    await this.customers.viewing(principal, id);
  }

  @Get('chat/conversations/:id/shared')
  @Header('Cache-Control', NO_STORE)
  async shared(@Req() request: Request, @Param('id') id: string, @Query() query: { kind?: string; before?: string; limit?: string }) {
    const { principal, viewer } = await this.viewer(request);
    return this.customers.chat.shared(principal.tenantId, viewer, id, query);
  }

  @Get('chat/conversations/:id/group-info')
  @Header('Cache-Control', NO_STORE)
  async groupInfo(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.viewer(request);
    return this.customers.chat.groups.info(principal.tenantId, viewer, id);
  }

  @Patch('chat/conversations/:id/group-settings')
  async groupSettings(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateChatGroupSettingsRequest) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.groups.updateSettings(principal.tenantId, viewer, id, body);
  }

  @Put('chat/conversations/:id/members/:memberId/role')
  @HttpCode(204)
  async memberRole(@Req() request: Request, @Param('id') id: string, @Param('memberId') memberId: string, @Body() body: { role?: string }): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.customers.chat.groups.setRole(principal.tenantId, viewer, id, memberId, body?.role);
  }

  @Post('chat/conversations/:id/transfer-owner')
  @HttpCode(204)
  async transferOwner(@Req() request: Request, @Param('id') id: string, @Body() body: { userId?: string }): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.customers.chat.groups.transferOwner(principal.tenantId, viewer, id, body?.userId);
  }

  @Post('chat/conversations/:id/join-requests/:customerId/:decision')
  @HttpCode(204)
  async decideJoin(@Req() request: Request, @Param('id') id: string, @Param('customerId') customerId: string, @Param('decision') decision: string): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.customers.chat.groups.decideJoin(principal.tenantId, viewer, id, customerId, decision === 'approve');
  }

  @Patch('chat/conversations/:id/title')
  @HttpCode(204)
  async rename(@Req() request: Request, @Param('id') id: string, @Body() body: { title?: string }): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.customers.chat.groups.rename(principal.tenantId, viewer, id, body?.title);
  }

  @Put('chat/conversations/:id/group-avatar')
  async setAvatar(@Req() request: Request, @Param('id') id: string, @Body() body: { attachmentId?: string }) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.groups.setAvatar(principal.tenantId, viewer, id, body?.attachmentId);
  }

  @Delete('chat/conversations/:id/group-avatar')
  @HttpCode(204)
  async removeAvatar(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.customers.chat.groups.removeAvatar(principal.tenantId, viewer, id);
  }

  @Get('chat/conversations/:id/group-avatar')
  @Header('Cache-Control', NO_STORE)
  async avatarUrl(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.viewer(request);
    return this.customers.chat.groups.avatarUrl(principal.tenantId, viewer, id);
  }

  /** Ảnh nhân viên đang chat với khách (chỉ nhân viên đã nhắn trong hội thoại này / thành viên nhóm); không có ảnh thì 404 và giao diện dùng chữ cái đầu. */
  @Get('chat/conversations/:id/people/:personId/avatar')
  @Header('Cache-Control', NO_STORE)
  async staffAvatar(@Req() request: Request, @Param('id') id: string, @Param('personId') personId: string) {
    const { principal, viewer } = await this.viewer(request);
    return this.customers.chat.staffAvatarUrl(principal.tenantId, viewer, id, personId);
  }

  @Get('chat/conversations/:id/group-notes')
  @Header('Cache-Control', NO_STORE)
  async groupNotes(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.viewer(request);
    return this.customers.chat.groups.notes(principal.tenantId, viewer, id);
  }

  @Post('chat/conversations/:id/group-notes')
  @HttpCode(201)
  async createGroupNote(@Req() request: Request, @Param('id') id: string, @Body() body: SaveChatNoteRequest) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.groups.createNote(principal.tenantId, viewer, id, body);
  }

  @Patch('chat/conversations/:id/group-notes/:noteId')
  async updateGroupNote(@Req() request: Request, @Param('id') id: string, @Param('noteId') noteId: string, @Body() body: SaveChatNoteRequest) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.groups.updateNote(principal.tenantId, viewer, id, noteId, body);
  }

  @Delete('chat/conversations/:id/group-notes/:noteId')
  @HttpCode(204)
  async deleteGroupNote(@Req() request: Request, @Param('id') id: string, @Param('noteId') noteId: string): Promise<void> {
    const { principal, viewer } = await this.writer(request);
    await this.customers.chat.groups.deleteNote(principal.tenantId, viewer, id, noteId);
  }

  @Get('chat/conversations/:id/polls')
  @Header('Cache-Control', NO_STORE)
  async polls(@Req() request: Request, @Param('id') id: string) {
    const { principal, viewer } = await this.viewer(request);
    return this.customers.chat.groups.polls(principal.tenantId, viewer, id);
  }

  @Post('chat/conversations/:id/polls')
  @HttpCode(201)
  async createPoll(@Req() request: Request, @Param('id') id: string, @Body() body: CreateChatPollRequest) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.groups.createPoll(principal.tenantId, viewer, id, body);
  }

  @Put('chat/conversations/:id/polls/:pollId/votes')
  async vote(@Req() request: Request, @Param('id') id: string, @Param('pollId') pollId: string, @Body() body: { optionIds?: string[] }) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.groups.vote(principal.tenantId, viewer, id, pollId, body?.optionIds);
  }

  @Post('chat/conversations/:id/polls/:pollId/options')
  @HttpCode(201)
  async addPollOption(@Req() request: Request, @Param('id') id: string, @Param('pollId') pollId: string, @Body() body: { label?: string }) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.groups.addOption(principal.tenantId, viewer, id, pollId, body?.label);
  }

  @Post('chat/conversations/:id/polls/:pollId/close')
  @HttpCode(200)
  async closePoll(@Req() request: Request, @Param('id') id: string, @Param('pollId') pollId: string) {
    const { principal, viewer } = await this.writer(request);
    return this.customers.chat.groups.closePoll(principal.tenantId, viewer, id, pollId);
  }
}
