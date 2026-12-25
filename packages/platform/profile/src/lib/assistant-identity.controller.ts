import { AVATAR_MAX_UPLOAD_BYTES } from '@enterprise-platform/contracts-chat';
import {
  ASSISTANT_IDENTITY_ENDPOINT,
  assistantIdentityAdminEndpoint,
  type AuthenticatedPrincipal,
} from '@enterprise-platform/contracts-identity';
import { PlatformIdentityService, TenantCoreAccess } from '@enterprise-platform/platform-identity';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Param,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { AssistantIdentityService } from './assistant-identity.service.js';
import type { AvatarContent } from './profile.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT_AVATAR = `${ASSISTANT_IDENTITY_ENDPOINT}/avatar`;
const UPLOAD = FileInterceptor('file', { limits: { fileSize: AVATAR_MAX_UPLOAD_BYTES, files: 1 } });

type UploadedImage = { buffer?: Buffer } | undefined;
const bytesOf = (file: UploadedImage) => (file?.buffer ? new Uint8Array(file.buffer) : undefined);

/**
 * Tên + ảnh đại diện của Trợ lý AI theo công ty. Người dùng doanh nghiệp: ai cũng đọc được, chỉ quản trị công ty đổi được.
 * Super admin: đọc / đổi hộ cho từng công ty theo `tenantId` (ghi cần CSRF).
 */
@Controller('platform/v1')
export class AssistantIdentityController {
  constructor(
    private readonly access: TenantCoreAccess,
    @Inject(PlatformIdentityService) private readonly identity: Pick<PlatformIdentityService, 'verifyAccessToken'>,
    @Inject(AssistantIdentityService) private readonly assistant: AssistantIdentityService,
  ) {}

  @Get('assistant-identity')
  async get(@Req() request: Request) {
    const principal = await this.access.principal(request);
    return this.assistant.get(principal.tenantId, TENANT_AVATAR);
  }

  /** Thân `{ name }`; rỗng là về "ERP AI". Quyền giải lại từ DB tenant (token không mang quyền). */
  @Put('assistant-identity')
  async saveName(@Req() request: Request, @Body() body: unknown) {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    this.assistant.requireManager(principal);
    return this.assistant.saveName(principal.tenantId, principal.userId, body, TENANT_AVATAR);
  }

  @Put('assistant-identity/avatar')
  @UseInterceptors(UPLOAD)
  async setAvatar(@Req() request: Request, @UploadedFile() file: UploadedImage) {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    this.assistant.requireManager(principal);
    return this.assistant.setAvatar(principal.tenantId, principal.userId, bytesOf(file), TENANT_AVATAR);
  }

  @Delete('assistant-identity/avatar')
  async removeAvatar(@Req() request: Request) {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    this.assistant.requireManager(principal);
    return this.assistant.removeAvatar(principal.tenantId, principal.userId, TENANT_AVATAR);
  }

  @Get('assistant-identity/avatar')
  @HttpCode(200)
  async avatar(@Req() request: Request, @Res() response: Response, @Query('v') version?: string): Promise<void> {
    const principal = await this.access.principal(request);
    this.sendAvatar(request, response, await this.assistant.avatar(principal.tenantId), principal.tenantId, version);
  }

  @Get('tenants/:tenantId/assistant-identity')
  async adminGet(@Req() request: Request, @Param('tenantId') tenantId: string) {
    await this.platformAdmin(request);
    return this.assistant.get(this.tenant(tenantId), `${assistantIdentityAdminEndpoint(tenantId)}/avatar`);
  }

  @Put('tenants/:tenantId/assistant-identity')
  async adminSaveName(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const admin = await this.platformAdmin(request);
    this.requireAdminCsrf(request);
    return this.assistant.saveName(this.tenant(tenantId), admin.userId, body, `${assistantIdentityAdminEndpoint(tenantId)}/avatar`);
  }

  @Put('tenants/:tenantId/assistant-identity/avatar')
  @UseInterceptors(UPLOAD)
  async adminSetAvatar(@Req() request: Request, @Param('tenantId') tenantId: string, @UploadedFile() file: UploadedImage) {
    const admin = await this.platformAdmin(request);
    this.requireAdminCsrf(request);
    return this.assistant.setAvatar(this.tenant(tenantId), admin.userId, bytesOf(file), `${assistantIdentityAdminEndpoint(tenantId)}/avatar`);
  }

  @Delete('tenants/:tenantId/assistant-identity/avatar')
  async adminRemoveAvatar(@Req() request: Request, @Param('tenantId') tenantId: string) {
    const admin = await this.platformAdmin(request);
    this.requireAdminCsrf(request);
    return this.assistant.removeAvatar(this.tenant(tenantId), admin.userId, `${assistantIdentityAdminEndpoint(tenantId)}/avatar`);
  }

  @Get('tenants/:tenantId/assistant-identity/avatar')
  @HttpCode(200)
  async adminAvatar(
    @Req() request: Request,
    @Res() response: Response,
    @Param('tenantId') tenantId: string,
    @Query('v') version?: string,
  ): Promise<void> {
    await this.platformAdmin(request);
    const id = this.tenant(tenantId);
    this.sendAvatar(request, response, await this.assistant.avatar(id), id, version);
  }

  /** Ảnh là byte đã kiểm chữ ký (PNG/JPG/WebP) lúc tải lên; trả kèm `nosniff` + CSP chặn mọi thứ. `v` khớp phiên bản thì cache lâu dài. */
  private sendAvatar(request: Request, response: Response, avatar: AvatarContent | null, tenantId: string, version?: string): void {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (!avatar) {
      response.setHeader('Cache-Control', 'private, no-cache');
      response.status(404).end();
      return;
    }
    const etag = `"assistant-${tenantId.toLowerCase()}-${avatar.version}"`;
    response.setHeader('ETag', etag);
    response.setHeader('Cache-Control', version === String(avatar.version) ? 'private, max-age=31536000, immutable' : 'private, no-cache');
    if (request.get('if-none-match') === etag) {
      response.status(304).end();
      return;
    }
    response.setHeader('Content-Type', avatar.contentType);
    response.setHeader('Content-Security-Policy', "default-src 'none'");
    response.setHeader('Content-Disposition', 'inline');
    response.status(200).send(Buffer.from(avatar.body));
  }

  private tenant(tenantId: string): string {
    if (!UUID.test(tenantId)) throw new BadRequestException('Mã doanh nghiệp không hợp lệ.');
    return tenantId.toLowerCase();
  }

  private async platformAdmin(request: Request): Promise<AuthenticatedPrincipal> {
    const bearer = request.headers.authorization;
    const token = bearer?.startsWith('Bearer ') ? bearer.slice(7) : (request.cookies?.ep_access as string | undefined);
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

  /** Trang quản trị nền tảng chỉ dùng cookie: luôn đòi `x-csrf-token` khớp cookie `ep_csrf`. */
  private requireAdminCsrf(request: Request): void {
    const header = request.headers['x-csrf-token'];
    const value = Array.isArray(header) ? header[0] : header;
    if (!value || value !== request.cookies?.ep_csrf) throw new ForbiddenException({ code: 'CSRF_INVALID' });
  }
}
