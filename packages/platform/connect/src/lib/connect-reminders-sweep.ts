import { nextChatReminderOccurrence, type ChatReminderRepeat } from '@enterprise-platform/contracts-chat';
import type { Pool, PoolClient } from 'pg';
import { messageCipher } from '@enterprise-platform/platform-chat/message-crypto';
import { CONNECT_FIELDS } from './connect-crypto.js';
import { writeNotice } from './connect-events.js';
import { writeStaffNotice } from './connect-invite-trace.js';
import { customerReminderText, reminderRecipients } from './connect-reminders-logic.js';

/** Phần của `pg.Pool` mà bộ quét cần. */
export type ConnectReminderSweepPool = Pick<Pool, 'query' | 'connect'>;

/** Mỗi lần quét xử lý tối đa chừng này nhắc (phần còn lại đợi lần sau). */
const MAX_PER_SWEEP = 200;

interface DueRow {
  id: string;
  conversation_id: string;
  message_id: string | null;
  title: string;
  anchor_at: Date;
  remind_at: Date;
  repeat: ChatReminderRepeat;
  audience: 'SELF' | 'ALL';
  created_by_type: 'staff' | 'customer';
  created_by: string;
  created_by_name: string;
  kind: 'direct' | 'group';
  conversation_title: string | null;
  customer_name: string | null;
  assigned_user_id: string | null;
  peer_staff_id: string | null;
}

export interface ConnectReminderSweepResult {
  /** Số lần nhắc đã ghi vào outbox. */
  readonly reminders: number;
}

/** Bảng nhắc hẹn chat với khách (migration core 0087) đã có chưa. Worker gọi trước khi quét để tenant chưa nâng cấp không báo lỗi. */
export async function connectRemindersReady(pool: Pick<Pool, 'query'>): Promise<boolean> {
  const result = await pool.query<{ ready: boolean }>(`SELECT to_regclass('connect_schema.reminders') IS NOT NULL AS ready`);
  return result.rows[0]?.ready === true;
}

/**
 * Quét nhắc hẹn CHAT VỚI KHÁCH đã đến giờ (worker, cùng nhịp 30 giây với nhắc hẹn chat nội bộ): nhân viên nhận `connect.staff.notice` kind `reminder`
 * (chuông, đẩy, trợ lý, bấm mở hội thoại), khách nhận `connect.notice` kind `reminder` (đẩy app/web như thông báo khác của khách; tài khoản ERP làm khách
 * nhận qua cầu nối như mọi `connect.notice`). Chống trùng như `sweepChatReminders`: khoá dòng `FOR UPDATE SKIP LOCKED`, `fired_at` ghi cùng giao dịch
 * với sự kiện outbox; nhắc lặp dời sang lần kế SAU bây giờ. Nhóm đã giải tán không nhắc.
 */
export async function sweepConnectReminders(pool: ConnectReminderSweepPool, tenantId: string, now: Date = new Date()): Promise<ConnectReminderSweepResult> {
  const client: PoolClient = await pool.connect();
  let reminders = 0;
  try {
    await client.query('BEGIN');
    const due = await client.query<DueRow>(
      `SELECT r.id, r.conversation_id, r.message_id, r.title, r.anchor_at, r.remind_at, r.repeat, r.audience, r.created_by_type, r.created_by, r.created_by_name,
              c.kind, c.title AS conversation_title, a.display_name AS customer_name, c.assigned_user_id, c.peer_staff_id
         FROM connect_schema.reminders r
         JOIN connect_schema.conversations c ON c.id = r.conversation_id
         LEFT JOIN connect_schema.customer_accounts a ON a.id = c.customer_id
        WHERE r.done_at IS NULL AND r.remind_at <= $1 AND (r.fired_at IS NULL OR r.fired_at < r.remind_at) AND c.dissolved_at IS NULL
        ORDER BY r.remind_at
        LIMIT ${MAX_PER_SWEEP}
          FOR UPDATE OF r SKIP LOCKED`,
      [now],
    );
    const cipher = await messageCipher(client);
    for (const raw of due.rows) {
      const row = { ...raw, title: cipher.open(CONNECT_FIELDS.reminderTitle, raw.title) };
      const next = row.repeat === 'NONE' ? null : nextChatReminderOccurrence(row.anchor_at, row.repeat, now);
      await client.query(
        `UPDATE connect_schema.reminders SET fired_at = remind_at, remind_at = COALESCE($2::timestamptz, remind_at), updated_at = now() WHERE id = $1`,
        [row.id, next],
      );
      const participants = (await client.query<{ participant_type: 'staff' | 'customer'; participant_id: string }>(
        `SELECT participant_type, participant_id FROM connect_schema.participants WHERE conversation_id = $1 AND left_at IS NULL`,
        [row.conversation_id],
      )).rows.map((p) => ({ type: p.participant_type, id: p.participant_id }));
      const picked = reminderRecipients({
        audience: row.audience,
        creator: { type: row.created_by_type, id: row.created_by },
        kind: row.kind,
        participants,
        assignedUserId: row.assigned_user_id,
        peerStaffId: row.peer_staff_id,
      });
      const staff = picked.staff.length === 0 ? [] : (await client.query<{ id: string }>(
        `SELECT id FROM core_schema.users WHERE id = ANY($1::uuid[]) AND status = 'active' AND is_active`,
        [picked.staff],
      )).rows.map((u) => u.id);
      const where = row.kind === 'group' ? (row.conversation_title ?? 'Nhóm khách') : (row.customer_name ?? 'Khách');
      const sourceKey = `${row.id}:${row.remind_at.toISOString()}`;
      if (picked.customers.length > 0) {
        await writeNotice(client, tenantId, {
          conversationId: row.conversation_id, kind: 'reminder', actorName: row.created_by_name || 'Nhắc hẹn', groupTitle: row.kind === 'group' ? row.conversation_title : null,
          text: customerReminderText(row.title, row.created_by_name || 'Nhân viên', row.created_by_type === 'customer'), customerRecipientIds: picked.customers,
        });
      }
      if (staff.length > 0) {
        await writeStaffNotice(client, tenantId, {
          conversationId: row.conversation_id, kind: 'reminder', title: `Nhắc hẹn · ${where}`.slice(0, 120), body: row.title,
          // Người tạo cũng là người nhận ("Nhắc tôi"): không đặt `actorUserId` để chuông không bỏ chính người tạo.
          actorName: row.created_by_name || 'Nhắc hẹn', actorUserId: null,
          recipientUserIds: staff, recipientPermissions: [], deepLink: `/connect/${row.conversation_id}`, sourceKey,
        });
      }
      if (picked.customers.length > 0 || staff.length > 0) reminders += 1;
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
