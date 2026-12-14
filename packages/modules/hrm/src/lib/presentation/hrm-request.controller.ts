import { recordDirectApprovalFor } from '../infrastructure/hrm-direct-approval.js';
import { resolveTripWindow } from '../infrastructure/hrm-trip-window.js';
import type { PoolClient } from 'pg';
import { attachProcedureLinkInfo } from '../infrastructure/hrm-procedure-link-info.js';
import {
  attachRequestProjectLinks,
  findRequestProjectLink,
  readRequestProject,
} from '../infrastructure/hrm-request-project-links.js';
import { HrmApprovalPolicyService, approverPermissions } from '../infrastructure/hrm-approval-policy.js';
import { workflowProgressFilter } from '../infrastructure/hrm-workflow-filter.js';
import {
  appliedRangeFilter,
  appliedRangeMeta,
  appliedRangeOrder,
  parseAppliedRange,
  type AppliedRangeQuery,
} from '../infrastructure/hrm-applied-range.js';
import { syncEmployeeProcedureResults } from '../infrastructure/hrm-procedure-sync.js';
import { saveRequestTransport } from '../infrastructure/hrm-fleet.js';
import { assertNoRequestOverlap, employeeShiftWindowOf } from '../infrastructure/hrm-request-overlap.js';
import {
  resolveDraftSubmission,
  type DraftSubmission,
} from '../infrastructure/hrm-request-drafts.js';
import { approveBusinessTrip } from '../infrastructure/hrm-request-transition.js';
import {
  normalizeHrmRequestKind,
  prepareHrmProcedureLink,
} from '../infrastructure/hrm-procedure-links.js';
import { notifyApproversOfDirectRequest } from '../infrastructure/hrm-approval-notification.js';
import {
  descriptionColumn,
  requestReasonCode,
  requestReasonView,
  resolveReasonInput,
} from '../infrastructure/hrm-request-reason-input.js';
import type { ApplyHrmWorkflowActionPayload } from '@enterprise-platform/contracts-hrm';
import {
  submitHrmRequest,
} from '../infrastructure/hrm-submission.js';
import type {
  CreateBusinessTripRequestPayload,
  CreateOtRequestPayload,
  CreateShiftChangeRequestPayload,
  HrmBusinessTripRequest,
  HrmOtRequest,
  HrmShiftChangeRequest,
} from '@enterprise-platform/contracts-hrm';
import {
  BadRequestException,
  ConflictException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import { HrmMissingSchemaInterceptor } from '../infrastructure/hrm-missing-schema.interceptor.js';
import type { Request } from 'express';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { throwWhyNotRejectable } from '../infrastructure/hrm-request-reject.js';
import { workReferences } from '../infrastructure/hrm-work-references.js';
import {
  createOvertimeGroup,
  approveOvertimeGroup,
  cascadeOvertimeGroupStatus,
  parseOtGroupRanges,
} from '../infrastructure/hrm-overtime.js';
import { approveShiftChange } from '../infrastructure/hrm-shift-change.js';
import {
  assertOpenRange,
  lockEmployee,
  isoDate,
} from '../infrastructure/hrm-time.js';
import {
  requireDate,
  requireText,
  requireUuid,
  rejectionNote,
} from '../infrastructure/hrm-validation.js';
import { markOnBehalf, onBehalfView } from '../infrastructure/hrm-request-proxy.js';
import { attachProxyOwners, isCreatedOnBehalfBy, proxyCreatedScope } from '../infrastructure/hrm-request-proxy-list.js';
import { nextDayRestOf, otGroupRangesView, withOtMinutes } from '../infrastructure/hrm-ot-view.js';
import { businessTripDetails } from '../infrastructure/hrm-trip-details.js';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { employeeScopeParam } from '../infrastructure/hrm-employee-scope.js';
import { HrmProcedureBridgeService } from '../infrastructure/hrm-procedure-bridge.service.js';
import { readReplacement } from '../infrastructure/hrm-request-edit.js';

@UseInterceptors(HrmMissingSchemaInterceptor)
@Controller('v1')
export class HrmRequestController {
  constructor(
    private readonly ctx: HrmContextService,
    private readonly bridge: HrmProcedureBridgeService,
    private readonly approvals: HrmApprovalPolicyService = new HrmApprovalPolicyService(),
  ) {}

  // --------------------------------------------------------------------------
  // Overtime (OT) Requests (P2_S3_HRM_API.md § 16)
  // --------------------------------------------------------------------------

  @Get('procedure-definitions/binding')
  async getBindingDefinition(
    @Req() req: Request,
    @Query('kind') kind: string,
    @Query('subTypeCode') subTypeCode?: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.read');
    if (!kind) {
      throw new BadRequestException('Query parameter "kind" is required');
    }
    const def = await this.bridge.getBindingDefinitionWithAttributes(
      pool,
      tenantId,
      kind as any,
      subTypeCode?.trim() || undefined,
    );
    return { data: def };
  }

  @Post('ot-requests')
  async createOtRequest(
    @Req() req: Request,
    @Body()
    body: CreateOtRequestPayload &
      DraftSubmission & { attributes?: Record<string, unknown> },
  ) {
    const { pool, tenantId, employeeId, principal, onBehalf } =
      await this.ctx.getProxyRequestContext(
        req,
        body.employeeId,
        'ot',
        (body as { onBehalfReason?: unknown }).onBehalfReason,
      );
    await syncEmployeeProcedureResults(pool, tenantId, employeeId);
    const submission = await resolveDraftSubmission(
      pool,
      tenantId,
      employeeId,
      'ot',
      body,
    );
    body = submission.body;
    const { row, link } = await submitHrmRequest(
      pool,
      this.bridge,
      {
        tenantId,
        kind: 'ot',
        draft: submission.draft,
        replaces: readReplacement(body),
        employeeId,
        initiatedBy: principal.userId,
        title: 'Đơn làm thêm giờ',
        attributes: body.attributes,
      },
      async (db) => {
        // Lý do chọn từ danh mục (có lương / không lương); mô tả là văn bản tự do tách riêng.
        const { reason, description } = await resolveReasonInput(
          db,
          tenantId,
          'OVERTIME',
          body,
        );
        // Đơn nhiều khoảng: mọi khoảng tạo trong giao dịch này; một khoảng không hợp lệ thì không khoảng nào được gửi.
        const extra = parseOtGroupRanges((body as { extraRanges?: unknown }).extraRanges);
        return createOvertimeGroup(
          db,
          tenantId,
          principal.userId,
          { ...body, employeeId },
          {
            reasonId: reason.id,
            reasonName: reason.name,
            paid: reason.paid,
            description,
            rateMultiplier: reason.rateMultiplier,
          },
          extra,
          {
            requestTypeLabel: 'Đơn làm thêm giờ',
            afterCreate: onBehalf
              ? (created) =>
                  markOnBehalf(db, created, {
                    tenantId,
                    table: 'ot_requests',
                    kind: 'ot',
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
        ...this.mapOt(row),
        procedureSyncStatus: link?.syncStatus ?? null,

        currentStepName: link?.currentStepName ?? null,

        currentAssigneeName: link?.currentAssigneeName ?? null,

        procedureWarnings: link?.warnings ?? [],

        procedureError: link?.lastError ?? null,
        procedureLinkId: link?.id ?? null,
      },
    };
  }

  @Get('ot-requests')
  async listOtRequests(
    @Req() req: Request,
    @Query('employee_id') employeeId?: string,
    @Query('from') fromDate?: string,
    @Query('to') toDate?: string,
    @Query('status') status?: string,
    @Query('forApproval') forApproval?: string,
    @Query('assignee') assignee?: string,
    @Query('currentStep') currentStep?: string,
    @Query('createdOnBehalfByMe') createdOnBehalfByMe?: string,
    @Query() appliedQuery: AppliedRangeQuery = {},
  ) {
    const applied = parseAppliedRange(appliedQuery);
    // "Tôi tạo hộ": chỉ các đơn do chính người gọi tạo hộ người khác (Đơn từ của tôi của người làm hộ), không xét phạm vi khác.
    const byMe = createdOnBehalfByMe === '1';
    const {
      pool,
      tenantId,
      principal,
      employeeId: visibleEmployeeId,
      employeeIds: branchEmployeeIds,
    } = byMe
      ? { ...(await this.ctx.getContext(req, 'hrm.read')), employeeId: undefined, employeeIds: undefined }
      : await this.ctx.scoped(
          req,
          'hrm.request.read',
          employeeId,
          forApproval === '1' ? approverPermissions('ot') : [],
          'hrm.request',
        );
    employeeId = visibleEmployeeId;
    if (byMe) forApproval = undefined;
    if (employeeId) await syncEmployeeProcedureResults(pool, tenantId, employeeId);
    const approvalScope = byMe
      ? await proxyCreatedScope(pool, tenantId, principal.userId, 'ot_requests', 'ot_requests', 6)
      : forApproval === '1'
        ? await this.approvals.listFilter(
            { pool, tenantId, principal },
            'ot',
            'ot_requests',
            6,
          )
        : { sql: 'TRUE', params: [] as unknown[] };
    const listed = <T extends { employeeId: string }>(rows: T[]) =>
      byMe ? attachProxyOwners(pool, tenantId, rows) : rows;
    const progress = workflowProgressFilter(
      'ot_requests',
      6 + approvalScope.params.length,
      { assignee, currentStep },
    );
    // Người duyệt chỉ thấy khoảng chính của đơn nhiều khoảng; duyệt khoảng chính là duyệt cả nhóm.
    const hideFollowers = forApproval === '1' ? 'AND (group_id IS NULL OR group_id = id)' : '';
    const range = appliedRangeFilter('ot', 'ot_requests', 6 + approvalScope.params.length + progress.params.length, applied);
    const filterParams = [
      tenantId,
      employeeScopeParam({ employeeId, employeeIds: branchEmployeeIds }),
      fromDate || null,
      toDate || null,
      status || null,
      ...approvalScope.params,
      ...progress.params,
      ...range.params,
    ];
    const whereSql = `tenant_id = $1
         AND ($2::uuid[] IS NULL OR employee_id = ANY($2::uuid[]))
         AND ($3::date IS NULL OR work_date >= $3)
         AND ($4::date IS NULL OR work_date <= $4)
         AND ($5::text IS NULL OR status = $5)
         ${hideFollowers}
         AND ${approvalScope.sql}
         AND ${progress.sql}
         AND ${range.sql}`;
    const res = await pool.query(
      `SELECT ot_requests.*,
              CASE WHEN group_id = id THEN (
                SELECT json_agg(json_build_object('id', g.id, 'workDate', g.work_date, 'startTime', g.start_time, 'endTime', g.end_time,
                                                  'fromAt', g.from_at, 'toAt', g.to_at, 'plannedMinutes', g.planned_minutes,
                                                  'nextDayRest', to_jsonb(g)->>'next_day_rest', 'status', g.status)
                                ORDER BY g.work_date, g.start_time, g.id)
                  FROM hrm_schema.ot_requests g WHERE g.tenant_id = ot_requests.tenant_id AND g.group_id = ot_requests.id) END AS group_ranges
       FROM hrm_schema.ot_requests
       WHERE ${whereSql}
       ORDER BY ${appliedRangeOrder('ot_requests', 'work_date DESC', applied)}${applied.limit ? ` LIMIT ${applied.limit}` : ''}`,
      filterParams,
    );
    const counted = await appliedRangeMeta(applied, res.rows.length, async () =>
      Number((await pool.query(`SELECT count(*)::int AS n FROM hrm_schema.ot_requests WHERE ${whereSql}`, filterParams)).rows[0]?.n ?? 0),
    );
    return {
      data: await listed(
        await attachProcedureLinkInfo(
          pool,
          tenantId,
          'ot',
          res.rows.map((row) => withOtMinutes(this.mapOt(row))),
        ),
      ),
      meta: {
        ...counted,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  @Post('ot-requests/:id/approve')
  async approveOtRequest(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(
      req,
      'hrm.request.approve',
      'ot',
      id,
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'ot',
      'approve',
    );
    // Duyệt trực tiếp "tất cả phải duyệt" còn người chưa duyệt: chỉ ghi lượt duyệt, đơn vẫn chờ.
    const gate = await recordDirectApprovalFor(this.approvals, { pool, tenantId, principal }, id, 'ot');
    if (gate.partial) return gate.partial;
    const row = await gate.run(() =>
      hrmTransaction(pool, (db) => approveOvertimeGroup(db, tenantId, principal.userId, id)),
    );
    const res = { rows: [row] };
    return {
      data: this.mapOt(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('ot-requests/:id/reject')
  async rejectOtRequest(
    @Req() req: Request,
    @Param('id') id: string,
    @Body('reason') reason: string,
  ) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(
      req,
      'hrm.request.approve',
      'ot',
      id,
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'ot',
      'reject',
    );
    const note = rejectionNote(reason);
    const res = await hrmTransaction(pool, async (db) => {
      const result = await db.query(
        `UPDATE hrm_schema.ot_requests SET
        status = 'REJECTED', approved_by = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2 AND status IN ('PENDING','PEER_CONFIRMED') RETURNING *`,
        [tenantId, id, principal.userId],
      );
      if (result.rowCount) {
        await db.query(
          `INSERT INTO hrm_schema.audit_log(tenant_id,actor_id,action,entity_type,entity_id,detail) VALUES($1,$2,'REQUEST_REJECT','OT',$3,$4)`,
          [tenantId, principal.userId, id, JSON.stringify({ reason: note })],
        );
        await cascadeOvertimeGroupStatus(db, tenantId, principal.userId, id, 'REJECTED');
      }
      return result;
    });
    if (res.rows.length === 0)
      await throwWhyNotRejectable(pool, 'ot_requests', tenantId, id, {
        code: 'HRM_OT_NOT_FOUND',
        message: 'Không tìm thấy đơn OT',
      });
    return {
      data: this.mapOt(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  // --------------------------------------------------------------------------
  // Business Trip Requests (P2_S3_HRM_API.md § 17)
  // --------------------------------------------------------------------------

  @Get('work-references')
  async workItems(@Req() req: Request) {
    const { tenantId } = await this.ctx.getContext(req, 'hrm.self.request');
    return { data: await workReferences(req, tenantId) };
  }

  @Post('business-trip-requests')
  async createBusinessTripRequest(
    @Req() req: Request,
    @Body()
    body: CreateBusinessTripRequestPayload &
      DraftSubmission & {
        attributes?: Record<string, unknown>;
      },
  ) {
    const { pool, tenantId, employeeId, principal, onBehalf } =
      await this.ctx.getProxyRequestContext(
        req,
        body.employeeId,
        'business_trip',
        (body as { onBehalfReason?: unknown }).onBehalfReason,
      );
    await syncEmployeeProcedureResults(pool, tenantId, employeeId);
    const submission = await resolveDraftSubmission(
      pool,
      tenantId,
      employeeId,
      'business_trip',
      body,
    );
    body = submission.body;
    // Thời gian công tác: "từ ngày giờ đến ngày giờ"; server tính số ngày công tác theo ca (cả ca hoặc nửa ca mỗi ngày,
    // ngày nghỉ và ngày lễ không tính) và chặn khoảng sai khung ca; hoặc cách cũ (ngày và số ngày do client gửi).
    // Cùng cách tính với sửa / gửi lại đơn (hrm-trip-window.ts).
    const { tripAt, tripFrom, tripTo, tripDays } = await resolveTripWindow(
      pool as unknown as PoolClient,
      tenantId,
      employeeId,
      body,
    );
    requireText(body.destination, 'destination', 255);
    let reference: Record<string, unknown> = {};
    // HRM không đọc bảng của Workspace: dự án được Workspace tự kiểm khi nhận
    // đơn (người gửi có tham gia, dự án còn mở) và báo lại qua sự kiện.
    const project = readRequestProject(body);
    const projectName = project?.name ?? null;
    if (body.workItemId) {
      const items = await workReferences(req, tenantId),
        item = items.find((i) => i.id === body.workItemId);
      if (!item || ['cancelled', 'rejected'].includes(item.status))
        throw new BadRequestException('Đầu việc không còn hợp lệ');
      if (
        body.subtaskId &&
        !item.subtasks?.some((s) => s.id === body.subtaskId)
      )
        throw new BadRequestException(
          'Đầu việc con không thuộc hồ sơ liên kết',
        );
      reference = {
        module: 'procedure',
        id: item.id,
        code: item.code,
        title: item.title,
        subtaskId: body.subtaskId || null,
      };
    } else if (body.subtaskId)
      throw new BadRequestException('Cần hồ sơ cha khi chọn đầu việc con');
    const { row, link } = await submitHrmRequest(
      pool,
      this.bridge,
      {
        tenantId,
        kind: 'business_trip',
        draft: submission.draft,
        replaces: readReplacement(body),
        employeeId,
        initiatedBy: principal.userId,
        title: 'Đơn công tác',
        attributes: body.attributes,
        // Ngày đã tính ở trên (`tripFrom`/`tripTo`), không phải `body.fromDate/toDate`: đơn gửi theo "từ ngày giờ đến
        // ngày giờ" không có hai trường này, và thiếu ngày thì Workspace không dựng được lịch công tác của dự án,
        // cũng không kéo được các đơn nghỉ/OT trùng thời gian vào dự án.
        project: project
          ? {
              ...project,
              fromDate: tripFrom,
              toDate: tripTo,
              // Chi tiết để Workspace hiện đầy đủ đơn công tác trong lịch dự án (không đọc bảng của HRM).
              details: (tripRow) => businessTripDetails(tripRow, body.attributes),
            }
          : undefined,
      },
      async (db) => {
        await lockEmployee(db, tenantId, employeeId);
        // Lý do chọn từ danh mục; mô tả là văn bản tự do tách riêng (lưu ở cột `reason`).
        const { reason, description } = await resolveReasonInput(
          db,
          tenantId,
          'BUSINESS_TRIP',
          body,
        );
      await assertOpenRange(db, tenantId, tripFrom, tripTo);
        await assertNoRequestOverlap(db, tenantId, employeeId, {
          kind: 'business_trip',
          fromDate: tripFrom,
          toDate: tripTo,
          fromAt: tripAt?.fromAt ?? null,
          toAt: tripAt?.toAt ?? null,
        }, { shiftOf: employeeShiftWindowOf(db, tenantId, employeeId) });
        if (body.perDiemPolicyId) {
          const policy = await db.query(
            `SELECT id FROM hrm_schema.policies WHERE tenant_id=$1 AND id=$2`,
            [tenantId, body.perDiemPolicyId],
          );
          if (!policy.rowCount)
            throw new BadRequestException(
              'Chính sách công tác không thuộc tenant',
            );
        }
        const params = [
          tenantId,
          employeeId,
          body.businessTripType || 'DOMESTIC',
          body.destination,
          tripFrom,
          tripTo,
          tripDays,
          body.allowOt ?? false,
          body.perDiemPolicyId || null,
          descriptionColumn(description),
          body.workItemId || null,
          body.subtaskId || null,
          JSON.stringify(reference),
          project?.id ?? null,
          projectName,
          reason.id,
          reason.name,
        ];
        // Cột from_at/to_at (migration 0047) chỉ ghi khi đơn gửi theo từ ngày giờ đến ngày giờ.
        const inserted = tripAt
          ? await db.query(
              `INSERT INTO hrm_schema.business_trip_requests (
        tenant_id, employee_id, business_trip_type, destination, from_date, to_date,
        days_count, allow_ot, per_diem_policy_id, reason, status, work_item_id, subtask_id, work_reference,project_id,project_name,
        reason_id, reason_name, from_at, to_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'PENDING', $11, $12, $13,$14,$15,$16,$17,$18,$19)
      RETURNING *`,
              [...params, tripAt.fromAt, tripAt.toAt],
            )
          : await db.query(
              `INSERT INTO hrm_schema.business_trip_requests (
        tenant_id, employee_id, business_trip_type, destination, from_date, to_date,
        days_count, allow_ot, per_diem_policy_id, reason, status, work_item_id, subtask_id, work_reference,project_id,project_name,
        reason_id, reason_name
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'PENDING', $11, $12, $13,$14,$15,$16,$17)
      RETURNING *`,
              params,
            );
        const tripRow = inserted.rows[0];
        const transport = await saveRequestTransport(
          db,
          tenantId,
          {
            table: 'business_trip_requests',
            sourceType: 'BUSINESS_TRIP',
            requestId: String(tripRow.id),
            requesterEmployeeId: employeeId,
            sourceLabel: `Đơn công tác: ${body.destination}`,
            destination: body.destination,
            purpose: description,
            defaultRange: tripAt
              ? { startAt: tripAt.fromAt, endAt: tripAt.toAt }
              : null,
          },
          body.transport,
        );
        const created = { ...tripRow, ...transport };
        return onBehalf
          ? markOnBehalf(db, created, {
              tenantId,
              table: 'business_trip_requests',
              kind: 'business_trip',
              employeeId,
              actorUserId: principal.userId,
              reason: onBehalf.reason,
            })
          : created;
      },
    );

    const projectLink = await findRequestProjectLink(
      pool,
      tenantId,
      'business_trip',
      String(row.id),
    );
    return {
      data: {
        ...this.mapTrip(row),
        projectLink,
        procedureSyncStatus: link?.syncStatus ?? null,

        currentStepName: link?.currentStepName ?? null,

        currentAssigneeName: link?.currentAssigneeName ?? null,

        procedureWarnings: link?.warnings ?? [],

        procedureError: link?.lastError ?? null,
        procedureLinkId: link?.id ?? null,
      },
    };
  }

  @Get('business-trip-requests')
  async listBusinessTripRequests(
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
    // "Tôi tạo hộ": chỉ các đơn do chính người gọi tạo hộ người khác (Đơn từ của tôi của người làm hộ), không xét phạm vi khác.
    const byMe = createdOnBehalfByMe === '1';
    const {
      pool,
      tenantId,
      principal,
      employeeId: visibleEmployeeId,
      employeeIds: branchEmployeeIds,
    } = byMe
      ? { ...(await this.ctx.getContext(req, 'hrm.read')), employeeId: undefined, employeeIds: undefined }
      : await this.ctx.scoped(
          req,
          'hrm.request.read',
          employeeId,
          forApproval === '1' ? approverPermissions('business_trip') : [],
          'hrm.request',
        );
    employeeId = visibleEmployeeId;
    if (byMe) forApproval = undefined;
    if (employeeId) await syncEmployeeProcedureResults(pool, tenantId, employeeId);
    const approvalScope = byMe
      ? await proxyCreatedScope(pool, tenantId, principal.userId, 'business_trip_requests', 'business_trip_requests', 4)
      : forApproval === '1'
        ? await this.approvals.listFilter(
            { pool, tenantId, principal },
            'business_trip',
            'business_trip_requests',
            4,
          )
        : { sql: 'TRUE', params: [] as unknown[] };
    const listed = <T extends { employeeId: string }>(rows: T[]) =>
      byMe ? attachProxyOwners(pool, tenantId, rows) : rows;
    const progress = workflowProgressFilter(
      'business_trip_requests',
      4 + approvalScope.params.length,
      { assignee, currentStep },
    );
    const range = appliedRangeFilter('business_trip', 'business_trip_requests', 4 + approvalScope.params.length + progress.params.length, applied);
    const filterParams = [
      tenantId,
      employeeScopeParam({ employeeId, employeeIds: branchEmployeeIds }),
      status || null,
      ...approvalScope.params,
      ...progress.params,
      ...range.params,
    ];
    const whereSql = `tenant_id = $1
         AND ($2::uuid[] IS NULL OR employee_id = ANY($2::uuid[]))
         AND ($3::text IS NULL OR status = $3)
         AND ${approvalScope.sql}
         AND ${progress.sql}
         AND ${range.sql}`;
    const res = await pool.query(
      `SELECT * FROM hrm_schema.business_trip_requests
       WHERE ${whereSql}
       ORDER BY ${appliedRangeOrder('business_trip_requests', 'from_date DESC', applied)}${applied.limit ? ` LIMIT ${applied.limit}` : ''}`,
      filterParams,
    );
    const counted = await appliedRangeMeta(applied, res.rows.length, async () =>
      Number((await pool.query(`SELECT count(*)::int AS n FROM hrm_schema.business_trip_requests WHERE ${whereSql}`, filterParams)).rows[0]?.n ?? 0),
    );
    return {
      data: await listed(
        await attachRequestProjectLinks(
          pool,
          tenantId,
          'business_trip',
          await attachProcedureLinkInfo(
            pool,
            tenantId,
            'business_trip',
            res.rows.map(this.mapTrip),
          ),
        ),
      ),
      meta: {
        ...counted,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  @Post('business-trip-requests/:id/approve')
  async approveBusinessTrip(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(
      req,
      'hrm.request.approve',
      'business_trip',
      id,
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'business_trip',
      'approve',
    );
    // Duyệt trực tiếp "tất cả phải duyệt" còn người chưa duyệt: chỉ ghi lượt duyệt, đơn vẫn chờ.
    const gate = await recordDirectApprovalFor(this.approvals, { pool, tenantId, principal }, id, 'business_trip');
    if (gate.partial) return gate.partial;
    const res = await gate.run(() =>
      hrmTransaction(pool, (db) => approveBusinessTrip(db, tenantId, principal.userId, id)),
    );
    return {
      data: this.mapTrip(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('business-trip-requests/:id/reject')
  async rejectBusinessTrip(
    @Req() req: Request,
    @Param('id') id: string,
    @Body('reason') reason?: string,
  ) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(
      req,
      'hrm.request.approve',
      'business_trip',
      id,
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'business_trip',
      'reject',
    );
    const note = rejectionNote(reason);
    const res = await hrmTransaction(pool, async (db) => {
      const found = await db.query(
        `SELECT * FROM hrm_schema.business_trip_requests WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
        [tenantId, id],
      );
      const trip = found.rows[0];
      if (!trip) throw new NotFoundException('Không tìm thấy đơn công tác');
      if (trip.status === 'REJECTED') return found;
      if (trip.status !== 'PENDING')
        throw new BadRequestException('Trạng thái đơn không cho phép thao tác');
      await lockEmployee(db, tenantId, trip.employee_id);
      await assertOpenRange(db, tenantId, isoDate(trip.from_date), isoDate(trip.to_date));
      const rejected = await db.query(
        `UPDATE hrm_schema.business_trip_requests SET status='REJECTED',approved_by=$3,approved_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [tenantId, id, principal.userId],
      );
      await db.query(
        `INSERT INTO hrm_schema.audit_log(tenant_id,actor_id,action,entity_type,entity_id,detail) VALUES($1,$2,'REQUEST_REJECT','BUSINESS_TRIP',$3,$4)`,
        [tenantId, principal.userId, id, JSON.stringify({ reason: note })],
      );
      return rejected;
    });
    return {
      data: this.mapTrip(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('business-trip-requests/:id/cancel')
  async cancelBusinessTrip(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(
      req,
      'hrm.request.approve',
      'business_trip',
      id,
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'business_trip',
      'cancel',
    );
    const res = await hrmTransaction(pool, async (db) => {
      const found = await db.query(
        `SELECT * FROM hrm_schema.business_trip_requests WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
        [tenantId, id],
      );
      const trip = found.rows[0];
      if (!trip) throw new NotFoundException('Không tìm thấy đơn công tác');
      if (trip.status === 'CANCELLED') return found;
      if (trip.status === 'APPROVED')
        throw new ConflictException(
          'Đơn đã duyệt: người duyệt dùng Hủy phê duyệt tại hộp xử lý đơn (đơn về chờ duyệt, giữ lý do và lịch sử phê duyệt).',
        );
      if (!['PENDING', 'APPROVED'].includes(trip.status))
        throw new BadRequestException('Trạng thái đơn không cho phép thao tác');
      await lockEmployee(db, tenantId, trip.employee_id);
      await assertOpenRange(db, tenantId, isoDate(trip.from_date), isoDate(trip.to_date));
      return db.query(
        `UPDATE hrm_schema.business_trip_requests SET status='CANCELLED',approved_by=$3,approved_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [tenantId, id, principal.userId],
      );
    });
    return {
      data: this.mapTrip(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  // --------------------------------------------------------------------------
  // Shift Change Requests (P2_S3_HRM_API.md § 18)
  // --------------------------------------------------------------------------

  @Post('shift-change-requests')
  async createShiftChangeRequest(
    @Req() req: Request,
    @Body()
    body: CreateShiftChangeRequestPayload &
      DraftSubmission & {
        attributes?: Record<string, unknown>;
      },
  ) {
    const { pool, tenantId, employeeId, principal } =
      await this.ctx.getRequestContext(req, body.employeeId);
    const submission = await resolveDraftSubmission(
      pool,
      tenantId,
      employeeId,
      'shift_change',
      body,
    );
    body = submission.body;
    requireDate(body.fromDate, 'fromDate');
    requireDate(body.toDate, 'toDate');
    if (
      body.changeType !== undefined &&
      body.changeType !== null &&
      !['SWAP', 'CHANGE_SHIFT'].includes(body.changeType)
    )
      throw new BadRequestException(
        'Loại đổi ca không hợp lệ (SWAP hoặc CHANGE_SHIFT)',
      );
    if (
      body.toDate < body.fromDate ||
      Date.parse(body.toDate) - Date.parse(body.fromDate) > 62 * 86400000
    )
      throw new BadRequestException('Khoảng đổi ca không hợp lệ');
    const { row, link } = await submitHrmRequest(
      pool,
      this.bridge,
      {
        tenantId,
        kind: 'shift_change',
        draft: submission.draft,
        replaces: readReplacement(body),
        employeeId,
        initiatedBy: principal.userId,
        title: 'Đơn đổi ca',
        attributes: body.attributes,
      },
      async (db) => {
        requireUuid(employeeId, 'employeeId');
        // Lý do chọn từ danh mục; mô tả là văn bản tự do tách riêng (lưu ở cột `reason`).
        const { reason, description } = await resolveReasonInput(
          db,
          tenantId,
          'SHIFT_CHANGE',
          body,
        );
        requireUuid(body.currentShiftId, 'currentShiftId');
        requireUuid(body.requestedShiftId, 'requestedShiftId');
        const employees = [
          employeeId,
          ...(body.swapWithEmployeeId
            ? [requireUuid(body.swapWithEmployeeId, 'swapWithEmployeeId')]
            : []),
        ].sort();
        if (
          new Set(employees).size !== employees.length ||
          body.currentShiftId === body.requestedShiftId
        )
          throw new BadRequestException('Nhân viên hoặc ca đổi trùng nhau');
        if ((body.changeType || 'SWAP') === 'SWAP' && !body.swapWithEmployeeId)
          throw new BadRequestException('Cần chọn người đổi cùng');
        for (const employee of employees)
          await lockEmployee(db, tenantId, employee);
        await assertOpenRange(db, tenantId, body.fromDate, body.toDate);
        const shifts = await db.query(
          `SELECT id FROM hrm_schema.shift_definitions WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND status='ACTIVE' FOR SHARE`,
          [tenantId, [body.currentShiftId, body.requestedShiftId]],
        );
        if (shifts.rowCount !== 2)
          throw new BadRequestException('Ca không hoạt động trong tenant');
        const inserted = await db.query(
          `INSERT INTO hrm_schema.shift_change_requests (
        tenant_id, employee_id, change_type, current_shift_id, requested_shift_id,
        from_date, to_date, swap_with_employee_id, reason, status,submitted_by,submitted_attributes,
        reason_id, reason_name
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING',$10,$11,$12,$13)
      RETURNING *`,
          [
            tenantId,
            employeeId,
            body.changeType || 'SWAP',
            body.currentShiftId,
            body.requestedShiftId,
            body.fromDate,
            body.toDate,
            body.swapWithEmployeeId || null,
            descriptionColumn(description),
            principal.userId,
            JSON.stringify(body.attributes ?? {}),
            reason.id,
            reason.name,
          ],
        );
        return inserted.rows[0];
      },
    );
    return {
      data: {
        ...this.mapShiftChange(row),
        procedureSyncStatus: link?.syncStatus ?? null,

        currentStepName: link?.currentStepName ?? null,

        currentAssigneeName: link?.currentAssigneeName ?? null,

        procedureWarnings: link?.warnings ?? [],

        procedureError: link?.lastError ?? null,
        procedureLinkId: link?.id ?? null,
      },
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('shift-change-requests/:id/peer-confirm')
  async peerConfirmShiftChange(
    @Req() req: Request,
    @Param('id') id: string,
    @Body('confirmed') confirmed: boolean,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.request',
    );
    const employee = await this.ctx.resolveEmployee(
      pool,
      tenantId,
      principal.userId,
    );
    if (typeof confirmed !== 'boolean')
      throw new BadRequestException('Cần xác nhận đồng ý hoặc từ chối');
    requireUuid(id, 'Đơn đổi ca');
    const result = await hrmTransaction(pool, async (db) => {
      const prior = (
        await db.query(
          'SELECT * FROM hrm_schema.shift_change_requests WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
          [tenantId, id],
        )
      ).rows[0];
      if (
        !prior ||
        prior.status !== 'PENDING' ||
        prior.swap_with_employee_id !== employee.employeeId
      )
        throw new BadRequestException('Đơn không còn chờ bạn xác nhận');
      const row = (
        await db.query(
          `UPDATE hrm_schema.shift_change_requests SET swap_peer_confirmed=$3,status=CASE WHEN $3 THEN 'PEER_CONFIRMED' ELSE 'REJECTED' END,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
          [tenantId, id, confirmed],
        )
      ).rows[0];
      if (!confirmed) return { row, link: null };
      if (!row.submitted_by)
        throw new BadRequestException(
          'Đơn cũ thiếu thông tin người gửi; cần HR đối soát',
        );
      const link = await prepareHrmProcedureLink(db, {
        tenantId,
        kind: 'shift_change',
        requestId: id,
        revision: Number(row.revision ?? 1),
        employeeId: row.employee_id,
        initiatedBy: row.submitted_by,
        title: 'Đơn đổi ca',
        // Cách duyệt chọn theo MÃ LÝ DO của đơn (giống lúc gửi đơn trong submitHrmRequest).
        subTypeCode: await requestReasonCode(db, tenantId, row.reason_id),
        attributes: row.submitted_attributes ?? {},
        fieldRow: row,
      });
      if (!link)
        await notifyApproversOfDirectRequest(db, {
          tenantId,
          requestId: id,
          requestKind: 'shift_change',
          employeeId: row.employee_id,
          actorUserId: row.submitted_by,
        });
      return { row, link };
    });
    const link = result.link
      ? await this.bridge.startOrResume(pool, result.link.id, tenantId)
      : null;
    return {
      data: {
        ...this.mapShiftChange(result.row),
        procedureInstanceId: link?.instanceId ?? null,
        procedureSyncStatus: link?.syncStatus ?? null,

        currentStepName: link?.currentStepName ?? null,

        currentAssigneeName: link?.currentAssigneeName ?? null,

        procedureWarnings: link?.warnings ?? [],

        procedureError: link?.lastError ?? null,
        procedureLinkId: link?.id ?? null,
      },
    };
  }

  @Get('shift-change-requests')
  async listShiftChanges(
    @Req() req: Request,
    @Query('employee_id') employeeId?: string,
    @Query('forApproval') forApproval?: string,
    @Query('assignee') assignee?: string,
    @Query('currentStep') currentStep?: string,
  ) {
    const {
      pool,
      tenantId,
      principal,
      employeeId: visibleEmployeeId,
    } = await this.ctx.scoped(
      req,
      'hrm.request.read',
      employeeId,
      forApproval === '1' ? approverPermissions('shift_change') : [],
    );
    employeeId = visibleEmployeeId;
    const approvalScope =
      forApproval === '1'
        ? await this.approvals.listFilter(
            { pool, tenantId, principal },
            'shift_change',
            'shift_change_requests',
            3,
          )
        : { sql: 'TRUE', params: [] as unknown[] };
    const progress = workflowProgressFilter(
      'shift_change_requests',
      3 + approvalScope.params.length,
      { assignee, currentStep },
    );
    const res = await pool.query(
      `SELECT * FROM hrm_schema.shift_change_requests
       WHERE tenant_id = $1 AND ($2::uuid IS NULL OR employee_id = $2 OR swap_with_employee_id = $2)
         AND ${approvalScope.sql}
         AND ${progress.sql}
       ORDER BY from_date DESC`,
      [tenantId, employeeId || null, ...approvalScope.params, ...progress.params],
    );
    return {
      data: await attachProcedureLinkInfo(
        pool,
        tenantId,
        'shift_change',
        res.rows.map(this.mapShiftChange),
      ),
      meta: {
        total: res.rows.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  @Post('shift-change-requests/:id/approve')
  async approveShiftChange(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(
      req,
      'hrm.request.approve',
      'shift_change',
      id,
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'shift_change',
      'approve',
    );
    // Duyệt trực tiếp "tất cả phải duyệt" còn người chưa duyệt: chỉ ghi lượt duyệt, đơn vẫn chờ.
    const gate = await recordDirectApprovalFor(this.approvals, { pool, tenantId, principal }, id, 'shift_change');
    if (gate.partial) return gate.partial;
    const row = await gate.run(() =>
      hrmTransaction(pool, (db) => approveShiftChange(db, tenantId, principal.userId, id)),
    );
    const res = { rows: [row] };
    return {
      data: this.mapShiftChange(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('shift-change-requests/:id/reject')
  async rejectShiftChange(
    @Req() req: Request,
    @Param('id') id: string,
    @Body('reason') reason: string,
  ) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(
      req,
      'hrm.request.approve',
      'shift_change',
      id,
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'shift_change',
      'reject',
    );
    const note = rejectionNote(reason);
    const res = await hrmTransaction(pool, async (db) => {
      const result = await db.query(
        `UPDATE hrm_schema.shift_change_requests SET
        status = 'REJECTED', approved_by = $3, updated_at = now()
       WHERE tenant_id = $1 AND id = $2 AND status IN ('PENDING','PEER_CONFIRMED') RETURNING *`,
        [tenantId, id, principal.userId],
      );
      if (result.rowCount)
        await db.query(
          `INSERT INTO hrm_schema.audit_log(tenant_id,actor_id,action,entity_type,entity_id,detail) VALUES($1,$2,'REQUEST_REJECT','SHIFT_CHANGE',$3,$4)`,
          [tenantId, principal.userId, id, JSON.stringify({ reason: note })],
        );
      return result;
    });
    if (res.rows.length === 0)
      await throwWhyNotRejectable(pool, 'shift_change_requests', tenantId, id, {
        code: 'HRM_SHIFT_CHANGE_NOT_FOUND',
        message: 'Không tìm thấy đơn đổi ca',
      });
    return {
      data: this.mapShiftChange(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  // --------------------------------------------------------------------------
  // Dynamic Procedure Progress & Real-time Reverse Sync
  // --------------------------------------------------------------------------

  @RequirePermission('hrm.read')
  @Post('requests/:kind/:id/actions')
  async procedureAction(
    @Req() req: Request,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Body()
    body: ApplyHrmWorkflowActionPayload & {
      idempotencyKey: string;
      revision?: number;
    },
  ) {
    const { tenantId, pool, principal } = await this.ctx.getContext(
      req,
      'hrm.read',
    );
    await this.approvals.assertNotSelfDecision(
      { pool, tenantId, principal },
      id,
      normalizeHrmRequestKind(kind),
      String(body.action ?? ''),
    );
    return {
      data: await this.bridge.applyAction(
        req,
        {
          tenantId,
          kind: normalizeHrmRequestKind(kind),
          requestId: id,
          revision: body.revision ?? 1,
        },
        body,
      ),
    };
  }

  @Get('procedure-progress/:procedureInstanceId')
  async getProcedureProgress(
    @Req() req: Request,
    @Param('procedureInstanceId') procedureInstanceId: string,
    @Query('kind') kind?: string,
    @Query('request_id') requestId?: string,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.read',
    );
    requireUuid(procedureInstanceId, 'Hồ sơ Procedure');
    const linked = (
      await pool.query(
        `SELECT l.employee_id, l.request_kind, l.request_id FROM hrm_schema.procedure_links l JOIN hrm_schema.procedure_correlations c ON c.tenant_id=l.tenant_id AND c.link_id=l.id WHERE l.tenant_id=$1 AND c.instance_id=$2 LIMIT 1`,
        [tenantId, procedureInstanceId],
      )
    ).rows[0];
    if (!linked)
      throw new NotFoundException('Không tìm thấy liên kết quy trình');
    try {
      await this.ctx.getRequestContext(
        req,
        linked.employee_id,
        'hrm.request.read',
        'hrm.self.read',
      );
    } catch (error) {
      // Người làm hộ xem được (chỉ xem) tiến trình của đơn do chính mình tạo hộ, để mở chi tiết trong Đơn từ của tôi.
      // Đơn xét theo liên kết quy trình trong DB (không tin `kind`/`request_id` do client gửi).
      if (
        !(error instanceof ForbiddenException) ||
        !(await isCreatedOnBehalfBy(pool, tenantId, linked.request_kind, linked.request_id, principal.userId))
      )
        throw error;
    }
    const result = await this.bridge.getProcedureProgress(
      pool,
      tenantId,
      procedureInstanceId,
      kind as any,
      requestId,
      principal.userId,
    );

    if (!result) {
      throw new NotFoundException({
        code: 'PROCEDURE_INSTANCE_NOT_FOUND',
        message: 'Procedure instance not found',
      });
    }

    return {
      data: result,
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  private mapOt(row: Record<string, unknown>): HrmOtRequest {
    return {
      ...onBehalfView(row),
      id: row.id as string,
      tenantId: row.tenant_id as string,
      employeeId: row.employee_id as string,
      workDate: isoDate(row.work_date),
      startTime: String(row.start_time),
      endTime: String(row.end_time),
      // Đơn OT luôn biết giờ (cột giờ); from_at/to_at là mốc tuyệt đối khi đơn gửi theo từ ngày giờ đến ngày giờ.
      fromAt: row.from_at ? new Date(row.from_at as string).toISOString() : null,
      toAt: row.to_at ? new Date(row.to_at as string).toISOString() : null,
      timeKnown: true,
      plannedMinutes: Number(row.planned_minutes),
      approvedMinutes: Number(row.approved_minutes || 0),
      actualMinutes: Number(row.actual_minutes || 0),
      billableOtMinutes: Number(row.billable_ot_minutes || 0),
      otType: row.ot_type as any,
      otRateMultiplier: Number(row.ot_rate_multiplier || 1.5),
      rateSource: row.rate_source === 'REASON' ? 'REASON' : 'POLICY',
      isNightOt: Boolean(row.is_night_ot),
      nextDayRest: nextDayRestOf(row.next_day_rest),
      exceedsDailyLimit: Boolean(row.exceeds_daily_limit),
      exceedsMonthlyLimit: Boolean(row.exceeds_monthly_limit),
      policyVersionId: row.policy_version_id as string | null,
      monthlyAccumulatedOtMinutes: Number(
        row.monthly_accumulated_ot_minutes || 0,
      ),
      ...requestReasonView(row),
      paid: row.paid !== false,
      status: row.status as any,
      workflowInstanceId: row.workflow_instance_id as string | null,
      procedureInstanceId: row.procedure_instance_id as string | null,
      currentStepName: row.current_step_name as string | null,
      currentAssigneeName: (row.current_assignee_name ?? null) as string | null,
      workflowStatus: row.workflow_status as string | null,
      approvedBy: row.approved_by as string | null,
      approvedAt: row.approved_at ? String(row.approved_at) : null,
      groupId: (row.group_id as string | null | undefined) ?? null,
      ...(Array.isArray(row.group_ranges)
        ? { groupRanges: otGroupRangesView(row.group_ranges as Record<string, unknown>[]) }
        : {}),
      createdAt: new Date(row.created_at as string).toISOString(),
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }

  private mapTrip(row: Record<string, unknown>): HrmBusinessTripRequest {
    return {
      ...onBehalfView(row),
      id: row.id as string,
      workItemId: row.work_item_id as string | null,
      subtaskId: row.subtask_id as string | null,
      workReference: row.work_reference as Record<string, unknown>,
      tenantId: row.tenant_id as string,
      employeeId: row.employee_id as string,
      businessTripType: row.business_trip_type as any,
      destination: row.destination as string,
      projectId: row.project_id as string | null,
      projectName: row.project_name as string | null,
      fromAt: row.from_at ? new Date(row.from_at as string).toISOString() : null,
      toAt: row.to_at ? new Date(row.to_at as string).toISOString() : null,
      timeKnown: Boolean(row.from_at),
      fromDate: isoDate(row.from_date),
      toDate: isoDate(row.to_date),
      daysCount: Number(row.days_count),
      allowOt: Boolean(row.allow_ot),
      perDiemPolicyId: row.per_diem_policy_id as string | null,
      transportMode: (row.transport_mode ?? null) as HrmBusinessTripRequest['transportMode'],
      transportDetail: (row.transport_detail ?? null) as string | null,
      ...requestReasonView(row),
      status: row.status as any,
      workflowInstanceId: row.workflow_instance_id as string | null,
      procedureInstanceId: row.procedure_instance_id as string | null,
      currentStepName: row.current_step_name as string | null,
      currentAssigneeName: (row.current_assignee_name ?? null) as string | null,
      workflowStatus: row.workflow_status as string | null,
      approvedBy: row.approved_by as string | null,
      approvedAt: row.approved_at ? String(row.approved_at) : null,
      createdAt: new Date(row.created_at as string).toISOString(),
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }

  private mapShiftChange(row: Record<string, unknown>): HrmShiftChangeRequest {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      employeeId: row.employee_id as string,
      changeType: row.change_type as any,
      currentShiftId: row.current_shift_id as string,
      requestedShiftId: row.requested_shift_id as string,
      fromDate: isoDate(row.from_date),
      toDate: isoDate(row.to_date),
      swapWithEmployeeId: row.swap_with_employee_id as string | null,
      swapPeerConfirmed: Boolean(row.swap_peer_confirmed),
      ...requestReasonView(row),
      status: row.status as any,
      workflowInstanceId: row.workflow_instance_id as string | null,
      procedureInstanceId: row.procedure_instance_id as string | null,
      currentStepName: row.current_step_name as string | null,
      currentAssigneeName: (row.current_assignee_name ?? null) as string | null,
      workflowStatus: row.workflow_status as string | null,
      approvedBy: row.approved_by as string | null,
      approvedAt: row.approved_at ? String(row.approved_at) : null,
      appliedAt: row.applied_at ? String(row.applied_at) : null,
      createdAt: new Date(row.created_at as string).toISOString(),
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }
}
