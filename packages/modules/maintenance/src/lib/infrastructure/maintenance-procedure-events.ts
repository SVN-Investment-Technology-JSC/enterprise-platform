import { inTransaction } from '@enterprise-platform/adapter-database';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { assigneeLabelFrom } from '../domain/procedure-tracking.js';
import { isUuid } from '../domain/uuid.js';
import { maintenanceOccurrenceEvent } from './maintenance-notification-events.js';
import { writeMaintenanceOutbox } from './maintenance-outbox.js';
import { writeOccurrenceEvent } from '../application/occurrence-events.js';

type Row = QueryResultRow & Record<string, unknown>;

/** Sự kiện của Quy trình mà Bảo trì nghe để giữ bản chiếu hồ sơ trên phiếu. */
export const MAINTENANCE_PROCEDURE_EVENT_TYPES = [
  'procedure.instance.started',
  'procedure.instance.step_changed',
  'procedure.instance.completed',
  'procedure.instance.reversed',
] as const;

/** `applied`: đã ghi; `ignored`: không thuộc phiếu bảo trì, hồ sơ cũ, sự kiện cũ hoặc đã xử lý rồi; `not_ready`: DB chưa chạy migration 0012. */
export type ProcedureEventOutcome = 'applied' | 'ignored' | 'not_ready';

export function isMaintenanceProcedureEvent(type: string): boolean {
  return (MAINTENANCE_PROCEDURE_EVENT_TYPES as readonly string[]).includes(type);
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const date = (value: unknown): Date | undefined => {
  const parsed = typeof value === 'string' || value instanceof Date ? new Date(value) : undefined;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined;
};

/** Đích của sự kiện: id phiếu (uuid) khi hồ sơ thuộc một phiếu bảo trì, ngược lại `undefined` (bỏ qua êm). */
function occurrenceIdOf(payload: Record<string, unknown>): string | undefined {
  const fromSource = payload['sourceType'] === 'maintenance_occurrence' ? payload['sourceId'] : undefined;
  const candidate = fromSource ?? payload['occurrenceId'];
  return isUuid(candidate) ? candidate : undefined;
}

const sameId = (left: unknown, right: unknown): boolean =>
  typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();

const LOCK_OCCURRENCE = `SELECT o.id, o.code, o.status, o.assignee_id, o.created_by, o.procedure_instance_id,
        o.procedure_instance_code, o.procedure_status, o.procedure_attempt, o.procedure_last_sequence, o.completion_mode,
        COALESCE(o.title, s.title) AS title
   FROM maintenance_schema.occurrences o
   LEFT JOIN maintenance_schema.schedules s ON s.id = o.schedule_id
  WHERE o.id = $1
    FOR UPDATE OF o`;

/** Trạng thái bước cho biết hồ sơ đang chạy tiếp (không phải kết thúc). */
const RUNNING_STEP_STATUSES = new Set(['active', 'ready', 'pending', 'in_progress', 'returned']);

/**
 * Áp một sự kiện của Quy trình lên phiếu bảo trì. Chạy lặp an toàn: sự kiện giao lại không nhân đôi dòng lịch sử (khoá
 * dedupe trong cùng transaction với thay đổi) và không áp lại bản chiếu. Chỉ chạm phiếu đúng hồ sơ hiện tại; hồ sơ của
 * lần gửi trước hay hồ sơ của module khác bị bỏ qua.
 */
export async function applyProcedureEvent(
  pool: Pool,
  tenantId: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<ProcedureEventOutcome> {
  if (!isMaintenanceProcedureEvent(type)) return 'ignored';
  const occurrenceId = occurrenceIdOf(payload);
  const instanceId = text(payload['instanceId']);
  if (!occurrenceId || !isUuid(instanceId)) return 'ignored';

  const ready = (
    await pool.query<{ relation: string | null }>(
      `SELECT to_regclass('maintenance_schema.occurrence_events')::text AS relation`,
    )
  ).rows[0]?.relation;
  if (!ready) {
    // DB chưa có migration 0012: `started` vẫn phải gắn hồ sơ như trước để phiếu không kẹt.
    if (type !== 'procedure.instance.started') return 'not_ready';
    const legacy = await pool.query(
      `UPDATE maintenance_schema.occurrences SET status='generated',procedure_instance_id=$2,procedure_instance_code=$3,failure_reason=NULL WHERE id=$1 AND status IN ('dispatch_pending','failed')`,
      [occurrenceId, instanceId, payload['instanceCode'] ?? null],
    );
    return (legacy.rowCount ?? 0) > 0 ? 'applied' : 'ignored';
  }

  if (type === 'procedure.instance.started') return started(pool, occurrenceId, instanceId, payload);
  return inTransaction(pool, async (client) => {
    const row = (await client.query<Row>(LOCK_OCCURRENCE, [occurrenceId])).rows[0];
    // Phiếu không còn, hoặc đã sang hồ sơ khác (gửi lại) / chưa gắn hồ sơ này: sự kiện này không còn nói về phiếu.
    if (!row || !sameId(row.procedure_instance_id, instanceId)) return 'ignored';
    if (type === 'procedure.instance.step_changed') return stepChanged(client, row, instanceId, payload);
    if (type === 'procedure.instance.completed') return finished(client, tenantId, row, instanceId, payload);
    return reversed(client, tenantId, row, instanceId, payload);
  });
}

/** Hồ sơ vừa mở: gắn vào phiếu (nếu đường gửi trực tiếp chưa kịp), đặt bản chiếu 'running' và ghi 'dispatched'. */
async function started(
  pool: Pool,
  occurrenceId: string,
  instanceId: string,
  payload: Record<string, unknown>,
): Promise<ProcedureEventOutcome> {
  const code = text(payload['instanceCode']) ?? '';
  const result = await pool.query(
    `WITH updated AS (
       UPDATE maintenance_schema.occurrences
          SET status = 'generated', procedure_instance_id = $2::uuid, procedure_instance_code = $3::text,
              failure_reason = NULL, procedure_status = 'running', procedure_last_sequence = 0, procedure_updated_at = now()
        WHERE id = $1::uuid AND status IN ('dispatch_pending', 'failed')
          -- Hồ sơ của lần gửi trước đến muộn (đã được ghi ở dòng 'resubmitted') không được gắn vào lần gửi mới.
          AND NOT EXISTS (
            SELECT 1 FROM maintenance_schema.occurrence_events e
             WHERE e.occurrence_id = $1::uuid AND e.type = 'resubmitted' AND e.detail ->> 'previousInstanceId' = $2::text)
    RETURNING id, procedure_attempt)
     INSERT INTO maintenance_schema.occurrence_events (id, occurrence_id, type, summary, detail, dedupe_key)
     SELECT gen_random_uuid(), id, 'dispatched',
            'Đã mở hồ sơ Quy trình ' || $3::text || CASE WHEN procedure_attempt > 1 THEN ' (lần ' || procedure_attempt || ')' ELSE '' END,
            jsonb_build_object('instanceId', $2::text, 'instanceCode', $3::text, 'attempt', procedure_attempt),
            'dispatched:' || $2::text
       FROM updated
     ON CONFLICT DO NOTHING`,
    [occurrenceId, instanceId, code],
  );
  // Đường gửi trực tiếp có thể đã gắn hồ sơ trước: câu lệnh không đổi gì thì sự kiện này chỉ là xác nhận.
  return (result.rowCount ?? 0) > 0 ? 'applied' : 'ignored';
}

async function stepChanged(
  client: PoolClient,
  row: Row,
  instanceId: string,
  payload: Record<string, unknown>,
): Promise<ProcedureEventOutcome> {
  // Phiếu đã đóng thì không còn đổi bước nào cần ghi.
  if (row.status === 'completed') return 'ignored';
  const sequence = Number(payload['sequence']);
  const hasSequence = Number.isFinite(sequence) && sequence > 0;
  if (hasSequence && sequence <= Number(row.procedure_last_sequence ?? 0)) return 'ignored';

  const stepName = text(payload['stepName']);
  const label = assigneeLabelFrom(payload['assigneeLabels'], payload['assignees']);
  const code = text(payload['instanceCode']) ?? text(row.procedure_instance_code) ?? '';
  const occurredAt = date(payload['occurredAt']);
  const stepStatus = text(payload['status']);

  const inserted = await writeOccurrenceEvent(client, {
    occurrenceId: String(row.id),
    type: 'procedure_step_changed',
    summary: `Hồ sơ ${code} sang bước “${stepName ?? '—'}”${label ? `, chờ ${label}` : ''}`,
    detail: { instanceId, instanceCode: code, stepId: payload['stepId'], stepName, assigneeLabel: label, sequence: hasSequence ? sequence : undefined },
    dedupeKey: `step:${instanceId}:${hasSequence ? sequence : `${String(payload['stepId'] ?? '')}:${occurredAt?.toISOString() ?? ''}`}`,
    at: occurredAt,
  });
  if (!inserted) return 'ignored';

  // Bước báo "đang chạy tiếp" mới đưa bản chiếu từ trạng thái kết thúc (từ chối, huỷ...) về 'running'.
  const current = row.procedure_status == null ? 'running' : String(row.procedure_status);
  const resumes = stepStatus !== undefined && RUNNING_STEP_STATUSES.has(stepStatus);
  const nextStatus = current === 'running' || resumes ? 'running' : current;
  await client.query(
    `UPDATE maintenance_schema.occurrences
        SET procedure_step_name = COALESCE($2::varchar, procedure_step_name),
            procedure_assignee_label = $3::varchar,
            procedure_status = $4::varchar,
            procedure_rejection_reason = CASE WHEN $4::varchar = 'running' THEN NULL ELSE procedure_rejection_reason END,
            procedure_last_sequence = GREATEST(procedure_last_sequence, $5::bigint),
            procedure_updated_at = now()
      WHERE id = $1`,
    [row.id, stepName ?? null, label ?? null, nextStatus, hasSequence ? sequence : 0],
  );
  return 'applied';
}

/** Hồ sơ rời trạng thái running: hoàn thành thì đóng phiếu; từ chối hoặc huỷ thì phiếu quay lại mở. */
async function finished(
  client: PoolClient,
  tenantId: string,
  row: Row,
  instanceId: string,
  payload: Record<string, unknown>,
): Promise<ProcedureEventOutcome> {
  const status = payload['status'];
  if (status !== 'completed' && status !== 'rejected' && status !== 'cancelled') return 'ignored';
  // Hồ sơ bị thay bằng hồ sơ khác (Quy trình tự thay thế): không phải kết thúc nghiệp vụ của phiếu.
  if (status === 'cancelled' && text(payload['replacedByInstanceId'])) return 'ignored';

  const occurrenceId = String(row.id);
  const code = text(payload['instanceCode']) ?? text(row.procedure_instance_code) ?? '';
  const actorId = isUuid(payload['actorId']) ? payload['actorId'] : undefined;
  const actorName = text(payload['actorName']);
  const reason = text(payload['reason']);
  const finalStep = text(payload['finalStepName']);
  const at = date(payload['completedAt']);
  const detail = { instanceId, instanceCode: code, attempt: Number(row.procedure_attempt ?? 1), reason, stepName: finalStep };
  const closed = row.status === 'completed';
  const title = row.title ? String(row.title) : 'Phiếu bảo trì';
  const notify = {
    occurrenceId,
    code: row.code ? String(row.code) : undefined,
    title,
    assigneeUserId: row.assignee_id ? String(row.assignee_id) : undefined,
    actorUserId: actorId,
    recipientUserIds: row.created_by ? [String(row.created_by)] : [],
  };

  if (status === 'completed') {
    const inserted = await writeOccurrenceEvent(client, {
      occurrenceId,
      type: 'procedure_completed',
      actorId,
      actorName,
      summary: `Hồ sơ ${code} hoàn thành${actorName ? `, ${actorName} xác nhận` : ''}`,
      detail,
      dedupeKey: `completed:${instanceId}:completed`,
      at,
    });
    if (!inserted) return 'ignored';
    const note = `Hoàn thành theo hồ sơ Quy trình ${code}`;
    // Đã đóng tay trước đó thì chỉ cập nhật bản chiếu, không đóng lần nữa.
    const result = await client.query(
      `UPDATE maintenance_schema.occurrences
          SET status = 'completed', completed_at = COALESCE($2::timestamptz, now()), completed_by = $3::uuid,
              completed_by_name = $4::varchar, completion_note = $5::text, completion_mode = 'procedure',
              procedure_status = 'completed', procedure_step_name = COALESCE($6::varchar, procedure_step_name),
              procedure_assignee_label = NULL, procedure_steps_done = COALESCE(procedure_steps_total, procedure_steps_done),
              procedure_rejection_reason = NULL, procedure_updated_at = now()
        WHERE id = $1 AND status <> 'completed'`,
      [occurrenceId, at ?? null, actorId ?? null, actorName ?? null, note, finalStep ?? null],
    );
    if ((result.rowCount ?? 0) === 0) {
      await client.query(
        `UPDATE maintenance_schema.occurrences SET procedure_status = 'completed', procedure_assignee_label = NULL, procedure_updated_at = now() WHERE id = $1`,
        [occurrenceId],
      );
      return 'applied';
    }
    await writeOccurrenceEvent(client, {
      occurrenceId,
      type: 'completed',
      actorId,
      actorName,
      summary: `Phiếu hoàn thành theo hồ sơ Quy trình ${code}`,
      detail: { completionMode: 'procedure', instanceId, instanceCode: code },
      dedupeKey: `closed:${instanceId}`,
      at,
    });
    await writeMaintenanceOutbox(client, tenantId, maintenanceOccurrenceEvent('completed', notify));
    return 'applied';
  }

  const label = status === 'rejected' ? 'bị từ chối' : 'bị huỷ';
  const by = actorName ? ` bởi ${actorName}` : '';
  const summary = `Hồ sơ ${code} ${label}${by}${finalStep ? ` ở bước “${finalStep}”` : ''}${reason ? `: ${reason}` : ''}`;
  const inserted = await writeOccurrenceEvent(client, {
    occurrenceId,
    type: status === 'rejected' ? 'procedure_rejected' : 'procedure_cancelled',
    actorId,
    actorName,
    summary,
    detail,
    dedupeKey: `completed:${instanceId}:${status}`,
    at,
  });
  if (!inserted) return 'ignored';
  await client.query(
    `UPDATE maintenance_schema.occurrences
        SET procedure_status = $2, procedure_rejection_reason = $3::text,
            procedure_step_name = COALESCE($4::varchar, procedure_step_name),
            procedure_assignee_label = NULL, procedure_updated_at = now()
      WHERE id = $1`,
    [occurrenceId, status, reason ?? null, finalStep ?? null],
  );
  // Phiếu đã đóng (đóng tay có lý do) thì không mở lại; chỉ ghi nhận hồ sơ bị từ chối.
  if (closed) return 'applied';
  await writeOccurrenceEvent(client, {
    occurrenceId,
    type: 'reopened',
    summary: `Phiếu mở lại để xử lý${reason ? ` theo lý do: ${reason}` : ''}. Có thể gửi lại Quy trình sau khi sửa.`,
    detail: { instanceId, instanceCode: code, procedureStatus: status },
    dedupeKey: `reopened:${instanceId}:${status}`,
    at,
  });
  await writeMaintenanceOutbox(
    client,
    tenantId,
    maintenanceOccurrenceEvent('reopened', {
      ...notify,
      summary: `Hồ sơ Quy trình ${code} ${label}${reason ? `: ${reason}` : ''}. Phiếu đã mở lại để xử lý.`.slice(0, 1000),
    }),
  );
  return 'applied';
}

/** Hồ sơ đã hoàn thành bị huỷ hiệu lực: phiếu do hồ sơ đóng thì mở lại. */
async function reversed(
  client: PoolClient,
  tenantId: string,
  row: Row,
  instanceId: string,
  payload: Record<string, unknown>,
): Promise<ProcedureEventOutcome> {
  const occurrenceId = String(row.id);
  const code = text(payload['instanceCode']) ?? text(row.procedure_instance_code) ?? '';
  const reason = text(payload['reason']) ?? text(payload['reversalReason']);
  const actorName = text(payload['actorName']) ?? text(payload['reversedByName']);
  const inserted = await writeOccurrenceEvent(client, {
    occurrenceId,
    type: 'procedure_reversed',
    actorId: isUuid(payload['reversedBy']) ? payload['reversedBy'] : isUuid(payload['actorId']) ? payload['actorId'] : undefined,
    actorName,
    summary: `Hồ sơ ${code} bị huỷ hiệu lực${actorName ? ` bởi ${actorName}` : ''}${reason ? `: ${reason}` : ''}`,
    detail: { instanceId, instanceCode: code, reason },
    dedupeKey: `reversed:${instanceId}`,
    at: date(payload['reversedAt']) ?? date(payload['occurredAt']),
  });
  if (!inserted) return 'ignored';
  await client.query(
    `UPDATE maintenance_schema.occurrences
        SET procedure_status = 'reversed', procedure_assignee_label = NULL,
            procedure_rejection_reason = COALESCE($2::text, procedure_rejection_reason), procedure_updated_at = now()
      WHERE id = $1`,
    [occurrenceId, reason ?? null],
  );
  // Chỉ phiếu do HỒ SƠ đóng mới mở lại; phiếu quản trị đóng tay giữ nguyên.
  if (row.status !== 'completed' || row.completion_mode !== 'procedure') return 'applied';
  await client.query(
    `UPDATE maintenance_schema.occurrences
        SET status = 'generated', completed_at = NULL, completed_by = NULL, completed_by_name = NULL,
            completion_note = NULL, completion_mode = NULL
      WHERE id = $1`,
    [occurrenceId],
  );
  await writeOccurrenceEvent(client, {
    occurrenceId,
    type: 'reopened',
    summary: `Phiếu mở lại vì hồ sơ ${code} bị huỷ hiệu lực${reason ? `: ${reason}` : ''}`,
    detail: { instanceId, instanceCode: code },
    dedupeKey: `reopened:${instanceId}:reversed`,
  });
  await writeMaintenanceOutbox(
    client,
    tenantId,
    maintenanceOccurrenceEvent('reopened', {
      occurrenceId,
      code: row.code ? String(row.code) : undefined,
      title: row.title ? String(row.title) : 'Phiếu bảo trì',
      assigneeUserId: row.assignee_id ? String(row.assignee_id) : undefined,
      recipientUserIds: row.created_by ? [String(row.created_by)] : [],
      summary: `Hồ sơ Quy trình ${code} bị huỷ hiệu lực${reason ? `: ${reason}` : ''}. Phiếu đã mở lại.`.slice(0, 1000),
    }),
  );
  return 'applied';
}
