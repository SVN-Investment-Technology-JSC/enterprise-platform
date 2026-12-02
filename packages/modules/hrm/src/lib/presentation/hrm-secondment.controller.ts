import type { HrmSecondmentContext } from '@enterprise-platform/contracts-hrm';
import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import {
  cancelSecondment,
  changeSecondmentDates,
  changeSecondmentProjects,
  createSecondment,
  defaultSecondmentDeps,
  endSecondmentEarly,
  getSecondment,
  getSecondmentSettings,
  listSecondments,
  saveSecondmentSettings,
  type SecondmentActor,
  type SecondmentDeps,
  submitSecondment,
  syncSecondment,
} from '../infrastructure/hrm-secondments.js';
import { procedureDefinitions } from '../infrastructure/hrm-work-references.js';

const meta = (req: Request) => ({ requestId: req.headers['x-request-id'] as string });
const PERMISSION = 'hrm.secondment.manage';

/**
 * Lệnh điều động nhân viên: HCNS lập lệnh, gửi duyệt qua Quy trình (hồ sơ mở thay nhân viên được điều động), có hiệu lực
 * thì quản lý trực tiếp của nhân viên trong khoảng ngày là QLTT (ghi sang Core). Sửa ngày / kết thúc sớm không cần duyệt lại.
 */
@Controller('v1')
export class HrmSecondmentController {
  /** Ghi đè được trong test để không gọi Core / Quy trình thật. */
  protected deps: SecondmentDeps = defaultSecondmentDeps();

  constructor(private readonly ctx: HrmContextService) {}

  private async context(req: Request) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, PERMISSION);
    const actor: SecondmentActor = { userId: principal.userId, name: principal.displayName || principal.email };
    return { pool, tenantId, actor };
  }

  /** Quy trình được dùng cho lệnh điều động: theo cài đặt; chưa cài thì mọi quy trình đã công bố. */
  private async allowed(req: Request, tenantId: string, settingsIds: readonly string[]) {
    const published = await procedureDefinitions(req, tenantId);
    return settingsIds.length ? published.filter((d) => settingsIds.includes(d.id)) : published;
  }

  @Get('secondments/context')
  @RequirePermission(PERMISSION)
  async contextInfo(@Req() req: Request): Promise<{ data: HrmSecondmentContext; meta: unknown }> {
    const { pool, tenantId } = await this.context(req);
    const settings = await getSecondmentSettings(pool, tenantId);
    let procedures: { id: string; code: string; name: string }[] = [];
    try {
      procedures = await this.allowed(req, tenantId, settings.definitionIds);
    } catch {
      procedures = [];
    }
    return { data: { settings, procedures, canManage: true }, meta: meta(req) };
  }

  @Get('secondments/procedure-options')
  @RequirePermission(PERMISSION)
  async procedureOptions(@Req() req: Request) {
    const { tenantId } = await this.context(req);
    return { data: await procedureDefinitions(req, tenantId), meta: meta(req) };
  }

  @Put('secondments/settings')
  @RequirePermission(PERMISSION)
  async saveSettings(@Req() req: Request, @Body() body: { definitionIds?: unknown; defaultDefinitionId?: unknown }) {
    const { pool, tenantId, actor } = await this.context(req);
    const published = (await procedureDefinitions(req, tenantId)).map((d) => d.id);
    return { data: await saveSecondmentSettings(pool, tenantId, actor.userId, body ?? {}, published), meta: meta(req) };
  }

  @Get('secondments')
  @RequirePermission(PERMISSION)
  async list(
    @Req() req: Request,
    @Query('status') status?: string,
    @Query('employeeId') employeeId?: string,
    @Query('q') q?: string,
  ) {
    const { pool, tenantId } = await this.context(req);
    return { data: await listSecondments(pool, tenantId, { status, employeeId, q }, this.deps), meta: meta(req) };
  }

  @Get('secondments/:id')
  @RequirePermission(PERMISSION)
  async get(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId } = await this.context(req);
    return { data: await getSecondment(pool, tenantId, id, this.deps), meta: meta(req) };
  }

  @Post('secondments')
  @RequirePermission(PERMISSION)
  async create(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const { pool, tenantId, actor } = await this.context(req);
    const allowedIds = async () =>
      (await this.allowed(req, tenantId, (await getSecondmentSettings(pool, tenantId)).definitionIds)).map((d) => d.id);
    return { data: await createSecondment(pool, tenantId, actor, body, this.deps, allowedIds), meta: meta(req) };
  }

  @Post('secondments/:id/submit')
  @RequirePermission(PERMISSION)
  async submit(@Req() req: Request, @Param('id') id: string, @Body() body: { definitionId?: string | null }) {
    const { pool, tenantId, actor } = await this.context(req);
    const allowedIds = async () =>
      (await this.allowed(req, tenantId, (await getSecondmentSettings(pool, tenantId)).definitionIds)).map((d) => d.id);
    return {
      data: await submitSecondment(pool, tenantId, actor, id, { definitionId: body?.definitionId ?? null }, this.deps, allowedIds),
      meta: meta(req),
    };
  }

  @Post('secondments/:id/dates')
  @RequirePermission(PERMISSION)
  async dates(@Req() req: Request, @Param('id') id: string, @Body() body: { fromDate?: unknown; toDate?: unknown; reason?: unknown }) {
    const { pool, tenantId, actor } = await this.context(req);
    return { data: await changeSecondmentDates(pool, tenantId, actor, id, body ?? {}, this.deps), meta: meta(req) };
  }

  /** Đổi dự án liên quan (nhiều dự án, thông tin lưu trữ): mọi trạng thái, không cần duyệt lại. */
  @Post('secondments/:id/projects')
  @RequirePermission(PERMISSION)
  async projects(@Req() req: Request, @Param('id') id: string, @Body() body: { projects?: unknown; reason?: unknown }) {
    const { pool, tenantId, actor } = await this.context(req);
    return { data: await changeSecondmentProjects(pool, tenantId, actor, id, body ?? {}, this.deps), meta: meta(req) };
  }

  @Post('secondments/:id/end-early')
  @RequirePermission(PERMISSION)
  async endEarly(@Req() req: Request, @Param('id') id: string, @Body() body: { endDate?: unknown; reason?: unknown }) {
    const { pool, tenantId, actor } = await this.context(req);
    return { data: await endSecondmentEarly(pool, tenantId, actor, id, body ?? {}, this.deps), meta: meta(req) };
  }

  @Post('secondments/:id/cancel')
  @RequirePermission(PERMISSION)
  async cancel(@Req() req: Request, @Param('id') id: string, @Body() body: { reason?: unknown }) {
    const { pool, tenantId, actor } = await this.context(req);
    return { data: await cancelSecondment(pool, tenantId, actor, id, body ?? {}, this.deps), meta: meta(req) };
  }

  @Post('secondments/:id/sync')
  @RequirePermission(PERMISSION)
  async sync(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId, actor } = await this.context(req);
    return { data: await syncSecondment(pool, tenantId, actor.userId, id, this.deps), meta: meta(req) };
  }
}
