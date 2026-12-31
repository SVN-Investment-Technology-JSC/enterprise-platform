import { timingSafeEqual } from 'node:crypto';
import {
  AUDIT_AUTH_ACTIONS,
  isTenantAdmin,
  type AuditEventInput,
  type AuthenticatedPrincipal,
  type PlatformAdminPrincipal,
  type TenantUserPrincipal,
} from '@enterprise-platform/contracts-identity';
import { S3ObjectStorage, ObjectNotFoundError, tenantStorageOptions } from '@enterprise-platform/adapter-storage';
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { PlatformIdentityService } from '../platform-identity.service.js';
import { TenantCoreAccess } from '../tenant-core-access.js';
import { AuditService } from './audit.service.js';
import { requestTrace } from './audit-trace.js';

function actorOf(principal: TenantUserPrincipal): Pick<AuditEventInput, 'tenantId' | 'actorId' | 'actorKind' | 'actorName' | 'actorEmail' | 'sessionId'> {
  return {
    tenantId: principal.tenantId,
    actorId: principal.userId,
    actorKind: 'tenant-user',
    actorName: principal.displayName,
    actorEmail: principal.email,
    sessionId: principal.sessionId,
  };
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Nhật ký hoạt động (docs/nhat-ky-hoat-dong.md):
 * - `POST /api/platform/internal/v1/audit-events`: bộ ghi của các dịch vụ gửi lô sự kiện (service token).
 * - `GET /api/platform/v1/audit/me[/export]`: mọi người dùng xem/xuất lịch sử của chính mình.
 * - `GET /api/platform/v1/audit/events|export|archives`, `POST …/verify`: chỉ quản trị doanh nghiệp (vai trò hệ thống tenant-admin).
 * - `GET|PUT /api/platform/v1/admin/audit…`, `…/tenants/:id/audit-settings`: Super admin (nhật ký nền tảng, thời hạn lưu).
 */
@Controller()
export class AuditController {
  private storage: S3ObjectStorage | null = null;

  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(PlatformIdentityService) private readonly identity: PlatformIdentityService,
  ) {}

  @Post('platform/internal/v1/audit-events')
  @HttpCode(202)
  async ingest(@Req() request: Request, @Body() body: unknown) {
    const expected = process.env.INTERNAL_SERVICE_TOKEN;
    const header = request.headers['x-service-token'];
    const token = Array.isArray(header) ? header[0] : header;
    if (!expected || !token || !safeEqual(token, expected)) throw new UnauthorizedException('Service identity không hợp lệ.');
    return this.audit.ingest(body);
  }

  /* ------------------------------------------------------------ Của tôi ------------------------------------------------------------ */

  @Get('platform/v1/audit/me')
  async mine(@Req() request: Request, @Query() query: Record<string, unknown>) {
    const principal = await this.access.principal(request);
    return this.audit.list(principal.tenantId, query, principal.userId);
  }

  @Get('platform/v1/audit/me/export')
  async exportMine(@Req() request: Request, @Res() response: Response, @Query() query: Record<string, unknown>) {
    const principal = await this.access.principal(request);
    await this.streamCsv(response, this.audit.exportCsv(principal.tenantId, query, principal.userId), 'lich-su-hoat-dong');
  }

  /* ------------------------------------------------------------ Quản trị doanh nghiệp ------------------------------------------------------------ */

  @Get('platform/v1/audit/events')
  async events(@Req() request: Request, @Query() query: Record<string, unknown>) {
    const principal = await this.admin(request);
    return this.audit.list(principal.tenantId, query);
  }

  /** Chi tiết dòng đăng nhập sai / cảnh báo đăng nhập sai: từng lần thử và người từng đăng nhập đúng trên cùng thiết bị. */
  @Get('platform/v1/audit/events/:seq/login-trace')
  async loginTrace(@Req() request: Request, @Param('seq') seq: string) {
    const principal = await this.admin(request);
    return this.audit.loginTrace(principal.tenantId, seq);
  }

  @Get('platform/v1/audit/export')
  async export(@Req() request: Request, @Res() response: Response, @Query() query: Record<string, unknown>) {
    const principal = await this.admin(request);
    this.audit.recordTenantQuietly(principal.tenantId, [
      {
        ...actorOf(principal),
        ...requestTrace(request),
        occurredAt: new Date().toISOString(),
        category: 'export',
        action: AUDIT_AUTH_ACTIONS.auditExported,
        module: 'audit',
        service: 'api',
        method: 'GET',
        route: '/api/platform/v1/audit/export',
        outcome: 'success',
        status: 200,
        detail: { filters: Object.fromEntries(Object.entries(query).filter(([key]) => key !== 'cursor').map(([k, v]) => [k, String(v).slice(0, 100)])) },
      },
    ]);
    await this.streamCsv(response, this.audit.exportCsv(principal.tenantId, query), 'nhat-ky-hoat-dong');
  }

  @Post('platform/v1/audit/verify')
  @HttpCode(200)
  async verify(@Req() request: Request) {
    const principal = await this.admin(request);
    this.access.requireCsrf(request);
    const result = await this.audit.verify(principal.tenantId);
    this.audit.recordTenantQuietly(principal.tenantId, [
      {
        ...actorOf(principal),
        ...requestTrace(request),
        occurredAt: new Date().toISOString(),
        category: 'security',
        action: AUDIT_AUTH_ACTIONS.auditVerified,
        module: 'audit',
        service: 'api',
        method: 'POST',
        route: '/api/platform/v1/audit/verify',
        outcome: result.ok ? 'success' : 'failed',
        status: 200,
        reason: result.ok ? null : `${result.problem ?? 'broken'} tại seq ${result.firstBrokenSeq ?? '?'}`,
        detail: { checked: result.checked, fromSeq: result.fromSeq, toSeq: result.toSeq },
      },
    ]);
    return result;
  }

  @Get('platform/v1/audit/archives')
  async archives(@Req() request: Request) {
    const principal = await this.admin(request);
    return { items: await this.audit.archives(principal.tenantId) };
  }

  @Get('platform/v1/audit/archives/:month/download')
  async downloadArchive(@Req() request: Request, @Res() response: Response, @Param('month') month: string) {
    const principal = await this.admin(request);
    const archive = await this.audit.archiveObject(principal.tenantId, month);
    if (!archive) throw new NotFoundException('Không có bản lưu trữ của tháng này.');
    if (archive.purged) throw new NotFoundException('Bản lưu trữ của tháng này đã quá thời hạn lưu và đã bị xoá.');
    this.storage ??= new S3ObjectStorage(tenantStorageOptions());
    let content: Awaited<ReturnType<S3ObjectStorage['openStream']>>;
    try {
      content = await this.storage.openStream(archive.objectKey);
    } catch (error) {
      if (error instanceof ObjectNotFoundError) throw new NotFoundException('Không tìm thấy tệp lưu trữ trong kho.');
      throw error;
    }
    this.audit.recordTenantQuietly(principal.tenantId, [
      {
        ...actorOf(principal),
        ...requestTrace(request),
        occurredAt: new Date().toISOString(),
        category: 'download',
        action: AUDIT_AUTH_ACTIONS.auditArchiveDownloaded,
        module: 'audit',
        service: 'api',
        method: 'GET',
        route: '/api/platform/v1/audit/archives/:month/download',
        targetType: 'audit-archive',
        targetId: month,
        outcome: 'success',
        status: 200,
      },
    ]);
    response.setHeader('content-type', 'application/gzip');
    response.setHeader('content-disposition', `attachment; filename="nhat-ky-hoat-dong-${month}.jsonl.gz"`);
    response.setHeader('cache-control', 'no-store');
    content.body.pipe(response);
  }

  @Get('platform/v1/audit/settings')
  async settings(@Req() request: Request) {
    const principal = await this.admin(request);
    return (await this.audit.tenantSettings(principal.tenantId)).effective;
  }

  /* ------------------------------------------------------------ Super admin ------------------------------------------------------------ */

  @Get('platform/v1/admin/audit')
  async platformEvents(@Req() request: Request, @Query() query: Record<string, unknown>) {
    await this.platformAdmin(request);
    return this.audit.platformList(query);
  }

  @Get('platform/v1/admin/audit/settings')
  async defaults(@Req() request: Request) {
    await this.platformAdmin(request);
    return this.audit.defaults();
  }

  @Put('platform/v1/admin/audit/settings')
  async setDefaults(@Req() request: Request, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requirePlatformCsrf(request);
    return this.audit.setDefaults(body, principal.userId);
  }

  @Get('platform/v1/tenants/:tenantId/audit-settings')
  async tenantSettings(@Req() request: Request, @Param('tenantId') tenantId: string) {
    await this.platformAdmin(request);
    return this.audit.tenantSettings(tenantId);
  }

  @Put('platform/v1/tenants/:tenantId/audit-settings')
  async setTenantSettings(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requirePlatformCsrf(request);
    return this.audit.setTenantSettings(tenantId, body, principal.userId);
  }

  /* ------------------------------------------------------------ Hỗ trợ ------------------------------------------------------------ */

  /** Chỉ vai trò hệ thống `tenant-admin` (quyền giải lại từ DB tenant, không tin vai trò trong token cũ). */
  private async admin(request: Request): Promise<TenantUserPrincipal> {
    const principal = await this.access.authorizedPrincipal(request);
    if (!isTenantAdmin(principal.roles)) throw new ForbiddenException({ code: 'AUDIT_ADMIN_ONLY', message: 'Chỉ quản trị doanh nghiệp được xem nhật ký hoạt động của mọi người.' });
    return principal;
  }

  private async platformAdmin(request: Request): Promise<PlatformAdminPrincipal> {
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

  private requirePlatformCsrf(request: Request): void {
    const header = request.headers['x-csrf-token'];
    const value = Array.isArray(header) ? header[0] : header;
    const cookie = request.cookies?.ep_csrf as string | undefined;
    if (!value || !cookie || !safeEqual(value, cookie)) throw new ForbiddenException({ code: 'CSRF_INVALID' });
  }

  private async streamCsv(response: Response, rows: AsyncGenerator<string>, name: string): Promise<void> {
    const stamp = new Date().toISOString().slice(0, 10);
    response.setHeader('content-type', 'text/csv; charset=utf-8');
    response.setHeader('content-disposition', `attachment; filename="${name}-${stamp}.csv"`);
    response.setHeader('cache-control', 'no-store');
    for await (const chunk of rows) {
      if (!response.write(chunk)) await new Promise<void>((resolve) => response.once('drain', () => resolve()));
    }
    response.end();
  }
}
