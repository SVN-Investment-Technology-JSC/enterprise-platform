import { TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { isTenantAdmin, tenantActionHeld } from '@enterprise-platform/contracts-identity';
import { buildProcedureOrgUnits as buildOrgUnits, type ProcedureActor } from '@enterprise-platform/module-procedure-engine';
import { ModuleAccess } from '@enterprise-platform/platform-module-access';
import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { TenantDataScopeClient } from './tenant-data-scope.client';
import { TenantOrganizationContextClient } from './tenant-organization-context.client';

interface ProcedureRequest extends Request {
  procedureActor?: ProcedureActor;
}

/**
 * JWT, CSRF, access-decision và service token nằm ở `ModuleAccess` dùng chung;
 * guard này chỉ giữ phần riêng của Procedure — cổng `module.access` và dựng
 * actor kèm ngữ cảnh tổ chức.
 */
@Injectable()
export class ProcedureAccessGuard implements CanActivate {
  private readonly access = new ModuleAccess({ moduleKey: 'procedure-engine' });

  constructor(
    private readonly databases: TenantDatabaseRegistry,
    private readonly organizationContexts: TenantOrganizationContextClient,
    private readonly dataScopes: TenantDataScopeClient = new TenantDataScopeClient(),
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ProcedureRequest>();
    if (this.access.isHealthCheck(request)) return true;
    // Service-to-service routes carry no browser session, so CSRF and the
    // user access-decision do not apply; they authenticate by service token.
    // Bên gọi nội bộ chỉ được phân giải database, không gắn actor: controller
    // nội bộ tự đọc tenant từ `x-tenant-id`.
    if (this.access.isInternal(request)) {
      const caller = await this.access.authorizeService(request);
      this.databases.register(caller.database);
      return true;
    }
    this.access.requireCsrfForMutation(request);
    const principal = await this.access.tenantUser(request);
    // Core resolves module admission and supported capabilities from current
    // role assignments. Procedure owns all per-instance RACI decisions.
    const decision = await this.access.decision(principal, 'module.access');
    if (!decision.allowed || !decision.database || !decision.principal) {
      throw new ForbiddenException({ code: decision.code ?? 'ACCESS_DENIED', message: 'Không được phép truy cập Procedure Engine.' });
    }
    this.databases.register(decision.database);
    const organization = await this.organizationContexts.load(
      decision.principal.tenantId,
      decision.principal.membershipId,
    );
    const subjects = organization.membershipSubjects[decision.principal.membershipId] ?? {
      organizationUnitIds: [],
      positionIds: [],
    };
    const held = decision.principal.permissions;
    const tenantAdmin = isTenantAdmin(decision.principal.roles);
    const can = (action: string) => tenantAdmin || tenantActionHeld(held, action);
    const isOverride = held.includes('procedure.instance.override');
    const canReadAllInstances = can('procedure.instance.read_all');
    // Phạm vi xem theo nhánh (cấp ở màn Phân quyền): chỉ hỏi khi người gọi chưa thấy mọi hồ sơ.
    const branch =
      isOverride || canReadAllInstances
        ? null
        : await this.dataScopes.procedureScope(decision.principal.tenantId, decision.principal.userId);
    request.procedureActor = {
      tenantId: decision.principal.tenantId,
      userId: decision.principal.userId,
      membershipId: decision.principal.membershipId,
      displayName: decision.principal.displayName,
      // Core grants capabilities; Procedure still owns per-instance RACI rules.
      canDesign: held.includes('procedure.definition.manage'),
      canDeleteDefinitions: held.includes('procedure.definition.delete'),
      canPublish: held.includes('procedure.definition.publish'),
      canCreateInstances: held.includes('procedure.instance.create'),
      canCreateOnBehalf: can('procedure.instance.create_on_behalf'),
      canExportInstances: held.includes('procedure.instance.export'),
      canReadAllInstances,
      canReverseInstances: can('procedure.instance.reverse'),
      canDeleteInstances: can('procedure.instance.delete'),
      canReadSensitive: can('procedure.instance.read_sensitive'),
      canReadCost: can('crm.quote.cost.read'),
      isOverride,
      organizationUnitIds: subjects.organizationUnitIds,
      positionIds: subjects.positionIds,
      // Lets authorization escalate a step assigned to a headless unit up to the
      // nearest ancestor that has a head, and route a unit-level assignment down
      // to the head position that answers for that unit.
      orgUnits: buildOrgUnits(organization),
      ...(branch ? { branchScope: { unitIds: new Set(branch.unitIds), userIds: new Set(branch.userIds) } } : {}),
    };
    return true;
  }
}
