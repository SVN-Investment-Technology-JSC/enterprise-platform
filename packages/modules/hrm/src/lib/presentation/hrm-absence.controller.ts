import type { CreateAbsenceRequestPayload } from '@enterprise-platform/contracts-hrm';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import type { Request } from 'express';
import { HrmMissingSchemaInterceptor } from '../infrastructure/hrm-missing-schema.interceptor.js';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { employeeScopeParam } from '../infrastructure/hrm-employee-scope.js';
import { HrmProcedureBridgeService } from '../infrastructure/hrm-procedure-bridge.service.js';
import { HrmApprovalPolicyService, approverPermissions } from '../infrastructure/hrm-approval-policy.js';
import { recordDirectApprovalFor } from '../infrastructure/hrm-direct-approval.js';
import { attachProcedureLinkInfo } from '../infrastructure/hrm-procedure-link-info.js';
import { syncEmployeeProcedureResults } from '../infrastructure/hrm-procedure-sync.js';
import { workflowProgressFilter } from '../infrastructure/hrm-workflow-filter.js';
import {
  appliedRangeFilter,
  appliedRangeMeta,
  appliedRangeOrder,
  parseAppliedRange,
  type AppliedRangeQuery,
} from '../infrastructure/hrm-applied-range.js';
import { resolveDraftSubmission, type DraftSubmission } from '../infrastructure/hrm-request-drafts.js';
import { submitHrmRequest } from '../infrastructure/hrm-submission.js';
import { resolveReasonInput } from '../infrastructure/hrm-request-reason-input.js';
import { markOnBehalf } from '../infrastructure/hrm-request-proxy.js';
import { attachProxyOwners, proxyCreatedScope } from '../infrastructure/hrm-request-proxy-list.js';
import { readReplacement } from '../infrastructure/hrm-request-edit.js';
import { throwWhyNotRejectable } from '../infrastructure/hrm-request-reject.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { lockEmployee } from '../infrastructure/hrm-time.js';
import { rejectionNote } from '../infrastructure/hrm-validation.js';
import {
  ABSENCE_NOT_FOUND,
  absenceGroupRangesSql,
  approveAbsenceGroup,
  cascadeAbsenceGroupStatus,
  createAbsenceGroup,
  mapAbsence,
  parseAbsenceGroupRanges,
} from '../infrastructure/hrm-absence.js';

/**
 * Đơn vắng mặt (kind 'absence'): vắng một khoảng giờ trong ca. Cùng khuôn với giải trình công: tạo, danh sách, duyệt, từ chối,
 * huỷ; duyệt qua chế độ DIRECT hoặc Procedure Engine như các loại đơn khác. Chỉ đơn ĐÃ DUYỆT ảnh hưởng bảng công và lương.
 */
@UseInterceptors(HrmMissingSchemaInterceptor)
@Controller('v1')
export class HrmAbsenceController {
  constructor(
    private readonly ctx: HrmContextService,
    private readonly bridge: HrmProcedureBridgeService,
    private readonly approvals: HrmApprovalPolicyService = new HrmApprovalPolicyService(),
  ) {}

  @RequirePermission('hrm.read')
  @Post('absence-requests')
  async create(
    @Req() req: Request,
    @Body() body: CreateAbsenceRequestPayload & DraftSubmission & { attributes?: Record<string, unknown> },
  ) {
    const { pool, tenantId, principal, employeeId, onBehalf } = await this.ctx.getProxyRequestContext(
      req,
      body.employeeId,
      'absence',
      body.onBehalfReason,
    );
    await syncEmployeeProcedureResults(pool, tenantId, employeeId);
    const submission = await resolveDraftSubmission(pool, tenantId, employeeId, 'absence', body);
    body = submission.body;
    const { row, link } = await submitHrmRequest(
      pool,
      this.bridge,
      {
        tenantId,
        kind: 'absence',
        draft: submission.draft,
        replaces: readReplacement(body),
        employeeId,
        initiatedBy: principal.userId,
        title: 'Đơn vắng mặt',
        attributes: body.attributes,
      },
      async (db) => {
        await lockEmployee(db, tenantId, employeeId);
        // Lý do chọn từ danh mục (kind ABSENCE) mang hai cờ có lương / tính công; đơn lưu bản chụp của hai cờ.
        const { reason, description } = await resolveReasonInput(db, tenantId, 'ABSENCE', body);
        // Đơn nhiều khoảng: mọi khoảng tạo trong giao dịch này; một khoảng không hợp lệ thì không khoảng nào được gửi.
        const extra = parseAbsenceGroupRanges(body.extraRanges);
        return createAbsenceGroup(
          db,
          tenantId,
          principal.userId,
          { employeeId, fromAt: body.fromAt, toAt: body.toAt, reason, description },
          extra,
          {
            requestTypeLabel: 'Đơn vắng mặt',
            afterCreate: onBehalf
              ? (created) =>
                  markOnBehalf(db, created, {
                    tenantId,
                    table: 'absence_requests',
                    kind: 'absence',
                    employeeId,
                    actorUserId: principal.userId,
                    reason: onBehalf.reason,
                  })
              : undefined,
          },
        );
      },
    );
    return {
      data: {
        ...mapAbsence(row),
        procedureSyncStatus: link?.syncStatus ?? null,
        currentStepName: link?.currentStepName ?? null,
        currentAssigneeName: link?.currentAssigneeName ?? null,
        procedureWarnings: link?.warnings ?? [],
        procedureError: link?.lastError ?? null,
        procedureLinkId: link?.id ?? null,
      },
    };
  }

  @RequirePermission('hrm.read')
  @Get('absence-requests')
  async list(
    @Req() req: Request,
    @Query('employee_id') employeeId?: string,
    @Query('status') status?: string,
    @Query('forApproval') forApproval?: string,
    @Query('assignee') assignee?: string,
    @Query('currentStep') currentStep?: string,
    @Query('createdOnBehalfByMe') createdOnBehalfByMe?: string,
    @Query() appliedQuery: AppliedRangeQuery = {},
  ) {
    const applied = parseAppliedRange(appliedQuery);
    const byMe = createdOnBehalfByMe === '1';
    const {
      pool,
      tenantId,
      principal,
      employeeId: visibleEmployeeId,
      employeeIds: branchEmployeeIds,
    } = byMe
      ? { ...(await this.ctx.getContext(req, 'hrm.read')), employeeId: undefined, employeeIds: undefined }
      : await this.ctx.scoped(req, 'hrm.request.read', employeeId, forApproval === '1' ? approverPermissions('absence') : [], 'hrm.request');
    employeeId = visibleEmployeeId;
    if (byMe) forApproval = undefined;
    if (employeeId) await syncEmployeeProcedureResults(pool, tenantId, employeeId);
    const approvalScope = byMe
      ? await proxyCreatedScope(pool, tenantId, principal.userId, 'absence_requests', 'absence_requests', 4)
      : forApproval === '1'
        ? await this.approvals.listFilter({ pool, tenantId, principal }, 'absence', 'absence_requests', 4)
        : { sql: 'TRUE', params: [] as unknown[] };
    const progress = workflowProgressFilter('absence_requests', 4 + approvalScope.params.length, { assignee, currentStep });
    const range = appliedRangeFilter(
      'absence',
      'absence_requests',
      4 + approvalScope.params.length + progress.params.length,
      applied,
    );
    const filterParams = [tenantId, employeeScopeParam({ employeeId, employeeIds: branchEmployeeIds }), status || null, ...approvalScope.params, ...progress.params, ...range.params];
    // Người duyệt chỉ thấy khoảng chính của đơn nhiều khoảng; duyệt khoảng chính là duyệt cả nhóm.
    const hideFollowers = forApproval === '1' ? 'AND (group_id IS NULL OR group_id = id)' : '';
    const whereSql = `tenant_id = $1
         AND ($2::uuid[] IS NULL OR employee_id = ANY($2::uuid[]))
         AND ($3::text IS NULL OR status = $3)
         ${hideFollowers}
         AND ${approvalScope.sql}
         AND ${progress.sql}
         AND ${range.sql}`;
    const res = await pool.query(
      `SELECT absence_requests.*, ${absenceGroupRangesSql('absence_requests')}
         FROM hrm_schema.absence_requests
       WHERE ${whereSql}
       ORDER BY ${appliedRangeOrder('absence_requests', 'work_date DESC, from_at DESC', applied)}${applied.limit ? ` LIMIT ${applied.limit}` : ''}`,
      filterParams,
    );
    const counted = await appliedRangeMeta(applied, res.rows.length, async () =>
      Number(
        (await pool.query(`SELECT count(*)::int AS n FROM hrm_schema.absence_requests WHERE ${whereSql}`, filterParams)).rows[0]
          ?.n ?? 0,
      ),
    );
    const rows = await attachProcedureLinkInfo(pool, tenantId, 'absence', res.rows.map(mapAbsence));
    return {
      data: byMe ? await attachProxyOwners(pool, tenantId, rows) : rows,
      meta: { ...counted, requestId: req.headers['x-request-id'] as string },
    };
  }

  @RequirePermission('hrm.read')
  @Post('absence-requests/:id/approve')
  async approve(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(req, 'hrm.request.approve', 'absence', id);
    await this.approvals.assertCanDecide({ pool, tenantId, principal }, id, 'absence', 'approve');
    // Duyệt trực tiếp "tất cả phải duyệt" còn người chưa duyệt: chỉ ghi lượt duyệt, đơn vẫn chờ.
    const gate = await recordDirectApprovalFor(this.approvals, { pool, tenantId, principal }, id, 'absence');
    if (gate.partial) return gate.partial;
    const row = await gate.run(() => hrmTransaction(pool, (db) => approveAbsenceGroup(db, tenantId, principal.userId, id)));
    return { data: mapAbsence(row) };
  }

  @RequirePermission('hrm.read')
  @Post('absence-requests/:id/reject')
  async reject(@Req() req: Request, @Param('id') id: string, @Body('reason') reason?: string) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(req, 'hrm.request.approve', 'absence', id);
    await this.approvals.assertCanDecide({ pool, tenantId, principal }, id, 'absence', 'reject');
    const note = rejectionNote(reason);
    const res = await hrmTransaction(pool, async (db) => {
      const result = await db.query(
        `UPDATE hrm_schema.absence_requests
            SET status='REJECTED', approved_by=$3, rejection_reason=$4, updated_at=now()
          WHERE tenant_id=$1 AND id=$2 AND status='PENDING' RETURNING *`,
        [tenantId, id, principal.userId, note],
      );
      // Đơn nhiều khoảng: từ chối khoảng chính thì các khoảng còn chờ cùng nhóm cũng bị từ chối.
      if (result.rowCount) await cascadeAbsenceGroupStatus(db, tenantId, principal.userId, id, 'REJECTED', note);
      return result;
    });
    if (res.rows.length === 0)
      await throwWhyNotRejectable(pool, 'absence_requests', tenantId, id, ABSENCE_NOT_FOUND);
    return { data: mapAbsence(res.rows[0]), meta: { requestId: req.headers['x-request-id'] as string } };
  }

  @RequirePermission('hrm.read')
  @Post('absence-requests/:id/cancel')
  async cancel(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.request.approve');
    await this.approvals.assertCanDecide({ pool, tenantId, principal }, id, 'absence', 'cancel');
    const res = await hrmTransaction(pool, async (db) => {
      const result = await db.query(
        `UPDATE hrm_schema.absence_requests SET status='CANCELLED', updated_at=now()
          WHERE tenant_id=$1 AND id=$2 AND status='PENDING' RETURNING *`,
        [tenantId, id],
      );
      // Đơn nhiều khoảng: hủy khoảng chính thì các khoảng còn chờ cùng nhóm cũng bị hủy.
      if (result.rowCount) await cascadeAbsenceGroupStatus(db, tenantId, principal.userId, id, 'CANCELLED');
      return result;
    });
    if (res.rows.length === 0)
      throw new BadRequestException({
        code: 'HRM_ABSENCE_CANNOT_CANCEL',
        message: 'Không tìm thấy đơn vắng mặt hoặc đơn không còn chờ duyệt',
      });
    return { data: mapAbsence(res.rows[0]), meta: { requestId: req.headers['x-request-id'] as string } };
  }

  @RequirePermission('hrm.read')
  @Get('absence-requests/:id')
  async get(@Req() req: Request, @Param('id') id: string) {
    const context = await this.ctx.scoped(req, 'hrm.request.read', undefined, approverPermissions('absence'), 'hrm.request');
    const { pool, tenantId, principal, employeeId } = context;
    // Chỉ người có quyền xem đơn toàn tenant đọc mọi đơn; người duyệt chỉ đọc đơn trong phạm vi được giao; còn lại chỉ đơn của chính mình.
    const scope = this.ctx.has(context, 'hrm.request.read')
      ? { sql: 'TRUE', params: [] as unknown[] }
      : employeeId
        ? { sql: 'employee_id = $3', params: [employeeId] as unknown[] }
        : await this.approvals.listFilter({ pool, tenantId, principal }, 'absence', 'absence_requests', 3);
    const res = await pool.query(
      `SELECT absence_requests.*, ${absenceGroupRangesSql('absence_requests')}
         FROM hrm_schema.absence_requests WHERE tenant_id=$1 AND id=$2 AND ${scope.sql}`,
      [tenantId, id, ...scope.params],
    );
    if (!res.rows[0]) throw new NotFoundException(ABSENCE_NOT_FOUND);
    return { data: mapAbsence(res.rows[0]) };
  }
}
