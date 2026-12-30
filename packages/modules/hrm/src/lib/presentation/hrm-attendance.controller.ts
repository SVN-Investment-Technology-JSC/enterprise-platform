import { recordDirectApprovalFor } from '../infrastructure/hrm-direct-approval.js';
import { assertCorrectionPunches } from '../infrastructure/hrm-correction-input.js';
import { attachProcedureLinkInfo } from '../infrastructure/hrm-procedure-link-info.js';
import { syncEmployeeProcedureResults } from '../infrastructure/hrm-procedure-sync.js';
import { HrmApprovalPolicyService, approverPermissions } from '../infrastructure/hrm-approval-policy.js';
import { workflowProgressFilter } from '../infrastructure/hrm-workflow-filter.js';
import {
  appliedRangeFilter,
  appliedRangeMeta,
  appliedRangeOrder,
  parseAppliedRange,
  type AppliedRangeQuery,
} from '../infrastructure/hrm-applied-range.js';
import {
  resolveDraftSubmission,
  type DraftSubmission,
} from '../infrastructure/hrm-request-drafts.js';
import { approveAttendanceCorrection } from '../infrastructure/hrm-request-transition.js';
import { submitHrmRequest } from '../infrastructure/hrm-submission.js';
import {
  descriptionColumn,
  requestReasonView,
  resolveReasonInput,
} from '../infrastructure/hrm-request-reason-input.js';
import type {
  CheckInRequest,
  CheckOutRequest,
  CreateAttendanceCorrectionRequest,
  HrmAttendance,
  HrmAttendanceCorrection,
  IngestAttendanceRequest,
} from '@enterprise-platform/contracts-hrm';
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
import { HrmMissingSchemaInterceptor } from '../infrastructure/hrm-missing-schema.interceptor.js';
import { parseCorrectionPunches } from '../domain/correction-punches.js';
import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { throwWhyNotRejectable } from '../infrastructure/hrm-request-reject.js';
import { rejectionNote, requireDate, requireUuid } from '../infrastructure/hrm-validation.js';
import { ingestEvent } from '../infrastructure/hrm-attendance-ingest.js';
import { adjustAttendanceByHr, HR_ATTENDANCE_ADJUST_REASON_NAME } from '../infrastructure/hrm-attendance-adjust.js';
import { effectiveLocationRule, loadAttendanceLocationSettings } from '../infrastructure/hrm-attendance-location.js';
import {
  lockEmployee,
  timeContext,
  isoDate,
  isoTime,
} from '../infrastructure/hrm-time.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { employeeScopeParam } from '../infrastructure/hrm-employee-scope.js';
import { markOnBehalf } from '../infrastructure/hrm-request-proxy.js';
import { attachProxyOwners, proxyCreatedScope } from '../infrastructure/hrm-request-proxy-list.js';
import { HrmProcedureBridgeService } from '../infrastructure/hrm-procedure-bridge.service.js';
import { readReplacement } from '../infrastructure/hrm-request-edit.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

@UseInterceptors(HrmMissingSchemaInterceptor)
@Controller('v1')
export class HrmAttendanceController {
  constructor(
    private readonly ctx: HrmContextService,
    private readonly bridge: HrmProcedureBridgeService,
    private readonly approvals: HrmApprovalPolicyService = new HrmApprovalPolicyService(),
  ) {}

  // --------------------------------------------------------------------------
  // Attendance Tracking APIs (P2_S3_HRM_API.md § 11)
  // --------------------------------------------------------------------------

  @Post('attendance/check-in')
  async checkIn(@Req() req: Request, @Body() body: CheckInRequest) {
    return this.punch(req, body, 'IN');
  }

  @Post('attendance/check-out')
  async checkOut(@Req() req: Request, @Body() body: CheckOutRequest) {
    return this.punch(req, body, 'OUT');
  }

  private async punch(req: Request, body: CheckInRequest, kind: 'IN' | 'OUT') {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.attendance',
    );
    const { employeeId } = await this.ctx.resolveEmployee(
      pool,
      tenantId,
      principal.userId,
    );
    if (body.employeeId && body.employeeId !== employeeId)
      throw new BadRequestException('Không thể chấm công thay nhân viên khác');
    if (body.occurredAt)
      throw new BadRequestException('Chấm công trực tuyến sử dụng giờ máy chủ');
    const row = await ingestEvent(
      pool,
      tenantId,
      principal.userId,
      {
        employeeId,
        kind,
        occurredAt: new Date().toISOString(),
        source: 'WEB_PORTAL',
        externalEventId: body.externalEventId || randomUUID(),
        latitude: body.latitude,
        longitude: body.longitude,
        accuracy: body.accuracy,
      },
      req,
    );
    return {
      data: this.mapAttendance(row),
      meta: { requestId: req.headers['x-request-id'] },
    };
  }

  @Get('my-attendance-context')
  async myTimeContext(@Req() req: Request) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.read',
    );
    const { employeeId } = await this.ctx.resolveEmployee(
      pool,
      tenantId,
      principal.userId,
    );
    const { context, settings } = await hrmTransaction(pool, async (db) => ({
      context: await timeContext(db, tenantId, employeeId, new Date().toISOString()),
      settings: await loadAttendanceLocationSettings(db, tenantId),
    }));
    const rule = effectiveLocationRule(settings, context.policy?.config_json ?? {});
    return {
      data: {
        employeeId,
        workDate: context.date,
        timezone: context.timezone,
        shift: context.shift,
        requireGps: rule.requireGps,
        maxGpsAccuracyMeters: rule.maxGpsAccuracyMeters,
      },
    };
  }

  @Get('my-attendance')
  async myAttendance(@Req() req: Request) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.read',
    );
    const { employeeId } = await this.ctx.resolveEmployee(
      pool,
      tenantId,
      principal.userId,
    );
    const result = await pool.query(
      `SELECT * FROM hrm_schema.attendances WHERE tenant_id=$1 AND employee_id=$2 ORDER BY work_date DESC LIMIT 93`,
      [tenantId, employeeId],
    );
    return { data: result.rows.map(this.mapAttendance) };
  }

  @Get('attendance')
  async listAttendance(
    @Req() req: Request,
    @Query('employee_id') employeeId?: string,
    @Query('from') fromDate?: string,
    @Query('to') toDate?: string,
  ) {
    const {
      pool,
      tenantId,
      employeeId: visibleEmployeeId,
      employeeIds: branchEmployeeIds,
    } = await this.ctx.scoped(req, 'hrm.attendance.read', employeeId, [], 'hrm.attendance');
    employeeId = visibleEmployeeId;
    const res = await pool.query(
      `SELECT id, tenant_id, employee_id, to_char(work_date, 'YYYY-MM-DD') AS work_date,
              check_in_at, check_out_at, attendance_source, device_id, status, worked_minutes,
              note, created_at, updated_at
       FROM hrm_schema.attendances
       WHERE tenant_id = $1
         AND ($2::uuid[] IS NULL OR employee_id = ANY($2::uuid[]))
         AND ($3::date IS NULL OR work_date >= $3)
         AND ($4::date IS NULL OR work_date <= $4)
       ORDER BY work_date DESC`,
      [tenantId, employeeScopeParam({ employeeId, employeeIds: branchEmployeeIds }), fromDate || null, toDate || null],
    );
    return {
      data: res.rows.map(this.mapAttendance),
      meta: {
        total: res.rows.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  /**
   * Dữ liệu chấm công theo ngày của nhiều nhân viên (màn Dữ liệu chấm công). Cần quyền xem chấm công toàn tenant.
   * Khác `attendance` ở chỗ có mã/tên nhân viên, đi muộn/về sớm/phút ca, lọc và phân trang.
   */
  @Get('attendance-data')
  async attendanceData(
    @Req() req: Request,
    @Query('from') fromDate?: string,
    @Query('to') toDate?: string,
    @Query('status') status?: string,
    @Query('q') q?: string,
    @Query('employee_id') employeeId?: string,
    @Query('page') pageValue = '1',
    @Query('page_size') sizeValue = '50',
    /** `group=employee`: mỗi dòng một nhân viên (tổng hợp các ngày công trong khoảng), phân trang theo nhân viên. */
    @Query('group') group?: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.attendance.read');
    const from = requireDate(fromDate, 'from'),
      to = requireDate(toDate, 'to');
    const page = Number(pageValue),
      size = Number(sizeValue);
    if (
      to < from ||
      Date.parse(to) - Date.parse(from) > 92 * 86400000 ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 100000 ||
      !Number.isInteger(size) ||
      size < 1 ||
      size > 200
    )
      throw new BadRequestException('Khoảng lọc tối đa 93 ngày; phân trang không hợp lệ.');
    const allowedStatus = ['VALID', 'LATE', 'EARLY_LEAVE', 'ABNORMAL', 'MISSING_PUNCH', 'APPROVED_CORRECTION'];
    const params: unknown[] = [tenantId, from, to];
    let where = `a.tenant_id=$1 AND a.work_date BETWEEN $2::date AND $3::date`;
    if (employeeId) {
      params.push(requireUuid(employeeId, 'employee_id'));
      where += ` AND a.employee_id=$${params.length}`;
    }
    if (status) {
      if (!allowedStatus.includes(status)) throw new BadRequestException('Trạng thái chấm công không hợp lệ');
      params.push(status);
      where += ` AND a.status=$${params.length}`;
    }
    if (q?.trim()) {
      params.push(`%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      where += ` AND (e.employee_code ILIKE $${params.length} OR e.full_name ILIKE $${params.length})`;
    }
    if (group === 'employee') {
      // Gom theo nhân viên trước rồi mới nối view nhân viên (nặng) cho các dòng đã gom, thay vì nối cho từng ngày công.
      const personParams: unknown[] = [tenantId, from, to];
      let personWhere = `a.tenant_id=$1 AND a.work_date BETWEEN $2::date AND $3::date`;
      if (employeeId) {
        personParams.push(requireUuid(employeeId, 'employee_id'));
        personWhere += ` AND a.employee_id=$${personParams.length}`;
      }
      if (status) {
        personParams.push(status);
        personWhere += ` AND a.status=$${personParams.length}`;
      }
      let nameFilter = '';
      if (q?.trim()) {
        personParams.push(`%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        nameFilter = ` AND (e.employee_code ILIKE $${personParams.length} OR e.full_name ILIKE $${personParams.length})`;
      }
      const people = await pool.query(
        `WITH g AS (
           SELECT a.employee_id, count(*)::int AS days, COALESCE(sum(a.worked_minutes),0)::int AS worked,
                  COALESCE(sum(a.scheduled_minutes),0)::int AS scheduled,
                  count(*) FILTER (WHERE a.late_minutes > 0)::int AS late_days,
                  COALESCE(sum(a.late_minutes),0)::int AS late_minutes, COALESCE(sum(a.early_minutes),0)::int AS early_minutes,
                  count(*) FILTER (WHERE a.status IN ('ABNORMAL','MISSING_PUNCH'))::int AS abnormal_days
             FROM hrm_schema.attendances a WHERE ${personWhere} GROUP BY a.employee_id
         ), p AS (
           SELECT g.*, e.full_name, e.department_name
             FROM g JOIN hrm_schema.employee_directory e ON e.tenant_id=$1 AND e.employee_id=g.employee_id${nameFilter}
         )
         SELECT p.*, count(*) OVER ()::int AS total FROM p ORDER BY p.full_name, p.employee_id
         LIMIT $${personParams.length + 1} OFFSET $${personParams.length + 2}`,
        [...personParams, size, (page - 1) * size],
      );
      return {
        data: people.rows.map((r) => ({
          employeeId: r.employee_id as string,
          employeeName: (r.full_name as string | null) ?? '',
          departmentName: (r.department_name as string | null) ?? null,
          days: Number(r.days),
          workedMinutes: Number(r.worked),
          scheduledMinutes: Number(r.scheduled),
          lateDays: Number(r.late_days),
          lateMinutes: Number(r.late_minutes),
          earlyMinutes: Number(r.early_minutes),
          abnormalDays: Number(r.abnormal_days),
        })),
        meta: { total: people.rows[0] ? Number(people.rows[0].total) : 0, page, pageSize: size },
      };
    }
    const base = `FROM hrm_schema.attendances a
      LEFT JOIN hrm_schema.employee_directory e ON e.tenant_id=a.tenant_id AND e.employee_id=a.employee_id
      WHERE ${where}`;
    const [rows, count] = await Promise.all([
      pool.query(
        `SELECT a.id, a.employee_id, e.employee_code, e.full_name, e.department_name,
                to_char(a.work_date,'YYYY-MM-DD') AS work_date, a.check_in_at, a.check_out_at,
                a.worked_minutes, a.scheduled_minutes, a.late_minutes, a.early_minutes, a.status, a.attendance_source
         ${base} ORDER BY a.work_date DESC, e.employee_code, a.id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, size, (page - 1) * size],
      ),
      pool.query(`SELECT count(*)::int AS total ${base}`, params),
    ]);
    return {
      data: rows.rows.map((r) => ({
        id: r.id as string,
        employeeId: r.employee_id as string,
        employeeCode: (r.employee_code as string | null) ?? '',
        employeeName: (r.full_name as string | null) ?? '',
        departmentName: (r.department_name as string | null) ?? null,
        workDate: r.work_date as string,
        checkInAt: r.check_in_at ? new Date(r.check_in_at as string).toISOString() : null,
        checkOutAt: r.check_out_at ? new Date(r.check_out_at as string).toISOString() : null,
        workedMinutes: Number(r.worked_minutes ?? 0),
        scheduledMinutes: Number(r.scheduled_minutes ?? 0),
        lateMinutes: Number(r.late_minutes ?? 0),
        earlyMinutes: Number(r.early_minutes ?? 0),
        status: r.status as string,
        source: r.attendance_source as string,
      })),
      meta: { total: count.rows[0].total as number, page, pageSize: size },
    };
  }

  @Get('attendance-events')
  async listEvents(
    @Req() req: Request,
    @Query('employee_id') employeeId?: string,
    @Query('from') fromDate?: string,
    @Query('to') toDate?: string,
    @Query('page') pageValue = '1',
    @Query('page_size') sizeValue = '50',
  ) {
    const {
      pool,
      tenantId,
      employeeId: visibleEmployeeId,
      employeeIds: branchEmployeeIds,
    } = await this.ctx.scoped(req, 'hrm.attendance.read', employeeId, [], 'hrm.attendance');
    const from = requireDate(fromDate, 'from'),
      to = requireDate(toDate, 'to');
    const page = Number(pageValue),
      size = Number(sizeValue);
    if (
      to < from ||
      Date.parse(to) - Date.parse(from) > 92 * 86400000 ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 100000 ||
      !Number.isInteger(size) ||
      size < 1 ||
      size > 200
    )
      throw new BadRequestException(
        'Khoảng lọc tối đa 93 ngày; phân trang không hợp lệ.',
      );
    const params = [tenantId, employeeScopeParam({ employeeId: visibleEmployeeId, employeeIds: branchEmployeeIds }), from, to];
    const where = `a.tenant_id=$1 AND ($2::uuid[] IS NULL OR a.employee_id = ANY($2::uuid[])) AND a.work_date BETWEEN $3::date AND $4::date`;
    // Tenant chưa chạy migration 0112 thì chưa có bảng điều chỉnh: thay bằng tập rỗng để danh sách lượt chấm vẫn đọc được.
    const adjustmentsReady = await schemaReady(pool, `SELECT to_regclass('hrm_schema.attendance_adjustments') IS NOT NULL AS ok`);
    const adjustments = adjustmentsReady
      ? 'hrm_schema.attendance_adjustments'
      : '(SELECT NULL::uuid AS id, NULL::uuid AS tenant_id, NULL::text AS reason, NULL::uuid AS adjusted_by, NULL::timestamptz AS adjusted_at WHERE false)';
    const [events, count] = await Promise.all([
      pool.query(
        `SELECT a.id,a.employee_id,e.employee_code,e.full_name,to_char(a.work_date,'YYYY-MM-DD') AS work_date,a.occurred_at,a.event_kind,a.source,a.evidence,a.voided_by_correction_id,
                (vd.id IS NOT NULL) AS voided_by_hr,
                COALESCE(vd.reason, vc.reason) AS voided_reason,
                CASE WHEN vd.id IS NOT NULL THEN $7::text ELSE vc.reason_name END AS voided_reason_name,
                COALESCE(vd.adjusted_at, vc.approved_at) AS voided_at, vu.full_name AS voided_by_name,
                ad.reason AS added_reason, au.full_name AS added_by_name, ad.adjusted_at AS added_at
        FROM hrm_schema.attendance_events a LEFT JOIN hrm_schema.employee_directory e ON e.tenant_id=a.tenant_id AND e.employee_id=a.employee_id
        -- Lịch sử điều chỉnh: lượt bị huỷ trỏ tới điều chỉnh của HR (attendance_adjustments) hoặc đơn giải trình công đã duyệt;
        -- lượt do HR thêm trỏ về bản ghi điều chỉnh (evidence.correctionId). Điều chỉnh của HR không phải đơn giải trình.
        LEFT JOIN ${adjustments} vd ON vd.tenant_id=a.tenant_id AND vd.id=a.voided_by_correction_id
        LEFT JOIN hrm_schema.attendance_corrections vc ON vd.id IS NULL AND vc.tenant_id=a.tenant_id AND vc.id=a.voided_by_correction_id
        LEFT JOIN core_schema.users vu ON vu.id=COALESCE(vd.adjusted_by, vc.approved_by)
        LEFT JOIN ${adjustments} ad ON ad.tenant_id=a.tenant_id AND a.evidence->>'adjustedByHr'='true' AND ad.id::text=a.evidence->>'correctionId'
        LEFT JOIN core_schema.users au ON au.id=ad.adjusted_by
        WHERE ${where} ORDER BY a.occurred_at DESC,a.id DESC LIMIT $5 OFFSET $6`,
        [...params, size, (page - 1) * size, HR_ATTENDANCE_ADJUST_REASON_NAME],
      ),
      pool.query(
        `SELECT count(*)::int AS total FROM hrm_schema.attendance_events a WHERE ${where}`,
        params,
      ),
    ]);
    return {
      data: events.rows,
      meta: { total: count.rows[0].total, page, pageSize: size },
    };
  }

  /**
   * HR điều chỉnh dữ liệu chấm công của một ngày (huỷ lượt chấm thừa, thêm giờ còn thiếu) kèm lý do bắt buộc và lịch sử, không cần sửa
   * cơ sở dữ liệu. Cần quyền `hrm.attendance.adjust`; ngày thuộc tháng đã chốt đơn từ hoặc đã khoá thì bị chặn (xem `adjustAttendanceByHr`).
   */
  @Post('attendance-events/adjust')
  async adjustEvents(
    @Req() req: Request,
    @Body()
    body: {
      employeeId?: string;
      workDate?: string;
      reason?: string;
      voidEventIds?: unknown;
      addPunches?: unknown;
    },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.attendance.adjust');
    const employeeId = requireUuid(body?.employeeId, 'employeeId');
    const workDate = requireDate(body?.workDate, 'workDate');
    const voidEventIds = Array.isArray(body?.voidEventIds) ? body.voidEventIds.map((id) => requireUuid(id, 'voidEventIds')) : [];
    const rawPunches = Array.isArray(body?.addPunches) ? body.addPunches : [];
    const addPunches = rawPunches.map((item) => {
      const kind = (item as { kind?: unknown })?.kind;
      const at = (item as { at?: unknown })?.at;
      const ms = typeof at === 'string' ? Date.parse(at) : Number.NaN;
      if ((kind !== 'IN' && kind !== 'OUT') || !Number.isFinite(ms) || ms > Date.now())
        throw new BadRequestException('Giờ chấm thêm phải là giờ vào hoặc giờ ra hợp lệ và không ở tương lai');
      return { kind: kind as 'IN' | 'OUT', at: new Date(ms).toISOString() };
    });
    const result = await hrmTransaction(pool, (db) =>
      adjustAttendanceByHr(db, tenantId, principal.userId, {
        employeeId,
        workDate,
        reason: typeof body?.reason === 'string' ? body.reason : '',
        voidEventIds,
        addPunches,
      }),
    );
    return { data: result };
  }

  @Get('attendance/:attendanceId')
  async getAttendance(
    @Req() req: Request,
    @Param('attendanceId') attendanceId: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(
      req,
      'hrm.attendance.read',
    );
    const res = await pool.query(
      `SELECT * FROM hrm_schema.attendances WHERE tenant_id = $1 AND id = $2`,
      [tenantId, attendanceId],
    );
    if (res.rows.length === 0) {
      throw new NotFoundException({
        code: 'HRM_ATTENDANCE_NOT_FOUND',
        message: 'Attendance record not found',
      });
    }
    return {
      data: this.mapAttendance(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('internal/attendance/ingest')
  async ingestAttendance(
    @Req() req: Request,
    @Body() body: IngestAttendanceRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.attendance.import',
    );
    const row = await ingestEvent(pool, tenantId, principal.userId, {
      employeeId: body.employeeId,
      kind: body.kind,
      occurredAt: body.occurredAt,
      source: body.source,
      externalEventId: body.externalEventId || '',
    });
    return {
      data: this.mapAttendance(row),
      meta: { requestId: req.headers['x-request-id'] },
    };
  }

  // --------------------------------------------------------------------------
  // Attendance Correction APIs (P2_S3_HRM_API.md § 12)
  // --------------------------------------------------------------------------

  @Post('attendance-corrections')
  async createCorrection(
    @Req() req: Request,
    @Body()
    body: CreateAttendanceCorrectionRequest &
      DraftSubmission & {
        attributes?: Record<string, unknown>;
      },
  ) {
    const { pool, tenantId, principal, employeeId, onBehalf } =
      await this.ctx.getProxyRequestContext(
        req,
        body.employeeId,
        'correction',
        (body as { onBehalfReason?: unknown }).onBehalfReason,
      );
    // Đơn đã hủy/từ chối trên quy trình không còn chiếm ngày: đồng bộ trước khi kiểm tra trùng.
    await syncEmployeeProcedureResults(pool, tenantId, employeeId);
    const submission = await resolveDraftSubmission(
      pool,
      tenantId,
      employeeId,
      'correction',
      body,
    );
    body = submission.body;
    requireDate(body.requestDate, 'requestDate');
    // Mỗi đơn chỉ khai báo MỘT mốc giờ vào hoặc giờ ra; không còn khai báo theo cặp phiên vào–ra.
    const punches = parseCorrectionPunches(body.punches);
    if (!punches.length)
      throw new BadRequestException(
        'Giải trình công chỉ khai báo một giờ vào hoặc một giờ ra',
      );
    const { row, link } = await submitHrmRequest(
      pool,
      this.bridge,
      {
        tenantId,
        kind: 'correction',
        draft: submission.draft,
        replaces: readReplacement(body),
        employeeId,
        initiatedBy: principal.userId,
        title: 'Đơn giải trình công',
        attributes: body.attributes,
      },
      async (db) => {
        await lockEmployee(db, tenantId, employeeId);
        // Lý do chọn từ danh mục; mô tả là văn bản tự do tách riêng (lưu ở cột `reason`).
        const { reason, description } = await resolveReasonInput(
          db,
          tenantId,
          'ATTENDANCE_CORRECTION',
          body,
        );
        // Cùng kiểm tra với sửa / gửi lại đơn (hrm-correction-input.ts).
        const attendance = await assertCorrectionPunches(
          db,
          tenantId,
          employeeId,
          body.requestDate,
          punches,
        );
        const att = { rows: attendance ? [attendance] : [] };
        if (body.attendanceId && body.attendanceId !== att.rows[0]?.id)
          throw new BadRequestException(
            'Bản ghi công không khớp nhân viên/ngày',
          );
        const result = await db.query(
          `INSERT INTO hrm_schema.attendance_corrections (tenant_id,employee_id,attendance_id,request_date,old_check_in_at,old_check_out_at,new_check_in_at,new_check_out_at,corrected_sessions,reason,status,submitted_by,reason_id,reason_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'PENDING',$11,$12,$13) RETURNING *`,
          [
            tenantId,
            employeeId,
            att.rows[0]?.id || null,
            body.requestDate,
            att.rows[0]?.check_in_at || null,
            att.rows[0]?.check_out_at || null,
            punches.find((p) => p.kind === 'IN')?.at ?? null,
            punches.find((p) => p.kind === 'OUT')?.at ?? null,
            JSON.stringify(punches),
            descriptionColumn(description),
            principal.userId,
            reason.id,
            reason.name,
          ],
        );
        return onBehalf
          ? markOnBehalf(db, result.rows[0], {
              tenantId,
              table: 'attendance_corrections',
              kind: 'correction',
              employeeId,
              actorUserId: principal.userId,
              reason: onBehalf.reason,
            })
          : result.rows[0];
      },
    );
    return {
      data: {
        ...this.mapCorrection(row),
        procedureSyncStatus: link?.syncStatus ?? null,

        currentStepName: link?.currentStepName ?? null,

        currentAssigneeName: link?.currentAssigneeName ?? null,

        procedureWarnings: link?.warnings ?? [],

        procedureError: link?.lastError ?? null,
        procedureLinkId: link?.id ?? null,
      },
    };
  }

  @Get('attendance-corrections')
  async listCorrections(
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
          forApproval === '1' ? approverPermissions('correction') : [],
          'hrm.request',
        );
    employeeId = visibleEmployeeId;
    if (byMe) forApproval = undefined;
    if (employeeId) await syncEmployeeProcedureResults(pool, tenantId, employeeId);
    const approvalScope = byMe
      ? await proxyCreatedScope(pool, tenantId, principal.userId, 'attendance_corrections', 'attendance_corrections', 4)
      : forApproval === '1'
        ? await this.approvals.listFilter(
            { pool, tenantId, principal },
            'correction',
            'attendance_corrections',
            4,
          )
        : { sql: 'TRUE', params: [] as unknown[] };
    const listed = <T extends { employeeId: string }>(rows: T[]) =>
      byMe ? attachProxyOwners(pool, tenantId, rows) : rows;
    const progress = workflowProgressFilter(
      'attendance_corrections',
      4 + approvalScope.params.length,
      { assignee, currentStep },
    );
    const range = appliedRangeFilter('correction', 'attendance_corrections', 4 + approvalScope.params.length + progress.params.length, applied);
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
      `SELECT * FROM hrm_schema.attendance_corrections
       WHERE ${whereSql}
       ORDER BY ${appliedRangeOrder('attendance_corrections', 'created_at DESC', applied)}${applied.limit ? ` LIMIT ${applied.limit}` : ''}`,
      filterParams,
    );
    const counted = await appliedRangeMeta(applied, res.rows.length, async () =>
      Number((await pool.query(`SELECT count(*)::int AS n FROM hrm_schema.attendance_corrections WHERE ${whereSql}`, filterParams)).rows[0]?.n ?? 0),
    );
    return {
      data: await listed(
        await attachProcedureLinkInfo(
          pool,
          tenantId,
          'correction',
          res.rows.map(this.mapCorrection),
        ),
      ),
      meta: {
        ...counted,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  @Post('attendance-corrections/:id/submit')
  async submitCorrection(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId } = await this.ctx.getContext(
      req,
      'hrm.request.approve',
    );
    const res = await pool.query(
      `UPDATE hrm_schema.attendance_corrections SET status = 'PENDING', updated_at = now()
       WHERE tenant_id = $1 AND id = $2 AND status='PENDING' RETURNING *`,
      [tenantId, id],
    );
    if (res.rows.length === 0) {
      throw new NotFoundException({
        code: 'HRM_CORRECTION_NOT_FOUND',
        message: 'Correction request not found',
      });
    }
    return {
      data: this.mapCorrection(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('attendance-corrections/:id/approve')
  async approveCorrection(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(
      req,
      'hrm.request.approve',
      'correction',
      id,
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'correction',
      'approve',
    );
    // Duyệt trực tiếp "tất cả phải duyệt" còn người chưa duyệt: chỉ ghi lượt duyệt, đơn vẫn chờ.
    const gate = await recordDirectApprovalFor(this.approvals, { pool, tenantId, principal }, id, 'correction');
    if (gate.partial) return gate.partial;

    const row = await gate.run(() =>
      hrmTransaction(pool, (db) => approveAttendanceCorrection(db, tenantId, principal.userId, id)),
    );
    return { data: this.mapCorrection(row) };
  }

  @Post('attendance-corrections/:id/reject')
  async rejectCorrection(
    @Req() req: Request,
    @Param('id') id: string,
    @Body('reason') reason?: string,
  ) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(
      req,
      'hrm.request.approve',
      'correction',
      id,
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'correction',
      'reject',
    );
    const note = rejectionNote(reason);
    const res = await hrmTransaction(pool, (db) =>
      db.query(
        `UPDATE hrm_schema.attendance_corrections
       SET status = 'REJECTED', approved_by = $3, rejection_reason = $4, updated_at = now()
       WHERE tenant_id = $1 AND id = $2 AND status='PENDING'
       RETURNING *`,
        [
          tenantId,
          id,
          principal.userId,
          note,
        ],
      ),
    );
    if (res.rows.length === 0)
      await throwWhyNotRejectable(pool, 'attendance_corrections', tenantId, id, {
        code: 'HRM_CORRECTION_NOT_FOUND',
        message: 'Không tìm thấy đơn giải trình công',
      });
    return {
      data: this.mapCorrection(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('attendance-corrections/:id/cancel')
  async cancelCorrection(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.request.approve',
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'correction',
      'cancel',
    );
    const res = await hrmTransaction(pool, (db) =>
      db.query(
        `UPDATE hrm_schema.attendance_corrections SET status = 'CANCELLED', updated_at = now()
       WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING' RETURNING *`,
        [tenantId, id],
      ),
    );
    if (res.rows.length === 0) {
      throw new BadRequestException({
        code: 'HRM_CORRECTION_CANNOT_CANCEL',
        message: 'Correction request not found or not in PENDING state',
      });
    }
    return {
      data: this.mapCorrection(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  private mapAttendance(row: Record<string, unknown>): HrmAttendance {
    let workDateStr = String(row.work_date || '');
    if (row.work_date instanceof Date) {
      const y = row.work_date.getFullYear();
      const m = String(row.work_date.getMonth() + 1).padStart(2, '0');
      const d = String(row.work_date.getDate()).padStart(2, '0');
      workDateStr = `${y}-${m}-${d}`;
    } else if (workDateStr.includes('T')) {
      workDateStr = workDateStr.split('T')[0];
    }

    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      employeeId: row.employee_id as string,
      workDate: isoDate(row.work_date),
      checkInAt: isoTime(row.check_in_at),
      checkOutAt: isoTime(row.check_out_at),
      attendanceSource: row.attendance_source as any,
      deviceId: row.device_id as string | null,
      status: row.status as any,
      workedMinutes: row.worked_minutes as number,
      scheduledMinutes: Number(row.scheduled_minutes || 0),
      lateMinutes: Number(row.late_minutes || 0),
      earlyMinutes: Number(row.early_minutes || 0),
      calculationSnapshot: row.calculation_snapshot as Record<string, unknown>,
      note: row.note as string | null,
      createdAt: new Date(row.created_at as string).toISOString(),
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }

  private mapCorrection(row: Record<string, unknown>): HrmAttendanceCorrection {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      employeeId: row.employee_id as string,
      attendanceId: row.attendance_id as string | null,
      requestDate: isoDate(row.request_date),
      // Đơn theo từng mốc giờ lưu các phần tử {kind, at}; đơn theo phiên lưu {start, end}.
      correctedSessions: (Array.isArray(row.corrected_sessions)
        ? row.corrected_sessions
        : []
      ).filter((x: Record<string, unknown>) => 'start' in x) as {
        start: string;
        end: string;
      }[],
      correctedPunches: (Array.isArray(row.corrected_sessions)
        ? row.corrected_sessions
        : []
      ).filter((x: Record<string, unknown>) => 'kind' in x) as {
        kind: 'IN' | 'OUT';
        at: string;
      }[],
      oldCheckInAt: row.old_check_in_at ? String(row.old_check_in_at) : null,
      oldCheckOutAt: row.old_check_out_at ? String(row.old_check_out_at) : null,
      newCheckInAt: row.new_check_in_at ? String(row.new_check_in_at) : null,
      newCheckOutAt: row.new_check_out_at ? String(row.new_check_out_at) : null,
      ...requestReasonView(row),
      status: row.status as any,
      workflowInstanceId: row.workflow_instance_id as string | null,
      procedureInstanceId: row.procedure_instance_id as string | null,
      currentStepName: row.current_step_name as string | null,
      currentAssigneeName: (row.current_assignee_name ?? null) as string | null,
      workflowStatus: row.workflow_status as string | null,
      submittedBy: row.submitted_by as string,
      createdOnBehalf: row.created_on_behalf === true,
      onBehalfReason: (row.on_behalf_reason ?? null) as string | null,
      onBehalfByName: (row.on_behalf_by_name ?? null) as string | null,
      approvedBy: row.approved_by as string | null,
      approvedAt: row.approved_at ? String(row.approved_at) : null,
      rejectionReason: row.rejection_reason as string | null,
      appliedAt: row.applied_at ? String(row.applied_at) : null,
      createdAt: new Date(row.created_at as string).toISOString(),
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }
}
