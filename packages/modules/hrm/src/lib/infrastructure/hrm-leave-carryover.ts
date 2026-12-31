import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { isoDate, lockEmployee } from './hrm-time.js';
import { requireDate } from './hrm-validation.js';
import { applyLeaveDelta, ensureLeaveBalance } from './hrm-leave-balance.js';
import { loadOvertimeCompPolicy } from './hrm-overtime-blocks.js';
import { expireCompOffLots, syncCompOffYearlyBalance } from './hrm-comp-off.js';

export async function reserveCarryover(
  db: PoolClient,
  tenant: string,
  employee: string,
  type: string,
  requestId: string,
  days: { date: string; quantity: number }[],
  year: number,
) {
  const carries = await db.query(
    `SELECT * FROM hrm_schema.leave_carryovers WHERE tenant_id=$1 AND employee_id=$2 AND leave_type_id=$3 AND target_year=$4 ORDER BY expires_on FOR UPDATE`,
    [tenant, employee, type, year],
  );
  const allAvailable = carries.rows.reduce(
    (n, c) =>
      n +
      Number(c.amount) -
      Number(c.used) -
      Number(c.reserved) -
      Number(c.expired),
    0,
  );
  let allocated = 0;
  for (const day of days.filter((d) => Number(d.date.slice(0, 4)) === year)) {
    let need = day.quantity;
    for (const carry of carries.rows) {
      if (isoDate(carry.expires_on) < day.date) continue;
      const available =
          Number(carry.amount) -
          Number(carry.used) -
          Number(carry.reserved) -
          Number(carry.expired),
        take = Math.min(need, available);
      if (take <= 0) continue;
      await db.query(
        `UPDATE hrm_schema.leave_carryovers SET reserved=reserved+$2 WHERE id=$1`,
        [carry.id, take],
      );
      await db.query(
        `INSERT INTO hrm_schema.leave_carryover_usage (request_id,carryover_id,amount,state) VALUES ($1,$2,$3,'RESERVED') ON CONFLICT (request_id,carryover_id) DO UPDATE SET amount=CASE WHEN hrm_schema.leave_carryover_usage.state='REVERSED' THEN EXCLUDED.amount ELSE hrm_schema.leave_carryover_usage.amount+EXCLUDED.amount END,state='RESERVED'`,
        [requestId, carry.id, take],
      );
      carry.reserved = Number(carry.reserved) + take;
      need -= take;
      allocated += take;
    }
  }
  return { allAvailable, allocated };
}
export async function transitionCarryover(
  db: PoolClient,
  tenant: string,
  actor: string,
  requestId: string,
  target: string,
  asOf: string,
) {
  const usages = await db.query(
    `SELECT u.*,c.tenant_id,c.employee_id,c.leave_type_id,c.target_year,c.expires_on FROM hrm_schema.leave_carryover_usage u JOIN hrm_schema.leave_carryovers c ON c.id=u.carryover_id WHERE u.request_id=$1 AND c.tenant_id=$2 AND u.state<>'REVERSED' FOR UPDATE OF u,c`,
    [requestId, tenant],
  );
  for (const usage of usages.rows) {
    const amount = Number(usage.amount),
      reserved = usage.state === 'RESERVED' ? amount : 0,
      used = usage.state === 'USED' ? amount : 0;
    if (target === 'APPROVED') {
      if (usage.state === 'USED') continue;
      await db.query(
        `UPDATE hrm_schema.leave_carryovers SET reserved=reserved-$2,used=used+$2 WHERE id=$1`,
        [usage.carryover_id, amount],
      );
      await db.query(
        `UPDATE hrm_schema.leave_carryover_usage SET state='USED' WHERE request_id=$1 AND carryover_id=$2`,
        [requestId, usage.carryover_id],
      );
    } else {
      const expired = isoDate(usage.expires_on) < asOf ? amount : 0;
      await db.query(
        `UPDATE hrm_schema.leave_carryovers SET reserved=reserved-$2,used=used-$3,expired=expired+$4 WHERE id=$1`,
        [usage.carryover_id, reserved, used, expired],
      );
      await db.query(
        `UPDATE hrm_schema.leave_carryover_usage SET state='REVERSED' WHERE request_id=$1 AND carryover_id=$2`,
        [requestId, usage.carryover_id],
      );
      if (expired) {
        const balance = await ensureLeaveBalance(
          db,
          tenant,
          usage.employee_id,
          usage.leave_type_id,
          usage.target_year,
        );
        const updated = await applyLeaveDelta(db, tenant, balance.id, {
          adjusted: -expired,
          remaining: -expired,
        });
        await db.query(
          `INSERT INTO hrm_schema.leave_transactions (tenant_id,employee_id,leave_type_id,transaction_type,days_changed,balance_after,reference_request_id,balance_year,note,actor_id) VALUES ($1,$2,$3,'CARRYOVER_EXPIRE',$4,$5,$6,$7,'Phép chuyển được trả sau hạn sử dụng',$8)`,
          [
            tenant,
            usage.employee_id,
            usage.leave_type_id,
            -expired,
            updated.remaining,
            requestId,
            usage.target_year,
            actor,
          ],
        );
      }
    }
  }
}
/**
 * Chốt quỹ phép cuối năm sang `targetYear`.
 * - Phép năm không chuyển sang năm sau (chính sách ép `carryover_allowed=false`,
 *   `max_carryover_days=0`): toàn bộ phần dương còn lại bị reset (YEAR_END_RESET).
 * - Engine vẫn giữ nhánh chuyển cho loại nghỉ trừ quỹ nói chung (nếu tenant còn dữ liệu
 *   cũ cho chuyển): chuyển tối đa `max_carryover_days` (CARRYOVER_OUT/IN, kèm hạn dùng),
 *   phần vượt trần bị reset.
 * - Số âm (ứng/âm phép) của nhân viên còn làm việc được chuyển trừ vào năm sau.
 * Mỗi bước có operation_key nên chạy lại không ghi trùng.
 * Quỹ còn đơn chờ duyệt của năm trước được bỏ qua và trả về trong `blocked`,
 * để một đơn tồn không chặn cả lượt chốt; chạy lại sau khi xử lý đơn.
 * @param today ngày hiện tại theo múi giờ tenant (YYYY-MM-DD).
 */
export async function carryoverYear(
  db: PoolClient,
  tenant: string,
  actor: string,
  targetYear: number,
  today = new Date().toISOString().slice(0, 10),
) {
  if (
    !Number.isInteger(targetYear) ||
    targetYear < 2000 ||
    targetYear > Number(today.slice(0, 4))
  )
    throw new BadRequestException('Chỉ chốt phép vào năm đã bắt đầu');
  const types = await db.query(
    `SELECT * FROM hrm_schema.leave_types WHERE tenant_id=$1 AND active=true AND deduct_balance=true`,
    [tenant],
  );
  const employees = await db.query(
    `SELECT DISTINCT b.employee_id,p.employment_status FROM hrm_schema.leave_balances b JOIN hrm_schema.employee_profiles p ON p.tenant_id=b.tenant_id AND p.employee_id=b.employee_id WHERE b.tenant_id=$1 AND b.year=$2 ORDER BY b.employee_id`,
    [tenant, targetYear - 1],
  );
  let count = 0,
    reset = 0;
  const blocked: { employeeId: string; leaveTypeId: string; pending: number }[] =
    [];
  const sourceYear = targetYear - 1;
  const ledger = async (
    employeeId: string,
    typeId: string,
    kind: string,
    change: number,
    balanceAfter: number,
    year: number,
    key: string,
    note: string,
  ) =>
    db.query(
      `INSERT INTO hrm_schema.leave_transactions (tenant_id,employee_id,leave_type_id,transaction_type,days_changed,balance_after,balance_year,operation_key,note,actor_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [tenant, employeeId, typeId, kind, change, balanceAfter, year, key, note, actor],
    );
  const done = async (key: string) =>
    Boolean(
      (
        await db.query(
          `SELECT 1 FROM hrm_schema.leave_transactions WHERE tenant_id=$1 AND operation_key=$2`,
          [tenant, key],
        )
      ).rowCount,
    );
  for (const employee of employees.rows) {
    await lockEmployee(db, tenant, employee.employee_id);
    const active = !['RESIGNED', 'TERMINATED'].includes(
      employee.employment_status,
    );
    for (const type of types.rows) {
      const exists = await db.query(
        `SELECT 1 FROM hrm_schema.leave_balances WHERE tenant_id=$1 AND employee_id=$2 AND leave_type_id=$3 AND year=$4`,
        [tenant, employee.employee_id, type.id, sourceYear],
      );
      if (!exists.rowCount) continue;
      const carryKey = `carry:${employee.employee_id}:${type.id}:${targetYear}`;
      const resetKey = `yearend-reset:${employee.employee_id}:${type.id}:${targetYear}`;
      // Lũy kế bật giữa năm N (carryover_from_year = N): chỉ chuyển khi qua năm, nên bỏ qua năm đích <= N.
      const carryActive =
        Boolean(type.carryover_allowed) &&
        !(
          type.carryover_from_year != null &&
          targetYear <= Number(type.carryover_from_year)
        );
      const alreadyCarried = carryActive
        ? (
            await db.query(
              `SELECT id FROM hrm_schema.leave_carryovers WHERE tenant_id=$1 AND employee_id=$2 AND leave_type_id=$3 AND target_year=$4`,
              [tenant, employee.employee_id, type.id, targetYear],
            )
          ).rowCount
        : 0;
      if (alreadyCarried || (await done(resetKey))) continue;
      const before = await ensureLeaveBalance(
        db,
        tenant,
        employee.employee_id,
        type.id,
        sourceYear,
      );
      if (Number(before.pending) > 0) {
        blocked.push({
          employeeId: employee.employee_id,
          leaveTypeId: type.id,
          pending: Number(before.pending),
        });
        continue;
      }
      const remaining = Number(before.remaining);
      const carry = carryActive
        ? Math.max(0, Math.min(remaining, Number(type.max_carryover_days)))
        : 0;
      const resetAmount =
        Math.round(Math.max(0, remaining - carry) * 100) / 100;
      if (carryActive) {
        const month = Number(type.carryover_expiry_month);
        if (!Number.isInteger(month) || month < 1 || month > 12)
          throw new BadRequestException(
            'Tháng hết hạn chuyển phép phải từ 1 đến 12',
          );
        const expires = new Date(Date.UTC(targetYear, month, 0))
          .toISOString()
          .slice(0, 10);
        await db.query(
          `INSERT INTO hrm_schema.leave_carryovers (tenant_id,employee_id,leave_type_id,source_year,target_year,amount,expires_on) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [
            tenant,
            employee.employee_id,
            type.id,
            sourceYear,
            targetYear,
            carry,
            expires,
          ],
        );
      }
      // Phép âm của nhân viên còn làm được trừ sang năm sau (không có hạn dùng).
      const transfer = carry > 0 ? carry : remaining < 0 && active ? remaining : 0;
      if (transfer !== 0) {
        const next = await ensureLeaveBalance(
          db,
          tenant,
          employee.employee_id,
          type.id,
          targetYear,
        );
        const source = await applyLeaveDelta(db, tenant, before.id, {
          adjusted: -transfer,
          remaining: -transfer,
        });
        const target = await applyLeaveDelta(db, tenant, next.id, {
          opening: transfer,
          remaining: transfer,
        });
        const note =
          transfer > 0 ? 'Chuyển phép năm' : 'Chuyển phép ứng âm sang năm sau';
        await ledger(
          employee.employee_id,
          type.id,
          'CARRYOVER_OUT',
          -transfer,
          source.remaining,
          sourceYear,
          `${carryKey}:${sourceYear}`,
          note,
        );
        await ledger(
          employee.employee_id,
          type.id,
          'CARRYOVER_IN',
          transfer,
          target.remaining,
          targetYear,
          `${carryKey}:${targetYear}`,
          note,
        );
        count++;
      }
      if (resetAmount > 0) {
        const updated = await applyLeaveDelta(db, tenant, before.id, {
          adjusted: -resetAmount,
          remaining: -resetAmount,
        });
        await ledger(
          employee.employee_id,
          type.id,
          'YEAR_END_RESET',
          -resetAmount,
          updated.remaining,
          sourceYear,
          resetKey,
          carryActive
            ? `Reset phần vượt mức chuyển tối đa cuối năm ${sourceYear}`
            : `Reset quỹ phép cuối năm ${sourceYear} (không cho chuyển phép)`,
        );
        reset++;
      }
    }
  }
  const compResult = await closeCompOffYear(db, tenant, actor, sourceYear, targetYear, employees.rows, today);
  count += compResult.count;
  reset += compResult.reset;
  return { targetYear, count, reset, blocked };
}

/** Chốt quỹ nghỉ bù cuối năm: bật lũy kế thì chuyển sang năm sau kèm tháng hết hạn; tắt thì hết hạn phần dư. */
async function closeCompOffYear(
  db: PoolClient,
  tenant: string,
  actor: string,
  sourceYear: number,
  targetYear: number,
  employees: readonly { employee_id: string; employment_status: string }[],
  today: string,
): Promise<{ count: number; reset: number }> {
  const ready = await db.query(
    `SELECT to_regclass('hrm_schema.comp_off_balances') IS NOT NULL AS ok`,
  );
  if (!ready.rows[0]?.ok) return { count: 0, reset: 0 };
  const balances = await db.query(
    `SELECT * FROM hrm_schema.comp_off_balances WHERE tenant_id=$1 AND year=$2`,
    [tenant, sourceYear],
  );
  if (!balances.rows.length) return { count: 0, reset: 0 };
    const { policy } = await loadOvertimeCompPolicy(db, tenant, `${targetYear}-01`);
    // Lũy kế tắt và cho dùng thêm N tháng: chỉ chốt (hết hạn phần còn lại) từ đầu tháng thứ N+1 của năm sau,
    // để đơn nghỉ trong thời gian cho dùng thêm vẫn trừ được vào quỹ năm trước.
    if (!policy.carryoverAllowed && policy.expiryExtraMonths > 0) {
      const closeFrom = `${targetYear}-${String(policy.expiryExtraMonths + 1).padStart(2, '0')}-01`;
      if (today < closeFrom) return { count: 0, reset: 0 };
    }
    const activeSet = new Set(
      employees.filter((e) => !['RESIGNED', 'TERMINATED'].includes(e.employment_status)).map((e) => e.employee_id),
    );
    let count = 0;
    let reset = 0;
    for (const row of balances.rows) {
      if (Number(row.reserved) > 0) continue;
      const remaining = Number(row.remaining);
      const active = activeSet.has(row.employee_id);
      const carryKey = `comp-carry:${row.employee_id}:${targetYear}`;
      const resetKey = `comp-yearend-reset:${row.employee_id}:${targetYear}`;
      const carry = policy.carryoverAllowed
        ? policy.maxCarryoverDays === null
          ? Math.max(0, remaining)
          : Math.max(0, Math.min(remaining, policy.maxCarryoverDays))
        : 0;
      const transfer = carry > 0 ? carry : remaining < 0 && active ? remaining : 0;
      const resetAmount = Math.round(Math.max(0, remaining - carry) * 10) / 10;

      if (transfer !== 0) {
        const expires =
          carry > 0 && policy.carryoverExpiryMonth !== null
            ? new Date(Date.UTC(targetYear, policy.carryoverExpiryMonth, 0)).toISOString().slice(0, 10)
            : null;
        const id = randomUUID();
        const inserted = await db.query(
          `INSERT INTO hrm_schema.comp_off_ledger (id,tenant_id,employee_id,kind,days,occurred_on,lot_id,expires_on,reason,idempotency_key,created_by,source)
           VALUES ($1,$2,$3,'ADJUST',$4,$5::date,$1,$6::date,$7,$8,$9,'MANUAL')
           ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING id`,
          [
            id,
            tenant,
            row.employee_id,
            transfer,
            `${targetYear}-01-01`,
            expires,
            transfer > 0 ? `Chuyển quỹ nghỉ bù từ năm ${sourceYear}` : `Chuyển nợ nghỉ bù từ năm ${sourceYear}`,
            carryKey,
            actor,
          ],
        );
        if (inserted.rows[0]) {
          await syncCompOffYearlyBalance(db, tenant, row.employee_id, targetYear);
          await db.query(
            `UPDATE hrm_schema.comp_off_balances
                SET opening_balance = $4,
                    carryover_remaining = $5,
                    carryover_expiry_date = $6::date,
                    updated_at = now()
              WHERE tenant_id = $1 AND employee_id = $2 AND year = $3`,
            [tenant, row.employee_id, targetYear, transfer, carry, expires],
          );
          count++;
        }
      }
      if (resetAmount > 0) {
        const inserted = await db.query(
          `INSERT INTO hrm_schema.comp_off_ledger (id,tenant_id,employee_id,kind,days,occurred_on,lot_id,reason,idempotency_key,created_by,source)
           VALUES (gen_random_uuid(),$1,$2,'EXPIRE',$3,$4::date,gen_random_uuid(),$5,$6,$7,'MANUAL')
           ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING id`,
          [
            tenant,
            row.employee_id,
            -resetAmount,
            `${sourceYear}-12-31`,
            policy.carryoverAllowed
              ? `Hết hạn phần vượt mức chuyển tối đa cuối năm ${sourceYear}`
              : `Hết hạn quỹ nghỉ bù cuối năm ${sourceYear} (không bật lũy kế)`,
            resetKey,
            actor,
          ],
        );
        if (inserted.rows[0]) {
          await syncCompOffYearlyBalance(db, tenant, row.employee_id, sourceYear);
          reset++;
        }
      }
    }
    return { count, reset };
}
export async function expireCarryovers(
  db: PoolClient,
  tenant: string,
  actor: string,
  date: string,
) {
  requireDate(date, 'date');
  if (date > new Date().toISOString().slice(0, 10))
    throw new BadRequestException(
      'Không hết hạn phép trước thời điểm hiện tại',
    );
  const candidates = await db.query(
    `SELECT id,employee_id FROM hrm_schema.leave_carryovers WHERE tenant_id=$1 AND expires_on<$2::date ORDER BY employee_id`,
    [tenant, date],
  );
  let count = 0;
  for (const candidate of candidates.rows) {
    await lockEmployee(db, tenant, candidate.employee_id);
    const result = await db.query(
      `SELECT * FROM hrm_schema.leave_carryovers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
      [tenant, candidate.id],
    );
    const carry = result.rows[0];
    const amount =
      Number(carry.amount) -
      Number(carry.reserved) -
      Number(carry.used) -
      Number(carry.expired);
    if (amount <= 0) continue;
    const balance = await ensureLeaveBalance(
      db,
      tenant,
      carry.employee_id,
      carry.leave_type_id,
      carry.target_year,
    );
    const updated = await applyLeaveDelta(db, tenant, balance.id, {
      adjusted: -amount,
      remaining: -amount,
    });
    await db.query(
      `UPDATE hrm_schema.leave_carryovers SET expired=expired+$2 WHERE id=$1`,
      [carry.id, amount],
    );
    await db.query(
      `INSERT INTO hrm_schema.leave_transactions (tenant_id,employee_id,leave_type_id,transaction_type,days_changed,balance_after,balance_year,note,actor_id) VALUES ($1,$2,$3,'CARRYOVER_EXPIRE',$4,$5,$6,'Hết hạn phép chuyển',$7)`,
      [
        tenant,
        carry.employee_id,
        carry.leave_type_id,
        -amount,
        updated.remaining,
        carry.target_year,
        actor,
      ],
    );
    count++;
  }
  count += await expireCompOffLots(db, tenant, actor, date);
  return { date, count };
}
