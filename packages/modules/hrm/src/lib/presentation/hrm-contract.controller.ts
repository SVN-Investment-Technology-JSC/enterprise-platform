import {
  BadRequestException,
  ConflictException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type {
  CancelContractAmendmentRequest,
  CreateContractAmendmentRequest,
  CreateEmploymentContractRequest,
  HrmContractAmendmentChanges,
  UpdateContractAmendmentRequest,
} from '@enterprise-platform/contracts-hrm';
import { HrmContextService } from '../infrastructure/hrm-context.service.js';
import { RequirePermission } from '../infrastructure/hrm-access.guard.js';
import { hrmTransaction } from '../infrastructure/hrm-transaction.js';
import {
  lockLifecycleRow,
  updateLifecycleRow,
  lifecycleAudit,
} from '../infrastructure/hrm-lifecycle.js';
import {
  canSetContractSalary,
  contractEmployee,
  contractInput,
  mapContract,
  validateContract,
} from '../infrastructure/hrm-contracts.js';
import {
  canSeeEmployeeSalary,
  canSeeSalaryFields,
  redactContractForRank,
  redactContractSalary,
} from '../infrastructure/hrm-salary-visibility.js';
import {
  amendmentContext,
  assertCanSetSalary,
  cancelAmendment,
  createAmendment,
  signAmendment,
  updateAmendmentDraft,
} from '../infrastructure/hrm-contract-amendments.js';
import { loadSalaryRankFilter, type SalaryRankFilter } from '../infrastructure/hrm-payslip-policy.js';
import { isoDate } from '../infrastructure/hrm-time.js';
import { requireDate, requireText } from '../infrastructure/hrm-validation.js';
type Version = { expectedUpdatedAt: string };

type Principal = { readonly userId: string; readonly permissions?: readonly string[] };

/**
 * Luật chức vụ thấp không xem / sửa lương chức vụ cao (Thiết lập lương); chỉ cần khi người thao tác có quyền xem lương.
 */
async function salaryRank(db: Parameters<typeof loadSalaryRankFilter>[0], tenantId: string, principal: Principal): Promise<SalaryRankFilter | null> {
  return canSeeSalaryFields(principal.permissions, false) ? loadSalaryRankFilter(db, tenantId, principal) : null;
}

/** Nhân viên giữ chức vụ cao hơn người thao tác: không xem, không đặt mức lương trên hợp đồng / phụ lục của họ. */
const rankHides = (rank: SalaryRankFilter | null, employeeId: unknown) =>
  typeof employeeId === 'string' && !!rank?.hiddenEmployeeIds.has(employeeId);

/**
 * Cùng luật với danh sách hợp đồng: quản lý hợp đồng không kèm quyền xem lương; có quyền xem lương vẫn bị che mức lương
 * của nhân viên giữ chức vụ cao hơn mình.
 */
function visible(
  principal: { permissions?: readonly string[] },
  row: Parameters<typeof mapContract>[0],
  rank: SalaryRankFilter | null,
) {
  const contract = mapContract(row);
  return canSeeSalaryFields(principal.permissions, false)
    ? redactContractForRank(contract, rank)
    : redactContractSalary(contract);
}

/** Mọi route đều đòi `hrm.contract.manage` (handler kiểm lại bằng getContext). */
@RequirePermission('hrm.contract.manage')
@Controller('v1')
export class HrmContractController {
  constructor(private readonly ctx: HrmContextService) {}
  @Patch('contracts/:id')
  async update(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Partial<CreateEmploymentContractRequest> & Partial<UpdateContractAmendmentRequest> & Version,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.contract.manage',
    );
    try {
      return await hrmTransaction(pool, async (db) => {
        await contractEmployee(db, tenantId, id);
        const before = await lockLifecycleRow(
          db,
          'employment_contracts',
          tenantId,
          id,
          body.expectedUpdatedAt,
        );
        // Phụ lục nháp: sửa theo nội dung thay đổi có cấu trúc.
        if (before.parent_contract_id && before.status === 'DRAFT') {
          const row = await updateAmendmentDraft(db, tenantId, principal, before, body as Record<string, unknown>);
          return { data: visible(principal, row, await loadSalaryRankFilter(db, tenantId, principal)) };
        }
        if (before.status !== 'DRAFT')
          throw new ConflictException(
            'Hợp đồng đã ban hành; cần lập phụ lục thay vì sửa trực tiếp',
          );
        if (body.status !== undefined && body.status !== 'DRAFT')
          throw new BadRequestException(
            'Dùng thao tác ban hành hoặc chấm dứt riêng',
          );
        const changes = contractInput(
          body as unknown as Record<string, unknown>,
        );
        // Thiếu `hrm.salary.manage` hoặc nhân viên giữ chức vụ cao hơn: bỏ mức lương khỏi thay đổi, giữ giá trị đã lưu.
        const rank = await salaryRank(db, tenantId, principal);
        if (!canSetContractSalary(principal.permissions) || rankHides(rank, before.employee_id)) delete changes.base_salary;
        validateContract({ ...before, ...changes });
        const row = await updateLifecycleRow(
          db,
          'employment_contracts',
          tenantId,
          id,
          { ...changes, updated_by: principal.userId },
        );
        await lifecycleAudit(
          db,
          tenantId,
          principal.userId,
          'CONTRACT_DRAFT_UPDATED',
          id,
          {
            fields: Object.keys(changes),
            ...('base_salary' in changes &&
            Number(changes.base_salary ?? NaN) !== Number(before.base_salary ?? NaN)
              ? {
                  baseSalary: {
                    before: before.base_salary == null ? null : Number(before.base_salary),
                    after: changes.base_salary == null ? null : Number(changes.base_salary),
                  },
                }
              : {}),
          },
        );
        return { data: visible(principal, row, rank) };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Số hợp đồng đã tồn tại');
      throw error;
    }
  }
  @Delete('contracts/:id')
  async remove(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Version,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.contract.manage',
    );
    return hrmTransaction(pool, async (db) => {
      await contractEmployee(db, tenantId, id);
      const before = await lockLifecycleRow(
        db,
        'employment_contracts',
        tenantId,
        id,
        body.expectedUpdatedAt,
      );
      if (before.status !== 'DRAFT')
        throw new ConflictException('Chỉ được xóa hợp đồng nháp');
      await updateLifecycleRow(db, 'employment_contracts', tenantId, id, {
        deleted_at: new Date(),
        deleted_by: principal.userId,
      });
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'CONTRACT_DRAFT_DELETED',
        id,
        { previousContract: mapContract(before) },
      );
      return { data: { deleted: true } };
    });
  }
  @Post('contracts/:id/activate')
  async activate(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Version,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.contract.manage',
    );
    return hrmTransaction(pool, async (db) => {
      await contractEmployee(db, tenantId, id);
      const before = await lockLifecycleRow(
        db,
        'employment_contracts',
        tenantId,
        id,
        body.expectedUpdatedAt,
      );
      if (before.status !== 'DRAFT')
        throw new ConflictException('Chỉ ban hành hợp đồng nháp');
      if (before.parent_contract_id) {
        const parent = (
          await db.query(
            "SELECT * FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND id=$2 AND employee_id=$3 AND status='ACTIVE' AND deleted_at IS NULL",
            [tenantId, before.parent_contract_id, before.employee_id],
          )
        ).rows[0];
        if (!parent)
          throw new ConflictException('Hợp đồng gốc không còn hiệu lực');
        if (isoDate(before.effective_from) < isoDate(parent.effective_from))
          throw new BadRequestException(
            'Phụ lục không được có hiệu lực trước hợp đồng gốc',
          );
        // Ký phụ lục: áp lương / phụ cấp / thời hạn. Lương do quyết định đã áp thì không cần quyền đặt lương.
        const changes = before.amendment_changes as HrmContractAmendmentChanges | null;
        if (changes?.salary && !changes.salaryAppliedByDecision)
          await assertCanSetSalary(db, tenantId, principal, before.employee_id);
        const signed = await signAmendment(db, tenantId, principal.userId, before);
        return { data: visible(principal, signed, await loadSalaryRankFilter(db, tenantId, principal)) };
      } else {
        const overlap = await db.query(
          "SELECT id FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND employee_id=$2 AND id<>$3 AND parent_contract_id IS NULL AND status='ACTIVE' AND deleted_at IS NULL AND effective_from<=COALESCE($5::date,'infinity'::date) AND COALESCE(effective_to,'infinity'::date)>=$4::date",
          [
            tenantId,
            before.employee_id,
            id,
            isoDate(before.effective_from),
            before.effective_to ? isoDate(before.effective_to) : null,
          ],
        );
        if (overlap.rowCount)
          throw new ConflictException(
            'Trùng hiệu lực hợp đồng đã ban hành; dùng phụ lục/gia hạn',
          );
      }
      validateContract(before);
      if (!before.sign_date) {
        before.sign_date = before.effective_from;
      }
      const snapshot = {
        ...before,
        effective_from: isoDate(before.effective_from),
        effective_to: before.effective_to ? isoDate(before.effective_to) : null,
        sign_date: isoDate(before.sign_date),
      };
      const row = await updateLifecycleRow(
        db,
        'employment_contracts',
        tenantId,
        id,
        {
          status: 'ACTIVE',
          issued_at: new Date(),
          issued_by: principal.userId,
          issued_snapshot: JSON.stringify(snapshot),
          updated_by: principal.userId,
        },
      );
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'CONTRACT_ISSUED',
        id,
        { employeeId: before.employee_id },
      );

      // Tự động đồng bộ hồ sơ: Nếu ban hành HĐLĐ chính thức (DEFINITE / INDEFINITE), cập nhật trạng thái OFFICIAL & officialDate
      if (['DEFINITE', 'INDEFINITE'].includes(before.contract_type)) {
        const signDate = isoDate(before.sign_date ?? before.effective_from);
        await db.query(
          `UPDATE hrm_schema.employee_profiles
           SET employment_status = 'OFFICIAL',
               official_date = $3::date,
               updated_by = $4,
               updated_at = clock_timestamp()
           WHERE tenant_id = $1 AND employee_id = $2
             AND deleted_at IS NULL
             AND employment_status NOT IN ('RESIGNED', 'TERMINATED')`,
          [tenantId, before.employee_id, signDate, principal.userId],
        );
      }

      return { data: visible(principal, row, await salaryRank(db, tenantId, principal)) };
    });
  }
  /**
   * Lập phụ lục: thân `CreateContractAmendmentRequest` (nội dung thay đổi có cấu trúc). Thân cũ (baseSalary / effectiveTo /
   * reason) vẫn nhận. `status` DRAFT lưu nháp, mặc định ký luôn.
   */
  @Post('contracts/:id/amendments')
  async amend(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: CreateContractAmendmentRequest & Partial<CreateEmploymentContractRequest>,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.contract.manage',
    );
    try {
      return await hrmTransaction(pool, async (db) => {
        const row = await createAmendment(db, tenantId, principal, id, body, {
          expectedUpdatedAt: body.expectedUpdatedAt,
        });
        return { data: visible(principal, row, await loadSalaryRankFilter(db, tenantId, principal)) };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Số hợp đồng đã tồn tại');
      throw error;
    }
  }

  /** Huỷ phụ lục (nháp hoặc đã ký): đã ký thì trả lương, phụ cấp, thời hạn về như trước khi ký. */
  @Post('contracts/:id/cancel')
  async cancel(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: CancelContractAmendmentRequest,
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.contract.manage',
    );
    return hrmTransaction(pool, async (db) => {
      const current = (
        await db.query(
          'SELECT employee_id, amendment_applied FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL',
          [tenantId, id],
        )
      ).rows[0];
      const applied = (current?.amendment_applied ?? {}) as Record<string, unknown>;
      // Trả lương / phụ cấp về như cũ cũng là sửa lương: cần cùng quyền với khi đặt.
      if (current && (applied['salaryProfileId'] || (applied['allowancesBefore'] as unknown[] | undefined)?.length))
        await assertCanSetSalary(db, tenantId, principal, current.employee_id);
      const row = await cancelAmendment(db, tenantId, principal.userId, id, body);
      return { data: visible(principal, row, await loadSalaryRankFilter(db, tenantId, principal)) };
    });
  }

  /** Điền sẵn form lập phụ lục: số phụ lục gợi ý, lương và phụ cấp đang áp (chỉ khi xem được lương). */
  @Get('contracts/:id/amendment-context')
  async context(@Req() req: Request, @Param('id') id: string) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.contract.manage',
    );
    return hrmTransaction(pool, async (db) => {
      const owner = (
        await db.query('SELECT employee_id FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND id=$2', [tenantId, id])
      ).rows[0];
      const rank = await loadSalaryRankFilter(db, tenantId, principal);
      const seesSalary = Boolean(owner) && canSeeEmployeeSalary(principal.permissions, false, rank, owner.employee_id);
      return {
        data: await amendmentContext(db, tenantId, id, {
          seesSalary,
          canSetSalary: seesSalary && canSetContractSalary(principal.permissions),
        }),
      };
    });
  }

  @Post('contracts/:id/terminate')
  async terminate(
    @Req() req: Request,
    @Param('id') id: string,
    @Body()
    body: Version & {
      effectiveDate: string;
      reason: string;
      evidenceReference: string;
    },
  ) {
    const { pool, tenantId, principal } = await this.ctx.getContext(
      req,
      'hrm.contract.manage',
    );
    const date = requireDate(body.effectiveDate, 'Ngày chấm dứt');
    requireText(body.reason, 'Lý do', 2000);
    requireText(body.evidenceReference, 'Chứng từ', 500);
    return hrmTransaction(pool, async (db) => {
      await contractEmployee(db, tenantId, id);
      const before = await lockLifecycleRow(
        db,
        'employment_contracts',
        tenantId,
        id,
        body.expectedUpdatedAt,
      );
      if (before.status !== 'ACTIVE')
        throw new ConflictException('Chỉ chấm dứt hợp đồng đã ban hành');
      if (
        date < isoDate(before.effective_from) ||
        (before.effective_to && date > isoDate(before.effective_to))
      )
        throw new BadRequestException(
          'Ngày chấm dứt phải trong hiệu lực hợp đồng',
        );
      // Phụ lục là phần không tách rời của hợp đồng: chấm dứt hợp đồng gốc kết thúc luôn các phụ lục đang hiệu lực.
      const children = await db.query(
        "SELECT id, effective_from FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND parent_contract_id=$2 AND status='ACTIVE' AND deleted_at IS NULL FOR UPDATE",
        [tenantId, id],
      );
      for (const child of children.rows) {
        const childFrom = isoDate(child.effective_from);
        const ended = childFrom > date ? childFrom : date;
        await updateLifecycleRow(db, 'employment_contracts', tenantId, child.id, {
          status: 'TERMINATED',
          terminated_on: ended,
          termination_reason: body.reason,
          updated_by: principal.userId,
        });
        await lifecycleAudit(db, tenantId, principal.userId, 'CONTRACT_TERMINATED', child.id, {
          effectiveDate: ended,
          reason: body.reason,
          parentContractId: id,
        });
      }
      const row = await updateLifecycleRow(
        db,
        'employment_contracts',
        tenantId,
        id,
        {
          status: 'TERMINATED',
          terminated_on: date,
          termination_reason: body.reason,
          updated_by: principal.userId,
        },
      );
      await lifecycleAudit(
        db,
        tenantId,
        principal.userId,
        'CONTRACT_TERMINATED',
        id,
        {
          effectiveDate: date,
          reason: body.reason,
          evidenceReference: body.evidenceReference,
        },
      );
      return { data: visible(principal, row, await salaryRank(db, tenantId, principal)) };
    });
  }
}
