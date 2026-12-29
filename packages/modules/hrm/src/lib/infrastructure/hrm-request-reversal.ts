import { removeOvertimeBlocks } from './hrm-overtime-blocks.js';
import { voidTripDayLines } from './hrm-trip-day-lines.js';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { HrmRequestKind } from '@enterprise-platform/contracts-hrm';
import {
  createIntegrationEvent,
  type IntegrationEventEnvelope,
} from '@enterprise-platform/contracts-integration';
import { HRM_REQUEST_TABLES } from './hrm-procedure-links.js';
import { assertLifecycleVersion, lifecycleAudit } from './hrm-lifecycle.js';
import {
  assertOpenRange,
  isoDate,
  lockEmployee,
  recalculateAttendance,
  resolvePolicy,
} from './hrm-time.js';
import { transitionLeave } from './hrm-leave-operations.js';
import { approvalDetail } from './hrm-approval-detail.js';
import { notifyApproversOfDirectRequest } from './hrm-approval-notification.js';
import { prepareHrmProcedureLink } from './hrm-procedure-links.js';
import { requestReasonCode } from './hrm-request-reason-input.js';
import { approvalModeFor } from './hrm-request-revision.js';
import { startHrmProcedure } from './hrm-procedure-bridge.service.js';
import { hrmTransaction } from './hrm-transaction.js';
import { fetchProcedureReversalCheck } from './hrm-procedure-api.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

/** Tenant đã chạy migration 0092 (hủy phê duyệt đưa đơn về chờ duyệt) chưa; chưa thì giữ cách cũ (đơn bị hủy hẳn). */
export async function reversalReopenReady(db: Pick<PoolClient, 'query'>): Promise<boolean> {
  return schemaReady(
    db,
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema='hrm_schema' AND table_name='request_reversals' AND column_name='outcome') AS ok`,
  );
}

/** Lần hủy phê duyệt gần nhất của đơn (có thể có nhiều lần: duyệt lại rồi hủy lại). */
async function latestReversal(db: Pick<PoolClient, 'query'>, tenant: string, kind: string, id: string) {
  return (
    await db.query(
      'SELECT * FROM hrm_schema.request_reversals WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 ORDER BY created_at DESC LIMIT 1',
      [tenant, kind, id],
    )
  ).rows[0] as Record<string, unknown> | undefined;
}

/**
 * Lần hủy phê duyệt `reversal` còn là kết quả hiện tại của đơn: đơn chưa được duyệt lại sau đó. Đơn duyệt lại (có lần
 * duyệt mới sau lần hủy) thì hủy phê duyệt lại được như một lần mới.
 */
function reversalStillCurrent(row: Record<string, unknown>, reversal: Record<string, unknown> | undefined): boolean {
  if (!reversal) return false;
  if (row.status !== 'APPROVED') return true;
  // pg trả `Date` (đủ phần nghìn giây); String(Date) làm mất phần nghìn nên so bằng getTime().
  const ms = (value: unknown) => (value ? new Date(value as string | Date).getTime() : NaN);
  const approvedAt = ms(row.approved_at);
  return !(Number.isFinite(approvedAt) && approvedAt > ms(reversal.created_at));
}

/** Mã lý do (hoặc mã loại nghỉ) của đơn: cấu hình cách duyệt chọn theo mã này. */
async function requestSubTypeCode(db: PoolClient, tenant: string, kind: HrmRequestKind, row: Record<string, unknown>) {
  if (kind === 'leave')
    return (
      (await db.query('SELECT code FROM hrm_schema.leave_types WHERE tenant_id=$1 AND id=$2', [tenant, row.leave_type_id]))
        .rows[0] as { code?: string } | undefined
    )?.code;
  if (kind === 'ot' || kind === 'business_trip' || kind === 'correction' || kind === 'absence')
    return requestReasonCode(db, tenant, row.reason_id);
  return undefined;
}

/** Kết quả của một lần hủy phê duyệt: bản ghi request_reversals, kết quả, và liên kết quy trình mới cần khởi chạy. */
export type RequestReversal = Record<string, unknown> & {
  outcome?: 'PENDING' | 'CANCELLED';
  /** Đơn qua quy trình chạy lại: liên kết mới cần khởi tạo hồ sơ sau khi giao dịch ghi xong. */
  startLinkId?: string | null;
};

export interface ReverseOptions {
  /**
   * false khi chỉ chạy thử (dryRun, ROLLBACK): không chuẩn bị liên kết quy trình mới (không gọi API Procedure).
   * Mặc định true.
   */
  readonly prepareProcedure?: boolean;
}

const KIND_LABELS: Readonly<Record<string, string>> = {
  leave: 'nghỉ phép',
  ot: 'làm thêm giờ',
  business_trip: 'công tác',
  correction: 'giải trình công',
  advance: 'tạm ứng',
  absence: 'vắng mặt',
};

/**
 * HỦY PHÊ DUYỆT một đơn đã duyệt. Caller checks the approval permission; this transaction never edits Procedure state.
 * `expectedUpdatedAt = null` chỉ dành cho lời gọi hệ thống (sự kiện huỷ hiệu lực từ Procedure / Workspace), nơi không
 * có bản ghi "vừa tải" để so phiên bản.
 *
 * Hoàn tác hiệu lực nghiệp vụ như trước (công khôi phục, quỹ phép trả lại, giờ làm thêm / công tác về 0, ghi
 * request_reversals để đối soát), rồi đơn QUAY VỀ CHỜ DUYỆT, cùng mã, cùng lịch sử (migration 0092):
 *  - lượt duyệt cũ hết hiệu lực (đổi `updated_at`, kết quả duyệt bị xoá; quy trình chạy lại bằng liên kết mới);
 *  - duyệt trực tiếp: người duyệt được báo lại như khi gửi đơn (`hrm.approval.requested`);
 *  - qua Procedure: đơn sang lần gửi mới (`revision` + 1), hồ sơ mới được khởi tạo sau khi ghi xong (`startLinkId`);
 *  - người nộp được báo "đã được hủy phê duyệt và chuyển về chờ duyệt: <lý do>", lý do ghi vào Trao đổi.
 * Giữ cách cũ (đơn bị hủy hẳn, mời lập đơn mới) khi: tenant chưa chạy 0092, đơn nghỉ bù (giữ chỗ quỹ nghỉ bù theo lô),
 * hoặc đơn từng qua quy trình mà loại đơn nay không còn cấu hình quy trình.
 */
export async function reverseApprovedRequest(
  db: PoolClient,
  tenant: string,
  actor: string,
  kind: HrmRequestKind,
  id: string,
  expectedUpdatedAt: string | null,
  reason: string,
  options: ReverseOptions = {},
): Promise<RequestReversal> {
  if (!['leave', 'ot', 'business_trip', 'correction', 'advance', 'absence'].includes(kind))
    throw new BadRequestException(
      'Đổi ca và hồ sơ đã áp dụng cần lập đơn điều chỉnh mới, giữ lịch sử phê duyệt cũ.',
    );
  const table = HRM_REQUEST_TABLES[kind];
  const before = (
    await db.query(
      `SELECT * FROM hrm_schema.${table} WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
      [tenant, id],
    )
  ).rows[0];
  if (!before) throw new NotFoundException('Không tìm thấy đơn trong tenant');
  await lockEmployee(db, tenant, before.employee_id);
  const prior = await latestReversal(db, tenant, kind, id);
  if (reversalStillCurrent(before, prior)) {
    if (prior!.reason !== reason)
      throw new ConflictException('Đơn đã được hủy phê duyệt với lý do khác.');
    return prior as RequestReversal;
  }
  if (expectedUpdatedAt !== null)
    assertLifecycleVersion(before, expectedUpdatedAt);
  if (before.status !== 'APPROVED')
    throw new ConflictException(
      'Chỉ hủy phê duyệt đơn đã duyệt; đơn đang chờ dùng thao tác rút đơn.',
    );
  const link = (
    await db.query(
      'SELECT * FROM hrm_schema.procedure_links WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 ORDER BY revision DESC LIMIT 1',
      [tenant, kind, id],
    )
  ).rows[0];
  if (link && link.sync_status !== 'APPLIED')
    throw new ConflictException(
      'Quy trình chưa đồng bộ xong; cần đối soát trước khi hủy phê duyệt.',
    );
  const from = isoDate(
    before.work_date || before.from_date || before.request_date,
  );
  const to = isoDate(before.to_date || before.work_date || before.request_date);
  await assertOpenRange(db, tenant, from, to);
  const payroll = await db.query(
    `SELECT 1 FROM hrm_schema.payroll_periods p WHERE p.tenant_id=$1 AND p.from_date<=$3::date AND p.to_date>=$2::date AND (p.status IN ('LOCKED','PAID') OR EXISTS(SELECT 1 FROM hrm_schema.payroll_runs r WHERE r.tenant_id=p.tenant_id AND r.payroll_period_id=p.id AND r.status='FINALIZED'))`,
    [tenant, from, to],
  );
  if (payroll.rowCount)
    throw new ConflictException(
      'Kỳ lương đã chốt; cần xử lý điều chỉnh ở kỳ sau.',
    );
  if (
    kind === 'advance' &&
    (Number(before.disbursed_amount) > 0 ||
      Number(before.total_deducted_amount) > 0 ||
      (
        await db.query(
          'SELECT 1 FROM hrm_schema.salary_advance_deductions WHERE tenant_id=$1 AND advance_request_id=$2',
          [tenant, id],
        )
      ).rowCount)
  )
    throw new ConflictException(
      'Tạm ứng đã giải ngân hoặc có lịch khấu trừ; cần đối soát thu hồi, không hủy đơn.',
    );
  if (kind === 'correction') {
    const events = (
      await db.query(
        'SELECT * FROM hrm_schema.attendance_events WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3 FOR UPDATE',
        [tenant, before.employee_id, from],
      )
    ).rows;
    const own = events.filter((e) => e.evidence?.correctionId === id);
    // Mốc của các lần duyệt trước (đã hủy phê duyệt) bị chính đơn này vô hiệu: không tính là dữ liệu đổi.
    if (
      !own.some((e) => !e.voided_by_correction_id) ||
      own.some((e) => e.voided_by_correction_id && e.voided_by_correction_id !== id) ||
      events.some(
        (e) => !e.voided_by_correction_id && e.evidence?.correctionId !== id,
      )
    )
      throw new ConflictException(
        'Dữ liệu công đã thay đổi sau giải trình; cần gửi đơn điều chỉnh mới để đối chiếu.',
      );
    await db.query(
      'UPDATE hrm_schema.attendance_events SET voided_by_correction_id=NULL WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3 AND voided_by_correction_id=$4',
      [tenant, before.employee_id, from, id],
    );
    await db.query(
      "UPDATE hrm_schema.attendance_events SET voided_by_correction_id=$4 WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3 AND evidence->>'correctionId'=$4::uuid::text",
      [tenant, before.employee_id, from, id],
    );
    const policy = await resolvePolicy(
      db,
      tenant,
      'ATTENDANCE',
      from,
      before.employee_id,
    );
    await recalculateAttendance(
      db,
      tenant,
      before.employee_id,
      from,
      String(policy?.config_json.timezone || 'Asia/Ho_Chi_Minh'),
      'MANUAL_CORRECTION',
    );
  }
  // Đưa về chờ duyệt hay hủy hẳn (cách cũ). Quyết định trước khi đổi gì để không phải đổi trạng thái hai lần.
  const reopenReady = await reversalReopenReady(db);
  const compOff =
    kind === 'leave' &&
    (
      await db.query(`SELECT to_jsonb(t)->>'comp_off' AS comp_off FROM hrm_schema.leave_types t WHERE t.tenant_id=$1 AND t.id=$2`, [
        tenant,
        before.leave_type_id,
      ])
    ).rows[0]?.comp_off === 'true';
  const subTypeCode = reopenReady ? await requestSubTypeCode(db, tenant, kind, before) : undefined;
  const mode = reopenReady ? await approvalModeFor(db, tenant, kind, subTypeCode) : 'DIRECT';
  const reopen = reopenReady && !compOff && !(link && mode !== 'PROCEDURE');
  const outcome: 'PENDING' | 'CANCELLED' = reopen ? 'PENDING' : 'CANCELLED';
  const reversal = (
    reopenReady
      ? await db.query(
          `INSERT INTO hrm_schema.request_reversals(tenant_id,request_kind,request_id,employee_id,request_revision,before_snapshot,reason,actor_id,outcome) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
          [tenant, kind, id, before.employee_id, before.revision || 1, JSON.stringify(before), reason, actor, outcome],
        )
      : await db.query(
          `INSERT INTO hrm_schema.request_reversals(tenant_id,request_kind,request_id,employee_id,request_revision,before_snapshot,reason,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
          [tenant, kind, id, before.employee_id, before.revision || 1, JSON.stringify(before), reason, actor],
        )
  ).rows[0] as RequestReversal;
  await db.query("SELECT set_config('hrm.business_reversal',$1,true)", [
    reversal.id,
  ]);
  if (kind === 'leave')
    await transitionLeave(db, tenant, actor, id, reopen ? 'PENDING' : 'CANCELLED', reason);
  else if (reopen) {
    // Bỏ kết quả duyệt cũ; đổi `updated_at` nên các lượt duyệt cũ (direct_approval_decisions theo phiên bản) hết hiệu lực.
    const extra =
      kind === 'correction' || kind === 'absence'
        ? ',applied_at=NULL'
        : kind === 'advance'
          ? ',approved_amount=0'
          : kind === 'ot'
            ? ',approved_minutes=0'
            : '';
    await db.query(
      `UPDATE hrm_schema.${table} SET status='PENDING',approved_by=NULL,approved_at=NULL${extra},updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond') WHERE tenant_id=$1 AND id=$2`,
      [tenant, id],
    );
  } else
    await db.query(
      `UPDATE hrm_schema.${table} SET status='CANCELLED',updated_at=GREATEST(clock_timestamp(),updated_at+interval '1 millisecond') WHERE tenant_id=$1 AND id=$2`,
      [tenant, id],
    );
  // Đơn OT đã đảo thì số giờ thực tế/tính lương cũ không còn giá trị: về 0 để danh sách và báo cáo không hiển thị số cũ.
  if (kind === 'ot') {
    await db.query(
      `UPDATE hrm_schema.ot_requests SET actual_minutes=0,billable_ot_minutes=0,timesheet_updated_at=NULL WHERE tenant_id=$1 AND id=$2`,
      [tenant, id],
    );
    // Ca phân loại và ngày nghỉ sau ca đêm của đơn không còn giá trị.
    await removeOvertimeBlocks(db, tenant, id);
  }
  // Giờ thực tế của đơn công tác đã xác nhận không còn giá trị: bỏ ca làm thêm sinh từ đó.
  if (kind === 'business_trip') await voidTripDayLines(db, tenant, actor, id, reason);
  let startLinkId: string | null = null;
  if (reopen) {
    const after = (await db.query(`SELECT * FROM hrm_schema.${table} WHERE tenant_id=$1 AND id=$2`, [tenant, id])).rows[0];
    if (mode === 'PROCEDURE' && options.prepareProcedure !== false) {
      // Quy trình chạy lại bằng một lần gửi mới: hồ sơ cũ (đã hoàn tất) giữ nguyên làm bằng chứng và được Procedure hủy hiệu lực.
      const revision = link ? Number(link.revision) + 1 : Number(after.revision ?? 1);
      if (link)
        await db.query(`UPDATE hrm_schema.${table} SET revision=$3 WHERE tenant_id=$1 AND id=$2`, [tenant, id, revision]);
      const prepared = await prepareHrmProcedureLink(db, {
        tenantId: tenant,
        kind,
        requestId: id,
        revision,
        employeeId: String(before.employee_id),
        initiatedBy: String(link?.initiated_by ?? before.submitted_by ?? actor),
        title: String(link?.title ?? `Đơn ${KIND_LABELS[kind] ?? ''}`.trim()),
        attributes: (link?.attributes as Record<string, unknown> | undefined) ?? {},
        subTypeCode,
        fieldRow: { ...after, revision },
      });
      startLinkId = prepared?.id ?? null;
    } else if (mode !== 'PROCEDURE')
      await notifyApproversOfDirectRequest(db, {
        tenantId: tenant,
        requestId: id,
        requestKind: kind,
        employeeId: String(before.employee_id),
        actorUserId: actor,
        detail: approvalDetail(kind, after),
      });
    await recordReopen(db, { tenant, kind, id, actor, reason, employeeId: String(before.employee_id) });
  }
  await lifecycleAudit(db, tenant, actor, 'REQUEST_EFFECT_REVERSED', id, {
    kind,
    reason,
    reversalId: reversal.id,
    outcome,
    before,
  });
  return { ...reversal, outcome, startLinkId };
}

/** Lý do hủy phê duyệt vào Trao đổi của đơn và thông báo cho người nộp (và người tạo hộ). */
async function recordReopen(
  db: PoolClient,
  input: { tenant: string; kind: HrmRequestKind; id: string; actor: string; reason: string; employeeId: string },
) {
  const people = (
    await db.query(
      `SELECT e.user_id, to_jsonb(r)->>'submitted_by' AS submitted_by,
              COALESCE((SELECT full_name FROM core_schema.employees WHERE tenant_id=$1 AND user_id=$3 AND deleted_at IS NULL LIMIT 1),
                       (SELECT full_name FROM core_schema.users WHERE id=$3)) AS actor_name
         FROM hrm_schema.${HRM_REQUEST_TABLES[input.kind]} r
         LEFT JOIN core_schema.employees e ON e.tenant_id=r.tenant_id AND e.id=r.employee_id
        WHERE r.tenant_id=$1 AND r.id=$2`,
      [input.tenant, input.id, input.actor],
    )
  ).rows[0] as { user_id: string | null; submitted_by: string | null; actor_name: string | null } | undefined;
  const actorName = people?.actor_name?.trim() || 'Người duyệt';
  const comment = (
    await db.query(
      `INSERT INTO hrm_schema.request_comments (tenant_id,request_kind,request_id,author_user_id,author_name,kind,decision,body)
       VALUES ($1,$2,$3,$4,$5,'DECISION','UNAPPROVE',$6) RETURNING id`,
      [input.tenant, input.kind, input.id, input.actor, actorName, `Hủy phê duyệt, đơn về chờ duyệt. Lý do: ${input.reason}`.slice(0, 4000)],
    )
  ).rows[0] as { id: string };
  const recipients = [people?.user_id, people?.submitted_by].filter(
    (userId): userId is string => Boolean(userId) && userId !== input.actor,
  );
  if (!recipients.length) return;
  const label = KIND_LABELS[input.kind] ?? '';
  const excerpt = input.reason.length > 160 ? `${input.reason.slice(0, 159)}…` : input.reason;
  await emitHrmEvent(db, input.tenant, HRM_REQUEST_REOPENED, input.id, {
    requestId: input.id,
    requestKind: input.kind,
    actorUserId: input.actor,
    recipientUserIds: [...new Set(recipients)],
    summary: `Đơn ${label} của bạn đã được hủy phê duyệt và chuyển về chờ duyệt: ${excerpt}`,
    deepLink: `/modules/hrm/requests?request=${encodeURIComponent(input.id)}&comment=${encodeURIComponent(comment.id)}`,
  });
}

/** Báo người nộp: đơn đã duyệt được hủy phê duyệt và về chờ duyệt. */
export const HRM_REQUEST_REOPENED = 'hrm.request.reopened';

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';
const REVERSIBLE_KINDS = new Set(['leave', 'ot', 'business_trip', 'correction', 'advance', 'absence']);

/** Mời người gửi đơn lập đơn mới, form điền sẵn từ đơn đã huỷ hiệu lực. */
export const HRM_REQUEST_ADJUSTMENT_REQUESTED = 'hrm.request.adjustment_requested';
/** Không huỷ hiệu lực được đơn theo yêu cầu của module khác: báo người yêu cầu đối soát. */
export const HRM_REQUEST_REVERSAL_FAILED = 'hrm.request.reversal_failed';
/** Workspace nhờ huỷ hiệu lực đơn từ của dự án (đơn không chạy qua Quy trình). */
export const WORKSPACE_PROJECT_REQUEST_REVERSAL_REQUESTED =
  'workspace.project_request.reversal_requested';

const REQUEST_LABELS: Readonly<Record<string, string>> = {
  leave: 'Đơn nghỉ phép',
  ot: 'Đơn làm thêm giờ',
  business_trip: 'Đơn công tác',
  correction: 'Đơn giải trình công',
  advance: 'Đơn tạm ứng',
  absence: 'Đơn vắng mặt',
};

export function hrmAdjustmentLaunchUrl(kind: string, requestId: string): string {
  return `/modules/hrm/requests?adjust=${encodeURIComponent(`${kind}:${requestId}`)}`;
}

/** Đơn đứng sau hồ sơ Procedure: `sourceId` của hồ sơ chính là `procedure_links.id`. */
async function linkedRequest(db: Pick<PoolClient, 'query'>, tenant: string, linkId: string) {
  if (!uuid.test(linkId)) return undefined;
  return (
    await db.query<{ request_kind: HrmRequestKind; request_id: string; revision: number }>(
      'SELECT request_kind,request_id,revision FROM hrm_schema.procedure_links WHERE tenant_id=$1 AND id=$2',
      [tenant, linkId],
    )
  ).rows[0];
}

/** Liên kết thuộc lần gửi cũ hơn lần gửi hiện tại của đơn (đơn đã chạy lại quy trình sau khi hủy phê duyệt). */
async function staleLink(
  db: Pick<PoolClient, 'query'>,
  tenant: string,
  link: { request_kind: HrmRequestKind; request_id: string; revision: number },
) {
  const table = HRM_REQUEST_TABLES[link.request_kind];
  if (!table) return false;
  const row = (
    await db.query(`SELECT to_jsonb(r)->>'revision' AS revision FROM hrm_schema.${table} r WHERE tenant_id=$1 AND id=$2`, [
      tenant,
      link.request_id,
    ])
  ).rows[0] as { revision: string | null } | undefined;
  return Boolean(row?.revision) && Number(row?.revision) > Number(link.revision);
}

/** Đơn đã được hủy phê duyệt và chưa được duyệt lại sau đó (lần hủy gần nhất vẫn là kết quả hiện tại). */
async function priorReversal(
  db: Pick<PoolClient, 'query'>,
  tenant: string,
  kind: string,
  id: string,
) {
  const reversal = await latestReversal(db, tenant, kind, id);
  if (!reversal) return false;
  const table = HRM_REQUEST_TABLES[kind as HrmRequestKind];
  const row = table
    ? ((await db.query(`SELECT status, approved_at FROM hrm_schema.${table} WHERE tenant_id=$1 AND id=$2`, [tenant, id]))
        .rows[0] as Record<string, unknown> | undefined)
    : undefined;
  return !row || reversalStillCurrent(row, reversal);
}

/** Hồ sơ quy trình mới của đơn vừa về chờ duyệt: khởi tạo sau khi ghi xong; lỗi thì để đồng bộ nền thử lại. */
async function startReopenedProcedure(pool: Pool, tenant: string, reversal: RequestReversal | undefined) {
  if (!reversal?.startLinkId) return;
  try {
    await startHrmProcedure(pool, reversal.startLinkId, tenant);
  } catch {
    /* liên kết ở START_PENDING/FAILED: syncEmployeeProcedureResults và bộ đồng bộ nền khởi tạo lại */
  }
}

function businessMessage(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  if (typeof body === 'string') return body;
  const message = (body as { message?: unknown }).message;
  return typeof message === 'string' ? message : error.message;
}

async function emitHrmEvent(
  db: Pick<PoolClient, 'query'>,
  tenant: string,
  type: string,
  aggregateId: string,
  payload: Record<string, unknown>,
) {
  const event = createIntegrationEvent({
    id: randomUUID(),
    type,
    version: 1,
    tenantId: tenant,
    source: 'hrm',
    correlationId: aggregateId,
    payload,
  });
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1,'hrm-request',$2,$3,$4,$5::jsonb,$6)`,
    [event.id, aggregateId, event.type, event.version, JSON.stringify(event), event.occurredAt],
  );
}

/** Người gửi đơn (tài khoản của nhân viên) — người nhận lời mời lập đơn điều chỉnh. */
async function requesterOf(db: Pick<PoolClient, 'query'>, tenant: string, kind: string, id: string) {
  const table = HRM_REQUEST_TABLES[kind as HrmRequestKind];
  if (!table) return undefined;
  return (
    await db.query<{ user_id: string | null; approved_by: string | null }>(
      `SELECT e.user_id, r.approved_by FROM hrm_schema.${table} r
         JOIN core_schema.employees e ON e.tenant_id=r.tenant_id AND e.id=r.employee_id
        WHERE r.tenant_id=$1 AND r.id=$2`,
      [tenant, id],
    )
  ).rows[0];
}

async function emitAdjustment(
  db: Pick<PoolClient, 'query'>,
  tenant: string,
  kind: string,
  id: string,
  reason: string,
  actorUserId: string,
) {
  const requester = await requesterOf(db, tenant, kind, id);
  if (!requester?.user_id) return;
  await emitHrmEvent(db, tenant, HRM_REQUEST_ADJUSTMENT_REQUESTED, id, {
    requestKind: kind,
    requestId: id,
    title: `${REQUEST_LABELS[kind] ?? 'Đơn'} đã bị hủy phê duyệt và hủy hẳn, cần gửi đơn điều chỉnh`,
    reason,
    requesterUserId: requester.user_id,
    launchUrl: hrmAdjustmentLaunchUrl(kind, id),
    actorUserId,
  });
}

/**
 * Chạy thử đúng các bước huỷ của đơn trong một transaction rồi ROLLBACK —
 * cùng một bộ luật với lúc huỷ thật (kỳ công/kỳ lương đã chốt, tạm ứng đã
 * giải ngân...), không có bản sao luật.
 */
async function dryRun(
  pool: Pool,
  tenant: string,
  resolve: (db: PoolClient) => Promise<{ kind: HrmRequestKind; id: string; stale?: boolean } | string>,
): Promise<{ allowed: boolean; reason?: string; approverUserIds?: string[] }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const target = await resolve(client);
    if (typeof target === 'string') return { allowed: false, reason: target };
    if (target.stale) return { allowed: true, approverUserIds: [] };
    const requester = await requesterOf(client, tenant, target.kind, target.id);
    const approverUserIds = requester?.approved_by ? [requester.approved_by] : [];
    if (await priorReversal(client, tenant, target.kind, target.id))
      return { allowed: true, approverUserIds };
    await reverseApprovedRequest(
      client,
      tenant,
      SYSTEM_ACTOR,
      target.kind,
      target.id,
      null,
      'Kiểm tra trước khi huỷ hiệu lực',
      { prepareProcedure: false },
    );
    return { allowed: true, approverUserIds };
  } catch (error) {
    const reason = businessMessage(error);
    if (reason) return { allowed: false, reason: `Đơn HRM: ${reason}` };
    throw error;
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** Procedure hỏi trước khi huỷ hiệu lực hồ sơ đứng sau một đơn HRM. */
export function checkLinkedReversal(pool: Pool, tenant: string, linkId: string) {
  return dryRun(pool, tenant, async (db) => {
    const link = await linkedRequest(db, tenant, linkId);
    if (!link) return 'Không tìm thấy đơn HRM của hồ sơ này.';
    // Hồ sơ của lần gửi cũ: đơn đã hủy phê duyệt và đang chạy lần gửi mới, hủy hồ sơ cũ không đụng tới đơn.
    if (await staleLink(db, tenant, link)) return { kind: link.request_kind, id: link.request_id, stale: true };
    return { kind: link.request_kind, id: link.request_id };
  });
}

/**
 * Workspace hỏi trước khi gửi yêu cầu huỷ đơn từ của dự án. Đơn chạy qua Quy
 * trình phải huỷ từ hồ sơ (Quy trình lan sang HRM), không huỷ thẳng ở đây.
 */
export function checkRequestReversal(pool: Pool, tenant: string, kindValue: string, id: string) {
  return dryRun(pool, tenant, async (db) => {
    if (!REVERSIBLE_KINDS.has(kindValue) || !uuid.test(id))
      return 'Loại đơn này không hủy phê duyệt được; cần lập đơn điều chỉnh mới.';
    const procedure = (
      await db.query<{ instance_code: string | null }>(
        `SELECT instance_code FROM hrm_schema.procedure_links
          WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 AND instance_id IS NOT NULL
          ORDER BY revision DESC LIMIT 1`,
        [tenant, kindValue, id],
      )
    ).rows[0];
    if (procedure)
      return `Đơn chạy qua quy trình ${procedure.instance_code ?? ''}; cần huỷ hiệu lực hồ sơ quy trình.`.replace('  ', ' ');
    return { kind: kindValue as HrmRequestKind, id };
  });
}

interface ReversedPayload {
  readonly instanceId?: string;
  readonly instanceCode?: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly reason?: string;
  readonly reversedBy?: string;
  readonly adjustmentRequested?: boolean;
}

/**
 * Huỷ hiệu lực đơn theo yêu cầu của module khác. Idempotent: đơn đã huỷ thì
 * bỏ qua. Luật nghiệp vụ chặn (chốt kỳ sau lúc kiểm trước) không tự hết khi
 * thử lại, nên ghi nhật ký, báo người yêu cầu (`hrm.request.reversal_failed`)
 * rồi ack, không lặp vô hạn.
 */
async function reverseForModule(
  pool: Pool,
  tenant: string,
  input: {
    readonly kind: HrmRequestKind;
    readonly id: string;
    readonly actor: string;
    readonly reason: string;
    readonly createAdjustment: boolean;
    readonly failure: Record<string, unknown>;
  },
): Promise<void> {
  try {
    const reversal = await hrmTransaction(pool, async (db) => {
      if (await priorReversal(db, tenant, input.kind, input.id)) return undefined;
      const done = await reverseApprovedRequest(db, tenant, input.actor, input.kind, input.id, null, input.reason);
      // Đơn về chờ duyệt thì không mời lập đơn mới; chỉ đơn bị hủy hẳn (cách cũ) mới cần.
      if (input.createAdjustment && done.outcome !== 'PENDING')
        await emitAdjustment(db, tenant, input.kind, input.id, input.reason, input.actor);
      return done;
    });
    await startReopenedProcedure(pool, tenant, reversal);
  } catch (error) {
    const message = businessMessage(error);
    if (!message) throw error;
    await hrmTransaction(pool, async (db) => {
      await lifecycleAudit(db, tenant, input.actor, 'REQUEST_EFFECT_REVERSAL_FAILED', input.id, {
        kind: input.kind,
        reason: message,
        ...input.failure,
      });
      await emitHrmEvent(db, tenant, HRM_REQUEST_REVERSAL_FAILED, input.id, {
        requestKind: input.kind,
        requestId: input.id,
        reason: `Đơn HRM: ${message}`,
        recipientUserIds: [input.actor],
        ...input.failure,
      });
    });
  }
}

/** Procedure đã huỷ hiệu lực hồ sơ → HRM huỷ hiệu lực đơn đứng sau. */
export async function receiveHrmProcedureReversal(
  pool: Pool,
  tenant: string,
  event: IntegrationEventEnvelope,
): Promise<void> {
  const payload = event.payload as ReversedPayload;
  if (
    event.type !== 'procedure.instance.reversed' ||
    event.source !== 'procedure-engine' ||
    event.tenantId !== tenant ||
    payload?.sourceType !== 'hrm_request' ||
    !payload.sourceId
  )
    return;
  const link = await linkedRequest(pool, tenant, payload.sourceId);
  if (!link) return;
  // Hồ sơ của một lần gửi cũ (đơn đã hủy phê duyệt và chạy lại quy trình bằng liên kết mới): không đụng tới đơn hiện tại.
  if (await staleLink(pool, tenant, link)) return;
  const actor =
    payload.reversedBy && uuid.test(payload.reversedBy)
      ? payload.reversedBy
      : SYSTEM_ACTOR;
  await reverseForModule(pool, tenant, {
    kind: link.request_kind,
    id: link.request_id,
    actor,
    reason: `Hồ sơ ${payload.instanceCode ?? ''} bị huỷ hiệu lực: ${payload.reason ?? ''}`.trim(),
    createAdjustment: payload.adjustmentRequested === true,
    failure: { instanceId: payload.instanceId, eventId: event.id },
  });
}

interface ProjectRequestReversalPayload {
  readonly projectRequestId?: string;
  readonly code?: string;
  readonly sourceModule?: string;
  readonly requestKind?: string;
  readonly requestId?: string;
  readonly instanceId?: string;
  readonly reason?: string;
  readonly createAdjustment?: boolean;
  readonly requestedBy?: string;
}

/**
 * Workspace nhờ huỷ hiệu lực đơn từ của dự án. Đơn chạy qua Quy trình
 * (`instanceId`) do Quy trình xử lý rồi lan về đây; HRM chỉ nhận đơn thuần HRM.
 */
export async function receiveWorkspaceReversalRequest(
  pool: Pool,
  tenant: string,
  event: IntegrationEventEnvelope,
): Promise<void> {
  const payload = event.payload as ProjectRequestReversalPayload;
  if (
    event.type !== WORKSPACE_PROJECT_REQUEST_REVERSAL_REQUESTED ||
    event.source !== 'workspace' ||
    event.tenantId !== tenant ||
    payload?.sourceModule !== 'hrm' ||
    payload.instanceId ||
    !payload.requestId ||
    !uuid.test(payload.requestId) ||
    !REVERSIBLE_KINDS.has(String(payload.requestKind))
  )
    return;
  const actor =
    payload.requestedBy && uuid.test(payload.requestedBy) ? payload.requestedBy : SYSTEM_ACTOR;
  await reverseForModule(pool, tenant, {
    kind: payload.requestKind as HrmRequestKind,
    id: payload.requestId,
    actor,
    reason: `Đơn ${payload.code ?? ''} của dự án bị huỷ hiệu lực: ${payload.reason ?? ''}`.trim(),
    createAdjustment: payload.createAdjustment === true,
    failure: { projectRequestId: payload.projectRequestId, eventId: event.id },
  });
}

/** HRM → Procedure: đơn chạy qua quy trình vừa bị huỷ hiệu lực ngay trong HRM. */
export const HRM_REQUEST_REVERSED = 'hrm.request.reversed';

/**
 * Người duyệt huỷ hiệu lực đơn ngay trong HRM. Đơn chạy qua Quy trình thì hỏi
 * Quy trình trước (vật tư đã xuất… chặn hẳn), rồi phát `hrm.request.reversed`
 * trong cùng transaction để Quy trình huỷ hiệu lực hồ sơ theo. Quy trình báo
 * lại `procedure.instance.reversed`; HRM thấy đơn đã huỷ nên bỏ qua.
 */
export async function reverseRequestByUser(
  pool: Pool,
  tenant: string,
  input: {
    readonly actor: string;
    readonly kind: HrmRequestKind;
    readonly id: string;
    readonly expectedUpdatedAt: string;
    readonly reason: string;
  },
) {
  const link = (
    await pool.query<{ instance_id: string; instance_code: string | null }>(
      `SELECT instance_id::text, instance_code FROM hrm_schema.procedure_links
        WHERE tenant_id=$1 AND request_kind=$2 AND request_id=$3 AND instance_id IS NOT NULL
        ORDER BY revision DESC LIMIT 1`,
      [tenant, input.kind, input.id],
    )
  ).rows[0];
  if (link) {
    const check = await fetchProcedureReversalCheck(tenant, link.instance_id);
    if (!check.allowed)
      throw new ConflictException(
        `Không hủy phê duyệt được: ${check.reason ?? 'Quy trình không cho phép huỷ hồ sơ của đơn.'}`,
      );
  }
  const result = await hrmTransaction(pool, async (db) => {
    const prior = await priorReversal(db, tenant, input.kind, input.id);
    const reversal = await reverseApprovedRequest(
      db,
      tenant,
      input.actor,
      input.kind,
      input.id,
      input.expectedUpdatedAt,
      input.reason,
    );
    if (link && !prior)
      await emitHrmEvent(db, tenant, HRM_REQUEST_REVERSED, input.id, {
        requestKind: input.kind,
        requestId: input.id,
        instanceId: link.instance_id,
        instanceCode: link.instance_code,
        reason: input.reason,
        reversedBy: input.actor,
      });
    return reversal;
  });
  await startReopenedProcedure(pool, tenant, result);
  return result;
}
