import type {
  AuthenticatedPrincipal,
  PlatformAdminPrincipal,
  TenantUserPrincipal,
} from '@enterprise-platform/contracts-identity';
import { isTenantAdmin } from '@enterprise-platform/contracts-identity';
import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { PlatformIdentityService } from './platform-identity.service.js';
import { PlanModulesService } from './plan-modules.js';
import { PlatformLimitConfigService } from './tenant-limits-config.js';
import { TenantLimitsAdminService } from './tenant-limits-admin.js';
import { TenantPlansAdminService } from './tenant-plans-admin.js';
import { UsageOverviewService } from './tenant-usage-overview.js';
import {
  parseAddon,
  parseAssign,
  parseClonePlan,
  parseDefaults,
  parseFeatureOverride,
  parseLimitOverride,
  parsePlan,
  parseSubscription,
  parseSupportContact,
  parseTenantSettings,
  requireFeatureKey,
  requireResourceKey,
} from './tenant-limits-input.js';

/**
 * Hạn mức, tính năng và gói dịch vụ. Super admin (`platform-admin`, ghi cần CSRF) đặt cho từng tenant và quản lý gói;
 * người dùng tenant chỉ xem của công ty mình.
 */
@Controller('platform/v1')
export class TenantLimitsAdminController {
  constructor(
    @Inject(PlatformIdentityService) private readonly identity: PlatformIdentityService,
    @Inject(TenantLimitsAdminService) private readonly admin: TenantLimitsAdminService,
    @Inject(TenantPlansAdminService) private readonly plansAdmin: TenantPlansAdminService,
    @Inject(PlatformLimitConfigService) private readonly config: PlatformLimitConfigService,
    @Inject(UsageOverviewService) private readonly overview: UsageOverviewService,
    @Inject(PlanModulesService) private readonly planModules: PlanModulesService,
  ) {}

  // --- Super admin -------------------------------------------------------------------------------------------------

  @Get('limits/catalog')
  async catalog(@Req() request: Request) {
    await this.platformAdmin(request);
    return this.admin.catalog();
  }

  @Get('tenants/:tenantId/limits')
  async view(@Req() request: Request, @Param('tenantId') tenantId: string) {
    await this.platformAdmin(request);
    return this.admin.adminView(tenantId);
  }

  @Put('tenants/:tenantId/limits/:resourceKey')
  async setOverride(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('resourceKey') resourceKey: string,
    @Body() body: unknown,
  ) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.admin.setLimitOverride(tenantId, requireResourceKey(resourceKey), parseLimitOverride(body, new Date()), principal.userId);
  }

  @Delete('tenants/:tenantId/limits/:resourceKey')
  async removeOverride(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('resourceKey') resourceKey: string) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.admin.removeLimitOverride(tenantId, requireResourceKey(resourceKey), principal.userId);
  }

  @Put('tenants/:tenantId/features/:featureKey')
  async setFeature(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('featureKey') featureKey: string,
    @Body() body: unknown,
  ) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.admin.setFeatureOverride(tenantId, requireFeatureKey(featureKey), parseFeatureOverride(body, new Date()), principal.userId);
  }

  @Delete('tenants/:tenantId/features/:featureKey')
  async removeFeature(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('featureKey') featureKey: string) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.admin.removeFeatureOverride(tenantId, requireFeatureKey(featureKey), principal.userId);
  }

  @Post('tenants/:tenantId/limit-addons')
  async createAddon(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.admin.createAddon(tenantId, parseAddon(body, new Date()), principal.userId);
  }

  @Delete('tenants/:tenantId/limit-addons/:addonId')
  async removeAddon(@Req() request: Request, @Param('tenantId') tenantId: string, @Param('addonId') addonId: string) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.admin.removeAddon(tenantId, addonId, principal.userId);
  }

  @Put('tenants/:tenantId/subscription')
  async setSubscription(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.admin.setSubscription(tenantId, parseSubscription(body, new Date()), principal.userId);
  }

  @Get('plans')
  async plans(@Req() request: Request) {
    await this.platformAdmin(request);
    return { plans: await this.plansAdmin.listPlans() };
  }

  /** Phân hệ khả dụng để chọn cho gói (khai báo trước `plans/:planId` để không bị coi là mã gói). */
  @Get('plans/modules')
  async availableModules(@Req() request: Request) {
    await this.platformAdmin(request);
    return { modules: await this.planModules.listModules() };
  }

  @Get('plans/:planId')
  async plan(@Req() request: Request, @Param('planId') planId: string) {
    await this.platformAdmin(request);
    return { plan: await this.plansAdmin.getPlan(planId) };
  }

  @Post('plans')
  async createPlan(@Req() request: Request, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return { plan: await this.plansAdmin.createPlan(parsePlan(body), principal.userId) };
  }

  @Put('plans/:planId')
  async updatePlan(@Req() request: Request, @Param('planId') planId: string, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return { plan: await this.plansAdmin.updatePlan(planId, parsePlan(body), principal.userId) };
  }

  @Get('platform-settings/support-contact')
  async supportContact(@Req() request: Request) {
    await this.platformAdmin(request);
    return this.config.systemContact();
  }

  /** Thay toàn bộ thông tin liên hệ (trường vắng hoặc rỗng = xoá). */
  @Put('platform-settings/support-contact')
  async setSupportContact(@Req() request: Request, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.config.setSystemContact(parseSupportContact(body), principal.userId);
  }

  @Get('limits/defaults')
  async defaults(@Req() request: Request) {
    await this.platformAdmin(request);
    return this.config.defaults();
  }

  /** Sửa mặc định hệ thống từng phần (hạn mức, tính năng, hành vi); `reset: true` xoá dòng tuỳ chỉnh. */
  @Put('limits/defaults')
  async setDefaults(@Req() request: Request, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.config.setDefaults(parseDefaults(body), principal.userId);
  }

  @Put('tenants/:tenantId/limit-settings')
  async setSettings(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.admin.setSettings(tenantId, parseTenantSettings(body), principal.userId);
  }

  @Delete('tenants/:tenantId/limit-settings')
  async clearSettings(@Req() request: Request, @Param('tenantId') tenantId: string) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.admin.clearSettings(tenantId, principal.userId);
  }

  @Get('tenants/:tenantId/support-contact')
  async tenantContact(@Req() request: Request, @Param('tenantId') tenantId: string) {
    await this.platformAdmin(request);
    return this.config.tenantContactView(tenantId);
  }

  /** Liên hệ riêng của tenant; trường `null`/rỗng lấy của hệ thống. */
  @Put('tenants/:tenantId/support-contact')
  async setTenantContact(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.config.setTenantContact(tenantId, parseSupportContact(body), principal.userId);
  }

  @Delete('tenants/:tenantId/support-contact')
  async clearTenantContact(@Req() request: Request, @Param('tenantId') tenantId: string) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.config.clearTenantContact(tenantId, principal.userId);
  }

  /** Xoá hết ghi đè hạn mức và tính năng của tenant, về hẳn theo gói. */
  @Delete('tenants/:tenantId/overrides')
  async clearOverrides(@Req() request: Request, @Param('tenantId') tenantId: string) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.admin.clearOverrides(tenantId, principal.userId);
  }

  @Delete('plans/:planId')
  async deletePlan(@Req() request: Request, @Param('planId') planId: string) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.plansAdmin.deletePlan(planId, principal.userId);
  }

  @Get('plans/:planId/tenants')
  async planTenants(@Req() request: Request, @Param('planId') planId: string) {
    await this.platformAdmin(request);
    return { tenants: await this.plansAdmin.planTenants(planId) };
  }

  /** Xem trước khi lưu gói: tenant nào sẽ vượt hạn mức mới. Không ghi gì. */
  @Post('plans/:planId/preview')
  async previewPlan(@Req() request: Request, @Param('planId') planId: string, @Body() body: unknown) {
    await this.platformAdmin(request);
    return this.plansAdmin.previewPlan(planId, parsePlan(body));
  }

  @Post('plans/:planId/clone')
  async clonePlan(@Req() request: Request, @Param('planId') planId: string, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    const { key, name } = parseClonePlan(body);
    return { plan: await this.plansAdmin.clonePlan(planId, key, name, principal.userId) };
  }

  @Post('plans/:planId/assign')
  async assignPlan(@Req() request: Request, @Param('planId') planId: string, @Body() body: unknown) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    const { tenantIds, trialEndsAt, enableModules } = parseAssign(body, new Date());
    return this.plansAdmin.assignPlan(planId, tenantIds, trialEndsAt, enableModules, principal.userId);
  }

  /** Tổng hợp mức dùng và ước tính phí mọi tenant đang hoạt động (`month=YYYY-MM`, mặc định tháng này). */
  @Get('usage-overview')
  async usageOverview(@Req() request: Request, @Query('month') month?: string) {
    await this.platformAdmin(request);
    return this.overview.overview(month);
  }

  // --- Tenant xem của mình -----------------------------------------------------------------------------------------

  /** Mọi người dùng đăng nhập xem được phần tính năng; phần hạn mức chỉ trả cho quản trị tenant (người khác nhận `resources: []`). */
  @Get('tenant/limits')
  async own(@Req() request: Request) {
    const principal = await this.tenantUser(request);
    return this.admin.ownView(principal.tenantId, isTenantAdmin(principal.roles));
  }

  /** Mọi người dùng đăng nhập của tenant (không cần quyền quản trị) đọc được, để bảng "Liên hệ quản trị" hiện cả với người bị chặn. */
  @Get('tenant/support-contact')
  async ownSupportContact(@Req() request: Request) {
    const principal = await this.tenantUser(request);
    return this.config.effectiveContact(principal.tenantId);
  }

  private async principal(request: Request): Promise<AuthenticatedPrincipal> {
    const bearer = request.headers.authorization;
    const token = bearer?.startsWith('Bearer ') ? bearer.slice(7) : (request.cookies?.ep_access as string | undefined);
    if (!token) throw new UnauthorizedException();
    try {
      return await this.identity.verifyAccessToken(token);
    } catch {
      throw new UnauthorizedException();
    }
  }

  private async platformAdmin(request: Request): Promise<PlatformAdminPrincipal> {
    const principal = await this.principal(request);
    if (principal.kind !== 'platform-admin') throw new ForbiddenException();
    return principal;
  }

  private async tenantUser(request: Request): Promise<TenantUserPrincipal> {
    const principal = await this.principal(request);
    if (principal.kind !== 'tenant-user') throw new ForbiddenException();
    return principal;
  }

  private requireCsrf(request: Request): void {
    const header = request.headers['x-csrf-token'];
    const value = Array.isArray(header) ? header[0] : header;
    if (!value || value !== request.cookies?.ep_csrf) throw new ForbiddenException({ code: 'CSRF_INVALID' });
  }
}
