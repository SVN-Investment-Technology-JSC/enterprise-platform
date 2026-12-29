/**
 * Phụ lục hợp đồng lao động: lập (nháp hoặc ký luôn), sửa nháp, ký, huỷ, tự sinh từ quyết định nhân sự.
 *
 * Ký phụ lục là lúc thay đổi có hiệu lực cho các phần khác của HRM:
 *   - Lương: mức lương mới từ ngày hiệu lực (employee_salary_profiles, source_contract_id) — máy tính lương đọc theo kỳ.
 *   - Phụ cấp: phụ cấp riêng của nhân viên (chính sách cá nhân của bảng "Mức lương nhân viên") thành phiên bản từ ngày đó.
 *   - Thời hạn / loại: ngày hết hạn (và loại) của hợp đồng gốc đổi theo phụ lục.
 * Mọi thứ trước khi ký được lưu vào `amendment_applied` để huỷ trả về đúng như cũ. Mọi hàm chạy trong transaction của bên gọi.
 */
import {
  type CreateContractAmendmentRequest,
  type HrmAmendmentAllowanceChange,
  type HrmContractAmendmentChanges,
  type HrmContractAmendmentContext,
  nextAmendmentCode,
} from '@enterprise-platform/contracts-hrm';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  type AmendmentDraft,
  amendmentContextErrors,
  amendmentFromDecision,
  amendmentRowEffectiveTo,
  normalizeAmendmentDraft,
} from '../domain/contract-amendment.js';
import { PERSONAL_POLICY_MARK } from '../domain/salary-table.js';
import { canSetContractSalary, contractEmployee, OFFICIAL_CONTRACT_TYPES, validateContract } from './hrm-contracts.js';
import { loadCurrentAllowances } from './hrm-current-allowances.js';
import { assertPayrollOpenFrom } from './hrm-decision-effects.js';
import { lifecycleAudit, lockLifecycleRow, updateLifecycleRow } from './hrm-lifecycle.js';
import { assertSalaryRankAllows, loadSalaryRankFilter } from './hrm-payslip-policy.js';
import { cancelSalaryProfile, startSalaryProfile } from './hrm-salary-profiles.js';
import { applySalaryTableAllowances } from './hrm-salary-table.js';
import { isoDate, lockEmployee } from './hrm-time.js';
import { requireDate, requireText } from './hrm-validation.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

type Row = Record<string, any>;
export interface AmendmentActor {
  readonly userId: string;
  readonly permissions?: readonly string[];
}

/** Những gì việc ký đã ghi, để huỷ trả về. */
interface AppliedState {
  salaryProfileId?: string | null;
  /** Mức phụ cấp riêng trước khi ký của các khoản phụ lục đổi (null = chưa có phụ cấp riêng khoản này). */
  allowancesBefore?: { payItemId: string; amount: number | null }[];
  allowanceFrom?: string;
  term?: { effectiveTo: string | null; contractType: string };
  profile?: { employmentStatus: string; officialDate: string | null; setOfficialDate: string };
}

const bad = (message: string) => new BadRequestException({ code: 'HRM_INVALID_INPUT', message });
const optionalDate = (value: unknown, field: string) =>
  value === null || value === undefined || value === '' ? null : requireDate(value, field);
const dateOrNull = (value: unknown) => (value ? isoDate(value) : null);

/** Mức lương đang áp vào ngày `date` (không theo trạng thái ACTIVE mới nhất). */
async function salaryOn(db: Pick<PoolClient, 'query'>, tenantId: string, employeeId: string, date: string) {
  const found = await db.query(
    `SELECT base_salary FROM hrm_schema.employee_salary_profiles
      WHERE tenant_id=$1 AND employee_id=$2 AND status <> 'CANCELLED'
        AND effective_from <= $3::date AND (effective_to IS NULL OR effective_to >= $3::date)
      ORDER BY effective_from DESC, created_at DESC LIMIT 1`,
    [tenantId, employeeId, date],
  );
  return found.rows[0] ? Number(found.rows[0].base_salary) : null;
}

/** Số phụ lục kế tiếp, không trùng số hợp đồng nào khác của tenant. */
export async function amendmentCodeFor(db: Pick<PoolClient, 'query'>, tenantId: string, parent: Row): Promise<string> {
  const siblings = await db.query(
    `SELECT contract_code FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND parent_contract_id=$2`,
    [tenantId, parent.id],
  );
  const used = siblings.rows.map((r) => String(r.contract_code));
  for (let i = 0; i < 50; i++) {
    const code = nextAmendmentCode(parent.contract_code, used);
    const clash = await db.query(
      `SELECT 1 FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND lower(contract_code)=lower($2) AND deleted_at IS NULL`,
      [tenantId, code],
    );
    if (!clash.rowCount) return code;
    used.push(code);
  }
  throw new ConflictException('Không cấp được số phụ lục; nhập số phụ lục bằng tay');
}

/** Lương / phụ cấp của phụ lục cần quyền đặt lương và không vượt luật chức vụ. */
export async function assertCanSetSalary(db: PoolClient, tenantId: string, actor: AmendmentActor, employeeId: string) {
  if (!canSetContractSalary(actor.permissions))
    throw new ForbiddenException({
      code: 'HRM_SALARY_MANAGE_REQUIRED',
      message: 'Đổi lương, phụ cấp trong phụ lục cần quyền quản lý lương.',
    });
  assertSalaryRankAllows(await loadSalaryRankFilter(db, tenantId, actor), employeeId);
}

/** Ghi kèm số liệu "trước" (lương, phụ cấp, thời hạn) để xem trước / sau và lịch sử. */
async function describeChanges(
  db: PoolClient,
  tenantId: string,
  employeeId: string,
  parent: Row,
  draft: AmendmentDraft,
  effectiveFrom: string,
  salaryAppliedByDecision: boolean,
): Promise<HrmContractAmendmentChanges> {
  let salary: HrmContractAmendmentChanges['salary'] = null;
  if (draft.salary) {
    const fromBaseSalary = await salaryOn(db, tenantId, employeeId, effectiveFrom);
    let allowances: HrmAmendmentAllowanceChange[] = [];
    if (draft.salary.allowances.length) {
      const ids = draft.salary.allowances.map((a) => a.payItemId);
      const items = await db.query(
        `SELECT id, name FROM hrm_schema.pay_items WHERE tenant_id=$1 AND id = ANY($2::uuid[]) AND category IN ('ALLOWANCE','EARNING')`,
        [tenantId, ids],
      );
      if (items.rowCount !== new Set(ids).size) throw bad('Khoản phụ cấp không hợp lệ.');
      const names = new Map(items.rows.map((r) => [r.id as string, r.name as string]));
      const current = await loadCurrentAllowances(db, tenantId, employeeId, effectiveFrom, fromBaseSalary);
      allowances = draft.salary.allowances.map((a) => ({
        payItemId: a.payItemId,
        payItemName: names.get(a.payItemId) ?? null,
        fromAmount: current.allowances.find((c) => c.payItemId === a.payItemId)?.amount ?? null,
        toAmount: a.amount,
      }));
    }
    salary = { fromBaseSalary, baseSalary: draft.salary.baseSalary, allowances };
  }
  return {
    kinds: draft.kinds,
    salary,
    position: draft.position,
    term: draft.term
      ? {
          fromEffectiveTo: dateOrNull(parent.effective_to),
          effectiveTo: draft.term.effectiveTo,
          fromContractType: parent.contract_type,
          contractType: draft.term.contractType,
        }
      : null,
    otherTerms: draft.otherTerms,
    ...(salaryAppliedByDecision ? { salaryAppliedByDecision: true } : {}),
  };
}

/**
 * Thân request cũ (trước khi có nội dung có cấu trúc: baseSalary / effectiveTo / reason) đổi sang dạng mới để ứng dụng di
 * động bản cũ vẫn lập được phụ lục.
 */
function legacyBody(body: Record<string, unknown>, parent: Row, canSalary: boolean): Record<string, unknown> {
  if (Array.isArray(body['kinds'])) return body;
  const kinds: string[] = [];
  const out: Record<string, unknown> = { ...body };
  const base = body['baseSalary'];
  if (canSalary && base !== null && base !== undefined && base !== '' && Number(base) !== Number(parent.base_salary ?? NaN)) {
    kinds.push('SALARY');
    out['salary'] = { baseSalary: base, allowances: [] };
  }
  const to = (body['effectiveTo'] as string | null | undefined) || null;
  if (body['effectiveTo'] !== undefined && to !== dateOrNull(parent.effective_to)) {
    kinds.push('TERM');
    out['term'] = { effectiveTo: to };
  }
  if (!kinds.length) {
    kinds.push('OTHER');
    out['otherTerms'] = body['reason'];
  }
  out['kinds'] = kinds;
  return out;
}

interface PreparedAmendment {
  code: string | null;
  signDate: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  baseSalary: number | null;
  note: string | null;
  fileUrl: string | null;
  changes: HrmContractAmendmentChanges;
}

async function prepareAmendment(
  db: PoolClient,
  tenantId: string,
  actor: AmendmentActor,
  parent: Row,
  body: Record<string, unknown>,
  options: { trusted?: boolean; salaryAppliedByDecision?: boolean },
): Promise<PreparedAmendment> {
  const effectiveFrom = requireDate(body['effectiveFrom'], 'Ngày hiệu lực');
  const signDate = optionalDate(body['signDate'], 'Ngày ký');
  const { draft, errors } = normalizeAmendmentDraft(body);
  errors.push(
    ...amendmentContextErrors(draft, {
      effectiveFrom,
      parentFrom: isoDate(parent.effective_from),
      parentTo: dateOrNull(parent.effective_to),
      parentType: parent.contract_type,
    }),
  );
  if (errors.length) throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: errors[0], errors });
  if (draft.salary && !options.trusted) await assertCanSetSalary(db, tenantId, actor, parent.employee_id);
  const changes = await describeChanges(
    db,
    tenantId,
    parent.employee_id,
    parent,
    draft,
    effectiveFrom,
    Boolean(options.salaryAppliedByDecision),
  );
  const code = typeof body['contractCode'] === 'string' && body['contractCode'].trim() ? body['contractCode'].trim() : null;
  if (code) requireText(code, 'Số phụ lục', 100);
  const reason = typeof body['reason'] === 'string' && body['reason'].trim() ? body['reason'].trim().slice(0, 2000) : null;
  const fileUrl = typeof body['fileUrl'] === 'string' && body['fileUrl'].trim() ? body['fileUrl'].trim() : null;
  return {
    code,
    signDate,
    effectiveFrom,
    effectiveTo: amendmentRowEffectiveTo(draft, dateOrNull(parent.effective_to)),
    baseSalary:
      draft.salary?.baseSalary ?? (parent.base_salary === null || parent.base_salary === undefined ? null : Number(parent.base_salary)),
    note: reason,
    fileUrl,
    changes,
  };
}

async function lockParent(db: PoolClient, tenantId: string, parentId: string, expectedUpdatedAt?: unknown) {
  await contractEmployee(db, tenantId, parentId);
  const parent =
    expectedUpdatedAt !== undefined
      ? await lockLifecycleRow(db, 'employment_contracts', tenantId, parentId, expectedUpdatedAt)
      : (
          await db.query(
            `SELECT * FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE`,
            [tenantId, parentId],
          )
        ).rows[0];
  if (!parent) throw new NotFoundException('Không tìm thấy hợp đồng');
  if (parent.status !== 'ACTIVE' || parent.parent_contract_id)
    throw new ConflictException('Lập phụ lục từ hợp đồng gốc đang có hiệu lực');
  return parent as Row;
}

/**
 * Lập phụ lục cho hợp đồng gốc `parentId`. `status` ACTIVE (mặc định) ký luôn; DRAFT lưu nháp. `trusted`: lương / phụ cấp đến
 * từ quyết định đã duyệt nên không kiểm quyền người thao tác.
 */
export async function createAmendment(
  db: PoolClient,
  tenantId: string,
  actor: AmendmentActor,
  parentId: string,
  rawBody: Partial<CreateContractAmendmentRequest> | Record<string, unknown>,
  options: { expectedUpdatedAt?: unknown; trusted?: boolean; sourceDecisionId?: string | null; salaryAppliedByDecision?: boolean } = {},
): Promise<Row> {
  const parent = await lockParent(db, tenantId, parentId, options.expectedUpdatedAt);
  // Thân cũ (không có `kinds`) thiếu quyền đặt lương, hoặc nhân viên giữ chức vụ cao hơn người lập: bỏ mức lương, phụ lục
  // giữ lương hợp đồng gốc (như trước). Thân có cấu trúc đòi đổi lương thì `assertCanSetSalary` báo 403.
  const canSalary =
    canSetContractSalary(actor.permissions) &&
    !(await loadSalaryRankFilter(db, tenantId, actor))?.hiddenEmployeeIds.has(String(parent.employee_id));
  const body = legacyBody(rawBody as Record<string, unknown>, parent, canSalary);
  const prepared = await prepareAmendment(db, tenantId, actor, parent, body, options);
  const code = prepared.code ?? (await amendmentCodeFor(db, tenantId, parent));
  const row = {
    contract_code: code,
    contract_type: 'AMENDMENT',
    sign_date: prepared.signDate ?? prepared.effectiveFrom,
    effective_from: prepared.effectiveFrom,
    effective_to: prepared.effectiveTo,
    base_salary: prepared.baseSalary,
    file_url: prepared.fileUrl,
  };
  validateContract(row);
  const inserted = await db.query(
    `INSERT INTO hrm_schema.employment_contracts(
       tenant_id, employee_id, contract_code, contract_type, sign_date, effective_from, effective_to, status, base_salary,
       note, file_url, created_by, parent_contract_id, amendment_changes, source_decision_id)
     VALUES ($1,$2,$3,'AMENDMENT',$4,$5,$6,'DRAFT',$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT DO NOTHING RETURNING *`,
    [
      tenantId,
      parent.employee_id,
      code,
      row.sign_date,
      row.effective_from,
      row.effective_to,
      row.base_salary,
      prepared.note,
      prepared.fileUrl,
      actor.userId,
      parent.id,
      JSON.stringify(prepared.changes),
      options.sourceDecisionId ?? null,
    ],
  );
  if (!inserted.rowCount) throw new ConflictException('Số hợp đồng đã tồn tại');
  const created = inserted.rows[0] as Row;
  await lifecycleAudit(db, tenantId, actor.userId, 'CONTRACT_AMENDMENT_CREATED', created.id, {
    parentContractId: parent.id,
    reason: prepared.note,
    kinds: prepared.changes.kinds,
    sourceDecisionId: options.sourceDecisionId ?? null,
  });
  const sign = (rawBody as Record<string, unknown>)['status'] !== 'DRAFT';
  return sign ? signAmendment(db, tenantId, actor.userId, created) : created;
}

/** Sửa phụ lục nháp: gửi phần muốn đổi; phần nội dung thay đổi (kinds…) gửi thì thay cả khối. */
export async function updateAmendmentDraft(
  db: PoolClient,
  tenantId: string,
  actor: AmendmentActor,
  before: Row,
  patch: Record<string, unknown>,
): Promise<Row> {
  if (before.status !== 'DRAFT') throw new ConflictException('Phụ lục đã ký; huỷ phụ lục rồi lập phụ lục mới');
  const parent = await lockParent(db, tenantId, before.parent_contract_id);
  const old = (before.amendment_changes ?? {}) as HrmContractAmendmentChanges;
  const oldBody: Record<string, unknown> = {
    contractCode: before.contract_code,
    signDate: dateOrNull(before.sign_date),
    effectiveFrom: isoDate(before.effective_from),
    reason: before.note,
    fileUrl: before.file_url,
    kinds: old.kinds ?? ['OTHER'],
    salary: old.salary
      ? { baseSalary: old.salary.baseSalary, allowances: old.salary.allowances.map((a) => ({ payItemId: a.payItemId, amount: a.toAmount })) }
      : null,
    position: old.position ?? null,
    term: old.term ? { effectiveTo: old.term.effectiveTo, contractType: old.term.contractType ?? null } : null,
    otherTerms: old.otherTerms ?? (old.kinds ? null : before.note),
  };
  const body: Record<string, unknown> = { ...oldBody };
  for (const [key, value] of Object.entries(patch)) if (value !== undefined && key !== 'expectedUpdatedAt') body[key] = value;
  // Người không đặt được lương: giữ nguyên phần lương đã lưu.
  const canSalary = canSetContractSalary(actor.permissions);
  if (!canSalary) {
    body['salary'] = oldBody['salary'];
    const kinds = new Set((body['kinds'] as string[]) ?? []);
    if ((oldBody['kinds'] as string[]).includes('SALARY')) kinds.add('SALARY');
    else kinds.delete('SALARY');
    body['kinds'] = [...kinds];
  }
  const salaryUnchanged = JSON.stringify(body['salary'] ?? null) === JSON.stringify(oldBody['salary'] ?? null);
  const prepared = await prepareAmendment(db, tenantId, actor, parent, body, {
    trusted: Boolean(before.source_decision_id) || salaryUnchanged,
    salaryAppliedByDecision: Boolean(old.salaryAppliedByDecision),
  });
  const changes = {
    contract_code: prepared.code ?? before.contract_code,
    sign_date: prepared.signDate ?? prepared.effectiveFrom,
    effective_from: prepared.effectiveFrom,
    effective_to: prepared.effectiveTo,
    base_salary: prepared.baseSalary,
    note: prepared.note,
    file_url: prepared.fileUrl,
    amendment_changes: JSON.stringify(prepared.changes),
    updated_by: actor.userId,
  };
  validateContract({ ...before, ...changes, contract_type: 'AMENDMENT' });
  const row = await updateLifecycleRow(db, 'employment_contracts', tenantId, before.id, changes);
  await lifecycleAudit(db, tenantId, actor.userId, 'CONTRACT_DRAFT_UPDATED', before.id, {
    fields: Object.keys(patch).filter((k) => k !== 'expectedUpdatedAt'),
    kinds: prepared.changes.kinds,
  });
  return row;
}

/** Phụ cấp riêng (chính sách cá nhân) đang mở của nhân viên: mức theo khoản. Rỗng khi chưa có. */
async function personalAllowanceAmounts(db: PoolClient, tenantId: string, employeeId: string, date: string) {
  if (!(await schemaReady(db, `SELECT to_regclass('hrm_schema.pay_policy_assignments') IS NOT NULL AS ready`))) throw bad('Công ty chưa dùng danh mục khoản lương nên chưa đổi được phụ cấp.');
  const found = await db.query(
    `SELECT v.lines FROM hrm_schema.pay_policy_assignments a
       JOIN hrm_schema.pay_policies p ON p.id = a.policy_id AND p.tenant_id = a.tenant_id
       JOIN hrm_schema.pay_policy_versions v ON v.policy_id = p.id AND v.tenant_id = p.tenant_id
      WHERE a.tenant_id=$1 AND a.scope_type='EMPLOYEE' AND a.scope_ref=$2 AND a.status='ACTIVE' AND p.status='ACTIVE'
        AND p.description=$3 AND (a.effective_to IS NULL OR a.effective_to >= $4::date)
      ORDER BY a.effective_from DESC, v.version_no DESC LIMIT 1`,
    [tenantId, employeeId, PERSONAL_POLICY_MARK, date],
  );
  const lines = Array.isArray(found.rows[0]?.lines) ? (found.rows[0].lines as { payItemId: string; params?: Record<string, unknown> }[]) : [];
  return new Map(lines.map((l) => [l.payItemId, Number(l.params?.['amount'] ?? 0)]));
}

/** Ký phụ lục nháp `row` (đã khoá): áp lương, phụ cấp, thời hạn rồi chuyển ACTIVE. */
export async function signAmendment(db: PoolClient, tenantId: string, actorId: string, row: Row): Promise<Row> {
  if (row.status !== 'DRAFT') throw new ConflictException('Chỉ ký được phụ lục nháp');
  const parent = (
    await db.query(
      `SELECT * FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND id=$2 AND employee_id=$3 AND deleted_at IS NULL FOR UPDATE`,
      [tenantId, row.parent_contract_id, row.employee_id],
    )
  ).rows[0] as Row | undefined;
  if (!parent || parent.status !== 'ACTIVE') throw new ConflictException('Hợp đồng gốc không còn hiệu lực');
  const from = isoDate(row.effective_from);
  if (from < isoDate(parent.effective_from)) throw bad('Phụ lục không được có hiệu lực trước hợp đồng gốc');
  const changes = (row.amendment_changes ?? null) as HrmContractAmendmentChanges | null;
  const employeeId = row.employee_id as string;
  const applied: AppliedState = {};
  const reason = `Theo phụ lục ${row.contract_code}${row.note ? `: ${row.note}` : ''}`;

  if (changes?.salary && !changes.salaryAppliedByDecision) {
    if (changes.salary.baseSalary !== null && changes.salary.baseSalary !== undefined)
      applied.salaryProfileId = await startSalaryProfile(db, tenantId, {
        employeeId,
        baseSalary: changes.salary.baseSalary,
        effectiveFrom: from,
        reason,
        approvedBy: actorId,
        createdBy: actorId,
        sourceContractId: row.id,
      });
    if (changes.salary.allowances.length) {
      await lockEmployee(db, tenantId, employeeId);
      const before = await personalAllowanceAmounts(db, tenantId, employeeId, from);
      applied.allowancesBefore = changes.salary.allowances.map((a) => ({
        payItemId: a.payItemId,
        amount: before.has(a.payItemId) ? (before.get(a.payItemId) as number) : null,
      }));
      applied.allowanceFrom = from;
      await assertPayrollOpenFrom(db, tenantId, from, { lockedMessage: 'Không đổi phụ cấp trong kỳ lương đã chốt' });
      await applySalaryTableAllowances(
        db,
        tenantId,
        actorId,
        employeeId,
        changes.salary.allowances.map((a) => ({ payItemId: a.payItemId, amount: a.toAmount })),
        from,
      );
    }
  }

  if (changes?.term) {
    const newTo = changes.term.effectiveTo ?? null;
    const newType = changes.term.contractType || parent.contract_type;
    const overlap = await db.query(
      `SELECT contract_code FROM hrm_schema.employment_contracts
        WHERE tenant_id=$1 AND employee_id=$2 AND id<>$3 AND parent_contract_id IS NULL AND status='ACTIVE' AND deleted_at IS NULL
          AND effective_from <= COALESCE($5::date,'infinity'::date) AND COALESCE(effective_to,'infinity'::date) >= $4::date
        LIMIT 1`,
      [tenantId, employeeId, parent.id, isoDate(parent.effective_from), newTo],
    );
    if (overlap.rows[0])
      throw new ConflictException(`Thời hạn mới trùng hợp đồng ${overlap.rows[0].contract_code} đang hiệu lực`);
    applied.term = { effectiveTo: dateOrNull(parent.effective_to), contractType: parent.contract_type };
    await updateLifecycleRow(db, 'employment_contracts', tenantId, parent.id, {
      effective_to: newTo,
      contract_type: newType,
      updated_by: actorId,
    });
    await lifecycleAudit(db, tenantId, actorId, 'CONTRACT_EXTENDED', parent.id, {
      amendmentId: row.id,
      amendmentCode: row.contract_code,
      before: applied.term,
      after: { effectiveTo: newTo, contractType: newType },
    });
    // Đổi sang hợp đồng chính thức: hồ sơ chuyển chính thức từ ngày hiệu lực của phụ lục.
    if (OFFICIAL_CONTRACT_TYPES.includes(newType) && !OFFICIAL_CONTRACT_TYPES.includes(parent.contract_type)) {
      const profile = (
        await db.query(
          `SELECT employment_status, official_date FROM hrm_schema.employee_profiles WHERE tenant_id=$1 AND employee_id=$2 AND deleted_at IS NULL`,
          [tenantId, employeeId],
        )
      ).rows[0];
      if (profile && !['RESIGNED', 'TERMINATED'].includes(profile.employment_status)) {
        applied.profile = {
          employmentStatus: profile.employment_status,
          officialDate: dateOrNull(profile.official_date),
          setOfficialDate: from,
        };
        await db.query(
          `UPDATE hrm_schema.employee_profiles SET employment_status='OFFICIAL', official_date=$3::date, updated_by=$4, updated_at=clock_timestamp()
            WHERE tenant_id=$1 AND employee_id=$2`,
          [tenantId, employeeId, from, actorId],
        );
      }
    }
  }

  const snapshot = {
    ...row,
    effective_from: from,
    effective_to: dateOrNull(row.effective_to),
    sign_date: dateOrNull(row.sign_date) ?? from,
  };
  const signed = await updateLifecycleRow(db, 'employment_contracts', tenantId, row.id, {
    status: 'ACTIVE',
    issued_at: new Date(),
    issued_by: actorId,
    issued_snapshot: JSON.stringify(snapshot),
    amendment_applied: JSON.stringify(applied),
    updated_by: actorId,
  });
  await lifecycleAudit(db, tenantId, actorId, 'CONTRACT_AMENDMENT_SIGNED', row.id, {
    parentContractId: parent.id,
    kinds: changes?.kinds ?? [],
    salaryProfileId: applied.salaryProfileId ?? null,
    allowances: applied.allowancesBefore?.length ?? 0,
    term: applied.term ? true : false,
  });
  return signed;
}

/**
 * Huỷ phụ lục. Nháp: chỉ đánh dấu huỷ. Đã ký: chỉ huỷ được phụ lục ký sau cùng của hợp đồng; trả mức lương (huỷ mức lương do
 * phụ lục tạo, mở lại mức trước), phụ cấp riêng và thời hạn / loại hợp đồng gốc về như trước khi ký. Kỳ lương đã chốt thì từ chối.
 */
export async function cancelAmendment(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  id: string,
  body: { expectedUpdatedAt?: unknown; reason?: unknown },
): Promise<Row> {
  const reason = requireText(body.reason, 'Lý do huỷ', 2000);
  await contractEmployee(db, tenantId, id);
  const row = await lockLifecycleRow(db, 'employment_contracts', tenantId, id, body.expectedUpdatedAt);
  if (!row.parent_contract_id) throw bad('Chỉ huỷ được phụ lục; hợp đồng gốc dùng thao tác chấm dứt');
  if (!['DRAFT', 'ACTIVE'].includes(row.status)) throw new ConflictException('Phụ lục đã kết thúc hoặc đã huỷ');
  const applied = (row.amendment_applied ?? {}) as AppliedState;
  if (row.status === 'ACTIVE') {
    const newer = await db.query(
      `SELECT contract_code FROM hrm_schema.employment_contracts
        WHERE tenant_id=$1 AND parent_contract_id=$2 AND id<>$3 AND status='ACTIVE' AND deleted_at IS NULL
          AND (effective_from > $4::date OR (effective_from = $4::date AND issued_at > $5))
        ORDER BY effective_from DESC LIMIT 1`,
      [tenantId, row.parent_contract_id, id, isoDate(row.effective_from), row.issued_at ?? new Date(0)],
    );
    if (newer.rows[0])
      throw new ConflictException({
        code: 'HRM_AMENDMENT_NOT_LATEST',
        message: `Huỷ phụ lục mới hơn (${newer.rows[0].contract_code}) trước.`,
      });
    if (applied.term) {
      const parent = (
        await db.query(`SELECT * FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [
          tenantId,
          row.parent_contract_id,
        ])
      ).rows[0] as Row;
      if (parent.status !== 'ACTIVE') throw new ConflictException('Hợp đồng gốc đã chấm dứt; không trả lại thời hạn được');
      await updateLifecycleRow(db, 'employment_contracts', tenantId, parent.id, {
        effective_to: applied.term.effectiveTo,
        contract_type: applied.term.contractType,
        updated_by: actorId,
      });
      await lifecycleAudit(db, tenantId, actorId, 'CONTRACT_EXTENSION_REVERTED', parent.id, {
        amendmentId: id,
        restored: applied.term,
      });
    }
    if (applied.profile) {
      await db.query(
        `UPDATE hrm_schema.employee_profiles SET employment_status=$3, official_date=$4::date, updated_by=$5, updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND employee_id=$2 AND employment_status='OFFICIAL' AND official_date=$6::date`,
        [tenantId, row.employee_id, applied.profile.employmentStatus, applied.profile.officialDate, actorId, applied.profile.setOfficialDate],
      );
    }
    if (applied.allowancesBefore?.length && applied.allowanceFrom) {
      await assertPayrollOpenFrom(db, tenantId, applied.allowanceFrom, {
        lockedMessage: 'Phụ cấp của phụ lục đã dùng trong kỳ lương đã chốt nên không huỷ được. Lập phụ lục mới từ kỳ sau.',
      });
      await applySalaryTableAllowances(db, tenantId, actorId, row.employee_id, applied.allowancesBefore, applied.allowanceFrom);
    }
    if (applied.salaryProfileId) {
      const profile = await db.query(`SELECT status FROM hrm_schema.employee_salary_profiles WHERE tenant_id=$1 AND id=$2`, [
        tenantId,
        applied.salaryProfileId,
      ]);
      if (profile.rows[0] && profile.rows[0].status !== 'CANCELLED')
        await cancelSalaryProfile(db, tenantId, actorId, applied.salaryProfileId, `Huỷ phụ lục ${row.contract_code}: ${reason}`);
    }
  }
  const cancelled = await updateLifecycleRow(db, 'employment_contracts', tenantId, id, {
    status: 'CANCELLED',
    cancelled_at: new Date(),
    cancelled_by: actorId,
    cancel_reason: reason,
    updated_by: actorId,
  });
  await lifecycleAudit(db, tenantId, actorId, 'CONTRACT_AMENDMENT_CANCELLED', id, {
    reason,
    previousStatus: row.status,
    reverted: row.status === 'ACTIVE' ? applied : null,
  });
  return cancelled;
}

async function todayVn(db: Pick<PoolClient, 'query'>): Promise<string> {
  const r = await db.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD') AS d`);
  return r.rows[0].d as string;
}

/** Điền sẵn form lập phụ lục: số gợi ý, lương và phụ cấp đang áp (chỉ khi người xem được xem lương). */
export async function amendmentContext(
  db: PoolClient,
  tenantId: string,
  parentId: string,
  access: { seesSalary: boolean; canSetSalary: boolean },
): Promise<HrmContractAmendmentContext> {
  const parent = (
    await db.query(`SELECT * FROM hrm_schema.employment_contracts WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL`, [tenantId, parentId])
  ).rows[0] as Row | undefined;
  if (!parent) throw new NotFoundException('Không tìm thấy hợp đồng');
  const today = await todayVn(db);
  const baseSalary = access.seesSalary ? await salaryOn(db, tenantId, parent.employee_id, today) : null;
  const allowances = access.seesSalary
    ? await loadCurrentAllowances(db, tenantId, parent.employee_id, today, baseSalary)
    : { allowances: [], items: [] };
  return {
    contractId: parent.id,
    suggestedCode: await amendmentCodeFor(db, tenantId, parent),
    contractType: parent.contract_type,
    effectiveFrom: isoDate(parent.effective_from),
    effectiveTo: dateOrNull(parent.effective_to),
    seesSalary: access.seesSalary,
    canSetSalary: access.canSetSalary,
    baseSalary,
    allowances: allowances.allowances,
    allowanceItems: allowances.items,
  };
}

/** Hợp đồng gốc đang hiệu lực vào ngày `date` (hoặc hợp đồng gốc đang hiệu lực mới nhất). */
export async function activeParentContract(
  db: Pick<PoolClient, 'query'>,
  tenantId: string,
  employeeId: string,
  date: string,
): Promise<Row | undefined> {
  const found = await db.query(
    `SELECT * FROM hrm_schema.employment_contracts
      WHERE tenant_id=$1 AND employee_id=$2 AND parent_contract_id IS NULL AND status='ACTIVE' AND deleted_at IS NULL
        AND effective_from <= $3::date
      ORDER BY (effective_to IS NULL OR effective_to >= $3::date) DESC, effective_from DESC LIMIT 1`,
    [tenantId, employeeId, date],
  );
  return found.rows[0];
}

/**
 * Quyết định đã duyệt → phụ lục cho hợp đồng đang hiệu lực: lương / phụ cấp (đã do quyết định áp, phụ lục chỉ ghi nhận), vị
 * trí mới, đổi loại / thời hạn hợp đồng. `mode` SIGNED ký luôn (đổi thời hạn / loại ngay), DRAFT để HR ký sau. Trả id phụ lục.
 */
export async function createAmendmentFromDecision(
  db: PoolClient,
  tenantId: string,
  actorId: string,
  d: {
    id: string;
    decisionNo: string;
    decisionType: string;
    employeeId: string;
    effectiveDate: string;
    issueDate: string | null;
    reason: string;
    salaryChanged: boolean;
    toBaseSalary: number | null;
    allowanceChanges: readonly { payItemId: string; toAmount: number | null }[];
    toPositionName: string | null;
    toUnitName: string | null;
    contractAmendment: string;
    amendmentContractType: string | null;
    amendmentEffectiveTo: string | null;
  },
): Promise<string> {
  const parent = await activeParentContract(db, tenantId, d.employeeId, d.effectiveDate);
  if (!parent) throw bad('Nhân viên chưa có hợp đồng đang hiệu lực để lập phụ lục');
  const body = {
    ...amendmentFromDecision(d),
    effectiveFrom: d.effectiveDate,
    signDate: d.issueDate ?? d.effectiveDate,
    reason: `Theo quyết định ${d.decisionNo}: ${d.reason}`.slice(0, 2000),
    status: d.contractAmendment === 'SIGNED' ? 'ACTIVE' : 'DRAFT',
  };
  const row = await createAmendment(db, tenantId, { userId: actorId, permissions: [] }, parent.id, body, {
    trusted: true,
    sourceDecisionId: d.id,
    salaryAppliedByDecision: true,
  });
  return row.id as string;
}
