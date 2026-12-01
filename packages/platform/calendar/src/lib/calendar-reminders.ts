import { randomUUID } from 'node:crypto';
import {
  CORE_CALENDAR_REMINDER_EVENT,
  calendarEventLink,
  type CalendarAttendeeRole,
  type CalendarMode,
  type CalendarRecurrence,
} from '@enterprise-platform/contracts-calendar';
import type { Pool, PoolClient } from 'pg';
import { writeCalendarEvent } from './calendar-events.js';
import { expandRecurrence } from './calendar-recurrence.js';
import { formatLocalDateTime } from './calendar-input.js';

/** Phần của `pg.Pool` mà bộ quét cần. */
export type CalendarReminderPool = Pick<Pool, 'query' | 'connect'>;

/** Quét dò lịch sắp tới tối đa chừng này mỗi lần gọi, để một tenant lịch dày không giữ worker quá lâu. */
const MAX_EVENTS_PER_SWEEP = 500;
/** Dấu "đã nhắc" giữ thêm chừng này sau giờ diễn ra rồi dọn. */
const LOG_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;

export interface CalendarReminderResult {
  /** Số sự kiện nhắc đã ghi vào outbox (mỗi lần lặp, mỗi mốc phút một sự kiện). */
  readonly reminders: number;
  /** Số lượt (người, lần lặp, mốc phút) đã đánh dấu đã nhắc. */
  readonly marked: number;
}

interface DueEvent {
  id: string;
  title: string;
  all_day: boolean;
  start_at: Date;
  end_at: Date;
  mode: CalendarMode;
  recurrence: CalendarRecurrence | null;
  exdates: Date[] | null;
  reminder_minutes: number[] | null;
  created_by: string;
  created_by_name: string | null;
  room_name: string | null;
}

/** Bảng đã được migration 0020 tạo chưa. Worker gọi trước khi quét để tenant chưa nâng cấp không báo lỗi mỗi phút. */
export async function calendarReminderReady(pool: Pick<Pool, 'query'>): Promise<boolean> {
  const result = await pool.query<{ ready: boolean }>(
    `SELECT to_regclass('core_schema.calendar_reminder_log') IS NOT NULL AS ready`,
  );
  return result.rows[0]?.ready === true;
}

/**
 * Quét các lịch sắp diễn ra và phát `core.calendar-event.reminder` vào outbox cho người tham gia.
 *
 * Chịu trùng: mỗi (lịch, lần lặp, người, số phút) được đánh dấu trong `calendar_reminder_log` cùng giao dịch với sự kiện
 * outbox; hai worker quét đồng thời hoặc một lần quét lặp lại không gửi nhắc hai lần (`ON CONFLICT DO NOTHING`).
 * Một mốc nhắc "đến hạn" khi `bắt đầu - số phút <= bây giờ < bắt đầu`; quét trễ vẫn nhắc nếu lịch chưa bắt đầu. Khi
 * nhiều mốc cùng đến hạn trong một lần quét thì chỉ nhắc mốc sát giờ nhất (các mốc còn lại đánh dấu luôn).
 * Không nhắc lịch cả ngày, lịch đã huỷ, người đã từ chối hoặc đã nghỉ việc.
 */
export async function sweepCalendarReminders(
  pool: CalendarReminderPool,
  tenantId: string,
  now: Date = new Date(),
  newId: () => string = randomUUID,
): Promise<CalendarReminderResult> {
  let reminders = 0;
  let marked = 0;
  const candidates = await pool.query<DueEvent>(
    `SELECT e.id, e.title, e.all_day, e.start_at, e.end_at, e.mode, e.recurrence, e.exdates, e.reminder_minutes,
            e.created_by, COALESCE(NULLIF(btrim(cu.full_name), ''), cu.email) AS created_by_name, r.name AS room_name
       FROM core_schema.calendar_events e
       LEFT JOIN core_schema.calendar_rooms r ON r.id = e.room_id
       LEFT JOIN core_schema.users cu ON cu.id = e.created_by
      WHERE e.cancelled_at IS NULL AND NOT e.all_day AND cardinality(e.reminder_minutes) > 0
        AND e.series_end_at > $1
        AND e.start_at <= $1::timestamptz + make_interval(mins => (SELECT max(m) FROM unnest(e.reminder_minutes) AS m))
      ORDER BY e.start_at
      LIMIT ${MAX_EVENTS_PER_SWEEP}`,
    [now],
  );

  for (const event of candidates.rows) {
    const minutes = [...new Set(event.reminder_minutes ?? [])].sort((a, b) => a - b);
    if (minutes.length === 0) continue;
    const longest = minutes[minutes.length - 1] as number;
    const occurrences = expandRecurrence(
      { startAt: event.start_at, endAt: event.end_at, recurrence: event.recurrence, exdates: event.exdates ?? [] },
      now,
      new Date(now.getTime() + longest * 60_000 + 1),
    ).filter((occurrence) => occurrence.start.getTime() > now.getTime());

    for (const occurrence of occurrences) {
      const due = minutes.filter((m) => occurrence.start.getTime() - m * 60_000 <= now.getTime());
      if (due.length === 0) continue;
      const result = await sweepOccurrence(pool, tenantId, event, occurrence, due, newId);
      reminders += result.reminders;
      marked += result.marked;
    }
  }

  // Dọn dấu của các lần đã qua lâu (không ảnh hưởng chống trùng vì lần đó không bao giờ quay lại).
  await pool.query('DELETE FROM core_schema.calendar_reminder_log WHERE occurrence_start < $1', [
    new Date(now.getTime() - LOG_RETENTION_MS),
  ]);
  return { reminders, marked };
}

async function sweepOccurrence(
  pool: CalendarReminderPool,
  tenantId: string,
  event: DueEvent,
  occurrence: { start: Date; end: Date },
  due: readonly number[],
  newId: () => string,
): Promise<CalendarReminderResult> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');
    const attendees = await client.query<{ user_id: string; role: CalendarAttendeeRole }>(
      `SELECT a.user_id, a.role
         FROM core_schema.calendar_event_attendees a
         JOIN core_schema.users u ON u.id = a.user_id AND u.status = 'active' AND u.is_active
        WHERE a.event_id = $1 AND a.response <> 'DECLINED'`,
      [event.id],
    );
    const users = attendees.rows.map((row) => row.user_id);
    if (users.length === 0) {
      await client.query('COMMIT');
      return { reminders: 0, marked: 0 };
    }
    // Mốc sát giờ nhất đứng đầu: chỉ mốc đó được phát nếu có người chưa được nhắc.
    const ordered = [...due].sort((a, b) => a - b);
    let marked = 0;
    let emitted = false;
    let reminders = 0;
    for (const minutes of ordered) {
      const fresh = await client.query<{ user_id: string }>(
        `INSERT INTO core_schema.calendar_reminder_log (event_id, occurrence_start, user_id, minutes)
         SELECT $1, $2, u, $3 FROM unnest($4::uuid[]) AS u
         ON CONFLICT DO NOTHING
         RETURNING user_id`,
        [event.id, occurrence.start, minutes, users],
      );
      marked += fresh.rows.length;
      if (emitted || fresh.rows.length === 0) continue;
      const recurring = event.recurrence !== null && event.recurrence.frequency !== 'NONE';
      const actorName = event.created_by_name ?? 'Người dùng';
      const wrote = await writeCalendarEvent(
        client,
        tenantId,
        CORE_CALENDAR_REMINDER_EVENT,
        {
          eventId: event.id,
          title: event.title,
          startAt: occurrence.start.toISOString(),
          endAt: occurrence.end.toISOString(),
          roomName: event.room_name,
          mode: event.mode,
          actorUserId: event.created_by,
          actorName,
          recipientUserIds: fresh.rows.map((row) => row.user_id),
          summary: `Sắp diễn ra lúc ${formatLocalDateTime(occurrence.start)}: ${event.title}.`,
          deepLink: calendarEventLink(event.id, recurring ? occurrence.start.toISOString() : null),
        },
        { includeActor: true },
        newId,
      );
      if (wrote) {
        emitted = true;
        reminders += 1;
      }
    }
    await client.query('COMMIT');
    return { reminders, marked };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
