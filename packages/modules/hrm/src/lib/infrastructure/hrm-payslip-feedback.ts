import type {
  HrmPayslipFeedbackItem,
  HrmPayslipFeedbackMessage,
  HrmPayslipFeedbackStatus,
  HrmPayslipFeedbackSummary,
  HrmPayslipFeedbackThread,
} from '@enterprise-platform/contracts-hrm';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { feedbackDeadline, feedbackOpen } from '../domain/payslip-policy.js';
import { lifecycleAudit } from './hrm-lifecycle.js';
import { payslipFeedbackRepliedEvent, payslipFeedbackSentEvent } from './hrm-notification-events.js';
import { loadPayslipPolicy, payslipPolicyReady } from './hrm-payslip-policy.js';
import { requireText } from './hrm-validation.js';

/**
 * Trao đổi, khiếu nại của nhân viên với HR trên phiếu lương (như 1Office): nhân viên gửi trong N ngày từ khi phát hành,
 * người giữ quyền `hrm.payroll.payslip.reply` trả lời. Mỗi tin báo bên kia qua outbox thông báo.
 */

type Db = Pick<PoolClient, 'query'> | Pool;
type Side = 'EMPLOYEE' | 'HR';

export const FEEDBACK_MAX_LENGTH = 2000;

const iso = (value: unknown): string => new Date(value instanceof Date ? value.getTime() : String(value)).toISOString();

const shorten = (text: string, max = 120) => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** Tóm tắt trao đổi cho danh sách phiếu của nhân viên (my-payslips). */
export async function feedbackSummaries(
  db: Db,
  tenantId: string,
  payslips: readonly { id: string; published_at: unknown; feedback_status?: unknown }[],
  now: Date = new Date(),
): Promise<Map<string, HrmPayslipFeedbackSummary>> {
  const out = new Map<string, HrmPayslipFeedbackSummary>();
  if (!payslips.length) return out;
  const ready = await payslipPolicyReady(db);
  const { payslipFeedbackDays } = await loadPayslipPolicy(db, tenantId);
  const counts = new Map<string, number>();
  if (ready) {
    const res = await db.query(
      `SELECT payslip_id, count(*)::int AS n FROM hrm_schema.payslip_feedback WHERE tenant_id=$1 AND payslip_id = ANY($2::uuid[]) GROUP BY payslip_id`,
      [tenantId, payslips.map((p) => p.id)],
    );
    for (const row of res.rows) counts.set(String(row.payslip_id), Number(row.n));
  }
  for (const p of payslips) {
    const deadline = feedbackDeadline(p.published_at as string | Date | null, payslipFeedbackDays);
    out.set(p.id, {
      status: (p.feedback_status as HrmPayslipFeedbackStatus | null | undefined) ?? null,
      count: counts.get(p.id) ?? 0,
      deadline: deadline ? deadline.toISOString() : null,
      canSend: ready && feedbackOpen(p.published_at as string | Date | null, payslipFeedbackDays, now),
    });
  }
  return out;
}

interface PayslipRow {
  id: string;
  employee_id: string;
  employee_user_id: string | null;
  published_at: unknown;
  status: string;
  feedback_status: HrmPayslipFeedbackStatus | null;
  period_code: string;
  published_by: string | null;
}

async function loadPayslip(db: Db, tenantId: string, payslipId: string, lock = false): Promise<PayslipRow> {
  const res = await db.query(
    `SELECT s.id, s.employee_id, s.published_at, s.status, to_jsonb(s)->>'feedback_status' AS feedback_status,
            p.period_code, to_jsonb(r)->>'published_by' AS published_by,
            (SELECT e.user_id FROM core_schema.employees e WHERE e.tenant_id=s.tenant_id AND e.id=s.employee_id) AS employee_user_id
       FROM hrm_schema.payslips s
       JOIN hrm_schema.payroll_runs r ON r.tenant_id=s.tenant_id AND r.id=s.payroll_run_id
       JOIN hrm_schema.payroll_periods p ON p.tenant_id=r.tenant_id AND p.id=r.payroll_period_id
      WHERE s.tenant_id=$1 AND s.id=$2 AND s.status IN ('PUBLISHED','VIEWED','DOWNLOADED')${lock ? ' FOR UPDATE OF s' : ''}`,
    [tenantId, payslipId],
  );
  const row = res.rows[0];
  if (!row) throw new NotFoundException({ statusCode: 404, code: 'HRM_PAYSLIP_NOT_FOUND', message: 'Không tìm thấy phiếu lương' });
  return row as PayslipRow;
}

async function loadMessages(db: Db, tenantId: string, payslipId: string): Promise<HrmPayslipFeedbackMessage[]> {
  const res = await db.query(
    `SELECT f.id, f.author_side, f.body, f.created_at,
            COALESCE((SELECT e.full_name FROM core_schema.employees e WHERE e.tenant_id=f.tenant_id AND e.user_id=f.author_user_id AND e.deleted_at IS NULL LIMIT 1),
                     (SELECT u.full_name FROM core_schema.users u WHERE u.id=f.author_user_id), '') AS author_name
       FROM hrm_schema.payslip_feedback f
      WHERE f.tenant_id=$1 AND f.payslip_id=$2
      ORDER BY f.created_at ASC, f.id ASC`,
    [tenantId, payslipId],
  );
  return res.rows.map((row) => ({
    id: String(row.id),
    side: row.author_side as Side,
    authorName: String(row.author_name ?? ''),
    body: String(row.body),
    createdAt: iso(row.created_at),
  }));
}

async function thread(db: Db, tenantId: string, payslip: PayslipRow, side: Side, now: Date): Promise<HrmPayslipFeedbackThread> {
  const { payslipFeedbackDays } = await loadPayslipPolicy(db, tenantId);
  const messages = (await payslipPolicyReady(db)) ? await loadMessages(db, tenantId, payslip.id) : [];
  const deadline = feedbackDeadline(payslip.published_at as string | Date | null, payslipFeedbackDays);
  const employeeOpen = feedbackOpen(payslip.published_at as string | Date | null, payslipFeedbackDays, now);
  return {
    payslipId: payslip.id,
    status: payslip.feedback_status ?? null,
    count: messages.length,
    deadline: deadline ? deadline.toISOString() : null,
    // Nhân viên: trong hạn. HR: trả lời được khi đã có trao đổi (kể cả sau hạn, để khép lại khiếu nại đang mở).
    canSend: (await payslipPolicyReady(db)) && (side === 'EMPLOYEE' ? employeeOpen : messages.length > 0),
    messages,
  };
}

/** Trao đổi của một phiếu. `ownerEmployeeId`: nhân viên chỉ xem được phiếu của mình. */
export async function loadFeedbackThread(
  db: Db,
  tenantId: string,
  payslipId: string,
  side: Side,
  ownerEmployeeId?: string,
  now: Date = new Date(),
): Promise<HrmPayslipFeedbackThread> {
  const payslip = await loadPayslip(db, tenantId, payslipId);
  if (ownerEmployeeId && payslip.employee_id !== ownerEmployeeId)
    throw new NotFoundException({ statusCode: 404, code: 'HRM_PAYSLIP_NOT_FOUND', message: 'Không tìm thấy phiếu lương' });
  return thread(db, tenantId, payslip, side, now);
}

async function writeOutbox(
  db: Db,
  event: ReturnType<typeof payslipFeedbackSentEvent> | ReturnType<typeof payslipFeedbackRepliedEvent>,
): Promise<void> {
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
     VALUES ($1,'hrm-payslip',$2,$3,$4,$5::jsonb,$6::timestamptz)`,
    [event.id, event.correlationId, event.type, event.version, JSON.stringify(event), event.occurredAt],
  );
}

/** Gửi một tin trao đổi. Nhân viên: phiếu của chính mình và còn trong hạn. HR: phiếu đã có trao đổi. */
export async function postFeedback(
  db: PoolClient,
  tenantId: string,
  input: { payslipId: string; side: Side; actorUserId: string; body: unknown; ownerEmployeeId?: string },
  now: Date = new Date(),
): Promise<HrmPayslipFeedbackThread> {
  const body = requireText(input.body, 'Nội dung trao đổi', FEEDBACK_MAX_LENGTH);
  if (!(await payslipPolicyReady(db)))
    throw new BadRequestException({ statusCode: 400, code: 'HRM_INVALID_INPUT', message: 'Hệ thống chưa áp dụng migration 0110 (trao đổi phiếu lương).' });
  const payslip = await loadPayslip(db, tenantId, input.payslipId, true);
  if (input.side === 'EMPLOYEE') {
    if (input.ownerEmployeeId !== payslip.employee_id)
      throw new NotFoundException({ statusCode: 404, code: 'HRM_PAYSLIP_NOT_FOUND', message: 'Không tìm thấy phiếu lương' });
    const { payslipFeedbackDays } = await loadPayslipPolicy(db, tenantId);
    if (!feedbackOpen(payslip.published_at as string | Date | null, payslipFeedbackDays, now))
      throw new ConflictException({
        statusCode: 409,
        code: 'HRM_PAYSLIP_FEEDBACK_CLOSED',
        message:
          payslipFeedbackDays === 0
            ? 'Công ty chưa mở trao đổi trên phiếu lương.'
            : `Đã quá hạn ${payslipFeedbackDays} ngày kể từ khi phát hành phiếu; liên hệ trực tiếp phòng nhân sự.`,
      });
  } else {
    const any = await db.query(`SELECT 1 FROM hrm_schema.payslip_feedback WHERE tenant_id=$1 AND payslip_id=$2 LIMIT 1`, [
      tenantId,
      payslip.id,
    ]);
    if (!any.rowCount)
      throw new ConflictException({
        statusCode: 409,
        code: 'HRM_PAYSLIP_FEEDBACK_EMPTY',
        message: 'Phiếu này chưa có trao đổi nào của nhân viên.',
      });
  }
  await db.query(
    `INSERT INTO hrm_schema.payslip_feedback (tenant_id,payslip_id,author_user_id,author_side,body) VALUES ($1,$2,$3,$4,$5)`,
    [tenantId, payslip.id, input.actorUserId, input.side, body],
  );
  const status: HrmPayslipFeedbackStatus = input.side === 'EMPLOYEE' ? 'OPEN' : 'ANSWERED';
  await db.query(`UPDATE hrm_schema.payslips SET feedback_status=$3, feedback_updated_at=now() WHERE tenant_id=$1 AND id=$2`, [
    tenantId,
    payslip.id,
    status,
  ]);
  await lifecycleAudit(db, tenantId, input.actorUserId, input.side === 'EMPLOYEE' ? 'PAYSLIP_FEEDBACK_SENT' : 'PAYSLIP_FEEDBACK_REPLIED', payslip.id, {
    length: body.length,
  });
  const base = {
    tenantId,
    payslipId: payslip.id,
    actorUserId: input.actorUserId,
    periodLabel: payslip.period_code,
    summary: `Kỳ ${payslip.period_code}: ${shorten(body)}`,
  };
  if (input.side === 'EMPLOYEE')
    await writeOutbox(
      db,
      payslipFeedbackSentEvent({
        ...base,
        recipientUserIds: payslip.published_by && payslip.published_by !== input.actorUserId ? [payslip.published_by] : [],
      }),
    );
  else if (payslip.employee_user_id && payslip.employee_user_id !== input.actorUserId)
    await writeOutbox(db, payslipFeedbackRepliedEvent({ ...base, userId: payslip.employee_user_id }));
  return thread(db, tenantId, { ...payslip, feedback_status: status }, input.side, now);
}

/** Danh sách phiếu có trao đổi cho HR; `status` OPEN chỉ lấy phiếu chờ trả lời. */
export async function listFeedback(
  db: Db,
  tenantId: string,
  options: { status?: HrmPayslipFeedbackStatus | null; hiddenEmployeeIds?: ReadonlySet<string> } = {},
): Promise<HrmPayslipFeedbackItem[]> {
  if (!(await payslipPolicyReady(db))) return [];
  const res = await db.query(
    `SELECT s.id, s.employee_id, s.feedback_status, s.feedback_updated_at, p.period_code,
            d.full_name, d.employee_code, d.department_name, t.net_salary::float AS net_salary,
            (SELECT count(*)::int FROM hrm_schema.payslip_feedback f WHERE f.tenant_id=s.tenant_id AND f.payslip_id=s.id) AS n,
            last.body AS last_body, last.author_side AS last_side
       FROM hrm_schema.payslips s
       JOIN hrm_schema.payroll_runs r ON r.tenant_id=s.tenant_id AND r.id=s.payroll_run_id
       JOIN hrm_schema.payroll_periods p ON p.tenant_id=r.tenant_id AND p.id=r.payroll_period_id
       LEFT JOIN hrm_schema.employee_directory d ON d.tenant_id=s.tenant_id AND d.employee_id=s.employee_id
       LEFT JOIN hrm_schema.payroll_employee_totals t ON t.tenant_id=s.tenant_id AND t.payroll_run_id=s.payroll_run_id AND t.employee_id=s.employee_id
       JOIN LATERAL (
         SELECT f.body, f.author_side FROM hrm_schema.payslip_feedback f
          WHERE f.tenant_id=s.tenant_id AND f.payslip_id=s.id ORDER BY f.created_at DESC, f.id DESC LIMIT 1
       ) last ON true
      WHERE s.tenant_id=$1 AND s.feedback_status IS NOT NULL AND ($2::text IS NULL OR s.feedback_status=$2)
      ORDER BY (s.feedback_status='OPEN') DESC, s.feedback_updated_at DESC
      LIMIT 500`,
    [tenantId, options.status ?? null],
  );
  return res.rows
    .filter((row) => !options.hiddenEmployeeIds?.has(String(row.employee_id)))
    .map((row) => ({
      payslipId: String(row.id),
      employeeId: String(row.employee_id),
      fullName: String(row.full_name ?? ''),
      employeeCode: (row.employee_code as string | null) ?? null,
      departmentName: (row.department_name as string | null) ?? null,
      periodCode: String(row.period_code),
      netSalary: row.net_salary === null || row.net_salary === undefined ? null : Number(row.net_salary),
      status: row.feedback_status as HrmPayslipFeedbackStatus,
      count: Number(row.n ?? 0),
      lastMessage: shorten(String(row.last_body ?? ''), 200),
      lastSide: row.last_side as Side,
      updatedAt: iso(row.feedback_updated_at),
    }));
}
