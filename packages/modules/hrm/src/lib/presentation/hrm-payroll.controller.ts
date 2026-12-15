import type {
  ApprovePayrollRunRequest,
  CreatePayrollAdjustmentRequest,
  CreatePayrollAdjustmentRunRequest,
  RejectPayrollRunRequest,
  SubmitPayrollRunRequest,
  CreatePayrollPeriodRequest,
  HrmPayrollItem,
  HrmPayrollPeriod,
  HrmPayrollRun,
  HrmPayslip,
} from '@enterprise-platform/contracts-hrm';
import {
  BadRequestException,
  Body,
  Controller,
  ConflictException,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import { calculatePayroll, timesheetFingerprint } from '../infrastructure/hrm-payroll-calculation.js';
import { payrollTrace } from '../infrastructure/hrm-payroll-trace.js';
import {
  PAY_POLICY_CALCULATION_VERSION,
  variableInputsChangedSinceCalculation,
} from '../infrastructure/hrm-payroll-policy-calculation.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { isoDate } from '../infrastructure/hrm-time.js';
import {
  requireDate,
  requireText,
  requireUuid,
} from '../infrastructure/hrm-validation.js';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { hrmCsv } from '../domain/hrm-csv.js';
import {
  assertLifecycleVersion,
  lifecycleAudit,
  timestamp,
} from '../infrastructure/hrm-lifecycle.js';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { listEligiblePayrollTimesheets, lockEmptyPayrollPeriod } from '../infrastructure/hrm-payroll-lifecycle.js';
import {
  assertPayrollSod,
  payrollRequiresReview,
  recordPayrollActor,
} from '../infrastructure/hrm-payroll-sod.js';
import { payslipPublishedEvent } from '../infrastructure/hrm-notification-events.js';
import {
  isEmptyAdjustmentDelta,
  payrollFinalizeAllowed,
  payrollRunEditBlock,
  payslipLines,
  payrollItemPayItemId,
  penaltyEventsByPayItem,
  sanitizePayslipSnapshot,
  type PayrollAdjustmentDelta,
} from '../domain/payroll-run-workflow.js';
import {
  approvePayrollRun,
  assertRunVisible,
  latestFinalizedRun,
  openPayrollAdjustmentRun,
  rejectPayrollRun,
  submitPayrollRun,
  writeAdjustmentDeltas,
} from '../infrastructure/hrm-payroll-review.js';
import { payrollViewScope } from '../infrastructure/hrm-payroll-scope.js';
import { listPayrollOverview } from '../infrastructure/hrm-payroll-overview.js';
import { assertReopenWindow, loadPayslipPolicy } from '../infrastructure/hrm-payslip-policy.js';
import { feedbackSummaries } from '../infrastructure/hrm-payslip-feedback.js';
import { keepRecentMonths, withoutHiddenItems } from '../domain/payslip-policy.js';

@Controller('v1')
export class HrmPayrollController {
  constructor(private readonly ctx: HrmContextService) {}

  @Get('payroll-runs/:runId/export')
  async exportRun(
    @Req() req: Request,
    @Param('runId') runId: string,
    @Query('kind') kind = 'payments',
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.payroll.export',
    );
    requireUuid(runId, 'Lần tính lương');
    if (!['payments', 'reconciliation'].includes(kind))
      throw new BadRequestException('Loại xuất không hợp lệ');
    return hrmTransaction(pool, async (db) => {
      const run = (
        await db.query(
          `SELECT r.status,to_jsonb(r)->>'run_kind' AS run_kind,p.period_code FROM hrm_schema.payroll_runs r JOIN hrm_schema.payroll_periods p ON p.id=r.payroll_period_id AND p.tenant_id=r.tenant_id WHERE r.tenant_id=$1 AND r.id=$2 FOR SHARE OF r,p`,
          [tenantId, runId],
        )
      ).rows[0];
      if (!run) throw new NotFoundException('Không tìm thấy lần tính lương');
      if (run.status !== 'FINALIZED')
        throw new BadRequestException(
          'Chỉ xuất chi trả/đối soát từ lần lương đã chốt',
        );
      let csv: string;
      // Lần điều chỉnh: chỉ chi trả phần chênh lệch thực lĩnh của người có chênh lệch.
      const adjustment = run.run_kind === 'ADJUSTMENT';
      if (kind === 'payments') {
        const totals = (
          await db.query(
            `SELECT * FROM hrm_schema.payroll_employee_totals WHERE tenant_id=$1 AND payroll_run_id=$2 ORDER BY employee_id`,
            [tenantId, runId],
          )
        ).rows
          .map((t) =>
            adjustment
              ? { ...t, net_salary: Number(t.adjustment_delta?.netSalary ?? 0) }
              : t,
          )
          .filter((t) => !adjustment || t.net_salary !== 0);
        if (
          totals.some(
            (t) =>
              !t.beneficiary_snapshot?.bank_account_number ||
              !t.beneficiary_snapshot?.bank_name,
          )
        )
          throw new BadRequestException(
            'Thiếu thông tin ngân hàng trong snapshot lương; kiểm tra hồ sơ và tính lại trước khi chốt. Lần lương cũ chưa có snapshot chỉ xuất đối soát',
          );
        csv = hrmCsv([
          [
            'Kỳ',
            'Mã NV',
            'Người thụ hưởng',
            'Ngân hàng',
            'Chi nhánh',
            'Tài khoản',
            'Tiền tệ',
            adjustment ? 'Chênh lệch thực lĩnh' : 'Thực lĩnh',
            'Trạng thái thanh toán',
            'Tham chiếu chi trả',
          ],
          ...totals.map((t) => [
            run.period_code,
            t.beneficiary_snapshot.employee_code,
            t.beneficiary_snapshot.full_name,
            t.beneficiary_snapshot.bank_name,
            t.beneficiary_snapshot.bank_branch,
            t.beneficiary_snapshot.bank_account_number,
            'VND',
            t.net_salary,
            t.payment_status,
            t.payment_reference,
          ]),
        ]);
      } else {
        const items = (
          await db.query(
            `SELECT i.*,t.beneficiary_snapshot FROM hrm_schema.payroll_items i LEFT JOIN hrm_schema.payroll_employee_totals t ON t.tenant_id=i.tenant_id AND t.payroll_run_id=i.payroll_run_id AND t.employee_id=i.employee_id WHERE i.tenant_id=$1 AND i.payroll_run_id=$2 ORDER BY i.employee_id,i.item_code`,
            [tenantId, runId],
          )
        ).rows;
        csv = hrmCsv([
          [
            'Kỳ',
            'Lần tính',
            'ID nhân viên',
            'Mã NV',
            'Nhân viên',
            'Mã khoản',
            'Loại khoản',
            'Diễn giải',
            'Số tiền',
            'Nguồn',
          ],
          ...items.map((i) => [
            run.period_code,
            runId,
            i.employee_id,
            i.beneficiary_snapshot?.employee_code,
            i.beneficiary_snapshot?.full_name,
            i.item_code,
            i.item_type,
            i.description,
            i.amount,
            i.source_type,
          ]),
        ]);
      }
      await db.query(
        `INSERT INTO hrm_schema.audit_log(tenant_id,actor_id,action,entity_type,entity_id,detail) VALUES($1,$2,'PAYROLL_EXPORT','payroll_run',$3,$4)`,
        [tenantId, principal.userId, runId, JSON.stringify({ kind })],
      );
      return {
        data: {
          filename: `${run.period_code.replace(/[^a-zA-Z0-9_-]/g, '_')}-${kind}.csv`,
          csv,
        },
      };
    });
  }

  // --------------------------------------------------------------------------
  // Payroll Periods (P2_S3_HRM_API.md § 24)
  // --------------------------------------------------------------------------

  @Get('payroll-periods')
  @RequirePermission('hrm.payroll.read.unit')
  async listPeriods(@Req() req: Request) {
    const { context, employeeIds } = await payrollViewScope(this.ctx, req);
    const { pool, tenantId } = context;
    // Xem theo đơn vị: chỉ kỳ đã có bản chốt.
    const res = await pool.query(
      `SELECT * FROM hrm_schema.payroll_periods p WHERE tenant_id = $1${employeeIds ? ` AND EXISTS(SELECT 1 FROM hrm_schema.payroll_runs r WHERE r.tenant_id=p.tenant_id AND r.payroll_period_id=p.id AND r.status='FINALIZED')` : ''} ORDER BY from_date DESC`,
      [tenantId],
    );
    return {
      data: res.rows.map(this.mapPeriod),
      meta: {
        total: res.rows.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  /**
   * Màn "Bảng lương": kỳ theo tháng kèm các lần tính, người tính/duyệt/chốt, số người, tổng thực lĩnh.
   * Xem theo đơn vị: chỉ kỳ và lần đã chốt, tổng tính trên nhân viên thuộc cấp.
   */
  @Get('payroll-overview')
  @RequirePermission('hrm.payroll.read.unit')
  async overview(@Req() req: Request) {
    const { context, employeeIds } = await payrollViewScope(this.ctx, req);
    return {
      data: await listPayrollOverview(context.pool, context.tenantId, employeeIds),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Get('payroll-periods/eligible-timesheets')
  @RequirePermission('hrm.payroll.period.manage')
  async listEligibleTimesheets(@Req() req: Request) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.payroll.period.manage');
    return { data: await listEligiblePayrollTimesheets(pool, tenantId) };
  }

  @Post('payroll-periods')
  @RequirePermission('hrm.payroll.period.manage')
  async createPeriod(
    @Req() req: Request,
    @Body() body: CreatePayrollPeriodRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.payroll.period.manage',
    );

    requireDate(body.fromDate, 'fromDate');
    requireDate(body.toDate, 'toDate');
    requireDate(body.paymentDate, 'paymentDate');
    requireText(body.periodCode, 'periodCode', 50);
    if (!body.timesheetPeriodId || body.toDate < body.fromDate)
      throw new BadRequestException('Cần liên kết kỳ công hợp lệ');
    // Verify timesheet period status if linked
    if (body.timesheetPeriodId) {
      const ts = await pool.query(
        `SELECT status,from_date,to_date FROM hrm_schema.timesheet_periods WHERE tenant_id = $1 AND id = $2`,
        [tenantId, body.timesheetPeriodId],
      );
      if (
        ts.rows.length === 0 ||
        ts.rows[0].status !== 'LOCKED' ||
        isoDate(ts.rows[0].from_date) !== body.fromDate ||
        isoDate(ts.rows[0].to_date) !== body.toDate
      ) {
        throw new BadRequestException({
          code: 'HRM_TIMESHEET_NOT_LOCKED',
          message:
            'Pre-condition failed: linked timesheet period must be LOCKED before creating payroll period',
        });
      }
    }

    // Mỗi kỳ công chỉ có một kỳ lương: hai kỳ lương cùng kỳ công sẽ trả lương một tháng hai lần.
    const sameTimesheet = await pool.query(
      `SELECT period_code FROM hrm_schema.payroll_periods WHERE tenant_id=$1 AND timesheet_period_id=$2 LIMIT 1`,
      [tenantId, body.timesheetPeriodId],
    );
    if (sameTimesheet.rowCount)
      throw new ConflictException({
        code: 'HRM_PAYROLL_PERIOD_EXISTS',
        message: `Kỳ công này đã có kỳ lương ${sameTimesheet.rows[0].period_code}; mỗi kỳ công chỉ tạo một kỳ lương.`,
      });
    const res = await hrmTransaction(pool, async (db) => {
      const created = await db.query(
        `INSERT INTO hrm_schema.payroll_periods (
        tenant_id, period_code, from_date, to_date, timesheet_period_id, payment_date, status
      ) VALUES ($1, $2, $3, $4, $5, $6, 'OPEN')
      RETURNING *`,
        [
          tenantId,
          body.periodCode,
          body.fromDate,
          body.toDate,
          body.timesheetPeriodId || null,
          body.paymentDate,
        ],
      );
      await lifecycleAudit(db, tenantId, principal.userId, 'PAYROLL_PERIOD_CREATED', created.rows[0].id, {
        after: created.rows[0],
      });
      return created;
    });
    return {
      data: this.mapPeriod(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  // --------------------------------------------------------------------------
  // Payroll Runs (P2_S3_HRM_API.md § 25)
  // --------------------------------------------------------------------------

  @Patch('payroll-periods/:id')
  @RequirePermission('hrm.payroll.period.manage')
  async updatePeriod(
    @Req() req: Request,
    @Param('id') id: string,
    @Body()
    body: {
      periodCode?: string;
      paymentDate?: string;
      expectedUpdatedAt: string;
      reason: string;
    },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.payroll.period.manage',
    );
    requireText(body.reason, 'Lý do', 2000);
    const row = await hrmTransaction(pool, async (db) => {
      const before = await lockEmptyPayrollPeriod(
        db,
        tenantId,
        id,
        body.expectedUpdatedAt,
      );
      const code = requireText(
          body.periodCode ?? before.period_code,
          'Mã kỳ',
          50,
        ),
        payment = requireDate(
          body.paymentDate ?? isoDate(before.payment_date),
          'Ngày chi trả',
        );
      const duplicate = await db.query(
        'SELECT id FROM hrm_schema.payroll_periods WHERE tenant_id=$1 AND id<>$2 AND period_code=$3',
        [tenantId, id, code],
      );
      if (duplicate.rowCount)
        throw new ConflictException('Mã kỳ lương đã tồn tại');
      const changed = await db.query(
        `UPDATE hrm_schema.payroll_periods SET period_code=$3,payment_date=$4,updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond') WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [tenantId, id, code, payment],
      );
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'PAYROLL_PERIOD_UPDATED',
        id,
        { before, after: changed.rows[0], reason: body.reason },
      );
      return changed.rows[0];
    });
    return { data: this.mapPeriod(row) };
  }

  @Delete('payroll-periods/:id')
  @RequirePermission('hrm.payroll.period.manage')
  async deletePeriod(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { expectedUpdatedAt: string; reason: string },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.payroll.period.manage',
    );
    requireText(body.reason, 'Lý do', 2000);
    await hrmTransaction(pool, async (db) => {
      const before = await lockEmptyPayrollPeriod(
        db,
        tenantId,
        id,
        body.expectedUpdatedAt,
      );
      await db.query(
        'DELETE FROM hrm_schema.payroll_periods WHERE tenant_id=$1 AND id=$2',
        [tenantId, id],
      );
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'PAYROLL_PERIOD_DELETED',
        id,
        { before, reason: body.reason },
      );
    });
    return { data: { id, deleted: true } };
  }

  @Post('payroll-runs/:runId/cancel')
  @RequirePermission('hrm.payroll.run.cancel')
  async cancelRun(
    @Req() req: Request,
    @Param('runId') runId: string,
    @Body() body: { expectedUpdatedAt: string; reason: string },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.payroll.run.cancel',
    );
    requireText(body.reason, 'Lý do hủy', 2000);
    const row = await hrmTransaction(pool, async (db) => {
      const result = await db.query(
        `SELECT r.*,p.status AS period_status FROM hrm_schema.payroll_runs r JOIN hrm_schema.payroll_periods p ON p.tenant_id=r.tenant_id AND p.id=r.payroll_period_id WHERE r.tenant_id=$1 AND r.id=$2 FOR UPDATE OF p,r`,
        [tenantId, runId],
      );
      const before = result.rows[0];
      if (!before) throw new NotFoundException('Không tìm thấy lần tính lương');
      if (before.status === 'CANCELLED' && before.cancel_reason === body.reason)
        return before;
      assertLifecycleVersion(before, body.expectedUpdatedAt);
      // Lần điều chỉnh sau chốt được hủy dù kỳ đã khóa (bản gốc không đổi).
      const adjustment = before.run_kind === 'ADJUSTMENT';
      if (
        ['FINALIZED', 'CANCELLED'].includes(before.status) ||
        (!adjustment && ['LOCKED', 'PAID'].includes(before.period_status))
      )
        throw new ConflictException(
          'Không hủy lần tính thuộc kỳ đã chốt hoặc đã hủy',
        );
      const blocked = payrollRunEditBlock(before.status);
      if (blocked)
        throw new ConflictException({ statusCode: 409, code: 'HRM_PAYROLL_INVALID_STATE', message: blocked });
      if (adjustment) {
        // Bảng công đang mở lại để sửa cho lần điều chỉnh: khóa lại trước, tránh để bảng công lệch với bản đã chốt.
        const ts = await db.query(
          `SELECT t.status FROM hrm_schema.payroll_periods p JOIN hrm_schema.timesheet_periods t ON t.id=p.timesheet_period_id AND t.tenant_id=p.tenant_id WHERE p.tenant_id=$1 AND p.id=$2`,
          [tenantId, before.payroll_period_id],
        );
        if (ts.rows[0] && ts.rows[0].status !== 'LOCKED')
          throw new ConflictException({
            statusCode: 409,
            code: 'HRM_TIMESHEET_NOT_LOCKED',
            message: 'Bảng công của kỳ đang mở lại; khóa lại bảng công trước khi hủy lần điều chỉnh.',
          });
      }
      const changed = await db.query(
        `UPDATE hrm_schema.payroll_runs SET status='CANCELLED',cancelled_by=$3,cancelled_at=now(),cancel_reason=$4,updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond') WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [tenantId, runId, principal.userId, body.reason],
      );
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'PAYROLL_RUN_CANCELLED',
        runId,
        { before, reason: body.reason },
      );
      return changed.rows[0];
    });
    return { data: this.mapRun(row) };
  }

  @Post('payroll-periods/:periodId/runs')
  @RequirePermission('hrm.payroll.calculate')
  async createRun(@Req() req: Request, @Param('periodId') periodId: string) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.payroll.calculate',
    );

    const res = await hrmTransaction(pool, async (db) => {
      const period = await db.query(
        `SELECT id,status FROM hrm_schema.payroll_periods WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
        [tenantId, periodId],
      );
      if (!period.rows[0] || ['LOCKED', 'PAID'].includes(period.rows[0].status))
        throw new BadRequestException('Kỳ lương không tồn tại hoặc đã chốt');
      const created = await db.query(
        `INSERT INTO hrm_schema.payroll_runs (tenant_id,payroll_period_id,run_no,calculation_version,status) SELECT $1,$2,COALESCE(max(run_no),0)+1,'HRM_FORMULA_V1','DRAFT' FROM hrm_schema.payroll_runs WHERE tenant_id=$1 AND payroll_period_id=$2 RETURNING *`,
        [tenantId, periodId],
      );
      await lifecycleAudit(db, tenantId, principal.userId, 'PAYROLL_RUN_CREATED', created.rows[0].id, {
        payrollPeriodId: periodId,
        runNo: created.rows[0].run_no,
      });
      return created;
    });
    return {
      data: this.mapRun(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Get('payroll-runs/:runId')
  @RequirePermission('hrm.payroll.read.unit')
  async getRun(@Req() req: Request, @Param('runId') runId: string) {
    const { context, employeeIds } = await payrollViewScope(this.ctx, req);
    const { pool, tenantId } = context;
    const res = await pool.query(
      `SELECT * FROM hrm_schema.payroll_runs WHERE tenant_id = $1 AND id = $2`,
      [tenantId, runId],
    );
    if (res.rows.length === 0) {
      throw new NotFoundException({
        code: 'HRM_RUN_NOT_FOUND',
        message: 'Payroll run not found',
      });
    }
    assertRunVisible(res.rows[0], employeeIds === null);
    return {
      data: this.mapRun(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @RequirePermission('hrm.payroll.calculate')
  @Post('payroll-runs/:runId/calculate')
  async calculateRun(@Req() req: Request, @Param('runId') runId: string) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.payroll.calculate',
    );
    const row = await hrmTransaction(pool, async (db) => {
      const calculated = await calculatePayroll(db, tenantId, runId);
      await recordPayrollActor(
        db,
        tenantId,
        runId,
        'calculated_by',
        principal.userId,
      );
      await lifecycleAudit(db, tenantId, principal.userId, 'PAYROLL_RUN_CALCULATED', runId, {
        payrollPeriodId: calculated.payroll_period_id,
        runNo: calculated.run_no,
        runKind: calculated.run_kind ?? 'REGULAR',
      });
      return calculated;
    });
    return { data: this.mapRun(row) };
  }

  @RequirePermission('hrm.payroll.finalize')
  @Post('payroll-runs/:runId/finalize')
  async finalizeRun(@Req() req: Request, @Param('runId') runId: string) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.payroll.finalize',
    );
    const res = await hrmTransaction(pool, async (db) => {
      const current = await db.query(
        `SELECT r.*,p.timesheet_period_id,p.to_date AS period_to_date FROM hrm_schema.payroll_runs r JOIN hrm_schema.payroll_periods p ON p.id=r.payroll_period_id AND p.tenant_id=r.tenant_id WHERE r.tenant_id=$1 AND r.id=$2 FOR UPDATE OF p,r`,
        [tenantId, runId],
      );
      const run = current.rows[0];
      if (!run) throw new NotFoundException('Không tìm thấy lần lương');
      if (run.status === 'FINALIZED') return current;
      if (!['CALCULATED', 'APPROVED'].includes(run.status))
        throw new BadRequestException(
          'Cần tính và rà soát trước khi chốt lương',
        );
      await assertPayrollSod(db, tenantId, runId, 'finalize', principal.userId);
      // Lần điều chỉnh sau chốt được chốt nối tiếp bản đã chốt; lần thường thì mỗi kỳ một bản chốt.
      const adjustment = run.run_kind === 'ADJUSTMENT';
      const prior = await db.query(
        `SELECT id FROM hrm_schema.payroll_runs WHERE tenant_id=$1 AND payroll_period_id=$2 AND status='FINALIZED'`,
        [tenantId, run.payroll_period_id],
      );
      if (prior.rowCount && !adjustment)
        throw new BadRequestException('Kỳ này đã có lần lương được chốt');
      const ts = await db.query(
        `SELECT status FROM hrm_schema.timesheet_periods WHERE tenant_id=$1 AND id=$2 FOR SHARE`,
        [tenantId, run.timesheet_period_id],
      );
      if (ts.rows[0]?.status !== 'LOCKED')
        throw new BadRequestException(
          'Bảng công đã mở lại; cần tính lại lương',
        );
      // Bảng công khóa lại sau khi mở: số liệu có thể đã khác lúc tính lương.
      if (
        run.timesheet_fingerprint &&
        run.timesheet_fingerprint !== (await timesheetFingerprint(db, tenantId, run.timesheet_period_id))
      )
        throw new BadRequestException({
          code: 'HRM_PAYROLL_STALE',
          message: 'Bảng công đã thay đổi sau khi tính lương; cần tính lại lương trước khi chốt.',
        });
      // Tính theo chính sách: số nhập tháng (%KPI, số tiền thực tế) đổi sau khi tính thì phải tính lại (dấu vân tay bảng công
      // giữ nguyên, kiểm riêng). Lần tính theo công thức cũ không dùng số nhập nên bỏ qua.
      if (
        run.calculation_version === PAY_POLICY_CALCULATION_VERSION &&
        (await variableInputsChangedSinceCalculation(db, tenantId, runId, isoDate(run.period_to_date).slice(0, 7)))
      )
        throw new BadRequestException({
          code: 'HRM_PAYROLL_STALE',
          message: 'Số nhập tháng (KPI, số tiền thực tế) đã thay đổi sau khi tính lương; cần tính lại lương trước khi chốt.',
        });
      if (!payrollFinalizeAllowed(run.status, await payrollRequiresReview(db, tenantId)))
        throw new ConflictException({
          statusCode: 409,
          code: 'HRM_PAYROLL_REVIEW_REQUIRED',
          message: 'Bảng lương cần được gửi duyệt và duyệt trước khi chốt.',
        });
      if (adjustment) {
        const base = await latestFinalizedRun(db, tenantId, run.payroll_period_id);
        if (!base)
          throw new ConflictException({
            statusCode: 409,
            code: 'HRM_PAYROLL_INVALID_STATE',
            message: 'Không tìm thấy bản đã chốt để điều chỉnh.',
          });
        // Chỉ chênh lệch: tạm ứng và thu hồi phép đã trừ ở bản chốt trước, không trừ lần hai.
        const deltas = await writeAdjustmentDeltas(db, tenantId, runId, base.id);
        if ([...deltas.values()].some((d) => d.netSalary !== 0))
          await db.query(
            `UPDATE hrm_schema.payroll_periods SET status='LOCKED',updated_at=now() WHERE tenant_id=$1 AND id=$2 AND status='PAID'`,
            [tenantId, run.payroll_period_id],
          );
        const finalized = await db.query(
          `UPDATE hrm_schema.payroll_runs SET status='FINALIZED',finalized_by=$3,finalized_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
          [tenantId, runId, principal.userId],
        );
        await lifecycleAudit(db, tenantId, principal.userId, 'PAYROLL_RUN_FINALIZED', runId, {
          runKind: 'ADJUSTMENT',
          baseRunId: base.id,
          employees: deltas.size,
          netDelta: [...deltas.values()].reduce((n, d) => Math.round((n + d.netSalary) * 100) / 100, 0),
        });
        return finalized;
      }
      const advances = await db.query(
        `SELECT d.*,a.remaining_balance FROM hrm_schema.salary_advance_deductions d JOIN hrm_schema.salary_advance_requests a ON a.id=d.advance_request_id AND a.tenant_id=d.tenant_id WHERE d.tenant_id=$1 AND d.payroll_period_id=$2 AND d.status='SCHEDULED'
           AND EXISTS(SELECT 1 FROM hrm_schema.payroll_employee_totals t WHERE t.tenant_id=d.tenant_id AND t.payroll_run_id=$3 AND t.employee_id=a.employee_id)
         ORDER BY a.id FOR UPDATE OF d,a`,
        [tenantId, run.payroll_period_id, runId],
      );
      // Chỉ thu hồi ứng cho nhân viên có trong lần tính này: khoản của người không nằm trong lần tính chưa bị trừ
      // vào lương nên giữ nguyên SCHEDULED để xử lý ở kỳ sau, không được ghi giảm nợ.
      for (const deduction of advances.rows) {
        const updated = await db.query(
          `UPDATE hrm_schema.salary_advance_requests SET status=CASE WHEN remaining_balance=$3 THEN 'REPAID' ELSE status END,remaining_balance=remaining_balance-$3,total_deducted_amount=total_deducted_amount+$3,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND remaining_balance>=$3 RETURNING id`,
          [tenantId, deduction.advance_request_id, deduction.scheduled_amount],
        );
        if (!updated.rowCount)
          throw new BadRequestException('Lịch thu hồi vượt dư nợ ứng lương');
        await db.query(
          `UPDATE hrm_schema.salary_advance_deductions SET status='DEDUCTED',actual_deducted_amount=scheduled_amount,payroll_run_id=$3,deducted_at=now() WHERE tenant_id=$1 AND id=$2`,
          [tenantId, deduction.id, runId],
        );
      }
      // Khoản thu hồi phép đã nằm trong lần lương này thì chuyển sang đã khấu trừ.
      await db.query(
        `UPDATE hrm_schema.leave_settlements s SET status='DEDUCTED',payroll_run_id=$3,updated_at=now()
         WHERE s.tenant_id=$1 AND s.payroll_period_id=$2 AND s.status='SCHEDULED'
           AND EXISTS(SELECT 1 FROM hrm_schema.payroll_items i WHERE i.tenant_id=s.tenant_id AND i.payroll_run_id=$3 AND i.source_type='LEAVE_RECOVERY' AND i.source_id=s.id)`,
        [tenantId, run.payroll_period_id, runId],
      );
      await db.query(
        `UPDATE hrm_schema.payroll_periods SET status='LOCKED',locked_at=now() WHERE tenant_id=$1 AND id=$2`,
        [tenantId, run.payroll_period_id],
      );
      const finalized = await db.query(
        `UPDATE hrm_schema.payroll_runs SET status='FINALIZED',finalized_by=$3,finalized_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [tenantId, runId, principal.userId],
      );
      await lifecycleAudit(db, tenantId, principal.userId, 'PAYROLL_RUN_FINALIZED', runId, {
        runKind: 'REGULAR',
        payrollPeriodId: run.payroll_period_id,
        advanceDeductions: advances.rowCount ?? 0,
      });
      return finalized;
    });
    return {
      data: this.mapRun(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  // --------------------------------------------------------------------------
  // Duyệt bảng lương và điều chỉnh sau chốt (GĐ5)
  // --------------------------------------------------------------------------

  /** CALCULATED -> IN_REVIEW; bảng công phải còn khớp lúc tính, không thì 409 cần tính lại. */
  @Post('payroll-runs/:runId/submit')
  @RequirePermission('hrm.payroll.submit')
  async submitRun(
    @Req() req: Request,
    @Param('runId') runId: string,
    @Body() body: SubmitPayrollRunRequest = {},
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.payroll.submit');
    requireUuid(runId, 'Lần tính lương');
    const row = await hrmTransaction(pool, (db) =>
      submitPayrollRun(db, tenantId, runId, principal.userId, body ?? {}),
    );
    return { data: this.mapRun(row) };
  }

  /** IN_REVIEW -> APPROVED; người duyệt khác người tính khi bật tách nhiệm vụ. */
  @Post('payroll-runs/:runId/approve')
  @RequirePermission('hrm.payroll.approve')
  async approveRun(
    @Req() req: Request,
    @Param('runId') runId: string,
    @Body() body: ApprovePayrollRunRequest = {},
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.payroll.approve');
    requireUuid(runId, 'Lần tính lương');
    const row = await hrmTransaction(pool, (db) =>
      approvePayrollRun(db, tenantId, runId, principal.userId, body ?? {}),
    );
    return { data: this.mapRun(row) };
  }

  /** IN_REVIEW (hoặc APPROVED chưa chốt) -> REJECTED, bắt buộc lý do. */
  @Post('payroll-runs/:runId/reject')
  @RequirePermission('hrm.payroll.approve')
  async rejectRun(
    @Req() req: Request,
    @Param('runId') runId: string,
    @Body() body: RejectPayrollRunRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.payroll.approve');
    requireUuid(runId, 'Lần tính lương');
    const row = await hrmTransaction(pool, (db) =>
      rejectPayrollRun(db, tenantId, runId, principal.userId, body ?? {}),
    );
    return { data: this.mapRun(row) };
  }

  /** Mở lần điều chỉnh (run ADJUSTMENT) cho bản đã chốt mới nhất của kỳ; bản gốc giữ nguyên. */
  @Post('payroll-runs/:runId/adjustment-runs')
  @RequirePermission('hrm.payroll.reopen')
  async openAdjustmentRun(
    @Req() req: Request,
    @Param('runId') runId: string,
    @Body() body: CreatePayrollAdjustmentRunRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.payroll.reopen');
    requireUuid(runId, 'Lần tính lương');
    const row = await hrmTransaction(pool, async (db) => {
      // Hạn mở điều chỉnh sau chốt (Thiết lập → Phiếu lương và chốt lương).
      await assertReopenWindow(db, tenantId, runId);
      return openPayrollAdjustmentRun(db, tenantId, runId, principal.userId, body?.reason);
    });
    return { data: this.mapRun(row) };
  }

  // --------------------------------------------------------------------------
  // Payroll Items & Adjustments (P2_S3_HRM_API.md § 26)
  // --------------------------------------------------------------------------

  @Get('payroll-runs/:runId/items')
  @RequirePermission('hrm.payroll.read.unit')
  async listItems(@Req() req: Request, @Param('runId') runId: string) {
    const { context, employeeIds } = await payrollViewScope(this.ctx, req);
    const { pool, tenantId } = context;
    if (employeeIds) await this.assertFinalizedRun(pool, tenantId, runId);
    const res = await pool.query(
      `SELECT * FROM hrm_schema.payroll_items WHERE tenant_id = $1 AND payroll_run_id = $2${employeeIds ? ' AND employee_id = ANY($3::uuid[])' : ''}`,
      employeeIds ? [tenantId, runId, employeeIds] : [tenantId, runId],
    );
    // Khoản phạt theo bậc: gắn từng lần bị trừ (snapshot lúc tính, không tính lại) vào calculationSnapshot.penaltyEvents.
    const penalties = employeeIds ? null : await this.runPenaltyEvents(pool, tenantId, runId);
    return {
      // Xem theo đơn vị: không trả snapshot tính toán (công thức, đầu vào nội bộ).
      data: res.rows.map((row) => {
        if (employeeIds) return { ...this.mapItem(row), calculationSnapshot: {} };
        const item = this.mapItem(row);
        const payItemId = payrollItemPayItemId(row);
        const events = payItemId ? penalties?.get(String(row.employee_id))?.get(payItemId) : undefined;
        return events ? { ...item, calculationSnapshot: { ...item.calculationSnapshot, penaltyEvents: events } } : item;
      }),
      meta: {
        total: res.rows.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  /** Truy vết lương của một nhân viên về từng ngày công và đơn từ (nghỉ, làm thêm giờ, công tác...). */
  @Get('payroll-runs/:runId/employees/:employeeId/trace')
  @RequirePermission('hrm.payroll.read')
  async trace(
    @Req() req: Request,
    @Param('runId') runId: string,
    @Param('employeeId') employeeId: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.payroll.read');
    return {
      data: await payrollTrace(pool, tenantId, requireUuid(runId, 'runId'), requireUuid(employeeId, 'employeeId')),
    };
  }

  @Post('payroll-runs/:runId/adjustments')
  @RequirePermission('hrm.payroll.adjust')
  async addAdjustment(
    @Req() req: Request,
    @Param('runId') runId: string,
    @Body() body: CreatePayrollAdjustmentRequest,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(
      req,
      'hrm.payroll.adjust',
    );
    if (body.operationId) requireUuid(body.operationId, 'operationId');
    requireText(body.reason, 'reason', 2000);
    requireText(body.itemCode, 'itemCode', 50);
    if (
      !['EARNING', 'OTHER_DEDUCTION'].includes(body.itemType) ||
      !Number.isFinite(body.amount) ||
      body.amount < 0
    )
      throw new BadRequestException(
        'Điều chỉnh hỗ trợ khoản thu nhập/khấu trừ bổ sung không âm',
      );
    const res = await hrmTransaction(pool, async (db) => {
      const run = await db.query(
        `SELECT r.status,to_jsonb(r)->>'run_kind' AS run_kind,p.status AS period_status FROM hrm_schema.payroll_runs r JOIN hrm_schema.payroll_periods p ON p.tenant_id=r.tenant_id AND p.id=r.payroll_period_id WHERE r.tenant_id=$1 AND r.id=$2 FOR UPDATE OF p,r`,
        [tenantId, runId],
      );
      // Kỳ đã khóa chỉ nhận điều chỉnh tay vào lần điều chỉnh sau chốt (vd. tăng lương hồi tố).
      if (
        run.rows[0]?.run_kind !== 'ADJUSTMENT' &&
        ['LOCKED', 'PAID'].includes(run.rows[0]?.period_status)
      )
        throw new ConflictException('Kỳ lương đã khóa');
      if (body.operationId) {
        const prior = await db.query(
          `SELECT * FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND payroll_run_id=$2 AND source_type='MANUAL_ADJUSTMENT' AND calculation_snapshot->>'operationId'=$3`,
          [tenantId, runId, body.operationId],
        );
        const previous = prior.rows[0];
        if (previous) {
          if (
            previous.employee_id !== body.employeeId ||
            previous.item_code !== body.itemCode ||
            previous.item_type !== body.itemType ||
            Number(previous.amount) !== body.amount ||
            previous.description !== body.reason
          )
            throw new BadRequestException(
              'Mã thao tác đã dùng cho nội dung điều chỉnh khác',
            );
          return prior;
        }
      }
      if (!run.rows[0])
        throw new BadRequestException('Lần lương không được điều chỉnh');
      const blocked = payrollRunEditBlock(run.rows[0].status);
      if (blocked)
        throw new BadRequestException({ statusCode: 400, code: 'HRM_PAYROLL_INVALID_STATE', message: blocked });
      const employee = await db.query(
        `SELECT employee_id FROM hrm_schema.employee_profiles WHERE tenant_id=$1 AND employee_id=$2 AND deleted_at IS NULL`,
        [tenantId, body.employeeId],
      );
      if (!employee.rowCount)
        throw new NotFoundException('Không tìm thấy nhân viên');
      const changed = await db.query(
        `INSERT INTO hrm_schema.payroll_items (
        tenant_id, payroll_run_id, employee_id, item_code, item_type, description, quantity, rate, amount, source_type, calculation_snapshot
      ) VALUES ($1, $2, $3, $4, $5, $6, 1.0, $7, $7, 'MANUAL_ADJUSTMENT', $8)
      RETURNING *`,
        [
          tenantId,
          runId,
          body.employeeId,
          body.itemCode,
          body.itemType,
          body.reason,
          body.amount,
          JSON.stringify({ operationId: body.operationId ?? null }),
        ],
      );
      await db.query(
        `UPDATE hrm_schema.payroll_runs SET status='DRAFT',calculated_at=NULL WHERE tenant_id=$1 AND id=$2`,
        [tenantId, runId],
      );
      return changed;
    });
    return {
      data: this.mapItem(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Patch('payroll-adjustments/:id')
  @RequirePermission('hrm.payroll.adjust')
  async updateAdjustment(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { amount: number; reason: string; expectedUpdatedAt: string },
  ) {
    if (!Number.isFinite(body.amount) || body.amount < 0)
      throw new BadRequestException('Số tiền không hợp lệ');
    return this.changeAdjustment(req, id, body, false);
  }

  @Delete('payroll-adjustments/:id')
  @RequirePermission('hrm.payroll.adjust')
  async deleteAdjustment(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { reason: string; expectedUpdatedAt: string },
  ) {
    return this.changeAdjustment(req, id, body, true);
  }

  private async changeAdjustment(
    req: Request,
    id: string,
    body: { amount?: number; reason: string; expectedUpdatedAt: string },
    remove: boolean,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.payroll.adjust',
    );
    requireUuid(id, 'id');
    const reason = requireText(body.reason, 'Lý do', 2000);
    return hrmTransaction(pool, async (db) => {
      const identity = (
        await db.query(
          'SELECT payroll_run_id FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND id=$2',
          [tenantId, id],
        )
      ).rows[0];
      if (!identity)
        throw new NotFoundException('Không tìm thấy khoản điều chỉnh');
      const run = (
        await db.query(
          'SELECT r.*,p.status AS period_status FROM hrm_schema.payroll_runs r JOIN hrm_schema.payroll_periods p ON p.tenant_id=r.tenant_id AND p.id=r.payroll_period_id WHERE r.tenant_id=$1 AND r.id=$2 FOR UPDATE OF p,r',
          [tenantId, identity.payroll_run_id],
        )
      ).rows[0];
      if (
        (run.run_kind !== 'ADJUSTMENT' && ['LOCKED', 'PAID'].includes(run.period_status)) ||
        payrollRunEditBlock(run.status)
      )
        throw new ConflictException(
          payrollRunEditBlock(run.status) ?? 'Lần tính hoặc kỳ lương không được điều chỉnh',
        );
      const before = (
        await db.query(
          'SELECT * FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
          [tenantId, id],
        )
      ).rows[0];
      if (!before) throw new NotFoundException('Khoản đã bị xóa');
      assertLifecycleVersion(before, body.expectedUpdatedAt);
      if (before.source_type !== 'MANUAL_ADJUSTMENT')
        throw new ConflictException(
          'Chỉ sửa khoản điều chỉnh thủ công; khoản tự động cần sửa đầu vào và tính lại',
        );
      let after;
      if (remove)
        await db.query(
          'DELETE FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND id=$2',
          [tenantId, id],
        );
      else
        after = (
          await db.query(
            "UPDATE hrm_schema.payroll_items SET amount=$3,rate=$3,description=$4,updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond') WHERE tenant_id=$1 AND id=$2 RETURNING *",
            [tenantId, id, body.amount, reason],
          )
        ).rows[0];
      await db.query(
        "UPDATE hrm_schema.payroll_runs SET status='DRAFT',calculated_at=NULL,updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond') WHERE tenant_id=$1 AND id=$2",
        [tenantId, run.id],
      );
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        remove ? 'PAYROLL_ADJUSTMENT_DELETED' : 'PAYROLL_ADJUSTMENT_UPDATED',
        id,
        { reason, before, after },
      );
      return { data: after ? this.mapItem(after) : { deleted: true } };
    });
  }

  // --------------------------------------------------------------------------
  // Payslips (P2_S3_HRM_API.md § 27)
  // --------------------------------------------------------------------------

  @RequirePermission('hrm.payroll.publish')
  @Post('payroll-runs/:runId/payslips/generate')
  async generatePayslips(@Req() req: Request, @Param('runId') runId: string) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.payroll.publish',
    );
    const count = await hrmTransaction(pool, async (db) => {
      const run = await db.query(
        `SELECT payroll_run.status,to_jsonb(payroll_run)->>'run_kind' AS run_kind,period.period_code
           FROM hrm_schema.payroll_runs payroll_run
           JOIN hrm_schema.payroll_periods period
             ON period.tenant_id=payroll_run.tenant_id
            AND period.id=payroll_run.payroll_period_id
          WHERE payroll_run.tenant_id=$1 AND payroll_run.id=$2
          FOR UPDATE OF payroll_run`,
        [tenantId, runId],
      );
      if (run.rows[0]?.status !== 'FINALIZED')
        throw new BadRequestException(
          'Chỉ phát hành phiếu lương từ lần đã chốt',
        );
      await assertPayrollSod(db, tenantId, runId, 'publish', principal.userId);
      await recordPayrollActor(
        db,
        tenantId,
        runId,
        'published_by',
        principal.userId,
      );
      const totals = await db.query(
        `SELECT t.*,e.full_name,e.employee_code,e.user_id
           FROM hrm_schema.payroll_employee_totals t
           JOIN hrm_schema.employee_directory e
             ON e.tenant_id=t.tenant_id AND e.employee_id=t.employee_id
          WHERE t.tenant_id=$1 AND t.payroll_run_id=$2`,
        [tenantId, runId],
      );
      const runInfo = await db.query(
        `SELECT r.run_no, p.period_code, p.from_date, p.to_date, p.payment_date 
         FROM hrm_schema.payroll_runs r 
         JOIN hrm_schema.payroll_periods p ON p.id = r.payroll_period_id AND p.tenant_id = r.tenant_id 
         WHERE r.tenant_id = $1 AND r.id = $2`,
        [tenantId, runId],
      );
      const periodMeta = runInfo.rows[0];
      // Lần điều chỉnh: phiếu điều chỉnh chỉ chứa chênh lệch, chỉ cho người có chênh lệch.
      const adjustment = run.rows[0].run_kind === 'ADJUSTMENT';
      let published = 0;

      for (const total of totals.rows) {
        const delta = total.adjustment_delta as PayrollAdjustmentDelta | null;
        if (adjustment && isEmptyAdjustmentDelta(delta)) continue;
        published += 1;
        const existing = await db.query(
          `SELECT id FROM hrm_schema.payslips WHERE tenant_id=$1 AND payroll_run_id=$2 AND employee_id=$3`,
          [tenantId, runId, total.employee_id],
        );
        if (existing.rowCount) continue;
        const items = await db.query(
          `SELECT item_code,item_type,description,amount,calculation_snapshot FROM hrm_schema.payroll_items WHERE tenant_id=$1 AND payroll_run_id=$2 AND employee_id=$3 ORDER BY created_at`,
          [tenantId, runId, total.employee_id],
        );
        // Query employee salary profile segments across the period
        const salaryProfiles = await db.query(
          `SELECT id, salary_type, base_salary, currency, effective_from, effective_to 
           FROM hrm_schema.employee_salary_profiles 
           WHERE tenant_id = $1 AND employee_id = $2 AND status IN ('ACTIVE', 'SUPERSEDED')
             AND effective_from <= $4::date AND (effective_to IS NULL OR effective_to >= $3::date)
           ORDER BY effective_from ASC`,
          [tenantId, total.employee_id, periodMeta?.from_date, periodMeta?.to_date],
        );

        const adjustsPayslipId =
          adjustment && delta
            ? ((
                await db.query(
                  `SELECT id FROM hrm_schema.payslips WHERE tenant_id=$1 AND payroll_run_id=$2 AND employee_id=$3 ORDER BY issued_at DESC LIMIT 1`,
                  [tenantId, delta.baseRunId, total.employee_id],
                )
              ).rows[0]?.id ?? null)
            : null;
        const payslip = await db.query(
          `INSERT INTO hrm_schema.payslips
            (tenant_id,payroll_run_id,employee_id,payslip_no,status,snapshot_json,published_at)
           VALUES ($1,$2,$3,$4,'PUBLISHED',$5,now())
           RETURNING id`,
          [
            tenantId,
            runId,
            total.employee_id,
            `PS-${randomUUID()}`,
            JSON.stringify({
              kind: adjustment ? 'ADJUSTMENT' : 'REGULAR',
              ...(adjustment && delta
                ? { adjustsRunId: delta.baseRunId, adjustsPayslipId, adjustment: delta }
                : {}),
              period: periodMeta
                ? {
                    periodCode: periodMeta.period_code,
                    fromDate: isoDate(periodMeta.from_date),
                    toDate: isoDate(periodMeta.to_date),
                    paymentDate: isoDate(periodMeta.payment_date),
                    runNo: periodMeta.run_no,
                  }
                : undefined,
              // Phiếu điều chỉnh: các khoá tổng cũ (gross/net...) mang số chênh lệch; số sau điều chỉnh ở full_*.
              total:
                adjustment && delta
                  ? {
                      ...total,
                      full_gross_salary: total.gross_salary,
                      full_net_salary: total.net_salary,
                      gross_salary: delta.grossSalary,
                      total_allowance: delta.totalAllowance,
                      total_ot_pay: delta.totalOtPay,
                      total_statutory_deductions: delta.totalStatutoryDeductions,
                      personal_income_tax: delta.personalIncomeTax,
                      advance_deductions: delta.advanceDeductions,
                      other_deductions: delta.otherDeductions,
                      net_salary: delta.netSalary,
                    }
                  : total,
              salaryProfiles: salaryProfiles.rows.map((sp) => ({
                baseSalary: Number(sp.base_salary),
                currency: sp.currency,
                salaryType: sp.salary_type,
                effectiveFrom: isoDate(sp.effective_from),
                effectiveTo: sp.effective_to ? isoDate(sp.effective_to) : null,
              })),
              items:
                adjustment && delta
                  ? delta.items.map((i) => ({
                      item_code: i.itemCode,
                      item_type: i.itemType,
                      description: i.description,
                      amount: i.delta,
                      before: i.before,
                      after: i.after,
                    }))
                  : items.rows,
            }),
          ],
        );
        if (total.user_id) {
          const event = payslipPublishedEvent({
            tenantId,
            userId: total.user_id,
            employeeId: total.employee_id,
            payslipId: payslip.rows[0].id,
            payrollRunId: runId,
            periodLabel: adjustment
              ? `${run.rows[0].period_code} (điều chỉnh)`
              : run.rows[0].period_code,
            actorUserId: principal.userId,
          });
          await db.query(
            `INSERT INTO integration_schema.outbox_events
              (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
             VALUES ($1,'hrm-payslip',$2,$3,$4,$5::jsonb,$6::timestamptz)`,
            [
              event.id,
              event.correlationId,
              event.type,
              event.version,
              JSON.stringify(event),
              event.occurredAt,
            ],
          );
        }
      }
      await lifecycleAudit(db, tenantId, principal.userId, 'PAYROLL_PAYSLIPS_PUBLISHED', runId, {
        runKind: adjustment ? 'ADJUSTMENT' : 'REGULAR',
        count: adjustment ? published : totals.rowCount,
      });
      return adjustment ? published : totals.rowCount;
    });
    return { data: { success: true, count } };
  }

  /**
   * Phiếu lương của chính mình. Giữ mọi trường cũ (web/mobile cũ đọc snapshotJson.period, .total, .items,
   * .salaryProfiles), thêm `lines`, `kind`, `adjustsPayslipId`; lọc công thức/đầu vào nội bộ và số tài khoản đầy đủ.
   */
  @Get('my-payslips')
  @RequirePermission('hrm.self.payslip')
  async myPayslips(@Req() req: Request) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.payslip',
    );
    const employee = await this.ctx.resolveEmployee(
      pool,
      tenantId,
      principal.userId,
    );
    const result = await pool.query(
      `SELECT s.*,to_char(p.to_date,'YYYY-MM') AS period_month
         FROM hrm_schema.payslips s
         JOIN hrm_schema.payroll_runs r ON r.tenant_id=s.tenant_id AND r.id=s.payroll_run_id
         JOIN hrm_schema.payroll_periods p ON p.tenant_id=r.tenant_id AND p.id=r.payroll_period_id
        WHERE s.tenant_id=$1 AND s.employee_id=$2 AND s.status IN ('PUBLISHED','VIEWED','DOWNLOADED') ORDER BY s.issued_at DESC`,
      [tenantId, employee.employeeId],
    );
    // Cài đặt phiếu lương: chỉ N tháng gần nhất, ẩn các khoản được chọn (tổng giữ nguyên), kèm trạng thái trao đổi với HR.
    const policy = await loadPayslipPolicy(pool, tenantId);
    const rows = keepRecentMonths(result.rows, policy.payslipHistoryMonths, (row) => String(row.period_month ?? ''));
    const feedback = await feedbackSummaries(pool, tenantId, rows as { id: string; published_at: unknown; feedback_status?: unknown }[]);
    return {
      data: rows.map((row) => {
        const snapshot = withoutHiddenItems(
          (row.snapshot_json as Record<string, unknown>) || {},
          policy.payslipHiddenItemCodes,
        );
        return {
          ...this.mapPayslip(row),
          snapshotJson: sanitizePayslipSnapshot(snapshot),
          lines: payslipLines(snapshot),
          kind: snapshot.kind === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'REGULAR',
          adjustsPayslipId: (snapshot.adjustsPayslipId as string | undefined) ?? null,
          feedback: feedback.get(row.id as string) ?? null,
        } satisfies HrmPayslip;
      }),
    };
  }

  /** Nhân viên đã mở phiếu: PUBLISHED -> VIEWED (giữ DOWNLOADED). Chỉ phiếu của chính mình. */
  @Post('my-payslips/:id/viewed')
  @RequirePermission('hrm.self.payslip')
  async markPayslipViewed(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.payslip',
    );
    requireUuid(id, 'Phiếu lương');
    const employee = await this.ctx.resolveEmployee(
      pool,
      tenantId,
      principal.userId,
    );
    const result = await pool.query(
      `UPDATE hrm_schema.payslips SET status=CASE WHEN status='PUBLISHED' THEN 'VIEWED' ELSE status END
        WHERE tenant_id=$1 AND id=$2 AND employee_id=$3 AND status IN ('PUBLISHED','VIEWED','DOWNLOADED')
        RETURNING id,status`,
      [tenantId, id, employee.employeeId],
    );
    if (!result.rowCount)
      throw new NotFoundException({
        statusCode: 404,
        code: 'HRM_PAYSLIP_NOT_FOUND',
        message: 'Không tìm thấy phiếu lương',
      });
    return { data: { id, status: result.rows[0].status } };
  }

  @Get('payroll-runs/:runId/payslips')
  @RequirePermission('hrm.payroll.read.unit')
  async listPayslips(@Req() req: Request, @Param('runId') runId: string) {
    const { context, employeeIds } = await payrollViewScope(this.ctx, req);
    const { pool, tenantId } = context;
    if (employeeIds) await this.assertFinalizedRun(pool, tenantId, runId);
    const res = await pool.query(
      `SELECT * FROM hrm_schema.payslips WHERE tenant_id = $1 AND payroll_run_id = $2${employeeIds ? ' AND employee_id = ANY($3::uuid[])' : ''}`,
      employeeIds ? [tenantId, runId, employeeIds] : [tenantId, runId],
    );
    return {
      // Xem theo đơn vị: không có thông tin ngân hàng, không có snapshot tính toán.
      data: res.rows.map((row) =>
        employeeIds
          ? {
              ...this.mapPayslip(row),
              snapshotJson: sanitizePayslipSnapshot(row.snapshot_json, { keepBeneficiary: false }),
            }
          : this.mapPayslip(row),
      ),
      meta: {
        total: res.rows.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  /** Lần bị trừ của khoản phạt theo bậc trong một lần tính: nhân viên → payItemId → các lần (từ input_snapshot đã lưu). */
  private async runPenaltyEvents(
    pool: { query: (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> },
    tenantId: string,
    runId: string,
  ) {
    // to_jsonb: chịu được CSDL chưa có cột input_snapshot (bản cài chưa chạy 0103).
    const rows = await pool.query(
      `SELECT t.employee_id, to_jsonb(t)->'input_snapshot'->'penalties' AS penalties FROM hrm_schema.payroll_employee_totals t
        WHERE t.tenant_id=$1 AND t.payroll_run_id=$2 AND jsonb_typeof(to_jsonb(t)->'input_snapshot'->'penalties')='array'`,
      [tenantId, runId],
    );
    return new Map(rows.rows.map((r) => [String(r.employee_id), penaltyEventsByPayItem(r.penalties)]));
  }

  /** Người xem theo đơn vị chỉ xem lần đã chốt. */
  private async assertFinalizedRun(
    pool: { query: (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> },
    tenantId: string,
    runId: string,
  ) {
    requireUuid(runId, 'Lần tính lương');
    const run = await pool.query(
      `SELECT id,status FROM hrm_schema.payroll_runs WHERE tenant_id=$1 AND id=$2`,
      [tenantId, runId],
    );
    assertRunVisible(run.rows[0], false);
  }

  private mapPeriod(row: Record<string, unknown>): HrmPayrollPeriod {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      periodCode: row.period_code as string,
      fromDate: isoDate(row.from_date),
      toDate: isoDate(row.to_date),
      timesheetPeriodId: row.timesheet_period_id as string | null,
      paymentDate: isoDate(row.payment_date),
      status: row.status as any,
      lockedAt: row.locked_at ? String(row.locked_at) : null,
      createdAt: String(row.created_at),
      updatedAt: timestamp(row.updated_at),
    };
  }

  private mapRun(row: Record<string, unknown>): HrmPayrollRun {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      payrollPeriodId: row.payroll_period_id as string,
      runNo: Number(row.run_no),
      calculationVersion: String(row.calculation_version),
      status: row.status as any,
      reviewerId: row.reviewer_id as string | null,
      reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
      reviewNotes: row.review_notes as string | null,
      approvedBy: row.approved_by as string | null,
      approvedAt: row.approved_at ? String(row.approved_at) : null,
      rejectedBy: row.rejected_by as string | null,
      rejectionReason: row.rejection_reason as string | null,
      finalizedBy: row.finalized_by as string | null,
      finalizedAt: row.finalized_at ? String(row.finalized_at) : null,
      calculatedAt: row.calculated_at ? String(row.calculated_at) : null,
      runKind: row.run_kind === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'REGULAR',
      adjustsRunId: (row.adjusts_run_id as string | null) ?? null,
      submittedBy: (row.submitted_by as string | null) ?? null,
      submittedAt: row.submitted_at ? String(row.submitted_at) : null,
      createdAt: String(row.created_at),
      updatedAt: timestamp(row.updated_at),
    };
  }

  private mapItem(row: Record<string, unknown>): HrmPayrollItem {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      payrollRunId: row.payroll_run_id as string,
      employeeId: row.employee_id as string,
      itemCode: row.item_code as string,
      itemType: row.item_type as any,
      description: row.description as string,
      quantity: Number(row.quantity),
      rate: Number(row.rate),
      amount: Number(row.amount),
      sourceType: row.source_type as string | null,
      sourceId: row.source_id as string | null,
      policyVersionId: row.policy_version_id as string | null,
      calculationSnapshot:
        (row.calculation_snapshot as Record<string, unknown>) || {},
      createdAt: String(row.created_at),
      updatedAt: timestamp(row.updated_at),
    };
  }

  private mapPayslip(row: Record<string, unknown>): HrmPayslip {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      payrollRunId: row.payroll_run_id as string,
      employeeId: row.employee_id as string,
      payslipNo: row.payslip_no as string,
      status: row.status as any,
      issuedAt: String(row.issued_at),
      publishedAt: row.published_at ? String(row.published_at) : null,
      fileId: row.file_id as string | null,
      snapshotJson: (row.snapshot_json as Record<string, unknown>) || {},
      createdAt: String(row.created_at),
    };
  }
}
