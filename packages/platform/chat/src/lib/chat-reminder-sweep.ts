import { randomUUID } from 'node:crypto';
import {
  CORE_CHAT_REMINDER_DUE_EVENT,
  chatReminderLink,
  nextChatReminderOccurrence,
  type ChatReminderRepeat,
  type CoreChatReminderDuePayload,
} from '@enterprise-platform/contracts-chat';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import type { Pool, PoolClient } from 'pg';
import { MESSAGE_FIELDS, messageCipher, sealOutboxEnvelope } from '../message-crypto.js';

/** Phần của `pg.Pool` mà bộ quét cần. */
export type ChatReminderPool = Pick<Pool, 'query' | 'connect'>;

/** Mỗi lần quét xử lý tối đa chừng này nhắc, để một tenant dày không giữ worker quá lâu (phần còn lại đợi lần quét sau). */
const MAX_PER_SWEEP = 200;

export interface ChatReminderSweepResult {
  /** Số sự kiện nhắc đã ghi vào outbox. */
  readonly reminders: number;
}

interface DueRow {
  id: string;
  conversation_id: string;
  message_id: string | null;
  title: string;
  anchor_at: Date;
  remind_at: Date;
  repeat: ChatReminderRepeat;
  audience: 'SELF' | 'ALL';
  created_by: string;
  kind: 'direct' | 'group' | 'company';
  conversation_title: string | null;
  creator_name: string | null;
}

/** Bảng nhắc hẹn (migration core 0025) đã có chưa. Worker gọi trước khi quét để tenant chưa nâng cấp không báo lỗi mỗi phút. */
export async function chatReminderReady(pool: Pick<Pool, 'query'>): Promise<boolean> {
  const result = await pool.query<{ ready: boolean }>(`SELECT to_regclass('chat_schema.reminders') IS NOT NULL AS ready`);
  return result.rows[0]?.ready === true;
}

/**
 * Quét các nhắc hẹn chat đã đến giờ và phát `core.chat.reminder.due` vào outbox (notification-worker biến thành thông
 * báo; `flushTenantOutbox` ở tick sau phát lên RabbitMQ).
 *
 * Chịu trùng và chạy song song: mỗi nhắc được khoá (`FOR UPDATE SKIP LOCKED`), dấu `fired_at` ghi cùng giao dịch với sự
 * kiện outbox, nên hai worker hay một lần quét lặp lại không gửi hai lần. Nhắc lặp được dời sang lần kế SAU bây giờ
 * (nên worker ngừng lâu thì nhắc muộn một lần rồi trở lại đúng nhịp, không dồn nhiều lần). Nhắc không lặp ở lại
 * trạng thái "đã đến giờ" cho tới khi người tạo đánh dấu hoàn thành hoặc xoá.
 */
export async function sweepChatReminders(
  pool: ChatReminderPool,
  tenantId: string,
  now: Date = new Date(),
  newId: () => string = randomUUID,
): Promise<ChatReminderSweepResult> {
  const client: PoolClient = await pool.connect();
  let reminders = 0;
  try {
    await client.query('BEGIN');
    const due = await client.query<DueRow>(
      `SELECT r.id, r.conversation_id, r.message_id, r.title, r.anchor_at, r.remind_at, r.repeat, r.audience, r.created_by,
              c.kind, c.title AS conversation_title,
              COALESCE(NULLIF(btrim(cu.full_name), ''), cu.email) AS creator_name
         FROM chat_schema.reminders r
         JOIN chat_schema.conversations c ON c.id = r.conversation_id
         LEFT JOIN core_schema.users cu ON cu.id = r.created_by
        WHERE r.done_at IS NULL AND r.remind_at <= $1
          AND (r.fired_at IS NULL OR r.fired_at < r.remind_at)
        ORDER BY r.remind_at
        LIMIT ${MAX_PER_SWEEP}
          FOR UPDATE OF r SKIP LOCKED`,
      [now],
    );
    const cipher = await messageCipher(client);
    for (const row of due.rows) {
      const recipients =
        row.audience === 'ALL' && row.kind !== 'company'
          ? await client.query<{ user_id: string }>(
              `SELECT m.user_id FROM chat_schema.members m
                 JOIN core_schema.users u ON u.id = m.user_id AND u.status = 'active' AND u.is_active
                WHERE m.conversation_id = $1 AND m.left_at IS NULL`,
              [row.conversation_id],
            )
          : await client.query<{ user_id: string }>(
              `SELECT u.id AS user_id FROM core_schema.users u WHERE u.id = $1 AND u.status = 'active' AND u.is_active`,
              [row.created_by],
            );
      const next = row.repeat === 'NONE' ? null : nextChatReminderOccurrence(row.anchor_at, row.repeat, now);
      await client.query(
        `UPDATE chat_schema.reminders SET fired_at = remind_at, remind_at = COALESCE($2::timestamptz, remind_at), updated_at = now()
          WHERE id = $1`,
        [row.id, next],
      );
      const recipientUserIds = recipients.rows.map((r) => r.user_id);
      if (recipientUserIds.length === 0) continue;
      const payload: CoreChatReminderDuePayload = {
        reminderId: row.id,
        conversationId: row.conversation_id,
        messageId: row.message_id,
        title: cipher.open(MESSAGE_FIELDS.chatReminderTitle, row.title),
        scheduledFor: row.remind_at.toISOString(),
        repeat: row.repeat,
        actorUserId: row.created_by,
        actorName: row.creator_name ?? 'Người dùng',
        conversationTitle: row.kind === 'group' ? row.conversation_title : null,
        recipientUserIds,
        deepLink: chatReminderLink(row.conversation_id, row.message_id),
      };
      const event = sealOutboxEnvelope(
        cipher,
        createIntegrationEvent({
          id: newId(),
          type: CORE_CHAT_REMINDER_DUE_EVENT,
          tenantId,
          source: 'platform-chat',
          correlationId: row.id,
          payload,
        }),
      );
      await client.query(
        `INSERT INTO integration_schema.outbox_events
           (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
         VALUES ($1, 'core-chat-reminder', $2, $3, 1, $4::jsonb, $5)`,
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
