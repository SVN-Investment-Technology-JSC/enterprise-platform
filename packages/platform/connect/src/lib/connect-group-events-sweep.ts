import type { Pool, PoolClient } from 'pg';
import { writeNotice } from './connect-events.js';
import { dueReminderOffsets, nextOccurrence, reminderText } from './connect-group-events-logic.js';
import { writeStaffNotice } from './connect-invite-trace.js';
import type { ConnectGroupEventType } from '@enterprise-platform/contracts-connect';

/** Phần của `pg.Pool` mà bộ quét cần. */
export type ConnectEventSweepPool = Pick<Pool, 'query' | 'connect'>;

/** Mỗi lần quét xử lý tối đa chừng này sự kiện (phần còn lại đợi lần sau). */
const MAX_PER_SWEEP = 200;
/** Nhắc xa nhất (30 ngày): chỉ đọc sự kiện có lần kế tiếp trong cửa sổ này. */
const WINDOW_DAYS = 31;

interface DueRow {
  id: string;
  conversation_id: string;
  type: ConnectGroupEventType;
  title: string;
  time_label: string | null;
  place: string | null;
  starts_at: Date;
  next_at: Date;
  repeat_yearly: boolean;
  reminder_minutes: number[];
  updated_at: Date;
  group_title: string | null;
}

export interface ConnectEventSweepResult {
  readonly reminders: number;
  readonly rolled: number;
}

/** Bảng sự kiện nhóm (migration core 0075) đã có chưa. Worker gọi trước khi quét để tenant chưa nâng cấp không báo lỗi mỗi phút. */
export async function connectGroupEventsReady(pool: Pick<Pool, 'query'>): Promise<boolean> {
  const result = await pool.query<{ ready: boolean }>(`SELECT to_regclass('connect_schema.group_event_reminders_sent') IS NOT NULL AS ready`);
  return result.rows[0]?.ready === true;
}

/**
 * Quét nhắc SỰ KIỆN NHÓM đã đến giờ (worker, mỗi phút một lần mỗi tenant): mỗi mốc nhắc (phút trước giờ diễn ra) của lần diễn ra kế tiếp gửi MỘT lần
 * (`group_event_reminders_sent`, ghi cùng giao dịch với sự kiện outbox) tới thành viên còn trong nhóm, trừ người đã trả lời "Không":
 * khách → `connect.notice` (đẩy app/web như thông báo khác của khách), nhân viên → `connect.staff.notice` (chuông). Lần diễn ra đã qua: lặp hàng năm thì dời sang năm sau,
 * không thì bỏ `next_at`. Khoá dòng `FOR UPDATE SKIP LOCKED` nên nhiều worker chạy song song không gửi trùng. Nhóm đã giải tán/lưu trữ không nhắc.
 */
export async function sweepConnectGroupEventReminders(pool: ConnectEventSweepPool, tenantId: string, now: Date = new Date()): Promise<ConnectEventSweepResult> {
  const client: PoolClient = await pool.connect();
  let reminders = 0;
  let rolled = 0;
  try {
    await client.query('BEGIN');
    const due = await client.query<DueRow>(
      `SELECT e.id, e.conversation_id, e.type, e.title, e.time_label, e.place, e.starts_at, e.next_at, e.repeat_yearly, e.reminder_minutes, e.updated_at, c.title AS group_title
         FROM connect_schema.group_events e JOIN connect_schema.conversations c ON c.id = e.conversation_id
        WHERE e.cancelled_at IS NULL AND e.next_at IS NOT NULL AND e.next_at <= $1::timestamptz + interval '${WINDOW_DAYS} days' AND c.dissolved_at IS NULL
        ORDER BY e.next_at LIMIT ${MAX_PER_SWEEP}
          FOR UPDATE OF e SKIP LOCKED`,
      [now],
    );
    for (const row of due.rows) {
      if (row.next_at.getTime() <= now.getTime()) {
        // Lần này đã diễn ra: dời lần kế tiếp (lặp hàng năm) hoặc kết thúc.
        const next = nextOccurrence(row.starts_at, row.repeat_yearly, new Date(now.getTime() + 60_000));
        await client.query(`UPDATE connect_schema.group_events SET next_at = $2 WHERE id = $1`, [row.id, next]);
        rolled += 1;
        continue;
      }
      const sent = new Set(
        (await client.query<{ offset_minutes: number }>(`SELECT offset_minutes FROM connect_schema.group_event_reminders_sent WHERE event_id = $1 AND occurrence_at = $2`, [row.id, row.next_at])).rows.map((r) => r.offset_minutes),
      );
      // Lặp hàng năm: các năm sau không bị chặn bởi lúc tạo/sửa (chỉ lần đầu cần chặn nhắc đã lỡ).
      const notBefore = row.repeat_yearly && row.next_at.getTime() !== row.starts_at.getTime() ? new Date(0) : row.updated_at;
      const offsets = dueReminderOffsets({ occurrenceAt: row.next_at, offsets: row.reminder_minutes ?? [], now, notBefore, sent });
      if (offsets.length === 0) continue;
      // Chỉ gửi MỘT nhắc (mốc gần nhất) mỗi lần quét; các mốc xa hơn đã lỡ thì đánh dấu đã gửi để không dồn nhiều thông báo.
      const offset = offsets[offsets.length - 1];
      for (const o of offsets) await client.query(`INSERT INTO connect_schema.group_event_reminders_sent (event_id, occurrence_at, offset_minutes) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [row.id, row.next_at, o]);
      const members = (await client.query<{ participant_type: 'staff' | 'customer'; participant_id: string }>(
        `SELECT p.participant_type, p.participant_id FROM connect_schema.participants p
          WHERE p.conversation_id = $1 AND p.left_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM connect_schema.group_event_rsvps r WHERE r.event_id = $2 AND r.participant_type = p.participant_type AND r.participant_id = p.participant_id AND r.response = 'no')`,
        [row.conversation_id, row.id],
      )).rows;
      const text = reminderText({ type: row.type, title: row.title, timeLabel: row.time_label, place: row.place }, row.next_at, offset);
      const customers = members.filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
      const staff = members.filter((m) => m.participant_type === 'staff').map((m) => m.participant_id);
      if (customers.length > 0) await writeNotice(client, tenantId, { conversationId: row.conversation_id, kind: 'event', actorName: row.group_title ?? 'Nhóm', groupTitle: row.group_title, text, customerRecipientIds: customers });
      await writeStaffNotice(client, tenantId, {
        conversationId: row.conversation_id, kind: 'event_reminder', title: `Nhắc sự kiện · ${row.group_title ?? 'Nhóm khách'}`, body: text, actorName: row.group_title ?? 'Nhóm', actorUserId: null,
        recipientUserIds: staff, recipientPermissions: [], deepLink: `/connect/${row.conversation_id}`, sourceKey: `${row.id}:${row.next_at.toISOString()}:${offset}`,
      });
      reminders += 1;
    }
    await client.query('COMMIT');
    return { reminders, rolled };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
