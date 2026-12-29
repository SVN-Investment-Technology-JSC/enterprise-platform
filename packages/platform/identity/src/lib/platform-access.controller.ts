import type {
  AccessDecisionRequest,
  AuthenticatedPrincipal,
  PlatformAdminPrincipal,
  TenantUserPrincipal,
} from '@enterprise-platform/contracts-identity';
import {
  TENANT_CONFIGURABLE_PERMISSION_ACTIONS,
  isTenantAdmin,
} from '@enterprise-platform/contracts-identity';
import type {
  CreateTenantRequest,
  SetTenantEntitlementRequest,
  UpdateTenantRequest,
} from '@enterprise-platform/contracts-tenancy';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { PlatformIdentityService } from './platform-identity.service.js';
import { AuthRateLimiter, defaultAuthRateLimiter, type AuthLockStatus } from './auth-rate-limiter.js';
import { vietnamToday } from './acting-managers.js';
import { requiredActionsForUserUpdate } from './tenant-authorization.js';

@Controller('platform')
export class PlatformAccessController {
  constructor(
    private readonly identity: PlatformIdentityService,
    @Optional() private readonly limiter: AuthRateLimiter = defaultAuthRateLimiter,
  ) {}

  @Post('internal/v1/access-decisions')
  decide(@Req() request: Request, @Body() input: AccessDecisionRequest) {
    this.requireService(request);
    return this.identity.decide(input);
  }

  @Get('internal/v1/tenant-databases/:tenantId')
  async tenantDatabaseForService(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Query('moduleKey') moduleKey: string,
  ) {
    this.requireService(request);
    if (!moduleKey?.trim()) {
      throw new ForbiddenException({ code: 'MODULE_KEY_REQUIRED' });
    }
    const database = await this.identity.serviceDatabase(tenantId, moduleKey);
    if (!database) {
      throw new ForbiddenException({ code: 'MODULE_NOT_ENTITLED' });
    }
    return { database };
  }

  @Get('internal/v1/organization-snapshots/:tenantId')
  organizationSnapshotForService(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
  ) {
    this.requireService(request);
    return this.identity.tenantOrganizationSnapshotForService(tenantId);
  }

  /** Read-only Tenant Core contract for module-to-module calls. */
  @Get('internal/v1/organization-contexts/:tenantId')
  organizationContextForService(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
  ) {
    this.requireService(request);
    return this.identity.tenantOrganizationSnapshotForService(tenantId);
  }

  /**
   * Phạm vi xem theo nhánh của một người cho một loại dữ liệu (phân hệ hỏi khi lọc danh sách). `scope` null = không có
   * phạm vi nào; có thì gồm đơn vị (đã gồm đơn vị con), nhân sự và tài khoản thuộc nhánh.
   */
  @Get('internal/v1/data-scopes/:tenantId/users/:userId')
  async dataScopeForService(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('userId') userId: string,
    @Query('area') area?: string,
  ) {
    this.requireService(request);
    return { scope: await this.identity.dataScopes.resolveFor(tenantId, userId, area ?? '') };
  }

  /** Chuỗi quản lý của một người — Procedure dùng để phân giải "quản lý trực tiếp". */
  @Get('internal/v1/organization-contexts/:tenantId/users/:userId/manager-chain')
  managerChainForService(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('userId') userId: string,
    @Query('positionId') positionId?: string,
    @Query('onDate') onDate?: string,
  ) {
    this.requireService(request);
    return this.identity.managerChain(tenantId, userId, positionId?.trim() || undefined, onDate?.trim() || undefined);
  }

  /** Tab Chức danh của Sơ đồ tổ chức (Tenant Portal) ghi "Báo cáo cho". */
  @Put('v1/tenant-organization/positions/:positionId/reports-to')
  async setPositionReportsTo(
    @Req() request: Request,
    @Param('positionId') positionId: string,
    @Body() input: { reportsToPositionId?: string | null },
  ) {
    // Đổi "báo cáo cho" là đổi chuỗi duyệt đơn: cần quyền gán người (`create`/`update` đã gồm quyền này).
    const principal = await this.tenantAction(request, 'core.organization.assign');
    this.requireCsrf(request);
    return this.identity.setPositionReportsTo(
      principal.tenantId,
      positionId,
      input?.reportsToPositionId ?? null,
      principal.userId,
    );
  }

  /**
   * HRM áp dụng một quyết định nhân sự lên phân công chức danh. Core vẫn là nơi
   * duy nhất ghi phân công; `decisionId` làm khóa idempotent cho lần thử lại.
   */
  @Post('internal/v1/organization-contexts/:tenantId/appointments')
  applyAppointmentForService(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Body()
    input: {
      decisionId?: string;
      action?: 'ASSIGN' | 'END';
      userId?: string;
      nodeId?: string | null;
      effectiveDate?: string;
      isPrimary?: boolean;
      endCurrent?: boolean;
      note?: string | null;
    },
  ) {
    this.requireService(request);
    return this.identity.applyAppointment(tenantId, input ?? {});
  }

  /**
   * HRM ghi quản lý trực tiếp tạm thời khi lệnh điều động có hiệu lực, đổi ngày hoặc bị huỷ (`status: 'cancelled'`).
   * Idempotent theo (sourceType, sourceId).
   */
  @Post('internal/v1/organization-contexts/:tenantId/acting-managers')
  applyActingManagerForService(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Body() input: Record<string, unknown>,
  ) {
    this.requireService(request);
    return this.identity.applyActingManager(tenantId, input);
  }

  /** Quản lý trực tiếp tạm thời đang hiệu lực, cho module khác (lọc `userId`, `onDate`, `fromDate`). */
  @Get('internal/v1/organization-contexts/:tenantId/acting-managers')
  actingManagersForService(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Query('userId') userId?: string,
    @Query('onDate') onDate?: string,
    @Query('fromDate') fromDate?: string,
  ) {
    this.requireService(request);
    return this.identity.actingManagers(tenantId, {
      userId: userId?.trim() || undefined,
      onDate: onDate?.trim() || undefined,
      fromDate: fromDate?.trim() || undefined,
    });
  }

  /**
   * Nhãn "QLTT" trên Sơ đồ tổ chức và hồ sơ nhân sự: các khoảng quản lý tạm thời chưa kết thúc (mặc định từ hôm nay).
   * Chỉ đọc, cần quyền xem tổ chức.
   */
  @Get('v1/tenant-organization/acting-managers')
  async actingManagersForPortal(
    @Req() request: Request,
    @Query('userId') userId?: string,
    @Query('fromDate') fromDate?: string,
  ) {
    const principal = await this.tenantAction(request, 'core.organization.read');
    return this.identity.actingManagers(principal.tenantId, {
      userId: userId?.trim() || undefined,
      fromDate: fromDate?.trim() || vietnamToday(),
    });
  }

  /** Ô ghi đè quản lý trực tiếp trong hồ sơ nhân sự (Tenant Portal). */
  @Put('v1/tenant-organization/assignments/:assignmentId/reports-to-override')
  async setAssignmentReportsToOverride(
    @Req() request: Request,
    @Param('assignmentId') assignmentId: string,
    @Body() input: { reportsToPositionId?: string | null },
  ) {
    const principal = await this.tenantManager(request);
    this.requireCsrf(request);
    return this.identity.setAssignmentReportsToOverride(
      principal.tenantId,
      assignmentId,
      input?.reportsToPositionId ?? null,
    );
  }

  /** Quản lý trực tiếp suy ra cho một người, để hồ sơ nhân sự hiển thị (chỉ đọc). */
  @Get('v1/tenant-organization/users/:userId/manager-chain')
  async managerChainForPortal(
    @Req() request: Request,
    @Param('userId') userId: string,
    @Query('positionId') positionId?: string,
  ) {
    const principal = await this.tenantManager(request);
    return this.identity.managerChain(principal.tenantId, userId, positionId?.trim() || undefined);
  }

  @Get('v1/overview')
  async overview(@Req() request: Request) {
    const principal = await this.principal(request);
    if (principal.kind !== 'platform-admin') throw new ForbiddenException();
    return this.identity.platformOverview();
  }

  @Get('v1/tenants')
  async tenants(@Req() request: Request) {
    await this.platformAdmin(request);
    return { tenants: await this.identity.listTenants() };
  }

  @Get('v1/tenants/:tenantId/modules')
  async tenantModulesForPlatform(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
  ) {
    await this.platformAdmin(request);
    return this.identity.tenantEntitlementOverview(tenantId);
  }

  @Get('v1/modules')
  async modules(@Req() request: Request) {
    const principal = await this.principal(request);
    if (principal.kind !== 'tenant-user') throw new ForbiddenException();
    const modules = await this.identity.tenantModules(principal.tenantId);
    return modules.filter(module => principal.moduleKeys?.includes('*') || principal.moduleKeys?.includes((module as { key: string }).key));
  }

  @Get('v1/modules/catalog')
  async moduleCatalog(@Req() request: Request) {
    const principal = await this.tenantUser(request);
    const modules = await this.identity.tenantModuleCatalog(principal.tenantId);
    return {
      modules: isTenantAdmin(principal.roles) ? modules : modules.filter(m => principal.moduleKeys?.includes('*') || principal.moduleKeys?.includes(m.key)),
    };
  }

  @Post('v1/modules/:moduleKey/activation-requests')
  async requestModuleActivation(
    @Req() request: Request,
    @Param('moduleKey') moduleKey: string,
  ) {
    const principal = await this.tenantManager(request);
    this.requireCsrf(request);
    return this.identity.requestModuleActivation(
      principal.tenantId,
      moduleKey,
      principal.userId,
    );
  }

  @Post('v1/tenants')
  async createTenant(
    @Req() request: Request,
    @Body() input: CreateTenantRequest,
  ) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.identity.createTenant(input, principal.userId);
  }

  @Patch('v1/tenants/:tenantId')
  async updateTenant(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Body() input: UpdateTenantRequest,
  ) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return {
      tenant: await this.identity.updateTenant(
        tenantId,
        input,
        principal.userId,
      ),
    };
  }

  @Post('v1/tenants/:tenantId/admin/password-reset-link')
  async createTenantAdminPasswordResetLink(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
  ) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.identity.createTenantPasswordResetLink(
      tenantId,
      principal.userId,
    );
  }

  @Put('v1/tenants/:tenantId/entitlements/:moduleKey')
  async entitlement(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('moduleKey') moduleKey: string,
    @Body() input: SetTenantEntitlementRequest,
  ) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.identity.setEntitlement(
      tenantId,
      moduleKey,
      input.enabled,
      principal.userId,
    );
  }

  @Get('v1/members')
  async members(@Req() request: Request) {
    const principal = await this.principal(request);
    if (
      principal.kind !== 'tenant-user' ||
      !principal.permissions.includes('tenant.manage')
    )
      throw new ForbiddenException();
    return this.identity.tenantMembers(principal.tenantId);
  }

  /**
   * Tên của mọi người dùng trong tổ chức (chỉ id và tên, không email hay quyền) cho mọi tài khoản của tenant, để các
   * màn Kho, CRM, Tài chính hiện tên thay cho mã khi người xem không có quyền xem danh bạ hay Workspace chưa bật.
   */
  @Get('v1/user-names')
  async userNames(@Req() request: Request) {
    const principal = await this.tenantUser(request);
    return this.identity.tenantUserNames(principal.tenantId);
  }

  @Get('v1/tenant-users')
  async coreUsers(@Req() request: Request) {
    const principal = await this.tenantAction(request, 'core.users.read');
    return { users: await this.identity.coreUsers(principal.tenantId) };
  }

  @Get('v1/tenant-users/:id')
  async coreUser(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.tenantAction(request, 'core.users.read');
    return { user: await this.identity.coreUser(principal.tenantId, id) };
  }

  @Post('v1/tenant-users')
  async createCoreUser(
    @Req() request: Request,
    @Body()
    input: {
      fullName?: string;
      email?: string;
      password?: string;
      systemRole?: string;
    },
  ) {
    const principal = await this.tenantAction(request, 'core.users.create');
    this.requireCsrf(request);
    return {
      user: await this.identity.createCoreUser(principal.tenantId, input, principal.userId),
    };
  }

  @Patch('v1/tenant-users/:userId')
  async updateCoreUser(
    @Req() request: Request,
    @Param('userId') userId: string,
    @Body()
    input: {
      fullName?: string;
      email?: string;
      password?: string;
      systemRole?: string;
      status?: string;
    },
  ) {
    // Quyền theo từng trường: tên/email `update`, mật khẩu `password.reset`, trạng thái `status.manage` (`update` đã gồm hai quyền sau).
    const principal = await this.tenantAction(request, requiredActionsForUserUpdate(input ?? {}));
    this.requireCsrf(request);
    return {
      user: await this.identity.updateCoreUser(
        principal.tenantId,
        userId,
        input,
        principal.userId,
      ),
    };
  }

  @Delete('v1/tenant-users/:userId')
  async deleteCoreUser(
    @Req() request: Request,
    @Param('userId') userId: string,
  ) {
    const principal = await this.tenantAction(request, 'core.users.delete');
    this.requireCsrf(request);
    await this.identity.deleteCoreUser(
      principal.tenantId,
      userId,
      principal.userId,
    );
    return { status: 'deleted' };
  }

  /**
   * Trạng thái chặn đăng nhập (giới hạn đăng nhập sai) của một người dùng trong tenant. Email lấy từ người dùng của CHÍNH
   * tenant người gọi, nên không thể dò email của tenant khác. Chỉ cho người có quyền sửa người dùng.
   */
  @Get('v1/tenant-users/:userId/login-lock')
  async userLoginLock(@Req() request: Request, @Param('userId') userId: string) {
    const principal = await this.tenantAction(request, 'core.users.status.manage');
    const email = await this.tenantUserEmail(principal.tenantId, userId);
    return this.lockView(this.limiter.lockStatus({ email }));
  }

  /** Mở khoá đăng nhập cho một người dùng trong tenant (xoá bộ đếm lần sai theo email). */
  @Post('v1/tenant-users/:userId/login-lock/unlock')
  @HttpCode(200)
  async unlockUserLogin(@Req() request: Request, @Param('userId') userId: string) {
    const principal = await this.tenantAction(request, 'core.users.status.manage');
    this.requireCsrf(request);
    const email = await this.tenantUserEmail(principal.tenantId, userId);
    const clearedKeys = this.limiter.unlock({ email });
    await this.identity.recordLoginUnlock(principal.userId, principal.tenantId, { email, clearedKeys });
    return { unlocked: true, clearedKeys };
  }

  /** Quản trị nền tảng: xem trạng thái chặn của một email và/hoặc IP (kể cả tài khoản quản trị nền tảng). */
  @Get('v1/login-locks')
  async loginLocks(@Req() request: Request, @Query('email') email?: string, @Query('ip') ip?: string) {
    await this.platformAdmin(request);
    const target = this.lockTarget(email, ip);
    return this.lockView(this.limiter.lockStatus(target), Boolean(target.ip));
  }

  /** Quản trị nền tảng: mở khoá một email và/hoặc một IP. */
  @Post('v1/login-locks/unlock')
  @HttpCode(200)
  async unlockLogins(@Req() request: Request, @Body() input: { email?: string; ip?: string }) {
    const principal = await this.platformAdmin(request);
    this.requireCsrf(request);
    const target = this.lockTarget(input?.email, input?.ip);
    const clearedKeys = this.limiter.unlock(target);
    await this.identity.recordLoginUnlock(principal.userId, null, { email: target.email, ip: target.ip, clearedKeys });
    return { unlocked: true, clearedKeys };
  }

  private async tenantUserEmail(tenantId: string, userId: string): Promise<string> {
    const user = (await this.identity.coreUser(tenantId, userId)) as { email?: unknown };
    const email = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
    if (!email) throw new NotFoundException('Không tìm thấy người dùng.');
    return email;
  }

  private lockTarget(email?: string, ip?: string): { email?: string; ip?: string } {
    const mail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const address = typeof ip === 'string' ? ip.trim() : '';
    if (!mail && !address) throw new BadRequestException('Nhập email hoặc địa chỉ IP cần mở khoá.');
    return { ...(mail ? { email: mail } : {}), ...(address ? { ip: address } : {}) };
  }

  private lockView(status: AuthLockStatus, withIp = false) {
    return {
      enabled: status.enabled,
      blocked: status.email.blocked || Boolean(status.ip?.blocked),
      emailBlocked: status.email.blocked,
      failures: status.email.failures,
      maxFailures: status.email.max,
      retryAfterSeconds: Math.max(status.email.retryAfterSeconds, status.ip?.retryAfterSeconds ?? 0),
      lastFailureAt: status.email.lastFailureAt === null ? null : new Date(status.email.lastFailureAt).toISOString(),
      lockedUntil: status.email.lockedUntil === null ? null : new Date(status.email.lockedUntil).toISOString(),
      ...(withIp && status.ip ? { ipBlocked: status.ip.blocked, ipFailures: status.ip.failures, ipMaxFailures: status.ip.max } : {}),
    };
  }

  @Put('v1/members/:membershipId/roles/:roleKey')
  async assignRole(@Req() request: Request) {
    await this.tenantManager(request);
    this.requireCsrf(request);
    throw new ForbiddenException('Sử dụng API tenant-users/:id/roles.');
  }

  @Get('v1/tenant-organization/core-snapshot')
  async coreOrganizationSnapshot(@Req() request: Request) {
    const principal = await this.tenantAction(request, 'core.organization.read');
    return this.identity.coreOrganizationSnapshot(principal.tenantId);
  }

  @Get('v1/tenant-organization/snapshot')
  async organizationSnapshot(@Req() request: Request) {
    const principal = await this.tenantAction(request, 'core.organization.read');
    return this.identity.tenantOrganizationSnapshot(principal.tenantId);
  }

  @Get('v1/tenant-organization/tree')
  async organizationTrees(@Req() request: Request) {
    const principal = await this.tenantAction(request, 'core.organization.read');
    return this.identity.organizationTrees(principal.tenantId);
  }

  @Get('v1/tenant-organization/tree/:treeId')
  async organizationTree(
    @Req() request: Request,
    @Param('treeId') treeId: string,
  ) {
    const principal = await this.tenantAction(request, 'core.organization.read');
    return this.identity.organizationTree(principal.tenantId, treeId);
  }

  @Get('v1/tenant-organization/:resource')
  async listOrganizationResource(
    @Req() request: Request,
    @Param('resource') resource: string,
  ) {
    const principal = await this.tenantAction(request, 'core.organization.read');
    return this.identity.listCoreOrganizationResource(
      principal.tenantId,
      resource,
    );
  }

  @Post('v1/tenant-organization/:resource')
  async createOrganizationResource(
    @Req() request: Request,
    @Param('resource') resource: string,
    @Body() data: Record<string, unknown>,
  ) {
    // The legacy static /core path also matches this parameter route in Express.
    // Dispatch before checking create permission so updates/deletes cannot bypass their gates.
    if (resource === 'core') return this.mutateCoreOrganization(request, data);
    const principal = await this.tenantAction(request, 'core.organization.create');
    this.requireCsrf(request);
    return this.identity.createCoreOrganizationResource(
      principal.tenantId,
      resource,
      data,
    );
  }

  @Patch('v1/tenant-organization/trees/:treeId/layout')
  async saveOrganizationTreeLayout(
    @Req() request: Request,
    @Param('treeId') treeId: string,
    @Body() input: { positions?: unknown },
  ) {
    const principal = await this.tenantAction(request, 'core.organization.update');
    this.requireCsrf(request);
    return this.identity.saveCoreOrganizationTreeLayout(
      principal.tenantId,
      treeId,
      input.positions,
    );
  }

  @Patch('v1/tenant-organization/:resource/:id')
  async updateOrganizationResource(
    @Req() request: Request,
    @Param('resource') resource: string,
    @Param('id') id: string,
    @Body() data: Record<string, unknown>,
  ) {
    const principal = await this.tenantAction(request, 'core.organization.update');
    this.requireCsrf(request);
    return this.identity.updateCoreOrganizationResource(
      principal.tenantId,
      resource,
      id,
      data,
    );
  }

  @Delete('v1/tenant-organization/:resource/:id')
  async deleteOrganizationResource(
    @Req() request: Request,
    @Param('resource') resource: string,
    @Param('id') id: string,
  ) {
    const principal = await this.tenantAction(request, 'core.organization.delete');
    this.requireCsrf(request);
    return this.identity.softDeleteCoreOrganizationResource(
      principal.tenantId,
      resource,
      id,
    );
  }

  @Post('v1/tenant-organization/core')
  async mutateCoreOrganization(
    @Req() request: Request,
    @Body()
    input: { action?: string; id?: string; data?: Record<string, unknown> },
  ) {
    // Gán, sửa, xoá phân công người vào chức danh là quyền gán người riêng; còn lại theo create/update/delete.
    const assignment = ['assign-user', 'update-assignment'].includes(input.action ?? '');
    const verb = assignment ? 'assign' : input.action?.split('-')[0];
    if (!['create', 'update', 'delete', 'assign'].includes(verb ?? '')) throw new ForbiddenException();
    // Kết thúc phân công vẫn nhận quyền xoá như trước, hoặc quyền gán người.
    const principal = await this.tenantAction(
      request,
      input.action === 'delete-assignment' ? ['core.organization.delete', 'core.organization.assign'] : `core.organization.${verb}`,
      input.action === 'delete-assignment' ? 'any' : 'all',
    );
    this.requireCsrf(request);
    return this.identity.mutateCoreOrganization(principal.tenantId, input, principal.userId);
  }

  @Get('v1/tenant-permission-actions')
  async permissionActions(@Req() request: Request) {
    await this.tenantManager(request);
    return { actions: TENANT_CONFIGURABLE_PERMISSION_ACTIONS };
  }

  @Get('v1/tenant-permissions')
  async permissions(@Req() request: Request) {
    const p = await this.tenantManager(request);
    return { permissions: await this.identity.authorization.listPermissions(p.tenantId) };
  }

  @Get('v1/tenant-permissions/:id')
  async permission(@Req() request: Request, @Param('id') id: string) {
    const p = await this.tenantManager(request);
    const permission = (await this.identity.authorization.listPermissions(p.tenantId)).find(item => item.id === id);
    if (!permission) throw new NotFoundException();
    return { permission };
  }

  @Post('v1/tenant-permissions')
  async createPermission(@Req() request: Request, @Body() input: Record<string, unknown>) {
    const p = await this.tenantManager(request); this.requireCsrf(request);
    return this.identity.authorization.savePermission(p.tenantId, p.userId, input);
  }

  @Patch('v1/tenant-permissions/:id')
  async updatePermission(@Req() request: Request, @Param('id') id: string, @Body() input: Record<string, unknown>) {
    const p = await this.tenantManager(request); this.requireCsrf(request);
    return this.identity.authorization.savePermission(p.tenantId, p.userId, input, id);
  }

  @Delete('v1/tenant-permissions/:id')
  async deletePermission(@Req() request: Request, @Param('id') id: string) {
    const p = await this.tenantManager(request); this.requireCsrf(request);
    return this.identity.authorization.remove(p.tenantId, p.userId, 'permissions', id);
  }

  @Get('v1/tenant-roles')
  async roles(@Req() request: Request) {
    const p = await this.tenantManager(request);
    return { roles: await this.identity.authorization.listRoles(p.tenantId) };
  }

  @Get('v1/tenant-roles/:id')
  async role(@Req() request: Request, @Param('id') id: string) {
    const p = await this.tenantManager(request);
    const role = (await this.identity.authorization.listRoles(p.tenantId)).find(item => item.id === id);
    if (!role) throw new NotFoundException();
    return { role };
  }

  @Post('v1/tenant-roles')
  async createRole(@Req() request: Request, @Body() input: Record<string, unknown>) {
    const p = await this.tenantManager(request); this.requireCsrf(request);
    return this.identity.authorization.saveRole(p.tenantId, p.userId, input);
  }

  @Patch('v1/tenant-roles/:id')
  async updateRole(@Req() request: Request, @Param('id') id: string, @Body() input: Record<string, unknown>) {
    const p = await this.tenantManager(request); this.requireCsrf(request);
    return this.identity.authorization.saveRole(p.tenantId, p.userId, input, id);
  }

  @Delete('v1/tenant-roles/:id')
  async deleteRole(@Req() request: Request, @Param('id') id: string) {
    const p = await this.tenantManager(request); this.requireCsrf(request);
    return this.identity.authorization.remove(p.tenantId, p.userId, 'roles', id);
  }

  /**
   * Tạo bộ Permission + Role mẫu HRM (idempotent, chỉ tenant admin). `?sync=true` đồng bộ cả vai trò mẫu đã có
   * theo bản mẫu hiện hành (thêm/gỡ quyền); kết quả trả về danh sách vai trò đã cập nhật kèm quyền thêm/gỡ.
   */
  @Post('v1/tenant-role-templates/hrm')
  async seedHrmRoleTemplates(@Req() request: Request, @Query('sync') sync?: string) {
    const p = await this.tenantManager(request);
    this.requireCsrf(request);
    return this.identity.authorization.seedHrmRoleTemplates(p.tenantId, p.userId, sync === 'true');
  }

  @Get('v1/tenant-users/:id/roles')
  async userRoles(@Req() request: Request, @Param('id') id: string) {
    const p = await this.tenantManager(request);
    return this.identity.authorization.userRoles(p.tenantId, id);
  }

  @Put('v1/tenant-users/:id/roles')
  async setUserRoles(@Req() request: Request, @Param('id') id: string, @Body() input: { roleIds?: unknown }) {
    const p = await this.tenantManager(request); this.requireCsrf(request);
    return this.identity.authorization.assignRoles(p.tenantId, p.userId, id, input.roleIds);
  }

  @Get('v1/tenant-users/:id/permission-grants')
  async userPermissionGrants(@Req() request: Request, @Param('id') id: string) {
    const p = await this.tenantManager(request);
    return this.identity.authorization.userPermissionGrants(p.tenantId, id);
  }

  @Get('v1/tenant-users/:id/authorization-history')
  async userAuthorizationHistory(@Req() request: Request, @Param('id') id: string) {
    const p = await this.tenantManager(request);
    return { entries: await this.identity.authorization.userAuthorizationHistory(p.tenantId, id) };
  }

  @Put('v1/tenant-users/:id/permission-grants')
  async setUserPermissionGrants(@Req() request: Request, @Param('id') id: string, @Body() input: { actionKeys?: unknown }) {
    const p = await this.tenantManager(request); this.requireCsrf(request);
    return this.identity.authorization.setUserPermissionGrants(p.tenantId, p.userId, id, input?.actionKeys);
  }

  /** Phạm vi xem theo nhánh: danh sách (lọc theo người hoặc vai trò được cấp). */
  @Get('v1/data-scope-grants')
  async dataScopeGrants(
    @Req() request: Request,
    @Query('granteeType') granteeType?: string,
    @Query('granteeId') granteeId?: string,
  ) {
    const p = await this.tenantAction(request, 'core.data_scope.manage');
    return { grants: await this.identity.dataScopes.list(p.tenantId, { granteeType, granteeId }) };
  }

  /** Danh mục đơn vị, người dùng, vai trò cho ô chọn của màn cấu hình phạm vi. */
  @Get('v1/data-scope-grants/options')
  async dataScopeOptions(@Req() request: Request) {
    const p = await this.tenantAction(request, 'core.data_scope.manage');
    // Khu vực chỉ chọn được ở ứng dụng tenant đang bật; đọc gói lỗi thì không lọc (không chặn cấu hình).
    const enabled = await this.identity.tenantModules(p.tenantId).then(
      (modules) =>
        (modules as { key: string; status: string }[]).filter((m) => m.status === 'active').map((m) => m.key),
      () => undefined,
    );
    return this.identity.dataScopes.options(p.tenantId, enabled);
  }

  /** Xem trước nhánh trước khi lưu: số đơn vị (gồm đơn vị con) và số nhân sự đang thuộc nhánh. */
  @Get('v1/data-scope-grants/preview')
  async previewDataScope(@Req() request: Request, @Query('unitIds') unitIds?: string) {
    const p = await this.tenantAction(request, 'core.data_scope.manage');
    const ids = (unitIds ?? '').split(',').map((v) => v.trim()).filter(Boolean);
    return this.identity.dataScopes.preview(p.tenantId, ids);
  }

  @Post('v1/data-scope-grants')
  async createDataScopeGrant(@Req() request: Request, @Body() input: Record<string, unknown>) {
    const p = await this.tenantAction(request, 'core.data_scope.manage'); this.requireCsrf(request);
    return { grant: await this.identity.dataScopes.save(p.tenantId, p.userId, input) };
  }

  @Patch('v1/data-scope-grants/:id')
  async updateDataScopeGrant(@Req() request: Request, @Param('id') id: string, @Body() input: Record<string, unknown>) {
    const p = await this.tenantAction(request, 'core.data_scope.manage'); this.requireCsrf(request);
    return { grant: await this.identity.dataScopes.save(p.tenantId, p.userId, input, id) };
  }

  @Delete('v1/data-scope-grants/:id')
  async deleteDataScopeGrant(@Req() request: Request, @Param('id') id: string) {
    const p = await this.tenantAction(request, 'core.data_scope.manage'); this.requireCsrf(request);
    return this.identity.dataScopes.remove(p.tenantId, p.userId, id);
  }

  /** Phạm vi theo nhánh của chính người gọi (để giao diện hiện "Phạm vi của bạn" và ô lọc đơn vị). */
  @Get('v1/me/data-scopes')
  async myDataScopes(@Req() request: Request) {
    const p = await this.tenantUser(request);
    return this.identity.dataScopes.mine(p.tenantId, p.userId);
  }

  private async principal(request: Request): Promise<AuthenticatedPrincipal> {
    const bearer = request.headers.authorization;
    const token = bearer?.startsWith('Bearer ')
      ? bearer.slice(7)
      : (request.cookies?.ep_access as string | undefined);
    if (!token) throw new UnauthorizedException();
    try {
      return await this.identity.verifyAccessToken(token);
    } catch {
      throw new UnauthorizedException();
    }
  }

  private async platformAdmin(
    request: Request,
  ): Promise<PlatformAdminPrincipal> {
    const principal = await this.principal(request);
    if (principal.kind !== 'platform-admin') throw new ForbiddenException();
    return principal;
  }

  private async tenantUser(request: Request): Promise<TenantUserPrincipal> {
    const principal = await this.principal(request);
    if (principal.kind !== 'tenant-user') throw new ForbiddenException();
    return principal;
  }

  /** `mode` 'all': phải có mọi action (mặc định); 'any': có một trong các action là đủ. */
  private async tenantAction(request: Request, action: string | readonly string[], mode: 'all' | 'any' = 'all'): Promise<TenantUserPrincipal> {
    const principal = await this.tenantUser(request);
    const needed = typeof action === 'string' ? [action] : action;
    const held = (item: string) => principal.permissions.includes(item);
    if (!isTenantAdmin(principal.roles) && !(mode === 'any' ? needed.some(held) : needed.every(held))) throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Bạn không có quyền thực hiện thao tác này.' });
    return principal;
  }

  private async tenantManager(request: Request): Promise<TenantUserPrincipal> {
    const principal = await this.tenantUser(request);
    if (!isTenantAdmin(principal.roles)) {
      throw new ForbiddenException();
    }
    return principal;
  }

  private requireService(request: Request): void {
    if (
      !process.env.INTERNAL_SERVICE_TOKEN ||
      request.headers['x-service-token'] !== process.env.INTERNAL_SERVICE_TOKEN
    ) {
      throw new UnauthorizedException('Service identity không hợp lệ.');
    }
  }

  private requireCsrf(request: Request): void {
    const header = request.headers['x-csrf-token'];
    const value = Array.isArray(header) ? header[0] : header;
    if (!value || value !== request.cookies?.ep_csrf)
      throw new ForbiddenException({ code: 'CSRF_INVALID' });
  }
}
