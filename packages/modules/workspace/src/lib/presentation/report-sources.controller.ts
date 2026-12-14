import type { ReportQuery } from '@enterprise-platform/contracts-report';
import {
  applyReportLookups,
  describeReportSource,
  ReportQueryError,
  type ReportRunContext,
} from '@enterprise-platform/contracts-report/engine';
import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Post, Req } from '@nestjs/common';
import { DirectoryService } from '../application/directory.service.js';
import { ProjectService, seesAllProjects } from '../application/project.service.js';
import { WORKSPACE_REPORT_SOURCES, workspaceReportSource } from '../application/report-sources/workspace-report-sources.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { WORKSPACE_STORE, type WorkspaceStore } from '../application/workspace-store.port.js';

interface WorkspaceRequest {
  workspaceActor?: WorkspaceActor;
}

/**
 * Nguồn Dự án và Công việc cho ứng dụng Báo cáo. Trình duyệt gọi bằng phiên của người xem; dữ liệu giới hạn như danh sách
 * dự án: quản trị thấy tất cả, người khác thấy dự án mình là thành viên và dự án thuộc nhánh được cấp. Cần
 * `report.source.workspace`.
 */
@Controller('v1/report-sources')
export class WorkspaceReportSourcesController {
  constructor(
    @Inject(WORKSPACE_STORE) private readonly store: WorkspaceStore,
    private readonly projects: ProjectService,
    private readonly directory: DirectoryService,
  ) {}

  private actor(request: WorkspaceRequest): WorkspaceActor {
    const actor = request.workspaceActor;
    if (!actor) throw new ForbiddenException({ code: 'ACCESS_DENIED', message: 'Bạn chưa đăng nhập Dự án & Công việc.' });
    if (!actor.canUseReportSource)
      throw new ForbiddenException({
        code: 'REPORT_SOURCE_FORBIDDEN',
        message: 'Bạn chưa được dùng nguồn dữ liệu Dự án và Công việc trong Báo cáo.',
      });
    return actor;
  }

  /** Quyền dùng để khoá trường: chỉ cần các cờ đã có trong actor. */
  private permissions(actor: WorkspaceActor): string[] {
    return [...(actor.isTenantAdmin ? ['tenant.manage'] : []), ...(actor.canReadFinance ? ['workspace.finance.read'] : [])];
  }

  @Get()
  list(@Req() request: WorkspaceRequest) {
    const actor = this.actor(request);
    return { sources: WORKSPACE_REPORT_SOURCES.map((s) => describeReportSource(s, this.permissions(actor))) };
  }

  @Post(':key/query')
  @HttpCode(200)
  async query(@Req() request: WorkspaceRequest, @Param('key') key: string, @Body() body: ReportQuery) {
    const source = workspaceReportSource(key);
    if (!source) throw new NotFoundException({ code: 'REPORT_SOURCE_NOT_FOUND', message: 'Không có nguồn dữ liệu này.' });
    const actor = this.actor(request);
    const ctx = await this.scope(actor);
    try {
      const result = await this.store.reportSource.run(actor.tenantId, source, body ?? {}, ctx);
      const directory = await this.directory.list(actor);
      const people = new Map(directory.people.map((p) => [p.userId.toLowerCase(), p.displayName]));
      for (const p of directory.formerPeople ?? []) if (!people.has(p.userId.toLowerCase())) people.set(p.userId.toLowerCase(), p.displayName);
      const units = new Map((directory.orgNodes ?? []).map((n) => [n.id.toLowerCase(), n.name]));
      return applyReportLookups(source, result, {
        user: (id) => people.get(id.toLowerCase()),
        unit: (id) => units.get(id.toLowerCase()),
      });
    } catch (error) {
      if (error instanceof ReportQueryError) throw new BadRequestException({ code: error.code, message: error.message });
      throw error;
    }
  }

  private async scope(actor: WorkspaceActor): Promise<ReportRunContext> {
    const permissions = this.permissions(actor);
    if (seesAllProjects(actor)) return { permissions, scope: () => 'p.deleted_at IS NULL', scopeLabel: 'Toàn công ty' };
    const branch = await this.projects.branchOf(actor);
    return {
      permissions,
      scope: (param) => {
        const member = `p.id IN (SELECT m.project_id FROM workspace_schema.project_members m WHERE m.user_id = ${param(actor.userId)}::uuid)`;
        if (!branch) return `p.deleted_at IS NULL AND ${member}`;
        return `p.deleted_at IS NULL AND (${member} OR p.org_unit_id = ANY(${param(branch.unitIds)}::uuid[])
          OR (p.org_unit_id IS NULL AND p.owner_user_id = ANY(${param(branch.userIds)}::uuid[])))`;
      },
      scopeLabel: branch ? 'Dự án bạn tham gia và dự án thuộc nhánh được cấp' : 'Dự án bạn tham gia',
    };
  }
}
