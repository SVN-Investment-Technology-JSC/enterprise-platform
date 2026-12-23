import type {
  AcceptPersonalInviteBody,
  AddFriendByPhoneBody,
  CreateDiaryPostBody,
  CreateFriendInviteBody,
  CreatePersonalGroupBody,
  InitiateDiaryMediaBody,
  UpdateDiaryPostBody,
} from '@enterprise-platform/contracts-connect';
import type { AuthenticatedPrincipal, PlatformAdminPrincipal } from '@enterprise-platform/contracts-identity';
import { PlatformIdentityService } from '@enterprise-platform/platform-identity';
import { Body, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { ConnectAuthService } from './connect-auth.service.js';
import { requestContext, wantsTokens } from './connect-cookies.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { ConnectOtpService } from './connect-otp.service.js';
import { ConnectPersonal } from './connect-personal.service.js';

const NO_STORE = 'no-store';

/**
 * VÙNG "CÁ NHÂN" của khách (`/api/connect/v1/personal/*`, docs/svn-connect-mau/w7-ca-nhan.md).
 *  - `personal/session`, `personal/invites/accept`: thẻ TÀI KHOẢN (cookie `ep_connect_id` / Bearer `cid1.`).
 *  - `personal/invite-preview`: công khai (giới hạn theo IP).
 *  - mọi route còn lại: thẻ CỦA VÙNG CÁ NHÂN (Bearer `cx1.` lấy từ `personal/session`); thẻ doanh nghiệp → 403 `personal_wrong_space`.
 * Chat của vùng cá nhân dùng lại nguyên `chat/*` với thẻ đó (ConnectCustomerController); thẻ cá nhân bị từ chối ở mọi route của doanh nghiệp (`personalRouteAllowed`).
 */
@Controller('connect/v1/personal')
export class ConnectPersonalController {
  constructor(
    @Inject(ConnectAuthService) private readonly auth: ConnectAuthService,
    @Inject(ConnectOtpService) private readonly otp: ConnectOtpService,
    @Inject(ConnectPersonal) private readonly personal: ConnectPersonal,
  ) {}

  private async reader(request: Request): Promise<CustomerPrincipal> {
    const principal = await this.auth.principal(request);
    await this.personal.assertPersonal(principal);
    return principal;
  }

  private async writer(request: Request): Promise<CustomerPrincipal> {
    const principal = await this.reader(request);
    this.auth.requireCsrf(request);
    return principal;
  }

  /* ----------------------------- Thẻ tài khoản ----------------------------- */

  @Post('session')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async session(@Req() request: Request) {
    const identity = await this.auth.identityPrincipal(request);
    this.auth.requireCsrf(request);
    await this.otp.throttle(`personal:session:${identity.identityId}`, 120, 3600);
    return this.personal.session(identity, requestContext(request), wantsTokens(request));
  }

  @Post('invites/accept')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async accept(@Req() request: Request, @Body() body: AcceptPersonalInviteBody) {
    const identity = await this.auth.identityPrincipal(request);
    this.auth.requireCsrf(request);
    return this.personal.accept(identity, body, requestContext(request));
  }

  /* ----------------------------- Công khai ----------------------------- */

  @Get('invite-preview')
  @Header('Cache-Control', NO_STORE)
  async invitePreview(@Req() request: Request, @Query('code') code?: string) {
    await this.otp.throttle(`personal:preview:${this.otp.hashIp(requestContext(request).ip)}`, 60, 60);
    return this.personal.invitePreview(code);
  }

  /* ----------------------------- Trang chính, bạn bè ----------------------------- */

  @Get('home')
  @Header('Cache-Control', NO_STORE)
  async home(@Req() request: Request) {
    return this.personal.home(await this.reader(request));
  }

  @Get('friends')
  @Header('Cache-Control', NO_STORE)
  async friends(@Req() request: Request) {
    return this.personal.friends(await this.reader(request));
  }

  @Post('friends/requests')
  @HttpCode(200)
  async addFriend(@Req() request: Request, @Body() body: AddFriendByPhoneBody) {
    return this.personal.addByPhone(await this.writer(request), body);
  }

  @Post('friends/requests/:id/:decision')
  @HttpCode(200)
  async respond(@Req() request: Request, @Param('id') id: string, @Param('decision') decision: string) {
    const principal = await this.writer(request);
    if (decision !== 'accept' && decision !== 'decline') throw new ForbiddenException('Không hợp lệ.');
    return this.personal.respond(principal, id, decision === 'accept');
  }

  @Delete('friends/requests/:id')
  @HttpCode(204)
  async cancelRequest(@Req() request: Request, @Param('id') id: string): Promise<void> {
    await this.personal.cancelRequest(await this.writer(request), id);
  }

  @Post('friends/invite-link')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async friendLink(@Req() request: Request, @Body() body: CreateFriendInviteBody) {
    return this.personal.createFriendLink(await this.writer(request), body);
  }

  @Post('friends/:id/chat')
  @HttpCode(200)
  async friendChat(@Req() request: Request, @Param('id') id: string) {
    return this.personal.friendChat(await this.writer(request), id);
  }

  @Delete('friends/:id')
  @HttpCode(204)
  async unfriend(@Req() request: Request, @Param('id') id: string): Promise<void> {
    await this.personal.unfriend(await this.writer(request), id);
  }

  @Post('blocks/:id')
  @HttpCode(204)
  async block(@Req() request: Request, @Param('id') id: string): Promise<void> {
    await this.personal.block(await this.writer(request), id);
  }

  @Delete('blocks/:id')
  @HttpCode(204)
  async unblock(@Req() request: Request, @Param('id') id: string): Promise<void> {
    await this.personal.unblock(await this.writer(request), id);
  }

  /* ----------------------------- Nhóm cá nhân, lịch ----------------------------- */

  @Post('groups')
  @HttpCode(200)
  async createGroup(@Req() request: Request, @Body() body: CreatePersonalGroupBody) {
    return this.personal.createGroup(await this.writer(request), body);
  }

  @Get('events')
  @Header('Cache-Control', NO_STORE)
  async events(@Req() request: Request, @Query('upcoming') upcoming?: string) {
    return this.personal.calendar(await this.reader(request), upcoming === '1' || upcoming === 'true');
  }

  /* ----------------------------- Nhật ký ----------------------------- */

  @Get('diary')
  @Header('Cache-Control', NO_STORE)
  async diary(@Req() request: Request, @Query('scope') scope?: string, @Query('author') author?: string, @Query('before') before?: string) {
    return this.personal.diary(await this.reader(request), { scope, author, before });
  }

  @Post('diary')
  @HttpCode(200)
  async createPost(@Req() request: Request, @Body() body: CreateDiaryPostBody) {
    return this.personal.createPost(await this.writer(request), body);
  }

  @Post('diary/media/uploads')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async initiateMedia(@Req() request: Request, @Body() body: InitiateDiaryMediaBody) {
    return this.personal.initiateMedia(await this.writer(request), body);
  }

  @Post('diary/media/:id/complete')
  @HttpCode(200)
  async completeMedia(@Req() request: Request, @Param('id') id: string) {
    return this.personal.completeMedia(await this.writer(request), id);
  }

  @Patch('diary/:id')
  async updatePost(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateDiaryPostBody) {
    return this.personal.updatePost(await this.writer(request), id, body);
  }

  @Delete('diary/:id')
  @HttpCode(204)
  async deletePost(@Req() request: Request, @Param('id') id: string): Promise<void> {
    await this.personal.deletePost(await this.writer(request), id);
  }

  @Put('diary/:id/like')
  async like(@Req() request: Request, @Param('id') id: string, @Body() body: { liked?: unknown }) {
    return this.personal.like(await this.writer(request), id, body?.liked);
  }

  @Get('diary/:id/comments')
  @Header('Cache-Control', NO_STORE)
  async comments(@Req() request: Request, @Param('id') id: string) {
    return this.personal.comments(await this.reader(request), id);
  }

  @Post('diary/:id/comments')
  @HttpCode(200)
  async addComment(@Req() request: Request, @Param('id') id: string, @Body() body: { body?: unknown }) {
    return this.personal.addComment(await this.writer(request), id, body);
  }

  @Delete('diary/:id/comments/:commentId')
  @HttpCode(204)
  async deleteComment(@Req() request: Request, @Param('id') id: string, @Param('commentId') commentId: string): Promise<void> {
    await this.personal.deleteComment(await this.writer(request), id, commentId);
  }
}

/** Super admin › SVN Connect › "Vùng Cá nhân" (chỉ web): hạn giữ tệp "chỉ lưu điện thoại", giới hạn bạn bè/nhóm/ảnh, bật/tắt. Ghi cần CSRF. */
@Controller('platform/v1/connect-admin/personal-space')
export class ConnectPersonalAdminController {
  constructor(
    @Inject(PlatformIdentityService) private readonly identity: PlatformIdentityService,
    @Inject(ConnectPersonal) private readonly personal: ConnectPersonal,
  ) {}

  private async platformAdmin(request: Request): Promise<PlatformAdminPrincipal> {
    const bearer = request.headers.authorization;
    const token = bearer?.startsWith('Bearer ') ? bearer.slice(7) : (request.cookies?.['ep_access'] as string | undefined);
    if (!token) throw new UnauthorizedException();
    let principal: AuthenticatedPrincipal;
    try {
      principal = await this.identity.verifyAccessToken(token);
    } catch {
      throw new UnauthorizedException();
    }
    if (principal.kind !== 'platform-admin') throw new ForbiddenException();
    return principal;
  }

  @Get()
  @Header('Cache-Control', NO_STORE)
  async view(@Req() request: Request) {
    await this.platformAdmin(request);
    return this.personal.adminView();
  }

  @Put()
  async save(@Req() request: Request, @Body() body: unknown) {
    const admin = await this.platformAdmin(request);
    const header = request.headers['x-csrf-token'];
    const value = Array.isArray(header) ? header[0] : header;
    if (!value || value !== request.cookies?.['ep_csrf']) throw new ForbiddenException({ code: 'CSRF_INVALID' });
    return this.personal.saveAdmin(body, admin.userId);
  }
}
