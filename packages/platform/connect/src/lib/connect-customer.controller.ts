import { CUSTOMER_REFRESH_COOKIE, type CustomerSessionResponse, type RegisterDeviceBody, type RequestOtpBody, type SendMessageBody, type VerifyOtpBody } from '@enterprise-platform/contracts-connect';
import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ConnectAuthService, type IssuedSession } from './connect-auth.service.js';
import { clearCustomerCookies, requestContext, wantsTokens, writeCustomerCookies } from './connect-cookies.js';
import { ConnectCustomerService } from './connect-customer.service.js';
import { ConnectOtpService } from './connect-otp.service.js';

const NO_STORE = 'no-store';

/**
 * API của KHÁCH (`/api/connect/v1`). Xác thực bằng thẻ khách (cookie `ep_connect` hoặc Bearer `cx1...`), khác hẳn nhân viên. Route ghi dùng cookie phải kèm
 * `x-connect-csrf`. Tenant luôn lấy từ thẻ; không có tham số `tenant_id` ở bất kỳ route nào.
 */
@Controller('connect/v1')
export class ConnectCustomerController {
  constructor(
    @Inject(ConnectAuthService) private readonly auth: ConnectAuthService,
    @Inject(ConnectOtpService) private readonly otp: ConnectOtpService,
    @Inject(ConnectCustomerService) private readonly customers: ConnectCustomerService,
  ) {}

  /* ------------------------------ Công khai ------------------------------ */

  @Get('portal/:tenantCode')
  @Header('Cache-Control', NO_STORE)
  async portal(@Param('tenantCode') tenantCode: string, @Query('invitation') invitation?: string) {
    return { ...(await this.auth.portal(tenantCode, invitation)), captchaSiteKey: this.auth.captchaSiteKey };
  }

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
    const issued = await this.auth.verify(body, requestContext(request));
    return this.respond(request, response, issued);
  }

  @Post('auth/refresh')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: { refreshToken?: string } | undefined) {
    const fromCookie = request.cookies?.[CUSTOMER_REFRESH_COOKIE] as string | undefined;
    // Cookie refresh chỉ gửi tới đường /auth và SameSite=Strict; vẫn đòi CSRF khi dùng cookie.
    if (fromCookie) this.auth.requireCsrf(request);
    const issued = await this.auth.refresh(body?.refreshToken ?? fromCookie, requestContext(request));
    return this.respond(request, response, issued);
  }

  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    await this.auth.logout(principal);
    clearCustomerCookies(response);
  }

  private respond(request: Request, response: Response, issued: IssuedSession): CustomerSessionResponse {
    writeCustomerCookies(response, issued);
    return wantsTokens(request) ? { ...issued.response, accessToken: issued.accessToken, refreshToken: issued.refreshToken } : issued.response;
  }

  /* ------------------------------ Hồ sơ, phiên ------------------------------ */

  @Get('me')
  @Header('Cache-Control', NO_STORE)
  async me(@Req() request: Request) {
    const principal = await this.auth.principal(request);
    return { id: principal.accountId, displayName: principal.displayName };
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

  /* ------------------------------ Hội thoại ------------------------------ */

  @Get('conversations')
  @Header('Cache-Control', NO_STORE)
  async conversations(@Req() request: Request) {
    return this.customers.conversations(await this.auth.principal(request));
  }

  @Get('conversations/:id')
  @Header('Cache-Control', NO_STORE)
  async conversation(@Req() request: Request, @Param('id') id: string) {
    return this.customers.conversation(await this.auth.principal(request), id);
  }

  @Get('conversations/:id/messages')
  @Header('Cache-Control', NO_STORE)
  async messages(@Req() request: Request, @Param('id') id: string, @Query() query: { before?: string; limit?: string }) {
    return this.customers.messages(await this.auth.principal(request), id, query);
  }

  @Post('conversations/:id/messages')
  @HttpCode(201)
  async send(@Req() request: Request, @Param('id') id: string, @Body() body: SendMessageBody) {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return this.customers.send(principal, id, body);
  }

  @Post('conversations/:id/read')
  @HttpCode(200)
  async read(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return this.customers.markRead(principal, id);
  }

  @Post('conversations/:id/leave')
  @HttpCode(204)
  async leave(@Req() request: Request, @Param('id') id: string): Promise<void> {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    await this.customers.leave(principal, id);
  }

  /* ---------------------------------- Tệp ---------------------------------- */

  @Post('conversations/:id/attachments')
  @HttpCode(201)
  async initiate(@Req() request: Request, @Param('id') id: string, @Body() body: never) {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return this.customers.initiateAttachment(principal, id, body);
  }

  @Post('attachments/:id/complete')
  @HttpCode(200)
  async complete(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return this.customers.completeAttachment(principal, id);
  }

  @Get('attachments/:id/url')
  @Header('Cache-Control', NO_STORE)
  async url(@Req() request: Request, @Param('id') id: string, @Query('download') download?: string) {
    return this.customers.attachmentUrl(await this.auth.principal(request), id, download === 'true');
  }
}
