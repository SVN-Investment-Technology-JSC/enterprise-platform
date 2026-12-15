import type {
  CreateHrmPersonnelDecisionPayload,
  HrmPersonnelDecision,
  UpdateHrmPersonnelDecisionPayload,
} from '@enterprise-platform/contracts-hrm';
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import {
  type HrmOrgAppointmentPort,
  defaultOrgAppointmentPort,
} from '../infrastructure/hrm-org-appointment.js';
import {
  applyDecision,
  approveDecision,
  cancelDecision,
  createDecision,
  listDecisions,
  listOpenConcurrent,
  loadAppointmentContext,
  loadDecision,
  loadReportingOverview,
  mapDecision,
  parseDecisionMode,
  quickAssignPosition,
  rejectDecision,
  updateDraft,
} from '../infrastructure/hrm-personnel-decisions.js';
import {
  canSeeSalaryFields,
  decisionHasHiddenEmployee,
  decisionTouchesMoney,
  keepDecisionSalary,
  redactDecisionForRank,
  redactDecisionSalary,
} from '../infrastructure/hrm-salary-visibility.js';
import { loadSalaryRankFilter, salaryRankDenied, type SalaryRankFilter } from '../infrastructure/hrm-payslip-policy.js';
import { requireUuid } from '../infrastructure/hrm-validation.js';
import { loadTeamEmployeeIds } from '../infrastructure/hrm-attendance-monitor.js';

type HrmContext = Awaited<ReturnType<HrmContextService['getContext']>>;

const meta = (req: Request) => ({ requestId: req.headers['x-request-id'] as string });

/** Cùng luật với hồ sơ nhân viên; lương của chính mình xem ở hồ sơ cá nhân, không ở màn quản lý này. */
const seesSalary = ({ principal }: HrmContext) => canSeeSalaryFields(principal.permissions, false);

/**
 * Luật chức vụ thấp không xem lương chức vụ cao (Thiết lập lương): chỉ cần khi người xem có quyền xem lương; null = không
 * giới hạn thêm (luật tắt, được miễn, chưa có thứ tự chức vụ).
 */
const salaryRank = (context: HrmContext): Promise<SalaryRankFilter | null> =>
  seesSalary(context) ? loadSalaryRankFilter(context.pool, context.tenantId, context.principal) : Promise.resolve(null);

/** Không có quyền xem lương: che hết phần tiền. Có quyền: che phần tiền của người giữ chức vụ cao hơn người xem. */
const visible = (context: HrmContext, decision: HrmPersonnelDecision, rank: SalaryRankFilter | null) =>
  seesSalary(context) ? redactDecisionForRank(decision, rank) : redactDecisionSalary(decision);

/** Quyết định thuộc phạm vi xem: nhân viên chính hoặc một người trong danh sách khen thưởng / kỷ luật. */
const inScope = (decision: HrmPersonnelDecision, employeeIds: readonly string[]) =>
  employeeIds.includes(decision.employeeId) || (decision.members ?? []).some((m) => employeeIds.includes(m.employeeId));

/**
 * Quyết định nhân sự: bổ nhiệm, thăng chức, điều chuyển, kiêm nhiệm, miễn nhiệm, điều chỉnh lương, khen thưởng, kỷ luật,
 * tiếp nhận, chấm dứt HĐLĐ.
 * Chức danh ghi sang Core qua endpoint nội bộ, lương do HRM ghi. Quản lý trực tiếp
 * không do quyết định gán: lấy từ "Báo cáo cho" của chức danh trên Core, không có thì Tổng giám đốc.
 */
@Controller('v1')
export class HrmPersonnelDecisionController {
  /** Ghi đè được trong test tích hợp để không gọi Core thật. */
  protected org: HrmOrgAppointmentPort = defaultOrgAppointmentPort();

  constructor(private readonly ctx: HrmContextService) {}

  /**
   * Phạm vi xem quyết định nhân sự: toàn tenant (`hrm.appointment.read`, trả `null`), nhân viên thuộc cấp của mình theo sơ
   * đồ tổ chức (`hrm.appointment.read.unit`, kèm chính mình), và nhân sự trong nhánh được cấp ở màn Phân quyền (khu vực
   * `hrm.decision`, chỉ xem). Quyết định chỉ thấy nhờ phạm vi nhánh luôn bị che lương, thưởng, phạt. Không
   * có quyền và không có phạm vi nào thì 403.
   */
  private async viewScope(
    req: Request,
  ): Promise<{ context: HrmContext; employeeIds: readonly string[] | null; direct: ReadonlySet<string> | null }> {
    const context = await this.ctx.getContext(req, 'hrm.read');
    if (this.ctx.has(context, 'hrm.appointment.read')) return { context, employeeIds: null, direct: null };
    const branch = await this.ctx.branchScope(context, 'hrm.decision');
    const unit = this.ctx.has(context, 'hrm.appointment.read.unit');
    if (!unit && !branch) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Bạn không có quyền xem quyết định nhân sự' });
    }
    const own = await this.ctx.resolveEmployee(context.pool, context.tenantId, context.principal.userId);
    const team = unit ? [own.employeeId, ...(await loadTeamEmployeeIds(context.pool, context.tenantId, own.employeeId))] : [own.employeeId];
    const direct = new Set(team);
    const extra = (branch ?? []).filter((id) => !direct.has(id));
    return { context, employeeIds: [...direct, ...extra], direct: extra.length ? direct : null };
  }

  /**
   * Che lương khi người xem không có quyền xem lương, hoặc khi quyết định chỉ thấy nhờ phạm vi nhánh (không có nhân viên
   * nào thuộc phạm vi trực tiếp `direct`); còn lại che theo luật chức vụ (`rank`). Luật nào che nhiều hơn thì thắng.
   * `direct` null: không có phạm vi nhánh nới thêm.
   */
  private shown(
    context: HrmContext,
    decision: HrmPersonnelDecision,
    direct: ReadonlySet<string> | null,
    rank: SalaryRankFilter | null,
  ) {
    if (!direct) return visible(context, decision, rank);
    const viaDirect = [decision.employeeId, ...(decision.members ?? []).map((m) => m.employeeId)].some((id) => direct.has(id));
    return viaDirect ? visible(context, decision, rank) : redactDecisionSalary(decision);
  }

  @Get('personnel-decisions')
  @RequirePermission('hrm.read')
  async list(
    @Req() req: Request,
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('employeeId') employeeId?: string,
  ) {
    const { context, employeeIds, direct } = await this.viewScope(req);
    const rows = await listDecisions(context.pool, context.tenantId, {
      status,
      type,
      employeeId,
      ...(employeeIds ? { employeeIds } : {}),
    });
    const rank = await salaryRank(context);
    return {
      data: rows.map((row) => this.shown(context, row, direct, rank)),
      meta: meta(req),
    };
  }

  @Get('personnel-decisions/:id')
  @RequirePermission('hrm.read')
  async get(@Req() req: Request, @Param('id') id: string) {
    const { context, employeeIds, direct } = await this.viewScope(req);
    const decision = mapDecision(await loadDecision(context.pool, context.tenantId, id));
    if (employeeIds && !inScope(decision, employeeIds)) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Quyết định này không thuộc nhân viên trong phạm vi của bạn' });
    }
    return { data: this.shown(context, decision, direct, await salaryRank(context)), meta: meta(req) };
  }

  @Post('personnel-decisions')
  @RequirePermission('hrm.appointment.manage')
  async create(@Req() req: Request, @Body() body: CreateHrmPersonnelDecisionPayload) {
    const context = await this.ctx.getContext(req, 'hrm.appointment.manage');
    const { pool, tenantId, principal } = context;
    // RECORD (mặc định, như cũ): chỉ ghi lịch sử công tác; không duyệt, không áp dụng sang chức danh hay lương.
    // APPLY: lập bản nháp chờ người có hrm.appointment.approve duyệt; đến ngày hiệu lực mới đổi chức danh (và lương).
    const mode = parseDecisionMode(body?.mode);
    // Quyết định áp dụng có đổi lương sẽ ghi hồ sơ lương: người lập phải được xem lương.
    if (mode === 'APPLY' && body?.salaryChanged === true && !seesSalary(context))
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Bạn không có quyền xem lương nên không lập được quyết định áp dụng có thay đổi lương.',
      });
    // Phụ cấp, tiền thưởng / phạt cũng là tiền lương: chỉ người xem được lương mới nhập.
    if (body && decisionTouchesMoney({ ...body, salaryChanged: false }) && !seesSalary(context))
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Bạn không có quyền xem lương nên không nhập được phụ cấp hay tiền thưởng, tiền phạt.',
      });
    // Luật chức vụ: không nhập lương, phụ cấp, tiền thưởng / phạt cho người giữ chức vụ cao hơn mình.
    const rank = await salaryRank(context);
    if (body && decisionTouchesMoney(body) && decisionHasHiddenEmployee(body, rank)) throw salaryRankDenied();
    return {
      data: visible(
        context,
        await createDecision(pool, tenantId, principal.userId, body, mode === 'RECORD'),
        rank,
      ),
      meta: meta(req),
    };
  }

  @Patch('personnel-decisions/:id')
  @RequirePermission('hrm.appointment.manage')
  async update(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: UpdateHrmPersonnelDecisionPayload,
  ) {
    const context = await this.ctx.getContext(req, 'hrm.appointment.manage');
    const { pool, tenantId, principal } = context;
    // Không xem được lương, hoặc quyết định (hay bản sửa) có người giữ chức vụ cao hơn: phần tiền đã lưu giữ nguyên.
    const rank = await salaryRank(context);
    const hidesMoney =
      !seesSalary(context) ||
      (!!rank &&
        (decisionHasHiddenEmployee(mapDecision(await loadDecision(pool, tenantId, id)), rank) ||
          decisionHasHiddenEmployee({ members: body?.members }, rank)));
    const changes = hidesMoney ? keepDecisionSalary(body) : body;
    return {
      data: visible(context, await updateDraft(pool, tenantId, principal.userId, id, changes), rank),
      meta: meta(req),
    };
  }

  @Post('personnel-decisions/:id/approve')
  @RequirePermission('hrm.appointment.approve')
  async approve(@Req() req: Request, @Param('id') id: string) {
    const context = await this.ctx.getContext(req, 'hrm.appointment.approve');
    const { pool, tenantId, principal } = context;
    return {
      data: visible(
        context,
        await approveDecision(pool, tenantId, principal.userId, id, { org: this.org }),
        await salaryRank(context),
      ),
      meta: meta(req),
    };
  }

  @Post('personnel-decisions/:id/reject')
  @RequirePermission('hrm.appointment.approve')
  async reject(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { reason?: string },
  ) {
    const context = await this.ctx.getContext(req, 'hrm.appointment.approve');
    const { pool, tenantId, principal } = context;
    return {
      data: visible(
        context,
        await rejectDecision(pool, tenantId, principal.userId, id, body?.reason),
        await salaryRank(context),
      ),
      meta: meta(req),
    };
  }

  @Post('personnel-decisions/:id/cancel')
  @RequirePermission('hrm.appointment.manage')
  async cancel(@Req() req: Request, @Param('id') id: string) {
    const context = await this.ctx.getContext(req, 'hrm.appointment.read');
    if (
      !this.ctx.has(context, 'hrm.appointment.manage') &&
      !this.ctx.has(context, 'hrm.appointment.approve')
    )
      throw new ForbiddenException('Không có quyền hủy quyết định nhân sự');
    // Hủy khen thưởng / kỷ luật đã áp dụng là gỡ tiền khỏi kỳ lương: cần quyền duyệt quyết định.
    const current = await loadDecision(context.pool, context.tenantId, id);
    if (current.status === 'APPLIED' && !this.ctx.has(context, 'hrm.appointment.approve'))
      throw new ForbiddenException('Cần quyền duyệt quyết định nhân sự để hủy quyết định đã áp dụng');
    return {
      data: visible(
        context,
        await cancelDecision(context.pool, context.tenantId, context.principal.userId, id),
        await salaryRank(context),
      ),
      meta: meta(req),
    };
  }

  @Post('personnel-decisions/:id/retry-apply')
  @RequirePermission('hrm.appointment.approve')
  async retryApply(@Req() req: Request, @Param('id') id: string) {
    const context = await this.ctx.getContext(req, 'hrm.appointment.approve');
    return {
      data: visible(
        context,
        await applyDecision(context.pool, context.tenantId, id, { org: this.org }),
        await salaryRank(context),
      ),
      meta: meta(req),
    };
  }

  /** Kiêm nhiệm đang giữ (đã ghi nhận, chưa bãi nhiệm) để chọn thay thế hoặc bãi nhiệm. */
  @Get('employees/:employeeId/open-concurrent')
  @RequirePermission('hrm.appointment.read')
  async openConcurrent(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Query('excludeDecisionId') excludeDecisionId?: string,
  ) {
    requireUuid(employeeId, 'Nhân viên');
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.appointment.read');
    return {
      data: await listOpenConcurrent(
        pool,
        tenantId,
        employeeId,
        excludeDecisionId ? requireUuid(excludeDecisionId, 'Quyết định') : undefined,
      ),
      meta: meta(req),
    };
  }

  /** Người quản lý hiện tại (Core, không có thì Tổng giám đốc); nhân viên xem được của chính mình. */
  @Get('employees/:employeeId/reporting-lines')
  @RequirePermission('hrm.self.read')
  async reportingLines(@Req() req: Request, @Param('employeeId') employeeId: string) {
    requireUuid(employeeId, 'Nhân viên');
    const { pool, tenantId } = await this.ctx.scoped(req, 'hrm.employee.read', employeeId);
    return { data: await loadReportingOverview(pool, tenantId, employeeId), meta: meta(req) };
  }

  /** Hiện trạng chức danh, quản lý, lương để form quyết định hiện cột "Trước". */
  @Get('employees/:employeeId/appointment-context')
  @RequirePermission('hrm.appointment.read')
  async appointmentContext(@Req() req: Request, @Param('employeeId') employeeId: string) {
    requireUuid(employeeId, 'Nhân viên');
    const context = await this.ctx.getContext(req, 'hrm.appointment.read');
    const current = await loadAppointmentContext(context.pool, context.tenantId, employeeId);
    const rank = await salaryRank(context);
    return {
      data:
        seesSalary(context) && !rank?.hiddenEmployeeIds.has(employeeId)
          ? current
          : { ...current, salary: null, allowances: [], allowanceItems: [] },
      meta: meta(req),
    };
  }

  /**
   * Gán chức danh nhanh từ Drawer "Sửa" của hồ sơ nhân sự: tạo quyết định APPOINT rồi áp dụng ngay, không
   * cần người khác duyệt. Cần cả hai quyền quản lý và duyệt bổ nhiệm, vì thao tác này có hiệu lực tương
   * đương một quyết định đã duyệt.
   */
  @Post('employees/:employeeId/quick-appoint')
  @RequirePermission('hrm.appointment.manage')
  async quickAppoint(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Body()
    body: { toPositionNodeId?: string; reason?: string; effectiveDate?: string; mode?: string },
  ) {
    requireUuid(employeeId, 'Nhân viên');
    const context = await this.ctx.getContext(req, 'hrm.appointment.manage');
    if (!this.ctx.has(context, 'hrm.appointment.approve'))
      throw new ForbiddenException('Cần quyền duyệt bổ nhiệm để gán chức danh trực tiếp');
    const decision = await quickAssignPosition(
      context.pool,
      context.tenantId,
      context.principal.userId,
      {
        employeeId,
        toPositionNodeId: String(body?.toPositionNodeId ?? ''),
        reason: String(body?.reason ?? ''),
        effectiveDate: body?.effectiveDate,
        mode: body?.mode === 'CONCURRENT' ? 'CONCURRENT' : 'REPLACE',
      },
      { org: this.org },
    );
    return { data: visible(context, decision, await salaryRank(context)), meta: meta(req) };
  }
}
