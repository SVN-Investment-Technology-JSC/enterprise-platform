import type {
  HrmCompOffLedgerSource,
  HrmLeaveBalance,
  HrmMyCompOff,
  HrmMyCompOffEntry,
  HrmMyLeaveBalanceRow,
  HrmMyLeaveBalances,
  HrmMyLeaveSummary,
} from '@enterprise-platform/contracts-hrm';
import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { summarizeLedger } from '../domain/comp-off-ledger.js';
import { enrichLeaveBalances } from './hrm-annual-leave.js';
import { loadLedgerRows } from './hrm-comp-off.js';
import { listEmployeeLeaveBalanceRows } from './hrm-leave-balance.js';
import { compLotUseOf } from '../domain/overtime-comp-policy.js';
import { loadOvertimeCompPolicy } from './hrm-overtime-blocks.js';
import { isoDate } from './hrm-time.js';

/**
 * Dữ liệu cho "Phép của tôi": phép năm và quỹ nghỉ bù của CHÍNH nhân viên. Mọi hàm nhận `employeeId` đã được tầng
 * controller lấy từ phiên đăng nhập (không từ client) và chỉ đọc.
 */
type Db = Pick<PoolClient, 'query'>;

export const MY_COMP_OFF_DEFAULT_PAGE_SIZE = 20;
export const MY_COMP_OFF_MAX_PAGE_SIZE = 100;

const round2 = (n: number) => Math.round(n * 100) / 100;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });

/** Năm của truy vấn: bỏ trống là năm hiện tại (giờ Việt Nam); có giá trị thì phải là số nguyên hợp lý. */
export function parseMyLeaveYear(raw: string | undefined): number {
  if (raw === undefined || raw === '') return Number(today().slice(0, 4));
  const year = Number(raw);
  if (!Number.isInteger(year) || year < 2000 || year > 2100)
    throw new BadRequestException({ code: 'HRM_INVALID_YEAR', message: 'Năm không hợp lệ' });
  return year;
}

/** Trang và cỡ trang: số nguyên dương, cỡ trang tối đa 100; trống thì lấy mặc định. */
export function parseMyCompOffPaging(
  rawPage: string | undefined,
  rawPageSize: string | undefined,
): { page: number; pageSize: number } {
  const positive = (raw: string | undefined, fallback: number, label: string) => {
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1)
      throw new BadRequestException({ code: 'HRM_INVALID_PAGING', message: `${label} không hợp lệ` });
    return value;
  };
  return {
    page: positive(rawPage, 1, 'Trang'),
    pageSize: Math.min(positive(rawPageSize, MY_COMP_OFF_DEFAULT_PAGE_SIZE, 'Số dòng mỗi trang'), MY_COMP_OFF_MAX_PAGE_SIZE),
  };
}

/** Dòng `leave_balances` đã làm giàu -> kiểu hợp đồng (cùng cách ánh xạ với `GET employees/:id/leave-balances`). */
function mapBalance(row: Record<string, any>, type: { name: string; code: string; isAnnual: boolean }): HrmMyLeaveBalanceRow {
  const opening = Number(row.opening_balance);
  const accrued = Number(row.accrued);
  const adjusted = Number(row.adjusted);
  const base: HrmLeaveBalance = {
    id: row.id as string,
    tenantId: row.tenant_id as string,
    employeeId: row.employee_id as string,
    leaveTypeId: row.leave_type_id as string,
    year: Number(row.year),
    openingBalance: opening,
    accrued,
    used: Number(row.used),
    pending: Number(row.pending_reserved ?? row.pending),
    adjusted,
    remaining: Number(row.remaining),
    seniorityDays: Number(row.seniority_days || 0),
    carryoverRemaining: Number(row.carryover_remaining || 0),
    carryoverExpiryDate: row.carryover_expiry_date ? isoDate(row.carryover_expiry_date) : null,
    maxNegativeAllowed: Number(row.max_negative_allowed || 2),
    projectedEntitlement: row.projected_entitlement == null ? null : Number(row.projected_entitlement),
    available: row.available == null ? Number(row.remaining) : Number(row.available),
    advanceAllowed: Boolean(row.advance_allowed),
    entitledToDate: row.entitled_to_date == null ? null : Number(row.entitled_to_date),
    projectedSeniority: Number(row.projected_seniority || 0),
    signDate: row.sign_date ? String(row.sign_date) : null,
    eligibleFrom: row.eligible_from ? String(row.eligible_from) : null,
    seniorityTierYears: Number(row.seniority_tier_years || 0),
    createdAt: new Date(row.created_at as string).toISOString(),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  };
  return {
    ...base,
    leaveTypeCode: type.code,
    leaveTypeName: type.name,
    isAnnual: type.isAnnual,
    entitlement: round2(opening + accrued + adjusted),
    carryover: opening,
  };
}

function summarize(rows: readonly HrmMyLeaveBalanceRow[]): HrmMyLeaveSummary | null {
  const annual = rows.filter((r) => r.isAnnual);
  if (!annual.length) return null;
  const sum = (pick: (r: HrmMyLeaveBalanceRow) => number) => round2(annual.reduce((n, r) => n + pick(r), 0));
  const carry = annual.filter((r) => (r.carryoverRemaining ?? 0) > 0 && r.carryoverExpiryDate);
  return {
    openingBalance: sum((r) => r.openingBalance),
    accrued: sum((r) => r.accrued),
    adjusted: sum((r) => r.adjusted),
    entitlement: sum((r) => r.entitlement),
    used: sum((r) => r.used),
    pending: sum((r) => r.pending),
    remaining: sum((r) => r.remaining),
    available: sum((r) => r.available ?? r.remaining),
    carryoverRemaining: sum((r) => r.carryoverRemaining ?? 0),
    carryoverExpiryDate: carry.map((r) => r.carryoverExpiryDate as string).sort()[0] ?? null,
  };
}

/** Quỹ phép của một nhân viên trong một năm: phép năm (kèm tóm tắt) và các loại phép khác đã có quỹ. */
export async function loadMyLeaveBalances(
  db: PoolClient,
  tenant: string,
  employeeId: string,
  year: number,
): Promise<HrmMyLeaveBalances> {
  const raw = await listEmployeeLeaveBalanceRows(db, tenant, employeeId, year);
  const typeIds = [...new Set(raw.map((r) => String(r.leave_type_id)))];
  const typeRows = typeIds.length
    ? (
        await db.query(
          `SELECT id, name, code, COALESCE(is_annual, false) AS is_annual, COALESCE(comp_off, false) AS comp_off
             FROM hrm_schema.leave_types WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          [tenant, typeIds],
        )
      ).rows
    : [];
  const typeOf = new Map(typeRows.map((t) => [String(t.id), t]));
  // Nghỉ bù có quỹ riêng (sổ quỹ nghỉ bù), không nằm trong bảng quỹ phép.
  const kept = raw.filter((r) => !typeOf.get(String(r.leave_type_id))?.comp_off);
  const enriched = await enrichLeaveBalances(db, tenant, kept);
  const balances = enriched
    .map((row) => {
      const type = typeOf.get(String(row.leave_type_id));
      return mapBalance(row, { name: String(type?.name ?? ''), code: String(type?.code ?? ''), isAnnual: Boolean(type?.is_annual) });
    })
    // Phép năm trước, sau đó theo tên loại.
    .sort((a, b) => Number(b.isAnnual) - Number(a.isAnnual) || a.leaveTypeName.localeCompare(b.leaveTypeName, 'vi'));
  return { year, employeeId, summary: summarize(balances), balances };
}

function mapMyEntry(r: Record<string, any>): HrmMyCompOffEntry {
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    id: r.id,
    kind: r.kind,
    days: Number(r.days),
    occurredOn: isoDate(r.occurred_on),
    lotId: r.lot_id,
    expiresOn: r.expires_on ? isoDate(r.expires_on) : null,
    periodMonth: r.period_month ?? null,
    sourceHours: n(r.source_hours),
    capHours: n(r.cap_hours),
    excessHours: n(r.excess_hours),
    requestId: r.request_id ?? null,
    reason: r.reason ?? null,
    source: (r.source as HrmCompOffLedgerSource | null | undefined) ?? null,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/**
 * Quỹ nghỉ bù của chính nhân viên: số dư, giữ chỗ, các lô còn số dư và sổ giao dịch phân trang (mới nhất trước).
 * Quỹ đang tắt (chính sách có hiệu lực hôm nay của nhân viên, cùng nguồn với `comp-off/availability`) thì trả `enabled=false` và không đọc sổ.
 */
export async function loadMyCompOff(
  db: Db,
  tenant: string,
  employeeId: string,
  paging: { page: number; pageSize: number },
  asOf: string = today(),
): Promise<HrmMyCompOff> {
  const empty: HrmMyCompOff = {
    enabled: false,
    employeeId,
    asOf,
    available: 0,
    reserved: 0,
    usageStepDays: 0,
    nextExpiry: null,
    lots: [],
    entries: [],
    pagination: { page: paging.page, pageSize: paging.pageSize, total: 0 },
  };
  const { policy } = await loadOvertimeCompPolicy(db, tenant, asOf.slice(0, 7), employeeId);
  if (!policy.fundEnabled) return empty;
  const ready = await db.query(`SELECT to_regclass('hrm_schema.comp_off_ledger') IS NOT NULL AS ok`);
  if (!ready.rows[0]?.ok) return { ...empty, enabled: true, usageStepDays: policy.usageStepDays };
  const summary = summarizeLedger(await loadLedgerRows(db, tenant, employeeId), asOf, compLotUseOf(policy));
  const total = Number(
    (
      await db.query(`SELECT count(*)::int AS total FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1 AND employee_id=$2`, [
        tenant,
        employeeId,
      ])
    ).rows[0]?.total ?? 0,
  );
  const entries = await db.query(
    `SELECT id, kind, days, occurred_on, lot_id, expires_on, period_month, source_hours, cap_hours, excess_hours,
            request_id, reason, source, created_at
       FROM hrm_schema.comp_off_ledger
      WHERE tenant_id=$1 AND employee_id=$2
      ORDER BY created_at DESC, id DESC
      LIMIT $3 OFFSET $4`,
    [tenant, employeeId, paging.pageSize, (paging.page - 1) * paging.pageSize],
  );
  return {
    enabled: true,
    employeeId,
    asOf,
    available: summary.available,
    reserved: summary.reserved,
    usageStepDays: policy.usageStepDays,
    nextExpiry: summary.nextExpiry,
    lots: summary.lots
      .filter((l) => l.remaining > 0)
      .map((l) => ({
        lotId: l.lotId,
        openedOn: l.openedOn,
        expiresOn: l.expiresOn,
        granted: l.granted,
        remaining: l.remaining,
        expired: l.expiresOn !== null && l.expiresOn < asOf,
      }))
      .sort((a, b) => (a.expiresOn ?? '9999-12-31').localeCompare(b.expiresOn ?? '9999-12-31') || a.openedOn.localeCompare(b.openedOn)),
    entries: entries.rows.map(mapMyEntry),
    pagination: { page: paging.page, pageSize: paging.pageSize, total },
  };
}
