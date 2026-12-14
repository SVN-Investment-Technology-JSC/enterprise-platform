import { recordDirectApprovalFor } from '../infrastructure/hrm-direct-approval.js';
import type { Pool, PoolClient } from 'pg';
import { previewLeaveDays } from '../infrastructure/hrm-leave-day-preview.js';
import { attachProcedureLinkInfo } from '../infrastructure/hrm-procedure-link-info.js';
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
  assertLifecycleVersion,
  lifecycleAudit,
} from '../infrastructure/hrm-lifecycle.js';
import {
  resolveDraftSubmission,
  type DraftSubmission,
} from '../infrastructure/hrm-request-drafts.js';
import { submitHrmRequest } from '../infrastructure/hrm-submission.js';
import {
  leaveReasonView,
  pickDescription,
} from '../infrastructure/hrm-request-reason-input.js';
import { syncEmployeeProcedureResults } from '../infrastructure/hrm-procedure-sync.js';
import type {
  AmendLeaveRequestPayload,
  CreateLeaveAccrualScheduleRequest,
  CreateLeaveRequestPayload,
  CreateLeaveTypeRequest,
  HrmLeaveAccrualSchedule,
  HrmLeaveBalance,
  HrmLeaveRequest,
  HrmLeaveTransaction,
  HrmLeaveType,
  ImportHrmLeaveRequest,
  UpdateLeaveTypeRequest,
} from '@enterprise-platform/contracts-hrm';
import { HRM_LEAVE_PAYROLL_CATEGORIES, type HrmLeavePayrollCategory } from '@enterprise-platform/contracts-hrm';
import {
  BadRequestException,
  Body,
  Controller,
  ConflictException,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import { HrmMissingSchemaInterceptor } from '../infrastructure/hrm-missing-schema.interceptor.js';
import type { Request } from 'express';
import {
  carryoverYear,
  expireCarryovers,
} from '../infrastructure/hrm-leave-carryover.js';
import { accrueMonth } from '../infrastructure/hrm-leave-accrual.js';
import {
  createLeave,
  transitionLeave,
  createLeaveGroup,
  parseLeaveGroupRanges,
  ensureLeaveBalance,
} from '../infrastructure/hrm-leave-operations.js';
import {
  applyLeaveDelta,
  displayedRemainingDays,
  listEmployeeLeaveBalanceRows,
  pendingReservedDays,
} from '../infrastructure/hrm-leave-balance.js';
import {
  leaveBalanceAtDate,
  reconcileLeaveBalances,
} from '../infrastructure/hrm-leave-reconcile.js';
import {
  findSimilarLeaveTypes,
  mergeLeaveTypes,
} from '../infrastructure/hrm-leave-merge.js';
import { applyLeaveAdjustment, importLeaveAdjustments as importLeaveAdjustmentRows } from '../infrastructure/hrm-leave-adjust.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { isoDate, lockEmployee } from '../infrastructure/hrm-time.js';
import {
  requireDate,
  requireUuid,
  requireText,
  rejectionNote,
} from '../infrastructure/hrm-validation.js';
import {
  areSimilarLeaveNames,
  rethrowDuplicateLeaveCode,
} from '../infrastructure/hrm-leave-merge.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { employeeScopeParam } from '../infrastructure/hrm-employee-scope.js';
import {
  employeeEntitlement,
  enrichLeaveBalances,
  unpostedUsableEntitlement,
} from '../infrastructure/hrm-annual-leave.js';
import {
  computeLeaveSettlement,
  mapSettlement,
  scheduleSettlement,
  settlementBlockers,
  waiveSettlement,
} from '../infrastructure/hrm-leave-settlement.js';
import { sumEntitlement } from '../domain/annual-leave-entitlement.js';
import { loadOvertimeCompPolicy } from '../infrastructure/hrm-overtime-blocks.js';
import { HrmProcedureBridgeService } from '../infrastructure/hrm-procedure-bridge.service.js';
import { markOnBehalf, onBehalfView } from '../infrastructure/hrm-request-proxy.js';
import { attachProxyOwners, proxyCreatedScope } from '../infrastructure/hrm-request-proxy-list.js';
import {
  insertAccrualSchedule,
  lockAccrualConfiguration,
  mutateAccrualSchedule,
  validateAccrualSchedule,
  type AccrualMutation,
} from '../infrastructure/hrm-leave-schedule.js';
import {
  ANNUAL_ONLY_MESSAGE,
  assertAnnualLeaveType,
} from '../infrastructure/hrm-annual-leave-policy.js';
import { readReplacement } from '../infrastructure/hrm-request-edit.js';

@UseInterceptors(HrmMissingSchemaInterceptor)
@Controller('v1')
export class HrmLeaveController {
  constructor(
    private readonly ctx: HrmContextService,
    private readonly bridge: HrmProcedureBridgeService,
    private readonly approvals: HrmApprovalPolicyService = new HrmApprovalPolicyService(),
  ) {}

  // --------------------------------------------------------------------------
  // Leave Types APIs (P2_S3_HRM_API.md § 13.1)
  // --------------------------------------------------------------------------

  @Post('leave-carryovers/run')
  async carryover(@Req() req: Request, @Body('year') year: number) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    return {
      data: await hrmTransaction(pool, (db) =>
        carryoverYear(db, tenantId, principal.userId, year),
      ),
    };
  }
  @Post('leave-carryovers/expire')
  async expire(@Req() req: Request, @Body('date') date: string) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    return {
      data: await hrmTransaction(pool, (db) =>
        expireCarryovers(db, tenantId, principal.userId, date),
      ),
    };
  }

  @Post('leave-accruals/run')
  async runAccrual(@Req() req: Request, @Body('month') month: string) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    return {
      data: await hrmTransaction(pool, (db) =>
        accrueMonth(db, tenantId, principal.userId, month),
      ),
    };
  }

  @Post('leave-types/merge')
  async mergeLeaveType(
    @Req() req: Request,
    @Body() body: { sourceId: string; targetId: string; reason: string },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    requireUuid(body.sourceId, 'Loại nguồn');
    requireUuid(body.targetId, 'Loại đích');
    const reason = requireText(body.reason, 'Lý do gộp', 1000);
    return {
      data: await hrmTransaction(pool, (db) =>
        mergeLeaveTypes(
          db,
          tenantId,
          principal.userId,
          body.sourceId,
          body.targetId,
          reason,
        ),
      ),
    };
  }

  @Get('leave-types/similar-names')
  async similarLeaveTypes(@Req() req: Request) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.leave.read');
    const res = await pool.query(
      `SELECT id,code,name FROM hrm_schema.leave_types WHERE tenant_id=$1 AND deleted_at IS NULL AND active=true ORDER BY code`,
      [tenantId],
    );
    return { data: findSimilarLeaveTypes(res.rows) };
  }

  @Get('leave-balances/reconcile')
  async reconcileBalances(@Req() req: Request, @Query('year') year?: string) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.leave.read');
    const y = parseInt(year || '', 10) || new Date().getFullYear();
    if (y < 2000 || y > 2200) throw new BadRequestException('Năm không hợp lệ');
    return { data: await reconcileLeaveBalances(pool, tenantId, y) };
  }

  @Get('employees/:employeeId/leave-balance-at-date')
  async employeeLeaveAtDate(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Query('date') date?: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.leave.read');
    requireUuid(employeeId, 'employeeId');
    const asOf = date || new Date().toISOString().slice(0, 10);
    requireDate(asOf, 'date');
    return {
      data: await leaveBalanceAtDate(pool, tenantId, employeeId, asOf),
    };
  }

  @Get('leave-types')
  async listLeaveTypes(@Req() req: Request, @Query('active') active?: string) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.read');
    const res = await pool.query(
      `SELECT * FROM hrm_schema.leave_types
       WHERE tenant_id = $1 AND deleted_at IS NULL AND ($2::boolean IS NULL OR active = $2)
       ORDER BY code ASC`,
      [tenantId, active !== undefined ? active === 'true' : null],
    );
    // Lý do Nghỉ bù luôn dùng được. Quy tắc làm thêm và nghỉ bù (tháng này) bật thì quỹ do hệ thống tính: form hiện thẻ
    // quỹ, giữ chỗ và chặn vượt số dư. Tắt thì quỹ do doanh nghiệp tự quản lý ngoài hệ thống: không tính, không chặn,
    // người duyệt toàn quyền duyệt hoặc từ chối. `compOffManaged` cho client biết đang ở chế độ nào.
    let managed = false;
    if (res.rows.some((r) => r.comp_off)) {
      const month = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 7);
      managed = (await loadOvertimeCompPolicy(pool, tenantId, month)).policy.fundEnabled;
    }
    return {
      data: res.rows.map((row) => ({
        ...this.mapLeaveType(row),
        ...(row.comp_off ? { compOffManaged: managed } : {}),
      })),
      meta: {
        total: res.rows.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  @Post('leave-types')
  async createLeaveType(
    @Req() req: Request,
    @Body() body: CreateLeaveTypeRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    requireText(body.code, 'code', 50);
    requireText(body.name, 'name', 255);
    if ((body as { isAnnual?: unknown }).isAnnual === true)
      throw new BadRequestException(ANNUAL_ONLY_MESSAGE);
    if (
      body.negativeLimit !== undefined &&
      (!Number.isFinite(body.negativeLimit) ||
        body.negativeLimit < 0 ||
        body.negativeLimit > 366)
    )
      throw new BadRequestException('Hạn mức âm phép không hợp lệ');
    const payrollCategory = leavePayrollCategoryInput(body.payrollCategory);
    const res = await pool
      .query(
        `INSERT INTO hrm_schema.leave_types (
        tenant_id, code, name, unit, paid, requires_attachment, carryover_allowed,
        max_carryover_days, carryover_expiry_month, active, deduct_balance, negative_limit${payrollCategory ? ', payroll_category' : ''}
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12${payrollCategory ? ', $13' : ''})
      RETURNING *`,
        [
        tenantId,
        body.code,
        body.name,
        body.unit || 'DAYS',
        body.paid ?? true,
        body.requiresAttachment ?? false,
        body.carryoverAllowed ?? false,
        body.maxCarryoverDays ?? 0,
        body.carryoverExpiryMonth ?? 3,
        body.active ?? true,
        // Chỉ lý do phép năm trừ quỹ phép, và chỉ được đặt tại PUT /annual-leave-policy:
        // lý do tạo mới luôn không trừ quỹ (bất kể deductBalance gửi lên).
        false,
        body.negativeLimit ?? 0,
        // Nhóm tính lương chỉ ghi khi có chọn (bỏ trống = tự động, cột NULL như loại nghỉ cũ).
        ...(payrollCategory ? [payrollCategory] : []),
      ],
      )
      .catch(rethrowDuplicateLeaveCode);
    await lifecycleAudit(pool, tenantId, principal.userId, 'LEAVE_TYPE_CREATED', res.rows[0].id, {
      after: { id: res.rows[0].id, code: res.rows[0].code, name: res.rows[0].name },
    });
    const existing = await pool.query(
      `SELECT id,code,name FROM hrm_schema.leave_types WHERE tenant_id=$1 AND deleted_at IS NULL AND id<>$2`,
      [tenantId, res.rows[0].id],
    );
    return {
      data: this.mapLeaveType(res.rows[0]),
      meta: {
        requestId: req.headers['x-request-id'] as string,
        similarTo: existing.rows
          .filter((t) => areSimilarLeaveNames(t.name, body.name))
          .map((t) => ({ id: t.id, code: t.code, name: t.name })),
      },
    };
  }

  @Patch('leave-types/:id')
  async updateLeaveType(
    @Req() req: Request,
    @Param('id') id: string,
    @Body()
    body: UpdateLeaveTypeRequest & {
      expectedUpdatedAt?: string;
      reason?: string;
      /** Không được đổi tại đây: chỉ `PUT /annual-leave-policy` đặt lý do phép năm. */
      isAnnual?: boolean;
    },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    requireUuid(id, 'Loại nghỉ');
    requireText(body.reason, 'Lý do', 1000);
    if (body.name !== undefined) requireText(body.name, 'Tên loại nghỉ', 255);
    for (const n of [body.negativeLimit, body.maxCarryoverDays])
      if (n !== undefined && (!Number.isFinite(n) || n < 0 || n > 366))
        throw new BadRequestException('Hạn mức phép phải từ 0 đến 366');
    if (
      body.carryoverExpiryMonth !== undefined &&
      (!Number.isInteger(body.carryoverExpiryMonth) ||
        body.carryoverExpiryMonth < 1 ||
        body.carryoverExpiryMonth > 12)
    )
      throw new BadRequestException('Tháng hết hạn phải từ 1 đến 12');
    for (const flag of [
      body.paid,
      body.requiresAttachment,
      body.carryoverAllowed,
      body.active,
      body.deductBalance,
    ])
      if (flag !== undefined && typeof flag !== 'boolean')
        throw new BadRequestException('Cấu hình loại nghỉ không hợp lệ');
    const payrollCategory = leavePayrollCategoryInput(body.payrollCategory);
    return hrmTransaction(pool, async (db) => {
      await lockAccrualConfiguration(db, tenantId);
      const before = (
        await db.query(
          'SELECT * FROM hrm_schema.leave_types WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE',
          [tenantId, id],
        )
      ).rows[0];
      if (!before) throw new NotFoundException('Không tìm thấy loại nghỉ');
      assertLifecycleVersion(before, body.expectedUpdatedAt);
      const isAnnual = Boolean(before.is_annual);
      if (body.isAnnual !== undefined && body.isAnnual !== isAnnual)
        throw new BadRequestException(ANNUAL_ONLY_MESSAGE);
      const isCompOff = Boolean(before.comp_off);
      if (isCompOff) {
        // Lý do nghỉ bù mặc định: luôn có lương, không trừ quỹ phép năm (số dư lấy từ quỹ nghỉ bù), không chuyển năm sau.
        // Tenant được ngừng hoặc dùng lại, nhưng không được xóa.
        if (body.paid === false)
          throw new ConflictException('Lý do nghỉ bù luôn có lương');
        if (body.carryoverAllowed === true)
          throw new ConflictException('Nghỉ bù dùng quỹ nghỉ bù, không dùng chuyển phép sang năm sau');
      }
      if (isAnnual) {
        // Lý do phép năm là duy nhất của tenant: luôn có lương, trừ quỹ và không chuyển phép sang năm sau.
        // Tenant được ngừng hoặc dùng lại, nhưng không được xóa.
        if (body.paid === false || body.deductBalance === false)
          throw new ConflictException(
            'Lý do phép năm luôn có lương và trừ quỹ phép',
          );
        if (
          body.carryoverAllowed === true ||
          (body.maxCarryoverDays !== undefined && body.maxCarryoverDays !== 0)
        )
          throw new ConflictException(
            'Phép năm không chuyển sang năm sau (số ngày chuyển luôn là 0)',
          );
      }
      if (body.paid !== undefined && body.paid !== before.paid) {
        if (
          (
            await db.query(
              'SELECT id FROM hrm_schema.leave_requests WHERE tenant_id=$1 AND leave_type_id=$2 LIMIT 1',
              [tenantId, id],
            )
          ).rowCount
        )
          throw new ConflictException(
            'Loại nghỉ đã có đơn; tạo loại mới để đổi chế độ hưởng lương hoặc trừ quỹ.',
          );
      }
      // Chỉ lý do phép năm (có lương) trừ quỹ phép; các lý do khác luôn không trừ, ép phía server.
      // Phép năm không chuyển sang năm sau: ép tắt chuyển phép ở DB, bất kể client gửi gì.
      const deductBalance = isAnnual && (body.paid ?? before.paid) !== false;
      const carryoverAllowed = isAnnual ? false : body.carryoverAllowed;
      const maxCarryoverDays = isAnnual ? 0 : body.maxCarryoverDays;
      const row = (
        await db.query(
          `UPDATE hrm_schema.leave_types SET name=COALESCE($3,name),paid=COALESCE($4,paid),requires_attachment=COALESCE($5,requires_attachment),carryover_allowed=COALESCE($6,carryover_allowed),max_carryover_days=COALESCE($7,max_carryover_days),carryover_expiry_month=COALESCE($8,carryover_expiry_month),active=COALESCE($9,active),deduct_balance=$10,negative_limit=COALESCE($11,negative_limit)${payrollCategory !== undefined ? ',payroll_category=$12::varchar' : ''},updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond') WHERE tenant_id=$1 AND id=$2 RETURNING *`,
          [
            tenantId,
            id,
            body.name,
            body.paid,
            body.requiresAttachment,
            carryoverAllowed,
            maxCarryoverDays,
            body.carryoverExpiryMonth,
            body.active,
            deductBalance,
            body.negativeLimit,
            // Chỉ đổi nhóm tính lương khi client gửi trường này (null = về tự động).
            ...(payrollCategory !== undefined ? [payrollCategory] : []),
          ],
        )
      ).rows[0];
      // Nhóm tính lương đổi: lần tính lương chưa chốt có đơn nghỉ loại này trong kỳ phải tính lại (lần đã chốt giữ nguyên).
      if ((row.payroll_category ?? null) !== (before.payroll_category ?? null))
        await db.query(
          `UPDATE hrm_schema.payroll_runs r SET status='DRAFT',calculated_at=NULL,updated_at=GREATEST(clock_timestamp(),r.updated_at+interval '1 millisecond')
             FROM hrm_schema.payroll_periods p
            WHERE p.id=r.payroll_period_id AND p.tenant_id=r.tenant_id AND r.tenant_id=$1 AND r.status NOT IN ('DRAFT','FINALIZED','CANCELLED')
              AND EXISTS (SELECT 1 FROM hrm_schema.leave_requests q WHERE q.tenant_id=r.tenant_id AND q.leave_type_id=$2 AND q.status='APPROVED'
                           AND q.from_date<=p.to_date AND q.to_date>=p.from_date)`,
          [tenantId, id],
        );
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'LEAVE_TYPE_UPDATED',
        id,
        { before, after: row, reason: body.reason },
      );
      return { data: this.mapLeaveType(row) };
    });
  }
  @Delete('leave-types/:id')
  async deleteLeaveType(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body?: { expectedUpdatedAt?: string; reason?: string },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    requireUuid(id, 'Loại nghỉ');
    return hrmTransaction(pool, async (db) => {
      await lockAccrualConfiguration(db, tenantId);
      const before = (
        await db.query(
          'SELECT * FROM hrm_schema.leave_types WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE',
          [tenantId, id],
        )
      ).rows[0];
      if (!before) throw new NotFoundException('Không tìm thấy loại nghỉ');
      if (body?.expectedUpdatedAt) {
        assertLifecycleVersion(before, body.expectedUpdatedAt);
      }
      if (before.is_annual || before.comp_off) {
        // Lý do mặc định có xử lý riêng (phép năm, nghỉ bù): không xóa, kể cả xóa mềm; chỉ ngừng sử dụng.
        throw new ConflictException(
          `Lý do "${before.name}" là lý do mặc định của hệ thống nên không xóa được. Dùng "Ngừng" nếu tổ chức không áp dụng.`,
        );
      }

      const hasRequests =
        Number(
          (
            await db.query(
              'SELECT id FROM hrm_schema.leave_requests WHERE tenant_id=$1 AND leave_type_id=$2 LIMIT 1',
              [tenantId, id],
            )
          ).rowCount ?? 0,
        ) > 0;

      const hasBalances =
        Number(
          (
            await db.query(
              'SELECT 1 FROM hrm_schema.leave_balances WHERE tenant_id=$1 AND leave_type_id=$2 AND (remaining <> 0 OR pending <> 0 OR used <> 0 OR opening_balance <> 0 OR accrued <> 0) LIMIT 1',
              [tenantId, id],
            )
          ).rowCount ?? 0,
        ) > 0;

      const inUse = hasRequests || hasBalances;
      if (inUse) {
        if (before.active) {
          await db.query(
            `UPDATE hrm_schema.leave_types SET name=COALESCE($3,name),paid=COALESCE($4,paid),requires_attachment=COALESCE($5,requires_attachment),carryover_allowed=COALESCE($6,carryover_allowed),max_carryover_days=COALESCE($7,max_carryover_days),carryover_expiry_month=COALESCE($8,carryover_expiry_month),active=$9,deduct_balance=$10,negative_limit=COALESCE($11,negative_limit),updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond') WHERE tenant_id=$1 AND id=$2 RETURNING *`,
            [
              tenantId,
              id,
              null,
              null,
              null,
              null,
              null,
              null,
              false,
              false,
              null,
            ],
          );
          await db.query(
            `INSERT INTO hrm_schema.audit_log (tenant_id, actor_id, action, entity_id, detail)
             VALUES ($1, $2, $3, $4, $5)`,
            [
              tenantId,
              principal.userId,
              'LEAVE_TYPE_DEACTIVATED',
              id,
              JSON.stringify({
                before: { id, code: before.code, name: before.name },
                reason: body?.reason || 'Ngừng sử dụng khi xóa lý do đã phát sinh dữ liệu',
              }),
            ],
          );
        }
        return {
          data: { id, deleted: false, active: false, code: before.code },
          message: `Lý do nghỉ "${before.name}" đã phát sinh dữ liệu (đơn nghỉ/sổ phép) nên chỉ được chuyển sang ngừng sử dụng.`,
        };
      }

      await db.query(
        `UPDATE hrm_schema.leave_types SET name=COALESCE($3,name),paid=COALESCE($4,paid),requires_attachment=COALESCE($5,requires_attachment),carryover_allowed=COALESCE($6,carryover_allowed),max_carryover_days=COALESCE($7,max_carryover_days),carryover_expiry_month=COALESCE($8,carryover_expiry_month),active=$9,deduct_balance=$10,negative_limit=COALESCE($11,negative_limit),updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond') WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [
          tenantId,
          id,
          null,
          null,
          null,
          null,
          null,
          null,
          false,
          false,
          null,
        ],
      );
      await db.query(
        `UPDATE hrm_schema.leave_types SET deleted_at=now(), active=false WHERE tenant_id=$1 AND id=$2`,
        [tenantId, id],
      );
      // Cách duyệt của đơn nghỉ gắn theo mã loại: gỡ liên kết để loại mới tạo lại cùng mã không thừa hưởng cấu hình cũ.
      await db.query(
        `UPDATE hrm_schema.request_procedure_bindings SET is_active=false, updated_at=now(), updated_by=$3
          WHERE tenant_id=$1 AND request_kind='leave' AND sub_type_code=$2 AND is_active`,
        [tenantId, before.code, principal.userId],
      );
      await db.query(
        `INSERT INTO hrm_schema.audit_log (tenant_id, actor_id, action, entity_id, detail)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          tenantId,
          principal.userId,
          'LEAVE_TYPE_DELETED',
          id,
          JSON.stringify({
            before: { id, code: before.code, name: before.name },
            reason: body?.reason || 'Xóa lý do nghỉ chưa phát sinh dữ liệu',
          }),
        ],
      );
      return {
        data: { id, deleted: true, active: false, code: before.code },
        message: `Đã xóa lý do nghỉ "${before.name}".`,
      };
    });
  }

  // --------------------------------------------------------------------------
  // Accrual Schedule APIs (P2_S3_HRM_API.md § 13.2)
  // --------------------------------------------------------------------------

  @Get('leave-types/:leaveTypeId/accrual-schedules')
  async listAccrualSchedules(
    @Req() req: Request,
    @Param('leaveTypeId') leaveTypeId: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.leave.read');
    const res = await pool.query(
      `SELECT s.*, COALESCE((SELECT jsonb_agg(jsonb_build_object('minYears',t.min_years,'bonusDays',t.bonus_days) ORDER BY t.min_years)
                FROM hrm_schema.leave_seniority_tiers t WHERE t.tenant_id=s.tenant_id AND t.schedule_id=s.id),'[]'::jsonb) AS seniority_tiers
       FROM hrm_schema.leave_accrual_schedules s WHERE s.tenant_id = $1 AND s.leave_type_id = $2 ORDER BY s.effective_from DESC`,
      [tenantId, leaveTypeId],
    );
    return {
      data: res.rows.map((row) => this.mapAccrualSchedule(row)),
      meta: {
        total: res.rows.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  @Post('leave-types/:leaveTypeId/accrual-schedules')
  async createAccrualSchedule(
    @Req() req: Request,
    @Param('leaveTypeId') leaveTypeId: string,
    @Body() body: CreateLeaveAccrualScheduleRequest,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    requireUuid(leaveTypeId, 'leaveTypeId');
    validateAccrualSchedule(body);
    const res = await hrmTransaction(pool, async (db) => {
      await lockAccrualConfiguration(db, tenantId);
      const type = await db.query(
        `SELECT id,is_annual FROM hrm_schema.leave_types WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
        [tenantId, leaveTypeId],
      );
      if (!type.rowCount)
        throw new NotFoundException('Không tìm thấy loại nghỉ');
      if (!type.rows[0].is_annual)
        throw new ConflictException(ANNUAL_ONLY_MESSAGE);
      return insertAccrualSchedule(db, tenantId, leaveTypeId, body);
    });
    return {
      data: this.mapAccrualSchedule(res),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Patch('leave-types/:leaveTypeId/accrual-schedules/:id')
  async updateAccrualSchedule(
    @Req() req: Request,
    @Param('leaveTypeId') typeId: string,
    @Param('id') id: string,
    @Body() body: AccrualMutation,
  ) {
    return this.changeAccrualSchedule(req, typeId, id, body, 'edit');
  }
  @Delete('leave-types/:leaveTypeId/accrual-schedules/:id')
  async deleteAccrualSchedule(
    @Req() req: Request,
    @Param('leaveTypeId') typeId: string,
    @Param('id') id: string,
    @Body() body: AccrualMutation,
  ) {
    return this.changeAccrualSchedule(req, typeId, id, body, 'delete');
  }
  @Post('leave-types/:leaveTypeId/accrual-schedules/:id/version')
  async versionAccrualSchedule(
    @Req() req: Request,
    @Param('leaveTypeId') typeId: string,
    @Param('id') id: string,
    @Body() body: AccrualMutation,
  ) {
    return this.changeAccrualSchedule(req, typeId, id, body, 'version');
  }
  @Post('leave-types/:leaveTypeId/accrual-schedules/:id/deactivate')
  async deactivateAccrualSchedule(
    @Req() req: Request,
    @Param('leaveTypeId') typeId: string,
    @Param('id') id: string,
    @Body() body: AccrualMutation,
  ) {
    return this.changeAccrualSchedule(req, typeId, id, body, 'deactivate');
  }
  private async changeAccrualSchedule(
    req: Request,
    typeId: string,
    id: string,
    body: AccrualMutation,
    action: 'edit' | 'delete' | 'version' | 'deactivate',
  ) {
    requireUuid(typeId, 'Loại nghỉ');
    requireUuid(id, 'Lịch cộng phép');
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    const row = await hrmTransaction(pool, async (db) => {
      // Sửa/tạo phiên bản lịch chỉ cho lý do phép năm; kết thúc hoặc xoá lịch cũ vẫn được phép để dọn dữ liệu.
      if (action === 'edit' || action === 'version') {
        await lockAccrualConfiguration(db, tenantId);
        await assertAnnualLeaveType(db, tenantId, typeId);
      }
      return mutateAccrualSchedule(
        db,
        tenantId,
        principal.userId,
        typeId,
        id,
        body,
        action,
      );
    });
    return { data: action === 'delete' ? row : this.mapAccrualSchedule(row) };
  }

  // --------------------------------------------------------------------------
  // Leave Balance & Ledger APIs (P2_S3_HRM_API.md § 14)
  // --------------------------------------------------------------------------

  /**
   * Quỹ phép = danh sách nhân viên của một năm (kiểu `HrmLeaveBalanceListItem`).
   * `annual_only=1`: chỉ lý do phép năm, MỘT dòng cho mỗi nhân viên đang làm việc (chưa có quỹ năm đó thì
   * dòng mặc định toàn 0 với `hasBalance=false`); tenant chưa có phép năm thì mảng rỗng.
   * Mặc định giữ hành vi cũ (mọi dòng quỹ đã có, mọi lý do).
   */
  @Get('leave-balances')
  async listAllLeaveBalances(
    @Req() req: Request,
    @Query('year') yearStr?: string,
    @Query('employee_id') employeeId?: string,
    @Query('annual_only') annualOnlyStr?: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.leave.read');
    const year = parseInt(yearStr || '', 10) || new Date().getFullYear();
    const annualOnly = annualOnlyStr === '1' || annualOnlyStr === 'true';
    const res = await hrmTransaction(pool, async (db) => {
      const raw = annualOnly
        ? // Một dòng cho mỗi nhân viên đang làm việc của lý do phép năm; chưa có quỹ năm đó thì dòng mặc định toàn 0.
          await db.query(
            `SELECT COALESCE(lb.id::text, '') AS id, lt.tenant_id, e.employee_id, lt.id AS leave_type_id, $2::int AS year,
              COALESCE(lb.opening_balance, 0) AS opening_balance, COALESCE(lb.accrued, 0) AS accrued,
              COALESCE(lb.used, 0) AS used, COALESCE(lb.pending, 0) AS pending,
              COALESCE(lb.adjusted, 0) AS adjusted, COALESCE(lb.remaining, 0) AS remaining,
              COALESCE(lb.seniority_days, 0) AS seniority_days, COALESCE(lb.carryover_remaining, 0) AS carryover_remaining,
              lb.carryover_expiry_date, COALESCE(lb.max_negative_allowed, 2.0) AS max_negative_allowed,
              COALESCE(lb.created_at, now()) AS created_at, COALESCE(lb.updated_at, now()) AS updated_at,
              (lb.id IS NOT NULL) AS has_balance,
              lt.name AS leave_type_name, lt.code AS leave_type_code,
              e.full_name AS employee_name, e.employee_code, e.department_name AS department,
              COALESCE((SELECT sum(x.days_changed) FROM hrm_schema.leave_transactions x
                 WHERE x.tenant_id = lt.tenant_id AND x.employee_id = e.employee_id
                   AND x.leave_type_id = lt.id AND x.balance_year = $2::int
                   AND x.transaction_type = 'SENIORITY_ACCRUAL'), 0) AS seniority_accrued,
              (c.amount - c.used - c.reserved - c.expired) AS carryover_open,
              c.expires_on AS carryover_expires_on
       FROM hrm_schema.leave_types lt
       JOIN hrm_schema.employee_directory e ON e.tenant_id = lt.tenant_id AND e.deleted_at IS NULL
         AND e.employment_status NOT IN ('RESIGNED', 'TERMINATED')
       LEFT JOIN hrm_schema.leave_balances lb ON lb.tenant_id = lt.tenant_id AND lb.employee_id = e.employee_id
         AND lb.leave_type_id = lt.id AND lb.year = $2::int
       LEFT JOIN hrm_schema.leave_carryovers c ON c.tenant_id = lt.tenant_id AND c.employee_id = e.employee_id
         AND c.leave_type_id = lt.id AND c.target_year = $2::int
       WHERE lt.tenant_id = $1 AND lt.is_annual AND lt.deleted_at IS NULL
         AND ($3::uuid IS NULL OR e.employee_id = $3)
       ORDER BY e.full_name ASC, e.employee_id ASC`,
            [tenantId, year, employeeId || null],
          )
        : await db.query(
            `SELECT lb.*, lt.name as leave_type_name, lt.code as leave_type_code,
              e.full_name as employee_name, e.employee_code, e.department_name AS department,
              COALESCE((SELECT sum(x.days_changed) FROM hrm_schema.leave_transactions x
                 WHERE x.tenant_id = lb.tenant_id AND x.employee_id = lb.employee_id
                   AND x.leave_type_id = lb.leave_type_id AND x.balance_year = lb.year
                   AND x.transaction_type = 'SENIORITY_ACCRUAL'), 0) AS seniority_accrued,
              (c.amount - c.used - c.reserved - c.expired) AS carryover_open,
              c.expires_on AS carryover_expires_on
       FROM hrm_schema.leave_balances lb
       JOIN hrm_schema.leave_types lt ON lb.leave_type_id = lt.id
       JOIN hrm_schema.employee_directory e ON lb.employee_id = e.employee_id AND e.tenant_id = lb.tenant_id
       LEFT JOIN hrm_schema.leave_carryovers c ON c.tenant_id = lb.tenant_id AND c.employee_id = lb.employee_id
         AND c.leave_type_id = lb.leave_type_id AND c.target_year = lb.year
       WHERE lb.tenant_id = $1 AND lb.year = $2
         AND ($3::uuid IS NULL OR lb.employee_id = $3)
       ORDER BY e.full_name ASC`,
            [tenantId, year, employeeId || null],
          );
      return { rows: await enrichLeaveBalances(db, tenantId, raw.rows) };
    });
    return {
      data: res.rows.map((row) => {
        const hasPolicy = row.projected_entitlement != null;
        const accruedNum = Number(row.accrued || 0);
        const openingNum = Number(row.opening_balance || 0);
        const adjustedNum = Number(row.adjusted || 0);
        const usedNum = Number(row.used || 0);

        // Định mức năm tính từ công thức theo ngày ký HĐLĐ hoặc từ số đã ghi sổ
        const baseDays =
          hasPolicy && accruedNum === 0
            ? Number(row.projected_entitlement)
            : Math.max(
                accruedNum,
                hasPolicy ? Number(row.projected_entitlement) : 0,
              );

        const entitlement =
          Math.round((openingNum + baseDays + adjustedNum) * 100) / 100;

        // `entitlement` là định mức cả năm; "Còn lại" là số dùng được hiện tại, cùng số với Bàn làm việc và form xin nghỉ.
        const remaining = displayedRemainingDays(row, entitlement, usedNum);

        const hasBalance = row.has_balance !== false || hasPolicy;

        return {
          ...this.mapBalance(row),
          entitlement,
          remaining,
          // Chuyển từ năm trước (đã nằm trong entitlement); phần còn dùng được và hạn dùng lấy từ leave_carryovers.
          carryover: Math.round(openingNum * 100) / 100,
          carryoverRemaining:
            row.carryover_open == null
              ? Number(row.carryover_remaining || 0)
              : Math.max(0, Math.round(Number(row.carryover_open) * 100) / 100),
          carryoverExpiryDate: row.carryover_expires_on
            ? isoDate(row.carryover_expires_on)
            : row.carryover_expiry_date
              ? String(row.carryover_expiry_date)
              : null,
          hasBalance,
          seniorityAccrued:
            Math.round(
              Math.max(
                Number(row.seniority_accrued || 0),
                Number(row.projected_seniority || row.seniority_days || 0),
              ) * 100,
            ) / 100,
          seniorityDays:
            Math.round(
              Math.max(
                Number(row.seniority_days || 0),
                Number(row.projected_seniority || 0),
              ) * 100,
            ) / 100,
          adjusted: Math.round(Number(row.adjusted || 0) * 100) / 100,
          leaveTypeName: row.leave_type_name as string,
          leaveTypeCode: row.leave_type_code as string,
          employeeName: row.employee_name as string,
          employeeCode: row.employee_code as string,
          department: row.department as string | null,
        };
      }),
      meta: {
        total: res.rows.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  @Get('leave-transactions')
  async listAllLeaveTransactions(
    @Req() req: Request,
    @Query('employee_id') employeeId?: string,
    @Query('leave_type_id') leaveTypeId?: string,
    @Query('year') yearStr?: string,
    @Query('types') typesStr?: string,
    @Query('annual') annualStr?: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.leave.read');
    // Lọc theo năm của quỹ phép (balance_year); bỏ trống thì lấy mọi năm.
    const year = /^\d{4}$/.test(yearStr || '') ? Number(yearStr) : null;
    // Lọc theo loại giao dịch (ví dụ ADJUSTMENT,REVERSAL) và chỉ phép năm (annual=1).
    const types = (typesStr ?? '')
      .split(',')
      .map((t) => t.trim())
      .filter((t) => /^[A-Z_]+$/.test(t));
    const annualOnly = annualStr === '1';
    const res = await pool.query(
      `SELECT lt.*, ltypes.name as leave_type_name, ltypes.code as leave_type_code,
              e.full_name as employee_name, e.employee_code, e.department_name AS department,
              CASE WHEN lt.actor_id IS NULL THEN NULL ELSE COALESCE(
                (SELECT ad.employee_code||' · '||ad.full_name FROM hrm_schema.employee_directory ad
                   WHERE ad.tenant_id = lt.tenant_id AND (ad.user_id = lt.actor_id OR ad.employee_id = lt.actor_id) LIMIT 1),
                (SELECT COALESCE(NULLIF(u.full_name,''), u.email) FROM core_schema.users u WHERE u.id = lt.actor_id),
                'Người dùng không còn tồn tại') END AS actor_label,
              (SELECT u.email FROM core_schema.users u
                WHERE u.id = lt.actor_id
                   OR u.id = (SELECT ad.user_id FROM hrm_schema.employee_directory ad
                               WHERE ad.tenant_id = lt.tenant_id AND ad.employee_id = lt.actor_id LIMIT 1)
                LIMIT 1) AS actor_email
       FROM hrm_schema.leave_transactions lt
       JOIN hrm_schema.leave_types ltypes ON lt.leave_type_id = ltypes.id
       JOIN hrm_schema.employee_directory e ON lt.employee_id = e.employee_id AND e.tenant_id = lt.tenant_id
       WHERE lt.tenant_id = $1
         AND ($2::uuid IS NULL OR lt.employee_id = $2)
         AND ($3::uuid IS NULL OR lt.leave_type_id = $3)
         AND ($4::int IS NULL OR lt.balance_year = $4)
         AND (cardinality($5::text[]) = 0 OR lt.transaction_type = ANY($5::text[]))
         AND (NOT $6::boolean OR ltypes.is_annual)
       ORDER BY lt.created_at DESC`,
      [tenantId, employeeId || null, leaveTypeId || null, year, types, annualOnly],
    );
    return {
      data: res.rows.map((row) => ({
        ...this.mapTransaction(row),
        actorLabel: (row.actor_label as string | null) ?? null,
        actorEmail: (row.actor_email as string | null) ?? null,
        triggerSource: (row.trigger_source as 'MANUAL' | 'AUTOMATION' | null) ?? null,
        leaveTypeName: row.leave_type_name as string,
        leaveTypeCode: row.leave_type_code as string,
        employeeName: row.employee_name as string,
        employeeCode: row.employee_code as string,
        department: row.department as string | null,
      })),
      meta: {
        total: res.rows.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  @Post('leave-adjustments')
  async adjustLeaveBalance(
    @Req() req: Request,
    @Body()
    body: {
      employeeId: string;
      leaveTypeId: string;
      daysAdjusted: number;
      reason: string;
      year?: number;
      operationId?: string;
    },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    const year = body.year || new Date().getFullYear();
    const operationKey = body.operationId
      ? `adjust:${requireUuid(body.operationId, 'operationId')}`
      : null;
    requireText(body.reason, 'reason', 2000);
    // Điều chỉnh phép bắt buộc gắn với tài khoản thực hiện để truy vết.
    if (!principal.userId)
      throw new BadRequestException('Không xác định được tài khoản thực hiện điều chỉnh');
    if (
      !Number.isInteger(year) ||
      year < 2000 ||
      year > 2200 ||
      !Number.isFinite(body.daysAdjusted) ||
      body.daysAdjusted === 0 ||
      Math.abs(body.daysAdjusted) > 366
    )
      throw new BadRequestException(
        'Năm hoặc số lượng điều chỉnh không hợp lệ',
      );
    const row = await hrmTransaction(pool, async (db) => {
      if (operationKey) {
        await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, [
          `${tenantId}:${operationKey}`,
        ]);
        const prior = await db.query(
          `SELECT * FROM hrm_schema.leave_transactions WHERE tenant_id=$1 AND operation_key=$2`,
          [tenantId, operationKey],
        );
        const previous = prior.rows[0];
        if (previous) {
          if (
            previous.employee_id !== body.employeeId ||
            previous.leave_type_id !== body.leaveTypeId ||
            Number(previous.days_changed) !== body.daysAdjusted ||
            previous.note !== body.reason ||
            previous.balance_year !== year
          )
            throw new BadRequestException(
              'Mã thao tác đã dùng cho nội dung điều chỉnh khác',
            );
          return previous;
        }
      }
      return applyLeaveAdjustment(db, tenantId, principal.userId, {
        employeeId: body.employeeId,
        leaveTypeId: body.leaveTypeId,
        daysAdjusted: body.daysAdjusted,
        reason: body.reason,
        year,
        operationKey,
      });
    });
    return { data: this.mapTransaction(row) };
  }

  /** Import điều chỉnh quỹ phép năm hàng loạt từ Excel; mỗi dòng ghi một giao dịch ADJUSTMENT có tài khoản thực hiện. */
  @Post('leave-adjustments/import')
  async importLeaveAdjustments(@Req() req: Request, @Body() body: ImportHrmLeaveRequest) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.leave.manage');
    return {
      data: await hrmTransaction(pool, (db) => importLeaveAdjustmentRows(db, tenantId, principal.userId, body)),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('leave-transactions/:id/reverse')
  async reverseLeaveAdjustment(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { reason: string },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    requireUuid(id, 'Giao dịch');
    const reason = requireText(body.reason, 'Lý do đảo điều chỉnh', 2000);
    const row = await hrmTransaction(pool, async (db) => {
      const tx = (
        await db.query(
          'SELECT * FROM hrm_schema.leave_transactions WHERE tenant_id=$1 AND id=$2',
          [tenantId, id],
        )
      ).rows[0];
      if (!tx)
        throw new NotFoundException('Không tìm thấy giao dịch trong tenant');
      if (tx.transaction_type !== 'ADJUSTMENT' || !tx.balance_year)
        throw new BadRequestException(
          'Chỉ đảo giao dịch điều chỉnh thủ công có năm quỹ; giao dịch đơn từ phải hủy hiệu lực đơn gốc.',
        );
      await lockEmployee(db, tenantId, tx.employee_id);
      const key = `reverse-adjustment:${id}`;
      const prior = (
        await db.query(
          'SELECT * FROM hrm_schema.leave_transactions WHERE tenant_id=$1 AND operation_key=$2',
          [tenantId, key],
        )
      ).rows[0];
      if (prior) return prior;
      const type = (
        await db.query(
          'SELECT CASE WHEN is_annual THEN 0 ELSE negative_limit END AS negative_limit FROM hrm_schema.leave_types WHERE tenant_id=$1 AND id=$2',
          [tenantId, tx.leave_type_id],
        )
      ).rows[0];
      const balance = await ensureLeaveBalance(
        db,
        tenantId,
        tx.employee_id,
        tx.leave_type_id,
        tx.balance_year,
      );
      const delta = -Number(tx.days_changed);
      const usable = await unpostedUsableEntitlement(
        db,
        tenantId,
        tx.employee_id,
        tx.leave_type_id,
        tx.balance_year,
        Number(balance.accrued),
        isoDate((await db.query('SELECT CURRENT_DATE AS today')).rows[0].today),
      );
      const reserved = await pendingReservedDays(
        db,
        tenantId,
        tx.employee_id,
        tx.leave_type_id,
        tx.balance_year,
      );
      if (
        Number(balance.remaining) + usable.extra + delta - reserved <
        -Number(type.negative_limit) - 0.005
      )
        throw new ConflictException(
          'Quỹ đã dùng hoặc giữ chỗ; đảo điều chỉnh sẽ vượt hạn mức âm phép.',
        );
      const updated = await applyLeaveDelta(db, tenantId, balance.id, {
        adjusted: delta,
        remaining: delta,
      });
      const reversal = (
        await db.query(
          `INSERT INTO hrm_schema.leave_transactions(tenant_id,employee_id,leave_type_id,transaction_type,days_changed,balance_after,note,balance_year,actor_id,operation_key) VALUES($1,$2,$3,'REVERSAL',$4,$5,$6,$7,$8,$9) RETURNING *`,
          [
            tenantId,
            tx.employee_id,
            tx.leave_type_id,
            delta,
            updated.remaining,
            `Đảo ${id}: ${reason}`,
            tx.balance_year,
            principal.userId,
            key,
          ],
        )
      ).rows[0];
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'LEAVE_ADJUSTMENT_REVERSED',
        id,
        { reason, reversalId: reversal.id, original: tx },
      );
      return reversal;
    });
    return { data: this.mapTransaction(row) };
  }

  // --------------------------------------------------------------------------
  // Annual leave entitlement & termination settlement
  // --------------------------------------------------------------------------

  @Get('leave-entitlements/preview')
  async previewEntitlements(
    @Req() req: Request,
    @Query('leave_type_id') leaveTypeId: string,
    @Query('year') yearStr?: string,
    @Query('employee_id') employeeId?: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.leave.read');
    requireUuid(leaveTypeId, 'leave_type_id');
    if (employeeId) requireUuid(employeeId, 'employee_id');
    const year = parseInt(yearStr || '', 10) || new Date().getFullYear();
    const data = await hrmTransaction(pool, async (db) => {
      const employees = await db.query(
        `SELECT e.employee_id,e.employee_code,e.full_name FROM hrm_schema.employee_directory e
         JOIN hrm_schema.employee_profiles p ON p.tenant_id=e.tenant_id AND p.employee_id=e.employee_id
         WHERE e.tenant_id=$1 AND p.deleted_at IS NULL AND ($2::uuid IS NULL OR e.employee_id=$2)
           AND (p.inactive_from IS NULL OR p.inactive_from>make_date($3,1,1)) ORDER BY e.employee_code LIMIT 500`,
        [tenantId, employeeId || null, year],
      );
      const today = isoDate(
        (await db.query('SELECT CURRENT_DATE AS today')).rows[0].today,
      );
      const currentYear = Number(today.slice(0, 4));
      const throughMonth =
        year < currentYear
          ? 12
          : year > currentYear
            ? 0
            : Number(today.slice(5, 7));
      const pendingReserved = await db.query(
        `SELECT r.employee_id,COALESCE(sum(d.quantity),0)::float AS days
           FROM hrm_schema.leave_request_days d
           JOIN hrm_schema.leave_requests r ON r.id=d.request_id AND r.tenant_id=d.tenant_id
          WHERE r.tenant_id=$1 AND r.leave_type_id=$2 AND r.status='PENDING'
            AND extract(year FROM d.work_date)::int=$3
            AND r.employee_id = ANY($4::uuid[])
          GROUP BY r.employee_id`,
        [
          tenantId,
          leaveTypeId,
          year,
          employees.rows.map((employee) => employee.employee_id),
        ],
      );
      const pendingByEmployee = new Map(
        pendingReserved.rows.map((row) => [
          String(row.employee_id),
          Number(row.days),
        ]),
      );
      const rows = [];
      for (const employee of employees.rows) {
        const ent = await employeeEntitlement(
          db,
          tenantId,
          employee.employee_id,
          leaveTypeId,
          year,
        );
        const balance = (
          await db.query(
            `SELECT * FROM hrm_schema.leave_balances WHERE tenant_id=$1 AND employee_id=$2 AND leave_type_id=$3 AND year=$4`,
            [tenantId, employee.employee_id, leaveTypeId, year],
          )
        ).rows[0];
        const projected = sumEntitlement(ent.months);
        const toDate = sumEntitlement(ent.months, throughMonth);
        const remaining = Number(balance?.remaining ?? 0),
          accrued = Number(balance?.accrued ?? 0);
        const ifTerminated = remaining - accrued + toDate.total;
        rows.push({
          employeeId: employee.employee_id,
          employeeCode: employee.employee_code,
          employeeName: employee.full_name,
          leaveTypeId,
          year,
          signDate: ent.signDate,
          startDate: ent.startDate,
          lastWorkingDay: ent.lastWorkingDay,
          projectedEntitlement: projected.total,
          entitledToDate: toDate.total,
          seniorityDays: projected.seniority,
          seniorityTierYears: Math.max(...ent.months.map((m) => m.tierYears)),
          accruedInLedger: accrued,
          remaining,
          used: Number(balance?.used ?? 0),
          pending: pendingByEmployee.get(String(employee.employee_id)) ?? 0,
          excessIfTerminated: Math.max(
            0,
            Math.round(-ifTerminated * 100) / 100,
          ),
          unusedIfTerminated: Math.max(
            0,
            Math.round(ifTerminated * 100) / 100,
          ),
          blockers: !ent.hasPolicy
            ? ['Loại nghỉ chưa có lịch cộng phép theo ngày ký HĐ']
            : ent.signDate
              ? []
              : ['Chưa có HĐLĐ chính thức đã ký'],
        });
      }
      return rows;
    });
    return { data, meta: { total: data.length } };
  }

  @Get('employees/:employeeId/leave-settlement-preview')
  async previewSettlement(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Query('date') date: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.leave.read');
    requireUuid(employeeId, 'employeeId');
    requireDate(date, 'date');
    const data = await hrmTransaction(pool, async (db) => ({
      blockers: await settlementBlockers(db, tenantId, employeeId, date),
      lines: await computeLeaveSettlement(db, tenantId, employeeId, date),
    }));
    return { data };
  }

  @Get('leave-settlements')
  async listSettlements(
    @Req() req: Request,
    @Query('status') status?: string,
    @Query('employee_id') employeeId?: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.leave.read');
    if (employeeId) requireUuid(employeeId, 'employee_id');
    const res = await pool.query(
      `SELECT s.*, e.employee_code, e.full_name AS employee_name, t.name AS leave_type_name, p.period_code
       FROM hrm_schema.leave_settlements s
       JOIN hrm_schema.leave_types t ON t.id=s.leave_type_id AND t.tenant_id=s.tenant_id
       LEFT JOIN hrm_schema.employee_directory e ON e.tenant_id=s.tenant_id AND e.employee_id=s.employee_id
       LEFT JOIN hrm_schema.payroll_periods p ON p.tenant_id=s.tenant_id AND p.id=s.payroll_period_id
       WHERE s.tenant_id=$1 AND ($2::text IS NULL OR s.status=$2) AND ($3::uuid IS NULL OR s.employee_id=$3)
       ORDER BY s.created_at DESC LIMIT 500`,
      [tenantId, status || null, employeeId || null],
    );
    return {
      data: res.rows.map(mapSettlement),
      meta: { total: res.rowCount },
    };
  }

  @Post('leave-settlements/:id/schedule')
  async scheduleLeaveSettlement(
    @Req() req: Request,
    @Param('id') id: string,
    @Body()
    body: {
      payrollPeriodId: string | null;
      recoveryAmount?: number;
      reason: string;
    },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    const row = await hrmTransaction(pool, (db) =>
      scheduleSettlement(db, tenantId, principal.userId, id, body),
    );
    return { data: mapSettlement(row) };
  }

  @Post('leave-settlements/:id/waive')
  async waiveLeaveSettlement(
    @Req() req: Request,
    @Param('id') id: string,
    @Body('reason') reason: string,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.leave.manage',
    );
    const row = await hrmTransaction(pool, (db) =>
      waiveSettlement(db, tenantId, principal.userId, id, reason),
    );
    return { data: mapSettlement(row) };
  }

  @Get('employees/:employeeId/leave-balances')
  async getEmployeeLeaveBalances(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Query('year') yearStr?: string,
  ) {
    // Người tạo hộ (ngoài quyền đọc phép) xem được quỹ phép của nhân viên trong phạm vi để soạn đơn.
    const { pool, tenantId } = await this.ctx.getRequestContextOrProxy(
      req,
      employeeId,
      'leave',
      'hrm.leave.read',
      'hrm.self.read',
    );
    const year = parseInt(yearStr || '', 10) || new Date().getFullYear();
    const res = await hrmTransaction(pool, async (db) => {
      const rows = await listEmployeeLeaveBalanceRows(db, tenantId, employeeId, year);
      return { rows: await enrichLeaveBalances(db, tenantId, rows) };
    });
    return {
      data: res.rows.map(this.mapBalance),
      meta: {
        total: res.rows.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  @Get('employees/:employeeId/leave-transactions')
  async getEmployeeLeaveTransactions(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Query('leave_type_id') leaveTypeId?: string,
  ) {
    const { pool, tenantId } = await this.ctx.getRequestContext(
      req,
      employeeId,
      'hrm.leave.read',
      'hrm.self.read',
    );
    const res = await pool.query(
      `SELECT * FROM hrm_schema.leave_transactions
       WHERE tenant_id = $1 AND employee_id = $2 AND ($3::uuid IS NULL OR leave_type_id = $3)
       ORDER BY created_at DESC`,
      [tenantId, employeeId, leaveTypeId || null],
    );
    return {
      data: res.rows.map(this.mapTransaction),
      meta: {
        total: res.rows.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  // --------------------------------------------------------------------------
  // Leave Request APIs (P2_S3_HRM_API.md § 15)
  // --------------------------------------------------------------------------

  @Post('leave-requests')
  async createLeaveRequest(
    @Req() req: Request,
    @Body()
    body: CreateLeaveRequestPayload &
      DraftSubmission & { attributes?: Record<string, unknown> },
  ) {
    const { pool, tenantId, principal, employeeId, onBehalf } =
      await this.ctx.getProxyRequestContext(
        req,
        body.employeeId,
        'leave',
        (body as { onBehalfReason?: unknown }).onBehalfReason,
      );
    // Đơn đã hủy/từ chối trên quy trình không còn chiếm ngày: đồng bộ trước khi kiểm tra trùng.
    await syncEmployeeProcedureResults(pool, tenantId, employeeId);
    const submission = await resolveDraftSubmission(
      pool,
      tenantId,
      employeeId,
      'leave',
      body,
    );
    body = submission.body;
    const { row, link } = await submitHrmRequest(
      pool,
      this.bridge,
      {
        tenantId,
        kind: 'leave',
        draft: submission.draft,
        replaces: readReplacement(body),
        employeeId,
        initiatedBy: principal.userId,
        title: 'Đơn nghỉ phép',
        attributes: body.attributes,
      },
      async (db) => {
        // Đơn nhiều khoản: mọi khoản tạo trong giao dịch này; một khoản không hợp lệ thì không khoản nào được gửi.
        const extra = parseLeaveGroupRanges(body.extraRanges);
        return createLeaveGroup(
          db,
          tenantId,
          principal.userId,
          { ...body, employeeId },
          extra,
          {
            requestTypeLabel: 'Đơn nghỉ phép',
            afterCreate: onBehalf
              ? (row) =>
                  markOnBehalf(db, row, {
                    tenantId,
                    table: 'leave_requests',
                    kind: 'leave',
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
        ...this.mapLeaveRequest(
          await this.withLeaveType(pool, tenantId, row),
        ),
        procedureSyncStatus: link?.syncStatus ?? null,

        currentStepName: link?.currentStepName ?? null,

        currentAssigneeName: link?.currentAssigneeName ?? null,

        procedureWarnings: link?.warnings ?? [],

        procedureError: link?.lastError ?? null,
        procedureLinkId: link?.id ?? null,
      },
    };
  }

  /** Bổ sung mã, tên và cờ có lương của loại nghỉ (lý do nghỉ) cho dòng đơn không nối bảng loại nghỉ. */
  private async withLeaveType(
    pool: {
      query: (
        sql: string,
        params?: unknown[],
      ) => Promise<{ rows: Record<string, unknown>[] }>;
    },
    tenantId: string,
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (row['leave_type_name'] !== undefined) return row;
    const type = (
      await pool.query(
        'SELECT code,name,paid FROM hrm_schema.leave_types WHERE tenant_id=$1 AND id=$2',
        [tenantId, row['leave_type_id']],
      )
    ).rows[0];
    return type
      ? {
          ...row,
          leave_type_code: type.code,
          leave_type_name: type.name,
          is_paid: type.paid,
        }
      : row;
  }

  /** Từng ngày trong khoảng nghỉ với ca thực tế của nhân viên (giao diện dùng để tính số ngày nghỉ). */
  @Get('employees/:employeeId/leave-day-preview')
  async leaveDayPreview(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Query('from') fromDate?: string,
    @Query('to') toDate?: string,
  ) {
    const from = requireDate(fromDate, 'from'),
      to = requireDate(toDate, 'to');
    if (to < from || Date.parse(to) - Date.parse(from) > 366 * 86400000)
      throw new BadRequestException('Khoảng xem trước tối đa 366 ngày');
    // Người có quyền đọc đơn xem được mọi nhân viên; còn lại chỉ xem của chính mình.
    const target = requireUuid(employeeId, 'employeeId');
    let scopedContext: { pool: Pool; tenantId: string; employeeId?: string };
    try {
      scopedContext = await this.ctx.scoped(req, 'hrm.request.read', target);
    } catch (error) {
      // Người tạo hộ xem trước ngày nghỉ của nhân viên trong phạm vi của mình.
      if (!(error instanceof ForbiddenException)) throw error;
      scopedContext = await this.ctx.getRequestContextOrProxy(req, target, 'leave');
    }
    const { pool, tenantId, employeeId: visible } = scopedContext;
    const data = await previewLeaveDays(pool as unknown as PoolClient, tenantId, visible ?? employeeId, from, to);
    return { data };
  }

  @Get('leave-requests')
  async listLeaveRequests(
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
          forApproval === '1' ? approverPermissions('leave') : [],
          'hrm.request',
        );
    employeeId = visibleEmployeeId;
    if (byMe) forApproval = undefined;
    if (employeeId) await syncEmployeeProcedureResults(pool, tenantId, employeeId);
    const approvalScope = byMe
      ? await proxyCreatedScope(pool, tenantId, principal.userId, 'leave_requests', 'lr', 4)
      : forApproval === '1'
        ? await this.approvals.listFilter(
            { pool, tenantId, principal },
            'leave',
            'lr',
            4,
          )
        : { sql: 'TRUE', params: [] as unknown[] };
    const listed = <T extends { employeeId: string }>(rows: T[]) =>
      byMe ? attachProxyOwners(pool, tenantId, rows) : rows;
    const progress = workflowProgressFilter('lr', 4 + approvalScope.params.length, {
      assignee,
      currentStep,
    });
    // Người duyệt chỉ thấy khoản chính của đơn nhiều khoản; duyệt khoản chính là duyệt cả nhóm.
    const hideFollowers = forApproval === '1' ? 'AND (lr.group_id IS NULL OR lr.group_id = lr.id)' : '';
    const range = appliedRangeFilter('leave', 'lr', 4 + approvalScope.params.length + progress.params.length, applied);
    const filterParams = [
      tenantId,
      employeeScopeParam({ employeeId, employeeIds: branchEmployeeIds }),
      status || null,
      ...approvalScope.params,
      ...progress.params,
      ...range.params,
    ];
    const whereSql = `lr.tenant_id = $1
         AND ($2::uuid[] IS NULL OR lr.employee_id = ANY($2::uuid[]))
         AND ($3::text IS NULL OR lr.status = $3)
         ${hideFollowers}
         AND ${approvalScope.sql}
         AND ${progress.sql}
         AND ${range.sql}`;
    const res = await pool.query(
      `SELECT lr.*, lt.code as leave_type_code, lt.name as leave_type_name, lt.unit as leave_type_unit, lt.paid as is_paid,
              CASE WHEN lr.group_id = lr.id THEN (
                SELECT json_agg(json_build_object('id', g.id, 'fromDate', g.from_date, 'toDate', g.to_date,
                                                  'fromAt', g.from_at, 'toAt', g.to_at, 'duration', g.duration, 'status', g.status)
                                ORDER BY g.from_date, g.from_at, g.id)
                  FROM hrm_schema.leave_requests g WHERE g.tenant_id = lr.tenant_id AND g.group_id = lr.id) END AS group_ranges
       FROM hrm_schema.leave_requests lr
       LEFT JOIN hrm_schema.leave_types lt ON lr.leave_type_id = lt.id
       WHERE ${whereSql}
       ORDER BY ${appliedRangeOrder('lr', 'lr.created_at DESC', applied)}${applied.limit ? ` LIMIT ${applied.limit}` : ''}`,
      filterParams,
    );
    const counted = await appliedRangeMeta(applied, res.rows.length, async () =>
      Number((await pool.query(`SELECT count(*)::int AS n FROM hrm_schema.leave_requests lr WHERE ${whereSql}`, filterParams)).rows[0]?.n ?? 0),
    );
    return {
      data: await listed(
        await attachProcedureLinkInfo(
          pool,
          tenantId,
          'leave',
          res.rows.map(this.mapLeaveRequest),
        ),
      ),
      meta: {
        ...counted,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  @Post('leave-requests/:id/approve')
  async approveLeaveRequest(@Req() req: Request, @Param('id') id: string) {
    return this.transition(req, id, 'APPROVED');
  }
  @Post('leave-requests/:id/reject')
  async rejectLeaveRequest(
    @Req() req: Request,
    @Param('id') id: string,
    @Body('reason') reason?: string,
  ) {
    return this.transition(
      req,
      id,
      'REJECTED',
      rejectionNote(reason) ?? undefined,
    );
  }
  @Post('leave-requests/:id/cancel')
  async cancelLeaveRequest(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.read');
    const owned = await pool.query(
      `SELECT employee_id,status FROM hrm_schema.leave_requests WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id],
    );
    if (!owned.rows[0]) throw new NotFoundException('Không tìm thấy đơn');
    const { principal } = await this.ctx.getRequestContext(
      req,
      owned.rows[0].employee_id,
      'hrm.request.approve',
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'leave',
      'cancel',
    );
    return {
      data: this.mapLeaveRequest(
        await hrmTransaction(pool, async (db) => {
          const current = await db.query(
            `SELECT status FROM hrm_schema.leave_requests WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
            [tenantId, id],
          );
          // Recheck under the same row lock as approval, so a concurrent approval cannot turn a withdrawal into an unauthorized reversal.
          if (current.rows[0]?.status === 'APPROVED')
            throw new ConflictException(
              'Đơn đã duyệt: người duyệt dùng Hủy phê duyệt tại hộp xử lý đơn (đơn về chờ duyệt, ghi lý do và bút toán đảo).',
            );
          return transitionLeave(
            db,
            tenantId,
            principal.userId,
            id,
            'CANCELLED',
          );
        }),
      ),
    };
  }
  private async transition(
    req: Request,
    id: string,
    target: 'APPROVED' | 'REJECTED' | 'CANCELLED',
    reason?: string,
  ) {
    const { pool, tenantId, principal } = await this.ctx.approverContext(
      req,
      'hrm.request.approve',
      'leave',
      id,
    );
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal },
      id,
      'leave',
      target === 'APPROVED' ? 'approve' : 'reject',
    );
    const gate =
      target === 'APPROVED'
        ? // Duyệt trực tiếp "tất cả phải duyệt" còn người chưa duyệt: chỉ ghi lượt duyệt, đơn vẫn chờ.
          await recordDirectApprovalFor(this.approvals, { pool, tenantId, principal }, id, 'leave')
        : null;
    if (gate?.partial) return gate.partial;
    const finalize = () =>
      hrmTransaction(pool, (db) => transitionLeave(db, tenantId, principal.userId, id, target, reason));
    const row = await (gate ? gate.run(finalize) : finalize());
    return { data: this.mapLeaveRequest(row) };
  }
  @Post('leave-requests/:id/amend')
  async amendLeaveRequest(
    @Req() req: Request,
    @Param('id') id: string,
    @Body()
    body: AmendLeaveRequestPayload & {
      expectedUpdatedAt: string;
      attributes?: Record<string, unknown>;
    },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.read',
    );
    requireUuid(id, 'Đơn nghỉ');
    const owner = (
      await pool.query(
        'SELECT employee_id FROM hrm_schema.leave_requests WHERE tenant_id=$1 AND id=$2',
        [tenantId, id],
      )
    ).rows[0];
    if (!owner) throw new NotFoundException('Không tìm thấy đơn nghỉ');
    const amendCtx = await this.ctx.getRequestContext(
      req,
      owner.employee_id,
      'hrm.request.approve',
    );
    // Sửa đơn là huỷ đơn cũ và tạo đơn mới: cùng phạm vi kiểm tra với huỷ đơn, để người duyệt không sửa được đơn ngoài phạm vi cấp dưới.
    await this.approvals.assertCanDecide(
      { pool, tenantId, principal: amendCtx.principal },
      id,
      'leave',
      'cancel',
    );
    const { row, link } = await submitHrmRequest(
      pool,
      this.bridge,
      {
        tenantId,
        kind: 'leave',
        employeeId: owner.employee_id,
        initiatedBy: principal.userId,
        title: 'Đơn nghỉ phép điều chỉnh',
        attributes: body.attributes || {},
      },
      async (db) => {
        const current = await db.query(
          `SELECT * FROM hrm_schema.leave_requests WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
          [tenantId, id],
        );
        const leave = current.rows[0];
        if (!leave || leave.status !== 'PENDING')
          throw new BadRequestException('Chỉ sửa đơn đang chờ duyệt');
        if (leave.group_id)
          throw new ConflictException('Đơn gồm nhiều khoản: hủy cả đơn rồi tạo lại, không sửa riêng từng khoản.');
        assertLifecycleVersion(leave, body.expectedUpdatedAt);
        if (
          (
            await db.query(
              "SELECT 1 FROM hrm_schema.procedure_links WHERE tenant_id=$1 AND request_kind='leave' AND request_id=$2",
              [tenantId, id],
            )
          ).rowCount
        )
          throw new ConflictException(
            'Đơn có quy trình: rút đơn qua Procedure, sau đó gửi bản nháp thay thế.',
          );
        await transitionLeave(
          db,
          tenantId,
          principal.userId,
          id,
          'CANCELLED',
          'Thay thế bằng đơn điều chỉnh',
        );
        // Lý do nghỉ giữ nguyên (cùng loại nghỉ). Mô tả: `description` (bí danh cũ `reason`); không gửi thì giữ mô tả cũ.
        const description =
          body.description !== undefined || body.reason !== undefined
            ? pickDescription(body)
            : String(leave.reason ?? '').trim() || null;
        const replacement = await createLeave(db, tenantId, principal.userId, {
          employeeId: leave.employee_id,
          leaveTypeId: leave.leave_type_id,
          attachmentFileId: leave.attachment_file_id,
          fromAt: body.fromAt,
          toAt: body.toAt,
          fromDate: body.fromDate,
          toDate: body.toDate,
          duration: body.duration,
          description: description ?? undefined,
        });
        await lifecycleAudit(
          db,
          tenantId,
          principal.userId,
          'LEAVE_AMENDED',
          id,
          { replacementId: replacement.id, before: leave, description },
        );
        return replacement;
      },
    );
    return {
      data: {
        ...this.mapLeaveRequest(
          await this.withLeaveType(pool, tenantId, row),
        ),
        procedureSyncStatus: link?.syncStatus ?? null,

        currentStepName: link?.currentStepName ?? null,

        currentAssigneeName: link?.currentAssigneeName ?? null,

        procedureWarnings: link?.warnings ?? [],

        procedureError: link?.lastError ?? null,
        procedureLinkId: link?.id ?? null,
      },
    };
  }

  private mapLeaveType(row: Record<string, unknown>): HrmLeaveType {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      code: row.code as string,
      name: row.name as string,
      unit: row.unit as any,
      paid: Boolean(row.paid),
      isAnnual: Boolean(row.is_annual),
      isCompOff: Boolean(row.comp_off),
      payrollCategory: (row.payroll_category as HrmLeavePayrollCategory | null | undefined) ?? null,
      deductBalance: Boolean(row.deduct_balance),
      negativeLimit: row.is_annual ? 0 : Number(row.negative_limit || 0),
      requiresAttachment: Boolean(row.requires_attachment),
      carryoverAllowed: Boolean(row.carryover_allowed),
      maxCarryoverDays: Number(row.max_carryover_days || 0),
      carryoverExpiryMonth: Number(row.carryover_expiry_month || 3),
      active: Boolean(row.active),
      mergedIntoId: (row.merged_into_id as string | null) ?? null,
      createdAt: new Date(row.created_at as string).toISOString(),
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }

  private mapAccrualSchedule(
    row: Record<string, unknown>,
  ): HrmLeaveAccrualSchedule {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      leaveTypeId: row.leave_type_id as string,
      policyVersionId: row.policy_version_id as string | null,
      accrualFrequency: row.accrual_frequency as any,
      accrualAmount: Number(row.accrual_amount),
      prorationRule: row.proration_rule as string | null,
      seniorityBonusYears: Number(row.seniority_bonus_years ?? 5),
      seniorityBonusDays: Number(row.seniority_bonus_days ?? 1),
      accrualBasis: (row.accrual_basis ??
        'JOIN_DATE') as HrmLeaveAccrualSchedule['accrualBasis'],
      startOffsetMonths: Number(row.start_offset_months ?? 0),
      advanceAllowed: Boolean(row.advance_allowed),
      annualDays: row.annual_days == null ? null : Number(row.annual_days),
      seniorityTiers: (
        (row.seniority_tiers as { minYears: unknown; bonusDays: unknown }[]) ??
        []
      ).map((t) => ({
        minYears: Number(t.minYears),
        bonusDays: Number(t.bonusDays),
      })),
      effectiveFrom: isoDate(row.effective_from),
      effectiveTo: row.effective_to ? isoDate(row.effective_to) : null,
      createdAt: new Date(row.created_at as string).toISOString(),
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }

  private mapBalance(row: Record<string, unknown>): HrmLeaveBalance {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      employeeId: row.employee_id as string,
      leaveTypeId: row.leave_type_id as string,
      year: Number(row.year),
      openingBalance: Number(row.opening_balance),
      accrued: Number(row.accrued),
      used: Number(row.used),
      pending: Number(row.pending_reserved ?? row.pending),
      adjusted: Number(row.adjusted),
      remaining: Number(row.remaining),
      seniorityDays: Number(row.seniority_days || 0),
      carryoverRemaining: Number(row.carryover_remaining || 0),
      carryoverExpiryDate: row.carryover_expiry_date
        ? String(row.carryover_expiry_date)
        : null,
      maxNegativeAllowed: Number(row.max_negative_allowed || 2.0),
      projectedEntitlement:
        row.projected_entitlement == null
          ? null
          : Number(row.projected_entitlement),
      available:
        row.available == null
          ? Number(row.remaining)
          : Number(row.available),
      advanceAllowed: Boolean(row.advance_allowed),
      entitledToDate:
        row.entitled_to_date == null
          ? null
          : Number(row.entitled_to_date),
      projectedSeniority: Number(row.projected_seniority || 0),
      signDate: row.sign_date ? String(row.sign_date) : null,
      eligibleFrom: row.eligible_from ? String(row.eligible_from) : null,
      seniorityTierYears: Number(row.seniority_tier_years || 0),
      createdAt: String(row.created_at),
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }

  private mapTransaction(row: Record<string, unknown>): HrmLeaveTransaction {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      employeeId: row.employee_id as string,
      leaveTypeId: row.leave_type_id as string,
      transactionType: row.transaction_type as any,
      daysChanged: Number(row.days_changed),
      balanceAfter: Number(row.balance_after),
      referenceRequestId: row.reference_request_id as string | null,
      accrualScheduleId: row.accrual_schedule_id as string | null,
      note: row.note as string | null,
      balanceYear: row.balance_year == null ? null : Number(row.balance_year),
      operationKey: (row.operation_key as string | null) ?? null,
      createdAt: String(row.created_at),
    };
  }

  private mapLeaveRequest(row: Record<string, unknown>): HrmLeaveRequest {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      employeeId: row.employee_id as string,
      leaveTypeId: row.leave_type_id as string,
      fromDate: isoDate(row.from_date),
      toDate: isoDate(row.to_date),
      fromAt: row.from_at ? new Date(row.from_at as string).toISOString() : null,
      toAt: row.to_at ? new Date(row.to_at as string).toISOString() : null,
      timeKnown: Boolean(row.from_at),
      duration: Number(row.duration),
      ...leaveReasonView(row),
      status: row.status as any,
      isNegativeLeave: Boolean(row.is_negative_leave),
      leaveTypeCode: row.leave_type_code as string | undefined,
      leaveTypeName: row.leave_type_name as string | undefined,
      ...(row.leave_type_unit === 'DAYS' || row.leave_type_unit === 'HOURS' ? { leaveUnit: row.leave_type_unit } : {}),
      isPaid:
        row.is_paid !== undefined && row.is_paid !== null
          ? Boolean(row.is_paid)
          : undefined,
      seniorityDaysUsed: Number(row.seniority_days_used || 0),
      workflowInstanceId: row.workflow_instance_id as string | null,
      procedureInstanceId: row.procedure_instance_id as string | null,
      currentStepName: row.current_step_name as string | null,
      currentAssigneeName: (row.current_assignee_name ?? null) as string | null,
      workflowStatus: row.workflow_status as string | null,
      attachmentFileId: row.attachment_file_id as string | null,
      ...onBehalfView(row),
      approvedBy: row.approved_by as string | null,
      approvedAt: row.approved_at
        ? new Date(row.approved_at as string).toISOString()
        : null,
      appliedAt: row.applied_at
        ? new Date(row.applied_at as string).toISOString()
        : null,
      groupId: (row.group_id as string | null | undefined) ?? null,
      groupRanges: Array.isArray(row.group_ranges)
        ? (row.group_ranges as Record<string, unknown>[]).map((g) => ({
            id: g.id as string,
            fromDate: String(g.fromDate).slice(0, 10),
            toDate: String(g.toDate).slice(0, 10),
            fromAt: g.fromAt ? new Date(String(g.fromAt)).toISOString() : null,
            toAt: g.toAt ? new Date(String(g.toAt)).toISOString() : null,
            duration: Number(g.duration),
            status: g.status as HrmLeaveRequest['status'],
          }))
        : undefined,
      createdAt: new Date(row.created_at as string).toISOString(),
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }
}

/**
 * Nhóm tính lương gửi lên: bỏ trống (undefined) = không đổi; null / '' = tự động theo loại nghỉ; còn lại phải là một nhóm hợp lệ.
 * Chỉ dùng khi tính lương, không đổi luật phép.
 */
function leavePayrollCategoryInput(value: unknown): HrmLeavePayrollCategory | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !HRM_LEAVE_PAYROLL_CATEGORIES.includes(value as HrmLeavePayrollCategory))
    throw new BadRequestException({ statusCode: 400, code: 'HRM_INVALID_INPUT', message: 'Nhóm tính lương của loại nghỉ không hợp lệ' });
  return value as HrmLeavePayrollCategory;
}
