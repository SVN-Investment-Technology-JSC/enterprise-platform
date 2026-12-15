import {
  canSetContractSalary,
  insertContract,
  mapContract as mapContractRecord,
} from '../infrastructure/hrm-contracts.js';
import {
  createFamily,
  updateFamily,
  deleteFamily,
} from '../infrastructure/hrm-family.js';
import {
  lockLifecycleRow,
  updateLifecycleRow,
  lifecycleAudit,
  timestamp,
} from '../infrastructure/hrm-lifecycle.js';
import { deactivateEmployeeProfile } from '../infrastructure/hrm-decision-effects.js';
import type { Pool, PoolClient } from 'pg';
import { listCareerEvents, loadDirectManager } from '../infrastructure/hrm-personnel-decisions.js';
import { loadTeamEmployeeIds } from '../infrastructure/hrm-attendance-monitor.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import { careerIncludes, resolveCareerAccess } from '../infrastructure/hrm-career-access.js';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { ensureCoreEmployeeLink, refreshCoreEmployeeIdentity } from '../infrastructure/hrm-core-link.js';
import { isoDate, lockEmployee } from '../infrastructure/hrm-time.js';
import {
  requireDate,
  requireText,
  requireUuid,
} from '../infrastructure/hrm-validation.js';
import type {
  HrmEmployeeOption,
  HrmEmployeeProfile,
  HrmPositionProfile,
  HrmJobDescriptionItem,
  CreateEmployeeProfileRequest,
  CreateHrmEmployeeRequest,
  UpdateEmployeeProfileRequest,
  CreatePositionProfileRequest,
  UpdatePositionProfileRequest,
  HrmEmployeeDependent,
  CreateEmployeeDependentRequest,
  UpdateEmployeeDependentRequest,
  HrmEmploymentContract,
  CreateEmploymentContractRequest,
  HrmCareerHistoryItem,
  HrmCorePerson,
  InitializeHrmEmployeesRequest,
} from '@enterprise-platform/contracts-hrm';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Logger,
} from '@nestjs/common';
import type { Request } from 'express';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import {
  canSeeSalaryFields,
  redactContractSalary,
  redactProfileSalary,
  canSeeEmployeeSalary,
  canSeeInsurance,
} from '../infrastructure/hrm-salary-visibility.js';
import { loadSalaryRankFilter } from '../infrastructure/hrm-payslip-policy.js';
import {
  redactSensitiveDependent,
  redactSensitiveProfile,
} from '../infrastructure/hrm-profile-visibility.js';

@Controller('v1')
export class HrmEmployeeController {
  private readonly logger = new Logger(HrmEmployeeController.name);

  constructor(private readonly ctx: HrmContextService) {}

  @Get('employee-options')
  async employeeOptions(
    @Req() req: Request,
    @Query('page') pageStr?: string,
    @Query('page_size') sizeStr?: string,
    // Tham số cuối: Linkable gọi hàm này theo vị trí. Màn Đơn từ/Phê duyệt bật để tra tên người đã nghỉ.
    @Query('include_inactive') includeInactiveStr?: string,
  ): Promise<{ data: HrmEmployeeOption[]; meta: { total: number } }> {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.read');
    const page = Math.max(1, Number.parseInt(pageStr || '1', 10) || 1),
      size = Math.min(
        200,
        Math.max(1, Number.parseInt(sizeStr || '100', 10) || 100),
      );
    const includeInactive = includeInactiveStr === '1' || includeInactiveStr === 'true';
    const activeOnly = includeInactive ? '' : ` AND employment_status NOT IN ('RESIGNED','TERMINATED')`;
    const result = await pool.query(
      `SELECT employee_id AS "employeeId",employee_code AS "employeeCode",full_name AS "fullName",department_name AS "department",position_name AS "position",user_id AS "userId",count(*) OVER()::int AS total FROM hrm_schema.employee_directory WHERE tenant_id=$1 AND deleted_at IS NULL${activeOnly} ORDER BY full_name,employee_id LIMIT $2 OFFSET $3`,
      [tenantId, size, (page - 1) * size],
    );
    return {
      data: result.rows.map(({ total: _total, ...employee }) => employee),
      meta: { total: result.rows[0]?.total || 0 },
    };
  }

  // --------------------------------------------------------------------------
  // Employee Profile APIs (P2_S3_HRM_API.md § 7)
  // --------------------------------------------------------------------------

  /**
   * Ngữ cảnh danh sách nhân viên: người có `hrm.employee.read` xem mọi nhân viên (`branch` = null); người có phạm vi
   * "Hồ sơ cơ bản" theo nhánh (cấp ở màn Phân quyền) chỉ xem nhân sự trong nhánh, đã che lương và giấy tờ.
   */
  private async employeeListContext(req: Request) {
    try {
      return { context: await this.ctx.getContext(req, 'hrm.employee.read'), branch: null as string[] | null };
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      const context = await this.ctx.getContext(req, 'hrm.read');
      const branch = await this.ctx.branchScope(context, 'hrm.employee');
      if (!branch) throw error;
      return { context, branch };
    }
  }

  @Get('employees')
  async listEmployees(
    @Req() req: Request,
    @Query('status') status?: string,
    @Query('page') pageStr = '1',
    @Query('page_size') sizeStr = '20',
    @Query('search') search = '',
  ) {
    const { context, branch } = await this.employeeListContext(req);
    const { pool, tenantId } = context;
    const seesSalary = !branch && canSeeSalaryFields(context.principal.permissions, false);
    const page = Math.max(1, parseInt(pageStr, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(sizeStr, 10) || 20));
    const filter = `tenant_id = $1 AND deleted_at IS NULL
      AND ($2::text IS NULL OR employment_status = $2)
      AND ($3 = '' OR full_name ILIKE '%' || $3 || '%' OR employee_code ILIKE '%' || $3 || '%')
      AND ($4::uuid[] IS NULL OR employee_id = ANY($4::uuid[]))`;
    const args = [tenantId, status || null, search.trim(), branch];
    const count = await pool.query(
      `SELECT count(*)::int AS total FROM hrm_schema.employee_directory WHERE ${filter}`,
      args,
    );
    const rows = await pool.query(
      `SELECT ed.*,
        (SELECT COALESCE(ec.sign_date, ec.effective_from) FROM hrm_schema.employment_contracts ec
         WHERE ec.tenant_id = ed.tenant_id AND ec.employee_id = ed.employee_id AND ec.deleted_at IS NULL
           AND ec.parent_contract_id IS NULL
         ORDER BY (ec.status = 'ACTIVE') DESC, (ec.contract_type IN ('DEFINITE', 'INDEFINITE')) DESC, (ec.sign_date IS NOT NULL) DESC, ec.effective_from DESC, ec.created_at DESC LIMIT 1) AS contract_sign_date,
        (SELECT ec.contract_type FROM hrm_schema.employment_contracts ec
         WHERE ec.tenant_id = ed.tenant_id AND ec.employee_id = ed.employee_id AND ec.deleted_at IS NULL
           AND ec.parent_contract_id IS NULL
         ORDER BY (ec.status = 'ACTIVE') DESC, (ec.contract_type IN ('DEFINITE', 'INDEFINITE')) DESC, (ec.sign_date IS NOT NULL) DESC, ec.effective_from DESC, ec.created_at DESC LIMIT 1) AS contract_type
      FROM hrm_schema.employee_directory ed WHERE ${filter}
      ORDER BY ed.employee_code, ed.employee_id LIMIT $5 OFFSET $6`,
      [...args, pageSize, (page - 1) * pageSize],
    );
    // Người chỉ xem theo nhánh sơ đồ tổ chức không thấy thông tin nhạy cảm, bảo hiểm, lương.
    const seesSensitive = !branch && this.ctx.has(context, 'hrm.employee.sensitive');
    const keepInsurance = !branch && canSeeInsurance(context.principal.permissions, false);
    // Chức vụ thấp hơn không xem lương chức vụ cao hơn (Thiết lập lương).
    const rank = seesSalary ? await loadSalaryRankFilter(pool, tenantId, context.principal) : null;
    return {
      data: rows.rows.map((row) => {
        const isSelf = row.user_id === context.principal.userId;
        const profile = this.mapProfile(row);
        const visible = seesSensitive || isSelf ? profile : redactSensitiveProfile(profile, { keepInsurance });
        return isSelf || (seesSalary && canSeeEmployeeSalary(context.principal.permissions, isSelf, rank, String(row.employee_id)))
          ? visible
          : redactProfileSalary(visible);
      }),
      meta: { page, pageSize, total: count.rows[0].total },
    };
  }

  @Get('employees/accounts')
  async listUnlinkedAccounts(@Req() req: Request) {
    const { pool, tenantId } = await this.ctx.getContext(
      req,
      'hrm.employee.link-account',
    );
    const result = await pool.query(
      `SELECT u.id, u.full_name, u.email FROM core_schema.users u
      WHERE u.status='active' AND u.is_active = true
        AND (u.username IS NULL OR u.username NOT IN ('admin', 'superadmin'))
        AND (u.email IS NULL OR u.email NOT LIKE 'admin@%')
        AND NOT EXISTS (
        SELECT 1 FROM core_schema.employees e WHERE e.tenant_id = $1 AND e.user_id = u.id)
      ORDER BY u.full_name, u.id`,
      [tenantId],
    );
    return {
      data: result.rows.map((row) => ({
        id: row.id,
        fullName: row.full_name,
        email: row.email,
      })),
    };
  }

  /**
   * Người đã khai báo ở Core (nhân sự hoặc tài khoản) nhưng chưa có hồ sơ HRM. Đây là nguồn duy nhất của thao tác
   * "Khởi tạo hồ sơ HRM": HRM không tự tạo người mới.
   */
  @Get('employees/core-people')
  async listCorePeople(@Req() req: Request) {
    const { pool, tenantId } = await this.ctx.getContext(req, 'hrm.employee.manage');
    const result = await pool.query(
      `SELECT e.id AS employee_id, e.user_id, e.full_name, e.work_email AS email, 'employee' AS source
         FROM core_schema.employees e
        WHERE e.tenant_id = $1 AND e.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM hrm_schema.employee_profiles p
                           WHERE p.tenant_id = e.tenant_id AND p.employee_id = e.id AND p.deleted_at IS NULL)
        UNION ALL
       SELECT NULL, u.id, u.full_name, u.email, 'user'
         FROM core_schema.users u
        WHERE u.status = 'active' AND u.is_active = true
          AND (u.username IS NULL OR u.username NOT IN ('admin', 'superadmin'))
          AND (u.email IS NULL OR u.email NOT LIKE 'admin@%')
          AND NOT EXISTS (SELECT 1 FROM core_schema.employees e WHERE e.user_id = u.id AND e.deleted_at IS NULL)
        ORDER BY 3, 2`,
      [tenantId],
    );
    return {
      data: result.rows.map(
        (row): HrmCorePerson => ({
          employeeId: (row.employee_id as string | null) ?? null,
          userId: (row.user_id as string | null) ?? null,
          fullName: row.full_name as string,
          email: (row.email as string | null) ?? null,
          source: row.source as 'employee' | 'user',
        }),
      ),
    };
  }

  @Get('my-profile')
  async getMyProfile(@Req() req: Request) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.read',
    );
    try {
      let profileRow: Record<string, unknown> | null = null;
      try {
        const res = await pool.query(
          `SELECT * FROM hrm_schema.employee_directory
          WHERE tenant_id = $1 AND user_id = $2 AND deleted_at IS NULL`,
          [tenantId, principal.userId],
        );
        if (res.rows[0]) profileRow = res.rows[0];
      } catch (viewErr) {
        this.logger.warn(`employee_directory view query failed: ${viewErr instanceof Error ? viewErr.message : String(viewErr)}`);
      }

      if (!profileRow) {
        const baseRes = await pool.query(
          `SELECT 
             e.id AS employee_id, e.tenant_id, e.user_id, ep.employee_code, e.full_name, e.work_email,
             ep.personal_email, ep.phone, ep.date_of_birth, ep.gender, ep.identity_card_number,
             ep.identity_card_issued_date, ep.identity_card_issued_place, ep.tax_code, ep.social_insurance_number,
             ep.bank_account_number, ep.bank_name, ep.bank_branch, ep.current_address, ep.permanent_address,
             ep.emergency_contact_name, ep.emergency_contact_phone, ep.emergency_contact_relationship,
             ep.join_date, ep.official_date, ep.employment_status, ep.note, ep.marital_status,
             ep.nationality, ep.ethnicity, ep.religion, ep.place_of_birth, ep.hometown
           FROM core_schema.employees e
           LEFT JOIN hrm_schema.employee_profiles ep ON ep.employee_id = e.id AND ep.tenant_id = e.tenant_id AND ep.deleted_at IS NULL
           WHERE e.tenant_id = $1 AND e.user_id = $2 AND e.deleted_at IS NULL LIMIT 1`,
          [tenantId, principal.userId],
        );
        if (baseRes.rows[0]) {
          const baseRow = baseRes.rows[0];
          if (!baseRow.employee_code)
            throw new NotFoundException({
              code: 'HRM_PROFILE_NOT_INITIALIZED',
              message: 'Hồ sơ nhân sự HRM của bạn chưa được khởi tạo. Vui lòng liên hệ bộ phận Nhân sự.',
            });
          profileRow = baseRow;
        }
      }

      if (!profileRow) {
        throw new NotFoundException({
          code: 'HRM_EMPLOYEE_NOT_FOUND',
          message:
            'Tài khoản chưa được liên kết hồ sơ nhân viên. Vui lòng liên hệ HR.',
        });
      }

      const employeeId = profileRow.employee_id as string;
      let familyRows: any[] = [];
      let contractRows: any[] = [];
      try {
        const family = await pool.query(
          'SELECT * FROM hrm_schema.employee_family_members WHERE tenant_id=$1 AND employee_id=$2 AND deleted_at IS NULL ORDER BY created_at,id',
          [tenantId, employeeId],
        );
        familyRows = family.rows;
      } catch {
        // fallback
      }
      try {
        const contracts = await pool.query(
          'SELECT * FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND employee_id=$2 AND deleted_at IS NULL ORDER BY effective_from DESC,id',
          [tenantId, employeeId],
        );
        contractRows = contracts.rows;
      } catch {
        // fallback
      }

      return {
        data: this.mapProfile(
          profileRow,
          await this.managerOrg(pool, tenantId, employeeId),
          familyRows.map((row) => this.mapDependent(row)),
          contractRows.map((row) => this.mapContract(row)),
        ),
      };
    } catch (err) {
      if (err instanceof NotFoundException) throw err;
      this.logger.error(`getMyProfile error: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  /**
   * Lịch sử bổ nhiệm và công tác của chính mình: quyết định đã ghi nhận hoặc đã áp dụng và mốc hợp đồng.
   * `include=pending,salary` (tuỳ chọn, giao diện web dùng): thêm quyết định chờ hiệu lực và mốc lương (cần
   * `hrm.self.salary`). Không gửi `include` thì dữ liệu như bản cũ (ứng dụng di động).
   */
  @Get('my-profile/career-events')
  @RequirePermission('hrm.self.read')
  async getMyCareerEvents(@Req() req: Request, @Query('include') include?: string) {
    const context = await this.ctx.getContext(req, 'hrm.self.read');
    const { pool, tenantId, principal } = context;
    const emp = await pool.query(
      `SELECT id FROM core_schema.employees WHERE tenant_id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [tenantId, principal.userId],
    );
    const employeeId = emp.rows[0]?.id;
    const wants = careerIncludes(include);
    const access = await resolveCareerAccess({
      has: (action) => Boolean(this.ctx.has(context, action)),
      isSelf: true,
      wantsSalary: wants.salary,
      inTeam: async () => false,
    });
    return {
      data: employeeId
        ? await listCareerEvents(pool, tenantId, employeeId, {
            includePending: wants.pending,
            includeSalary: access.salary,
          })
        : [],
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  /**
   * Quá trình công tác của một nhân viên: `hrm.career.read` (toàn công ty), `hrm.career.read.unit` (nhân viên thuộc
   * cấp theo sơ đồ tổ chức) hoặc chính mình với `hrm.self.read`. Mốc lương chỉ kèm khi người xem được xem lương của
   * người này (xem `resolveCareerAccess`).
   */
  @Get('employees/:employeeId/career-events')
  @RequirePermission('hrm.read')
  async getCareerEvents(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Query('include') include?: string,
  ) {
    requireUuid(employeeId, 'employeeId');
    const context = await this.ctx.getContext(req, 'hrm.read');
    const { pool, tenantId, principal } = context;
    const own = await pool.query(
      `SELECT id FROM core_schema.employees WHERE tenant_id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [tenantId, principal.userId],
    );
    const ownId = (own.rows[0]?.id as string | undefined) ?? null;
    const wants = careerIncludes(include);
    const access = await resolveCareerAccess({
      has: (action) => Boolean(this.ctx.has(context, action)),
      isSelf: ownId === employeeId,
      wantsSalary: wants.salary,
      inTeam: async () =>
        ownId ? (await loadTeamEmployeeIds(pool, tenantId, ownId)).includes(employeeId) : false,
    });
    if (!access.allowed)
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Bạn không có quyền xem quá trình công tác của nhân viên này',
      });
    return {
      data: await listCareerEvents(pool, tenantId, employeeId, {
        includePending: wants.pending,
        includeSalary: access.salary,
      }),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Get('my-profile/career-history')
  async getMyCareerHistory(@Req() req: Request) {
    try {
      const { pool, tenantId, principal } = await this.ctx.getContext(
        req,
        'hrm.self.read',
      );
      const empRes = await pool.query(
        `SELECT id FROM core_schema.employees WHERE tenant_id = $1 AND user_id = $2 AND deleted_at IS NULL`,
        [tenantId, principal.userId],
      );
      const employeeId = empRes.rows[0]?.id;
      if (!employeeId) {
        return { data: [] as HrmCareerHistoryItem[] };
      }

      const userRes = await pool.query(
        `SELECT user_id FROM core_schema.employees WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL LIMIT 1`,
        [employeeId, tenantId],
      );
      const linkedUserId = userRes.rows[0]?.user_id || null;

      const query = `
        SELECT 
          a.id AS assignment_id,
          a.node_id AS position_node_id,
          pos.name  AS position_name,
          pos.code  AS position_code,
          unit.id   AS unit_node_id,
          unit.name AS unit_name,
          a.is_primary,
          a.start_date,
          a.end_date,
          a.status,
          a.note,
          a.created_at
        FROM core_schema.organization_node_assignments a
        JOIN core_schema.organization_nodes pos ON pos.id = a.node_id AND pos.deleted_at IS NULL
        LEFT JOIN core_schema.organization_nodes unit ON unit.id = pos.parent_id AND unit.deleted_at IS NULL
        WHERE a.deleted_at IS NULL
          AND (
            a.employee_id = $1 
            OR ($2::uuid IS NOT NULL AND a.user_id = $2::uuid)
          )
        ORDER BY a.start_date DESC NULLS LAST, a.created_at DESC;
      `;
      const result = await pool.query(query, [employeeId, linkedUserId]);
      return {
        data: result.rows.map(
          (row): HrmCareerHistoryItem => ({
            assignmentId: row.assignment_id,
            positionNodeId: row.position_node_id,
            positionName: row.position_name,
            positionCode: row.position_code || '',
            unitNodeId: row.unit_node_id,
            unitName: row.unit_name || 'Hội đồng / Trực thuộc doanh nghiệp',
            isPrimary: Boolean(row.is_primary),
            startDate: row.start_date ? String(row.start_date).slice(0, 10) : null,
            endDate: row.end_date ? String(row.end_date).slice(0, 10) : null,
            status: row.status,
            note: row.note,
          }),
        ),
      };
    } catch (err) {
      this.logger.warn(`Failed to retrieve career history for my-profile: ${err instanceof Error ? err.message : String(err)}`);
      return { data: [] as HrmCareerHistoryItem[] };
    }
  }

  @Post('employees/:employeeId/link-account')
  async linkAccount(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Body() body: { userId: string; reason: string },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.link-account',
    );
    requireUuid(employeeId, 'employeeId');
    requireUuid(body.userId, 'userId');
    requireText(body.reason, 'reason', 2000);
    try {
      return await hrmTransaction(pool, async (db) => {
        await lockEmployee(db, tenantId, employeeId);
        const employee = await db.query(
          `SELECT user_id FROM core_schema.employees WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE`,
          [tenantId, employeeId],
        );
        if (!employee.rows[0])
          throw new NotFoundException('Không tìm thấy nhân viên');
        if (employee.rows[0].user_id === body.userId)
          return { data: { employeeId, userId: body.userId } };
        if (employee.rows[0].user_id)
          throw new ConflictException(
            'Hồ sơ đã liên kết tài khoản; cần xử lý chuyển giao riêng',
          );
        const user = await db.query(
          `SELECT id FROM core_schema.users WHERE id=$1 AND status='active' AND is_active=true FOR SHARE`,
          [body.userId],
        );
        if (!user.rowCount)
          throw new BadRequestException(
            'Tài khoản không hoạt động trong tenant',
          );
        await db.query(
          `UPDATE core_schema.employees SET user_id=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2`,
          [tenantId, employeeId, body.userId],
        );
        await db.query(
          `INSERT INTO hrm_schema.audit_log (tenant_id,actor_id,action,entity_id,detail) VALUES ($1,$2,'EMPLOYEE_ACCOUNT_LINKED',$3,$4)`,
          [tenantId, principal.userId, employeeId, JSON.stringify(body)],
        );
        return { data: { employeeId, userId: body.userId } };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Tài khoản đã liên kết hồ sơ khác');
      throw error;
    }
  }

  /**
   * Khởi tạo hồ sơ HRM cho nhiều người đã có ở Core trong một giao dịch (nạp lại sau khi reset HRM). Mỗi dòng như
   * `POST /employees`; sai một dòng thì không tạo dòng nào. Mã nhân viên không được trùng nhau trong cùng lô.
   */
  /** Đồng bộ họ tên, email công việc của nhân sự có tài khoản theo tài khoản Core hiện tại (Core đổi thì HRM theo). */
  @Post('employees/refresh-from-core')
  async refreshFromCore(@Req() req: Request) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.employee.manage');
    const updated = await hrmTransaction(pool, async (client) => {
      const ids = await refreshCoreEmployeeIdentity(client, tenantId);
      if (ids.length)
        await lifecycleAudit(client, tenantId, principal.userId, 'EMPLOYEE_IDENTITY_REFRESHED_FROM_CORE', tenantId, {
          count: ids.length,
        });
      return ids;
    });
    return { data: { updated: updated.length } };
  }

  @Post('employees/initialize-bulk')
  async initializeEmployeesBulk(@Req() req: Request, @Body() body: InitializeHrmEmployeesRequest) {
    const { pool, tenantId, principal } = await this.ctx.getContext(req, 'hrm.employee.manage');
    const items = body?.items;
    if (!Array.isArray(items) || !items.length || items.length > 200)
      throw new BadRequestException('Chọn từ 1 đến 200 người để khởi tạo hồ sơ HRM.');
    const codes = new Set<string>();
    const seen = new Set<string>();
    const resolved = items.map((item, index) => {
      const row = `Dòng ${index + 1}`;
      this.validateProfile(item);
      const raw = item as unknown as Record<string, unknown>;
      if (raw['fullName'] !== undefined || raw['workEmail'] !== undefined)
        throw new BadRequestException({
          code: 'HRM_CORE_OWNED_FIELD',
          message: `${row}: họ tên và email công việc do Core quản lý.`,
        });
      const employeeId = item.employeeId ? requireUuid(item.employeeId, `${row}: nhân sự Core`) : null;
      const userId = item.userId ? requireUuid(item.userId, `${row}: tài khoản`) : null;
      if (Boolean(employeeId) === Boolean(userId))
        throw new BadRequestException(`${row}: chọn một người đã khai báo ở Core.`);
      const key = (employeeId ?? userId) as string;
      if (seen.has(key)) throw new BadRequestException(`${row}: người này bị chọn hai lần.`);
      seen.add(key);
      const code = item.employeeCode.trim().toLowerCase();
      if (codes.has(code)) throw new BadRequestException(`${row}: mã nhân viên "${item.employeeCode}" bị trùng trong lô.`);
      codes.add(code);
      return { item, employeeId, userId };
    });
    try {
      const created = await hrmTransaction(pool, async (client) => {
        const targets: { id: string; item: CreateHrmEmployeeRequest; source: string }[] = [];
        // Tài khoản chưa có nhân sự: tạo dòng liên kết (sao chép họ tên, email từ tài khoản Core) trong cùng giao dịch.
        for (const row of resolved)
          targets.push({
            id: row.employeeId ?? (await ensureCoreEmployeeLink(client, tenantId, row.userId as string)),
            item: row.item,
            source: row.employeeId ? 'core-employee' : 'core-user',
          });
        for (const target of targets) {
          const core = await client.query(
            `SELECT id FROM core_schema.employees WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL FOR SHARE`,
            [tenantId, target.id],
          );
          if (!core.rows[0]) throw new NotFoundException('Có nhân sự không tồn tại ở Core. Khai báo tại Core trước.');
          await this.insertProfile(client, tenantId, target.id, principal.userId, target.item);
          await lifecycleAudit(client, tenantId, principal.userId, 'EMPLOYEE_PROFILE_INITIALIZED', target.id, {
            employeeCode: target.item.employeeCode,
            source: target.source,
            bulk: true,
          });
        }
        return targets.map((t) => t.id);
      });
      return { data: { created: created.length, employeeIds: created } };
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Có người đã có hồ sơ HRM hoặc mã nhân viên đã được sử dụng. Không tạo hồ sơ nào.');
      throw error;
    }
  }

  @Post('employees')
  async createEmployee(
    @Req() req: Request,
    @Body() body: CreateHrmEmployeeRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.manage',
    );
    this.validateProfile(body);
    const raw = body as unknown as Record<string, unknown>;
    if (raw['fullName'] !== undefined || raw['workEmail'] !== undefined)
      throw new BadRequestException({
        code: 'HRM_CORE_OWNED_FIELD',
        message: 'Họ tên và email công việc do Core quản lý. HRM chỉ khởi tạo hồ sơ cho nhân sự đã có ở Core.',
      });
    const coreEmployeeId = body.employeeId ? requireUuid(body.employeeId, 'Nhân sự Core') : null;
    const userId = body.userId ? requireUuid(body.userId, 'Tài khoản') : null;
    if (Boolean(coreEmployeeId) === Boolean(userId))
      throw new BadRequestException('Chọn một người đã khai báo ở Core để khởi tạo hồ sơ HRM.');
    try {
      const id = await hrmTransaction(pool, async (client) => {
        // Tài khoản chưa có nhân sự: tạo dòng liên kết (sao chép họ tên, email từ tài khoản Core) trong cùng giao dịch.
        const id = coreEmployeeId ?? (await ensureCoreEmployeeLink(client, tenantId, userId as string));
        const core = await client.query(
          `SELECT id FROM core_schema.employees WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL FOR SHARE`,
          [tenantId, id],
        );
        if (!core.rows[0]) throw new NotFoundException('Nhân sự không tồn tại ở Core. Khai báo nhân sự tại Core trước.');
        await this.insertProfile(client, tenantId, id, principal.userId, body);
        await lifecycleAudit(client, tenantId, principal.userId, 'EMPLOYEE_PROFILE_INITIALIZED', id, {
          employeeCode: body.employeeCode,
          source: coreEmployeeId ? 'core-employee' : 'core-user',
        });
        return id;
      });
      const directory = await pool.query(
        `SELECT * FROM hrm_schema.employee_directory WHERE tenant_id = $1 AND employee_id = $2`,
        [tenantId, id],
      );
      return { data: this.mapProfile(directory.rows[0]) };
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Nhân sự đã có hồ sơ HRM hoặc mã nhân viên đã được sử dụng');
      throw error;
    }
  }


  @Patch('my-profile')
  async updateMyProfile(
    @Req() req: Request,
    @Body() body: UpdateEmployeeProfileRequest & { fullName?: string },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.profile.write',
    );
    const employee = await this.ctx.resolveEmployee(
      pool,
      tenantId,
      principal.userId,
    );
    const targetEmployeeId = employee.employeeId;

    const clean = (v: string | null | undefined) =>
      v === undefined ? undefined : (v?.trim() || null);

    // Họ tên, ngày sinh, CCCD (số, ngày cấp, nơi cấp) là thông tin định danh: thay đổi phải gửi đơn đính chính
    // để được duyệt. Gửi lại đúng giá trị hiện tại thì bỏ qua (giao diện hay gửi nguyên cả biểu mẫu).
    const current = (
      await pool.query(
        `SELECT date_of_birth, identity_card_number, identity_card_issued_date, identity_card_issued_place
           FROM hrm_schema.employee_profiles WHERE tenant_id = $1 AND employee_id = $2`,
        [tenantId, targetEmployeeId],
      )
    ).rows[0] as Record<string, unknown> | undefined;
    const same = (incoming: string | null | undefined, existing: unknown) =>
      incoming === undefined ||
      (incoming ?? '') === (existing instanceof Date ? this.toDateString(existing) : String(existing ?? ''));
    const protectedChanges: string[] = [];
    if (body.fullName !== undefined && (body.fullName ?? '').trim() !== (employee.fullName ?? '').trim())
      protectedChanges.push('fullName');
    if (!same(clean(body.dateOfBirth), current?.date_of_birth)) protectedChanges.push('dateOfBirth');
    if (!same(clean(body.identityCardNumber), current?.identity_card_number)) protectedChanges.push('identityCardNumber');
    if (!same(clean(body.identityCardIssuedDate), current?.identity_card_issued_date))
      protectedChanges.push('identityCardIssuedDate');
    if (!same(clean(body.identityCardIssuedPlace), current?.identity_card_issued_place))
      protectedChanges.push('identityCardIssuedPlace');
    if (protectedChanges.length)
      throw new BadRequestException({
        code: 'HRM_PROFILE_CHANGE_REQUIRES_APPROVAL',
        message:
          'Họ tên, ngày sinh và giấy tờ định danh (CCCD) cần gửi đơn đính chính hồ sơ để được duyệt.',
        fields: protectedChanges,
      });
    const updatedFullName = employee.fullName;

    const personalEmail = clean(body.personalEmail);
    if (personalEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(personalEmail)) {
      throw new BadRequestException('Email cá nhân không hợp lệ');
    }

    const dateOfBirth = clean(body.dateOfBirth);
    if (dateOfBirth) requireDate(dateOfBirth, 'Ngày sinh');

    const identityCardIssuedDate = clean(body.identityCardIssuedDate);
    if (identityCardIssuedDate)
      requireDate(identityCardIssuedDate, 'Ngày cấp CCCD');

    const gender = clean(body.gender);
    if (gender && !['MALE', 'FEMALE', 'OTHER'].includes(gender)) {
      throw new BadRequestException('Giới tính không hợp lệ');
    }

    const fieldMap: Array<[string, string | null | undefined]> = [
      ['personal_email', personalEmail],
      ['phone', clean(body.phone)],
      ['gender', gender],
      ['current_address', clean(body.currentAddress)],
      ['permanent_address', clean(body.permanentAddress)],
      ['emergency_contact_name', clean(body.emergencyContactName)],
      ['emergency_contact_phone', clean(body.emergencyContactPhone)],
      ['emergency_contact_relationship', clean(body.emergencyContactRelationship)],
      ['marital_status', clean(body.maritalStatus)],
      ['nationality', clean(body.nationality)],
      ['ethnicity', clean(body.ethnicity)],
      ['religion', clean(body.religion)],
      ['place_of_birth', clean(body.placeOfBirth)],
      ['hometown', clean(body.hometown)],
    ];

    const setClauses: string[] = [];
    const values: unknown[] = [tenantId, targetEmployeeId];

    for (const [col, val] of fieldMap) {
      if (val !== undefined) {
        values.push(val);
        setClauses.push(`${col} = $${values.length}`);
      }
    }

    const changedFields = fieldMap.filter(([, v]) => v !== undefined).map(([col]) => col);
    values.push(principal.userId);
    setClauses.push(`updated_by = $${values.length}`);
    setClauses.push(`updated_at = now()`);

    const res = await pool.query(
      `UPDATE hrm_schema.employee_profiles
       SET ${setClauses.join(', ')}
       WHERE tenant_id = $1 AND employee_id = $2
       RETURNING *`,
      values,
    );
    if (changedFields.length)
      await lifecycleAudit(pool, tenantId, principal.userId, 'MY_PROFILE_UPDATED', targetEmployeeId, {
        fields: changedFields,
      });

    return {
      data: this.mapProfile({
        ...(res.rows[0] ?? {}),
        employee_id: targetEmployeeId,
        tenant_id: tenantId,
        full_name: updatedFullName,
        user_id: principal.userId,
      }),
    };
  }

  /**
   * Thông tin nhận tiền của một người theo tài khoản (tên, số tài khoản, ngân hàng), dùng khi chọn người nhận ở hồ sơ
   * thanh toán. Chỉ đọc. Cùng luật che dữ liệu nhạy cảm như hồ sơ nhân viên: chính chủ hoặc người có
   * hrm.employee.sensitive (hay quản trị HRM) mới thấy STK và ngân hàng; người khác nhận null.
   */
  @Get('employees/by-user/:userId/payee')
  async getPayeeByUser(@Req() req: Request, @Param('userId') userId: string) {
    const context = await this.ctx.getContext(req, 'hrm.read');
    const { pool, tenantId } = context;
    requireUuid(userId, 'Tài khoản');
    const res = await pool.query(
      `SELECT full_name, bank_account_number, bank_name FROM hrm_schema.employee_directory
      WHERE tenant_id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1`,
      [tenantId, userId],
    );
    const row = res.rows[0] as Record<string, string | null> | undefined;
    if (!row) {
      throw new NotFoundException({
        code: 'HRM_EMPLOYEE_NOT_FOUND',
        message: 'Tài khoản chưa được liên kết hồ sơ nhân viên',
      });
    }
    const payee = {
      fullName: row.full_name ?? null,
      bankAccountNumber: row.bank_account_number ?? null,
      bankName: row.bank_name ?? null,
    };
    const isSelf = userId === context.principal.userId;
    return {
      data: isSelf || this.ctx.has(context, 'hrm.employee.sensitive') ? payee : redactSensitiveProfile(payee),
    };
  }

  @Get('employees/:employeeId/profile')
  async getEmployeeProfile(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
  ) {
    requireUuid(employeeId, 'Nhân viên');
    let context: Awaited<ReturnType<HrmContextService['getRequestContext']>>;
    let basicOnly = false;
    try {
      context = await this.ctx.getRequestContext(req, employeeId, 'hrm.employee.read', 'hrm.self.read');
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      const base = await this.ctx.getContext(req, 'hrm.read');
      const branch = await this.ctx.branchScope(base, 'hrm.employee');
      if (!branch?.includes(employeeId)) throw error;
      context = { ...base, employeeId };
      basicOnly = true;
    }
    const { pool, tenantId } = context;
    const res = await pool.query(
      `SELECT * FROM hrm_schema.employee_directory
      WHERE tenant_id = $1 AND employee_id = $2 AND deleted_at IS NULL`,
      [tenantId, employeeId],
    );
    if (res.rows.length === 0) {
      throw new NotFoundException({
        code: 'HRM_EMPLOYEE_NOT_FOUND',
        message: `Employee profile not found for ID: ${employeeId}`,
      });
    }
    if (basicOnly) {
      // Hợp đồng lao động chỉ kèm theo khi người xem có phạm vi nhánh "Hợp đồng lao động" gồm nhân viên này; luôn che lương.
      const contractBranch = await this.ctx.branchScope(context, 'hrm.contract');
      const contracts = contractBranch?.includes(employeeId)
        ? (await this.loadContracts(pool, tenantId, employeeId)).map((c) => redactContractSalary(c))
        : [];
      const basic = this.mapProfile(res.rows[0], await this.managerOrg(pool, tenantId, employeeId), [], contracts);
      return {
        data: redactProfileSalary(redactSensitiveProfile(basic)),
        meta: { requestId: req.headers['x-request-id'] as string },
      };
    }
    // Query dependents for this employee
    const depRes = await pool.query(
      `SELECT * FROM hrm_schema.employee_family_members
       WHERE tenant_id = $1 AND employee_id = $2 AND deleted_at IS NULL
       ORDER BY created_at ASC`,
      [tenantId, employeeId],
    );
    const dependents = depRes.rows.map((r) => this.mapDependent(r));

    // Query employment contracts for this employee
    const contracts = await this.loadContracts(pool, tenantId, employeeId);

    const profile = this.mapProfile(
      res.rows[0],
      await this.managerOrg(pool, tenantId, employeeId),
      dependents,
      contracts,
    );
    const isSelf = res.rows[0].user_id === context.principal.userId;
    const visible =
      isSelf || this.ctx.has(context, 'hrm.employee.sensitive')
        ? profile
        : redactSensitiveProfile(profile, { keepInsurance: canSeeInsurance(context.principal.permissions, false) });
    const rank = isSelf ? null : await loadSalaryRankFilter(pool, tenantId, context.principal);
    return {
      data: canSeeEmployeeSalary(context.principal.permissions, isSelf, rank, employeeId)
        ? visible
        : redactProfileSalary(visible),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Get('employees/:employeeId/career-history')
  async getCareerHistory(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
  ) {
    try {
      requireUuid(employeeId, 'employeeId');

      const { pool, tenantId } = await this.ctx.getRequestContext(
        req,
        employeeId,
        'hrm.employee.read',
        'hrm.self.read',
      );

      // 1. Tìm user_id của nhân viên để truy vấn cả trường hợp bổ nhiệm theo user_id hoặc employee_id
      const userRes = await pool.query(
        `SELECT user_id FROM core_schema.employees WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL LIMIT 1`,
        [employeeId, tenantId],
      );
      const linkedUserId = userRes.rows[0]?.user_id || null;

      // 2. Truy vấn an toàn: Hỗ trợ cả trường hợp DB có view core_schema.employee_career_history hoặc truy vấn bảng gốc
      const query = `
        SELECT 
          a.id AS assignment_id,
          a.node_id AS position_node_id,
          pos.name  AS position_name,
          pos.code  AS position_code,
          unit.id   AS unit_node_id,
          unit.name AS unit_name,
          a.is_primary,
          a.start_date,
          a.end_date,
          a.status,
          a.note,
          a.created_at
        FROM core_schema.organization_node_assignments a
        JOIN core_schema.organization_nodes pos ON pos.id = a.node_id AND pos.deleted_at IS NULL
        LEFT JOIN core_schema.organization_nodes unit ON unit.id = pos.parent_id AND unit.deleted_at IS NULL
        WHERE a.deleted_at IS NULL
          AND (
            a.employee_id = $1 
            OR ($2::uuid IS NOT NULL AND a.user_id = $2::uuid)
          )
        ORDER BY a.start_date DESC NULLS LAST, a.created_at DESC;
      `;

      const result = await pool.query(query, [employeeId, linkedUserId]);

      return {
        data: result.rows.map(
          (row): HrmCareerHistoryItem => ({
            assignmentId: row.assignment_id,
            positionNodeId: row.position_node_id,
            positionName: row.position_name,
            positionCode: row.position_code || '',
            unitNodeId: row.unit_node_id,
            unitName: row.unit_name || 'Hội đồng / Trực thuộc doanh nghiệp',
            isPrimary: Boolean(row.is_primary),
            startDate: row.start_date ? String(row.start_date).slice(0, 10) : null,
            endDate: row.end_date ? String(row.end_date).slice(0, 10) : null,
            status: row.status,
            note: row.note,
          }),
        ),
      };
    } catch (err) {
      this.logger.warn(
        `Failed to retrieve career history for employee ${employeeId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      // Fallback gracefully để không crash UI Profile của nhân viên
      return { data: [] as HrmCareerHistoryItem[] };
    }
  }

  @Post('employees/:employeeId/profile')
  async createEmployeeProfile(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Body() body: CreateEmployeeProfileRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.manage',
    );
    requireUuid(employeeId, 'Nhân viên');
    this.validateProfile(body);
    try {
      const row = await hrmTransaction(pool, async (client) => {
        // Nhân sự phải đã có ở Core; HRM không tự tạo.
        const employee = await client.query(
          'SELECT id FROM core_schema.employees WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL',
          [tenantId, employeeId],
        );
        if (!employee.rows[0])
          throw new NotFoundException('Nhân viên Core không tồn tại');
        return this.insertProfile(
          client,
          tenantId,
          employeeId,
          principal.userId,
          body,
        );
      });
      return { data: this.mapProfile(row) };
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Hồ sơ hoặc mã nhân viên đã tồn tại');
      throw error;
    }
  }

  private validateProfile(body: CreateEmployeeProfileRequest) {
    requireText(body.employeeCode, 'Mã nhân viên', 50);
    requireDate(body.joinDate, 'Ngày vào làm');
    if (body.officialDate) requireDate(body.officialDate, 'Ngày chính thức');
    if (
      body.employmentStatus &&
      !['PROBATION', 'OFFICIAL', 'ON_LEAVE', 'RESIGNED', 'TERMINATED'].includes(
        body.employmentStatus,
      )
    ) {
      throw new BadRequestException('Trạng thái nhân viên không hợp lệ');
    }
  }

  private async insertProfile(
    client: PoolClient,
    tenantId: string,
    employeeId: string,
    actorId: string,
    body: CreateEmployeeProfileRequest,
  ): Promise<Record<string, unknown>> {
    const res = await client.query(
      `INSERT INTO hrm_schema.employee_profiles (
        employee_id, tenant_id, employee_code, personal_email, phone, date_of_birth, gender,
        identity_card_number, identity_card_issued_date, identity_card_issued_place,
        tax_code, social_insurance_number, bank_account_number, bank_name, bank_branch,
        current_address, permanent_address, emergency_contact_name, emergency_contact_phone,
        emergency_contact_relationship, join_date, official_date, employment_status, note,
        marital_status, nationality, ethnicity, religion, place_of_birth, hometown,
        created_by, updated_by
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10,
        $11, $12, $13, $14, $15,
        $16, $17, $18, $19,
        $20, $21, $22, $23, $24,
        $25, $26, $27, $28, $29, $30,
        $31, $31
      ) RETURNING *`,
      [
        employeeId,
        tenantId,
        body.employeeCode,
        body.personalEmail || null,
        body.phone || null,
        body.dateOfBirth || null,
        body.gender || null,
        body.identityCardNumber || null,
        body.identityCardIssuedDate || null,
        body.identityCardIssuedPlace || null,
        body.taxCode || null,
        body.socialInsuranceNumber || null,
        body.bankAccountNumber || null,
        body.bankName || null,
        body.bankBranch || null,
        body.currentAddress || null,
        body.permanentAddress || null,
        body.emergencyContactName || null,
        body.emergencyContactPhone || null,
        body.emergencyContactRelationship || null,
        body.joinDate,
        body.officialDate || null,
        body.employmentStatus || 'OFFICIAL',
        body.note || null,
        body.maritalStatus || null,
        body.nationality || 'Việt Nam',
        body.ethnicity || 'Kinh',
        body.religion || null,
        body.placeOfBirth || null,
        body.hometown || null,
        actorId,
      ],
    );
    return res.rows[0];
  }

  @Patch('employees/:employeeId/profile')
  async updateEmployeeProfile(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Body() body: UpdateEmployeeProfileRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.manage',
    );
    const row = await hrmTransaction(pool, async (db) => {
      await lockEmployee(db, tenantId, employeeId);
      const before = await lockLifecycleRow(
        db,
        'employee_profiles',
        tenantId,
        employeeId,
        body.expectedUpdatedAt,
      );
      if (['RESIGNED', 'TERMINATED'].includes(before.employment_status))
        throw new ConflictException(
          'Hồ sơ đã ngừng hoạt động; cần xử lý tái tuyển riêng',
        );
      if (
        body.employmentStatus !== undefined &&
        !['PROBATION', 'OFFICIAL', 'ON_LEAVE'].includes(body.employmentStatus)
      )
        throw new BadRequestException(
          'Dùng thao tác Ngừng nhân viên kèm ngày và lý do',
        );
      const columns: Record<string, string> = {
        personalEmail: 'personal_email',
        phone: 'phone',
        dateOfBirth: 'date_of_birth',
        gender: 'gender',
        identityCardNumber: 'identity_card_number',
        identityCardIssuedDate: 'identity_card_issued_date',
        identityCardIssuedPlace: 'identity_card_issued_place',
        identityCardExpiryDate: 'identity_card_expiry_date',
        taxCode: 'tax_code',
        socialInsuranceNumber: 'social_insurance_number',
        bankAccountNumber: 'bank_account_number',
        bankName: 'bank_name',
        bankBranch: 'bank_branch',
        currentAddress: 'current_address',
        permanentAddress: 'permanent_address',
        emergencyContactName: 'emergency_contact_name',
        emergencyContactPhone: 'emergency_contact_phone',
        emergencyContactRelationship: 'emergency_contact_relationship',
        officialDate: 'official_date',
        employmentStatus: 'employment_status',
        note: 'note',
        maritalStatus: 'marital_status',
        nationality: 'nationality',
        ethnicity: 'ethnicity',
        religion: 'religion',
        placeOfBirth: 'place_of_birth',
        hometown: 'hometown',
      };
      const input = body as Record<string, unknown>,
        changes: Record<string, unknown> = { updated_by: principal.userId };
      for (const [key, column] of Object.entries(columns))
        if (input[key] !== undefined) {
          if (input[key] !== null && typeof input[key] !== 'string')
            throw new BadRequestException(`${key} phải là chuỗi hoặc null`);
          const val =
            typeof input[key] === 'string' && (input[key] as string).trim() === ''
              ? null
              : input[key];
          changes[column] = val;
        }

      if (body.joinDate !== undefined) {
        const jd =
          typeof body.joinDate === 'string' ? body.joinDate.trim() : null;
        if (!jd)
          throw new BadRequestException('Ngày vào làm không được để trống');
        requireDate(jd, 'Ngày vào làm');
        changes['join_date'] = jd;
      }

      for (const key of [
        'dateOfBirth',
        'identityCardIssuedDate',
        'identityCardExpiryDate',
        'officialDate',
      ]) {
        const val = changes[columns[key]];
        if (val != null) requireDate(val, key);
      }

      // Nếu nhân viên đã có hợp đồng chính thức, ngày chính thức luôn đồng bộ theo ngày ký của hợp đồng
      const activeContract = await db.query(
        `SELECT COALESCE(sign_date, effective_from) AS sign_date
         FROM hrm_schema.employment_contracts
         WHERE tenant_id = $1 AND employee_id = $2 AND deleted_at IS NULL
           AND parent_contract_id IS NULL AND status = 'ACTIVE'
           AND contract_type = ANY($3::text[])
         ORDER BY (sign_date IS NOT NULL) DESC, effective_from DESC, created_at DESC LIMIT 1`,
        [tenantId, employeeId, ['DEFINITE', 'INDEFINITE']],
      );
      if (activeContract.rows[0]?.sign_date) {
        changes['official_date'] = isoDate(activeContract.rows[0].sign_date);
      }

      const effectiveJoinDate =
        (changes['join_date'] as string) ?? isoDate(before.join_date);
      const effectiveOfficialDate =
        changes['official_date'] !== undefined
          ? (changes['official_date'] as string | null)
          : before.official_date
          ? isoDate(before.official_date)
          : null;

      if (
        effectiveOfficialDate &&
        effectiveJoinDate &&
        effectiveOfficialDate < effectiveJoinDate
      )
        throw new BadRequestException(
          'Ngày chính thức không được trước ngày vào làm',
        );

      const effectiveGender = changes['gender'] as string | null | undefined;
      if (
        effectiveGender != null &&
        !['MALE', 'FEMALE', 'OTHER'].includes(effectiveGender)
      )
        throw new BadRequestException('Giới tính không hợp lệ');

      for (const key of ['personalEmail', 'workEmail'] as const) {
        const value = body[key];
        if (
          value != null &&
          value !== '' &&
          (typeof value !== 'string' ||
            value.length > 255 ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
        )
          throw new BadRequestException(`${key} không hợp lệ`);
      }
      // Họ tên và email công việc là dữ liệu gốc của Core: HRM không sửa. Gửi lại đúng giá trị hiện tại thì bỏ qua.
      if (body.fullName !== undefined || body.workEmail !== undefined) {
        const core = await db.query(
          `SELECT full_name, work_email FROM core_schema.employees WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL`,
          [tenantId, employeeId],
        );
        const changed =
          (body.fullName !== undefined && (body.fullName ?? '').trim() !== (core.rows[0]?.full_name ?? '')) ||
          (body.workEmail !== undefined && (body.workEmail ?? '') !== (core.rows[0]?.work_email ?? ''));
        if (changed)
          throw new BadRequestException({
            code: 'HRM_CORE_OWNED_FIELD',
            message: 'Họ tên và email công việc do Core quản lý. Đổi tại Core, HRM sẽ tự cập nhật.',
          });
      }
      const updated = await updateLifecycleRow(
        db,
        'employee_profiles',
        tenantId,
        employeeId,
        changes,
      );
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'EMPLOYEE_UPDATED',
        employeeId,
        {
          fields: [
            ...Object.keys(changes).filter((x) => x !== 'updated_by'),
            ...(body.fullName !== undefined ? ['full_name'] : []),
            ...(body.workEmail !== undefined ? ['work_email'] : []),
          ],
          previousUpdatedAt: timestamp(before.updated_at),
        },
      );
      const directory = await db.query(
        'SELECT * FROM hrm_schema.employee_directory WHERE tenant_id=$1 AND employee_id=$2',
        [tenantId, employeeId],
      );
      return { ...directory.rows[0], updated_at: updated.updated_at };
    });
    return { data: this.mapProfile(row) };
  }

  @Post('employees/:employeeId/deactivate')
  async deactivateEmployee(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Body()
    body: { effectiveDate: string; reason: string; expectedUpdatedAt: string },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.deactivate',
    );
    const date = requireDate(body.effectiveDate, 'effectiveDate'),
      reason = requireText(body.reason, 'reason', 2000);
    // Cùng luật với quyết định chấm dứt HĐLĐ (hrm-decision-effects.ts).
    const row = await hrmTransaction(pool, async (db) => {
      const today = (await db.query('SELECT CURRENT_DATE AS today')).rows[0]
        .today;
      return deactivateEmployeeProfile(db, tenantId, principal.userId, employeeId, {
        effectiveDate: date,
        reason,
        today: isoDate(today),
        expectedUpdatedAt: body.expectedUpdatedAt,
      });
    });
    return { data: this.mapProfile(row) };
  }

  // --------------------------------------------------------------------------
  // Position Profile APIs (P2_S3_HRM_API.md § 8)
  // --------------------------------------------------------------------------

  @Get('positions/:positionId/profile')
  async getPositionProfile(
    @Req() req: Request,
    @Param('positionId') positionId: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(
      req,
      'hrm.employee.read',
    );
    const res = await pool.query(
      `SELECT * FROM hrm_schema.position_profiles WHERE tenant_id = $1 AND position_id = $2 AND deleted_at IS NULL`,
      [tenantId, positionId],
    );
    if (res.rows.length === 0) {
      throw new NotFoundException({
        code: 'HRM_POSITION_NOT_FOUND',
        message: `Position profile not found for position ID: ${positionId}`,
      });
    }
    return {
      data: this.mapPosition(res.rows[0]),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('positions/:positionId/profile')
  async createPositionProfile(
    @Req() req: Request,
    @Param('positionId') positionId: string,
    @Body() body: CreatePositionProfileRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.manage',
    );
    requireUuid(positionId, 'positionId');
    const row = await hrmTransaction(pool, async (db) => {
      const position = await db.query(
        "SELECT id FROM core_schema.organization_nodes WHERE id=$1 AND category='position' AND deleted_at IS NULL FOR SHARE",
        [positionId],
      );
      if (!position.rowCount)
        throw new NotFoundException(
          'Chức danh không tồn tại trong cơ cấu tổ chức',
        );
      await this.validatePositionReferences(db, tenantId, body);
      const inserted = await db.query(
        `INSERT INTO hrm_schema.position_profiles (position_id,tenant_id,default_policy_id,description,responsibilities,requirements,authorities,active,created_by,updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
         ON CONFLICT (position_id) DO UPDATE SET
           default_policy_id=EXCLUDED.default_policy_id,
           description=EXCLUDED.description, responsibilities=EXCLUDED.responsibilities,
           requirements=EXCLUDED.requirements, authorities=EXCLUDED.authorities,
           active=EXCLUDED.active, updated_by=EXCLUDED.updated_by,
           updated_at=GREATEST(clock_timestamp(),hrm_schema.position_profiles.updated_at+interval '1 millisecond'),
           deleted_at=NULL, deleted_by=NULL
         WHERE hrm_schema.position_profiles.tenant_id=EXCLUDED.tenant_id AND hrm_schema.position_profiles.deleted_at IS NOT NULL
         RETURNING *`,
        [
          positionId,
          tenantId,
          body.defaultPolicyId || null,
          body.description || null,
          JSON.stringify(body.responsibilities || []),
          JSON.stringify(body.requirements || []),
          JSON.stringify(body.authorities || []),
          body.active ?? true,
          principal.userId,
        ],
      );
      if (!inserted.rowCount)
        throw new ConflictException(
          'Chức danh đã có cấu hình. Tải lại bản ghi để chỉnh sửa.',
        );
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'POSITION_PROFILE_CREATED',
        positionId,
        {},
      );
      return inserted.rows[0];
    });
    return { data: this.mapPosition(row) };
  }

  @Patch('positions/:positionId/profile')
  async updatePositionProfile(
    @Req() req: Request,
    @Param('positionId') positionId: string,
    @Body() body: UpdatePositionProfileRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.manage',
    );
    const row = await hrmTransaction(pool, async (db) => {
      await lockLifecycleRow(
        db,
        'position_profiles',
        tenantId,
        positionId,
        body.expectedUpdatedAt,
      );
      await this.validatePositionReferences(db, tenantId, body);
      const updated = await updateLifecycleRow(
        db,
        'position_profiles',
        tenantId,
        positionId,
        {
          default_policy_id: body.defaultPolicyId,
          description: body.description,
          responsibilities:
            body.responsibilities === undefined
              ? undefined
              : JSON.stringify(body.responsibilities),
          requirements:
            body.requirements === undefined
              ? undefined
              : JSON.stringify(body.requirements),
          authorities:
            body.authorities === undefined
              ? undefined
              : JSON.stringify(body.authorities),
          active: body.active,
          updated_by: principal.userId,
        },
      );
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'POSITION_PROFILE_UPDATED',
        positionId,
        body,
      );
      return updated;
    });
    return { data: this.mapPosition(row) };
  }

  private async validatePositionReferences(
    db: PoolClient,
    tenantId: string,
    body: CreatePositionProfileRequest,
  ) {
    if (body.active !== undefined && typeof body.active !== 'boolean')
      throw new BadRequestException('active phải là boolean');
    for (const [key, table] of [
      ['defaultPolicyId', 'policies'],
    ] as const) {
      const id = body[key];
      if (id) {
        requireUuid(id, key);
        const ref = await db.query(
          'SELECT id FROM hrm_schema.' +
            table +
            " WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL AND status='ACTIVE' FOR SHARE",
          [tenantId, id],
        );
        if (!ref.rowCount)
          throw new BadRequestException(
            key + ': không tồn tại hoặc đã ngừng hoạt động trong tenant',
          );
      }
    }
    for (const value of [
      body.responsibilities,
      body.requirements,
      body.authorities,
    ])
      if (value !== undefined && !Array.isArray(value))
        throw new BadRequestException('Nội dung JD phải là danh sách');
  }

  @Get('positions')
  async listPositions(
    @Req() req: Request,
    @Query('search') search?: string,
    @Query('unit_id') unitId?: string,
    @Query('jd_status') jdStatus?: string,
  ) {
    const { pool, tenantId } = await this.ctx.getContext(
      req,
      'hrm.employee.read',
    );

    const res = await pool.query(
      `SELECT
         pos.id as position_id,
         pos.code as position_code,
         pos.name as position_name,
         unit.id as unit_id,
         unit.name as unit_name,
         pp.default_policy_id,
         pp.description as job_purpose,
         pp.responsibilities,
         pp.requirements,
         pp.authorities,
         pp.updated_at,
         COALESCE(pp.active, true) as active,
         COALESCE(assign.emp_count, 0)::int as active_employee_count
       FROM core_schema.organization_nodes pos
       LEFT JOIN core_schema.organization_node_types pos_type
         ON pos.node_type_id = pos_type.id
       LEFT JOIN core_schema.organization_nodes unit
         ON pos.parent_id = unit.id
        AND unit.deleted_at IS NULL
       LEFT JOIN hrm_schema.position_profiles pp
         ON pp.position_id = pos.id
        AND pp.tenant_id = $1
        AND pp.deleted_at IS NULL
       LEFT JOIN (
         SELECT node_id, count(DISTINCT user_id) as emp_count
         FROM core_schema.organization_node_assignments
         WHERE deleted_at IS NULL AND status = 'active'
         GROUP BY node_id
       ) assign ON assign.node_id = pos.id
       WHERE pos.deleted_at IS NULL
         AND COALESCE(pos.category, pos_type.category) = 'position'
       ORDER BY pos.code ASC`,
      [tenantId],
    );

    let items: HrmJobDescriptionItem[] = res.rows.map((row) => {
      const responsibilities = (row.responsibilities as any[]) || [];
      const requirements = (row.requirements as any[]) || [];
      const jobPurpose = (row.job_purpose as string) || '';
      const isConfigured = Boolean(
        jobPurpose.trim() || responsibilities.length > 0,
      );

      return {
        positionId: row.position_id as string,
        positionCode: row.position_code as string,
        positionName: row.position_name as string,
        unit: row.unit_id
          ? { id: row.unit_id as string, name: (row.unit_name as string) || '' }
          : null,
        defaultPolicyId: (row.default_policy_id as string | null) || null,
        jdStatus: isConfigured ? 'CONFIGURED' : 'NOT_CONFIGURED',
        jobPurpose: (row.job_purpose as string | null) || null,
        responsibilities,
        requirements,
        authorities: row.authorities || [],
        updatedAt: row.updated_at ? timestamp(row.updated_at) : null,
        active: Boolean(row.active),
        activeEmployeeCount: Number(row.active_employee_count) || 0,
      };
    });

    if (search) {
      const s = search.toLowerCase().trim();
      items = items.filter(
        (it) =>
          it.positionCode.toLowerCase().includes(s) ||
          it.positionName.toLowerCase().includes(s),
      );
    }
    if (unitId && unitId !== 'ALL') {
      items = items.filter((it) => it.unit?.id === unitId);
    }
    if (jdStatus && jdStatus !== 'ALL') {
      items = items.filter((it) => it.jdStatus === jdStatus);
    }

    return {
      data: items,
      meta: {
        total: items.length,
        requestId: req.headers['x-request-id'] as string,
      },
    };
  }

  @Delete('positions/:positionId/profile')
  async deletePositionProfile(
    @Req() req: Request,
    @Param('positionId') positionId: string,
    @Body() body: { expectedUpdatedAt: string },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.manage',
    );
    await hrmTransaction(pool, async (db) => {
      const before = await lockLifecycleRow(
        db,
        'position_profiles',
        tenantId,
        positionId,
        body.expectedUpdatedAt,
      );
      const used = await db.query(
        'SELECT 1 FROM core_schema.organization_node_assignments WHERE node_id=$1 LIMIT 1',
        [positionId],
      );
      if (used.rowCount)
        throw new ConflictException(
          'Chức danh đã có lịch sử phân công. Chọn ngừng cấu hình để giữ lịch sử.',
        );
      await updateLifecycleRow(db, 'position_profiles', tenantId, positionId, {
        deleted_at: new Date(),
        deleted_by: principal.userId,
        active: false,
      });
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'POSITION_PROFILE_DELETED',
        positionId,
        { previousProfile: before },
      );
    });
    return { data: { deleted: true } };
  }

  // --------------------------------------------------------------------------
  // Dependents APIs (Người phụ thuộc - Giảm trừ gia cảnh PIT)
  // --------------------------------------------------------------------------

  @Get('my-dependents')
  async getMyDependents(@Req() req: Request) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.read',
    );
    const { employeeId } = await this.ctx.resolveEmployee(
      pool,
      tenantId,
      principal.userId,
    );
    const res = await pool.query(
      `SELECT * FROM hrm_schema.employee_family_members
       WHERE tenant_id = $1 AND employee_id = $2 AND deleted_at IS NULL
       ORDER BY created_at ASC`,
      [tenantId, employeeId],
    );
    return {
      data: res.rows.map((r) => this.mapDependent(r)),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('my-dependents')
  async createMyDependent(
    @Req() req: Request,
    @Body() body: CreateEmployeeDependentRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.profile.write',
    );
    const { employeeId } = await this.ctx.resolveEmployee(
      pool,
      tenantId,
      principal.userId,
    );
    return {
      data: this.mapDependent(
        await createFamily(pool, tenantId, employeeId, principal.userId, body),
      ),
    };
  }

  @Patch('my-dependents/:id')
  async updateMyDependent(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: UpdateEmployeeDependentRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.profile.write',
    );
    const { employeeId } = await this.ctx.resolveEmployee(
      pool,
      tenantId,
      principal.userId,
    );
    return {
      data: this.mapDependent(
        await updateFamily(
          pool,
          tenantId,
          employeeId,
          principal.userId,
          id,
          body,
        ),
      ),
    };
  }

  @Delete('my-dependents/:id')
  async deleteMyDependent(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { expectedUpdatedAt: string },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.self.profile.write',
    );
    const { employeeId } = await this.ctx.resolveEmployee(
      pool,
      tenantId,
      principal.userId,
    );
    await deleteFamily(
      pool,
      tenantId,
      employeeId,
      principal.userId,
      id,
      body?.expectedUpdatedAt,
    );
    return { data: { deleted: true } };
  }

  @Get('employees/:employeeId/dependents')
  async getEmployeeDependents(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
  ) {
    const context = await this.ctx.getRequestContext(
      req,
      employeeId,
      'hrm.employee.read',
      'hrm.self.read',
    );
    const { pool, tenantId } = context;
    requireUuid(employeeId, 'Nhân viên');
    const res = await pool.query(
      `SELECT * FROM hrm_schema.employee_family_members
       WHERE tenant_id = $1 AND employee_id = $2 AND deleted_at IS NULL
       ORDER BY created_at ASC`,
      [tenantId, employeeId],
    );
    // CCCD, SĐT của thân nhân: chính chủ hồ sơ hoặc người có `hrm.employee.sensitive` mới thấy (như số CCCD của nhân viên).
    const owner = await pool.query(
      'SELECT user_id FROM core_schema.employees WHERE tenant_id = $1 AND id = $2',
      [tenantId, employeeId],
    );
    const seesSensitive =
      owner.rows[0]?.user_id === context.principal.userId ||
      this.ctx.has(context, 'hrm.employee.sensitive');
    return {
      data: res.rows.map((r) => {
        const dependent = this.mapDependent(r);
        return seesSensitive ? dependent : redactSensitiveDependent(dependent);
      }),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('employees/:employeeId/dependents')
  async createEmployeeDependent(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Body() body: CreateEmployeeDependentRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.manage',
    );
    return {
      data: this.mapDependent(
        await createFamily(pool, tenantId, employeeId, principal.userId, body),
      ),
    };
  }

  @Patch('employees/:employeeId/dependents/:id')
  async updateEmployeeDependent(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Param('id') id: string,
    @Body() body: UpdateEmployeeDependentRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.manage',
    );
    return {
      data: this.mapDependent(
        await updateFamily(
          pool,
          tenantId,
          employeeId,
          principal.userId,
          id,
          body,
        ),
      ),
    };
  }
  @Delete('employees/:employeeId/dependents/:id')
  async deleteEmployeeDependent(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Param('id') id: string,
    @Body() body: { expectedUpdatedAt: string },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.manage',
    );
    await deleteFamily(
      pool,
      tenantId,
      employeeId,
      principal.userId,
      id,
      body?.expectedUpdatedAt,
    );
    return { data: { deleted: true } };
  }

  // --------------------------------------------------------------------------
  // Employment Contracts APIs (Hợp đồng lao động)
  // --------------------------------------------------------------------------

  @Get('employees/:employeeId/contracts')
  async getEmployeeContracts(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
  ) {
    requireUuid(employeeId, 'Nhân viên');
    let context: Awaited<ReturnType<HrmContextService['getRequestContext']>>;
    try {
      context = await this.ctx.getRequestContext(req, employeeId, 'hrm.employee.read', 'hrm.self.read');
    } catch (error) {
      // Phạm vi nhánh "Hợp đồng lao động" (cấp ở màn Phân quyền): chỉ xem, luôn che lương.
      if (!(error instanceof ForbiddenException)) throw error;
      const base = await this.ctx.getContext(req, 'hrm.read');
      const branch = await this.ctx.branchScope(base, 'hrm.contract');
      if (!branch?.includes(employeeId)) throw error;
      return {
        data: (await this.loadContracts(base.pool, base.tenantId, employeeId)).map((c) => redactContractSalary(c)),
        meta: { requestId: req.headers['x-request-id'] as string },
      };
    }
    const { pool, tenantId } = context;
    const owner = await pool.query(
      'SELECT user_id FROM core_schema.employees WHERE tenant_id = $1 AND id = $2',
      [tenantId, employeeId],
    );
    const isOwner = owner.rows[0]?.user_id === context.principal.userId;
    const seesSalary = canSeeEmployeeSalary(
      context.principal.permissions,
      isOwner,
      isOwner ? null : await loadSalaryRankFilter(pool, tenantId, context.principal),
      employeeId,
    );
    const res = await pool.query(
      `SELECT * FROM hrm_schema.employment_contracts
       WHERE tenant_id = $1 AND employee_id = $2 AND deleted_at IS NULL
       ORDER BY effective_from DESC`,
      [tenantId, employeeId],
    );
    return {
      data: res.rows.map((r) => {
        const contract = this.mapContract(r);
        return seesSalary ? contract : redactContractSalary(contract);
      }),
      meta: { requestId: req.headers['x-request-id'] as string },
    };
  }

  @Post('employees/:employeeId/contracts')
  async createEmployeeContract(
    @Req() req: Request,
    @Param('employeeId') employeeId: string,
    @Body() body: CreateEmploymentContractRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.employee.manage',
    );
    // Thiếu `hrm.salary.manage`, hoặc nhân viên giữ chức vụ cao hơn người lập (luật chức vụ): lập được hợp đồng nhưng không
    // đặt được mức lương, và không thấy mức lương trong kết quả.
    const rank = canSeeSalaryFields(principal.permissions, false) ? await loadSalaryRankFilter(pool, tenantId, principal) : null;
    const hidden = !!rank?.hiddenEmployeeIds.has(employeeId);
    const input = canSetContractSalary(principal.permissions) && !hidden
      ? body
      : { ...body, baseSalary: null };
    const row = await hrmTransaction(pool, (db) =>
      insertContract(db, tenantId, employeeId, principal.userId, input),
    );
    const contract = this.mapContract(row);
    return { data: hidden ? redactContractSalary(contract) : contract };
  }

  // --------------------------------------------------------------------------
  // Helpers
  // --------------------------------------------------------------------------

  private toDateString(val: unknown): string | null {
    if (!val) return null;
    if (val instanceof Date) {
      const y = val.getFullYear();
      const m = String(val.getMonth() + 1).padStart(2, '0');
      const d = String(val.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    const str = String(val);
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
      return str.slice(0, 10);
    }
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
    return str;
  }

  /**
   * Người quản lý trực tiếp theo quan hệ báo cáo của HRM và số quyết định nhân sự
   * gần nhất đã áp dụng. Chỉ bổ sung hiển thị: lỗi (ví dụ chưa chạy migration
   * 0032) không được làm hỏng việc tải hồ sơ.
   */
  private async managerOrg(
    pool: Pool,
    tenantId: string,
    employeeId: string,
  ): Promise<Record<string, unknown> | undefined> {
    try {
      const [manager, decision, company] = await Promise.all([
        loadDirectManager(pool, tenantId, employeeId),
        pool.query(
          `SELECT decision_no FROM hrm_schema.personnel_decisions
            WHERE tenant_id = $1 AND employee_id = $2 AND status = 'APPLIED'
            ORDER BY effective_date DESC, applied_at DESC LIMIT 1`,
          [tenantId, employeeId],
        ),
        // Tên công ty = nút gốc của cây tổ chức chứa vị trí chính của nhân viên.
        pool
          .query(
            `WITH RECURSIVE up AS (
               (SELECT n.id, n.parent_id, n.name, 0 AS lvl
                  FROM core_schema.employees e
                  JOIN core_schema.organization_node_assignments a ON a.user_id = e.user_id
                   AND a.status = 'active' AND a.deleted_at IS NULL
                  JOIN core_schema.organization_nodes n ON n.id = a.node_id AND n.deleted_at IS NULL
                 WHERE e.tenant_id = $1 AND e.id = $2
                 ORDER BY a.is_primary DESC, a.created_at DESC LIMIT 1)
               UNION ALL
               SELECT p.id, p.parent_id, p.name, u.lvl + 1
                 FROM core_schema.organization_nodes p
                 JOIN up u ON p.id = u.parent_id AND p.deleted_at IS NULL
             ) SELECT name FROM up ORDER BY lvl DESC LIMIT 1`,
            [tenantId, employeeId],
          )
          .catch(() => ({ rows: [] as { name: string }[] })),
      ]);
      return {
        direct_manager_name: manager?.name ?? null,
        direct_manager_title: manager?.title ?? null,
        direct_manager_email: manager?.email ?? null,
        company_name: company.rows[0]?.name ?? null,
        appointment_decision_no: decision.rows[0]?.decision_no ?? null,
      };
    } catch (err) {
      this.logger.warn(
        `managerOrg failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  }

  private mapDependent(row: Record<string, unknown>): HrmEmployeeDependent {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      employeeId: row.employee_id as string,
      fullName: row.full_name as string,
      relationship: row.relationship as string,
      dateOfBirth: this.toDateString(row.date_of_birth),
      phone: row.phone as string | null,
      identityCardNumber: row.identity_card_number as string | null,
      isDependent: Boolean(row.is_dependent),
      dependentFrom: this.toDateString(row.dependent_from),
      dependentTo: this.toDateString(row.dependent_to),
      note: row.note as string | null,
      createdAt: String(row.created_at),
      updatedAt: timestamp(row.updated_at),
    };
  }

  /** Hợp đồng lao động còn hiệu lực dữ liệu (chưa xoá) của một nhân viên, mới nhất trước. */
  private async loadContracts(pool: Pool, tenantId: string, employeeId: string) {
    const res = await pool.query(
      `SELECT * FROM hrm_schema.employment_contracts
       WHERE tenant_id = $1 AND employee_id = $2 AND deleted_at IS NULL
       ORDER BY effective_from DESC`,
      [tenantId, employeeId],
    );
    return res.rows.map((r) => this.mapContract(r));
  }

  private mapContract(row: Record<string, unknown>): HrmEmploymentContract {
    return mapContractRecord(row);
  }

  private mapProfile(
    row: Record<string, unknown>,
    org?: Record<string, unknown>,
    dependents?: HrmEmployeeDependent[],
    contracts?: HrmEmploymentContract[],
  ): HrmEmployeeProfile {
    const departmentName =
      (org?.department_name as string | null) ||
      (row.department_name as string | null) ||
      null;
    const positionName =
      (org?.position_name as string | null) ||
      (row.position_name as string | null) ||
      null;
    const divisionName =
      (org?.division_name as string | null) ||
      (row.division_name as string | null) ||
      null;
    const positionCode =
      (org?.position_code as string | null) ||
      (row.position_code as string | null) ||
      null;
    const directManagerName =
      (org?.direct_manager_name as string | null) || null;
    const directManagerTitle =
      (org?.direct_manager_title as string | null) || null;
    const directManagerEmail =
      (org?.direct_manager_email as string | null) || null;

    const officialContract =
      contracts && contracts.length > 0
        ? contracts.find(
            (c) =>
              ['DEFINITE', 'INDEFINITE'].includes(c.contractType) &&
              c.status === 'ACTIVE',
          ) ||
          contracts.find((c) => c.status === 'ACTIVE') ||
          contracts[0]
        : null;

    const contractDate =
      (officialContract?.signDate ? this.toDateString(officialContract.signDate) : null) ||
      (officialContract?.effectiveFrom ? this.toDateString(officialContract.effectiveFrom) : null) ||
      this.toDateString(row.contract_sign_date);

    const resolvedOfficialDate =
      contractDate || this.toDateString(row.official_date);

    return {
      id: row.employee_id as string,
      employeeId: row.employee_id as string,
      userId: (row.user_id as string | null) ?? null,
      tenantId: row.tenant_id as string,
      employeeCode: row.employee_code as string,
      fullName: (row.full_name as string | null) || null,
      email:
        (row.work_email as string | null) ||
        (row.personal_email as string | null) ||
        null,
      department: departmentName,
      position: positionName,
      division: divisionName,
      positionCode: positionCode,
      directManagerName: directManagerName,
      directManagerTitle: directManagerTitle,
      directManagerEmail: directManagerEmail,
      companyName: (org?.company_name as string | null) || null,
      appointmentDecisionNo:
        (org?.appointment_decision_no as string | null) || null,
      personalEmail: row.personal_email as string | null,
      phone: row.phone as string | null,
      dateOfBirth: this.toDateString(row.date_of_birth),
      gender: row.gender as any,
      maritalStatus: row.marital_status as string | null,
      nationality: (row.nationality as string | null) || 'Việt Nam',
      ethnicity: (row.ethnicity as string | null) || 'Kinh',
      religion: row.religion as string | null,
      placeOfBirth: row.place_of_birth as string | null,
      hometown: row.hometown as string | null,
      identityCardNumber: row.identity_card_number as string | null,
      identityCardIssuedDate: this.toDateString(row.identity_card_issued_date),
      identityCardIssuedPlace: row.identity_card_issued_place as string | null,
      taxCode: row.tax_code as string | null,
      socialInsuranceNumber: row.social_insurance_number as string | null,
      bankAccountNumber: row.bank_account_number as string | null,
      bankName: row.bank_name as string | null,
      bankBranch: row.bank_branch as string | null,
      currentAddress: row.current_address as string | null,
      permanentAddress: row.permanent_address as string | null,
      emergencyContactName: row.emergency_contact_name as string | null,
      emergencyContactPhone: row.emergency_contact_phone as string | null,
      emergencyContactRelationship: row.emergency_contact_relationship as
        | string
        | null,
      joinDate: this.toDateString(row.join_date) || String(row.join_date),
      officialDate: resolvedOfficialDate,
      employmentStatus: row.employment_status as any,
      note: row.note as string | null,
      dependents: dependents || [],
      contracts: contracts || [],
      contractSignDate: contractDate || resolvedOfficialDate,
      contractType:
        (row.contract_type as string | null) ||
        officialContract?.contractType ||
        null,
      createdAt: String(row.created_at),
      updatedAt: timestamp(row.updated_at),
    };
  }

  private mapPosition(row: Record<string, unknown>): HrmPositionProfile {
    return {
      positionId: row.position_id as string,
      tenantId: row.tenant_id as string,
      defaultPolicyId: row.default_policy_id as string | null,
      description: row.description as string | null,
      responsibilities: (row.responsibilities as string[]) || [],
      requirements: (row.requirements as string[]) || [],
      authorities: (row.authorities as string[]) || [],
      active: Boolean(row.active),
      createdAt: String(row.created_at),
      updatedAt: timestamp(row.updated_at),
    };
  }
}
