import { randomUUID } from 'node:crypto';
import type {
  AdjustHrmCompOffRequest,
  ConfirmHrmCompOffConversionRequest,
  HrmCompOffAvailability,
  HrmCompOffAdjustmentRow,
  HrmCompOffBalanceDetail,
  HrmCompOffStatus,
  HrmCompOffBalanceRow,
  HrmCompOffConversionPreview,
  HrmCompOffConversionResult,
  HrmCompOffConversionRow,
  HrmCompOffLedgerEntry,
  HrmCompOffLedgerSource,
  HrmCompOffReversalPreview,
  HrmCompOffReversalRow,
  ImportHrmCompOffRequest,
  ImportHrmCompOffResult,
} from '@enterprise-platform/contracts-hrm';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  accrualDate,
  accrualKey,
  allocateFromLots,
  approveReleaseKey,
  expireKey,
  expiryDate,
  lotBalances,
  lotUsableUntil,
  type LotUseRules,
  refundKey,
  requestLotNets,
  reserveKey,
  roundLedgerDays,
  summarizeLedger,
  usableLots,
  usageKey,
  type LedgerKind,
  type LedgerRow,
} from '../domain/comp-off-ledger.js';
import { compLotUseOf } from '../domain/overtime-comp-policy.js';
import { validateCompOffUsageDays } from '../domain/overtime-monthly-cap.js';
import { lifecycleAudit } from './hrm-lifecycle.js';
import { ensureBlocksForMonth, loadOvertimeCompPolicy, overtimeSchemaReady } from './hrm-overtime-blocks.js';
import {
  overtimeMonthFigures,
  readOvertimeCompSnapshot,
  withEmployeeNames,
  type EmployeeOvertimeFigures,
} from './hrm-overtime-month.js';
import { isoDate, lockEmployee } from './hrm-time.js';

type Db = Pick<PoolClient, 'query'>;

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
const monthOf = (date: string) => date.slice(0, 7);
const fmt = (n: number) => String(Math.round(n * 100) / 100).replace('.', ',');
const viDate = (iso: string) => iso.split('-').reverse().join('/');

/** Ngày dùng quỹ muộn nhất của các lô còn số dư tại `asOf` (để báo người dùng); null khi không lô nào có hạn. */
function latestUsableDate(rows: readonly LedgerRow[], asOf: string, use: LotUseRules): string | null {
  const dates = usableLots(lotBalances(rows), asOf, use)
    .map((l) => lotUsableUntil(l, use))
    .filter((d): d is string => d !== null)
    .sort();
  return dates.length ? (dates[dates.length - 1] as string) : null;
}

function rowToLedger(r: Record<string, any>): LedgerRow {
  return {
    kind: r.kind as LedgerKind,
    days: Number(r.days),
    lotId: r.lot_id,
    expiresOn: r.expires_on ? isoDate(r.expires_on) : null,
    occurredOn: r.occurred_on ? isoDate(r.occurred_on) : undefined,
    requestId: r.request_id ?? null,
  };
}

/** Các dòng sổ của một nhân viên (hoặc cả tenant, nhóm theo nhân viên), theo thứ tự thời gian. */
export async function loadLedgerRows(db: Db, tenant: string, employeeId: string): Promise<LedgerRow[]> {
  const res = await db.query(
    `SELECT kind,days,lot_id,expires_on,occurred_on,request_id FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1 AND employee_id=$2 ORDER BY created_at,id`,
    [tenant, employeeId],
  );
  return res.rows.map(rowToLedger);
}

export async function loadLedgerByEmployee(db: Db, tenant: string): Promise<Map<string, LedgerRow[]>> {
  const ready = await db.query(
    `SELECT to_regclass('hrm_schema.comp_off_ledger') IS NOT NULL AS ok`,
  );
  if (!ready.rows[0]?.ok) return new Map();
  const res = await db.query(
    `SELECT employee_id,kind,days,lot_id,expires_on,occurred_on,request_id FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1 ORDER BY created_at,id`,
    [tenant],
  );
  const map = new Map<string, LedgerRow[]>();
  for (const r of res.rows) {
    const list = map.get(r.employee_id) ?? [];
    list.push(rowToLedger(r));
    map.set(r.employee_id, list);
  }
  return map;
}

/**
 * Lý do nghỉ "Nghỉ bù" là lý do mặc định của tenant (cùng phép năm): có lương, không trừ phép năm, đánh dấu `comp_off`
 * (số dư lấy từ sổ quỹ). Tạo nếu chưa có; tenant đã có loại nghỉ bù tự đặt (mã COMPENSATORY hoặc COMP, hoặc tên "Nghỉ bù")
 * thì dùng lại loại đó, ưu tiên loại đã có nhiều đơn nhất, không tạo thêm. Chạy lại được. Không bật lại loại đã ngừng
 * nếu tenant chủ động ngừng nó.
 */
export async function ensureCompOffLeaveType(db: Db, tenant: string): Promise<string> {
  const marked = await db.query(
    `SELECT id FROM hrm_schema.leave_types WHERE tenant_id=$1 AND comp_off AND deleted_at IS NULL`,
    [tenant],
  );
  if (marked.rows[0]) return marked.rows[0].id as string;
  const existing = await db.query(
    `SELECT t.id FROM hrm_schema.leave_types t
      WHERE t.tenant_id=$1 AND t.deleted_at IS NULL AND t.merged_into_id IS NULL AND NOT t.is_annual
        AND (t.code IN ('COMPENSATORY','COMP') OR lower(t.name)='nghỉ bù')
      ORDER BY (SELECT count(*) FROM hrm_schema.leave_requests r WHERE r.tenant_id=t.tenant_id AND r.leave_type_id=t.id) DESC,
               (t.code='COMPENSATORY') DESC, t.created_at
      LIMIT 1`,
    [tenant],
  );
  if (existing.rows[0]) {
    await db.query(
      `UPDATE hrm_schema.leave_types SET comp_off=true,deduct_balance=false,paid=true,updated_at=now() WHERE id=$1`,
      [existing.rows[0].id],
    );
    return existing.rows[0].id as string;
  }
  const created = await db.query(
    `INSERT INTO hrm_schema.leave_types (tenant_id,code,name,unit,paid,deduct_balance,comp_off,active) VALUES ($1,'COMPENSATORY','Nghỉ bù','DAYS',true,false,true,true) RETURNING id`,
    [tenant],
  );
  return created.rows[0].id as string;
}

/** Loại nghỉ "Nghỉ bù" hiện có (không tạo mới). */
export async function compOffLeaveTypeId(db: Db, tenant: string): Promise<string | null> {
  const res = await db.query(
    `SELECT id FROM hrm_schema.leave_types WHERE tenant_id=$1 AND comp_off AND deleted_at IS NULL AND active`,
    [tenant],
  );
  return (res.rows[0]?.id as string | undefined) ?? null;
}

/** Số dư khả dụng cho form đơn nghỉ của một nhân viên tại một ngày. */
export async function compOffAvailability(
  db: Db,
  tenant: string,
  employeeId: string,
  asOf: string = today(),
): Promise<HrmCompOffAvailability> {
  const { policy } = await loadOvertimeCompPolicy(db, tenant, monthOf(asOf), employeeId);
  const summary = summarizeLedger(await loadLedgerRows(db, tenant, employeeId), asOf, compLotUseOf(policy));
  return {
    enabled: policy.fundEnabled,
    available: summary.available,
    reserved: summary.reserved,
    usageStepDays: policy.usageStepDays,
    nextExpiry: summary.nextExpiry,
    leaveTypeId: await compOffLeaveTypeId(db, tenant),
  };
}

/**
 * Giữ chỗ số ngày nghỉ bù cho đơn nghỉ mới gửi (chỉ khi quy tắc nghỉ bù đang bật; tắt thì bỏ qua), lấy từ lô gần hết hạn trước. Gọi trong giao dịch đã khóa nhân viên
 * (`lockEmployee`) để hai đơn đồng thời không dùng chung số dư. Gọi lại với cùng đơn không ghi thêm dòng.
 */
export async function reserveCompOff(
  db: Db,
  tenant: string,
  actor: string,
  input: { employeeId: string; requestId: string; days: number; usageDate: string; usageEndDate?: string },
): Promise<void> {
  const { policy } = await loadOvertimeCompPolicy(db, tenant, monthOf(input.usageDate), input.employeeId);
  // Khi quản lý quỹ nghỉ bù tắt: không giữ chỗ, không kiểm số dư; người duyệt tự quyết định.
  // Lưu ý: chỉ kiểm `fundEnabled` để dùng được quản lý quỹ + đơn Nghỉ bù mà chưa cần bật tính toán OT tự động (`enabled`).
  if (!policy.fundEnabled) return;
  const invalid = validateCompOffUsageDays(input.days, policy.usageStepDays);
  if (invalid) throw new BadRequestException(invalid);
  const rows = await loadLedgerRows(db, tenant, input.employeeId);
  const extra = compLotUseOf(policy);
  // Quỹ phải còn dùng được đến NGÀY NGHỈ CUỐI của đơn; đơn vắt qua hạn dùng thì không gửi được.
  const lastDate = input.usageEndDate && input.usageEndDate > input.usageDate ? input.usageEndDate : input.usageDate;
  const summary = summarizeLedger(rows, lastDate, extra);
  const allocation = allocateFromLots(summary.lots, input.days, lastDate, 'EXPIRY_FIRST', extra);
  if (!allocation) {
    if (lastDate !== input.usageDate) {
      const atStart = allocateFromLots(summarizeLedger(rows, input.usageDate, extra).lots, input.days, input.usageDate, 'EXPIRY_FIRST', extra);
      if (atStart) {
        const limit = latestUsableDate(rows, input.usageDate, extra);
        throw new BadRequestException(
          `Đơn nghỉ bù kéo dài đến ${viDate(lastDate)}, quá hạn dùng quỹ nghỉ bù${limit ? ` (dùng được đến hết ${viDate(limit)})` : ''}. Hãy tách thành đơn trong hạn và đơn sau hạn`,
        );
      }
    }
    throw new BadRequestException(
      `Quỹ nghỉ bù không đủ: còn ${fmt(summary.available)} ngày khả dụng (đang giữ chỗ ${fmt(summary.reserved)} ngày), đơn này ${fmt(input.days)} ngày`,
    );
  }
  for (const part of allocation)
    await db.query(
      `INSERT INTO hrm_schema.comp_off_ledger (tenant_id,employee_id,kind,days,occurred_on,lot_id,request_id,idempotency_key,created_by)
       VALUES ($1,$2,'RESERVE',$3,$4::date,$5,$6,$7,$8) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
      [tenant, input.employeeId, -part.days, today(), part.lotId, input.requestId, reserveKey(input.requestId, part.lotId), actor],
    );
  await syncCompOffYearlyBalance(db, tenant, input.employeeId, Number(today().slice(0, 4)));
}

/**
 * Cập nhật sổ quỹ theo kết quả của đơn nghỉ bù. Duyệt: giữ chỗ thành đã dùng (RELEASE và USAGE cùng giao dịch).
 * Từ chối, rút, hủy (kể cả hủy sau khi đã duyệt): hoàn phần đơn đang chiếm. Gọi lại không tạo giao dịch thứ hai.
 *
 * Đơn nghỉ bù tạo từ trước khi bật quản lý quỹ không có dòng giữ chỗ nào trong sổ. Khi duyệt các đơn này (có `usage`),
 * giữ chỗ bổ sung ngay lúc duyệt rồi mới chuyển thành đã dùng, để quỹ luôn bị trừ đúng số ngày đã duyệt; không đủ số dư
 * thì không duyệt được (cùng quy tắc với lúc gửi đơn). Quản lý quỹ đang tắt thì không làm gì.
 */
export async function settleCompOffRequest(
  db: Db,
  tenant: string,
  actor: string,
  input: {
    employeeId: string;
    requestId: string;
    target: 'APPROVED' | 'REJECTED' | 'CANCELLED';
    usage?: { days: number; usageDate: string; usageEndDate?: string };
  },
): Promise<void> {
  const load = () =>
    db.query(
      `SELECT kind,days,lot_id,expires_on,occurred_on,request_id FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1 AND request_id=$2 ORDER BY created_at,id`,
      [tenant, input.requestId],
    );
  let res = await load();
  if (input.target === 'APPROVED' && input.usage && res.rows.length === 0) {
    await reserveCompOff(db, tenant, actor, {
      employeeId: input.employeeId,
      requestId: input.requestId,
      days: input.usage.days,
      usageDate: input.usage.usageDate,
      usageEndDate: input.usage.usageEndDate,
    });
    res = await load();
  }
  const nets = requestLotNets(res.rows.map(rowToLedger), input.requestId);
  const insert = (kind: 'RELEASE' | 'USAGE', days: number, lotId: string, key: string) =>
    db.query(
      `INSERT INTO hrm_schema.comp_off_ledger (tenant_id,employee_id,kind,days,occurred_on,lot_id,request_id,idempotency_key,created_by)
       VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
      [tenant, input.employeeId, kind, days, today(), lotId, input.requestId, key, actor],
    );
  for (const net of nets) {
    if (net.held <= 0) continue;
    if (input.target === 'APPROVED') {
      if (net.used) continue;
      await insert('RELEASE', net.held, net.lotId, approveReleaseKey(input.requestId, net.lotId));
      await insert('USAGE', -net.held, net.lotId, usageKey(input.requestId, net.lotId));
    } else {
      await insert('RELEASE', net.held, net.lotId, refundKey(input.requestId, net.lotId, input.target));
    }
  }
  await syncCompOffYearlyBalance(db, tenant, input.employeeId, Number(today().slice(0, 4)));
}

/** Đồng bộ một dòng `hrm_schema.comp_off_balances` cho `(tenant, employeeId, year)` từ sổ `comp_off_ledger`. */
export async function syncCompOffYearlyBalance(
  db: Db,
  tenant: string,
  employeeId: string,
  year: number,
): Promise<void> {
  const ready = await db.query(
    `SELECT to_regclass('hrm_schema.comp_off_balances') IS NOT NULL AS ok`,
  );
  if (!ready.rows[0]?.ok) return;
  await db.query(
    `WITH req_nets AS (
       SELECT request_id, -sum(days) AS held, bool_or(kind = 'USAGE') AS is_used
       FROM hrm_schema.comp_off_ledger
       WHERE tenant_id = $1 AND employee_id = $2
         AND EXTRACT(YEAR FROM occurred_on)::int = $3
         AND request_id IS NOT NULL AND kind IN ('RESERVE', 'USAGE', 'RELEASE')
       GROUP BY request_id
     ),
     req_agg AS (
       SELECT COALESCE(sum(held) FILTER (WHERE is_used), 0) AS used,
              COALESCE(sum(held) FILTER (WHERE NOT is_used), 0) AS reserved
       FROM req_nets
     ),
     ledger_agg AS (
       SELECT COALESCE(sum(days) FILTER (WHERE kind = 'ACCRUAL'), 0) AS accrued,
              COALESCE(sum(days) FILTER (WHERE kind = 'ADJUST'), 0) AS adjusted,
              -COALESCE(sum(days) FILTER (WHERE kind = 'EXPIRE'), 0) AS expired
       FROM hrm_schema.comp_off_ledger
       WHERE tenant_id = $1 AND employee_id = $2
         AND COALESCE(NULLIF(split_part(period_month, '-', 1), '')::int, EXTRACT(YEAR FROM occurred_on)::int) = $3
     )
     INSERT INTO hrm_schema.comp_off_balances (
       tenant_id, employee_id, year, accrued, adjusted, used, reserved, expired, remaining
     )
     SELECT $1, $2, $3, l.accrued, l.adjusted, r.used, r.reserved, l.expired,
            l.accrued + l.adjusted - r.used - l.expired
     FROM ledger_agg l, req_agg r
     ON CONFLICT (tenant_id, employee_id, year) DO UPDATE SET
       accrued = EXCLUDED.accrued,
       adjusted = EXCLUDED.adjusted,
       used = EXCLUDED.used,
       reserved = EXCLUDED.reserved,
       expired = EXCLUDED.expired,
       remaining = hrm_schema.comp_off_balances.opening_balance + EXCLUDED.accrued + EXCLUDED.adjusted - EXCLUDED.used - EXCLUDED.expired,
       updated_at = now()`,
    [tenant, employeeId, year],
  );
}

/** Số dư của mọi nhân viên có phát sinh quỹ theo năm, kèm thông tin chuyển phép năm trước. */
export async function listCompOffBalances(
  db: Db,
  tenant: string,
  asOf: string = today(),
  year = Number(asOf.slice(0, 4)),
): Promise<HrmCompOffBalanceRow[]> {
  const byEmployee = await loadLedgerByEmployee(db, tenant);
  const yearlyMap = new Map<string, any>();
  const balancesReady = await db.query(
    `SELECT to_regclass('hrm_schema.comp_off_balances') IS NOT NULL AS ok`,
  );
  if (balancesReady.rows[0]?.ok) {
    const yearly = await db.query(
      `SELECT * FROM hrm_schema.comp_off_balances WHERE tenant_id = $1 AND year = $2`,
      [tenant, year],
    );
    for (const r of yearly.rows) {
      yearlyMap.set(r.employee_id as string, r);
    }
  }
  const ids = Array.from(new Set([...byEmployee.keys(), ...yearlyMap.keys()]));
  if (ids.length === 0) return [];

  const names = await db.query(
    `SELECT employee_id,employee_code,full_name FROM hrm_schema.employee_directory WHERE tenant_id=$1 AND employee_id=ANY($2::uuid[])`,
    [tenant, ids],
  );
  const nameOf = new Map(names.rows.map((r) => [r.employee_id as string, r]));
  const { policy: balancePolicy } = await loadOvertimeCompPolicy(db, tenant, monthOf(asOf));
  return ids
    .map((employeeId) => {
      const rows = byEmployee.get(employeeId) ?? [];
      const s = summarizeLedger(rows, asOf, compLotUseOf(balancePolicy));
      const b = yearlyMap.get(employeeId);
      const opening = Number(b?.opening_balance || 0);
      const carryRem = Number(b?.carryover_remaining || 0);
      const carryExp = b?.carryover_expiry_date ? isoDate(b.carryover_expiry_date) : null;
      return {
        employeeId,
        employeeCode: (nameOf.get(employeeId)?.employee_code as string | undefined) ?? null,
        employeeName: (nameOf.get(employeeId)?.full_name as string | undefined) ?? null,
        year,
        openingBalance: opening,
        accrued: s.accrued,
        used: s.used,
        reserved: s.reserved,
        expired: s.expired,
        adjusted: s.adjusted,
        available: s.available,
        carryoverRemaining: carryRem,
        carryoverExpiryDate: carryExp,
        nextExpiry: s.nextExpiry,
      };
    })
    .sort((a, b) => (a.employeeCode ?? '').localeCompare(b.employeeCode ?? '') || a.employeeId.localeCompare(b.employeeId));
}

function mapEntry(r: Record<string, any>): HrmCompOffLedgerEntry {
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
    createdBy: r.created_by ?? null,
    createdAt: new Date(r.created_at).toISOString(),
    actorLabel: (r.actor_label as string | null | undefined) ?? null,
    actorEmail: (r.actor_email as string | null | undefined) ?? null,
    source: (r.source as HrmCompOffLedgerSource | null | undefined) ?? null,
    batchId: r.batch_id ?? null,
    reversesId: r.reverses_id ?? null,
    reversedById: r.reversed_by_id ?? null,
  };
}

/** Chi tiết quỹ của một nhân viên: các lô và sổ giao dịch (mới nhất trước). */
export async function compOffDetail(
  db: Db,
  tenant: string,
  employeeId: string,
  asOf: string = today(),
): Promise<HrmCompOffBalanceDetail> {
  const { policy } = await loadOvertimeCompPolicy(db, tenant, monthOf(asOf), employeeId);
  const entries = await db.query(
    `SELECT l.*,
            CASE WHEN l.created_by IS NULL THEN NULL ELSE COALESCE(
              (SELECT ad.employee_code||' · '||ad.full_name FROM hrm_schema.employee_directory ad
                WHERE ad.tenant_id = l.tenant_id AND (ad.user_id = l.created_by OR ad.employee_id = l.created_by) LIMIT 1),
              (SELECT COALESCE(NULLIF(u.full_name,''), u.email) FROM core_schema.users u WHERE u.id = l.created_by),
              'Người dùng không còn tồn tại') END AS actor_label,
            (SELECT u.email FROM core_schema.users u
              WHERE u.id = l.created_by
                 OR u.id = (SELECT ad.user_id FROM hrm_schema.employee_directory ad
                             WHERE ad.tenant_id = l.tenant_id AND ad.employee_id = l.created_by LIMIT 1)
              LIMIT 1) AS actor_email,
            (SELECT r.id FROM hrm_schema.comp_off_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_id = l.id LIMIT 1) AS reversed_by_id
       FROM hrm_schema.comp_off_ledger l
      WHERE l.tenant_id=$1 AND l.employee_id=$2 ORDER BY l.created_at DESC,l.id DESC LIMIT 500`,
    [tenant, employeeId],
  );
  const summary = summarizeLedger(await loadLedgerRows(db, tenant, employeeId), asOf, compLotUseOf(policy));
  return {
    employeeId,
    available: summary.available,
    reserved: summary.reserved,
    usageStepDays: policy.usageStepDays,
    lots: summary.lots.map((l) => ({
      lotId: l.lotId,
      openedOn: l.openedOn,
      expiresOn: l.expiresOn,
      granted: l.granted,
      remaining: l.remaining,
    })),
    entries: entries.rows.map(mapEntry),
  };
}

/** Quỹ nghỉ bù và công thức tính đang bật hay tắt theo cấu hình có hiệu lực tại ngày `asOf`. */
export async function compOffStatus(db: Db, tenant: string, asOf: string = today()): Promise<HrmCompOffStatus> {
  const { policy } = await loadOvertimeCompPolicy(db, tenant, monthOf(asOf));
  return { fundEnabled: policy.fundEnabled, formulaEnabled: policy.enabled, autoAccrue: policy.autoAccrue };
}

/**
 * Lịch sử điều chỉnh quỹ nghỉ bù của mọi nhân viên (bấm tay, import Excel, dòng đảo và các lần cộng quỹ từ chốt công
 * tháng), mới nhất trước.
 * Cùng dạng với sổ từng nhân viên, thêm họ tên, mã và phòng ban.
 */
export async function compOffAdjustmentHistory(db: Db, tenant: string): Promise<HrmCompOffAdjustmentRow[]> {
  const res = await db.query(
    `SELECT l.*, e.full_name AS employee_name, e.employee_code, e.department_name AS department,
            CASE WHEN l.created_by IS NULL THEN NULL ELSE COALESCE(
              (SELECT ad.employee_code||' · '||ad.full_name FROM hrm_schema.employee_directory ad
                WHERE ad.tenant_id = l.tenant_id AND (ad.user_id = l.created_by OR ad.employee_id = l.created_by) LIMIT 1),
              (SELECT COALESCE(NULLIF(u.full_name,''), u.email) FROM core_schema.users u WHERE u.id = l.created_by),
              'Người dùng không còn tồn tại') END AS actor_label,
            (SELECT u.email FROM core_schema.users u
              WHERE u.id = l.created_by
                 OR u.id = (SELECT ad.user_id FROM hrm_schema.employee_directory ad
                             WHERE ad.tenant_id = l.tenant_id AND ad.employee_id = l.created_by LIMIT 1)
              LIMIT 1) AS actor_email,
            (SELECT r.id FROM hrm_schema.comp_off_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_id = l.id LIMIT 1) AS reversed_by_id
       FROM hrm_schema.comp_off_ledger l
       JOIN hrm_schema.employee_directory e ON e.employee_id = l.employee_id AND e.tenant_id = l.tenant_id
      WHERE l.tenant_id=$1 AND (l.kind='ADJUST' OR (l.kind='ACCRUAL' AND l.period_month IS NOT NULL))
      ORDER BY l.created_at DESC, l.id DESC LIMIT 2000`,
    [tenant],
  );
  return res.rows.map((r) => ({
    ...mapEntry(r),
    employeeId: r.employee_id as string,
    employeeName: (r.employee_name as string) ?? '',
    employeeCode: (r.employee_code as string) ?? '',
    department: (r.department as string | null) ?? null,
  }));
}

/** Kỳ công đã chốt của tháng cùng ảnh chụp chính sách; null khi chưa chốt. */
async function lockedSnapshot(db: Db, tenant: string, month: string) {
  const period = await db.query(
    `SELECT id,status,policy_snapshot FROM hrm_schema.timesheet_periods WHERE tenant_id=$1 AND period_code=$2`,
    [tenant, month],
  );
  const row = period.rows[0];
  if (!row || row.status !== 'LOCKED') return { locked: false, snapshot: null };
  return { locked: true, snapshot: readOvertimeCompSnapshot(row.policy_snapshot) };
}

/**
 * Xem trước chuyển đổi giờ dư thành nghỉ bù của một tháng. Tháng đã chốt đọc ảnh chụp lúc chốt; tháng chưa chốt tính trực
 * tiếp theo chính sách hiện tại (chỉ để xem, chưa chuyển đổi được).
 */
export async function previewCompOffConversion(db: Db, tenant: string, month: string): Promise<HrmCompOffConversionPreview> {
  const { locked, snapshot } = await lockedSnapshot(db, tenant, month);
  const live = await loadOvertimeCompPolicy(db, tenant, month);
  const policy = snapshot?.policy ?? live.policy;
  const figures: EmployeeOvertimeFigures[] = snapshot
    ? Object.values(snapshot.employees)
    : policy.enabled
      ? await overtimeMonthFigures(db, tenant, month, policy)
      : [];
  const named = await withEmployeeNames(db, tenant, month, figures);
  const ledger = await loadLedgerByEmployee(db, tenant);
  // Số ngày còn hiệu lực của tháng = ACCRUAL trừ các dòng đảo (mở lại kỳ công); đã đảo hết thì được chuyển đổi lại.
  const keys = await db.query(
    `SELECT a.employee_id, sum(a.days + COALESCE((SELECT sum(r.days) FROM hrm_schema.comp_off_ledger r WHERE r.tenant_id=a.tenant_id AND r.reverses_id=a.id),0)) AS days
       FROM hrm_schema.comp_off_ledger a WHERE a.tenant_id=$1 AND a.kind='ACCRUAL' AND a.period_month=$2 GROUP BY a.employee_id`,
    [tenant, month],
  );
  const converted = new Map(keys.rows.filter((r) => Number(r.days) > 0).map((r) => [r.employee_id as string, Number(r.days)]));
  const accrualOn = accrualDate(month, policy.accrualMonthOffset);
  const expiresOn = expiryDate(accrualOn, policy.expiryMonths);
  const rows: HrmCompOffConversionRow[] = named.map((f) => {
    const done = converted.get(f.employeeId);
    const owned = (() => {
      const s = summarizeLedger(ledger.get(f.employeeId) ?? [], accrualOn);
      return roundLedgerDays(s.available + s.reserved);
    })();
    const room = policy.accumulationCapDays === null ? null : Math.max(0, roundLedgerDays(policy.accumulationCapDays - owned));
    let status: HrmCompOffConversionRow['status'] = 'READY';
    let note: string | null = null;
    if (done !== undefined) status = 'CONVERTED';
    else if (!(f.compDays > 0)) status = 'NOTHING';
    else if (room !== null && room <= 0) {
      status = 'CAP_REACHED';
      note = `Đã đạt trần tích lũy ${fmt(policy.accumulationCapDays as number)} ngày`;
    } else if (room !== null && room < f.compDays) note = `Chỉ chuyển được tối đa ${fmt(room)} ngày do trần tích lũy`;
    return { ...f, status, convertedDays: done ?? null, accrualOn, expiresOn, note };
  });
  return { month, locked, enabled: policy.enabled, rows };
}

/**
 * Xác nhận chuyển đổi: ghi một lô ACCRUAL cho mỗi nhân viên được chọn. Chỉ làm khi tháng đã chốt công và quy tắc đang bật.
 * HR chỉnh số ngày khác đề xuất thì phải có lý do. Một nhân viên chỉ chuyển đổi một lần cho mỗi tháng.
 */
export async function confirmCompOffConversion(
  db: PoolClient,
  tenant: string,
  actor: string,
  body: ConfirmHrmCompOffConversionRequest,
): Promise<HrmCompOffConversionResult> {
  const { locked, snapshot } = await lockedSnapshot(db, tenant, body.month);
  if (!locked)
    throw new ConflictException(`Tháng ${body.month.slice(5)}/${body.month.slice(0, 4)} chưa chốt công nên chưa chuyển đổi được`);
  if (!snapshot?.policy.enabled)
    throw new BadRequestException('Tháng này chốt công khi chưa bật quy tắc làm thêm và nghỉ bù; không có giờ dư để chuyển đổi');
  return writeCompOffAccruals(db, tenant, actor, body.month, snapshot.policy, snapshot.employees, body.rows);
}

type AccrualPolicy = NonNullable<ReturnType<typeof readOvertimeCompSnapshot>>['policy'];

/** Ghi lô ACCRUAL cho các dòng chọn từ số liệu tháng (ảnh chụp lúc chốt hoặc tính trực tiếp). Mỗi nhân viên chỉ một lô cho mỗi tháng. */
export async function writeCompOffAccruals(
  db: PoolClient,
  tenant: string,
  actor: string,
  month: string,
  policy: AccrualPolicy,
  employees: Record<string, EmployeeOvertimeFigures>,
  rows: readonly { employeeId: string; days?: number; reason?: string }[],
): Promise<HrmCompOffConversionResult> {
  const body = { month, rows };
  const snapshot = { policy, employees };
  const accrualOn = accrualDate(body.month, policy.accrualMonthOffset);
  const expiresOn = expiryDate(accrualOn, policy.expiryMonths);
  const result: { created: number; skipped: { employeeId: string; reason: string }[] } = { created: 0, skipped: [] };
  for (const row of body.rows) {
    const figures = snapshot.employees[row.employeeId];
    const skip = (reason: string) => result.skipped.push({ employeeId: row.employeeId, reason });
    // HR được nhập số ngày cho cả người không có giờ dư (khi đó phải có `days` > 0).
    if (!figures || (!(figures.compDays > 0) && !(Number(row.days) > 0))) {
      skip('Không có giờ làm thêm vượt trần trong tháng');
      continue;
    }
    await lockEmployee(db, tenant, row.employeeId);
    let days = row.days === undefined ? roundLedgerDays(figures.compDays) : roundLedgerDays(Number(row.days));
    if (!Number.isFinite(days) || days <= 0) {
      skip('Số ngày phải lớn hơn 0');
      continue;
    }
    if (policy.accumulationCapDays !== null) {
      const s = summarizeLedger(await loadLedgerRows(db, tenant, row.employeeId), accrualOn);
      const room = Math.max(0, roundLedgerDays(policy.accumulationCapDays - (s.available + s.reserved)));
      days = Math.min(days, room);
      if (days <= 0) {
        skip(`Đã đạt trần tích lũy ${fmt(policy.accumulationCapDays)} ngày`);
        continue;
      }
    }
    // Tháng đã cộng rồi mà chưa đảo thì bỏ qua; đã đảo (mở lại kỳ công) thì cộng lại bằng khóa có số lần.
    const prior = await db.query(
      `SELECT a.id, a.days + COALESCE((SELECT sum(r.days) FROM hrm_schema.comp_off_ledger r WHERE r.tenant_id=a.tenant_id AND r.reverses_id=a.id),0) AS net
         FROM hrm_schema.comp_off_ledger a WHERE a.tenant_id=$1 AND a.employee_id=$2 AND a.kind='ACCRUAL' AND a.period_month=$3`,
      [tenant, row.employeeId, body.month],
    );
    if (prior.rows.some((p) => Number(p.net) > 0)) {
      skip('Đã chuyển đổi cho tháng này');
      continue;
    }
    const baseKey = accrualKey(row.employeeId, body.month);
    const idempotencyKey = prior.rowCount ? `${baseKey}:r${prior.rowCount}` : baseKey;
    const id = randomUUID();
    const inserted = await db.query(
      `INSERT INTO hrm_schema.comp_off_ledger
         (id,tenant_id,employee_id,kind,days,occurred_on,lot_id,expires_on,period_month,source_hours,cap_hours,excess_hours,factor,day_basis_hours,policy_snapshot,reason,idempotency_key,created_by)
       VALUES ($1,$2,$3,'ACCRUAL',$4,$5::date,$1,$6::date,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16)
       ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING id`,
      [
        id,
        tenant,
        row.employeeId,
        days,
        accrualOn,
        expiresOn,
        body.month,
        figures.actualOtHours,
        policy.monthlyCapHours,
        figures.excessOtHours,
        policy.compFactor,
        policy.dayBasisHours ?? policy.normalHoursPerDay,
        JSON.stringify(policy),
        String(row.reason ?? '').trim() || `Cộng quỹ bù tháng ${body.month.slice(5)}/${body.month.slice(0, 4)}`,
        idempotencyKey,
        actor,
      ],
    );
    if (!inserted.rows[0]) {
      skip('Đã chuyển đổi cho tháng này');
      continue;
    }
    result.created++;
    await syncCompOffYearlyBalance(db, tenant, row.employeeId, Number(accrualOn.slice(0, 4)));
    await lifecycleAudit(db, tenant, actor, 'COMP_OFF_ACCRUED', row.employeeId, {
      month: body.month,
      days,
      proposed: figures.compDays,
      excessHours: figures.excessOtHours,
    });
  }
  return { month: body.month, ...result };
}


/**
 * Cộng quỹ nghỉ bù tự động cho một tháng đã kết thúc: dùng ảnh chụp lúc chốt công nếu có, chưa chốt thì tính trực tiếp
 * theo chính sách của tháng. Chỉ chạy khi bật công thức tự động; chạy lại không cộng trùng (mỗi nhân viên một lô mỗi tháng).
 * Gọi khi chốt công, từ tác vụ nền cuối tháng hoặc từ HR. Với lời gọi tự động (`opts.requireAutoSetting`), chỉ chạy khi
 * chính sách bật `autoAccrue`; mặc định tắt để HR xem trước và xác nhận (`confirmCompOffConversion`).
 */
export async function autoAccrueCompOff(
  db: PoolClient,
  tenant: string,
  actor: string | null,
  month: string,
  asOf: string = today(),
  opts: { requireAutoSetting?: boolean } = {},
): Promise<HrmCompOffConversionResult & { skippedReason?: string }> {
  const empty = { month, created: 0, skipped: [] as { employeeId: string; reason: string }[] };
  if (!(await overtimeSchemaReady(db))) return { ...empty, skippedReason: 'SCHEMA_NOT_READY' };
  const { snapshot } = await lockedSnapshot(db, tenant, month);
  let policy: AccrualPolicy;
  let employees: Record<string, EmployeeOvertimeFigures>;
  if (snapshot) {
    policy = snapshot.policy;
    employees = snapshot.employees;
  } else {
    if (month >= monthOf(asOf)) return { ...empty, skippedReason: 'MONTH_NOT_ENDED' };
    const live = await loadOvertimeCompPolicy(db, tenant, month);
    policy = live.policy;
    if (!policy.enabled) return { ...empty, skippedReason: 'DISABLED' };
    await ensureBlocksForMonth(db, tenant, month, actor);
    employees = Object.fromEntries((await overtimeMonthFigures(db, tenant, month, policy)).map((f) => [f.employeeId, f]));
  }
  if (!policy.enabled) return { ...empty, skippedReason: 'DISABLED' };
  if (opts.requireAutoSetting && !policy.autoAccrue) return { ...empty, skippedReason: 'MANUAL_CONFIRM' };
  const rows = Object.values(employees)
    .filter((f) => f.compDays > 0)
    .map((f) => ({ employeeId: f.employeeId }));
  if (!rows.length) return empty;
  return writeCompOffAccruals(db, tenant, actor as string, month, policy, employees, rows);
}

/**
 * Điều chỉnh tay (có lý do): dương mở một lô mới, âm trừ vào các lô gần hết hạn trước. Không để quỹ âm.
 */
export async function adjustCompOff(
  db: PoolClient,
  tenant: string,
  actor: string,
  body: AdjustHrmCompOffRequest,
  /** Nguồn ghi vào sổ để xem lại lịch sử; import Excel kèm mã lô chung cho cả lần import. */
  opts: { source?: HrmCompOffLedgerSource; batchId?: string | null } = {},
): Promise<{ available: number }> {
  const source = opts.source ?? 'MANUAL';
  const batchId = opts.batchId ?? null;
  const reason = String(body.reason ?? '').trim();
  if (!reason) throw new BadRequestException('Cần nhập lý do điều chỉnh quỹ nghỉ bù');
  const days = roundLedgerDays(Number(body.days));
  if (!Number.isFinite(days) || days === 0 || Math.abs(days) > 365)
    throw new BadRequestException('Số ngày điều chỉnh phải khác 0 và không quá 365 ngày');
  await lockEmployee(db, tenant, body.employeeId);
  const date = today();
  const rows = await loadLedgerRows(db, tenant, body.employeeId);
  const summary = summarizeLedger(rows, date);
  if (days > 0) {
    const { policy } = await loadOvertimeCompPolicy(db, tenant, monthOf(date), body.employeeId);
    const id = randomUUID();
    const expires = body.expiresOn === undefined ? expiryDate(date, policy.expiryMonths) : body.expiresOn;
    await db.query(
      `INSERT INTO hrm_schema.comp_off_ledger (id,tenant_id,employee_id,kind,days,occurred_on,lot_id,expires_on,reason,idempotency_key,created_by,source,batch_id)
       VALUES ($1,$2,$3,'ADJUST',$4,$5::date,$1,$6::date,$7,$8,$9,$10,$11)`,
      [id, tenant, body.employeeId, days, date, expires, reason, `adjust:${id}`, actor, source, batchId],
    );
  } else {
    const allocation = allocateFromLots(summary.lots, -days, date);
    if (!allocation)
      throw new BadRequestException(`Không đủ số dư để trừ ${fmt(-days)} ngày: còn ${fmt(summary.available)} ngày khả dụng`);
    for (const part of allocation) {
      const id = randomUUID();
      await db.query(
        `INSERT INTO hrm_schema.comp_off_ledger (id,tenant_id,employee_id,kind,days,occurred_on,lot_id,reason,idempotency_key,created_by,source,batch_id)
         VALUES ($1,$2,$3,'ADJUST',$4,$5::date,$6,$7,$8,$9,$10,$11)`,
        [id, tenant, body.employeeId, -part.days, date, part.lotId, reason, `adjust:${id}`, actor, source, batchId],
      );
    }
  }
  await syncCompOffYearlyBalance(db, tenant, body.employeeId, Number(date.slice(0, 4)));
  await lifecycleAudit(db, tenant, actor, 'COMP_OFF_ADJUSTED', body.employeeId, { days, reason, source, batchId });
  const after = summarizeLedger(await loadLedgerRows(db, tenant, body.employeeId), date);
  return { available: after.available };
}

/**
 * Import điều chỉnh quỹ nghỉ bù hàng loạt từ danh sách (Excel).
 * Dùng SAVEPOINT cho từng dòng để dòng lỗi (sai mã NV, không đủ số dư trừ) không làm hỏng cả lô.
 */
export async function importCompOffAdjustments(
  db: PoolClient,
  tenant: string,
  actor: string,
  body: ImportHrmCompOffRequest,
): Promise<ImportHrmCompOffResult> {
  const inputRows = Array.isArray(body?.rows) ? body.rows : [];
  if (inputRows.length === 0) {
    throw new BadRequestException('Danh sách import quỹ nghỉ bù không được để trống');
  }
  if (inputRows.length > 1000) {
    throw new BadRequestException('Mỗi lần import tối đa 1.000 dòng');
  }

  const empRes = await db.query<{ id: string; employee_code: string | null }>(
    `SELECT employee_id AS id, employee_code FROM hrm_schema.employee_directory WHERE tenant_id = $1`,
    [tenant],
  );
  const byCode = new Map<string, string>();
  for (const row of empRes.rows) {
    const code = (row.employee_code ?? '').trim().toUpperCase();
    if (code) byCode.set(code, row.id);
  }

  let applied = 0;
  const batchId = randomUUID();
  const skipped: Array<{ rowIndex: number; employeeCode: string; reason: string }> = [];

  for (let i = 0; i < inputRows.length; i += 1) {
    const item = inputRows[i];
    const rowIndex = i + 1;
    const rawCode = String(item?.employeeCode ?? '').trim();
    const employeeId = byCode.get(rawCode.toUpperCase());
    if (!employeeId) {
      skipped.push({ rowIndex, employeeCode: rawCode, reason: 'Không tìm thấy mã nhân viên' });
      continue;
    }
    const reason = String(item?.reason ?? '').trim();
    if (!reason) {
      skipped.push({ rowIndex, employeeCode: rawCode, reason: 'Thiếu lý do điều chỉnh' });
      continue;
    }
    const days = Number(item?.days);
    if (!Number.isFinite(days) || days === 0 || Math.abs(days) > 365) {
      skipped.push({ rowIndex, employeeCode: rawCode, reason: 'Số ngày phải khác 0 và không quá 365' });
      continue;
    }
    const expiresOn =
      item?.expiresOn === undefined
        ? undefined
        : item.expiresOn === null || String(item.expiresOn).trim() === ''
          ? null
          : String(item.expiresOn).trim();
    if (expiresOn !== undefined && expiresOn !== null && !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) {
      skipped.push({ rowIndex, employeeCode: rawCode, reason: 'Hạn sử dụng phải dạng YYYY-MM-DD' });
      continue;
    }

    await db.query('SAVEPOINT sp_comp_off_import');
    try {
      await adjustCompOff(db, tenant, actor, { employeeId, days, reason, expiresOn }, { source: 'IMPORT', batchId });
      await db.query('RELEASE SAVEPOINT sp_comp_off_import');
      applied += 1;
    } catch (error) {
      await db.query('ROLLBACK TO SAVEPOINT sp_comp_off_import');
      await db.query('RELEASE SAVEPOINT sp_comp_off_import');
      skipped.push({
        rowIndex,
        employeeCode: rawCode,
        reason: error instanceof Error ? error.message : 'Lỗi điều chỉnh quỹ',
      });
    }
  }

  // Một dòng nhật ký cho cả lần import: ai nhập, tệp nào, bao nhiêu dòng thành công và bị bỏ qua.
  await lifecycleAudit(db, tenant, actor, 'COMP_OFF_IMPORTED', batchId, {
    fileName: String(body?.fileName ?? '').slice(0, 200) || null,
    total: inputRows.length,
    applied,
    skipped: skipped.length,
  });
  return { batchId, applied, skipped };
}

/**
 * Đảo một dòng điều chỉnh thủ công (kể cả dòng import) bằng dòng đối ứng; dòng gốc được giữ nguyên.
 * Điều chỉnh dương: trừ lại đúng lô đã mở, chỉ làm được khi lô còn nguyên số ngày (chưa dùng, giữ chỗ hay hết hạn).
 * Điều chỉnh âm: mở lô mới cùng hạn dùng với lô đã bị trừ, không đảo được khi lô đó đã hết hạn.
 * Đảo hai lần cùng một dòng trả về kết quả của lần đầu.
 */
export async function reverseCompOffAdjustment(
  db: PoolClient,
  tenant: string,
  actor: string,
  entryId: string,
  rawReason: string,
): Promise<{ available: number; reversalId: string }> {
  const reason = String(rawReason ?? '').trim();
  if (!reason) throw new BadRequestException('Cần nhập lý do đảo điều chỉnh');
  const found = await db.query(`SELECT * FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1 AND id=$2`, [tenant, entryId]);
  const entry = found.rows[0];
  if (!entry) throw new NotFoundException('Không tìm thấy giao dịch quỹ nghỉ bù');
  if (entry.kind !== 'ADJUST' || entry.reverses_id)
    throw new BadRequestException(
      'Chỉ đảo được dòng điều chỉnh thủ công; giao dịch từ đơn nghỉ bù hay chuyển đổi tháng phải xử lý ở nguồn gốc.',
    );
  const employeeId = entry.employee_id as string;
  await lockEmployee(db, tenant, employeeId);
  const key = `reverse-adjust:${entryId}`;
  const prior = await db.query(`SELECT id FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1 AND idempotency_key=$2`, [tenant, key]);
  const date = today();
  const summary = summarizeLedger(await loadLedgerRows(db, tenant, employeeId), date);
  if (prior.rows[0]) return { available: summary.available, reversalId: prior.rows[0].id as string };
  const lot = summary.lots.find((l) => l.lotId === entry.lot_id);
  const delta = -Number(entry.days);
  const reversalId = randomUUID();
  if (delta < 0) {
    if (!lot || lot.remaining < -delta - 0.0001)
      throw new ConflictException('Lô này đã được dùng, giữ chỗ hoặc hết hạn một phần nên không đảo được điều chỉnh');
    await db.query(
      `INSERT INTO hrm_schema.comp_off_ledger (id,tenant_id,employee_id,kind,days,occurred_on,lot_id,reason,idempotency_key,created_by,source,reverses_id)
       VALUES ($1,$2,$3,'ADJUST',$4,$5::date,$6,$7,$8,$9,'MANUAL',$10)`,
      [reversalId, tenant, employeeId, delta, date, entry.lot_id, reason, key, actor, entryId],
    );
  } else {
    const expiresOn = lot?.expiresOn ?? null;
    if (expiresOn !== null && expiresOn < date) throw new ConflictException('Lô bị trừ đã hết hạn nên không đảo được điều chỉnh');
    await db.query(
      `INSERT INTO hrm_schema.comp_off_ledger (id,tenant_id,employee_id,kind,days,occurred_on,lot_id,expires_on,reason,idempotency_key,created_by,source,reverses_id)
       VALUES ($1,$2,$3,'ADJUST',$4,$5::date,$1,$6::date,$7,$8,$9,'MANUAL',$10)`,
      [reversalId, tenant, employeeId, delta, date, expiresOn, reason, key, actor, entryId],
    );
  }
  await syncCompOffYearlyBalance(db, tenant, employeeId, Number(date.slice(0, 4)));
  await lifecycleAudit(db, tenant, actor, 'COMP_OFF_ADJUST_REVERSED', entryId, {
    reason,
    reversalId,
    days: Number(entry.days),
    employeeId,
  });
  const after = summarizeLedger(await loadLedgerRows(db, tenant, employeeId), date);
  return { available: after.available, reversalId };
}

/**
 * Hết hạn lô: với mỗi lô quá hạn còn số dư dương, ghi một dòng EXPIRE trừ phần còn lại. Chạy lại cùng ngày không ghi thêm.
 * Trả số lô đã hết hạn. Chưa gắn lịch chạy tự động: gọi qua API của HR hoặc tác vụ nền.
 */
export async function expireCompOffLots(db: PoolClient, tenant: string, actor: string | null, asOf: string = today()): Promise<number> {
  const ready = await db.query(
    `SELECT to_regclass('hrm_schema.comp_off_ledger') IS NOT NULL AS ok`,
  );
  if (!ready.rows[0]?.ok) return 0;

  // Lô chỉ hết hạn thật sau thời gian cho dùng thêm. Lũy kế tắt: lô không hạn hết hạn cuối năm cộng quỹ.
  const { policy } = await loadOvertimeCompPolicy(db, tenant, asOf.slice(0, 7));
  const use = compLotUseOf(policy);
  const due = await db.query(
    `SELECT employee_id,lot_id,remaining FROM (
       SELECT employee_id,lot_id,sum(days)::numeric AS remaining,
              COALESCE(max(expires_on),
                CASE WHEN $4::boolean THEN make_date(extract(year FROM min(occurred_on) FILTER (WHERE kind='ACCRUAL' OR (kind='ADJUST' AND days>0)))::int,12,31) END) AS base
         FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1
        GROUP BY employee_id,lot_id) s
      WHERE remaining>0 AND base IS NOT NULL
        AND (CASE WHEN $3::int > 0
                  THEN (date_trunc('month', base) + (($3::int + 1) * interval '1 month') - interval '1 day')::date
                  ELSE base END) < $2::date`,
    [tenant, asOf, use.extraMonths, use.yearOnly],
  );
  let expired = 0;
  for (const lot of due.rows) {
    await lockEmployee(db, tenant, lot.employee_id);
    const inserted = await db.query(
      `INSERT INTO hrm_schema.comp_off_ledger (tenant_id,employee_id,kind,days,occurred_on,lot_id,reason,idempotency_key,created_by)
       SELECT $1::uuid,$2::uuid,'EXPIRE',-sum(days),$4::date,$3::uuid,'Hết hạn dùng',$5::text,$6::uuid FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1 AND lot_id=$3 HAVING sum(days)>0
       ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING id`,
      [tenant, lot.employee_id, lot.lot_id, asOf, `${expireKey(lot.lot_id)}:${asOf}`, actor],
    );
    if (inserted.rows[0]) {
      expired++;
      await syncCompOffYearlyBalance(db, tenant, lot.employee_id, Number(asOf.slice(0, 4)));
    }
  }

  const balancesReady = await db.query(
    `SELECT to_regclass('hrm_schema.comp_off_balances') IS NOT NULL AS ok`,
  );
  if (balancesReady.rows[0]?.ok) {
    await db.query(
      `UPDATE hrm_schema.comp_off_balances
          SET expired = expired + carryover_remaining,
              remaining = remaining - carryover_remaining,
              carryover_remaining = 0,
              updated_at = now()
        WHERE tenant_id = $1 AND carryover_expiry_date IS NOT NULL
          AND carryover_expiry_date < $2::date AND carryover_remaining > 0`,
      [tenant, asOf],
    );
  }
  return expired;
}

/**
 * Kế hoạch đảo quỹ đã cộng của một tháng (khi mở lại kỳ công đã chốt). Mỗi lô cộng của tháng chỉ đảo phần còn lại của lô, nên
 * nhân viên đã dùng hết quỹ thì không bao giờ bị trừ âm: phần đã dùng hoặc hết hạn được giữ nguyên (`kept`). Đơn nghỉ bù chờ
 * duyệt đang giữ chỗ trong lô (`held`) thì chặn: phải duyệt hoặc rút đơn trước để số giữ chỗ không quay lại một lô đã đảo.
 */
export async function planMonthAccrualReversal(db: Db, tenant: string, month: string): Promise<HrmCompOffReversalPreview> {
  const accruals = await db.query(
    `SELECT a.id, a.employee_id, a.days + COALESCE((SELECT sum(r.days) FROM hrm_schema.comp_off_ledger r WHERE r.tenant_id=a.tenant_id AND r.reverses_id=a.id),0) AS net,
            e.full_name, e.employee_code
       FROM hrm_schema.comp_off_ledger a
       LEFT JOIN hrm_schema.employee_directory e ON e.employee_id = a.employee_id AND e.tenant_id = a.tenant_id
      WHERE a.tenant_id=$1 AND a.kind='ACCRUAL' AND a.period_month=$2
      ORDER BY e.full_name`,
    [tenant, month],
  );
  const rows: HrmCompOffReversalRow[] = [];
  for (const a of accruals.rows) {
    const net = roundLedgerDays(Number(a.net));
    if (!(net > 0)) continue; // đã đảo hết
    const ledger = await loadLedgerRows(db, tenant, a.employee_id as string);
    const lot = lotBalances(ledger).find((l) => l.lotId === a.id);
    const remaining = Math.max(0, lot?.remaining ?? 0);
    const reversible = roundLedgerDays(Math.min(net, remaining));
    const requestIds = new Set(ledger.filter((r) => r.lotId === a.id && r.requestId && r.kind === 'RESERVE').map((r) => r.requestId as string));
    let held = 0;
    for (const requestId of requestIds) {
      const lotNet = requestLotNets(ledger, requestId).find((n) => n.lotId === a.id);
      if (lotNet && !lotNet.used && lotNet.held > 0) held = roundLedgerDays(held + lotNet.held);
    }
    rows.push({
      employeeId: a.employee_id as string,
      employeeName: (a.full_name as string | null) ?? null,
      employeeCode: (a.employee_code as string | null) ?? null,
      granted: net,
      reversible,
      kept: roundLedgerDays(net - reversible),
      held,
    });
  }
  return {
    month,
    rows,
    totalReversible: roundLedgerDays(rows.reduce((n, r) => n + r.reversible, 0)),
    totalKept: roundLedgerDays(rows.reduce((n, r) => n + r.kept, 0)),
    blocked: rows.some((r) => r.held > 0),
  };
}

/**
 * Đảo quỹ đã cộng của tháng khi mở lại kỳ công: mỗi lô thêm một dòng ADJUST âm (liên kết `reverses_id`) bằng phần còn lại của lô.
 * Sổ chỉ thêm dòng nên lịch sử còn nguyên. Còn đơn nghỉ bù đang giữ chỗ thì từ chối (409). Chốt công lại sẽ cộng theo số mới.
 */
export async function reverseMonthAccruals(
  db: PoolClient,
  tenant: string,
  actor: string,
  month: string,
  reason: string,
): Promise<HrmCompOffReversalPreview> {
  const plan = await planMonthAccrualReversal(db, tenant, month);
  if (plan.blocked) {
    const names = plan.rows.filter((r) => r.held > 0).map((r) => `${r.employeeName ?? r.employeeId} (${fmt(r.held)} ngày)`);
    throw new ConflictException(
      `Chưa mở lại được: còn đơn nghỉ bù chờ duyệt đang giữ chỗ trong quỹ tháng này của ${names.join(', ')}. Duyệt hoặc rút các đơn đó trước.`,
    );
  }
  const date = today();
  for (const row of plan.rows) {
    if (!(row.reversible > 0)) continue;
    await lockEmployee(db, tenant, row.employeeId);
    const accrual = (
      await db.query(
        `SELECT id FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1 AND employee_id=$2 AND kind='ACCRUAL' AND period_month=$3
           AND days + COALESCE((SELECT sum(r.days) FROM hrm_schema.comp_off_ledger r WHERE r.tenant_id=comp_off_ledger.tenant_id AND r.reverses_id=comp_off_ledger.id),0) > 0
         ORDER BY created_at DESC LIMIT 1`,
        [tenant, row.employeeId, month],
      )
    ).rows[0];
    if (!accrual) continue;
    const prior = await db.query(`SELECT count(*)::int AS n FROM hrm_schema.comp_off_ledger WHERE tenant_id=$1 AND reverses_id=$2`, [tenant, accrual.id]);
    await db.query(
      `INSERT INTO hrm_schema.comp_off_ledger (id,tenant_id,employee_id,kind,days,occurred_on,lot_id,reason,idempotency_key,created_by,source,reverses_id)
       VALUES ($1,$2,$3,'ADJUST',$4,$5::date,$6,$7,$8,$9,'MANUAL',$6)`,
      [randomUUID(), tenant, row.employeeId, -row.reversible, date, accrual.id, reason, `reverse-accrual:${accrual.id}:${prior.rows[0].n}`, actor],
    );
    await lifecycleAudit(db, tenant, actor, 'COMP_OFF_ACCRUAL_REVERSED', accrual.id as string, {
      month,
      employeeId: row.employeeId,
      reversed: row.reversible,
      kept: row.kept,
      reason,
    });
  }
  return plan;
}
