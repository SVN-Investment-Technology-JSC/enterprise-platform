import {
  CONNECT_ACCOUNT_AVATAR_MAX_BYTES,
  CUSTOMER_ACCESS_COOKIE,
  IDENTITY_ACCESS_COOKIE,
  type AcceptConnectAccountTermsBody,
  type ChangeConnectAccountPhoneBody,
  type ConnectAccountClaimBody,
  type ConnectAccountCompaniesResponse,
  type ConnectAccountHandoffBody,
  type ConnectAccountLinkBody,
  type ConnectAccountLinkResponse,
  type ConnectAccountLoginBody,
  type ConnectAccountLoginMethods,
  type ConnectAccountLoginResponse,
  type ConnectAccountMeResponse,
  type ConnectAccountPasswordStatus,
  type ConnectAccountPrivacy,
  type ConnectAccountProfile,
  type ConnectAccountRegisterBody,
  type ConnectAccountSessionResponse,
  type ConnectAccountSessionView,
  type ConnectAccountTerms,
  type ConnectInviteLoginBody,
  type ConnectInvitePhoneBody,
  type ConnectInvitePhoneResponse,
  type ConnectInviteResetPasswordBody,
  type CustomerSessionResponse,
  type DeleteConnectAccountBody,
  type ResolveInviteShortCodeBody,
  type ResolveInviteShortCodeResponse,
  type SetConnectAccountBiometricBody,
  type SetConnectAccountPasswordBody,
  type UpdateConnectAccountBody,
} from '@enterprise-platform/contracts-connect';
import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Req, Res, UnauthorizedException, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { ConnectAccountService, type AccountActor, type IssuedAccount } from './connect-account.service.js';
import { ConnectAuthService, type IssuedSession } from './connect-auth.service.js';
import { clearIdentityCookies, requestContext, wantsTokens, writeIdentityCookies, writeTenantCookies } from './connect-cookies.js';

const NO_STORE = 'no-store';

/**
 * TÀI KHOẢN KHÁCH DÙNG CHUNG (`/api/connect/v1/account/*`, docs/svn-connect-mau/w0.md). Thẻ tài khoản = thẻ danh tính (`cid1`, cookie `ep_connect_id`) nên các route
 * `identity/*` cũ vẫn chạy (làm mới phiên tài khoản: `POST identity/refresh`). Route ghi dùng cookie phải kèm `x-connect-csrf`; app gửi `x-connect-client: mobile` (hoặc
 * `platform` android/ios ở đăng nhập/đăng ký) để nhận thẻ trong thân phản hồi.
 */
@Controller('connect/v1')
export class ConnectAccountController {
  constructor(
    @Inject(ConnectAuthService) private readonly auth: ConnectAuthService,
    @Inject(ConnectAccountService) private readonly accounts: ConnectAccountService,
  ) {}

  /* ------------------------------ Công khai: đăng nhập, đăng ký ------------------------------ */

  /** Ô đăng nhập CHUNG. `handoff: true` (trang ERP): KHÔNG cookie, trả `{ handoffUrl }`. Sai gì cũng 401 "Số điện thoại hoặc mật khẩu không đúng.". */
  @Post('account/login')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async login(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: ConnectAccountLoginBody): Promise<ConnectAccountLoginResponse> {
    const result = await this.accounts.login(body, requestContext(request));
    if ('handoffUrl' in result) return { handoffUrl: result.handoffUrl };
    return this.respondAccount(request, response, result, body?.platform);
  }

  /** Cổng khách đổi mã chuyển (phần `#` của `handoffUrl`, một lần, ~60 giây) lấy phiên tài khoản (cookie trên tên miền cổng). */
  @Post('account/handoff')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async handoff(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: ConnectAccountHandoffBody): Promise<ConnectAccountSessionResponse> {
    return this.respondAccount(request, response, await this.accounts.exchangeHandoff(body?.code, requestContext(request)));
  }

  /** Tạo tài khoản từ lời mời và vào luôn doanh nghiệp/nhóm của lời mời (`session` = phiên doanh nghiệp đó). 409 `phone_taken` / `terms_outdated`. */
  @Post('account/register')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async register(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: ConnectAccountRegisterBody): Promise<ConnectAccountSessionResponse> {
    return this.respondAccount(request, response, await this.accounts.register(body, requestContext(request)), body?.platform);
  }

  /** Trang mời, bước "Xác nhận số điện thoại": số có tài khoản chưa, lời mời có gắn sẵn số không, có cần OTP không. */
  @Post('account/invite/phone')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async invitePhone(@Req() request: Request, @Body() body: ConnectInvitePhoneBody): Promise<ConnectInvitePhoneResponse> {
    return this.accounts.invitePhone(body, requestContext(request));
  }

  /** Trang mời, số đã có tài khoản: đăng nhập bằng mật khẩu và áp lời mời trong một lần (`session` = phiên doanh nghiệp của lời mời). Sai gì cũng 401 chung. */
  @Post('account/invite/login')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async inviteLogin(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: ConnectInviteLoginBody): Promise<ConnectAccountSessionResponse> {
    return this.respondAccount(request, response, await this.accounts.inviteLogin(body, requestContext(request)), body?.platform);
  }

  /** Trang mời, "Quên mật khẩu" bằng link doanh nghiệp cấp cho đúng tài khoản (luật `canResetAccountPasswordWithoutCurrent`). Không được: 403 `reset_not_allowed`. */
  @Post('account/invite/reset-password')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async inviteReset(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: ConnectInviteResetPasswordBody): Promise<ConnectAccountSessionResponse> {
    return this.respondAccount(request, response, await this.accounts.inviteResetPassword(body, requestContext(request)), body?.platform);
  }

  /** Thẻ DOANH NGHIỆP: tạo tài khoản (hoặc `existing`: đăng nhập tài khoản đã có) và nối doanh nghiệp hiện tại vào. */
  @Post('account/claim')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async claim(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: ConnectAccountClaimBody): Promise<ConnectAccountSessionResponse> {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return this.respondAccount(request, response, await this.accounts.claim(principal, body, requestContext(request)));
  }

  /** Thoả thuận hiện hành (công khai: ô đồng ý ở trang đăng ký). */
  @Get('account/terms/current')
  @Header('Cache-Control', NO_STORE)
  async currentTerms(): Promise<ConnectAccountTerms> {
    return this.accounts.publicTerms();
  }

  /** Mã mời gõ tay → nơi mở lời mời. Sai/hết hạn: 404 chung. Giới hạn theo IP và doanh nghiệp. */
  @Post('invite-code/resolve')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async resolve(@Req() request: Request, @Body() body: ResolveInviteShortCodeBody): Promise<ResolveInviteShortCodeResponse> {
    return this.accounts.resolveInviteCode(body?.code, requestContext(request));
  }

  /* --------------------------------- Thẻ tài khoản --------------------------------- */

  private async reader(request: Request) {
    return this.auth.identityPrincipal(request);
  }

  private async writer(request: Request) {
    const identity = await this.auth.identityPrincipal(request);
    this.auth.requireCsrf(request);
    return identity;
  }

  @Post('account/link')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async link(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: ConnectAccountLinkBody): Promise<ConnectAccountLinkResponse> {
    const identity = await this.writer(request);
    const result = await this.accounts.link(identity, body, requestContext(request));
    return { companies: result.companies, session: this.respondTenant(request, response, result.session) };
  }

  @Get('account/me')
  @Header('Cache-Control', NO_STORE)
  async me(@Req() request: Request): Promise<ConnectAccountMeResponse> {
    return this.accounts.me(await this.reader(request));
  }

  @Patch('account/me')
  @Header('Cache-Control', NO_STORE)
  async updateMe(@Req() request: Request, @Body() body: UpdateConnectAccountBody): Promise<ConnectAccountProfile> {
    return this.accounts.updateMe(await this.writer(request), body);
  }

  /** multipart `file`: JPG/PNG/WebP ≤ 5 MB (giao diện cắt vuông trước). */
  @Post('account/me/avatar')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: CONNECT_ACCOUNT_AVATAR_MAX_BYTES, files: 1 } }))
  async setAvatar(@Req() request: Request, @UploadedFile() file: { buffer?: Buffer } | undefined): Promise<ConnectAccountProfile> {
    const identity = await this.writer(request);
    return this.accounts.setAvatar(identity, file?.buffer ? new Uint8Array(file.buffer) : undefined, requestContext(request));
  }

  @Delete('account/me/avatar')
  @HttpCode(200)
  async removeAvatar(@Req() request: Request): Promise<ConnectAccountProfile> {
    return this.accounts.removeAvatar(await this.writer(request), requestContext(request));
  }

  @Put('account/me/phone')
  @Header('Cache-Control', NO_STORE)
  async changePhone(@Req() request: Request, @Body() body: ChangeConnectAccountPhoneBody): Promise<ConnectAccountProfile> {
    return this.accounts.changePhone(await this.writer(request), body, requestContext(request));
  }

  /**
   * Thẻ tài khoản HOẶC thẻ doanh nghiệp của tài khoản đã nối (khách quên mật khẩu vào lại bằng link nhân viên cấp: đặt lại không cần mật khẩu cũ theo luật
   * `canResetAccountPasswordWithoutCurrent`).
   */
  private async actor(request: Request): Promise<AccountActor> {
    const bearer = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7).trim() : null;
    const identityToken = bearer ? bearer.startsWith('cid1.') : Boolean(request.cookies?.[IDENTITY_ACCESS_COOKIE]);
    const companyToken = bearer ? bearer.startsWith('cx1.') : Boolean(request.cookies?.[CUSTOMER_ACCESS_COOKIE]);
    if (identityToken) {
      try {
        const identity = await this.auth.identityPrincipal(request);
        return { identityId: identity.identityId, accountSessionId: identity.sessionId, company: null };
      } catch (error) {
        // Web giữ cả hai cookie: phiên tài khoản hết hạn thì thử phiên doanh nghiệp.
        if (!companyToken) throw error;
      }
    }
    const principal = await this.auth.principal(request);
    const identityId = await this.accounts.identityOfCompany(principal);
    if (!identityId) throw new UnauthorizedException('Tài khoản ở doanh nghiệp này chưa có tài khoản đăng nhập. Tạo tài khoản trước.');
    return { identityId, accountSessionId: null, company: principal };
  }

  @Get('account/password')
  @Header('Cache-Control', NO_STORE)
  async passwordStatus(@Req() request: Request): Promise<ConnectAccountPasswordStatus> {
    return this.accounts.passwordStatus(await this.actor(request));
  }

  @Put('account/password')
  @Header('Cache-Control', NO_STORE)
  async setPassword(@Req() request: Request, @Body() body: SetConnectAccountPasswordBody): Promise<ConnectAccountPasswordStatus> {
    const actor = await this.actor(request);
    this.auth.requireCsrf(request);
    return this.accounts.setPassword(actor, body, requestContext(request));
  }

  @Get('account/privacy')
  @Header('Cache-Control', NO_STORE)
  async privacy(@Req() request: Request): Promise<ConnectAccountPrivacy> {
    return this.accounts.privacy(await this.reader(request));
  }

  @Put('account/privacy')
  @Header('Cache-Control', NO_STORE)
  async setPrivacy(@Req() request: Request, @Body() body: Partial<ConnectAccountPrivacy>): Promise<ConnectAccountPrivacy> {
    return this.accounts.setPrivacy(await this.writer(request), body, requestContext(request));
  }

  @Get('account/terms')
  @Header('Cache-Control', NO_STORE)
  async terms(@Req() request: Request): Promise<ConnectAccountTerms> {
    return this.accounts.terms(await this.reader(request));
  }

  @Post('account/terms/accept')
  @HttpCode(200)
  async acceptTerms(@Req() request: Request, @Body() body: AcceptConnectAccountTermsBody): Promise<ConnectAccountTerms> {
    return this.accounts.acceptTerms(await this.writer(request), body?.version, requestContext(request));
  }

  @Get('account/companies')
  @Header('Cache-Control', NO_STORE)
  async companies(@Req() request: Request): Promise<ConnectAccountCompaniesResponse> {
    return { companies: await this.accounts.companies(await this.reader(request)) };
  }

  /** Thẻ tài khoản → phiên doanh nghiệp (web: cookie `ep_connect`; app: thẻ trong thân). */
  @Post('account/companies/:tenantCode/token')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async companyToken(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('tenantCode') tenantCode: string): Promise<CustomerSessionResponse> {
    const identity = await this.writer(request);
    return this.respondTenant(request, response, await this.accounts.companyToken(identity, tenantCode, requestContext(request)));
  }

  @Post('account/companies/:tenantCode/leave')
  @HttpCode(204)
  async leave(@Req() request: Request, @Param('tenantCode') tenantCode: string): Promise<void> {
    await this.accounts.leave(await this.writer(request), tenantCode, requestContext(request));
  }

  @Get('account/sessions')
  @Header('Cache-Control', NO_STORE)
  async sessions(@Req() request: Request): Promise<ConnectAccountSessionView[]> {
    return this.accounts.sessions(await this.reader(request));
  }

  @Delete('account/sessions/:id')
  @HttpCode(204)
  async revokeSession(@Req() request: Request, @Param('id') id: string): Promise<void> {
    await this.accounts.revokeSession(await this.writer(request), id, requestContext(request));
  }

  @Get('account/login-methods')
  @Header('Cache-Control', NO_STORE)
  async loginMethods(@Req() request: Request): Promise<ConnectAccountLoginMethods> {
    return this.accounts.loginMethods(await this.reader(request));
  }

  @Put('account/biometric')
  @Header('Cache-Control', NO_STORE)
  async biometric(@Req() request: Request, @Body() body: SetConnectAccountBiometricBody): Promise<ConnectAccountLoginMethods> {
    return this.accounts.setBiometric(await this.writer(request), body, requestContext(request));
  }

  @Post('account/delete')
  @HttpCode(204)
  async deleteAccount(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: DeleteConnectAccountBody): Promise<void> {
    await this.accounts.deleteAccount(await this.writer(request), body, requestContext(request));
    clearIdentityCookies(response);
  }

  @Post('account/logout')
  @HttpCode(204)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    await this.accounts.logout(await this.writer(request), requestContext(request));
    clearIdentityCookies(response);
  }

  /* ------------------------------------- Phản hồi ------------------------------------- */

  /** Web: cookie tài khoản (+ cookie doanh nghiệp nếu vừa vào một doanh nghiệp). App: thẻ trong thân (cả thẻ doanh nghiệp trong `session`). */
  private respondAccount(request: Request, response: Response, issued: IssuedAccount, platform?: unknown): ConnectAccountSessionResponse {
    const app = wantsTokens(request) || platform === 'android' || platform === 'ios';
    if (!app) {
      writeIdentityCookies(response, issued);
      return issued.response;
    }
    const session = issued.tenantSession ? { ...issued.tenantSession.response, accessToken: issued.tenantSession.accessToken, refreshToken: issued.tenantSession.refreshToken } : null;
    return { ...issued.response, session, accessToken: issued.accessToken, refreshToken: issued.refreshToken };
  }

  private respondTenant(request: Request, response: Response, issued: IssuedSession): CustomerSessionResponse {
    writeTenantCookies(response, issued);
    return wantsTokens(request) ? { ...issued.response, accessToken: issued.accessToken, refreshToken: issued.refreshToken } : issued.response;
  }
}
