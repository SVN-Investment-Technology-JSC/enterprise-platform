import { randomUUID } from 'node:crypto';
import {
  WORKSPACE_CHAT_REMINDER_DUE_EVENT,
  nextWorkspaceChatReminderOccurrence,
  workspaceChatReminderLink,
  type WorkspaceChatReminderDuePayload,
  type WorkspaceChatReminderRepeat,
} from '@enterprise-platform/contracts-workspace';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import { MESSAGE_FIELDS, messageCipher, sealOutboxEnvelope } from '@enterprise-platform/contracts-integration/message-crypto';
import type { Pool, PoolClient } from 'pg';

/** Phần của `pg.Pool` mà bộ quét cần. */
export type WorkspaceChatReminderPool = Pick<Pool, 'query' | 'connect'>;

/** Mỗi lần quét xử lý tối đa chừng này nhắc, để một tenant dày không giữ worker quá lâu (phần còn lại đợi lần quét sau). */
const MAX_PER_SWEEP = 200;

export interface WorkspaceChatReminderSweepResult {
  /** Số sự kiện nhắc đã ghi vào outbox. */
  readonly reminders: number;
}

interface DueRow {
  id: string;
  entity_type: 'work_item' | 'project';
  entity_id: string;
  project_id: string;
  message_id: string | null;
  title: string;
  anchor_at: Date;
  remind_at: Date;
  repeat: WorkspaceChatReminderRepeat;
  audience: 'SELF' | 'ALL';
  created_by: string;
  created_by_name: string;
  project_code: string | null;
  work_item_code: string | null;
  work_item_title: string | null;
}

/** Bảng nhắc hẹn (migration workspace 0047) đã có chưa. Worker gọi trước khi quét để tenant chưa nâng cấp không báo lỗi mỗi phút. */
export async function workspaceChatReminderReady(pool: Pick<Pool, 'query'>): Promise<boolean> {
  const result = await pool.query<{ ready: boolean }>(`SELECT to_regclass('workspace_schema.chat_reminders') IS NOT NULL AS ready`);
  return result.rows[0]?.ready === true;
}

function labelOf(row: DueRow): string {
  if (row.entity_type === 'work_item') {
    return [row.work_item_code, row.work_item_title].filter(Boolean).join(' · ') || 'một công việc';
  }
  return row.project_code ? `Trao đổi chung của dự án ${row.project_code}` : 'Trao đổi chung của dự án';
}

/**
 * Quét các nhắc hẹn của trao đổi công việc/dự án đã đến giờ và phát `workspace.chat.reminder.due` vào outbox (notification-worker
 * biến thành thông báo chuông; `flushTenantOutbox` ở tick sau phát lên RabbitMQ). Cùng cách làm với `sweepChatReminders` của chat nội bộ.
 *
 * Chịu trùng và chạy song song: mỗi nhắc được khoá (`FOR UPDATE SKIP LOCKED`), dấu `fired_at` ghi cùng giao dịch với sự kiện outbox, nên
 * hai worker hay một lần quét lặp lại không gửi hai lần. Nhắc lặp được dời sang lần kế SAU bây giờ (worker ngừng lâu thì nhắc muộn một lần
 * rồi trở lại đúng nhịp, không dồn nhiều lần). Nhắc không lặp ở lại trạng thái "đã đến giờ" cho tới khi hoàn thành hoặc xoá. Công việc đã
 * bị xoá thì nhắc của nó được đóng lại, không gửi cho ai.
 */
export async function sweepWorkspaceChatReminders(
  pool: WorkspaceChatReminderPool,
  tenantId: string,
  now: Date = new Date(),
  newId: () => string = randomUUID,
): Promise<WorkspaceChatReminderSweepResult> {
  // Nạp khoá trên pool TRƯỚC khi mở giao dịch (nội dung nhắc có thể đã mã hoá khi lưu).
  const cipher = await messageCipher(pool);
  const client: PoolClient = await pool.connect();
  let reminders = 0;
  try {
    await client.query('BEGIN');
    const due = await client.query<DueRow>(
      `SELECT r.id, r.entity_type, r.entity_id, r.project_id, r.message_id, r.title, r.anchor_at, r.remind_at, r.repeat, r.audience,
              r.created_by, r.created_by_name, p.code AS project_code, w.code AS work_item_code, w.title AS work_item_title
         FROM workspace_schema.chat_reminders r
         LEFT JOIN workspace_schema.projects p ON p.id = r.project_id
         LEFT JOIN workspace_schema.work_items w ON r.entity_type = 'work_item' AND w.id = r.entity_id
        WHERE r.done_at IS NULL AND r.remind_at <= $1
          -- Dự án đã xoá mềm: không nhắc và cũng không đóng nhắc (khôi phục dự án thì nhắc chạy lại).
          AND (p.id IS NULL OR p.deleted_at IS NULL)
          AND (r.fired_at IS NULL OR r.fired_at < r.remind_at)
        ORDER BY r.remind_at
        LIMIT ${MAX_PER_SWEEP}
          FOR UPDATE OF r SKIP LOCKED`,
      [now],
    );
    for (const row of due.rows) {
      const gone = row.entity_type === 'work_item' ? row.work_item_code === null : row.project_code === null;
      if (gone) {
        await client.query(`UPDATE workspace_schema.chat_reminders SET done_at = now(), updated_at = now() WHERE id = $1`, [row.id]);
        continue;
      }
      const recipients =
        row.audience === 'ALL'
          ? await client.query<{ user_id: string }>(
              `SELECT DISTINCT pm.user_id FROM workspace_schema.project_members pm WHERE pm.project_id = $1`,
              [row.project_id],
            )
          : { rows: [{ user_id: row.created_by }] };
      const next = row.repeat === 'NONE' ? null : nextWorkspaceChatReminderOccurrence(row.anchor_at, row.repeat, now);
      await client.query(
        `UPDATE workspace_schema.chat_reminders
            SET fired_at = remind_at, remind_at = COALESCE($2::timestamptz, remind_at), updated_at = now()
          WHERE id = $1`,
        [row.id, next],
      );
      const recipientUserIds = recipients.rows.map((r) => r.user_id);
      if (recipientUserIds.length === 0) continue;
      const payload: WorkspaceChatReminderDuePayload = {
        reminderId: row.id,
        entityType: row.entity_type,
        entityId: row.entity_id,
        projectId: row.project_id,
        entityLabel: labelOf(row),
        messageId: row.message_id,
        title: cipher.open(MESSAGE_FIELDS.workspaceReminderTitle, row.title),
        scheduledFor: row.remind_at.toISOString(),
        repeat: row.repeat,
        actorUserId: row.created_by,
        actorName: row.created_by_name || 'Người dùng',
        recipientUserIds,
        deepLink: workspaceChatReminderLink(row.entity_id),
      };
      const event = sealOutboxEnvelope(
        cipher,
        createIntegrationEvent({
          id: newId(),
          type: WORKSPACE_CHAT_REMINDER_DUE_EVENT,
          tenantId,
          source: 'workspace',
          correlationId: row.id,
          payload,
        }),
      );
      await client.query(
        `INSERT INTO integration_schema.outbox_events
           (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
         VALUES ($1, 'workspace-chat-reminder', $2, $3, 1, $4::jsonb, $5)`,
        [event.id, row.id, event.type, JSON.stringify(event), event.occurredAt],
      );
      reminders += 1;
    }
    await client.query('COMMIT');
    return { reminders };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
